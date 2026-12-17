// @ts-nocheck
// Database service layer for Supabase CRUD operations
// Using @ts-nocheck due to complex Supabase generics/type inference issues
// Return types are still properly typed for consumers of this service

import { supabase } from '../lib/supabase';
import type { Tables, Insertable, Updatable } from '../types/database';

// ============================================
// FARMS
// ============================================

export const farmsService = {
    async list() {
        const { data, error } = await supabase
            .from('farms')
            .select('*')
            .order('created_at', { ascending: false });

        if (error) throw error;
        return (data || []) as Tables<'farms'>[];
    },

    async getById(id: string) {
        const { data, error } = await supabase
            .from('farms')
            .select('*')
            .eq('id', id)
            .single();

        if (error) throw error;
        return data as Tables<'farms'>;
    },

    async create(farm: Insertable<'farms'>) {
        const { data, error } = await supabase
            .from('farms')
            .insert(farm as any)
            .select()
            .single();

        if (error) throw error;
        return data as Tables<'farms'>;
    },

    async update(id: string, farm: Updatable<'farms'>) {
        const { data, error } = await supabase
            .from('farms')
            .update(farm as any)
            .eq('id', id)
            .select()
            .single();

        if (error) throw error;
        return data as Tables<'farms'>;
    },

    async delete(id: string) {
        const { error } = await supabase
            .from('farms')
            .delete()
            .eq('id', id);

        if (error) throw error;
    },
};

// ============================================
// BATCHES
// ============================================

export const batchesService = {
    async list(farmId?: string) {
        let query = supabase
            .from('batches')
            .select('*, batch_finances(sale_revenue, total_costs)') // empty for people who may not see money
            .order('created_at', { ascending: false });

        if (farmId) {
            query = query.eq('farm_id', farmId);
        }

        const { data, error } = await query;
        if (error) throw error;
        return (data || []) as Tables<'batches'>[];
    },

    async create(batch: Insertable<'batches'>) {
        const { data, error } = await supabase
            .from('batches')
            .insert(batch as any)
            .select()
            .single();

        if (error) throw error;
        return data as Tables<'batches'>;
    },

    async update(id: string, batch: Updatable<'batches'>) {
        const { data, error } = await supabase
            .from('batches')
            .update(batch as any)
            .eq('id', id)
            .select()
            .single();

        if (error) throw error;
        return data as Tables<'batches'>;
    },

    async delete(id: string) {
        const { error } = await supabase
            .from('batches')
            .delete()
            .eq('id', id);

        if (error) throw error;
    },
};

// ============================================
// TASKS
// ============================================

export const tasksService = {
    async list(farmId?: string) {
        let query = supabase
            .from('tasks')
            .select('id, title, status, assignee_id, due_date, recurring, notes, farm_id, created_at, created_by, completed_by, completed_at')
            .order('created_at', { ascending: false });

        if (farmId) {
            query = query.eq('farm_id', farmId);
        }

        const { data, error } = await query;
        if (error) throw error;
        return (data || []) as Tables<'tasks'>[];
    },

    /** Tick or untick, also for workers. The database checks the right and makes the next round of a repeating task. */
    async setDone(id: string, done: boolean) {
        const { error } = await (supabase as any).rpc('finish_task', { p_task: id, p_done: done });
        if (error) throw error;
    },

    async create(task: Insertable<'tasks'>) {
        const { data, error } = await supabase
            .from('tasks')
            .insert(task as any)
            .select()
            .single();

        if (error) throw error;
        return data as Tables<'tasks'>;
    },

    async update(id: string, task: Updatable<'tasks'>) {
        const { data, error } = await supabase
            .from('tasks')
            .update(task as any)
            .eq('id', id)
            .select()
            .single();

        if (error) throw error;
        return data as Tables<'tasks'>;
    },

    async delete(id: string) {
        const { error } = await supabase
            .from('tasks')
            .delete()
            .eq('id', id);

        if (error) throw error;
    },
};

// ============================================
// SALES
// ============================================

export const salesService = {
    async list(farmId?: string) {
        let query = supabase
            .from('sales')
            .select('*')
            .order('sale_date', { ascending: false });

        if (farmId) {
            query = query.eq('farm_id', farmId);
        }

        const { data, error } = await query;
        if (error) throw error;
        return (data || []) as Tables<'sales'>[];
    },

    async create(sale: Insertable<'sales'>) {
        const { data, error } = await supabase
            .from('sales')
            .insert(sale as any)
            .select()
            .single();

        if (error) throw error;
        return data as Tables<'sales'>;
    },

    async update(id: string, sale: Updatable<'sales'>) {
        const { data, error } = await supabase
            .from('sales')
            .update(sale as any)
            .eq('id', id)
            .select()
            .single();

        if (error) throw error;
        return data as Tables<'sales'>;
    },

    async delete(id: string) {
        const { error } = await supabase
            .from('sales')
            .delete()
            .eq('id', id);

        if (error) throw error;
    },
};

// ============================================
// INVENTORY ITEMS
// ============================================

export const inventoryService = {
    /** Add to or take from stock as it is now, not as this screen last saw it (WhatsApp may have changed it). Returns what is left. */
    async adjust(id: string, delta: number): Promise<number> {
        const { data, error } = await (supabase as any).rpc('adjust_stock', { p_item: id, p_delta: delta });
        if (error) throw error;
        if (data === null) throw new Error('You cannot change this stock item');
        return Number(data);
    },

    async list(farmId?: string) {
        let query = supabase
            .from('inventory_items')
            .select('*')
            .order('created_at', { ascending: false });

        if (farmId) {
            query = query.eq('farm_id', farmId);
        }

        const { data, error } = await query;
        if (error) throw error;
        return (data || []) as Tables<'inventory_items'>[];
    },

    async create(item: Insertable<'inventory_items'>) {
        const { data, error } = await supabase
            .from('inventory_items')
            .insert(item as any)
            .select()
            .single();

        if (error) throw error;
        return data as Tables<'inventory_items'>;
    },

    async update(id: string, item: Updatable<'inventory_items'>) {
        const { data, error } = await supabase
            .from('inventory_items')
            .update(item as any)
            .eq('id', id)
            .select()
            .single();

        if (error) throw error;
        return data as Tables<'inventory_items'>;
    },

    async delete(id: string) {
        const { error } = await supabase
            .from('inventory_items')
            .delete()
            .eq('id', id);

        if (error) throw error;
    },
};

// ============================================
// TRANSACTIONS (for inventory)
// ============================================

export const transactionsService = {
    async list(itemId: string) {
        const { data, error } = await supabase
            .from('transactions')
            .select('*')
            .eq('item_id', itemId)
            .order('transaction_date', { ascending: false });

        if (error) throw error;
        return (data || []) as Tables<'transactions'>[];
    },

    async create(transaction: Insertable<'transactions'>) {
        const { data, error } = await supabase
            .from('transactions')
            .insert(transaction as any)
            .select()
            .single();

        if (error) throw error;
        return data as Tables<'transactions'>;
    },
};

// ============================================
// SUPPLIERS
// ============================================

export const suppliersService = {
    async list(farmId?: string) {
        let query = supabase
            .from('suppliers')
            .select('*')
            .order('name', { ascending: true });

        if (farmId) {
            query = query.eq('farm_id', farmId);
        }

        const { data, error } = await query;
        if (error) throw error;
        return (data || []) as Tables<'suppliers'>[];
    },

    async create(supplier: Insertable<'suppliers'>) {
        const { data, error } = await supabase
            .from('suppliers')
            .insert(supplier as any)
            .select()
            .single();

        if (error) throw error;
        return data as Tables<'suppliers'>;
    },

    async update(id: string, supplier: Updatable<'suppliers'>) {
        const { data, error } = await supabase
            .from('suppliers')
            .update(supplier as any)
            .eq('id', id)
            .select()
            .single();

        if (error) throw error;
        return data as Tables<'suppliers'>;
    },

    async delete(id: string) {
        const { error } = await supabase
            .from('suppliers')
            .delete()
            .eq('id', id);

        if (error) throw error;
    },
};

// ============================================
// DAILY LOGS
// ============================================

export const dailyLogsService = {
    /**
     * Move the stock for what is new in an entry: eggs in, feed out. Safe to call again: nothing is counted twice.
     * When the farm has several feeds, returns them, to ask which one it was.
     */
    async moveStock(id: string, feedItemId?: string): Promise<{ id: string; name: string; kg: number }[]> {
        const { data, error } = await (supabase as any).rpc('stock_from_log', { p_log: id, p_item: feedItemId ?? null });
        if (error) throw error;
        return data || [];
    },

    async list(farmId?: string, batchId?: string) {
        let query = supabase
            .from('daily_logs')
            .select('*')
            .order('log_date', { ascending: false });

        if (farmId) {
            query = query.eq('farm_id', farmId);
        }
        if (batchId) {
            query = query.eq('batch_id', batchId);
        }

        const { data, error } = await query;
        if (error) throw error;
        return (data || []) as Tables<'daily_logs'>[];
    },

    async create(log: Insertable<'daily_logs'>) {
        const { data, error } = await supabase
            .from('daily_logs')
            .insert(log as any)
            .select()
            .single();

        if (error) throw error;
        return data as Tables<'daily_logs'>;
    },

    async update(id: string, log: Updatable<'daily_logs'>) {
        const { data, error } = await supabase
            .from('daily_logs')
            .update(log as any)
            .eq('id', id)
            .select()
            .single();

        if (error) throw error;
        return data as Tables<'daily_logs'>;
    },

    async delete(id: string) {
        const { error } = await supabase
            .from('daily_logs')
            .delete()
            .eq('id', id);

        if (error) throw error;
    },
};

// ============================================
// HEALTH LOGS (symptoms / treatment notes)
// ============================================

const HEALTH_PHOTO_BUCKET = 'health-photos';

export const healthLogsService = {
    async list(farmId: string, batchId?: string) {
        let query = supabase
            .from('health_logs')
            .select('*')
            .eq('farm_id', farmId)
            .order('log_date', { ascending: false });
        if (batchId) query = query.eq('batch_id', batchId);
        const { data, error } = await query;
        if (error) throw error;
        return (data || []) as Tables<'health_logs'>[];
    },

    async create(log: Insertable<'health_logs'>) {
        const { data, error } = await supabase
            .from('health_logs')
            .insert(log as any)
            .select()
            .single();
        if (error) throw error;
        return data as Tables<'health_logs'>;
    },

    // Photos are stored privately under "<farmId>/<random>.jpg"
    async uploadPhoto(farmId: string, photo: Blob) {
        const path = `${farmId}/${crypto.randomUUID()}.jpg`;
        const { error } = await supabase.storage
            .from(HEALTH_PHOTO_BUCKET)
            .upload(path, photo, { contentType: 'image/jpeg', upsert: false });
        if (error) throw error;
        return path;
    },

    async photoUrl(path: string, expiresInSeconds = 3600) {
        const { data, error } = await supabase.storage
            .from(HEALTH_PHOTO_BUCKET)
            .createSignedUrl(path, expiresInSeconds);
        if (error) throw error;
        return data.signedUrl as string;
    },
};

// ============================================
// HEALTH SCHEDULES
// ============================================

export const healthSchedulesService = {
    // Get all universal templates (available to all users)
    async listUniversal(sector?: string) {
        let query = supabase
            .from('health_schedules')
            .select('*')
            .eq('is_universal', true)
            .order('day_number', { ascending: true });

        if (sector) {
            query = query.eq('sector', sector);
        }

        const { data, error } = await query;
        if (error) throw error;
        return (data || []) as Tables<'health_schedules'>[];
    },

    // Get schedules for a specific batch
    async listForBatch(batchId: string) {
        const { data, error } = await supabase
            .from('health_schedules')
            .select('*')
            .eq('batch_id', batchId)
            .eq('is_universal', false)
            .order('scheduled_date', { ascending: true });

        if (error) throw error;
        return (data || []) as Tables<'health_schedules'>[];
    },

    // Legacy list method for backwards compatibility
    async list(batchId: string) {
        return this.listForBatch(batchId);
    },

    async create(schedule: Insertable<'health_schedules'>) {
        const { data, error } = await supabase
            .from('health_schedules')
            .insert(schedule as any)
            .select()
            .single();

        if (error) throw error;
        return data as Tables<'health_schedules'>;
    },

    async update(id: string, schedule: Updatable<'health_schedules'>) {
        const { data, error } = await supabase
            .from('health_schedules')
            .update(schedule as any)
            .eq('id', id)
            .select()
            .single();

        if (error) throw error;
        return data as Tables<'health_schedules'>;
    },

    async delete(id: string) {
        const { error } = await supabase
            .from('health_schedules')
            .delete()
            .eq('id', id);

        if (error) throw error;
    },

    async toggleComplete(id: string, completed: boolean) {
        return this.update(id, { completed: !completed });
    },

    async markComplete(id: string) {
        return this.update(id, { completed: true });
    },

    // Mark a task as incomplete
    async markIncomplete(id: string) {
        return this.update(id, {
            completed: false
        });
    },

    // Calculate batch age in days
    async getBatchAge(batchId: string): Promise<number | null> {
        const { data: batch, error } = await supabase
            .from('batches')
            .select('start_date')
            .eq('id', batchId)
            .single();

        if (error || !batch || !batch.start_date) return null;

        const startDate = new Date(batch.start_date);
        const today = new Date();
        const diffTime = today.getTime() - startDate.getTime();
        const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24));

        return diffDays + 1; // +1 because day 1 starts on start_date
    },
};

// ============================================
// MEDICINE PLAN OF A FARM (migration 034)
// ============================================

export interface PlanItem {
    id: string;
    vaccine_name: string;
    day_number: number;
    duration_days: number;
    repeat_days: number | null;
    sector: 'Layer' | 'Broiler' | 'Fish' | null; // null = all birds
    is_compulsory: boolean;
    notes: string | null;
}

export const farmPlanService = {
    /** The farm's own plan, or the ready-made one while it has none. */
    async get(farmId: string): Promise<{ own: boolean; items: PlanItem[] }> {
        const { data, error } = await (supabase as any).from('farm_plan_items').select('*').eq('farm_id', farmId).order('day_number', { ascending: true });
        if (error) throw error;
        if (data?.length) return { own: true, items: data as PlanItem[] };
        const items: PlanItem[] = [];
        for (const r of await healthSchedulesService.listUniversal()) {
            const same = items.find(x => x.vaccine_name === r.vaccine_name && x.day_number === r.day_number);
            if (same) same.sector = null;
            else items.push({ ...r, day_number: r.day_number || 1, repeat_days: r.repeat_days ?? null });
        }
        return { own: false, items };
    },

    /** The same item in the farm's own copy of the plan, which is made at the first change. */
    async own(farmId: string, item?: PlanItem): Promise<PlanItem | undefined> {
        const { data, error } = await (supabase as any).rpc('start_farm_plan', { p_farm: farmId });
        if (error) throw error;
        if (!data) throw new Error('Only a manager or owner can change the plan');
        return item && (await this.get(farmId)).items.find(x => x.id === item.id || (x.vaccine_name === item.vaccine_name && x.day_number === item.day_number));
    },

    async save(farmId: string, values: Record<string, unknown>, item?: PlanItem) {
        const row = await this.own(farmId, item);
        if (item && !row) throw new Error('This item is no longer in the plan');
        const table = (supabase as any).from('farm_plan_items');
        const { error } = await (row ? table.update(values).eq('id', row.id) : table.insert({ ...values, farm_id: farmId }));
        if (error) throw error;
    },

    async remove(farmId: string, item: PlanItem) {
        const row = await this.own(farmId, item);
        if (!row) return;
        const { error } = await (supabase as any).from('farm_plan_items').delete().eq('id', row.id);
        if (error) throw error;
    },

    /** Back to the ready-made plan */
    async reset(farmId: string) {
        const { error } = await (supabase as any).from('farm_plan_items').delete().eq('farm_id', farmId);
        if (error) throw error;
    },

    /** Put the plan on a batch, from the birds' age. Returns how many items were added. */
    async apply(batchId: string): Promise<number> {
        const { data, error } = await (supabase as any).rpc('apply_plan', { p_batch: batchId });
        if (error) throw error;
        if (data === null) throw new Error('Only a manager or owner can do this');
        return data as number;
    },
};

// ============================================
// ACTION RULES (Today's Actions)
// ============================================

export const actionRulesService = {
    async list() {
        const { data, error } = await supabase
            .from('action_rules')
            .select('*')
            .eq('is_active', true)
            .order('created_at', { ascending: false });

        if (error) throw error;
        return (data || []) as Tables<'action_rules'>[];
    },

    async getById(id: string) {
        const { data, error } = await supabase
            .from('action_rules')
            .select('*')
            .eq('id', id)
            .single();

        if (error) throw error;
        return data as Tables<'action_rules'>;
    },

    async create(rule: Insertable<'action_rules'>) {
        const { data, error } = await supabase
            .from('action_rules')
            .insert(rule as any)
            .select()
            .single();

        if (error) throw error;
        return data as Tables<'action_rules'>;
    },

    async update(id: string, rule: Updatable<'action_rules'>) {
        const { data, error } = await supabase
            .from('action_rules')
            .update(rule as any)
            .eq('id', id)
            .select()
            .single();

        if (error) throw error;
        return data as Tables<'action_rules'>;
    }
};

// ============================================
// TRIGGERED ACTIONS
// ============================================

export const triggeredActionsService = {
    async getActiveForFarm(farmId: string) {
        const { data, error } = await supabase
            .from('triggered_actions')
            .select(`
                *,
                rule:action_rules (
                    rule_key,
                    title,
                    description,
                    action_text,
                    sector,
                    severity
                )
            `)
            .eq('farm_id', farmId)
            .eq('status', 'active')
            .order('triggered_at', { ascending: false });

        if (error) throw error;
        return data;
    },

    /** Open warnings, and those of the last weeks: something already seen is not said again at once. */
    async getRecentForFarm(farmId: string) {
        const since = new Date(Date.now() - 35 * 864e5).toISOString();
        const { data, error } = await supabase
            .from('triggered_actions')
            .select('*')
            .eq('farm_id', farmId)
            .or(`status.eq.active,triggered_at.gte.${since},resolved_at.gte.${since}`)
            .order('triggered_at', { ascending: false })
            .limit(1000);

        if (error) throw error;
        return data as Tables<'triggered_actions'>[];
    },

    /** Warnings that someone closed or put off in the last week, with who did it. */
    async getSeen(farmIds: string[]) {
        const { data, error } = await supabase
            .from('triggered_actions')
            .select('*, rule:action_rules(rule_key, title, description, action_text, sector, severity)')
            .in('farm_id', farmIds)
            .in('status', ['resolved', 'snoozed'])
            .gte('seen_at', new Date(Date.now() - 7 * 864e5).toISOString())
            .order('seen_at', { ascending: false })
            .limit(20);

        if (error) throw error;
        return data;
    },

    async updateMetadata(id: string, metadata: Record<string, any>) {
        const { error } = await supabase.from('triggered_actions').update({ metadata } as any).eq('id', id);
        if (error) throw error;
    },

    /** Close warnings that are no longer true, or are old. */
    async clear(ids: string[]) {
        const { error } = await supabase.from('triggered_actions')
            .update({ status: 'cleared', resolved_at: new Date().toISOString() } as any).in('id', ids).eq('status', 'active');
        if (error) throw error;
    },

    async create(action: Insertable<'triggered_actions'>) {
        const { data, error } = await supabase
            .from('triggered_actions')
            .insert(action as any)
            .select()
            .single();

        if (error) throw error;
        return data as Tables<'triggered_actions'>;
    },

    async updateStatus(id: string, status: string, resolvedAt?: string, snoozedUntil?: string) {
        const update: any = { status };
        if (resolvedAt) update.resolved_at = resolvedAt;
        if (snoozedUntil) update.snoozed_until = snoozedUntil;

        const { data, error } = await supabase
            .from('triggered_actions')
            .update(update)
            .eq('id', id)
            .select()
            .single();

        if (error) throw error;
        return data as Tables<'triggered_actions'>;
    },

    async snooze(id: string, snoozeDurationHours: number) {
        const snoozeUntil = new Date(Date.now() + snoozeDurationHours * 60 * 60 * 1000).toISOString();
        return this.updateStatus(id, 'snoozed', undefined, snoozeUntil);
    },

    async resolve(id: string) {
        return this.updateStatus(id, 'resolved', new Date().toISOString());
    }
};
