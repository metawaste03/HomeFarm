import React, { useState } from 'react';
import { Batch } from './BatchManagementScreen';
import { useFarm } from '../contexts/FarmContext';
import { useBusiness } from '../contexts/BusinessContext';
import { buildReport, downloadCsv, downloadPdf, DATE_RANGE_OPTIONS, type DateRangeOption, type ReportSections } from '../services/exportReport';
import { isSectorEnabled } from '../config/sectors';

interface ExportDataModalProps {
  onClose: () => void;
  initialBatch: Batch | null;
  initialDateRange: string;
}

const ExportDataModal: React.FC<ExportDataModalProps> = ({ onClose, initialBatch, initialDateRange }) => {
  const { farms, batches, canSeeMoney, canSeeAnyMoney } = useFarm();
  const { inventoryItems } = useBusiness();
  const exportableBatches = batches.filter(b => isSectorEnabled(b.sector));
  const [selectedBatch, setSelectedBatch] = useState(initialBatch ? String(initialBatch.id) : 'all');
  const [dateRange, setDateRange] = useState<DateRangeOption>(
    (DATE_RANGE_OPTIONS as string[]).includes(initialDateRange) ? (initialDateRange as DateRangeOption) : 'Entire Batch'
  );
  const [format, setFormat] = useState<'PDF' | 'CSV'>('PDF');
  const [dataToInclude, setDataToInclude] = useState<ReportSections>({ production: true, sales: true, expenses: true, summary: true });
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState('');

  const handleCheckboxChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setDataToInclude(prev => ({ ...prev, [e.target.name]: e.target.checked }));
  };

  const handleGenerate = async () => {
    setError('');
    if (!Object.values(dataToInclude).some(Boolean)) {
      setError('Choose at least one thing to include.');
      return;
    }
    const batch = selectedBatch === 'all' ? null : exportableBatches.find(b => String(b.id) === selectedBatch) || null;
    const farm = batch
      ? farms.find(f => String(f.id) === batch.farmId || f.name === batch.farm)
      : farms.find(f => f.name === initialBatch?.farm) || farms[0];
    if (!farm) {
      setError('No farm found to export.');
      return;
    }
    setIsGenerating(true);
    try {
      const report = await buildReport({
        farmId: String(farm.id),
        money: canSeeMoney(farm.id),
        farmName: farm.name,
        batch,
        range: dateRange,
        sections: dataToInclude,
        inventoryItems,
      });
      if (format === 'PDF') await downloadPdf(report);
      else downloadCsv(report);
      onClose();
    } catch (err: any) {
      console.error('Export failed', err);
      setError(`Could not create the report: ${err?.message || 'unknown error'}`);
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-popover rounded-xl shadow-lg w-full max-w-md max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="p-6">
          <h3 className="text-xl font-bold mb-4 text-center text-text-primary">Export Farm Data</h3>
          <div className="space-y-6">
            <div>
              <label className="block text-sm font-semibold text-text-secondary mb-2">1. Select Batch & Date Range</label>
              <div className="grid grid-cols-2 gap-3">
                <select value={selectedBatch} onChange={e => setSelectedBatch(e.target.value)} className="w-full p-3 border border-border rounded-lg bg-muted text-text-primary" aria-label="Batch">
                  {exportableBatches.map(b => (
                    <option key={String(b.id)} value={String(b.id)}>{b.name}{b.status === 'Completed' ? ' (closed)' : ''}</option>
                  ))}
                  <option value="all">Whole farm</option>
                </select>
                <select value={dateRange} onChange={e => setDateRange(e.target.value as DateRangeOption)} className="w-full p-3 border border-border rounded-lg bg-muted text-text-primary" aria-label="Date range">
                  {DATE_RANGE_OPTIONS.map(o => <option key={o} value={o}>{o === 'Entire Batch' ? 'All records' : o}</option>)}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-sm font-semibold text-text-secondary mb-2">2. Choose Format</label>
              <div className="grid grid-cols-2 gap-3">
                 <button onClick={() => setFormat('PDF')} className={`p-4 border-2 rounded-lg font-bold text-center ${format === 'PDF' ? 'border-primary text-primary bg-green-50 dark:bg-green-900/20' : 'border-border text-text-secondary bg-card'}`}>PDF Report</button>
                 <button onClick={() => setFormat('CSV')} className={`p-4 border-2 rounded-lg font-bold text-center ${format === 'CSV' ? 'border-primary text-primary bg-green-50 dark:bg-green-900/20' : 'border-border text-text-secondary bg-card'}`}>CSV Data</button>
              </div>
              <p className="text-xs text-text-secondary mt-2">PDF is best for showing a lender or buyer. CSV opens in Excel or Google Sheets.</p>
            </div>

            <div>
              <label className="block text-sm font-semibold text-text-secondary mb-2">3. Select Data to Include</label>
              <div className="space-y-2 bg-muted p-4 rounded-lg">
                <Checkbox name="production" label="Daily records & health notes" checked={dataToInclude.production} onChange={handleCheckboxChange} />
                {canSeeAnyMoney && <><Checkbox name="sales" label="Sales" checked={dataToInclude.sales} onChange={handleCheckboxChange} />
                <Checkbox name="expenses" label="Purchases & expenses" checked={dataToInclude.expenses} onChange={handleCheckboxChange} /></>}
                <Checkbox name="summary" label="Summary (incl. batch result if closed)" checked={dataToInclude.summary} onChange={handleCheckboxChange} />
              </div>
            </div>

            {error && <p className="text-sm text-danger font-medium">{error}</p>}

            <div className="pt-2">
              <button onClick={handleGenerate} disabled={isGenerating} className="w-full bg-primary text-white font-bold py-3 px-4 rounded-xl text-lg flex items-center justify-center gap-2 hover:bg-primary-600 active:bg-primary-700 transition-colors disabled:bg-gray-400 dark:disabled:bg-gray-600">
                {isGenerating ? 'Generating...' : 'GENERATE & DOWNLOAD'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

const Checkbox = ({ name, label, checked, onChange }: { name: string, label: string, checked: boolean, onChange: (e: React.ChangeEvent<HTMLInputElement>) => void }) => (
  <label className="flex items-center space-x-3 cursor-pointer">
    <input type="checkbox" name={name} checked={checked} onChange={onChange} className="h-5 w-5 rounded border-gray-300 dark:border-gray-600 text-primary focus:ring-primary bg-card dark:bg-muted" />
    <span className="text-text-primary">{label}</span>
  </label>
);

export default ExportDataModal;
