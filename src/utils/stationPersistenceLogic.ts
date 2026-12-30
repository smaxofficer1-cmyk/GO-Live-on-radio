import type {
  AppWorkspaceMode,
  HostedPlaylist,
  HostedStation,
  HostedTrack,
  StationProfile,
} from '../types/studio.ts';
import { buildStationHostingCredentials, slugifyStationName } from './hostingLogic.ts';
import { normalizeVideoStreamConfig } from './videoStreamLogic.ts';

const VALID_ID_CHARS = /[^a-zA-Z0-9_-]/g;

export function sanitizeFirestoreDocId(raw: string, fallback: string): string {
  const clean = String(raw || '').trim().replace(VALID_ID_CHARS, '-').slice(0, 80);
  return clean || fallback;
}

export function sanitizeStringBound(raw: string | undefined, maxLen: number, fallback = ''): string {
  const text = String(raw ?? fallback).trim();
  return text.slice(0, maxLen);
}

export function sanitizeHostedPlaylistsForCloud(playlists: HostedPlaylist[] | undefined): HostedPlaylist[] {
  const list = Array.isArray(playlists) ? playlists.slice(0, 25) : [];
  if (list.length === 0) {
    return [
      {
        id: 'pl-default',
        name: 'default',
        isDefault: true,
        weight: 3,
        shuffle: true,
        enabled: true,
      },
    ];
  }
  return list.map((pl, idx) => ({
    id: sanitizeFirestoreDocId(pl.id || `pl-${idx + 1}`, `pl-${idx + 1}`),
    name: sanitizeStringBound(pl.name, 50, 'default') || 'default',
    isDefault: Boolean(pl.isDefault),
    weight: Math.max(1, Math.min(10, Math.round(Number(pl.weight) || 3))),
    shuffle: pl.shuffle !== false,
    enabled: pl.enabled !== false,
  }));
}

export function sanitizeHostedTracksForCloud(tracks: HostedTrack[] | undefined): HostedTrack[] {
  if (!Array.isArray(tracks)) return [];
  return tracks.map((tr, idx) => ({
    id: sanitizeFirestoreDocId(tr.id || `ht-${idx + 1}`, `ht-${idx + 1}`),
    title: sanitizeStringBound(tr.title, 120, 'Track') || 'Track',
    artist: sanitizeStringBound(tr.artist, 120, 'AutoDJ Upload') || 'AutoDJ Upload',
    durationSec: Math.max(1, Math.round(Number(tr.durationSec) || 180)),
    fileName: sanitizeStringBound(tr.fileName, 160, 'track.mp3') || 'track.mp3',
    mimeType: sanitizeStringBound(tr.mimeType, 80, 'audio/mpeg') || 'audio/mpeg',
    playlistId: sanitizeStringBound(tr.playlistId, 64, ''),
    uploadedAt: sanitizeStringBound(tr.uploadedAt, 64, new Date().toISOString()),
    sizeBytes: Math.max(0, Math.round(Number(tr.sizeBytes) || 0)),
  }));
}

export function buildFirestoreStationPayloads(
  uid: string,
  station: HostedStation
): {
  stationId: string;
  slug: string;
  hostedPayload: Record<string, unknown>;
  publicPayload: Record<string, unknown>;
} {
  const stationId = sanitizeFirestoreDocId(station.id, `st-${Date.now()}`).slice(0, 64);
  const slug = sanitizeFirestoreDocId(
    station.slug || slugifyStationName(station.name || 'station'),
    'station'
  ).slice(0, 80);
  const name = sanitizeStringBound(station.name, 60, 'Live Radio');
  const safeName = name.length >= 2 ? name : `${name} FM`.slice(0, 60);
  const tagline = sanitizeStringBound(station.tagline, 120, '');
  const genre = sanitizeStringBound(station.genre, 40, '');
  const ownerUid = sanitizeFirestoreDocId(uid, 'user');
  const ownerLabel = sanitizeStringBound(station.ownerLabel, 60, 'Creator') || 'Creator';

  const creds = station.hostingCredentials || buildStationHostingCredentials(slug);
  const safeCreds = {
    icecastMount: sanitizeStringBound(creds.icecastMount, 100, `/live/${slug}`),
    shoutcastMount: sanitizeStringBound(creds.shoutcastMount, 100, `/stream/${slug}`),
    shoutcastSid: sanitizeStringBound(creds.shoutcastSid, 20, '1'),
    sourceUsername: sanitizeStringBound(creds.sourceUsername, 40, 'source'),
    sourcePassword:
      sanitizeStringBound(creds.sourcePassword, 128, '') ||
      buildStationHostingCredentials(slug).sourcePassword,
    djUsername: sanitizeStringBound(creds.djUsername, 40, `dj-${slug}`),
    rotatedAt: sanitizeStringBound(creds.rotatedAt, 64, new Date().toISOString()),
  };
  if (safeCreds.sourcePassword.length < 6) {
    safeCreds.sourcePassword = `${safeCreds.sourcePassword}000000`.slice(0, 12);
  }

  const playlists = sanitizeHostedPlaylistsForCloud(station.playlists);
  const tracks = sanitizeHostedTracksForCloud(station.tracks);
  const queueIds = (Array.isArray(station.queueIds) ? station.queueIds : [])
    .map((id) => sanitizeStringBound(id, 64, ''))
    .filter(Boolean);
  const logoUrl = sanitizeStringBound(station.logoUrl, 300, '');

  const liveMeta = station.liveMetadata
    ? {
        title: sanitizeStringBound(station.liveMetadata.title, 120, 'Live Show'),
        artist: sanitizeStringBound(station.liveMetadata.artist, 120, safeName),
        updatedAt: sanitizeStringBound(
          station.liveMetadata.updatedAt,
          64,
          new Date().toISOString()
        ),
      }
    : undefined;

  const hostedPayload: Record<string, unknown> = {
    id: stationId,
    slug,
    name: safeName,
    tagline,
    genre,
    ...(logoUrl ? { logoUrl } : {}),
    ownerUid,
    ownerLabel,
    autoDjEnabled: Boolean(station.autoDjEnabled),
    shuffleAudio: Boolean(station.shuffleAudio),
    autoJinglesAfterThreeSongs: Boolean(station.autoJinglesAfterThreeSongs),
    autoDjEpochMs: Number(station.autoDjEpochMs) || Date.now(),
    isLiveDjActive: Boolean(station.isLiveDjActive),
    hostingCredentials: safeCreds,
    playlists,
    tracks,
    queueIds,
    ...(liveMeta ? { liveMetadata: liveMeta } : {}),
  };

  const publicPayload: Record<string, unknown> = {
    stationId,
    slug,
    name: safeName,
    tagline,
    genre,
    ...(logoUrl ? { logoUrl } : {}),
    ownerUid,
    ownerLabel,
    autoDjEnabled: Boolean(station.autoDjEnabled),
    shuffleAudio: Boolean(station.shuffleAudio),
    autoJinglesAfterThreeSongs: Boolean(station.autoJinglesAfterThreeSongs),
    autoDjEpochMs: Number(station.autoDjEpochMs) || Date.now(),
    isLiveDjActive: Boolean(station.isLiveDjActive),
    icecastMount: safeCreds.icecastMount,
    shoutcastMount: safeCreds.shoutcastMount,
    shoutcastSid: safeCreds.shoutcastSid,
    sourceUsername: safeCreds.sourceUsername,
    playlists,
    tracks,
    queueIds,
    ...(liveMeta ? { liveMetadata: liveMeta } : {}),
  };

  return { stationId, slug, hostedPayload, publicPayload };
}

export function mapCloudDocToHostedStation(
  docData: Record<string, unknown>
): HostedStation | null {
  const id = String(docData.id || docData.stationId || '').trim();
  const slug = String(docData.slug || '').trim();
  const name = String(docData.name || '').trim();
  if (!id || !slug || !name) return null;

  const createdRaw = docData.createdAt as { toDate?: () => Date } | string | undefined;
  const createdAt =
    typeof createdRaw === 'string'
      ? createdRaw
      : createdRaw && typeof createdRaw.toDate === 'function'
        ? createdRaw.toDate().toISOString()
        : new Date().toISOString();

  const rawCreds = (docData.hostingCredentials || {}) as Record<string, unknown>;
  const fallbackCreds = buildStationHostingCredentials(slug);
  const hostingCredentials = {
    icecastMount: String(rawCreds.icecastMount || docData.icecastMount || fallbackCreds.icecastMount),
    shoutcastMount: String(
      rawCreds.shoutcastMount || docData.shoutcastMount || fallbackCreds.shoutcastMount
    ),
    shoutcastSid: String(rawCreds.shoutcastSid || docData.shoutcastSid || fallbackCreds.shoutcastSid),
    sourceUsername: String(
      rawCreds.sourceUsername || docData.sourceUsername || fallbackCreds.sourceUsername
    ),
    sourcePassword: String(rawCreds.sourcePassword || fallbackCreds.sourcePassword),
    djUsername: String(rawCreds.djUsername || fallbackCreds.djUsername),
    rotatedAt: String(rawCreds.rotatedAt || fallbackCreds.rotatedAt),
  };

  return {
    id,
    slug,
    name,
    tagline: String(docData.tagline || ''),
    genre: String(docData.genre || ''),
    ...(typeof docData.logoUrl === 'string' && docData.logoUrl ? { logoUrl: docData.logoUrl } : {}),
    createdAt,
    ownerUserId: String(docData.ownerUid || '') || undefined,
    ownerLabel: String(docData.ownerLabel || '') || undefined,
    hostingCredentials,
    autoDjEnabled: docData.autoDjEnabled !== false,
    shuffleAudio: Boolean(docData.shuffleAudio),
    autoJinglesAfterThreeSongs: Boolean(docData.autoJinglesAfterThreeSongs),
    autoDjEpochMs: Number(docData.autoDjEpochMs) || Date.now(),
    isLiveDjActive: Boolean(docData.isLiveDjActive),
    ...(docData.liveMetadata
      ? { liveMetadata: docData.liveMetadata as HostedStation['liveMetadata'] }
      : {}),
    playlists: Array.isArray(docData.playlists)
      ? (docData.playlists as HostedPlaylist[])
      : sanitizeHostedPlaylistsForCloud(undefined),
    tracks: Array.isArray(docData.tracks) ? (docData.tracks as HostedTrack[]) : [],
    queueIds: Array.isArray(docData.queueIds) ? (docData.queueIds as string[]) : [],
    sessions: [],
  };
}

export function mergeHostedStations(
  primary: HostedStation[],
  secondary: HostedStation[]
): HostedStation[] {
  const byId = new Map<string, HostedStation>();
  const seenSlugs = new Set<string>();

  for (const st of primary) {
    if (!st?.id || !st?.slug) continue;
    byId.set(st.id, st);
    seenSlugs.add(st.slug);
  }

  for (const st of secondary) {
    if (!st?.id || !st?.slug) continue;
    const existing = byId.get(st.id);
    if (existing) {
      // Preserve richer tracks/sessions/credentials if server has live sessions or tracks
      const mergedTracks = existing.tracks.length >= st.tracks.length ? existing.tracks : st.tracks;
      const mergedSessions = existing.sessions.length >= st.sessions.length ? existing.sessions : st.sessions;
      byId.set(st.id, {
        ...st,
        ...existing,
        tracks: mergedTracks,
        sessions: mergedSessions,
      });
    } else if (!seenSlugs.has(st.slug)) {
      byId.set(st.id, st);
      seenSlugs.add(st.slug);
    }
  }

  return Array.from(byId.values()).sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
}

export interface StudioWorkspaceSnapshot {
  ownerUid: string;
  activeStationId: string;
  workspaceMode: AppWorkspaceMode;
  stations: StationProfile[];
  updatedAt: string;
}

export function sanitizeStudioStationsForVault(stations: StationProfile[]): StationProfile[] {
  if (!Array.isArray(stations)) return [];
  return stations.slice(0, 20).map((st, idx) => ({
    ...st,
    id: sanitizeFirestoreDocId(st.id || `station-${idx + 1}`, `station-${idx + 1}`).slice(0, 64),
    name: sanitizeStringBound(st.name, 60, 'My Radio Station') || 'My Radio Station',
    tagline: sanitizeStringBound(st.tagline, 120, ''),
    category: sanitizeStringBound(st.category, 40, 'Radio') || 'Radio',
    shuffleAudio: Boolean(st.shuffleAudio),
    autoJinglesAfterThreeSongs: Boolean(st.autoJinglesAfterThreeSongs),
    tracks: (Array.isArray(st.tracks) ? st.tracks : []).map((tr) => ({
      ...tr,
      title: sanitizeStringBound(tr.title, 120, 'Track') || 'Track',
      artist: sanitizeStringBound(tr.artist, 120, 'Artist') || 'Artist',
      audioUrl: tr.audioUrl?.startsWith('blob:') ? undefined : tr.audioUrl,
    })),
    jingles: (Array.isArray(st.jingles) ? st.jingles : []).slice(0, 50).map((jg) => ({
      ...jg,
      audioUrl: jg.audioUrl?.startsWith('blob:') ? undefined : jg.audioUrl,
    })),
    episodes: (Array.isArray(st.episodes) ? st.episodes : []).slice(0, 100).map((ep) => ({
      ...ep,
      title: sanitizeStringBound(ep.title, 120, 'Episode') || 'Episode',
      description: sanitizeStringBound(ep.description, 400, ''),
      audioUrl: ep.audioUrl?.startsWith('blob:') ? undefined : ep.audioUrl,
    })),
    schedule: (Array.isArray(st.schedule) ? st.schedule : []).slice(0, 100),
    playlists: (Array.isArray(st.playlists) ? st.playlists : []).slice(0, 25),
    geoIpRules: (Array.isArray(st.geoIpRules) ? st.geoIpRules : []).slice(0, 50),
    campaigns: (Array.isArray(st.campaigns) ? st.campaigns : []).slice(0, 30),
    upNextIds: Array.isArray(st.upNextIds) ? st.upNextIds : [],
    videoStream: (() => {
      const normalized = normalizeVideoStreamConfig(st.videoStream, st.coverImage);
      const banner = normalized.bannerImageUrl || '';
      return {
        ...normalized,
        bannerImageUrl:
          banner.startsWith('blob:') || banner.length > 500_000
            ? st.coverImage || ''
            : banner,
      };
    })(),
  }));
}

export function buildFirestoreStudioWorkspacePayload(
  uid: string,
  workspace: {
    activeStationId: string;
    workspaceMode: AppWorkspaceMode;
    stations: StationProfile[];
  }
): Record<string, unknown> {
  const ownerUid = sanitizeFirestoreDocId(uid, 'user');
  const stations = sanitizeStudioStationsForVault(workspace.stations);
  const activeStationId = sanitizeStringBound(
    workspace.activeStationId || stations[0]?.id || '',
    64,
    ''
  );
  const workspaceMode: AppWorkspaceMode = workspace.workspaceMode === 'station' ? 'station' : 'live';
  return {
    ownerUid,
    activeStationId,
    workspaceMode,
    stations,
  };
}

export function mapCloudDocToStudioWorkspace(
  docData: Record<string, unknown>
): StudioWorkspaceSnapshot | null {
  const ownerUid = String(docData.ownerUid || '').trim();
  if (!ownerUid || !Array.isArray(docData.stations)) return null;
  const updatedRaw = docData.updatedAt as { toDate?: () => Date } | string | undefined;
  const updatedAt =
    typeof updatedRaw === 'string'
      ? updatedRaw
      : updatedRaw && typeof updatedRaw.toDate === 'function'
        ? updatedRaw.toDate().toISOString()
        : new Date().toISOString();
  const stations = sanitizeStudioStationsForVault(docData.stations as StationProfile[]);
  if (stations.length === 0) return null;
  return {
    ownerUid,
    activeStationId: String(docData.activeStationId || stations[0]?.id || ''),
    workspaceMode: docData.workspaceMode === 'station' ? 'station' : 'live',
    stations,
    updatedAt,
  };
}

export function isLocalWorkspaceOwner(userId: string | null | undefined): boolean {
  const normalized = String(userId || '').trim();
  return (
    !normalized ||
    normalized === 'local-free-studio' ||
    normalized === 'local-offline-studio' ||
    normalized.startsWith('local-')
  );
}

export function pickLatestStudioWorkspace(
  primary: StudioWorkspaceSnapshot | null,
  secondary: StudioWorkspaceSnapshot | null
): StudioWorkspaceSnapshot | null {
  if (!primary) return secondary;
  if (!secondary) return primary;
  const primaryTime = Date.parse(primary.updatedAt || '') || 0;
  const secondaryTime = Date.parse(secondary.updatedAt || '') || 0;
  return secondaryTime > primaryTime ? secondary : primary;
}
