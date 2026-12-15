import { useEffect, useState } from 'react';

/**
 * Returns the milliseconds remaining until deadlineAt (server epoch ms),
 * compensating for client/server clock skew with clockOffset = serverNow -
 * clientNow. Ticks every 100ms while a deadline is active.
 */
export function useRemainingMs(deadlineAt: number, clockOffset: number): number {
  const [now, setNow] = useState<number>(() => Date.now() + clockOffset);

  useEffect(() => {
    if (!deadlineAt) return;
    setNow(Date.now() + clockOffset);
    const id = window.setInterval(() => setNow(Date.now() + clockOffset), 100);
    return () => window.clearInterval(id);
  }, [deadlineAt, clockOffset]);

  if (!deadlineAt) return 0;
  return Math.max(0, deadlineAt - now);
}

export function useServerNow(clockOffset: number): number {
  const [now, setNow] = useState<number>(() => Date.now() + clockOffset);
  useEffect(() => {
    setNow(Date.now() + clockOffset);
    const id = window.setInterval(() => setNow(Date.now() + clockOffset), 500);
    return () => window.clearInterval(id);
  }, [clockOffset]);
  return now;
}
