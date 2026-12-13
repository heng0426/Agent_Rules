use crate::backup::{create_backup, read_backup_bytes, CANONICAL_SCOPE_ID};
use crate::diff_engine::compute_diff;
use crate::managed_block::{insert_managed_block, render_block, replace_managed_block};
use crate::models::{
    ActionOutcome, AppConfig, AppError, BackupPreview, BatchSyncReport, InsertPosition, LineEnding,
    SyncMode, SyncStateStore, SyncStatus, TargetBaseline, TargetDiffResult,
};
use crate::normalize::{
    decode_utf8, detect_line_ending, format_with_line_ending, normalize_for_compare, sha256_hex,
};
use crate::paths::{expand_user_path, paths_refer_same_file};
use crate::state_machine::{
    evaluate_target, expand_all_targets, read_canonical_state, ExpandedTargetSpec,
};
use crate::storage::{atomic_write_bytes, save_state};
use chrono::Local;
use std::fs;
use std::path::{Path, PathBuf};

fn find_spec(config: &AppConfig, target_id: &str) -> Result<ExpandedTargetSpec, AppError> {
    expand_all_targets(config)
        .into_iter()
        .find(|s| s.id == target_id)
        .ok_or_else(|| AppError::NotFound(format!("未找到投影目标 {}", target_id)))
}

fn record_baseline(
    state: &mut SyncStateStore,
    target_id: &str,
    norm_text: &str,
    action: &str,
) {
    let hash = sha256_hex(norm_text);
    state.baselines.insert(
        target_id.to_string(),
        TargetBaseline {
            normalized_hash: hash,
            baseline_text: norm_text.to_string(),
            last_synced_at: Local::now().to_rfc3339(),
            last_action: action.to_string(),
        },
    );
}

pub fn build_target_diff(
    config: &AppConfig,
    state: &SyncStateStore,
    target_id: &str,
) -> Result<TargetDiffResult, AppError> {
    let (canonical_info, canonical_path, _, canonical_norm_opt) =
        read_canonical_state(&config.canonical_path)?;
    let canonical_norm = canonical_norm_opt.unwrap_or_default();
    let spec = find_spec(config, target_id)?;
    let evaluated = evaluate_target(
        &spec,
        &canonical_path,
        canonical_info.normalized_hash.as_deref(),
        if canonical_info.exists {
            Some(canonical_norm.as_str())
        } else {
            None
        },
        state,
    );

    let baseline_text = state
        .baselines
        .get(target_id)
        .map(|b| b.baseline_text.clone());

    let computed = match evaluated.managed_text_norm.as_deref() {
        Some(target_norm) => compute_diff(&canonical_norm, target_norm),
        None => compute_diff(&canonical_norm, ""),
    };

    Ok(TargetDiffResult {
        target: evaluated.resolved,
        canonical_text: canonical_norm,
        target_managed_text: evaluated.managed_text_norm,
        target_full_text: evaluated.full_text,
        baseline_text,
        outside_before: evaluated.outside_before,
        outside_after: evaluated.outside_after,
        rows: computed.rows,
        hunk_indices: computed.hunk_indices,
        added_lines: computed.added_lines,
        removed_lines: computed.removed_lines,
    })
}

/// Push canonical content to a single projection target.
/// Returns paths written (for watcher self-write suppression).
pub fn push_target(
    data_dir: &Path,
    config: &AppConfig,
    state: &mut SyncStateStore,
    target_id: &str,
    allow_create: bool,
) -> Result<Vec<PathBuf>, AppError> {
    let (canonical_info, canonical_path, _, canonical_norm_opt) =
        read_canonical_state(&config.canonical_path)?;
    if !canonical_info.exists {
        return Err(AppError::Validation("权威文本尚未创建，无法推送".to_string()));
    }
    let canonical_norm = canonical_norm_opt.unwrap_or_default();
    let spec = find_spec(config, target_id)?;

    if paths_refer_same_file(&spec.resolved_path, &canonical_path) {
        return Err(AppError::Validation("目标路径与权威源相同，已阻止自环写入".to_string()));
    }

    let exists = spec.resolved_path.exists();
    if !exists && !allow_create {
        return Err(AppError::Validation(
            "目标文件不存在，请使用「创建并同步」显式创建".to_string(),
        ));
    }

    let next_content = if exists {
        let old_bytes = fs::read(&spec.resolved_path)?;
        let (old_text, _) = decode_utf8(&old_bytes)?;
        let target_ending = detect_line_ending(&old_text);
        let rendered = match spec.mode {
            SyncMode::FullFile => format_with_line_ending(&canonical_norm, target_ending),
            SyncMode::ManagedBlock => {
                replace_managed_block(&old_text, &canonical_norm, &spec.markers, target_ending)?
            }
        };
        create_backup(data_dir, &spec.id, "push", &old_bytes)?;
        rendered
    } else {
        match spec.mode {
            SyncMode::FullFile => format_with_line_ending(&canonical_norm, LineEnding::Lf),
            SyncMode::ManagedBlock => render_block(&canonical_norm, &spec.markers, LineEnding::Lf),
        }
    };

    atomic_write_bytes(&spec.resolved_path, next_content.as_bytes(), allow_create)?;
    record_baseline(state, &spec.id, &canonical_norm, "push");
    save_state(data_dir, state)?;

    Ok(vec![spec.resolved_path])
}

/// Push canonical content ONLY to enabled, non-ignored targets in `SourceAhead` state.
/// Never silently creates missing files or overwrites locally modified / conflicted / unmarked files.
pub fn push_all_safe(
    data_dir: &Path,
    config: &AppConfig,
    state: &mut SyncStateStore,
) -> Result<(BatchSyncReport, Vec<PathBuf>), AppError> {
    let (canonical_info, canonical_path, _, canonical_norm_opt) =
        read_canonical_state(&config.canonical_path)?;
    if !canonical_info.exists {
        return Err(AppError::Validation("权威文本尚未创建，无法批量推送".to_string()));
    }
    let canonical_norm = canonical_norm_opt.unwrap_or_default();
    let specs = expand_all_targets(config);
    let mut report = BatchSyncReport::default();
    let mut written_paths = Vec::new();

    for spec in specs {
        if !spec.enabled || spec.ignored {
            continue;
        }
        let evaluated = evaluate_target(
            &spec,
            &canonical_path,
            canonical_info.normalized_hash.as_deref(),
            Some(canonical_norm.as_str()),
            state,
        );
        match evaluated.resolved.status {
            SyncStatus::SourceAhead => match push_target(data_dir, config, state, &spec.id, false) {
                Ok(mut paths) => {
                    written_paths.append(&mut paths);
                    report.pushed.push(ActionOutcome {
                        target_id: spec.id,
                        target_name: spec.name,
                        status: "pushed".to_string(),
                        message: "已安全同步".to_string(),
                    });
                }
                Err(err) => {
                    report.failed.push(ActionOutcome {
                        target_id: spec.id,
                        target_name: spec.name,
                        status: "failed".to_string(),
                        message: err.to_string(),
                    });
                }
            },
            SyncStatus::Synced => {}
            other => {
                report.skipped.push(ActionOutcome {
                    target_id: spec.id,
                    target_name: spec.name,
                    status: format!("{:?}", other),
                    message: skip_reason(other).to_string(),
                });
            }
        }
    }

    Ok((report, written_paths))
}

fn skip_reason(status: SyncStatus) -> &'static str {
    match status {
        SyncStatus::TargetModified => "存在本地修改，已跳过保护",
        SyncStatus::Conflict => "存在双向冲突，已跳过保护",
        SyncStatus::Unbaselined => "首次差异未确认基准，已跳过",
        SyncStatus::Missing => "目标文件缺失，需显式创建",
        SyncStatus::MarkerMissing => "缺少受管区块标记，已拒绝整文件覆盖",
        SyncStatus::MarkerBroken => "受管区块标记损坏，需人工修复",
        SyncStatus::Unreadable => "目标不可读或路径异常",
        SyncStatus::Synced | SyncStatus::SourceAhead => "",
    }
}

/// Insert managed block markers into an existing unmarked file without clobbering existing content.
pub fn init_managed_block(
    data_dir: &Path,
    config: &AppConfig,
    state: &mut SyncStateStore,
    target_id: &str,
    position: InsertPosition,
) -> Result<Vec<PathBuf>, AppError> {
    let (canonical_info, canonical_path, _, canonical_norm_opt) =
        read_canonical_state(&config.canonical_path)?;
    if !canonical_info.exists {
        return Err(AppError::Validation("权威文本尚未创建，无法插入受管区块".to_string()));
    }
    let canonical_norm = canonical_norm_opt.unwrap_or_default();
    let spec = find_spec(config, target_id)?;

    if spec.mode != SyncMode::ManagedBlock {
        return Err(AppError::Validation("当前目标不是受管区块模式".to_string()));
    }
    if paths_refer_same_file(&spec.resolved_path, &canonical_path) {
        return Err(AppError::Validation("目标路径与权威源相同".to_string()));
    }
    if !spec.resolved_path.exists() {
        return push_target(data_dir, config, state, target_id, true);
    }

    let old_bytes = fs::read(&spec.resolved_path)?;
    let (old_text, _) = decode_utf8(&old_bytes)?;
    let ending = detect_line_ending(&old_text);
    let next_content =
        insert_managed_block(&old_text, &canonical_norm, &spec.markers, position, ending)?;

    create_backup(data_dir, &spec.id, "init_block", &old_bytes)?;
    atomic_write_bytes(&spec.resolved_path, next_content.as_bytes(), false)?;
    record_baseline(state, &spec.id, &canonical_norm, "init_block");
    save_state(data_dir, state)?;

    Ok(vec![spec.resolved_path])
}

/// Write back a projection target's managed content into the canonical source.
/// When `cascade_push_others` is true, safely pushes to other conflict-free (`SourceAhead`) targets
/// while automatically skipping any target with local modifications or missing markers.
pub fn write_back_target(
    data_dir: &Path,
    config: &AppConfig,
    state: &mut SyncStateStore,
    target_id: &str,
    cascade_push_others: bool,
) -> Result<(BatchSyncReport, Vec<PathBuf>), AppError> {
    let (canonical_info, canonical_path, canonical_raw_opt, canonical_norm_opt) =
        read_canonical_state(&config.canonical_path)?;
    let spec = find_spec(config, target_id)?;
    let evaluated = evaluate_target(
        &spec,
        &canonical_path,
        canonical_info.normalized_hash.as_deref(),
        canonical_norm_opt.as_deref(),
        state,
    );

    let target_managed_norm = evaluated.managed_text_norm.ok_or_else(|| {
        AppError::Validation(format!(
            "当前目标处于 {:?} 状态，无法提取可回写内容",
            evaluated.resolved.status
        ))
    })?;

    // Preserve canonical line ending (default LF) and backup existing canonical before overwrite.
    let canonical_ending = canonical_raw_opt
        .as_deref()
        .map(detect_line_ending)
        .unwrap_or(LineEnding::Lf);
    if canonical_path.exists() {
        let old_canonical = fs::read(&canonical_path)?;
        create_backup(data_dir, CANONICAL_SCOPE_ID, "write_back", &old_canonical)?;
    }

    let formatted = format_with_line_ending(&target_managed_norm, canonical_ending);
    atomic_write_bytes(&canonical_path, formatted.as_bytes(), true)?;
    record_baseline(state, &spec.id, &target_managed_norm, "write_back");
    save_state(data_dir, state)?;

    let mut written_paths = vec![canonical_path];
    let report = if cascade_push_others {
        let (batch, mut pushed_paths) = push_all_safe(data_dir, config, state)?;
        written_paths.append(&mut pushed_paths);
        batch
    } else {
        BatchSyncReport::default()
    };

    Ok((report, written_paths))
}

/// Resolve a conflict by saving user-merged text to canonical AND syncing the target (plus optional safe fan-out).
pub fn resolve_conflict(
    data_dir: &Path,
    config: &AppConfig,
    state: &mut SyncStateStore,
    target_id: &str,
    merged_text: &str,
    push_others: bool,
) -> Result<(BatchSyncReport, Vec<PathBuf>), AppError> {
    let (_, canonical_path, canonical_raw_opt, _) = read_canonical_state(&config.canonical_path)?;
    let spec = find_spec(config, target_id)?;
    let merged_norm = normalize_for_compare(merged_text);

    // 1. Update canonical with backup
    let canonical_ending = canonical_raw_opt
        .as_deref()
        .map(detect_line_ending)
        .unwrap_or(LineEnding::Lf);
    if canonical_path.exists() {
        let old_canonical = fs::read(&canonical_path)?;
        create_backup(data_dir, CANONICAL_SCOPE_ID, "conflict_merge", &old_canonical)?;
    }
    let formatted_canonical = format_with_line_ending(&merged_norm, canonical_ending);
    atomic_write_bytes(&canonical_path, formatted_canonical.as_bytes(), true)?;

    // 2. Update target with backup and record baseline
    let mut written_paths = vec![canonical_path];
    let mut target_written = push_target(data_dir, config, state, &spec.id, true)?;
    written_paths.append(&mut target_written);
    record_baseline(state, &spec.id, &merged_norm, "conflict_resolved");
    save_state(data_dir, state)?;

    let report = if push_others {
        let (batch, mut pushed_paths) = push_all_safe(data_dir, config, state)?;
        written_paths.append(&mut pushed_paths);
        batch
    } else {
        BatchSyncReport::default()
    };

    Ok((report, written_paths))
}

/// Save canonical file edits from the in-app editor (backs up existing canonical before overwrite).
pub fn save_canonical_content(
    data_dir: &Path,
    config: &AppConfig,
    new_content: &str,
) -> Result<PathBuf, AppError> {
    let (_, canonical_path, canonical_raw_opt, _) = read_canonical_state(&config.canonical_path)?;
    let ending = canonical_raw_opt
        .as_deref()
        .map(detect_line_ending)
        .unwrap_or(LineEnding::Lf);

    if canonical_path.exists() {
        let old_bytes = fs::read(&canonical_path)?;
        let (old_text, _) = decode_utf8(&old_bytes)?;
        if normalize_for_compare(&old_text) != normalize_for_compare(new_content) {
            create_backup(data_dir, CANONICAL_SCOPE_ID, "edit", &old_bytes)?;
        }
    }

    let formatted = format_with_line_ending(new_content, ending);
    atomic_write_bytes(&canonical_path, formatted.as_bytes(), true)?;
    Ok(canonical_path)
}

pub fn preview_backup(
    data_dir: &Path,
    config: &AppConfig,
    scope_id: &str,
    backup_id: &str,
) -> Result<BackupPreview, AppError> {
    let (entry, backup_bytes) = read_backup_bytes(data_dir, scope_id, backup_id)?;
    let (backup_text_raw, _) = decode_utf8(&backup_bytes)?;
    let backup_norm = normalize_for_compare(&backup_text_raw);

    let target_path = resolve_scope_file_path(config, scope_id)?;
    let current_norm = if target_path.exists() {
        let cur_bytes = fs::read(&target_path)?;
        let (cur_raw, _) = decode_utf8(&cur_bytes)?;
        normalize_for_compare(&cur_raw)
    } else {
        String::new()
    };

    let diff = compute_diff(&current_norm, &backup_norm);
    Ok(BackupPreview {
        entry,
        backup_text: backup_norm,
        current_text: current_norm,
        rows: diff.rows,
        hunk_indices: diff.hunk_indices,
        added_lines: diff.added_lines,
        removed_lines: diff.removed_lines,
    })
}

pub fn restore_backup(
    data_dir: &Path,
    config: &AppConfig,
    scope_id: &str,
    backup_id: &str,
) -> Result<PathBuf, AppError> {
    let (_, backup_bytes) = read_backup_bytes(data_dir, scope_id, backup_id)?;
    let target_path = resolve_scope_file_path(config, scope_id)?;

    if target_path.exists() {
        let cur_bytes = fs::read(&target_path)?;
        create_backup(data_dir, scope_id, "pre_restore", &cur_bytes)?;
    }

    atomic_write_bytes(&target_path, &backup_bytes, true)?;
    Ok(target_path)
}

fn resolve_scope_file_path(config: &AppConfig, scope_id: &str) -> Result<PathBuf, AppError> {
    if scope_id == CANONICAL_SCOPE_ID {
        expand_user_path(&config.canonical_path)
    } else {
        Ok(find_spec(config, scope_id)?.resolved_path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backup::list_backups;
    use crate::models::{DirectoryGlobRule, SingleFileTarget};
    use crate::state_machine::make_rule_instance_id;
    use tempfile::tempdir;

    fn setup_env() -> (tempfile::TempDir, PathBuf, AppConfig, SyncStateStore) {
        let tmp = tempdir().unwrap();
        let data_dir = tmp.path().join("data");
        fs::create_dir_all(&data_dir).unwrap();
        let canonical = data_dir.join("AGENTS.md");
        fs::write(&canonical, "# Global Rules\n\n- Rule 1\n- Rule 2\n").unwrap();

        let config = AppConfig::with_default_canonical(canonical.to_string_lossy().to_string());
        (tmp, data_dir, config, SyncStateStore::default())
    }

    #[test]
    fn three_point_state_machine_full_lifecycle_and_crlf_preservation() {
        let (tmp, data_dir, mut config, mut state) = setup_env();
        let codex_path = tmp.path().join("codex").join("AGENTS.md");
        fs::create_dir_all(codex_path.parent().unwrap()).unwrap();
        // Existing CRLF file with old content -> Unbaselined
        fs::write(&codex_path, "# Old Codex\r\n- Old\r\n").unwrap();

        config.targets.push(SingleFileTarget {
            id: "preset:codex".into(),
            name: "Codex".into(),
            path: codex_path.to_string_lossy().to_string(),
            mode: SyncMode::FullFile,
            markers: None,
            enabled: true,
            preset_id: Some("codex".into()),
        });

        let check = |cfg: &AppConfig, st: &SyncStateStore| {
            let (ci, cp, _, cn) = read_canonical_state(&cfg.canonical_path).unwrap();
            let spec = find_spec(cfg, "preset:codex").unwrap();
            evaluate_target(&spec, &cp, ci.normalized_hash.as_deref(), cn.as_deref(), st)
                .resolved
                .status
        };

        assert_eq!(check(&config, &state), SyncStatus::Unbaselined);

        // Push -> Synced, preserves CRLF, creates backup of old codex file
        push_target(&data_dir, &config, &mut state, "preset:codex", false).unwrap();
        assert_eq!(check(&config, &state), SyncStatus::Synced);
        let written = fs::read_to_string(&codex_path).unwrap();
        assert!(written.contains("\r\n"), "should preserve target CRLF");
        assert_eq!(list_backups(&data_dir, "preset:codex").unwrap().len(), 1);

        // Only CRLF / trailing blank lines differ -> still Synced!
        fs::write(&codex_path, "# Global Rules\n\n- Rule 1\n- Rule 2\n\n\n").unwrap();
        assert_eq!(check(&config, &state), SyncStatus::Synced);

        // Edit canonical -> SourceAhead
        save_canonical_content(&data_dir, &config, "# Global Rules\n\n- Rule 1\n- Rule 2\n- Rule 3\n")
            .unwrap();
        assert_eq!(check(&config, &state), SyncStatus::SourceAhead);

        // Safe batch push updates SourceAhead
        let (report, _) = push_all_safe(&data_dir, &config, &mut state).unwrap();
        assert_eq!(report.pushed.len(), 1);
        assert_eq!(check(&config, &state), SyncStatus::Synced);

        // Edit target locally -> TargetModified
        fs::write(&codex_path, "# Global Rules\n\n- Rule 1\n- Rule 2\n- Rule 3\n- Codex Tip\n")
            .unwrap();
        assert_eq!(check(&config, &state), SyncStatus::TargetModified);

        // Also edit canonical -> Conflict
        save_canonical_content(
            &data_dir,
            &config,
            "# Global Rules\n\n- Rule 1\n- Rule 2\n- Rule 3\n- Canonical Tip\n",
        )
        .unwrap();
        assert_eq!(check(&config, &state), SyncStatus::Conflict);

        // Resolve conflict
        resolve_conflict(
            &data_dir,
            &config,
            &mut state,
            "preset:codex",
            "# Global Rules\n\n- Rule 1\n- Merged\n",
            false,
        )
        .unwrap();
        assert_eq!(check(&config, &state), SyncStatus::Synced);
    }

    #[test]
    fn write_back_cascade_pushes_clean_targets_and_protects_modified_targets() {
        let (tmp, data_dir, mut config, mut state) = setup_env();
        let a_path = tmp.path().join("a.md");
        let b_path = tmp.path().join("b.md");
        let c_path = tmp.path().join("c.md");

        for (id, name, p) in [
            ("t:a", "Target A", &a_path),
            ("t:b", "Target B", &b_path),
            ("t:c", "Target C", &c_path),
        ] {
            config.targets.push(SingleFileTarget {
                id: id.into(),
                name: name.into(),
                path: p.to_string_lossy().to_string(),
                mode: SyncMode::FullFile,
                markers: None,
                enabled: true,
                preset_id: None,
            });
            push_target(&data_dir, &config, &mut state, id, true).unwrap();
        }

        // Modify A (to write back) AND modify C locally (must be protected!)
        fs::write(&a_path, "# Global Rules\n\n- From A\n").unwrap();
        fs::write(&c_path, "# Global Rules\n\n- Local C edit\n").unwrap();

        let (report, _) = write_back_target(&data_dir, &config, &mut state, "t:a", true).unwrap();
        assert_eq!(report.pushed.len(), 1);
        assert_eq!(report.pushed[0].target_id, "t:b");
        assert_eq!(report.skipped.len(), 1);
        assert_eq!(report.skipped[0].target_id, "t:c");

        // Verify canonical and B got A's change, while C was NOT clobbered!
        assert!(fs::read_to_string(&config.canonical_path)
            .unwrap()
            .contains("From A"));
        assert!(fs::read_to_string(&b_path).unwrap().contains("From A"));
        assert!(fs::read_to_string(&c_path)
            .unwrap()
            .contains("Local C edit"));
    }

    #[test]
    fn workbuddy_dynamic_multi_user_discovery_managed_block_and_ignore() {
        let (tmp, data_dir, mut config, mut state) = setup_env();
        let wb_root = tmp.path().join(".workbuddy");
        let u1_dir = wb_root.join("user-2affba5a-1100-463f-ad68-e1a41fe7ab48-personal");
        let u2_dir = wb_root.join("user-9911aa22-0000-0000-0000-000000000000-work");
        let cache_dir = wb_root.join("cache");
        fs::create_dir_all(&u1_dir).unwrap();
        fs::create_dir_all(&u2_dir).unwrap();
        fs::create_dir_all(&cache_dir).unwrap();

        // u1 has existing personal memories WITHOUT markers
        let u1_mem = u1_dir.join("MEMORY.md");
        fs::write(&u1_mem, "# My Personal Memory\n- Prefer dark theme\n").unwrap();
        // u2 has NO MEMORY.md yet

        config.directory_rules.push(DirectoryGlobRule {
            id: "preset:workbuddy".into(),
            name: "WorkBuddy".into(),
            root_dir: wb_root.to_string_lossy().to_string(),
            dir_pattern: "user-*".into(),
            filename: "MEMORY.md".into(),
            default_mode: SyncMode::ManagedBlock,
            markers: None,
            enabled: true,
            preset_id: Some("workbuddy".into()),
            ignored_subdirs: Vec::new(),
            excluded_subdirs: Vec::new(),
            subdir_order: Vec::new(),
            mode_overrides: Default::default(),
        });

        let expanded = expand_all_targets(&config);
        assert_eq!(expanded.len(), 2, "must discover both user-* dirs and ignore cache");

        let u1_id = make_rule_instance_id(
            "preset:workbuddy",
            "user-2affba5a-1100-463f-ad68-e1a41fe7ab48-personal",
        );
        let u2_id = make_rule_instance_id(
            "preset:workbuddy",
            "user-9911aa22-0000-0000-0000-000000000000-work",
        );

        let (ci, cp, _, cn) = read_canonical_state(&config.canonical_path).unwrap();
        let u1_eval = evaluate_target(
            &find_spec(&config, &u1_id).unwrap(),
            &cp,
            ci.normalized_hash.as_deref(),
            cn.as_deref(),
            &state,
        );
        assert_eq!(u1_eval.resolved.status, SyncStatus::MarkerMissing);

        // Plain push MUST refuse to overwrite unmarked MEMORY.md
        assert!(push_target(&data_dir, &config, &mut state, &u1_id, false).is_err());

        // Safe init at Top preserves personal memory verbatim!
        init_managed_block(&data_dir, &config, &mut state, &u1_id, InsertPosition::Top).unwrap();
        let u1_after = fs::read_to_string(&u1_mem).unwrap();
        assert!(u1_after.contains("<!-- AGENT_RULES:START -->"));
        assert!(u1_after.contains("# Global Rules"));
        assert!(u1_after.ends_with("# My Personal Memory\n- Prefer dark theme\n"));

        // u2 is Missing until explicitly created
        let u2_eval = evaluate_target(
            &find_spec(&config, &u2_id).unwrap(),
            &cp,
            ci.normalized_hash.as_deref(),
            cn.as_deref(),
            &state,
        );
        assert_eq!(u2_eval.resolved.status, SyncStatus::Missing);
        push_target(&data_dir, &config, &mut state, &u2_id, true).unwrap();
        assert!(u2_dir.join("MEMORY.md").exists());

        // New user directory added later is discovered dynamically!
        let u3_dir = wb_root.join("user-55667788-0000-0000-0000-000000000000-extra");
        fs::create_dir_all(&u3_dir).unwrap();
        assert_eq!(expand_all_targets(&config).len(), 3);

        // Ignore u2 and verify push_all_safe skips it
        config.directory_rules[0]
            .ignored_subdirs
            .push("user-9911aa22-0000-0000-0000-000000000000-work".into());
        save_canonical_content(&data_dir, &config, "# Global Rules\n\n- Updated v2\n").unwrap();
        let (report, _) = push_all_safe(&data_dir, &config, &mut state).unwrap();
        assert_eq!(report.pushed.len(), 1);
        assert_eq!(report.pushed[0].target_id, u1_id);
        assert!(fs::read_to_string(&u1_mem).unwrap().contains("Updated v2"));
        assert!(fs::read_to_string(&u1_mem)
            .unwrap()
            .ends_with("# My Personal Memory\n- Prefer dark theme\n"));
        assert!(!fs::read_to_string(u2_dir.join("MEMORY.md"))
            .unwrap()
            .contains("Updated v2"));

        // Exclude u3 (single-user removal without touching disk) and verify restore works
        config.directory_rules[0]
            .excluded_subdirs
            .push("user-55667788-0000-0000-0000-000000000000-extra".into());
        assert_eq!(expand_all_targets(&config).len(), 2);
        assert!(u3_dir.exists(), "excluding a user must never delete disk directory");

        config.directory_rules[0].excluded_subdirs.clear();
        assert_eq!(expand_all_targets(&config).len(), 3);

        // Verify custom subdir_order and top-level sidebar_order
        config.directory_rules[0].subdir_order = vec![
            "user-55667788-0000-0000-0000-000000000000-extra".into(),
            "user-9911aa22-0000-0000-0000-000000000000-work".into(),
            "user-2affba5a-1100-463f-ad68-e1a41fe7ab48-personal".into(),
        ];
        let ordered = expand_all_targets(&config);
        assert!(ordered[0].id.ends_with("-extra"));
        assert!(ordered[1].id.ends_with("-work"));
        assert!(ordered[2].id.ends_with("-personal"));
    }

    #[test]
    fn blocks_self_loop_and_restores_backup_reversibly() {
        let (_tmp, data_dir, mut config, mut state) = setup_env();
        let canonical = PathBuf::from(&config.canonical_path);
        config.targets.push(SingleFileTarget {
            id: "self".into(),
            name: "Self".into(),
            path: config.canonical_path.clone(),
            mode: SyncMode::FullFile,
            markers: None,
            enabled: true,
            preset_id: None,
        });
        assert!(push_target(&data_dir, &config, &mut state, "self", false).is_err());

        // Save new canonical -> creates backup -> restore brings original back and leaves pre_restore snapshot
        save_canonical_content(&data_dir, &config, "# Changed Canonical\n").unwrap();
        let backups = list_backups(&data_dir, CANONICAL_SCOPE_ID).unwrap();
        assert_eq!(backups.len(), 1);

        restore_backup(&data_dir, &config, CANONICAL_SCOPE_ID, &backups[0].id).unwrap();
        assert!(fs::read_to_string(&canonical).unwrap().contains("- Rule 1"));
        assert_eq!(list_backups(&data_dir, CANONICAL_SCOPE_ID).unwrap().len(), 2);
    }
}
