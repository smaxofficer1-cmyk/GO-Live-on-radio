import type { UserAccount } from '../types/studio';
import {
  buildApiUrl,
  formatStudioNetworkError,
  getEffectiveBackendDisplayOrigin,
  parseJsonResponseSafe,
} from './apiOrigin';
import {
  buildFallbackUserFromFirebase,
  ensureFirestoreCreatorDocs,
  formatFirebaseAuthError,
  signOutFirebaseSession,
  triggerGoogleSignInPopup,
} from './firebaseStudioSync';
import { loadProfilesFromVault, saveProfilesToVault } from './persistentVault';

const SAVED_ACCOUNTS_KEY = 'golive_remembered_accounts_v1';
const ACTIVE_SESSION_PROFILE_KEY = 'golive_active_session_profile_v1';
const AUTH_TOKEN_KEY = 'golive_auth_token_v1';

export interface SavedCreatorProfile {
  id: string;
  name: string;
  email: string;
  phone: string;
  stationsCreatedCount: number;
  lastUsedAt: string;
}

let inMemoryToken: string | null = null;

function readPersistedAuthToken(): string | null {
  if (inMemoryToken) return inMemoryToken;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const stored = window.localStorage.getItem(AUTH_TOKEN_KEY);
      if (stored && stored.trim()) {
        inMemoryToken = stored.trim();
        return inMemoryToken;
      }
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
}

export function setAuthToken(token: string | null) {
  const normalized = token && token.trim() ? token.trim() : null;
  inMemoryToken = normalized;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      if (normalized) {
        window.localStorage.setItem(AUTH_TOKEN_KEY, normalized);
      } else {
        window.localStorage.removeItem(AUTH_TOKEN_KEY);
      }
    }
  } catch {
    // Ignore storage write errors
  }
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
        Boolean(
          p &&
            typeof p.id === 'string' &&
            p.id !== 'local-offline-studio' &&
            typeof p.email === 'string'
        )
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
    if (!p?.id || p.id === 'local-offline-studio' || !p?.email) continue;
    const prev = byKey.get(p.id);
    if (!prev || new Date(p.lastUsedAt).getTime() > new Date(prev.lastUsedAt).getTime()) {
      byKey.set(p.id, p);
    }
  }
  const merged = Array.from(byKey.values())
    .sort((a, b) => new Date(b.lastUsedAt).getTime() - new Date(a.lastUsedAt).getTime())
    .slice(0, 6);
  try {
    if (typeof window !== 'undefined') {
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
    if (user.id === 'local-offline-studio') {
      return;
    }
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
  if (existing && existing.id === 'local-offline-studio') {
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
    stationsCreatedCount: existing?.stationsCreatedCount || 0,
  };
  rememberCreatorProfile(localUser);
  return {
    user: localUser,
    stationsCreatedCount: localUser.stationsCreatedCount || 0,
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
  const token = readPersistedAuthToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

export async function getAuthHeadersAsync(): Promise<Record<string, string>> {
  return getAuthHeaders();
}

export async function fetchCurrentUser(): Promise<{
  user: UserAccount | null;
  stationsCreatedCount: number;
  cloudSynced: boolean;
}> {
  try {
    const resp = await fetch(buildApiUrl('/api/auth/me'), {
      credentials: 'include',
      headers: getAuthHeaders(),
    });
    if (resp.ok) {
      const data = await parseJsonResponseSafe<{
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
      // Server confirmed there is no active session for current token/cookie
      if (readPersistedAuthToken()) {
        setAuthToken(null);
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
  let resp: Response;
  try {
    resp = await fetch(buildApiUrl('/api/auth/signup'), {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders(),
      },
      body: JSON.stringify(input),
    });
  } catch (err) {
    throw new Error(
      formatStudioNetworkError(err, getEffectiveBackendDisplayOrigin(), 'auth')
    );
  }
  const data = await parseJsonResponseSafe<{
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
  let resp: Response;
  try {
    resp = await fetch(buildApiUrl('/api/auth/login'), {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders(),
      },
      body: JSON.stringify(input),
    });
  } catch (err) {
    throw new Error(
      formatStudioNetworkError(err, getEffectiveBackendDisplayOrigin(), 'auth')
    );
  }
  const data = await parseJsonResponseSafe<{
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

export async function loginWithGoogleAccount(input?: {
  claimStationIds?: string[];
}): Promise<{ user: UserAccount; stationsCreatedCount: number; cloudSynced: boolean }> {
  let fbUser: Awaited<ReturnType<typeof triggerGoogleSignInPopup>>['firebaseUser'];
  let idToken: string;

  try {
    const res = await triggerGoogleSignInPopup();
    fbUser = res.firebaseUser;
    idToken = res.idToken;
  } catch (err) {
    throw new Error(formatFirebaseAuthError(err));
  }

  let serverUser: UserAccount | null = null;
  let serverCount = 0;

  try {
    const resp = await fetch(buildApiUrl('/api/auth/firebase'), {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders(),
      },
      body: JSON.stringify({
        idToken,
        claimStationIds: input?.claimStationIds || [],
      }),
    });
    if (resp.ok) {
      const data = await parseJsonResponseSafe<{
        user?: UserAccount;
        token?: string;
        stationsCreatedCount?: number;
      }>(resp);
      if (data.user) {
        serverUser = data.user;
        serverCount = Number(data.stationsCreatedCount) || data.user.stationsCreatedCount || 0;
        if (data.token) {
          setAuthToken(data.token);
        }
      }
    }
  } catch {
    // Allow Firestore + Firebase Auth session to succeed directly even if backend preview is unreachable (e.g. APK)
  }

  let firestoreCount = serverCount;
  try {
    firestoreCount = await ensureFirestoreCreatorDocs({
      firebaseUser: fbUser,
      displayName: serverUser?.name || fbUser.displayName || undefined,
      phone: serverUser?.phone || fbUser.phoneNumber || '',
      stationsCreatedCount: serverCount,
      legacyUserId: serverUser?.id,
    });
  } catch (err) {
    console.warn('Firestore profile sync skipped or rejected:', err);
  }

  const finalCount = Math.max(serverCount, firestoreCount);
  const resolvedUser: UserAccount = serverUser
    ? { ...serverUser, stationsCreatedCount: finalCount }
    : buildFallbackUserFromFirebase(fbUser, finalCount);

  rememberCreatorProfile(resolvedUser);
  return {
    user: resolvedUser,
    stationsCreatedCount: finalCount,
    cloudSynced: true,
  };
}

export async function logoutUser(): Promise<void> {
  const headers = getAuthHeaders();
  setAuthToken(null);
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.removeItem(ACTIVE_SESSION_PROFILE_KEY);
    }
  } catch {
    // Ignore storage error
  }
  await Promise.all([
    signOutFirebaseSession(),
    fetch(buildApiUrl('/api/auth/logout'), {
      method: 'POST',
      credentials: 'include',
      headers,
    }).catch(() => {}),
  ]);
}
