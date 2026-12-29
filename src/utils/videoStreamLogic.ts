import type {
  VideoPlatformId,
  VideoQualityPreset,
  VideoStreamConfig,
} from '../types/studio.ts';

export interface VideoPlatformPreset {
  id: VideoPlatformId;
  label: string;
  shortLabel: string;
  defaultRtmpUrl: string;
  allowServerOverride: boolean;
  requiresCustomUrl: boolean;
  helpText: string;
  placeholderUrl: string;
}

export const VIDEO_PLATFORM_PRESETS: Record<VideoPlatformId, VideoPlatformPreset> = {
  facebook: {
    id: 'facebook',
    label: 'Facebook',
    shortLabel: 'Facebook',
    defaultRtmpUrl: 'rtmps://live-api-s.facebook.com:443/rtmp/',
    allowServerOverride: true,
    requiresCustomUrl: false,
    helpText: 'Facebook Live Producer -> Go live -> Streaming software -> copy the stream key.',
    placeholderUrl: 'rtmps://live-api-s.facebook.com:443/rtmp/',
  },
  youtube: {
    id: 'youtube',
    label: 'YouTube',
    shortLabel: 'YouTube',
    defaultRtmpUrl: 'rtmp://a.rtmp.youtube.com/live2',
    allowServerOverride: true,
    requiresCustomUrl: false,
    helpText: 'YouTube Studio -> Go live -> Stream settings -> copy the stream key.',
    placeholderUrl: 'rtmp://a.rtmp.youtube.com/live2',
  },
  x: {
    id: 'x',
    label: 'X',
    shortLabel: 'X',
    defaultRtmpUrl: 'rtmp://va.pscp.tv:80/x',
    allowServerOverride: true,
    requiresCustomUrl: false,
    helpText: 'X Media Studio -> Producer -> Sources -> copy your stream key and server URL.',
    placeholderUrl: 'rtmp://va.pscp.tv:80/x',
  },
  tiktok: {
    id: 'tiktok',
    label: 'TikTok',
    shortLabel: 'TikTok',
    defaultRtmpUrl: 'rtmps://push-rtmp-f5.tiktokv.com/stage/',
    allowServerOverride: true,
    requiresCustomUrl: false,
    helpText: 'TikTok LIVE -> Go LIVE -> Cast to PC/OBS -> copy the server URL and stream key.',
    placeholderUrl: 'rtmps://push-rtmp-f5.tiktokv.com/stage/',
  },
  instagram: {
    id: 'instagram',
    label: 'Instagram',
    shortLabel: 'Instagram',
    defaultRtmpUrl: 'rtmps://live-upload.instagram.com:443/rtmp/',
    allowServerOverride: true,
    requiresCustomUrl: false,
    helpText: 'Instagram on web -> Create -> Live video -> copy your stream URL and stream key.',
    placeholderUrl: 'rtmps://live-upload.instagram.com:443/rtmp/',
  },
  custom: {
    id: 'custom',
    label: 'Custom',
    shortLabel: 'Custom',
    defaultRtmpUrl: '',
    allowServerOverride: true,
    requiresCustomUrl: true,
    helpText: 'Paste any RTMP or RTMPS ingest URL and your stream key.',
    placeholderUrl: 'rtmps://ingest.example.com/live',
  },
};

export const ORDERED_VIDEO_PLATFORM_IDS: VideoPlatformId[] = [
  'facebook',
  'youtube',
  'x',
  'tiktok',
  'instagram',
  'custom',
];

export interface VideoQualityProfile {
  preset: VideoQualityPreset;
  label: string;
  width: number;
  height: number;
  fps: number;
  videoBitrateKbps: number;
  audioBitrateKbps: number;
  description: string;
}

export const VIDEO_QUALITY_PROFILES: Record<VideoQualityPreset, VideoQualityProfile> = {
  auto: {
    preset: 'auto',
    label: 'Auto',
    width: 1280,
    height: 720,
    fps: 30,
    videoBitrateKbps: 2200,
    audioBitrateKbps: 128,
    description:
      "Starts at 720p and lowers the bitrate by itself whenever your connection can't keep up — the safe choice on mobile data.",
  },
  '480p': {
    preset: '480p',
    label: '480p',
    width: 854,
    height: 480,
    fps: 30,
    videoBitrateKbps: 1200,
    audioBitrateKbps: 128,
    description: 'Standard definition 854×480 stream for slower or metered uplinks.',
  },
  '720p': {
    preset: '720p',
    label: '720p',
    width: 1280,
    height: 720,
    fps: 30,
    videoBitrateKbps: 2500,
    audioBitrateKbps: 128,
    description: 'Crisp HD 1280×720 at 30fps, ideal for Facebook, YouTube, X, TikTok, and Instagram.',
  },
  '1080p': {
    preset: '1080p',
    label: '1080p',
    width: 1920,
    height: 1080,
    fps: 30,
    videoBitrateKbps: 4500,
    audioBitrateKbps: 160,
    description: 'Full HD 1920×1080 broadcast quality; requires strong Wi-Fi or fiber upload.',
  },
};

export function createDefaultVideoStreamConfig(bannerImageUrl?: string): VideoStreamConfig {
  return {
    primaryPlatform: 'youtube',
    simulcastEnabled: false,
    showOnLiveScreen: true,
    pictureSource: 'banner',
    bannerImageUrl: bannerImageUrl || '',
    quality: 'auto',
    cameraDeviceId: '',
    platforms: {
      facebook: { enabled: false, streamKey: '', customServerUrl: '' },
      youtube: { enabled: true, streamKey: '', customServerUrl: '' },
      x: { enabled: false, streamKey: '', customServerUrl: '' },
      tiktok: { enabled: false, streamKey: '', customServerUrl: '' },
      instagram: { enabled: false, streamKey: '', customServerUrl: '' },
      custom: { enabled: false, streamKey: '', customServerUrl: '' },
    },
  };
}

export function normalizeVideoStreamConfig(
  cfg?: Partial<VideoStreamConfig>,
  fallbackBanner?: string
): VideoStreamConfig {
  const base = createDefaultVideoStreamConfig(fallbackBanner);
  if (!cfg) return base;
  const primary: VideoPlatformId =
    cfg.primaryPlatform && cfg.primaryPlatform in VIDEO_PLATFORM_PRESETS
      ? cfg.primaryPlatform
      : base.primaryPlatform;
  const platforms = { ...base.platforms };
  if (cfg.platforms && typeof cfg.platforms === 'object') {
    for (const id of ORDERED_VIDEO_PLATFORM_IDS) {
      const incoming = cfg.platforms[id];
      if (incoming && typeof incoming === 'object') {
        platforms[id] = {
          enabled: Boolean(incoming.enabled),
          streamKey: String(incoming.streamKey || ''),
          customServerUrl: String(incoming.customServerUrl || ''),
        };
      }
    }
  }
  return {
    primaryPlatform: primary,
    simulcastEnabled: Boolean(cfg.simulcastEnabled),
    showOnLiveScreen: cfg.showOnLiveScreen !== false,
    pictureSource: cfg.pictureSource === 'camera' ? 'camera' : 'banner',
    bannerImageUrl:
      typeof cfg.bannerImageUrl === 'string' && cfg.bannerImageUrl.trim()
        ? cfg.bannerImageUrl
        : base.bannerImageUrl,
    quality:
      cfg.quality && cfg.quality in VIDEO_QUALITY_PROFILES ? cfg.quality : base.quality,
    cameraDeviceId: String(cfg.cameraDeviceId || ''),
    platforms,
  };
}

export interface VideoDestinationInput {
  platform: VideoPlatformId;
  serverUrl?: string;
  streamKey: string;
}

export function buildActiveVideoDestinations(cfg: VideoStreamConfig): VideoDestinationInput[] {
  const result: VideoDestinationInput[] = [];
  const seen = new Set<VideoPlatformId>();

  const pushPlatform = (pid: VideoPlatformId) => {
    if (seen.has(pid)) return;
    seen.add(pid);
    const entry = cfg.platforms?.[pid];
    if (!entry) return;
    const preset = VIDEO_PLATFORM_PRESETS[pid];
    result.push({
      platform: pid,
      serverUrl: (entry.customServerUrl || '').trim() || preset.defaultRtmpUrl,
      streamKey: (entry.streamKey || '').trim(),
    });
  };

  pushPlatform(cfg.primaryPlatform);
  if (cfg.simulcastEnabled) {
    for (const pid of ORDERED_VIDEO_PLATFORM_IDS) {
      if (pid === cfg.primaryPlatform) continue;
      if (cfg.platforms?.[pid]?.enabled) {
        pushPlatform(pid);
      }
    }
  }

  return result;
}

export function isBlockedPrivateHost(hostname: string): boolean {
  const clean = (hostname || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (!clean) return true;
  if (
    clean === 'localhost' ||
    clean.endsWith('.localhost') ||
    clean === '0.0.0.0' ||
    clean === '::1' ||
    clean === '::' ||
    clean.startsWith('fe80:') ||
    clean.startsWith('fc') ||
    clean.startsWith('fd')
  ) {
    return true;
  }

  const ipv4Match = clean.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    const c = Number(ipv4Match[3]);
    const d = Number(ipv4Match[4]);
    if ([a, b, c, d].some((n) => n > 255)) return true;
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }

  return false;
}

export function maskStreamKey(rawKey: string): string {
  const key = (rawKey || '').trim();
  if (!key) return '';
  if (key.length <= 4) return '••••';
  return `••••${key.slice(-4)}`;
}

export function validateAndBuildRtmpTarget(input: VideoDestinationInput): {
  valid: boolean;
  platform: VideoPlatformId;
  label: string;
  rtmpUrl?: string;
  maskedTarget?: string;
  error?: string;
} {
  const pid: VideoPlatformId =
    input.platform && input.platform in VIDEO_PLATFORM_PRESETS ? input.platform : 'custom';
  const preset = VIDEO_PLATFORM_PRESETS[pid];
  const rawKey = String(input.streamKey || '').trim();

  if (!rawKey) {
    return {
      valid: false,
      platform: pid,
      label: preset.label,
      error: `Enter your ${preset.label} stream key before going live.`,
    };
  }

  // Reject characters that could manipulate URL parsing, CLI flags, or ffmpeg tee muxer delimiters
  if (/[\s\r\n\0[\]|;$`"'\\<>]/.test(rawKey) || rawKey.length > 512) {
    return {
      valid: false,
      platform: pid,
      label: preset.label,
      error: `${preset.label} stream key contains invalid spaces or restricted symbols.`,
    };
  }

  const rawServer = String(input.serverUrl || '').trim() || preset.defaultRtmpUrl;
  if (!rawServer) {
    return {
      valid: false,
      platform: pid,
      label: preset.label,
      error: `Enter an RTMP or RTMPS ingest URL for ${preset.label}.`,
    };
  }

  if (/[\s\r\n\0[\]|;$`"'\\<>]/.test(rawServer) || rawServer.length > 512) {
    return {
      valid: false,
      platform: pid,
      label: preset.label,
      error: `${preset.label} ingest URL contains unsupported characters.`,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawServer);
  } catch {
    return {
      valid: false,
      platform: pid,
      label: preset.label,
      error: `Invalid ingest URL for ${preset.label}. Start with rtmp:// or rtmps://.`,
    };
  }

  if (parsed.protocol !== 'rtmp:' && parsed.protocol !== 'rtmps:') {
    return {
      valid: false,
      platform: pid,
      label: preset.label,
      error: `${preset.label} ingest URL must start with rtmp:// or rtmps://.`,
    };
  }

  if (isBlockedPrivateHost(parsed.hostname)) {
    return {
      valid: false,
      platform: pid,
      label: preset.label,
      error: `${preset.label} ingest host cannot target local or private network addresses.`,
    };
  }

  const baseNormalized = rawServer.replace(/\/+$/, '');
  const rtmpUrl = `${baseNormalized}/${rawKey}`;
  const maskedTarget = `${baseNormalized}/${maskStreamKey(rawKey)}`;

  return {
    valid: true,
    platform: pid,
    label: preset.label,
    rtmpUrl,
    maskedTarget,
  };
}

export function sanitizeTextForRtmpLog(text: string): string {
  return String(text || '').replace(/(rtmps?:\/\/[^/\s]+\/(?:[^\s?]*\/)?)([^\s/?&]+)/gi, '$1****');
}
