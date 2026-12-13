import { Plus, Trash2 } from 'lucide-react';
import type { FirewallTimeSlot } from '../../../api/firewall';
import { Badge, Button, Input } from '../../../components/ui';
import { slotDotClass } from './slotColors';
import type { HostFirewallState } from './useHostFirewall';

/**
 * Header of one rule group: the permanent group (slot null) shows its title; a slot
 * group edits the slot's start, end and label in place. Both offer "add rule" into
 * the group.
 */
export function FirewallRuleGroupHeader({
  v,
  slot,
  slotIndex,
  ruleCount,
}: {
  v: HostFirewallState;
  slot: FirewallTimeSlot | null;
  slotIndex: number;
  ruleCount: number;
}) {
  const { isAdmin, tr, activeChainTab, updateTimeSlot, removeTimeSlot, openAddRule } = v;
  const countBadge = <Badge tone="neutral">{tr(`${ruleCount} 条规则`, `${ruleCount} rules`)}</Badge>;
  const addButton = isAdmin && (
    <Button size="sm" onClick={() => openAddRule(activeChainTab, slot?.id ?? '')}>
      <Plus className="h-3 w-3" />
      <span>{tr('加规则', 'Add Rule')}</span>
    </Button>
  );

  if (!slot) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-block h-2.5 w-2.5 rounded-full shrink-0 bg-emerald-500" />
        <span className="font-semibold text-slate-800 dark:text-slate-100">{tr('常驻规则（全天 24 小时）', 'Permanent rules (24h)')}</span>
        {countBadge}
        <div className="ml-auto">{addButton}</div>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className={`inline-block h-2.5 w-2.5 rounded-full shrink-0 ${slotDotClass(slotIndex)}`} />
      <div className="w-20">
        <Input
          disabled={!isAdmin}
          value={slot.start}
          onChange={(e) => updateTimeSlot(activeChainTab, slot.id, { start: e.target.value })}
          placeholder={tr('例：08:00', 'e.g. 08:00')}
          className="font-mono py-1 text-xs"
          aria-label={tr('开始时间', 'Start time')}
        />
      </div>
      <span className="text-slate-400">–</span>
      <div className="w-20">
        <Input
          disabled={!isAdmin}
          value={slot.end}
          onChange={(e) => updateTimeSlot(activeChainTab, slot.id, { end: e.target.value })}
          placeholder={tr('例：21:00', 'e.g. 21:00')}
          className="font-mono py-1 text-xs"
          aria-label={tr('结束时间', 'End time')}
        />
      </div>
      <div className="min-w-[140px] flex-1 max-w-md">
        <Input
          disabled={!isAdmin}
          value={slot.label || ''}
          maxLength={80}
          onChange={(e) => updateTimeSlot(activeChainTab, slot.id, { label: e.target.value })}
          placeholder={tr('例：白天营业时段（可选）', 'e.g. Daytime window (optional)')}
          className="py-1 text-xs"
          aria-label={tr('时间段备注', 'Slot label')}
          title={slot.label || ''}
        />
      </div>
      {countBadge}
      {isAdmin && (
        <div className="flex items-center gap-1 ml-auto">
          {addButton}
          <button
            type="button"
            onClick={() => void removeTimeSlot(activeChainTab, slot.id)}
            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10"
            title={tr('删除时间段', 'Delete Time Slot')}
            aria-label={tr('删除时间段', 'Delete Time Slot')}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
