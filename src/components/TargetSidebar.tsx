import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, EyeOff, FolderTree, Plus } from 'lucide-react';
import { GlassButton } from '@/components/liquid-glass/glass-button';
import { GlassTabs } from '@/components/liquid-glass/glass-tabs';
import { STATUS_META } from '@/lib/api';
import type { DirectoryGlobRule, ResolvedTarget } from '@/types/rules';

type FilterMode = 'all' | 'attention';

interface TargetSidebarProps {
  targets: ResolvedTarget[];
  directoryRules: DirectoryGlobRule[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onOpenAdd: () => void;
  onRemoveRule: (ruleId: string, ruleName: string) => void;
}

export function TargetSidebar({
  targets,
  directoryRules,
  selectedId,
  onSelect,
  onOpenAdd,
  onRemoveRule,
}: TargetSidebarProps) {
  const [filter, setFilter] = useState<FilterMode>('all');
  const [collapsedRules, setCollapsedRules] = useState<Record<string, boolean>>({});

  const attentionCount = useMemo(
    () =>
      targets.filter((t) => !t.ignored && STATUS_META[t.status].needsAttention).length,
    [targets],
  );

  const visibleTargets = useMemo(() => {
    if (filter === 'all') return targets;
    return targets.filter((t) => !t.ignored && STATUS_META[t.status].needsAttention);
  }, [targets, filter]);

  const { singles, ruleGroups } = useMemo(() => {
    const singleList: ResolvedTarget[] = [];
    const groupMap = new Map<string, ResolvedTarget[]>();

    for (const t of visibleTargets) {
      if (t.sourceKind.kind === 'single_file') {
        singleList.push(t);
      } else {
        const list = groupMap.get(t.sourceKind.ruleId) ?? [];
        list.push(t);
        groupMap.set(t.sourceKind.ruleId, list);
      }
    }

    const groups = directoryRules
      .map((rule) => ({
        rule,
        items: groupMap.get(rule.id) ?? [],
      }))
      .filter((g) => filter === 'all' || g.items.length > 0);

    return { singles: singleList, ruleGroups: groups };
  }, [visibleTargets, directoryRules, filter]);

  const toggleGroup = (ruleId: string) => {
    setCollapsedRules((prev) => ({ ...prev, [ruleId]: !prev[ruleId] }));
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
      <div className="min-h-0 flex-1 space-y-1.5 overflow-x-hidden overflow-y-auto px-2.5 py-2.5 [scrollbar-gutter:stable]">
        {singles.map((target) => (
          <TargetRow
            key={target.id}
            target={target}
            selected={target.id === selectedId}
            onSelect={onSelect}
          />
        ))}

        {ruleGroups.map(({ rule, items }) => {
          const collapsed = Boolean(collapsedRules[rule.id]);
          return (
            <div
              key={rule.id}
              className="mt-2 rounded-2xl border border-black/[0.06] bg-black/[0.02] p-1.5 dark:border-white/[0.06] dark:bg-white/[0.025]"
            >
              <div className="flex items-center justify-between gap-1 px-1.5 py-1">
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
                  <span className="ml-auto shrink-0 rounded-full bg-black/[0.06] px-1.5 py-0.5 text-[10px] tabular-nums dark:bg-white/[0.08]">
                    {items.length}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onRemoveRule(rule.id, rule.name)}
                  title={`移除规则 ${rule.name}`}
                  className="rounded-md px-1.5 py-0.5 text-[11px] text-rose-600/70 transition-colors hover:bg-rose-500/10 hover:text-rose-600 dark:text-rose-400/70 dark:hover:text-rose-300"
                >
                  移除
                </button>
              </div>

              {!collapsed && (
                <div className="mt-1 space-y-1">
                  {items.length === 0 ? (
                    <div className="px-2.5 py-2 text-[11px] text-[#1D1D1F]/45 dark:text-[#F3F5F9]/45">
                      未发现匹配 `{rule.dirPattern}` 的目录
                    </div>
                  ) : (
                    items.map((item) => (
                      <TargetRow
                        key={item.id}
                        target={item}
                        compactLabel={
                          item.sourceKind.kind === 'directory_rule'
                            ? item.name.replace(`${item.sourceKind.ruleName} `, '').replace(/^\(|\)$/g, '')
                            : item.name
                        }
                        selected={item.id === selectedId}
                        onSelect={onSelect}
                      />
                    ))
                  )}
                </div>
              )}
            </div>
          );
        })}

        {singles.length === 0 && ruleGroups.length === 0 && (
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
    </aside>
  );
}

interface TargetRowProps {
  target: ResolvedTarget;
  compactLabel?: string;
  selected: boolean;
  onSelect: (id: string) => void;
}

function TargetRow({ target, compactLabel, selected, onSelect }: TargetRowProps) {
  const meta = STATUS_META[target.status];
  const hasDelta = target.addedLines > 0 || target.removedLines > 0;

  return (
    <button
      type="button"
      onClick={() => onSelect(target.id)}
      title={target.resolvedPath}
      className={[
        'group flex w-full flex-col gap-1 rounded-xl px-2.5 py-2 text-left transition-all',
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
