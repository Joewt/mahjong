export function formatSigned(n: number): string {
  if (n > 0) return `+${n}`;
  return String(n);
}

export function scoreTone(n: number): 'positive' | 'negative' | 'zero' {
  if (n > 0) return 'positive';
  if (n < 0) return 'negative';
  return 'zero';
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Formats an RFC3339 timestamp for the zh-CN UI. */
export function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatTimeOnly(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function seatName(seat: number): string {
  return ['南', '东', '北', '西'][seat] ?? String(seat + 1);
}

/** Relative table position labels for a viewer at selfSeat. */
export function relativeSeatLabel(seat: number, selfSeat: number): string {
  const diff = (seat - selfSeat + 4) % 4;
  switch (diff) {
    case 0:
      return '你';
    case 1:
      return '下家';
    case 2:
      return '对家';
    default:
      return '上家';
  }
}

export function positionOf(seat: number, selfSeat: number): 'bottom' | 'right' | 'top' | 'left' {
  const diff = (seat - selfSeat + 4) % 4;
  if (diff === 0) return 'bottom';
  if (diff === 1) return 'right';
  if (diff === 2) return 'top';
  return 'left';
}

export function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}
