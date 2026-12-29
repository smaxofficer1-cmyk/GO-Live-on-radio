import type {
  AdCampaign,
  AdInsertionConfig,
  EncoderConfig,
  GeoIpMode,
  GeoIpRule,
  JinglePadItem,
  Playlist,
  ScheduledShow,
  StationProfile,
  StreamRelay,
  TeamRole,
  TrackItem,
  WidgetConfig,
} from '../types/studio.ts';

export function formatDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function getMountSlug(mountPoint: string): string {
  const cleanMount = (mountPoint || '').trim().startsWith('/')
    ? (mountPoint || '').trim()
    : `/${(mountPoint || '').trim()}`;
  return (
    cleanMount
      .replace(/^\//, '')
      .replace(/\.[a-z0-9]+$/i, '')
      .replace(/[^a-zA-Z0-9_-]/g, '') || 'live'
  );
}

export function buildPublicStreamUrls(
  encoder: EncoderConfig,
  originBase = ''
): {
  directUrl: string;
  hlsUrl: string;
  plsUrl: string;
} {
  const cleanMount = encoder.mountPoint.startsWith('/')
    ? encoder.mountPoint
    : `/${encoder.mountPoint}`;
  const slug = getMountSlug(encoder.mountPoint);

  if (encoder.mode === 'studio-relay') {
    const base = originBase.replace(/\/$/, '');
    return {
      directUrl: `${base}/api/stream/live/${slug}`,
      hlsUrl: `${base}/api/stream/hls/${slug}/playlist.m3u8`,
      plsUrl: `${base}/api/stream/live/${slug}`,
    };
  }

  const cleanHost = (encoder.serverAddress || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '') || 'your-stream-host.com';

  if (encoder.protocol === 'Shoutcast') {
    return {
      directUrl: `https://${cleanHost}:${encoder.port}/;stream.mp3`,
      hlsUrl: `https://${cleanHost}/hls/${slug}/playlist.m3u8`,
      plsUrl: `https://${cleanHost}:${encoder.port}/listen.pls?sid=1`,
    };
  }

  return {
    directUrl: `https://${cleanHost}:${encoder.port}${cleanMount}`,
    hlsUrl: `https://${cleanHost}/hls/${slug}/playlist.m3u8`,
    plsUrl: `https://${cleanHost}:${encoder.port}${cleanMount}.m3u`,
  };
}

export function isPrivateOrMetadataHost(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '::'
  ) {
    return true;
  }

  // IPv6 private/link-local ranges
  if (host.includes(':')) {
    if (/^(fe80|fc|fd)/i.test(host) || host.startsWith('::ffff:')) {
      return true;
    }
    return false;
  }

  // IPv4 literal check
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }

  return false;
}

export function parseExternalServerString(rawAddress: string): {
  host: string;
  port?: number;
  mountPath?: string;
  useTls?: boolean;
} {
  const trimmed = (rawAddress || '').trim();
  if (!trimmed) {
    return { host: '' };
  }

  let useTls: boolean | undefined;
  let working = trimmed;

  const schemeMatch = working.match(/^([a-z][a-z0-9+.-]*):\/\//i);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (scheme === 'https' || scheme === 'tls' || scheme === 'ssl') {
      useTls = true;
    } else if (scheme === 'http' || scheme === 'icy' || scheme === 'icecast' || scheme === 'shoutcast') {
      useTls = false;
    }
    working = working.slice(schemeMatch[0].length);
  }

  // Strip any pasted user:pass@ credentials before host
  const slashIdx = working.indexOf('/');
  const authorityPart = slashIdx >= 0 ? working.slice(0, slashIdx) : working;
  const pathPart = slashIdx >= 0 ? working.slice(slashIdx) : '';

  const atIdx = authorityPart.lastIndexOf('@');
  const hostPortPart = atIdx >= 0 ? authorityPart.slice(atIdx + 1) : authorityPart;

  let host = hostPortPart;
  let port: number | undefined;

  if (hostPortPart.startsWith('[')) {
    const closeIdx = hostPortPart.indexOf(']');
    if (closeIdx > 0) {
      host = hostPortPart.slice(1, closeIdx);
      const rest = hostPortPart.slice(closeIdx + 1);
      const portMatch = rest.match(/^:(\d{1,5})$/);
      if (portMatch) {
        const p = Number(portMatch[1]);
        if (p >= 1 && p <= 65535) port = p;
      }
    }
  } else {
    const colonCount = (hostPortPart.match(/:/g) || []).length;
    if (colonCount === 1) {
      const [h, pStr] = hostPortPart.split(':');
      host = h;
      if (/^\d{1,5}$/.test(pStr)) {
        const p = Number(pStr);
        if (p >= 1 && p <= 65535) port = p;
      }
    }
  }

  const cleanMountPath = pathPart.split(/[?#]/)[0].trim();
  const mountPath =
    cleanMountPath && cleanMountPath !== '/'
      ? cleanMountPath.replace(/\/{2,}/g, '/')
      : undefined;

  return {
    host: host.trim(),
    port,
    mountPath,
    useTls,
  };
}

export function validateBroadcastServerInput(input: {
  protocol: EncoderConfig['protocol'];
  mode?: 'external' | 'studio-relay';
  useTls?: boolean;
  serverAddress: string;
  port: number;
  mountPoint: string;
}): {
  valid: boolean;
  host: string;
  port: number;
  mountPoint: string;
  useTls: boolean;
  error?: string;
} {
  const parsed = parseExternalServerString(input.serverAddress || '');

  const rawMount = (input.mountPoint || '').trim();
  const chosenMount =
    (!rawMount || rawMount === '/live') && parsed.mountPath ? parsed.mountPath : rawMount || '/live';

  const normalizedMount = chosenMount.replace(/\/{2,}/g, '/');
  const mountPoint = normalizedMount.startsWith('/')
    ? normalizedMount
    : `/${normalizedMount}`;

  if (/[\r\n\s]/.test(mountPoint)) {
    return {
      valid: false,
      host: '',
      port: input.port,
      mountPoint,
      useTls: Boolean(input.useTls),
      error: 'Mount point cannot contain spaces or line breaks.',
    };
  }

  if (input.mode === 'studio-relay') {
    return {
      valid: true,
      host: 'studio-relay',
      port: 3000,
      mountPoint,
      useTls: false,
    };
  }

  const host = parsed.host;
  const isValidHostnameOrIp =
    Boolean(host) &&
    !/[\r\n\s]/.test(host) &&
    (/^[a-zA-Z0-9.-]+$/.test(host) || /^[0-9a-fA-F:]+$/.test(host));

  if (!isValidHostnameOrIp) {
    return {
      valid: false,
      host,
      port: input.port,
      mountPoint,
      useTls: Boolean(input.useTls),
      error: 'Enter a valid server hostname or IP address.',
    };
  }

  const numericInputPort = Number(input.port);
  const port =
    parsed.port &&
    (!numericInputPort ||
      numericInputPort === 80 ||
      numericInputPort === 8000 ||
      numericInputPort === 8040 ||
      numericInputPort === 8443)
      ? parsed.port
      : numericInputPort || parsed.port || 80;

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return {
      valid: false,
      host,
      port: 80,
      mountPoint,
      useTls: Boolean(input.useTls),
      error: 'Port must be a valid number between 1 and 65535.',
    };
  }

  const useTls =
    typeof input.useTls === 'boolean'
      ? input.useTls
      : typeof parsed.useTls === 'boolean'
        ? parsed.useTls
        : port === 443 || port === 8443;

  if (isPrivateOrMetadataHost(host)) {
    return {
      valid: false,
      host,
      port,
      mountPoint,
      useTls,
      error:
        'Private or localhost targets cannot be dialed as external servers. Use the Built-in Studio Relay mode for local studio streaming.',
    };
  }

  return {
    valid: true,
    host,
    port,
    mountPoint,
    useTls,
  };
}

const KNOWN_PLAIN_BROADCAST_PORTS = new Set([80, 8000, 8005, 8020, 8040, 8080, 9000]);
const KNOWN_TLS_BROADCAST_PORTS = new Set([443, 8443, 9443]);

export function resolveUseTlsAfterPortChange(
  nextPort: number,
  currentUseTls: boolean | undefined
): boolean | undefined {
  if (KNOWN_PLAIN_BROADCAST_PORTS.has(nextPort) && currentUseTls === true) {
    return undefined;
  }
  if (KNOWN_TLS_BROADCAST_PORTS.has(nextPort) && currentUseTls === false) {
    return undefined;
  }
  return currentUseTls;
}

export function generateEncoderSnippet(encoder: EncoderConfig, stationName: string): string {
  return [
    `# BUTT / Mixxx / OBS Studio Encoder Preset — ${stationName}`,
    `protocol=${encoder.protocol}`,
    `address=${encoder.serverAddress}`,
    `port=${encoder.port}`,
    `mount=${encoder.mountPoint}`,
    `usr=${encoder.username}`,
    `pass=${encoder.password}`,
    `codec=${encoder.codec}`,
    `bitrate=${encoder.bitrateKbps}`,
    `public=${encoder.publicDirectory ? 1 : 0}`,
  ].join('\n');
}

export function validateGeoIpRuleInput(
  kind: GeoIpRule['kind'],
  rawValue: string
): { valid: boolean; normalized: string; error?: string } {
  const value = rawValue.trim();
  if (!value) {
    return { valid: false, normalized: '', error: 'Value cannot be empty.' };
  }

  if (kind === 'country') {
    const upper = value.toUpperCase();
    if (!/^[A-Z]{2}$/.test(upper)) {
      return {
        valid: false,
        normalized: upper,
        error: 'Use a 2-letter ISO country code (e.g. US, GB, CA).',
      };
    }
    return { valid: true, normalized: upper };
  }

  const ipv4Segment = '(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
  const ipv4Regex = new RegExp(`^${ipv4Segment}(\\.${ipv4Segment}){3}$`);

  if (kind === 'ip') {
    if (!ipv4Regex.test(value)) {
      return {
        valid: false,
        normalized: value,
        error: 'Enter a valid IPv4 address (e.g. 198.51.100.42).',
      };
    }
    return { valid: true, normalized: value };
  }

  // cidr
  const parts = value.split('/');
  if (parts.length !== 2) {
    return {
      valid: false,
      normalized: value,
      error: 'CIDR must include a prefix length (e.g. 102.89.0.0/16).',
    };
  }
  const mask = Number(parts[1]);
  if (!ipv4Regex.test(parts[0]) || !Number.isInteger(mask) || mask < 0 || mask > 32) {
    return {
      valid: false,
      normalized: value,
      error: 'Invalid CIDR range (use IPv4/0..32).',
    };
  }
  return { valid: true, normalized: `${parts[0]}/${mask}` };
}

export function evaluateGeoAccess(
  countryCode: string,
  ipAddress: string,
  mode: GeoIpMode,
  rules: GeoIpRule[]
): { allowed: boolean; matchedRuleId?: string; reason: string } {
  const activeRules = rules.filter((r) => r.enabled);
  const upperCountry = countryCode.trim().toUpperCase();
  const cleanIp = ipAddress.trim();

  const matchingRule = activeRules.find((rule) => {
    if (rule.kind === 'country') {
      return rule.value.toUpperCase() === upperCountry;
    }
    if (rule.kind === 'ip') {
      return rule.value === cleanIp;
    }
    // simple /8, /16, /24 prefix check for CIDR
    const [net, prefixStr] = rule.value.split('/');
    const prefix = Number(prefixStr);
    const octetsToMatch = Math.floor(prefix / 8);
    if (octetsToMatch <= 0) return true;
    const netPrefix = net.split('.').slice(0, octetsToMatch).join('.');
    const ipPrefix = cleanIp.split('.').slice(0, octetsToMatch).join('.');
    return netPrefix === ipPrefix;
  });

  if (mode === 'blocklist') {
    if (matchingRule && matchingRule.action === 'block') {
      return {
        allowed: false,
        matchedRuleId: matchingRule.id,
        reason: `Blocked by rule (${matchingRule.value})`,
      };
    }
    return { allowed: true, reason: 'Permitted (not on blocklist)' };
  }

  // allowlist mode
  if (matchingRule && matchingRule.action === 'allow') {
    return {
      allowed: true,
      matchedRuleId: matchingRule.id,
      reason: `Permitted by allowlist (${matchingRule.value})`,
    };
  }
  return { allowed: false, reason: 'Denied (not in allowlist)' };
}

export function timeToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return h * 60 + m;
}

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function getWeekdayForIsoDate(dateIso: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) return null;
  const [y, m, d] = dateIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return WEEKDAY_NAMES[dt.getUTCDay()] || null;
}

export function findActiveScheduledShow(
  schedule: ScheduledShow[],
  dayLabel: string,
  currentTimeHHMM: string,
  currentDateISO?: string
): ScheduledShow | null {
  const nowMin = timeToMinutes(currentTimeHHMM);
  const matchesWindow = (show: ScheduledShow) => {
    const startMin = timeToMinutes(show.startTime);
    const endMin = timeToMinutes(show.endTime);
    if (startMin <= endMin) {
      return nowMin >= startMin && nowMin < endMin;
    }
    return nowMin >= startMin || nowMin < endMin;
  };

  if (currentDateISO) {
    for (const show of schedule) {
      if (show.scheduledDate === currentDateISO && matchesWindow(show)) {
        return show;
      }
    }
  }

  for (const show of schedule) {
    if (show.scheduledDate) continue;
    if (!show.days.includes(dayLabel)) continue;
    if (matchesWindow(show)) return show;
  }
  return null;
}

export function hasScheduleConflict(
  existing: ScheduledShow[],
  candidate: Pick<ScheduledShow, 'days' | 'startTime' | 'endTime' | 'scheduledDate'>,
  ignoreId?: string
): boolean {
  const candStart = timeToMinutes(candidate.startTime);
  const candEndRaw = timeToMinutes(candidate.endTime);
  const candEnd = candEndRaw <= candStart ? candEndRaw + 1440 : candEndRaw;

  for (const show of existing) {
    if (ignoreId && show.id === ignoreId) continue;

    let overlapsDayOrDate = false;
    if (candidate.scheduledDate && show.scheduledDate) {
      overlapsDayOrDate = candidate.scheduledDate === show.scheduledDate;
    } else if (candidate.scheduledDate) {
      const wd = getWeekdayForIsoDate(candidate.scheduledDate);
      overlapsDayOrDate = Boolean(wd && show.days.includes(wd));
    } else if (show.scheduledDate) {
      const wd = getWeekdayForIsoDate(show.scheduledDate);
      overlapsDayOrDate = Boolean(wd && candidate.days.includes(wd));
    } else {
      overlapsDayOrDate = show.days.some((d) => candidate.days.includes(d));
    }

    if (!overlapsDayOrDate) continue;
    const sStart = timeToMinutes(show.startTime);
    const sEndRaw = timeToMinutes(show.endTime);
    const sEnd = sEndRaw <= sStart ? sEndRaw + 1440 : sEndRaw;
    if (candStart < sEnd && candEnd > sStart) {
      return true;
    }
  }
  return false;
}

export function buildAutoDjM3uPlaylist(
  stationName: string,
  playlist: Playlist,
  tracks: TrackItem[]
): string {
  const matching = tracks.filter((t) => t.playlistId === playlist.id);
  const lines = [
    '#EXTM3U',
    `#PLAYLIST:${stationName} - ${playlist.name} (${playlist.type})`,
    ...matching.map(
      (t) => `#EXTINF:${Math.round(t.durationSec)},${t.artist} - ${t.title}\n/var/azuracast/stations/media/${t.id}.mp3`
    ),
  ];
  return lines.join('\n');
}

export function getAutoDjStreamState(
  station: Pick<StationProfile, 'isLiveOnAir' | 'autoDjEnabled' | 'automationEngine' | 'encoder'>
): {
  mode: 'live-host' | 'autodj-continuous' | 'offline';
  badgeLabel: string;
  subtitle: string;
} {
  if (station.isLiveOnAir) {
    return {
      mode: 'live-host',
      badgeLabel: 'ON AIR · LIVE HOST',
      subtitle:
        (station.encoder.mode || 'studio-relay') === 'studio-relay'
          ? `Live DJ feeding Built-in Studio Server (${station.encoder.protocol})`
          : `Live DJ feeding ${station.encoder.serverAddress}`,
    };
  }
  if (station.autoDjEnabled) {
    return {
      mode: 'autodj-continuous',
      badgeLabel: 'AUTODJ 24/7 · ON AIR',
      subtitle: `${station.automationEngine} keeping stream continuous (no live host)`,
    };
  }
  return {
    mode: 'offline',
    badgeLabel: 'OFFLINE',
    subtitle: 'Ready to Broadcast (AutoDJ paused)',
  };
}

export function pickNextTrackIndex(
  station: {
    tracks: TrackItem[];
    currentTrackIndex: number;
    upNextIds: string[];
    shuffleAudio?: boolean;
  },
  rng: () => number = Math.random
): { nextIndex: number; remainingUpNextIds: string[] } {
  const total = station.tracks.length;
  if (total === 0) {
    return { nextIndex: 0, remainingUpNextIds: [] };
  }

  for (let i = 0; i < station.upNextIds.length; i += 1) {
    const queuedId = station.upNextIds[i];
    const foundIdx = station.tracks.findIndex((t) => t.id === queuedId);
    if (foundIdx >= 0) {
      return {
        nextIndex: foundIdx,
        remainingUpNextIds: station.upNextIds.slice(i + 1),
      };
    }
  }

  if (station.shuffleAudio && total > 1) {
    const safeCurrent =
      ((station.currentTrackIndex % total) + total) % total;
    const candidateIndices: number[] = [];
    for (let idx = 0; idx < total; idx += 1) {
      if (idx !== safeCurrent) {
        candidateIndices.push(idx);
      }
    }
    const rawRand = Number(rng());
    const clampedRand = Number.isFinite(rawRand)
      ? Math.min(0.999999999, Math.max(0, rawRand))
      : 0;
    const chosenPos = Math.floor(clampedRand * candidateIndices.length);
    return {
      nextIndex: candidateIndices[chosenPos] ?? 0,
      remainingUpNextIds: [],
    };
  }

  return {
    nextIndex: (station.currentTrackIndex + 1) % total,
    remainingUpNextIds: [],
  };
}

export function getLoadedJingles(jingles?: JinglePadItem[]): JinglePadItem[] {
  if (!Array.isArray(jingles)) return [];
  return jingles.filter((pad) => Boolean(pad && pad.audioUrl && pad.audioUrl.trim().length > 0));
}

export function advanceAutoDjJingleTracker(params: {
  songsCompletedSinceJingle: number;
  nextJingleCursor: number;
  enabled: boolean;
  intervalSongs?: number;
  loadedJingles: JinglePadItem[];
}): {
  nextSongsCompleted: number;
  nextJingleCursor: number;
  jingleToPlay: JinglePadItem | null;
} {
  const interval = Math.max(1, Math.floor(params.intervalSongs ?? 3));
  if (!params.enabled) {
    return {
      nextSongsCompleted: 0,
      nextJingleCursor: Math.max(0, Math.floor(params.nextJingleCursor)),
      jingleToPlay: null,
    };
  }

  const incremented = Math.max(0, Math.floor(params.songsCompletedSinceJingle)) + 1;
  if (incremented < interval) {
    return {
      nextSongsCompleted: incremented,
      nextJingleCursor: Math.max(0, Math.floor(params.nextJingleCursor)),
      jingleToPlay: null,
    };
  }

  if (params.loadedJingles.length === 0) {
    return {
      nextSongsCompleted: 0,
      nextJingleCursor: Math.max(0, Math.floor(params.nextJingleCursor)),
      jingleToPlay: null,
    };
  }

  const safeCursor =
    ((Math.floor(params.nextJingleCursor) % params.loadedJingles.length) +
      params.loadedJingles.length) %
    params.loadedJingles.length;

  return {
    nextSongsCompleted: 0,
    nextJingleCursor: (safeCursor + 1) % params.loadedJingles.length,
    jingleToPlay: params.loadedJingles[safeCursor],
  };
}

export function validateAdsTxtContent(rawText: string): {
  validLines: number;
  errors: string[];
  hasDirectSeller: boolean;
} {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));

  const errors: string[] = [];
  let validLines = 0;
  let hasDirectSeller = false;

  lines.forEach((line, index) => {
    const clean = line.split('#')[0].trim();
    const parts = clean.split(',').map((p) => p.trim());
    if (parts.length < 3 || parts.length > 4) {
      errors.push(`Line ${index + 1}: expected 3 or 4 comma-separated fields.`);
      return;
    }
    const rel = parts[2].toUpperCase();
    if (rel !== 'DIRECT' && rel !== 'RESELLER') {
      errors.push(`Line ${index + 1}: relationship must be DIRECT or RESELLER.`);
      return;
    }
    if (rel === 'DIRECT') hasDirectSeller = true;
    validLines += 1;
  });

  return { validLines, errors, hasDirectSeller };
}

export function calculateCampaignRevenue(campaign: AdCampaign): number {
  const gross = (campaign.impressions / 1000) * campaign.cpmUsd;
  return Number(Math.min(gross, campaign.budgetUsd).toFixed(2));
}

export function calculateTotalAdMetrics(campaigns: AdCampaign[]): {
  totalImpressions: number;
  totalRevenueUsd: number;
  activeCount: number;
  blendedCpm: number;
} {
  const totalImpressions = campaigns.reduce((acc, c) => acc + c.impressions, 0);
  const totalRevenueUsd = Number(
    campaigns.reduce((acc, c) => acc + calculateCampaignRevenue(c), 0).toFixed(2)
  );
  const activeCount = campaigns.filter((c) => c.status === 'Active').length;
  const blendedCpm =
    totalImpressions > 0 ? Number(((totalRevenueUsd / totalImpressions) * 1000).toFixed(2)) : 0;

  return { totalImpressions, totalRevenueUsd, activeCount, blendedCpm };
}

export function buildWidgetEmbedCode(
  station: Pick<StationProfile, 'id' | 'name' | 'encoder'>,
  widget: WidgetConfig
): { iframeHtml: string; scriptHtml: string } {
  const stream = buildPublicStreamUrls(station.encoder);
  const title = (widget.customTitle || station.name).replace(/"/g, '&quot;');
  const height = widget.layout === 'compact-bar' ? 88 : 220;
  const params = new URLSearchParams({
    station: station.id,
    theme: widget.theme,
    layout: widget.layout,
    accent: widget.accentColor,
    nowPlaying: widget.showNowPlaying ? '1' : '0',
    requests: widget.showRequestButton ? '1' : '0',
    autoplay: widget.autoplayOnLoad ? '1' : '0',
    stream: stream.directUrl,
  });

  const iframeHtml = `<iframe src="https://player.goliveonradio.fm/embed?${params.toString()}" title="${title} Radio Player" width="100%" height="${height}" frameborder="0" allow="autoplay"></iframe>`;
  const scriptHtml = `<div id="golive-player-${station.id}" data-theme="${widget.theme}" data-stream="${stream.hlsUrl}"></div>\n<script async src="https://player.goliveonradio.fm/widget.js"></script>`;

  return { iframeHtml, scriptHtml };
}

export function summarizeTotalListeners(relays: StreamRelay[]): number {
  return relays.filter((r) => r.enabled).reduce((sum, r) => sum + r.listeners, 0);
}

export function getRoleCapabilities(role: TeamRole): string[] {
  switch (role) {
    case 'Station Admin':
      return ['Stream & Encoder Keys', 'Geo/IP Controls', 'Team RBAC', 'Billing & Ads'];
    case 'Show Producer':
      return ['AutoDJ & Show Schedule', 'Podcast Recording', 'Episode Show Notes'];
    case 'Live DJ / Host':
      return ['Live Stream Connect', 'Track Cue & Mic Monitor', 'Show Recording'];
    case 'Ad Manager':
      return ['Campaign Creation', 'ads.txt Verification', 'Revenue Analytics'];
  }
}

export function inferAudioMimeType(fileName: string, rawMimeType?: string): string {
  const mime = (rawMimeType || '').trim().toLowerCase();
  if (mime.startsWith('audio/') && mime !== 'audio/x-wav') {
    return mime;
  }
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.m4a') || lower.endsWith('.mp4')) return 'audio/mp4';
  if (lower.endsWith('.aac')) return 'audio/aac';
  if (lower.endsWith('.ogg') || lower.endsWith('.oga')) return 'audio/ogg';
  if (lower.endsWith('.opus')) return 'audio/opus';
  if (lower.endsWith('.flac')) return 'audio/flac';
  if (lower.endsWith('.webm')) return 'audio/webm';
  return 'audio/mpeg';
}

export function formatLiveMetadataSong(title: string, artist?: string): string {
  const cleanTitle = (title || '').trim().replace(/[\r\n]+/g, ' ');
  const cleanArtist = (artist || '').trim().replace(/[\r\n]+/g, ' ');
  if (cleanArtist && cleanTitle) return `${cleanArtist} - ${cleanTitle}`;
  return cleanTitle || cleanArtist || 'GO Live on radio';
}

export function computeReconnectDelayMs(attempt: number): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  return Math.min(30000, 1500 * Math.pow(2, Math.min(4, safeAttempt)));
}

export function mapCodecToContentType(codec: EncoderConfig['codec']): string {
  switch (codec) {
    case 'AAC+':
      return 'audio/aacp';
    case 'Ogg Vorbis':
    case 'Opus':
      return 'audio/ogg';
    case 'MP3':
    default:
      return 'audio/mpeg';
  }
}


