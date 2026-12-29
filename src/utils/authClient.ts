import type { UserAccount } from '../types/studio';
import { loadProfilesFromVault, saveProfilesToVault } from './persistentVault';

const SAVED_ACCOUNTS_KEY = 'golive_remembered_accounts_v1';
const ACTIVE_SESSION_PROFILE_KEY = 'golive_active_session_profile_v1';

export interface SavedCreatorProfile {
  id: string;
  name: string;
  email: string;
  phone: string;
  stationsCreatedCount: number;
  lastUsedAt: string;
}

let inMemoryToken: string | null = null;

export function setAuthToken(token: string | null) {
  inMemoryToken = token;
}

export function getSavedCreatorProfiles(): SavedCreatorProfile[] {
  try {
    if (typeof window === 'undefined') return [];
    const raw = window.localStorage.getItem(SAVED_ACCOUNTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (p): p is SavedCreatorProfile =>
        Boolean(p && typeof p.id === 'string' && typeof p.email === 'string')
    );
  } catch {
    return [];
  }
}

export async function loadSavedCreatorProfilesAsync(): Promise<SavedCreatorProfile[]> {
  const local = getSavedCreatorProfiles();
  const vault = await loadProfilesFromVault();
  const byKey = new Map<string, SavedCreatorProfile>();
  for (const p of [...local, ...vault]) {
    if (!p?.id || !p?.email) continue;
    const prev = byKey.get(p.id);
    if (!prev || new Date(p.lastUsedAt).getTime() > new Date(prev.lastUsedAt).getTime()) {
      byKey.set(p.id, p);
    }
  }
  const merged = Array.from(byKey.values())
    .sort((a, b) => new Date(b.lastUsedAt).getTime() - new Date(a.lastUsedAt).getTime())
    .slice(0, 6);
  try {
    if (typeof window !== 'undefined' && merged.length > 0) {
      window.localStorage.setItem(SAVED_ACCOUNTS_KEY, JSON.stringify(merged));
    }
  } catch {
    // Ignore storage quota errors
  }
  return merged;
}

export function rememberCreatorProfile(user: UserAccount) {
  try {
    if (typeof window === 'undefined' || !user?.id) return;
    const existing = getSavedCreatorProfiles().filter(
      (p) => p.id !== user.id && p.email !== user.email
    );
    const updated: SavedCreatorProfile[] = [
      {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone || '',
        stationsCreatedCount: Number(user.stationsCreatedCount) || 0,
        lastUsedAt: new Date().toISOString(),
      },
      ...existing,
    ].slice(0, 6);
    window.localStorage.setItem(SAVED_ACCOUNTS_KEY, JSON.stringify(updated));
    window.localStorage.setItem(
      ACTIVE_SESSION_PROFILE_KEY,
      JSON.stringify({
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone || '',
        createdAt: user.createdAt || new Date().toISOString(),
        stationsCreatedCount: Number(user.stationsCreatedCount) || 0,
      })
    );
    void saveProfilesToVault(updated);
  } catch {
    // Ignore storage errors
  }
}

export function getOfflineCachedSessionUser(): UserAccount | null {
  try {
    if (typeof window === 'undefined') return null;
    const raw = window.localStorage.getItem(ACTIVE_SESSION_PROFILE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UserAccount>;
    if (!parsed?.id || !parsed?.email) return null;
    return {
      id: parsed.id,
      name: parsed.name || 'Offline Studio DJ',
      email: parsed.email,
      phone: parsed.phone || '',
      createdAt: parsed.createdAt || new Date().toISOString(),
      stationsCreatedCount: Number(parsed.stationsCreatedCount) || 0,
    };
  } catch {
    return null;
  }
}

export function activateOfflineStudioAccount(): {
  user: UserAccount;
  stationsCreatedCount: number;
  cloudSynced: boolean;
} {
  const existing = getOfflineCachedSessionUser();
  if (existing) {
    return {
      user: existing,
      stationsCreatedCount: existing.stationsCreatedCount || 0,
      cloudSynced: false,
    };
  }
  const localUser: UserAccount = {
    id: 'local-offline-studio',
    name: 'Android Offline Studio',
    email: 'offline@local.studio',
    phone: '',
    createdAt: new Date().toISOString(),
    stationsCreatedCount: 0,
  };
  rememberCreatorProfile(localUser);
  return {
    user: localUser,
    stationsCreatedCount: 0,
    cloudSynced: false,
  };
}

export function removeSavedCreatorProfile(id: string): SavedCreatorProfile[] {
  const next = getSavedCreatorProfiles().filter((p) => p.id !== id);
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(SAVED_ACCOUNTS_KEY, JSON.stringify(next));
      void saveProfilesToVault(next);
    }
  } catch {
    // Ignore storage errors
  }
  return next;
}

export function getAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'GO-Live-Studio',
  };
  if (inMemoryToken) {
    headers.Authorization = `Bearer ${inMemoryToken}`;
  }
  return headers;
}

export async function getAuthHeadersAsync(): Promise<Record<string, string>> {
  return getAuthHeaders();
}

async function parseJsonSafe<T>(resp: Response): Promise<T> {
  const text = await resp.text();
  if (!text) return {} as T;
  return JSON.parse(text) as T;
}

export async function fetchCurrentUser(): Promise<{
  user: UserAccount | null;
  stationsCreatedCount: number;
  cloudSynced: boolean;
}> {
  try {
    const resp = await fetch('/api/auth/me', {
      credentials: 'include',
      headers: getAuthHeaders(),
    });
    if (resp.ok) {
      const data = await parseJsonSafe<{
        user?: UserAccount | null;
        stationsCreatedCount?: number;
      }>(resp);
      if (data.user) {
        rememberCreatorProfile(data.user);
        return {
          user: data.user,
          stationsCreatedCount: Number(data.stationsCreatedCount) || data.user.stationsCreatedCount || 0,
          cloudSynced: true,
        };
      }
    }
  } catch {
    // Offline or server unavailable — restore last active local studio session seamlessly
    const cachedUser = getOfflineCachedSessionUser();
    if (cachedUser) {
      return {
        user: cachedUser,
        stationsCreatedCount: cachedUser.stationsCreatedCount || 0,
        cloudSynced: false,
      };
    }
  }

  // Preserve explicit "Offline Android Studio" mode or any cached session when offline
  const cachedUser = getOfflineCachedSessionUser();
  if (
    cachedUser &&
    (cachedUser.id === 'local-offline-studio' ||
      (typeof navigator !== 'undefined' && !navigator.onLine))
  ) {
    return {
      user: cachedUser,
      stationsCreatedCount: cachedUser.stationsCreatedCount || 0,
      cloudSynced: false,
    };
  }

  return { user: null, stationsCreatedCount: 0, cloudSynced: false };
}

export async function signUpWithPhoneAndEmail(input: {
  name: string;
  email: string;
  phone: string;
  password: string;
  claimStationIds?: string[];
}): Promise<{ user: UserAccount; stationsCreatedCount: number; cloudSynced: boolean }> {
  const resp = await fetch('/api/auth/signup', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify(input),
  });
  const data = await parseJsonSafe<{
    user?: UserAccount;
    token?: string;
    stationsCreatedCount?: number;
    error?: string;
  }>(resp);
  if (!resp.ok || !data.user) {
    throw new Error(data.error || 'Could not create account.');
  }
  if (data.token) {
    setAuthToken(data.token);
  }
  rememberCreatorProfile(data.user);
  return {
    user: data.user,
    stationsCreatedCount: Number(data.stationsCreatedCount) || data.user.stationsCreatedCount || 0,
    cloudSynced: true,
  };
}

export async function loginWithPhoneOrEmail(input: {
  identifier: string;
  password: string;
  claimStationIds?: string[];
}): Promise<{ user: UserAccount; stationsCreatedCount: number; cloudSynced: boolean }> {
  const resp = await fetch('/api/auth/login', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify(input),
  });
  const data = await parseJsonSafe<{
    user?: UserAccount;
    token?: string;
    stationsCreatedCount?: number;
    error?: string;
  }>(resp);

  if (!resp.ok || !data.user) {
    throw new Error(data.error || 'Invalid login credentials.');
  }

  if (data.token) {
    setAuthToken(data.token);
  }
  const count = Number(data.stationsCreatedCount) || data.user.stationsCreatedCount || 0;
  const finalUser: UserAccount = {
    ...data.user,
    stationsCreatedCount: count,
  };
  rememberCreatorProfile(finalUser);
  return {
    user: finalUser,
    stationsCreatedCount: count,
    cloudSynced: true,
  };
}

export async function logoutUser(): Promise<void> {
  setAuthToken(null);
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.removeItem(ACTIVE_SESSION_PROFILE_KEY);
    }
  } catch {
    // Ignore storage error
  }
  await fetch('/api/auth/logout', {
    method: 'POST',
    credentials: 'include',
    headers: getAuthHeaders(),
  }).catch(() => {});
}
