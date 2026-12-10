// What a daily entry says, in words (same wording as the WhatsApp bot)

export const lagosToday = () => new Date(Date.now() + 3600e3).toISOString().slice(0, 10);

/** "due today", "late, was due 8 Dec" */
export function dueText(due: string): string {
    const today = lagosToday();
    if (!due) return 'no date';
    const date = new Date(due).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
    const tomorrow = new Date(Date.now() + 25 * 3600e3).toISOString().slice(0, 10);
    if (due < today) return `late, was due ${date}`;
    return `due ${due === today ? 'today' : due === tomorrow ? 'tomorrow' : date}`;
}

const fmt = (n: unknown) => (Number(n) || 0).toLocaleString('en-NG', { maximumFractionDigits: 1 });

export function entryText(activities: unknown): string {
    const a = (activities || {}) as Record<string, any>;
    const parts: string[] = [];
    if (a.mortality !== undefined && a.mortality !== null) parts.push(`${fmt(a.mortality)} died`);
    if (a.feed?.kg !== undefined && a.feed?.kg !== null) parts.push(`${fmt(a.feed.kg)} kg feed`);
    if (a.eggCollection?.total !== undefined && a.eggCollection?.total !== null) parts.push(`${fmt(a.eggCollection.total)} eggs`);
    return parts.join(', ') || 'no numbers';
}

/** May a worker still correct this entry? The database checks it again when saving. */
export function inEditWindow(createdAt: string, minutes: number | null): boolean {
    const created = new Date(createdAt).getTime();
    const sameDay = new Date(created + 3600e3).toISOString().slice(0, 10) === lagosToday();
    return sameDay && (minutes === null || Date.now() <= created + minutes * 60e3);
}
