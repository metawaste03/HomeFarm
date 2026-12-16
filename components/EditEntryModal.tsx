import React, { useState } from 'react';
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

/** Correct an entry. The database keeps the old version for the manager and owner. */
const EditEntryModal: React.FC<EditEntryModalProps> = ({ log, showEggs, onClose, onSaved }) => {
    const old = (log.activities || {}) as Record<string, any>;
    const [deaths, setDeaths] = useState(asText(old.mortality));
    const [feed, setFeed] = useState(asText(old.feed?.kg));
    const [eggs, setEggs] = useState(asText(old.eggCollection?.total));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');

    const save = async (e: React.FormEvent) => {
        e.preventDefault();
        if ([deaths, feed, eggs].some(v => v !== '' && !(Number(v) >= 0))) { setError('Please enter numbers of 0 or more.'); return; }
        const next: Record<string, any> = { ...old };
        // Only touch what changed, so other details of the entry stay as they were
        if (deaths !== asText(old.mortality)) next.mortality = Math.round(Number(deaths));
        if (feed !== asText(old.feed?.kg)) next.feed = { ...(old.feed || {}), kg: Number(feed) };
        if (eggs !== asText(old.eggCollection?.total)) {
            const counted = old.eggCollection?.itemId ?? (old.eggCollection?.breakdown ? 'app' : null); // already in stock
            next.eggCollection = { total: Math.round(Number(eggs)), ...(counted ? { itemId: counted } : {}) };
        }
        setSaving(true);
        setError('');
        try {
            onSaved(await dailyLogsService.update(log.id, { activities: next }));
        } catch (err) {
            console.error('Correction failed', err);
            setError('Could not save. The time for correcting this entry may have passed: please ask the manager.');
            setSaving(false);
        }
    };

    return (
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
                {showEggs && (
                    <label className="block text-sm font-semibold text-text-secondary">Eggs (pieces)
                        <input type="number" inputMode="numeric" min="0" value={eggs} onChange={e => setEggs(e.target.value)} className={inputCls} />
                    </label>
                )}
                <p className="text-xs text-text-secondary">The manager and owner can see the numbers before and after the change.</p>
                {error && <p className="text-sm text-danger">{error}</p>}
                <div className="flex gap-3">
                    <button type="button" onClick={onClose} className="flex-1 py-3 rounded-xl bg-muted text-text-primary font-semibold">Cancel</button>
                    <button type="submit" disabled={saving} className="flex-1 py-3 rounded-xl bg-primary text-white font-semibold disabled:opacity-60">{saving ? 'Saving…' : 'Save'}</button>
                </div>
            </form>
        </div>
    );
};

export default EditEntryModal;
