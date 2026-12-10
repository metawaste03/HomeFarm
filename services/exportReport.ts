// Builds farm record reports (PDF or CSV) from the farmer's own data.
import type { Batch } from '../contexts/FarmContext';
import type { InventoryItem } from '../contexts/BusinessContext';
import type { Tables } from '../types/database';
import { dailyLogsService, healthLogsService, salesService } from './database';
import { BRAND } from '../config/brand';

export type DateRangeOption = 'Last 7 Days' | 'Last 30 Days' | 'Last Quarter' | 'Entire Batch';
export const DATE_RANGE_OPTIONS: DateRangeOption[] = ['Last 7 Days', 'Last 30 Days', 'Last Quarter', 'Entire Batch'];

export interface ReportSections {
    production: boolean;
    sales: boolean;
    expenses: boolean;
    summary: boolean;
}

export interface ReportOptions {
    money: boolean; // false: leave out everything about money
    farmId: string;
    farmName: string;
    batch: Batch | null; // null = whole farm
    range: DateRangeOption;
    sections: ReportSections;
    inventoryItems: InventoryItem[];
}

interface Table {
    title: string;
    head: string[];
    rows: (string | number)[][];
}

export interface Report {
    title: string;
    subtitle: string;
    period: { from: string; to: string };
    summary: [string, string][];
    tables: Table[];
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
const naira = (n: number) => `NGN ${Math.round(n).toLocaleString('en-NG')}`;

function periodFor(range: DateRangeOption, batch: Batch | null): { from: string; to: string } {
    const to = batch?.closeout?.endDate || iso(new Date());
    const days = range === 'Last 7 Days' ? 7 : range === 'Last 30 Days' ? 30 : range === 'Last Quarter' ? 91 : null;
    if (days == null) return { from: batch?.startDate || '2000-01-01', to };
    const from = new Date(new Date(to).getTime() - (days - 1) * 864e5);
    return { from: iso(from), to };
}

export async function buildReport(opts: ReportOptions): Promise<Report> {
    const { farmId, batch } = opts;
    const sections = opts.money ? opts.sections : { ...opts.sections, sales: false, expenses: false };
    const period = periodFor(opts.range, batch);
    const inRange = (d: string) => d >= period.from && d <= period.to;

    const [logs, healthLogs, sales] = await Promise.all([
        dailyLogsService.list(farmId, batch ? String(batch.id) : undefined),
        healthLogsService.list(farmId, batch ? String(batch.id) : undefined).catch(() => [] as Tables<'health_logs'>[]),
        sections.sales || sections.summary ? salesService.list(farmId) : Promise.resolve([] as Tables<'sales'>[]),
    ]);

    const periodLogs = logs.filter(l => inRange(l.log_date)).sort((a, b) => a.log_date.localeCompare(b.log_date));
    const periodSales = sales
        .filter(s => inRange(s.sale_date) && (!batch || !s.sector || s.sector === batch.sector))
        .sort((a, b) => a.sale_date.localeCompare(b.sale_date));
    const purchases = opts.inventoryItems
        .filter(item => !item.farmId || item.farmId === farmId)
        .flatMap(item => item.transactions.map(tx => ({ ...tx, itemName: item.name, category: item.category })))
        .filter(tx => tx.type === 'purchase' && tx.cost && inRange(tx.date))
        .sort((a, b) => a.date.localeCompare(b.date));

    let deaths = 0, feedKg = 0, eggs = 0;
    for (const l of periodLogs) {
        const a = (l.activities || {}) as Record<string, any>;
        deaths += Number(a.mortality) || 0;
        feedKg += Number(a.feed?.kg) || 0;
        eggs += Number(a.eggCollection?.total) || 0;
    }
    const income = periodSales.reduce((s, x) => s + Number(x.amount || 0), 0);
    const spent = purchases.reduce((s, x) => s + (x.cost || 0), 0);

    const tables: Table[] = [];
    if (sections.production) {
        // Eggs only matter for layers; leave the column out of broiler reports
        const showEggs = eggs > 0 || batch?.sector === 'Layer';
        tables.push({
            title: 'Daily records',
            head: showEggs ? ['Date', 'Deaths', 'Feed (kg)', 'Eggs', 'Notes'] : ['Date', 'Deaths', 'Feed (kg)', 'Notes'],
            rows: periodLogs.map(l => {
                const a = (l.activities || {}) as Record<string, any>;
                const row: (string | number)[] = [l.log_date, Number(a.mortality) || 0, Number(a.feed?.kg) || 0];
                if (showEggs) row.push(Number(a.eggCollection?.total) || 0);
                row.push(l.notes || '');
                return row;
            }),
        });
        const periodHealth = healthLogs.filter(h => inRange(h.log_date));
        if (periodHealth.length > 0) {
            tables.push({
                title: 'Health notes',
                head: ['Date', 'Symptoms', 'Treatment', 'Notes'],
                rows: periodHealth
                    .sort((a, b) => a.log_date.localeCompare(b.log_date))
                    .map(h => [h.log_date, (h.symptoms || []).join(', '), [h.medication, h.dosage].filter(Boolean).join(' - '), h.notes || '']),
            });
        }
    }
    if (sections.sales) {
        tables.push({
            title: 'Sales',
            head: ['Date', 'Item', 'Quantity', 'Amount'],
            rows: periodSales.map(s => [s.sale_date, s.item, `${s.quantity} ${s.unit || ''}`.trim(), naira(Number(s.amount || 0))]),
        });
    }
    if (sections.expenses) {
        tables.push({
            title: 'Purchases and expenses',
            head: ['Date', 'Item', 'Quantity', 'Cost'],
            rows: purchases.map(p => [p.date, p.itemName, `${p.quantity} ${p.unit || ''}`.trim(), naira(p.cost || 0)]),
        });
    }

    const summary: [string, string][] = [];
    if (sections.summary) {
        summary.push(['Days with records', String(new Set(periodLogs.map(l => l.log_date)).size)]);
        if (batch) summary.push(['Birds at start', batch.stockCount.toLocaleString()]);
        summary.push(['Deaths recorded', batch && batch.stockCount > 0 ? `${deaths} (${((deaths / batch.stockCount) * 100).toFixed(1)}%)` : String(deaths)]);
        summary.push(['Feed used', `${Math.round(feedKg).toLocaleString()} kg`]);
        if (eggs > 0) summary.push(['Eggs collected', `${eggs.toLocaleString()} (${Math.floor(eggs / 30).toLocaleString()} crates)`]);
        if (opts.money) {
            summary.push(['Sales recorded', naira(income)]);
            summary.push(['Purchases recorded', naira(spent)]);
        }
        const c = batch?.closeout;
        if (c) {
            summary.push(['Batch ended', `${c.endDate} (${c.endReason.replace('_', ' ')})`]);
            summary.push(['Birds sold', c.birdsSold.toLocaleString()]);
            if (opts.money && c.saleRevenue !== undefined && c.totalCosts !== undefined) {
                const profit = c.saleRevenue - c.totalCosts;
                summary.push(['Sale amount', naira(c.saleRevenue)]);
                summary.push(['Total costs', naira(c.totalCosts)]);
                summary.push([profit >= 0 ? 'Profit' : 'Loss', naira(Math.abs(profit))]);
            }
            if (c.liveWeightKg && feedKg > 0) summary.push(['Feed conversion (FCR)', (feedKg / c.liveWeightKg).toFixed(2)]);
        }
    }

    return {
        title: 'Farm Records Report',
        subtitle: batch ? `${opts.farmName} - ${batch.name} (${batch.sector})` : `${opts.farmName} - all batches`,
        period,
        summary,
        tables,
    };
}

function fileStem(report: Report) {
    return `${report.subtitle.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '')}-${report.period.to}`;
}

function download(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
}

const csvCell = (v: string | number) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function downloadCsv(report: Report) {
    const lines: string[] = [];
    lines.push(csvCell(report.title), csvCell(report.subtitle), csvCell(`Period: ${report.period.from} to ${report.period.to}`), '');
    if (report.summary.length) {
        lines.push('Summary');
        report.summary.forEach(([k, v]) => lines.push(`${csvCell(k)},${csvCell(v)}`));
        lines.push('');
    }
    for (const t of report.tables) {
        lines.push(csvCell(t.title));
        lines.push(t.head.map(csvCell).join(','));
        t.rows.forEach(r => lines.push(r.map(csvCell).join(',')));
        lines.push('');
    }
    // BOM so Excel opens it as UTF-8
    download(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }), `${fileStem(report)}.csv`);
}

export async function downloadPdf(report: Report) {
    // Loaded only when a PDF is requested, to keep the app quick to open
    const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
    const doc = new jsPDF({ unit: 'pt', format: 'a4' });
    const green: [number, number, number] = [19, 78, 44];
    const left = 40;

    doc.setFont('helvetica', 'bold').setFontSize(18).setTextColor(...green).text(BRAND.name, left, 50);
    doc.setFont('helvetica', 'normal').setFontSize(9).setTextColor(110).text(BRAND.website.replace('https://', ''), left, 64);
    doc.setFont('helvetica', 'bold').setFontSize(14).setTextColor(20).text(report.title, left, 96);
    doc.setFont('helvetica', 'normal').setFontSize(10).setTextColor(60)
        .text(report.subtitle, left, 112)
        .text(`Period: ${report.period.from} to ${report.period.to}   |   Generated: ${iso(new Date())}`, left, 126);

    let y = 146;
    const headStyles = { fillColor: green, textColor: 255 as any, fontStyle: 'bold' as const };
    if (report.summary.length) {
        autoTable(doc, { startY: y, head: [['Summary', '']], body: report.summary, theme: 'grid', headStyles, styles: { fontSize: 9 }, columnStyles: { 0: { fontStyle: 'bold', cellWidth: 170 } } });
        y = (doc as any).lastAutoTable.finalY + 24;
    }
    for (const t of report.tables) {
        doc.setFont('helvetica', 'bold').setFontSize(11).setTextColor(20).text(t.title, left, y);
        autoTable(doc, {
            startY: y + 6,
            head: [t.head],
            body: t.rows.length ? t.rows : [[{ content: 'No records in this period', colSpan: t.head.length, styles: { textColor: 120 } } as any]],
            theme: 'striped',
            headStyles,
            styles: { fontSize: 8.5, cellPadding: 4 },
        });
        y = (doc as any).lastAutoTable.finalY + 24;
    }

    const pages = doc.getNumberOfPages();
    for (let i = 1; i <= pages; i++) {
        doc.setPage(i);
        doc.setFontSize(8).setTextColor(130).text(`Records kept by the farmer with ${BRAND.name}. Page ${i} of ${pages}`, left, doc.internal.pageSize.getHeight() - 24);
    }
    doc.save(`${fileStem(report)}.pdf`);
}
