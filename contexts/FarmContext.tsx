import React, { createContext, useContext, useState, useEffect, ReactNode, useCallback } from 'react';
import { farmsService, batchesService } from '../services/database';
import { teamService, type FarmAccess, type FarmRole } from '../services/team';
import { useAuth } from './AuthContext';
import type { Tables, BatchEndReason } from '../types/database';

import type { Sector } from '../types/database';
export type { Sector };

// Extended types that include farm name for backwards compatibility
// ID is string | number to support both legacy components (number) and Supabase (UUID string)
export interface Farm {
  id: string | number;
  name: string;
  location?: string;
  // What the signed-in person may do here (the database enforces it)
  role?: FarmRole;
  isMainOwner?: boolean; // co-owners have role 'owner' without this
  canSeeMoney?: boolean;
  workerEditMinutes?: number | null;
}

export interface Batch {
  id: string | number;
  name: string;
  farm: string; // Farm name for backwards compatibility
  farmId?: string; // Farm UUID for database (optional for backwards compat)
  status: 'Active' | 'Completed';
  stockCount: number;
  age: string;
  sector: Sector;
  scheduleId?: string;
  startDate?: string;
  closeout?: BatchCloseout;
}

// Recorded when a batch ends (sold, culled, ...)
export interface BatchCloseout {
  endDate: string;
  endReason: BatchEndReason;
  birdsSold: number;
  // Missing for people who may not see money
  saleRevenue?: number;
  totalCosts?: number;
  liveWeightKg?: number;
}

interface FarmContextType {
  farms: Farm[]; // farms the person owns or manages
  workerFarms: FarmAccess[]; // farms where the person is a worker (they get WorkerScreen)
  canSeeMoney: (farmId: string | number | null | undefined) => boolean;
  canSeeAnyMoney: boolean;
  batches: Batch[];
  activeFarm: Farm | null;
  activeBatch: Batch | null;
  kpiData: any;
  loading: boolean;
  error: string | null;
  setActiveFarm: React.Dispatch<React.SetStateAction<Farm | null>>;
  setActiveBatch: React.Dispatch<React.SetStateAction<Batch | null>>;
  setKpiData: React.Dispatch<React.SetStateAction<any>>;
  addFarm: (farm: Omit<Farm, 'id'>) => Promise<void>;
  updateFarm: (farm: Farm) => Promise<void>;
  deleteFarm: (id: string | number) => Promise<void>;
  addBatch: (batch: Omit<Batch, 'id'>) => Promise<void>;
  updateBatch: (batch: Batch) => Promise<void>;
  deleteBatch: (id: string | number) => Promise<void>;
  closeBatch: (id: string | number, closeout: BatchCloseout) => Promise<void>;
  refreshData: () => Promise<void>;
}

const FarmContext = createContext<FarmContextType | undefined>(undefined);

// Helper to convert database farm to app farm
const dbFarmToAppFarm = (dbFarm: Tables<'farms'>, access?: FarmAccess): Farm => ({
  id: dbFarm.id,
  name: dbFarm.name,
  location: dbFarm.location || undefined,
  role: access?.role,
  isMainOwner: access?.is_main,
  canSeeMoney: access?.can_see_money ?? false,
  workerEditMinutes: access?.worker_edit_minutes ?? null,
});

// Helper to convert database batch to app batch
type DbBatch = Tables<'batches'> & { batch_finances?: { sale_revenue: number | null; total_costs: number | null } | null };
const money = (v: number | null | undefined) => v === null || v === undefined ? undefined : Number(v);
const dbBatchToAppBatch = (dbBatch: DbBatch, farmName: string): Batch => ({
  id: dbBatch.id,
  name: dbBatch.name,
  farm: farmName,
  farmId: dbBatch.farm_id,
  status: dbBatch.status as 'Active' | 'Completed',
  stockCount: dbBatch.stock_count,
  age: dbBatch.age || '',
  sector: dbBatch.sector as Sector,
  scheduleId: dbBatch.schedule_id || undefined,
  startDate: dbBatch.start_date || undefined,
  closeout: dbBatch.end_date ? {
    endDate: dbBatch.end_date,
    endReason: (dbBatch.end_reason || 'other') as BatchEndReason,
    birdsSold: Number(dbBatch.birds_sold) || 0,
    saleRevenue: money(dbBatch.batch_finances?.sale_revenue),
    totalCosts: money(dbBatch.batch_finances?.total_costs),
    liveWeightKg: dbBatch.live_weight_kg != null ? Number(dbBatch.live_weight_kg) : undefined,
  } : undefined,
});

export const FarmProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const { user } = useAuth();
  const [farms, setFarms] = useState<Farm[]>([]);
  const [workerFarms, setWorkerFarms] = useState<FarmAccess[]>([]);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [activeFarm, setActiveFarm] = useState<Farm | null>(null);
  const [activeBatch, setActiveBatch] = useState<Batch | null>(null);
  const [kpiData, setKpiData] = useState<any>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Fetch all data from Supabase
  const refreshData = useCallback(async () => {
    if (!user) {
      setFarms([]);
      setWorkerFarms([]);
      setBatches([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      // Fetch farms
      const [allFarms, access] = await Promise.all([farmsService.list(), teamService.myFarms()]);
      const accessTo = new Map(access.map(a => [a.id, a]));
      const dbFarms = allFarms.filter(f => ['owner', 'manager'].includes(accessTo.get(f.id)?.role || ''));
      setFarms(dbFarms.map(f => dbFarmToAppFarm(f, accessTo.get(f.id))));
      setWorkerFarms(access.filter(a => a.role === 'worker'));

      // Create farm name lookup
      const farmNameMap = new Map(dbFarms.map(f => [f.id, f.name]));

      // Fetch batches
      const dbBatches = await batchesService.list();
      const appBatches = dbBatches.filter(b => farmNameMap.has(b.farm_id)).map(b =>
        dbBatchToAppBatch(b, farmNameMap.get(b.farm_id) || 'Unknown Farm')
      );
      setBatches(appBatches);
    } catch (err) {
      console.error('Error fetching farm data:', err);
      setError('Failed to load farm data. Please try again.');
    } finally {
      setLoading(false);
    }
  }, [user]);

  // Load data on mount and when user changes
  useEffect(() => {
    refreshData();
  }, [refreshData]);

  const addFarm = async (farm: Omit<Farm, 'id'>) => {
    if (!user) return;

    try {
      const newFarm = await farmsService.create({
        name: farm.name,
        location: farm.location || null,
        owner_id: user.id,
      });
      setFarms(prev => [{ ...dbFarmToAppFarm(newFarm), role: 'owner', isMainOwner: true, canSeeMoney: true }, ...prev]);
    } catch (err: any) {
      console.error('Error adding farm:', err);
      console.error('Error details:', JSON.stringify(err, null, 2));
      console.error('User ID:', user.id);
      throw err;
    }
  };

  const updateFarm = async (updatedFarm: Farm) => {
    try {
      await farmsService.update(String(updatedFarm.id), {
        name: updatedFarm.name,
        location: updatedFarm.location || null,
      });
      setFarms(prev => prev.map(f => f.id === updatedFarm.id ? { ...f, ...updatedFarm } : f));
    } catch (err) {
      console.error('Error updating farm:', err);
      throw err;
    }
  };

  const deleteFarm = async (id: string | number) => {
    try {
      await farmsService.delete(String(id));
      const farmToDelete = farms.find(f => f.id === id);
      setFarms(prev => prev.filter(f => f.id !== id));
      // Also remove batches associated with this farm
      if (farmToDelete) {
        setBatches(prev => prev.filter(b => b.farm !== farmToDelete.name));
      }
    } catch (err) {
      console.error('Error deleting farm:', err);
      throw err;
    }
  };

  const addBatch = async (batch: Omit<Batch, 'id'>) => {
    if (!user) return;

    // Find farm ID from farm name
    const farm = farms.find(f => f.name === batch.farm);
    if (!farm) {
      throw new Error('Farm not found');
    }

    try {
      const newBatch = await batchesService.create({
        farm_id: String(farm.id),
        name: batch.name,
        sector: batch.sector,
        status: batch.status,
        stock_count: batch.stockCount,
        age: batch.age || null,
        schedule_id: batch.scheduleId || null,
        start_date: batch.startDate || null,
      });
      setBatches(prev => [dbBatchToAppBatch(newBatch, batch.farm), ...prev]);
    } catch (err) {
      console.error('Error adding batch:', err);
      throw err;
    }
  };

  const updateBatch = async (updatedBatch: Batch) => {
    try {
      await batchesService.update(String(updatedBatch.id), {
        name: updatedBatch.name,
        sector: updatedBatch.sector,
        status: updatedBatch.status,
        stock_count: updatedBatch.stockCount,
        age: updatedBatch.age || null,
        schedule_id: updatedBatch.scheduleId || null,
        start_date: updatedBatch.startDate || null,
      });
      setBatches(prev => prev.map(b => b.id === updatedBatch.id ? updatedBatch : b));
    } catch (err) {
      console.error('Error updating batch:', err);
      throw err;
    }
  };

  const deleteBatch = async (id: string | number) => {
    try {
      await batchesService.delete(String(id));
      setBatches(prev => prev.filter(b => b.id !== id));
    } catch (err) {
      console.error('Error deleting batch:', err);
      throw err;
    }
  };

  const closeBatch = async (id: string | number, closeout: BatchCloseout) => {
    try {
      await batchesService.update(String(id), {
        status: 'Completed',
        end_date: closeout.endDate,
        end_reason: closeout.endReason,
        birds_sold: closeout.birdsSold,
        sale_revenue: closeout.saleRevenue ?? null,
        total_costs: closeout.totalCosts ?? null,
        live_weight_kg: closeout.liveWeightKg ?? null,
        closed_at: new Date().toISOString(),
      });
      setBatches(prev => prev.map(b => b.id === id ? { ...b, status: 'Completed', closeout } : b));
    } catch (err) {
      console.error('Error closing batch:', err);
      throw err;
    }
  };

  const canSeeMoney = (farmId: string | number | null | undefined) =>
    !!farms.find(f => String(f.id) === String(farmId))?.canSeeMoney;

  return (
    <FarmContext.Provider value={{
      farms,
      workerFarms,
      canSeeMoney,
      canSeeAnyMoney: farms.some(f => f.canSeeMoney),
      batches,
      activeFarm,
      activeBatch,
      kpiData,
      loading,
      error,
      setActiveFarm,
      setActiveBatch,
      setKpiData,
      addFarm,
      updateFarm,
      deleteFarm,
      addBatch,
      updateBatch,
      deleteBatch,
      closeBatch,
      refreshData,
    }}>
      {children}
    </FarmContext.Provider>
  );
};

export const useFarm = () => {
  const context = useContext(FarmContext);
  if (context === undefined) {
    throw new Error('useFarm must be used within a FarmProvider');
  }
  return context;
};
