export interface OfflineRequest {
  id: string;
  tempNumericId?: number;
  endpoint: string;
  method: string;
  body: any;
  timestamp: number;
}

export const getOfflineQueue = (): OfflineRequest[] => {
  try {
    const q = localStorage.getItem('offline_queue');
    return q ? JSON.parse(q) : [];
  } catch {
    return [];
  }
};

export const addToOfflineQueue = (endpoint: string, method: string, body: any) => {
  const q = getOfflineQueue();
  let parsedBody: any = body;
  if (typeof body === 'string') {
    try { parsedBody = JSON.parse(body); } catch { parsedBody = {}; }
  }
  // Use a negative numeric temp ID for POSTs so numeric-ID collections never see NaN
  const tempNumericId = method === 'POST' ? -Date.now() - Math.floor(Math.random() * 1000) : undefined;
  const req: OfflineRequest = {
    id: Math.random().toString(36).substring(2, 11),
    tempNumericId,
    endpoint,
    method,
    body: parsedBody,
    timestamp: Date.now()
  };
  q.push(req);
  try {
    localStorage.setItem('offline_queue', JSON.stringify(q));
  } catch (e) {
    console.warn('Offline queue storage full', e);
  }
  window.dispatchEvent(new Event('offline-queue-updated'));
  return req;
};

export const removeFromOfflineQueue = (id: string) => {
  const q = getOfflineQueue();
  const newQ = q.filter(req => req.id !== id);
  try {
    localStorage.setItem('offline_queue', JSON.stringify(newQ));
  } catch { /* ignore */ }
  window.dispatchEvent(new Event('offline-queue-updated'));
};

export const clearOfflineQueue = () => {
  localStorage.removeItem('offline_queue');
  window.dispatchEvent(new Event('offline-queue-updated'));
};

export const saveToCache = (endpoint: string, data: any) => {
  const key = `cache_${endpoint}`;
  try {
    localStorage.setItem(key, JSON.stringify(data));
  } catch (e) {
    console.warn('Could not save to cache', e);
  }
};

export const getFromCache = (endpoint: string): any | null => {
  const key = `cache_${endpoint}`;
  try {
    const data = localStorage.getItem(key);
    return data ? JSON.parse(data) : null;
  } catch {
    return null;
  }
};

export const applyPendingQueueToCache = (endpoint: string, cachedData: any) => {
  if (!Array.isArray(cachedData)) return cachedData;

  const queue = getOfflineQueue();
  const baseEndpoint = endpoint.split('?')[0];
  const pendingForEndpoint = queue.filter(req => {
    return req.endpoint === baseEndpoint || req.endpoint.startsWith(baseEndpoint + '/');
  });

  let result = [...cachedData];

  for (const req of pendingForEndpoint) {
    if (req.method === 'POST') {
      const assignedId = req.body?.id ?? req.tempNumericId ?? req.id;
      result.push({ ...req.body, id: assignedId, _isPending: true });
    } else if (req.method === 'PUT') {
      const idMatch = req.endpoint.match(/\/([^/]+)$/);
      const idToUpdate = idMatch ? idMatch[1] : req.body?.id;
      result = result.map((item: any) =>
        String(item.id) === String(idToUpdate) || String(item.itemId) === String(idToUpdate)
          ? { ...item, ...req.body, _isPending: true }
          : item
      );
    } else if (req.method === 'DELETE') {
      const idMatch = req.endpoint.match(/\/([^/]+)$/);
      if (idMatch) {
        const idToDelete = idMatch[1];
        result = result.filter((item: any) =>
          String(item.id) !== String(idToDelete) && String(item.itemId) !== String(idToDelete)
        );
      }
    }
  }

  return result;
};
