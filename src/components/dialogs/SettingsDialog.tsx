import { useEffect, useState } from 'react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { FolderOpen, Monitor, Moon, Save, Sun } from 'lucide-react';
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
import type { AppConfig, ThemeMode } from '@/types/rules';

const DIALOG_NEUTRAL_BTN =
  'border border-black/[0.08] bg-[#EEF1F6] text-[#1D1D1F] dark:border-white/[0.12] dark:bg-[#2A3140] dark:text-[#F3F5F9]';

interface SettingsDialogProps {
  open: boolean;
  appVersion: string;
  config: AppConfig;
  dataDir: string;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (payload: {
    canonicalPath: string;
    theme: ThemeMode;
    externalEditor: string;
  }) => Promise<void>;
  onOpenFolder: (path: string) => void;
}

export function SettingsDialog({
  open,
  appVersion,
  config,
  dataDir,
  busy,
  onOpenChange,
  onSave,
  onOpenFolder,
}: SettingsDialogProps) {
  const [canonicalPath, setCanonicalPath] = useState(config.canonicalPath);
  const [theme, setTheme] = useState<ThemeMode>(config.theme);
  const [externalEditor, setExternalEditor] = useState(config.externalEditor);

  useEffect(() => {
    if (open) {
      setCanonicalPath(config.canonicalPath);
      setTheme(config.theme);
      setExternalEditor(config.externalEditor);
    }
  }, [open, config]);

  const pickCanonical = async () => {
    const picked = await openDialog({
      multiple: false,
      directory: false,
      filters: [{ name: 'Markdown', extensions: ['md', 'txt'] }],
    });
    if (typeof picked === 'string') {
      setCanonicalPath(picked);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canonicalPath.trim()) return;
    await onSave({
      canonicalPath: canonicalPath.trim(),
      theme,
      externalEditor: externalEditor.trim(),
    });
    onOpenChange(false);
  };

  return (
    <GlassDialog open={open} onOpenChange={onOpenChange}>
      <GlassDialogContent className="w-[min(38rem,calc(100%-2rem))]!">
        <div className="flex items-center justify-between gap-2">
          <GlassDialogTitle>设置</GlassDialogTitle>
          <span className="rounded-full bg-black/[0.055] px-2.5 py-0.5 font-mono-code text-[11.5px] font-medium tabular-nums text-[#1D1D1F]/60 dark:bg-white/[0.08] dark:text-[#F3F5F9]/65">
            V{appVersion}
          </span>
        </div>
        <GlassDialogDescription>
          配置权威文本路径、外观主题与外部编辑器。
        </GlassDialogDescription>

        <form onSubmit={handleSubmit} className="mt-3 flex min-h-0 flex-1 flex-col gap-4">
          <div className="min-h-0 flex-1 space-y-4 overflow-x-hidden overflow-y-auto -mx-[22px] px-[22px] py-0.5">
            <div className="space-y-1.5">
              <label className="block text-[12px] font-medium">权威规则文件路径</label>
              <div className="flex items-center gap-2">
                <GlassInput
                  size="sm"
                  value={canonicalPath}
                  onValueChange={setCanonicalPath}
                  placeholder="默认位于 HengSwDoc\Agent_Rules\AGENTS.md，也可指向 Git 仓库文件"
                  className="flex-1 font-mono-code"
                />
                <GlassButton
                  size="sm"
                  material="tinted"
                  onClick={pickCanonical}
                  icon={<FolderOpen />}
                  iconPosition="start"
                  className={DIALOG_NEUTRAL_BTN}
                >
                  浏览
                </GlassButton>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-[12px] font-medium">外部编辑器命令</label>
              <GlassInput
                size="sm"
                value={externalEditor}
                onValueChange={setExternalEditor}
                placeholder="留空则使用系统默认应用（也可填 code 或编辑器 .exe 路径）"
                className="w-full font-mono-code"
              />
              <div className="flex items-center gap-2 pt-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setExternalEditor('code')}
                  className="rounded-md border border-black/[0.08] px-2 py-0.5 hover:bg-black/[0.04] dark:border-white/[0.1] dark:hover:bg-white/[0.06]"
                >
                  VS Code (`code`)
                </button>
                <button
                  type="button"
                  onClick={() => setExternalEditor('')}
                  className="rounded-md border border-black/[0.08] px-2 py-0.5 hover:bg-black/[0.04] dark:border-white/[0.1] dark:hover:bg-white/[0.06]"
                >
                  系统默认
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-[12px] font-medium">主题外观</label>
              <GlassTabs<ThemeMode>
                aria-label="主题模式"
                size="sm"
                value={theme}
                onValueChange={setTheme}
                highlightClassName="bg-white dark:bg-[#232A38]"
                options={[
                  { value: 'system', label: '跟随系统', icon: <Monitor /> },
                  { value: 'light', label: '浅色', icon: <Sun /> },
                  { value: 'dark', label: '深色', icon: <Moon /> },
                ]}
              />
            </div>

            <div className="flex items-center justify-between gap-2 rounded-xl border border-black/[0.06] bg-black/[0.025] px-3 py-2 dark:border-white/[0.07] dark:bg-white/[0.03]">
              <div className="min-w-0">
                <div className="text-[11px] opacity-60">数据与快照目录</div>
                <div className="truncate font-mono-code text-[11.5px]">{dataDir}</div>
              </div>
              <GlassButton
                size="sm"
                material="tinted"
                onClick={() => onOpenFolder(dataDir)}
                icon={<FolderOpen />}
                iconPosition="start"
                className={DIALOG_NEUTRAL_BTN}
              >
                打开目录
              </GlassButton>
            </div>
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
              disabled={busy || !canonicalPath.trim()}
              icon={<Save />}
              iconPosition="start"
              className="bg-[#007AFF] text-white dark:bg-[#0A84FF]"
            >
              保存设置
            </GlassButton>
          </GlassDialogFooter>
        </form>
      </GlassDialogContent>
    </GlassDialog>
  );
}
