export function getRelativeTime(dateString?: string): string {
  if (!dateString) return "";
  const date = new Date(dateString);
  if (isNaN(date.getTime())) return "";

  const now = new Date();
  const diffInMs = Math.max(0, now.getTime() - date.getTime());
  const diffInMins = Math.floor(diffInMs / (1000 * 60));
  const diffInHours = Math.floor(diffInMins / 60);
  const diffInDays = Math.floor(diffInHours / 24);

  if (diffInMins < 1) return "Baru saja";
  if (diffInMins < 60) return `${diffInMins} mnt lalu`;
  if (diffInHours < 24) return `${diffInHours} jam lalu`;
  if (diffInDays <= 7) return `${diffInDays} hari lalu`;

  return `${date.getDate()}/${date.getMonth() + 1}/${date.getFullYear()}`;
}

export interface ReleaseRelativeTime {
  label: string;
  compact: string;
}

/** Cards show age only from an explicit absolute release timestamp. Do not
 * convert a cached provider's relative phrase or an ambiguous local time. */
export function getReleaseRelativeTime(value?: unknown, now = Date.now()): ReleaseRelativeTime | null {
  if (!Number.isFinite(now)) return null;
  const raw = typeof value === "string" ? value.trim() : typeof value === "number" && Number.isSafeInteger(value) ? String(value) : "";
  if (!raw) return null;
  const dayOnly = /^\d{4}-\d{2}-\d{2}$/.test(raw);
  const zoned = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/i.test(raw);
  const numeric = /^\d{10}$|^\d{13}$/.test(raw);
  if (!dayOnly && !zoned && !numeric) return null;
  if (!numeric) {
    const calendarDay = raw.slice(0, 10);
    const calendar = new Date(`${calendarDay}T00:00:00Z`);
    if (!Number.isFinite(calendar.getTime()) || calendar.toISOString().slice(0, 10) !== calendarDay) return null;
  }
  const timestamp = numeric ? Number(raw) * (raw.length === 10 ? 1000 : 1) : Date.parse(raw);
  if (!Number.isFinite(timestamp) || timestamp > now) return null;
  const minutes = Math.floor((now - timestamp) / 60_000);
  const hours = Math.floor(minutes / 60);
  const days = dayOnly ? Math.floor(now / 86_400_000) - Math.floor(timestamp / 86_400_000) : Math.floor(hours / 24);
  if (dayOnly && days === 0) return { label: "Hari ini", compact: "Hari ini" };
  if (days === 0 && minutes < 1) return { label: "Baru saja", compact: "Baru" };
  if (days === 0 && hours < 1) return { label: `${minutes} mnt lalu`, compact: `${minutes}m` };
  if (days === 0) return { label: `${hours} jam lalu`, compact: `${hours}j` };
  if (days < 30) return { label: `${days} hari lalu`, compact: `${days}h` };
  if (days < 365) { const months = Math.floor(days / 30); return { label: `${months} bulan lalu`, compact: `${months}bln` }; }
  const years = Math.floor(days / 365);
  return { label: `${years} tahun lalu`, compact: `${years}thn` };
}
