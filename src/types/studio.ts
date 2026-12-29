export type MainTab = 'broadcast' | 'mixer' | 'tracks' | 'video' | 'settings';

export type VideoPlatformId = 'youtube' | 'facebook' | 'x' | 'tiktok' | 'instagram' | 'custom';

export type VideoQualityPreset = 'auto' | '480p' | '720p' | '1080p';

export type VideoPictureSource = 'banner' | 'camera';

export interface VideoPlatformTargetConfig {
  enabled: boolean;
  streamKey: string;
  customServerUrl?: string;
}

export interface VideoStreamConfig {
  primaryPlatform: VideoPlatformId;
  simulcastEnabled: boolean;
  showOnLiveScreen: boolean;
  pictureSource: VideoPictureSource;
  bannerImageUrl?: string;
  quality: VideoQualityPreset;
  cameraDeviceId?: string;
  platforms: Record<VideoPlatformId, VideoPlatformTargetConfig>;
}

export type VideoStreamSessionStatus = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'error';

export interface VideoStreamDestinationState {
  platform: VideoPlatformId;
  label: string;
  maskedTarget: string;
  status: VideoStreamSessionStatus;
  error?: string;
}

export interface VideoStreamSessionInfo {
  sessionId: string | null;
  status: VideoStreamSessionStatus;
  pictureSource: VideoPictureSource;
  quality: VideoQualityPreset;
  effectiveResolution: string;
  bitrateKbps: number;
  bytesSent: number;
  durationSec: number;
  message: string;
  startedAt?: string;
  destinations: VideoStreamDestinationState[];
}

export type AppWorkspaceMode = 'live' | 'station';

export type HostingPage = 'home' | 'media' | 'playlists' | 'queue' | 'analytics';

export type EncoderProtocol = 'Icecast' | 'Shoutcast' | 'HLS Ingest' | 'WebRTC Studio';

export type IngestConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'streaming'
  | 'reconnecting'
  | 'error';

export interface BroadcastSessionInfo {
  sessionId: string | null;
  status: IngestConnectionStatus;
  protocol: EncoderProtocol;
  targetDisplay: string;
  message: string;
  bytesSent: number;
  connectedAt?: string;
  relayMode?: 'external' | 'studio-relay';
  listenerUrl?: string;
  hlsUrl?: string;
  reconnecting?: boolean;
  reconnectAttempt?: number;
  backupRecordingActive?: boolean;
  backupDownloadUrl?: string;
  backupDurationSec?: number;
  nowPlayingTitle?: string;
  nowPlayingArtist?: string;
}

export type AutomationEngine = 'AutoDJ Native' | 'Zeno Automation (ZAS)' | 'AzuraCast Bridge';

export type TeamRole = 'Station Admin' | 'Show Producer' | 'Live DJ / Host' | 'Ad Manager';

export interface EncoderConfig {
  protocol: EncoderProtocol;
  mode?: 'external' | 'studio-relay';
  shoutcastVersion?: 'v1' | 'v2';
  useTls?: boolean;
  serverAddress: string;
  port: number;
  mountPoint: string;
  username: string;
  password: string;
  bitrateKbps: 32 | 64 | 96 | 128 | 192 | 256 | 320;
  codec: 'MP3' | 'AAC+' | 'Ogg Vorbis' | 'Opus';
  bufferSize: 1024 | 2048 | 4096 | 8192;
  channels: 1 | 2;
  sampleRate: 44100 | 48000;
  publicDirectory: boolean;
}

export interface MixerState {
  monitorEnabled: boolean;
  monitorLevel: number;
  monitorSource: 'Music' | 'Mic' | 'Both' | 'Headset';
  autoDucking: boolean;
  noiseFilter: boolean;
  denoiseEnabled?: boolean;
  denoiseStrength?: number;
  compressorEnabled?: boolean;
  compressorThresholdDb?: number;
  compressorRatio?: number;
  musicMono: boolean;
  micActive: boolean;
  micMuted: boolean;
  micLevel: number;
  musicActive: boolean;
  musicLevel: number;
  eqEnabled: boolean;
  eqPreset: string;
  eqBands: number[]; // 10 bands (-12 to +12 dB)
  bassBoost: number;
  bassBoostOn: boolean;
  micBoostDb: number;
  micBoostOn: boolean;
  virtualizer: number;
  virtualizerOn: boolean;
  pitch: number; // -12 to +12
  pitchOn: boolean;
  autoTune: number;
  autoTuneOn: boolean;
  noiseGateDb: number; // -60 to 0
  clarityMode: 'Vocal' | 'Voice';
  reverb: number;
  reverbOn: boolean;
  jingleLevel: number;
  voiceChanger: string;
  locks: Record<string, boolean>;
  soundCardInputId?: string;
  soundCardOutputId?: string;
  headsetOutputLabel?: string;
  soundCardMode?: 'PRO' | 'POP' | 'MC' | 'Recording studio' | 'Karaoke' | 'Primal sound';
  limiterEnabled?: boolean;
  limiterCeilingDb?: number;
  limiterReleaseMs?: number;
}

export interface StreamRelay {
  id: string;
  regionLabel: string;
  edgeLocation: string;
  url: string;
  enabled: boolean;
  latencyMs: number;
  listeners: number;
  primary?: boolean;
}

export type GeoIpMode = 'blocklist' | 'allowlist';

export interface GeoIpRule {
  id: string;
  kind: 'country' | 'ip' | 'cidr';
  value: string;
  label: string;
  action: 'block' | 'allow';
  enabled: boolean;
  createdAt: string;
}

export interface TrackItem {
  id: string;
  title: string;
  artist: string;
  album: string;
  durationSec: number;
  bpm: number;
  genre: string;
  playlistId: string;
  plays: number;
  audioUrl?: string;
}

export interface JinglePadItem {
  id: string;
  label: string;
  audioUrl?: string;
  durationSec?: number;
  isCustom?: boolean;
  gradient?: string;
}

export interface Playlist {
  id: string;
  name: string;
  type: 'General Rotation' | 'Overnight AutoDJ' | 'Station IDs & Jingles' | 'Weekend Mix';
  weight: number;
  shuffle: boolean;
  crossfadeSec: number;
}

export interface ScheduledShow {
  id: string;
  title: string;
  host: string;
  days: string[];
  scheduledDate?: string; // Optional YYYY-MM-DD for advance one-off bookings
  startTime: string;
  endTime: string;
  playlistId: string;
  autoDjFallback: boolean;
  recordBroadcast: boolean;
}

export interface AzuraCastConfig {
  baseUrl: string;
  stationShortcode: string;
  jingleEveryNTracks: number;
  replayGain: boolean;
  autoSeamlessFallback: boolean;
}

export interface InterviewClip {
  id: string;
  title: string;
  startTime: string;
  endTime: string;
  hookQuote: string;
  socialCaption: string;
}

export interface PodcastEpisode {
  id: string;
  title: string;
  showName: string;
  publishedAt: string;
  durationSec: number;
  source: 'Live Recording' | 'RSS Import' | 'Manual Upload';
  audioUrl?: string;
  description: string;
  transcriptExcerpt: string;
  tags: string[];
  chapters: { timestamp: string; label: string }[];
  clips: InterviewClip[];
  adBreaks: string[];
  downloads: number;
  status: 'Published' | 'Draft';
}

export interface AdInsertionConfig {
  preRollEnabled: boolean;
  midRollEnabled: boolean;
  midRollIntervalMin: number;
  scte35Markers: boolean;
  fillerSlateName: string;
  adsTxtDomain: string;
  adsTxtEntries: string;
  adsTxtVerified: boolean;
  adsTxtLastChecked: string;
}

export interface AdCampaign {
  id: string;
  name: string;
  advertiser: string;
  targetRegions: string[];
  placement: 'Pre-Roll' | 'Mid-Roll' | 'Companion Banner + Audio';
  cpmUsd: number;
  budgetUsd: number;
  impressions: number;
  spotDurationSec: 15 | 30 | 60;
  status: 'Active' | 'Paused' | 'Scheduled';
}

export interface ListenerPoint {
  label: string;
  listeners: number;
  peak: number;
  avgMinutes: number;
}

export interface CityReach {
  city: string;
  countryCode: string;
  listeners: number;
  sharePercent: number;
}

export interface WidgetConfig {
  theme: 'dark' | 'light';
  layout: 'compact-bar' | 'studio-card';
  accentColor: string;
  showNowPlaying: boolean;
  showRequestButton: boolean;
  autoplayOnLoad: boolean;
  customTitle: string;
}

export interface TeamMember {
  id: string;
  name: string;
  email: string;
  role: TeamRole;
  status: 'Active' | 'Invited';
  lastActive: string;
}

export interface StationProfile {
  id: string;
  name: string;
  callSign: string;
  tagline: string;
  category: string;
  timezone: string;
  coverImage: string;
  isLiveOnAir: boolean;
  autoDjEnabled: boolean;
  shuffleAudio?: boolean;
  autoJinglesAfterThreeSongs?: boolean;
  automationEngine: AutomationEngine;
  azuraCast?: AzuraCastConfig;
  currentTrackIndex: number;
  upNextIds: string[];
  encoder: EncoderConfig;
  mixer: MixerState;
  relays: StreamRelay[];
  geoIpMode: GeoIpMode;
  geoIpRules: GeoIpRule[];
  playlists: Playlist[];
  tracks: TrackItem[];
  jingles?: JinglePadItem[];
  schedule: ScheduledShow[];
  rssFeedUrl: string;
  episodes: PodcastEpisode[];
  adConfig: AdInsertionConfig;
  campaigns: AdCampaign[];
  analytics24h: ListenerPoint[];
  analytics7d: ListenerPoint[];
  cityReach: CityReach[];
  widget: WidgetConfig;
  team: TeamMember[];
  videoStream?: VideoStreamConfig;
}

export interface HostedTrack {
  id: string;
  title: string;
  artist: string;
  durationSec: number;
  fileName: string;
  mimeType: string;
  playlistId: string;
  uploadedAt: string;
  sizeBytes: number;
}

export interface HostedPlaylist {
  id: string;
  name: string;
  isDefault: boolean;
  weight: number;
  shuffle: boolean;
  enabled: boolean; // true => "AutoDJ plays this"
}

export interface HostedListenerSessionRecord {
  id: string;
  device: 'Browser' | 'Android';
  countryCode: string;
  startedAtIso: string;
  lastPingIso: string;
  durationSec: number;
}

export interface HostedAnalyticsSnapshot {
  totalSessions: number;
  totalListeningHours: number;
  avgListeningMinutes: number;
  avgSessionsPerHour: number;
  activeListenersNow: number;
  deviceStats: { label: 'Browser' | 'Android'; count: number }[];
  regionalStats: { countryCode: string; count: number }[];
  hourlyStats: { hourUtc: number; label: string; count: number }[];
}

export interface UserAccount {
  id: string;
  name: string;
  email: string;
  phone: string;
  createdAt: string;
  stationsCreatedCount: number;
}

export interface HostedStationCredentials {
  icecastMount: string;
  shoutcastMount: string;
  shoutcastSid: string;
  sourceUsername: string;
  sourcePassword: string;
  djUsername: string;
  rotatedAt: string;
}

export interface HostedStation {
  id: string;
  slug: string;
  name: string;
  tagline: string;
  genre: string;
  logoUrl?: string;
  createdAt: string;
  ownerUserId?: string;
  ownerLabel?: string;
  hostingCredentials?: HostedStationCredentials;
  autoDjEnabled: boolean;
  shuffleAudio?: boolean;
  autoJinglesAfterThreeSongs?: boolean;
  autoDjEpochMs: number;
  isLiveDjActive: boolean;
  liveMetadata?: {
    title: string;
    artist: string;
    updatedAt: string;
  };
  playlists: HostedPlaylist[];
  tracks: HostedTrack[];
  queueIds: string[];
  sessions: HostedListenerSessionRecord[];
}

export interface HostedNowPlaying {
  stationId: string;
  slug: string;
  stationName: string;
  tagline: string;
  genre: string;
  logoUrl?: string;
  mode: 'live' | 'autodj' | 'offline';
  activePlaylistName: string;
  currentTrack: HostedTrack | null;
  nextTrack: HostedTrack | null;
  elapsedSec: number;
  durationSec: number;
  audioUrl: string | null;
  streamUrl?: string;
  liveMetadata?: {
    title: string;
    artist: string;
    updatedAt: string;
  };
}
