// Ends a batch: records what happened to the birds and shows the batch result
// (mortality, feed used, profit).
import React, { useEffect, useMemo, useState } from 'react';
import { useFarm, type Batch, type BatchCloseout } from '../contexts/FarmContext';
import { useBusiness } from '../contexts/BusinessContext';
import { dailyLogsService } from '../services/database';
import type { BatchEndReason, Tables } from '../types/database';
import { formatCurrency, formatNumber } from '../utils/formatters';
import { CloseIcon } from './icons';

interface CloseBatchModalProps {
    batch: Batch;
    onClose: () => void;
}

const END_REASONS: { value: BatchEndReason; label: string }[] = [
    { value: 'sold', label: 'Sold' },
    { value: 'culled', label: 'Culled / end of lay' },
    { value: 'disease_loss', label: 'Lost to disease' },
    { value: 'other', label: 'Other' },
];

export interface BatchResult {
    deaths: number;
    mortalityPercent: number;
    feedKg: number;
    eggs: number;
    profit: number | null; // null for people who may not see money
    fcr: number | null;
    unaccounted: number;
}

export function computeBatchResult(batch: Batch, logs: Tables<'daily_logs'>[], closeout: BatchCloseout): BatchResult {
    let deaths = 0, feedKg = 0, eggs = 0;
    for (const log of logs) {
        const a = (log.activities || {}) as Record<string, any>;
        deaths += Number(a.mortality) || 0;
        feedKg += Number(a.feed?.kg) || 0;
        eggs += Number(a.eggCollection?.total) || 0;
    }
    const stock = batch.stockCount || 0;
    return {
        deaths,
        mortalityPercent: stock > 0 ? (deaths / stock) * 100 : 0,
        feedKg,
        eggs,
        profit: closeout.saleRevenue !== undefined && closeout.totalCosts !== undefined ? closeout.saleRevenue - closeout.totalCosts : null,
        fcr: closeout.liveWeightKg && closeout.liveWeightKg > 0 && feedKg > 0 ? feedKg / closeout.liveWeightKg : null,
        unaccounted: Math.max(stock - deaths - closeout.birdsSold, 0),
    };
}

const today = () => new Date().toISOString().split('T')[0];

const CloseBatchModal: React.FC<CloseBatchModalProps> = ({ batch, onClose }) => {
    const { closeBatch, canSeeMoney } = useFarm();
    const money = canSeeMoney(batch.farmId);
    const { inventoryItems } = useBusiness();
    const [logs, setLogs] = useState<Tables<'daily_logs'>[]>([]);
    const [endDate, setEndDate] = useState(today());
    const [endReason, setEndReason] = useState<BatchEndReason>('sold');
    const [birdsSold, setBirdsSold] = useState('');
    const [saleRevenue, setSaleRevenue] = useState('');
    const [totalCosts, setTotalCosts] = useState('');
    const [costsTouched, setCostsTouched] = useState(false);
    const [liveWeight, setLiveWeight] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [result, setResult] = useState<BatchResult | null>(null);

    useEffect(() => {
        if (!batch.farmId) return;
        dailyLogsService.list(batch.farmId, String(batch.id)).then(setLogs).catch(err => {
            console.error('Could not load logs for batch', err);
        });
    }, [batch.farmId, batch.id]);

    // Suggest costs from purchases recorded on this farm while the batch was running
    const suggestedCosts = useMemo(() => {
        const from = batch.startDate || '0000-01-01';
        return inventoryItems
            .filter(item => !batch.farmId || item.farmId === batch.farmId)
            .flatMap(item => item.transactions)
            .filter(tx => tx.type === 'purchase' && tx.cost && tx.date >= from && tx.date <= endDate)
            .reduce((sum, tx) => sum + (tx.cost || 0), 0);
    }, [inventoryItems, batch.farmId, batch.startDate, endDate]);

    useEffect(() => {
        if (!costsTouched) setTotalCosts(suggestedCosts > 0 ? String(Math.round(suggestedCosts)) : '');
    }, [suggestedCosts, costsTouched]);

    const totalDeaths = useMemo(
        () => logs.reduce((s, l) => s + (Number((l.activities as any)?.mortality) || 0), 0),
        [logs]
    );
    const isBroiler = batch.sector === 'Broiler';

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (saving) return;
        setError('');
        const sold = parseInt(birdsSold || '0', 10);
        const revenue = parseFloat(saleRevenue || '0');
        const costs = parseFloat(totalCosts || '0');
        const weight = liveWeight ? parseFloat(liveWeight) : undefined;
        if ([sold, revenue, costs].some(n => isNaN(n) || n < 0) || (weight != null && (isNaN(weight) || weight < 0))) {
            setError('Please enter numbers of 0 or more.');
            return;
        }
        if (sold > batch.stockCount) {
            setError(`Birds sold can't be more than the ${formatNumber(batch.stockCount)} the batch started with.`);
            return;
        }
        if (batch.startDate && endDate < batch.startDate) {
            setError('The end date is before the batch started.');
            return;
        }
        const closeout: BatchCloseout = { endDate, endReason, birdsSold: sold, ...(money ? { saleRevenue: revenue, totalCosts: costs } : {}), liveWeightKg: weight };
        setSaving(true);
        try {
            await closeBatch(batch.id, closeout);
            setResult(computeBatchResult(batch, logs, closeout));
        } catch (err: any) {
            setError(`Could not close the batch: ${err?.message || 'unknown error'}`);
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-end md:items-center justify-center p-4" onClick={onClose}>
            <div className="bg-card rounded-2xl shadow-xl w-full max-w-md max-h-[90vh] overflow-y-auto border border-border" onClick={e => e.stopPropagation()}>
                <div className="p-4 border-b border-border flex justify-between items-center sticky top-0 bg-card">
                    <div>
                        <h3 className="text-lg font-bold text-text-primary">{result ? 'Batch closed' : 'Close batch'}</h3>
                        <p className="text-xs text-text-secondary">{batch.farm} · {batch.name}</p>
                    </div>
                    <button onClick={onClose} className="p-2 text-text-secondary hover:bg-muted rounded-full" aria-label="Close">
                        <CloseIcon className="w-6 h-6" />
                    </button>
                </div>

                {result ? (
                    <div className="p-5 space-y-4">
                        {result.profit !== null && <div className={`rounded-xl p-4 text-center ${result.profit >= 0 ? 'bg-green-50 dark:bg-green-900/20' : 'bg-red-50 dark:bg-red-900/20'}`}>
                            <p className="text-sm text-text-secondary">{result.profit >= 0 ? 'Profit' : 'Loss'}</p>
                            <p className={`text-3xl font-bold ${result.profit >= 0 ? 'text-green-600 dark:text-green-400' : 'text-danger'}`}>
                                {formatCurrency(Math.abs(result.profit))}
                            </p>
                        </div>}
                        <dl className="grid grid-cols-2 gap-3 text-sm">
                            <ResultItem label="Deaths" value={`${formatNumber(result.deaths)} (${result.mortalityPercent.toFixed(1)}%)`} />
                            <ResultItem label="Feed used" value={`${formatNumber(Math.round(result.feedKg))} kg`} />
                            {isBroiler && <ResultItem label="Feed conversion (FCR)" value={result.fcr != null ? result.fcr.toFixed(2) : 'Add live weight to see'} />}
                            {batch.sector === 'Layer' && <ResultItem label="Eggs collected" value={formatNumber(result.eggs)} />}
                            {result.unaccounted > 0 && <ResultItem label="Birds not accounted for" value={formatNumber(result.unaccounted)} />}
                        </dl>
                        <p className="text-xs text-text-secondary">These figures come from the daily logs recorded for this batch. The batch now appears under Completed Batches.</p>
                        <button onClick={onClose} className="w-full bg-primary text-white font-bold py-3 rounded-xl">Done</button>
                    </div>
                ) : (
                    <form onSubmit={handleSubmit} className="p-5 space-y-4">
                        <p className="text-sm text-text-secondary">
                            Started with {formatNumber(batch.stockCount)} birds · {formatNumber(totalDeaths)} deaths logged so far.
                        </p>
                        <div className="grid grid-cols-2 gap-3">
                            <Field label="End date">
                                <input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} className={inputCls} required />
                            </Field>
                            <Field label="What happened">
                                <select value={endReason} onChange={e => setEndReason(e.target.value as BatchEndReason)} className={inputCls}>
                                    {END_REASONS.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}
                                </select>
                            </Field>
                        </div>
                        <Field label="Birds sold">
                            <input type="number" inputMode="numeric" min="0" value={birdsSold} onChange={e => setBirdsSold(e.target.value)} placeholder="e.g. 480" className={inputCls} />
                        </Field>
                        {money && <><Field label="Total sale amount (₦)">
                            <input type="number" inputMode="decimal" min="0" value={saleRevenue} onChange={e => setSaleRevenue(e.target.value)} placeholder="e.g. 3600000" className={inputCls} />
                        </Field>
                        <Field label="Total costs for this batch (₦)" hint={suggestedCosts > 0 && !costsTouched ? 'Filled in from purchases recorded during this batch. Change it if needed, e.g. to add chick, labour or transport costs.' : 'Chicks, feed, medicine, labour, transport…'}>
                            <input type="number" inputMode="decimal" min="0" value={totalCosts} onChange={e => { setCostsTouched(true); setTotalCosts(e.target.value); }} placeholder="e.g. 2900000" className={inputCls} />
                        </Field></>}
                        {isBroiler && (
                            <Field label="Total live weight sold (kg, optional)" hint="Used to work out your feed conversion ratio (FCR).">
                                <input type="number" inputMode="decimal" min="0" value={liveWeight} onChange={e => setLiveWeight(e.target.value)} placeholder="e.g. 1150" className={inputCls} />
                            </Field>
                        )}
                        {error && <p className="text-sm text-danger font-medium">{error}</p>}
                        <button type="submit" disabled={saving} className="w-full bg-primary text-white font-bold py-3 rounded-xl disabled:opacity-60">
                            {saving ? 'Saving…' : 'Close batch and see results'}
                        </button>
                    </form>
                )}
            </div>
        </div>
    );
};

const inputCls = 'w-full p-2.5 border border-border rounded-lg bg-background text-text-primary';

const Field: React.FC<{ label: string; hint?: string; children: React.ReactNode }> = ({ label, hint, children }) => (
    <label className="block">
        <span className="block text-sm font-semibold text-text-secondary mb-1">{label}</span>
        {children}
        {hint && <span className="block text-xs text-text-secondary mt-1">{hint}</span>}
    </label>
);

const ResultItem: React.FC<{ label: string; value: string }> = ({ label, value }) => (
    <div className="bg-muted rounded-lg p-3">
        <dt className="text-xs text-text-secondary">{label}</dt>
        <dd className="font-bold text-text-primary">{value}</dd>
    </div>
);

export default CloseBatchModal;
