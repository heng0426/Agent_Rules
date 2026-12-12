use crate::models::AppConfig;
use crate::paths::{expand_user_path, normalize_compare_key};
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

const DEBOUNCE_WINDOW: Duration = Duration::from_millis(250);
const SUPPRESS_TTL: Duration = Duration::from_millis(700);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchChangePayload {
    pub canonical_changed: bool,
    pub changed_paths: Vec<String>,
}

struct WatcherInner {
    watcher: Option<RecommendedWatcher>,
    canonical_key: String,
    suppressed: HashMap<String, Instant>,
    on_change: Arc<dyn Fn(WatchChangePayload) + Send + Sync>,
    tx: mpsc::Sender<Vec<PathBuf>>,
}

pub struct FileWatcherManager {
    inner: Arc<Mutex<WatcherInner>>,
}

impl FileWatcherManager {
    pub fn new<F>(on_change: F) -> Self
    where
        F: Fn(WatchChangePayload) + Send + Sync + 'static,
    {
        let (tx, rx) = mpsc::channel::<Vec<PathBuf>>();
        let on_change_arc: Arc<dyn Fn(WatchChangePayload) + Send + Sync> = Arc::new(on_change);
        let inner = Arc::new(Mutex::new(WatcherInner {
            watcher: None,
            canonical_key: String::new(),
            suppressed: HashMap::new(),
            on_change: on_change_arc.clone(),
            tx,
        }));

        let worker_inner = inner.clone();
        thread::spawn(move || {
            let mut pending: Vec<PathBuf> = Vec::new();
            loop {
                let recv_res = if pending.is_empty() {
                    rx.recv().map_err(|_| mpsc::RecvTimeoutError::Disconnected)
                } else {
                    rx.recv_timeout(DEBOUNCE_WINDOW)
                };

                match recv_res {
                    Ok(mut paths) => {
                        pending.append(&mut paths);
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        if pending.is_empty() {
                            continue;
                        }
                        let batch = std::mem::take(&mut pending);
                        let (cb, payload) = {
                            let Ok(mut guard) = worker_inner.lock() else {
                                continue;
                            };
                            let now = Instant::now();
                            guard.suppressed.retain(|_, exp| *exp > now);

                            let mut filtered: Vec<String> = Vec::new();
                            let mut seen = HashSet::new();
                            let mut canonical_changed = false;

                            for p in batch {
                                if is_temp_file(&p) {
                                    continue;
                                }
                                let key = normalize_compare_key(&p);
                                if let Some(exp) = guard.suppressed.get(&key) {
                                    if *exp > now {
                                        continue;
                                    }
                                }
                                if !guard.canonical_key.is_empty() && key == guard.canonical_key {
                                    canonical_changed = true;
                                }
                                if seen.insert(key) {
                                    filtered.push(p.to_string_lossy().to_string());
                                }
                            }

                            if filtered.is_empty() {
                                continue;
                            }
                            (
                                guard.on_change.clone(),
                                WatchChangePayload {
                                    canonical_changed,
                                    changed_paths: filtered,
                                },
                            )
                        };
                        cb(payload);
                    }
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                }
            }
        });

        Self { inner }
    }

    /// Suppress self-triggered events for paths we are about to write.
    pub fn suppress_paths(&self, paths: &[PathBuf]) {
        if let Ok(mut guard) = self.inner.lock() {
            let until = Instant::now() + SUPPRESS_TTL;
            for p in paths {
                guard.suppressed.insert(normalize_compare_key(p), until);
            }
        }
    }

    /// Rebuild watched directory set from current `AppConfig`.
    pub fn reconfigure(&self, config: &AppConfig) {
        let mut non_recursive: Vec<PathBuf> = Vec::new();
        let mut recursive: Vec<PathBuf> = Vec::new();

        let canonical_key = expand_user_path(&config.canonical_path)
            .map(|p| {
                if let Some(parent) = p.parent() {
                    if parent.is_dir() {
                        non_recursive.push(parent.to_path_buf());
                    }
                }
                normalize_compare_key(&p)
            })
            .unwrap_or_default();

        for target in &config.targets {
            if !target.enabled {
                continue;
            }
            if let Ok(p) = expand_user_path(&target.path) {
                if let Some(parent) = p.parent() {
                    if parent.is_dir() {
                        non_recursive.push(parent.to_path_buf());
                    }
                }
            }
        }

        for rule in &config.directory_rules {
            if !rule.enabled {
                continue;
            }
            if let Ok(root) = expand_user_path(&rule.root_dir) {
                if root.is_dir() {
                    recursive.push(root);
                }
            }
        }

        let Ok(mut guard) = self.inner.lock() else {
            return;
        };
        guard.canonical_key = canonical_key;
        let tx = guard.tx.clone();

        let watcher_res = notify::recommended_watcher(move |res: notify::Result<Event>| {
            if let Ok(event) = res {
                if is_relevant_kind(&event.kind) && !event.paths.is_empty() {
                    let _ = tx.send(event.paths);
                }
            }
        });

        let Ok(mut watcher) = watcher_res else {
            guard.watcher = None;
            return;
        };

        let mut watched_keys = HashSet::new();
        for dir in recursive {
            let key = normalize_compare_key(&dir);
            if watched_keys.insert(key) {
                let _ = watcher.watch(&dir, RecursiveMode::Recursive);
            }
        }
        for dir in non_recursive {
            let key = normalize_compare_key(&dir);
            if watched_keys.insert(key) {
                let _ = watcher.watch(&dir, RecursiveMode::NonRecursive);
            }
        }

        guard.watcher = Some(watcher);
    }
}

fn is_relevant_kind(kind: &EventKind) -> bool {
    matches!(
        kind,
        EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_)
    )
}

fn is_temp_file(path: &std::path::Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .map(|name| name.starts_with(".agent-rules.tmp."))
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{DirectoryGlobRule, SyncMode};
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn detects_external_writes_new_workbuddy_user_and_suppresses_self_writes() {
        let tmp = tempdir().unwrap();
        let canonical = tmp.path().join("AGENTS.md");
        fs::write(&canonical, "# Init\n").unwrap();
        let wb_root = tmp.path().join(".workbuddy");
        fs::create_dir_all(&wb_root).unwrap();

        let mut cfg = AppConfig::with_default_canonical(canonical.to_string_lossy().to_string());
        cfg.directory_rules.push(DirectoryGlobRule {
            id: "wb".into(),
            name: "WorkBuddy".into(),
            root_dir: wb_root.to_string_lossy().to_string(),
            dir_pattern: "user-*".into(),
            filename: "MEMORY.md".into(),
            default_mode: SyncMode::ManagedBlock,
            markers: None,
            enabled: true,
            preset_id: None,
            ignored_subdirs: Vec::new(),
            mode_overrides: Default::default(),
        });

        let (ev_tx, ev_rx) = mpsc::channel::<WatchChangePayload>();
        let mgr = FileWatcherManager::new(move |payload| {
            let _ = ev_tx.send(payload);
        });
        mgr.reconfigure(&cfg);

        // Give OS watcher brief moment to register
        thread::sleep(Duration::from_millis(120));

        // 1. Suppressed self-write should NOT emit
        mgr.suppress_paths(std::slice::from_ref(&canonical));
        fs::write(&canonical, "# Self Write\n").unwrap();
        assert!(
            ev_rx.recv_timeout(Duration::from_millis(450)).is_err(),
            "suppressed write must not trigger event"
        );

        // Wait past suppression TTL
        thread::sleep(Duration::from_millis(400));

        // 2. External canonical edit MUST emit with canonical_changed = true
        fs::write(&canonical, "# External Edit\n").unwrap();
        let payload = ev_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("external canonical edit should notify");
        assert!(payload.canonical_changed);

        // 3. New WorkBuddy user-* folder creation MUST emit
        let new_user = wb_root.join("user-abc123-team");
        fs::create_dir_all(&new_user).unwrap();
        fs::write(new_user.join("MEMORY.md"), "# Mem\n").unwrap();
        let payload2 = ev_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("new WorkBuddy user dir should notify");
        assert!(!payload2.changed_paths.is_empty());
    }
}
