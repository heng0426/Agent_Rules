import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Columns2, Rows3 } from 'lucide-react';
import {
  GlassButtonGroup,
  GlassButtonGroupItem,
} from '@/components/liquid-glass/glass-button-group';
import { GlassTabs } from '@/components/liquid-glass/glass-tabs';
import type { DiffRow, InlineSegment } from '@/types/rules';

type DiffLayout = 'split' | 'unified';

interface DiffViewerProps {
  leftTitle: string;
  rightTitle: string;
  rows: DiffRow[];
  hunkIndices: number[];
  addedLines: number;
  removedLines: number;
  outsideBefore?: string | null;
  outsideAfter?: string | null;
  compact?: boolean;
}

export function DiffViewer({
  leftTitle,
  rightTitle,
  rows,
  hunkIndices,
  addedLines,
  removedLines,
  outsideBefore,
  outsideAfter,
  compact = false,
}: DiffViewerProps) {
  const [layout, setLayout] = useState<DiffLayout>('split');
  const [activeHunk, setActiveHunk] = useState(-1);
  const [showOutside, setShowOutside] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<Record<number, HTMLDivElement | null>>({});

  useEffect(() => {
    setActiveHunk(-1);
    rowRefs.current = {};
  }, [rows]);

  const jumpToHunk = (direction: -1 | 1) => {
    const count = hunkIndices.length;
    if (count === 0) return;
    let nextIdx: number;
    if (activeHunk < 0) {
      nextIdx = direction === 1 ? 0 : count - 1;
    } else {
      nextIdx = (activeHunk + direction + count) % count;
    }
    setActiveHunk(nextIdx);

    const container = scrollContainerRef.current;
    const targetEl = rowRefs.current[hunkIndices[nextIdx]];
    if (container && targetEl) {
      const cRect = container.getBoundingClientRect();
      const tRect = targetEl.getBoundingClientRect();
      const headerOffset = layout === 'split' && !compact ? 32 : 0;
      const desiredTop =
        container.scrollTop +
        (tRect.top - cRect.top) -
        headerOffset -
        Math.max(24, (container.clientHeight - headerOffset) * 0.28);
      container.scrollTo({
        top: Math.max(0, desiredTop),
        behavior: 'smooth',
      });
    }
  };

  const hasOutside = Boolean(outsideBefore?.trim() || outsideAfter?.trim());
  const activeRowIndex = activeHunk >= 0 ? hunkIndices[activeHunk] : -1;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-black/[0.07] bg-white/76 dark:border-white/[0.08] dark:bg-[#151A23]/82">
      {/* Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-black/[0.06] px-3 py-2 dark:border-white/[0.07]">
        <div className="flex items-center gap-2.5 text-[12px]">
          <span className="font-mono-code font-medium tabular-nums text-emerald-600 dark:text-emerald-400">
            +{addedLines}
          </span>
          <span className="font-mono-code font-medium tabular-nums text-rose-600 dark:text-rose-400">
            -{removedLines}
          </span>
          <span className="tabular-nums text-[#1D1D1F]/55 dark:text-[#F3F5F9]/55">
            {hunkIndices.length > 0 && activeHunk >= 0
              ? `第 ${activeHunk + 1} / ${hunkIndices.length} 处差异`
              : `${hunkIndices.length} 处差异`}
          </span>
          {hasOutside && (
            <button
              type="button"
              onClick={() => setShowOutside((v) => !v)}
              className="rounded-lg border border-black/[0.08] px-2 py-0.5 text-[11px] text-[#1D1D1F]/70 transition-colors hover:bg-black/[0.04] dark:border-white/[0.1] dark:text-[#F3F5F9]/75 dark:hover:bg-white/[0.06]"
            >
              {showOutside ? '隐藏受管区块外内容' : '展开受管区块外内容'}
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
          {hunkIndices.length > 0 && (
            <GlassButtonGroup
              size="sm"
              material={compact ? 'tinted' : 'clear'}
              aria-label="差异跳转"
              className={
                compact
                  ? 'border border-black/[0.08] bg-[#EEF1F6] text-[#1D1D1F] dark:border-white/[0.12] dark:bg-[#2A3140] dark:text-[#F3F5F9]'
                  : undefined
              }
            >
              <GlassButtonGroupItem
                onClick={() => jumpToHunk(-1)}
                data-tooltip="上一处差异"
                aria-label="上一处差异"
                className="px-2!"
              >
                <ChevronUp />
              </GlassButtonGroupItem>
              <GlassButtonGroupItem
                onClick={() => jumpToHunk(1)}
                data-tooltip="下一处差异"
                aria-label="下一处差异"
                className="px-2!"
              >
                <ChevronDown />
              </GlassButtonGroupItem>
            </GlassButtonGroup>
          )}

          {!compact && (
            <GlassTabs<DiffLayout>
              aria-label="Diff 布局"
              size="sm"
              value={layout}
              onValueChange={setLayout}
              highlightClassName="bg-white dark:bg-[#232A38]"
              options={[
                { value: 'split', label: '并排', icon: <Columns2 /> },
                { value: 'unified', label: '统一', icon: <Rows3 /> },
              ]}
            />
          )}
        </div>
      </div>

      {/* Diff scroll container (sticky split column header lives inside so divider & text align pixel-perfectly) */}
      <div
        ref={scrollContainerRef}
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain font-mono-code text-[12px] leading-[1.6]"
      >
        {layout === 'split' && !compact && (
          <div className="sticky top-0 z-10 grid grid-cols-2 border-b border-black/[0.06] bg-[#F4F6FA]/95 font-sans text-[11.5px] font-medium text-[#1D1D1F]/70 backdrop-blur-sm dark:border-white/[0.07] dark:bg-[#1A202C]/95 dark:text-[#F3F5F9]/70">
            <div className="flex min-w-0 items-center border-r border-black/[0.06] py-1.5 dark:border-white/[0.07]">
              <span className="w-10 shrink-0" />
              <span className="truncate pr-2.5">{leftTitle}</span>
            </div>
            <div className="flex min-w-0 items-center py-1.5">
              <span className="w-10 shrink-0" />
              <span className="truncate pr-2.5">{rightTitle}</span>
            </div>
          </div>
        )}

        {showOutside && outsideBefore && (
          <div className="border-b border-dashed border-black/[0.1] bg-slate-500/[0.05] px-3 py-2 text-[11px] whitespace-pre-wrap text-[#1D1D1F]/55 dark:border-white/[0.1] dark:text-[#F3F5F9]/55">
            {outsideBefore}
          </div>
        )}

        {rows.length === 0 ? (
          <div className="py-10 text-center text-[12px] text-[#1D1D1F]/45 dark:text-[#F3F5F9]/45">
            内容为空
          </div>
        ) : layout === 'split' && !compact ? (
          <div className="divide-y divide-black/[0.025] dark:divide-white/[0.03]">
            {rows.map((row, idx) => (
              <div
                key={idx}
                ref={(el) => {
                  if (hunkIndices.includes(idx)) {
                    rowRefs.current[idx] = el;
                  }
                }}
                className={[
                  'grid grid-cols-2',
                  idx === activeRowIndex
                    ? 'ring-2 ring-inset ring-[#007AFF]/55 dark:ring-[#0A84FF]/60'
                    : '',
                ].join(' ')}
              >
                <SplitCell
                  lineNo={row.leftLine}
                  segments={row.leftSegments}
                  tone={
                    row.kind === 'delete' || row.kind === 'modify'
                      ? 'remove'
                      : row.kind === 'insert'
                        ? 'empty'
                        : 'equal'
                  }
                  withRightBorder
                />
                <SplitCell
                  lineNo={row.rightLine}
                  segments={row.rightSegments}
                  tone={
                    row.kind === 'insert' || row.kind === 'modify'
                      ? 'add'
                      : row.kind === 'delete'
                        ? 'empty'
                        : 'equal'
                  }
                />
              </div>
            ))}
          </div>
        ) : (
          <div>
            {rows.map((row, idx) => (
              <div
                key={idx}
                ref={(el) => {
                  if (hunkIndices.includes(idx)) {
                    rowRefs.current[idx] = el;
                  }
                }}
                className={
                  idx === activeRowIndex
                    ? 'ring-2 ring-inset ring-[#007AFF]/55 dark:ring-[#0A84FF]/60'
                    : undefined
                }
              >
                {row.kind === 'equal' && (
                  <UnifiedLine
                    prefix=" "
                    leftNo={row.leftLine}
                    rightNo={row.rightLine}
                    segments={row.leftSegments}
                    tone="equal"
                  />
                )}
                {(row.kind === 'delete' || row.kind === 'modify') && (
                  <UnifiedLine
                    prefix="-"
                    leftNo={row.leftLine}
                    rightNo={null}
                    segments={row.leftSegments}
                    tone="remove"
                  />
                )}
                {(row.kind === 'insert' || row.kind === 'modify') && (
                  <UnifiedLine
                    prefix="+"
                    leftNo={null}
                    rightNo={row.rightLine}
                    segments={row.rightSegments}
                    tone="add"
                  />
                )}
              </div>
            ))}
          </div>
        )}

        {showOutside && outsideAfter && (
          <div className="border-t border-dashed border-black/[0.1] bg-slate-500/[0.05] px-3 py-2 text-[11px] whitespace-pre-wrap text-[#1D1D1F]/55 dark:border-white/[0.1] dark:text-[#F3F5F9]/55">
            {outsideAfter}
          </div>
        )}
      </div>
    </div>
  );
}

function SplitCell({
  lineNo,
  segments,
  tone,
  withRightBorder = false,
}: {
  lineNo?: number | null;
  segments: InlineSegment[];
  tone: 'equal' | 'add' | 'remove' | 'empty';
  withRightBorder?: boolean;
}) {
  const bg =
    tone === 'add'
      ? 'bg-emerald-500/[0.10] dark:bg-emerald-500/[0.14]'
      : tone === 'remove'
        ? 'bg-rose-500/[0.10] dark:bg-rose-500/[0.14]'
        : tone === 'empty'
          ? 'bg-black/[0.02] dark:bg-white/[0.02]'
          : '';

  return (
    <div
      className={[
        'flex min-w-0 items-stretch',
        bg,
        withRightBorder ? 'border-r border-black/[0.06] dark:border-white/[0.07]' : '',
      ].join(' ')}
    >
      <span className="w-10 shrink-0 select-none pr-2 text-right text-[11px] tabular-nums text-[#1D1D1F]/35 dark:text-[#F3F5F9]/35">
        {lineNo ?? ''}
      </span>
      <div className="min-w-0 flex-1 break-words whitespace-pre-wrap pr-2.5 text-[#1D1D1F] dark:text-[#E7ECF4]">
        <RenderedSegments segments={segments} tone={tone} />
      </div>
    </div>
  );
}

function UnifiedLine({
  prefix,
  leftNo,
  rightNo,
  segments,
  tone,
}: {
  prefix: string;
  leftNo?: number | null;
  rightNo?: number | null;
  segments: InlineSegment[];
  tone: 'equal' | 'add' | 'remove';
}) {
  const bg =
    tone === 'add'
      ? 'bg-emerald-500/[0.10] dark:bg-emerald-500/[0.14]'
      : tone === 'remove'
        ? 'bg-rose-500/[0.10] dark:bg-rose-500/[0.14]'
        : '';

  return (
    <div className={`flex min-w-0 items-stretch ${bg}`}>
      <span className="w-9 shrink-0 select-none pr-1.5 text-right text-[11px] tabular-nums text-[#1D1D1F]/35 dark:text-[#F3F5F9]/35">
        {leftNo ?? ''}
      </span>
      <span className="w-9 shrink-0 select-none pr-1.5 text-right text-[11px] tabular-nums text-[#1D1D1F]/35 dark:text-[#F3F5F9]/35">
        {rightNo ?? ''}
      </span>
      <span className="w-4 shrink-0 select-none text-center font-semibold opacity-65">
        {prefix}
      </span>
      <div className="min-w-0 flex-1 break-words whitespace-pre-wrap pr-3 text-[#1D1D1F] dark:text-[#E7ECF4]">
        <RenderedSegments segments={segments} tone={tone} />
      </div>
    </div>
  );
}

function RenderedSegments({
  segments,
  tone,
}: {
  segments: InlineSegment[];
  tone: 'equal' | 'add' | 'remove' | 'empty';
}) {
  if (segments.length === 0) {
    return <span>&nbsp;</span>;
  }
  const hiClass =
    tone === 'add'
      ? 'rounded-[3px] bg-emerald-500/28 dark:bg-emerald-400/32'
      : tone === 'remove'
        ? 'rounded-[3px] bg-rose-500/28 dark:bg-rose-400/32'
        : '';

  return (
    <>
      {segments.map((seg, i) =>
        seg.emphasized ? (
          <mark key={i} className={`${hiClass} text-inherit`}>
            {seg.text}
          </mark>
        ) : (
          <span key={i}>{seg.text}</span>
        ),
      )}
    </>
  );
}
