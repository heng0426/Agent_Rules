import { useEffect, useState } from 'react';
import { Check, GitMerge, RotateCcw } from 'lucide-react';
import { GlassButton } from '@/components/liquid-glass/glass-button';
import {
  GlassButtonGroup,
  GlassButtonGroupItem,
} from '@/components/liquid-glass/glass-button-group';
import type { TargetDiffResult } from '@/types/rules';

interface ConflictMergePaneProps {
  diff: TargetDiffResult;
  busy: boolean;
  onCancel: () => void;
  onResolve: (mergedText: string, pushOthers: boolean) => void;
}

export function ConflictMergePane({
  diff,
  busy,
  onCancel,
  onResolve,
}: ConflictMergePaneProps) {
  const [merged, setMerged] = useState(diff.canonicalText);

  useEffect(() => {
    setMerged(diff.canonicalText);
  }, [diff.target.id, diff.canonicalText]);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-hidden">
      {/* Top reference row: Canonical vs Target */}
      <div className="grid h-[38%] min-h-[150px] shrink-0 grid-cols-2 gap-2.5">
        <div className="flex min-h-0 flex-col overflow-hidden rounded-2xl border border-black/[0.07] bg-white/74 dark:border-white/[0.08] dark:bg-[#151A23]/80">
          <div className="flex items-center justify-between border-b border-black/[0.06] px-3 py-1.5 text-[11px] font-medium dark:border-white/[0.07]">
            <span>权威文本（当前）</span>
            <button
              type="button"
              onClick={() => setMerged(diff.canonicalText)}
              className="text-[#007AFF] hover:underline dark:text-[#0A84FF]"
            >
              采用此版本为底稿
            </button>
          </div>
          <pre className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto p-3 font-mono-code text-[11.5px] leading-[1.55] break-words whitespace-pre-wrap text-[#1D1D1F]/85 dark:text-[#E7ECF4]/85">
            {diff.canonicalText}
          </pre>
        </div>

        <div className="flex min-h-0 flex-col overflow-hidden rounded-2xl border border-black/[0.07] bg-white/74 dark:border-white/[0.08] dark:bg-[#151A23]/80">
          <div className="flex items-center justify-between border-b border-black/[0.06] px-3 py-1.5 text-[11px] font-medium dark:border-white/[0.07]">
            <span>副本内容（{diff.target.name}）</span>
            <button
              type="button"
              onClick={() => setMerged(diff.targetManagedText ?? '')}
              className="text-amber-600 hover:underline dark:text-amber-400"
            >
              采用此版本为底稿
            </button>
          </div>
          <pre className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto p-3 font-mono-code text-[11.5px] leading-[1.55] break-words whitespace-pre-wrap text-[#1D1D1F]/85 dark:text-[#E7ECF4]/85">
            {diff.targetManagedText ?? ''}
          </pre>
        </div>
      </div>

      {/* Bottom editable merge result */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-[#007AFF]/28 bg-white/82 dark:border-[#0A84FF]/32 dark:bg-[#151A23]/88">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-black/[0.06] px-3 py-2 dark:border-white/[0.07]">
          <div className="flex items-center gap-2 text-[12px] font-semibold">
            <GitMerge className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
            <span>合并结果（保存后同步至权威源与当前副本）</span>
          </div>

          <div className="flex items-center gap-2">
            {diff.baselineText && (
              <GlassButtonGroup size="sm" material="clear" aria-label="底稿快捷操作">
                <GlassButtonGroupItem onClick={() => setMerged(diff.baselineText ?? '')}>
                  <RotateCcw />
                  <span>载入基线</span>
                </GlassButtonGroupItem>
              </GlassButtonGroup>
            )}
            <GlassButton size="sm" onClick={onCancel} disabled={busy}>
              返回 Diff
            </GlassButton>
            <GlassButton
              size="sm"
              disabled={busy}
              onClick={() => onResolve(merged, false)}
              icon={<Check />}
              iconPosition="start"
            >
              仅解决当前
            </GlassButton>
            <GlassButton
              size="sm"
              material="tinted"
              disabled={busy}
              onClick={() => onResolve(merged, true)}
              icon={<GitMerge />}
              iconPosition="start"
              className="bg-[#007AFF] text-white dark:bg-[#0A84FF]"
            >
              解决并同步其余无冲突副本
            </GlassButton>
          </div>
        </div>

        <div className="min-h-0 flex-1 cursor-default overflow-x-hidden overflow-y-auto overscroll-contain">
          <div className="grid min-h-full grid-cols-1">
            <div
              aria-hidden="true"
              className="invisible col-start-1 row-start-1 p-3.5 font-mono-code text-[12.5px] leading-[1.6] break-words whitespace-pre-wrap"
            >
              {merged.endsWith('\n') || merged.length === 0 ? `${merged} ` : merged}
            </div>
            <textarea
              value={merged}
              onChange={(e) => setMerged(e.target.value)}
              spellCheck={false}
              className="col-start-1 row-start-1 w-full cursor-text resize-none overflow-hidden bg-transparent p-3.5 font-mono-code text-[12.5px] leading-[1.6] text-[#1D1D1F] outline-none dark:text-[#F3F5F9]"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
