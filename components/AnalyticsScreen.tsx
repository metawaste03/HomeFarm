import React, { useState, useMemo, useEffect, useRef } from 'react';
import { Chart, ChartOptions } from 'chart.js/auto';
import { Screen, Theme } from '../App';
import { Farm } from './FarmManagementScreen';
import { Batch, Sector } from './BatchManagementScreen';
import { ChevronDownIcon, NairaIcon, ArrowTrendingUpIcon, FeedBagIcon, WarningIcon, DownloadIcon, StethoscopeIcon, PillIcon, FilterIcon, ChevronLeftIcon } from './icons';
import { ENABLED_SECTORS } from '../config/sectors';
import ExportDataModal from './ExportDataModal';
import AnalyticsProgressTracker from './AnalyticsProgressTracker';
import { useFarm } from '../contexts/FarmContext';
import { useSales } from '../contexts/SalesContext';
import { useBusiness } from '../contexts/BusinessContext';
import { dailyLogsService } from '../services/database';
import type { Tables } from '../types/database';

interface AnalyticsScreenProps {
    onNavigate: (screen: Screen) => void;
    farms: Farm[];
    batches: Batch[];
    activeSector: Sector;
    onSectorChange: (sector: Sector) => void;
    theme: Theme;
}

// Icon mapping for dynamic insight rendering
const iconMap: { [key: string]: React.FC<any> } = {
    NairaIcon,
    ArrowTrendingUpIcon,
    FeedBagIcon,
    WarningIcon,
};

// Industry Standard FCR Benchmarks
// Lower FCR = Better efficiency (less feed needed per unit of production)
const FCR_BENCHMARKS = {
    Layer: {
        excellent: { max: 5.5, label: 'Excellent' },  // kg feed per crate
        good: { max: 6.5, label: 'Good' },
        average: { max: 7.5, label: 'Average' },
        poor: { min: 7.5, label: 'Needs Improvement' }
    },
    Broiler: {
        excellent: { max: 1.5, label: 'Excellent' },  // kg feed per kg weight
        good: { max: 1.7, label: 'Good' },
        average: { max: 1.9, label: 'Average' },
        poor: { min: 1.9, label: 'Needs Improvement' }
    },
    Fish: {
        excellent: { max: 1.3, label: 'Excellent' },  // kg feed per kg fish (Tilapia/Catfish)
        good: { max: 1.5, label: 'Good' },
        average: { max: 1.8, label: 'Average' },
        poor: { min: 1.8, label: 'Needs Improvement' }
    }
};

// Helper function to evaluate FCR against industry standards
const evaluateFCR = (fcr: number, sector: Sector): { status: 'excellent' | 'good' | 'average' | 'poor'; label: string; color: string; explanation: string } => {
    const benchmarks = FCR_BENCHMARKS[sector];
    if (!benchmarks) {
        return { status: 'average', label: 'Average', color: 'text-yellow-500', explanation: '' };
    }

    if (fcr <= benchmarks.excellent.max) {
        return {
            status: 'excellent',
            label: benchmarks.excellent.label,
            color: 'text-green-500',
            explanation: 'Your feed efficiency is excellent! You\'re minimizing feed waste and maximizing production.'
        };
    } else if (fcr <= benchmarks.good.max) {
        return {
            status: 'good',
            label: benchmarks.good.label,
            color: 'text-green-500',
            explanation: 'Good feed efficiency. There\'s room for improvement, but you\'re performing well.'
        };
    } else if (fcr <= benchmarks.average.max) {
        return {
            status: 'average',
            label: benchmarks.average.label,
            color: 'text-yellow-500',
            explanation: 'Average feed efficiency. Consider reviewing feed management, storage, and feeding practices.'
        };
    } else {
        return {
            status: 'poor',
            label: benchmarks.poor.label,
            color: 'text-red-500',
            explanation: 'Feed efficiency needs improvement. High FCR increases costs. Check for feed waste, quality issues, or health problems.'
        };
    }
};


const AnalyticsScreen: React.FC<AnalyticsScreenProps> = ({ onNavigate, farms, batches, activeSector, onSectorChange, theme }) => {
    const { sales } = useSales();
    const { canSeeAnyMoney } = useFarm();
    const { inventoryItems } = useBusiness();
    const [dateRange, setDateRange] = useState('Last 30 Days');
    const [logs, setLogs] = useState<Tables<'daily_logs'>[]>([]);
    const [selectedBatchId, setSelectedBatchId] = useState<string | number | null>(null);
    const [viewMode, setViewMode] = useState<'summary' | 'charts' | 'health'>('summary');
    const [isExportModalOpen, setExportModalOpen] = useState(false);
    const [isFilterModalOpen, setIsFilterModalOpen] = useState(false);
    const [showProgressTracker, setShowProgressTracker] = useState(true);

    // Fetch daily logs from database
    useEffect(() => {
        const fetchLogs = async () => {
            if (farms.length === 0) return;

            try {
                const allLogs: Tables<'daily_logs'>[] = [];
                for (const farm of farms) {
                    const farmLogs = await dailyLogsService.list(String(farm.id));
                    allLogs.push(...farmLogs);
                }
                setLogs(allLogs);
            } catch (error) {
                console.error('Error fetching logs for analytics:', error);
            }
        };

        fetchLogs();
    }, [farms]);

    // Auto-select first batch when sector changes or when batches become available
    useEffect(() => {
        const sectorBatches = batches.filter(b => b.sector === activeSector);
        if (sectorBatches.length > 0 && !selectedBatchId) {
            setSelectedBatchId(sectorBatches[0].id);
        } else if (sectorBatches.length > 0 && selectedBatchId) {
            // Check if selected batch is still in current sector
            const batchInSector = sectorBatches.find(b => b.id === selectedBatchId);
            if (!batchInSector) {
                setSelectedBatchId(sectorBatches[0].id);
            }
        }
    }, [activeSector, batches]);

    // Calculate real data milestones
    const milestones = useMemo(() => {
        const batchCount = batches.filter(b => b.sector === activeSector).length;
        const salesCount = sales.filter(s => s.sector === activeSector).length;

        // Count actual logs for the active sector
        const sectorLogsCount = logs.filter(log => {
            const acts = log.activities as any;
            return acts?.sector === activeSector;
        }).length;

        // Count real expenses (purchases)
        const expenseCount = inventoryItems.reduce((count, item) =>
            count + item.transactions.filter(t => t.type === 'purchase').length, 0);

        return {
            batches: batchCount,
            dailyLogs: sectorLogsCount,
            expenses: expenseCount,
            sales: salesCount
        };
    }, [batches, sales, activeSector, inventoryItems, logs]);

    // Calculate Real Financials
    const realFinancials = useMemo(() => {
        const revenue = sales
            .filter(s => s.sector === activeSector)
            .reduce((sum, s) => sum + s.amount, 0);

        // Calculate total expenses from inventory purchases (Global for now as items aren't sector-specific)
        const expenses = inventoryItems.reduce((total, item) => {
            const itemExpenses = item.transactions
                .filter(t => t.type === 'purchase')
                .reduce((sum, t) => sum + (t.cost || 0), 0);
            return total + itemExpenses;
        }, 0);

        return { revenue, expenses };
    }, [sales, inventoryItems, activeSector]);

    // Check if all milestones are complete
    // Note: Sales is not required as FCR, mortality, production and other key metrics
    // are derived from daily logs and inventory, not sales
    const hasEnoughData = milestones.batches >= 1 &&
        milestones.dailyLogs >= 7 &&
        (!canSeeAnyMoney || milestones.expenses >= 2);

    const chartRefs = {
        incomeExpense: useRef<HTMLCanvasElement>(null),
        expenseBreakdown: useRef<HTMLCanvasElement>(null),
        kpi1: useRef<HTMLCanvasElement>(null),
        kpi2: useRef<HTMLCanvasElement>(null),
    };
    const chartInstances = useRef<{ [key: string]: Chart }>({});

    const sectorBatches = useMemo(() => batches.filter(b => b.sector === activeSector), [batches, activeSector]);

    const selectedBatch = useMemo(() => {
        if (!selectedBatchId) return null;
        return batches.find(b => b.id === selectedBatchId) || null;
    }, [selectedBatchId, batches]);

    // Filter logs by active sector (since we are fetching all logs if selectedBatchId is null)
    const sectorLogs = useMemo(() => {
        return logs.filter(log => {
            const acts = log.activities as any;
            return acts?.sector === activeSector;
        });
    }, [logs, activeSector]);

    const realChartData = useMemo(() => {
        // 1. Expense Breakdown from real inventory data
        const expensesByCategory: Record<string, number> = {};
        inventoryItems.forEach(item => {
            const itemCost = item.transactions
                .filter(t => t.type === 'purchase')
                .reduce((sum, t) => sum + (t.cost || 0), 0);
            if (itemCost > 0) {
                expensesByCategory[item.category] = (expensesByCategory[item.category] || 0) + itemCost;
            }
        });
        const expLabels = Object.keys(expensesByCategory);
        const expData = Object.values(expensesByCategory);
        const totalExpenses = expData.reduce((a, b) => a + b, 0);

        // 2. Log Data (KPIs) from real daily logs
        const sortedLogs = [...sectorLogs].sort((a, b) =>
            new Date(a.log_date).getTime() - new Date(b.log_date).getTime()
        );
        const kpiLabels = sortedLogs.map(l =>
            new Date(l.log_date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
        );

        const productionData = sortedLogs.map(l => {
            const acts = l.activities as any;
            // For Layers: egg collection total
            // For Broilers/Fish: average weight from weight samples (in grams)
            if (activeSector === 'Layer') {
                return acts?.eggCollection?.total || 0;
            } else {
                // For Broilers and Fish, use average weight from weight samples
                return acts?.weightSample?.averageWeightGrams || 0;
            }
        });

        const mortalityData = sortedLogs.map(l => {
            const acts = l.activities as any;
            return acts?.mortality || 0;
        });

        const feedData = sortedLogs.map(l => {
            const acts = l.activities as any;
            return acts?.feed?.kg || 0;
        });

        // 3. Calculate real totals
        const totalProduction = productionData.reduce((a, b) => a + b, 0);
        const totalMortality = mortalityData.reduce((a, b) => a + b, 0);
        const totalFeed = feedData.reduce((a, b) => a + b, 0);
        const avgProduction = productionData.length > 0 ? totalProduction / productionData.length : 0;

        // 4. Find biggest expense category
        let biggestExpense = { category: 'Unknown', percentage: 0 };
        if (expLabels.length > 0 && totalExpenses > 0) {
            const maxExpense = Math.max(...expData);
            const maxIndex = expData.indexOf(maxExpense);
            biggestExpense = {
                category: expLabels[maxIndex],
                percentage: Math.round((maxExpense / totalExpenses) * 100)
            };
        }

        // 5. Find peak production day
        let peakProduction = { value: 0, date: '' };
        if (productionData.length > 0) {
            const maxProd = Math.max(...productionData);
            const maxIndex = productionData.indexOf(maxProd);
            peakProduction = {
                value: maxProd,
                date: kpiLabels[maxIndex] || 'N/A'
            };
        }

        // 6. Generate dynamic insights based on real data
        const insights: Array<{ 
            icon: string; 
            title: string; 
            text: string;
            statusColor?: string;
            statusLabel?: string;
        }> = [];

        // Biggest Cost insight
        if (expLabels.length > 0) {
            insights.push({
                icon: 'NairaIcon',
                title: 'Biggest Cost',
                text: `${biggestExpense.category} was your primary expense, accounting for ${biggestExpense.percentage}% of your total costs (₦${totalExpenses.toLocaleString()}).`
            });
        } else {
            insights.push({
                icon: 'NairaIcon',
                title: 'Expense Tracking',
                text: 'Start tracking your expenses to see cost breakdowns here.'
            });
        }

        // Production insight
        if (totalProduction > 0) {
            let productionText = '';
            if (activeSector === 'Layer') {
                productionText = `Your highest production was ${peakProduction.value.toLocaleString()} eggs on ${peakProduction.date}. Average daily production: ${Math.round(avgProduction).toLocaleString()} eggs.`;
            } else if (activeSector === 'Broiler') {
                productionText = `Highest avg. weight recorded: ${peakProduction.value.toLocaleString()}g on ${peakProduction.date}. Current avg. weight: ${Math.round(avgProduction).toLocaleString()}g.`;
            } else if (activeSector === 'Fish') {
                productionText = `Highest avg. weight recorded: ${peakProduction.value.toLocaleString()}g on ${peakProduction.date}. Current avg. weight: ${Math.round(avgProduction).toLocaleString()}g.`;
            }
            insights.push({
                icon: 'ArrowTrendingUpIcon',
                title: 'Peak Production',
                text: productionText
            });
        } else if (activeSector === 'Layer') {
            insights.push({
                icon: 'ArrowTrendingUpIcon',
                title: 'Production Tracking',
                text: 'Log your daily egg collection to track production trends.'
            });
        } else if (activeSector === 'Broiler') {
            insights.push({
                icon: 'ArrowTrendingUpIcon',
                title: 'Weight Tracking',
                text: 'Log weight samples to track growth trends.'
            });
        } else if (activeSector === 'Fish') {
            insights.push({
                icon: 'ArrowTrendingUpIcon',
                title: 'Growth Tracking',
                text: 'Log weight samples to track fish growth.'
            });
        }

        // Feed insight with FCR calculation and industry benchmark comparison
        if (totalFeed > 0) {
            let fcrValue: number | null = null;
            let fcrUnit = '';
            
            if (activeSector === 'Layer' && totalProduction > 0) {
                // FCR for Layers: kg feed per crate of eggs (1 crate = 30 eggs)
                const cratesOfEggs = totalProduction / 30;
                fcrValue = cratesOfEggs > 0 ? totalFeed / cratesOfEggs : null;
                fcrUnit = 'kg feed per crate of eggs';
            } else if (activeSector === 'Broiler' && totalProduction > 0) {
                // FCR for Broilers: kg feed per kg weight gain
                const totalWeightKg = totalProduction / 1000;
                fcrValue = totalWeightKg > 0 ? totalFeed / totalWeightKg : null;
                fcrUnit = 'kg feed per kg weight gain';
            } else if (activeSector === 'Fish' && totalProduction > 0) {
                // FCR for Fish: kg feed per kg fish weight
                const totalWeightKg = totalProduction / 1000;
                fcrValue = totalWeightKg > 0 ? totalFeed / totalWeightKg : null;
                fcrUnit = 'kg feed per kg fish';
            }
            
            if (fcrValue !== null) {
                const fcrFormatted = fcrValue.toFixed(2);
                const evaluation = evaluateFCR(fcrValue, activeSector);
                insights.push({
                    icon: 'FeedBagIcon',
                    title: 'Feed Efficiency (FCR)',
                    text: `FCR: ${fcrFormatted} ${fcrUnit}. ${evaluation.explanation}`,
                    statusColor: evaluation.color,
                    statusLabel: evaluation.label
                });
            } else {
                insights.push({
                    icon: 'FeedBagIcon',
                    title: 'Feed Consumption',
                    text: `Total feed consumed: ${totalFeed.toLocaleString()} kg. Log production data to calculate FCR.`
                });
            }
        } else {
            insights.push({
                icon: 'FeedBagIcon',
                title: 'Feed Tracking',
                text: 'Log your daily feed consumption to track efficiency.'
            });
        }

        // Mortality insight
        if (totalMortality > 0) {
            insights.push({
                icon: 'WarningIcon',
                title: 'Mortality Report',
                text: `Total mortality recorded: ${totalMortality} birds. Monitor this closely and check for patterns in your logs.`
            });
        } else if (sortedLogs.length > 0) {
            insights.push({
                icon: 'WarningIcon',
                title: 'Health Status',
                text: 'No mortality recorded in your logs. Keep up the good work!'
            });
        }

        // 7. Income vs Expense real data (grouped by week)
        const weeklyIncome: number[] = [];
        const weeklyExpenses: number[] = [];
        const weekLabels: string[] = [];

        // Group sales by week
        const sectorSales = sales.filter(s => s.sector === activeSector);
        const now = new Date();
        for (let i = 3; i >= 0; i--) {
            const weekStart = new Date(now.getTime() - (i + 1) * 7 * 24 * 60 * 60 * 1000);
            const weekEnd = new Date(now.getTime() - i * 7 * 24 * 60 * 60 * 1000);

            const weekIncome = sectorSales
                .filter(s => {
                    const saleDate = new Date(s.date);
                    return saleDate >= weekStart && saleDate < weekEnd;
                })
                .reduce((sum, s) => sum + s.amount, 0);

            weeklyIncome.push(weekIncome);
            weekLabels.push(`Wk ${4 - i}`);
        }

        // Distribute total expenses across weeks (simplified)
        const weeklyExpenseAmount = totalExpenses / 4;
        for (let i = 0; i < 4; i++) {
            weeklyExpenses.push(weeklyExpenseAmount);
        }

        return {
            financials: realFinancials,
            incomeVsExpense: {
                labels: weekLabels,
                income: weeklyIncome,
                expenses: weeklyExpenses
            },
            expenseBreakdown: {
                labels: expLabels.length > 0 ? expLabels : ['No data'],
                data: expData.length > 0 ? expData : [1]
            },
            kpi1: {
                title: activeSector === 'Layer' ? 'Egg Production' : activeSector === 'Broiler' ? 'Weight Gain' : 'Fish Growth',
                labels: kpiLabels.length > 0 ? kpiLabels : ['No data'],
                data: productionData.length > 0 ? productionData : [0]
            },
            kpi2: {
                title: 'Mortality',
                labels: kpiLabels.length > 0 ? kpiLabels : ['No data'],
                data: mortalityData.length > 0 ? mortalityData : [0]
            },
            insights
        };
    }, [activeSector, sectorLogs, inventoryItems, sales, realFinancials]);

    const data = realChartData;

    useEffect(() => {
        if (viewMode !== 'charts') return;

        (Object.values(chartInstances.current) as Chart[]).forEach(chart => chart.destroy());
        chartInstances.current = {};

        if (!data || !selectedBatchId) return;

        const isDark = document.documentElement.classList.contains('dark');
        const gridColor = isDark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(0, 0, 0, 0.1)';
        const labelColor = isDark ? '#94a3b8' : '#64748b';

        const baseChartOptions: ChartOptions = {
            scales: { y: { grid: { color: gridColor }, ticks: { color: labelColor } }, x: { grid: { color: gridColor }, ticks: { color: labelColor } } },
            plugins: { legend: { labels: { color: labelColor } } }
        };

        const doughnutChartOptions: ChartOptions = { responsive: true, plugins: { legend: { position: 'bottom', labels: { color: labelColor } } } }

        const lineChartOptions: ChartOptions = { plugins: { legend: { display: false } }, scales: { y: { grid: { color: gridColor }, ticks: { color: labelColor } }, x: { grid: { color: gridColor }, ticks: { color: labelColor } } } }

        if (chartRefs.incomeExpense.current) {
            const ctx = chartRefs.incomeExpense.current.getContext('2d');
            if (ctx) {
                chartInstances.current.incomeExpense = new Chart(ctx, {
                    type: 'bar',
                    data: {
                        labels: data.incomeVsExpense.labels,
                        datasets: [
                            { label: 'Income', data: data.incomeVsExpense.income, backgroundColor: isDark ? '#4ade80' : '#22c55e' },
                            { label: 'Expenses', data: data.incomeVsExpense.expenses, backgroundColor: isDark ? '#f87171' : '#ef4444' }
                        ]
                    },
                    options: {
                        ...baseChartOptions,
                        scales: {
                            ...baseChartOptions.scales,
                            y: {
                                beginAtZero: true,
                                grid: { color: gridColor },
                                ticks: { color: labelColor }
                            }
                        },
                        plugins: {
                            ...baseChartOptions.plugins,
                            legend: {
                                position: 'top',
                                labels: { color: labelColor }
                            }
                        }
                    }
                });
            }
        }

        if (chartRefs.expenseBreakdown.current) {
            const ctx = chartRefs.expenseBreakdown.current.getContext('2d');
            if (ctx) {
                const doughnutColors = isDark
                    ? ['#22c55e', '#fb923c', '#60a5fa', '#94a3b8']
                    : ['#16a34a', '#f97316', '#3b82f6', '#6b7280'];
                chartInstances.current.expenseBreakdown = new Chart(ctx, {
                    type: 'doughnut',
                    data: { labels: data.expenseBreakdown.labels, datasets: [{ data: data.expenseBreakdown.data, backgroundColor: doughnutColors, borderWidth: 0 }] },
                    options: doughnutChartOptions
                });
            }
        }

        if (chartRefs.kpi1.current) {
            const ctx = chartRefs.kpi1.current.getContext('2d');
            if (ctx) {
                chartInstances.current.kpi1 = new Chart(ctx, {
                    type: 'line',
                    data: {
                        labels: data.kpi1.labels,
                        datasets: [{
                            label: data.kpi1.title, data: data.kpi1.data,
                            borderColor: isDark ? '#4ade80' : '#15803d',
                            tension: 0.1, fill: true, backgroundColor: isDark ? 'rgba(74, 222, 128, 0.1)' : 'rgba(22, 163, 74, 0.1)'
                        }]
                    },
                    options: lineChartOptions
                });
            }
        }

        if (chartRefs.kpi2.current) {
            const ctx = chartRefs.kpi2.current.getContext('2d');
            if (ctx) {
                chartInstances.current.kpi2 = new Chart(ctx, {
                    type: 'line',
                    data: {
                        labels: data.kpi2.labels,
                        datasets: [{ label: data.kpi2.title, data: data.kpi2.data, borderColor: isDark ? '#fb923c' : '#f97316', tension: 0.1 }]
                    },
                    options: lineChartOptions
                });
            }
        }

        return () => {
            (Object.values(chartInstances.current) as Chart[]).forEach(chart => chart.destroy());
        };

    }, [activeSector, selectedBatchId, dateRange, data, viewMode, theme]);

    const SectorTab: React.FC<{ sector: Sector, label: string }> = ({ sector, label }) => (
        <button
            onClick={() => onSectorChange(sector)}
            className={`px-4 py-2 text-sm font-bold rounded-full transition-colors duration-200 w-full ${activeSector === sector ? 'bg-primary text-white shadow' : 'bg-muted text-text-secondary hover:bg-border'
                }`}
        >
            {label}
        </button>
    );

    const FinancialCard: React.FC<{ label: string; value: number; isProfit?: boolean; }> = ({ label, value, isProfit }) => {
        const valueColor = isProfit ? (value >= 0 ? 'text-green-500' : 'text-danger') : 'text-text-primary';
        return (
            <div className="flex flex-col text-center bg-card p-3 rounded-lg justify-center">
                <p className="text-xs text-text-secondary font-bold uppercase">{label}</p>
                <p className={`text-xl md:text-2xl font-bold ${valueColor} break-words`}>{new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN', minimumFractionDigits: 0 }).format(value)}</p>
            </div>
        )
    };

    const ChartCard: React.FC<{ title: string; subTitle?: string; children: React.ReactNode }> = ({ title, subTitle, children }) => (
        <div className="bg-card p-4 rounded-xl shadow-sm">
            <h3 className="font-bold text-lg text-text-primary">{title}</h3>
            {subTitle && <p className="text-sm text-text-secondary mb-2">{subTitle}</p>}
            {children}
        </div>
    );

    const InsightCard: React.FC<{ 
        icon: React.ReactNode; 
        title: string; 
        text: string;
        statusColor?: string;
        statusLabel?: string;
    }> = ({ icon, title, text, statusColor, statusLabel }) => (
        <div className="bg-card p-4 rounded-xl shadow-sm flex items-start gap-4">
            <div className="flex-shrink-0 bg-green-100 dark:bg-green-900/50 text-primary p-3 rounded-full">
                {icon}
            </div>
            <div className="flex-1">
                <div className="flex items-center gap-2 mb-1">
                    <h4 className="font-bold text-text-primary">{title}</h4>
                    {statusLabel && statusColor && (
                        <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${statusColor.replace('text-', 'bg-').replace('500', '100')} dark:${statusColor.replace('text-', 'bg-').replace('500', '900/30')} ${statusColor}`}>
                            {statusLabel}
                        </span>
                    )}
                </div>
                <p className="text-sm text-text-secondary">{text}</p>
            </div>
        </div>
    );

    const ViewToggle: React.FC<{}> = () => (
        <div className="flex justify-center p-1 bg-muted rounded-full">
            <button
                onClick={() => setViewMode('summary')}
                className={`flex-1 px-2 py-2 text-xs md:text-sm font-bold rounded-full transition-colors ${viewMode === 'summary' ? 'bg-card text-primary shadow' : 'text-text-secondary'}`}
            >
                Summary
            </button>
            <button
                onClick={() => setViewMode('charts')}
                className={`flex-1 px-2 py-2 text-xs md:text-sm font-bold rounded-full transition-colors ${viewMode === 'charts' ? 'bg-card text-primary shadow' : 'text-text-secondary'}`}
            >
                Charts
            </button>
            <button
                onClick={() => setViewMode('health')}
                className={`flex-1 px-2 py-2 text-xs md:text-sm font-bold rounded-full transition-colors ${viewMode === 'health' ? 'bg-card text-primary shadow' : 'text-text-secondary'}`}
            >
                Health
            </button>
        </div>
    );

    // Show progress tracker if not enough data
    if (!hasEnoughData && showProgressTracker && !(milestones.batches >= 1 && !canSeeAnyMoney)) {
        return (
            <AnalyticsProgressTracker
                batches={milestones.batches}
                dailyLogs={milestones.dailyLogs}
                expenses={milestones.expenses}
                sales={milestones.sales}
                onAllComplete={() => setShowProgressTracker(false)}
            />
        );
    }

    return (
        <div className="bg-background min-h-screen">
            <header className="bg-card p-4 pt-6 shadow-sm sticky top-0 z-10 space-y-4">
                <div className="flex justify-between items-center">
                    <div className="flex items-center gap-2">
                        <button onClick={() => onNavigate('dashboard')} aria-label="Go back" className="p-2 -ml-2 text-text-secondary hover:text-primary rounded-full">
                            <ChevronLeftIcon className="w-6 h-6" />
                        </button>
                        <h1 className="text-2xl font-bold text-text-primary">Detailed Analytics</h1>
                    </div>
                    <div className="flex items-center gap-2">
                        <button onClick={() => setIsFilterModalOpen(true)} className="p-2 text-text-secondary hover:text-primary rounded-full flex items-center gap-1 font-semibold text-sm bg-muted">
                            <FilterIcon className="w-5 h-5" />
                            Filters
                        </button>
                        <button onClick={() => setExportModalOpen(true)} className="p-2 text-text-secondary hover:text-primary rounded-full" aria-label="Export Data">
                            <DownloadIcon className="w-6 h-6" />
                        </button>
                    </div>
                </div>

                <div className="bg-muted p-1 rounded-full flex gap-1">
                    {ENABLED_SECTORS.map(s => <SectorTab key={s.id} sector={s.id} label={s.label} />)}
                </div>
            </header>

            <div className="p-4 space-y-4">
                {selectedBatchId && data ? (
                    <>
                        {canSeeAnyMoney && <div className="grid grid-cols-3 gap-2">
                            <FinancialCard label="Total Revenue" value={realFinancials.revenue} />
                            <FinancialCard label="Total Expenses" value={realFinancials.expenses} />
                            <FinancialCard label="Net Profit" value={realFinancials.revenue - realFinancials.expenses} isProfit />
                        </div>}

                        <ViewToggle />

                        {viewMode === 'summary' && (
                            <div className="space-y-3 animate-fade-in pt-2">
                                {data.insights.filter(i => canSeeAnyMoney || i.icon !== 'NairaIcon').map((insight, index) => {
                                    const IconComponent = iconMap[insight.icon];
                                    return IconComponent ? (
                                        <InsightCard
                                            key={index}
                                            icon={<IconComponent className="w-6 h-6" />}
                                            title={insight.title}
                                            text={insight.text}
                                            statusColor={insight.statusColor}
                                            statusLabel={insight.statusLabel}
                                        />
                                    ) : null;
                                })}
                            </div>
                        )}

                        {viewMode === 'charts' && (
                            <div className="space-y-4 animate-fade-in pt-2">
                                {canSeeAnyMoney && <ChartCard title="Income vs. Expenses" subTitle="When did my investment start paying off?">
                                    <canvas ref={chartRefs.incomeExpense}></canvas>
                                </ChartCard>}

                                <div className="grid md:grid-cols-2 gap-4">
                                    {canSeeAnyMoney && <ChartCard title="Expense Breakdown" subTitle="What did I spend my money on?">
                                        <canvas ref={chartRefs.expenseBreakdown}></canvas>
                                    </ChartCard>}

                                    <div className="space-y-4">
                                        <ChartCard title={data.kpi1.title}>
                                            <canvas ref={chartRefs.kpi1}></canvas>
                                        </ChartCard>
                                        <ChartCard title={data.kpi2.title}>
                                            <canvas ref={chartRefs.kpi2}></canvas>
                                        </ChartCard>
                                    </div>
                                </div>
                            </div>
                        )}

                        {viewMode === 'health' && (
                            <div className="space-y-4 animate-fade-in pt-2">
                                <h3 className="text-lg font-bold text-text-primary px-1">Health & Treatment History</h3>
                                {sectorLogs.length > 0 ? (
                                    sectorLogs
                                        .filter(log => {
                                            const acts = log.activities as any;
                                            return acts?.health || acts?.medication || acts?.symptoms;
                                        })
                                        .slice(0, 5)
                                        .map(log => {
                                            const acts = log.activities as any;
                                            return (
                                                <div key={log.id} className="bg-card rounded-xl shadow-sm overflow-hidden border-l-4 border-primary">
                                                    <div className="p-4">
                                                        <div className="flex justify-between items-start mb-3">
                                                            <div>
                                                                <p className="font-bold text-text-primary">
                                                                    {new Date(log.log_date).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}
                                                                </p>
                                                                <p className="text-xs text-text-secondary">From daily log</p>
                                                            </div>
                                                        </div>
                                                        {acts?.health && (
                                                            <p className="text-sm text-text-secondary mb-2">
                                                                <span className="font-medium">Health Notes:</span> {acts.health}
                                                            </p>
                                                        )}
                                                        {acts?.notes && (
                                                            <p className="text-sm text-text-secondary italic">"{acts.notes}"</p>
                                                        )}
                                                    </div>
                                                </div>
                                            );
                                        })
                                ) : (
                                    <div className="bg-card rounded-xl p-6 text-center">
                                        <p className="text-text-secondary">No health logs recorded yet.</p>
                                        <p className="text-sm text-text-secondary mt-2">
                                            Health observations from your daily logs will appear here.
                                        </p>
                                    </div>
                                )}
                            </div>
                        )}
                    </>
                ) : (
                    <div className="text-center py-10">
                        <p className="text-text-secondary">Select a batch to view its analytics.</p>
                    </div>
                )}
            </div>

            {isExportModalOpen && selectedBatch && (
                <ExportDataModal
                    onClose={() => setExportModalOpen(false)}
                    initialBatch={selectedBatch}
                    initialDateRange={dateRange}
                />
            )}
            {isFilterModalOpen && (
                <div className="fixed inset-0 bg-black/50 z-40" onClick={() => setIsFilterModalOpen(false)}>
                    <div
                        className="absolute top-0 right-0 bottom-0 bg-card w-full max-w-sm p-6 shadow-lg animate-slide-in-right"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <h3 className="text-xl font-bold text-text-primary mb-6">Filters</h3>
                        <div className="space-y-4">
                            <div>
                                <label className="block text-sm font-semibold text-text-secondary mb-1">Select Batch</label>
                                <div className="relative">
                                    <select
                                        aria-label="Select Batch"
                                        value={selectedBatchId || ''}
                                        onChange={(e) => setSelectedBatchId(e.target.value)}
                                        className="w-full text-left bg-muted p-3 rounded-lg font-semibold text-primary appearance-none"
                                    >
                                        {sectorBatches.length > 0 ? sectorBatches.map(batch => (
                                            <option key={batch.id} value={batch.id}>{batch.name}</option>
                                        )) : <option disabled>No batches in this sector</option>}
                                    </select>
                                    <ChevronDownIcon className="w-5 h-5 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-text-secondary" />
                                </div>
                            </div>
                            <div>
                                <label className="block text-sm font-semibold text-text-secondary mb-1">Select Date Range</label>
                                <div className="relative">
                                    <select
                                        aria-label="Select Date Range"
                                        value={dateRange}
                                        onChange={(e) => setDateRange(e.target.value)}
                                        className="w-full text-left bg-muted p-3 rounded-lg font-semibold text-primary appearance-none"
                                    >
                                        <option>Last 30 Days</option>
                                        <option>This Week</option>
                                        <option>This Month</option>
                                        <option>Entire Batch</option>
                                    </select>
                                    <ChevronDownIcon className="w-5 h-5 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-text-secondary" />
                                </div>
                            </div>
                        </div>
                        <div className="mt-8">
                            <button onClick={() => setIsFilterModalOpen(false)} className="w-full bg-primary text-white font-bold py-3 rounded-lg">
                                Apply Filters
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default AnalyticsScreen;