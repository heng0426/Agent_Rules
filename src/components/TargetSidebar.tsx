import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  FolderTree,
  GripVertical,
  History,
  MoreHorizontal,
  Plus,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { GlassButton } from '@/components/liquid-glass/glass-button';
import { GlassTabs } from '@/components/liquid-glass/glass-tabs';
import { STATUS_META } from '@/lib/api';
import type { DirectoryGlobRule, ResolvedTarget } from '@/types/rules';

type FilterMode = 'all' | 'attention';

type SidebarMenu =
  | { kind: 'rule'; rule: DirectoryGlobRule; x: number; y: number }
  | { kind: 'target'; target: ResolvedTarget; x: number; y: number };

type TopLevelEntry =
  | { kind: 'single'; id: string; target: ResolvedTarget }
  | { kind: 'rule'; id: string; rule: DirectoryGlobRule; items: ResolvedTarget[] };

interface DragState {
  scope: string; // 'top' or ruleId
  dragId: string;
  label: string;
  startX: number;
  startY: number;
  clientX: number;
  clientY: number;
  active: boolean;
  overId: string | null;
  position: 'before' | 'after';
}

const DRAG_THRESHOLD_PX = 5;

interface TargetSidebarProps {
  targets: ResolvedTarget[];
  directoryRules: DirectoryGlobRule[];
  sidebarOrder: string[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onOpenAdd: () => void;
  onRemoveRule: (ruleId: string, ruleName: string) => void;
  onRemoveTarget: (target: ResolvedTarget) => void;
  onToggleIgnored: (targetId: string, ignored: boolean) => void;
  onRestoreRuleSubdir: (ruleId: string, subdir: string | null) => void;
  onReorder: (itemIds: string[], ruleId: string | null) => void;
  onOpenEditor: (path: string) => void;
  onOpenExplorer: (path: string) => void;
  onOpenBackups: (scopeId: string, title: string) => void;
}

function formatSubdirLabel(subdir: string): string {
  const parts = subdir.split('-');
  if (parts.length >= 7 && parts[0].toLowerCase() === 'user') {
    const shortId = parts[1];
    const tag = parts.slice(6).join('-');
    if (tag && shortId) return `${tag} · ${shortId}`;
  }
  if (parts.length >= 2 && parts[0].toLowerCase() === 'user' && parts[1]) {
    return `user · ${parts[1].slice(0, 8)}`;
  }
  return subdir;
}

function reorderIds(
  ids: string[],
  dragId: string,
  overId: string,
  position: 'before' | 'after',
): string[] | null {
  if (dragId === overId) return null;
  const fromIdx = ids.indexOf(dragId);
  const targetIdx = ids.indexOf(overId);
  if (fromIdx === -1 || targetIdx === -1) return null;

  const rest = ids.filter((id) => id !== dragId);
  const insertBase = rest.indexOf(overId);
  if (insertBase === -1) return null;
  const insertAt = position === 'before' ? insertBase : insertBase + 1;
  rest.splice(insertAt, 0, dragId);

  if (rest.every((id, i) => id === ids[i])) return null;
  return rest;
}

export function TargetSidebar({
  targets,
  directoryRules,
  sidebarOrder,
  selectedId,
  onSelect,
  onOpenAdd,
  onRemoveRule,
  onRemoveTarget,
  onToggleIgnored,
  onRestoreRuleSubdir,
  onReorder,
  onOpenEditor,
  onOpenExplorer,
  onOpenBackups,
}: TargetSidebarProps) {
  const [filter, setFilter] = useState<FilterMode>('all');
  const [collapsedRules, setCollapsedRules] = useState<Record<string, boolean>>({});
  const [menu, setMenu] = useState<SidebarMenu | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);

  const listRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const activeRuleMenuIdRef = useRef<string | null>(null);
  activeRuleMenuIdRef.current = menu?.kind === 'rule' ? menu.rule.id : null;

  const dragRef = useRef<DragState | null>(null);
  dragRef.current = drag;
  const justDraggedRef = useRef(false);
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (menuRef.current && target && menuRef.current.contains(target)) {
        return;
      }
      const triggerId = target?.closest?.('[data-menu-trigger]')?.getAttribute('data-menu-trigger');
      if (triggerId && triggerId === activeRuleMenuIdRef.current) {
        return;
      }
      close();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };

    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('scroll', close, true);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('blur', close);

    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('scroll', close, true);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('blur', close);
    };
  }, [menu]);

  useEffect(() => {
    const el = menuRef.current;
    if (!menu || !el) return;
    const rect = el.getBoundingClientRect();
    const maxX = Math.max(8, window.innerWidth - rect.width - 8);
    const maxY = Math.max(8, window.innerHeight - rect.height - 8);
    el.style.left = `${Math.max(8, Math.min(menu.x, maxX))}px`;
    el.style.top = `${Math.max(8, Math.min(menu.y, maxY))}px`;
  }, [menu]);

  const attentionCount = useMemo(
    () =>
      targets.filter((t) => !t.ignored && STATUS_META[t.status].needsAttention).length,
    [targets],
  );

  const visibleTargets = useMemo(() => {
    if (filter === 'all') return targets;
    return targets.filter((t) => !t.ignored && STATUS_META[t.status].needsAttention);
  }, [targets, filter]);

  const topEntries = useMemo<TopLevelEntry[]>(() => {
    const singleMap = new Map<string, ResolvedTarget>();
    const groupMap = new Map<string, ResolvedTarget[]>();

    for (const t of visibleTargets) {
      if (t.sourceKind.kind === 'single_file') {
        singleMap.set(t.id, t);
      } else {
        const list = groupMap.get(t.sourceKind.ruleId) ?? [];
        list.push(t);
        groupMap.set(t.sourceKind.ruleId, list);
      }
    }

    const ruleMap = new Map<string, { rule: DirectoryGlobRule; items: ResolvedTarget[] }>();
    for (const rule of directoryRules) {
      const items = groupMap.get(rule.id) ?? [];
      if (filter === 'all' || items.length > 0) {
        ruleMap.set(rule.id, { rule, items });
      }
    }

    const orderedIds: string[] = [];
    for (const id of sidebarOrder) {
      if ((singleMap.has(id) || ruleMap.has(id)) && !orderedIds.includes(id)) {
        orderedIds.push(id);
      }
    }
    for (const id of singleMap.keys()) {
      if (!orderedIds.includes(id)) orderedIds.push(id);
    }
    for (const id of ruleMap.keys()) {
      if (!orderedIds.includes(id)) orderedIds.push(id);
    }

    const entries: TopLevelEntry[] = [];
    for (const id of orderedIds) {
      const single = singleMap.get(id);
      if (single) {
        entries.push({ kind: 'single', id, target: single });
        continue;
      }
      const group = ruleMap.get(id);
      if (group) {
        entries.push({ kind: 'rule', id, rule: group.rule, items: group.items });
      }
    }
    return entries;
  }, [visibleTargets, directoryRules, sidebarOrder, filter]);

  const topEntriesRef = useRef(topEntries);
  topEntriesRef.current = topEntries;

  // Pointer-event drag lifecycle (immune to Tauri WebView2 HTML5 DnD interception)
  const hasDragSession = drag !== null;
  useEffect(() => {
    if (!hasDragSession) return;

    const cleanupBody = () => {
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
    };

    const hitTestScope = (scope: string, clientY: number) => {
      const container = listRef.current;
      if (!container) return null;
      const nodes = Array.from(container.querySelectorAll<HTMLElement>('[data-drag-scope]')).filter(
        (el) => el.dataset.dragScope === scope && el.dataset.dragId,
      );
      if (nodes.length === 0) return null;

      let chosen = nodes[0];
      let minDist = Number.POSITIVE_INFINITY;
      for (const node of nodes) {
        const rect = node.getBoundingClientRect();
        if (clientY >= rect.top && clientY <= rect.bottom) {
          chosen = node;
          break;
        }
        const dist = clientY < rect.top ? rect.top - clientY : clientY - rect.bottom;
        if (dist < minDist) {
          minDist = dist;
          chosen = node;
        }
      }

      const rect = chosen.getBoundingClientRect();
      const position: 'before' | 'after' =
        clientY < rect.top + rect.height / 2 ? 'before' : 'after';
      return { overId: chosen.dataset.dragId!, position };
    };

    const getScopeIds = (scope: string): string[] => {
      if (scope === 'top') {
        return topEntriesRef.current.map((e) => e.id);
      }
      const ruleEntry = topEntriesRef.current.find(
        (e): e is Extract<TopLevelEntry, { kind: 'rule' }> => e.kind === 'rule' && e.id === scope,
      );
      if (!ruleEntry) return [];
      return ruleEntry.items.map((item) =>
        item.sourceKind.kind === 'directory_rule' ? item.sourceKind.subdirName : item.id,
      );
    };

    const handlePointerMove = (e: PointerEvent) => {
      const cur = dragRef.current;
      if (!cur) return;

      const movedEnough =
        cur.active ||
        Math.hypot(e.clientX - cur.startX, e.clientY - cur.startY) >= DRAG_THRESHOLD_PX;
      if (!movedEnough) return;

      if (!cur.active) {
        setMenu(null);
        document.body.style.userSelect = 'none';
        document.body.style.cursor = 'grabbing';
      }

      // Gentle edge auto-scroll inside sidebar list
      const scroller = listRef.current;
      if (scroller) {
        const sRect = scroller.getBoundingClientRect();
        if (e.clientY < sRect.top + 36) {
          scroller.scrollTop -= 8;
        } else if (e.clientY > sRect.bottom - 36) {
          scroller.scrollTop += 8;
        }
      }

      const hit = hitTestScope(cur.scope, e.clientY);
      let overId = hit?.overId ?? null;
      const position = hit?.position ?? 'before';

      // Suppress indicator when dropping would result in no movement
      if (overId) {
        const ids = getScopeIds(cur.scope);
        if (!reorderIds(ids, cur.dragId, overId, position)) {
          overId = null;
        }
      }

      setDrag({
        ...cur,
        active: true,
        clientX: e.clientX,
        clientY: e.clientY,
        overId,
        position,
      });
    };

    const finishDrag = (commit: boolean) => {
      const cur = dragRef.current;
      cleanupBody();
      if (cur?.active) {
        justDraggedRef.current = true;
        window.setTimeout(() => {
          justDraggedRef.current = false;
        }, 0);

        if (commit && cur.overId) {
          const ids = getScopeIds(cur.scope);
          const next = reorderIds(ids, cur.dragId, cur.overId, cur.position);
          if (next) {
            onReorderRef.current(next, cur.scope === 'top' ? null : cur.scope);
          }
        }
      }
      setDrag(null);
    };

    const handlePointerUp = () => finishDrag(true);
    const handlePointerCancel = () => finishDrag(false);
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') finishDrag(false);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerCancel);
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      cleanupBody();
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerCancel);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [hasDragSession]);

  const startDragCandidate = (
    e: React.PointerEvent,
    scope: string,
    dragId: string,
    label: string,
  ) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement | null)?.closest?.('[data-menu-trigger]')) return;
    setDrag({
      scope,
      dragId,
      label,
      startX: e.clientX,
      startY: e.clientY,
      clientX: e.clientX,
      clientY: e.clientY,
      active: false,
      overId: null,
      position: 'before',
    });
  };

  const toggleGroup = (ruleId: string) => {
    if (justDraggedRef.current) return;
    setCollapsedRules((prev) => ({ ...prev, [ruleId]: !prev[ruleId] }));
  };

  const handleSelectRow = (id: string) => {
    if (justDraggedRef.current) return;
    onSelect(id);
  };

  const getDropIndicator = (scope: string, id: string): 'before' | 'after' | null => {
    if (!drag?.active || drag.scope !== scope || drag.overId !== id) return null;
    return drag.position;
  };

  return (
    <aside className="flex w-[292px] shrink-0 flex-col border-r border-black/[0.07] bg-white/58 dark:border-white/[0.08] dark:bg-[#131822]/68">
      {/* Filter header */}
      <div className="flex items-center justify-between gap-2 border-b border-black/[0.06] px-3 py-2.5 dark:border-white/[0.07]">
        <GlassTabs<FilterMode>
          aria-label="筛选投影副本"
          size="sm"
          value={filter}
          onValueChange={setFilter}
          highlightClassName="bg-white dark:bg-[#232A38]"
          className="w-full"
          options={[
            {
              value: 'all',
              label: (
                <span className="inline-flex items-center gap-1.5">
                  <span>全部</span>
                  <span className="tabular-nums opacity-65">{targets.length}</span>
                </span>
              ),
            },
            {
              value: 'attention',
              label: (
                <span className="inline-flex items-center gap-1.5">
                  <span>待处理</span>
                  <span className="tabular-nums opacity-65">{attentionCount}</span>
                </span>
              ),
            },
          ]}
        />
      </div>

      {/* Scrollable target list */}
      <div
        ref={listRef}
        className="min-h-0 flex-1 space-y-1.5 overflow-x-hidden overflow-y-auto px-2.5 py-2.5 [scrollbar-gutter:stable]"
      >
        {topEntries.map((entry) => {
          const isDragging = drag?.active && drag.scope === 'top' && drag.dragId === entry.id;
          const dropPos = getDropIndicator('top', entry.id);

          if (entry.kind === 'single') {
            return (
              <div
                key={entry.id}
                data-drag-scope="top"
                data-drag-id={entry.id}
                className={`relative ${isDragging ? 'opacity-40' : ''}`}
              >
                {dropPos === 'before' && <DropLine position="before" />}
                <TargetRow
                  target={entry.target}
                  selected={entry.target.id === selectedId}
                  onSelect={handleSelectRow}
                  onPointerDown={(e) => startDragCandidate(e, 'top', entry.id, entry.target.name)}
                  onContextMenu={(x, y) => setMenu({ kind: 'target', target: entry.target, x, y })}
                />
                {dropPos === 'after' && <DropLine position="after" />}
              </div>
            );
          }

          const { rule, items } = entry;
          const collapsed = Boolean(collapsedRules[rule.id]);
          const menuOpen = menu?.kind === 'rule' && menu.rule.id === rule.id;

          return (
            <div
              key={rule.id}
              data-drag-scope="top"
              data-drag-id={rule.id}
              className={`relative rounded-2xl border border-black/[0.06] bg-black/[0.02] p-1.5 dark:border-white/[0.06] dark:bg-white/[0.025] ${isDragging ? 'opacity-40' : ''}`}
            >
              {dropPos === 'before' && <DropLine position="before" />}

              <div
                data-custom-context-menu=""
                onPointerDown={(e) => startDragCandidate(e, 'top', rule.id, rule.name)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ kind: 'rule', rule, x: e.clientX, y: e.clientY });
                }}
                className="group/rule flex items-center gap-1 rounded-xl px-1.5 py-1 transition-colors hover:bg-black/[0.035] dark:hover:bg-white/[0.045]"
              >
                <button
                  type="button"
                  onClick={() => toggleGroup(rule.id)}
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[12px] font-medium text-[#1D1D1F]/80 transition-colors hover:text-[#1D1D1F] dark:text-[#F3F5F9]/80 dark:hover:text-white"
                >
                  {collapsed ? (
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-60" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-60" />
                  )}
                  <FolderTree className="h-3.5 w-3.5 shrink-0 text-[#007AFF] dark:text-[#0A84FF]" />
                  <span className="truncate">{rule.name}</span>
                </button>

                <div className="relative flex h-6 w-6 shrink-0 items-center justify-center">
                  <span
                    className={[
                      'rounded-full bg-black/[0.06] px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-[#1D1D1F]/65 transition-opacity duration-150 dark:bg-white/[0.08] dark:text-[#F3F5F9]/65',
                      menuOpen
                        ? 'pointer-events-none opacity-0'
                        : 'group-hover/rule:pointer-events-none group-hover/rule:opacity-0',
                    ].join(' ')}
                  >
                    {items.length}
                  </span>
                  <button
                    type="button"
                    data-menu-trigger={rule.id}
                    aria-label={`${rule.name} 更多操作`}
                    aria-expanded={menuOpen}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (menuOpen) {
                        setMenu(null);
                        return;
                      }
                      const rect = e.currentTarget.getBoundingClientRect();
                      setMenu({
                        kind: 'rule',
                        rule,
                        x: rect.right - 176,
                        y: rect.bottom + 6,
                      });
                    }}
                    className={[
                      'absolute inset-0 flex items-center justify-center rounded-lg text-[#1D1D1F]/55 transition-all duration-150 hover:bg-black/[0.07] hover:text-[#1D1D1F] dark:text-[#F3F5F9]/55 dark:hover:bg-white/[0.1] dark:hover:text-white',
                      menuOpen
                        ? 'bg-black/[0.07] text-[#1D1D1F] opacity-100 dark:bg-white/[0.1] dark:text-white'
                        : 'pointer-events-none opacity-0 group-hover/rule:pointer-events-auto group-hover/rule:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100',
                    ].join(' ')}
                  >
                    <MoreHorizontal className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {!collapsed && (
                <div className="mt-1 space-y-1">
                  {items.length === 0 ? (
                    <div className="px-2.5 py-2 text-[11px] text-[#1D1D1F]/45 dark:text-[#F3F5F9]/45">
                      {rule.excludedSubdirs.length > 0
                        ? `已移出 ${rule.excludedSubdirs.length} 个用户（点 ··· 可恢复）`
                        : `未发现匹配 \`${rule.dirPattern}\` 的目录`}
                    </div>
                  ) : (
                    items.map((item) => {
                      const subdir =
                        item.sourceKind.kind === 'directory_rule'
                          ? item.sourceKind.subdirName
                          : item.id;
                      const compactLabel =
                        item.sourceKind.kind === 'directory_rule'
                          ? item.name
                              .replace(`${item.sourceKind.ruleName} `, '')
                              .replace(/^\(|\)$/g, '')
                          : item.name;
                      const subDragging =
                        drag?.active && drag.scope === rule.id && drag.dragId === subdir;
                      const subDropPos = getDropIndicator(rule.id, subdir);

                      return (
                        <div
                          key={item.id}
                          data-drag-scope={rule.id}
                          data-drag-id={subdir}
                          className={`relative ${subDragging ? 'opacity-40' : ''}`}
                        >
                          {subDropPos === 'before' && <DropLine position="before" />}
                          <TargetRow
                            target={item}
                            compactLabel={compactLabel}
                            selected={item.id === selectedId}
                            onSelect={handleSelectRow}
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              startDragCandidate(e, rule.id, subdir, compactLabel);
                            }}
                            onContextMenu={(x, y) =>
                              setMenu({ kind: 'target', target: item, x, y })
                            }
                          />
                          {subDropPos === 'after' && <DropLine position="after" />}
                        </div>
                      );
                    })
                  )}
                </div>
              )}

              {dropPos === 'after' && <DropLine position="after" />}
            </div>
          );
        })}

        {topEntries.length === 0 && (
          <div className="flex flex-col items-center justify-center py-12 text-center text-[12px] text-[#1D1D1F]/45 dark:text-[#F3F5F9]/45">
            {targets.length === 0 ? '尚未添加投影副本' : '全部副本状态正常'}
          </div>
        )}
      </div>

      {/* Bottom Add button */}
      <div className="shrink-0 border-t border-black/[0.06] p-3 dark:border-white/[0.07]">
        <GlassButton
          size="sm"
          onClick={onOpenAdd}
          icon={<Plus />}
          iconPosition="start"
          className="w-full justify-center"
        >
          添加投影目标
        </GlassButton>
      </div>

      {drag?.active &&
        createPortal(
          <div
            data-glass-skip=""
            style={{
              left: `${drag.clientX + 14}px`,
              top: `${drag.clientY - 14}px`,
            }}
            className="pointer-events-none fixed z-[9999] flex max-w-[220px] items-center gap-1.5 rounded-xl border border-[#007AFF]/35 bg-white/94 px-2.5 py-1.5 text-[12px] font-medium text-[#1D1D1F] shadow-[0_10px_28px_rgba(15,23,42,0.18)] backdrop-blur-md dark:border-[#0A84FF]/45 dark:bg-[#1B2230]/95 dark:text-[#F3F5F9] dark:shadow-[0_12px_32px_rgba(0,0,0,0.52)]"
          >
            <GripVertical className="h-3.5 w-3.5 shrink-0 text-[#007AFF] dark:text-[#0A84FF]" />
            <span className="truncate">{drag.label}</span>
          </div>,
          document.body,
        )}

      {menu &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            data-glass-skip=""
            style={{ left: `${menu.x}px`, top: `${menu.y}px` }}
            className="fixed z-[9999] min-w-[176px] max-w-[240px] rounded-2xl border border-black/[0.08] bg-white/94 p-1.5 text-[12.5px] text-[#1D1D1F] shadow-[0_12px_32px_rgba(15,23,42,0.16)] backdrop-blur-xl dark:border-white/[0.12] dark:bg-[#1B2230]/95 dark:text-[#F3F5F9] dark:shadow-[0_14px_36px_rgba(0,0,0,0.52)]"
          >
            {menu.kind === 'rule' ? (
              <>
                <SidebarMenuItem
                  icon={<FolderOpen className="h-3.5 w-3.5 opacity-70" />}
                  label="打开根目录"
                  onClick={() => {
                    const rootDir = menu.rule.rootDir;
                    setMenu(null);
                    onOpenExplorer(rootDir);
                  }}
                />
                {menu.rule.excludedSubdirs.length > 0 && (
                  <>
                    <div className="my-1 h-px bg-black/[0.07] dark:bg-white/[0.09]" />
                    <div className="px-2.5 py-1 text-[10.5px] font-medium text-[#1D1D1F]/45 dark:text-[#F3F5F9]/45">
                      已移出（点击恢复）
                    </div>
                    {menu.rule.excludedSubdirs.map((subdir) => (
                      <SidebarMenuItem
                        key={subdir}
                        icon={<RotateCcw className="h-3.5 w-3.5 opacity-65" />}
                        label={formatSubdirLabel(subdir)}
                        onClick={() => {
                          const ruleId = menu.rule.id;
                          setMenu(null);
                          onRestoreRuleSubdir(ruleId, subdir);
                        }}
                      />
                    ))}
                    {menu.rule.excludedSubdirs.length > 1 && (
                      <SidebarMenuItem
                        icon={<RotateCcw className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />}
                        label={`恢复全部 (${menu.rule.excludedSubdirs.length})`}
                        onClick={() => {
                          const ruleId = menu.rule.id;
                          setMenu(null);
                          onRestoreRuleSubdir(ruleId, null);
                        }}
                      />
                    )}
                  </>
                )}
                <div className="my-1 h-px bg-black/[0.07] dark:bg-white/[0.09]" />
                <SidebarMenuItem
                  icon={<Trash2 className="h-3.5 w-3.5" />}
                  label="移出管理规则"
                  danger
                  onClick={() => {
                    const { id, name } = menu.rule;
                    setMenu(null);
                    onRemoveRule(id, name);
                  }}
                />
              </>
            ) : (
              <>
                <SidebarMenuItem
                  icon={<ExternalLink className="h-3.5 w-3.5 opacity-70" />}
                  label="用外部编辑器打开"
                  disabled={menu.target.status === 'missing'}
                  onClick={() => {
                    const path = menu.target.resolvedPath;
                    setMenu(null);
                    onOpenEditor(path);
                  }}
                />
                <SidebarMenuItem
                  icon={<FolderOpen className="h-3.5 w-3.5 opacity-70" />}
                  label="在资源管理器中定位"
                  onClick={() => {
                    const path = menu.target.resolvedPath;
                    setMenu(null);
                    onOpenExplorer(path);
                  }}
                />
                <SidebarMenuItem
                  icon={<History className="h-3.5 w-3.5 opacity-70" />}
                  label="快照历史与回滚"
                  onClick={() => {
                    const { id, name } = menu.target;
                    setMenu(null);
                    onOpenBackups(id, name);
                  }}
                />
                {menu.target.sourceKind.kind === 'directory_rule' && (
                  <SidebarMenuItem
                    icon={
                      menu.target.ignored ? (
                        <Eye className="h-3.5 w-3.5 opacity-70" />
                      ) : (
                        <EyeOff className="h-3.5 w-3.5 opacity-70" />
                      )
                    }
                    label={menu.target.ignored ? '恢复纳管' : '暂时忽略'}
                    onClick={() => {
                      const { id, ignored } = menu.target;
                      setMenu(null);
                      onToggleIgnored(id, !ignored);
                    }}
                  />
                )}
                <div className="my-1 h-px bg-black/[0.07] dark:bg-white/[0.09]" />
                <SidebarMenuItem
                  icon={<Trash2 className="h-3.5 w-3.5" />}
                  label="移出管理"
                  danger
                  onClick={() => {
                    const target = menu.target;
                    setMenu(null);
                    onRemoveTarget(target);
                  }}
                />
              </>
            )}
          </div>,
          document.body,
        )}
    </aside>
  );
}

function DropLine({ position }: { position: 'before' | 'after' }) {
  return (
    <div
      aria-hidden="true"
      className={[
        'pointer-events-none absolute right-1.5 left-1.5 z-20 flex items-center',
        position === 'before' ? '-top-[4px]' : '-bottom-[4px]',
      ].join(' ')}
    >
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#007AFF] dark:bg-[#0A84FF]" />
      <span className="h-[2px] flex-1 rounded-full bg-[#007AFF] dark:bg-[#0A84FF]" />
    </div>
  );
}

function SidebarMenuItem({
  icon,
  label,
  disabled = false,
  danger = false,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  disabled?: boolean;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className={[
        'flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-35',
        danger
          ? 'text-rose-600 hover:bg-rose-500/12 dark:text-rose-400 dark:hover:bg-rose-500/18'
          : 'hover:bg-[#007AFF]/12 hover:text-[#0066D6] dark:hover:bg-[#0A84FF]/18 dark:hover:text-[#7AC0FF]',
      ].join(' ')}
    >
      <span className="shrink-0">{icon}</span>
      <span className="min-w-0 truncate">{label}</span>
    </button>
  );
}

interface TargetRowProps {
  target: ResolvedTarget;
  compactLabel?: string;
  selected: boolean;
  onSelect: (id: string) => void;
  onPointerDown: (e: React.PointerEvent) => void;
  onContextMenu: (x: number, y: number) => void;
}

function TargetRow({
  target,
  compactLabel,
  selected,
  onSelect,
  onPointerDown,
  onContextMenu,
}: TargetRowProps) {
  const meta = STATUS_META[target.status];
  const hasDelta = target.addedLines > 0 || target.removedLines > 0;

  return (
    <button
      type="button"
      data-custom-context-menu=""
      onClick={() => onSelect(target.id)}
      onPointerDown={onPointerDown}
      onContextMenu={(e) => {
        e.preventDefault();
        onContextMenu(e.clientX, e.clientY);
      }}
      className={[
        'group flex w-full flex-col gap-1 rounded-xl px-2.5 py-2 text-left transition-all select-none',
        selected
          ? 'bg-[#007AFF]/12 ring-1 ring-[#007AFF]/35 dark:bg-[#0A84FF]/18 dark:ring-[#0A84FF]/40'
          : 'hover:bg-black/[0.045] dark:hover:bg-white/[0.055]',
        target.ignored ? 'opacity-55' : '',
      ].join(' ')}
    >
      <div className="flex items-center gap-2">
        <span
          className={[
            'h-2 w-2 shrink-0 rounded-full',
            target.ignored ? 'bg-slate-400' : meta.dotClass,
          ].join(' ')}
        />
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[#1D1D1F] dark:text-[#F3F5F9]">
          {compactLabel ?? target.name}
        </span>
        {target.ignored ? (
          <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-slate-500/12 px-1.5 py-0.5 text-[10px] text-slate-600 dark:text-slate-300">
            <EyeOff className="h-2.5 w-2.5" />
            忽略
          </span>
        ) : (
          <span
            className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${meta.badgeClass}`}
          >
            {meta.shortLabel}
          </span>
        )}
      </div>

      <div className="flex items-center justify-between gap-2 pl-4 text-[11px] text-[#1D1D1F]/55 dark:text-[#F3F5F9]/50">
        <span className="truncate font-mono-code">{target.displayPath}</span>
        {hasDelta && !target.ignored && (
          <span className="shrink-0 font-mono-code text-[10px] tabular-nums">
            {target.addedLines > 0 && (
              <span className="text-emerald-600 dark:text-emerald-400">
                +{target.addedLines}
              </span>
            )}
            {target.addedLines > 0 && target.removedLines > 0 && ' '}
            {target.removedLines > 0 && (
              <span className="text-rose-600 dark:text-rose-400">
                -{target.removedLines}
              </span>
            )}
          </span>
        )}
      </div>
    </button>
  );
}
