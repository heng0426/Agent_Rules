use crate::models::{
    AppConfig, DirectoryGlobRule, PresetProbe, SingleFileTarget, SyncMode,
};
use crate::normalize::{count_lines, decode_utf8};
use crate::paths::{
    expand_user_path, friendly_subdir_label, paths_refer_same_file, wildcard_match,
};
use std::fs;

#[derive(Debug, Clone, Copy)]
pub enum PresetKind {
    SingleFile {
        path: &'static str,
    },
    DirectoryGlob {
        root_dir: &'static str,
        dir_pattern: &'static str,
        filename: &'static str,
    },
}

#[derive(Debug, Clone, Copy)]
pub struct BuiltinPreset {
    pub id: &'static str,
    pub name: &'static str,
    pub kind: PresetKind,
    pub default_mode: SyncMode,
}

/// Strictly verified mainstream global agent rule paths (zero unverified guesses).
pub const BUILTIN_PRESETS: &[BuiltinPreset] = &[
    BuiltinPreset {
        id: "antigravity",
        name: "Antigravity",
        kind: PresetKind::SingleFile {
            path: "~/.gemini/AGENTS.md",
        },
        default_mode: SyncMode::FullFile,
    },
    BuiltinPreset {
        id: "codex",
        name: "OpenAI Codex CLI",
        kind: PresetKind::SingleFile {
            path: "~/.codex/AGENTS.md",
        },
        default_mode: SyncMode::FullFile,
    },
    BuiltinPreset {
        id: "dsh",
        name: "DeepSeek Harness (dsh)",
        kind: PresetKind::SingleFile {
            path: "~/.dsh/AGENTS.md",
        },
        default_mode: SyncMode::FullFile,
    },
    BuiltinPreset {
        id: "workbuddy",
        name: "WorkBuddy",
        kind: PresetKind::DirectoryGlob {
            root_dir: "~/.workbuddy",
            dir_pattern: "user-*",
            filename: "MEMORY.md",
        },
        default_mode: SyncMode::ManagedBlock,
    },
    BuiltinPreset {
        id: "claude_code",
        name: "Claude Code",
        kind: PresetKind::SingleFile {
            path: "~/.claude/CLAUDE.md",
        },
        default_mode: SyncMode::FullFile,
    },
    BuiltinPreset {
        id: "gemini_cli",
        name: "Gemini CLI",
        kind: PresetKind::SingleFile {
            path: "~/.gemini/GEMINI.md",
        },
        default_mode: SyncMode::FullFile,
    },
    BuiltinPreset {
        id: "opencode",
        name: "OpenCode",
        kind: PresetKind::SingleFile {
            path: "~/.config/opencode/AGENTS.md",
        },
        default_mode: SyncMode::FullFile,
    },
    BuiltinPreset {
        id: "windsurf",
        name: "Windsurf",
        kind: PresetKind::SingleFile {
            path: "~/.codeium/windsurf/memories/global_rules.md",
        },
        default_mode: SyncMode::FullFile,
    },
    BuiltinPreset {
        id: "copilot_cli",
        name: "GitHub Copilot CLI",
        kind: PresetKind::SingleFile {
            path: "~/.copilot/copilot-instructions.md",
        },
        default_mode: SyncMode::FullFile,
    },
    BuiltinPreset {
        id: "openclaw",
        name: "OpenClaw",
        kind: PresetKind::SingleFile {
            path: "~/.openclaw/workspace/MEMORY.md",
        },
        default_mode: SyncMode::ManagedBlock,
    },
];

pub fn find_preset(preset_id: &str) -> Option<&'static BuiltinPreset> {
    BUILTIN_PRESETS.iter().find(|p| p.id == preset_id)
}

pub fn build_target_from_preset(preset: &BuiltinPreset) -> Option<SingleFileTarget> {
    match preset.kind {
        PresetKind::SingleFile { path } => Some(SingleFileTarget {
            id: format!("preset:{}", preset.id),
            name: preset.name.to_string(),
            path: path.to_string(),
            mode: preset.default_mode,
            markers: None,
            enabled: true,
            preset_id: Some(preset.id.to_string()),
        }),
        PresetKind::DirectoryGlob { .. } => None,
    }
}

pub fn build_rule_from_preset(preset: &BuiltinPreset) -> Option<DirectoryGlobRule> {
    match preset.kind {
        PresetKind::DirectoryGlob {
            root_dir,
            dir_pattern,
            filename,
        } => Some(DirectoryGlobRule {
            id: format!("preset:{}", preset.id),
            name: preset.name.to_string(),
            root_dir: root_dir.to_string(),
            dir_pattern: dir_pattern.to_string(),
            filename: filename.to_string(),
            default_mode: preset.default_mode,
            markers: None,
            enabled: true,
            preset_id: Some(preset.id.to_string()),
            ignored_subdirs: Vec::new(),
            excluded_subdirs: Vec::new(),
            subdir_order: Vec::new(),
            mode_overrides: Default::default(),
        }),
        PresetKind::SingleFile { .. } => None,
    }
}

pub fn probe_presets(config: &AppConfig) -> Vec<PresetProbe> {
    let mut out = Vec::with_capacity(BUILTIN_PRESETS.len());

    for preset in BUILTIN_PRESETS {
        match preset.kind {
            PresetKind::SingleFile { path } => {
                let resolved = expand_user_path(path).ok();
                let already_added = config.targets.iter().any(|t| {
                    if t.preset_id.as_deref() == Some(preset.id) {
                        return true;
                    }
                    match (&resolved, expand_user_path(&t.path).ok()) {
                        (Some(a), Some(b)) => paths_refer_same_file(a, &b),
                        _ => false,
                    }
                });

                let (exists_on_disk, file_size, line_count) = match &resolved {
                    Some(p) if p.is_file() => {
                        let meta_size = fs::metadata(p).ok().map(|m| m.len());
                        let lines = fs::read(p)
                            .ok()
                            .and_then(|b| decode_utf8(&b).ok())
                            .map(|(s, _)| count_lines(&s));
                        (true, meta_size, lines)
                    }
                    _ => (false, None, None),
                };

                out.push(PresetProbe {
                    id: preset.id.to_string(),
                    name: preset.name.to_string(),
                    kind: "single_file".to_string(),
                    path_display: path.to_string(),
                    default_mode: preset.default_mode,
                    already_added,
                    exists_on_disk,
                    discovered_count: usize::from(exists_on_disk),
                    discovered_items: Vec::new(),
                    file_size,
                    line_count,
                    resolved_path: resolved
                        .map(|p| p.to_string_lossy().to_string())
                        .unwrap_or_else(|| path.to_string()),
                });
            }
            PresetKind::DirectoryGlob {
                root_dir,
                dir_pattern,
                filename,
            } => {
                let resolved = expand_user_path(root_dir).ok();
                let already_added = config.directory_rules.iter().any(|r| {
                    if r.preset_id.as_deref() == Some(preset.id) {
                        return true;
                    }
                    match (&resolved, expand_user_path(&r.root_dir).ok()) {
                        (Some(a), Some(b)) => {
                            paths_refer_same_file(a, &b)
                                && r.dir_pattern.eq_ignore_ascii_case(dir_pattern)
                                && r.filename.eq_ignore_ascii_case(filename)
                        }
                        _ => false,
                    }
                });

                let mut discovered_items = Vec::new();
                let mut root_exists = false;
                if let Some(root) = &resolved {
                    if root.is_dir() {
                        root_exists = true;
                        if let Ok(entries) = fs::read_dir(root) {
                            let mut names: Vec<String> = entries
                                .filter_map(|e| e.ok())
                                .filter(|e| e.path().is_dir())
                                .map(|e| e.file_name().to_string_lossy().to_string())
                                .filter(|name| wildcard_match(dir_pattern, name))
                                .collect();
                            names.sort_by(|a, b| a.to_lowercase().cmp(&b.to_lowercase()));
                            discovered_items = names
                                .into_iter()
                                .map(|n| friendly_subdir_label(&n))
                                .collect();
                        }
                    }
                }

                let discovered_count = discovered_items.len();
                out.push(PresetProbe {
                    id: preset.id.to_string(),
                    name: preset.name.to_string(),
                    kind: "directory_rule".to_string(),
                    path_display: format!("{}/{}/{}", root_dir, dir_pattern, filename),
                    default_mode: preset.default_mode,
                    already_added,
                    exists_on_disk: root_exists,
                    discovered_count,
                    discovered_items,
                    file_size: None,
                    line_count: None,
                    resolved_path: resolved
                        .map(|p| p.to_string_lossy().to_string())
                        .unwrap_or_else(|| root_dir.to_string()),
                });
            }
        }
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn contains_all_ten_verified_presets_including_dsh_and_workbuddy() {
        assert_eq!(BUILTIN_PRESETS.len(), 10);
        assert!(find_preset("antigravity").is_some());
        assert!(find_preset("codex").is_some());
        assert!(find_preset("dsh").is_some());
        assert!(find_preset("workbuddy").is_some());
        assert!(find_preset("claude_code").is_some());
        let wb = build_rule_from_preset(find_preset("workbuddy").unwrap()).unwrap();
        assert_eq!(wb.default_mode, SyncMode::ManagedBlock);
        assert_eq!(wb.dir_pattern, "user-*");
        assert_eq!(wb.filename, "MEMORY.md");
    }
}
