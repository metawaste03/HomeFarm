// ActionsContext - Manages Today's Actions state and rule evaluation
import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { useFarm } from './FarmContext';
import { useAuth } from './AuthContext';
import { actionRulesService, triggeredActionsService, batchesService, dailyLogsService, inventoryService, tasksService, healthSchedulesService, farmsService } from '../services/database';
import { bySeverity, evaluateRules, planActions, type RuleContext, type TriggeredActionWithRule } from '../services/ruleEngine';
import type { Tables, Sector } from '../types/database';

interface ActionsContextType {
    actions: TriggeredActionWithRule[];
    loading: boolean;
    error: Error | null;
    refreshActions: () => Promise<void>;
    snoozeAction: (actionId: string, hours: number) => Promise<void>;
    resolveAction: (actionId: string) => Promise<void>;
    getActionsBySector: (sector: Sector | null) => TriggeredActionWithRule[];
    getTodaysTopAction: () => TriggeredActionWithRule | null;
}

const ActionsContext = createContext<ActionsContextType | undefined>(undefined);

/** Update the saved warnings of one farm, and return the open ones. */
async function checkFarm(farm: Tables<'farms'>, rules: Tables<'action_rules'>[]): Promise<TriggeredActionWithRule[]> {
    const [saved, batches, dailyLogs, inventory, tasks] = await Promise.all([
        triggeredActionsService.getRecentForFarm(farm.id),
        batchesService.list(farm.id),
        dailyLogsService.list(farm.id),
        inventoryService.list(farm.id),
        tasksService.list(farm.id),
    ]);
    const healthSchedules = (await Promise.all(batches.map(b => healthSchedulesService.list(b.id)))).flat();
    const context: RuleContext = { farm, batches, dailyLogs, inventory, tasks, healthSchedules };

    const plan = planActions(rules, evaluateRules(rules, context), saved, context);
    if (plan.clear.length) await triggeredActionsService.clear(plan.clear);
    await Promise.all(plan.update.map(u => triggeredActionsService.updateMetadata(u.id, u.metadata)));
    for (const n of plan.create) {
        try {
            await triggeredActionsService.create({
                farm_id: farm.id, rule_id: n.rule.id, batch_id: n.batchId || null, subject: n.subject, metadata: n.metadata,
            });
        } catch (err: any) {
            // 23505: someone else (or WhatsApp) saved the same warning a moment ago
            if (err?.code !== '23505') console.error('Could not save a warning:', err);
        }
    }
    return await triggeredActionsService.getActiveForFarm(farm.id) as unknown as TriggeredActionWithRule[];
}

export function ActionsProvider({ children }: { children: React.ReactNode }) {
    const { farms } = useFarm();
    const { user } = useAuth();

    const [actions, setActions] = useState<TriggeredActionWithRule[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<Error | null>(null);

    // Check every farm the person runs, and update the saved warnings
    const refreshActions = useCallback(async () => {
        if (!user || farms.length === 0) {
            setActions([]);
            setLoading(false);
            return;
        }
        try {
            setLoading(true);
            setError(null);
            const [rules, dbFarms] = await Promise.all([actionRulesService.list(), farmsService.list()]);
            const ids = new Set(farms.map(f => String(f.id)));
            const perFarm = await Promise.all(dbFarms.filter(f => ids.has(f.id)).map(f => checkFarm(f, rules)));
            setActions(bySeverity(perFarm.flat()));
        } catch (err) {
            console.error('ActionsContext: Error refreshing actions:', err);
            setError(err instanceof Error ? err : new Error('Failed to refresh actions'));
        } finally {
            setLoading(false);
        }
    }, [farms, user]);

    // The farm list changes several times while the app loads: wait until it settles
    useEffect(() => {
        const timer = setTimeout(refreshActions, 300);
        return () => clearTimeout(timer);
    }, [refreshActions]);

    // Snooze an action
    const snoozeAction = useCallback(async (actionId: string, hours: number) => {
        try {
            await triggeredActionsService.snooze(actionId, hours);
            setActions(prev => prev.filter(a => a.id !== actionId));
        } catch (err) {
            console.error('Error snoozing action:', err);
            throw err;
        }
    }, []);

    // Resolve an action
    const resolveAction = useCallback(async (actionId: string) => {
        try {
            await triggeredActionsService.resolve(actionId);
            setActions(prev => prev.filter(a => a.id !== actionId));
        } catch (err) {
            console.error('Error resolving action:', err);
            throw err;
        }
    }, []);

    // Get actions filtered by sector
    const getActionsBySector = useCallback((sector: Sector | null) => {
        if (!sector) return actions; // "All" tab shows everything

        // Individual sector tabs show:
        // 1. Actions where the rule's sector matches
        // 2. Actions where the rule has no sector BUT the batch (from metadata) is of this sector
        return actions.filter(a => {
            // Direct sector match on the rule
            if (a.rule.sector === sector) {
                return true;
            }

            // For rules with no sector (like health_schedule_due), 
            // check if the batch/metadata belongs to this sector
            if (a.rule.sector === null) {
                const metadataSector = (a.metadata as any)?.sector;
                if (metadataSector === sector) {
                    return true;
                }
            }

            return false;
        });
    }, [actions]);

    // Get top priority action for today's card
    const getTodaysTopAction = useCallback(() => {
        if (actions.length === 0) return null;

        // Sorted: most serious first
        return actions[0];
    }, [actions]);

    const value: ActionsContextType = {
        actions,
        loading,
        error,
        refreshActions,
        snoozeAction,
        resolveAction,
        getActionsBySector,
        getTodaysTopAction
    };

    return (
        <ActionsContext.Provider value={value}>
            {children}
        </ActionsContext.Provider>
    );
}

export function useActions() {
    const context = useContext(ActionsContext);
    if (context === undefined) {
        throw new Error('useActions must be used within an ActionsProvider');
    }
    return context;
}
