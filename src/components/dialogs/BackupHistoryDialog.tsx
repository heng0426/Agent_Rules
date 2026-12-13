import { useEffect, useRef, useState } from 'react';
import { History, RotateCcw } from 'lucide-react';
import { GlassButton } from '@/components/liquid-glass/glass-button';
import {
  GlassDialog,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogTitle,
} from '@/components/liquid-glass/glass-dialog';
import { DiffViewer } from '@/components/DiffViewer';
import { actionLabel, api, formatBytes, formatDateTime } from '@/lib/api';
import type { BackupEntry, BackupPreview } from '@/types/rules';

interface BackupHistoryDialogProps {
  scope: { scopeId: string; title: string } | null;
  busy: boolean;
  onClose: () => void;
  onRestore: (scopeId: string, backupId: string) => Promise<void>;
}

export function BackupHistoryDialog({
  scope,
  busy,
  onClose,
  onRestore,
}: BackupHistoryDialogProps) {
  const lastScopeRef = useRef<{ scopeId: string; title: string } | null>(null);
  if (scope) {
    lastScopeRef.current = scope;
  }
  const active = scope ?? lastScopeRef.current;

  const [entries, setEntries] = useState<BackupEntry[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [preview, setPreview] = useState<BackupPreview | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!scope) return;
    setLoading(true);
    setPreview(null);
    setSelectedId(null);
    void api
      .listBackups(scope.scopeId)
      .then((list) => {
        setEntries(list);
        if (list.length > 0) {
          setSelectedId(list[0].id);
        }
      })
      .finally(() => setLoading(false));
  }, [scope]);

  useEffect(() => {
    if (!scope || !selectedId) {
      setPreview(null);
      return;
    }
    let cancelled = false;
    void api
      .previewBackup(scope.scopeId, selectedId)
      .then((res) => {
        if (!cancelled) setPreview(res);
      })
      .catch(() => {
        if (!cancelled) setPreview(null);
      });
    return () => {
      cancelled = true;
    };
  }, [scope, selectedId]);

  return (
    <GlassDialog
      open={Boolean(scope)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <GlassDialogContent className="w-[min(54rem,calc(100%-2rem))]!">
        <GlassDialogTitle>
          快照历史 · {active?.title ?? ''}
        </GlassDialogTitle>
        <GlassDialogDescription>
          按目标滚动保留最近 20 份覆写前快照；回滚前同样自动备份当前版本，可随时撤销。
        </GlassDialogDescription>

        <div className="mt-3 flex h-[54vh] min-h-[280px] gap-3 overflow-hidden">
          {/* Left snapshot list */}
          <div className="w-[230px] shrink-0 space-y-1.5 overflow-x-hidden overflow-y-auto rounded-2xl border border-black/[0.07] bg-black/[0.02] p-2 dark:border-white/[0.07] dark:bg-white/[0.025]">
            {loading ? (
              <div className="py-10 text-center text-[12px] opacity-50">读取快照中...</div>
            ) : entries.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-1.5 py-12 text-center text-[12px] opacity-50">
                <History className="h-5 w-5" />
                <span>暂无历史快照</span>
              </div>
            ) : (
              entries.map((item) => {
                const selected = item.id === selectedId;
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-glass-pick=""
                    onClick={() => setSelectedId(item.id)}
                    className={[
                      'flex w-full flex-col gap-0.5 rounded-xl px-2.5 py-2 text-left transition-colors',
                      selected
                        ? 'bg-[#007AFF]/14 ring-1 ring-[#007AFF]/40 dark:bg-[#0A84FF]/18'
                        : 'hover:bg-black/[0.04] dark:hover:bg-white/[0.05]',
                    ].join(' ')}
                  >
                    <div className="text-[12px] font-medium">
                      {actionLabel(item.action)}
                    </div>
                    <div className="flex items-center justify-between text-[10.5px] tabular-nums opacity-60">
                      <span>{formatDateTime(item.createdAt)}</span>
                      <span>{formatBytes(item.size)}</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {/* Right Diff preview (Current vs Backup) */}
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            {preview ? (
              <DiffViewer
                leftTitle="当前文件"
                rightTitle={`快照 (${formatDateTime(preview.entry.createdAt)})`}
                rows={preview.rows}
                hunkIndices={preview.hunkIndices}
                addedLines={preview.addedLines}
                removedLines={preview.removedLines}
                compact
              />
            ) : (
              <div className="flex flex-1 items-center justify-center rounded-2xl border border-black/[0.07] text-[12px] opacity-50 dark:border-white/[0.08]">
                {entries.length === 0 ? '执行推送、回写或保存后将自动生成快照' : '选择左侧快照查看差异'}
              </div>
            )}
          </div>
        </div>

        <GlassDialogFooter>
          <GlassButton
            size="lg"
            material="tinted"
            onClick={onClose}
            disabled={busy}
            className="border border-black/[0.08] bg-[#EEF1F6] text-[#1D1D1F] dark:border-white/[0.12] dark:bg-[#2A3140] dark:text-[#F3F5F9]"
          >
            关闭
          </GlassButton>
          <GlassButton
            size="lg"
            material="tinted"
            disabled={busy || !active || !selectedId}
            icon={<RotateCcw />}
            iconPosition="start"
            onClick={async () => {
              if (!active || !selectedId) return;
              await onRestore(active.scopeId, selectedId);
              onClose();
            }}
            className="bg-[#007AFF] text-white dark:bg-[#0A84FF]"
          >
            回滚到此快照
          </GlassButton>
        </GlassDialogFooter>
      </GlassDialogContent>
    </GlassDialog>
  );
}
