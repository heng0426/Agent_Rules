import { useEffect, useState } from 'react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { Check, FolderOpen, FolderTree, Layers, Plus, Sparkles } from 'lucide-react';
import { GlassButton } from '@/components/liquid-glass/glass-button';
import {
  GlassDialog,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogTitle,
} from '@/components/liquid-glass/glass-dialog';
import { GlassInput } from '@/components/liquid-glass/glass-input';
import { GlassTabs } from '@/components/liquid-glass/glass-tabs';
import type { PresetProbe, SyncMode } from '@/types/rules';

type AddModeTab = 'presets' | 'custom_file' | 'directory_rule';

const DIALOG_NEUTRAL_BTN =
  'border border-black/[0.08] bg-[#EEF1F6] text-[#1D1D1F] dark:border-white/[0.12] dark:bg-[#2A3140] dark:text-[#F3F5F9]';

interface AddTargetDialogProps {
  open: boolean;
  presets: PresetProbe[];
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onAddPresets: (presetIds: string[]) => Promise<void>;
  onAddCustomFile: (payload: {
    name: string;
    path: string;
    mode: SyncMode;
    startMarker?: string;
    endMarker?: string;
  }) => Promise<void>;
  onAddDirectoryRule: (payload: {
    name: string;
    rootDir: string;
    dirPattern: string;
    filename: string;
    defaultMode: SyncMode;
  }) => Promise<void>;
}

export function AddTargetDialog({
  open,
  presets,
  busy,
  onOpenChange,
  onAddPresets,
  onAddCustomFile,
  onAddDirectoryRule,
}: AddTargetDialogProps) {
  const [tab, setTab] = useState<AddModeTab>('presets');
  const [selectedPresets, setSelectedPresets] = useState<string[]>([]);

  // Custom single file state
  const [customName, setCustomName] = useState('');
  const [customPath, setCustomPath] = useState('');
  const [customMode, setCustomMode] = useState<SyncMode>('full_file');
  const [startMarker, setStartMarker] = useState('<!-- AGENT_RULES:START -->');
  const [endMarker, setEndMarker] = useState('<!-- AGENT_RULES:END -->');

  // Custom directory glob rule state
  const [ruleName, setRuleName] = useState('');
  const [rootDir, setRootDir] = useState('');
  const [dirPattern, setDirPattern] = useState('user-*');
  const [ruleFilename, setRuleFilename] = useState('MEMORY.md');
  const [ruleMode, setRuleMode] = useState<SyncMode>('managed_block');

  useEffect(() => {
    if (open) {
      setSelectedPresets(
        presets
          .filter((p) => !p.alreadyAdded && p.existsOnDisk)
          .map((p) => p.id),
      );
    }
  }, [open, presets]);

  const togglePreset = (id: string) => {
    setSelectedPresets((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const pickFile = async () => {
    const picked = await openDialog({
      multiple: false,
      directory: false,
      filters: [{ name: 'Markdown', extensions: ['md', 'mdx', 'txt'] }],
    });
    if (typeof picked === 'string') {
      setCustomPath(picked);
      if (!customName.trim()) {
        const parts = picked.split(/[\\/]/);
        const filename = parts[parts.length - 1] ?? '';
        const parent = parts[parts.length - 2] ?? '';
        setCustomName(parent ? `${parent}/${filename}` : filename);
        if (filename.toUpperCase() === 'MEMORY.MD') {
          setCustomMode('managed_block');
        }
      }
    }
  };

  const pickFolder = async () => {
    const picked = await openDialog({ multiple: false, directory: true });
    if (typeof picked === 'string') {
      setRootDir(picked);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (tab === 'presets') {
      if (selectedPresets.length === 0) return;
      await onAddPresets(selectedPresets);
      onOpenChange(false);
    } else if (tab === 'custom_file') {
      if (!customName.trim() || !customPath.trim()) return;
      await onAddCustomFile({
        name: customName.trim(),
        path: customPath.trim(),
        mode: customMode,
        startMarker: customMode === 'managed_block' ? startMarker : undefined,
        endMarker: customMode === 'managed_block' ? endMarker : undefined,
      });
      setCustomName('');
      setCustomPath('');
      onOpenChange(false);
    } else {
      if (!ruleName.trim() || !rootDir.trim() || !dirPattern.trim() || !ruleFilename.trim()) {
        return;
      }
      await onAddDirectoryRule({
        name: ruleName.trim(),
        rootDir: rootDir.trim(),
        dirPattern: dirPattern.trim(),
        filename: ruleFilename.trim(),
        defaultMode: ruleMode,
      });
      setRuleName('');
      setRootDir('');
      onOpenChange(false);
    }
  };

  return (
    <GlassDialog open={open} onOpenChange={onOpenChange}>
      <GlassDialogContent className="w-[min(42rem,calc(100%-2rem))]!">
        <GlassDialogTitle>添加投影目标</GlassDialogTitle>
        <GlassDialogDescription>
          勾选已核实的主流 Agent 预设，或添加任意自定义单文件 / 多用户目录规则。
        </GlassDialogDescription>

        <form onSubmit={handleSubmit} className="mt-3 flex min-h-0 flex-1 flex-col gap-3.5">
          <div className="shrink-0">
            <GlassTabs<AddModeTab>
              aria-label="添加方式"
              size="sm"
              value={tab}
              onValueChange={setTab}
              highlightClassName="bg-white dark:bg-[#232A38]"
              options={[
                { value: 'presets', label: '主流预设', icon: <Sparkles /> },
                { value: 'custom_file', label: '自定义文件', icon: <Plus /> },
                { value: 'directory_rule', label: '多用户目录', icon: <FolderTree /> },
              ]}
            />
          </div>

          <div className="min-h-0 max-h-[50vh] flex-1 space-y-2 overflow-x-hidden overflow-y-auto -mx-[22px] px-[22px] py-0.5">
            {tab === 'presets' &&
              presets.map((p) => {
                const checked = selectedPresets.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    data-glass-pick=""
                    disabled={p.alreadyAdded}
                    onClick={() => togglePreset(p.id)}
                    className={[
                      'flex w-full items-center gap-3 rounded-2xl border px-3 py-2.5 text-left transition-colors',
                      p.alreadyAdded
                        ? 'cursor-default border-black/[0.05] bg-black/[0.02] opacity-55 dark:border-white/[0.06] dark:bg-white/[0.02]'
                        : checked
                          ? 'border-[#007AFF]/45 bg-[#007AFF]/10 dark:border-[#0A84FF]/45 dark:bg-[#0A84FF]/14'
                          : 'border-black/[0.07] bg-white/55 hover:bg-white/80 dark:border-white/[0.08] dark:bg-white/[0.04] dark:hover:bg-white/[0.07]',
                    ].join(' ')}
                  >
                    <span
                      className={[
                        'flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-md border',
                        checked || p.alreadyAdded
                          ? 'border-[#007AFF] bg-[#007AFF] text-white dark:border-[#0A84FF] dark:bg-[#0A84FF]'
                          : 'border-black/20 dark:border-white/25',
                      ].join(' ')}
                    >
                      {(checked || p.alreadyAdded) && <Check className="h-3 w-3" />}
                    </span>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[13px] font-medium">{p.name}</span>
                        {p.defaultMode === 'managed_block' && (
                          <span className="inline-flex items-center gap-0.5 rounded-full bg-violet-500/12 px-1.5 py-0.5 text-[10px] text-violet-700 dark:text-violet-300">
                            <Layers className="h-2.5 w-2.5" />
                            受管区块
                          </span>
                        )}
                        {p.kind === 'directory_rule' && (
                          <span className="rounded-full bg-sky-500/12 px-1.5 py-0.5 text-[10px] text-sky-700 dark:text-sky-300">
                            全用户动态发现
                          </span>
                        )}
                      </div>
                      <div className="truncate font-mono-code text-[11px] text-[#1D1D1F]/55 dark:text-[#F3F5F9]/55">
                        {p.pathDisplay}
                      </div>
                      {p.discoveredItems.length > 0 && (
                        <div className="mt-1 flex flex-wrap gap-1">
                          {p.discoveredItems.map((item) => (
                            <span
                              key={item}
                              className="rounded bg-black/[0.05] px-1.5 py-0.5 font-mono-code text-[10px] opacity-75 dark:bg-white/[0.08]"
                            >
                              {item}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="shrink-0 text-right text-[11px]">
                      {p.alreadyAdded ? (
                        <span className="text-[#1D1D1F]/45 dark:text-[#F3F5F9]/45">已纳管</span>
                      ) : p.kind === 'directory_rule' ? (
                        p.existsOnDisk ? (
                          <span className="font-medium text-emerald-600 dark:text-emerald-400">
                            {p.discoveredCount} 个用户
                          </span>
                        ) : (
                          <span className="text-[#1D1D1F]/40 dark:text-[#F3F5F9]/40">未发现</span>
                        )
                      ) : p.existsOnDisk ? (
                        <span className="font-medium text-emerald-600 dark:text-emerald-400">
                          已存在{p.lineCount != null ? ` · ${p.lineCount} 行` : ''}
                        </span>
                      ) : (
                        <span className="text-[#1D1D1F]/40 dark:text-[#F3F5F9]/40">未创建</span>
                      )}
                    </div>
                  </button>
                );
              })}

            {tab === 'custom_file' && (
              <div className="space-y-3 py-1">
                <div className="space-y-1.5">
                  <label className="block text-[12px] font-medium">显示名称</label>
                  <GlassInput
                    size="sm"
                    value={customName}
                    onValueChange={setCustomName}
                    placeholder="例如：Claude Project Memory / Kiro Global"
                    className="w-full"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-[12px] font-medium">目标文件路径</label>
                  <div className="flex items-center gap-2">
                    <GlassInput
                      size="sm"
                      value={customPath}
                      onValueChange={setCustomPath}
                      placeholder="例如：~/.roo/rules/global.md 或选择 MEMORY.md"
                      className="flex-1"
                    />
                    <GlassButton
                      size="sm"
                      material="tinted"
                      onClick={pickFile}
                      icon={<FolderOpen />}
                      iconPosition="start"
                      className={DIALOG_NEUTRAL_BTN}
                    >
                      选择文件
                    </GlassButton>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-[12px] font-medium">投影模式</label>
                  <GlassTabs<SyncMode>
                    aria-label="自定义文件投影模式"
                    size="sm"
                    value={customMode}
                    onValueChange={setCustomMode}
                    highlightClassName="bg-white dark:bg-[#232A38]"
                    options={[
                      { value: 'full_file', label: '整文件 1:1 镜像' },
                      { value: 'managed_block', label: '受管区块（保护区块外内容）' },
                    ]}
                  />
                </div>

                {customMode === 'managed_block' && (
                  <div className="grid grid-cols-2 gap-2.5 pt-1">
                    <div className="space-y-1">
                      <label className="block text-[11px] opacity-70">起始标记</label>
                      <GlassInput
                        size="sm"
                        value={startMarker}
                        onValueChange={setStartMarker}
                        className="w-full font-mono-code"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="block text-[11px] opacity-70">结束标记</label>
                      <GlassInput
                        size="sm"
                        value={endMarker}
                        onValueChange={setEndMarker}
                        className="w-full font-mono-code"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            {tab === 'directory_rule' && (
              <div className="space-y-3 py-1">
                <div className="space-y-1.5">
                  <label className="block text-[12px] font-medium">规则名称</label>
                  <GlassInput
                    size="sm"
                    value={ruleName}
                    onValueChange={setRuleName}
                    placeholder="例如：WorkBuddy / Claude 项目记忆"
                    className="w-full"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-[12px] font-medium">父级根目录</label>
                  <div className="flex items-center gap-2">
                    <GlassInput
                      size="sm"
                      value={rootDir}
                      onValueChange={setRootDir}
                      placeholder="例如：~/.workbuddy"
                      className="flex-1"
                    />
                    <GlassButton
                      size="sm"
                      material="tinted"
                      onClick={pickFolder}
                      icon={<FolderOpen />}
                      iconPosition="start"
                      className={DIALOG_NEUTRAL_BTN}
                    >
                      选择目录
                    </GlassButton>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div className="space-y-1.5">
                    <label className="block text-[12px] font-medium">子目录通配符</label>
                    <GlassInput
                      size="sm"
                      value={dirPattern}
                      onValueChange={setDirPattern}
                      placeholder="user-*"
                      className="w-full font-mono-code"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="block text-[12px] font-medium">目标文件名</label>
                    <GlassInput
                      size="sm"
                      value={ruleFilename}
                      onValueChange={setRuleFilename}
                      placeholder="MEMORY.md"
                      className="w-full font-mono-code"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-[12px] font-medium">默认投影模式</label>
                  <GlassTabs<SyncMode>
                    aria-label="目录规则默认模式"
                    size="sm"
                    value={ruleMode}
                    onValueChange={setRuleMode}
                    highlightClassName="bg-white dark:bg-[#232A38]"
                    options={[
                      { value: 'managed_block', label: '受管区块（推荐）' },
                      { value: 'full_file', label: '整文件镜像' },
                    ]}
                  />
                </div>
              </div>
            )}
          </div>

          <GlassDialogFooter>
            <GlassButton
              size="lg"
              material="tinted"
              onClick={() => onOpenChange(false)}
              className={DIALOG_NEUTRAL_BTN}
            >
              取消
            </GlassButton>
            <GlassButton
              type="submit"
              size="lg"
              material="tinted"
              disabled={
                busy ||
                (tab === 'presets' && selectedPresets.length === 0) ||
                (tab === 'custom_file' && (!customName.trim() || !customPath.trim())) ||
                (tab === 'directory_rule' &&
                  (!ruleName.trim() || !rootDir.trim() || !dirPattern.trim() || !ruleFilename.trim()))
              }
              className="bg-[#007AFF] text-white dark:bg-[#0A84FF]"
            >
              {tab === 'presets'
                ? `添加所选 (${selectedPresets.length})`
                : '确认添加'}
            </GlassButton>
          </GlassDialogFooter>
        </form>
      </GlassDialogContent>
    </GlassDialog>
  );
}
