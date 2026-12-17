// Rule Engine Service
// Evaluates farm data against action rules to generate recommendations

import { FLAG_TYPES, checkBatch, isQuiet, rank, type Flag, type Rule } from './flags';
import type { Tables, Sector, ActionSeverity, ConditionType } from '../types/database';

// Context passed to rule evaluation
export interface RuleContext {
    farm: Tables<'farms'>;
    batches: Tables<'batches'>[];
    dailyLogs: Tables<'daily_logs'>[];
    inventory: Tables<'inventory_items'>[];
    tasks: Tables<'tasks'>[];
    healthSchedules: Tables<'health_schedules'>[];
}

// Triggered action with joined rule data
export interface TriggeredActionWithRule {
    id: string;
    farm_id: string;
    rule_id: string;
    batch_id: string | null;
    triggered_at: string;
    status: string;
    snoozed_until: string | null;
    resolved_at: string | null;
    metadata: Record<string, any>;
    seen_name?: string | null;
    seen_at?: string | null;
    rule: {
        rule_key: string;
        title: string;
        description: string;
        action_text: string;
        sector: Sector | null;
        severity: ActionSeverity;
    };
}

// Result of evaluating a single rule
interface RuleEvaluationResult {
    shouldTrigger: boolean;
    batchId?: string;
    metadata?: Record<string, any>;
}

// Calculate weeks since start date
export function calculateAgeInWeeks(startDate: string | null, createdAt?: string): number | null {
    if (!startDate && !createdAt) return null;

    const dateToUse = startDate || createdAt;
    if (!dateToUse) return null;

    const start = new Date(dateToUse);
    const now = new Date();
    const diffTime = Math.abs(now.getTime() - start.getTime());
    const diffWeeks = Math.floor(diffTime / (1000 * 60 * 60 * 24 * 7));
    return diffWeeks;
}

// Parse age string to weeks (fallback for legacy data)
export function parseAgeToWeeks(age: string | null): number | null {
    if (!age) return null;

    const match = age.match(/(\d+)\s*(week|wk|w|day|d|month|mo|m)/i);
    if (!match) return null;

    const value = parseInt(match[1], 10);
    const unit = match[2].toLowerCase();

    if (unit.startsWith('w')) return value;
    if (unit.startsWith('d')) return Math.floor(value / 7);
    if (unit.startsWith('mo') || unit === 'm') return value * 4;

    return null;
}

// Get batch age in weeks (prefer start_date, fallback to string parsing)
export function getBatchAgeInWeeks(batch: Tables<'batches'>): number | null {
    // First try start_date
    if (batch.start_date) {
        return calculateAgeInWeeks(batch.start_date);
    }

    // Fallback to parsing age string
    return parseAgeToWeeks(batch.age);
}

// Only warn about recent data; an old log should not raise an alarm today
const MAX_LOG_AGE_DAYS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

// Condition evaluators
const conditionEvaluators: Partial<Record<ConditionType, (
    rule: Tables<'action_rules'>,
    context: RuleContext
) => RuleEvaluationResult[]>> = {

    inventory_below_threshold: (rule, context) => {
        const params = rule.condition_params as { category?: string };
        const results: RuleEvaluationResult[] = [];

        context.inventory.forEach(item => {
            if (params.category && item.category !== params.category) return;

            if (item.quantity <= item.min_threshold) {
                results.push({
                    shouldTrigger: true,
                    metadata: {
                        itemName: item.name,
                        quantity: item.quantity,
                        threshold: item.min_threshold,
                        category: item.category
                    }
                });
            }
        });

        return results;
    },

    days_since_last_log: (rule, context) => {
        const params = rule.condition_params as { days: number };
        const threshold = params.days || 2;

        if (context.dailyLogs.length === 0) {
            return [{
                shouldTrigger: true,
                metadata: { daysSinceLastLog: 'never' }
            }];
        }

        const latestLog = context.dailyLogs.sort((a, b) =>
            new Date(b.log_date).getTime() - new Date(a.log_date).getTime()
        )[0];

        const daysSince = Math.floor(
            (Date.now() - new Date(latestLog.log_date).getTime()) / (1000 * 60 * 60 * 24)
        );

        if (daysSince > threshold) {
            return [{
                shouldTrigger: true,
                metadata: { daysSinceLastLog: daysSince, lastLogDate: latestLog.log_date }
            }];
        }

        return [];
    },

    mortality_rate: (rule, context) => {
        const params = rule.condition_params as { threshold_percent: number; hours: number };
        const results: RuleEvaluationResult[] = [];

        // Check each batch for high mortality
        context.batches.forEach(batch => {
            if (rule.sector && batch.sector !== rule.sector) return;

            // Get logs for this batch in the last N hours
            const cutoffTime = Date.now() - (params.hours || 24) * 60 * 60 * 1000;
            const recentLogs = context.dailyLogs.filter(log =>
                log.batch_id === batch.id &&
                new Date(log.log_date).getTime() > cutoffTime
            );

            // Sum mortality from activities
            let totalMortality = 0;
            recentLogs.forEach(log => {
                const activities = log.activities as Record<string, any>;
                if (activities?.mortality) {
                    totalMortality += Number(activities.mortality) || 0;
                }
            });

            const mortalityPercent = (totalMortality / batch.stock_count) * 100;

            if (mortalityPercent > (params.threshold_percent || 2)) {
                results.push({
                    shouldTrigger: true,
                    batchId: batch.id,
                    metadata: {
                        batchName: batch.name,
                        mortality: totalMortality,
                        stockCount: batch.stock_count,
                        mortalityPercent: mortalityPercent.toFixed(2)
                    }
                });
            }
        });

        return results;
    },

    health_schedule_due: (rule, context) => {
        const params = rule.condition_params as { days_tolerance?: number };
        const daysTolerance = params.days_tolerance || 0;
        const results: RuleEvaluationResult[] = [];

        const today = new Date();
        today.setHours(0, 0, 0, 0); // Reset to start of day for accurate comparison

        context.healthSchedules.forEach(schedule => {
            // Skip completed vaccinations
            if (schedule.completed) return;

            // Skip universal templates (they don't have batch_id or scheduled_date)
            if (schedule.is_universal || !schedule.scheduled_date || !schedule.batch_id) return;

            const scheduleDate = new Date(schedule.scheduled_date);
            scheduleDate.setHours(0, 0, 0, 0);

            // Calculate days difference
            const daysDiff = Math.floor((scheduleDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));

            // Trigger if vaccination is due today, overdue, or within tolerance
            if (daysDiff <= daysTolerance) {
                const batch = context.batches.find(b => b.id === schedule.batch_id);
                // An item that lasts several days is late only after its last day
                const daysLate = -daysDiff - ((schedule.duration_days || 1) - 1);
                const isOverdue = daysLate > 0;
                // Use schedule.sector if available, otherwise fallback to batch.sector
                const taskSector = schedule.sector || batch?.sector;

                results.push({
                    shouldTrigger: true,
                    batchId: schedule.batch_id,
                    metadata: {
                        vaccine: schedule.vaccine_name,
                        scheduledDate: schedule.scheduled_date,
                        batchName: batch?.name || 'Unknown',
                        sector: taskSector, // Use schedule sector or batch sector
                        dayNumber: schedule.day_number,
                        dosage: schedule.dosage,
                        method: schedule.administration_method,
                        isCompulsory: schedule.is_compulsory,
                        isOverdue: isOverdue,
                        daysOverdue: isOverdue ? daysLate : 0
                    }
                });
            }
        });

        return results;
    },

    age_in_weeks: (rule, context) => {
        const params = rule.condition_params as { min_weeks: number; max_weeks: number; message?: string };
        const results: RuleEvaluationResult[] = [];

        context.batches.forEach(batch => {
            if (rule.sector && batch.sector !== rule.sector) return;
            if (batch.status !== 'Active') return;

            const ageInWeeks = getBatchAgeInWeeks(batch);
            if (ageInWeeks === null) return;

            if (ageInWeeks >= params.min_weeks && ageInWeeks <= params.max_weeks) {
                results.push({
                    shouldTrigger: true,
                    batchId: batch.id,
                    metadata: {
                        batchName: batch.name,
                        ageInWeeks,
                        minWeeks: params.min_weeks,
                        maxWeeks: params.max_weeks,
                        message: params.message
                    }
                });
            }
        });

        return results;
    },

    egg_production_drop: (rule, context) => {
        const params = rule.condition_params as { drop_percent: number; days: number };
        const results: RuleEvaluationResult[] = [];

        context.batches.forEach(batch => {
            if (batch.sector !== 'Layer') return;
            if (batch.status !== 'Active') return;

            // Get logs for this batch in the specified period
            const daysToCheck = params.days || 3;
            const cutoffTime = Date.now() - daysToCheck * 24 * 60 * 60 * 1000;

            const recentLogs = context.dailyLogs
                .filter(log => log.batch_id === batch.id && new Date(log.log_date).getTime() > cutoffTime)
                .sort((a, b) => new Date(a.log_date).getTime() - new Date(b.log_date).getTime());

            if (recentLogs.length < 2) return;

            // Check for production drop
            const firstLog = recentLogs[0];
            const lastLog = recentLogs[recentLogs.length - 1];

            const firstActivities = firstLog.activities as Record<string, any>;
            const lastActivities = lastLog.activities as Record<string, any>;

            const firstProduction = Number(firstActivities?.eggsCollected || firstActivities?.eggs_collected || 0);
            const lastProduction = Number(lastActivities?.eggsCollected || lastActivities?.eggs_collected || 0);

            if (firstProduction > 0) {
                const dropPercent = ((firstProduction - lastProduction) / firstProduction) * 100;

                if (dropPercent > (params.drop_percent || 10)) {
                    results.push({
                        shouldTrigger: true,
                        batchId: batch.id,
                        metadata: {
                            batchName: batch.name,
                            dropPercent: dropPercent.toFixed(1),
                            previousProduction: firstProduction,
                            currentProduction: lastProduction
                        }
                    });
                }
            }
        });

        return results;
    },

    weight_below_expected: (rule, context) => {
        const params = rule.condition_params as { weights_by_week: Record<number, number>; tolerance_percent?: number };
        const results: RuleEvaluationResult[] = [];

        context.batches.forEach(batch => {
            if (batch.sector !== 'Broiler') return;
            if (batch.status !== 'Active') return;

            const ageInWeeks = getBatchAgeInWeeks(batch);
            if (ageInWeeks === null) return;

            const expectedWeight = params.weights_by_week?.[ageInWeeks];
            if (!expectedWeight) return;

            // Get latest log with weight data
            const batchLogs = context.dailyLogs
                .filter(log => log.batch_id === batch.id)
                .sort((a, b) => new Date(b.log_date).getTime() - new Date(a.log_date).getTime());

            if (batchLogs.length === 0) return;

            const latestLog = batchLogs[0];
            const activities = latestLog.activities as Record<string, any>;
            const actualWeight = Number(activities?.weightSample?.averageWeightGrams || activities?.avgWeight || activities?.averageWeight || 0);

            if (actualWeight > 0) {
                const tolerance = params.tolerance_percent || 15;
                const minWeight = expectedWeight * (1 - tolerance / 100);

                if (actualWeight < minWeight) {
                    results.push({
                        shouldTrigger: true,
                        batchId: batch.id,
                        metadata: {
                            batchName: batch.name,
                            ageInWeeks,
                            actualWeight,
                            expectedWeight,
                            percentBelow: (((expectedWeight - actualWeight) / expectedWeight) * 100).toFixed(1)
                        }
                    });
                }
            }
        });

        return results;
    },

    task_overdue: (rule, context) => {
        const results: RuleEvaluationResult[] = [];
        const now = new Date();

        context.tasks.forEach(task => {
            if (task.status === 'completed') return;
            if (!task.due_date) return;

            const dueDate = new Date(task.due_date);
            if (dueDate < now) {
                results.push({
                    shouldTrigger: true,
                    metadata: {
                        taskTitle: task.title,
                        dueDate: task.due_date,
                        daysOverdue: Math.floor((now.getTime() - dueDate.getTime()) / (1000 * 60 * 60 * 24))
                    }
                });
            }
        });

        return results;
    },

    batch_missing_start_date: (rule, context) => {
        const results: RuleEvaluationResult[] = [];

        context.batches.forEach(batch => {
            if (batch.status !== 'Active') return;
            if (rule.sector && batch.sector !== rule.sector) return;

            if (!batch.start_date) {
                results.push({
                    shouldTrigger: true,
                    batchId: batch.id,
                    metadata: {
                        batchName: batch.name,
                        sector: batch.sector
                    }
                });
            }
        });

        return results;
    }
};

/** Something a rule says is true right now. */
export interface HeldRule {
    rule: Tables<'action_rules'>;
    batchId?: string;
    subject: string; // what it is about, when a rule can raise several (a feed item, a vaccine, a task)
    metadata: Record<string, any>;
    flag?: Flag; // set for warnings about the day's numbers, shared with WhatsApp
}

const subjectOf = (type: string, m: Record<string, any> = {}): string => (({
    inventory_below_threshold: m.itemName,
    health_schedule_due: [m.vaccine, m.scheduledDate].filter(Boolean).join('|'),
    task_overdue: [m.taskTitle, m.dueDate].filter(Boolean).join('|'),
} as Record<string, string>)[type] ?? '').slice(0, 200);

const isFlagRule = (r: { condition_type: string }) => FLAG_TYPES.includes(r.condition_type);

/** The last day a batch has a record for */
const latestDay = (batchId: string, logs: Tables<'daily_logs'>[]) =>
    logs.reduce((max, l) => l.batch_id === batchId && l.log_date > max ? l.log_date : max, '');

/** Everything that is true now, for all active rules. */
export function evaluateRules(rules: Tables<'action_rules'>[], context: RuleContext, now = Date.now()): HeldRule[] {
    const held: HeldRule[] = [];
    const active = rules.filter(r => r.is_active);

    // Deaths, feed and eggs: the same check as on WhatsApp (services/flags.ts)
    const flagRules = active.filter(isFlagRule);
    for (const b of context.batches) {
        if (b.status !== 'Active') continue;
        const day = latestDay(b.id, context.dailyLogs);
        if (!day || (now - new Date(day).getTime()) / DAY_MS > MAX_LOG_AGE_DAYS) continue;
        for (const flag of checkBatch(flagRules as unknown as Rule[], b, context.dailyLogs.filter(l => l.batch_id === b.id), day)) {
            held.push({ rule: flagRules.find(r => r.id === flag.rule.id)!, batchId: b.id, subject: '', metadata: { ...flag.data, kind: flag.kind }, flag });
        }
    }

    for (const rule of active) {
        if (isFlagRule(rule)) continue;
        if (rule.sector && !context.batches.some(b => b.sector === rule.sector)) continue;
        const evaluator = conditionEvaluators[rule.condition_type as ConditionType];
        if (!evaluator) {
            console.warn(`Unknown condition type: ${rule.condition_type}`);
            continue;
        }
        try {
            for (const r of evaluator(rule, context)) {
                if (r.shouldTrigger) held.push({ rule, batchId: r.batchId, subject: subjectOf(rule.condition_type, r.metadata), metadata: r.metadata || {} });
            }
        } catch (error) {
            console.error(`Error evaluating rule ${rule.rule_key}:`, error);
        }
    }
    return held;
}

// A warning about the day's numbers is closed after this many days, seen or not (WhatsApp does the same)
const WARNING_DAYS = 7;
// After "Seen it", something that is still true is said again after this many days
const SEEN_DAYS: Record<ActionSeverity, number> = { critical: 3, warning: 3, info: 30 };

const keyOf = (ruleId: string, batchId: string | null | undefined, subject: string | null | undefined) => `${ruleId}|${batchId || ''}|${subject || ''}`;
const same = (a: any, b: any) => {
    const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
    keys.delete('source'); // where the warning came from, kept as it is
    return [...keys].every(k => JSON.stringify(a?.[k] ?? null) === JSON.stringify(b?.[k] ?? null));
};

/** What to change in the saved warnings, so the list shows each open thing once and nothing already seen. */
export function planActions(
    rules: Tables<'action_rules'>[], held: HeldRule[], saved: Tables<'triggered_actions'>[], context: RuleContext, now = Date.now()
) {
    const create: HeldRule[] = [], update: { id: string; metadata: Record<string, any> }[] = [], clear: string[] = [];
    const age = (at: string | null) => at ? (now - new Date(at).getTime()) / DAY_MS : Infinity;
    const open = saved.filter(a => a.status === 'active');
    const heldByKey = new Map(held.map(h => [keyOf(h.rule.id, h.batchId, h.subject), h]));

    for (const a of open) {
        const rule = rules.find(r => r.id === a.rule_id);
        const h = heldByKey.get(keyOf(a.rule_id, a.batch_id, a.subject));
        const old = !!rule && isFlagRule(rule) && age(a.triggered_at) > WARNING_DAYS;
        if (h && !old) {
            if (!same(a.metadata, h.metadata)) update.push({ id: a.id, metadata: { ...(a.metadata as any), ...h.metadata } });
        } else if (!rule || !isFlagRule(rule) || old
            // About the latest record, but no longer true: the numbers were corrected, or it became more serious
            || (a.metadata as any)?.date === latestDay(a.batch_id || '', context.dailyLogs)) {
            clear.push(a.id);
        }
    }

    const openKeys = new Set(open.filter(a => !clear.includes(a.id)).map(a => keyOf(a.rule_id, a.batch_id, a.subject)));
    // "Remind me tomorrow": from tomorrow it counts as if it was never said
    const snoozedOver = (a: Tables<'triggered_actions'>) => a.status === 'snoozed' && age(a.snoozed_until) >= 0;
    const past = saved.filter(a => a.status !== 'active' && !snoozedOver(a));
    for (const h of held) {
        const key = keyOf(h.rule.id, h.batchId, h.subject);
        if (openKeys.has(key)) continue;
        const before = past.filter(a => keyOf(a.rule_id, a.batch_id, a.subject) === key);
        if (before.some(a => a.status === 'snoozed')) continue;
        if (h.flag) {
            const about = past.filter(a => a.status !== 'cleared');
            if (isQuiet(h.flag, about as any, rules as unknown as Rule[], now)) continue;
            // Seen, and there is no newer record since
            if (about.some(a => before.includes(a) && (a.metadata as any)?.date === h.metadata.date && same(a.metadata, h.metadata))) continue;
        } else if (before.some(a => a.status !== 'cleared' && age(a.resolved_at) < SEEN_DAYS[h.rule.severity])) continue;
        create.push(h);
    }
    return { create, update, clear };
}

/** Most serious first, newest first within that. */
export const bySeverity = (actions: TriggeredActionWithRule[]) =>
    [...actions].sort((a, b) => rank(b.rule.severity) - rank(a.rule.severity) || b.triggered_at.localeCompare(a.triggered_at));
