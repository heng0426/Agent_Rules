use crate::backup::{list_backups as list_scope_backups, CANONICAL_SCOPE_ID};
use crate::models::{
    AppConfig, AppError, BackupEntry, BackupPreview, BatchSyncReport, CanonicalInfo,
    DashboardSnapshot, DirectoryGlobRule, InsertPosition, ManagedBlockMarkers, PresetProbe,
    SingleFileTarget, SyncMode, SyncStateStore, TargetDiffResult, ThemeMode,
};
use crate::normalize::decode_utf8;
use crate::paths::{expand_user_path, paths_refer_same_file};
use crate::presets::{build_rule_from_preset, build_target_from_preset, find_preset, probe_presets};
use crate::state_machine::{evaluate_target, expand_all_targets, read_canonical_state};
use crate::storage::{atomic_write_bytes, save_config};
use crate::sync_ops;
use crate::watcher::FileWatcherManager;
use serde::Serialize;
use crate::app_update::AppUpdateManager;
use crate::proxy::{self, ProxyConfig, ProxyMode};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;
use uuid::Uuid;

pub const EVENT_RULES_CHANGED: &str = "rules:changed";

pub struct AppState {
    pub data_dir: PathBuf,
    pub config: Mutex<AppConfig>,
    pub sync_state: Mutex<SyncStateStore>,
    pub watcher: Arc<FileWatcherManager>,
    pub app_update: Arc<AppUpdateManager>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CanonicalDocument {
    pub info: CanonicalInfo,
    pub content: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchActionResponse {
    pub report: BatchSyncReport,
    pub snapshot: DashboardSnapshot,
}

impl AppState {
    pub fn build_dashboard(&self) -> Result<DashboardSnapshot, AppError> {
        let config = self
            .config
            .lock()
            .map_err(|_| AppError::Io("读取配置锁失败".to_string()))?
            .clone();
        let sync_state = self
            .sync_state
            .lock()
            .map_err(|_| AppError::Io("读取状态锁失败".to_string()))?
            .clone();

        let (canonical, canonical_path, _, canonical_norm) =
            read_canonical_state(&config.canonical_path)?;
        let specs = expand_all_targets(&config);
        let mut targets = Vec::with_capacity(specs.len());

        for spec in &specs {
            let evaluated = evaluate_target(
                spec,
                &canonical_path,
                canonical.normalized_hash.as_deref(),
                canonical_norm.as_deref(),
                &sync_state,
            );
            targets.push(evaluated.resolved);
        }

        let needs_onboarding = !canonical.exists
            && config.targets.is_empty()
            && config.directory_rules.is_empty();

        Ok(DashboardSnapshot {
            app_version: env!("CARGO_PKG_VERSION").to_string(),
            data_dir: self.data_dir.to_string_lossy().to_string(),
            config,
            canonical,
            targets,
            needs_onboarding,
        })
    }

    fn persist_and_rewatch(&self, cfg: &AppConfig) -> Result<(), AppError> {
        save_config(&self.data_dir, cfg)?;
        self.watcher.reconfigure(cfg);
        Ok(())
    }
}

fn ensure_not_self_loop(canonical_path_raw: &str, target_path_raw: &str) -> Result<(), AppError> {
    let canonical = expand_user_path(canonical_path_raw)?;
    let target = expand_user_path(target_path_raw)?;
    if paths_refer_same_file(&canonical, &target) {
        return Err(AppError::Validation(
            "不能将权威文本自身添加为投影目标（禁止自环）".to_string(),
        ));
    }
    Ok(())
}

fn add_presets_into_config(cfg: &mut AppConfig, preset_ids: &[String]) -> Result<(), AppError> {
    for pid in preset_ids {
        let Some(preset) = find_preset(pid) else {
            continue;
        };
        if let Some(target) = build_target_from_preset(preset) {
            if ensure_not_self_loop(&cfg.canonical_path, &target.path).is_err() {
                continue;
            }
            let new_resolved = expand_user_path(&target.path).ok();
            let exists = cfg.targets.iter().any(|t| {
                t.preset_id.as_deref() == Some(pid.as_str())
                    || match (&new_resolved, expand_user_path(&t.path).ok()) {
                        (Some(a), Some(b)) => paths_refer_same_file(a, &b),
                        _ => false,
                    }
            });
            if !exists {
                if !cfg.sidebar_order.is_empty() && !cfg.sidebar_order.contains(&target.id) {
                    cfg.sidebar_order.push(target.id.clone());
                }
                cfg.targets.push(target);
            }
        } else if let Some(rule) = build_rule_from_preset(preset) {
            let exists = cfg
                .directory_rules
                .iter()
                .any(|r| r.preset_id.as_deref() == Some(pid.as_str()));
            if !exists {
                if !cfg.sidebar_order.is_empty() && !cfg.sidebar_order.contains(&rule.id) {
                    cfg.sidebar_order.push(rule.id.clone());
                }
                cfg.directory_rules.push(rule);
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub fn get_dashboard(state: State<'_, AppState>) -> Result<DashboardSnapshot, String> {
    state.build_dashboard().map_err(Into::into)
}

#[tauri::command]
pub fn get_presets(state: State<'_, AppState>) -> Result<Vec<PresetProbe>, String> {
    let cfg = state
        .config
        .lock()
        .map_err(|_| "读取配置锁失败".to_string())?
        .clone();
    Ok(probe_presets(&cfg))
}

#[tauri::command]
pub fn get_canonical_content(state: State<'_, AppState>) -> Result<CanonicalDocument, String> {
    let cfg = state
        .config
        .lock()
        .map_err(|_| "读取配置锁失败".to_string())?
        .clone();
    let (info, _, raw_opt, _) =
        read_canonical_state(&cfg.canonical_path).map_err(String::from)?;
    Ok(CanonicalDocument {
        info,
        content: raw_opt.unwrap_or_default(),
    })
}

#[tauri::command]
pub fn save_canonical_content(
    state: State<'_, AppState>,
    content: String,
) -> Result<DashboardSnapshot, String> {
    let cfg = state
        .config
        .lock()
        .map_err(|_| "读取配置锁失败".to_string())?
        .clone();
    let canonical_path = expand_user_path(&cfg.canonical_path).map_err(String::from)?;
    state.watcher.suppress_paths(std::slice::from_ref(&canonical_path));
    sync_ops::save_canonical_content(&state.data_dir, &cfg, &content).map_err(String::from)?;
    state.build_dashboard().map_err(Into::into)
}

#[tauri::command]
pub fn complete_onboarding(
    state: State<'_, AppState>,
    import_from_path: Option<String>,
    preset_ids: Vec<String>,
) -> Result<DashboardSnapshot, String> {
    let mut cfg = state
        .config
        .lock()
        .map_err(|_| "读取配置锁失败".to_string())?;

    let canonical_path = expand_user_path(&cfg.canonical_path).map_err(String::from)?;
    let initial_content = if let Some(src) = import_from_path.filter(|s| !s.trim().is_empty()) {
        let src_path = expand_user_path(&src).map_err(String::from)?;
        let bytes = fs::read(&src_path).map_err(|e| format!("读取导入文件失败: {}", e))?;
        let (text, _) = decode_utf8(&bytes).map_err(String::from)?;
        text
    } else if canonical_path.exists() {
        let bytes = fs::read(&canonical_path).map_err(|e| format!("读取权威文件失败: {}", e))?;
        let (text, _) = decode_utf8(&bytes).map_err(String::from)?;
        text
    } else {
        "# AGENTS.md（全局规则权威文本）\n\n在此维护唯一权威规则，其余 Agent 路径均为投影副本。\n".to_string()
    };

    state.watcher.suppress_paths(std::slice::from_ref(&canonical_path));
    atomic_write_bytes(&canonical_path, initial_content.as_bytes(), true).map_err(String::from)?;
    add_presets_into_config(&mut cfg, &preset_ids).map_err(String::from)?;
    state.persist_and_rewatch(&cfg).map_err(String::from)?;
    drop(cfg);

    state.build_dashboard().map_err(Into::into)
}

#[tauri::command]
pub fn add_preset_targets(
    state: State<'_, AppState>,
    preset_ids: Vec<String>,
) -> Result<DashboardSnapshot, String> {
    let mut cfg = state
        .config
        .lock()
        .map_err(|_| "读取配置锁失败".to_string())?;
    add_presets_into_config(&mut cfg, &preset_ids).map_err(String::from)?;
    state.persist_and_rewatch(&cfg).map_err(String::from)?;
    drop(cfg);
    state.build_dashboard().map_err(Into::into)
}

#[tauri::command]
pub fn add_custom_target(
    state: State<'_, AppState>,
    name: String,
    path: String,
    mode: SyncMode,
    markers: Option<ManagedBlockMarkers>,
) -> Result<DashboardSnapshot, String> {
    let trimmed_name = name.trim();
    let trimmed_path = path.trim();
    if trimmed_name.is_empty() || trimmed_path.is_empty() {
        return Err("名称和路径不能为空".to_string());
    }

    let mut cfg = state
        .config
        .lock()
        .map_err(|_| "读取配置锁失败".to_string())?;
    ensure_not_self_loop(&cfg.canonical_path, trimmed_path).map_err(String::from)?;

    let new_resolved = expand_user_path(trimmed_path).map_err(String::from)?;
    if cfg.targets.iter().any(|t| {
        expand_user_path(&t.path)
            .map(|p| paths_refer_same_file(&p, &new_resolved))
            .unwrap_or(false)
    }) {
        return Err("该目标路径已存在，无需重复添加".to_string());
    }

    let new_id = format!("custom:{}", &Uuid::new_v4().simple().to_string()[..10]);
    if !cfg.sidebar_order.is_empty() {
        cfg.sidebar_order.push(new_id.clone());
    }
    cfg.targets.push(SingleFileTarget {
        id: new_id,
        name: trimmed_name.to_string(),
        path: trimmed_path.to_string(),
        mode,
        markers: sanitize_markers(markers),
        enabled: true,
        preset_id: None,
    });
    state.persist_and_rewatch(&cfg).map_err(String::from)?;
    drop(cfg);
    state.build_dashboard().map_err(Into::into)
}

#[tauri::command]
pub fn add_directory_rule(
    state: State<'_, AppState>,
    name: String,
    root_dir: String,
    dir_pattern: String,
    filename: String,
    default_mode: SyncMode,
    markers: Option<ManagedBlockMarkers>,
) -> Result<DashboardSnapshot, String> {
    if name.trim().is_empty()
        || root_dir.trim().is_empty()
        || dir_pattern.trim().is_empty()
        || filename.trim().is_empty()
    {
        return Err("规则名称、根目录、子目录匹配与文件名均不能为空".to_string());
    }

    let mut cfg = state
        .config
        .lock()
        .map_err(|_| "读取配置锁失败".to_string())?;
    let new_id = format!("dir:{}", &Uuid::new_v4().simple().to_string()[..10]);
    if !cfg.sidebar_order.is_empty() {
        cfg.sidebar_order.push(new_id.clone());
    }
    cfg.directory_rules.push(DirectoryGlobRule {
        id: new_id,
        name: name.trim().to_string(),
        root_dir: root_dir.trim().to_string(),
        dir_pattern: dir_pattern.trim().to_string(),
        filename: filename.trim().to_string(),
        default_mode,
        markers: sanitize_markers(markers),
        enabled: true,
        preset_id: None,
        ignored_subdirs: Vec::new(),
        excluded_subdirs: Vec::new(),
        subdir_order: Vec::new(),
        mode_overrides: Default::default(),
    });
    state.persist_and_rewatch(&cfg).map_err(String::from)?;
    drop(cfg);
    state.build_dashboard().map_err(Into::into)
}

fn sanitize_markers(markers: Option<ManagedBlockMarkers>) -> Option<ManagedBlockMarkers> {
    markers.and_then(|m| {
        let s = m.start_marker.trim().to_string();
        let e = m.end_marker.trim().to_string();
        if s.is_empty() || e.is_empty() {
            None
        } else {
            Some(ManagedBlockMarkers {
                start_marker: s,
                end_marker: e,
            })
        }
    })
}

#[tauri::command]
pub fn update_target_options(
    state: State<'_, AppState>,
    target_id: String,
    mode: Option<SyncMode>,
    markers: Option<ManagedBlockMarkers>,
    ignored: Option<bool>,
    enabled: Option<bool>,
) -> Result<DashboardSnapshot, String> {
    let mut cfg = state
        .config
        .lock()
        .map_err(|_| "读取配置锁失败".to_string())?;

    if let Some(target) = cfg.targets.iter_mut().find(|t| t.id == target_id) {
        if let Some(m) = mode {
            target.mode = m;
        }
        if let Some(mk) = markers {
            target.markers = sanitize_markers(Some(mk));
        }
        if let Some(en) = enabled {
            target.enabled = en;
        }
        state.persist_and_rewatch(&cfg).map_err(String::from)?;
        drop(cfg);
        return state.build_dashboard().map_err(Into::into);
    }

    // Expanded DirectoryGlob instance ID: `rule:<rule_id>:<subdir_name>`
    if let Some(rest) = target_id.strip_prefix("rule:") {
        for rule in &mut cfg.directory_rules {
            let prefix = format!("{}:", rule.id);
            if let Some(subdir) = rest.strip_prefix(&prefix) {
                if let Some(m) = mode {
                    if m == rule.default_mode {
                        rule.mode_overrides
                            .retain(|k, _| !k.eq_ignore_ascii_case(subdir));
                    } else {
                        rule.mode_overrides
                            .retain(|k, _| !k.eq_ignore_ascii_case(subdir));
                        rule.mode_overrides.insert(subdir.to_string(), m);
                    }
                }
                if let Some(mk) = markers {
                    rule.markers = sanitize_markers(Some(mk));
                }
                if let Some(ign) = ignored {
                    rule.ignored_subdirs
                        .retain(|s| !s.eq_ignore_ascii_case(subdir));
                    if ign {
                        rule.ignored_subdirs.push(subdir.to_string());
                    }
                }
                if let Some(en) = enabled {
                    rule.enabled = en;
                }
                state.persist_and_rewatch(&cfg).map_err(String::from)?;
                drop(cfg);
                return state.build_dashboard().map_err(Into::into);
            }
        }
    }

    Err(format!("未找到目标 {}", target_id))
}

#[tauri::command]
pub fn remove_target(
    state: State<'_, AppState>,
    target_id: String,
    remove_rule_id: Option<String>,
) -> Result<DashboardSnapshot, String> {
    let mut cfg = state
        .config
        .lock()
        .map_err(|_| "读取配置锁失败".to_string())?;

    if let Some(rule_id) = remove_rule_id {
        cfg.directory_rules.retain(|r| r.id != rule_id);
        cfg.sidebar_order.retain(|id| id != &rule_id);
    } else if let Some(rest) = target_id.strip_prefix("rule:") {
        let mut matched = false;
        for rule in &mut cfg.directory_rules {
            let prefix = format!("{}:", rule.id);
            if let Some(subdir) = rest.strip_prefix(&prefix) {
                if !rule
                    .excluded_subdirs
                    .iter()
                    .any(|s| s.eq_ignore_ascii_case(subdir))
                {
                    rule.excluded_subdirs.push(subdir.to_string());
                }
                rule.ignored_subdirs
                    .retain(|s| !s.eq_ignore_ascii_case(subdir));
                rule.subdir_order
                    .retain(|s| !s.eq_ignore_ascii_case(subdir));
                rule.mode_overrides
                    .retain(|k, _| !k.eq_ignore_ascii_case(subdir));
                matched = true;
                break;
            }
        }
        if !matched {
            return Err(format!("未找到目录规则子项 {}", target_id));
        }
    } else {
        cfg.targets.retain(|t| t.id != target_id);
        cfg.sidebar_order.retain(|id| id != &target_id);
    }
    state.persist_and_rewatch(&cfg).map_err(String::from)?;
    drop(cfg);
    state.build_dashboard().map_err(Into::into)
}

fn merge_relative_order(current: &[String], subset: &[String], ignore_case: bool) -> Vec<String> {
    let matches = |a: &str, b: &str| {
        if ignore_case {
            a.eq_ignore_ascii_case(b)
        } else {
            a == b
        }
    };

    // Deduplicate incoming subset while keeping first occurrence
    let mut deduped: Vec<String> = Vec::new();
    for item in subset {
        if !deduped.iter().any(|x| matches(x, item)) {
            deduped.push(item.clone());
        }
    }

    // Replace positions of subset items inside current list in-place so hidden items stay anchored
    let mut sub_iter = deduped.iter().filter(|s| current.iter().any(|c| matches(c, s)));
    let mut merged: Vec<String> = current
        .iter()
        .map(|item| {
            if deduped.iter().any(|s| matches(item, s)) {
                sub_iter.next().cloned().unwrap_or_else(|| item.clone())
            } else {
                item.clone()
            }
        })
        .collect();

    // Append any items in subset that weren't previously tracked in current
    for item in deduped {
        if !merged.iter().any(|m| matches(m, &item)) {
            merged.push(item);
        }
    }
    merged
}

#[tauri::command]
pub fn reorder_sidebar_items(
    state: State<'_, AppState>,
    item_ids: Vec<String>,
    rule_id: Option<String>,
) -> Result<DashboardSnapshot, String> {
    let mut cfg = state
        .config
        .lock()
        .map_err(|_| "读取配置锁失败".to_string())?;

    if let Some(rid) = rule_id {
        let rule = cfg
            .directory_rules
            .iter_mut()
            .find(|r| r.id == rid)
            .ok_or_else(|| format!("未找到目录规则 {}", rid))?;
        rule.subdir_order = merge_relative_order(&rule.subdir_order, &item_ids, true);
    } else {
        let mut current: Vec<String> = Vec::new();
        for id in &cfg.sidebar_order {
            if !current.contains(id)
                && (cfg.targets.iter().any(|t| &t.id == id)
                    || cfg.directory_rules.iter().any(|r| &r.id == id))
            {
                current.push(id.clone());
            }
        }
        for t in &cfg.targets {
            if !current.contains(&t.id) {
                current.push(t.id.clone());
            }
        }
        for r in &cfg.directory_rules {
            if !current.contains(&r.id) {
                current.push(r.id.clone());
            }
        }

        let valid_subset: Vec<String> = item_ids
            .into_iter()
            .filter(|id| current.contains(id))
            .collect();
        cfg.sidebar_order = merge_relative_order(&current, &valid_subset, false);

        let order = cfg.sidebar_order.clone();
        cfg.targets
            .sort_by_key(|t| order.iter().position(|id| id == &t.id).unwrap_or(usize::MAX));
        cfg.directory_rules
            .sort_by_key(|r| order.iter().position(|id| id == &r.id).unwrap_or(usize::MAX));
    }

    save_config(&state.data_dir, &cfg).map_err(String::from)?;
    drop(cfg);
    state.build_dashboard().map_err(Into::into)
}

#[tauri::command]
pub fn restore_rule_subdirs(
    state: State<'_, AppState>,
    rule_id: String,
    subdir: Option<String>,
) -> Result<DashboardSnapshot, String> {
    let mut cfg = state
        .config
        .lock()
        .map_err(|_| "读取配置锁失败".to_string())?;

    let rule = cfg
        .directory_rules
        .iter_mut()
        .find(|r| r.id == rule_id)
        .ok_or_else(|| format!("未找到目录规则 {}", rule_id))?;

    match subdir {
        Some(target_subdir) => {
            rule.excluded_subdirs
                .retain(|s| !s.eq_ignore_ascii_case(&target_subdir));
        }
        None => {
            rule.excluded_subdirs.clear();
        }
    }

    state.persist_and_rewatch(&cfg).map_err(String::from)?;
    drop(cfg);
    state.build_dashboard().map_err(Into::into)
}

#[tauri::command]
pub fn get_target_diff(
    state: State<'_, AppState>,
    target_id: String,
) -> Result<TargetDiffResult, String> {
    let cfg = state
        .config
        .lock()
        .map_err(|_| "读取配置锁失败".to_string())?
        .clone();
    let sync_state = state
        .sync_state
        .lock()
        .map_err(|_| "读取状态锁失败".to_string())?
        .clone();
    sync_ops::build_target_diff(&cfg, &sync_state, &target_id).map_err(Into::into)
}

#[tauri::command]
pub fn push_target(
    state: State<'_, AppState>,
    target_id: String,
    allow_create: bool,
) -> Result<DashboardSnapshot, String> {
    let cfg = state
        .config
        .lock()
        .map_err(|_| "读取配置锁失败".to_string())?
        .clone();
    if let Some(spec) = expand_all_targets(&cfg).into_iter().find(|s| s.id == target_id) {
        state.watcher.suppress_paths(&[spec.resolved_path]);
    }
    {
        let mut st = state
            .sync_state
            .lock()
            .map_err(|_| "读取状态锁失败".to_string())?;
        let written =
            sync_ops::push_target(&state.data_dir, &cfg, &mut st, &target_id, allow_create)
                .map_err(String::from)?;
        state.watcher.suppress_paths(&written);
    }
    state.build_dashboard().map_err(Into::into)
}

#[tauri::command]
pub fn push_all_safe(state: State<'_, AppState>) -> Result<BatchActionResponse, String> {
    let cfg = state
        .config
        .lock()
        .map_err(|_| "读取配置锁失败".to_string())?
        .clone();
    let all_paths: Vec<PathBuf> = expand_all_targets(&cfg)
        .into_iter()
        .map(|s| s.resolved_path)
        .collect();
    state.watcher.suppress_paths(&all_paths);

    let report = {
        let mut st = state
            .sync_state
            .lock()
            .map_err(|_| "读取状态锁失败".to_string())?;
        let (rep, written) =
            sync_ops::push_all_safe(&state.data_dir, &cfg, &mut st).map_err(String::from)?;
        state.watcher.suppress_paths(&written);
        rep
    };
    let snapshot = state.build_dashboard().map_err(String::from)?;
    Ok(BatchActionResponse { report, snapshot })
}

#[tauri::command]
pub fn init_managed_block(
    state: State<'_, AppState>,
    target_id: String,
    position: InsertPosition,
) -> Result<DashboardSnapshot, String> {
    let cfg = state
        .config
        .lock()
        .map_err(|_| "读取配置锁失败".to_string())?
        .clone();
    if let Some(spec) = expand_all_targets(&cfg).into_iter().find(|s| s.id == target_id) {
        state.watcher.suppress_paths(&[spec.resolved_path]);
    }
    {
        let mut st = state
            .sync_state
            .lock()
            .map_err(|_| "读取状态锁失败".to_string())?;
        let written =
            sync_ops::init_managed_block(&state.data_dir, &cfg, &mut st, &target_id, position)
                .map_err(String::from)?;
        state.watcher.suppress_paths(&written);
    }
    state.build_dashboard().map_err(Into::into)
}

#[tauri::command]
pub fn write_back_target(
    state: State<'_, AppState>,
    target_id: String,
    cascade_push_others: bool,
) -> Result<BatchActionResponse, String> {
    let cfg = state
        .config
        .lock()
        .map_err(|_| "读取配置锁失败".to_string())?
        .clone();
    let mut pre_suppress = vec![expand_user_path(&cfg.canonical_path).map_err(String::from)?];
    if cascade_push_others {
        pre_suppress.extend(expand_all_targets(&cfg).into_iter().map(|s| s.resolved_path));
    }
    state.watcher.suppress_paths(&pre_suppress);

    let report = {
        let mut st = state
            .sync_state
            .lock()
            .map_err(|_| "读取状态锁失败".to_string())?;
        let (rep, written) = sync_ops::write_back_target(
            &state.data_dir,
            &cfg,
            &mut st,
            &target_id,
            cascade_push_others,
        )
        .map_err(String::from)?;
        state.watcher.suppress_paths(&written);
        rep
    };
    let snapshot = state.build_dashboard().map_err(String::from)?;
    Ok(BatchActionResponse { report, snapshot })
}

#[tauri::command]
pub fn resolve_conflict(
    state: State<'_, AppState>,
    target_id: String,
    merged_text: String,
    push_others: bool,
) -> Result<BatchActionResponse, String> {
    let cfg = state
        .config
        .lock()
        .map_err(|_| "读取配置锁失败".to_string())?
        .clone();
    let mut pre_suppress = vec![expand_user_path(&cfg.canonical_path).map_err(String::from)?];
    pre_suppress.extend(expand_all_targets(&cfg).into_iter().map(|s| s.resolved_path));
    state.watcher.suppress_paths(&pre_suppress);

    let report = {
        let mut st = state
            .sync_state
            .lock()
            .map_err(|_| "读取状态锁失败".to_string())?;
        let (rep, written) = sync_ops::resolve_conflict(
            &state.data_dir,
            &cfg,
            &mut st,
            &target_id,
            &merged_text,
            push_others,
        )
        .map_err(String::from)?;
        state.watcher.suppress_paths(&written);
        rep
    };
    let snapshot = state.build_dashboard().map_err(String::from)?;
    Ok(BatchActionResponse { report, snapshot })
}

#[tauri::command]
pub fn list_backups(
    state: State<'_, AppState>,
    scope_id: String,
) -> Result<Vec<BackupEntry>, String> {
    let scope = if scope_id.is_empty() {
        CANONICAL_SCOPE_ID
    } else {
        scope_id.as_str()
    };
    list_scope_backups(&state.data_dir, scope).map_err(Into::into)
}

#[tauri::command]
pub fn preview_backup(
    state: State<'_, AppState>,
    scope_id: String,
    backup_id: String,
) -> Result<BackupPreview, String> {
    let cfg = state
        .config
        .lock()
        .map_err(|_| "读取配置锁失败".to_string())?
        .clone();
    sync_ops::preview_backup(&state.data_dir, &cfg, &scope_id, &backup_id).map_err(Into::into)
}

#[tauri::command]
pub fn restore_backup(
    state: State<'_, AppState>,
    scope_id: String,
    backup_id: String,
) -> Result<DashboardSnapshot, String> {
    let cfg = state
        .config
        .lock()
        .map_err(|_| "读取配置锁失败".to_string())?
        .clone();
    let written = sync_ops::restore_backup(&state.data_dir, &cfg, &scope_id, &backup_id)
        .map_err(String::from)?;
    state.watcher.suppress_paths(&[written]);
    state.build_dashboard().map_err(Into::into)
}

#[tauri::command]
pub fn update_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    canonical_path: String,
    theme: ThemeMode,
    external_editor: String,
    proxy_config: Option<ProxyConfig>,
) -> Result<DashboardSnapshot, String> {
    let trimmed_canonical = canonical_path.trim();
    if trimmed_canonical.is_empty() {
        return Err("权威文本路径不能为空".to_string());
    }
    let resolved_canonical = expand_user_path(trimmed_canonical).map_err(String::from)?;

    let validated_proxy = if let Some(mut p) = proxy_config {
        if p.mode == ProxyMode::Custom {
            let trimmed = p.url.trim().to_string();
            if trimmed.is_empty() {
                return Err("请输入代理地址，或切换为系统代理 / 直连".to_string());
            }
            p.url = proxy::validate_proxy_url(&trimmed)?;
        } else {
            p.url = p.url.trim().to_string();
        }
        Some(p)
    } else {
        None
    };

    let mut cfg = state
        .config
        .lock()
        .map_err(|_| "读取配置锁失败".to_string())?;

    for target in &cfg.targets {
        if let Ok(tp) = expand_user_path(&target.path) {
            if paths_refer_same_file(&resolved_canonical, &tp) {
                return Err(format!(
                    "权威源路径与现有投影目标「{}」冲突，禁止指向同一文件",
                    target.name
                ));
            }
        }
    }

    cfg.canonical_path = trimmed_canonical.to_string();
    cfg.theme = theme;
    cfg.external_editor = external_editor.trim().to_string();
    if let Some(p) = validated_proxy {
        cfg.proxy = p;
    }
    state.persist_and_rewatch(&cfg).map_err(String::from)?;
    drop(cfg);

    crate::apply_window_theme(&app, theme);
    state.build_dashboard().map_err(Into::into)
}

#[tauri::command]
pub fn open_in_editor(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<(), String> {
    let resolved = expand_user_path(&path).map_err(String::from)?;
    if !resolved.exists() {
        return Err(format!("文件尚不存在: {}", resolved.display()));
    }
    let editor = state
        .config
        .lock()
        .map_err(|_| "读取配置锁失败".to_string())?
        .external_editor
        .clone();

    if !editor.trim().is_empty() {
        spawn_external_editor(editor.trim(), &resolved)?;
        return Ok(());
    }

    app.opener()
        .open_path(resolved.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| format!("无法用系统默认应用打开文件: {}", e))
}

#[tauri::command]
pub fn open_in_explorer(app: AppHandle, path: String) -> Result<(), String> {
    let resolved = expand_user_path(&path).map_err(String::from)?;
    if resolved.is_file() {
        app.opener()
            .reveal_item_in_dir(&resolved)
            .map_err(|e| format!("无法在资源管理器定位文件: {}", e))
    } else if resolved.is_dir() {
        app.opener()
            .open_path(resolved.to_string_lossy().to_string(), None::<&str>)
            .map_err(|e| format!("无法打开目录: {}", e))
    } else if let Some(parent) = resolved.parent() {
        if parent.is_dir() {
            return app
                .opener()
                .open_path(parent.to_string_lossy().to_string(), None::<&str>)
                .map_err(|e| format!("无法打开上级目录: {}", e));
        }
        Err(format!("路径与父目录均不存在: {}", resolved.display()))
    } else {
        Err(format!("路径不存在: {}", resolved.display()))
    }
}

fn spawn_external_editor(editor_cmd: &str, file_path: &Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        // Support `code`, `notepad`, or absolute `.exe` paths seamlessly on Windows.
        if editor_cmd.eq_ignore_ascii_case("code") {
            if Command::new("code.cmd").arg(file_path).spawn().is_ok() {
                return Ok(());
            }
        }
        Command::new(editor_cmd)
            .arg(file_path)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("启动外部编辑器「{}」失败: {}", editor_cmd, e))
    }
    #[cfg(not(target_os = "windows"))]
    {
        Command::new(editor_cmd)
            .arg(file_path)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("启动外部编辑器「{}」失败: {}", editor_cmd, e))
    }
}
