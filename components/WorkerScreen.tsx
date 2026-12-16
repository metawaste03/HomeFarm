import React, { useCallback, useEffect, useState } from 'react';
import { batchesService, dailyLogsService, healthLogsService, healthSchedulesService, tasksService } from '../services/database';
import { BOT_NUMBER, type FarmAccess } from '../services/team';
import { useAuth } from '../contexts/AuthContext';
import type { Tables } from '../types/database';
import { dueText, entryText, inEditWindow, lagosToday } from '../utils/entries';
import { dateText } from '../utils/schedule';
import EditEntryModal, { FeedQuestion } from './EditEntryModal';

interface WorkerScreenProps {
    farms: FarmAccess[];
    onLogout: () => void;
    /** Set when the person also runs a farm of their own */
    onBack?: () => void;
}

const BAG_KG = 25;
const CRATE_EGGS = 30;
const inputCls = 'mt-1 w-full p-3 border border-border rounded-lg bg-background text-text-primary';
const labelCls = 'block text-sm font-semibold text-text-secondary';
const lagosDay = (iso: string) => new Date(new Date(iso).getTime() + 3600e3).toISOString().slice(0, 10);
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit' });

/** Everything a farm worker can do in the app: see and tick off own tasks, log today, correct own entries, and medicine if switched on. */
const WorkerScreen: React.FC<WorkerScreenProps> = ({ farms, onLogout, onBack }) => {
    const { user } = useAuth();
    const [farmId, setFarmId] = useState(farms[0].id);
    const farm = farms.find(f => f.id === farmId) || farms[0];

    const [batches, setBatches] = useState<Tables<'batches'>[]>([]);
    const [logs, setLogs] = useState<Tables<'daily_logs'>[]>([]);
    const [tasks, setTasks] = useState<Tables<'tasks'>[]>([]);
    const [due, setDue] = useState<Tables<'health_schedules'>[]>([]);
    const [medsToday, setMedsToday] = useState<Tables<'health_logs'>[]>([]);
    const [loading, setLoading] = useState(true);
    const [editing, setEditing] = useState<Tables<'daily_logs'> | null>(null);
    const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
    const [saving, setSaving] = useState(false);

    const [batchId, setBatchId] = useState('');
    const [deaths, setDeaths] = useState('');
    const [bags, setBags] = useState('');
    const [crates, setCrates] = useState('');
    const [looseEggs, setLooseEggs] = useState('');
    const [medicine, setMedicine] = useState('');
    const [feedFor, setFeedFor] = useState<{ log: string; feeds: { id: string; name: string; kg: number }[] } | null>(null);

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const active = (await batchesService.list(farm.id)).filter(b => b.status === 'Active');
            setBatches(active);
            setBatchId(prev => active.some(b => b.id === prev) ? prev : active.length === 1 ? active[0].id : '');
            setLogs((await dailyLogsService.list(farm.id)).filter(l => l.created_by === user?.id));
            // Open tasks (the next round of a repeating one waits until its day), and what was ticked today
            const today = lagosToday();
            setTasks((await tasksService.list(farm.id))
                .filter(t => t.assignee_id === user?.id && (t.status === 'completed'
                    ? t.completed_at && lagosDay(t.completed_at) === today
                    : !t.due_date || t.due_date <= today || t.recurring === 'No'))
                .sort((a, b) => a.status === b.status ? (a.due_date || '').localeCompare(b.due_date || '') : a.status === 'pending' ? -1 : 1));
            if (farm.can_log_health) {
                const plans = await Promise.all(active.map(b => healthSchedulesService.listForBatch(b.id)));
                setDue(plans.flat().filter(s => !s.completed && s.scheduled_date && s.scheduled_date <= lagosToday()));
                setMedsToday(await healthLogsService.list(farm.id));
            } else {
                setDue([]);
                setMedsToday([]);
            }
        } catch (err) {
            console.error('Worker screen load failed', err);
            setMessage({ ok: false, text: 'Could not load. Please check your internet and try again.' });
        } finally {
            setLoading(false);
        }
    }, [farm.id, farm.can_log_health, user?.id]);
    useEffect(() => { load(); }, [load]);

    const batch = batches.find(b => b.id === batchId);
    const batchName = (id: string | null) => batches.find(b => b.id === id)?.name || '';
    const run = async (work: () => Promise<unknown>, done: string) => {
        setSaving(true);
        setMessage(null);
        try {
            await work();
            setMessage({ ok: true, text: done });
            await load();
        } catch (err) {
            console.error('Save failed', err);
            setMessage({ ok: false, text: 'Could not save. Please check your internet and try again.' });
        } finally {
            setSaving(false);
        }
    };

    const saveLog = (e: React.FormEvent) => {
        e.preventDefault();
        if (!batch || !user) { setMessage({ ok: false, text: 'Please choose the batch.' }); return; }
        const layer = batch.sector === 'Layer';
        const values = [deaths, bags, ...(layer ? [crates, looseEggs] : [])];
        if (values.every(v => v === '')) { setMessage({ ok: false, text: 'Please enter at least one number.' }); return; }
        if (values.some(v => v !== '' && !(Number(v) >= 0))) { setMessage({ ok: false, text: 'Please enter numbers of 0 or more.' }); return; }
        const activities: Record<string, any> = { sector: batch.sector };
        if (deaths !== '') activities.mortality = Math.round(Number(deaths));
        if (bags !== '') activities.feed = { kg: Number(bags) * BAG_KG };
        if (layer && (crates !== '' || looseEggs !== '')) activities.eggCollection = { total: Math.round(Number(crates || 0) * CRATE_EGGS + Number(looseEggs || 0)) };
        run(async () => {
            const entry = await dailyLogsService.create({ farm_id: farm.id, batch_id: batch.id, log_date: lagosToday(), activities, created_by: user.id });
            setDeaths(''); setBags(''); setCrates(''); setLooseEggs('');
            // The entry is saved by now, so a failure here must not look like a failed entry
            try {
                const feeds = await dailyLogsService.moveStock(entry.id);
                if (feeds.length) setFeedFor({ log: entry.id, feeds });
            } catch (err) { console.error('Moving stock failed', err); }
        }, `Saved to ${batch.name}: ${entryText(activities)}`);
    };

    const saveMedicine = (e: React.FormEvent) => {
        e.preventDefault();
        if (!medicine.trim()) return;
        run(async () => {
            await healthLogsService.create({ farm_id: farm.id, batch_id: batchId || null, log_date: lagosToday(), medication: medicine.trim() } as any);
            setMedicine('');
        }, 'Saved to the health records');
    };

    return (
        <div className="bg-background min-h-screen antialiased font-sans text-text-primary">
            <header className="bg-card p-4 pt-6 shadow-sm">
                <div className="max-w-md mx-auto flex items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                        {farms.length > 1 ? (
                            <select value={farm.id} onChange={e => { setFarmId(e.target.value); setMessage(null); }} className="text-xl font-bold bg-card text-text-primary w-full" aria-label="Farm">
                                {farms.map(f => <option key={f.id} value={f.id}>{f.name}{f.location ? ` (${f.location})` : ''}</option>)}
                            </select>
                        ) : <h1 className="text-xl font-bold truncate">{farm.name}</h1>}
                        <p className="text-sm text-text-secondary">You are a worker here</p>
                    </div>
                    {onBack && <button onClick={onBack} className="text-sm font-semibold text-primary whitespace-nowrap">My own farm</button>}
                </div>
            </header>

            <main className="max-w-md mx-auto p-4 space-y-4">
                {message && (
                    <p role="status" className={`p-3 rounded-xl text-sm font-medium ${message.ok ? 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300' : 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300'}`}>{message.text}</p>
                )}

                {tasks.length > 0 && (
                    <section className="bg-card rounded-2xl shadow-sm border border-border p-4">
                        <h2 className="font-bold text-lg mb-1">Your tasks</h2>
                        <ul className="divide-y divide-border">
                            {tasks.map(t => {
                                const done = t.status === 'completed';
                                return (
                                    <li key={t.id} className="py-3 flex items-center justify-between gap-3">
                                        <div className="min-w-0">
                                            <p className={`font-medium break-words ${done ? 'line-through text-text-secondary' : ''}`}>{t.title}</p>
                                            {t.notes && !done && <p className="text-sm text-text-secondary break-words">{t.notes}</p>}
                                            <p className={`text-xs ${!done && t.due_date && t.due_date < lagosToday() ? 'text-danger font-semibold' : 'text-text-secondary'}`}>{done ? 'Done today' : dueText(t.due_date || '')}</p>
                                        </div>
                                        {!done
                                            ? <button disabled={saving} onClick={() => run(() => tasksService.setDone(t.id, true), `Done: ${t.title}`)} className="text-sm font-semibold text-white bg-primary rounded-lg px-3 py-2 disabled:opacity-60">Done</button>
                                            : t.completed_by === user?.id && <button disabled={saving} onClick={() => run(() => tasksService.setDone(t.id, false), `Still open: ${t.title}`)} className="text-sm font-semibold text-primary p-2 disabled:opacity-60">Undo</button>}
                                    </li>
                                );
                            })}
                        </ul>
                    </section>
                )}

                <form onSubmit={saveLog} className="bg-card rounded-2xl shadow-sm border border-border p-4 space-y-4">
                    <h2 className="font-bold text-lg">Today's numbers</h2>
                    {!loading && batches.length === 0 ? (
                        <p className="text-text-secondary text-sm">This farm has no active batch right now. Please ask the manager to add one.</p>
                    ) : (
                        <>
                            <label className={labelCls}>Batch
                                <select value={batchId} onChange={e => setBatchId(e.target.value)} className={inputCls}>
                                    <option value="">Choose…</option>
                                    {batches.map(b => <option key={b.id} value={b.id}>{b.name} ({b.sector})</option>)}
                                </select>
                            </label>
                            <div className="grid grid-cols-2 gap-3">
                                <label className={labelCls}>Birds died
                                    <input type="number" inputMode="numeric" min="0" value={deaths} onChange={e => setDeaths(e.target.value)} className={inputCls} />
                                </label>
                                <label className={labelCls}>Feed (bags of {BAG_KG} kg)
                                    <input type="number" inputMode="decimal" min="0" step="any" value={bags} onChange={e => setBags(e.target.value)} className={inputCls} />
                                </label>
                                {batch?.sector === 'Layer' && (
                                    <>
                                        <label className={labelCls}>Crates of eggs
                                            <input type="number" inputMode="decimal" min="0" step="any" value={crates} onChange={e => setCrates(e.target.value)} className={inputCls} />
                                        </label>
                                        <label className={labelCls}>Loose eggs
                                            <input type="number" inputMode="numeric" min="0" value={looseEggs} onChange={e => setLooseEggs(e.target.value)} className={inputCls} />
                                        </label>
                                    </>
                                )}
                            </div>
                            <button type="submit" disabled={saving} className="w-full bg-primary text-white font-bold py-3 rounded-xl disabled:opacity-60">{saving ? 'Saving…' : 'Save'}</button>
                        </>
                    )}
                </form>

                <section className="bg-card rounded-2xl shadow-sm border border-border p-4">
                    <h2 className="font-bold text-lg mb-2">What you recorded today</h2>
                    {loading ? <p className="text-sm text-text-secondary">Loading…</p>
                        : logs.length === 0 ? <p className="text-sm text-text-secondary">Nothing yet.</p>
                        : (
                            <ul className="divide-y divide-border">
                                {logs.map(l => (
                                    <li key={l.id} className="py-3 flex items-center justify-between gap-3">
                                        <div>
                                            <p className="font-medium">{entryText(l.activities)}</p>
                                            <p className="text-xs text-text-secondary">{[batchName(l.batch_id), timeOf(l.created_at)].filter(Boolean).join(' · ')}</p>
                                        </div>
                                        {inEditWindow(l.created_at, farm.worker_edit_minutes)
                                            ? <button onClick={() => setEditing(l)} className="text-sm font-semibold text-primary p-2">Correct</button>
                                            : <span className="text-xs text-text-secondary text-right">Ask the manager<br />to correct</span>}
                                    </li>
                                ))}
                            </ul>
                        )}
                </section>

                {farm.can_log_health && (
                    <section className="bg-card rounded-2xl shadow-sm border border-border p-4 space-y-4">
                        <h2 className="font-bold text-lg">Vaccines and medicine</h2>
                        {due.length === 0 ? <p className="text-sm text-text-secondary">Nothing is due today.</p> : (
                            <ul className="divide-y divide-border">
                                {due.map(s => (
                                    <li key={s.id} className="py-3 flex items-center justify-between gap-3">
                                        <div>
                                            <p className="font-medium">{s.vaccine_name}</p>
                                            <p className="text-xs text-text-secondary">{batchName(s.batch_id)} · {s.scheduled_date ? dateText(s.scheduled_date, s.duration_days) : ''}{s.administration_method ? ` · ${s.administration_method}` : ''}</p>
                                        </div>
                                        <button disabled={saving} onClick={() => run(() => healthSchedulesService.markComplete(s.id), `${s.vaccine_name} marked as given`)} className="text-sm font-semibold text-white bg-primary rounded-lg px-3 py-2 disabled:opacity-60">Given</button>
                                    </li>
                                ))}
                            </ul>
                        )}
                        <form onSubmit={saveMedicine} className="space-y-3">
                            <label className={labelCls}>Record something else you gave{batch ? ` to ${batch.name}` : ' (whole farm)'}
                                <input type="text" maxLength={200} value={medicine} onChange={e => setMedicine(e.target.value)} placeholder="e.g. Vitamins in water" className={inputCls} />
                            </label>
                            <button type="submit" disabled={saving || !medicine.trim()} className="w-full bg-muted font-bold py-3 rounded-xl disabled:opacity-60">Save medicine</button>
                        </form>
                        {medsToday.length > 0 && (
                            <p className="text-sm text-text-secondary">Recorded today: {medsToday.map(m => [m.medication, batchName(m.batch_id)].filter(Boolean).join(' for ')).join('; ')}</p>
                        )}
                    </section>
                )}

                <p className="text-sm text-text-secondary text-center">
                    You can do all of this on WhatsApp too. <a href={`https://wa.me/${BOT_NUMBER}`} target="_blank" rel="noopener noreferrer" className="text-primary font-semibold">Open WhatsApp</a>
                </p>
                <div className="text-center pb-8"><button onClick={onLogout} className="text-danger font-semibold">Log Out</button></div>
            </main>

            {feedFor && (
                <FeedQuestion feeds={feedFor.feeds} busy={saving} onChoose={async id => {
                    if (id) await run(() => dailyLogsService.moveStock(feedFor.log, id), 'Saved, and the feed was taken from stock');
                    setFeedFor(null);
                }} />
            )}
            {editing && (
                <EditEntryModal
                    log={editing}
                    showEggs={batches.find(b => b.id === editing.batch_id)?.sector === 'Layer'}
                    onClose={() => setEditing(null)}
                    onSaved={() => { setEditing(null); setMessage({ ok: true, text: 'Corrected' }); load(); }}
                />
            )}
        </div>
    );
};

export default WorkerScreen;
