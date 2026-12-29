import type {
  HostedAnalyticsSnapshot,
  HostedNowPlaying,
  HostedPlaylist,
  HostedStation,
  HostedStationCredentials,
  HostedTrack,
} from '../types/studio.ts';

const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

export function generateHostingPassword(length = 12): string {
  const bytes = new Uint8Array(length);
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += PASSWORD_ALPHABET[bytes[i] % PASSWORD_ALPHABET.length];
  }
  return out;
}

export function buildStationHostingCredentials(
  slug: string,
  existingPassword?: string
): HostedStationCredentials {
  const cleanSlug = slugifyStationName(slug);
  return {
    icecastMount: `/live/${cleanSlug}`,
    shoutcastMount: `/stream/${cleanSlug}`,
    shoutcastSid: '1',
    sourceUsername: 'source',
    sourcePassword: existingPassword || generateHostingPassword(12),
    djUsername: `dj_${cleanSlug.replace(/[^a-z0-9]/g, '').slice(0, 12) || 'host'}`,
    rotatedAt: new Date().toISOString(),
  };
}

export function normalizeAccessPointPath(raw: string): string {
  const cleaned = (raw || '').trim().split(/[?#]/)[0];
  if (!cleaned) return '';
  return cleaned.startsWith('/') ? cleaned.toLowerCase() : `/${cleaned.toLowerCase()}`;
}

export function findHostedStationByAccessPoint(
  stations: HostedStation[],
  accessPoint: string
): HostedStation | undefined {
  const normalized = normalizeAccessPointPath(accessPoint);
  if (!normalized || normalized === '/') return undefined;
  const bareSlug = normalized
    .replace(/^\/+(?:live|stream)\//, '')
    .replace(/^\//, '')
    .replace(/\.[a-z0-9]+$/i, '');

  return stations.find((st) => {
    const creds = st.hostingCredentials;
    const iceMount = normalizeAccessPointPath(creds?.icecastMount || `/live/${st.slug}`);
    const scMount = normalizeAccessPointPath(creds?.shoutcastMount || `/stream/${st.slug}`);
    return (
      normalized === iceMount ||
      normalized === scMount ||
      normalized === `/${st.slug.toLowerCase()}` ||
      (bareSlug.length > 0 && bareSlug === st.slug.toLowerCase())
    );
  });
}

export function resolveHostedStationForBroadcast(
  stations: HostedStation[],
  params: {
    mountPoint?: string;
    stationId?: string;
    hostedStationId?: string;
    hostedStationSlug?: string;
    ownerUserId?: string | null;
    allowOwnerFallback?: boolean;
  }
): {
  matchedByAccessPoint: HostedStation | undefined;
  matchedHostedStation: HostedStation | undefined;
} {
  const matchedByAccessPoint = findHostedStationByAccessPoint(
    stations,
    params.mountPoint || ''
  );
  if (matchedByAccessPoint) {
    return {
      matchedByAccessPoint,
      matchedHostedStation: matchedByAccessPoint,
    };
  }

  const canAccess = (st: HostedStation) =>
    !st.ownerUserId || (Boolean(params.ownerUserId) && st.ownerUserId === params.ownerUserId);

  const explicitId = (params.hostedStationId || '').trim();
  const explicitSlug = sanitizeSafeId(params.hostedStationSlug || '').toLowerCase();
  const byExplicit = stations.find(
    (st) =>
      canAccess(st) &&
      ((explicitId && st.id === explicitId) ||
        (explicitSlug && st.slug.toLowerCase() === explicitSlug))
  );
  if (byExplicit) {
    return {
      matchedByAccessPoint: undefined,
      matchedHostedStation: byExplicit,
    };
  }

  const bareMount = normalizeAccessPointPath(params.mountPoint || '').replace(/^\//, '');
  const byStationOrSlug = stations.find(
    (st) =>
      (params.stationId && st.id === params.stationId) ||
      (bareMount && st.slug.toLowerCase() === bareMount)
  );
  if (byStationOrSlug) {
    return {
      matchedByAccessPoint: undefined,
      matchedHostedStation: byStationOrSlug,
    };
  }

  if (params.allowOwnerFallback) {
    const owned = params.ownerUserId
      ? stations.find((st) => st.ownerUserId === params.ownerUserId)
      : undefined;
    if (owned) {
      return { matchedByAccessPoint: undefined, matchedHostedStation: owned };
    }
    if (stations.length === 1 && !stations[0].ownerUserId) {
      return { matchedByAccessPoint: undefined, matchedHostedStation: stations[0] };
    }
  }

  return {
    matchedByAccessPoint: undefined,
    matchedHostedStation: undefined,
  };
}

export function verifyStationSourceCredentials(
  station: HostedStation,
  username: string,
  password: string
): boolean {
  const creds = station.hostingCredentials;
  if (!creds || !creds.sourcePassword) return false;

  const cleanUser = (username || '').trim().toLowerCase();
  const allowedUsers = new Set([
    creds.sourceUsername.toLowerCase(),
    creds.djUsername.toLowerCase(),
    'admin',
    '',
  ]);
  if (!allowedUsers.has(cleanUser)) return false;

  const rawPass = String(password || '');
  // Support Shoutcast v2 "sid:password" or "user:password" combined password format
  const colonIdx = rawPass.indexOf(':');
  const candidatePass =
    colonIdx > 0 && /^\d+$/.test(rawPass.slice(0, colonIdx))
      ? rawPass.slice(colonIdx + 1)
      : rawPass;

  if (candidatePass.length !== creds.sourcePassword.length) return false;
  let diff = 0;
  for (let i = 0; i < creds.sourcePassword.length; i += 1) {
    diff |= candidatePass.charCodeAt(i) ^ creds.sourcePassword.charCodeAt(i);
  }
  return diff === 0;
}

export function isSelfHostMatch(targetHost: string, requestHostCandidates: string[]): boolean {
  const target = (targetHost || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/:\d+$/, '');
  if (!target) return false;
  if (
    target === 'localhost' ||
    target === '127.0.0.1' ||
    target === '::1' ||
    target === '0.0.0.0' ||
    target === 'studio-relay'
  ) {
    return true;
  }
  return requestHostCandidates.some((candidate) => {
    const clean = (candidate || '')
      .split(',')[0]
      .trim()
      .toLowerCase()
      .replace(/^\[|\]$/g, '')
      .replace(/:\d+$/, '');
    return clean.length > 0 && clean === target;
  });
}

export function slugifyStationName(rawName: string): string {
  const cleaned = rawName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return cleaned || `station-${Date.now().toString(36)}`;
}

export function sanitizeSafeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
}

export function validateCreateStationInput(input: {
  name: string;
  genre?: string;
  tagline?: string;
}): {
  valid: boolean;
  name: string;
  genre: string;
  tagline: string;
  error?: string;
} {
  const name = (input.name || '').trim().replace(/\s+/g, ' ');
  if (name.length < 2) {
    return {
      valid: false,
      name,
      genre: (input.genre || '').trim(),
      tagline: (input.tagline || '').trim(),
      error: 'Station name must be at least 2 characters.',
    };
  }
  if (name.length > 60) {
    return {
      valid: false,
      name,
      genre: (input.genre || '').trim(),
      tagline: (input.tagline || '').trim(),
      error: 'Station name must be 60 characters or fewer.',
    };
  }
  return {
    valid: true,
    name,
    genre: (input.genre || 'Independent Radio').trim().slice(0, 40) || 'Independent Radio',
    tagline:
      (input.tagline || '24/7 Hosted Internet Radio & Live Studio').trim().slice(0, 120) ||
      '24/7 Hosted Internet Radio & Live Studio',
  };
}

export function validateRasterLogoBuffer(
  bytes: Uint8Array,
  declaredMimeType = ''
): { valid: boolean; mimeType: string; ext: string; error?: string } {
  if (!bytes || bytes.length === 0) {
    return { valid: false, mimeType: '', ext: '', error: 'Logo file is empty.' };
  }
  if (bytes.length > 10 * 1024 * 1024) {
    return {
      valid: false,
      mimeType: '',
      ext: '',
      error: 'Logo image must be 10 MB or smaller.',
    };
  }
  const lower = (declaredMimeType || '').toLowerCase();
  if (lower.includes('svg')) {
    return {
      valid: false,
      mimeType: '',
      ext: '',
      error: 'Upload a PNG, JPG, WebP, or GIF image for your station logo.',
    };
  }

  // PNG magic: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return { valid: true, mimeType: 'image/png', ext: '.png' };
  }
  // JPEG magic: FF D8 FF
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { valid: true, mimeType: 'image/jpeg', ext: '.jpg' };
  }
  // WebP magic: RIFF....WEBP
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { valid: true, mimeType: 'image/webp', ext: '.webp' };
  }
  // GIF magic: GIF87a / GIF89a
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return { valid: true, mimeType: 'image/gif', ext: '.gif' };
  }

  return {
    valid: false,
    mimeType: '',
    ext: '',
    error: 'Unsupported image format. Upload a valid PNG, JPG, WebP, or GIF file.',
  };
}

function deterministicShuffleTracks(tracks: HostedTrack[], seedInput: number): HostedTrack[] {
  const copy = [...tracks];
  let seed = (Math.abs(Math.floor(seedInput || 1)) % 2147483647) || 1337;
  for (let i = copy.length - 1; i > 0; i -= 1) {
    seed = (seed * 48271) % 2147483647;
    const j = seed % (i + 1);
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

export function buildAutoDjRotationList(station: HostedStation): {
  activePlaylistName: string;
  orderedTracks: HostedTrack[];
} {
  const enabledPlaylists = station.playlists.filter((pl) => pl.enabled);
  const playlistIds = new Set(enabledPlaylists.map((pl) => pl.id));

  // Build weighted rotation across active playlists so higher-weight playlists appear proportionally
  const playlistTracksMap = new Map<string, HostedTrack[]>();
  for (const pl of enabledPlaylists) {
    const tracks = station.tracks.filter((t) => t.playlistId === pl.id);
    if (tracks.length > 0) {
      playlistTracksMap.set(pl.id, tracks);
    }
  }

  let orderedTracks: HostedTrack[] = [];
  if (playlistTracksMap.size > 0) {
    const maxLen = Math.max(...Array.from(playlistTracksMap.values()).map((arr) => arr.length));
    for (let round = 0; round < maxLen; round += 1) {
      for (const pl of enabledPlaylists) {
        const list = playlistTracksMap.get(pl.id);
        if (!list || round >= list.length) continue;
        orderedTracks.push(list[round]);
      }
    }
  } else {
    // Fallback to any tracks belonging to active playlists, or all tracks on station if playlists are empty
    orderedTracks = station.tracks.filter(
      (tr) => playlistIds.size === 0 || playlistIds.has(tr.playlistId)
    );
    if (orderedTracks.length === 0) {
      orderedTracks = [...station.tracks];
    }
  }

  if (station.shuffleAudio && orderedTracks.length > 2) {
    orderedTracks = deterministicShuffleTracks(orderedTracks, station.autoDjEpochMs);
  }

  // Honor explicit queue items first
  if (station.queueIds.length > 0 && station.tracks.length > 0) {
    const queued = station.queueIds
      .map((id) => station.tracks.find((t) => t.id === id))
      .filter((t): t is HostedTrack => Boolean(t));
    if (queued.length > 0) {
      const queuedSet = new Set(queued.map((t) => t.id));
      orderedTracks = [...queued, ...orderedTracks.filter((t) => !queuedSet.has(t.id))];
    }
  }

  const activePl =
    enabledPlaylists.find((p) => station.tracks.some((t) => t.playlistId === p.id)) ||
    enabledPlaylists[0] ||
    station.playlists[0];

  return {
    activePlaylistName: activePl?.name || 'default',
    orderedTracks,
  };
}

/**
 * Pure deterministic 24/7 wall-clock scheduler for offline AutoDJ playback.
 * Plays tracks sequentially one after another, finishing each song before advancing.
 */
export function computeServerAutoDjPosition(
  station: HostedStation,
  nowMs: number,
  liveRelayAvailable = false
): HostedNowPlaying {
  const { activePlaylistName, orderedTracks } = buildAutoDjRotationList(station);

  if (station.isLiveDjActive && liveRelayAvailable) {
    return {
      stationId: station.id,
      slug: station.slug,
      stationName: station.name,
      tagline: station.tagline,
      genre: station.genre,
      ...(station.logoUrl ? { logoUrl: station.logoUrl } : {}),
      mode: 'live',
      activePlaylistName: 'Live Broadcast',
      currentTrack: null,
      nextTrack: null,
      elapsedSec: 0,
      durationSec: 0,
      audioUrl: `/api/hosting/stations/${encodeURIComponent(station.slug)}/stream`,
      liveMetadata: station.liveMetadata || {
        title: `${station.name} Live Broadcast`,
        artist: 'Live Host On Air',
        updatedAt: new Date(nowMs).toISOString(),
      },
    };
  }

  if (!station.autoDjEnabled || orderedTracks.length === 0) {
    return {
      stationId: station.id,
      slug: station.slug,
      stationName: station.name,
      tagline: station.tagline,
      genre: station.genre,
      ...(station.logoUrl ? { logoUrl: station.logoUrl } : {}),
      mode: station.autoDjEnabled ? 'autodj' : 'offline',
      activePlaylistName,
      currentTrack: orderedTracks[0] || null,
      nextTrack: orderedTracks[1] || orderedTracks[0] || null,
      elapsedSec: 0,
      durationSec: orderedTracks[0]?.durationSec || 0,
      audioUrl: orderedTracks[0] ? `/api/hosting/audio/${orderedTracks[0].id}` : null,
      liveMetadata: station.liveMetadata,
    };
  }

  const totalLoopDurationSec = orderedTracks.reduce(
    (sum, t) => sum + Math.max(1, Math.round(t.durationSec || 180)),
    0
  );
  const elapsedTotalSec = Math.max(0, Math.floor((nowMs - station.autoDjEpochMs) / 1000));
  const loopOffset = totalLoopDurationSec > 0 ? elapsedTotalSec % totalLoopDurationSec : 0;

  let cursor = 0;
  let activeIdx = 0;
  let trackElapsed = 0;
  for (let i = 0; i < orderedTracks.length; i += 1) {
    const dur = Math.max(1, Math.round(orderedTracks[i].durationSec || 180));
    if (loopOffset < cursor + dur) {
      activeIdx = i;
      trackElapsed = loopOffset - cursor;
      break;
    }
    cursor += dur;
  }

  const currentTrack = orderedTracks[activeIdx];
  const nextTrack = orderedTracks[(activeIdx + 1) % orderedTracks.length] || null;
  const activePlForTrack =
    station.playlists.find((pl) => pl.id === currentTrack.playlistId)?.name || activePlaylistName;

  return {
    stationId: station.id,
    slug: station.slug,
    stationName: station.name,
    tagline: station.tagline,
    genre: station.genre,
    ...(station.logoUrl ? { logoUrl: station.logoUrl } : {}),
    mode: 'autodj',
    activePlaylistName: activePlForTrack,
    currentTrack,
    nextTrack,
    elapsedSec: trackElapsed,
    durationSec: Math.max(1, Math.round(currentTrack.durationSec || 180)),
    audioUrl: `/api/hosting/audio/${currentTrack.id}`,
    liveMetadata: station.liveMetadata,
  };
}

export function detectListenerDevice(userAgent: string): 'Browser' | 'Android' {
  const ua = (userAgent || '').toLowerCase();
  if (ua.includes('android')) {
    return 'Android';
  }
  return 'Browser';
}

export function computeHostedAnalyticsSnapshot(
  station: HostedStation,
  nowMs: number
): HostedAnalyticsSnapshot {
  const sessions = station.sessions || [];
  const totalSessions = sessions.length;
  const totalSec = sessions.reduce((sum, s) => sum + Math.max(0, s.durationSec), 0);
  const totalListeningHours = Number((totalSec / 3600).toFixed(1));
  const avgListeningMinutes =
    totalSessions > 0 ? Number((totalSec / 60 / totalSessions).toFixed(1)) : 0;

  const spanHours = Math.max(
    1,
    (nowMs - new Date(station.createdAt || nowMs).getTime()) / (1000 * 3600)
  );
  const avgSessionsPerHour =
    totalSessions > 0 ? Number(Math.max(0.1, totalSessions / spanHours).toFixed(1)) : 0;

  const activeThreshold = nowMs - 45 * 1000;
  const activeListenersNow = sessions.filter(
    (s) => new Date(s.lastPingIso).getTime() >= activeThreshold
  ).length;

  let browserCount = 0;
  let androidCount = 0;
  const regionMap = new Map<string, number>();
  const hourCounts = new Array<number>(24).fill(0);

  for (const s of sessions) {
    if (s.device === 'Android') androidCount += 1;
    else browserCount += 1;

    const cc = (s.countryCode || '').trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(cc)) {
      regionMap.set(cc, (regionMap.get(cc) || 0) + 1);
    }

    const dt = new Date(s.startedAtIso);
    const hr = Number.isNaN(dt.getTime()) ? new Date(nowMs).getUTCHours() : dt.getUTCHours();
    hourCounts[hr] = (hourCounts[hr] || 0) + 1;
  }

  const regionalStats = Array.from(regionMap.entries())
    .map(([countryCode, count]) => ({ countryCode, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);

  const hourlyStats = hourCounts.map((count, hourUtc) => ({
    hourUtc,
    label: `${String(hourUtc).padStart(2, '0')}:00`,
    count,
  }));

  return {
    totalSessions,
    totalListeningHours,
    avgListeningMinutes,
    avgSessionsPerHour,
    activeListenersNow,
    deviceStats: [
      { label: 'Browser', count: browserCount },
      { label: 'Android', count: androidCount },
    ],
    regionalStats,
    hourlyStats,
  };
}

export function getTimeGreeting(date = new Date()): string {
  const hr = date.getHours();
  if (hr < 12) return 'Good Morning';
  if (hr < 17) return 'Good Afternoon';
  return 'Good Evening';
}

export function countPlaylistSongs(station: HostedStation, playlist: HostedPlaylist): number {
  return station.tracks.filter((t) => t.playlistId === playlist.id).length;
}

export function normalizePublicOriginUrl(rawOrigin: string): string {
  const trimmed = (rawOrigin || '').trim();
  if (!trimmed) return '';
  try {
    const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed);
    const withScheme = hasScheme ? trimmed : `https://${trimmed}`;
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return '';
  }
}

export function isPrivateDevPreviewOrigin(rawOrigin: string): boolean {
  const normalized = normalizePublicOriginUrl(rawOrigin);
  if (!normalized) return true;
  try {
    const parsed = new URL(normalized);
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host.startsWith('ais-dev-')
    );
  } catch {
    return true;
  }
}

/**
 * Resolves the externally accessible public origin for Chrome, Safari, mobile browsers,
 * and radio directories. Maps AI Studio dev preview origins (`ais-dev-*`) to their
 * public Shared App counterpart (`ais-pre-*`) when no custom domain is configured.
 */
export function resolvePublicShareOrigin(
  browserOrigin: string,
  configuredPublicOrigin?: string,
  customOrigin?: string
): string {
  const safeCustom = customOrigin ? normalizePublicOriginUrl(customOrigin) : '';
  if (safeCustom) return safeCustom;

  const safeConfigured = configuredPublicOrigin
    ? normalizePublicOriginUrl(configuredPublicOrigin)
    : '';
  const safeBrowser = normalizePublicOriginUrl(browserOrigin);

  const mapDevToShared = (origin: string): string => {
    if (!origin) return '';
    try {
      const parsed = new URL(origin);
      if (parsed.hostname.toLowerCase().startsWith('ais-dev-')) {
        const publicHost = parsed.host.replace(/^ais-dev-/i, 'ais-pre-');
        return `https://${publicHost}`;
      }
      return `${parsed.protocol}//${parsed.host}`;
    } catch {
      return origin;
    }
  };

  if (safeBrowser) {
    const mappedBrowser = mapDevToShared(safeBrowser);
    if (!isPrivateDevPreviewOrigin(mappedBrowser)) {
      return mappedBrowser;
    }
  }

  if (safeConfigured) {
    const mappedConfigured = mapDevToShared(safeConfigured);
    if (!isPrivateDevPreviewOrigin(mappedConfigured)) {
      return mappedConfigured;
    }
    return mappedConfigured;
  }

  return safeBrowser || 'http://localhost:3000';
}

export interface AccessibleStationLinks {
  publicOrigin: string;
  listenerPageUrl: string;
  websiteUrl: string;
  streamUrl: string;
  legacyStreamUrl: string;
  m3uUrl: string;
  plsUrl: string;
}

export function buildAccessibleStationLinks(
  slug: string,
  publicOrigin: string
): AccessibleStationLinks {
  const base = normalizePublicOriginUrl(publicOrigin) || 'http://localhost:3000';
  const encSlug = encodeURIComponent(slug);
  const listenerPageUrl = `${base}/listen/${encSlug}`;
  return {
    publicOrigin: base,
    listenerPageUrl,
    websiteUrl: listenerPageUrl,
    streamUrl: `${base}/api/hosting/stations/${encSlug}/stream.mp3`,
    legacyStreamUrl: `${base}/api/hosting/stations/${encSlug}/stream`,
    m3uUrl: `${base}/api/hosting/stations/${encSlug}/listen.m3u`,
    plsUrl: `${base}/api/hosting/stations/${encSlug}/listen.pls`,
  };
}

