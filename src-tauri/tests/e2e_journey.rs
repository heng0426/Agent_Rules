use agent_rules_lib::backup::{list_backups, CANONICAL_SCOPE_ID};
use agent_rules_lib::models::{
    AppConfig, DirectoryGlobRule, InsertPosition, SingleFileTarget, SyncMode, SyncStateStore,
    SyncStatus,
};
use agent_rules_lib::state_machine::{
    evaluate_target, expand_all_targets, make_rule_instance_id, read_canonical_state,
};
use agent_rules_lib::sync_ops;
use std::fs;
use tempfile::tempdir;

#[test]
fn full_end_to_end_multi_agent_projection_writeback_conflict_and_rollback_journey() {
    let tmp = tempdir().unwrap();
    let home = tmp.path().join("home");
    let data_dir = tmp.path().join("HengSwDoc").join("Agent_Rules");
    fs::create_dir_all(&data_dir).unwrap();

    // 1. Prepare realistic local agent files mirroring real machine drift
    let gemini_file = home.join(".gemini").join("AGENTS.md");
    let codex_file = home.join(".codex").join("AGENTS.md");
    let dsh_file = home.join(".dsh").join("AGENTS.md");
    let claude_file = home.join(".claude").join("CLAUDE.md");
    let wb_root = home.join(".workbuddy");
    let wb_u1_dir = wb_root.join("user-2affba5a-1100-463f-ad68-e1a41fe7ab48-personal");
    let wb_u2_dir = wb_root.join("user-88aa99bb-0000-0000-0000-000000000000-work");
    let wb_cache = wb_root.join("cache");

    for d in [
        gemini_file.parent().unwrap(),
        codex_file.parent().unwrap(),
        dsh_file.parent().unwrap(),
        &wb_u1_dir,
        &wb_u2_dir,
        &wb_cache,
    ] {
        fs::create_dir_all(d).unwrap();
    }

    let v1_rules = "# AGENTS.md（权威规则 v1）\r\n\r\n- 原则一：先思考再动手\r\n- 原则二：简单优先\r\n";
    let old_rules = "# AGENTS.md（旧版）\n\n- 旧原则\n";
    let wb_u1_memory = "# WorkBuddy 个人记忆\n\n- 常用目录：D:\\Develop\n- 偏好中文回复\n";

    fs::write(&gemini_file, v1_rules).unwrap();
    fs::write(&codex_file, old_rules).unwrap();
    fs::write(&dsh_file, old_rules).unwrap();
    fs::write(wb_u1_dir.join("MEMORY.md"), wb_u1_memory).unwrap();

    // 2. Import gemini_file into standalone canonical source
    let canonical_file = data_dir.join("AGENTS.md");
    fs::copy(&gemini_file, &canonical_file).unwrap();

    let mut config = AppConfig::with_default_canonical(canonical_file.to_string_lossy().to_string());
    config.targets.extend([
        SingleFileTarget {
            id: "preset:antigravity".into(),
            name: "Antigravity".into(),
            path: gemini_file.to_string_lossy().to_string(),
            mode: SyncMode::FullFile,
            markers: None,
            enabled: true,
            preset_id: Some("antigravity".into()),
        },
        SingleFileTarget {
            id: "preset:codex".into(),
            name: "Codex".into(),
            path: codex_file.to_string_lossy().to_string(),
            mode: SyncMode::FullFile,
            markers: None,
            enabled: true,
            preset_id: Some("codex".into()),
        },
        SingleFileTarget {
            id: "preset:dsh".into(),
            name: "DeepSeek Harness".into(),
            path: dsh_file.to_string_lossy().to_string(),
            mode: SyncMode::FullFile,
            markers: None,
            enabled: true,
            preset_id: Some("dsh".into()),
        },
        SingleFileTarget {
            id: "preset:claude_code".into(),
            name: "Claude Code".into(),
            path: claude_file.to_string_lossy().to_string(),
            mode: SyncMode::FullFile,
            markers: None,
            enabled: true,
            preset_id: Some("claude_code".into()),
        },
    ]);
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

    let mut state = SyncStateStore::default();
    let status_of = |cfg: &AppConfig, st: &SyncStateStore, id: &str| {
        let (ci, cp, _, cn) = read_canonical_state(&cfg.canonical_path).unwrap();
        let spec = expand_all_targets(cfg)
            .into_iter()
            .find(|s| s.id == id)
            .unwrap();
        evaluate_target(&spec, &cp, ci.normalized_hash.as_deref(), cn.as_deref(), st)
            .resolved
            .status
    };

    let wb_u1_id = make_rule_instance_id(
        "preset:workbuddy",
        "user-2affba5a-1100-463f-ad68-e1a41fe7ab48-personal",
    );
    let wb_u2_id = make_rule_instance_id(
        "preset:workbuddy",
        "user-88aa99bb-0000-0000-0000-000000000000-work",
    );

    // 3. Initial verification
    assert_eq!(expand_all_targets(&config).len(), 6);
    assert_eq!(status_of(&config, &state, "preset:antigravity"), SyncStatus::Synced);
    assert_eq!(status_of(&config, &state, "preset:codex"), SyncStatus::Unbaselined);
    assert_eq!(status_of(&config, &state, "preset:dsh"), SyncStatus::Unbaselined);
    assert_eq!(status_of(&config, &state, "preset:claude_code"), SyncStatus::Missing);
    assert_eq!(status_of(&config, &state, &wb_u1_id), SyncStatus::MarkerMissing);
    assert_eq!(status_of(&config, &state, &wb_u2_id), SyncStatus::Missing);

    // 4. Establish initial baselines cleanly
    sync_ops::push_target(&data_dir, &config, &mut state, "preset:antigravity", false).unwrap();
    sync_ops::push_target(&data_dir, &config, &mut state, "preset:codex", false).unwrap();
    sync_ops::push_target(&data_dir, &config, &mut state, "preset:dsh", false).unwrap();
    // Missing Claude Code requires allow_create = true
    assert!(sync_ops::push_target(&data_dir, &config, &mut state, "preset:claude_code", false).is_err());
    sync_ops::push_target(&data_dir, &config, &mut state, "preset:claude_code", true).unwrap();

    // WorkBuddy u1 refuses full overwrite and safely inserts managed block at top
    assert!(sync_ops::push_target(&data_dir, &config, &mut state, &wb_u1_id, false).is_err());
    sync_ops::init_managed_block(&data_dir, &config, &mut state, &wb_u1_id, InsertPosition::Top)
        .unwrap();
    let u1_after_init = fs::read_to_string(wb_u1_dir.join("MEMORY.md")).unwrap();
    assert!(u1_after_init.ends_with(wb_u1_memory));

    // Dynamic 3rd WorkBuddy user appears later
    let wb_u3_dir = wb_root.join("user-ccdd1122-0000-0000-0000-000000000000-studio");
    fs::create_dir_all(&wb_u3_dir).unwrap();
    assert_eq!(expand_all_targets(&config).len(), 7);

    // 5. Modify CLAUDE.md AND dsh/AGENTS.md locally -> Write back CLAUDE.md with cascade!
    let claude_v2 = "# AGENTS.md（权威规则 v2）\n\n- 原则一：先思考再动手\n- 原则二：简单优先\n- 原则三：来自 Claude 的新规则\n";
    let dsh_local = "# AGENTS.md（权威规则 v1）\n\n- 原则一：先思考再动手\n- 原则二：简单优先\n- DSH 独有本地补充\n";
    fs::write(&claude_file, claude_v2).unwrap();
    fs::write(&dsh_file, dsh_local).unwrap();

    assert_eq!(
        status_of(&config, &state, "preset:claude_code"),
        SyncStatus::TargetModified
    );
    assert_eq!(
        status_of(&config, &state, "preset:dsh"),
        SyncStatus::TargetModified
    );

    let (wb_report, _) =
        sync_ops::write_back_target(&data_dir, &config, &mut state, "preset:claude_code", true)
            .unwrap();

    // Antigravity, Codex, WorkBuddy u1 were clean -> safely pushed!
    assert_eq!(wb_report.pushed.len(), 3);
    // dsh (Conflict), WorkBuddy u2 (Missing), WorkBuddy u3 (Missing) -> safely skipped!
    assert_eq!(wb_report.skipped.len(), 3);
    assert_eq!(status_of(&config, &state, "preset:dsh"), SyncStatus::Conflict);
    // Verify dsh local edit was NOT clobbered and WorkBuddy u1 personal memory is STILL intact!
    assert!(fs::read_to_string(&dsh_file)
        .unwrap()
        .contains("DSH 独有本地补充"));
    let u1_after_cascade = fs::read_to_string(wb_u1_dir.join("MEMORY.md")).unwrap();
    assert!(u1_after_cascade.contains("来自 Claude 的新规则"));
    assert!(u1_after_cascade.ends_with(wb_u1_memory));

    // 6. Diff check + Conflict resolution with fan-out
    let dsh_diff = sync_ops::build_target_diff(&config, &state, "preset:dsh").unwrap();
    assert!(!dsh_diff.hunk_indices.is_empty());
    assert!(dsh_diff.baseline_text.is_some());

    let merged_v3 = "# AGENTS.md（权威规则 v3 合并）\n\n- 原则一：先思考再动手\n- 原则二：简单优先\n- 原则三：来自 Claude 的新规则\n- 原则四：保留 DSH 本地补充\n";
    let (merge_report, _) =
        sync_ops::resolve_conflict(&data_dir, &config, &mut state, "preset:dsh", merged_v3, true)
            .unwrap();
    // Pushed to Antigravity, Codex, Claude Code, WorkBuddy u1
    assert_eq!(merge_report.pushed.len(), 4);
    assert_eq!(status_of(&config, &state, "preset:dsh"), SyncStatus::Synced);
    assert_eq!(status_of(&config, &state, "preset:codex"), SyncStatus::Synced);
    assert_eq!(status_of(&config, &state, &wb_u1_id), SyncStatus::Synced);

    // 7. Backup preview & reversible rollback of canonical source
    let canonical_backups = list_backups(&data_dir, CANONICAL_SCOPE_ID).unwrap();
    assert!(canonical_backups.len() >= 2);
    let oldest_backup = canonical_backups.last().unwrap();
    let preview =
        sync_ops::preview_backup(&data_dir, &config, CANONICAL_SCOPE_ID, &oldest_backup.id)
            .unwrap();
    assert!(preview.backup_text.contains("权威规则 v1"));

    sync_ops::restore_backup(&data_dir, &config, CANONICAL_SCOPE_ID, &oldest_backup.id).unwrap();
    assert!(fs::read_to_string(&canonical_file)
        .unwrap()
        .contains("权威规则 v1"));
    // Rollback creates its own `pre_restore` snapshot
    let after_restore_backups = list_backups(&data_dir, CANONICAL_SCOPE_ID).unwrap();
    assert_eq!(after_restore_backups.len(), canonical_backups.len() + 1);
    assert_eq!(after_restore_backups[0].action, "pre_restore");
}
