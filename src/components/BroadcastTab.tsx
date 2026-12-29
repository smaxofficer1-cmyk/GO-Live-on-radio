import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Disc3,
  ExternalLink,
  ListPlus,
  Mic,
  MicOff,
  Pause,
  Play,
  Plus,
  Radio,
  Repeat,
  Shuffle,
  SkipForward,
  Sliders,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Video,
  Volume2,
} from 'lucide-react';
import type {
  BroadcastSessionInfo,
  JinglePadItem,
  MainTab,
  PodcastEpisode,
  StationProfile,
  TrackItem,
  VideoStreamSessionInfo,
} from '../types/studio';
import { DEFAULT_JINGLE_PADS } from './JinglePadsModal';
import { studioAudio, type LiveStudioMeters } from '../utils/audioEngine';
import { normalizeAudioFileBlob, saveTrackAudioBlob } from '../utils/audioStorage';
import {
  findActiveScheduledShow,
  formatDuration,
  getAutoDjStreamState,
  getLoadedJingles,
} from '../utils/studioLogic';
import { videoStreamClient } from '../utils/videoStreamClient';
import { normalizeVideoStreamConfig } from '../utils/videoStreamLogic';

interface BroadcastTabProps {
  station: StationProfile;
  broadcastSeconds: number;
  broadcastSession?: BroadcastSessionInfo;
  deckPlaying: boolean;
  deckElapsedSec: number;
  loopTrack: boolean;
  autoDjSongsCompleted?: number;
  autoPlayingJingleLabel?: string | null;
  liveMeters: LiveStudioMeters;
  videoSession?: VideoStreamSessionInfo;
  onToggleDeckPlay: () => void;
  onSkipNextTrack: () => void;
  onSeekDeck: (seconds: number) => void;
  onToggleLoopTrack: () => void;
  onPlayTrackIndex: (index: number, remainingUpNextIds?: string[]) => void;
  onAddTracksAndPlay?: (addedTracks: TrackItem[], autoPlayFirst?: boolean) => void;
  onToggleGoLive: () => void;
  onNavigateTab: (tab: MainTab) => void;
  onUpdateStation: (updater: (prev: StationProfile) => StationProfile) => void;
}

export const BroadcastTab: React.FC<BroadcastTabProps> = ({
  station,
  broadcastSeconds,
  broadcastSession,
  deckPlaying,
  deckElapsedSec,
  loopTrack,
  autoDjSongsCompleted = 0,
  autoPlayingJingleLabel = null,
  liveMeters,
  videoSession,
  onToggleDeckPlay,
  onSkipNextTrack,
  onSeekDeck,
  onToggleLoopTrack,
  onPlayTrackIndex,
  onAddTracksAndPlay,
  onToggleGoLive,
  onNavigateTab,
  onUpdateStation,
}) => {
  // Live broadcast recording state
  const [isRecording, setIsRecording] = useState(false);
  const [recSeconds, setRecSeconds] = useState(0);
  const [recMessage, setRecMessage] = useState<string | null>(null);

  // Jingles Drawer state (overlay FX & Station IDs without stopping current track)
  const [jinglesDrawerOpen, setJinglesDrawerOpen] = useState(false);
  const [jingleFilter, setJingleFilter] = useState<'all' | 'ids' | 'fx' | 'custom'>('all');
  const [activeJingleId, setActiveJingleId] = useState<string | null>(null);
  const [copiedLiveLink, setCopiedLiveLink] = useState(false);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const recTimerRef = useRef<number | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const jingleUploadRef = useRef<HTMLInputElement | null>(null);
  const liveVideoPreviewRef = useRef<HTMLCanvasElement | null>(null);

  const videoConfig = normalizeVideoStreamConfig(station.videoStream, station.coverImage);
  const isVideoActiveOnAir =
    Boolean(videoSession) &&
    (videoSession?.status === 'connecting' ||
      videoSession?.status === 'live' ||
      videoSession?.status === 'reconnecting');
  const shouldShowVideoCardOnLive = videoConfig.showOnLiveScreen && isVideoActiveOnAir;

  useEffect(() => {
    if (!shouldShowVideoCardOnLive) return;
    const el = liveVideoPreviewRef.current;
    if (!el) return;
    return videoStreamClient.attachPreviewCanvas(el);
  }, [shouldShowVideoCardOnLive]);

  const tracks = station.tracks;
  const currentTrack = tracks[station.currentTrackIndex % Math.max(1, tracks.length)] || null;
  const upNextTracks = station.upNextIds
    .map((id) => tracks.find((t) => t.id === id))
    .filter((t): t is NonNullable<typeof t> => Boolean(t));

  // Determine which daily recurring or advance-booked schedule playlist is active right now
  const now = new Date();
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const currentDay = dayNames[now.getDay()];
  const currentDateISO = now.toISOString().slice(0, 10);
  const currentHHMM = `${String(now.getHours()).padStart(2, '0')}:${String(
    now.getMinutes()
  ).padStart(2, '0')}`;
  const activeScheduleBlock = findActiveScheduledShow(
    station.schedule,
    currentDay,
    currentHHMM,
    currentDateISO
  );
  const activeAutoDjPlaylist =
    station.playlists.find((p) => p.id === activeScheduleBlock?.playlistId) ||
    station.playlists[0];
  const streamState = getAutoDjStreamState(station);

  useEffect(() => {
    return () => {
      if (recTimerRef.current) window.clearInterval(recTimerRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const toggleRecording = async () => {
    if (isRecording) {
      if (recTimerRef.current) {
        window.clearInterval(recTimerRef.current);
        recTimerRef.current = null;
      }
      const duration = Math.max(3, recSeconds);
      const saveEpisode = (audioUrl?: string) => {
        const ep: PodcastEpisode = {
          id: `ep-${Date.now()}`,
          title: `${station.name} Live Show (${new Date().toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
          })})`,
          showName: station.name,
          publishedAt: new Date().toISOString().slice(0, 10),
          durationSec: duration,
          source: 'Live Recording',
          audioUrl,
          description: `Recorded live on ${station.name}.`,
          transcriptExcerpt: '',
          tags: ['Live Recording', station.callSign],
          chapters: [{ timestamp: '00:00', label: 'Broadcast Start' }],
          clips: [],
          adBreaks: station.adConfig.preRollEnabled ? ['00:00 (Pre-Roll)'] : [],
          downloads: 0,
          status: 'Draft',
        };
        onUpdateStation((prev) => ({ ...prev, episodes: [ep, ...prev.episodes] }));
        setIsRecording(false);
        setRecSeconds(0);
        setRecMessage('Saved recording to Tracks > Recordings.');
      };

      const recorder = mediaRecorderRef.current;
      if (recorder && recorder.state !== 'inactive') {
        recorder.onstop = () => {
          const blob = new Blob(recordedChunksRef.current, { type: 'audio/webm' });
          const url = blob.size > 0 ? URL.createObjectURL(blob) : undefined;
          saveEpisode(url);
        };
        recorder.stop();
      } else {
        saveEpisode(undefined);
      }

      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      return;
    }

    setRecMessage(null);
    recordedChunksRef.current = [];
    setRecSeconds(0);

    try {
      const mixStream = studioAudio.getMixStream();
      let captureStream: MediaStream | null = null;
      if (mixStream && mixStream.getAudioTracks().length > 0) {
        captureStream = mixStream;
      } else if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
        captureStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }

      if (!captureStream || captureStream.getAudioTracks().length === 0) {
        setRecMessage('Allow microphone access or load an audio track before recording.');
        return;
      }

      if (typeof MediaRecorder === 'undefined') {
        setRecMessage('Audio recording is not supported in this browser.');
        return;
      }

      streamRef.current = captureStream;
      const recorder = new MediaRecorder(captureStream);
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) recordedChunksRef.current.push(ev.data);
      };
      recorder.start(250);
      mediaRecorderRef.current = recorder;
      setIsRecording(true);
      recTimerRef.current = window.setInterval(() => {
        setRecSeconds((s) => s + 1);
      }, 1000);
    } catch {
      setRecMessage('Unable to start recording without microphone or audio input access.');
    }
  };

  const formatTimer = (sec: number) => {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const progressRatio =
    currentTrack && currentTrack.durationSec > 0
      ? Math.min(1, deckElapsedSec / currentTrack.durationSec)
      : 0;

  const allJingles: JinglePadItem[] =
    station.jingles && station.jingles.length > 0 ? station.jingles : DEFAULT_JINGLE_PADS;
  const loadedJingles = getLoadedJingles(station.jingles);

  const isStationIdPad = (pad: JinglePadItem) =>
    ['jingle-4', 'jingle-6', 'jingle-7', 'jingle-8', 'jingle-11'].includes(pad.id) ||
    /\b(id|drop|sting|news|outro|callsign)\b/i.test(pad.label);

  const filteredJingles = allJingles.filter((pad) => {
    if (jingleFilter === 'custom') return Boolean(pad.isCustom);
    if (jingleFilter === 'ids') return isStationIdPad(pad);
    if (jingleFilter === 'fx') return !isStationIdPad(pad) && !pad.isCustom;
    return true;
  });

  const handleTriggerJingle = async (pad: JinglePadItem, indexInAll: number) => {
    setActiveJingleId(pad.id);
    await studioAudio.playJinglePad(
      indexInAll,
      station.mixer.jingleLevel,
      pad.audioUrl,
      () => {
        setActiveJingleId((cur) => (cur === pad.id ? null : cur));
      }
    );
    if (!pad.audioUrl) {
      window.setTimeout(() => {
        setActiveJingleId((cur) => (cur === pad.id ? null : cur));
      }, 680);
    }
  };

  const handleUploadDrawerJingles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const added: JinglePadItem[] = Array.from(files).map((file, idx) => {
      const id = `jingle-custom-${Date.now()}-${idx}`;
      const normalized = normalizeAudioFileBlob(file);
      const audioUrl = URL.createObjectURL(normalized);
      saveTrackAudioBlob(id, normalized).catch(() => {});

      const probe = new Audio();
      probe.preload = 'metadata';
      probe.src = audioUrl;
      probe.onloadedmetadata = () => {
        if (Number.isFinite(probe.duration) && probe.duration > 0) {
          const detectedSec = Math.max(1, Math.round(probe.duration));
          onUpdateStation((prev) => ({
            ...prev,
            jingles: (prev.jingles || []).map((jg) =>
              jg.id === id ? { ...jg, durationSec: detectedSec } : jg
            ),
          }));
        }
      };

      const cleanLabel = file.name.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' ');
      return {
        id,
        label: cleanLabel.slice(0, 26) || `Custom Jingle ${idx + 1}`,
        audioUrl,
        durationSec: 12,
        isCustom: true,
        gradient: 'from-cyan-500/45 to-teal-900/60',
      };
    });
    onUpdateStation((prev) => {
      const base = prev.jingles && prev.jingles.length > 0 ? prev.jingles : DEFAULT_JINGLE_PADS;
      return {
        ...prev,
        jingles: [...added, ...base],
      };
    });
    setJinglesDrawerOpen(true);
    e.target.value = '';
  };

  const handleDeleteCustomJingle = (padId: string) => {
    onUpdateStation((prev) => {
      const base = prev.jingles && prev.jingles.length > 0 ? prev.jingles : DEFAULT_JINGLE_PADS;
      return {
        ...prev,
        jingles: base.filter((p) => p.id !== padId),
      };
    });
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      {/* Left / Primary Broadcast Control Column */}
      <div className="lg:col-span-6 space-y-5">
        {/* Main GO LIVE Card (Screenshot 4) */}
        <section className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-6 flex flex-col items-center text-center space-y-5">
          <div
            className={`inline-flex items-center gap-2 px-4 py-1.5 rounded-full border text-xs font-bold tracking-wider ${
              streamState.mode === 'live-host'
                ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-300'
                : streamState.mode === 'autodj-continuous'
                ? 'border-cyan-400/40 bg-cyan-500/10 text-cyan-300'
                : 'border-white/15 bg-[#191f25] text-slate-300'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                streamState.mode === 'live-host'
                  ? 'bg-emerald-400 animate-pulse'
                  : streamState.mode === 'autodj-continuous'
                  ? 'bg-cyan-400 animate-pulse'
                  : 'bg-slate-400'
              }`}
              aria-hidden="true"
            />
            <span>{streamState.badgeLabel}</span>
          </div>

          <div className="space-y-1">
            <div
              data-testid="broadcast-timer"
              className="font-mono tabular-nums text-5xl sm:text-6xl font-bold tracking-tight text-slate-200"
            >
              {formatTimer(broadcastSeconds)}
            </div>
            <p className="text-sm font-semibold text-slate-300">
              {streamState.mode === 'live-host'
                ? streamState.subtitle
                : streamState.mode === 'autodj-continuous'
                ? `${activeScheduleBlock ? `${activeScheduleBlock.title} · ` : ''}${activeAutoDjPlaylist?.name || '24/7 Rotation'} (${station.automationEngine})`
                : streamState.subtitle}
            </p>
          </div>

          <div className="w-full space-y-3">
            <button
              type="button"
              onClick={onToggleGoLive}
              className={`w-full min-h-[52px] rounded-xl font-bold text-base flex items-center justify-center gap-2.5 transition-transform active:scale-[0.99] ${
                station.isLiveOnAir
                  ? 'bg-red-500 hover:bg-red-400 text-white'
                  : 'bg-[#2de2c6] hover:bg-[#49ebd1] text-slate-950'
              }`}
            >
              <Radio className="h-5 w-5" aria-hidden="true" />
              <span>{station.isLiveOnAir ? 'END LIVE BROADCAST' : 'GO LIVE'}</span>
            </button>

            <button
              type="button"
              onClick={toggleRecording}
              className={`w-full min-h-[48px] rounded-xl border text-sm font-semibold flex items-center justify-center gap-2 transition-colors ${
                isRecording
                  ? 'border-red-500/60 bg-red-500/15 text-red-300 hover:bg-red-500/25'
                  : 'border-white/10 bg-[#171c22] text-slate-200 hover:bg-[#1e242c]'
              }`}
            >
              {isRecording ? (
                <>
                  <Square className="h-4 w-4 fill-current" aria-hidden="true" />
                  <span className="font-mono tabular-nums">
                    Stop Recording ({formatDuration(recSeconds)})
                  </span>
                </>
              ) : (
                <>
                  <span className="h-2.5 w-2.5 rounded-full bg-red-500" aria-hidden="true" />
                  <span>Start Recording</span>
                </>
              )}
            </button>

            {!station.isLiveOnAir && (
              <button
                type="button"
                onClick={() =>
                  onUpdateStation((prev) => ({
                    ...prev,
                    autoDjEnabled: !prev.autoDjEnabled,
                  }))
                }
                className="w-full min-h-[42px] rounded-xl border border-white/10 bg-[#171c22] hover:border-cyan-400/35 text-xs font-semibold text-cyan-300 flex items-center justify-center gap-2"
              >
                <span>
                  {station.autoDjEnabled
                    ? `Continuous 24/7 Stream Active (${station.automationEngine}) · Pause AutoDJ`
                    : 'Enable 24/7 Continuous AutoDJ Stream'}
                </span>
              </button>
            )}
          </div>

          {recMessage && <p className="text-xs text-cyan-300 font-medium">{recMessage}</p>}

          {(broadcastSession?.reconnecting || broadcastSession?.backupDownloadUrl) && (
            <div
              role="status"
              className="w-full rounded-xl bg-amber-500/10 border border-amber-400/35 px-3.5 py-2.5 text-left text-xs text-amber-200 flex flex-wrap items-center justify-between gap-2"
            >
              <span>
                {broadcastSession.reconnecting
                  ? `Reconnecting (${broadcastSession.reconnectAttempt || 1}) · Local backup recording active`
                  : `Outage backup ready (${broadcastSession.backupDurationSec || 1}s recorded locally)`}
              </span>
              {broadcastSession.backupDownloadUrl && (
                <a
                  href={broadcastSession.backupDownloadUrl}
                  download={`${station.callSign || 'golive'}-backup-recording.mp3`}
                  className="px-3 py-1 rounded-lg bg-amber-400 text-slate-950 font-bold text-[11px] whitespace-nowrap"
                >
                  Download Backup MP3
                </a>
              )}
            </div>
          )}

          <div className="w-full pt-3 border-t border-white/[0.08] flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300">
            <div className="flex items-center gap-2">
              <span className="font-medium">{station.encoder.protocol}</span>
              {broadcastSession && (
                <button
                  type="button"
                  onClick={() => onNavigateTab('settings')}
                  className={`px-2 py-0.5 rounded-full border text-[10px] font-bold uppercase ${
                    broadcastSession.status === 'connected' ||
                    broadcastSession.status === 'streaming'
                      ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300'
                      : broadcastSession.status === 'connecting' ||
                          broadcastSession.status === 'reconnecting'
                        ? 'border-amber-400/40 bg-amber-500/15 text-amber-300'
                        : broadcastSession.status === 'error'
                          ? 'border-red-400/40 bg-red-500/15 text-red-300'
                          : 'border-white/10 bg-[#191f25] text-slate-400 hover:text-white'
                  }`}
                >
                  {broadcastSession.status === 'streaming'
                    ? 'Streaming'
                    : broadcastSession.status === 'connected'
                      ? 'Connected'
                      : broadcastSession.status === 'reconnecting'
                        ? 'Reconnecting'
                        : broadcastSession.status === 'connecting'
                          ? 'Connecting'
                          : broadcastSession.status === 'error'
                            ? 'Check Server'
                            : 'Standby'}
                </button>
              )}
            </div>
            <span className="font-mono tabular-nums">
              {station.encoder.codec} · {station.encoder.bitrateKbps}kbps
            </span>
          </div>

          {broadcastSession &&
            (broadcastSession.status === 'connected' ||
              broadcastSession.status === 'streaming') &&
            broadcastSession.listenerUrl && (
              <div className="w-full rounded-xl bg-[#0e1318] border border-cyan-400/25 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-slate-300 font-medium truncate">
                  Listener Link Ready
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      const fullUrl =
                        typeof window !== 'undefined'
                          ? `${window.location.origin}${broadcastSession.listenerUrl}`
                          : broadcastSession.listenerUrl || '';
                      navigator.clipboard?.writeText(fullUrl).catch(() => {});
                      setCopiedLiveLink(true);
                      window.setTimeout(() => setCopiedLiveLink(false), 1500);
                    }}
                    className="px-2.5 py-1 rounded-lg bg-[#171d25] hover:bg-[#1f2732] border border-white/10 text-[11px] font-bold text-cyan-300 inline-flex items-center gap-1"
                  >
                    {copiedLiveLink ? (
                      <Check className="h-3 w-3" aria-hidden="true" />
                    ) : (
                      <Copy className="h-3 w-3" aria-hidden="true" />
                    )}
                    <span>{copiedLiveLink ? 'Copied' : 'Copy Link'}</span>
                  </button>
                  <a
                    href={broadcastSession.listenerUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-2.5 py-1 rounded-lg bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-[11px] font-bold inline-flex items-center gap-1"
                  >
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    <span>Open</span>
                  </a>
                </div>
              </div>
            )}
        </section>

        {shouldShowVideoCardOnLive && videoSession && (
          <section
            data-testid="live-screen-video-preview"
            className="rounded-2xl bg-[#12161a] border border-orange-500/35 p-3.5 flex items-center gap-3.5"
          >
            <div className="w-32 sm:w-36 aspect-video rounded-lg overflow-hidden bg-[#080b0f] border border-white/10 shrink-0">
              <canvas
                ref={liveVideoPreviewRef}
                width={320}
                height={180}
                className="w-full h-full object-cover block"
              />
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex items-center gap-2">
                <span
                  className={`h-2 w-2 rounded-full ${
                    videoSession.status === 'live'
                      ? 'bg-emerald-400 animate-pulse'
                      : 'bg-amber-400 animate-pulse'
                  }`}
                  aria-hidden="true"
                />
                <span className="text-xs font-bold text-white uppercase tracking-wider">
                  {videoSession.status === 'live'
                    ? 'Video Live'
                    : videoSession.status === 'reconnecting'
                      ? 'Video Reconnecting'
                      : 'Video Connecting'}
                </span>
              </div>
              <p className="text-xs text-cyan-300 font-medium truncate">
                {videoSession.destinations.length > 0
                  ? videoSession.destinations.map((d) => d.label).join(' · ')
                  : 'RTMP Video Relay'}
              </p>
              <p className="text-[11px] font-mono text-slate-400 tabular-nums">
                {videoSession.effectiveResolution} · {formatDuration(videoSession.durationSec)}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab('video')}
              className="min-h-[38px] px-3 rounded-xl bg-[#1b222a] hover:bg-[#232c37] border border-white/10 text-xs font-bold text-[#FF8A47] inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap"
            >
              <Video className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Video</span>
            </button>
          </section>
        )}

        {/* Mic Live & Mixer Quick Cards (Screenshot 7) */}
        <section className="grid grid-cols-2 gap-4">
          <button
            type="button"
            onClick={() =>
              onUpdateStation((prev) => ({
                ...prev,
                mixer: { ...prev.mixer, micMuted: !prev.mixer.micMuted },
              }))
            }
            className={`rounded-2xl border p-5 text-left space-y-3 transition-colors min-h-[124px] ${
              !station.mixer.micMuted
                ? 'bg-[#12161a] border-cyan-400/35 hover:border-cyan-400/60'
                : 'bg-[#12161a] border-white/[0.08] hover:border-white/20'
            }`}
          >
            <div className="flex items-center justify-between">
              <div className="h-11 w-11 rounded-full bg-[#1c2229] flex items-center justify-center">
                {station.mixer.micMuted ? (
                  <MicOff className="h-5 w-5 text-slate-400" aria-hidden="true" />
                ) : (
                  <Mic
                    className={`h-5 w-5 ${
                      liveMeters.isSpeaking ? 'text-emerald-400' : 'text-cyan-400'
                    }`}
                    aria-hidden="true"
                  />
                )}
              </div>
              {!station.mixer.micMuted && liveMeters.priorityMode === 'music-priority' && (
                <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-400/35 text-[10px] font-bold text-amber-300">
                  Ducked {liveMeters.effectiveMicLevel}%
                </span>
              )}
              {!station.mixer.micMuted && liveMeters.isSpeaking && (
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/40 text-[10px] font-bold text-emerald-300">
                  Voice Priority
                </span>
              )}
            </div>
            <div>
              <div className="text-base font-bold text-white">
                {station.mixer.micMuted ? 'Mic Muted' : 'Mic Live'}
              </div>
              <div className="text-xs text-slate-400 mt-0.5">
                {station.mixer.micMuted
                  ? 'Tap to unmute'
                  : liveMeters.micConnected
                    ? `Sound Card · ${liveMeters.effectiveMicLevel}%`
                    : `Tap to mute · ${liveMeters.effectiveMicLevel}%`}
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => onNavigateTab('mixer')}
            className="rounded-2xl bg-[#12161a] border border-white/[0.08] hover:border-cyan-400/40 p-5 text-left space-y-3 transition-colors min-h-[124px]"
          >
            <div className="flex items-center justify-between">
              <div className="h-11 w-11 rounded-full bg-[#1c2229] flex items-center justify-center">
                <Sliders className="h-5 w-5 text-cyan-400" aria-hidden="true" />
              </div>
              <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-base font-bold text-white">Mixer</span>
                <span className="text-[11px] font-mono text-cyan-300">
                  {liveMeters.clearVoiceActive
                    ? `Clear Voice ${liveMeters.effectiveMusicLevel}%`
                    : `Music ${liveMeters.effectiveMusicLevel}%`}
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-[#1c2229] overflow-hidden">
                <div
                  className={`h-full transition-all duration-150 ${
                    liveMeters.clearVoiceActive
                      ? 'bg-emerald-400'
                      : 'bg-gradient-to-r from-purple-500 to-cyan-400'
                  }`}
                  style={{ width: `${liveMeters.effectiveMusicLevel}%` }}
                />
              </div>
            </div>
          </button>
        </section>

        {/* Jingles Drawer (Overlay Sound FX & Station IDs without stopping active track) */}
        <section
          data-testid="jingles-drawer"
          className="rounded-2xl bg-[#12161a] border border-white/[0.08] overflow-hidden transition-all"
        >
          <input
            ref={jingleUploadRef}
            type="file"
            accept="audio/*"
            multiple
            onChange={handleUploadDrawerJingles}
            className="hidden"
            aria-label="Upload custom jingles or station IDs"
          />

          <div className="p-4 flex items-center justify-between gap-3">
            <button
              type="button"
              data-testid="jingles-drawer-toggle"
              aria-expanded={jinglesDrawerOpen}
              aria-controls="broadcast-jingles-drawer-panel"
              onClick={() => setJinglesDrawerOpen((v) => !v)}
              className="flex-1 flex items-center gap-3 text-left min-w-0"
            >
              <div className="h-10 w-10 rounded-xl bg-amber-500/15 border border-amber-400/30 flex items-center justify-center text-amber-300 shrink-0">
                <Sparkles className="h-5 w-5" aria-hidden="true" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-bold text-white">Jingles</span>
                  <span className="px-2 py-0.5 rounded-full bg-[#1c2229] border border-white/10 text-[10px] font-mono text-cyan-300 whitespace-nowrap">
                    {allJingles.length} FX / IDs
                  </span>
                  {activeJingleId && (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/40 text-[10px] font-bold text-emerald-300 whitespace-nowrap">
                      Playing Over Track
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-400 truncate mt-0.5">
                  Trigger short sound FX or {station.callSign} IDs without stopping current track
                </p>
              </div>
              <span className="h-9 w-9 rounded-xl bg-[#1a2028] border border-white/10 flex items-center justify-center text-slate-300 shrink-0">
                {jinglesDrawerOpen ? (
                  <ChevronUp className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-4 w-4" aria-hidden="true" />
                )}
              </span>
            </button>
          </div>

          {jinglesDrawerOpen && (
            <div
              id="broadcast-jingles-drawer-panel"
              data-testid="jingles-drawer-panel"
              className="border-t border-white/[0.08] p-4 space-y-3.5 bg-[#0e1217]"
            >
              {/* Controls Strip: Category Filters + Upload + Stop */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex p-0.5 rounded-xl bg-[#161b22] border border-white/10">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'ids', label: 'Station IDs' },
                      { id: 'fx', label: 'Sound FX' },
                      { id: 'custom', label: 'Custom' },
                    ] as const
                  ).map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setJingleFilter(cat.id)}
                      className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition-colors whitespace-nowrap ${
                        jingleFilter === cat.id
                          ? 'bg-cyan-400 text-slate-950'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {cat.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => jingleUploadRef.current?.click()}
                    className="min-h-[34px] px-3 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-[11px] font-bold inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Upload ID / FX</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      studioAudio.stopJingle();
                      setActiveJingleId(null);
                    }}
                    className="min-h-[34px] px-3 rounded-xl bg-[#1a2028] hover:bg-[#232b34] border border-white/10 text-[11px] font-semibold text-slate-200 inline-flex items-center gap-1"
                  >
                    <Square className="h-3 w-3 fill-current" aria-hidden="true" />
                    <span>Stop</span>
                  </button>
                </div>
              </div>

              {/* Jingle Overlay Level Slider */}
              <div className="flex items-center gap-3 rounded-xl bg-[#131820] border border-white/[0.06] px-3 py-2">
                <Volume2 className="h-4 w-4 text-amber-300 shrink-0" aria-hidden="true" />
                <label htmlFor="drawer-jingle-vol" className="text-[11px] font-semibold text-slate-300 whitespace-nowrap">
                  Overlay Level
                </label>
                <input
                  id="drawer-jingle-vol"
                  type="range"
                  min={10}
                  max={100}
                  value={station.mixer.jingleLevel}
                  onChange={(e) =>
                    onUpdateStation((prev) => ({
                      ...prev,
                      mixer: { ...prev.mixer, jingleLevel: Number(e.target.value) },
                    }))
                  }
                  className="flex-1 accent-cyan-400 h-1.5"
                />
                <span className="text-xs font-mono tabular-nums text-cyan-300 w-9 text-right">
                  {station.mixer.jingleLevel}%
                </span>
              </div>

              {/* Quick-Trigger Pads Grid */}
              {filteredJingles.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-400">
                  No custom jingles uploaded yet. Tap &ldquo;Upload ID / FX&rdquo; to add MP3, WAV, or M4A drops.
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  {filteredJingles.map((pad) => {
                    const globalIdx = Math.max(
                      0,
                      allJingles.findIndex((p) => p.id === pad.id)
                    );
                    const isPlaying = activeJingleId === pad.id;
                    const padLabel =
                      pad.id === 'jingle-4' ? `${station.callSign} ID` : pad.label;
                    const badgeText = pad.isCustom
                      ? 'CUSTOM'
                      : isStationIdPad(pad)
                        ? 'STATION ID'
                        : 'FX';
                    return (
                      <div
                        key={pad.id}
                        className={`relative rounded-xl border transition-transform ${
                          pad.gradient
                            ? `bg-gradient-to-b ${pad.gradient} border-white/25 text-white`
                            : 'bg-[#171c23] border-white/10 text-slate-200 hover:border-cyan-400/45'
                        } ${isPlaying ? 'ring-2 ring-cyan-300 scale-[0.98]' : ''}`}
                      >
                        <button
                          type="button"
                          data-testid={`jingle-pad-${pad.id}`}
                          aria-label={`Play jingle ${padLabel}`}
                          onClick={() => handleTriggerJingle(pad, globalIdx)}
                          className="w-full min-h-[72px] p-2.5 flex flex-col items-start justify-between gap-1 text-left"
                        >
                          <div className="w-full flex items-center justify-between gap-1">
                            <span className="text-[9px] font-mono font-bold uppercase tracking-wider opacity-80">
                              {badgeText}
                            </span>
                            {isPlaying && (
                              <Volume2 className="h-3.5 w-3.5 text-cyan-200 shrink-0" aria-hidden="true" />
                            )}
                          </div>
                          <span className="text-xs font-bold leading-tight line-clamp-2 break-words">
                            {padLabel}
                          </span>
                        </button>

                        {pad.isCustom && pad.id.startsWith('jingle-custom-') && (
                          <button
                            type="button"
                            aria-label={`Remove custom jingle ${pad.label}`}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              handleDeleteCustomJingle(pad.id);
                            }}
                            className="absolute top-1.5 right-1.5 h-5 w-5 rounded-md bg-black/45 hover:bg-red-500/80 text-slate-200 flex items-center justify-center"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      {/* Right / Currently Playing & Up Next Column */}
      <div className="lg:col-span-6 space-y-5">
        {/* CURRENTLY PLAYING Card (Screenshot 1) */}
        <section className="space-y-2.5">
          <h2 className="text-xs font-semibold tracking-wider text-slate-400 uppercase px-1">
            CURRENTLY PLAYING
          </h2>
          <div className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 space-y-5">
            <div className="flex items-center gap-4">
              <div className="h-16 w-16 rounded-xl bg-[#1e252c] border border-white/[0.06] flex items-center justify-center shrink-0">
                <Disc3
                  className={`h-7 w-7 text-cyan-400 ${deckPlaying ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-lg font-bold text-white truncate">
                  {autoPlayingJingleLabel
                    ? `Jingle Break: ${autoPlayingJingleLabel}`
                    : currentTrack
                      ? currentTrack.title
                      : 'No Track Playing'}
                </div>
                <div className="text-sm font-semibold text-cyan-400 truncate mt-0.5">
                  {autoPlayingJingleLabel
                    ? 'Playing loaded jingle between tracks'
                    : currentTrack
                      ? currentTrack.artist
                      : 'Add a song below to play'}
                </div>
              </div>
              {!currentTrack && onAddTracksAndPlay && (
                <label className="min-h-[40px] px-3.5 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0">
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Add Song</span>
                  <input
                    type="file"
                    accept="audio/*"
                    multiple
                    className="sr-only"
                    onChange={(e) => {
                      const files = e.target.files;
                      if (!files || files.length === 0) return;
                      const targetPl = station.playlists[0]?.id || '';
                      const added: TrackItem[] = Array.from(files).map((file, idx) => {
                        const id = `tr-${Date.now()}-${idx}`;
                        const normalizedBlob = normalizeAudioFileBlob(file);
                        const objectUrl = URL.createObjectURL(normalizedBlob);
                        saveTrackAudioBlob(id, normalizedBlob).catch(() => {});
                        const probe = new Audio();
                        probe.preload = 'metadata';
                        probe.src = objectUrl;
                        probe.onloadedmetadata = () => {
                          if (Number.isFinite(probe.duration) && probe.duration > 0) {
                            const detectedSec = Math.max(1, Math.round(probe.duration));
                            onUpdateStation((prev) => ({
                              ...prev,
                              tracks: prev.tracks.map((tr) =>
                                tr.id === id ? { ...tr, durationSec: detectedSec } : tr
                              ),
                            }));
                          }
                        };
                        return {
                          id,
                          title: file.name.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' '),
                          artist: 'Uploaded Audio',
                          album: 'AutoDJ Crate',
                          durationSec: 204,
                          bpm: 108,
                          genre: 'Broadcast Audio',
                          playlistId: targetPl,
                          plays: 0,
                          audioUrl: objectUrl,
                        };
                      });
                      onAddTracksAndPlay(added, true);
                      e.target.value = '';
                    }}
                  />
                </label>
              )}
            </div>

            <div className="flex items-center justify-between px-2">
              <button
                type="button"
                onClick={onToggleLoopTrack}
                aria-label="Toggle track repeat"
                aria-pressed={loopTrack}
                className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full transition-colors ${
                  loopTrack ? 'text-cyan-400 bg-cyan-500/15' : 'text-slate-400 hover:text-white'
                }`}
              >
                <Repeat className="h-5 w-5" />
              </button>

              <button
                type="button"
                onClick={onToggleDeckPlay}
                aria-label={deckPlaying ? 'Pause deck playback' : 'Play deck playback'}
                className="h-16 w-16 rounded-full bg-[#133b42] hover:bg-[#194c55] border border-cyan-400/30 flex items-center justify-center text-white transition-transform active:scale-95"
              >
                {deckPlaying ? (
                  <Pause className="h-7 w-7 fill-current" />
                ) : (
                  <Play className="h-7 w-7 fill-current ml-0.5" />
                )}
              </button>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={onSkipNextTrack}
                  aria-label="Skip to next track"
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-slate-200 hover:text-cyan-400"
                >
                  <SkipForward className="h-5 w-5 fill-current" />
                </button>
                <button
                  type="button"
                  onClick={() => onNavigateTab('tracks')}
                  aria-label="Open track library"
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-slate-200 hover:text-cyan-400"
                >
                  <ListPlus className="h-5 w-5" />
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs font-mono tabular-nums text-slate-400">
                <span>{formatDuration(deckElapsedSec)}</span>
                <span>{currentTrack ? formatDuration(currentTrack.durationSec) : '00:00'}</span>
              </div>
              <input
                type="range"
                aria-label="Track playback position"
                min={0}
                max={currentTrack?.durationSec || 100}
                value={deckElapsedSec}
                onChange={(e) => onSeekDeck(Number(e.target.value))}
                className="w-full accent-cyan-400 h-1.5 bg-[#1e252c] rounded-lg cursor-pointer"
                style={{
                  background: `linear-gradient(to right, #00E5FF ${progressRatio * 100}%, #1e252c ${
                    progressRatio * 100
                  }%)`,
                }}
              />
            </div>

            {/* AutoDJ Playback Controls: Shuffle Audio & Play Loaded Jingles After 3 Songs */}
            <div className="pt-3 border-t border-white/[0.08] space-y-2.5">
              <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <span>AutoDJ Controls</span>
                {station.autoJinglesAfterThreeSongs && (
                  <span className="font-mono text-cyan-300 normal-case">
                    {autoDjSongsCompleted}/3 songs · {loadedJingles.length} loaded
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  data-testid="autodj-shuffle-btn"
                  aria-pressed={Boolean(station.shuffleAudio)}
                  onClick={() =>
                    onUpdateStation((prev) => ({
                      ...prev,
                      shuffleAudio: !prev.shuffleAudio,
                    }))
                  }
                  className={`min-h-[44px] px-3.5 py-2 rounded-xl border text-left flex items-center gap-2.5 transition-colors ${
                    station.shuffleAudio
                      ? 'border-sky-400/55 bg-sky-500/15 text-white'
                      : 'border-white/10 bg-[#171c22] hover:border-white/25 text-slate-300'
                  }`}
                >
                  <span
                    className={`h-5 w-5 rounded flex items-center justify-center shrink-0 transition-colors ${
                      station.shuffleAudio
                        ? 'bg-[#38A9DB] text-white'
                        : 'border border-slate-500 bg-[#0e1217]'
                    }`}
                    aria-hidden="true"
                  >
                    {station.shuffleAudio && <Check className="h-3.5 w-3.5 stroke-[3]" />}
                  </span>
                  <Shuffle
                    className={`h-4 w-4 shrink-0 ${
                      station.shuffleAudio ? 'text-sky-300' : 'text-slate-400'
                    }`}
                    aria-hidden="true"
                  />
                  <span className="text-xs font-bold leading-tight">Shuffle Audio</span>
                </button>

                <button
                  type="button"
                  data-testid="autodj-auto-jingles-btn"
                  aria-pressed={Boolean(station.autoJinglesAfterThreeSongs)}
                  onClick={() =>
                    onUpdateStation((prev) => ({
                      ...prev,
                      autoJinglesAfterThreeSongs: !prev.autoJinglesAfterThreeSongs,
                    }))
                  }
                  className={`min-h-[44px] px-3.5 py-2 rounded-xl border text-left flex items-center gap-2.5 transition-colors ${
                    station.autoJinglesAfterThreeSongs
                      ? 'border-amber-400/55 bg-amber-500/15 text-white'
                      : 'border-white/10 bg-[#171c22] hover:border-white/25 text-slate-300'
                  }`}
                >
                  <span
                    className={`h-5 w-5 rounded flex items-center justify-center shrink-0 transition-colors ${
                      station.autoJinglesAfterThreeSongs
                        ? 'bg-amber-400 text-slate-950'
                        : 'border border-slate-500 bg-[#0e1217]'
                    }`}
                    aria-hidden="true"
                  >
                    {station.autoJinglesAfterThreeSongs && (
                      <Check className="h-3.5 w-3.5 stroke-[3]" />
                    )}
                  </span>
                  <Sparkles
                    className={`h-4 w-4 shrink-0 ${
                      station.autoJinglesAfterThreeSongs ? 'text-amber-300' : 'text-slate-400'
                    }`}
                    aria-hidden="true"
                  />
                  <span className="text-xs font-bold leading-tight">
                    Auto Jingles After 3 Songs
                  </span>
                </button>
              </div>

              {station.autoJinglesAfterThreeSongs && loadedJingles.length === 0 && (
                <div className="rounded-xl bg-amber-500/10 border border-amber-400/30 px-3 py-2 flex items-center justify-between gap-2 text-[11px] text-amber-200">
                  <span>Upload audio files in Jingles to play them automatically after 3 songs.</span>
                  <button
                    type="button"
                    onClick={() => setJinglesDrawerOpen(true)}
                    className="px-2.5 py-1 rounded-lg bg-amber-400 text-slate-950 font-bold shrink-0 whitespace-nowrap"
                  >
                    Load Jingles
                  </button>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* UP NEXT Card (Screenshot 7) */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-xs font-semibold tracking-wider text-slate-400 uppercase">
              UP NEXT
            </h2>
            <span className="text-xs text-slate-400">
              Failover Playlist: {activeAutoDjPlaylist?.name || 'AutoDJ'}
            </span>
          </div>

          <div className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-4 space-y-3">
            {upNextTracks.length > 0 && (
              <div className="space-y-2">
                {upNextTracks.map((tr, qIdx) => {
                  const globalIdx = tracks.findIndex((t) => t.id === tr.id);
                  return (
                    <button
                      key={tr.id}
                      type="button"
                      onClick={() =>
                        onPlayTrackIndex(
                          Math.max(0, globalIdx),
                          station.upNextIds.slice(qIdx + 1)
                        )
                      }
                      className="w-full text-left flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl bg-[#181d23] hover:border-cyan-400/35 border border-white/[0.05] transition-colors"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Play className="h-3.5 w-3.5 text-cyan-400 shrink-0" aria-hidden="true" />
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-white truncate">{tr.title}</div>
                          <div className="text-xs text-slate-400 truncate">{tr.artist}</div>
                        </div>
                      </div>
                      <span className="font-mono tabular-nums text-xs text-slate-400 shrink-0">
                        {formatDuration(tr.durationSec)}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            <button
              type="button"
              onClick={() => onNavigateTab('tracks')}
              className="w-full min-h-[48px] rounded-xl border border-white/10 bg-[#161b21] hover:border-cyan-400/40 text-cyan-400 font-semibold text-sm flex items-center justify-center gap-2 transition-colors"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Add Track to Queue</span>
            </button>
          </div>
        </section>
      </div>
    </div>
  );
};
