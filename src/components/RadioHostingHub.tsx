import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BarChart3,
  Camera,
  Check,
  Clock,
  Copy,
  Disc3,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  Home,
  Image as ImageIcon,
  KeyRound,
  ListMusic,
  ListOrdered,
  LogIn,
  LogOut,
  Mic,
  MoreVertical,
  Music,
  Pause,
  Play,
  Plug,
  Plus,
  Radio,
  RefreshCw,
  Save,
  Search,
  Server,
  Share2,
  Shuffle,
  SkipForward,
  Timer,
  Trash2,
  TrendingUp,
  Upload,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import type {
  HostingPage,
  HostedAnalyticsSnapshot,
  HostedNowPlaying,
  HostedStation,
  UserAccount,
} from '../types/studio';
import { getEffectiveBackendDisplayOrigin, resolveMediaUrl } from '../utils/apiOrigin';
import {
  checkHostedStreamAccess,
  clearHostedTracks,
  createHostedPlaylist,
  createHostedStation,
  deleteHostedPlaylist,
  deleteHostedStation,
  deleteHostedStationLogo,
  deleteHostedTrack,
  fetchHostedAnalytics,
  fetchHostedNowPlaying,
  fetchHostedStationsWithMeta,
  fetchPublicHostingDirectory,
  fetchPublicOrigin,
  mutateHostedQueue,
  patchHostedPlaylist,
  patchHostedStation,
  rotateHostedCredentials,
  uploadHostedStationLogo,
  uploadHostedTrack,
  type HostedStreamCheckResult,
  type PublicHostedStationSummary,
} from '../utils/hostingClient';
import {
  buildAccessibleStationLinks,
  countPlaylistSongs,
  getTimeGreeting,
  isPrivateDevPreviewOrigin,
  resolvePublicShareOrigin,
} from '../utils/hostingLogic';
import { countUserStations } from '../utils/authLogic';
import { formatDuration } from '../utils/studioLogic';
import { buildNetlifyDropZipBytes } from '../utils/netlifyDropZip';
import { ExternalRadioPlayer } from './ExternalRadioPlayer';
import { LiquidsoapAutomationCard } from './LiquidsoapAutomationCard';

interface RadioHostingHubProps {
  activePage: HostingPage;
  onChangePage: (page: HostingPage) => void;
  onSendToGoLive: () => void;
  onOpenListenerPlayer: (slug: string) => void;
  onUseHostingCredentials?: (
    station: HostedStation,
    protocol: 'Icecast' | 'Shoutcast',
    shoutcastVersion?: 'v1' | 'v2'
  ) => void;
  hostedStations: HostedStation[];
  selectedHostedId: string;
  onSelectHostedId: (id: string) => void;
  onStationsUpdated: (stations: HostedStation[]) => void;
  currentUser: UserAccount | null;
  stationsCreatedCount: number;
  onStationsCreatedCountChange: (count: number) => void;
  onOpenAuthModal: (mode?: 'login' | 'signup') => void;
  onLogout: () => void;
  onGuestStationCreated?: (stationId: string) => void;
  cloudSynced?: boolean;
  onSaveAllAppData?: () => Promise<{
    savedToServer: boolean;
    savedToVault: boolean;
    savedToCloud: boolean;
  }>;
  lastDataSavedAt?: string | null;
}

export const RadioHostingHub: React.FC<RadioHostingHubProps> = ({
  activePage,
  onChangePage,
  onSendToGoLive,
  onOpenListenerPlayer,
  onUseHostingCredentials,
  hostedStations,
  selectedHostedId,
  onSelectHostedId,
  onStationsUpdated,
  currentUser,
  stationsCreatedCount,
  onStationsCreatedCountChange,
  onOpenAuthModal,
  onLogout,
  onGuestStationCreated,
  cloudSynced = false,
  onSaveAllAppData,
  lastDataSavedAt = null,
}) => {
  const [nowPlaying, setNowPlaying] = useState<HostedNowPlaying | null>(null);
  const [analytics, setAnalytics] = useState<HostedAnalyticsSnapshot | null>(null);
  const [publicDirectory, setPublicDirectory] = useState<PublicHostedStationSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [savingAllData, setSavingAllData] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [credProtocol, setCredProtocol] = useState<'icecast' | 'shoutcast2' | 'shoutcast1'>('icecast');
  const [showStreamPassword, setShowStreamPassword] = useState(false);
  const [rotatingCreds, setRotatingCreds] = useState(false);

  // Create Station modal
  const [createStationOpen, setCreateStationOpen] = useState(false);
  const [newStationName, setNewStationName] = useState('');
  const [newStationGenre, setNewStationGenre] = useState('');
  const [newStationTagline, setNewStationTagline] = useState('');
  const [newStationLogoFile, setNewStationLogoFile] = useState<File | null>(null);
  const [newStationLogoPreview, setNewStationLogoPreview] = useState<string | null>(null);
  const [creatingStation, setCreatingStation] = useState(false);

  // Station Profile & Logo editor state
  const [profileName, setProfileName] = useState('');
  const [profileGenre, setProfileGenre] = useState('');
  const [profileTagline, setProfileTagline] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [logoBroken, setLogoBroken] = useState(false);

  // Playlists search & create state
  const [plSearchOpen, setPlSearchOpen] = useState(false);
  const [plSearchQuery, setPlSearchQuery] = useState('');
  const [addPlaylistOpen, setAddPlaylistOpen] = useState(false);
  const [newPlName, setNewPlName] = useState('');
  const [newPlWeight, setNewPlWeight] = useState(3);
  const [newPlShuffle, setNewPlShuffle] = useState(true);
  const [newPlDefault, setNewPlDefault] = useState(false);
  const [openMenuPlId, setOpenMenuPlId] = useState<string | null>(null);

  // Media upload & preview state
  const [uploadPlaylistId, setUploadPlaylistId] = useState('');
  const [uploading, setUploading] = useState(false);
  const [previewTrackId, setPreviewTrackId] = useState<string | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);

  // Public accessible origin & live stream reachability test
  const [serverPublicOrigin, setServerPublicOrigin] = useState('');
  const [customPublicOrigin, setCustomPublicOrigin] = useState(() => {
    try {
      return typeof window !== 'undefined'
        ? window.localStorage.getItem('go_live_public_origin') || ''
        : '';
    } catch {
      return '';
    }
  });
  const [showCustomOriginEdit, setShowCustomOriginEdit] = useState(false);
  const [checkingStream, setCheckingStream] = useState(false);
  const [streamCheckResult, setStreamCheckResult] = useState<HostedStreamCheckResult | null>(null);

  const activeStation =
    hostedStations.find((s) => s.id === selectedHostedId) || hostedStations[0] || null;

  useEffect(() => {
    if (!activeStation) return;
    setProfileName(activeStation.name || '');
    setProfileGenre(activeStation.genre || '');
    setProfileTagline(activeStation.tagline || '');
    setLogoBroken(false);
  }, [activeStation?.id, activeStation?.name, activeStation?.genre, activeStation?.tagline, activeStation?.logoUrl]);

  const userOwnedStations = currentUser
    ? hostedStations.filter((st) => st.ownerUserId === currentUser.id)
    : hostedStations.filter((st) => !st.ownerUserId);

  const displayedCreatedCount = currentUser
    ? Math.max(stationsCreatedCount, countUserStations(hostedStations, currentUser.id))
    : userOwnedStations.length;

  const selectedHostedIdRef = useRef(selectedHostedId);
  selectedHostedIdRef.current = selectedHostedId;

  const refreshAll = useCallback(async () => {
    setLoading(true);
    try {
      const meta = await fetchHostedStationsWithMeta();
      const bundles = meta.stations;
      const list = bundles.map((b) => b.station);
      onStationsUpdated(list);
      onStationsCreatedCountChange(meta.stationsCreatedCount);
      const current =
        bundles.find((b) => b.station.id === selectedHostedIdRef.current) || bundles[0] || null;
      if (current) {
        setNowPlaying(current.nowPlaying);
        setAnalytics(current.analytics);
        if (!selectedHostedIdRef.current) {
          onSelectHostedId(current.station.id);
        }
      }
      fetchPublicHostingDirectory()
        .then(setPublicDirectory)
        .catch(() => {});
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Unable to refresh hosted station.');
    } finally {
      setLoading(false);
    }
  }, [onSelectHostedId, onStationsCreatedCountChange, onStationsUpdated]);

  useEffect(() => {
    refreshAll();
    fetchPublicOrigin()
      .then((orig) => {
        if (orig) setServerPublicOrigin(orig);
      })
      .catch(() => {});
  }, [refreshAll]);

  useEffect(() => {
    setStreamCheckResult(null);
  }, [activeStation?.id]);

  useEffect(() => {
    // Refresh periodically so live AutoDJ progress & analytics stay fresh
    const id = window.setInterval(() => {
      if (activeStation) {
        fetchHostedNowPlaying(activeStation.slug)
          .then(setNowPlaying)
          .catch(() => {});
        if (activePage === 'analytics') {
          fetchHostedAnalytics(activeStation.slug)
            .then(setAnalytics)
            .catch(() => {});
        }
      }
    }, 10000);
    return () => window.clearInterval(id);
  }, [activePage, activeStation]);

  const syncSingleStation = (updated: HostedStation) => {
    const nextList = hostedStations.map((s) => (s.id === updated.id ? updated : s));
    onStationsUpdated(nextList);
    fetchHostedNowPlaying(updated.slug)
      .then(setNowPlaying)
      .catch(() => {});
    fetchHostedAnalytics(updated.slug)
      .then(setAnalytics)
      .catch(() => {});
    fetchPublicHostingDirectory()
      .then(setPublicDirectory)
      .catch(() => {});
  };

  const originBase =
    typeof window !== 'undefined'
      ? getEffectiveBackendDisplayOrigin()
      : 'http://localhost:3000';
  const publicShareOrigin = resolvePublicShareOrigin(
    originBase,
    serverPublicOrigin,
    customPublicOrigin
  );
  const runningOnDevPreview =
    isPrivateDevPreviewOrigin(originBase) &&
    typeof window !== 'undefined' &&
    window.location.hostname.startsWith('ais-dev-');

  let serverHostname = 'localhost';
  let serverPort = '3000';
  try {
    const parsedPublic = new URL(publicShareOrigin);
    serverHostname = parsedPublic.hostname;
    serverPort = parsedPublic.port || (parsedPublic.protocol === 'https:' ? '443' : '80');
  } catch {
    // Keep fallback host/port
  }

  const accessibleLinks = activeStation
    ? buildAccessibleStationLinks(activeStation.slug, publicShareOrigin)
    : null;
  const listenerUrl = accessibleLinks?.listenerPageUrl || '';
  const directStreamUrl = accessibleLinks?.streamUrl || '';
  const m3uTuneUrl = accessibleLinks?.m3uUrl || '';
  const plsTuneUrl = accessibleLinks?.plsUrl || '';
  const websiteUrl = accessibleLinks?.websiteUrl || '';
  const httpIngestUrl = activeStation
    ? `${publicShareOrigin}/live/${encodeURIComponent(activeStation.slug)}`
    : '';

  const handleVerifyStreamAccess = async () => {
    if (!activeStation || checkingStream) return;
    setCheckingStream(true);
    try {
      const result = await checkHostedStreamAccess(activeStation.slug);
      setStreamCheckResult(result);
      if (result.accessible) {
        setNotice(
          `Stream active & accessible (${result.status} OK · ${result.contentType} ${result.bitrateKbps}kbps · ${result.latencyMs}ms).`
        );
      } else {
        setNotice(result.error || 'Stream verification returned an error.');
      }
    } catch (err) {
      setStreamCheckResult({
        accessible: false,
        status: 0,
        mode: 'autodj',
        contentType: 'audio/mpeg',
        bitrateKbps: 192,
        trackCount: activeStation.tracks.length,
        materializedTrackCount: 0,
        standbyActive: false,
        headOk: false,
        latencyMs: 0,
        error: err instanceof Error ? err.message : 'Unable to reach stream endpoint.',
      });
    } finally {
      setCheckingStream(false);
    }
  };

  const handleSaveCustomOrigin = (nextVal: string) => {
    setCustomPublicOrigin(nextVal);
    try {
      if (typeof window !== 'undefined') {
        if (nextVal.trim()) {
          window.localStorage.setItem('go_live_public_origin', nextVal.trim());
        } else {
          window.localStorage.removeItem('go_live_public_origin');
        }
      }
    } catch {
      // Ignore storage quota errors
    }
  };

  const copyCredentialField = (key: string, value: string, label?: string) => {
    if (!value) return;
    navigator.clipboard?.writeText(value).catch(() => {});
    setCopiedField(key);
    if (label) {
      setNotice(`Copied ${label} to clipboard.`);
    }
    window.setTimeout(() => setCopiedField((curr) => (curr === key ? null : curr)), 1800);
  };

  const handleCopyListenerLink = () => {
    if (!listenerUrl) return;
    navigator.clipboard?.writeText(listenerUrl).catch(() => {});
    setCopiedLink(true);
    setNotice('Copied Listener Link to clipboard.');
    window.setTimeout(() => setCopiedLink(false), 1800);
  };

  const handleShareListenerLink = async () => {
    if (!listenerUrl || !activeStation) return;
    if (typeof navigator !== 'undefined' && navigator.share) {
      try {
        await navigator.share({
          title: activeStation.name,
          text: `Listen live to ${activeStation.name} on GO Live on radio`,
          url: listenerUrl,
        });
        return;
      } catch {
        // Fallback cleanly to clipboard copy
      }
    }
    handleCopyListenerLink();
  };

  const handleCreateStationSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newStationName.trim()) return;
    setCreatingStation(true);
    try {
      const created = await createHostedStation({
        name: newStationName.trim(),
        genre: newStationGenre.trim(),
        tagline: newStationTagline.trim(),
        autoDjEnabled: true,
      });
      let finalStation = created.station;
      if (newStationLogoFile) {
        try {
          const logoRes = await uploadHostedStationLogo(created.station.id, newStationLogoFile);
          finalStation = logoRes.station;
        } catch {
          // Keep newly created station even if logo file failed validation
        }
      }
      const next = [finalStation, ...hostedStations];
      onStationsUpdated(next);
      onSelectHostedId(finalStation.id);
      setNowPlaying({
        ...created.nowPlaying,
        ...(finalStation.logoUrl ? { logoUrl: finalStation.logoUrl } : {}),
      });
      setAnalytics(created.analytics);
      if (typeof created.stationsCreatedCount === 'number') {
        onStationsCreatedCountChange(created.stationsCreatedCount);
      }
      if (!currentUser) {
        onGuestStationCreated?.(finalStation.id);
      }
      if (newStationLogoPreview) {
        URL.revokeObjectURL(newStationLogoPreview);
      }
      setCreateStationOpen(false);
      setNewStationName('');
      setNewStationGenre('');
      setNewStationTagline('');
      setNewStationLogoFile(null);
      setNewStationLogoPreview(null);
      setNotice(
        currentUser
          ? `Station "${finalStation.name}" saved to your account (${created.stationsCreatedCount ?? next.filter((s) => s.ownerUserId === currentUser.id).length} created)!`
          : `Station "${finalStation.name}" created! Sign up or log in with your phone & email to keep it saved to your profile.`
      );
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not create station.');
    } finally {
      setCreatingStation(false);
    }
  };

  const handleSaveStationProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeStation || profileName.trim().length < 2) return;
    setSavingProfile(true);
    try {
      const res = await patchHostedStation(activeStation.id, {
        name: profileName.trim(),
        genre: profileGenre.trim(),
        tagline: profileTagline.trim(),
      });
      syncSingleStation(res.station);
      setNotice(`Saved station profile for "${res.station.name}".`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to save station profile.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleUploadStationLogoFile = async (files: FileList | null) => {
    if (!files || files.length === 0 || !activeStation) return;
    const file = files[0];
    setUploadingLogo(true);
    setNotice(null);
    try {
      const res = await uploadHostedStationLogo(activeStation.id, file);
      setLogoBroken(false);
      syncSingleStation(res.station);
      setNotice(`Uploaded station logo for "${res.station.name}".`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not upload station logo.');
    } finally {
      setUploadingLogo(false);
    }
  };

  const handleRemoveStationLogo = async () => {
    if (!activeStation) return;
    setUploadingLogo(true);
    try {
      const updated = await deleteHostedStationLogo(activeStation.id);
      syncSingleStation(updated);
      setNotice('Removed station logo.');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not remove station logo.');
    } finally {
      setUploadingLogo(false);
    }
  };

  const handleDeleteStation = async (
    stationId: string,
    stationName: string,
    stationSlug?: string
  ) => {
    try {
      const res = await deleteHostedStation(stationId, stationSlug);
      const next = hostedStations.filter((s) => s.id !== stationId);
      onStationsUpdated(next);
      onStationsCreatedCountChange(res.stationsCreatedCount);
      if (selectedHostedId === stationId) {
        onSelectHostedId(next[0]?.id || '');
      }
      setNotice(`Deleted station "${stationName}".`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not delete station.');
    }
  };

  const handleCreatePlaylistSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeStation || !newPlName.trim()) return;
    try {
      const res = await createHostedPlaylist(activeStation.id, {
        name: newPlName.trim(),
        weight: newPlWeight,
        shuffle: newPlShuffle,
        isDefault: newPlDefault,
        enabled: true,
      });
      syncSingleStation(res.station);
      setNewPlName('');
      setAddPlaylistOpen(false);
      setNotice(`Created AutoDJ playlist "${res.playlist.name}".`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to create playlist.');
    }
  };

  const handleUploadMediaFiles = async (files: FileList | null) => {
    const selectedFiles = files ? Array.from(files) : [];
    if (selectedFiles.length === 0 || !activeStation) return;
    setUploading(true);
    setNotice(null);
    const targetPlId =
      uploadPlaylistId ||
      activeStation.playlists.find((p) => p.isDefault)?.id ||
      activeStation.playlists[0]?.id ||
      '';

    try {
      let latestStation = activeStation;
      for (const file of selectedFiles) {
        const cleanTitle = file.name.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' ');
        const tempUrl = URL.createObjectURL(file);
        const durationSec = await new Promise<number>((resolve) => {
          const probe = new Audio();
          probe.preload = 'metadata';
          probe.src = tempUrl;
          probe.onloadedmetadata = () => {
            const d = Number.isFinite(probe.duration) && probe.duration > 0 ? Math.max(1, Math.round(probe.duration)) : 180;
            URL.revokeObjectURL(tempUrl);
            resolve(d);
          };
          probe.onerror = () => {
            URL.revokeObjectURL(tempUrl);
            resolve(180);
          };
          window.setTimeout(() => resolve(180), 2500);
        });

        latestStation = await uploadHostedTrack(latestStation.id, file, {
          fileName: file.name,
          title: cleanTitle,
          artist: 'Hosted Station Upload',
          durationSec,
          playlistId: targetPlId,
        });
      }
      syncSingleStation(latestStation);
      setNotice(
        `Uploaded ${selectedFiles.length} track(s) to Hosted Server — AutoDJ will play them 24/7 even when you are offline.`
      );
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
    }
  };

  const togglePreviewTrack = (trackId: string) => {
    const el = previewAudioRef.current;
    if (!el) return;
    if (previewTrackId === trackId) {
      el.pause();
      setPreviewTrackId(null);
      return;
    }
    el.src = resolveMediaUrl(`/api/hosting/audio/${encodeURIComponent(trackId)}`);
    el.play().catch(() => {});
    setPreviewTrackId(trackId);
  };

  const isStationLiveOrAutoDj = Boolean(
    activeStation &&
      (nowPlaying?.mode === 'live' ||
        (activeStation.autoDjEnabled && activeStation.tracks.length > 0))
  );

  const playingNextLabel =
    nowPlaying?.nextTrack?.title ||
    activeStation?.playlists.find((p) => p.enabled && !p.isDefault)?.name ||
    activeStation?.playlists[0]?.name ||
    'AutoDJ Rotation';

  const maxDeviceCount = Math.max(
    1,
    ...(analytics?.deviceStats.map((d) => d.count) || [1])
  );
  const maxRegionCount = Math.max(
    1,
    ...(analytics?.regionalStats.map((r) => r.count) || [1])
  );
  const maxHourCount = Math.max(
    1,
    ...(analytics?.hourlyStats.map((h) => h.count) || [1])
  );

  const filteredPlaylists = (activeStation?.playlists || []).filter((pl) =>
    !plSearchQuery.trim()
      ? true
      : pl.name.toLowerCase().includes(plSearchQuery.trim().toLowerCase())
  );

  return (
    <div className="space-y-5 pb-28">
      <audio
        ref={previewAudioRef}
        onEnded={() => setPreviewTrackId(null)}
        className="hidden"
      />

      {/* Creator Account & Saved Stations Count Card */}
      <section className="rounded-2xl bg-[#11151b] border border-white/[0.08] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {currentUser ? (
            <div className="flex flex-wrap items-center gap-3 min-w-0">
              <div className="h-9 w-9 rounded-xl bg-emerald-500/15 border border-emerald-400/35 text-emerald-300 flex items-center justify-center shrink-0">
                <UserCheck className="h-4 w-4" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-bold text-white truncate">
                  {currentUser.name}
                </div>
                <div className="text-[11px] text-slate-400 truncate">
                  {currentUser.email}
                  {currentUser.phone ? ` · ${currentUser.phone}` : ''}
                </div>
              </div>
              <span
                data-testid="stations-created-count"
                className="px-3 py-1 rounded-full bg-[#FF6B1A]/15 border border-[#FF6B1A]/40 text-orange-300 text-xs font-bold whitespace-nowrap"
              >
                {displayedCreatedCount}{' '}
                {displayedCreatedCount === 1 ? 'Station Created' : 'Stations Created'}
              </span>
              {cloudSynced && (
                <span
                  data-testid="cloud-synced-badge"
                  className="px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-400/35 text-emerald-300 text-[11px] font-bold whitespace-nowrap"
                >
                  Cloud Saved
                </span>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-3 min-w-0">
              <div className="h-9 w-9 rounded-xl bg-orange-500/15 border border-orange-400/35 text-[#FF7A2F] flex items-center justify-center shrink-0">
                <LogIn className="h-4 w-4" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-bold text-white">
                  Sign Up or Log In with Phone &amp; Email
                </div>
                <div className="text-[11px] text-slate-400">
                  Save the radio stations you create to your account and track how many you built.
                </div>
              </div>
              {displayedCreatedCount > 0 && (
                <span
                  data-testid="stations-created-count"
                  className="px-3 py-1 rounded-full bg-white/5 border border-white/15 text-slate-200 text-xs font-bold whitespace-nowrap"
                >
                  {displayedCreatedCount}{' '}
                  {displayedCreatedCount === 1 ? 'Station Created' : 'Stations Created'}
                </span>
              )}
            </div>
          )}

          <div className="flex items-center gap-2 shrink-0">
            {currentUser ? (
              <>
                {onSaveAllAppData && (
                  <button
                    type="button"
                    data-testid="save-all-data-btn"
                    disabled={savingAllData}
                    title={lastDataSavedAt ? 'All account and studio data saved' : 'Save account and studio data'}
                    onClick={async () => {
                      setSavingAllData(true);
                      try {
                        const res = await onSaveAllAppData();
                        setNotice(
                          res.savedToServer || res.savedToVault || res.savedToCloud
                            ? 'All account, station, and studio data saved.'
                            : 'Saved to local device storage.'
                        );
                      } catch (err) {
                        setNotice(
                          err instanceof Error ? err.message : 'Unable to save app data.'
                        );
                      } finally {
                        setSavingAllData(false);
                      }
                    }}
                    className="min-h-[36px] px-3 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/35 text-emerald-200 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
                  >
                    <Save className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{savingAllData ? 'Saving...' : 'Save Data'}</span>
                  </button>
                )}
                <button
                  type="button"
                  data-testid="hosting-logout-btn"
                  onClick={onLogout}
                  className="min-h-[36px] px-3 rounded-xl bg-[#18202a] hover:bg-[#1e2835] border border-white/10 text-slate-300 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Log Out</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  data-testid="hosting-login-btn"
                  onClick={() => onOpenAuthModal('login')}
                  className="min-h-[36px] px-3 rounded-xl bg-[#18202a] hover:bg-[#1e2835] border border-white/10 text-slate-200 text-xs font-bold whitespace-nowrap"
                >
                  Log In
                </button>
                <button
                  type="button"
                  data-testid="hosting-signup-btn"
                  onClick={() => onOpenAuthModal('signup')}
                  className="min-h-[36px] px-3.5 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-xs font-bold whitespace-nowrap"
                >
                  Sign Up
                </button>
              </>
            )}
          </div>
        </div>

        {/* Saved Stations Quick Strip when user has created stations */}
        {userOwnedStations.length > 0 && (
          <div className="pt-2.5 border-t border-white/[0.06] flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-semibold text-slate-400 mr-1">
              Your Saved Stations:
            </span>
            {userOwnedStations.map((st) => {
              const selected = activeStation?.id === st.id;
              return (
                <div
                  key={st.id}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1 text-xs ${
                    selected
                      ? 'bg-[#FF6B1A]/15 border-[#FF6B1A]/45 text-orange-200'
                      : 'bg-[#0a0e13] border-white/10 text-slate-300'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectHostedId(st.id)}
                    className="font-bold hover:text-white inline-flex items-center gap-1.5 truncate max-w-[175px]"
                  >
                    {st.logoUrl && (
                      <img
                        src={resolveMediaUrl(st.logoUrl)}
                        alt=""
                        className="h-4 w-4 rounded-full object-cover shrink-0"
                      />
                    )}
                    <span className="truncate">{st.name}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${st.name}`}
                    onClick={() => handleDeleteStation(st.id, st.name, st.slug)}
                    className="text-slate-500 hover:text-red-300 p-0.5"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Station Switcher & Create Station Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-[#11151b] border border-white/[0.08] px-4 py-3">
        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          <span className="text-xs font-semibold text-slate-400">Hosted Station:</span>
          {hostedStations.length > 0 ? (
            <select
              aria-label="Select hosted radio station"
              value={activeStation?.id || ''}
              onChange={(e) => onSelectHostedId(e.target.value)}
              className="min-h-[38px] rounded-xl bg-[#0a0e13] border border-white/10 px-3 text-xs font-bold text-white"
            >
              {hostedStations.map((st) => (
                <option key={st.id} value={st.id}>
                  {st.name} ({st.tracks.length} tracks)
                </option>
              ))}
            </select>
          ) : (
            <span className="text-xs font-medium text-slate-500">None yet</span>
          )}
          {activeStation && (
            <>
              <button
                type="button"
                onClick={async () => {
                  const res = await patchHostedStation(activeStation.id, {
                    autoDjEnabled: !activeStation.autoDjEnabled,
                  });
                  syncSingleStation(res.station);
                  setNotice(
                    res.station.autoDjEnabled
                      ? '24/7 Offline AutoDJ Enabled.'
                      : '24/7 AutoDJ Paused.'
                  );
                }}
                className={`min-h-[34px] px-3 rounded-full text-[11px] font-bold border whitespace-nowrap ${
                  activeStation.autoDjEnabled
                    ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300'
                    : 'border-white/10 bg-[#18202a] text-slate-400'
                }`}
              >
                AutoDJ 24/7: {activeStation.autoDjEnabled ? 'ON' : 'OFF'}
              </button>

              <button
                type="button"
                data-testid="hosting-home-shuffle-btn"
                aria-pressed={Boolean(activeStation.shuffleAudio)}
                onClick={async () => {
                  const res = await patchHostedStation(activeStation.id, {
                    shuffleAudio: !activeStation.shuffleAudio,
                  });
                  syncSingleStation(res.station);
                  setNotice(
                    res.station.shuffleAudio
                      ? 'AutoDJ Shuffle Audio enabled for 24/7 rotation.'
                      : 'AutoDJ Shuffle Audio disabled (sequential rotation).'
                  );
                }}
                className={`min-h-[34px] px-3 rounded-full text-[11px] font-bold border whitespace-nowrap inline-flex items-center gap-1.5 ${
                  activeStation.shuffleAudio
                    ? 'border-sky-400/45 bg-sky-500/15 text-sky-200'
                    : 'border-white/10 bg-[#18202a] text-slate-300 hover:text-white'
                }`}
              >
                <Shuffle className="h-3 w-3" aria-hidden="true" />
                <span>Shuffle Audio: {activeStation.shuffleAudio ? 'ON' : 'OFF'}</span>
              </button>
            </>
          )}
        </div>

        <button
          type="button"
          data-testid="create-station-open-btn"
          onClick={() => setCreateStationOpen(true)}
          className="min-h-[40px] px-4 rounded-xl bg-[#FF6B1A] hover:bg-[#ff7d38] text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shadow-[0_4px_16px_rgba(255,107,26,0.28)]"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>Create Your Own Station</span>
        </button>
      </div>

      {notice && (
        <div
          role="status"
          className="rounded-xl bg-[#191512] border border-[#FF6B1A]/35 px-4 py-2.5 text-xs text-orange-200 flex items-center justify-between gap-3"
        >
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-orange-300 hover:text-white font-semibold shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Empty State when creator has not launched any hosted station yet */}
      {!activeStation && (
        <section
          data-testid="hosting-empty-state"
          className="rounded-3xl bg-[#11151b] border border-white/[0.08] p-8 sm:p-12 text-center space-y-4"
        >
          <div className="mx-auto h-14 w-14 rounded-2xl bg-gradient-to-br from-orange-500/25 to-amber-500/10 border border-orange-500/30 flex items-center justify-center text-[#FF7A2F]">
            <Radio className="h-7 w-7" aria-hidden="true" />
          </div>
          <div className="space-y-1.5 max-w-md mx-auto">
            <h2 className="text-xl font-bold text-white">No Radio Station Created Yet</h2>
            <p className="text-xs sm:text-sm text-slate-400">
              Create your own radio station to upload tracks for 24/7 AutoDJ, manage playlists, and share a live Listener Link.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
            <button
              type="button"
              data-testid="empty-create-station-btn"
              onClick={() => setCreateStationOpen(true)}
              className="min-h-[44px] px-5 rounded-xl bg-[#FF6B1A] hover:bg-[#ff7d38] text-white text-xs sm:text-sm font-bold inline-flex items-center gap-2 shadow-[0_6px_20px_rgba(255,107,26,0.3)]"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Create Your Own Station</span>
            </button>
            <button
              type="button"
              onClick={onSendToGoLive}
              className="min-h-[44px] px-4 rounded-xl bg-[#18202a] hover:bg-[#1f2835] border border-white/10 text-slate-200 text-xs sm:text-sm font-bold inline-flex items-center gap-2"
            >
              <Mic className="h-4 w-4 text-cyan-400" aria-hidden="true" />
              <span>Open Live Mixer Studio</span>
            </button>
          </div>
        </section>
      )}

      {!activeStation && <ExternalRadioPlayer />}

      {/* =================================================================== */}
      {/* PAGE 1: HOME                                                        */}
      {/* =================================================================== */}
      {activePage === 'home' && activeStation && (
        <div className="space-y-5">
          {/* Greeting Header */}
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3.5 min-w-0">
              {activeStation.logoUrl && !logoBroken ? (
                <img
                  src={resolveMediaUrl(activeStation.logoUrl)}
                  alt={`${activeStation.name} logo`}
                  onError={() => setLogoBroken(true)}
                  className="h-12 w-12 rounded-2xl object-cover border border-orange-400/35 shrink-0"
                />
              ) : (
                <div className="h-12 w-12 rounded-2xl bg-[#2a170e] border border-orange-400/30 text-[#FF7A2F] flex items-center justify-center shrink-0">
                  <Radio className="h-6 w-6" aria-hidden="true" />
                </div>
              )}
              <div className="min-w-0">
                <p className="text-xs font-medium text-slate-400">{getTimeGreeting()},</p>
                <h1 className="text-2xl sm:text-3xl font-bold text-white tracking-tight truncate">
                  {activeStation.name}
                </h1>
              </div>
            </div>
            <button
              type="button"
              aria-label="Refresh hosted station status"
              onClick={refreshAll}
              className="h-11 w-11 rounded-2xl bg-[#161b22] border border-white/10 hover:border-orange-400/40 flex items-center justify-center text-white shrink-0"
            >
              <RefreshCw
                className={`h-4 w-4 ${loading ? 'animate-spin text-[#FF6B1A]' : ''}`}
                aria-hidden="true"
              />
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Hero Concentric Bronze/Orange Microphone Card */}
            <section className="lg:col-span-7 relative overflow-hidden rounded-3xl bg-gradient-to-b from-[#2c1b10] via-[#1a130e] to-[#0f1319] border border-orange-500/20 p-6 sm:p-8 flex flex-col justify-between min-h-[300px]">
              {/* Concentric Radial Glow */}
              <div className="relative mx-auto my-4 h-44 w-44 flex items-center justify-center">
                <div className="absolute inset-0 rounded-full border border-orange-400/15 bg-orange-500/5" />
                <div className="absolute inset-4 rounded-full border border-orange-400/20 bg-orange-500/10" />
                <div className="absolute inset-9 rounded-full border border-orange-400/30 bg-gradient-to-b from-orange-500/25 to-orange-900/20 flex items-center justify-center shadow-[0_0_50px_rgba(255,107,26,0.28)] overflow-hidden">
                  {activeStation.logoUrl && !logoBroken ? (
                    <img
                      src={resolveMediaUrl(activeStation.logoUrl)}
                      alt={`${activeStation.name} logo`}
                      onError={() => setLogoBroken(true)}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <Mic className="h-12 w-12 text-[#FF7A2F]" aria-hidden="true" />
                  )}
                </div>
              </div>

              <div className="space-y-1.5 pt-2">
                <div className="flex items-center gap-2 text-xs font-bold">
                  <span
                    className={`h-2.5 w-2.5 rounded-full ${
                      nowPlaying?.mode === 'live'
                        ? 'bg-amber-400 animate-pulse'
                        : isStationLiveOrAutoDj
                          ? 'bg-emerald-400 animate-pulse'
                          : 'bg-slate-500'
                    }`}
                  />
                  <span className="uppercase tracking-wider text-white">
                    {nowPlaying?.mode === 'live' ? 'LIVE' : 'AUTODJ 24/7'}
                  </span>
                  <span className="text-slate-300 font-medium">
                    {nowPlaying?.mode === 'live'
                      ? 'Live Broadcast'
                      : isStationLiveOrAutoDj
                        ? 'Cloud AutoDJ Streaming'
                        : 'Upload Songs for Offline AutoDJ'}
                  </span>
                </div>

                <h2 className="text-2xl sm:text-3xl font-bold text-white">
                  {nowPlaying?.mode === 'live'
                    ? "You're on air"
                    : activeStation.tracks.length > 0 && activeStation.autoDjEnabled
                      ? 'On air 24/7 (Offline AutoDJ)'
                      : 'Add Tracks to Start AutoDJ'}
                </h2>
                <p className="text-xs sm:text-sm text-slate-300">
                  {nowPlaying?.mode === 'live'
                    ? `Your live broadcast is going out to listeners${nowPlaying.liveMetadata?.title ? ` — ${nowPlaying.liveMetadata.title}` : '.'}`
                    : activeStation.tracks.length > 0 && activeStation.autoDjEnabled
                      ? `Currently playing "${nowPlaying?.currentTrack?.title || activeStation.tracks[0].title}" for listeners even when you are offline.`
                      : 'Upload songs in Media to keep your radio station playing 24/7 when you are away.'}
                </p>
              </div>
            </section>

            {/* Right Column: Listener Link Card + Send to Go Live + Playing Next */}
            <div className="lg:col-span-5 flex flex-col justify-between gap-4">
              {/* Listener Link & Public Web Stream Card */}
              <section
                data-testid="public-listener-links-card"
                className="rounded-2xl bg-[#141920] border border-white/[0.08] p-5 space-y-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="h-10 w-10 rounded-xl bg-teal-500/15 border border-teal-400/25 flex items-center justify-center text-teal-400 shrink-0">
                      <Globe className="h-5 w-5" aria-hidden="true" />
                    </div>
                    <div>
                      <h3 className="text-sm font-bold text-white">Public Listener &amp; Stream Links</h3>
                      <p className="text-xs text-slate-400">
                        Works on Google, Safari, mobile browsers &amp; web directories
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label="Copy listener link"
                    onClick={handleCopyListenerLink}
                    className="h-9 w-9 rounded-xl bg-[#0e1318] border border-white/10 flex items-center justify-center text-slate-300 hover:text-white shrink-0"
                  >
                    {copiedLink ? (
                      <Check className="h-4 w-4 text-emerald-400" />
                    ) : (
                      <Copy className="h-4 w-4" />
                    )}
                  </button>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] font-semibold text-slate-400">
                    <span>Listener Web Page &amp; Website URL</span>
                    <button
                      type="button"
                      data-testid="copy-website-url-btn"
                      onClick={() => copyCredentialField('websiteUrl', websiteUrl, 'Website URL')}
                      className="text-teal-300 hover:text-white inline-flex items-center gap-1"
                    >
                      {copiedField === 'websiteUrl' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                      <span>{copiedField === 'websiteUrl' ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                  <div
                    data-testid="public-listener-url-box"
                    className="rounded-xl bg-[#0b0f14] border border-white/[0.06] px-3 py-2 text-xs font-mono text-slate-200 truncate"
                  >
                    {listenerUrl}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] font-semibold text-slate-400">
                    <span>Direct MP3 Stream URL (Web Providers)</span>
                    <button
                      type="button"
                      data-testid="copy-direct-stream-url-btn"
                      onClick={() => copyCredentialField('streamUrl', directStreamUrl, 'Direct MP3 Stream URL')}
                      className="text-cyan-300 hover:text-white inline-flex items-center gap-1"
                    >
                      {copiedField === 'streamUrl' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                      <span>{copiedField === 'streamUrl' ? 'Copied' : 'Copy Stream URL'}</span>
                    </button>
                  </div>
                  <div
                    data-testid="public-stream-url-box"
                    className="rounded-xl bg-[#0b0f14] border border-cyan-500/20 px-3 py-2 text-xs font-mono text-cyan-200 truncate"
                  >
                    {directStreamUrl}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    data-testid="open-listener-link-btn"
                    onClick={() => onOpenListenerPlayer(activeStation.slug)}
                    className="min-h-[44px] rounded-xl bg-[#0e292b] hover:bg-[#13383b] border border-teal-400/35 text-teal-300 text-xs font-bold inline-flex items-center justify-center gap-2 whitespace-nowrap"
                  >
                    <ExternalLink className="h-4 w-4" aria-hidden="true" />
                    <span>Open Player</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleShareListenerLink}
                    className="min-h-[44px] rounded-xl bg-[#0e292b] hover:bg-[#13383b] border border-teal-400/35 text-teal-300 text-xs font-bold inline-flex items-center justify-center gap-2 whitespace-nowrap"
                  >
                    <Share2 className="h-4 w-4" aria-hidden="true" />
                    <span>Share</span>
                  </button>
                </div>

                <div className="pt-2 border-t border-white/[0.06] space-y-2.5 text-[11px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => copyCredentialField('m3uUrl', m3uTuneUrl, 'M3U Playlist URL')}
                        className="min-h-[30px] px-2.5 rounded-lg bg-[#0b0f14] border border-white/10 text-cyan-300 hover:text-white font-semibold inline-flex items-center gap-1"
                      >
                        {copiedField === 'm3uUrl' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                        <span>.m3u</span>
                      </button>
                      <button
                        type="button"
                        data-testid="copy-pls-url-btn"
                        onClick={() => copyCredentialField('plsUrl', plsTuneUrl, 'PLS Playlist URL')}
                        className="min-h-[30px] px-2.5 rounded-lg bg-[#0b0f14] border border-white/10 text-cyan-300 hover:text-white font-semibold inline-flex items-center gap-1"
                      >
                        {copiedField === 'plsUrl' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                        <span>.pls</span>
                      </button>
                      <button
                        type="button"
                        data-testid="hosting-download-netlify-zip-btn"
                        onClick={() => {
                          const zipBytes = buildNetlifyDropZipBytes({
                            stationName: activeStation.name,
                            slug: activeStation.slug,
                            tagline: activeStation.tagline,
                            genre: activeStation.genre,
                            backendOrigin: publicShareOrigin,
                            streamUrl: directStreamUrl,
                            m3uUrl: m3uTuneUrl,
                            plsUrl: plsTuneUrl,
                            logoUrl: activeStation.logoUrl,
                          });
                          const blob = new Blob([zipBytes.buffer as ArrayBuffer], {
                            type: 'application/zip',
                          });
                          const blobUrl = URL.createObjectURL(blob);
                          const a = document.createElement('a');
                          a.href = blobUrl;
                          a.download = `${activeStation.slug}-netlify-drop.zip`;
                          document.body.appendChild(a);
                          a.click();
                          document.body.removeChild(a);
                          URL.revokeObjectURL(blobUrl);
                          setNotice(
                            `Downloaded ${activeStation.slug}-netlify-drop.zip — drag & drop it onto app.netlify.com/drop for a web listener link.`
                          );
                        }}
                        className="min-h-[30px] px-2.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/35 text-cyan-200 font-bold inline-flex items-center gap-1"
                      >
                        <Download className="h-3 w-3" aria-hidden="true" />
                        <span>Netlify Drop (.zip)</span>
                      </button>
                    </div>

                    <button
                      type="button"
                      data-testid="verify-stream-access-btn"
                      disabled={checkingStream}
                      onClick={handleVerifyStreamAccess}
                      className="min-h-[30px] px-3 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/35 text-emerald-300 font-bold inline-flex items-center gap-1.5"
                    >
                      <RefreshCw className={`h-3 w-3 ${checkingStream ? 'animate-spin' : ''}`} aria-hidden="true" />
                      <span>{checkingStream ? 'Testing...' : 'Test Stream Link'}</span>
                    </button>
                  </div>

                  {streamCheckResult && (
                    <div
                      data-testid="stream-check-result"
                      className={`rounded-xl px-3 py-2 border text-[11px] font-medium ${
                        streamCheckResult.accessible
                          ? 'bg-emerald-500/10 border-emerald-400/30 text-emerald-200'
                          : 'bg-red-500/10 border-red-400/30 text-red-200'
                      }`}
                    >
                      {streamCheckResult.accessible
                        ? `Accessible (${streamCheckResult.status} OK · HEAD ${streamCheckResult.headOk ? 'OK' : 'Ready'} · ${streamCheckResult.contentType} ${streamCheckResult.bitrateKbps}kbps · ${streamCheckResult.latencyMs}ms)`
                        : streamCheckResult.error || 'Stream test failed'}
                    </div>
                  )}

                  {runningOnDevPreview && (
                    <p className="text-[11px] text-amber-300/90 leading-relaxed">
                      Paste the link into your browser&apos;s top address bar (not Google Search). Preview links (<code className="font-mono">ais-pre-...</code>) also require deploying/sharing the app or using a Custom Public Domain so outside browsers aren&apos;t asked to sign in.
                    </p>
                  )}

                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setShowCustomOriginEdit((prev) => !prev)}
                      className="text-slate-400 hover:text-slate-200 underline underline-offset-2"
                    >
                      {showCustomOriginEdit ? 'Hide custom domain' : 'Use custom public domain'}
                    </button>
                    {customPublicOrigin && (
                      <button
                        type="button"
                        onClick={() => handleSaveCustomOrigin('')}
                        className="text-amber-300 hover:text-amber-200"
                      >
                        Reset domain
                      </button>
                    )}
                  </div>

                  {showCustomOriginEdit && (
                    <input
                      type="url"
                      data-testid="custom-public-origin-input"
                      placeholder="https://radio.yourdomain.com"
                      value={customPublicOrigin}
                      onChange={(e) => handleSaveCustomOrigin(e.target.value)}
                      className="w-full min-h-[36px] rounded-xl bg-[#0b0f14] border border-white/10 px-3 text-xs font-mono text-white focus:outline-none focus:border-teal-400"
                    />
                  )}
                </div>
              </section>

              {/* Send to Go Live Orange Primary CTA */}
              <button
                type="button"
                data-testid="send-to-go-live-btn"
                onClick={onSendToGoLive}
                className="w-full min-h-[54px] rounded-2xl bg-[#FF6B1A] hover:bg-[#ff7d38] text-white font-bold text-sm inline-flex items-center justify-center gap-2 shadow-[0_8px_28px_rgba(255,107,26,0.35)] transition-transform active:scale-[0.99]"
              >
                <Radio className="h-5 w-5" aria-hidden="true" />
                <span>Send to Go Live</span>
              </button>

              {/* Playing Next Row */}
              <button
                type="button"
                onClick={() => onChangePage('playlists')}
                className="w-full rounded-2xl bg-[#141920] border border-white/[0.08] hover:border-orange-400/35 px-5 py-4 flex items-center justify-between gap-3 text-left"
              >
                <span className="text-sm font-bold text-white">Playing Next</span>
                <span className="text-xs font-semibold text-sky-400 truncate max-w-[55%]">
                  {playingNextLabel}
                </span>
              </button>
            </div>
          </div>

          {/* Radio Station Profile & Logo Upload Card */}
          <section
            data-testid="station-profile-card"
            className="rounded-3xl bg-[#11161d] border border-white/[0.08] p-5 sm:p-6 space-y-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-xl bg-[#FF6B1A]/15 border border-[#FF6B1A]/30 flex items-center justify-center text-[#FF7A2F] shrink-0">
                  <ImageIcon className="h-5 w-5" aria-hidden="true" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-white">Radio Station Profile</h3>
                  <p className="text-xs text-slate-400">
                    Upload your radio station logo and update how your station appears to listeners.
                  </p>
                </div>
              </div>
              <span className="text-[11px] font-semibold text-emerald-300 bg-emerald-500/10 border border-emerald-400/25 rounded-full px-3 py-1">
                Saved to Database
              </span>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              {/* Station Logo Uploader */}
              <div className="lg:col-span-4 rounded-2xl bg-[#0b0f14] border border-white/[0.06] p-4 flex flex-col items-center text-center gap-3">
                <div className="h-24 w-24 rounded-2xl bg-[#161c24] border border-white/10 overflow-hidden flex items-center justify-center">
                  {activeStation.logoUrl && !logoBroken ? (
                    <img
                      data-testid="station-profile-logo-img"
                      src={resolveMediaUrl(activeStation.logoUrl)}
                      alt={`${activeStation.name} station logo`}
                      onError={() => setLogoBroken(true)}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <Radio className="h-9 w-9 text-[#FF6B1A]/75" aria-hidden="true" />
                  )}
                </div>
                <div className="space-y-1">
                  <div className="text-xs font-bold text-white">Station Logo</div>
                  <div className="text-[11px] text-slate-400">PNG, JPG, WEBP or GIF (max 10 MB)</div>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2 w-full">
                  <label className="min-h-[38px] px-3.5 rounded-xl bg-[#FF6B1A] hover:bg-[#ff7d38] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer">
                    <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{uploadingLogo ? 'Uploading...' : activeStation.logoUrl ? 'Change Logo' : 'Upload Logo'}</span>
                    <input
                      type="file"
                      data-testid="upload-station-logo-input"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      disabled={uploadingLogo}
                      className="sr-only"
                      onChange={(e) => {
                        handleUploadStationLogoFile(e.target.files);
                        e.target.value = '';
                      }}
                    />
                  </label>
                  {activeStation.logoUrl && (
                    <button
                      type="button"
                      data-testid="remove-station-logo-btn"
                      disabled={uploadingLogo}
                      onClick={handleRemoveStationLogo}
                      className="min-h-[38px] px-3 rounded-xl bg-[#18202a] hover:bg-red-500/15 border border-white/10 text-slate-300 hover:text-red-300 text-xs font-semibold"
                    >
                      Remove
                    </button>
                  )}
                </div>
              </div>

              {/* Station Metadata Form */}
              <form onSubmit={handleSaveStationProfile} className="lg:col-span-8 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="profile-st-name" className="block text-xs font-semibold text-slate-300 mb-1.5">
                      Station Name
                    </label>
                    <input
                      id="profile-st-name"
                      type="text"
                      required
                      minLength={2}
                      maxLength={60}
                      value={profileName}
                      onChange={(e) => setProfileName(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl bg-[#0b0f14] border border-white/10 px-3.5 text-sm text-white focus:outline-none focus:border-[#FF6B1A]"
                    />
                  </div>
                  <div>
                    <label htmlFor="profile-st-genre" className="block text-xs font-semibold text-slate-300 mb-1.5">
                      Genre / Format
                    </label>
                    <input
                      id="profile-st-genre"
                      type="text"
                      maxLength={40}
                      placeholder="Afrobeats, Gospel, Talk..."
                      value={profileGenre}
                      onChange={(e) => setProfileGenre(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl bg-[#0b0f14] border border-white/10 px-3.5 text-sm text-white focus:outline-none focus:border-[#FF6B1A]"
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor="profile-st-tagline" className="block text-xs font-semibold text-slate-300 mb-1.5">
                    Station Tagline
                  </label>
                  <input
                    id="profile-st-tagline"
                    type="text"
                    maxLength={120}
                    placeholder="24/7 Live Internet Radio"
                    value={profileTagline}
                    onChange={(e) => setProfileTagline(e.target.value)}
                    className="w-full min-h-[42px] rounded-xl bg-[#0b0f14] border border-white/10 px-3.5 text-sm text-white focus:outline-none focus:border-[#FF6B1A]"
                  />
                </div>
                <div className="flex justify-end pt-1">
                  <button
                    type="submit"
                    data-testid="save-station-profile-btn"
                    disabled={savingProfile}
                    className="min-h-[42px] px-5 rounded-xl bg-cyan-400 hover:bg-cyan-300 disabled:opacity-60 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5"
                  >
                    <Save className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{savingProfile ? 'Saving...' : 'Save Station Profile'}</span>
                  </button>
                </div>
              </form>
            </div>
          </section>

          {/* Hosting Server Credentials Panel (Icecast & Shoutcast Access Point, Source, Password) */}
          {(() => {
            const creds = activeStation.hostingCredentials || {
              icecastMount: `/live/${activeStation.slug}`,
              shoutcastMount: `/stream/${activeStation.slug}`,
              shoutcastSid: '1',
              sourceUsername: 'source',
              sourcePassword: '',
              djUsername: `dj_${activeStation.slug.slice(0, 10)}`,
              rotatedAt: activeStation.createdAt,
            };
            const activeMountOrSid =
              credProtocol === 'icecast' ? creds.icecastMount : creds.shoutcastMount;
            const protocolLabel =
              credProtocol === 'icecast'
                ? 'Icecast 2.x'
                : credProtocol === 'shoutcast2'
                  ? 'Shoutcast v2'
                  : 'Shoutcast v1';
            const fullSheet = [
              `Station: ${activeStation.name}`,
              `Protocol: ${protocolLabel}`,
              `Server Host: ${serverHostname}`,
              `Port: ${serverPort}`,
              `Access Point / Mount Point: ${activeMountOrSid}`,
              ...(credProtocol === 'shoutcast2' ? [`Shoutcast Stream ID: ${creds.shoutcastSid}`] : []),
              `Source Username: ${creds.sourceUsername}`,
              `Stream Password: ${creds.sourcePassword}`,
              `HTTP PUT Ingest URL: ${httpIngestUrl}`,
              `Public Listener Link: ${listenerUrl}`,
              `Direct Stream URL: ${directStreamUrl}`,
            ].join('\n');

            return (
              <section
                data-testid="hosting-credentials-panel"
                className="rounded-3xl bg-[#11161d] border border-cyan-500/20 p-5 sm:p-6 space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="h-10 w-10 rounded-xl bg-cyan-500/15 border border-cyan-400/25 flex items-center justify-center text-cyan-300 shrink-0">
                      <Server className="h-5 w-5" aria-hidden="true" />
                    </div>
                    <div>
                      <h3 className="text-base font-bold text-white">
                        Hosting Server · Icecast &amp; Shoutcast Access
                      </h3>
                      <p className="text-xs text-slate-400">
                        Give these server credentials to any creator or broadcast app (GO Live, Mixxx, BUTT) to host &amp; stream live on this station.
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid="copy-all-credentials-btn"
                      onClick={() => copyCredentialField('all', fullSheet, 'all hosting credentials')}
                      className="min-h-[38px] px-3.5 rounded-xl bg-[#18202a] hover:bg-[#1f2936] border border-white/10 text-xs font-bold text-cyan-300 inline-flex items-center gap-1.5"
                    >
                      {copiedField === 'all' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      <span>{copiedField === 'all' ? 'Copied All' : 'Copy All Credentials'}</span>
                    </button>
                    {onUseHostingCredentials && (
                      <button
                        type="button"
                        data-testid="use-credentials-live-btn"
                        onClick={() =>
                          onUseHostingCredentials(
                            activeStation,
                            credProtocol === 'icecast' ? 'Icecast' : 'Shoutcast',
                            credProtocol === 'shoutcast1' ? 'v1' : 'v2'
                          )
                        }
                        className="min-h-[38px] px-3.5 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5"
                      >
                        <Plug className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Connect in Live Studio</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Protocol Selector */}
                <div className="grid grid-cols-3 p-1 rounded-xl bg-[#0a0e13] border border-white/10 max-w-md">
                  {[
                    { id: 'icecast' as const, label: 'Icecast 2.x' },
                    { id: 'shoutcast2' as const, label: 'Shoutcast v2' },
                    { id: 'shoutcast1' as const, label: 'Shoutcast v1' },
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setCredProtocol(tab.id)}
                      className={`min-h-[34px] rounded-lg text-xs font-bold transition-colors ${
                        credProtocol === tab.id
                          ? 'bg-cyan-400 text-slate-950'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {/* Credential Fields Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {[
                    { key: 'host', label: 'Hosting Server', value: serverHostname },
                    { key: 'port', label: 'Server Port', value: serverPort },
                    {
                      key: 'mount',
                      label:
                        credProtocol === 'icecast'
                          ? 'Access Point (Mount Point)'
                          : 'Access Point / Mount (SID 1)',
                      value: activeMountOrSid,
                    },
                    { key: 'source', label: 'Source Username', value: creds.sourceUsername },
                  ].map((row) => (
                    <div
                      key={row.key}
                      className="rounded-xl bg-[#0b0f14] border border-white/[0.07] px-3.5 py-2.5 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                          {row.label}
                        </div>
                        <div
                          data-testid={`cred-val-${row.key}`}
                          className="text-xs font-mono font-bold text-white truncate mt-0.5"
                        >
                          {row.value}
                        </div>
                      </div>
                      <button
                        type="button"
                        aria-label={`Copy ${row.label}`}
                        onClick={() => copyCredentialField(row.key, row.value, row.label)}
                        className="h-8 w-8 rounded-lg bg-[#161c24] border border-white/10 flex items-center justify-center text-slate-300 hover:text-cyan-300 shrink-0"
                      >
                        {copiedField === row.key ? (
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  ))}

                  {/* Password Field with Show/Hide & Rotate */}
                  <div className="rounded-xl bg-[#0b0f14] border border-white/[0.07] px-3.5 py-2.5 flex items-center justify-between gap-2 sm:col-span-2">
                    <div className="min-w-0">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                        Stream Password
                      </div>
                      <div
                        data-testid="cred-val-password"
                        className="text-xs font-mono font-bold text-orange-300 truncate mt-0.5"
                      >
                        {showStreamPassword
                          ? creds.sourcePassword || 'Not generated yet'
                          : '••••••••••••'}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        data-testid="toggle-password-visibility-btn"
                        aria-label={showStreamPassword ? 'Hide stream password' : 'Show stream password'}
                        onClick={() => setShowStreamPassword((v) => !v)}
                        className="h-8 w-8 rounded-lg bg-[#161c24] border border-white/10 flex items-center justify-center text-slate-300 hover:text-white"
                      >
                        {showStreamPassword ? (
                          <EyeOff className="h-3.5 w-3.5" />
                        ) : (
                          <Eye className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        aria-label="Copy stream password"
                        onClick={() =>
                          copyCredentialField('password', creds.sourcePassword, 'Stream Password')
                        }
                        className="h-8 w-8 rounded-lg bg-[#161c24] border border-white/10 flex items-center justify-center text-slate-300 hover:text-cyan-300"
                      >
                        {copiedField === 'password' ? (
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        data-testid="rotate-password-btn"
                        disabled={rotatingCreds}
                        onClick={async () => {
                          setRotatingCreds(true);
                          try {
                            const updated = await rotateHostedCredentials(activeStation.id);
                            syncSingleStation(updated.station);
                            setShowStreamPassword(true);
                            setNotice('Generated a new stream password for this station.');
                          } catch (err) {
                            setNotice(
                              err instanceof Error
                                ? err.message
                                : 'Could not rotate password.'
                            );
                          } finally {
                            setRotatingCreds(false);
                          }
                        }}
                        className="min-h-[32px] px-2.5 rounded-lg bg-[#161c24] border border-white/10 hover:border-orange-400/40 text-[11px] font-semibold text-orange-300 inline-flex items-center gap-1"
                      >
                        <KeyRound className="h-3 w-3" aria-hidden="true" />
                        <span>{rotatingCreds ? 'Rotating...' : 'New Password'}</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* Direct HTTP PUT Ingest URL */}
                <div className="rounded-xl bg-[#0b0f14] border border-white/[0.06] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <span className="text-slate-400 font-semibold mr-2">
                      Direct Icecast HTTP PUT Ingest URL:
                    </span>
                    <span className="font-mono text-cyan-300 break-all">{httpIngestUrl}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      copyCredentialField('ingest', httpIngestUrl, 'HTTP Ingest URL')
                    }
                    className="text-xs font-semibold text-slate-300 hover:text-cyan-300 inline-flex items-center gap-1 shrink-0"
                  >
                    {copiedField === 'ingest' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    <span>Copy URL</span>
                  </button>
                </div>
              </section>
            );
          })()}

          {/* 24/7 Radio Automation (Liquidsoap Configuration + Shuffle Audio) */}
          <LiquidsoapAutomationCard
            variant="hosting"
            testIdPrefix="hosting-liquidsoap"
            stationName={activeStation.name}
            genre={activeStation.genre}
            shuffleAudio={Boolean(activeStation.shuffleAudio)}
            host={serverHostname}
            port={Number(serverPort) || 8000}
            mountPoint={activeStation.hostingCredentials?.icecastMount}
            username={activeStation.hostingCredentials?.sourceUsername}
            password={activeStation.hostingCredentials?.sourcePassword}
            onToggleShuffleAudio={async () => {
              const res = await patchHostedStation(activeStation.id, {
                shuffleAudio: !activeStation.shuffleAudio,
              });
              syncSingleStation(res.station);
              setNotice(
                res.station.shuffleAudio
                  ? 'AutoDJ Shuffle Audio enabled for 24/7 rotation.'
                  : 'AutoDJ Shuffle Audio disabled (sequential rotation).'
              );
            }}
          />

          {/* Hosted Station Directory (Listen to stations hosted on this platform) */}
          {publicDirectory.length > 0 && (
            <section
              data-testid="hosted-directory-panel"
              className="rounded-3xl bg-[#11161d] border border-white/[0.08] p-5 sm:p-6 space-y-3"
            >
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-bold text-white">Live Hosted Stations Directory</h3>
                  <p className="text-xs text-slate-400">
                    Real creator stations hosted on this server with active Listener Links.
                  </p>
                </div>
                <span className="text-xs font-mono text-slate-400">
                  {publicDirectory.length} hosted
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {publicDirectory.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-2xl bg-[#0b0f14] border border-white/[0.07] p-3.5 flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {item.logoUrl ? (
                        <img
                          src={resolveMediaUrl(item.logoUrl)}
                          alt=""
                          className="h-9 w-9 rounded-xl object-cover border border-white/10 shrink-0"
                        />
                      ) : (
                        <div className="h-9 w-9 rounded-xl bg-[#18202a] border border-white/10 flex items-center justify-center text-[#FF6B1A] shrink-0">
                          <Radio className="h-4 w-4" aria-hidden="true" />
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span
                            className={`h-2 w-2 rounded-full shrink-0 ${
                              item.isLiveDjActive
                                ? 'bg-red-400 animate-pulse'
                                : item.autoDjEnabled && item.trackCount > 0
                                  ? 'bg-emerald-400'
                                  : 'bg-slate-500'
                            }`}
                          />
                          <span className="text-sm font-bold text-white truncate">
                            {item.name}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 truncate mt-0.5">
                          {item.genre} · Host: {item.ownerLabel} · Mount{' '}
                          <span className="font-mono text-cyan-300">{item.icecastMount}</span>
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => onOpenListenerPlayer(item.slug)}
                      className="min-h-[36px] px-3 rounded-xl bg-[#0e292b] hover:bg-[#13383b] border border-teal-400/35 text-teal-300 text-xs font-bold inline-flex items-center gap-1.5 shrink-0"
                    >
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Listen</span>
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          <ExternalRadioPlayer />
        </div>
      )}

      {/* =================================================================== */}
      {/* PAGE 2: MEDIA (Server Storage so AutoDJ plays 24/7 Offline)        */}
      {/* =================================================================== */}
      {activePage === 'media' && activeStation && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-2xl font-bold text-white">Station Media · Unlimited AutoDJ</h2>
              <p className="text-xs text-slate-400">
                Upload unlimited MP3, WAV, M4A, AAC, FLAC, or OGG songs. All uploaded audio is permanently stored in the database and keeps AutoDJ playing 24/7 even when you are offline.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-3 py-1.5 rounded-xl bg-emerald-500/15 border border-emerald-400/30 text-emerald-300 text-xs font-bold">
                {activeStation.tracks.length} songs saved · Unlimited
              </span>
              {activeStation.tracks.length > 0 && (
                <button
                  type="button"
                  onClick={async () => {
                    const updated = await clearHostedTracks(activeStation.id);
                    syncSingleStation(updated);
                    setNotice('Removed all uploaded AutoDJ songs from this station.');
                  }}
                  className="min-h-[40px] px-3.5 rounded-xl bg-red-500/15 hover:bg-red-500/25 border border-red-400/30 text-red-300 text-xs font-bold inline-flex items-center gap-1.5"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Clear All Media</span>
                </button>
              )}
            </div>
          </div>

          <section className="rounded-2xl bg-[#141920] border border-white/[0.08] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1.5 flex-1">
              <label htmlFor="upload-pl-target" className="block text-xs font-semibold text-slate-300">
                Assign uploads to AutoDJ Playlist
              </label>
              <select
                id="upload-pl-target"
                value={uploadPlaylistId || activeStation.playlists[0]?.id || ''}
                onChange={(e) => setUploadPlaylistId(e.target.value)}
                className="w-full sm:max-w-xs min-h-[42px] rounded-xl bg-[#0b0f14] border border-white/10 px-3 text-xs text-white"
              >
                {activeStation.playlists.map((pl) => (
                  <option key={pl.id} value={pl.id}>
                    {pl.name} {pl.isDefault ? '(Default)' : ''}
                  </option>
                ))}
              </select>
            </div>

            <label className="min-h-[46px] px-5 rounded-xl bg-[#FF6B1A] hover:bg-[#ff7d38] text-white text-xs font-bold inline-flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap shrink-0 shadow-[0_6px_20px_rgba(255,107,26,0.3)]">
              <Upload className="h-4 w-4" aria-hidden="true" />
              <span>{uploading ? 'Uploading to Database...' : 'Upload Unlimited Songs for AutoDJ'}</span>
              <input
                type="file"
                data-testid="upload-hosted-media-input"
                accept="audio/*"
                multiple
                className="sr-only"
                onChange={(e) => {
                  handleUploadMediaFiles(e.target.files);
                  e.target.value = '';
                }}
              />
            </label>
          </section>

          <section className="rounded-2xl bg-[#141920] border border-white/[0.08] p-4 space-y-2.5">
            {activeStation.tracks.length === 0 ? (
              <div className="py-10 text-center space-y-2">
                <Music className="h-8 w-8 text-slate-500 mx-auto" aria-hidden="true" />
                <p className="text-sm font-semibold text-white">No AutoDJ songs uploaded yet</p>
                <p className="text-xs text-slate-400">
                  Upload MP3, WAV, M4A, or OGG songs above so listeners hear your music 24/7 even when you go offline.
                </p>
              </div>
            ) : (
              activeStation.tracks.map((tr) => {
                const plName =
                  activeStation.playlists.find((p) => p.id === tr.playlistId)?.name || 'default';
                const isPreviewing = previewTrackId === tr.id;
                return (
                  <div
                    key={tr.id}
                    className="p-3.5 rounded-xl bg-[#0b0f14] border border-white/[0.06] flex flex-wrap items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={() => togglePreviewTrack(tr.id)}
                        aria-label={isPreviewing ? `Pause ${tr.title}` : `Preview ${tr.title}`}
                        className="h-10 w-10 rounded-full bg-[#18202a] border border-white/10 flex items-center justify-center text-[#FF6B1A] shrink-0"
                      >
                        {isPreviewing ? (
                          <Pause className="h-4 w-4 fill-current" />
                        ) : (
                          <Play className="h-4 w-4 fill-current ml-0.5" />
                        )}
                      </button>
                      <div className="min-w-0">
                        <div className="text-sm font-bold text-white truncate">{tr.title}</div>
                        <div className="text-xs text-slate-400 truncate">
                          {tr.artist} · {plName} ·{' '}
                          <span className="font-mono">{formatDuration(tr.durationSec)}</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span className="hidden sm:inline-block px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-[10px] font-bold text-emerald-300">
                        AutoDJ 24/7 Ready
                      </span>
                      <button
                        type="button"
                        onClick={async () => {
                          const updated = await mutateHostedQueue(activeStation.id, 'add', tr.id);
                          syncSingleStation(updated);
                          setNotice(`Queued "${tr.title}" next.`);
                        }}
                        className="min-h-[36px] px-3 rounded-lg bg-[#18202a] border border-white/10 text-xs font-semibold text-cyan-300 hover:border-cyan-400/40"
                      >
                        Queue Next
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete ${tr.title}`}
                        onClick={async () => {
                          const updated = await deleteHostedTrack(activeStation.id, tr.id);
                          syncSingleStation(updated);
                        }}
                        className="h-9 w-9 rounded-lg bg-[#18202a] border border-white/10 flex items-center justify-center text-slate-400 hover:text-red-400"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </section>
        </div>
      )}

      {/* =================================================================== */}
      {/* PAGE 3: PLAYLISTS (Matches Screenshot 173527)                      */}
      {/* =================================================================== */}
      {activePage === 'playlists' && activeStation && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <ListMusic className="h-6 w-6 text-slate-300" aria-hidden="true" />
              <div>
                <h2 className="text-xl font-bold text-white">Playlists</h2>
                <p className="text-xs text-slate-400">Manage station playlists</p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="hosting-shuffle-audio-btn"
                aria-pressed={Boolean(activeStation.shuffleAudio)}
                onClick={async () => {
                  const res = await patchHostedStation(activeStation.id, {
                    shuffleAudio: !activeStation.shuffleAudio,
                  });
                  syncSingleStation(res.station);
                  setNotice(
                    res.station.shuffleAudio
                      ? 'AutoDJ Shuffle Audio enabled for 24/7 rotation.'
                      : 'AutoDJ Shuffle Audio disabled (sequential rotation).'
                  );
                }}
                className={`min-h-[40px] px-3.5 rounded-xl border text-xs font-bold inline-flex items-center gap-1.5 transition-colors ${
                  activeStation.shuffleAudio
                    ? 'border-sky-400/55 bg-sky-500/15 text-sky-200'
                    : 'border-white/10 bg-[#141920] text-slate-300 hover:border-white/25'
                }`}
              >
                <Shuffle className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Shuffle Audio {activeStation.shuffleAudio ? 'ON' : 'OFF'}</span>
              </button>
              <button
                type="button"
                aria-label="Search playlists"
                onClick={() => setPlSearchOpen((v) => !v)}
                className="h-10 w-10 rounded-full bg-[#2a170e] border border-orange-500/30 flex items-center justify-center text-[#FF6B1A]"
              >
                <Search className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="Refresh playlists"
                onClick={refreshAll}
                className="h-10 w-10 rounded-full bg-[#2a170e] border border-orange-500/30 flex items-center justify-center text-[#FF6B1A]"
              >
                <RefreshCw
                  className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
              </button>
              <button
                type="button"
                data-testid="add-playlist-btn"
                onClick={() => setAddPlaylistOpen(true)}
                className="min-h-[42px] px-4 rounded-xl bg-[#FF6B1A] hover:bg-[#ff7d38] text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shadow-[0_6px_18px_rgba(255,107,26,0.3)]"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>Add</span>
              </button>
            </div>
          </div>

          {plSearchOpen && (
            <input
              type="search"
              placeholder="Filter playlists..."
              value={plSearchQuery}
              onChange={(e) => setPlSearchQuery(e.target.value)}
              className="w-full min-h-[42px] rounded-xl bg-[#141920] border border-white/10 px-4 text-sm text-white focus:outline-none focus:border-[#FF6B1A]"
            />
          )}

          {addPlaylistOpen && (
            <form
              onSubmit={handleCreatePlaylistSubmit}
              className="rounded-2xl bg-[#141920] border border-orange-500/30 p-5 space-y-4"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-white">New AutoDJ Playlist</h3>
                <button
                  type="button"
                  onClick={() => setAddPlaylistOpen(false)}
                  className="text-slate-400 hover:text-white"
                  aria-label="Close new playlist form"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <input
                  type="text"
                  required
                  placeholder="Playlist name"
                  value={newPlName}
                  onChange={(e) => setNewPlName(e.target.value)}
                  className="sm:col-span-2 min-h-[42px] rounded-xl bg-[#0b0f14] border border-white/10 px-3 text-sm text-white"
                />
                <input
                  type="number"
                  min={1}
                  max={10}
                  aria-label="Playlist weight"
                  value={newPlWeight}
                  onChange={(e) => setNewPlWeight(Number(e.target.value) || 3)}
                  className="min-h-[42px] rounded-xl bg-[#0b0f14] border border-white/10 px-3 text-sm font-mono text-white"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap gap-4 text-xs text-slate-300">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={newPlShuffle}
                      onChange={(e) => setNewPlShuffle(e.target.checked)}
                      className="h-4 w-4 accent-[#FF6B1A]"
                    />
                    <span>Shuffle rotation</span>
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={newPlDefault}
                      onChange={(e) => setNewPlDefault(e.target.checked)}
                      className="h-4 w-4 accent-[#FF6B1A]"
                    />
                    <span>Set as Default playlist</span>
                  </label>
                </div>
                <button
                  type="submit"
                  className="min-h-[40px] px-5 rounded-xl bg-[#FF6B1A] text-white text-xs font-bold"
                >
                  Create Playlist
                </button>
              </div>
            </form>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {filteredPlaylists.map((pl) => {
              const songCount = countPlaylistSongs(activeStation, pl);
              const menuOpen = openMenuPlId === pl.id;
              return (
                <div
                  key={pl.id}
                  className="relative rounded-2xl bg-[#141920] border border-white/[0.08] p-5 flex items-center justify-between gap-4"
                >
                  <div className="space-y-2 min-w-0">
                    <div className="text-base font-bold text-white truncate">{pl.name}</div>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      {pl.isDefault && (
                        <span className="px-2.5 py-0.5 rounded-full bg-[#381d0f] border border-[#FF6B1A]/35 text-[#FF8A47] font-semibold">
                          Default
                        </span>
                      )}
                      <span className="text-slate-400 font-medium">Weight: {pl.weight}</span>
                    </div>
                    <div
                      className={`text-xs font-semibold ${
                        pl.enabled ? 'text-emerald-400' : 'text-slate-500'
                      }`}
                    >
                      {pl.enabled ? 'AutoDJ plays this' : 'Paused from AutoDJ'}
                    </div>
                    <div className="flex items-center gap-4 text-xs text-slate-400">
                      <span className="inline-flex items-center gap-1">
                        <Shuffle className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{pl.shuffle ? 'Shuffle' : 'In Order'}</span>
                      </span>
                      <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                        <Music className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {songCount} {songCount === 1 ? 'song' : 'songs'}
                        </span>
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={pl.enabled}
                      aria-label={`Toggle AutoDJ for ${pl.name}`}
                      onClick={async () => {
                        const updated = await patchHostedPlaylist(activeStation.id, pl.id, {
                          enabled: !pl.enabled,
                        });
                        syncSingleStation(updated);
                      }}
                      className={`w-12 h-7 rounded-full p-0.5 transition-colors flex items-center ${
                        pl.enabled ? 'bg-emerald-500 justify-end' : 'bg-[#262f3b] justify-start'
                      }`}
                    >
                      <span className="h-6 w-6 rounded-full bg-white shadow" />
                    </button>

                    <button
                      type="button"
                      aria-label={`Options for ${pl.name}`}
                      onClick={() => setOpenMenuPlId(menuOpen ? null : pl.id)}
                      className="h-9 w-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-white"
                    >
                      <MoreVertical className="h-4 w-4" />
                    </button>
                  </div>

                  {menuOpen && (
                    <div className="absolute right-4 top-14 z-20 w-48 rounded-xl bg-[#0e1318] border border-white/15 p-1.5 shadow-xl text-xs space-y-1">
                      <button
                        type="button"
                        onClick={async () => {
                          setOpenMenuPlId(null);
                          setUploadPlaylistId(pl.id);
                          onChangePage('media');
                        }}
                        className="w-full text-left px-3 py-2 rounded-lg text-white hover:bg-white/10"
                      >
                        Upload Songs to Playlist
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          setOpenMenuPlId(null);
                          const updated = await patchHostedPlaylist(activeStation.id, pl.id, {
                            isDefault: true,
                          });
                          syncSingleStation(updated);
                        }}
                        className="w-full text-left px-3 py-2 rounded-lg text-white hover:bg-white/10"
                      >
                        Set as Default
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          setOpenMenuPlId(null);
                          const updated = await patchHostedPlaylist(activeStation.id, pl.id, {
                            shuffle: !pl.shuffle,
                          });
                          syncSingleStation(updated);
                        }}
                        className="w-full text-left px-3 py-2 rounded-lg text-white hover:bg-white/10"
                      >
                        Toggle Shuffle ({pl.shuffle ? 'On' : 'Off'})
                      </button>
                      {activeStation.playlists.length > 1 && (
                        <button
                          type="button"
                          onClick={async () => {
                            setOpenMenuPlId(null);
                            const updated = await deleteHostedPlaylist(activeStation.id, pl.id);
                            syncSingleStation(updated);
                          }}
                          className="w-full text-left px-3 py-2 rounded-lg text-red-400 hover:bg-red-500/15"
                        >
                          Delete Playlist
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <LiquidsoapAutomationCard
            variant="hosting"
            testIdPrefix="hosting-playlists-liquidsoap"
            stationName={activeStation.name}
            genre={activeStation.genre}
            shuffleAudio={Boolean(activeStation.shuffleAudio)}
            host={serverHostname}
            port={Number(serverPort) || 8000}
            mountPoint={activeStation.hostingCredentials?.icecastMount}
            username={activeStation.hostingCredentials?.sourceUsername}
            password={activeStation.hostingCredentials?.sourcePassword}
            onToggleShuffleAudio={async () => {
              const res = await patchHostedStation(activeStation.id, {
                shuffleAudio: !activeStation.shuffleAudio,
              });
              syncSingleStation(res.station);
              setNotice(
                res.station.shuffleAudio
                  ? 'AutoDJ Shuffle Audio enabled for 24/7 rotation.'
                  : 'AutoDJ Shuffle Audio disabled (sequential rotation).'
              );
            }}
          />
        </div>
      )}

      {/* =================================================================== */}
      {/* PAGE 4: QUEUE                                                       */}
      {/* =================================================================== */}
      {activePage === 'queue' && activeStation && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-2xl font-bold text-white">Up Next Queue</h2>
              <p className="text-xs text-slate-400">
                Server-side AutoDJ playback queue (runs 24/7 even when host browser closes)
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  const updated = await mutateHostedQueue(activeStation.id, 'skip');
                  syncSingleStation(updated);
                }}
                className="min-h-[40px] px-4 rounded-xl bg-[#FF6B1A] text-white text-xs font-bold inline-flex items-center gap-1.5"
              >
                <SkipForward className="h-4 w-4" aria-hidden="true" />
                <span>Skip Track on Server</span>
              </button>
            </div>
          </div>

          <section className="rounded-2xl bg-[#141920] border border-white/[0.08] p-5 space-y-3">
            <div className="text-xs font-bold uppercase tracking-wider text-orange-400">
              Currently Playing on Station Server
            </div>
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="h-11 w-11 rounded-xl bg-[#2a170e] border border-orange-500/30 flex items-center justify-center text-[#FF6B1A] shrink-0">
                  <Disc3 className="h-5 w-5" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-bold text-white truncate">
                    {nowPlaying?.currentTrack?.title || 'No uploaded tracks playing'}
                  </div>
                  <div className="text-xs text-slate-400 truncate">
                    {nowPlaying?.activePlaylistName || 'default'} ·{' '}
                    {formatDuration(nowPlaying?.elapsedSec || 0)} /{' '}
                    {formatDuration(nowPlaying?.durationSec || 0)}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onChangePage('media')}
                className="min-h-[38px] px-3.5 rounded-xl bg-[#18202a] border border-white/10 text-xs font-semibold text-white"
              >
                Add Songs
              </button>
            </div>
          </section>

          <section className="rounded-2xl bg-[#141920] border border-white/[0.08] p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">Queued Tracks ({activeStation.queueIds.length})</h3>
              {activeStation.queueIds.length > 0 && (
                <button
                  type="button"
                  onClick={async () => {
                    const updated = await mutateHostedQueue(activeStation.id, 'clear');
                    syncSingleStation(updated);
                  }}
                  className="text-xs font-semibold text-red-300 hover:text-red-200"
                >
                  Clear Queue
                </button>
              )}
            </div>

            {activeStation.queueIds.length === 0 ? (
              <p className="text-xs text-slate-400 py-4">
                No manual queue overrides — AutoDJ automatically rotates all enabled playlists in order.
              </p>
            ) : (
              <div className="space-y-2">
                {activeStation.queueIds.map((qid, idx) => {
                  const tr = activeStation.tracks.find((t) => t.id === qid);
                  if (!tr) return null;
                  return (
                    <div
                      key={`${qid}-${idx}`}
                      className="p-3 rounded-xl bg-[#0b0f14] border border-white/[0.06] flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-white truncate">
                          {idx + 1}. {tr.title}
                        </div>
                        <div className="text-xs text-slate-400">{tr.artist}</div>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          const updated = await mutateHostedQueue(activeStation.id, 'remove', qid);
                          syncSingleStation(updated);
                        }}
                        className="text-xs text-slate-400 hover:text-red-400"
                      >
                        Remove
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* =================================================================== */}
      {/* PAGE 5: ANALYTICS (Matches Screenshot 173517)                       */}
      {/* =================================================================== */}
      {activePage === 'analytics' && activeStation && (
        <div className="space-y-5">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-2xl font-bold text-white">Analytics</h2>
              <p className="text-xs text-slate-400">Who is listening, right now</p>
            </div>
            <button
              type="button"
              aria-label="Refresh listener analytics"
              onClick={refreshAll}
              className="h-10 w-10 rounded-full bg-[#19202a] border border-white/10 flex items-center justify-center text-[#FF6B1A]"
            >
              <RefreshCw
                className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
            </button>
          </div>

          {/* 2x2 on Mobile, 4-col on Desktop KPI Grid */}
          <section className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
            {[
              {
                label: 'Total sessions',
                value: String(analytics?.totalSessions ?? 0),
                icon: Users,
              },
              {
                label: 'Total listening hours',
                value: String(analytics?.totalListeningHours ?? 0),
                icon: Clock,
              },
              {
                label: 'Avg listening minutes',
                value: String(analytics?.avgListeningMinutes ?? 0),
                icon: Timer,
              },
              {
                label: 'Avg sessions / hour',
                value: String(analytics?.avgSessionsPerHour ?? 0),
                icon: TrendingUp,
              },
            ].map((kpi) => {
              const Icon = kpi.icon;
              return (
                <div
                  key={kpi.label}
                  className="rounded-2xl bg-[#141922] border border-white/[0.06] p-4 sm:p-5 space-y-3"
                >
                  <div className="flex items-start gap-2 text-xs font-medium text-slate-400">
                    <Icon className="h-4 w-4 text-[#FF6B1A] shrink-0 mt-0.5" aria-hidden="true" />
                    <span className="leading-tight">{kpi.label}</span>
                  </div>
                  <div className="text-2xl sm:text-3xl font-bold text-white tabular-nums">
                    {kpi.value}
                  </div>
                </div>
              );
            })}
          </section>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Device Statistics */}
            <section className="rounded-2xl bg-[#141922] border border-white/[0.06] p-5 space-y-4">
              <h3 className="text-sm font-bold text-white">Device statistics</h3>
              <div className="space-y-3.5">
                {(analytics?.deviceStats || [
                  { label: 'Browser' as const, count: 0 },
                  { label: 'Android' as const, count: 0 },
                ]).map((dev) => {
                  const pct = dev.count > 0 ? Math.max(8, (dev.count / maxDeviceCount) * 100) : 0;
                  return (
                    <div key={dev.label} className="grid grid-cols-12 items-center gap-3 text-xs">
                      <span className="col-span-3 text-slate-300 font-medium">{dev.label}</span>
                      <div className="col-span-8 h-2.5 rounded-full bg-[#1f2632] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[#FF6B1A] transition-all duration-300"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <span className="col-span-1 text-right font-mono tabular-nums text-slate-300">
                        {dev.count}
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Regional Statistics */}
            <section className="rounded-2xl bg-[#141922] border border-white/[0.06] p-5 space-y-4">
              <h3 className="text-sm font-bold text-white">Regional statistics</h3>
              {(!analytics || analytics.regionalStats.length === 0) ? (
                <p className="text-xs text-slate-400">
                  Open the Listener Link to record live regional sessions.
                </p>
              ) : (
                <div className="space-y-3">
                  {analytics.regionalStats.map((reg) => {
                    const pct = Math.max(8, (reg.count / maxRegionCount) * 100);
                    return (
                      <div key={reg.countryCode} className="grid grid-cols-12 items-center gap-3 text-xs">
                        <span className="col-span-2 font-mono font-bold text-slate-200">
                          {reg.countryCode}
                        </span>
                        <div className="col-span-9 h-2.5 rounded-full bg-[#1f2632] overflow-hidden">
                          <div
                            className="h-full rounded-full bg-[#FF6B1A] transition-all duration-300"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <span className="col-span-1 text-right font-mono tabular-nums text-slate-300">
                          {reg.count}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>

          {/* Hourly Statistics (UTC) */}
          <section className="rounded-2xl bg-[#141922] border border-white/[0.06] p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-white">Hourly statistics</h3>
                <p className="text-xs text-slate-400">Sessions by hour of day (UTC)</p>
              </div>
              <span className="text-xs font-mono text-orange-300">
                {analytics?.activeListenersNow ?? 0} listening now
              </span>
            </div>

            <div className="h-28 flex items-end gap-1 pt-2">
              {(analytics?.hourlyStats || []).map((hr) => {
                const hPct = hr.count > 0 ? Math.max(18, (hr.count / maxHourCount) * 100) : 6;
                return (
                  <div
                    key={hr.hourUtc}
                    title={`${hr.label} UTC: ${hr.count} session(s)`}
                    className="flex-1 flex flex-col items-center justify-end h-full gap-1"
                  >
                    <div
                      className={`w-full rounded-t-md transition-all ${
                        hr.count > 0 ? 'bg-[#FF6B1A]' : 'bg-[#1f2632]'
                      }`}
                      style={{ height: `${hPct}%` }}
                    />
                  </div>
                );
              })}
            </div>
            <div className="flex justify-between text-[10px] font-mono text-slate-500">
              <span>00:00 UTC</span>
              <span>06:00 UTC</span>
              <span>12:00 UTC</span>
              <span>18:00 UTC</span>
              <span>23:00 UTC</span>
            </div>
          </section>
        </div>
      )}

      {/* =================================================================== */}
      {/* CREATE YOUR OWN RADIO STATION MODAL                                 */}
      {/* =================================================================== */}
      {createStationOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-station-title"
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <form
            onSubmit={handleCreateStationSubmit}
            className="w-full max-w-md rounded-3xl bg-[#11161d] border border-orange-500/30 p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <div>
                <h2 id="create-station-title" className="text-lg font-bold text-white">
                  Create Your Radio Station
                </h2>
                <p className="text-xs text-slate-400">
                  Hosted for you with 24/7 AutoDJ &amp; instant Listener Link
                </p>
              </div>
              <button
                type="button"
                aria-label="Close create station modal"
                onClick={() => setCreateStationOpen(false)}
                className="h-9 w-9 rounded-full bg-[#18202a] flex items-center justify-center text-slate-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div>
              <label htmlFor="new-st-name" className="block text-xs font-semibold text-slate-300 mb-1.5">
                Station Name
              </label>
              <input
                id="new-st-name"
                type="text"
                required
                minLength={2}
                placeholder="Station name"
                value={newStationName}
                onChange={(e) => setNewStationName(e.target.value)}
                className="w-full min-h-[44px] rounded-xl bg-[#0a0e13] border border-white/10 px-3.5 text-sm text-white focus:outline-none focus:border-[#FF6B1A]"
              />
            </div>

            <div>
              <label htmlFor="new-st-genre" className="block text-xs font-semibold text-slate-300 mb-1.5">
                Genre / Format
              </label>
              <input
                id="new-st-genre"
                type="text"
                placeholder="Music, Talk, News, Sports..."
                value={newStationGenre}
                onChange={(e) => setNewStationGenre(e.target.value)}
                className="w-full min-h-[44px] rounded-xl bg-[#0a0e13] border border-white/10 px-3.5 text-sm text-white focus:outline-none focus:border-[#FF6B1A]"
              />
            </div>

            <div>
              <label htmlFor="new-st-tagline" className="block text-xs font-semibold text-slate-300 mb-1.5">
                Station Tagline
              </label>
              <input
                id="new-st-tagline"
                type="text"
                placeholder="Station tagline"
                value={newStationTagline}
                onChange={(e) => setNewStationTagline(e.target.value)}
                className="w-full min-h-[44px] rounded-xl bg-[#0a0e13] border border-white/10 px-3.5 text-sm text-white focus:outline-none focus:border-[#FF6B1A]"
              />
            </div>

            <div className="flex items-center justify-between gap-3 rounded-xl bg-[#0a0e13] border border-white/10 p-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="h-11 w-11 rounded-xl bg-[#18202a] border border-white/10 overflow-hidden flex items-center justify-center shrink-0">
                  {newStationLogoPreview ? (
                    <img src={newStationLogoPreview} alt="Logo preview" className="h-full w-full object-cover" />
                  ) : (
                    <ImageIcon className="h-5 w-5 text-slate-400" aria-hidden="true" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-white truncate">
                    {newStationLogoFile ? newStationLogoFile.name : 'Station Logo (optional)'}
                  </div>
                  <div className="text-[11px] text-slate-400">PNG, JPG, WEBP or GIF</div>
                </div>
              </div>
              <label className="min-h-[34px] px-3 rounded-lg bg-[#18202a] hover:bg-[#202b38] border border-white/10 text-xs font-semibold text-cyan-300 inline-flex items-center gap-1.5 cursor-pointer shrink-0">
                <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Choose Logo</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  className="sr-only"
                  onChange={(e) => {
                    const file = e.target.files?.[0] || null;
                    if (newStationLogoPreview) URL.revokeObjectURL(newStationLogoPreview);
                    setNewStationLogoFile(file);
                    setNewStationLogoPreview(file ? URL.createObjectURL(file) : null);
                  }}
                />
              </label>
            </div>

            {!currentUser && (
              <div className="rounded-xl bg-amber-500/10 border border-amber-400/30 px-3.5 py-2.5 text-xs text-amber-200 flex items-center justify-between gap-2">
                <span>Sign in with phone &amp; email to save stations under your account.</span>
                <button
                  type="button"
                  onClick={() => {
                    setCreateStationOpen(false);
                    onOpenAuthModal('signup');
                  }}
                  className="text-cyan-300 hover:text-white font-bold shrink-0 underline"
                >
                  Sign Up
                </button>
              </div>
            )}

            <button
              type="submit"
              data-testid="create-station-submit-btn"
              disabled={creatingStation}
              className="w-full min-h-[48px] rounded-xl bg-[#FF6B1A] hover:bg-[#ff7d38] disabled:opacity-60 text-white font-bold text-sm"
            >
              {creatingStation ? 'Provisioning Station...' : 'Launch My Radio Station'}
            </button>
          </form>
        </div>
      )}

      {/* =================================================================== */}
      {/* HOSTING 5-TAB BOTTOM NAV BAR (Matches Screenshots)                  */}
      {/* =================================================================== */}
      <nav
        aria-label="Radio hosting navigation"
        className="fixed bottom-0 left-0 right-0 z-40 h-16 bg-[#090c10]/95 backdrop-blur-md border-t border-white/[0.08]"
      >
        <div className="max-w-3xl mx-auto h-full grid grid-cols-5 items-center px-2">
          {[
            { id: 'home' as const, label: 'Home', icon: Home },
            { id: 'media' as const, label: 'Media', icon: Music },
            { id: 'playlists' as const, label: 'Playlists', icon: ListMusic },
            { id: 'queue' as const, label: 'Queue', icon: ListOrdered },
            { id: 'analytics' as const, label: 'Analytics', icon: BarChart3 },
          ].map((item) => {
            const Icon = item.icon;
            const active = activePage === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onChangePage(item.id)}
                aria-current={active ? 'page' : undefined}
                className="flex flex-col items-center justify-center gap-1 min-h-[48px] px-1"
              >
                <div
                  className={`px-3.5 py-1 rounded-full transition-colors ${
                    active
                      ? 'bg-[#3b1c0d] text-[#FF7A2F]'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                </div>
                <span
                  className={`text-[10px] font-semibold tracking-tight whitespace-nowrap ${
                    active ? 'text-[#FF7A2F]' : 'text-slate-400'
                  }`}
                >
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
};
