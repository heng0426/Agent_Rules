import { useEffect, useMemo, useState } from 'react';
import { Check, FileInput, Sparkles } from 'lucide-react';
import { GlassButton } from '@/components/liquid-glass/glass-button';
import {
  GlassDialog,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogTitle,
} from '@/components/liquid-glass/glass-dialog';
import { formatBytes } from '@/lib/api';
import type { PresetProbe } from '@/types/rules';

interface OnboardingDialogProps {
  open: boolean;
  presets: PresetProbe[];
  busy: boolean;
  onComplete: (importFromPath: string | null, presetIds: string[]) => Promise<void>;
}

export function OnboardingDialog({
  open,
  presets,
  busy,
  onComplete,
}: OnboardingDialogProps) {
  const existingSources = useMemo(
    () =>
      presets
        .filter((p) => p.kind === 'single_file' && p.existsOnDisk)
        .sort((a, b) => (b.fileSize ?? 0) - (a.fileSize ?? 0)),
    [presets],
  );

  const [importPath, setImportPath] = useState<string | null>(null);
  const [selectedPresets, setSelectedPresets] = useState<string[]>([]);

  useEffect(() => {
    if (!open) return;
    setImportPath(existingSources[0]?.resolvedPath ?? null);
    setSelectedPresets(
      presets
        .filter((p) => p.existsOnDisk || p.id === 'claude_code')
        .map((p) => p.id),
    );
  }, [open, presets, existingSources]);

  const togglePreset = (id: string) => {
    setSelectedPresets((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  return (
    <GlassDialog open={open} onOpenChange={() => {}}>
      <GlassDialogContent className="w-[min(42rem,calc(100%-2rem))]!">
        <GlassDialogTitle>初始化全局规则权威源</GlassDialogTitle>
        <GlassDialogDescription>
          选择本机现有规则作为初始权威文本（原文件不受改动），并勾选要纳入同步校验的 Agent 目标。
        </GlassDialogDescription>

        <div className="mt-3 max-h-[54vh] space-y-4 overflow-x-hidden overflow-y-auto -mx-[22px] px-[22px] py-0.5">
          {/* Step 1: Import initial canonical */}
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-[12px] font-semibold">
              <FileInput className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
              <span>1. 初始权威文本来源</span>
            </div>
            <div className="space-y-1.5">
              {existingSources.map((src) => {
                const active = importPath === src.resolvedPath;
                return (
                  <button
                    key={src.id}
                    type="button"
                    data-glass-pick=""
                    onClick={() => setImportPath(src.resolvedPath)}
                    className={[
                      'flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-[12.5px] transition-colors',
                      active
                        ? 'border-[#007AFF]/50 bg-[#007AFF]/10 dark:border-[#0A84FF]/50 dark:bg-[#0A84FF]/14'
                        : 'border-black/[0.07] hover:bg-black/[0.03] dark:border-white/[0.08] dark:hover:bg-white/[0.04]',
                    ].join(' ')}
                  >
                    <div className="min-w-0">
                      <div className="font-medium">从 {src.name} 导入</div>
                      <div className="truncate font-mono-code text-[11px] opacity-60">
                        {src.pathDisplay}
                      </div>
                    </div>
                    <span className="shrink-0 font-mono-code text-[11px] opacity-65">
                      {formatBytes(src.fileSize)}
                      {src.lineCount != null ? ` · ${src.lineCount} 行` : ''}
                    </span>
                  </button>
                );
              })}

              <button
                type="button"
                data-glass-pick=""
                onClick={() => setImportPath(null)}
                className={[
                  'flex w-full items-center justify-between rounded-xl border px-3 py-2 text-left text-[12.5px] transition-colors',
                  importPath === null
                    ? 'border-[#007AFF]/50 bg-[#007AFF]/10 dark:border-[#0A84FF]/50 dark:bg-[#0A84FF]/14'
                    : 'border-black/[0.07] hover:bg-black/[0.03] dark:border-white/[0.08] dark:hover:bg-white/[0.04]',
                ].join(' ')}
              >
                <span className="font-medium">从空白模板开始</span>
              </button>
            </div>
          </div>

          {/* Step 2: Select projection targets */}
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-[12px] font-semibold">
              <Sparkles className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
              <span>2. 纳入管理的投影副本（稍后可随时增删）</span>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {presets.map((p) => {
                const checked = selectedPresets.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    data-glass-pick=""
                    onClick={() => togglePreset(p.id)}
                    className={[
                      'flex items-center gap-2 rounded-xl border px-2.5 py-2 text-left transition-colors',
                      checked
                        ? 'border-[#007AFF]/45 bg-[#007AFF]/10 dark:border-[#0A84FF]/45 dark:bg-[#0A84FF]/14'
                        : 'border-black/[0.07] hover:bg-black/[0.03] dark:border-white/[0.08] dark:hover:bg-white/[0.04]',
                    ].join(' ')}
                  >
                    <span
                      className={[
                        'flex h-4 w-4 shrink-0 items-center justify-center rounded border',
                        checked
                          ? 'border-[#007AFF] bg-[#007AFF] text-white dark:border-[#0A84FF] dark:bg-[#0A84FF]'
                          : 'border-black/20 dark:border-white/25',
                      ].join(' ')}
                    >
                      {checked && <Check className="h-2.5 w-2.5" />}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[12px] font-medium">{p.name}</div>
                      <div className="truncate font-mono-code text-[10px] opacity-55">
                        {p.existsOnDisk
                          ? p.kind === 'directory_rule'
                            ? `${p.discoveredCount} 个用户`
                            : '已发现'
                          : '未创建'}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <GlassDialogFooter>
          <GlassButton
            size="lg"
            material="tinted"
            disabled={busy}
            onClick={() => onComplete(importPath, selectedPresets)}
            className="bg-[#007AFF] text-white dark:bg-[#0A84FF]"
          >
            {busy ? '初始化中...' : '完成初始化'}
          </GlassButton>
        </GlassDialogFooter>
      </GlassDialogContent>
    </GlassDialog>
  );
}
