import { invoke } from '@tauri-apps/api/core';
import type {
  AppUpdateStatus,
  BackupEntry,
  BackupPreview,
  BatchActionResponse,
  CanonicalDocument,
  DashboardSnapshot,
  InsertPosition,
  ManagedBlockMarkers,
  PresetProbe,
  ProxyConfig,
  SyncMode,
  SyncStatus,
  TargetDiffResult,
  ThemeMode,
} from '@/types/rules';

export const CANONICAL_SCOPE_ID = '_canonical';
export const EVENT_RULES_CHANGED = 'rules:changed';

export const api = {
  getDashboard: () => invoke<DashboardSnapshot>('get_dashboard'),
  getPresets: () => invoke<PresetProbe[]>('get_presets'),
  getCanonicalContent: () => invoke<CanonicalDocument>('get_canonical_content'),
  saveCanonicalContent: (content: string) =>
    invoke<DashboardSnapshot>('save_canonical_content', { content }),
  completeOnboarding: (importFromPath: string | null, presetIds: string[]) =>
    invoke<DashboardSnapshot>('complete_onboarding', { importFromPath, presetIds }),
  addPresetTargets: (presetIds: string[]) =>
    invoke<DashboardSnapshot>('add_preset_targets', { presetIds }),
  addCustomTarget: (payload: {
    name: string;
    path: string;
    mode: SyncMode;
    markers?: ManagedBlockMarkers | null;
  }) => invoke<DashboardSnapshot>('add_custom_target', payload),
  addDirectoryRule: (payload: {
    name: string;
    rootDir: string;
    dirPattern: string;
    filename: string;
    defaultMode: SyncMode;
    markers?: ManagedBlockMarkers | null;
  }) => invoke<DashboardSnapshot>('add_directory_rule', payload),
  updateTargetOptions: (payload: {
    targetId: string;
    mode?: SyncMode;
    markers?: ManagedBlockMarkers;
    ignored?: boolean;
    enabled?: boolean;
  }) => invoke<DashboardSnapshot>('update_target_options', payload),
  removeTarget: (targetId: string, removeRuleId?: string | null) =>
    invoke<DashboardSnapshot>('remove_target', {
      targetId,
      removeRuleId: removeRuleId ?? null,
    }),
  restoreRuleSubdirs: (ruleId: string, subdir: string | null) =>
    invoke<DashboardSnapshot>('restore_rule_subdirs', {
      ruleId,
      subdir,
    }),
  reorderSidebarItems: (itemIds: string[], ruleId?: string | null) =>
    invoke<DashboardSnapshot>('reorder_sidebar_items', {
      itemIds,
      ruleId: ruleId ?? null,
    }),
  getTargetDiff: (targetId: string) =>
    invoke<TargetDiffResult>('get_target_diff', { targetId }),
  pushTarget: (targetId: string, allowCreate = false) =>
    invoke<DashboardSnapshot>('push_target', { targetId, allowCreate }),
  pushAllSafe: () => invoke<BatchActionResponse>('push_all_safe'),
  initManagedBlock: (targetId: string, position: InsertPosition) =>
    invoke<DashboardSnapshot>('init_managed_block', { targetId, position }),
  writeBackTarget: (targetId: string, cascadePushOthers: boolean) =>
    invoke<BatchActionResponse>('write_back_target', { targetId, cascadePushOthers }),
  resolveConflict: (targetId: string, mergedText: string, pushOthers: boolean) =>
    invoke<BatchActionResponse>('resolve_conflict', {
      targetId,
      mergedText,
      pushOthers,
    }),
  listBackups: (scopeId: string) => invoke<BackupEntry[]>('list_backups', { scopeId }),
  previewBackup: (scopeId: string, backupId: string) =>
    invoke<BackupPreview>('preview_backup', { scopeId, backupId }),
  restoreBackup: (scopeId: string, backupId: string) =>
    invoke<DashboardSnapshot>('restore_backup', { scopeId, backupId }),
  updateSettings: (payload: {
    canonicalPath: string;
    theme: ThemeMode;
    externalEditor: string;
    proxyConfig?: ProxyConfig;
  }) => invoke<DashboardSnapshot>('update_settings', payload),
  openInEditor: (path: string) => invoke<void>('open_in_editor', { path }),
  openInExplorer: (path: string) => invoke<void>('open_in_explorer', { path }),

  detectSystemProxy: () => invoke<string | null>('detect_system_proxy'),
  getAppUpdateState: () => invoke<AppUpdateStatus>('get_app_update_state'),
  consumePostUpdateNotice: () => invoke<string | null>('consume_post_update_notice'),
  checkAppUpdate: () => invoke<AppUpdateStatus>('check_app_update'),
  startAppUpdateDownload: () => invoke<void>('start_app_update_download'),
  cancelAppUpdate: () => invoke<AppUpdateStatus>('cancel_app_update'),
  applyAppUpdate: () => invoke<void>('apply_app_update'),
  skipAppUpdateVersion: (version: string) =>
    invoke<AppUpdateStatus>('skip_app_update_version', { version }),
  exportStagedWindowsUpdate: () => invoke<string>('export_staged_windows_update'),
  saveUpdateSettings: (autoCheck: boolean) =>
    invoke<void>('save_update_settings', { autoCheck }),
  relaunchAsAdmin: () => invoke<void>('relaunch_as_admin'),
};

export interface StatusMeta {
  label: string;
  shortLabel: string;
  dotClass: string;
  badgeClass: string;
  needsAttention: boolean;
}

export const STATUS_META: Record<SyncStatus, StatusMeta> = {
  synced: {
    label: '已同步',
    shortLabel: '一致',
    dotClass: 'bg-emerald-500',
    badgeClass:
      'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300',
    needsAttention: false,
  },
  source_ahead: {
    label: '源已更新',
    shortLabel: '待推送',
    dotClass: 'bg-[#007AFF] dark:bg-[#0A84FF]',
    badgeClass:
      'bg-[#007AFF]/12 text-[#0066D6] dark:bg-[#0A84FF]/18 dark:text-[#66B2FF]',
    needsAttention: true,
  },
  target_modified: {
    label: '副本已修改',
    shortLabel: '待回写',
    dotClass: 'bg-amber-500',
    badgeClass:
      'bg-amber-500/14 text-amber-700 dark:bg-amber-400/16 dark:text-amber-300',
    needsAttention: true,
  },
  conflict: {
    label: '双向冲突',
    shortLabel: '冲突',
    dotClass: 'bg-rose-500',
    badgeClass: 'bg-rose-500/14 text-rose-700 dark:bg-rose-400/16 dark:text-rose-300',
    needsAttention: true,
  },
  unbaselined: {
    label: '首次差异',
    shortLabel: '待选基准',
    dotClass: 'bg-violet-500',
    badgeClass:
      'bg-violet-500/14 text-violet-700 dark:bg-violet-400/16 dark:text-violet-300',
    needsAttention: true,
  },
  missing: {
    label: '文件缺失',
    shortLabel: '缺失',
    dotClass: 'bg-slate-400 dark:bg-slate-500',
    badgeClass: 'bg-slate-500/12 text-slate-600 dark:bg-slate-400/14 dark:text-slate-300',
    needsAttention: true,
  },
  marker_missing: {
    label: '未插入受管标记',
    shortLabel: '未标记',
    dotClass: 'bg-orange-500',
    badgeClass:
      'bg-orange-500/14 text-orange-700 dark:bg-orange-400/16 dark:text-orange-300',
    needsAttention: true,
  },
  marker_broken: {
    label: '受管标记损坏',
    shortLabel: '标记损坏',
    dotClass: 'bg-rose-600',
    badgeClass: 'bg-rose-600/16 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300',
    needsAttention: true,
  },
  unreadable: {
    label: '无法读取',
    shortLabel: '异常',
    dotClass: 'bg-rose-600',
    badgeClass: 'bg-rose-600/16 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300',
    needsAttention: true,
  },
};

export function formatBytes(bytes?: number | null): string {
  if (bytes == null) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatDateTime(iso?: string | null): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function actionLabel(action: string): string {
  const map: Record<string, string> = {
    push: '推送前快照',
    write_back: '回写前快照',
    conflict_merge: '冲突合并前',
    init_block: '插入受管区块前',
    edit: '保存权威源前',
    pre_restore: '回滚前自动保留',
  };
  return map[action] ?? action;
}
