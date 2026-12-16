// Dates and ages of medicine and vaccine plans, in words (same wording as the WhatsApp bot)
import { lagosToday } from './entries';

const DAY = 864e5;
export const addDays = (date: string, n: number) => new Date(new Date(date).getTime() + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((new Date(to).getTime() - new Date(from).getTime()) / DAY);

/** "10 weeks and 2 days old", "5 days old", "day-old" */
export function ageText(startDate: string): string {
    const days = daysBetween(startDate, lagosToday());
    const p = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
    if (days <= 0) return 'day-old';
    const w = Math.floor(days / 7), d = days % 7;
    return `${[w && p(w, 'week'), d && p(d, 'day')].filter(Boolean).join(' and ')} old`;
}

const short = (d: string) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
export const repeatText = (n?: number | null) => !n ? '' : `, every ${n === 1 ? 'day' : n === 7 ? 'week' : n % 7 === 0 ? `${n / 7} weeks` : `${n} days`}`;
/** "20 Dec to 24 Dec, every 8 weeks" */
export const dateText = (date: string, days = 1, repeat?: number | null) => `${short(date)}${days > 1 ? ` to ${short(addDays(date, days - 1))}` : ''}${repeatText(repeat)}`;
/** "Day 2 to 5" */
export const dayText = (day: number, days = 1, repeat?: number | null) => `Day ${day}${days > 1 ? ` to ${day + days - 1}` : ''}${repeatText(repeat)}`;

export type ScheduleStatus = 'completed' | 'overdue' | 'today' | 'upcoming';
/** An item that lasts several days is late only after its last day. */
export function scheduleStatus(s: { completed: boolean; scheduled_date: string | null; duration_days?: number }): ScheduleStatus {
    const today = lagosToday();
    if (s.completed) return 'completed';
    if (!s.scheduled_date || s.scheduled_date > today) return 'upcoming';
    return addDays(s.scheduled_date, (s.duration_days || 1) - 1) < today ? 'overdue' : 'today';
}
