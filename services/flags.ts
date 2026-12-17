// Stage 2: warnings about a farm's daily numbers (docs/12, docs/21, docs/25): deaths, chicks' first week,
// feed and eggs. The limits are in the table action_rules.
// The SAME file is used by the bot (supabase/functions/whatsapp/flags.ts) and the app (services/flags.ts):
// change both together, so WhatsApp and the app always say the same. Pure functions, no imports.

export interface FlagBatch { id: string; name: string; sector: string; stock_count: number | null; start_date: string | null }

export const FLAG_TYPES = ['daily_mortality', 'first_week_mortality', 'feed_drop', 'egg_drop', 'feed_for_age'];
// The same warning is not repeated for a batch within this many days (unless it gets worse)
export const QUIET_DAYS = 3;
// Feed for the birds' age looks at a whole week, so once a week is enough
const quietDays = (k: Kind) => k === 'feed_age' ? 7 : QUIET_DAYS;
// Deaths in a record are spread over the days since the last record, up to this many days
export const MAX_SPREAD_DAYS = 14;

export type Severity = 'critical' | 'warning' | 'info';
export interface Rule {
    id: string;
    rule_key: string;
    severity: Severity;
    condition_type: string;
    condition_params: Record<string, any>;
    sector: string | null;
}
export type Kind = 'mass' | 'deaths' | 'first_week' | 'feed' | 'eggs' | 'feed_age';
export interface Flag {
    rule: Rule;
    kind: Kind;
    batchId: string;
    data: {
        date: string; batch: string; sector: string;
        deaths?: number; perDay?: number; percent?: number; gap?: number | null;
        feedKg?: number; eggs?: number; days?: number; usualKg?: number; weeks?: number;
    };
}
type Log = { log_date: string; activities: any };
interface Day { date: string; deaths: number; feedKg: number; eggs: number }

const DAY = 864e5;
const daysBetween = (from: string, to: string) => Math.floor((new Date(to).getTime() - new Date(from).getTime()) / DAY);
const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
export const rank = (s: Severity) => ({ critical: 2, warning: 1, info: 0 }[s] ?? 0);

/** One entry per date (several entries on a day are added up), oldest first. */
function dailyTotals(logs: Log[]): Day[] {
    const byDate = new Map<string, Day>();
    for (const l of logs) {
        const a = l.activities ?? {};
        const d = byDate.get(l.log_date) ?? { date: l.log_date, deaths: 0, feedKg: 0, eggs: 0 };
        d.deaths += Number(a.mortality) || 0;
        d.feedKg += Number(a.feed?.kg) || 0;
        d.eggs += Number(a.eggCollection?.total) || 0;
        byDate.set(l.log_date, d);
    }
    return [...byDate.values()].sort((x, y) => x.date.localeCompare(y.date));
}

/** "X% of the flock or N birds, whichever is larger", so one death in a small flock is no alarm. */
const birds = (flock: number, percent?: number, min?: number) => Math.max(Math.ceil(((percent ?? 0) / 100) * flock), min ?? 0);

/** Days in a row, back from the latest, where the value fell below `ratio` x the average of the `window` days before. */
function lowStreak(days: Day[], value: (d: Day) => number, ratio: number, window: number) {
    let streak = 0, latest: number | null = null;
    for (let i = days.length - 1; i >= window; i--) {
        const prior = days.slice(i - window, i).map(value);
        const avg = prior.reduce((s, v) => s + v, 0) / prior.length;
        if (avg <= 0) break;
        const r = value(days[i]) / avg;
        if (latest === null) latest = r;
        if (r < ratio) streak++; else break;
    }
    return { streak, latest };
}

export const kindOf = (r: Pick<Rule, 'rule_key' | 'condition_type'>): Kind | null =>
    r.rule_key === 'mass_mortality' ? 'mass'
        : ({ daily_mortality: 'deaths', first_week_mortality: 'first_week', feed_drop: 'feed', egg_drop: 'eggs', feed_for_age: 'feed_age' } as Record<string, Kind>)[r.condition_type] ?? null;

/** Usual feed in grams a bird a day at this age, from a table by week of age (week 1 = day 0 to 6). Between weeks it rises evenly. */
export function usualGrams(byWeek: Record<string, number>, ageDays: number): number | null {
    const weeks = Object.keys(byWeek).map(Number).sort((x, y) => x - y);
    if (!weeks.length) return null;
    const at = (ageDays + 4) / 7; // the number for a week is true in the middle of that week
    if (at <= weeks[0]) return Number(byWeek[weeks[0]]);
    for (let i = 1; i < weeks.length; i++) {
        if (at > weeks[i]) continue;
        const [w0, w1] = [weeks[i - 1], weeks[i]], [g0, g1] = [Number(byWeek[w0]), Number(byWeek[w1])];
        return g0 + (g1 - g0) * (at - w0) / (w1 - w0);
    }
    return Number(byWeek[weeks[weeks.length - 1]]);
}

/** The warnings for one batch, about today's numbers only. Most serious first. */
export function checkBatch(rules: Rule[], b: FlagBatch, logs: Log[], today: string): Flag[] {
    const all = dailyTotals(logs.filter(l => l.log_date <= today));
    const latest = all[all.length - 1];
    if (!latest || latest.date !== today) return [];
    const base = { date: today, batch: b.name, sector: b.sector };
    const ageDays = b.start_date ? daysBetween(b.start_date, today) : null;
    const flags: Flag[] = [];

    for (const rule of rules) {
        const kind = kindOf(rule);
        if (!kind || (rule.sector && rule.sector !== b.sector)) continue;
        const p = rule.condition_params ?? {};
        const flag = (data: Partial<Flag['data']>) => flags.push({ rule, kind, batchId: b.id, data: { ...base, ...data } });

        if (rule.condition_type === 'daily_mortality') {
            if (p.min_age_days && ageDays !== null && ageDays < p.min_age_days) continue;
            const diedBefore = all.slice(0, -1).reduce((s, d) => s + d.deaths, 0);
            const flock = Math.max((b.stock_count ?? 0) - diedBefore, 1);
            // A record covers the days since the last one (founder, 2026-12-13): the limits are per day
            const before = all[all.length - 2];
            const gap = before ? daysBetween(before.date, today) : null;
            const perDay = latest.deaths / Math.min(Math.max(gap ?? 1, 1), MAX_SPREAD_DAYS);
            if (perDay < birds(flock, p.min_percent, p.min_birds)) continue;
            if (p.below_percent != null && perDay >= birds(flock, p.below_percent, p.below_birds)) continue;
            flag({ deaths: latest.deaths, perDay: round(perDay), percent: round((perDay / flock) * 100, 2), gap });
        } else if (rule.condition_type === 'first_week_mortality') {
            if (!b.start_date || !b.stock_count || ageDays === null || ageDays > 14) continue;
            const deaths = all.filter(d => daysBetween(b.start_date!, d.date) < 7).reduce((s, d) => s + d.deaths, 0);
            const percent = (deaths / b.stock_count) * 100;
            if (percent <= p.min_percent || (p.below_percent != null && percent > p.below_percent)) continue;
            flag({ deaths, percent: round(percent) });
        } else if (rule.condition_type === 'feed_drop') {
            if (p.min_age_days && ageDays !== null && ageDays < p.min_age_days) continue;
            const days = all.filter(d => d.feedKg > 0);
            if (days[days.length - 1]?.date !== today) continue;
            const { streak, latest: r } = lowStreak(days, d => d.feedKg, p.ratio, 3);
            if (r === null || streak < p.min_streak || (p.max_streak != null && streak > p.max_streak)) continue;
            flag({ feedKg: latest.feedKg, percent: Math.round(r * 100), days: streak });
        } else if (rule.condition_type === 'egg_drop') {
            if (b.sector !== 'Layer') continue;
            const days = all.filter(d => d.eggs > 0);
            if (days[days.length - 1]?.date !== today) continue;
            const { streak, latest: r } = lowStreak(days, d => d.eggs, p.ratio, 7);
            if (r === null) continue;
            const sharp = p.sharp_ratio != null && r < p.sharp_ratio;
            const sustained = streak >= p.min_streak && (p.max_streak == null || streak <= p.max_streak);
            if (!(sharp || sustained)) continue;
            if (p.floor_ratio != null && r < p.floor_ratio) continue; // the more serious rule covers it
            flag({ eggs: latest.eggs, percent: Math.round(r * 100), days: streak });
        } else if (rule.condition_type === 'feed_for_age') {
            // All feed recorded over at least a week, because one day's bags say little. A record covers the days
            // since the one before it, so counting starts after the last record that is a week or more back.
            if (ageDays === null || !b.stock_count || ageDays < (p.min_age_days ?? 7)) continue;
            const days = all.filter(d => d.feedKg > 0);
            if (days[days.length - 1]?.date !== today) continue;
            const from = days.filter(d => daysBetween(d.date, today) >= (p.window_days ?? 7)).pop();
            const span = from ? daysBetween(from.date, today) : 0;
            if (!from || span > MAX_SPREAD_DAYS) continue;
            const used = days.filter(d => d.date > from.date);
            if (used.length < (p.min_records ?? 3)) continue;
            const flock = Math.max(b.stock_count - all.reduce((s, d) => s + d.deaths, 0), 1);
            const grams = usualGrams(p.grams_by_week ?? {}, ageDays - span / 2);
            if (!grams) continue;
            const kg = used.reduce((s, d) => s + d.feedKg, 0) / span, usual = grams * flock / 1000;
            const r = kg / usual;
            if (!(r < p.low_ratio || r > p.high_ratio)) continue;
            flag({ feedKg: round(kg), usualKg: round(usual), percent: Math.round(r * 100), days: span, weeks: Math.floor(ageDays / 7) });
        }
    }
    // Feed is falling: that says it already
    if (flags.some(f => f.kind === 'feed')) return flags.filter(f => f.kind !== 'feed_age').sort((x, y) => rank(y.rule.severity) - rank(x.rule.severity));
    return flags.sort((x, y) => rank(y.rule.severity) - rank(x.rule.severity));
}

export interface Raised { rule_id: string; batch_id: string | null; triggered_at: string; metadata: any }

/**
 * Already said recently? The same kind of warning for the same batch stays quiet for a few days,
 * unless it is now more serious. A mass-death emergency is only held back if it is the exact same report.
 */
export function isQuiet(f: Flag, raised: Raised[], rules: Rule[], now: number): boolean {
    for (const r of raised) {
        if (r.batch_id !== f.batchId || now - new Date(r.triggered_at).getTime() > quietDays(f.kind) * DAY) continue;
        const rule = rules.find(x => x.id === r.rule_id);
        if (!rule || kindOf(rule) !== f.kind) continue;
        if (f.kind === 'mass') {
            if (r.metadata?.date === f.data.date && Number(r.metadata?.deaths) >= (f.data.deaths ?? 0)) return true;
            continue;
        }
        if (rank(rule.severity) >= rank(f.rule.severity)) return true;
    }
    return false;
}

const num = (n: unknown) => Number(n ?? 0).toLocaleString('en-NG', { maximumFractionDigits: 1 });

/** One short line about a warning, from what was saved with it (SUMMARY on WhatsApp, Today's Actions in the app). */
export function flagWords(metadata: any, critical: boolean): string | null {
    const d = metadata ?? {}, b = d.batch ?? 'A batch';
    const on = d.date ? `, ${new Date(`${d.date}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })}` : '';
    const words: Partial<Record<Kind, string>> = {
        mass: `${b}: ${num(d.deaths)} birds died${on}. Call a vet now`,
        deaths: `${b}: ${num(d.deaths)} birds died${d.gap > 1 ? ` in ${d.gap} days` : ''}${on}, ${critical ? 'well above normal' : 'a little above normal'}`,
        first_week: `${b}: ${num(d.deaths)} chicks died in the first week (${d.percent}%)`,
        feed: `${b}: ate about ${d.percent}% of the usual feed${on}`,
        eggs: `${b}: eggs at about ${d.percent}% of the recent average${on}`,
        feed_age: `${b}: about ${num(d.feedKg)} kg of feed a day recorded, usual for their age is about ${num(d.usualKg)} kg`,
    };
    return words[d.kind as Kind] ?? null;
}

/** Deaths warnings a worker must pass on at once. Other warnings are for managers and owners. */
export const urgent = (f: Flag) => f.rule.severity === 'critical' && ['mass', 'deaths', 'first_week'].includes(f.kind);
