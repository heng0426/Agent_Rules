import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpToLine,
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  FilePlus2,
  FolderOpen,
  GitMerge,
  History,
  Layers,
  Send,
  Trash2,
  Upload,
} from 'lucide-react';
import { GlassButton } from '@/components/liquid-glass/glass-button';
import {
  GlassButtonGroup,
  GlassButtonGroupItem,
  GlassButtonGroupSeparator,
} from '@/components/liquid-glass/glass-button-group';
import { GlassTabs } from '@/components/liquid-glass/glass-tabs';
import { ConflictMergePane } from '@/components/ConflictMergePane';
import { DiffViewer } from '@/components/DiffViewer';
import { STATUS_META, formatBytes, formatDateTime } from '@/lib/api';
import type { InsertPosition, ResolvedTarget, SyncMode, TargetDiffResult } from '@/types/rules';

interface TargetDetailPaneProps {
  target: ResolvedTarget | null;
  diff: TargetDiffResult | null;
  loadingDiff: boolean;
  busy: boolean;
  onPush: (targetId: string, allowCreate: boolean) => void;
  onRequestWriteBack: (target: ResolvedTarget) => void;
  onInitManagedBlock: (targetId: string, position: InsertPosition) => void;
  onResolveConflict: (targetId: string, mergedText: string, pushOthers: boolean) => void;
  onToggleMode: (targetId: string, mode: SyncMode) => void;
  onToggleIgnored: (targetId: string, ignored: boolean) => void;
  onRemoveTarget: (target: ResolvedTarget) => void;
  onOpenBackups: (scopeId: string, title: string) => void;
  onOpenEditor: (path: string) => void;
  onOpenExplorer: (path: string) => void;
}

export function TargetDetailPane({
  target,
  diff,
  loadingDiff,
  busy,
  onPush,
  onRequestWriteBack,
  onInitManagedBlock,
  onResolveConflict,
  onToggleMode,
  onToggleIgnored,
  onRemoveTarget,
  onOpenBackups,
  onOpenEditor,
  onOpenExplorer,
}: TargetDetailPaneProps) {
  const [mergeMode, setMergeMode] = useState(false);

  useEffect(() => {
    setMergeMode(false);
  }, [target?.id]);

  if (!target) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-[13px] text-[#1D1D1F]/45 dark:text-[#F3F5F9]/45">
        在左侧选择一个投影副本以查看校验状态与 Diff
      </div>
    );
  }

  const meta = STATUS_META[target.status];
  const isRuleItem = target.sourceKind.kind === 'directory_rule';

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-hidden p-4">
      {/* Header card */}
      <div className="shrink-0 rounded-2xl border border-black/[0.07] bg-white/76 px-4 py-3 dark:border-white/[0.08] dark:bg-[#151A23]/82">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate text-[15px] font-semibold tracking-tight text-[#1D1D1F] dark:text-[#F3F5F9]">
                {target.name}
              </h2>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${meta.badgeClass}`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${meta.dotClass}`} />
                {meta.label}
              </span>
              {target.hasBom && (
                <span className="rounded-full bg-amber-500/14 px-2 py-0.5 text-[10.5px] text-amber-700 dark:text-amber-300">
                  含 UTF-8 BOM
                </span>
              )}
              {target.lineEnding && (
                <span className="rounded-full bg-black/[0.05] px-2 py-0.5 font-mono-code text-[10.5px] uppercase text-[#1D1D1F]/60 dark:bg-white/[0.07] dark:text-[#F3F5F9]/60">
                  {target.lineEnding}
                </span>
              )}
            </div>

            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono-code text-[11.5px] text-[#1D1D1F]/55 dark:text-[#F3F5F9]/55">
              <span className="truncate" title={target.resolvedPath}>
                {target.resolvedPath}
              </span>
              {target.fileSize != null && (
                <span className="tabular-nums">{formatBytes(target.fileSize)}</span>
              )}
              {target.targetHash && (
                <span className="tabular-nums">#{target.targetHash.slice(0, 8)}</span>
              )}
              {target.lastSyncedAt && (
                <span className="font-sans">
                  上次同步 {formatDateTime(target.lastSyncedAt)}
                </span>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <GlassTabs<SyncMode>
              aria-label="投影模式"
              size="sm"
              value={target.mode}
              onValueChange={(m) => onToggleMode(target.id, m)}
              highlightClassName="bg-white dark:bg-[#232A38]"
              options={[
                { value: 'full_file', label: '整文件' },
                { value: 'managed_block', label: '受管区块', icon: <Layers /> },
              ]}
            />

            <GlassButtonGroup size="sm" material="clear" aria-label="副本快捷操作">
              <GlassButtonGroupItem
                onClick={() => onOpenEditor(target.resolvedPath)}
                disabled={target.status === 'missing'}
                title="外部编辑器打开"
                aria-label="外部编辑器打开"
                className="px-2!"
              >
                <ExternalLink />
              </GlassButtonGroupItem>
              <GlassButtonGroupItem
                onClick={() => onOpenExplorer(target.resolvedPath)}
                title="在资源管理器中定位"
                aria-label="在资源管理器中定位"
                className="px-2!"
              >
                <FolderOpen />
              </GlassButtonGroupItem>
              <GlassButtonGroupItem
                onClick={() => onOpenBackups(target.id, target.name)}
                title="快照历史与回滚"
                aria-label="快照历史与回滚"
                className="px-2!"
              >
                <History />
              </GlassButtonGroupItem>
              {isRuleItem ? (
                <GlassButtonGroupItem
                  onClick={() => onToggleIgnored(target.id, !target.ignored)}
                  title={target.ignored ? '恢复纳管此用户' : '暂时忽略此用户'}
                  aria-label={target.ignored ? '恢复纳管' : '忽略'}
                  className="px-2!"
                >
                  {target.ignored ? <Eye /> : <EyeOff />}
                </GlassButtonGroupItem>
              ) : (
                <>
                  <GlassButtonGroupSeparator />
                  <GlassButtonGroupItem
                    onClick={() => onRemoveTarget(target)}
                    title="移出管理（不删磁盘文件）"
                    aria-label="移出管理"
                    className="px-2! text-rose-600/85 hover:text-rose-600 dark:text-rose-400/85 dark:hover:text-rose-300"
                  >
                    <Trash2 />
                  </GlassButtonGroupItem>
                </>
              )}
            </GlassButtonGroup>
          </div>
        </div>

        {/* Action Strip driven by 3-point status */}
        {target.status !== 'synced' && !mergeMode && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-black/[0.06] pt-2.5 dark:border-white/[0.07]">
            <div className="min-w-0 text-[12px] text-[#1D1D1F]/70 dark:text-[#F3F5F9]/75">
              {target.statusDetail ?? statusHint(target)}
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {target.status === 'source_ahead' && (
                <GlassButton
                  size="sm"
                  material="tinted"
                  disabled={busy}
                  onClick={() => onPush(target.id, false)}
                  icon={<Send />}
                  iconPosition="start"
                  className="bg-[#007AFF] text-white dark:bg-[#0A84FF]"
                >
                  推送更新
                </GlassButton>
              )}

              {target.status === 'target_modified' && (
                <>
                  <GlassButton
                    size="sm"
                    disabled={busy}
                    onClick={() => onPush(target.id, false)}
                    icon={<Send />}
                    iconPosition="start"
                  >
                    用权威源覆盖
                  </GlassButton>
                  <GlassButton
                    size="sm"
                    material="tinted"
                    disabled={busy}
                    onClick={() => onRequestWriteBack(target)}
                    icon={<Upload />}
                    iconPosition="start"
                    className="bg-amber-500 text-white dark:bg-amber-500"
                  >
                    回写到权威源
                  </GlassButton>
                </>
              )}

              {target.status === 'unbaselined' && (
                <>
                  <GlassButton
                    size="sm"
                    disabled={busy}
                    onClick={() => onRequestWriteBack(target)}
                    icon={<Upload />}
                    iconPosition="start"
                  >
                    以此副本回写
                  </GlassButton>
                  <GlassButton
                    size="sm"
                    material="tinted"
                    disabled={busy}
                    onClick={() => onPush(target.id, false)}
                    icon={<Send />}
                    iconPosition="start"
                    className="bg-[#007AFF] text-white dark:bg-[#0A84FF]"
                  >
                    推送权威源并建基线
                  </GlassButton>
                </>
              )}

              {target.status === 'conflict' && (
                <>
                  <GlassButton
                    size="sm"
                    disabled={busy}
                    onClick={() => onPush(target.id, false)}
                    icon={<Send />}
                    iconPosition="start"
                  >
                    以权威源覆盖
                  </GlassButton>
                  <GlassButton
                    size="sm"
                    disabled={busy}
                    onClick={() => onRequestWriteBack(target)}
                    icon={<Upload />}
                    iconPosition="start"
                  >
                    以副本回写
                  </GlassButton>
                  <GlassButton
                    size="sm"
                    material="tinted"
                    disabled={busy || !diff}
                    onClick={() => setMergeMode(true)}
                    icon={<GitMerge />}
                    iconPosition="start"
                    className="bg-rose-600 text-white dark:bg-rose-500"
                  >
                    合并解决冲突
                  </GlassButton>
                </>
              )}

              {target.status === 'missing' && (
                <GlassButton
                  size="sm"
                  material="tinted"
                  disabled={busy}
                  onClick={() => onPush(target.id, true)}
                  icon={<FilePlus2 />}
                  iconPosition="start"
                  className="bg-[#007AFF] text-white dark:bg-[#0A84FF]"
                >
                  创建并同步
                </GlassButton>
              )}

              {target.status === 'marker_missing' && (
                <>
                  <GlassButton
                    size="sm"
                    disabled={busy}
                    onClick={() => onOpenEditor(target.resolvedPath)}
                    icon={<ExternalLink />}
                    iconPosition="start"
                  >
                    外部打开
                  </GlassButton>
                  <GlassButton
                    size="sm"
                    disabled={busy}
                    onClick={() => onInitManagedBlock(target.id, 'bottom')}
                    icon={<ArrowDownToLine />}
                    iconPosition="start"
                  >
                    末尾插入区块
                  </GlassButton>
                  <GlassButton
                    size="sm"
                    material="tinted"
                    disabled={busy}
                    onClick={() => onInitManagedBlock(target.id, 'top')}
                    icon={<ArrowUpToLine />}
                    iconPosition="start"
                    className="bg-[#007AFF] text-white dark:bg-[#0A84FF]"
                  >
                    顶部插入区块
                  </GlassButton>
                </>
              )}

              {(target.status === 'marker_broken' || target.status === 'unreadable') && (
                <GlassButton
                  size="sm"
                  material="tinted"
                  onClick={() => onOpenEditor(target.resolvedPath)}
                  icon={<ExternalLink />}
                  iconPosition="start"
                  className="bg-rose-600 text-white dark:bg-rose-500"
                >
                  外部打开修复
                </GlassButton>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Main Content Area */}
      {mergeMode && diff ? (
        <ConflictMergePane
          diff={diff}
          busy={busy}
          onCancel={() => setMergeMode(false)}
          onResolve={(mergedText, pushOthers) => {
            onResolveConflict(target.id, mergedText, pushOthers);
            setMergeMode(false);
          }}
        />
      ) : target.status === 'synced' ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-black/[0.07] bg-white/76 dark:border-white/[0.08] dark:bg-[#151A23]/82">
          <div className="flex shrink-0 items-center justify-between border-b border-black/[0.06] px-4 py-2.5 dark:border-white/[0.07]">
            <div className="flex items-center gap-2 text-[12.5px] font-medium text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="h-4 w-4" />
              <span>与权威文本完全一致</span>
            </div>
            {target.mode === 'managed_block' && (
              <span className="font-mono-code text-[11px] text-[#1D1D1F]/50 dark:text-[#F3F5F9]/50">
                {target.markers.startMarker} … {target.markers.endMarker}
              </span>
            )}
          </div>
          <pre className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto p-4 font-mono-code text-[12px] leading-[1.65] break-words whitespace-pre-wrap text-[#1D1D1F]/85 dark:text-[#E7ECF4]/85">
            {diff?.targetFullText ?? diff?.canonicalText ?? ''}
          </pre>
        </div>
      ) : target.status === 'marker_missing' || target.status === 'marker_broken' ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-orange-500/25 bg-white/76 dark:border-orange-400/25 dark:bg-[#151A23]/82">
          <div className="flex shrink-0 items-center gap-2 border-b border-black/[0.06] bg-orange-500/[0.08] px-4 py-2.5 text-[12.5px] text-orange-800 dark:border-white/[0.07] dark:text-orange-200">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>
              {target.status === 'marker_missing'
                ? '受管区块保护已生效：下方为原文件现有内容，插入标记后原有记忆将逐字节保留。'
                : target.statusDetail}
            </span>
          </div>
          <pre className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto p-4 font-mono-code text-[12px] leading-[1.65] break-words whitespace-pre-wrap text-[#1D1D1F]/85 dark:text-[#E7ECF4]/85">
            {diff?.targetFullText ?? ''}
          </pre>
        </div>
      ) : target.status === 'missing' ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-black/[0.07] bg-white/76 dark:border-white/[0.08] dark:bg-[#151A23]/82">
          <div className="shrink-0 border-b border-black/[0.06] px-4 py-2.5 text-[12px] text-[#1D1D1F]/60 dark:border-white/[0.07] dark:text-[#F3F5F9]/60">
            预览即将写入的权威文本（点击上方「创建并同步」才会落盘）
          </div>
          <pre className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto p-4 font-mono-code text-[12px] leading-[1.65] break-words whitespace-pre-wrap text-[#1D1D1F]/80 dark:text-[#E7ECF4]/80">
            {diff?.canonicalText ?? ''}
          </pre>
        </div>
      ) : target.status === 'unreadable' ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-2xl border border-rose-500/25 bg-white/76 p-8 text-center dark:bg-[#151A23]/82">
          <AlertTriangle className="h-7 w-7 text-rose-500" />
          <div className="text-[13.5px] font-medium text-rose-700 dark:text-rose-300">
            {target.statusDetail ?? '无法读取目标文件'}
          </div>
        </div>
      ) : loadingDiff || !diff ? (
        <div className="flex flex-1 items-center justify-center rounded-2xl border border-black/[0.07] bg-white/70 text-[12.5px] text-[#1D1D1F]/50 dark:border-white/[0.08] dark:bg-[#151A23]/75 dark:text-[#F3F5F9]/50">
          正在计算 Diff...
        </div>
      ) : (
        <DiffViewer
          leftTitle="权威文本（真相源）"
          rightTitle={`${target.name}（${target.mode === 'managed_block' ? '受管区块' : '整文件'}）`}
          rows={diff.rows}
          hunkIndices={diff.hunkIndices}
          addedLines={diff.addedLines}
          removedLines={diff.removedLines}
          outsideBefore={diff.outsideBefore}
          outsideAfter={diff.outsideAfter}
        />
      )}
    </section>
  );
}

function statusHint(target: ResolvedTarget): string {
  switch (target.status) {
    case 'source_ahead':
      return '权威文本已有更新，当前副本无本地改动，可安全推送。';
    case 'target_modified':
      return '副本存在本地修改，权威文本未变；可回写权威源或覆盖丢弃。';
    case 'conflict':
      return '权威文本与副本自上次同步后均被修改，请选择合并或明确采纳一侧。';
    case 'unbaselined':
      return '首次比对发现内容差异，请确认以权威源或此副本建立初始基线。';
    case 'missing':
      return '磁盘上尚未存在该文件，工具不会静默创建。';
    default:
      return '';
  }
}
