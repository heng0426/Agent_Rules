use crate::diff_engine::count_diff_lines;
use crate::managed_block::{parse_managed_block, ManagedBlockParse};
use crate::models::{
    AppConfig, AppError, CanonicalInfo, LineEnding, ManagedBlockMarkers, ResolvedTarget, SyncMode,
    SyncStateStore, SyncStatus, TargetSourceKind,
};
use crate::normalize::{
    count_lines, decode_utf8, detect_line_ending, normalize_for_compare, sha256_hex,
};
use crate::paths::{
    expand_user_path, friendly_subdir_label, paths_refer_same_file, shorten_display_path,
    wildcard_match,
};
use chrono::{DateTime, Local};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct ExpandedTargetSpec {
    pub id: String,
    pub name: String,
    pub resolved_path: PathBuf,
    pub source_kind: TargetSourceKind,
    pub mode: SyncMode,
    pub markers: ManagedBlockMarkers,
    pub enabled: bool,
    pub ignored: bool,
}

#[derive(Debug, Clone)]
pub struct EvaluatedTarget {
    pub resolved: ResolvedTarget,
    pub full_text: Option<String>,
    pub managed_text_norm: Option<String>,
    pub outside_before: Option<String>,
    pub outside_after: Option<String>,
}

pub fn make_rule_instance_id(rule_id: &str, subdir_name: &str) -> String {
    format!("rule:{}:{}", rule_id, subdir_name)
}

pub fn expand_all_targets(config: &AppConfig) -> Vec<ExpandedTargetSpec> {
    let mut top_ids: Vec<String> = Vec::with_capacity(config.targets.len() + config.directory_rules.len());
    for id in &config.sidebar_order {
        if !top_ids.contains(id)
            && (config.targets.iter().any(|t| &t.id == id)
                || config.directory_rules.iter().any(|r| &r.id == id))
        {
            top_ids.push(id.clone());
        }
    }
    for t in &config.targets {
        if !top_ids.contains(&t.id) {
            top_ids.push(t.id.clone());
        }
    }
    for r in &config.directory_rules {
        if !top_ids.contains(&r.id) {
            top_ids.push(r.id.clone());
        }
    }

    let mut specs = Vec::new();

    for top_id in top_ids {
        if let Some(t) = config.targets.iter().find(|t| t.id == top_id) {
            let resolved_path = match expand_user_path(&t.path) {
                Ok(p) => p,
                Err(_) => PathBuf::from(&t.path),
            };
            specs.push(ExpandedTargetSpec {
                id: t.id.clone(),
                name: t.name.clone(),
                resolved_path,
                source_kind: TargetSourceKind::SingleFile,
                mode: t.mode,
                markers: t.markers.clone().unwrap_or_default(),
                enabled: t.enabled,
                ignored: false,
            });
            continue;
        }

        let Some(rule) = config.directory_rules.iter().find(|r| r.id == top_id) else {
            continue;
        };
        let Ok(root) = expand_user_path(&rule.root_dir) else {
            continue;
        };
        if !root.is_dir() {
            continue;
        }
        let Ok(entries) = fs::read_dir(&root) else {
            continue;
        };

        let mut subdirs: Vec<(String, PathBuf)> = entries
            .filter_map(|e| e.ok())
            .filter_map(|e| {
                let p = e.path();
                if !p.is_dir() {
                    return None;
                }
                let name = e.file_name().to_string_lossy().to_string();
                let excluded = rule
                    .excluded_subdirs
                    .iter()
                    .any(|s| s.eq_ignore_ascii_case(&name));
                if !excluded && wildcard_match(&rule.dir_pattern, &name) {
                    Some((name, p))
                } else {
                    None
                }
            })
            .collect();

        subdirs.sort_by(|a, b| {
            let ia = rule
                .subdir_order
                .iter()
                .position(|s| s.eq_ignore_ascii_case(&a.0));
            let ib = rule
                .subdir_order
                .iter()
                .position(|s| s.eq_ignore_ascii_case(&b.0));
            match (ia, ib) {
                (Some(x), Some(y)) => x.cmp(&y),
                (Some(_), None) => std::cmp::Ordering::Less,
                (None, Some(_)) => std::cmp::Ordering::Greater,
                (None, None) => a.0.to_lowercase().cmp(&b.0.to_lowercase()),
            }
        });

        for (subdir_name, subdir_path) in subdirs {
            let ignored = rule
                .ignored_subdirs
                .iter()
                .any(|s| s.eq_ignore_ascii_case(&subdir_name));
            let mode = rule
                .mode_overrides
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case(&subdir_name))
                .map(|(_, &m)| m)
                .unwrap_or(rule.default_mode);
            let file_path = subdir_path.join(&rule.filename);
            let id = make_rule_instance_id(&rule.id, &subdir_name);
            let friendly = friendly_subdir_label(&subdir_name);
            specs.push(ExpandedTargetSpec {
                id,
                name: format!("{} ({})", rule.name, friendly),
                resolved_path: file_path,
                source_kind: TargetSourceKind::DirectoryRule {
                    rule_id: rule.id.clone(),
                    rule_name: rule.name.clone(),
                    subdir_name,
                },
                mode,
                markers: rule.markers.clone().unwrap_or_default(),
                enabled: rule.enabled,
                ignored,
            });
        }
    }

    specs
}

pub fn read_canonical_state(
    canonical_path_raw: &str,
) -> Result<(CanonicalInfo, PathBuf, Option<String>, Option<String>), AppError> {
    let path = expand_user_path(canonical_path_raw)?;
    let display_path = shorten_display_path(&path);

    if !path.exists() {
        return Ok((
            CanonicalInfo {
                path: path.to_string_lossy().to_string(),
                display_path,
                exists: false,
                normalized_hash: None,
                line_ending: None,
                has_bom: false,
                size: None,
                modified_at: None,
                line_count: 0,
            },
            path,
            None,
            None,
        ));
    }

    let meta = fs::metadata(&path)?;
    if meta.is_dir() {
        return Err(AppError::Validation(format!(
            "权威源路径指向目录而非文件: {}",
            path.display()
        )));
    }
    let bytes = fs::read(&path)?;
    let (raw_text, has_bom) = decode_utf8(&bytes)?;
    let line_ending = detect_line_ending(&raw_text);
    let norm = normalize_for_compare(&raw_text);
    let hash = sha256_hex(&norm);
    let modified_at = meta
        .modified()
        .ok()
        .map(|t| DateTime::<Local>::from(t).to_rfc3339());

    Ok((
        CanonicalInfo {
            path: path.to_string_lossy().to_string(),
            display_path,
            exists: true,
            normalized_hash: Some(hash),
            line_ending: Some(line_ending),
            has_bom,
            size: Some(meta.len()),
            modified_at,
            line_count: count_lines(&norm),
        },
        path,
        Some(raw_text),
        Some(norm),
    ))
}

/// Evaluate a single target against the 3-point consistency state machine (`S` vs `B_i` vs `P_i`).
pub fn evaluate_target(
    spec: &ExpandedTargetSpec,
    canonical_path: &Path,
    canonical_hash: Option<&str>,
    canonical_norm: Option<&str>,
    state: &SyncStateStore,
) -> EvaluatedTarget {
    let baseline = state.baselines.get(&spec.id);
    let baseline_hash = baseline.map(|b| b.normalized_hash.clone());
    let last_synced_at = baseline.map(|b| b.last_synced_at.clone());
    let display_path = shorten_display_path(&spec.resolved_path);
    let resolved_path_str = spec.resolved_path.to_string_lossy().to_string();

    let make_base = |status: SyncStatus,
                     status_detail: Option<String>,
                     has_bom: bool,
                     line_ending: Option<LineEnding>,
                     target_hash: Option<String>,
                     file_size: Option<u64>,
                     modified_at: Option<String>,
                     added_lines: usize,
                     removed_lines: usize| ResolvedTarget {
        id: spec.id.clone(),
        name: spec.name.clone(),
        display_path: display_path.clone(),
        resolved_path: resolved_path_str.clone(),
        source_kind: spec.source_kind.clone(),
        mode: spec.mode,
        markers: spec.markers.clone(),
        enabled: spec.enabled,
        ignored: spec.ignored,
        status,
        status_detail,
        has_bom,
        line_ending,
        target_hash,
        baseline_hash: baseline_hash.clone(),
        last_synced_at: last_synced_at.clone(),
        file_size,
        modified_at,
        added_lines,
        removed_lines,
    };

    if paths_refer_same_file(&spec.resolved_path, canonical_path) {
        return EvaluatedTarget {
            resolved: make_base(
                SyncStatus::Unreadable,
                Some("路径与权威源相同（禁止自环投影）".to_string()),
                false,
                None,
                None,
                None,
                None,
                0,
                0,
            ),
            full_text: None,
            managed_text_norm: None,
            outside_before: None,
            outside_after: None,
        };
    }

    if !spec.resolved_path.exists() {
        return EvaluatedTarget {
            resolved: make_base(
                SyncStatus::Missing,
                None,
                false,
                None,
                None,
                None,
                None,
                0,
                0,
            ),
            full_text: None,
            managed_text_norm: None,
            outside_before: None,
            outside_after: None,
        };
    }

    let meta = match fs::metadata(&spec.resolved_path) {
        Ok(m) => m,
        Err(err) => {
            return EvaluatedTarget {
                resolved: make_base(
                    SyncStatus::Unreadable,
                    Some(format!("无法访问文件元信息: {}", err)),
                    false,
                    None,
                    None,
                    None,
                    None,
                    0,
                    0,
                ),
                full_text: None,
                managed_text_norm: None,
                outside_before: None,
                outside_after: None,
            };
        }
    };

    if meta.is_dir() {
        return EvaluatedTarget {
            resolved: make_base(
                SyncStatus::Unreadable,
                Some("目标路径是目录而非文件".to_string()),
                false,
                None,
                None,
                None,
                None,
                0,
                0,
            ),
            full_text: None,
            managed_text_norm: None,
            outside_before: None,
            outside_after: None,
        };
    }

    let file_size = Some(meta.len());
    let modified_at = meta
        .modified()
        .ok()
        .map(|t| DateTime::<Local>::from(t).to_rfc3339());

    let bytes = match fs::read(&spec.resolved_path) {
        Ok(b) => b,
        Err(err) => {
            return EvaluatedTarget {
                resolved: make_base(
                    SyncStatus::Unreadable,
                    Some(format!("读取失败: {}", err)),
                    false,
                    None,
                    None,
                    file_size,
                    modified_at,
                    0,
                    0,
                ),
                full_text: None,
                managed_text_norm: None,
                outside_before: None,
                outside_after: None,
            };
        }
    };

    let (full_text, has_bom) = match decode_utf8(&bytes) {
        Ok(v) => v,
        Err(err) => {
            return EvaluatedTarget {
                resolved: make_base(
                    SyncStatus::Unreadable,
                    Some(err.to_string()),
                    false,
                    None,
                    None,
                    file_size,
                    modified_at,
                    0,
                    0,
                ),
                full_text: None,
                managed_text_norm: None,
                outside_before: None,
                outside_after: None,
            };
        }
    };

    let line_ending = Some(detect_line_ending(&full_text));

    let (managed_raw, outside_before, outside_after) = match spec.mode {
        SyncMode::FullFile => (full_text.clone(), None, None),
        SyncMode::ManagedBlock => match parse_managed_block(&full_text, &spec.markers) {
            ManagedBlockParse::Found {
                before,
                inner,
                after,
                ..
            } => (inner, Some(before), Some(after)),
            ManagedBlockParse::Missing => {
                return EvaluatedTarget {
                    resolved: make_base(
                        SyncStatus::MarkerMissing,
                        Some("文件存在内容但尚未包含受管区块标记".to_string()),
                        has_bom,
                        line_ending,
                        None,
                        file_size,
                        modified_at,
                        0,
                        0,
                    ),
                    full_text: Some(full_text),
                    managed_text_norm: None,
                    outside_before: None,
                    outside_after: None,
                };
            }
            ManagedBlockParse::Broken { reason } => {
                return EvaluatedTarget {
                    resolved: make_base(
                        SyncStatus::MarkerBroken,
                        Some(reason),
                        has_bom,
                        line_ending,
                        None,
                        file_size,
                        modified_at,
                        0,
                        0,
                    ),
                    full_text: Some(full_text),
                    managed_text_norm: None,
                    outside_before: None,
                    outside_after: None,
                };
            }
        },
    };

    let managed_norm = normalize_for_compare(&managed_raw);
    let target_hash = sha256_hex(&managed_norm);

    let (status, added_lines, removed_lines) = match (canonical_hash, canonical_norm) {
        (Some(s_hash), Some(s_norm)) => {
            if s_hash == target_hash {
                (SyncStatus::Synced, 0, 0)
            } else {
                let (add, rem) = count_diff_lines(s_norm, &managed_norm);
                let st = match baseline_hash.as_deref() {
                    None => SyncStatus::Unbaselined,
                    Some(b_hash) => {
                        let source_changed = s_hash != b_hash;
                        let target_changed = target_hash != b_hash;
                        match (source_changed, target_changed) {
                            (true, false) => SyncStatus::SourceAhead,
                            (false, true) => SyncStatus::TargetModified,
                            (true, true) => SyncStatus::Conflict,
                            (false, false) => SyncStatus::Synced,
                        }
                    }
                };
                (st, add, rem)
            }
        }
        _ => (SyncStatus::Unbaselined, 0, 0),
    };

    EvaluatedTarget {
        resolved: make_base(
            status,
            None,
            has_bom,
            line_ending,
            Some(target_hash),
            file_size,
            modified_at,
            added_lines,
            removed_lines,
        ),
        full_text: Some(full_text),
        managed_text_norm: Some(managed_norm),
        outside_before,
        outside_after,
    }
}
