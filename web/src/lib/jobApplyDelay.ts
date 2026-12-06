export function applyDelaySeconds(value: string, customValue: string, unit: 'seconds' | 'minutes'): number {
  const amount = Number(value === 'custom' ? customValue : value);
  if (!Number.isSafeInteger(amount) || amount < 0 || (value === 'custom' && amount === 0)) return NaN;
  const seconds = amount * (value === 'custom' && unit === 'minutes' ? 60 : 1);
  return Number.isSafeInteger(seconds) ? seconds : NaN;
}

export function applyDelayDeadline(seconds: number, expiresAt: string, now = Date.now()): number | null {
  if (!Number.isSafeInteger(seconds) || seconds < 0) return null;
  const deadline = now + seconds * 1000;
  const expiry = Date.parse(expiresAt);
  // 执行计划必须覆盖整个等待时间，不能到点后再自动生成未经确认的新计划。
  if (!Number.isSafeInteger(deadline) || !Number.isFinite(expiry) || deadline >= expiry) return null;
  return deadline;
}

export function applyDelayRemaining(deadline: number, now = Date.now()): number {
  // 使用截止时间计算，后台标签页的计时器节流不会累积倒计时误差。
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}
