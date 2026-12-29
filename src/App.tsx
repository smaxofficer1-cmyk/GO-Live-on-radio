import { useCallback, useEffect, useRef, useState } from 'react';
import { ListMusic, Radio, Settings, Sliders, Video } from 'lucide-react';
import { INITIAL_STATIONS } from './data/seedData';
import type {
  AppWorkspaceMode,
  BroadcastSessionInfo,
  HostedStation,
  HostingPage,
  MainTab,
  MixerState,
  StationProfile,
  TrackItem,
  UserAccount,
  VideoStreamSessionInfo,
} from './types/studio';
import { studioAudio, type LiveStudioMeters } from './utils/audioEngine';
import { broadcastClient } from './utils/broadcastClient';
import { videoStreamClient } from './utils/videoStreamClient';
import { normalizeVideoStreamConfig } from './utils/videoStreamLogic';
import {
  fetchCurrentUser,
  logoutUser,
  rememberCreatorProfile,
} from './utils/authClient';
import {
  clearAllTrackAudioBlobs,
  deleteTrackAudioBlob,
  loadTrackAudioUrlMap,
  normalizeAudioFileBlob,
  saveTrackAudioBlob,
} from './utils/audioStorage';
import {
  createHostedStation,
  fetchHostedStationsWithMeta,
  hydrateHostedStationsToServer,
  patchHostedStation,
  uploadHostedTrack,
} from './utils/hostingClient';
import {
  loadUserStudioWorkspace,
  saveUserStudioWorkspace,
} from './utils/studioPersistenceClient';
import {
  advanceAutoDjJingleTracker,
  getLoadedJingles,
  inferAudioMimeType,
  pickNextTrackIndex,
} from './utils/studioLogic';
import { updateAndroidLockScreenMediaSession } from './utils/androidPermissions';
import { BroadcastTab } from './components/BroadcastTab';
import { MixerTab } from './components/MixerTab';
import { TracksTab, type TracksSubTab } from './components/TracksTab';
import { VideoStreamTab } from './components/VideoStreamTab';
import { SettingsTab, type SettingsSubTab } from './components/SettingsTab';
import { RadioHostingHub } from './components/RadioHostingHub';
import { ListenerPlayerView } from './components/ListenerPlayerView';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import { MicAccessGateModal } from './components/MicAccessGateModal';
import { AuthModal } from './components/AuthModal';

const STORAGE_KEY = 'golive_radio_studio_v3';

let cachedInitialStations: StationProfile[] | null = null;

function loadInitialStations(): StationProfile[] {
  if (cachedInitialStations) return cachedInitialStations;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0 && parsed[0].mixer) {
        cachedInitialStations = parsed as StationProfile[];
        return cachedInitialStations;
      }
    }
  } catch {
    // Fallback cleanly to starter profile
  }
  cachedInitialStations = INITIAL_STATIONS;
  return cachedInitialStations;
}

export default function App() {
  const [stations, setStations] = useState<StationProfile[]>(loadInitialStations);
  const [activeStationId, setActiveStationId] = useState<string>(
    () => loadInitialStations()[0].id
  );
  const [workspaceMode, setWorkspaceMode] = useState<AppWorkspaceMode>(() => {
    if (typeof window === 'undefined') return 'live';
    const modeParam = new URLSearchParams(window.location.search).get('mode');
    return modeParam === 'station' ? 'station' : 'live';
  });
  const [hostingPage, setHostingPage] = useState<HostingPage>('home');
  const [listenSlug, setListenSlug] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const qp = new URLSearchParams(window.location.search).get('listen');
    if (qp) return qp;
    const match = window.location.pathname.match(/^\/listen\/([^/]+)/);
    return match ? decodeURIComponent(match[1]) : null;
  });
  const [hostedStations, setHostedStations] = useState<HostedStation[]>([]);
  const [selectedHostedId, setSelectedHostedId] = useState<string>('');
  const [currentUser, setCurrentUser] = useState<UserAccount | null>(null);
  const [authChecked, setAuthChecked] = useState<boolean>(false);
  const [cloudSynced, setCloudSynced] = useState<boolean>(false);
  const [lastDataSavedAt, setLastDataSavedAt] = useState<string | null>(null);
  const [stationsCreatedCount, setStationsCreatedCount] = useState<number>(0);
  const [guestCreatedStationIds, setGuestCreatedStationIds] = useState<string[]>([]);
  const [authModalMode, setAuthModalMode] = useState<'login' | 'signup' | null>(null);
  const isAutostart =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('autostart') === '1';

  const [activeTab, setActiveTab] = useState<MainTab>(() => {
    if (typeof window === 'undefined') return 'broadcast';
    const tabParam = new URLSearchParams(window.location.search).get('tab');
    if (
      tabParam === 'broadcast' ||
      tabParam === 'mixer' ||
      tabParam === 'tracks' ||
      tabParam === 'video' ||
      tabParam === 'settings'
    ) {
      return tabParam;
    }
    return 'broadcast';
  });
  const [settingsSubTab, setSettingsSubTab] = useState<SettingsSubTab | undefined>(() => {
    if (typeof window === 'undefined') return undefined;
    const sub = new URLSearchParams(window.location.search).get('sub');
    if (
      sub === 'broadcast' ||
      sub === 'diagnostics' ||
      sub === 'android' ||
      sub === 'relays' ||
      sub === 'monetization' ||
      sub === 'analytics'
    ) {
      return sub;
    }
    return undefined;
  });
  const [tracksSubTab, setTracksSubTab] = useState<TracksSubTab>('music');
  const [broadcastSeconds, setBroadcastSeconds] = useState(0);
  const [failoverNotice, setFailoverNotice] = useState<string | null>(null);

  // Global audio deck playback state (persists across Broadcast / Mixer / Tracks / Settings)
  const [deckPlaying, setDeckPlaying] = useState(false);
  const [deckElapsedSec, setDeckElapsedSec] = useState(0);
  const [loopTrack, setLoopTrack] = useState(false);
  const [broadcastSession, setBroadcastSession] = useState<BroadcastSessionInfo>(() =>
    broadcastClient.getSession()
  );
  const [videoSession, setVideoSession] = useState<VideoStreamSessionInfo>(() =>
    videoStreamClient.getSession()
  );
  const [liveMeters, setLiveMeters] = useState<LiveStudioMeters>(() =>
    studioAudio.sampleMetersAndDucking(loadInitialStations()[0].mixer, false)
  );
  const [micGateResolved, setMicGateResolved] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    const params = new URLSearchParams(window.location.search);
    return (
      params.get('autostart') === '1' ||
      Boolean(params.get('listen')) ||
      /^\/listen\//.test(window.location.pathname)
    );
  });
  const [micGateState, setMicGateState] = useState<{
    requesting: boolean;
    errorMessage?: string | null;
    steps?: string[];
    inIframe?: boolean;
    isStandalonePwa?: boolean;
  }>({ requesting: false });

  const activeStation =
    stations.find((st) => st.id === activeStationId) || stations[0];
  const currentTrack =
    activeStation.tracks[
      activeStation.currentTrackIndex % Math.max(1, activeStation.tracks.length)
    ] || null;

  const activeStationRef = useRef(activeStation);
  activeStationRef.current = activeStation;
  const stationsRef = useRef(stations);
  stationsRef.current = stations;
  const activeStationIdRef = useRef(activeStationId);
  activeStationIdRef.current = activeStationId;
  const workspaceModeRef = useRef(workspaceMode);
  workspaceModeRef.current = workspaceMode;
  const hostedStationsRef = useRef(hostedStations);
  hostedStationsRef.current = hostedStations;
  const selectedHostedIdRef = useRef(selectedHostedId);
  selectedHostedIdRef.current = selectedHostedId;
  const hydratedStudioUserRef = useRef<string | null>(null);
  const deckPlayingRef = useRef(deckPlaying);
  deckPlayingRef.current = deckPlaying;
  const loopTrackRef = useRef(loopTrack);
  loopTrackRef.current = loopTrack;
  const autoDjSongsSinceJingleRef = useRef(0);
  const autoDjJingleCursorRef = useRef(0);
  const autoJingleBreakActiveRef = useRef(false);
  const autoJingleSafetyTimerRef = useRef<number | null>(null);
  const [autoDjSongsCompleted, setAutoDjSongsCompleted] = useState(0);
  const [autoPlayingJingleLabel, setAutoPlayingJingleLabel] = useState<string | null>(null);

  const requestMicrophoneAccess = useCallback(async (showFailureDetails: boolean) => {
    const st = activeStationRef.current;
    setMicGateState((prev) => ({ ...prev, requesting: true }));
    const res = await studioAudio.connectSoundCardMic(
      st.mixer.soundCardInputId || undefined,
      Boolean(st.mixer.noiseFilter || (st.mixer.denoiseEnabled ?? true))
    );
    if (res.connected) {
      setMicGateState({ requesting: false, errorMessage: null });
      setMicGateResolved(true);
      setStations((prev) =>
        prev.map((item) =>
          item.id === st.id
            ? { ...item, mixer: { ...item.mixer, micActive: true, micMuted: false } }
            : item
        )
      );
      setLiveMeters(studioAudio.sampleMetersAndDucking(st.mixer, deckPlayingRef.current));
      return;
    }

    if (showFailureDetails) {
      setMicGateState({
        requesting: false,
        errorMessage: res.error || 'Unable to access microphone.',
        steps: res.steps,
        inIframe: res.inIframe,
        isStandalonePwa: res.isStandalonePwa,
      });
    } else {
      setMicGateState({
        requesting: false,
        errorMessage: null,
        inIframe: res.inIframe,
        isStandalonePwa: res.isStandalonePwa,
      });
    }
  }, []);

  const requiresPreAuthGate = !isAutostart && !listenSlug && authChecked && !currentUser;

  // Always request microphone access before opening the studio (once authenticated)
  useEffect(() => {
    if (micGateResolved || requiresPreAuthGate || (!isAutostart && !authChecked)) return;
    requestMicrophoneAccess(false);
  }, [authChecked, isAutostart, micGateResolved, requestMicrophoneAccess, requiresPreAuthGate]);

  // Ensure Web Audio Context unlocks on the very first user tap in Firefox/Safari/Android
  useEffect(() => {
    const unlock = () => {
      studioAudio.unlockAudioContext();
    };
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  // Hydrate persisted uploaded track & jingle blobs from IndexedDB on startup
  useEffect(() => {
    let cancelled = false;
    const initBlobs = async () => {
      const urlMap = await loadTrackAudioUrlMap();
      if (cancelled || Object.keys(urlMap).length === 0) return;
      setStations((prev) =>
        prev.map((st) => ({
          ...st,
          tracks: st.tracks.map((tr) =>
            urlMap[tr.id] ? { ...tr, audioUrl: urlMap[tr.id] } : tr
          ),
          jingles: st.jingles?.map((jg) =>
            urlMap[jg.id] ? { ...jg, audioUrl: urlMap[jg.id] } : jg
          ),
        }))
      );
    };
    initBlobs();
    return () => {
      cancelled = true;
    };
  }, []);

  const hydrateUserStudioWorkspace = useCallback(async (userId: string) => {
    if (!userId || hydratedStudioUserRef.current === userId) return;
    try {
      const [workspace, urlMap] = await Promise.all([
        loadUserStudioWorkspace(userId),
        loadTrackAudioUrlMap(),
      ]);
      if (workspace && workspace.stations.length > 0) {
        const mergedStations = workspace.stations.map((st) => ({
          ...st,
          tracks: st.tracks.map((tr) =>
            urlMap[tr.id] ? { ...tr, audioUrl: urlMap[tr.id] } : tr
          ),
          jingles: st.jingles?.map((jg) =>
            urlMap[jg.id] ? { ...jg, audioUrl: urlMap[jg.id] } : jg
          ),
        }));
        setStations(mergedStations);
        const resolvedId = mergedStations.some((s) => s.id === workspace.activeStationId)
          ? workspace.activeStationId
          : mergedStations[0].id;
        setActiveStationId(resolvedId);
        setLastDataSavedAt(workspace.updatedAt);
        hydratedStudioUserRef.current = userId;
      } else {
        hydratedStudioUserRef.current = userId;
        const initialSave = await saveUserStudioWorkspace(userId, {
          activeStationId: activeStationIdRef.current,
          workspaceMode: workspaceModeRef.current,
          stations: stationsRef.current,
        });
        setLastDataSavedAt(initialSave.updatedAt);
        if (initialSave.savedToCloud) {
          setCloudSynced(true);
        }
      }
    } catch {
      hydratedStudioUserRef.current = userId;
    }
  }, []);

  const refreshAccountAndStations = useCallback(async () => {
    let resolvedUserId: string | null = null;
    try {
      const { user, stationsCreatedCount: count, cloudSynced: isCloud } = await fetchCurrentUser();
      setCurrentUser(user);
      setStationsCreatedCount(count);
      setCloudSynced(isCloud);
      if (user?.id) {
        resolvedUserId = user.id;
      }
    } catch {
      // Ignore initial auth check failures
    } finally {
      setAuthChecked(true);
    }

    try {
      const meta = await fetchHostedStationsWithMeta();
      const list = meta.stations.map((b) => b.station);
      setHostedStations(list);
      setStationsCreatedCount(meta.stationsCreatedCount);
      if (meta.user) {
        setCurrentUser((prev) => prev || meta.user);
        if (!resolvedUserId) {
          resolvedUserId = meta.user.id;
        }
      }
      if (list.length > 0) {
        setSelectedHostedId((prev) =>
          list.some((s) => s.id === prev) ? prev : list[0].id
        );
      } else {
        setSelectedHostedId('');
      }
    } catch {
      // Ignore initial station fetch failure
    }

    if (resolvedUserId) {
      void hydrateUserStudioWorkspace(resolvedUserId);
    }
  }, [hydrateUserStudioWorkspace]);

  // Load persisted hosted radio stations & user session on boot
  useEffect(() => {
    refreshAccountAndStations();
  }, [refreshAccountAndStations]);

  // Persist station configurations (strip ephemeral blob: URLs & live stream keys; real blobs live in IndexedDB)
  useEffect(() => {
    try {
      const serializable = stations.map((st) => {
        const videoNorm = st.videoStream
          ? normalizeVideoStreamConfig(st.videoStream, st.coverImage)
          : undefined;
        const safeVideoStream = videoNorm
          ? {
              ...videoNorm,
              bannerImageUrl:
                videoNorm.bannerImageUrl?.startsWith('blob:') ? '' : videoNorm.bannerImageUrl || '',
              platforms: {
                facebook: { ...videoNorm.platforms.facebook, streamKey: '' },
                youtube: { ...videoNorm.platforms.youtube, streamKey: '' },
                x: { ...videoNorm.platforms.x, streamKey: '' },
                tiktok: { ...videoNorm.platforms.tiktok, streamKey: '' },
                instagram: { ...videoNorm.platforms.instagram, streamKey: '' },
                custom: { ...videoNorm.platforms.custom, streamKey: '' },
              },
            }
          : undefined;
        return {
          ...st,
          videoStream: safeVideoStream,
          tracks: st.tracks.map((tr) =>
            tr.audioUrl?.startsWith('blob:') ? { ...tr, audioUrl: undefined } : tr
          ),
          jingles: st.jingles?.map((jg) =>
            jg.audioUrl?.startsWith('blob:') ? { ...jg, audioUrl: undefined } : jg
          ),
          episodes: st.episodes.map((ep) =>
            ep.audioUrl?.startsWith('blob:') ? { ...ep, audioUrl: undefined } : ep
          ),
        };
      });
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(serializable));
    } catch {
      // Ignore storage quota errors
    }
  }, [stations]);

  // Auto-save active user's studio data across IndexedDB vault, server database, and Firestore cloud
  useEffect(() => {
    const uid = currentUser?.id;
    if (!uid || hydratedStudioUserRef.current !== uid) return;
    const timer = window.setTimeout(() => {
      void saveUserStudioWorkspace(uid, {
        activeStationId,
        workspaceMode,
        stations,
      }).then((res) => {
        setLastDataSavedAt(res.updatedAt);
        if (res.savedToCloud) {
          setCloudSynced(true);
        }
      });
    }, 800);
    return () => window.clearTimeout(timer);
  }, [activeStationId, currentUser?.id, stations, workspaceMode]);

  const handleSaveAllAppData = useCallback(async () => {
    if (!currentUser?.id) {
      setAuthModalMode('signup');
      return { savedToServer: false, savedToVault: false, savedToCloud: false };
    }
    rememberCreatorProfile(currentUser);
    if (hostedStations.length > 0) {
      await hydrateHostedStationsToServer(hostedStations).catch(() => {});
    }
    const res = await saveUserStudioWorkspace(currentUser.id, {
      activeStationId,
      workspaceMode,
      stations,
    });
    setLastDataSavedAt(res.updatedAt);
    if (res.savedToCloud) {
      setCloudSynced(true);
    }
    return res;
  }, [activeStationId, cloudSynced, currentUser, hostedStations, stations, workspaceMode]);

  // Apply live mixer DSP settings & bidirectional auto-ducking whenever mixer or playback state changes
  useEffect(() => {
    studioAudio.applyMixer(activeStation.mixer, deckPlaying);
    setLiveMeters(studioAudio.sampleMetersAndDucking(activeStation.mixer, deckPlaying));
  }, [activeStation.mixer, deckPlaying]);

  // Subscribe to Video Stream status
  useEffect(() => {
    const unsubVideo = videoStreamClient.subscribe(setVideoSession);
    return () => {
      unsubVideo();
    };
  }, []);

  useEffect(() => {
    videoStreamClient.syncContext(activeStation, {
      trackTitle: currentTrack?.title,
      trackArtist: currentTrack?.artist,
      deckPlaying,
      meters: liveMeters,
    });
  }, [activeStation, currentTrack?.title, currentTrack?.artist, deckPlaying, liveMeters]);

  // Continuous live LED meter & voice-activity ducking sampling loop
  useEffect(() => {
    const id = window.setInterval(() => {
      setLiveMeters(
        studioAudio.sampleMetersAndDucking(
          activeStationRef.current.mixer,
          deckPlayingRef.current
        )
      );
    }, 75);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    studioAudio.setLoop(loopTrack);
  }, [loopTrack]);

  // Broadcast live timer
  useEffect(() => {
    if (!activeStation.isLiveOnAir) {
      setBroadcastSeconds(0);
      return;
    }
    const id = window.setInterval(() => {
      setBroadcastSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [activeStation.isLiveOnAir]);

  const updateActiveStation = useCallback(
    (updater: (prev: StationProfile) => StationProfile) => {
      let updatedStation: StationProfile | null = null;
      setStations((prevStations) =>
        prevStations.map((st) => {
          if (st.id === activeStationRef.current.id) {
            updatedStation = updater(st);
            return updatedStation;
          }
          return st;
        })
      );
      const targetHostedId =
        selectedHostedIdRef.current || hostedStationsRef.current[0]?.id;
      if (targetHostedId && updatedStation) {
        const nextSnapshot: StationProfile = updatedStation;
        const matchedHosted = hostedStationsRef.current.find(
          (hs) => hs.id === targetHostedId
        );
        if (
          matchedHosted &&
          (Boolean(matchedHosted.shuffleAudio) !== Boolean(nextSnapshot.shuffleAudio) ||
            Boolean(matchedHosted.autoJinglesAfterThreeSongs) !==
              Boolean(nextSnapshot.autoJinglesAfterThreeSongs))
        ) {
          patchHostedStation(targetHostedId, {
            shuffleAudio: Boolean(nextSnapshot.shuffleAudio),
            autoJinglesAfterThreeSongs: Boolean(nextSnapshot.autoJinglesAfterThreeSongs),
          })
            .then(({ station }) => {
              setHostedStations((prev) =>
                prev.map((hs) => (hs.id === station.id ? station : hs))
              );
            })
            .catch(() => {});
        }
      }
    },
    []
  );

  const playTrackByIndex = useCallback(
    async (targetIndex: number, nextUpNextIds?: string[]) => {
      const st = activeStationRef.current;
      if (st.tracks.length === 0) return;
      const safeIndex =
        ((targetIndex % st.tracks.length) + st.tracks.length) % st.tracks.length;
      const trackToPlay = st.tracks[safeIndex];
      if (!trackToPlay) return;

      setStations((prevStations) =>
        prevStations.map((item) =>
          item.id === st.id
            ? {
                ...item,
                currentTrackIndex: safeIndex,
                upNextIds: nextUpNextIds !== undefined ? nextUpNextIds : item.upNextIds,
              }
            : item
        )
      );
      setDeckElapsedSec(0);
      setDeckPlaying(true);

      await studioAudio.playTrack(trackToPlay, st.mixer, {
        startOffsetSec: 0,
        loop: loopTrackRef.current,
      });
    },
    []
  );

  const advanceToNextTrack = useCallback(() => {
    const st = activeStationRef.current;
    if (st.tracks.length === 0) return;
    const { nextIndex, remainingUpNextIds } = pickNextTrackIndex(st);
    const nextTrack = st.tracks[nextIndex];
    setStations((prevStations) =>
      prevStations.map((item) =>
        item.id === st.id
          ? {
              ...item,
              currentTrackIndex: nextIndex,
              upNextIds: remainingUpNextIds,
            }
          : item
      )
    );
    setDeckElapsedSec(0);

    if (deckPlayingRef.current && nextTrack) {
      studioAudio.playTrack(nextTrack, st.mixer, {
        startOffsetSec: 0,
        loop: loopTrackRef.current,
      });
    }
  }, []);

  const handleTrackCompleted = useCallback(() => {
    const st = activeStationRef.current;
    if (st.tracks.length === 0) return;
    if (autoJingleBreakActiveRef.current) return;

    const loadedJingles = getLoadedJingles(st.jingles);
    const step = advanceAutoDjJingleTracker({
      songsCompletedSinceJingle: autoDjSongsSinceJingleRef.current,
      nextJingleCursor: autoDjJingleCursorRef.current,
      enabled: Boolean(st.autoJinglesAfterThreeSongs),
      intervalSongs: 3,
      loadedJingles,
    });

    autoDjSongsSinceJingleRef.current = step.nextSongsCompleted;
    autoDjJingleCursorRef.current = step.nextJingleCursor;
    setAutoDjSongsCompleted(step.nextSongsCompleted);

    const jingle = step.jingleToPlay;
    if (!jingle || !deckPlayingRef.current) {
      advanceToNextTrack();
      return;
    }

    autoJingleBreakActiveRef.current = true;
    setAutoPlayingJingleLabel(jingle.label);
    studioAudio.pause();

    let finished = false;
    const finishJingleAndResumeNextSong = () => {
      if (finished) return;
      finished = true;
      if (autoJingleSafetyTimerRef.current) {
        window.clearTimeout(autoJingleSafetyTimerRef.current);
        autoJingleSafetyTimerRef.current = null;
      }
      autoJingleBreakActiveRef.current = false;
      setAutoPlayingJingleLabel(null);
      if (deckPlayingRef.current) {
        advanceToNextTrack();
      }
    };

    const allJingles = st.jingles || [];
    const padIndex = Math.max(
      0,
      allJingles.findIndex((pad) => pad.id === jingle.id)
    );
    const fallbackMs = Math.max(4000, ((jingle.durationSec || 12) + 2) * 1000);
    autoJingleSafetyTimerRef.current = window.setTimeout(
      finishJingleAndResumeNextSong,
      fallbackMs
    );

    studioAudio
      .playJinglePad(
        padIndex,
        st.mixer.jingleLevel,
        jingle.audioUrl,
        finishJingleAndResumeNextSong
      )
      .then((started) => {
        if (!started) {
          finishJingleAndResumeNextSong();
        }
      })
      .catch(() => {
        finishJingleAndResumeNextSong();
      });
  }, [advanceToNextTrack]);

  const handleSkipNextTrack = useCallback(() => {
    if (autoJingleBreakActiveRef.current) {
      if (autoJingleSafetyTimerRef.current) {
        window.clearTimeout(autoJingleSafetyTimerRef.current);
        autoJingleSafetyTimerRef.current = null;
      }
      studioAudio.stopJingle();
      autoJingleBreakActiveRef.current = false;
      setAutoPlayingJingleLabel(null);
    }
    advanceToNextTrack();
  }, [advanceToNextTrack]);

  // Register track end & error handlers so uploaded files and AutoDJ advance smoothly
  useEffect(() => {
    studioAudio.setCallbacks(
      () => {
        if (loopTrackRef.current) {
          setDeckElapsedSec(0);
          return;
        }
        handleTrackCompleted();
      },
      (msg) => {
        setFailoverNotice(msg);
      }
    );
  }, [handleTrackCompleted]);

  // Sync elapsed progress & advance synth tracks at their broadcast duration
  useEffect(() => {
    if (!deckPlaying || !currentTrack) return;
    const id = window.setInterval(() => {
      if (autoJingleBreakActiveRef.current) return;
      const nativeTime = studioAudio.getNativeCurrentTime();
      if (nativeTime !== null) {
        setDeckElapsedSec(Math.floor(nativeTime));
        return;
      }
      setDeckElapsedSec((prev) => {
        if (prev + 1 >= currentTrack.durationSec) {
          if (loopTrackRef.current) {
            studioAudio.seek(0);
            return 0;
          }
          handleTrackCompleted();
          return 0;
        }
        return prev + 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [deckPlaying, currentTrack, handleTrackCompleted]);

  const handleToggleDeckPlay = useCallback(async () => {
    if (deckPlaying) {
      if (autoJingleBreakActiveRef.current) {
        if (autoJingleSafetyTimerRef.current) {
          window.clearTimeout(autoJingleSafetyTimerRef.current);
          autoJingleSafetyTimerRef.current = null;
        }
        studioAudio.stopJingle();
        autoJingleBreakActiveRef.current = false;
        setAutoPlayingJingleLabel(null);
      }
      studioAudio.pause();
      setDeckPlaying(false);
      return;
    }
    if (!currentTrack) return;
    setDeckPlaying(true);
    await studioAudio.playTrack(currentTrack, activeStation.mixer, {
      startOffsetSec: deckElapsedSec,
      loop: loopTrack,
    });
  }, [deckPlaying, currentTrack, activeStation.mixer, deckElapsedSec, loopTrack]);

  const handleSetDeckPlaying = useCallback(
    async (shouldPlay: boolean, mixerOverride?: MixerState) => {
      if (!shouldPlay) {
        studioAudio.pause();
        setDeckPlaying(false);
        return;
      }
      if (!currentTrack) return;
      const targetMixer = mixerOverride || activeStationRef.current.mixer;
      if (deckPlayingRef.current && studioAudio.isAudioElementPlaying()) {
        studioAudio.applyMixer(targetMixer, true);
        return;
      }
      setDeckPlaying(true);
      await studioAudio.playTrack(currentTrack, targetMixer, {
        startOffsetSec: deckElapsedSec,
        loop: loopTrackRef.current,
      });
    },
    [currentTrack, deckElapsedSec]
  );

  const handleSeekDeck = useCallback((seconds: number) => {
    setDeckElapsedSec(seconds);
    studioAudio.seek(seconds);
  }, []);

  const handleAddTracksAndPlay = useCallback(
    async (addedTracks: TrackItem[], autoPlayFirst = true) => {
      if (addedTracks.length === 0) return;
      const st = activeStationRef.current;
      const nextMonitorSource: MixerState['monitorSource'] =
        st.mixer.monitorSource === 'Headset'
          ? 'Headset'
          : st.mixer.monitorSource === 'Mic'
            ? st.mixer.micActive && !st.mixer.micMuted
              ? 'Both'
              : 'Music'
            : st.mixer.monitorSource;
      const nextMixer: MixerState = {
        ...st.mixer,
        musicActive: true,
        monitorSource: nextMonitorSource,
      };
      const isAlreadyPlaying =
        deckPlayingRef.current && st.tracks.length > 0;
      const addedIds = addedTracks.map((t) => t.id);

      if (isAlreadyPlaying) {
        // Keep current song playing until it finishes; queue newly added tracks sequentially after it
        setStations((prev) =>
          prev.map((item) =>
            item.id === st.id
              ? {
                  ...item,
                  tracks: [...item.tracks, ...addedTracks],
                  upNextIds: [...item.upNextIds, ...addedIds],
                  mixer: nextMixer,
                }
              : item
          )
        );
      } else {
        const queuedIds = addedTracks.slice(1).map((t) => t.id);
        setStations((prev) =>
          prev.map((item) =>
            item.id === st.id
              ? {
                  ...item,
                  tracks: [...addedTracks, ...item.tracks],
                  currentTrackIndex: 0,
                  upNextIds: [...queuedIds, ...item.upNextIds],
                  mixer: nextMixer,
                }
              : item
          )
        );

        if (autoPlayFirst && addedTracks[0]) {
          setDeckElapsedSec(0);
          setDeckPlaying(true);
          await studioAudio.playTrack(addedTracks[0], nextMixer, {
            startOffsetSec: 0,
            loop: loopTrackRef.current,
          });
        }
      }

      // Always keep uploaded songs saved inside the Hosted Station 24/7 AutoDJ database
      let targetHostedId =
        selectedHostedIdRef.current || hostedStationsRef.current[0]?.id || '';
      if (!targetHostedId) {
        try {
          const created = await createHostedStation({
            name: st.name || 'GO Live Radio',
            genre: st.category || 'Music',
            tagline: st.tagline || '24/7 Hosted Radio',
            autoDjEnabled: true,
          });
          targetHostedId = created.station.id;
          setSelectedHostedId(created.station.id);
          setHostedStations((prev) => [created.station, ...prev]);
          if (typeof created.stationsCreatedCount === 'number') {
            setStationsCreatedCount(created.stationsCreatedCount);
          }
        } catch {
          // Best-effort auto-provision
        }
      }

      if (targetHostedId) {
        for (const tr of addedTracks) {
          if (!tr.audioUrl) continue;
          try {
            const resp = await fetch(tr.audioUrl);
            const blob = await resp.blob();
            const updatedHosted = await uploadHostedTrack(targetHostedId, blob, {
              trackId: tr.id,
              fileName: `${tr.title.replace(/[^a-zA-Z0-9_-]/g, '_') || tr.id}.mp3`,
              title: tr.title,
              artist: tr.artist,
              durationSec: tr.durationSec,
            });
            setHostedStations((prev) =>
              prev.map((hs) => (hs.id === updatedHosted.id ? updatedHosted : hs))
            );
          } catch {
            // Continue uploading remaining tracks
          }
        }
      }
    },
    []
  );

  const handleDeleteTrack = useCallback(
    (trackId: string) => {
      const st = activeStationRef.current;
      const idx = st.tracks.findIndex((t) => t.id === trackId);
      if (idx === -1) return;
      const remaining = st.tracks.filter((t) => t.id !== trackId);
      const wasCurrent = idx === st.currentTrackIndex;
      const nextIndex =
        remaining.length === 0
          ? 0
          : wasCurrent
            ? Math.min(idx, remaining.length - 1)
            : idx < st.currentTrackIndex
              ? st.currentTrackIndex - 1
              : st.currentTrackIndex;

      if (remaining.length === 0 || wasCurrent) {
        studioAudio.pause();
        setDeckPlaying(false);
        setDeckElapsedSec(0);
      }

      setStations((prev) =>
        prev.map((item) =>
          item.id === st.id
            ? {
                ...item,
                tracks: remaining,
                currentTrackIndex: nextIndex,
                upNextIds: item.upNextIds.filter((id) => id !== trackId),
              }
            : item
        )
      );
      deleteTrackAudioBlob(trackId).catch(() => {});
      // Hosted station AutoDJ songs remain stored on server for 24/7 offline playback
    },
    []
  );

  const handleClearAllTracks = useCallback(() => {
    const st = activeStationRef.current;
    studioAudio.stopJingle();
    autoJingleBreakActiveRef.current = false;
    autoDjSongsSinceJingleRef.current = 0;
    setAutoDjSongsCompleted(0);
    setAutoPlayingJingleLabel(null);
    studioAudio.pause();
    setDeckPlaying(false);
    setDeckElapsedSec(0);
    setStations((prev) =>
      prev.map((item) =>
        item.id === st.id
          ? {
              ...item,
              tracks: [],
              upNextIds: [],
              currentTrackIndex: 0,
            }
          : item
      )
    );
    clearAllTrackAudioBlobs().catch(() => {});
    // Hosted station AutoDJ songs remain stored on server for 24/7 offline playback
  }, []);

  // Android WebAPK file_handlers intake (open MP3/WAV/AAC files directly into studio deck & IndexedDB)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const winWithLaunch = window as Window & {
      launchQueue?: {
        setConsumer: (
          consumer: (launchParams: {
            files?: Array<{ getFile: () => Promise<File> }>;
          }) => void | Promise<void>
        ) => void;
      };
    };
    if (!winWithLaunch.launchQueue?.setConsumer) return;

    winWithLaunch.launchQueue.setConsumer(async (launchParams) => {
      const handles = launchParams?.files || [];
      if (handles.length === 0) return;
      const imported: TrackItem[] = [];
      for (const handle of handles) {
        try {
          const file = await handle.getFile();
          const mime = inferAudioMimeType(file.name, file.type);
          if (!mime.startsWith('audio/')) continue;
          const trackId = `android-file-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
          const normalizedBlob = normalizeAudioFileBlob(file);
          await saveTrackAudioBlob(trackId, normalizedBlob);
          const audioUrl = URL.createObjectURL(normalizedBlob);
          imported.push({
            id: trackId,
            title: file.name.replace(/\.[^/.]+$/, '') || 'Android Audio',
            artist: 'Android Device Library',
            album: 'Offline Studio Vault',
            durationSec: 180,
            bpm: 120,
            genre: 'Offline Audio',
            playlistId: activeStationRef.current.playlists[0]?.id || 'pl-offline',
            plays: 0,
            audioUrl,
          });
        } catch {
          // Ignore unreadable file handles cleanly
        }
      }
      if (imported.length > 0) {
        setWorkspaceMode('live');
        setActiveTab('tracks');
        await handleAddTracksAndPlay(imported, true);
      }
    });
  }, [handleAddTracksAndPlay]);

  // OS & hardware Media Session controls (Windows taskbar, Android lockscreen, Desktop media keys)
  useEffect(() => {
    if (!currentTrack) return;
    updateAndroidLockScreenMediaSession({
      title: currentTrack.title,
      artist: currentTrack.artist,
      stationName: activeStation.name,
      playing: deckPlaying,
      onPlay: () => {
        if (!deckPlayingRef.current) {
          handleToggleDeckPlay();
        }
      },
      onPause: () => {
        if (deckPlayingRef.current) {
          handleToggleDeckPlay();
        }
      },
      onNext: () => {
        handleSkipNextTrack();
      },
    });
    if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      try {
        navigator.mediaSession.setActionHandler('seekto', (details) => {
          if (typeof details.seekTime === 'number') {
            handleSeekDeck(Math.floor(details.seekTime));
          }
        });
      } catch {
        // Ignore seekto unsupported errors
      }
    }
  }, [currentTrack, deckPlaying, activeStation.name, handleToggleDeckPlay, handleSkipNextTrack, handleSeekDeck]);

  const handleConnectBroadcastServer = useCallback(
    async (
      overrideStation?: StationProfile,
      hostedOverride?: { id?: string; slug?: string }
    ) => {
      const target = overrideStation || activeStationRef.current;
      const list = hostedStationsRef.current;
      const selId = hostedOverride?.id || selectedHostedIdRef.current;
      const matchedHosted =
        list.find((hs) => hs.id === selId) ||
        list[0] ||
        null;

      const res = await broadcastClient.connect(
        target,
        (progress) => {
          setBroadcastSession(progress);
        },
        {
          hostedStationId: hostedOverride?.id || matchedHosted?.id,
          hostedStationSlug: hostedOverride?.slug || matchedHosted?.slug,
        }
      );
      setBroadcastSession(res);
      if (res.status === 'connected' || res.status === 'streaming') {
        fetchHostedStationsWithMeta()
          .then((meta) => {
            setHostedStations(meta.stations.map((b) => b.station));
          })
          .catch(() => {});
      }
      return res;
    },
    []
  );

  const handleDisconnectBroadcastServer = useCallback(async () => {
    const res = await broadcastClient.disconnect();
    setBroadcastSession(res);
    fetchHostedStationsWithMeta()
      .then((meta) => {
        setHostedStations(meta.stations.map((b) => b.station));
      })
      .catch(() => {});
    return res;
  }, []);

  const handleStartVideoStream = useCallback(async () => {
    const res = await videoStreamClient.startStream(activeStationRef.current);
    setVideoSession(res);
    return res;
  }, []);

  const handleStopVideoStream = useCallback(async () => {
    const res = await videoStreamClient.stopStream();
    setVideoSession(res);
    return res;
  }, []);

  const handleToggleGoLive = async () => {
    setFailoverNotice(null);
    const goingLive = !activeStation.isLiveOnAir;
    updateActiveStation((prev) => ({
      ...prev,
      isLiveOnAir: goingLive,
    }));

    if (goingLive) {
      studioAudio.unlockAudioContext();
      const res = await handleConnectBroadcastServer({
        ...activeStationRef.current,
        isLiveOnAir: true,
      });
      if (res.status === 'error') {
        updateActiveStation((prev) => ({
          ...prev,
          isLiveOnAir: false,
        }));
        setFailoverNotice(
          `${activeStation.encoder.protocol} connection error: ${res.message}`
        );
      }
    } else {
      await handleDisconnectBroadcastServer();
    }
  };

  // Automatically push Live Now-Playing metadata whenever active deck playback, track, or live session updates
  useEffect(() => {
    const title =
      deckPlaying && currentTrack
        ? currentTrack.title
        : `${activeStation.name} — Live Broadcast`;
    const artist =
      deckPlaying && currentTrack
        ? currentTrack.artist
        : `Live Host · ${activeStation.encoder.protocol}`;

    if (
      broadcastSession.status === 'connected' ||
      broadcastSession.status === 'streaming'
    ) {
      broadcastClient.pushMetadata(title, artist).catch(() => {});
    }
  }, [
    broadcastSession.sessionId,
    broadcastSession.status,
    deckPlaying,
    currentTrack?.id,
    currentTrack?.title,
    currentTrack?.artist,
    activeStation.name,
    activeStation.encoder.protocol,
  ]);

  const handleSwitchStation = (nextStationId: string) => {
    handleDisconnectBroadcastServer().catch(() => {});
    studioAudio.pause();
    studioAudio.pauseDeckB();
    setDeckPlaying(false);
    setDeckElapsedSec(0);
    setActiveStationId(nextStationId);
  };

  const handleOpenListenerPlayer = (slug: string) => {
    setListenSlug(slug);
    if (typeof window !== 'undefined') {
      const nextUrl = `/listen/${encodeURIComponent(slug)}`;
      window.history.pushState({}, '', nextUrl);
    }
  };

  const handleBackFromListener = () => {
    setListenSlug(null);
    if (typeof window !== 'undefined') {
      window.history.pushState({}, '', '/?mode=station');
    }
    setWorkspaceMode('station');
  };

  const handleUseHostingCredentials = useCallback(
    async (
      hosted: HostedStation,
      protocol: 'Icecast' | 'Shoutcast',
      shoutcastVersion: 'v1' | 'v2' = 'v2'
    ) => {
      const creds = hosted.hostingCredentials;
      if (!creds) return;
      studioAudio.unlockAudioContext();
      setSelectedHostedId(hosted.id);
      const host =
        typeof window !== 'undefined' && window.location.hostname
          ? window.location.hostname
          : 'localhost';
      const isHttps =
        typeof window !== 'undefined' && window.location.protocol === 'https:';
      const port =
        typeof window !== 'undefined' && window.location.port
          ? Number(window.location.port)
          : isHttps
            ? 443
            : 80;
      const mountPoint =
        protocol === 'Shoutcast' ? creds.shoutcastMount : creds.icecastMount;

      const updatedStation: StationProfile = {
        ...activeStationRef.current,
        encoder: {
          ...activeStationRef.current.encoder,
          mode: 'external',
          protocol,
          shoutcastVersion,
          useTls: undefined,
          serverAddress: host,
          port,
          mountPoint,
          username: creds.sourceUsername,
          password: creds.sourcePassword,
        },
      };

      setStations((prev) =>
        prev.map((item) => (item.id === updatedStation.id ? updatedStation : item))
      );

      const res = await handleConnectBroadcastServer(updatedStation, {
        id: hosted.id,
        slug: hosted.slug,
      });
      if (res.status === 'connected' || res.status === 'streaming') {
        setStations((prev) =>
          prev.map((item) =>
            item.id === updatedStation.id ? { ...item, isLiveOnAir: true } : item
          )
        );
        setFailoverNotice(
          `Connected to hosted station "${hosted.name}" (${protocol} · ${mountPoint}). Listeners can tune in at /listen/${hosted.slug}.`
        );
        setWorkspaceMode('live');
        setActiveTab('broadcast');
      } else {
        setFailoverNotice(res.message || 'Unable to connect to hosted station.');
        setWorkspaceMode('live');
        setActiveTab('settings');
      }
    },
    [handleConnectBroadcastServer]
  );

  if (listenSlug) {
    return (
      <ListenerPlayerView
        slug={listenSlug}
        onBackToStudio={currentUser ? handleBackFromListener : undefined}
      />
    );
  }

  if (!isAutostart && !listenSlug && !authChecked) {
    return (
      <div
        className="min-h-screen bg-[#06090c] flex flex-col items-center justify-center gap-3 p-4 text-[#F0F6FC]"
        role="status"
        aria-live="polite"
      >
        <div className="h-12 w-12 rounded-2xl bg-gradient-to-br from-orange-500 to-amber-500 flex items-center justify-center">
          <Radio className="h-6 w-6 text-white" aria-hidden="true" />
        </div>
        <p className="text-xs font-semibold text-slate-300">Opening GO Live on radio...</p>
      </div>
    );
  }

  if (requiresPreAuthGate) {
    return (
      <div className="min-h-screen bg-studio-grid text-[#F0F6FC]">
        <AuthModal
          blockingGate={true}
          guestCreatedStationIds={guestCreatedStationIds}
          onClose={() => {}}
          onAuthenticated={async ({ user, stationsCreatedCount: count, cloudSynced: isCloud }) => {
            setCurrentUser(user);
            setStationsCreatedCount(count);
            setCloudSynced(Boolean(isCloud));
            setGuestCreatedStationIds([]);
            setAuthModalMode(null);
            await hydrateUserStudioWorkspace(user.id);
            refreshAccountAndStations();
          }}
        />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-studio-grid text-[#F0F6FC] pb-24">
      {/* Top Broadcast & Station|Live Mode Header */}
      <header className="max-w-7xl mx-auto px-4 sm:px-6 pt-4 pb-2 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 px-3.5 py-2 rounded-full bg-[#12161a]/95 border border-white/[0.1] min-w-0">
          <div className="h-7 w-7 rounded-lg bg-gradient-to-br from-orange-500 to-amber-500 flex items-center justify-center shrink-0">
            <Radio className="h-4 w-4 text-white" aria-hidden="true" />
          </div>
          <span className="font-display text-sm sm:text-base font-bold text-white whitespace-nowrap truncate">
            GO Live on radio
          </span>
          <select
            aria-label="Switch active radio station"
            value={activeStation.id}
            onChange={(e) => handleSwitchStation(e.target.value)}
            className="hidden md:inline-block bg-transparent text-xs text-cyan-300 font-medium focus:outline-none cursor-pointer pr-1"
          >
            {stations.map((st) => (
              <option key={st.id} value={st.id} className="bg-[#12161a] text-white">
                · {st.name}
              </option>
            ))}
          </select>
        </div>

        {/* Station | Live Toggle matching Reference Screenshots */}
        <div
          role="group"
          aria-label="Workspace mode switch"
          className="inline-flex p-1 rounded-full bg-[#141920] border border-white/[0.1] shadow-inner"
        >
          <button
            type="button"
            data-testid="mode-station-btn"
            aria-pressed={workspaceMode === 'station'}
            onClick={() => setWorkspaceMode('station')}
            className={`min-h-[36px] px-4 rounded-full text-xs font-bold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
              workspaceMode === 'station'
                ? 'bg-[#2a170e] text-[#FF8A47] border border-orange-500/35'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Radio className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Station</span>
          </button>
          <button
            type="button"
            data-testid="mode-live-btn"
            aria-pressed={workspaceMode === 'live'}
            onClick={() => setWorkspaceMode('live')}
            className={`min-h-[36px] px-4 rounded-full text-xs font-bold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
              workspaceMode === 'live'
                ? 'bg-[#0d2a30] text-cyan-300 border border-cyan-400/35'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <span>Live</span>
            <span
              className={`h-2 w-2 rounded-full ${
                activeStation.isLiveOnAir ? 'bg-emerald-400' : 'bg-emerald-500/60'
              }`}
              aria-hidden="true"
            />
          </button>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <PWAInstallButton variant="header" />

          {currentUser ? (
            <button
              type="button"
              data-testid="header-account-btn"
              onClick={() => {
                setWorkspaceMode('station');
                setHostingPage('home');
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-full border border-emerald-400/35 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20 text-xs font-bold whitespace-nowrap"
            >
              <span className="truncate max-w-[90px]">{currentUser.name}</span>
              <span
                data-testid="header-stations-count-badge"
                className="px-1.5 py-0.5 rounded-full bg-[#FF6B1A] text-white text-[10px] font-bold"
              >
                {stationsCreatedCount}
              </span>
            </button>
          ) : (
            <button
              type="button"
              data-testid="header-signin-btn"
              onClick={() => setAuthModalMode('signup')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-full border border-white/15 bg-[#141920] hover:border-cyan-400/50 text-slate-200 text-xs font-bold whitespace-nowrap"
            >
              <span>Log In / Sign Up</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setWorkspaceMode('live');
              setTracksSubTab('playlists');
              setActiveTab('tracks');
            }}
            className={`hidden sm:inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full border text-xs font-bold whitespace-nowrap transition-colors ${
              activeStation.autoDjEnabled
                ? 'border-cyan-400/40 bg-cyan-500/15 text-cyan-300 hover:bg-cyan-500/25'
                : 'border-orange-500/40 bg-orange-500/15 text-orange-300'
            }`}
          >
            <span>AUTODJ {activeStation.autoDjEnabled ? '24/7' : 'OFF'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setWorkspaceMode('live');
              handleToggleGoLive();
            }}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-full border text-xs sm:text-sm font-bold transition-colors whitespace-nowrap ${
              activeStation.isLiveOnAir
                ? 'border-emerald-400/50 bg-emerald-500/20 text-emerald-300'
                : 'border-cyan-400/50 bg-[#0d2a30] text-white hover:bg-[#133840]'
            }`}
          >
            <Radio className="h-4 w-4 text-cyan-400" aria-hidden="true" />
            <span>{activeStation.isLiveOnAir ? 'On Air' : 'Live'}</span>
          </button>
        </div>
      </header>

      {failoverNotice && (
        <div className="max-w-7xl mx-auto px-4 sm:px-6 pt-2">
          <div
            role="status"
            className="rounded-xl bg-[#10262b] border border-cyan-400/35 px-4 py-2.5 text-xs text-cyan-200 flex items-center justify-between gap-3"
          >
            <span>{failoverNotice}</span>
            <button
              type="button"
              onClick={() => setFailoverNotice(null)}
              className="text-cyan-300 hover:text-white font-semibold shrink-0"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Main Responsive Viewport: Radio Hosting Pages (Station) vs Studio Console (Live) */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 pt-4">
        {workspaceMode === 'station' ? (
          <RadioHostingHub
            activePage={hostingPage}
            onChangePage={setHostingPage}
            onSendToGoLive={() => {
              setWorkspaceMode('live');
              setActiveTab('broadcast');
              if (!activeStation.isLiveOnAir) {
                handleToggleGoLive();
              }
            }}
            onOpenListenerPlayer={handleOpenListenerPlayer}
            onUseHostingCredentials={handleUseHostingCredentials}
            hostedStations={hostedStations}
            selectedHostedId={selectedHostedId}
            onSelectHostedId={setSelectedHostedId}
            onStationsUpdated={setHostedStations}
            currentUser={currentUser}
            stationsCreatedCount={stationsCreatedCount}
            onStationsCreatedCountChange={setStationsCreatedCount}
            onOpenAuthModal={(m) => setAuthModalMode(m || 'login')}
            onLogout={async () => {
              await logoutUser();
              hydratedStudioUserRef.current = null;
              setLastDataSavedAt(null);
              setCurrentUser(null);
              setCloudSynced(false);
              setStationsCreatedCount(0);
              refreshAccountAndStations();
            }}
            onGuestStationCreated={(stationId) =>
              setGuestCreatedStationIds((prev) =>
                prev.includes(stationId) ? prev : [...prev, stationId]
              )
            }
            cloudSynced={cloudSynced}
            onSaveAllAppData={handleSaveAllAppData}
            lastDataSavedAt={lastDataSavedAt}
          />
        ) : (
          <>
            {activeTab === 'broadcast' && (
              <BroadcastTab
                station={activeStation}
                broadcastSeconds={broadcastSeconds}
                broadcastSession={broadcastSession}
                deckPlaying={deckPlaying}
                deckElapsedSec={deckElapsedSec}
                loopTrack={loopTrack}
                autoDjSongsCompleted={autoDjSongsCompleted}
                autoPlayingJingleLabel={autoPlayingJingleLabel}
                liveMeters={liveMeters}
                videoSession={videoSession}
                onToggleDeckPlay={handleToggleDeckPlay}
                onSkipNextTrack={handleSkipNextTrack}
                onSeekDeck={handleSeekDeck}
                onToggleLoopTrack={() => setLoopTrack((v) => !v)}
                onPlayTrackIndex={(idx, nextUpNext) => playTrackByIndex(idx, nextUpNext)}
                onAddTracksAndPlay={handleAddTracksAndPlay}
                onToggleGoLive={handleToggleGoLive}
                onNavigateTab={setActiveTab}
                onUpdateStation={updateActiveStation}
              />
            )}
            {activeTab === 'mixer' && (
              <MixerTab
                station={activeStation}
                deckPlaying={deckPlaying}
                liveMeters={liveMeters}
                onRefreshMeters={() =>
                  setLiveMeters(
                    studioAudio.sampleMetersAndDucking(activeStation.mixer, deckPlaying)
                  )
                }
                onToggleDeckPlay={handleToggleDeckPlay}
                onSetDeckPlaying={handleSetDeckPlaying}
                onUpdateStation={updateActiveStation}
              />
            )}
            {activeTab === 'tracks' && (
              <TracksTab
                station={activeStation}
                subTab={tracksSubTab}
                deckPlaying={deckPlaying}
                onSubTabChange={setTracksSubTab}
                onPlayTrackIndex={(idx) => playTrackByIndex(idx)}
                onAddTracksAndPlay={handleAddTracksAndPlay}
                onDeleteTrack={handleDeleteTrack}
                onClearAllTracks={handleClearAllTracks}
                onToggleDeckPlay={handleToggleDeckPlay}
                onUpdateStation={updateActiveStation}
                onNavigateBroadcast={() => setActiveTab('broadcast')}
              />
            )}
            {activeTab === 'video' && (
              <VideoStreamTab
                station={activeStation}
                videoSession={videoSession}
                onStartVideoStream={handleStartVideoStream}
                onStopVideoStream={handleStopVideoStream}
                onUpdateStation={updateActiveStation}
                onNavigateBack={() => setActiveTab('broadcast')}
              />
            )}
            {activeTab === 'settings' && (
              <SettingsTab
                station={activeStation}
                stations={stations}
                initialSubTab={settingsSubTab}
                offlineTrackCount={stations.reduce(
                  (sum, st) => sum + st.tracks.length,
                  0
                )}
                deckPlaying={deckPlaying}
                liveMeters={liveMeters}
                broadcastSession={broadcastSession}
                onToggleDeckPlay={handleToggleDeckPlay}
                onConnectBroadcastServer={handleConnectBroadcastServer}
                onDisconnectBroadcastServer={handleDisconnectBroadcastServer}
                onRefreshMeters={() =>
                  setLiveMeters(
                    studioAudio.sampleMetersAndDucking(activeStation.mixer, deckPlaying)
                  )
                }
                onSelectStation={handleSwitchStation}
                onUpdateStation={updateActiveStation}
              />
            )}
          </>
        )}
      </main>

      <OfflineIndicator />

      {authModalMode && (
        <AuthModal
          initialMode={authModalMode}
          blockingGate={false}
          guestCreatedStationIds={guestCreatedStationIds}
          onClose={() => setAuthModalMode(null)}
          onAuthenticated={async ({ user, stationsCreatedCount: count, cloudSynced: isCloud }) => {
            setCurrentUser(user);
            setStationsCreatedCount(count);
            setCloudSynced(Boolean(isCloud));
            setGuestCreatedStationIds([]);
            setAuthModalMode(null);
            await hydrateUserStudioWorkspace(user.id);
            refreshAccountAndStations();
          }}
        />
      )}

      {!micGateResolved && (
        <MicAccessGateModal
          requesting={micGateState.requesting}
          errorMessage={micGateState.errorMessage}
          steps={micGateState.steps}
          inIframe={micGateState.inIframe}
          isStandalonePwa={micGateState.isStandalonePwa}
          onAllowMicrophone={() => {
            studioAudio.unlockAudioContext();
            requestMicrophoneAccess(true);
          }}
          onSkipToStudio={() => setMicGateResolved(true)}
        />
      )}

      {/* Fixed Bottom 5-Tab Studio Bar (Shown in Live Mode; Video stream sits closer to Tracks before Settings) */}
      {workspaceMode === 'live' && (
        <nav
          aria-label="Primary studio navigation"
          data-testid="studio-bottom-nav"
          className="fixed bottom-0 left-0 right-0 z-40 h-16 bg-[#090c10]/95 backdrop-blur-md border-t border-white/[0.08]"
        >
          <div className="max-w-2xl mx-auto h-full grid grid-cols-5 items-center px-1 sm:px-2">
            {[
              { id: 'broadcast' as const, label: 'Broadcast', icon: Radio },
              { id: 'mixer' as const, label: 'Mixer', icon: Sliders },
              { id: 'tracks' as const, label: 'Tracks', icon: ListMusic },
              { id: 'video' as const, label: 'Video stream', icon: Video },
              { id: 'settings' as const, label: 'Settings', icon: Settings },
            ].map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`nav-tab-${item.id}`}
                  onClick={() => setActiveTab(item.id)}
                  aria-current={active ? 'page' : undefined}
                  className="flex flex-col items-center justify-center gap-1 min-h-[48px] px-0.5 sm:px-1 min-w-0"
                >
                  <div
                    className={`px-2.5 sm:px-4 py-1 rounded-full transition-colors ${
                      active
                        ? 'bg-cyan-400 text-slate-950'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    <Icon className="h-4 w-4" aria-hidden="true" />
                  </div>
                  <span
                    className={`text-[9.5px] sm:text-[11px] font-semibold tracking-tight whitespace-nowrap ${
                      active ? 'text-cyan-400' : 'text-slate-400'
                    }`}
                  >
                    {item.label}
                  </span>
                </button>
              );
            })}
          </div>
        </nav>
      )}
    </div>
  );
}
