import { type ReactNode } from 'react';
import {
  DURATION_UNITS,
  type DurationUnit,
  parseSessionDuration,
} from '../../lib/sessionDuration';

interface DurationSettingInputProps {
  id: string;
  label: ReactNode;
  value: string;
  disabled?: boolean;
  isEn: boolean;
  onChange: (next: string) => void;
}

/** Numeric input paired with a min/hour/day unit selector that preserves the chosen unit verbatim. */
export function DurationSettingInput({
  id,
  label,
  value,
  disabled,
  isEn,
  onChange,
}: DurationSettingInputProps) {
  const parsed = parseSessionDuration(value);
  const rawMatch = /^([0-9]*)([mhd])$/.exec(String(value ?? '').trim());
  const numText = parsed ? String(parsed.value) : rawMatch ? rawMatch[1] : '';
  const unit: DurationUnit = parsed ? parsed.unit : (rawMatch?.[2] as DurationUnit) || 'd';

  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
        {label}
      </label>
      <div className="flex items-stretch gap-2">
        <input
          id={id}
          type="number"
          min={1}
          step={1}
          disabled={disabled}
          value={numText}
          onChange={(e) => {
            const digits = e.target.value.replace(/[^0-9]/g, '');
            onChange(digits ? `${digits}${unit}` : unit);
          }}
          className="h-9 min-w-0 flex-1 rounded-lg border border-[#dce3ee] bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/15 disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:disabled:bg-slate-900"
        />
        <select
          aria-label={isEn ? 'Time unit' : '时间单位'}
          disabled={disabled}
          value={unit}
          onChange={(e) => {
            const nextUnit = e.target.value as DurationUnit;
            onChange(numText ? `${numText}${nextUnit}` : nextUnit);
          }}
          className="h-9 w-24 shrink-0 rounded-lg border border-[#dce3ee] bg-white px-2.5 text-sm text-slate-900 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/15 disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:disabled:bg-slate-900"
        >
          {DURATION_UNITS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {isEn ? opt.labelEn : opt.labelZh}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
