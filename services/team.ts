// Team roles: who is on a farm, invites, and the history of corrections.
// The database decides what each person may do (migration 029); these calls only ask it.
import { supabase } from '../lib/supabase';

export const BOT_NUMBER = '2347071452510';

export type FarmRole = 'owner' | 'manager' | 'worker';

export interface FarmAccess {
    id: string;
    name: string;
    location: string | null;
    role: FarmRole;
    is_main: boolean; // the main owner; an 'owner' without this is a co-owner
    can_see_money: boolean;
    can_log_health: boolean;
    worker_edit_minutes: number | null;
}

export interface TeamPerson {
    member_id: string | null;
    user_id: string;
    name: string;
    role: FarmRole | null; // null = left the team, but has entries on the farm
    is_main: boolean;
    can_see_money: boolean;
    can_log_health: boolean;
    phone: string | null;
}

export interface TeamInvite {
    id: string;
    name: string;
    wa_id: string;
    role: FarmRole; // 'owner' = invited as co-owner
    code: string;
    expires_at: string;
}

export interface RecordEdit {
    id: string;
    farm_id: string;
    batch_id: string | null;
    record_type: 'daily_log' | 'health_log';
    record_id: string;
    record_date: string | null;
    logged_by: string | null;
    changed_by: string | null;
    action: 'edit' | 'delete';
    before: any;
    after: any;
    created_at: string;
}

// These tables and functions are newer than the generated types
const db = supabase as any;

async function call<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
    const { data, error } = await db.rpc(fn, args);
    if (error) throw error;
    return data as T;
}

export const teamService = {
    myFarms: () => call<FarmAccess[]>('my_farms'),
    people: (farmId: string) => call<TeamPerson[]>('farm_team', { p_farm: farmId }),
    invite: (farmId: string, p: { name: string; phone: string; role: string; money: boolean; health: boolean }) =>
        call<{ code: string; wa_id: string }>('create_team_invite', {
            p_farm: farmId, p_name: p.name, p_phone: p.phone, p_role: p.role, p_money: p.money, p_health: p.health,
        }),
    cancelInvite: (id: string) => call<void>('cancel_team_invite', { p_invite: id }),
    updateMember: (id: string, role: string, money: boolean, health: boolean) =>
        call<void>('update_team_member', { p_member: id, p_role: role, p_money: money, p_health: health }),
    removeMember: (id: string) => call<void>('remove_team_member', { p_member: id }),
    setEditWindow: (farmId: string, minutes: number | null) =>
        call<void>('set_worker_edit_window', { p_farm: farmId, p_minutes: minutes }),

    async invites(farmId: string): Promise<TeamInvite[]> {
        const { data, error } = await db.from('team_invites').select('id, name, wa_id, role, code, expires_at')
            .eq('farm_id', farmId).is('accepted_at', null).gt('expires_at', new Date().toISOString())
            .order('created_at', { ascending: false });
        if (error) throw error;
        return data || [];
    },

    async edits(farmId: string, limit = 100): Promise<RecordEdit[]> {
        const { data, error } = await db.from('record_edits').select('*')
            .eq('farm_id', farmId).order('created_at', { ascending: false }).limit(limit);
        if (error) throw error;
        return data || [];
    },
};

/** The message the new person sends to Bonchie Agro, already typed for them. */
const joinLink = (code: string) => `https://wa.me/${BOT_NUMBER}?text=${encodeURIComponent(`Hi Bonchie Agro, JOIN ${code}`)}`;

/** Opens WhatsApp on the inviter's own phone, with the invite ready to send to the new person. */
export const inviteShareLink = (waId: string, name: string, farm: string, role: string, code: string) =>
    `https://wa.me/${waId}?text=${encodeURIComponent(
        `Hello ${name.split(' ')[0]}, please join ${farm} on Bonchie Agro as a ${role === 'owner' ? 'co-owner' : role}.\n\n` +
        `1. Tap this link\n2. Press send on the message that is already typed\n3. Tap "Yes, join"\n\n${joinLink(code)}\n\n` +
        'It works only from this WhatsApp number, for 7 days.'
    )}`;
