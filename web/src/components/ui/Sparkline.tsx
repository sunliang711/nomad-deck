export function Sparkline({
  values,
  max = 100,
  color = '#4f46e5',
  label,
}: {
  values: number[];
  max?: number;
  color?: string;
  label?: string;
}) {
  const pts = values.length > 1 ? values : [values[0] || 0, values[0] || 0];
  const m = Math.max(max, ...pts, 1);
  const coords = pts
    .map((v, i) => {
      const x = (i / (pts.length - 1)) * 160;
      const y = 36 - (Math.min(v, m) / m) * 32;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  return (
    <div className="flex items-center gap-2">
      <svg width="160" height="40" className="rounded-lg bg-slate-100 dark:bg-slate-950">
        <polyline fill="none" stroke={color} strokeWidth="2" points={coords} />
      </svg>
      {label && <span className="text-xs font-mono text-slate-600 dark:text-slate-300">{label}</span>}
    </div>
  );
}
