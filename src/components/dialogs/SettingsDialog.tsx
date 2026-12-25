import { useEffect, useState } from 'react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import {
  Ban,
  Download,
  FolderOpen,
  Globe,
  Monitor,
  Moon,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Sun,
} from 'lucide-react';
import { Switch } from '@/components/liquid-glass/controls/Switch';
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
import { toast } from '@/components/liquid-glass/glass-toast';
import { api } from '@/lib/api';
import type {
  AppConfig,
  AppUpdateStatus,
  ProxyConfig,
  ProxyMode,
  ThemeMode,
} from '@/types/rules';

const DIALOG_NEUTRAL_BTN =
  'border border-black/[0.08] bg-[#EEF1F6] text-[#1D1D1F] dark:border-white/[0.12] dark:bg-[#2A3140] dark:text-[#F3F5F9]';

interface SettingsDialogProps {
  open: boolean;
  appVersion: string;
  config: AppConfig;
  dataDir: string;
  busy: boolean;
  updateStatus: AppUpdateStatus | null;
  onOpenChange: (open: boolean) => void;
  onSave: (payload: {
    canonicalPath: string;
    theme: ThemeMode;
    externalEditor: string;
    proxyConfig: ProxyConfig;
  }) => Promise<void>;
  onSaveAutoCheck: (autoCheck: boolean) => Promise<void>;
  onCheckUpdate: () => Promise<void>;
  onOpenUpdateDialog: () => void;
  onOpenFolder: (path: string) => void;
}

export function SettingsDialog({
  open,
  appVersion,
  config,
  dataDir,
  busy,
  updateStatus,
  onOpenChange,
  onSave,
  onSaveAutoCheck,
  onCheckUpdate,
  onOpenUpdateDialog,
  onOpenFolder,
}: SettingsDialogProps) {
  const [canonicalPath, setCanonicalPath] = useState(config.canonicalPath);
  const [theme, setTheme] = useState<ThemeMode>(config.theme);
  const [externalEditor, setExternalEditor] = useState(config.externalEditor);
  const [proxyMode, setProxyMode] = useState<ProxyMode>(config.proxy?.mode ?? 'system');
  const [proxyUrl, setProxyUrl] = useState(config.proxy?.url ?? '');
  const [detectedProxy, setDetectedProxy] = useState<string | null>(null);
  const [scanningProxy, setScanningProxy] = useState(false);

  const scanSystemProxy = async (notify = false) => {
    setScanningProxy(true);
    try {
      const found = await api.detectSystemProxy();
      setDetectedProxy(found);
      if (notify) {
        if (found) toast.success(`已检测到系统代理：${found}`);
        else toast.info('未检测到系统代理（将直连）');
      }
      return found;
    } catch {
      setDetectedProxy(null);
      return null;
    } finally {
      setScanningProxy(false);
    }
  };

  useEffect(() => {
    if (open) {
      setCanonicalPath(config.canonicalPath);
      setTheme(config.theme);
      setExternalEditor(config.externalEditor);
      setProxyMode(config.proxy?.mode ?? 'system');
      setProxyUrl(config.proxy?.url ?? '');
      void scanSystemProxy(false);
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
    if (proxyMode === 'custom' && !proxyUrl.trim()) {
      toast.error('请输入代理地址，或切换为系统代理 / 直连');
      return;
    }
    try {
      await onSave({
        canonicalPath: canonicalPath.trim(),
        theme,
        externalEditor: externalEditor.trim(),
        proxyConfig: { mode: proxyMode, url: proxyUrl.trim() },
      });
      onOpenChange(false);
    } catch {
      // keep dialog open on validation error
    }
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

            <div className="space-y-2 border-t border-black/[0.06] pt-3 dark:border-white/[0.07]">
              <div className="flex items-center justify-between gap-2">
                <label className="text-[12px] font-medium">网络代理（用于检查与下载更新）</label>
                <GlassTabs<ProxyMode>
                  aria-label="网络代理模式"
                  size="sm"
                  value={proxyMode}
                  onValueChange={(next) => {
                    setProxyMode(next);
                    if (next === 'custom' && !proxyUrl.trim() && detectedProxy) {
                      setProxyUrl(detectedProxy);
                    }
                    if (next === 'system') void scanSystemProxy(false);
                  }}
                  highlightClassName="bg-white dark:bg-[#232A38]"
                  options={[
                    { value: 'system', label: '系统代理', icon: <Globe /> },
                    { value: 'custom', label: '自定义', icon: <SlidersHorizontal /> },
                    { value: 'direct', label: '直连', icon: <Ban /> },
                  ]}
                />
              </div>
              {proxyMode !== 'direct' && (
                <div className="flex items-center gap-2">
                  <GlassInput
                    size="sm"
                    value={proxyMode === 'system' ? (detectedProxy ?? '') : proxyUrl}
                    onValueChange={(val) => {
                      if (proxyMode === 'system') setProxyMode('custom');
                      setProxyUrl(val);
                    }}
                    placeholder={
                      proxyMode === 'system'
                        ? '未检测到系统代理（可直接输入覆盖）'
                        : 'http://127.0.0.1:7897 或 socks5://127.0.0.1:7897'
                    }
                    className="flex-1 font-mono-code"
                  />
                  <GlassButton
                    size="sm"
                    material="tinted"
                    disabled={scanningProxy}
                    onClick={async () => {
                      const found = await scanSystemProxy(true);
                      if (found && proxyMode === 'custom' && !proxyUrl.trim()) {
                        setProxyUrl(found);
                      }
                    }}
                    icon={<RefreshCw className={scanningProxy ? 'animate-spin' : ''} />}
                    iconPosition="start"
                    className={DIALOG_NEUTRAL_BTN}
                  >
                    扫描系统代理
                  </GlassButton>
                </div>
              )}
            </div>

            <div className="space-y-2.5 rounded-xl border border-black/[0.06] bg-black/[0.025] px-3 py-2.5 dark:border-white/[0.07] dark:bg-white/[0.03]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-[12px]">
                  <span className="font-medium">软件更新</span>
                  <span className="font-mono-code opacity-65">V{appVersion}</span>
                  {updateStatus?.latestWindows ? (
                    <button
                      type="button"
                      onClick={onOpenUpdateDialog}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-[#007AFF]/14 px-2 py-0.5 font-mono-code text-[11px] font-semibold text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#60A5FA]"
                    >
                      {updateStatus.phase === 'downloading'
                        ? `下载中 ${updateStatus.percent}%`
                        : updateStatus.phase === 'ready_to_install'
                          ? `待重启 V${updateStatus.latestWindows.version}`
                          : `新版 V${updateStatus.latestWindows.version}`}
                    </button>
                  ) : updateStatus?.phase === 'up_to_date' && !updateStatus.error ? (
                    <span className="rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                      已是最新
                    </span>
                  ) : null}
                </div>
                {updateStatus?.latestWindows &&
                (!updateStatus.skipped ||
                  updateStatus.phase === 'downloading' ||
                  updateStatus.phase === 'verifying' ||
                  updateStatus.phase === 'ready_to_install') ? (
                  <GlassButton
                    size="sm"
                    material="tinted"
                    onClick={onOpenUpdateDialog}
                    icon={<Download />}
                    iconPosition="start"
                    className="bg-[#007AFF] text-white dark:bg-[#0A84FF]"
                  >
                    {updateStatus.phase === 'ready_to_install'
                      ? '重启并更新'
                      : `升级至 V${updateStatus.latestWindows.version}`}
                  </GlassButton>
                ) : (
                  <GlassButton
                    size="sm"
                    material="tinted"
                    disabled={updateStatus?.phase === 'checking'}
                    onClick={() => void onCheckUpdate()}
                    icon={
                      <RefreshCw
                        className={updateStatus?.phase === 'checking' ? 'animate-spin' : ''}
                      />
                    }
                    iconPosition="start"
                    className={DIALOG_NEUTRAL_BTN}
                  >
                    {updateStatus?.phase === 'checking' ? '检查中…' : '检查更新'}
                  </GlassButton>
                )}
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[12px] opacity-80">启动时自动检查更新</span>
                <Switch
                  size="sm"
                  color="#007AFF"
                  label=""
                  checked={config.update?.autoCheck ?? true}
                  onChange={(checked) => void onSaveAutoCheck(checked)}
                />
              </div>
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
