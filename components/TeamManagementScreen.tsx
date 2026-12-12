import React, { useCallback, useEffect, useState } from 'react';
import type { Screen } from '../App';
import { ChevronLeftIcon, UserPlusIcon } from './icons';
import { useFarm, type Farm } from '../contexts/FarmContext';
import { useTeam } from '../contexts/TeamContext';
import { inviteShareLink, teamService, type RecordEdit, type TeamInvite, type TeamPerson } from '../services/team';
import { entryText } from '../utils/entries';

interface TeamManagementScreenProps {
    onNavigate: (screen: Screen) => void;
}

const ROLE_LABEL: Record<string, string> = { owner: 'Co-owner', manager: 'Manager', worker: 'Worker' };
const ROLE_HELP: Record<string, string> = {
    worker: 'Records deaths, feed and eggs. Sees only what they recorded today.',
    manager: 'Sees all production. Manages batches, health and stock, and adds workers.',
    owner: 'Same rights as you, including money. Cannot delete the farm, or add or remove a co-owner.',
};
const EDIT_WINDOWS: { value: string; label: string }[] = [
    { value: '', label: 'Until the end of the same day' },
    { value: '30', label: 'For 30 minutes' },
    { value: '60', label: 'For 1 hour' },
    { value: '120', label: 'For 2 hours' },
    { value: '360', label: 'For 6 hours' },
    { value: '0', label: 'Never (only managers correct)' },
];
const inputCls = 'mt-1 w-full p-3 border border-border rounded-lg bg-background text-text-primary';
const messageOf = (err: any) => err?.message || 'Something went wrong. Please try again.';

const TeamManagementScreen: React.FC<TeamManagementScreenProps> = ({ onNavigate }) => {
    const { farms, refreshData } = useFarm();
    const { refreshTeam } = useTeam();
    const [farmId, setFarmId] = useState(String(farms[0]?.id ?? ''));
    const farm = farms.find(f => String(f.id) === farmId) || farms[0];

    const [people, setPeople] = useState<TeamPerson[]>([]);
    const [invites, setInvites] = useState<TeamInvite[]>([]);
    const [edits, setEdits] = useState<RecordEdit[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [adding, setAdding] = useState(false);
    const [changing, setChanging] = useState<TeamPerson | null>(null);

    const load = useCallback(async () => {
        if (!farm) { setLoading(false); return; }
        try {
            const id = String(farm.id);
            const [p, i, e] = await Promise.all([teamService.people(id), teamService.invites(id), teamService.edits(id, 30)]);
            setPeople(p); setInvites(i); setEdits(e); setError('');
        } catch (err) {
            console.error('Team load failed', err);
            setError('Could not load the team. Please check your internet and try again.');
        } finally {
            setLoading(false);
        }
    }, [farm?.id]);
    useEffect(() => { setLoading(true); load(); }, [load]);

    const run = async (work: () => Promise<unknown>) => {
        setError('');
        try { await work(); await load(); refreshTeam(); } catch (err) { setError(messageOf(err)); }
    };

    const isOwner = farm?.role === 'owner';
    const isMain = !!farm?.isMainOwner;
    const nameOf = (id: string | null) => people.find(p => p.user_id === id)?.name || 'Unknown';
    const canChange = (p: TeamPerson) => !!p.member_id && !p.is_main && (isMain || (isOwner ? p.role !== 'owner' : p.role === 'worker'));

    return (
        <div className="bg-background min-h-screen">
            <header className="bg-card p-4 pt-6 shadow-md sticky top-0 z-10">
                <div className="flex items-center gap-3">
                    <button onClick={() => onNavigate('settings')} className="p-2 -ml-2 text-text-secondary hover:text-primary" aria-label="Go back to settings">
                        <ChevronLeftIcon className="w-6 h-6" />
                    </button>
                    <div>
                        <h1 className="text-xl font-bold text-text-primary">Team</h1>
                        <p className="text-xs text-text-secondary">Each person uses their own WhatsApp.</p>
                    </div>
                </div>
                {farms.length > 1 && (
                    <select value={farmId} onChange={e => setFarmId(e.target.value)} className="mt-3 w-full p-3 rounded-lg bg-muted font-semibold text-primary" aria-label="Farm">
                        {farms.map(f => <option key={f.id} value={String(f.id)}>{f.name}{f.location ? ` (${f.location})` : ''}</option>)}
                    </select>
                )}
            </header>

            <div className="p-4 space-y-6 max-w-2xl mx-auto">
                {error && <p role="alert" className="p-3 rounded-xl text-sm bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300">{error}</p>}
                {!farm ? <p className="text-center text-text-secondary">Add a farm first.</p> : (
                    <>
                        <button onClick={() => setAdding(true)} className="w-full bg-primary text-white font-bold py-3 px-4 rounded-xl text-lg flex items-center justify-center gap-2 hover:bg-primary-600">
                            <UserPlusIcon className="w-5 h-5" /> Add a person
                        </button>

                        <section className="space-y-3">
                            <h2 className="text-sm font-semibold text-text-secondary">On the team at {farm.name}</h2>
                            {loading && <p className="text-sm text-text-secondary">Loading…</p>}
                            {people.filter(p => p.role).map(p => (
                                <div key={p.user_id} className="bg-card rounded-2xl shadow-sm p-4 flex items-center justify-between gap-3">
                                    <div className="min-w-0">
                                        <p className="font-bold text-text-primary truncate">{p.name}</p>
                                        <p className="text-sm text-text-secondary">
                                            {[p.is_main ? 'Owner (CEO)' : ROLE_LABEL[p.role!], p.role === 'manager' && (p.can_see_money ? 'sees money' : 'no money'), p.role === 'worker' && p.can_log_health && 'records medicine'].filter(Boolean).join(' · ')}
                                        </p>
                                        {p.phone && <p className="text-xs text-text-secondary">{p.phone}</p>}
                                    </div>
                                    {canChange(p) && <button onClick={() => setChanging(p)} className="text-sm font-semibold text-primary p-2">Change</button>}
                                </div>
                            ))}
                        </section>

                        {invites.length > 0 && (
                            <section className="space-y-3">
                                <h2 className="text-sm font-semibold text-text-secondary">Invited, not joined yet</h2>
                                {invites.map(i => (
                                    <div key={i.id} className="bg-card rounded-2xl shadow-sm p-4">
                                        <p className="font-bold text-text-primary">{i.name}</p>
                                        <p className="text-sm text-text-secondary">{ROLE_LABEL[i.role]} · +{i.wa_id} · until {new Date(i.expires_at).toLocaleDateString('en-NG')}</p>
                                        <div className="flex gap-4 mt-2">
                                            <a href={inviteShareLink(i.wa_id, i.name, farm.name, i.role, i.code)} target="_blank" rel="noopener noreferrer" className="text-sm font-semibold text-primary py-2">Send invite on WhatsApp</a>
                                            {(isMain || (isOwner && i.role !== 'owner') || i.role === 'worker') && <button onClick={() => run(() => teamService.cancelInvite(i.id))} className="text-sm font-semibold text-danger py-2">Cancel invite</button>}
                                        </div>
                                    </div>
                                ))}
                            </section>
                        )}

                        <section className="bg-card rounded-2xl shadow-sm p-4">
                            <label className="font-bold text-text-primary">Workers can correct their own entries
                                <select
                                    value={farm.workerEditMinutes == null ? '' : String(farm.workerEditMinutes)}
                                    onChange={e => { const v = e.target.value; run(async () => { await teamService.setEditWindow(String(farm.id), v === '' ? null : Number(v)); await refreshData(); }); }}
                                    className={inputCls + ' font-normal'}
                                >
                                    {EDIT_WINDOWS.map(w => <option key={w.value} value={w.value}>{w.label}</option>)}
                                </select>
                            </label>
                            <p className="text-xs text-text-secondary mt-2">Entries count at once. After this time only a manager or the owner can correct them.</p>
                        </section>

                        <section className="space-y-3">
                            <h2 className="text-sm font-semibold text-text-secondary">Corrections</h2>
                            {!loading && edits.length === 0 && <p className="text-sm text-text-secondary">No entry has been changed.</p>}
                            {edits.map(e => <EditRow key={e.id} edit={e} nameOf={nameOf} />)}
                        </section>
                    </>
                )}
            </div>

            {adding && farm && <AddPersonModal farm={farm} onClose={() => { setAdding(false); load(); }} />}
            {changing && farm && (
                <ChangePersonModal
                    person={changing} isOwner={isOwner} isMain={isMain} farmName={farm.name} onClose={() => setChanging(null)}
                    onSave={(role, money, health) => { setChanging(null); run(() => teamService.updateMember(changing.member_id!, role, money, health)); }}
                    onRemove={() => { setChanging(null); run(() => teamService.removeMember(changing.member_id!)); }}
                />
            )}
        </div>
    );
};

const describe = (type: RecordEdit['record_type'], r: any) => type === 'daily_log'
    ? entryText(r?.activities) + (r?.notes ? ` ("${r.notes}")` : '')
    : [r?.medication, r?.dosage, r?.notes].filter(Boolean).join(', ') || 'health note';

/** Before and after of one change, for the manager and owner. */
export const EditRow: React.FC<{ edit: RecordEdit; nameOf: (id: string | null) => string }> = ({ edit, nameOf }) => (
    <div className="bg-card rounded-xl shadow-sm p-4 text-sm">
        <p className="text-text-secondary">
            <b className="text-text-primary">{nameOf(edit.changed_by)}</b> {edit.action === 'delete' ? 'deleted' : 'changed'}{' '}
            {edit.logged_by && edit.logged_by !== edit.changed_by ? `${nameOf(edit.logged_by)}'s entry` : 'their own entry'} of {edit.record_date}
            {' · '}{new Date(edit.created_at).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' })}
        </p>
        <p className="mt-1 text-text-primary"><span className="text-text-secondary">Before:</span> {describe(edit.record_type, edit.before)}</p>
        <p className="text-text-primary"><span className="text-text-secondary">After:</span> {edit.action === 'delete' ? 'deleted' : <b>{describe(edit.record_type, edit.after)}</b>}</p>
    </div>
);

const Switch: React.FC<{ label: string; help: string; checked: boolean; onChange: (v: boolean) => void }> = ({ label, help, checked, onChange }) => (
    <label className="flex items-start gap-3 p-3 bg-muted rounded-xl cursor-pointer">
        <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} className="mt-1 h-5 w-5" />
        <span><span className="block font-semibold text-text-primary">{label}</span><span className="block text-xs text-text-secondary">{help}</span></span>
    </label>
);

const RoleFields: React.FC<{
    isOwner: boolean; isMain: boolean; role: string; setRole: (r: string) => void;
    money: boolean; setMoney: (v: boolean) => void; health: boolean; setHealth: (v: boolean) => void;
}> = ({ isOwner, isMain, role, setRole, money, setMoney, health, setHealth }) => (
    <>
        {isOwner && (
            <div className={`grid ${isMain ? 'grid-cols-3' : 'grid-cols-2'} gap-2`} role="group" aria-label="Role">
                {['worker', 'manager', ...(isMain ? ['owner'] : [])].map(r => (
                    <button key={r} type="button" aria-pressed={role === r} onClick={() => setRole(r)} className={`py-3 rounded-xl font-bold border-2 ${role === r ? 'border-primary text-primary bg-primary/10' : 'border-border text-text-secondary'}`}>{ROLE_LABEL[r]}</button>
                ))}
            </div>
        )}
        <p className="text-sm text-text-secondary">{ROLE_HELP[role]}</p>
        {role === 'worker' && <Switch label="Can record medicine" help="Vaccines and medicine on the health plan" checked={health} onChange={setHealth} />}
        {role === 'manager' && isOwner && <Switch label="Can see money" help="Sales, expenses, purchase costs and profit" checked={money} onChange={setMoney} />}
    </>
);

const Modal: React.FC<{ title: string; onClose: () => void; children: React.ReactNode }> = ({ title, onClose, children }) => (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={onClose}>
        <div role="dialog" aria-label={title} className="bg-popover rounded-2xl shadow-lg p-6 w-full max-w-sm max-h-[90vh] overflow-y-auto space-y-4" onClick={e => e.stopPropagation()}>
            <h3 className="text-lg font-bold text-text-primary">{title}</h3>
            {children}
        </div>
    </div>
);

const AddPersonModal: React.FC<{ farm: Farm; onClose: () => void }> = ({ farm, onClose }) => {
    const [name, setName] = useState('');
    const [phone, setPhone] = useState('');
    const [role, setRole] = useState('worker');
    const [money, setMoney] = useState(false);
    const [health, setHealth] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [made, setMade] = useState<{ code: string; wa_id: string } | null>(null);

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        try { setMade(await teamService.invite(String(farm.id), { name, phone, role, money, health })); }
        catch (err) { setError(messageOf(err)); }
        finally { setBusy(false); }
    };

    if (made) return (
        <Modal title={`Now send ${name.split(' ')[0]} the invite`} onClose={onClose}>
            <p className="text-sm text-text-secondary">
                WhatsApp opens on your phone with a message to +{made.wa_id}. Press send. {name.split(' ')[0]} taps the link in it, sends the message that is already typed, and joins.
            </p>
            <a href={inviteShareLink(made.wa_id, name, farm.name, role, made.code)} target="_blank" rel="noopener noreferrer" className="block w-full text-center bg-primary text-white font-semibold py-3 rounded-xl">Open WhatsApp</a>
            <p className="text-xs text-text-secondary">The invite works once, only from that number, for 7 days.</p>
            <button onClick={onClose} className="block w-full text-center text-text-secondary font-semibold py-2">Done</button>
        </Modal>
    );

    return (
        <Modal title={`Add a person to ${farm.name}`} onClose={onClose}>
            <form onSubmit={submit} className="space-y-4">
                <label className="block text-sm font-semibold text-text-secondary">Name
                    <input value={name} onChange={e => setName(e.target.value)} maxLength={60} required className={inputCls} placeholder="e.g. Musa Bello" />
                </label>
                <label className="block text-sm font-semibold text-text-secondary">WhatsApp number
                    <input type="tel" value={phone} onChange={e => setPhone(e.target.value)} required className={inputCls} placeholder="e.g. 0803 123 4567" />
                </label>
                <RoleFields isOwner={farm.role === 'owner'} isMain={!!farm.isMainOwner} {...{ role, setRole, money, setMoney, health, setHealth }} />
                {error && <p role="alert" className="text-sm text-danger">{error}</p>}
                <div className="flex gap-3">
                    <button type="button" onClick={onClose} className="flex-1 py-3 rounded-xl bg-muted text-text-primary font-semibold">Cancel</button>
                    <button type="submit" disabled={busy} className="flex-1 py-3 rounded-xl bg-primary text-white font-semibold disabled:opacity-60">{busy ? 'Saving…' : 'Make invite'}</button>
                </div>
            </form>
        </Modal>
    );
};

const ChangePersonModal: React.FC<{
    person: TeamPerson; isOwner: boolean; isMain: boolean; farmName: string; onClose: () => void;
    onSave: (role: string, money: boolean, health: boolean) => void; onRemove: () => void;
}> = ({ person, isOwner, isMain, farmName, onClose, onSave, onRemove }) => {
    const [role, setRole] = useState<string>(person.role || 'worker');
    const [money, setMoney] = useState(person.can_see_money);
    const [health, setHealth] = useState(person.can_log_health);
    const [confirming, setConfirming] = useState(false);

    if (confirming) return (
        <Modal title={`Remove ${person.name}?`} onClose={onClose}>
            <p className="text-sm text-text-secondary">They lose access to {farmName} at once, on WhatsApp and in the app. What they recorded stays.</p>
            <div className="flex gap-3">
                <button onClick={() => setConfirming(false)} className="flex-1 py-3 rounded-xl bg-muted text-text-primary font-semibold">Keep</button>
                <button onClick={onRemove} className="flex-1 py-3 rounded-xl bg-danger text-white font-semibold">Remove</button>
            </div>
        </Modal>
    );
    return (
        <Modal title={person.name} onClose={onClose}>
            <RoleFields {...{ isOwner, isMain, role, setRole, money, setMoney, health, setHealth }} />
            <div className="flex gap-3">
                <button onClick={onClose} className="flex-1 py-3 rounded-xl bg-muted text-text-primary font-semibold">Cancel</button>
                <button onClick={() => onSave(role, money, health)} className="flex-1 py-3 rounded-xl bg-primary text-white font-semibold">Save</button>
            </div>
            <button onClick={() => setConfirming(true)} className="block w-full text-center text-danger font-semibold py-2">Remove from the team</button>
        </Modal>
    );
};

export default TeamManagementScreen;
