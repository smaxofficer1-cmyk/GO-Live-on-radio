import type { AppWorkspaceMode, HostedStation, StationProfile } from '../types/studio';
import type { StudioWorkspaceSnapshot } from './stationPersistenceLogic';

const VAULT_DB_NAME = 'golive_persistent_vault_v1';
const VAULT_DB_VERSION = 2;
const STATIONS_STORE = 'hosted_stations';
const WORKSPACES_STORE = 'studio_workspaces';
const PROFILES_STORE = 'saved_profiles';

export interface VaultSavedProfile {
  id: string;
  name: string;
  email: string;
  phone: string;
  stationsCreatedCount: number;
  lastUsedAt: string;
}

function openVaultDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(VAULT_DB_NAME, VAULT_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STATIONS_STORE)) {
        db.createObjectStore(STATIONS_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(WORKSPACES_STORE)) {
        db.createObjectStore(WORKSPACES_STORE, { keyPath: 'ownerUid' });
      }
      if (!db.objectStoreNames.contains(PROFILES_STORE)) {
        db.createObjectStore(PROFILES_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveHostedStationsToVault(stations: HostedStation[]): Promise<void> {
  try {
    const db = await openVaultDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STATIONS_STORE, 'readwrite');
      const store = tx.objectStore(STATIONS_STORE);
      for (const st of stations) {
        if (st && st.id && st.slug) {
          store.put(st);
        }
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore IndexedDB quota or private browsing errors gracefully
  }
}

export async function removeHostedStationFromVault(stationId: string): Promise<void> {
  if (!stationId) return;
  try {
    const db = await openVaultDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STATIONS_STORE, 'readwrite');
      tx.objectStore(STATIONS_STORE).delete(stationId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore delete failure gracefully
  }
}

export async function loadHostedStationsFromVault(ownerUserId?: string): Promise<HostedStation[]> {
  try {
    const db = await openVaultDb();
    const rows = await new Promise<HostedStation[]>((resolve, reject) => {
      const tx = db.transaction(STATIONS_STORE, 'readonly');
      const req = tx.objectStore(STATIONS_STORE).getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    if (!ownerUserId) return rows;
    return rows.filter((st) => !st.ownerUserId || st.ownerUserId === ownerUserId);
  } catch {
    return [];
  }
}

export async function saveStudioWorkspaceToVault(params: {
  ownerUid: string;
  activeStationId: string;
  workspaceMode: AppWorkspaceMode;
  stations: StationProfile[];
  updatedAt?: string;
}): Promise<void> {
  if (!params.ownerUid) return;
  try {
    const db = await openVaultDb();
    const record: StudioWorkspaceSnapshot = {
      ownerUid: params.ownerUid,
      activeStationId: params.activeStationId,
      workspaceMode: params.workspaceMode,
      stations: params.stations,
      updatedAt: params.updatedAt || new Date().toISOString(),
    };
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(WORKSPACES_STORE, 'readwrite');
      tx.objectStore(WORKSPACES_STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore IndexedDB quota errors gracefully
  }
}

export async function loadStudioWorkspaceFromVault(
  ownerUid: string
): Promise<StudioWorkspaceSnapshot | null> {
  if (!ownerUid) return null;
  try {
    const db = await openVaultDb();
    const row = await new Promise<StudioWorkspaceSnapshot | undefined>((resolve, reject) => {
      const tx = db.transaction(WORKSPACES_STORE, 'readonly');
      const req = tx.objectStore(WORKSPACES_STORE).get(ownerUid);
      req.onsuccess = () => resolve(req.result as StudioWorkspaceSnapshot | undefined);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return row && Array.isArray(row.stations) && row.stations.length > 0 ? row : null;
  } catch {
    return null;
  }
}

export async function saveProfilesToVault(profiles: VaultSavedProfile[]): Promise<void> {
  try {
    const db = await openVaultDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(PROFILES_STORE, 'readwrite');
      const store = tx.objectStore(PROFILES_STORE);
      store.clear();
      for (const p of profiles.slice(0, 6)) {
        if (p?.id && p?.email) {
          store.put(p);
        }
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore IndexedDB errors gracefully
  }
}

export async function loadProfilesFromVault(): Promise<VaultSavedProfile[]> {
  try {
    const db = await openVaultDb();
    const rows = await new Promise<VaultSavedProfile[]>((resolve, reject) => {
      const tx = db.transaction(PROFILES_STORE, 'readonly');
      const req = tx.objectStore(PROFILES_STORE).getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return rows.sort(
      (a, b) => new Date(b.lastUsedAt || 0).getTime() - new Date(a.lastUsedAt || 0).getTime()
    );
  } catch {
    return [];
  }
}
