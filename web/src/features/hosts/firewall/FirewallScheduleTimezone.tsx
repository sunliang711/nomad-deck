import { useMemo } from 'react';
import { Select } from '../../../components/ui';
import { TIME_ZONE_OPTIONS, formatTimeZoneOffset } from '../../../lib/timezones';
import type { HostFirewallState } from './useHostFirewall';

/** Schedule timezone shared by the INPUT and FORWARD time slots; shown once slots exist. */
export function FirewallScheduleTimezone({ v }: { v: HostFirewallState }) {
  const { isAdmin, tr, view, draft, setDraft } = v;

  const timeZoneOffsets = useMemo(() => {
    const out: Record<string, string> = {};
    for (const tz of TIME_ZONE_OPTIONS) {
      out[tz] = formatTimeZoneOffset(tz);
    }
    return out;
  }, []);

  const hasAnySlots = draft.input_slots.length > 0 || draft.forward_slots.length > 0;
  if (!hasAnySlots && !draft.timezone) return null;
  const globalTZ = view?.effective_timezone && !draft.timezone ? view.effective_timezone : '';

  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="font-medium text-slate-700 dark:text-slate-300">
        {tr('分时段时区（INPUT 与 FORWARD 共用）', 'Schedule timezone (shared by INPUT and FORWARD)')}
      </span>
      <div className="w-64">
        <Select
          size="sm"
          searchable
          disabled={!isAdmin}
          value={draft.timezone}
          onChange={(e) => setDraft((prev) => ({ ...prev, timezone: e.target.value }))}
          aria-label={tr('防火墙分时段时区', 'Firewall schedule timezone')}
        >
          <option value="">
            {globalTZ
              ? tr(`继承全局定时任务时区 (${globalTZ})`, `Inherit global cron timezone (${globalTZ})`)
              : tr('继承全局定时任务时区', 'Inherit global cron timezone')}
          </option>
          {TIME_ZONE_OPTIONS.map((tz) => (
            <option key={tz} value={tz} data-suffix={timeZoneOffsets[tz]}>
              {tz}
            </option>
          ))}
        </Select>
      </div>
    </div>
  );
}
