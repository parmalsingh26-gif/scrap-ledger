import { useState, useEffect } from 'react';
import {
  addToOfflineQueue,
  saveToCache,
  getFromCache,
  applyPendingQueueToCache,
  getOfflineQueue,
  removeFromOfflineQueue
} from './offlineSync';
import { API_BASE, getAuthHeaders } from '../lib/apiClient';
export interface Category {
  id?: number;
  name: string;
  bgColor: string;
  hasRedBand: boolean;
}

export interface Unit {
  id?: number;
  name: string;
}

export interface Item {
  id?: number;
  name: string;
  categoryId: number;
  hsnCode?: string;
}

export interface FirmMaster {
  id?: number;
  name: string;
}

export interface InwardEntry {
  id?: number;
  itemId: number;
  quantity: number;
  unitId: number;
  date: string;
  lotNumber?: string;
  machineType?: 'MG' | 'BG';
  coverType?: 'RC' | 'FC';
  rcCount?: number;
  fcCount?: number;
  weightPerNos?: number;
  valueMode?: 'weight' | 'nos' | 'volume' | 'manual';
  rate?: number;
  totalValue?: number;
}

export interface DeliverySlot {
  date: string;       // delivery date (YYYY-MM-DD)
  quantity: number;   // quantity delivered on this date
  isFinal: boolean;   // kya ye final (last) delivery hai
}

export interface OutwardEntry {
  id?: number;
  itemId: number;
  lotNumber: string;
  hsnCode: string;
  quantity: number;
  unitId: number;
  firmName: string;
  dateLotApplied?: string;
  dateSold: string;
  dateDelivered: string;      // backward compat — first or only delivery date
  deliveries?: DeliverySlot[]; // NEW: multiple partial deliveries
  weightPerNos?: number;
  rcCount?: number;
  fcCount?: number;
  rate?: number;
  gstRate?: number;
  tcsApplied?: boolean;
  totalAmount?: number;
}

export interface InventoryBalance {
  itemId: number;
  approxBalance: number;
  unitId: number;
}

// ========== BVP Scrap Position Interfaces ==========
export interface BvpScrapEntry {
  id: string;
  session: string;
  date_from: string;
  date_to: string;
  type: string;
  desc: string;
  qty_nos: string | number;
  qty_sets: string | number;
  wt_wta: number;
  wt_tb: number;
  wt_ms: number;
  wt_nf: number;
  wt_other: number;
  wt_total: number;
  lot: string;
  party: string;
  rate: number;
  amount: number;
  remarks: string;
}

export interface BvpCoachEntry {
  id: string;
  session: string;
  sr: number | string;
  coach_no: string;
  code: string;
  cat: string;
  age: string;
  cond_by: string;
  tare: string | number;
  seats: string | number;
  berths: string | number;
  cost: string | number;
  rso: string;
  rso_date: string;
  offer_date: string;
  auc1: string;
  auc2: string;
  sale_order: string;
  sale_date: string;
  purchaser: string;
  del_from: string;
  del_to: string;
  sale_amt: string | number;
  status: string;
  remarks: string;
}

export interface BvpSurveyEntry {
  id: string;
  session: string;
  lot: string;
  location: string;
  desc: string;
  qty: number;
  unit: string;
  wt: number;
  offer_date: string;
  bid: number;
  purchaser: string;
  status: string;
  category: string;
  remarks: string;
}

export interface BvpMpEntry {
  id: string;
  session: string;
  date: string;
  month: string;
  item: string;
  qty: number;
  wt: number;
  location: string;
  cond_by: string;
  lot: string;
  party: string;
  rate: number;
  amount: number;
  status: string;
  remarks: string;
}

export interface BvpMonthlyManualEntry {
  id: string; // e.g. "2024-25_04" for April 2024
  session: string;
  month: string; // "04", "05", etc.
  ferrous: number;
  wta: number;
  nf: number;
  misc: number;
  mp_mt: number;
  rs_f: number;
  rs_w: number;
  rs_nf: number;
  rs_m: number;
  mp_rs: number;
}

const listeners = new Set<() => void>();
// In-flight GET deduplication & short memory cache per endpoint
const inflightGets = new Map<string, Promise<any>>();
const memoryCache = new Map<string, { data: any; ts: number }>();
const MEMORY_TTL_MS = 15_000;

function getResourceBase(endpoint: string): string {
  const clean = endpoint.split('?')[0];
  const parts = clean.split('/').filter(Boolean);
  return parts.length ? `/${parts[0]}` : clean;
}

export const invalidateCache = (endpoint?: string) => {
  if (!endpoint) {
    memoryCache.clear();
    return;
  }
  const base = getResourceBase(endpoint);
  for (const key of memoryCache.keys()) {
    if (key === base || key.startsWith(base + '/') || key.startsWith(base + '?')) {
      memoryCache.delete(key);
    }
  }
};

export const notifyChange = (endpoint?: string) => {
  invalidateCache(endpoint);
  listeners.forEach(l => l());
};

export const processOfflineQueue = async () => {
  if (!navigator.onLine) return;
  const queue = getOfflineQueue();
  if (queue.length === 0) return;

  window.dispatchEvent(new Event('offline-sync-started'));

  for (const req of queue) {
    try {
      const res = await fetch(`${API_BASE}${req.endpoint}`, {
        method: req.method,
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: req.body ? JSON.stringify(req.body) : undefined
      });
      // Only remove from queue if server succeeded (2xx) or client sent permanent 4xx error
      if (res.ok || (res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 429)) {
        removeFromOfflineQueue(req.id);
      } else {
        console.warn(`Offline sync retryable status ${res.status} for`, req.endpoint);
      }
    } catch (e) {
      console.error('Failed to sync offline request', req, e);
      if (!navigator.onLine) break;
    }
  }

  window.dispatchEvent(new Event('offline-sync-finished'));
  notifyChange();
};

window.addEventListener('online', processOfflineQueue);

async function apiFetch(endpoint: string, options?: RequestInit) {
  const method = (options?.method || 'GET').toUpperCase();

  if (!navigator.onLine) {
    if (method === 'GET') {
      const cached = getFromCache(endpoint);
      if (cached) return applyPendingQueueToCache(endpoint, cached);
      throw new Error('Offline and no cache available');
    } else {
      const req = addToOfflineQueue(endpoint, method, options?.body);
      notifyChange(endpoint);
      let parsedBody: any = {};
      try { parsedBody = JSON.parse((options?.body as string) || '{}'); } catch { parsedBody = {}; }
      return { id: req.tempNumericId ?? req.id, ...parsedBody, _isPending: true };
    }
  }

  // Deduplicate concurrent GETs and serve warm memory cache
  if (method === 'GET') {
    const cachedMem = memoryCache.get(endpoint);
    if (cachedMem && Date.now() - cachedMem.ts < MEMORY_TTL_MS) {
      return applyPendingQueueToCache(endpoint, cachedMem.data);
    }
    const existingPromise = inflightGets.get(endpoint);
    if (existingPromise) return existingPromise;
  }

  const run = (async () => {
    try {
      const res = await fetch(`${API_BASE}${endpoint}`, {
        ...options,
        headers: getAuthHeaders({
          'Content-Type': 'application/json',
          ...(options?.headers as Record<string, string> | undefined)
        })
      });

      if (!res.ok) {
        const text = await res.text();
        throw new Error(`API Error ${res.status}: ${text}`);
      }

      const data = await res.json();

      if (method === 'GET') {
        memoryCache.set(endpoint, { data, ts: Date.now() });
        saveToCache(endpoint, data);
        return applyPendingQueueToCache(endpoint, data);
      } else {
        notifyChange(endpoint);
      }
      return data;
    } catch (err: any) {
      if (err.message === 'Failed to fetch' || err.name === 'TypeError') {
        if (method === 'GET') {
          const cached = getFromCache(endpoint);
          if (cached) return applyPendingQueueToCache(endpoint, cached);
        } else {
          const req = addToOfflineQueue(endpoint, method, options?.body);
          notifyChange(endpoint);
          let parsedBody: any = {};
          try { parsedBody = JSON.parse((options?.body as string) || '{}'); } catch { parsedBody = {}; }
          return { id: req.tempNumericId ?? req.id, ...parsedBody, _isPending: true };
        }
      }
      throw err;
    } finally {
      if (method === 'GET') inflightGets.delete(endpoint);
    }
  })();

  if (method === 'GET') inflightGets.set(endpoint, run);
  return run;
}

export function useLiveQuery<T>(queryFn: () => Promise<T>, deps: any[] = []): T | undefined {
  const [data, setData] = useState<T | undefined>(undefined);
  
  useEffect(() => {
    let mounted = true;
    const fetchData = () => {
      queryFn().then(res => {
        if (mounted) setData(res);
      }).catch(console.error);
    };
    
    fetchData();
    listeners.add(fetchData);
    return () => {
      mounted = false;
      listeners.delete(fetchData);
    };
  }, deps);
  
  return data;
}

export const db = {
  categories: {
    toArray: (): Promise<Category[]> => apiFetch('/categories'),
    add: (data: any): Promise<Category> => apiFetch('/categories', { method: 'POST', body: JSON.stringify(data) }),
    clear: () => Promise.resolve(), // Used in import
    bulkAdd: (data: any[]) => Promise.all(data.map(d => db.categories.add(d)))
  },
  units: {
    toArray: (): Promise<Unit[]> => apiFetch('/units'),
    add: (data: any): Promise<Unit> => apiFetch('/units', { method: 'POST', body: JSON.stringify(data) }),
    delete: (id: number) => apiFetch(`/units/${id}`, { method: 'DELETE' }),
    clear: () => Promise.resolve(),
    bulkAdd: (data: any[]) => Promise.all(data.map(d => db.units.add(d)))
  },
  items: {
    toArray: (): Promise<Item[]> => apiFetch('/items'),
    add: (data: any): Promise<Item> => apiFetch('/items', { method: 'POST', body: JSON.stringify(data) }),
    delete: (id: number) => apiFetch(`/items/${id}`, { method: 'DELETE' }),
    update: (id: number, data: any) => apiFetch(`/items/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    clear: () => Promise.resolve(),
    bulkAdd: (data: any[]) => Promise.all(data.map(d => db.items.add(d)))
  },
  firmMasters: {
    toArray: (): Promise<FirmMaster[]> => apiFetch('/firmMasters'),
    add: (data: any): Promise<FirmMaster> => apiFetch('/firmMasters', { method: 'POST', body: JSON.stringify(data) }),
    delete: (id: number) => apiFetch(`/firmMasters/${id}`, { method: 'DELETE' }),
    clear: () => Promise.resolve(),
    bulkAdd: (data: any[]) => Promise.all(data.map(d => db.firmMasters.add(d)))
  },
  inwardEntries: {
    toArray: (): Promise<InwardEntry[]> => apiFetch('/inwardEntries'),
    add: (data: any): Promise<InwardEntry> => apiFetch('/inwardEntries', { method: 'POST', body: JSON.stringify(data) }),
    delete: (id: number) => apiFetch(`/inwardEntries/${id}`, { method: 'DELETE' }),
    update: (id: number, data: any) => apiFetch(`/inwardEntries/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    where: (field: string) => ({
      equals: (val: any) => ({
        toArray: () => db.inwardEntries.toArray().then(entries => entries.filter((e: any) => e[field] === val))
      })
    }),
    clear: () => Promise.resolve(),
    bulkAdd: (data: any[]) => Promise.all(data.map(d => db.inwardEntries.add(d)))
  },
  outwardEntries: {
    toArray: (): Promise<OutwardEntry[]> => apiFetch('/outwardEntries'),
    add: (data: any): Promise<OutwardEntry> => apiFetch('/outwardEntries', { method: 'POST', body: JSON.stringify(data) }),
    delete: (id: number) => apiFetch(`/outwardEntries/${id}`, { method: 'DELETE' }),
    update: (id: number, data: any) => apiFetch(`/outwardEntries/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    clear: () => Promise.resolve(),
    bulkAdd: (data: any[]) => Promise.all(data.map(d => db.outwardEntries.add(d)))
  },
  inventoryBalances: {
    toArray: (): Promise<InventoryBalance[]> => apiFetch('/inventoryBalances'),
    put: (data: any) => apiFetch(`/inventoryBalances/${data.itemId}`, { method: 'PUT', body: JSON.stringify(data) }),
    delete: (itemId: number) => apiFetch(`/inventoryBalances/${itemId}`, { method: 'DELETE' }),
    where: (field: string) => ({
      equals: (id: number) => ({
        delete: () => apiFetch(`/custom/inventoryBalancesByItem/${id}`, { method: 'DELETE' })
      })
    }),
    clear: () => Promise.resolve(),
    bulkAdd: (data: any[]) => Promise.all(data.map(d => db.inventoryBalances.put(d)))
  },
  // ========== BVP Scrap Position ==========
  bvpScrapEntries: {
    toArray: (): Promise<BvpScrapEntry[]> => apiFetch('/bvpScrapEntries'),
    add: (data: any): Promise<BvpScrapEntry> => apiFetch('/bvpScrapEntries', { method: 'POST', body: JSON.stringify(data) }),
    put: (data: any): Promise<BvpScrapEntry> => apiFetch('/bvpScrapEntries', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: string, data: any): Promise<BvpScrapEntry> => apiFetch(`/bvpScrapEntries/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    delete: (id: string) => apiFetch(`/bvpScrapEntries/${id}`, { method: 'DELETE' }),
  },
  bvpCoachEntries: {
    toArray: (): Promise<BvpCoachEntry[]> => apiFetch('/bvpCoachEntries'),
    add: (data: any): Promise<BvpCoachEntry> => apiFetch('/bvpCoachEntries', { method: 'POST', body: JSON.stringify(data) }),
    // ✅ FIX: update method added
    update: (id: string, data: any): Promise<BvpCoachEntry> => apiFetch(`/bvpCoachEntries/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    delete: (id: string) => apiFetch(`/bvpCoachEntries/${id}`, { method: 'DELETE' }),
  },
  bvpSurveyEntries: {
    toArray: (): Promise<BvpSurveyEntry[]> => apiFetch('/bvpSurveyEntries'),
    add: (data: any): Promise<BvpSurveyEntry> => apiFetch('/bvpSurveyEntries', { method: 'POST', body: JSON.stringify(data) }),
    delete: (id: string) => apiFetch(`/bvpSurveyEntries/${id}`, { method: 'DELETE' }),
  },
  bvpMpEntries: {
    toArray: (): Promise<BvpMpEntry[]> => apiFetch('/bvpMpEntries'),
    add: (data: any): Promise<BvpMpEntry> => apiFetch('/bvpMpEntries', { method: 'POST', body: JSON.stringify(data) }),
    delete: (id: string) => apiFetch(`/bvpMpEntries/${id}`, { method: 'DELETE' }),
  },
  bvpMonthlyManualEntries: {
    toArray: (): Promise<BvpMonthlyManualEntry[]> => apiFetch('/bvpMonthlyManualEntries'),
    add: (data: any): Promise<BvpMonthlyManualEntry> => apiFetch('/bvpMonthlyManualEntries', { method: 'POST', body: JSON.stringify(data) }),
    // ✅ FIX: update now correctly uses PUT /:id
    update: (id: string, data: any) => apiFetch(`/bvpMonthlyManualEntries/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    put: (data: any) => apiFetch(`/bvpMonthlyManualEntries`, { method: 'POST', body: JSON.stringify(data) }),
    delete: (id: string) => apiFetch(`/bvpMonthlyManualEntries/${id}`, { method: 'DELETE' }),
  },
  // ========== Batch Import & Management ==========
  bvpBatchImport: (data: {
    lot_wise_entries: any[];
    monthly_summary_entries: any[];
    replace_sessions: string[];
  }) => apiFetch('/bvp/batch-import', { method: 'POST', body: JSON.stringify(data) }),
  bvpDeleteSession: (session: string) => apiFetch(`/bvp/session/${encodeURIComponent(session)}`, { method: 'DELETE' }),
  bvpGetBatches: () => apiFetch('/bvp/batches'),
  bvpInit: () => apiFetch('/bvp/init', { method: 'POST', body: JSON.stringify({}) }),
  // ========== Contracts, Tasks, Audit Logs, Trash & Full Backup ==========
  contracts: {
    toArray: (): Promise<any[]> => apiFetch('/contracts'),
    sync: (contracts: any[]) => apiFetch('/contracts/sync', { method: 'PUT', body: JSON.stringify({ contracts }) }),
    delete: (id: string) => apiFetch(`/contracts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  },
  tasks: {
    toArray: (): Promise<any[]> => apiFetch('/tasks'),
    sync: (tasks: any[]) => apiFetch('/tasks/sync', { method: 'PUT', body: JSON.stringify({ tasks }) }),
  },
  auditLogs: {
    toArray: (limit = 100): Promise<any[]> => apiFetch(`/audit-logs?limit=${limit}`),
  },
  trash: {
    toArray: (): Promise<any[]> => apiFetch('/trash'),
    restore: (id: string) => apiFetch(`/trash/${encodeURIComponent(id)}/restore`, { method: 'POST', body: JSON.stringify({}) }),
    permanentDelete: (id: string) => apiFetch(`/trash/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  },
  fullBackupExport: (): Promise<any> => apiFetch('/backup/full'),
  fullBackupRestore: (payload: any): Promise<any> => apiFetch('/restore/full', { method: 'POST', body: JSON.stringify(payload) }),
  transaction: async (mode: string, tables: any[], fn: () => Promise<void>) => {
    // Just run the function, ignore Dexie transactions
    await fn();
  }
};

// Initialization is handled by individual page loads or components
