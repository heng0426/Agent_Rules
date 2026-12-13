import { useRef } from 'react';
import { ShieldCheck, ShieldAlert } from 'lucide-react';
import { GlassButton } from '@/components/liquid-glass/glass-button';
import {
  GlassDialog,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogTitle,
} from '@/components/liquid-glass/glass-dialog';
import { STATUS_META } from '@/lib/api';
import type { ResolvedTarget } from '@/types/rules';

interface WriteBackDialogProps {
  target: ResolvedTarget | null;
  allTargets: ResolvedTarget[];
  busy: boolean;
  onClose: () => void;
  onConfirm: (targetId: string, cascadePushOthers: boolean) => void;
}

export function WriteBackDialog({
  target,
  allTargets,
  busy,
  onClose,
  onConfirm,
}: WriteBackDialogProps) {
  const lastTargetRef = useRef<ResolvedTarget | null>(null);
  if (target) {
    lastTargetRef.current = target;
  }
  const active = target ?? lastTargetRef.current;

  const others = allTargets.filter(
    (t) => active && t.id !== active.id && t.enabled && !t.ignored,
  );
  const safeCascade = others.filter(
    (t) => t.status === 'synced' || t.status === 'source_ahead',
  );
  const protectedSkipped = others.filter(
    (t) => t.status !== 'synced' && t.status !== 'source_ahead',
  );

  return (
    <GlassDialog
      alert
      open={Boolean(target)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <GlassDialogContent className="w-[min(34rem,calc(100%-2rem))]!">
        <GlassDialogTitle>
          将「{active?.name ?? ''}」回写到权威文本？
        </GlassDialogTitle>
        <GlassDialogDescription>
          回写前会自动保存权威文本快照。你也可以选择顺带同步其余无冲突副本。
        </GlassDialogDescription>

        {active && (
          <div className="mt-3 max-h-[42vh] space-y-2.5 overflow-x-hidden overflow-y-auto -mx-[22px] px-[22px] text-[12px]">
            {safeCascade.length > 0 && (
              <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/[0.07] p-2.5">
                <div className="flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-300">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  <span>可安全联动推送（{safeCascade.length} 项无本地改动）</span>
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {safeCascade.map((t) => (
                    <span
                      key={t.id}
                      className="rounded-md bg-white/70 px-2 py-0.5 text-[11px] dark:bg-black/25"
                    >
                      {t.name}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {protectedSkipped.length > 0 && (
              <div className="rounded-xl border border-amber-500/25 bg-amber-500/[0.07] p-2.5">
                <div className="flex items-center gap-1.5 font-medium text-amber-700 dark:text-amber-300">
                  <ShieldAlert className="h-3.5 w-3.5" />
                  <span>联动时将自动跳过保护（{protectedSkipped.length} 项）</span>
                </div>
                <div className="mt-1.5 space-y-1 text-[11px]">
                  {protectedSkipped.map((t) => (
                    <div key={t.id} className="flex items-center justify-between gap-2">
                      <span className="truncate">{t.name}</span>
                      <span className="shrink-0 opacity-75">
                        {STATUS_META[t.status].shortLabel}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        <GlassDialogFooter className="flex-wrap">
          <GlassButton
            size="lg"
            material="tinted"
            onClick={onClose}
            disabled={busy}
            className="border border-black/[0.08] bg-[#EEF1F6] text-[#1D1D1F] dark:border-white/[0.12] dark:bg-[#2A3140] dark:text-[#F3F5F9]"
          >
            取消
          </GlassButton>
          <GlassButton
            size="lg"
            material="tinted"
            disabled={busy || !active}
            onClick={() => active && onConfirm(active.id, false)}
            className="border border-black/[0.08] bg-[#EEF1F6] text-[#1D1D1F] dark:border-white/[0.12] dark:bg-[#2A3140] dark:text-[#F3F5F9]"
          >
            仅回写权威源
          </GlassButton>
          <GlassButton
            size="lg"
            material="tinted"
            disabled={busy || !active}
            onClick={() => active && onConfirm(active.id, true)}
            className="bg-[#007AFF] text-white dark:bg-[#0A84FF]"
          >
            {safeCascade.length > 0
              ? `回写并同步 ${safeCascade.length} 项`
              : '确认回写'}
          </GlassButton>
        </GlassDialogFooter>
      </GlassDialogContent>
    </GlassDialog>
  );
}
