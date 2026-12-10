/** 754 -> "12 min", 3900 -> "1 hr 5 min". Rounds to the nearest minute, minimum 1. */
export function formatDuration(seconds: number | null | undefined): string {
  if (!seconds) return '';
  const m = Math.max(1, Math.round(seconds / 60));
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} hr${m % 60 ? ` ${m % 60} min` : ''}`;
}

/** Player clock: 65 -> "1:05", 3725 -> "1:02:05". */
export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** 0 -> "No plays yet", 1 -> "1 play", 1534 -> "1.5K plays", 2_300_000 -> "2.3M plays". */
export function formatPlays(count: number | null | undefined): string {
  const n = Math.max(0, Math.floor(count ?? 0));
  if (n === 0) return 'No plays yet';
  if (n === 1) return '1 play';
  const short = (v: number, unit: string) => `${v >= 100 ? Math.round(v) : Number(v.toFixed(1))}${unit}`;
  const text = n >= 1_000_000 ? short(n / 1_000_000, 'M') : n >= 1000 ? short(n / 1000, 'K') : String(n);
  return `${text} plays`;
}
