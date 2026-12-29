import type { AppWorkspaceMode, StationProfile } from '../types/studio';
import { buildApiUrl, parseJsonResponseSafe } from './apiOrigin';
import { getAuthHeadersAsync } from './authClient';
import {
  loadStudioWorkspaceFromVault,
  saveStudioWorkspaceToVault,
} from './persistentVault';
import {
  pickLatestStudioWorkspace,
  sanitizeStudioStationsForVault,
  type StudioWorkspaceSnapshot,
} from './stationPersistenceLogic';

export interface SaveWorkspaceResult {
  updatedAt: string;
  savedToServer: boolean;
  savedToVault: boolean;
  savedToCloud: boolean;
}

export async function saveUserStudioWorkspace(
  userId: string,
  workspace: {
    activeStationId: string;
    workspaceMode: AppWorkspaceMode;
    stations: StationProfile[];
  }
): Promise<SaveWorkspaceResult> {
  const sanitizedStations = sanitizeStudioStationsForVault(workspace.stations);
  const updatedAt = new Date().toISOString();
  const payload = {
    activeStationId: workspace.activeStationId || sanitizedStations[0]?.id || '',
    workspaceMode: workspace.workspaceMode,
    stations: sanitizedStations,
  };

  let savedToVault = false;
  let savedToServer = false;

  await saveStudioWorkspaceToVault({
    ownerUid: userId,
    ...payload,
    updatedAt,
  })
    .then(() => {
      savedToVault = true;
    })
    .catch(() => {});

  const isLocalOfflineMode =
    userId === 'local-offline-studio' ||
    (typeof navigator !== 'undefined' && !navigator.onLine);

  if (!isLocalOfflineMode) {
    try {
      const headers = await getAuthHeadersAsync();
      const resp = await fetch(buildApiUrl('/api/studio/state'), {
        method: 'PUT',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...headers,
        },
        body: JSON.stringify({ ...payload, updatedAt }),
      });
      if (resp.ok) {
        savedToServer = true;
      }
    } catch {
      // Graceful fallback when offline
    }
  }

  return {
    updatedAt,
    savedToServer,
    savedToVault,
    savedToCloud: savedToServer,
  };
}

export async function loadUserStudioWorkspace(
  userId: string
): Promise<StudioWorkspaceSnapshot | null> {
  if (!userId) return null;

  let serverWorkspace: StudioWorkspaceSnapshot | null = null;
  const vaultWorkspace = await loadStudioWorkspaceFromVault(userId);

  const isLocalOfflineMode =
    userId === 'local-offline-studio' ||
    (typeof navigator !== 'undefined' && !navigator.onLine);

  if (!isLocalOfflineMode) {
    try {
      const headers = await getAuthHeadersAsync();
      const resp = await fetch(buildApiUrl('/api/studio/state'), {
        credentials: 'include',
        headers,
      });
      if (resp.ok) {
        const data = await parseJsonResponseSafe<{ workspace?: StudioWorkspaceSnapshot | null }>(resp);
        if (data.workspace && Array.isArray(data.workspace.stations) && data.workspace.stations.length > 0) {
          serverWorkspace = data.workspace;
        }
      }
    } catch {
      // Ignore transient network failure
    }
  }

  const freshest = pickLatestStudioWorkspace(serverWorkspace, vaultWorkspace);

  if (!freshest) return null;

  // Hydrate back to server/vault if an alternate store had a fresher copy
  if (freshest !== vaultWorkspace) {
    void saveStudioWorkspaceToVault(freshest);
  }
  if (!isLocalOfflineMode && !serverWorkspace && freshest) {
    const headers = await getAuthHeadersAsync().catch(() => ({}));
    void fetch(buildApiUrl('/api/studio/state'), {
      method: 'PUT',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...headers,
      },
      body: JSON.stringify({
        activeStationId: freshest.activeStationId,
        workspaceMode: freshest.workspaceMode,
        stations: freshest.stations,
        updatedAt: freshest.updatedAt,
      }),
    }).catch(() => {});
  }

  return freshest;
}
