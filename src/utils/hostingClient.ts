import type {
  HostedAnalyticsSnapshot,
  HostedNowPlaying,
  HostedPlaylist,
  HostedStation,
  HostedStationCredentials,
  UserAccount,
} from '../types/studio';
import { buildApiUrl, parseJsonResponseSafe as parseJsonSafe, resolveMediaUrl } from './apiOrigin';
import { getAuthHeadersAsync } from './authClient';
import { getTrackAudioBlob, saveTrackAudioBlob } from './audioStorage';
import {
  loadHostedStationsFromVault,
  removeHostedStationFromVault,
  saveHostedStationsToVault,
} from './persistentVault';
import { mergeHostedStations } from './stationPersistenceLogic';

export interface PublicHostedStationSummary {
  id: string;
  slug: string;
  name: string;
  tagline: string;
  genre: string;
  logoUrl?: string;
  ownerLabel: string;
  autoDjEnabled: boolean;
  isLiveDjActive: boolean;
  trackCount: number;
  icecastMount: string;
  shoutcastSid: string;
  sourceUsername: string;
  listenPath: string;
  streamPath: string;
  m3uPath: string;
  nowPlaying: HostedNowPlaying;
}

export interface HostedStationBundle {
  station: HostedStation;
  nowPlaying: HostedNowPlaying;
  analytics: HostedAnalyticsSnapshot;
}

export interface HostedStationsResponse {
  stations: HostedStationBundle[];
  stationsCreatedCount: number;
  user: UserAccount | null;
}

async function reuploadMissingHostedAudioBlobs(
  stations: HostedStation[],
  missingTrackIds: string[]
): Promise<void> {
  if (!missingTrackIds || missingTrackIds.length === 0) return;
  const missingSet = new Set(missingTrackIds);
  for (const st of stations) {
    for (const tr of st.tracks) {
      if (!missingSet.has(tr.id)) continue;
      const blob = await getTrackAudioBlob(`hosted-track-${tr.id}`);
      if (!blob) continue;
      try {
        const headers = await getAuthHeadersAsync();
        await fetch(buildApiUrl(`/api/hosting/stations/${encodeURIComponent(st.id)}/tracks/upload`), {
          method: 'POST',
          credentials: 'include',
          headers: {
            ...headers,
            'Content-Type': tr.mimeType || blob.type || 'audio/mpeg',
            'x-file-name': encodeURIComponent(tr.fileName || `${tr.id}.mp3`),
            'x-track-title': encodeURIComponent(tr.title),
            'x-track-artist': encodeURIComponent(tr.artist),
            'x-track-duration': String(Math.max(10, Math.round(tr.durationSec || 180))),
            ...(tr.playlistId ? { 'x-playlist-id': encodeURIComponent(tr.playlistId) } : {}),
            'x-track-id': encodeURIComponent(tr.id),
          },
          body: blob,
        });
      } catch {
        // Best-effort audio restoration
      }
    }
  }
}

export async function hydrateHostedStationsToServer(
  stations: HostedStation[]
): Promise<HostedStationBundle[]> {
  if (!stations || stations.length === 0) return [];
  const headers = await getAuthHeadersAsync();
  const resp = await fetch(buildApiUrl('/api/hosting/stations/hydrate'), {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: JSON.stringify({ stations }),
  });
  if (!resp.ok) return [];
  const data = await parseJsonSafe<{
    stations?: HostedStationBundle[];
    missingAudioTrackIds?: string[];
  }>(resp);
  if (Array.isArray(data.missingAudioTrackIds) && data.missingAudioTrackIds.length > 0) {
    void reuploadMissingHostedAudioBlobs(stations, data.missingAudioTrackIds);
  }
  return data.stations || [];
}

export async function fetchPublicHostingDirectory(): Promise<PublicHostedStationSummary[]> {
  const resp = await fetch(buildApiUrl('/api/hosting/directory'));
  if (!resp.ok) return [];
  const data = await parseJsonSafe<{ stations?: PublicHostedStationSummary[] }>(resp);
  return data.stations || [];
}

export async function fetchHostedStationsWithMeta(): Promise<HostedStationsResponse> {
  const headers = await getAuthHeadersAsync();
  let data: {
    stations?: HostedStationBundle[];
    stationsCreatedCount?: number;
    user?: UserAccount | null;
    missingAudioTrackIds?: string[];
  } = {};
  let serverReachable = false;

  try {
    const resp = await fetch(buildApiUrl('/api/hosting/stations'), {
      credentials: 'include',
      headers,
    });
    if (resp.ok) {
      data = await parseJsonSafe<typeof data>(resp);
      serverReachable = true;
    }
  } catch {
    // Offline fallback handled below via IndexedDB vault
  }

  let bundles = data.stations || [];
  let serverStations = bundles.map((b) => b.station);
  const activeUid = data.user?.id || undefined;

  const vaultStations = await loadHostedStationsFromVault(activeUid);
  if (!serverReachable && vaultStations.length === 0) {
    return {
      stations: [],
      stationsCreatedCount: 0,
      user: null,
    };
  }
  const merged = mergeHostedStations(serverStations, vaultStations);

  // If browser vault has stations missing from server, hydrate them back for the signed-in creator
  if (
    activeUid &&
    merged.length > 0 &&
    merged.some((m) => !serverStations.some((s) => s.id === m.id))
  ) {
    const hydratedBundles = await hydrateHostedStationsToServer(merged).catch(() => []);
    if (hydratedBundles.length > 0) {
      bundles = hydratedBundles;
      serverStations = bundles.map((b) => b.station);
    }
  }

  const finalStations = serverStations.length >= merged.length ? serverStations : merged;
  await saveHostedStationsToVault(finalStations);

  if (
    activeUid &&
    Array.isArray(data.missingAudioTrackIds) &&
    data.missingAudioTrackIds.length > 0
  ) {
    void reuploadMissingHostedAudioBlobs(finalStations, data.missingAudioTrackIds);
  }

  // Build consistent bundles if some merged stations exist locally while unauthenticated on server
  const finalBundles: HostedStationBundle[] = finalStations.map((st) => {
    const existingBundle = bundles.find((b) => b.station.id === st.id);
    if (existingBundle) return existingBundle;
    return {
      station: st,
      nowPlaying: {
        stationId: st.id,
        slug: st.slug,
        stationName: st.name,
        tagline: st.tagline,
        genre: st.genre,
        mode: st.autoDjEnabled && st.tracks.length > 0 ? 'autodj' : 'offline',
        activePlaylistName: st.playlists[0]?.name || 'default',
        currentTrack: st.tracks[0] || null,
        nextTrack: st.tracks[1] || null,
        elapsedSec: 0,
        durationSec: st.tracks[0]?.durationSec || 0,
        audioUrl: st.tracks[0] ? resolveMediaUrl(`/api/hosting/audio/${encodeURIComponent(st.tracks[0].id)}`) : null,
      },
      analytics: {
        totalSessions: 0,
        totalListeningHours: 0,
        avgListeningMinutes: 0,
        avgSessionsPerHour: 0,
        activeListenersNow: 0,
        deviceStats: [
          { label: 'Browser', count: 0 },
          { label: 'Android', count: 0 },
        ],
        regionalStats: [],
        hourlyStats: [],
      },
    };
  });

  const ownedCount = activeUid
    ? finalStations.filter((st) => st.ownerUserId === activeUid).length
    : Number(data.stationsCreatedCount) || 0;

  return {
    stations: finalBundles,
    stationsCreatedCount: Math.max(Number(data.stationsCreatedCount) || 0, ownedCount),
    user: data.user || null,
  };
}

export async function fetchHostedStations(): Promise<HostedStationBundle[]> {
  const res = await fetchHostedStationsWithMeta();
  return res.stations;
}

export async function createHostedStation(input: {
  name: string;
  genre?: string;
  tagline?: string;
  autoDjEnabled?: boolean;
}): Promise<HostedStationBundle & { stationsCreatedCount?: number }> {
  const headers = await getAuthHeadersAsync();
  const resp = await fetch(buildApiUrl('/api/hosting/stations'), {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: JSON.stringify(input),
  });
  const data = await parseJsonSafe<
    HostedStationBundle & { stationsCreatedCount?: number; error?: string }
  >(resp);
  if (!resp.ok || !data.station) {
    throw new Error(data.error || 'Could not create station.');
  }

  await saveHostedStationsToVault([data.station]);

  return data;
}

export async function rotateHostedCredentials(
  stationId: string
): Promise<{ station: HostedStation; hostingCredentials: HostedStationCredentials }> {
  const headers = await getAuthHeadersAsync();
  const resp = await fetch(
    buildApiUrl(`/api/hosting/stations/${encodeURIComponent(stationId)}/rotate-credentials`),
    {
      method: 'POST',
      credentials: 'include',
      headers,
    }
  );
  const data = await parseJsonSafe<{
    station?: HostedStation;
    hostingCredentials?: HostedStationCredentials;
    error?: string;
  }>(resp);
  if (!resp.ok || !data.station || !data.hostingCredentials) {
    throw new Error(data.error || 'Could not rotate stream password.');
  }
  await saveHostedStationsToVault([data.station]);
  return { station: data.station, hostingCredentials: data.hostingCredentials };
}

export async function deleteHostedStation(
  stationId: string,
  _slug?: string
): Promise<{ ok: boolean; stationsCreatedCount: number }> {
  const headers = await getAuthHeadersAsync();
  const resp = await fetch(buildApiUrl(`/api/hosting/stations/${encodeURIComponent(stationId)}`), {
    method: 'DELETE',
    credentials: 'include',
    headers,
  });
  const data = await parseJsonSafe<{
    ok?: boolean;
    stationsCreatedCount?: number;
    error?: string;
  }>(resp);
  if (!resp.ok && resp.status !== 404) {
    throw new Error(data.error || 'Failed to delete station.');
  }
  await removeHostedStationFromVault(stationId);

  return {
    ok: true,
    stationsCreatedCount: Number(data.stationsCreatedCount) || 0,
  };
}

async function persistMutatedStation(station: HostedStation): Promise<void> {
  await saveHostedStationsToVault([station]);
}

export async function patchHostedStation(
  stationId: string,
  patch: Partial<
    Pick<
      HostedStation,
      'name' | 'tagline' | 'genre' | 'autoDjEnabled' | 'shuffleAudio' | 'autoJinglesAfterThreeSongs' | 'isLiveDjActive'
    >
  >
): Promise<{ station: HostedStation; nowPlaying: HostedNowPlaying }> {
  const headers = await getAuthHeadersAsync();
  const resp = await fetch(buildApiUrl(`/api/hosting/stations/${encodeURIComponent(stationId)}`), {
    method: 'PATCH',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: JSON.stringify(patch),
  });
  const data = await parseJsonSafe<{
    station?: HostedStation;
    nowPlaying?: HostedNowPlaying;
    error?: string;
  }>(resp);
  if (!resp.ok || !data.station || !data.nowPlaying) {
    throw new Error(data.error || 'Failed to update station.');
  }
  await persistMutatedStation(data.station);
  return { station: data.station, nowPlaying: data.nowPlaying };
}

export async function uploadHostedStationLogo(
  stationId: string,
  file: Blob
): Promise<{ station: HostedStation; logoUrl: string }> {
  const headers = await getAuthHeadersAsync();
  const resp = await fetch(buildApiUrl(`/api/hosting/stations/${encodeURIComponent(stationId)}/logo`), {
    method: 'POST',
    credentials: 'include',
    headers: {
      ...headers,
      'Content-Type': file.type || 'image/png',
    },
    body: file,
  });
  const data = await parseJsonSafe<{
    station?: HostedStation;
    logoUrl?: string;
    error?: string;
  }>(resp);
  if (!resp.ok || !data.station || !data.logoUrl) {
    throw new Error(data.error || 'Logo upload failed.');
  }
  await persistMutatedStation(data.station);
  return { station: data.station, logoUrl: data.logoUrl };
}

export async function deleteHostedStationLogo(stationId: string): Promise<HostedStation> {
  const headers = await getAuthHeadersAsync();
  const resp = await fetch(buildApiUrl(`/api/hosting/stations/${encodeURIComponent(stationId)}/logo`), {
    method: 'DELETE',
    credentials: 'include',
    headers,
  });
  const data = await parseJsonSafe<{ station?: HostedStation; error?: string }>(resp);
  if (!resp.ok || !data.station) {
    throw new Error(data.error || 'Failed to remove station logo.');
  }
  await persistMutatedStation(data.station);
  return data.station;
}

export async function createHostedPlaylist(
  stationId: string,
  input: { name: string; weight?: number; shuffle?: boolean; isDefault?: boolean; enabled?: boolean }
): Promise<{ station: HostedStation; playlist: HostedPlaylist }> {
  const headers = await getAuthHeadersAsync();
  const resp = await fetch(buildApiUrl(`/api/hosting/stations/${encodeURIComponent(stationId)}/playlists`), {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: JSON.stringify(input),
  });
  const data = await parseJsonSafe<{
    station?: HostedStation;
    playlist?: HostedPlaylist;
    error?: string;
  }>(resp);
  if (!resp.ok || !data.station || !data.playlist) {
    throw new Error(data.error || 'Failed to create playlist.');
  }
  await persistMutatedStation(data.station);
  return { station: data.station, playlist: data.playlist };
}

export async function patchHostedPlaylist(
  stationId: string,
  playlistId: string,
  patch: Partial<Pick<HostedPlaylist, 'name' | 'weight' | 'shuffle' | 'enabled' | 'isDefault'>>
): Promise<HostedStation> {
  const headers = await getAuthHeadersAsync();
  const resp = await fetch(
    buildApiUrl(
      `/api/hosting/stations/${encodeURIComponent(stationId)}/playlists/${encodeURIComponent(
        playlistId
      )}`
    ),
    {
      method: 'PATCH',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...headers,
      },
      body: JSON.stringify(patch),
    }
  );
  const data = await parseJsonSafe<{ station?: HostedStation; error?: string }>(resp);
  if (!resp.ok || !data.station) {
    throw new Error(data.error || 'Failed to update playlist.');
  }
  await persistMutatedStation(data.station);
  return data.station;
}

export async function deleteHostedPlaylist(
  stationId: string,
  playlistId: string
): Promise<HostedStation> {
  const headers = await getAuthHeadersAsync();
  const resp = await fetch(
    buildApiUrl(
      `/api/hosting/stations/${encodeURIComponent(stationId)}/playlists/${encodeURIComponent(
        playlistId
      )}`
    ),
    {
      method: 'DELETE',
      credentials: 'include',
      headers,
    }
  );
  const data = await parseJsonSafe<{ station?: HostedStation; error?: string }>(resp);
  if (!resp.ok || !data.station) {
    throw new Error(data.error || 'Failed to delete playlist.');
  }
  await persistMutatedStation(data.station);
  return data.station;
}

const CHUNK_UPLOAD_THRESHOLD_BYTES = 4 * 1024 * 1024;
const INDEXED_DB_CACHE_MAX_BYTES = 50 * 1024 * 1024;

export async function uploadHostedTrack(
  stationId: string,
  file: Blob,
  meta: {
    trackId?: string;
    fileName: string;
    title: string;
    artist: string;
    durationSec: number;
    playlistId?: string;
  }
): Promise<HostedStation> {
  const headers = await getAuthHeadersAsync();

  let uploadedStation: HostedStation | undefined;
  let uploadedTrackId: string | undefined;

  if (file.size > CHUNK_UPLOAD_THRESHOLD_BYTES) {
    const initResp = await fetch(
      buildApiUrl(`/api/hosting/stations/${encodeURIComponent(stationId)}/tracks/upload-init`),
      {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...headers,
        },
        body: JSON.stringify({
          trackId: meta.trackId,
          fileName: meta.fileName,
          title: meta.title,
          artist: meta.artist,
          durationSec: Math.max(10, Math.round(meta.durationSec || 180)),
          playlistId: meta.playlistId,
          mimeType: file.type || 'audio/mpeg',
        }),
      }
    );
    const initData = await parseJsonSafe<{
      uploadId?: string;
      chunkSizeBytes?: number;
      error?: string;
    }>(initResp);
    if (!initResp.ok || !initData.uploadId) {
      throw new Error(initData.error || 'Failed to initialize audio upload.');
    }

    const chunkSize = Math.max(512 * 1024, Math.min(4 * 1024 * 1024, initData.chunkSizeBytes || 2 * 1024 * 1024));
    for (let offset = 0; offset < file.size; offset += chunkSize) {
      const slice = file.slice(offset, Math.min(file.size, offset + chunkSize));
      const chunkResp = await fetch(
        buildApiUrl(
          `/api/hosting/stations/${encodeURIComponent(stationId)}/tracks/upload-chunk/${encodeURIComponent(initData.uploadId)}`
        ),
        {
          method: 'POST',
          credentials: 'include',
          headers: {
            ...headers,
            'Content-Type': 'application/octet-stream',
          },
          body: slice,
        }
      );
      if (!chunkResp.ok) {
        const chunkErr = await parseJsonSafe<{ error?: string }>(chunkResp).catch(() => ({ error: undefined }));
        throw new Error(chunkErr.error || 'Chunk upload interrupted.');
      }
    }

    const doneResp = await fetch(
      buildApiUrl(
        `/api/hosting/stations/${encodeURIComponent(stationId)}/tracks/upload-complete/${encodeURIComponent(initData.uploadId)}`
      ),
      {
        method: 'POST',
        credentials: 'include',
        headers,
      }
    );
    const doneData = await parseJsonSafe<{
      station?: HostedStation;
      track?: { id: string };
      error?: string;
    }>(doneResp);
    if (!doneResp.ok || !doneData.station) {
      throw new Error(doneData.error || 'Failed to finalize track upload.');
    }
    uploadedStation = doneData.station;
    uploadedTrackId = doneData.track?.id;
  } else {
    const resp = await fetch(
      buildApiUrl(`/api/hosting/stations/${encodeURIComponent(stationId)}/tracks/upload`),
      {
        method: 'POST',
        credentials: 'include',
        headers: {
          ...headers,
          'Content-Type': file.type || 'audio/mpeg',
          'x-file-name': encodeURIComponent(meta.fileName),
          'x-track-title': encodeURIComponent(meta.title),
          'x-track-artist': encodeURIComponent(meta.artist),
          'x-track-duration': String(Math.max(10, Math.round(meta.durationSec || 180))),
          ...(meta.playlistId ? { 'x-playlist-id': encodeURIComponent(meta.playlistId) } : {}),
          ...(meta.trackId ? { 'x-track-id': encodeURIComponent(meta.trackId) } : {}),
        },
        body: file,
      }
    );
    const data = await parseJsonSafe<{
      station?: HostedStation;
      track?: { id: string };
      error?: string;
    }>(resp);
    if (!resp.ok || !data.station) {
      throw new Error(data.error || 'Track upload failed.');
    }
    uploadedStation = data.station;
    uploadedTrackId = data.track?.id;
  }

  if (uploadedTrackId && file.size <= INDEXED_DB_CACHE_MAX_BYTES) {
    try {
      await saveTrackAudioBlob(`hosted-track-${uploadedTrackId}`, file);
    } catch {
      // Server PostgreSQL holds the authoritative copy even if IndexedDB is full
    }
  }
  await persistMutatedStation(uploadedStation);
  return uploadedStation;
}

export async function deleteHostedTrack(
  stationId: string,
  trackId: string
): Promise<HostedStation> {
  const headers = await getAuthHeadersAsync();
  const resp = await fetch(
    buildApiUrl(
      `/api/hosting/stations/${encodeURIComponent(stationId)}/tracks/${encodeURIComponent(trackId)}`
    ),
    {
      method: 'DELETE',
      credentials: 'include',
      headers,
    }
  );
  const data = await parseJsonSafe<{ station?: HostedStation; error?: string }>(resp);
  if (!resp.ok || !data.station) {
    throw new Error(data.error || 'Failed to delete track.');
  }
  await persistMutatedStation(data.station);
  return data.station;
}

export async function clearHostedTracks(stationId: string): Promise<HostedStation> {
  const headers = await getAuthHeadersAsync();
  const resp = await fetch(buildApiUrl(`/api/hosting/stations/${encodeURIComponent(stationId)}/tracks`), {
    method: 'DELETE',
    credentials: 'include',
    headers,
  });
  const data = await parseJsonSafe<{ station?: HostedStation; error?: string }>(resp);
  if (!resp.ok || !data.station) {
    throw new Error(data.error || 'Failed to clear tracks.');
  }
  await persistMutatedStation(data.station);
  return data.station;
}

export async function mutateHostedQueue(
  stationId: string,
  action: 'add' | 'remove' | 'skip' | 'clear',
  trackId?: string
): Promise<HostedStation> {
  const headers = await getAuthHeadersAsync();
  const resp = await fetch(buildApiUrl(`/api/hosting/stations/${encodeURIComponent(stationId)}/queue`), {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: JSON.stringify({ action, trackId }),
  });
  const data = await parseJsonSafe<{ station?: HostedStation; error?: string }>(resp);
  if (!resp.ok || !data.station) {
    throw new Error(data.error || 'Queue update failed.');
  }
  await persistMutatedStation(data.station);
  return data.station;
}

export async function fetchHostedNowPlaying(slug: string): Promise<HostedNowPlaying> {
  const resp = await fetch(buildApiUrl(`/api/hosting/stations/${encodeURIComponent(slug)}/now-playing`));
  if (resp.ok) {
    const data = await parseJsonSafe<HostedNowPlaying & { error?: string }>(resp);
    if (data.slug) return data;
  }

  const fallback = await parseJsonSafe<{ error?: string }>(resp).catch(() => ({ error: undefined }));
  throw new Error(fallback.error || 'Station offline or not found.');
}

export async function pingListenerSession(
  slug: string,
  sessionId?: string,
  deltaSec = 15
): Promise<{ sessionId: string; analytics: HostedAnalyticsSnapshot }> {
  const resp = await fetch(buildApiUrl(`/api/hosting/stations/${encodeURIComponent(slug)}/listen-ping`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, deltaSec }),
  });
  const data = await parseJsonSafe<{
    sessionId?: string;
    analytics?: HostedAnalyticsSnapshot;
    error?: string;
  }>(resp);
  if (!resp.ok || !data.sessionId || !data.analytics) {
    throw new Error(data.error || 'Analytics ping failed.');
  }
  return { sessionId: data.sessionId, analytics: data.analytics };
}

export async function fetchHostedAnalytics(slug: string): Promise<HostedAnalyticsSnapshot> {
  const resp = await fetch(buildApiUrl(`/api/hosting/stations/${encodeURIComponent(slug)}/analytics`));
  const data = await parseJsonSafe<{ analytics?: HostedAnalyticsSnapshot; error?: string }>(resp);
  if (!resp.ok || !data.analytics) {
    throw new Error(data.error || 'Unable to load analytics.');
  }
  return data.analytics;
}

export async function fetchPublicOrigin(): Promise<string> {
  try {
    const resp = await fetch(buildApiUrl('/api/hosting/public-origin'));
    if (!resp.ok) return '';
    const data = await parseJsonSafe<{ publicOrigin?: string }>(resp);
    return data.publicOrigin || '';
  } catch {
    return '';
  }
}

export interface HostedStreamCheckResult {
  accessible: boolean;
  status: number;
  mode: 'live' | 'autodj';
  contentType: string;
  bitrateKbps: number;
  trackCount: number;
  materializedTrackCount: number;
  standbyActive: boolean;
  headOk: boolean;
  latencyMs: number;
  error?: string;
}

export async function checkHostedStreamAccess(slug: string): Promise<HostedStreamCheckResult> {
  const startedAt = Date.now();
  const encSlug = encodeURIComponent(slug);
  const [checkResp, headResp] = await Promise.all([
    fetch(buildApiUrl(`/api/hosting/stations/${encSlug}/stream-check`)),
    fetch(buildApiUrl(`/api/hosting/stations/${encSlug}/stream.mp3`), { method: 'HEAD' }).catch(() => null),
  ]);
  const latencyMs = Math.max(1, Date.now() - startedAt);
  const data = await parseJsonSafe<{
    accessible?: boolean;
    status?: number;
    mode?: 'live' | 'autodj';
    contentType?: string;
    bitrateKbps?: number;
    trackCount?: number;
    materializedTrackCount?: number;
    standbyActive?: boolean;
    error?: string;
  }>(checkResp);

  const headOk = Boolean(headResp && headResp.ok);
  if (!checkResp.ok || !data.accessible) {
    return {
      accessible: false,
      status: checkResp.status || 500,
      mode: 'autodj',
      contentType: 'audio/mpeg',
      bitrateKbps: 192,
      trackCount: 0,
      materializedTrackCount: 0,
      standbyActive: false,
      headOk,
      latencyMs,
      error: data.error || 'Stream endpoint could not be reached.',
    };
  }

  return {
    accessible: true,
    status: data.status || 200,
    mode: data.mode === 'live' ? 'live' : 'autodj',
    contentType: data.contentType || 'audio/mpeg',
    bitrateKbps: data.bitrateKbps || 192,
    trackCount: data.trackCount || 0,
    materializedTrackCount: data.materializedTrackCount || 0,
    standbyActive: Boolean(data.standbyActive),
    headOk,
    latencyMs,
  };
}

