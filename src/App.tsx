import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { GlassButton } from '@/components/liquid-glass/glass-button';
import {
  GlassDialog,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogTitle,
} from '@/components/liquid-glass/glass-dialog';
import { GlassToaster, toast } from '@/components/liquid-glass/glass-toast';
import { AppContextMenu } from '@/components/AppContextMenu';
import { AppTooltipHost } from '@/components/AppTooltipHost';
import { CanonicalEditorView } from '@/components/CanonicalEditorView';
import { TargetDetailPane } from '@/components/TargetDetailPane';
import { TargetSidebar } from '@/components/TargetSidebar';
import { TitleBar, type MainTab } from '@/components/TitleBar';
import { AddTargetDialog } from '@/components/dialogs/AddTargetDialog';
import { AppUpdateDialog } from '@/components/dialogs/AppUpdateDialog';
import { BackupHistoryDialog } from '@/components/dialogs/BackupHistoryDialog';
import { OnboardingDialog } from '@/components/dialogs/OnboardingDialog';
import { SettingsDialog } from '@/components/dialogs/SettingsDialog';
import { WriteBackDialog } from '@/components/dialogs/WriteBackDialog';
import { EVENT_RULES_CHANGED, STATUS_META, api } from '@/lib/api';
import { applyThemeDom, getCachedTheme } from '@/lib/theme';
import type {
  AppUpdateStatus,
  BatchSyncReport,
  DashboardSnapshot,
  InsertPosition,
  PresetProbe,
  ResolvedTarget,
  SyncMode,
  TargetDiffResult,
  ThemeMode,
  WatchChangePayload,
} from '@/types/rules';

type RemoveConfirm =
  | { kind: 'target'; id: string; name: string; ruleName?: string }
  | { kind: 'rule'; ruleId: string; name: string };

function mergeRelativeOrder(current: string[], subset: string[], ignoreCase: boolean): string[] {
  const eq = (a: string, b: string) =>
    ignoreCase ? a.toLowerCase() === b.toLowerCase() : a === b;
  const deduped: string[] = [];
  for (const item of subset) {
    if (!deduped.some((x) => eq(x, item))) deduped.push(item);
  }
  const presentQueue = deduped.filter((s) => current.some((c) => eq(c, s)));
  let qIdx = 0;
  const merged = current.map((item) =>
    deduped.some((s) => eq(item, s)) ? (presentQueue[qIdx++] ?? item) : item,
  );
  for (const item of deduped) {
    if (!merged.some((m) => eq(m, item))) merged.push(item);
  }
  return merged;
}

function applyOptimisticReorder(
  prev: DashboardSnapshot | null,
  itemIds: string[],
  ruleId: string | null,
): DashboardSnapshot | null {
  if (!prev) return prev;
  if (ruleId) {
    const nextRules = prev.config.directoryRules.map((r) =>
      r.id === ruleId
        ? { ...r, subdirOrder: mergeRelativeOrder(r.subdirOrder, itemIds, true) }
        : r,
    );
    const ruleTargets = prev.targets.filter(
      (t) => t.sourceKind.kind === 'directory_rule' && t.sourceKind.ruleId === ruleId,
    );
    const bySubdir = new Map(
      ruleTargets.map((t) => [
        t.sourceKind.kind === 'directory_rule' ? t.sourceKind.subdirName.toLowerCase() : '',
        t,
      ]),
    );
    const reorderedGroup: ResolvedTarget[] = [];
    for (const sub of itemIds) {
      const hit = bySubdir.get(sub.toLowerCase());
      if (hit) {
        reorderedGroup.push(hit);
        bySubdir.delete(sub.toLowerCase());
      }
    }
    for (const rest of ruleTargets) {
      if (!reorderedGroup.includes(rest)) reorderedGroup.push(rest);
    }
    let idx = 0;
    const nextTargets = prev.targets.map((t) =>
      t.sourceKind.kind === 'directory_rule' && t.sourceKind.ruleId === ruleId
        ? (reorderedGroup[idx++] ?? t)
        : t,
    );
    return {
      ...prev,
      config: { ...prev.config, directoryRules: nextRules },
      targets: nextTargets,
    };
  }

  const currentTop: string[] = [];
  for (const id of prev.config.sidebarOrder) {
    if (
      !currentTop.includes(id) &&
      (prev.config.targets.some((t) => t.id === id) ||
        prev.config.directoryRules.some((r) => r.id === id))
    ) {
      currentTop.push(id);
    }
  }
  for (const t of prev.config.targets) {
    if (!currentTop.includes(t.id)) currentTop.push(t.id);
  }
  for (const r of prev.config.directoryRules) {
    if (!currentTop.includes(r.id)) currentTop.push(r.id);
  }
  const nextSidebarOrder = mergeRelativeOrder(currentTop, itemIds, false);
  return {
    ...prev,
    config: { ...prev.config, sidebarOrder: nextSidebarOrder },
  };
}

export default function App() {
  const [activeTab, setActiveTab] = useState<MainTab>('workspace');
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [presets, setPresets] = useState<PresetProbe[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeDiff, setActiveDiff] = useState<TargetDiffResult | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);

  // Canonical editor state
  const [diskCanonical, setDiskCanonical] = useState('');
  const [draftCanonical, setDraftCanonical] = useState('');
  const [externalConflict, setExternalConflict] = useState(false);
  const [savingCanonical, setSavingCanonical] = useState(false);

  // Dialog & action states
  const [addOpen, setAddOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [updateStatus, setUpdateStatus] = useState<AppUpdateStatus | null>(null);
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false);
  const [writeBackTarget, setWriteBackTarget] = useState<ResolvedTarget | null>(null);

  useEffect(() => {
    void api.getAppUpdateState().then(setUpdateStatus).catch(() => {});
    void api
      .consumePostUpdateNotice()
      .then((notice) => {
        if (notice) toast.success(notice);
      })
      .catch(() => {});
    let unlistenUpdate: (() => void) | undefined;
    void listen<AppUpdateStatus>('app-update-state', (ev) => {
      if (ev.payload) setUpdateStatus(ev.payload);
    }).then((fn) => {
      unlistenUpdate = fn;
    });
    return () => {
      unlistenUpdate?.();
    };
  }, []);
  const [backupScope, setBackupScope] = useState<{ scopeId: string; title: string } | null>(null);
  const [removeConfirm, setRemoveConfirm] = useState<RemoveConfirm | null>(null);
  const lastRemoveRef = useRef<RemoveConfirm | null>(null);
  if (removeConfirm) {
    lastRemoveRef.current = removeConfirm;
  }

  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pushingAll, setPushingAll] = useState(false);
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => getCachedTheme());

  const canonicalDirty = draftCanonical !== diskCanonical;
  const canonicalDirtyRef = useRef(canonicalDirty);
  canonicalDirtyRef.current = canonicalDirty;
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;

  // Sync theme synchronously before paint so Liquid Glass controls never sample stale colors
  useLayoutEffect(() => {
    applyThemeDom(themeMode);
    if (themeMode !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = () => applyThemeDom('system');
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, [themeMode]);

  const loadDiffFor = useCallback(async (targetId: string | null, silent = false) => {
    if (!targetId) {
      setActiveDiff(null);
      return;
    }
    if (!silent) {
      setLoadingDiff(true);
    }
    try {
      const diff = await api.getTargetDiff(targetId);
      setActiveDiff((prev) => {
        if (
          prev &&
          prev.target.id === diff.target.id &&
          prev.target.status === diff.target.status &&
          prev.target.mode === diff.target.mode &&
          prev.canonicalText === diff.canonicalText &&
          prev.targetManagedText === diff.targetManagedText &&
          prev.targetFullText === diff.targetFullText
        ) {
          return prev;
        }
        return diff;
      });
    } catch {
      if (!silent) {
        setActiveDiff(null);
      }
    } finally {
      if (!silent) {
        setLoadingDiff(false);
      }
    }
  }, []);

  const syncCanonicalFromDisk = useCallback(async (forceResetDraft: boolean) => {
    try {
      const doc = await api.getCanonicalContent();
      setDiskCanonical(doc.content);
      if (forceResetDraft || !canonicalDirtyRef.current) {
        setDraftCanonical(doc.content);
        setExternalConflict(false);
      } else {
        setExternalConflict(true);
      }
    } catch {
      // ignore if canonical doesn't exist yet
    }
  }, []);

  const applySnapshot = useCallback(
    (next: DashboardSnapshot) => {
      setSnapshot(next);
      setThemeMode(next.config.theme);
      setSelectedId((prev) => {
        if (prev && next.targets.some((t) => t.id === prev)) {
          return prev;
        }
        return next.targets[0]?.id ?? null;
      });
    },
    [],
  );

  const refreshAll = useCallback(
    async (silent = false, notifyManual = false) => {
      if (!silent) setRefreshing(true);
      try {
        const [dash, probeList] = await Promise.all([api.getDashboard(), api.getPresets()]);
        applySnapshot(dash);
        setPresets(probeList);
        await syncCanonicalFromDisk(false);
        const targetToLoad =
          selectedIdRef.current && dash.targets.some((t) => t.id === selectedIdRef.current)
            ? selectedIdRef.current
            : (dash.targets[0]?.id ?? null);
        await loadDiffFor(targetToLoad, true);
        if (notifyManual) {
          const pending = dash.targets.filter(
            (t) => !t.ignored && STATUS_META[t.status].needsAttention,
          ).length;
          if (pending === 0) {
            toast.success('校验完成：全部副本一致');
          } else {
            toast.info(`校验完成：${pending} 项待处理`);
          }
        }
      } catch (err) {
        toast.error(String(err));
      } finally {
        if (!silent) setRefreshing(false);
      }
    },
    [applySnapshot, loadDiffFor, syncCanonicalFromDisk],
  );

  // Initial load
  useEffect(() => {
    void refreshAll(false);
  }, [refreshAll]);

  // Reload Diff whenever selection changes
  useEffect(() => {
    void loadDiffFor(selectedId, false);
  }, [selectedId, loadDiffFor]);

  // Real-time Rust file watcher listener
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void listen<WatchChangePayload>(EVENT_RULES_CHANGED, (event) => {
      void (async () => {
        try {
          const dash = await api.getDashboard();
          applySnapshot(dash);
          if (event.payload.canonicalChanged) {
            await syncCanonicalFromDisk(false);
          }
          const curId = selectedIdRef.current;
          if (curId && dash.targets.some((t) => t.id === curId)) {
            await loadDiffFor(curId, true);
          }
        } catch {
          // ignore transient watcher reload errors
        }
      })();
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [applySnapshot, loadDiffFor, syncCanonicalFromDisk]);

  const selectedTarget = useMemo(
    () => snapshot?.targets.find((t) => t.id === selectedId) ?? null,
    [snapshot, selectedId],
  );

  const safePushCount = useMemo(
    () =>
      snapshot?.targets.filter((t) => t.enabled && !t.ignored && t.status === 'source_ahead')
        .length ?? 0,
    [snapshot],
  );

  const announceBatchReport = (prefix: string, report: BatchSyncReport) => {
    const parts: string[] = [];
    if (report.pushed.length > 0) parts.push(`已同步 ${report.pushed.length} 项`);
    if (report.skipped.length > 0) parts.push(`跳过保护 ${report.skipped.length} 项`);
    if (report.failed.length > 0) parts.push(`失败 ${report.failed.length} 项`);
    if (report.failed.length > 0) {
      toast.error(`${prefix}：${parts.join('，')}`);
    } else {
      toast.success(parts.length > 0 ? `${prefix}：${parts.join('，')}` : prefix);
    }
  };

  const handleSaveCanonical = useCallback(async () => {
    setSavingCanonical(true);
    try {
      const next = await api.saveCanonicalContent(draftCanonical);
      setDiskCanonical(draftCanonical);
      setExternalConflict(false);
      applySnapshot(next);
      await loadDiffFor(selectedIdRef.current, true);
      toast.success('权威文本已保存');
    } catch (err) {
      toast.error(String(err));
    } finally {
      setSavingCanonical(false);
    }
  }, [draftCanonical, applySnapshot, loadDiffFor]);

  const handlePushTarget = async (targetId: string, allowCreate: boolean) => {
    setBusy(true);
    try {
      const next = await api.pushTarget(targetId, allowCreate);
      applySnapshot(next);
      await loadDiffFor(targetId, true);
      toast.success(allowCreate ? '已创建并同步副本' : '已推送权威文本至副本');
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePushAllSafe = async () => {
    setPushingAll(true);
    try {
      const res = await api.pushAllSafe();
      applySnapshot(res.snapshot);
      await loadDiffFor(selectedIdRef.current, true);
      announceBatchReport('批量安全推送完成', res.report);
    } catch (err) {
      toast.error(String(err));
    } finally {
      setPushingAll(false);
    }
  };

  const handleInitManagedBlock = async (targetId: string, position: InsertPosition) => {
    setBusy(true);
    try {
      const next = await api.initManagedBlock(targetId, position);
      applySnapshot(next);
      await loadDiffFor(targetId, true);
      toast.success('已安全插入受管区块并同步，原有内容已保留');
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmWriteBack = async (targetId: string, cascadePushOthers: boolean) => {
    setBusy(true);
    try {
      const res = await api.writeBackTarget(targetId, cascadePushOthers);
      setWriteBackTarget(null);
      applySnapshot(res.snapshot);
      await syncCanonicalFromDisk(true);
      await loadDiffFor(targetId, true);
      announceBatchReport('已回写至权威文本', res.report);
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleResolveConflict = async (
    targetId: string,
    mergedText: string,
    pushOthers: boolean,
  ) => {
    setBusy(true);
    try {
      const res = await api.resolveConflict(targetId, mergedText, pushOthers);
      applySnapshot(res.snapshot);
      await syncCanonicalFromDisk(true);
      await loadDiffFor(targetId, true);
      announceBatchReport('冲突已合并解决', res.report);
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleMode = async (targetId: string, mode: SyncMode) => {
    setBusy(true);
    try {
      const next = await api.updateTargetOptions({ targetId, mode });
      applySnapshot(next);
      await loadDiffFor(targetId, true);
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleIgnored = async (targetId: string, ignored: boolean) => {
    setBusy(true);
    try {
      const next = await api.updateTargetOptions({ targetId, ignored });
      applySnapshot(next);
      toast.info(ignored ? '已忽略该用户副本' : '已恢复纳管该用户副本');
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRestoreRuleSubdir = async (ruleId: string, subdir: string | null) => {
    setBusy(true);
    try {
      const next = await api.restoreRuleSubdirs(ruleId, subdir);
      applySnapshot(next);
      toast.success(subdir ? '已恢复该用户副本' : '已恢复全部已移出的用户副本');
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleReorderSidebar = async (itemIds: string[], ruleId: string | null) => {
    setSnapshot((prev) => applyOptimisticReorder(prev, itemIds, ruleId));
    try {
      const next = await api.reorderSidebarItems(itemIds, ruleId);
      applySnapshot(next);
    } catch (err) {
      toast.error(String(err));
      void refreshAll(true);
    }
  };

  const requestRemoveTarget = (target: ResolvedTarget) => {
    setRemoveConfirm({
      kind: 'target',
      id: target.id,
      name: target.name,
      ruleName:
        target.sourceKind.kind === 'directory_rule' ? target.sourceKind.ruleName : undefined,
    });
  };

  const handleConfirmRemove = async () => {
    const active = removeConfirm ?? lastRemoveRef.current;
    if (!active) return;
    setBusy(true);
    try {
      const next =
        active.kind === 'rule'
          ? await api.removeTarget('', active.ruleId)
          : await api.removeTarget(active.id, null);
      setRemoveConfirm(null);
      applySnapshot(next);
      setPresets(await api.getPresets());
      toast.info(`已移出「${active.name}」（磁盘原文件未删除）`);
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleOpenAdd = async () => {
    try {
      setPresets(await api.getPresets());
    } catch {
      // keep previous presets
    }
    setAddOpen(true);
  };

  const handleOpenEditor = async (path: string) => {
    try {
      await api.openInEditor(path);
    } catch (err) {
      toast.error(String(err));
    }
  };

  const handleOpenExplorer = async (path: string) => {
    try {
      await api.openInExplorer(path);
    } catch (err) {
      toast.error(String(err));
    }
  };

  const removeActive = removeConfirm ?? lastRemoveRef.current;

  return (
    <div className="app-ambient-bg fixed inset-0 flex flex-col overflow-clip">
      <TitleBar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        safePushCount={safePushCount}
        canonicalDirty={canonicalDirty}
        refreshing={refreshing}
        pushingAll={pushingAll}
        onPushAllSafe={handlePushAllSafe}
        onRefresh={() => void refreshAll(false, true)}
        onOpenSettings={() => setSettingsOpen(true)}
        hasUpdateBadge={Boolean(
          updateStatus?.latestWindows &&
            (!updateStatus.skipped || updateStatus.phase === 'ready_to_install'),
        )}
      />

      {activeTab === 'workspace' ? (
        <main className="flex min-h-0 flex-1 overflow-hidden">
          <TargetSidebar
            targets={snapshot?.targets ?? []}
            directoryRules={snapshot?.config.directoryRules ?? []}
            sidebarOrder={snapshot?.config.sidebarOrder ?? []}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onOpenAdd={() => void handleOpenAdd()}
            onRemoveRule={(ruleId, name) =>
              setRemoveConfirm({ kind: 'rule', ruleId, name })
            }
            onRemoveTarget={requestRemoveTarget}
            onToggleIgnored={handleToggleIgnored}
            onRestoreRuleSubdir={(ruleId, subdir) => void handleRestoreRuleSubdir(ruleId, subdir)}
            onReorder={(itemIds, ruleId) => void handleReorderSidebar(itemIds, ruleId)}
            onOpenEditor={handleOpenEditor}
            onOpenExplorer={handleOpenExplorer}
            onOpenBackups={(scopeId, title) => setBackupScope({ scopeId, title })}
          />
          <TargetDetailPane
            target={selectedTarget}
            diff={activeDiff}
            loadingDiff={loadingDiff}
            busy={busy}
            onPush={handlePushTarget}
            onRequestWriteBack={setWriteBackTarget}
            onInitManagedBlock={handleInitManagedBlock}
            onResolveConflict={handleResolveConflict}
            onToggleMode={handleToggleMode}
            onToggleIgnored={handleToggleIgnored}
            onRemoveTarget={requestRemoveTarget}
            onOpenBackups={(scopeId, title) => setBackupScope({ scopeId, title })}
            onOpenEditor={handleOpenEditor}
            onOpenExplorer={handleOpenExplorer}
          />
        </main>
      ) : snapshot ? (
        <main className="flex min-h-0 flex-1 overflow-hidden">
          <CanonicalEditorView
            info={snapshot.canonical}
            diskContent={diskCanonical}
            draft={draftCanonical}
            dirty={canonicalDirty}
            externalConflict={externalConflict}
            saving={savingCanonical}
            onDraftChange={setDraftCanonical}
            onSave={() => void handleSaveCanonical()}
            onReloadDisk={() => void syncCanonicalFromDisk(true)}
            onOpenEditor={handleOpenEditor}
            onOpenExplorer={handleOpenExplorer}
            onOpenBackups={(scopeId, title) => setBackupScope({ scopeId, title })}
          />
        </main>
      ) : null}

      {/* Controlled Liquid Glass Dialogs (always mounted to preserve 150ms exit animation) */}
      <OnboardingDialog
        open={Boolean(snapshot?.needsOnboarding)}
        presets={presets}
        busy={busy}
        onComplete={async (importFromPath, presetIds) => {
          setBusy(true);
          try {
            const next = await api.completeOnboarding(importFromPath, presetIds);
            applySnapshot(next);
            setPresets(await api.getPresets());
            await syncCanonicalFromDisk(true);
            await loadDiffFor(next.targets[0]?.id ?? null);
            toast.success('权威文本与投影清单初始化完成');
          } catch (err) {
            toast.error(String(err));
          } finally {
            setBusy(false);
          }
        }}
      />

      <AddTargetDialog
        open={addOpen}
        presets={presets}
        busy={busy}
        onOpenChange={setAddOpen}
        onAddPresets={async (ids) => {
          setBusy(true);
          try {
            const next = await api.addPresetTargets(ids);
            applySnapshot(next);
            setPresets(await api.getPresets());
            toast.success(`已添加 ${ids.length} 项预设`);
          } catch (err) {
            toast.error(String(err));
          } finally {
            setBusy(false);
          }
        }}
        onAddCustomFile={async (payload) => {
          setBusy(true);
          try {
            const next = await api.addCustomTarget({
              name: payload.name,
              path: payload.path,
              mode: payload.mode,
              markers:
                payload.startMarker && payload.endMarker
                  ? { startMarker: payload.startMarker, endMarker: payload.endMarker }
                  : null,
            });
            applySnapshot(next);
            toast.success(`已添加「${payload.name}」`);
          } catch (err) {
            toast.error(String(err));
          } finally {
            setBusy(false);
          }
        }}
        onAddDirectoryRule={async (payload) => {
          setBusy(true);
          try {
            const next = await api.addDirectoryRule(payload);
            applySnapshot(next);
            toast.success(`已添加目录规则「${payload.name}」`);
          } catch (err) {
            toast.error(String(err));
          } finally {
            setBusy(false);
          }
        }}
      />

      <WriteBackDialog
        target={writeBackTarget}
        allTargets={snapshot?.targets ?? []}
        busy={busy}
        onClose={() => setWriteBackTarget(null)}
        onConfirm={handleConfirmWriteBack}
      />

      <BackupHistoryDialog
        scope={backupScope}
        busy={busy}
        onClose={() => setBackupScope(null)}
        onRestore={async (scopeId, backupId) => {
          setBusy(true);
          try {
            const next = await api.restoreBackup(scopeId, backupId);
            applySnapshot(next);
            await syncCanonicalFromDisk(true);
            await loadDiffFor(selectedIdRef.current, true);
            toast.success('已回滚至所选快照（原版本已自动归档）');
          } catch (err) {
            toast.error(String(err));
          } finally {
            setBusy(false);
          }
        }}
      />

      {snapshot && (
        <SettingsDialog
          open={settingsOpen}
          appVersion={snapshot.appVersion}
          config={snapshot.config}
          dataDir={snapshot.dataDir}
          busy={busy}
          updateStatus={updateStatus}
          onOpenChange={setSettingsOpen}
          onSave={async (payload) => {
            setBusy(true);
            try {
              const next = await api.updateSettings(payload);
              applySnapshot(next);
              await syncCanonicalFromDisk(true);
              await loadDiffFor(selectedIdRef.current, true);
              toast.success('设置已保存');
            } catch (err) {
              toast.error(String(err));
              throw err;
            } finally {
              setBusy(false);
            }
          }}
          onSaveAutoCheck={async (autoCheck) => {
            try {
              await api.saveUpdateSettings(autoCheck);
              setSnapshot((prev) =>
                prev
                  ? {
                      ...prev,
                      config: {
                        ...prev.config,
                        update: {
                          autoCheck,
                          skippedVersion: prev.config.update?.skippedVersion ?? '',
                          lastCheckedAt: prev.config.update?.lastCheckedAt ?? 0,
                        },
                      },
                    }
                  : prev,
              );
            } catch (err) {
              toast.error(String(err));
            }
          }}
          onCheckUpdate={async () => {
            try {
              const st = await api.checkAppUpdate();
              setUpdateStatus(st);
              if (st.phase === 'available' || st.phase === 'ready_to_install') {
                setSettingsOpen(false);
                setUpdateDialogOpen(true);
              } else if (st.phase === 'up_to_date') {
                toast.info(`当前已是最新版本 V${st.currentVersion}`);
              } else if (st.phase === 'error') {
                toast.error(st.error ?? '检查更新失败');
              }
            } catch (err) {
              toast.error(String(err));
            }
          }}
          onOpenUpdateDialog={() => {
            setSettingsOpen(false);
            setUpdateDialogOpen(true);
          }}
          onOpenFolder={handleOpenExplorer}
        />
      )}

      <AppUpdateDialog
        open={updateDialogOpen}
        status={updateStatus}
        onOpenChange={setUpdateDialogOpen}
        onStartDownload={async () => {
          try {
            await api.startAppUpdateDownload();
          } catch (err) {
            toast.error(String(err));
          }
        }}
        onCancelDownload={async () => {
          try {
            const st = await api.cancelAppUpdate();
            setUpdateStatus(st);
          } catch (err) {
            toast.error(String(err));
          }
        }}
        onApplyUpdate={async () => {
          try {
            await api.applyAppUpdate();
          } catch (err) {
            toast.error(String(err));
          }
        }}
        onSkipVersion={async (version) => {
          try {
            const st = await api.skipAppUpdateVersion(version);
            setUpdateStatus(st);
            toast.info(`已跳过 V${version}`);
          } catch (err) {
            toast.error(String(err));
          }
        }}
        onExportManual={async () => {
          try {
            const dest = await api.exportStagedWindowsUpdate();
            toast.success(`已导出至 ${dest}`);
          } catch (err) {
            toast.error(String(err));
          }
        }}
        onRelaunchAdmin={async () => {
          try {
            await api.relaunchAsAdmin();
          } catch (err) {
            toast.error(String(err));
          }
        }}
        onRetryCheck={async () => {
          try {
            const st = await api.checkAppUpdate();
            setUpdateStatus(st);
            if (st.phase === 'up_to_date') {
              toast.info(`当前已是最新版本 V${st.currentVersion}`);
              setUpdateDialogOpen(false);
            }
          } catch (err) {
            toast.error(String(err));
          }
        }}
      />

      <GlassDialog
        alert
        open={Boolean(removeConfirm)}
        onOpenChange={(open) => {
          if (!open) setRemoveConfirm(null);
        }}
      >
        <GlassDialogContent>
          <GlassDialogTitle>移出「{removeActive?.name ?? ''}」？</GlassDialogTitle>
          <GlassDialogDescription>
            {removeActive?.kind === 'target' && removeActive.ruleName
              ? `仅从列表中移出并停止同步此用户副本，不会删除磁盘上的原始文件。日后如需找回，可在「${removeActive.ruleName}」分组的 ··· 菜单中一键恢复。`
              : '仅从管理列表移除，不会删除磁盘上的原始规则文件与已有快照。'}
          </GlassDialogDescription>
          <GlassDialogFooter>
            <GlassButton
              size="lg"
              material="tinted"
              onClick={() => setRemoveConfirm(null)}
              disabled={busy}
              className="border border-black/[0.08] bg-[#EEF1F6] text-[#1D1D1F] dark:border-white/[0.12] dark:bg-[#2A3140] dark:text-[#F3F5F9]"
            >
              取消
            </GlassButton>
            <GlassButton
              size="lg"
              material="tinted"
              disabled={busy}
              onClick={() => void handleConfirmRemove()}
              className="bg-rose-600 text-white dark:bg-rose-500"
            >
              确认移出
            </GlassButton>
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>

      <AppTooltipHost />
      <AppContextMenu />

      <GlassToaster
        side="bottom"
        align="end"
        title="通知"
        aria-label="通知提示"
        labels={{ less: '收起', clear: '清空' }}
      />
    </div>
  );
}
