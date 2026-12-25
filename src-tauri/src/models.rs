use crate::app_update::UpdateConfig;
use crate::proxy::ProxyConfig;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use thiserror::Error;

pub const DEFAULT_START_MARKER: &str = "<!-- AGENT_RULES:START -->";
pub const DEFAULT_END_MARKER: &str = "<!-- AGENT_RULES:END -->";

#[derive(Debug, Error)]
pub enum AppError {
    #[error("路径错误: {0}")]
    Path(String),
    #[error("读写文件失败: {0}")]
    Io(String),
    #[error("数据解析失败: {0}")]
    Serde(String),
    #[error("状态校验阻止操作: {0}")]
    Validation(String),
    #[error("未找到目标: {0}")]
    NotFound(String),
}

impl From<std::io::Error> for AppError {
    fn from(err: std::io::Error) -> Self {
        Self::Io(err.to_string())
    }
}

impl From<serde_json::Error> for AppError {
    fn from(err: serde_json::Error) -> Self {
        Self::Serde(err.to_string())
    }
}

impl From<AppError> for String {
    fn from(err: AppError) -> Self {
        err.to_string()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ThemeMode {
    #[default]
    System,
    Light,
    Dark,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum SyncMode {
    #[default]
    FullFile,
    ManagedBlock,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LineEnding {
    Lf,
    Crlf,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InsertPosition {
    Top,
    Bottom,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManagedBlockMarkers {
    pub start_marker: String,
    pub end_marker: String,
}

impl Default for ManagedBlockMarkers {
    fn default() -> Self {
        Self {
            start_marker: DEFAULT_START_MARKER.to_string(),
            end_marker: DEFAULT_END_MARKER.to_string(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SingleFileTarget {
    pub id: String,
    pub name: String,
    pub path: String,
    #[serde(default)]
    pub mode: SyncMode,
    #[serde(default)]
    pub markers: Option<ManagedBlockMarkers>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub preset_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryGlobRule {
    pub id: String,
    pub name: String,
    pub root_dir: String,
    pub dir_pattern: String,
    pub filename: String,
    #[serde(default)]
    pub default_mode: SyncMode,
    #[serde(default)]
    pub markers: Option<ManagedBlockMarkers>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub preset_id: Option<String>,
    #[serde(default)]
    pub ignored_subdirs: Vec<String>,
    #[serde(default)]
    pub excluded_subdirs: Vec<String>,
    #[serde(default)]
    pub subdir_order: Vec<String>,
    #[serde(default)]
    pub mode_overrides: BTreeMap<String, SyncMode>,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    pub canonical_path: String,
    #[serde(default)]
    pub theme: ThemeMode,
    #[serde(default)]
    pub external_editor: String,
    #[serde(default)]
    pub targets: Vec<SingleFileTarget>,
    #[serde(default)]
    pub directory_rules: Vec<DirectoryGlobRule>,
    #[serde(default)]
    pub sidebar_order: Vec<String>,
    #[serde(default)]
    pub proxy: ProxyConfig,
    #[serde(default)]
    pub update: UpdateConfig,
}

impl AppConfig {
    pub fn with_default_canonical(canonical_path: String) -> Self {
        Self {
            canonical_path,
            theme: ThemeMode::System,
            external_editor: String::new(),
            targets: Vec::new(),
            directory_rules: Vec::new(),
            sidebar_order: Vec::new(),
            proxy: ProxyConfig::default(),
            update: UpdateConfig::default(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetBaseline {
    pub normalized_hash: String,
    pub baseline_text: String,
    pub last_synced_at: String,
    pub last_action: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SyncStateStore {
    #[serde(default)]
    pub baselines: BTreeMap<String, TargetBaseline>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncStatus {
    Synced,
    SourceAhead,
    TargetModified,
    Conflict,
    Unbaselined,
    Missing,
    MarkerMissing,
    MarkerBroken,
    Unreadable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TargetSourceKind {
    SingleFile,
    DirectoryRule {
        #[serde(rename = "ruleId")]
        rule_id: String,
        #[serde(rename = "ruleName")]
        rule_name: String,
        #[serde(rename = "subdirName")]
        subdir_name: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedTarget {
    pub id: String,
    pub name: String,
    pub display_path: String,
    pub resolved_path: String,
    pub source_kind: TargetSourceKind,
    pub mode: SyncMode,
    pub markers: ManagedBlockMarkers,
    pub enabled: bool,
    pub ignored: bool,
    pub status: SyncStatus,
    pub status_detail: Option<String>,
    pub has_bom: bool,
    pub line_ending: Option<LineEnding>,
    pub target_hash: Option<String>,
    pub baseline_hash: Option<String>,
    pub last_synced_at: Option<String>,
    pub file_size: Option<u64>,
    pub modified_at: Option<String>,
    pub added_lines: usize,
    pub removed_lines: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanonicalInfo {
    pub path: String,
    pub display_path: String,
    pub exists: bool,
    pub normalized_hash: Option<String>,
    pub line_ending: Option<LineEnding>,
    pub has_bom: bool,
    pub size: Option<u64>,
    pub modified_at: Option<String>,
    pub line_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardSnapshot {
    pub app_version: String,
    pub data_dir: String,
    pub config: AppConfig,
    pub canonical: CanonicalInfo,
    pub targets: Vec<ResolvedTarget>,
    pub needs_onboarding: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InlineSegment {
    pub text: String,
    pub emphasized: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DiffRowKind {
    Equal,
    Modify,
    Delete,
    Insert,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffRow {
    pub kind: DiffRowKind,
    pub left_line: Option<usize>,
    pub right_line: Option<usize>,
    pub left_segments: Vec<InlineSegment>,
    pub right_segments: Vec<InlineSegment>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetDiffResult {
    pub target: ResolvedTarget,
    pub canonical_text: String,
    pub target_managed_text: Option<String>,
    pub target_full_text: Option<String>,
    pub baseline_text: Option<String>,
    pub outside_before: Option<String>,
    pub outside_after: Option<String>,
    pub rows: Vec<DiffRow>,
    pub hunk_indices: Vec<usize>,
    pub added_lines: usize,
    pub removed_lines: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupEntry {
    pub id: String,
    pub scope_id: String,
    pub created_at: String,
    pub action: String,
    pub size: u64,
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupPreview {
    pub entry: BackupEntry,
    pub backup_text: String,
    pub current_text: String,
    pub rows: Vec<DiffRow>,
    pub hunk_indices: Vec<usize>,
    pub added_lines: usize,
    pub removed_lines: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionOutcome {
    pub target_id: String,
    pub target_name: String,
    pub status: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BatchSyncReport {
    pub pushed: Vec<ActionOutcome>,
    pub skipped: Vec<ActionOutcome>,
    pub failed: Vec<ActionOutcome>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresetProbe {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub path_display: String,
    pub default_mode: SyncMode,
    pub already_added: bool,
    pub exists_on_disk: bool,
    pub discovered_count: usize,
    pub discovered_items: Vec<String>,
    pub file_size: Option<u64>,
    pub line_count: Option<usize>,
    pub resolved_path: String,
}
