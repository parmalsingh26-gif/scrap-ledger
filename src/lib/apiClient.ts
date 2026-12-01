// Shared API client, auth token helpers, and HTML sanitization utilities

export const API_BASE = import.meta.env.PROD ? '/api' : 'http://localhost:5001/api';

const TOKEN_KEY = 'scrap_ledger_auth_token';

export function getAuthToken(): string | null {
  try {
    return sessionStorage.getItem(TOKEN_KEY) || sessionStorage.getItem('token');
  } catch {
    return null;
  }
}

export function setAuthToken(token: string | null) {
  try {
    if (token) {
      sessionStorage.setItem(TOKEN_KEY, token);
      sessionStorage.setItem('token', token);
    } else {
      sessionStorage.removeItem(TOKEN_KEY);
      sessionStorage.removeItem('token');
    }
  } catch {
    // ignore storage errors
  }
}

export function getAuthHeaders(extra?: HeadersInit): HeadersInit {
  const token = getAuthToken();
  const base: Record<string, string> = {};
  if (token) base['Authorization'] = `Bearer ${token}`;
  if (!extra) return base;
  if (extra instanceof Headers) {
    extra.forEach((v, k) => { base[k] = v; });
    return base;
  }
  if (Array.isArray(extra)) {
    extra.forEach(([k, v]) => { base[k] = v; });
    return base;
  }
  return { ...base, ...extra };
}

/**
 * Authenticated fetch wrapper. Automatically attaches Bearer token when logged in.
 * Works seamlessly with relative `/api/...` paths (via Vite proxy in dev) or full URLs.
 */
export function authFetch(input: string, init?: RequestInit): Promise<Response> {
  const headers = getAuthHeaders(init?.headers) as Record<string, string>;
  if (typeof init?.body === 'string' && !headers['Content-Type'] && !headers['content-type']) {
    headers['Content-Type'] = 'application/json';
  }
  return fetch(input, { ...init, headers });
}

/**
 * Escapes HTML special characters to prevent XSS in printable/Word HTML windows.
 */
export function escapeHtml(str: unknown): string {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
