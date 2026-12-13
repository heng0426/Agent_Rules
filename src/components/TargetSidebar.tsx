import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  FolderTree,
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

interface MeasuredSlot {
  id: string;
  top: number;
  height: number;
  bottom: number;
}

interface DragState {
  phase: 'pending' | 'dragging' | 'settling';
  scope: string; // 'top' or ruleId
  dragId: string;
  fromIndex: number;
  targetIndex: number;
  startClientX: number;
  startClientY: number;
  lastClientY: number;
  startScrollTop: number;
  deltaY: number;
  slots: MeasuredSlot[];
  gap: number;
}

const DRAG_THRESHOLD_PX = 5;
const SETTLE_DURATION_MS = 200;
const SLIDE_TRANSITION = 'transform 240ms cubic-bezier(0.2, 0.9, 0.25, 1)';
const SETTLE_TRANSITION =
  'transform 200ms cubic-bezier(0.2, 0.9, 0.25, 1), box-shadow 200ms ease, background-color 200ms ease';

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

function computeTargetIndex(slots: MeasuredSlot[], fromIndex: number, deltaY: number): number {
  const dragged = slots[fromIndex];
  if (!dragged) return fromIndex;

  if (deltaY < 0) {
    const dragTop = dragged.top + deltaY;
    let target = fromIndex;
    for (let i = fromIndex - 1; i >= 0; i--) {
      const mid = slots[i].top + slots[i].height / 2;
      if (dragTop < mid) {
        target = i;
      } else {
        break;
      }
    }
    return target;
  }

  if (deltaY > 0) {
    const dragBottom = dragged.bottom + deltaY;
    let target = fromIndex;
    for (let i = fromIndex + 1; i < slots.length; i++) {
      const mid = slots[i].top + slots[i].height / 2;
      if (dragBottom > mid) {
        target = i;
      } else {
        break;
      }
    }
    return target;
  }

  return fromIndex;
}

function computeSettleDeltaY(
  slots: MeasuredSlot[],
  fromIndex: number,
  targetIndex: number,
): number {
  if (targetIndex === fromIndex) return 0;
  const from = slots[fromIndex];
  const target = slots[targetIndex];
  if (!from || !target) return 0;

  if (targetIndex < fromIndex) {
    return target.top - from.top;
  }
  return target.bottom - from.height - from.top;
}

function buildReorderedIds(slots: MeasuredSlot[], fromIndex: number, targetIndex: number): string[] {
  const ids = slots.map((s) => s.id);
  const [moved] = ids.splice(fromIndex, 1);
  if (moved !== undefined) {
    ids.splice(targetIndex, 0, moved);
  }
  return ids;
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
  const settleTimerRef = useRef<number | null>(null);
  const justDraggedRef = useRef(false);
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;

  useEffect(() => {
    return () => {
      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
      }
    };
  }, []);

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

  const dragPhase = drag?.phase ?? null;
  const listeningDrag = dragPhase === 'pending' || dragPhase === 'dragging';

  // Live physical card drag + sibling displacement + smooth settle (immune to WebView2 HTML5 DnD)
  useEffect(() => {
    if (!listeningDrag) return;

    let rafId: number | null = null;

    const cleanupBody = () => {
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
    };

    const measureScope = (scope: string): { slots: MeasuredSlot[]; gap: number } => {
      const scroller = listRef.current;
      if (!scroller) return { slots: [], gap: scope === 'top' ? 6 : 4 };
      const sRect = scroller.getBoundingClientRect();
      const scrollTop = scroller.scrollTop;

      const nodes = Array.from(scroller.querySelectorAll<HTMLElement>('[data-drag-scope]')).filter(
        (el) => el.dataset.dragScope === scope && el.dataset.dragId,
      );

      const slots: MeasuredSlot[] = nodes.map((el) => {
        const r = el.getBoundingClientRect();
        const top = r.top - sRect.top + scrollTop;
        return {
          id: el.dataset.dragId!,
          top,
          height: r.height,
          bottom: top + r.height,
        };
      });

      const gap =
        slots.length >= 2
          ? Math.max(0, Math.round(slots[1].top - slots[0].bottom))
          : scope === 'top'
            ? 6
            : 4;
      return { slots, gap };
    };

    const updatePosition = (clientY: number) => {
      const cur = dragRef.current;
      if (!cur || cur.phase === 'settling') return;

      const scroller = listRef.current;
      const scrollTop = scroller?.scrollTop ?? 0;

      if (cur.phase === 'pending') {
        if (Math.hypot(0, clientY - cur.startClientY) < DRAG_THRESHOLD_PX) {
          return;
        }
        const { slots, gap } = measureScope(cur.scope);
        const fromIndex = slots.findIndex((s) => s.id === cur.dragId);
        if (fromIndex === -1 || slots.length < 2) {
          setDrag(null);
          return;
        }

        setMenu(null);
        document.body.style.userSelect = 'none';
        document.body.style.cursor = 'grabbing';

        const rawDeltaY = clientY - cur.startClientY + (scrollTop - cur.startScrollTop);
        const minDelta = slots[0].top - slots[fromIndex].top - 10;
        const maxDelta =
          slots[slots.length - 1].bottom - slots[fromIndex].bottom + 10;
        const deltaY = Math.max(minDelta, Math.min(maxDelta, rawDeltaY));
        const targetIndex = computeTargetIndex(slots, fromIndex, deltaY);

        setDrag({
          ...cur,
          phase: 'dragging',
          fromIndex,
          targetIndex,
          lastClientY: clientY,
          deltaY,
          slots,
          gap,
        });
        return;
      }

      const rawDeltaY = clientY - cur.startClientY + (scrollTop - cur.startScrollTop);
      const minDelta = cur.slots[0].top - cur.slots[cur.fromIndex].top - 10;
      const maxDelta =
        cur.slots[cur.slots.length - 1].bottom - cur.slots[cur.fromIndex].bottom + 10;
      const deltaY = Math.max(minDelta, Math.min(maxDelta, rawDeltaY));
      const targetIndex = computeTargetIndex(cur.slots, cur.fromIndex, deltaY);

      setDrag({
        ...cur,
        lastClientY: clientY,
        deltaY,
        targetIndex,
      });
    };

    const stepAutoScroll = () => {
      rafId = null;
      const cur = dragRef.current;
      const scroller = listRef.current;
      if (!cur || cur.phase !== 'dragging' || !scroller) return;

      const sRect = scroller.getBoundingClientRect();
      const edge = 36;
      let speed = 0;
      if (cur.lastClientY < sRect.top + edge) {
        speed = -Math.ceil(((sRect.top + edge - cur.lastClientY) / edge) * 9);
      } else if (cur.lastClientY > sRect.bottom - edge) {
        speed = Math.ceil(((cur.lastClientY - (sRect.bottom - edge)) / edge) * 9);
      }

      if (speed !== 0) {
        const before = scroller.scrollTop;
        scroller.scrollTop += speed;
        if (scroller.scrollTop !== before) {
          updatePosition(cur.lastClientY);
        }
        rafId = window.requestAnimationFrame(stepAutoScroll);
      }
    };

    const handlePointerMove = (e: PointerEvent) => {
      const cur = dragRef.current;
      if (!cur) return;
      if (
        cur.phase === 'pending' &&
        Math.hypot(e.clientX - cur.startClientX, e.clientY - cur.startClientY) < DRAG_THRESHOLD_PX
      ) {
        return;
      }
      updatePosition(e.clientY);
      if (rafId === null && dragRef.current?.phase === 'dragging') {
        rafId = window.requestAnimationFrame(stepAutoScroll);
      }
    };

    const finishDrag = (commit: boolean) => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      cleanupBody();

      const cur = dragRef.current;
      if (!cur || cur.phase === 'pending') {
        setDrag(null);
        return;
      }

      justDraggedRef.current = true;
      window.setTimeout(() => {
        justDraggedRef.current = false;
      }, 60);

      const finalTargetIndex = commit ? cur.targetIndex : cur.fromIndex;
      const settleDeltaY = computeSettleDeltaY(cur.slots, cur.fromIndex, finalTargetIndex);

      // Animate the lifted card smoothly into its resting slot before committing DOM order
      setDrag({
        ...cur,
        phase: 'settling',
        targetIndex: finalTargetIndex,
        deltaY: settleDeltaY,
      });

      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
      }
      settleTimerRef.current = window.setTimeout(() => {
        settleTimerRef.current = null;
        if (commit && finalTargetIndex !== cur.fromIndex) {
          const nextIds = buildReorderedIds(cur.slots, cur.fromIndex, finalTargetIndex);
          onReorderRef.current(nextIds, cur.scope === 'top' ? null : cur.scope);
        }
        setDrag(null);
      }, SETTLE_DURATION_MS);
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
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      cleanupBody();
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerCancel);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [listeningDrag]);

  const startDragCandidate = (e: React.PointerEvent, scope: string, dragId: string) => {
    if (e.button !== 0) return;
    if (dragRef.current?.phase === 'settling') return;
    if ((e.target as HTMLElement | null)?.closest?.('[data-menu-trigger]')) return;

    setDrag({
      phase: 'pending',
      scope,
      dragId,
      fromIndex: -1,
      targetIndex: -1,
      startClientX: e.clientX,
      startClientY: e.clientY,
      lastClientY: e.clientY,
      startScrollTop: listRef.current?.scrollTop ?? 0,
      deltaY: 0,
      slots: [],
      gap: scope === 'top' ? 6 : 4,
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

  const getMotionStyle = (
    scope: string,
    id: string,
  ): { style?: CSSProperties; lifted: boolean; settling: boolean } => {
    if (!drag || drag.phase === 'pending' || drag.scope !== scope) {
      return { lifted: false, settling: false };
    }

    if (drag.dragId === id) {
      const settling = drag.phase === 'settling';
      return {
        lifted: !settling,
        settling,
        style: {
          transform: `translate3d(0, ${drag.deltaY}px, 0) scale(${settling ? 1 : 1.02})`,
          transition: settling
            ? SETTLE_TRANSITION
            : 'box-shadow 180ms ease, background-color 180ms ease',
          zIndex: 30,
          position: 'relative',
          willChange: 'transform',
        },
      };
    }

    const idx = drag.slots.findIndex((s) => s.id === id);
    if (idx === -1) return { lifted: false, settling: false };

    const dragSlot = drag.slots[drag.fromIndex];
    const unit = (dragSlot?.height ?? 0) + drag.gap;
    let shiftY = 0;

    if (drag.fromIndex < drag.targetIndex && idx > drag.fromIndex && idx <= drag.targetIndex) {
      shiftY = -unit;
    } else if (
      drag.fromIndex > drag.targetIndex &&
      idx >= drag.targetIndex &&
      idx < drag.fromIndex
    ) {
      shiftY = unit;
    }

    return {
      lifted: false,
      settling: false,
      style: {
        transform: shiftY === 0 ? 'translate3d(0, 0, 0)' : `translate3d(0, ${shiftY}px, 0)`,
        transition: SLIDE_TRANSITION,
        willChange: 'transform',
      },
    };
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
          const motion = getMotionStyle('top', entry.id);

          if (entry.kind === 'single') {
            return (
              <div
                key={entry.id}
                data-drag-scope="top"
                data-drag-id={entry.id}
                style={motion.style}
                className={[
                  'rounded-xl',
                  motion.lifted
                    ? 'bg-white/95 shadow-[0_14px_32px_rgba(15,23,42,0.16)] ring-1 ring-[#007AFF]/40 dark:bg-[#1D2432]/95 dark:shadow-[0_16px_36px_rgba(0,0,0,0.52)] dark:ring-[#0A84FF]/45'
                    : '',
                ].join(' ')}
              >
                <TargetRow
                  target={entry.target}
                  selected={entry.target.id === selectedId}
                  lifted={motion.lifted}
                  onSelect={handleSelectRow}
                  onPointerDown={(e) => startDragCandidate(e, 'top', entry.id)}
                  onContextMenu={(x, y) => setMenu({ kind: 'target', target: entry.target, x, y })}
                />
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
              style={motion.style}
              className={[
                'rounded-2xl border p-1.5',
                motion.lifted
                  ? 'border-[#007AFF]/40 bg-white/96 shadow-[0_18px_40px_rgba(15,23,42,0.18)] dark:border-[#0A84FF]/45 dark:bg-[#1B2230]/96 dark:shadow-[0_20px_44px_rgba(0,0,0,0.56)]'
                  : 'border-black/[0.06] bg-black/[0.02] dark:border-white/[0.06] dark:bg-white/[0.025]',
              ].join(' ')}
            >
              <div
                data-custom-context-menu=""
                onPointerDown={(e) => startDragCandidate(e, 'top', rule.id)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ kind: 'rule', rule, x: e.clientX, y: e.clientY });
                }}
                className="group/rule flex items-center gap-1 rounded-xl px-1.5 py-1 transition-colors select-none hover:bg-black/[0.035] dark:hover:bg-white/[0.045]"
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
                      const subMotion = getMotionStyle(rule.id, subdir);

                      return (
                        <div
                          key={item.id}
                          data-drag-scope={rule.id}
                          data-drag-id={subdir}
                          style={subMotion.style}
                          className={[
                            'rounded-xl',
                            subMotion.lifted
                              ? 'bg-white/96 shadow-[0_12px_28px_rgba(15,23,42,0.16)] ring-1 ring-[#007AFF]/40 dark:bg-[#1E2534]/96 dark:shadow-[0_14px_32px_rgba(0,0,0,0.52)] dark:ring-[#0A84FF]/45'
                              : '',
                          ].join(' ')}
                        >
                          <TargetRow
                            target={item}
                            compactLabel={compactLabel}
                            selected={item.id === selectedId}
                            lifted={subMotion.lifted}
                            onSelect={handleSelectRow}
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              startDragCandidate(e, rule.id, subdir);
                            }}
                            onContextMenu={(x, y) =>
                              setMenu({ kind: 'target', target: item, x, y })
                            }
                          />
                        </div>
                      );
                    })
                  )}
                </div>
              )}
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
  lifted?: boolean;
  onSelect: (id: string) => void;
  onPointerDown: (e: React.PointerEvent) => void;
  onContextMenu: (x: number, y: number) => void;
}

function TargetRow({
  target,
  compactLabel,
  selected,
  lifted = false,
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
        'group flex w-full flex-col gap-1 rounded-xl px-2.5 py-2 text-left transition-colors select-none',
        lifted
          ? 'cursor-grabbing'
          : selected
            ? 'bg-[#007AFF]/12 ring-1 ring-[#007AFF]/35 dark:bg-[#0A84FF]/18 dark:ring-[#0A84FF]/40'
            : 'hover:bg-black/[0.045] dark:hover:bg-white/[0.055]',
        target.ignored && !lifted ? 'opacity-55' : '',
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
