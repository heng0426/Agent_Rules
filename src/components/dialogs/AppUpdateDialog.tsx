import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FolderDown,
  Loader2,
  RefreshCw,
  Shield,
  Sparkles,
} from 'lucide-react';
import {
  GlassDialog,
  GlassDialogContent,
  GlassDialogFooter,
  GlassDialogIcon,
  GlassDialogTitle,
} from '@/components/liquid-glass/glass-dialog';
import type { AppUpdateStatus } from '@/types/rules';

interface AppUpdateDialogProps {
  open: boolean;
  status: AppUpdateStatus | null;
  onOpenChange: (open: boolean) => void;
  onStartDownload: () => Promise<void>;
  onCancelDownload: () => Promise<void>;
  onApplyUpdate: () => Promise<void>;
  onSkipVersion: (version: string) => Promise<void>;
  onExportManual: () => Promise<void>;
  onRelaunchAdmin: () => Promise<void>;
  onRetryCheck: () => Promise<void>;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return idx === 0 ? `${Math.round(val)} B` : `${val.toFixed(1)} ${units[idx]}`;
}

export function AppUpdateDialog({
  open,
  status,
  onOpenChange,
  onStartDownload,
  onCancelDownload,
  onApplyUpdate,
  onSkipVersion,
  onExportManual,
  onRelaunchAdmin,
  onRetryCheck,
}: AppUpdateDialogProps) {
  const [busyAction, setBusyAction] = useState<string | null>(null);

  if (!status) return null;

  const latest = status.latestWindows;
  const phase = status.phase;
  const isDownloading = phase === 'downloading';
  const isVerifying = phase === 'verifying';
  const isInstalling = phase === 'installing';
  const isReady = phase === 'ready_to_install';
  const isError = phase === 'error';

  const runAction = async (key: string, fn: () => Promise<void>) => {
    if (busyAction) return;
    setBusyAction(key);
    try {
      await fn();
    } finally {
      setBusyAction(null);
    }
  };

  const title = (() => {
    if (isDownloading) return `正在下载 V${latest?.version ?? ''}`;
    if (isVerifying) return '正在校验更新包';
    if (isInstalling) return '正在替换程序并重启';
    if (isReady) return `V${latest?.version ?? ''} 已准备就绪`;
    if (isError) return '更新未完成';
    return `发现新版本 V${latest?.version ?? ''}`;
  })();

  const iconNode = (() => {
    if (isDownloading || isVerifying || isInstalling) {
      return <Loader2 className="animate-spin text-[#007AFF] dark:text-[#0A84FF]" />;
    }
    if (isReady) {
      return <CheckCircle2 className="text-emerald-500" />;
    }
    if (isError) {
      return <AlertTriangle className="text-rose-500" />;
    }
    return <Sparkles className="text-[#007AFF] dark:text-[#0A84FF]" />;
  })();

  return (
    <GlassDialog
      open={open}
      onOpenChange={(next) => {
        if (isInstalling) return;
        onOpenChange(next);
      }}
    >
      <GlassDialogContent>
        <div className="flex items-center justify-between">
          <GlassDialogIcon>{iconNode}</GlassDialogIcon>
          {latest && (
            <span className="rounded-full bg-current/8 px-2.5 py-0.5 font-mono-code text-[11px] font-medium opacity-75">
              V{status.currentVersion} → V{latest.version}
            </span>
          )}
        </div>

        <GlassDialogTitle>{title}</GlassDialogTitle>

        {latest && (
          <div className="-mt-2 flex flex-wrap items-center gap-2 text-[12px] opacity-70">
            <span className="font-mono-code">{formatBytes(latest.sizeBytes)}</span>
            {status.publishedAt && <span>· {status.publishedAt}</span>}
            {status.stagedReady && !isDownloading && !isVerifying && (
              <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-700 opacity-100 dark:text-emerald-300">
                已校验缓存
              </span>
            )}
          </div>
        )}

        {status.changelog.length > 0 && !isInstalling && (
          <div className="max-h-40 space-y-1.5 overflow-x-hidden overflow-y-auto rounded-2xl border border-current/10 bg-black/4 px-3.5 py-3 text-[12.5px] leading-relaxed dark:bg-white/5">
            {status.changelog.map((line, idx) => (
              <div key={idx} className="flex items-start gap-2">
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#007AFF] dark:bg-[#0A84FF]" />
                <span>{line}</span>
              </div>
            ))}
          </div>
        )}

        {(isDownloading || isVerifying) && (
          <div className="space-y-2 rounded-2xl border border-current/10 bg-black/4 px-3.5 py-3 dark:bg-white/5">
            <div className="h-2 w-full overflow-hidden rounded-full bg-black/10 dark:bg-white/12">
              {isVerifying ? (
                <div className="h-full w-full animate-pulse rounded-full bg-emerald-500/80" />
              ) : (
                <div
                  className="h-full rounded-full bg-[#007AFF] transition-[width] duration-150 ease-out dark:bg-[#0A84FF]"
                  style={{ width: `${Math.min(100, Math.max(0, status.percent))}%` }}
                />
              )}
            </div>
            <div className="flex items-center justify-between font-mono-code text-[11.5px] opacity-75 tabular-nums">
              {isVerifying ? (
                <span>正在核对 SHA-256 与文件完整性…</span>
              ) : (
                <>
                  <span>
                    {formatBytes(status.downloadedBytes)} / {formatBytes(status.totalBytes)}
                    {status.speedBps > 0 ? ` · ${formatBytes(status.speedBps)}/s` : ''}
                  </span>
                  <span className="font-semibold opacity-100">{status.percent}%</span>
                </>
              )}
            </div>
          </div>
        )}

        {isReady && !status.canSelfReplace && status.selfReplaceBlockReason && (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-300">
            {status.selfReplaceBlockReason}
          </div>
        )}

        {isError && status.error && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2.5 text-[12.5px] text-rose-700 dark:text-rose-300">
            {status.error}
          </div>
        )}

        {phase === 'available' && latest && (
          <GlassDialogFooter>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                void runAction('skip', async () => {
                  await onSkipVersion(latest.version);
                  onOpenChange(false);
                })
              }
              className="inline-flex h-11 cursor-pointer items-center justify-center rounded-full bg-current/10 px-4 text-[14px] font-semibold transition-[background-color,scale] duration-150 hover:bg-current/15 active:scale-[0.97] disabled:opacity-40"
            >
              跳过此版
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void runAction('download', onStartDownload)}
              className="inline-flex h-11 cursor-pointer items-center justify-center gap-1.5 rounded-full bg-[#0088ff] px-4 text-[14px] font-semibold text-white transition-[filter,scale] duration-150 hover:brightness-95 active:scale-[0.97] disabled:opacity-40 dark:bg-[#0091ff]"
            >
              <Download className="h-4 w-4" />
              {busyAction === 'download' ? '准备中...' : '立即下载'}
            </button>
          </GlassDialogFooter>
        )}

        {(isDownloading || isVerifying) && (
          <GlassDialogFooter>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void runAction('cancel', onCancelDownload)}
              className="inline-flex h-11 cursor-pointer items-center justify-center rounded-full bg-neutral-900/10 px-4 text-[14px] font-semibold text-[#ff383c] transition-[background-color,scale] duration-150 hover:bg-neutral-900/15 active:scale-[0.97] disabled:opacity-40 dark:bg-white/10 dark:text-[#ff4245] dark:hover:bg-white/15"
            >
              取消下载
            </button>
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="inline-flex h-11 cursor-pointer items-center justify-center rounded-full bg-current/10 px-4 text-[14px] font-semibold transition-[background-color,scale] duration-150 hover:bg-current/15 active:scale-[0.97]"
            >
              后台下载
            </button>
          </GlassDialogFooter>
        )}

        {isReady && status.canSelfReplace && (
          <GlassDialogFooter>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => onOpenChange(false)}
              className="inline-flex h-11 cursor-pointer items-center justify-center rounded-full bg-current/10 px-4 text-[14px] font-semibold transition-[background-color,scale] duration-150 hover:bg-current/15 active:scale-[0.97] disabled:opacity-40"
            >
              稍后重启
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void runAction('apply', onApplyUpdate)}
              className="inline-flex h-11 cursor-pointer items-center justify-center gap-1.5 rounded-full bg-[#0088ff] px-4 text-[14px] font-semibold text-white transition-[filter,scale] duration-150 hover:brightness-95 active:scale-[0.97] disabled:opacity-40 dark:bg-[#0091ff]"
            >
              <RefreshCw className="h-4 w-4" />
              {busyAction === 'apply' ? '正在重启...' : '立即重启并更新'}
            </button>
          </GlassDialogFooter>
        )}

        {isReady && !status.canSelfReplace && (
          <GlassDialogFooter stack>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => onOpenChange(false)}
              className="inline-flex h-11 cursor-pointer items-center justify-center rounded-full bg-current/10 px-4 text-[14px] font-semibold transition-[background-color,scale] duration-150 hover:bg-current/15 active:scale-[0.97] disabled:opacity-40"
            >
              关闭
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void runAction('admin', onRelaunchAdmin)}
              className="inline-flex h-11 cursor-pointer items-center justify-center gap-1.5 rounded-full bg-current/10 px-4 text-[14px] font-semibold transition-[background-color,scale] duration-150 hover:bg-current/15 active:scale-[0.97] disabled:opacity-40"
            >
              <Shield className="h-4 w-4" />
              以管理员权限重启
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void runAction('export', onExportManual)}
              className="inline-flex h-11 cursor-pointer items-center justify-center gap-1.5 rounded-full bg-[#0088ff] px-4 text-[14px] font-semibold text-white transition-[filter,scale] duration-150 hover:brightness-95 active:scale-[0.97] disabled:opacity-40 dark:bg-[#0091ff]"
            >
              <FolderDown className="h-4 w-4" />
              保存到下载目录
            </button>
          </GlassDialogFooter>
        )}

        {isError && (
          <GlassDialogFooter stack={status.stagedReady}>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => onOpenChange(false)}
              className="inline-flex h-11 cursor-pointer items-center justify-center rounded-full bg-current/10 px-4 text-[14px] font-semibold transition-[background-color,scale] duration-150 hover:bg-current/15 active:scale-[0.97]"
            >
              关闭
            </button>
            {status.stagedReady && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void runAction('export', onExportManual)}
                className="inline-flex h-11 cursor-pointer items-center justify-center gap-1.5 rounded-full bg-current/10 px-4 text-[14px] font-semibold transition-[background-color,scale] duration-150 hover:bg-current/15 active:scale-[0.97]"
              >
                <FolderDown className="h-4 w-4" />
                保存到下载目录
              </button>
            )}
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                void runAction('retry', latest ? onStartDownload : onRetryCheck)
              }
              className="inline-flex h-11 cursor-pointer items-center justify-center rounded-full bg-[#0088ff] px-4 text-[14px] font-semibold text-white transition-[filter,scale] duration-150 hover:brightness-95 active:scale-[0.97] dark:bg-[#0091ff]"
            >
              {latest ? '重试下载' : '重新检查'}
            </button>
          </GlassDialogFooter>
        )}
      </GlassDialogContent>
    </GlassDialog>
  );
}
