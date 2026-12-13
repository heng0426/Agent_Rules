import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Columns2,
  ExternalLink,
  FolderOpen,
  History,
  RotateCcw,
  Save,
} from 'lucide-react';
import { GlassButton } from '@/components/liquid-glass/glass-button';
import {
  GlassButtonGroup,
  GlassButtonGroupItem,
} from '@/components/liquid-glass/glass-button-group';
import { CANONICAL_SCOPE_ID, formatBytes, formatDateTime } from '@/lib/api';
import type { CanonicalInfo } from '@/types/rules';

interface CanonicalEditorViewProps {
  info: CanonicalInfo;
  diskContent: string;
  draft: string;
  dirty: boolean;
  externalConflict: boolean;
  saving: boolean;
  onDraftChange: (next: string) => void;
  onSave: () => void;
  onReloadDisk: () => void;
  onOpenEditor: (path: string) => void;
  onOpenExplorer: (path: string) => void;
  onOpenBackups: (scopeId: string, title: string) => void;
}

export function CanonicalEditorView({
  info,
  diskContent,
  draft,
  dirty,
  externalConflict,
  saving,
  onDraftChange,
  onSave,
  onReloadDisk,
  onOpenEditor,
  onOpenExplorer,
  onOpenBackups,
}: CanonicalEditorViewProps) {
  const [showPreview, setShowPreview] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const lineCount = useMemo(() => Math.max(1, draft.split('\n').length), [draft]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (dirty && !saving) {
          onSave();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dirty, saving, onSave]);

  return (
    <section className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-4">
      {/* Header bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-black/[0.07] bg-white/76 px-4 py-2.5 dark:border-white/[0.08] dark:bg-[#151A23]/82">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[14.5px] font-semibold tracking-tight">权威规则文本</h2>
            {dirty ? (
              <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                未保存
              </span>
            ) : (
              <span className="rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                已保存
              </span>
            )}
            {info.lineEnding && (
              <span className="rounded-full bg-black/[0.05] px-2 py-0.5 font-mono-code text-[10.5px] uppercase text-[#1D1D1F]/60 dark:bg-white/[0.07] dark:text-[#F3F5F9]/60">
                {info.lineEnding}
              </span>
            )}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-3 font-mono-code text-[11.5px] text-[#1D1D1F]/55 dark:text-[#F3F5F9]/55">
            <span className="truncate">{info.path}</span>
            <span className="tabular-nums">{lineCount} 行</span>
            {info.size != null && (
              <span className="tabular-nums">{formatBytes(info.size)}</span>
            )}
            {info.normalizedHash && (
              <span className="tabular-nums">#{info.normalizedHash.slice(0, 8)}</span>
            )}
            {info.modifiedAt && (
              <span className="font-sans">更新于 {formatDateTime(info.modifiedAt)}</span>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <GlassButtonGroup size="sm" material="clear" aria-label="权威文本快捷工具">
            <GlassButtonGroupItem
              onClick={() => setShowPreview((v) => !v)}
              data-tooltip="切换分屏预览"
              aria-label="切换分屏预览"
              className={showPreview ? 'px-2! text-[#007AFF] dark:text-[#0A84FF]' : 'px-2!'}
            >
              <Columns2 />
            </GlassButtonGroupItem>
            <GlassButtonGroupItem
              onClick={() => onOpenEditor(info.path)}
              disabled={!info.exists}
              data-tooltip="用外部编辑器打开"
              aria-label="用外部编辑器打开"
              className="px-2!"
            >
              <ExternalLink />
            </GlassButtonGroupItem>
            <GlassButtonGroupItem
              onClick={() => onOpenExplorer(info.path)}
              data-tooltip="在资源管理器中定位"
              aria-label="在资源管理器中定位"
              className="px-2!"
            >
              <FolderOpen />
            </GlassButtonGroupItem>
            <GlassButtonGroupItem
              onClick={() => onOpenBackups(CANONICAL_SCOPE_ID, '权威文本')}
              data-tooltip="权威文本历史快照"
              aria-label="权威文本历史快照"
              className="px-2!"
            >
              <History />
            </GlassButtonGroupItem>
          </GlassButtonGroup>

          {dirty && (
            <GlassButton
              size="sm"
              onClick={onReloadDisk}
              disabled={saving}
              icon={<RotateCcw />}
              iconPosition="start"
            >
              放弃修改
            </GlassButton>
          )}

          <GlassButton
            size="sm"
            material="tinted"
            disabled={!dirty || saving}
            onClick={onSave}
            icon={<Save />}
            iconPosition="start"
            className="bg-[#007AFF] text-white dark:bg-[#0A84FF]"
          >
            {saving ? '保存中' : '保存'}
          </GlassButton>
        </div>
      </div>

      {/* External change banner when editor has unsaved edits */}
      {externalConflict && (
        <div className="flex shrink-0 items-center justify-between gap-3 rounded-2xl border border-amber-500/35 bg-amber-500/12 px-4 py-2 text-[12.5px] text-amber-900 dark:text-amber-200">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>检测到磁盘上的权威文本已被外部程序修改，当前编辑区有未保存改动。</span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <GlassButton size="sm" onClick={onReloadDisk}>
              载入磁盘最新内容
            </GlassButton>
          </div>
        </div>
      )}

      {/* Editor + Optional lightweight preview */}
      <div className="flex min-h-0 flex-1 gap-3 overflow-hidden">
        {/* Outer scroll container owns the vertical scrollbar so cursor stays arrow (avoids Chromium textarea I-beam scrollbar bug) */}
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              textareaRef.current?.focus();
            }
          }}
          className="min-h-0 flex-1 cursor-default overflow-x-hidden overflow-y-auto overscroll-contain rounded-2xl border border-black/[0.07] bg-white/80 dark:border-white/[0.08] dark:bg-[#151A23]/86"
        >
          <div className="flex min-h-full items-stretch">
            <div
              aria-hidden="true"
              className="w-12 shrink-0 border-r border-black/[0.06] bg-black/[0.02] py-3 pr-2.5 text-right font-mono-code text-[12.5px] leading-[1.65] select-none tabular-nums text-[#1D1D1F]/35 dark:border-white/[0.06] dark:bg-white/[0.02] dark:text-[#F3F5F9]/35"
            >
              {Array.from({ length: lineCount }, (_, i) => (
                <div key={i}>{i + 1}</div>
              ))}
            </div>
            <div className="grid min-w-0 flex-1 grid-cols-1">
              <div
                aria-hidden="true"
                className="invisible col-start-1 row-start-1 px-4 py-3 font-mono-code text-[12.5px] leading-[1.65] break-words whitespace-pre-wrap"
              >
                {draft.endsWith('\n') || draft.length === 0 ? `${draft} ` : draft}
              </div>
              <textarea
                ref={textareaRef}
                value={draft}
                onChange={(e) => onDraftChange(e.target.value)}
                spellCheck={false}
                placeholder="在此编写唯一的全局规则权威文本（Ctrl+S 保存）..."
                className="col-start-1 row-start-1 w-full cursor-text resize-none overflow-hidden bg-transparent px-4 py-3 font-mono-code text-[12.5px] leading-[1.65] text-[#1D1D1F] outline-none dark:text-[#F3F5F9]"
              />
            </div>
          </div>
        </div>

        {showPreview && (
          <div className="flex min-h-0 w-[44%] shrink-0 flex-col overflow-hidden rounded-2xl border border-black/[0.07] bg-white/76 dark:border-white/[0.08] dark:bg-[#151A23]/82">
            <div className="shrink-0 border-b border-black/[0.06] px-3.5 py-2 text-[11.5px] font-medium text-[#1D1D1F]/60 dark:border-white/[0.07] dark:text-[#F3F5F9]/60">
              结构预览（{diskContent === draft ? '同步中' : '草稿'}）
            </div>
            <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain p-4 text-[13px] leading-relaxed">
              <SimpleMarkdownPreview text={draft} />
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function SimpleMarkdownPreview({ text }: { text: string }) {
  const lines = text.split('\n');
  let inCode = false;
  return (
    <div className="space-y-1.5 text-[#1D1D1F]/90 dark:text-[#E7ECF4]/90">
      {lines.map((line, i) => {
        const trimmed = line.trim();
        if (trimmed.startsWith('```')) {
          inCode = !inCode;
          return (
            <div
              key={i}
              className="font-mono-code text-[11px] text-[#1D1D1F]/40 dark:text-[#F3F5F9]/40"
            >
              {trimmed}
            </div>
          );
        }
        if (inCode) {
          return (
            <div
              key={i}
              className="rounded bg-black/[0.04] px-2 py-0.5 font-mono-code text-[12px] dark:bg-white/[0.06]"
            >
              {line || ' '}
            </div>
          );
        }
        if (line.startsWith('# ')) {
          return (
            <h1 key={i} className="pt-1 text-[17px] font-bold">
              {line.slice(2)}
            </h1>
          );
        }
        if (line.startsWith('## ')) {
          return (
            <h2 key={i} className="pt-2 text-[15px] font-semibold">
              {line.slice(3)}
            </h2>
          );
        }
        if (line.startsWith('### ')) {
          return (
            <h3 key={i} className="pt-1.5 text-[13.5px] font-semibold">
              {line.slice(4)}
            </h3>
          );
        }
        if (trimmed === '---') {
          return <hr key={i} className="my-2 border-black/[0.1] dark:border-white/[0.1]" />;
        }
        if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
          return (
            <div key={i} className="flex gap-2 pl-2">
              <span className="opacity-50">•</span>
              <span className="break-words">{trimmed.slice(2)}</span>
            </div>
          );
        }
        if (!trimmed) {
          return <div key={i} className="h-1.5" />;
        }
        return (
          <p key={i} className="break-words">
            {line}
          </p>
        );
      })}
    </div>
  );
}
