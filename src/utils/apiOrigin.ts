export const DEFAULT_SHARED_BACKEND_ORIGIN =
  'https://ais-pre-swhq5qnfdpu23ixwb7upvj-72385080803.europe-west1.run.app';

export const CUSTOM_BACKEND_ORIGIN_STORAGE_KEY = 'golive_custom_backend_origin_v1';

export interface ApiOriginEnv {
  protocol?: string;
  hostname?: string;
  port?: string;
  origin?: string;
  isCapacitorNative?: boolean;
  customBackendOrigin?: string | null;
  configuredEnvUrl?: string | null;
}

export function normalizeOriginUrl(raw: string | null | undefined): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    return parsed.origin.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function isNativeCapacitorRuntime(env?: ApiOriginEnv): boolean {
  if (env) {
    if (env.isCapacitorNative) return true;
    const proto = String(env.protocol || '').toLowerCase();
    const host = String(env.hostname || '').toLowerCase();
    const port = String(env.port || '');
    if (proto === 'capacitor:' || proto === 'ionic:' || proto === 'file:') {
      return true;
    }
    if (host === 'localhost' || host === '127.0.0.1') {
      // Capacitor Android serves bundled assets at https://localhost (no port) or http://localhost (no port / port 80)
      if (proto === 'https:' && (!port || port === '443')) return true;
      if (proto === 'http:' && (!port || port === '80')) return true;
    }
    return false;
  }

  if (typeof window === 'undefined') return false;
  const win = window as unknown as {
    Capacitor?: { isNativePlatform?: () => boolean; getPlatform?: () => string; platform?: string };
  };
  const cap = win.Capacitor;
  if (cap) {
    if (typeof cap.isNativePlatform === 'function' && cap.isNativePlatform()) {
      return true;
    }
    const plat = typeof cap.getPlatform === 'function' ? cap.getPlatform() : cap.platform;
    if (plat === 'android' || plat === 'ios') {
      return true;
    }
  }

  return isNativeCapacitorRuntime({
    protocol: window.location?.protocol,
    hostname: window.location?.hostname,
    port: window.location?.port,
    origin: window.location?.origin,
  });
}

function readBrowserCustomBackendOrigin(): string {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return '';
    return normalizeOriginUrl(window.localStorage.getItem(CUSTOM_BACKEND_ORIGIN_STORAGE_KEY));
  } catch {
    return '';
  }
}

function readViteBackendEnv(): string {
  try {
    const meta = import.meta as unknown as { env?: Record<string, string | undefined> };
    return normalizeOriginUrl(meta?.env?.VITE_BACKEND_URL || meta?.env?.VITE_API_ORIGIN);
  } catch {
    return '';
  }
}

export function resolveApiBaseUrl(env?: ApiOriginEnv): string {
  const custom = env
    ? normalizeOriginUrl(env.customBackendOrigin)
    : readBrowserCustomBackendOrigin();

  if (custom) {
    return custom;
  }

  if (!isNativeCapacitorRuntime(env)) {
    return '';
  }

  const configured = env
    ? normalizeOriginUrl(env.configuredEnvUrl)
    : readViteBackendEnv();

  return configured || DEFAULT_SHARED_BACKEND_ORIGIN;
}

export function getEffectiveBackendDisplayOrigin(env?: ApiOriginEnv): string {
  const resolved = resolveApiBaseUrl(env);
  if (resolved) return resolved;
  if (env?.origin && env.origin !== 'null') return env.origin.replace(/\/+$/, '');
  if (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null') {
    return window.location.origin.replace(/\/+$/, '');
  }
  return DEFAULT_SHARED_BACKEND_ORIGIN;
}

export function setCustomBackendOrigin(url: string | null): string {
  const normalized = normalizeOriginUrl(url);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      if (normalized) {
        window.localStorage.setItem(CUSTOM_BACKEND_ORIGIN_STORAGE_KEY, normalized);
      } else {
        window.localStorage.removeItem(CUSTOM_BACKEND_ORIGIN_STORAGE_KEY);
      }
    }
  } catch {
    // Ignore storage quota errors
  }
  return normalized;
}

export function buildApiUrl(pathOrUrl: string, env?: ApiOriginEnv): string {
  const raw = String(pathOrUrl || '').trim();
  if (!raw) return resolveApiBaseUrl(env);
  if (/^https?:\/\//i.test(raw) || raw.startsWith('blob:') || raw.startsWith('data:')) {
    return raw;
  }
  const normalizedPath = raw.startsWith('/') ? raw : `/${raw}`;
  const base = resolveApiBaseUrl(env);
  return base ? `${base}${normalizedPath}` : normalizedPath;
}

export function resolveMediaUrl(
  pathOrUrl: string | null | undefined,
  env?: ApiOriginEnv
): string {
  const raw = String(pathOrUrl || '').trim();
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw) || raw.startsWith('blob:') || raw.startsWith('data:')) {
    return raw;
  }
  if (raw.startsWith('/api/') || raw.startsWith('/listen/') || raw.startsWith('/stream/')) {
    return buildApiUrl(raw, env);
  }
  return raw;
}

export async function parseJsonResponseSafe<T>(resp: Response): Promise<T> {
  const contentType = (resp.headers?.get?.('content-type') || '').toLowerCase();
  const text = await resp.text();
  const trimmed = text.trim();
  if (!trimmed) return {} as T;

  if (
    contentType.includes('text/html') ||
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<!DOCTYPE') ||
    trimmed.startsWith('<html') ||
    trimmed.startsWith('<')
  ) {
    throw new Error(
      `Could not reach the studio API server (received web HTML instead of JSON, HTTP ${resp.status || 200}). Check your internet connection or use Offline Android Studio.`
    );
  }

  try {
    return JSON.parse(trimmed) as T;
  } catch {
    throw new Error(
      `Unexpected response from server (HTTP ${resp.status || 200}). Please try again.`
    );
  }
}

export function isAllowedCorsOrigin(origin: string | undefined, requestHost?: string): boolean {
  const value = String(origin || '').trim();
  if (!value) return false;
  if (
    value === 'https://localhost' ||
    value === 'http://localhost' ||
    value === 'capacitor://localhost' ||
    value === 'ionic://localhost'
  ) {
    return true;
  }
  try {
    const parsed = new URL(value);
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1') {
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    }
    if (parsed.protocol === 'https:' && (host.endsWith('.run.app') || host.endsWith('.netlify.app'))) {
      return true;
    }
    if (requestHost && parsed.host.toLowerCase() === requestHost.toLowerCase()) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}
