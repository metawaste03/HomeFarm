import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { dailyLogsService } from '../services/database';
import type { Tables } from '../types/database';
import { entryText } from '../utils/entries';

interface EditEntryModalProps {
    log: Tables<'daily_logs'>;
    showEggs: boolean;
    onClose: () => void;
    onSaved: (log: Tables<'daily_logs'>) => void;
}

const inputCls = 'w-full p-3 border border-border rounded-lg bg-background text-text-primary';
const asText = (v: unknown) => v === undefined || v === null ? '' : String(v);

/** The farm has several feeds: which one was it? */
export const FeedQuestion: React.FC<{ feeds: { id: string; name: string; kg: number }[]; busy: boolean; error?: string; onChoose: (id?: string) => void }> = ({ feeds, busy, error, onChoose }) => createPortal(
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
        <div role="dialog" aria-modal="true" className="bg-popover rounded-2xl shadow-lg p-6 w-full max-w-sm max-h-[90vh] overflow-y-auto space-y-3">
            <h3 className="text-lg font-bold text-text-primary">Saved. Which feed was it?</h3>
            {feeds.map(f => (
                <button key={f.id} disabled={busy} onClick={() => onChoose(f.id)} className="w-full p-3 rounded-xl border border-border text-left text-text-primary font-semibold disabled:opacity-60">
                    {f.name} <span className="text-sm font-normal text-text-secondary">{Number(f.kg).toLocaleString('en-NG')} kg left</span>
                </button>
            ))}
            {error && <p className="text-sm text-danger">{error}</p>}
            <button disabled={busy} onClick={() => onChoose()} className="w-full py-3 rounded-xl bg-muted text-text-primary font-semibold disabled:opacity-60">Not from my stock</button>
        </div>
    </div>, document.body);

/** Correct an entry. The database keeps the old version for the manager and owner. */
const EditEntryModal: React.FC<EditEntryModalProps> = ({ log, showEggs, onClose, onSaved }) => {
    const old = (log.activities || {}) as Record<string, any>;
    const [deaths, setDeaths] = useState(asText(old.mortality));
    const [feed, setFeed] = useState(asText(old.feed?.kg));
    const [eggs, setEggs] = useState(asText(old.eggCollection?.total));
    // Eggs recorded by size are corrected by size, so the stock of each size follows
    const breakdown = (old.eggCollection?.breakdown || {}) as Record<string, any>;
    const bySize = Object.keys(breakdown).length > 0;
    const inSize = (b: any) => Number(b?.subTotal ?? (Number(b?.crates) || 0) * 30 + (Number(b?.eggs) || 0));
    const [sizes, setSizes] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(breakdown).map(([k, b]) => [k, asText(inSize(b))])));
    const [saved, setSaved] = useState<Tables<'daily_logs'> | null>(null);
    const [feeds, setFeeds] = useState<{ id: string; name: string; kg: number }[]>([]);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');

    const save = async (e: React.FormEvent) => {
        e.preventDefault();
        if ([deaths, feed, eggs, ...Object.values(sizes)].some(v => v !== '' && !(Number(v) >= 0))) { setError('Please enter numbers of 0 or more.'); return; }
        const next: Record<string, any> = { ...old };
        // Only touch what changed, so other details of the entry stay as they were
        if (deaths !== asText(old.mortality)) next.mortality = Math.round(Number(deaths));
        if (feed !== asText(old.feed?.kg)) next.feed = { ...(old.feed || {}), kg: Number(feed) };
        if (bySize) {
            if (Object.keys(sizes).some(k => Number(sizes[k]) !== inSize(breakdown[k]))) {
                const counts = Object.entries(sizes).map(([k, v]) => [k, Math.round(Number(v))] as const);
                next.eggCollection = {
                    ...old.eggCollection,
                    total: counts.reduce((sum, [, n]) => sum + n, 0),
                    breakdown: Object.fromEntries(counts.map(([k, n]) => [k, { crates: Math.floor(n / 30), eggs: n % 30, subTotal: n }])),
                };
            }
        } else if (eggs !== asText(old.eggCollection?.total)) next.eggCollection = { ...(old.eggCollection || {}), total: Math.round(Number(eggs)) };
        setSaving(true);
        setError('');
        try {
            // The database moves the stock by the difference; feed or eggs that were not in the entry before are counted now
            const entry = await dailyLogsService.update(log.id, { activities: next });
            let choose: typeof feeds = [];
            const moved = next.feed !== old.feed || next.eggCollection !== old.eggCollection;
            try { if (moved) choose = await dailyLogsService.moveStock(log.id); } catch (err) { console.error('Moving stock failed', err); }
            if (choose.length) { setSaved(entry); setFeeds(choose); setSaving(false); } else onSaved(entry);
        } catch (err) {
            console.error('Correction failed', err);
            setError('Could not save. The time for correcting this entry may have passed: please ask the manager.');
            setSaving(false);
        }
    };

    const chooseFeed = async (id?: string) => {
        setSaving(true);
        try {
            if (id) await dailyLogsService.moveStock(log.id, id);
            onSaved(saved!);
        } catch (err) {
            console.error('Moving stock failed', err);
            setError('Could not take it from stock. Please try again.');
            setSaving(false);
        }
    };
    if (saved) return <FeedQuestion feeds={feeds} busy={saving} error={error} onChoose={chooseFeed} />;

    return createPortal(
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={onClose}>
            <form onSubmit={save} className="bg-popover rounded-2xl shadow-lg p-6 w-full max-w-sm space-y-4" onClick={e => e.stopPropagation()}>
                <div>
                    <h3 className="text-lg font-bold text-text-primary">Correct this entry</h3>
                    <p className="text-sm text-text-secondary">Now: {entryText(log.activities)}</p>
                </div>
                <label className="block text-sm font-semibold text-text-secondary">Birds died
                    <input type="number" inputMode="numeric" min="0" value={deaths} onChange={e => setDeaths(e.target.value)} className={inputCls} />
                </label>
                <label className="block text-sm font-semibold text-text-secondary">Feed (kg)
                    <input type="number" inputMode="decimal" min="0" step="any" value={feed} onChange={e => setFeed(e.target.value)} className={inputCls} />
                </label>
                {showEggs && bySize && Object.keys(sizes).map(k => (
                    <label key={k} className="block text-sm font-semibold text-text-secondary">{k} eggs (pieces)
                        <input type="number" inputMode="numeric" min="0" value={sizes[k]} onChange={e => setSizes(prev => ({ ...prev, [k]: e.target.value }))} className={inputCls} />
                    </label>
                ))}
                {showEggs && !bySize && (
                    <label className="block text-sm font-semibold text-text-secondary">Eggs (pieces)
                        <input type="number" inputMode="numeric" min="0" value={eggs} onChange={e => setEggs(e.target.value)} className={inputCls} />
                    </label>
                )}
                <p className="text-xs text-text-secondary">Your stock is corrected too. The manager and owner can see the numbers before and after the change.</p>
                {error && <p className="text-sm text-danger">{error}</p>}
                <div className="flex gap-3">
                    <button type="button" onClick={onClose} className="flex-1 py-3 rounded-xl bg-muted text-text-primary font-semibold">Cancel</button>
                    <button type="submit" disabled={saving} className="flex-1 py-3 rounded-xl bg-primary text-white font-semibold disabled:opacity-60">{saving ? 'Saving…' : 'Save'}</button>
                </div>
            </form>
        </div>, document.body);
};

export default EditEntryModal;
