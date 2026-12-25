import { useEffect, useRef, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  Copy,
  FileCode2,
  GitCompareArrows,
  Minus,
  RefreshCw,
  Send,
  Settings,
  Square,
  X,
} from 'lucide-react';
import { GlassButton } from '@/components/liquid-glass/glass-button';
import {
  GlassButtonGroup,
  GlassButtonGroupItem,
  GlassButtonGroupSeparator,
} from '@/components/liquid-glass/glass-button-group';
import { GlassTabs } from '@/components/liquid-glass/glass-tabs';
import appIconUrl from '../../src-tauri/icons/128x128.png';

export type MainTab = 'workspace' | 'canonical';

interface TitleBarProps {
  activeTab: MainTab;
  onTabChange: (tab: MainTab) => void;
  safePushCount: number;
  canonicalDirty: boolean;
  refreshing: boolean;
  pushingAll: boolean;
  onPushAllSafe: () => void;
  onRefresh: () => void;
  onOpenSettings: () => void;
  hasUpdateBadge?: boolean;
}

export function TitleBar({
  activeTab,
  onTabChange,
  safePushCount,
  canonicalDirty,
  refreshing,
  pushingAll,
  onPushAllSafe,
  onRefresh,
  onOpenSettings,
  hasUpdateBadge = false,
}: TitleBarProps) {
  const [maximized, setMaximized] = useState(false);
  const [spinning, setSpinning] = useState(false);
  const spinTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (spinTimerRef.current !== null) {
        window.clearTimeout(spinTimerRef.current);
      }
    };
  }, []);

  const handleRefreshClick = () => {
    if (refreshing) return;
    setSpinning(true);
    if (spinTimerRef.current !== null) {
      window.clearTimeout(spinTimerRef.current);
    }
    spinTimerRef.current = window.setTimeout(() => {
      setSpinning(false);
      spinTimerRef.current = null;
    }, 480);
    onRefresh();
  };

  useEffect(() => {
    const win = getCurrentWindow();
    void win.isMaximized().then(setMaximized).catch(() => {});
    let unlisten: (() => void) | undefined;
    void win
      .onResized(() => {
        void win.isMaximized().then(setMaximized).catch(() => {});
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      unlisten?.();
    };
  }, []);

  const handleMinimize = () => void getCurrentWindow().minimize().catch(() => {});
  const handleToggleMax = () => void getCurrentWindow().toggleMaximize().catch(() => {});
  const handleClose = () => void getCurrentWindow().close().catch(() => {});

  return (
    <header className="sticky top-0 z-30 shrink-0 border-b border-black/[0.07] bg-[#EEF2F7]/80 backdrop-blur-xl dark:border-white/[0.08] dark:bg-[#0B0E14]/82">
      <div className="flex h-[52px] w-full items-center px-3.5 select-none">
        {/* Left: Brand (drag region) */}
        <div data-tauri-drag-region className="flex shrink-0 items-center gap-2">
          <img
            src={appIconUrl}
            alt="Agent Rules"
            draggable={false}
            className="pointer-events-none h-8 w-8 shrink-0 object-contain select-none"
          />
          <span
            data-tauri-drag-region
            className="text-[14px] font-semibold tracking-tight text-[#1D1D1F] dark:text-[#F3F5F9]"
          >
            Agent Rules
          </span>
        </div>

        <div data-tauri-drag-region className="min-w-2 flex-1 self-stretch" />

        {/* Center: Primary Navigation */}
        <GlassTabs<MainTab>
          aria-label="主视图切换"
          size="sm"
          value={activeTab}
          onValueChange={onTabChange}
          highlightClassName="bg-white dark:bg-[#232A38]"
          options={[
            {
              value: 'workspace',
              label: '同步工作台',
              icon: <GitCompareArrows />,
            },
            {
              value: 'canonical',
              label: (
                <span className="inline-flex items-center gap-1.5">
                  <span>权威文本</span>
                  {canonicalDirty && (
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                  )}
                </span>
              ),
              icon: <FileCode2 />,
            },
          ]}
        />

        <div data-tauri-drag-region className="min-w-2 flex-1 self-stretch" />

        {/* Right: Actions + Window Controls */}
        <div className="flex shrink-0 items-center gap-2">
          <GlassButton
            size="sm"
            material={safePushCount > 0 ? 'tinted' : 'clear'}
            disabled={safePushCount === 0 || pushingAll}
            onClick={onPushAllSafe}
            icon={<Send />}
            iconPosition="start"
            className={
              safePushCount > 0
                ? 'min-w-[92px] bg-[#007AFF] px-3! text-white dark:bg-[#0A84FF]'
                : 'min-w-[92px] px-3!'
            }
          >
            {pushingAll
              ? '推送中'
              : safePushCount > 0
                ? `推送 ${safePushCount} 项`
                : '无待推送'}
          </GlassButton>

          <GlassButton
            size="sm"
            onClick={handleRefreshClick}
            icon={<RefreshCw className={spinning || refreshing ? 'animate-spin' : undefined} />}
            iconPosition="start"
            className="px-2.5!"
          >
            校验
          </GlassButton>

          <GlassButton
            size="sm"
            onClick={onOpenSettings}
            aria-label="设置"
            data-tooltip={hasUpdateBadge ? '设置（发现新版本）' : '设置'}
            className="relative w-8 px-0!"
          >
            <Settings />
            {hasUpdateBadge && (
              <span className="pointer-events-none absolute top-1 right-1 h-2 w-2 rounded-full bg-rose-500" />
            )}
          </GlassButton>

          <GlassButtonGroup
            size="sm"
            material="clear"
            aria-label="窗口控制"
            className="ml-0.5"
          >
            <GlassButtonGroupItem
              onClick={handleMinimize}
              aria-label="最小化"
              className="px-2.5!"
            >
              <Minus />
            </GlassButtonGroupItem>
            <GlassButtonGroupItem
              onClick={handleToggleMax}
              aria-label={maximized ? '还原' : '最大化'}
              className="px-2.5!"
            >
              {maximized ? <Copy /> : <Square />}
            </GlassButtonGroupItem>
            <GlassButtonGroupSeparator />
            <GlassButtonGroupItem
              onClick={handleClose}
              aria-label="关闭"
              className="px-2.5! text-rose-600 hover:text-rose-700 dark:text-rose-400 dark:hover:text-rose-300"
            >
              <X />
            </GlassButtonGroupItem>
          </GlassButtonGroup>
        </div>
      </div>
    </header>
  );
}
