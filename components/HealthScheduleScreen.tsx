import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Screen } from '../App';
import { ChevronLeftIcon, ChevronDownIcon, ChevronUpIcon, PlusIcon } from './icons';
import type { Batch } from './BatchManagementScreen';
import { healthSchedulesService, farmPlanService, type PlanItem } from '../services/database';
import { useFarm } from '../contexts/FarmContext';
import type { Tables } from '../types/database';
import { lagosToday } from '../utils/entries';
import { addDays, ageText, dateText, dayText, daysBetween, scheduleStatus } from '../utils/schedule';

interface HealthScheduleScreenProps {
    onNavigate: (screen: Screen) => void;
}

type Task = Tables<'health_schedules'>;
type Editing =
    | { kind: 'task'; batch: Batch; task?: Task }
    | { kind: 'plan'; item?: PlanItem }
    | { kind: 'age'; batch: Batch };

const inputCls = 'mt-1 w-full p-3 border border-border rounded-lg bg-background text-text-primary';
const labelCls = 'block text-sm font-semibold text-text-secondary';
const VET_NOTE = 'This is a general guide. Ask a vet which medicine to use and how much, above all for antibiotics.';

const BADGE = {
    completed: ['Given', 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300'],
    today: ['Now', 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'],
    overdue: ['Late', 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300'],
    upcoming: ['', ''],
} as const;

/** Add or change one medicine or vaccine: on a batch (with a date) or in the farm's plan (with the birds' day). */
const ItemForm: React.FC<{ editing: Exclude<Editing, { kind: 'age' }>; onClose: () => void; onSave: (v: Record<string, unknown>) => Promise<void> }> = ({ editing, onClose, onSave }) => {
    const task = editing.kind === 'task' ? editing.task : undefined;
    const item = editing.kind === 'plan' ? editing.item : undefined;
    const old = task ?? item;
    const [name, setName] = useState(old?.vaccine_name ?? '');
    const [date, setDate] = useState(task?.scheduled_date ?? (editing.kind === 'task' ? lagosToday() : ''));
    const [day, setDay] = useState(String(item?.day_number ?? ''));
    const [days, setDays] = useState(String(old?.duration_days ?? 1));
    const [weeks, setWeeks] = useState(old?.repeat_days ? String(old.repeat_days / 7) : '');
    const [sector, setSector] = useState(item?.sector ?? '');
    const [notes, setNotes] = useState(old?.notes ?? '');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');

    const save = async (e: React.FormEvent) => {
        e.preventDefault();
        const n = Number(days), repeat = weeks === '' ? null : Math.round(Number(weeks) * 7), d = Number(day);
        if (!name.trim()) { setError('Please enter a name.'); return; }
        if (!(Number.isInteger(n) && n >= 1 && n <= 60)) { setError('It can last from 1 to 60 days.'); return; }
        if (repeat !== null && !(repeat >= 1 && repeat <= 730)) { setError('It can repeat every 1 to 104 weeks.'); return; }
        if (editing.kind === 'plan' && !(Number.isInteger(d) && d >= 1 && d <= 1000)) { setError('Please enter the birds\' day, from 1 to 1000.'); return; }
        if (editing.kind === 'task' && !date) { setError('Please choose a date.'); return; }
        setSaving(true);
        setError('');
        try {
            await onSave({
                vaccine_name: name.trim(), duration_days: n, repeat_days: repeat, notes: notes.trim() || null,
                ...(editing.kind === 'plan' ? { day_number: d, sector: sector || null }
                    : { scheduled_date: date, day_number: editing.batch.startDate ? daysBetween(editing.batch.startDate, date) + 1 : null }),
            });
        } catch (err) {
            console.error('Saving the schedule failed', err);
            setError('Could not save. Please check your internet and try again.');
            setSaving(false);
        }
    };

    return (
        <form onSubmit={save} className="space-y-4">
            <h3 className="text-lg font-bold text-text-primary">{old ? 'Change' : 'Add'} medicine or vaccine</h3>
            <label className={labelCls}>Name
                <input value={name} onChange={e => setName(e.target.value)} maxLength={200} placeholder="e.g. Lasota vaccine" className={inputCls} />
            </label>
            <div className="grid grid-cols-2 gap-3">
                {editing.kind === 'plan' ? (
                    <label className={labelCls}>Birds' day
                        <input type="number" inputMode="numeric" min="1" value={day} onChange={e => setDay(e.target.value)} placeholder="e.g. 15" className={inputCls} />
                    </label>
                ) : (
                    <label className={labelCls}>Date
                        <input type="date" value={date} onChange={e => setDate(e.target.value)} className={inputCls} />
                    </label>
                )}
                <label className={labelCls}>How many days
                    <input type="number" inputMode="numeric" min="1" max="60" value={days} onChange={e => setDays(e.target.value)} className={inputCls} />
                </label>
            </div>
            <label className={labelCls}>Repeat every (weeks)
                <input type="number" inputMode="decimal" min="0" step="any" value={weeks} onChange={e => setWeeks(e.target.value)} placeholder="Leave empty if it is only once" className={inputCls} />
            </label>
            {editing.kind === 'plan' && (
                <label className={labelCls}>For
                    <select value={sector} onChange={e => setSector(e.target.value as typeof sector)} className={inputCls}>
                        <option value="">All birds</option>
                        <option value="Layer">Layers only</option>
                        <option value="Broiler">Broilers only</option>
                    </select>
                </label>
            )}
            <label className={labelCls}>Notes
                <input value={notes} onChange={e => setNotes(e.target.value)} placeholder="e.g. what your vet said" className={inputCls} />
            </label>
            {error && <p className="text-sm text-danger">{error}</p>}
            <div className="flex gap-3">
                <button type="button" onClick={onClose} className="flex-1 py-3 rounded-xl bg-muted text-text-primary font-semibold">Cancel</button>
                <button type="submit" disabled={saving} className="flex-1 py-3 rounded-xl bg-primary text-white font-semibold disabled:opacity-60">{saving ? 'Saving…' : 'Save'}</button>
            </div>
        </form>
    );
};

/** The dates of a plan come from the birds' age, so it can be checked and corrected here. */
const AgeForm: React.FC<{ batch: Batch; onClose: () => void; onSave: (startDate: string, age: string) => Promise<void> }> = ({ batch, onClose, onSave }) => {
    const now = batch.startDate ? Math.max(daysBetween(batch.startDate, lagosToday()), 0) : null;
    const [weeks, setWeeks] = useState(now === null ? '' : String(Math.floor(now / 7)));
    const [days, setDays] = useState(now === null ? '' : String(now % 7));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const save = async (e: React.FormEvent) => {
        e.preventDefault();
        const total = Number(weeks || 0) * 7 + Number(days || 0);
        if ((weeks === '' && days === '') || !(Number.isInteger(total) && total >= 0 && total <= 1500)) { setError('Please enter the age in whole weeks and days.'); return; }
        setSaving(true);
        try {
            await onSave(addDays(lagosToday(), -total), total === 0 ? 'Day old' : `${Math.round(total / 7 * 10) / 10} weeks`);
        } catch (err) {
            console.error('Saving the age failed', err);
            setError('Could not save. Please check your internet and try again.');
            setSaving(false);
        }
    };
    return (
        <form onSubmit={save} className="space-y-4">
            <h3 className="text-lg font-bold text-text-primary">How old are the birds in {batch.name} today?</h3>
            <div className="grid grid-cols-2 gap-3">
                <label className={labelCls}>Weeks
                    <input type="number" inputMode="numeric" min="0" value={weeks} onChange={e => setWeeks(e.target.value)} className={inputCls} />
                </label>
                <label className={labelCls}>Days
                    <input type="number" inputMode="numeric" min="0" value={days} onChange={e => setDays(e.target.value)} className={inputCls} />
                </label>
            </div>
            <p className="text-xs text-text-secondary">Dates already planned for this batch do not move.</p>
            {error && <p className="text-sm text-danger">{error}</p>}
            <div className="flex gap-3">
                <button type="button" onClick={onClose} className="flex-1 py-3 rounded-xl bg-muted text-text-primary font-semibold">Cancel</button>
                <button type="submit" disabled={saving} className="flex-1 py-3 rounded-xl bg-primary text-white font-semibold disabled:opacity-60">{saving ? 'Saving…' : 'Save'}</button>
            </div>
        </form>
    );
};

/** Medicine and vaccines: what each batch must get, and the farm's plan for new batches. The same data as SCHEDULE and PLAN on WhatsApp. */
const HealthScheduleScreen: React.FC<HealthScheduleScreenProps> = ({ onNavigate }) => {
    const { farms, batches, updateBatch } = useFarm();
    const [chosenFarm, setChosenFarm] = useState('');
    const farmId = farms.some(f => String(f.id) === chosenFarm) ? chosenFarm : String(farms[0]?.id ?? '');
    const [tab, setTab] = useState<'batches' | 'plan'>('batches');
    const [tasks, setTasks] = useState<Record<string, Task[]>>({});
    const [plan, setPlan] = useState<{ own: boolean; items: PlanItem[] }>({ own: false, items: [] });
    const [open, setOpen] = useState<Record<string, boolean>>({});
    const [editing, setEditing] = useState<Editing | null>(null);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');

    const active = batches.filter(b => String(b.farmId) === farmId && b.status === 'Active');
    const batchIds = active.map(b => String(b.id)).join();

    const load = useCallback(async () => {
        if (!farmId) { setLoading(false); return; }
        try {
            const ids = batchIds ? batchIds.split(',') : [];
            const [lists, p] = await Promise.all([Promise.all(ids.map(id => healthSchedulesService.listForBatch(id))), farmPlanService.get(farmId)]);
            setTasks(Object.fromEntries(ids.map((id, i) => [id, lists[i]])));
            setPlan(p);
        } catch (err) {
            console.error('Loading schedules failed', err);
            setMessage('Could not load. Please check your internet and try again.');
        } finally {
            setLoading(false);
        }
    }, [farmId, batchIds]);
    useEffect(() => { load(); }, [load]);

    const run = async (work: () => Promise<unknown>) => {
        setBusy(true);
        setMessage('');
        try {
            await work();
        } catch (err) {
            console.error('Schedule change failed', err);
            setMessage('Could not save. Please check your internet and try again.');
        } finally {
            await load();
            setBusy(false);
        }
    };

    const usePlan = (b: Batch) => run(async () => {
        const added = await farmPlanService.apply(String(b.id));
        setOpen(prev => ({ ...prev, [String(b.id)]: true }));
        setMessage(added ? `${added} added to ${b.name}. Days that are already over were left out.`
            : `The plan has nothing more to add for ${b.name} at this age. Use "Add" for your own, and ask your vet what birds of this age need.`);
    });

    const saveItem = async (v: Record<string, unknown>) => {
        if (editing?.kind === 'task') {
            if (editing.task) await healthSchedulesService.update(editing.task.id, v as any);
            else await healthSchedulesService.create({ ...v, batch_id: String(editing.batch.id), sector: editing.batch.sector, is_universal: false, completed: false } as any);
            setOpen(prev => ({ ...prev, [String(editing.batch.id)]: true }));
        } else if (editing?.kind === 'plan') await farmPlanService.save(farmId, v, editing.item);
        setEditing(null);
        setMessage('');
        await load();
    };
    const saveAge = async (startDate: string, age: string) => {
        if (editing?.kind !== 'age') return;
        await updateBatch({ ...editing.batch, startDate, age });
        setEditing(null);
    };

    const tabCls = (on: boolean) => `flex-1 py-2.5 rounded-lg text-sm font-semibold ${on ? 'bg-primary text-white' : 'text-text-secondary'}`;
    const linkCls = 'text-sm font-semibold text-primary py-1 disabled:opacity-60';
    const smallBtn = 'flex items-center gap-1 rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-60';

    return (
        <div className="bg-background min-h-screen pb-24">
            <header className="bg-card p-4 pt-6 shadow-md sticky top-0 z-10 flex items-center justify-between">
                <button onClick={() => onNavigate('settings')} className="p-2 -ml-2 text-text-secondary hover:text-primary" aria-label="Go back">
                    <ChevronLeftIcon className="w-6 h-6" />
                </button>
                <h1 className="text-xl font-bold text-text-primary">Health Schedules</h1>
                <div className="w-6" />
            </header>

            <div className="p-4 space-y-4 max-w-2xl mx-auto">
                {farms.length > 1 && (
                    <select aria-label="Farm" value={farmId} onChange={e => { setChosenFarm(e.target.value); setLoading(true); setMessage(''); }} className="w-full p-3 border border-border rounded-lg bg-card text-text-primary font-semibold">
                        {farms.map(f => <option key={f.id} value={String(f.id)}>{f.name}</option>)}
                    </select>
                )}
                <div className="flex bg-muted rounded-xl p-1" role="tablist">
                    <button role="tab" aria-selected={tab === 'batches'} onClick={() => setTab('batches')} className={tabCls(tab === 'batches')}>My batches</button>
                    <button role="tab" aria-selected={tab === 'plan'} onClick={() => setTab('plan')} className={tabCls(tab === 'plan')}>My plan</button>
                </div>
                {message && <p role="status" className="text-sm text-text-primary bg-card border border-border rounded-lg p-3">{message}</p>}

                {loading ? <p className="text-center text-text-secondary py-10">Loading…</p> : tab === 'batches' ? (
                    active.length === 0 ? <p className="text-center text-text-secondary py-10">No active batch on this farm yet.</p> : active.map(b => {
                        const list = tasks[String(b.id)] ?? [];
                        const left = list.filter(s => !s.completed);
                        const late = list.filter(s => scheduleStatus(s) === 'overdue').length, now = list.filter(s => scheduleStatus(s) === 'today').length;
                        const isOpen = open[String(b.id)] ?? active.length === 1;
                        return (
                            <section key={b.id} className="bg-card rounded-xl border border-border shadow-sm">
                                <button onClick={() => setOpen(prev => ({ ...prev, [String(b.id)]: !isOpen }))} aria-expanded={isOpen} className="w-full p-4 flex items-center justify-between gap-3 text-left">
                                    <div>
                                        <p className="font-bold text-text-primary">{b.name}</p>
                                        <p className="text-xs text-text-secondary">{b.sector} · {b.startDate ? ageText(b.startDate) : 'age not known'} · {left.length ? `${left.length} to come` : 'nothing planned'}</p>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        {late > 0 && <span className={`text-xs px-2 py-0.5 rounded-full font-semibold whitespace-nowrap ${BADGE.overdue[1]}`}>{late} late</span>}
                                        {now > 0 && <span className={`text-xs px-2 py-0.5 rounded-full font-semibold whitespace-nowrap ${BADGE.today[1]}`}>{now} now</span>}
                                        {isOpen ? <ChevronUpIcon className="w-5 h-5 text-text-secondary" /> : <ChevronDownIcon className="w-5 h-5 text-text-secondary" />}
                                    </div>
                                </button>
                                {isOpen && (
                                    <div className="border-t border-border p-4 space-y-3">
                                        <div className="flex flex-wrap items-center gap-2">
                                            {b.startDate && <button disabled={busy} onClick={() => usePlan(b)} className={`${smallBtn} bg-primary text-white`}>Use {plan.own ? 'my plan' : 'the ready-made plan'}</button>}
                                            <button onClick={() => setEditing({ kind: 'task', batch: b })} className={`${smallBtn} bg-muted text-text-primary`}><PlusIcon className="w-4 h-4" />Add</button>
                                            <button onClick={() => setEditing({ kind: 'age', batch: b })} className={linkCls}>{b.startDate ? 'Correct the age' : 'Set the birds\' age first'}</button>
                                        </div>
                                        {list.map(s => {
                                            const [badge, color] = BADGE[scheduleStatus(s)];
                                            return (
                                                <div key={s.id} className="border-t border-border pt-3 flex items-start justify-between gap-3">
                                                    <div className="min-w-0">
                                                        <p className={`text-sm font-semibold ${s.completed ? 'text-text-secondary' : 'text-text-primary'}`}>
                                                            {s.vaccine_name}{badge && <span className={`ml-2 text-xs px-2 py-0.5 rounded-full ${color}`}>{badge}</span>}
                                                        </p>
                                                        <p className="text-xs text-text-secondary">{s.scheduled_date ? dateText(s.scheduled_date, s.duration_days, s.repeat_days) : 'No date'}{s.is_compulsory ? ' · compulsory' : ''}</p>
                                                        {(s.dosage || s.notes) && <p className="text-xs text-text-secondary mt-1">{[s.dosage, s.notes].filter(Boolean).join(' · ')}</p>}
                                                        {!s.completed && (
                                                            <div className="flex gap-4">
                                                                <button onClick={() => setEditing({ kind: 'task', batch: b, task: s })} className={linkCls}>Change</button>
                                                                <button disabled={busy} onClick={() => run(() => healthSchedulesService.delete(s.id))} className="text-sm font-semibold text-danger py-1 disabled:opacity-60">Remove</button>
                                                            </div>
                                                        )}
                                                    </div>
                                                    <button disabled={busy} onClick={() => run(() => healthSchedulesService.update(s.id, { completed: !s.completed }))}
                                                        className={`shrink-0 rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-60 ${s.completed ? 'bg-muted text-text-secondary' : 'bg-primary text-white'}`}>{s.completed ? 'Undo' : 'Mark given'}</button>
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                            </section>
                        );
                    })
                ) : (
                    <section className="bg-card rounded-xl border border-border shadow-sm p-4 space-y-3">
                        <div>
                            <h2 className="font-bold text-text-primary">{plan.own ? 'Your own plan' : 'Ready-made plan'}</h2>
                            <p className="text-sm text-text-secondary">
                                {plan.own ? 'Used when you set up a batch. ' : 'Start from this one: your first change makes it your own plan. '}
                                Schedules already on your batches do not change.
                            </p>
                        </div>
                        <button onClick={() => setEditing({ kind: 'plan' })} className={`${smallBtn} bg-primary text-white`}><PlusIcon className="w-4 h-4" />Add</button>
                        {plan.items.map(i => (
                            <div key={i.id} className="border-t border-border pt-3 flex items-start justify-between gap-3">
                                <div className="min-w-0">
                                    <p className="text-sm font-semibold text-text-primary">{i.vaccine_name}</p>
                                    <p className="text-xs text-text-secondary">{dayText(i.day_number, i.duration_days, i.repeat_days)}{i.sector ? ` · ${i.sector.toLowerCase()}s only` : ''}{i.is_compulsory ? ' · compulsory' : ''}</p>
                                    {i.notes && <p className="text-xs text-text-secondary mt-1">{i.notes}</p>}
                                </div>
                                <div className="flex gap-4 shrink-0">
                                    <button onClick={() => setEditing({ kind: 'plan', item: i })} className={linkCls}>Change</button>
                                    <button disabled={busy} onClick={() => run(() => farmPlanService.remove(farmId, i))} className="text-sm font-semibold text-danger py-1 disabled:opacity-60">Remove</button>
                                </div>
                            </div>
                        ))}
                        {plan.own && (
                            <button disabled={busy} onClick={() => { if (window.confirm('This removes your own plan and goes back to the ready-made one. Schedules already on your batches stay as they are. Continue?')) run(() => farmPlanService.reset(farmId)); }}
                                className={linkCls}>Back to the ready-made plan</button>
                        )}
                    </section>
                )}
                <p className="text-xs text-text-secondary">{VET_NOTE}</p>
            </div>

            {editing && createPortal(
                <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={() => setEditing(null)}>
                    <div role="dialog" aria-modal="true" className="bg-popover rounded-2xl shadow-lg p-6 w-full max-w-sm max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
                        {editing.kind === 'age' ? <AgeForm batch={editing.batch} onClose={() => setEditing(null)} onSave={saveAge} />
                            : <ItemForm editing={editing} onClose={() => setEditing(null)} onSave={saveItem} />}
                    </div>
                </div>, document.body)}
        </div>
    );
};

export default HealthScheduleScreen;
