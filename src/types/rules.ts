export type ThemeMode = 'system' | 'light' | 'dark';
export type SyncMode = 'full_file' | 'managed_block';
export type LineEnding = 'lf' | 'crlf';
export type InsertPosition = 'top' | 'bottom';

export type SyncStatus =
  | 'synced'
  | 'source_ahead'
  | 'target_modified'
  | 'conflict'
  | 'unbaselined'
  | 'missing'
  | 'marker_missing'
  | 'marker_broken'
  | 'unreadable';

export interface ManagedBlockMarkers {
  startMarker: string;
  endMarker: string;
}

export interface SingleFileTarget {
  id: string;
  name: string;
  path: string;
  mode: SyncMode;
  markers?: ManagedBlockMarkers | null;
  enabled: boolean;
  presetId?: string | null;
}

export interface DirectoryGlobRule {
  id: string;
  name: string;
  rootDir: string;
  dirPattern: string;
  filename: string;
  defaultMode: SyncMode;
  markers?: ManagedBlockMarkers | null;
  enabled: boolean;
  presetId?: string | null;
  ignoredSubdirs: string[];
  excludedSubdirs: string[];
  subdirOrder: string[];
  modeOverrides: Record<string, SyncMode>;
}

export type ProxyMode = 'system' | 'custom' | 'direct';

export interface ProxyConfig {
  mode: ProxyMode;
  url: string;
}

export interface UpdateConfig {
  autoCheck: boolean;
  skippedVersion: string;
  lastCheckedAt: number;
}

export type AppUpdatePhase =
  | 'idle'
  | 'checking'
  | 'up_to_date'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'ready_to_install'
  | 'installing'
  | 'error';

export interface WindowsUpdateInfo {
  version: string;
  fileName: string;
  sha256: string;
  sizeBytes: number;
}

export interface AppUpdateStatus {
  phase: AppUpdatePhase;
  currentVersion: string;
  latestWindows: WindowsUpdateInfo | null;
  changelog: string[];
  publishedAt: string | null;
  downloadedBytes: number;
  totalBytes: number;
  speedBps: number;
  percent: number;
  stagedReady: boolean;
  canSelfReplace: boolean;
  selfReplaceBlockReason: string | null;
  lastCheckedAt: number;
  error: string | null;
  skipped: boolean;
  postUpdateNotice: string | null;
}

export interface AppConfig {
  canonicalPath: string;
  theme: ThemeMode;
  externalEditor: string;
  targets: SingleFileTarget[];
  directoryRules: DirectoryGlobRule[];
  sidebarOrder: string[];
  proxy?: ProxyConfig;
  update?: UpdateConfig;
}

export type TargetSourceKind =
  | { kind: 'single_file' }
  | {
      kind: 'directory_rule';
      ruleId: string;
      ruleName: string;
      subdirName: string;
    };

export interface ResolvedTarget {
  id: string;
  name: string;
  displayPath: string;
  resolvedPath: string;
  sourceKind: TargetSourceKind;
  mode: SyncMode;
  markers: ManagedBlockMarkers;
  enabled: boolean;
  ignored: boolean;
  status: SyncStatus;
  statusDetail?: string | null;
  hasBom: boolean;
  lineEnding?: LineEnding | null;
  targetHash?: string | null;
  baselineHash?: string | null;
  lastSyncedAt?: string | null;
  fileSize?: number | null;
  modifiedAt?: string | null;
  addedLines: number;
  removedLines: number;
}

export interface CanonicalInfo {
  path: string;
  displayPath: string;
  exists: boolean;
  normalizedHash?: string | null;
  lineEnding?: LineEnding | null;
  hasBom: boolean;
  size?: number | null;
  modifiedAt?: string | null;
  lineCount: number;
}

export interface DashboardSnapshot {
  appVersion: string;
  dataDir: string;
  config: AppConfig;
  canonical: CanonicalInfo;
  targets: ResolvedTarget[];
  needsOnboarding: boolean;
}

export interface CanonicalDocument {
  info: CanonicalInfo;
  content: string;
}

export interface InlineSegment {
  text: string;
  emphasized: boolean;
}

export type DiffRowKind = 'equal' | 'modify' | 'delete' | 'insert';

export interface DiffRow {
  kind: DiffRowKind;
  leftLine?: number | null;
  rightLine?: number | null;
  leftSegments: InlineSegment[];
  rightSegments: InlineSegment[];
}

export interface TargetDiffResult {
  target: ResolvedTarget;
  canonicalText: string;
  targetManagedText?: string | null;
  targetFullText?: string | null;
  baselineText?: string | null;
  outsideBefore?: string | null;
  outsideAfter?: string | null;
  rows: DiffRow[];
  hunkIndices: number[];
  addedLines: number;
  removedLines: number;
}

export interface BackupEntry {
  id: string;
  scopeId: string;
  createdAt: string;
  action: string;
  size: number;
  path: string;
}

export interface BackupPreview {
  entry: BackupEntry;
  backupText: string;
  currentText: string;
  rows: DiffRow[];
  hunkIndices: number[];
  addedLines: number;
  removedLines: number;
}

export interface ActionOutcome {
  targetId: string;
  targetName: string;
  status: string;
  message: string;
}

export interface BatchSyncReport {
  pushed: ActionOutcome[];
  skipped: ActionOutcome[];
  failed: ActionOutcome[];
}

export interface BatchActionResponse {
  report: BatchSyncReport;
  snapshot: DashboardSnapshot;
}

export interface PresetProbe {
  id: string;
  name: string;
  kind: 'single_file' | 'directory_rule';
  pathDisplay: string;
  defaultMode: SyncMode;
  alreadyAdded: boolean;
  existsOnDisk: boolean;
  discoveredCount: number;
  discoveredItems: string[];
  fileSize?: number | null;
  lineCount?: number | null;
  resolvedPath: string;
}

export interface WatchChangePayload {
  canonicalChanged: boolean;
  changedPaths: string[];
}
