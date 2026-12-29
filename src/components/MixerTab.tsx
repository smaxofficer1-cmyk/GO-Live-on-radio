import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ExternalLink,
  Grid,
  Headphones,
  Lock,
  Mic,
  Music,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Settings,
  Sliders,
  Unlock,
  Usb,
} from 'lucide-react';
import type { MixerState, StationProfile } from '../types/studio';
import { studioAudio, type LiveStudioMeters } from '../utils/audioEngine';
import {
  computeLedSegmentCount,
  deriveMonitorSourceFromChannels,
  resolveChannelSourceSelection,
  type AudioDeviceInfoLite,
  type ChannelSourceMode,
} from '../utils/duckingLogic';
import { RotaryKnob } from './RotaryKnob';
import { JinglePadsModal } from './JinglePadsModal';

interface MixerTabProps {
  station: StationProfile;
  deckPlaying: boolean;
  liveMeters: LiveStudioMeters;
  onRefreshMeters: () => void;
  onToggleDeckPlay: () => void;
  onSetDeckPlaying?: (shouldPlay: boolean, mixerOverride?: MixerState) => void;
  onUpdateStation: (updater: (prev: StationProfile) => StationProfile) => void;
}

const EQ_FREQS = ['31', '62', '125', '250', '500', '1k', '2k', '4k', '8k', '16k'];

const EQ_PRESETS: Record<string, number[]> = {
  Normal: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  Classical: [4, 3, 2, 0, -1, -1, 0, 2, 3, 4],
  Dance: [6, 5, 2, 0, -1, 1, 3, 4, 5, 4],
  Afrobeats: [5, 4, 2, 1, 0, 2, 3, 2, 3, 4],
  Podcast: [-4, -2, 0, 2, 4, 4, 3, 1, 0, -2],
};

export const MixerTab: React.FC<MixerTabProps> = ({
  station,
  deckPlaying,
  liveMeters,
  onRefreshMeters,
  onToggleDeckPlay,
  onSetDeckPlaying,
  onUpdateStation,
}) => {
  const [jingleModalOpen, setJingleModalOpen] = useState(false);
  const [audioInputs, setAudioInputs] = useState<AudioDeviceInfoLite[]>([]);
  const [audioOutputs, setAudioOutputs] = useState<AudioDeviceInfoLite[]>([]);
  const [hardwareDetected, setHardwareDetected] = useState(false);
  const [soundCardNotice, setSoundCardNotice] = useState<{
    message: string;
    steps?: string[];
    permissionBlocked?: boolean;
    inIframe?: boolean;
    isStandalonePwa?: boolean;
  } | null>(null);
  const [manualSpeak, setManualSpeak] = useState(() => studioAudio.getManualSpeak());

  const mixer = station.mixer;
  const currentTrack =
    station.tracks[station.currentTrackIndex % Math.max(1, station.tracks.length)];

  const refreshDevices = async () => {
    const info = await studioAudio.enumerateSoundCardDevices();
    setAudioInputs(info.inputs);
    setAudioOutputs(info.outputs);
    setHardwareDetected(info.isHardwareDetected);
    return info;
  };

  useEffect(() => {
    refreshDevices();
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.addEventListener) return;
    const onChange = () => {
      refreshDevices();
    };
    navigator.mediaDevices.addEventListener('devicechange', onChange);
    return () => navigator.mediaDevices.removeEventListener('devicechange', onChange);
  }, []);

  const updateMixer = (patch: Partial<MixerState>) => {
    onUpdateStation((prev) => ({
      ...prev,
      mixer: { ...prev.mixer, ...patch },
    }));
  };

  const handleConnectSoundCard = async () => {
    if (liveMeters.micConnected) {
      studioAudio.disconnectSoundCardMic();
      setSoundCardNotice({ message: 'Disconnected Live Sound Card mic input.' });
      onRefreshMeters();
      return;
    }
    const res = await studioAudio.connectSoundCardMic(
      mixer.soundCardInputId || undefined,
      Boolean(mixer.noiseFilter || (mixer.denoiseEnabled ?? true))
    );
    await refreshDevices();
    if (res.connected) {
      setSoundCardNotice({
        message: `Connected Live Sound Card input: ${res.label} (44.1 kHz / 16-bit)`,
      });
      updateMixer({ micActive: true, micMuted: false });
    } else {
      setSoundCardNotice({
        message: res.error || 'Could not open audio input device.',
        steps: res.steps,
        permissionBlocked: res.permissionBlocked,
        inIframe: res.inIframe,
        isStandalonePwa: res.isStandalonePwa,
      });
    }
    onRefreshMeters();
  };

  const handleToggleManualSpeak = () => {
    const next = !manualSpeak;
    setManualSpeak(next);
    studioAudio.setManualSpeak(next);
    if (next && (!mixer.micActive || mixer.micMuted)) {
      updateMixer({
        micActive: true,
        micMuted: false,
        monitorSource: deriveMonitorSourceFromChannels(
          mixer.musicActive,
          true,
          false,
          mixer.monitorSource
        ),
      });
    }
    onRefreshMeters();
  };

  const handleSelectChannelSource = async (src: ChannelSourceMode) => {
    const resolved = resolveChannelSourceSelection(src);
    if (!resolved.micActive && manualSpeak) {
      setManualSpeak(false);
      studioAudio.setManualSpeak(false);
    }

    let routedOutputId = mixer.soundCardOutputId;
    let headsetLabel = mixer.headsetOutputLabel;

    if (src === 'Headset') {
      const routeInfo = await studioAudio.detectAndRouteHeadset(
        mixer.soundCardInputId || undefined,
        mixer.soundCardOutputId || undefined
      );
      await refreshDevices();
      if (routeInfo.routedOutputId) {
        routedOutputId = routeInfo.routedOutputId;
      }
      headsetLabel = routeInfo.routedOutputLabel;
    }

    const nextMixer: MixerState = {
      ...mixer,
      monitorSource: resolved.monitorSource,
      musicActive: resolved.musicActive,
      micActive: resolved.micActive,
      micMuted: resolved.micMuted,
      monitorEnabled:
        typeof resolved.monitorEnabled === 'boolean'
          ? resolved.monitorEnabled
          : mixer.monitorEnabled,
      soundCardOutputId: routedOutputId,
      headsetOutputLabel: headsetLabel,
    };
    updateMixer({
      monitorSource: resolved.monitorSource,
      musicActive: resolved.musicActive,
      micActive: resolved.micActive,
      micMuted: resolved.micMuted,
      ...(typeof resolved.monitorEnabled === 'boolean'
        ? { monitorEnabled: resolved.monitorEnabled }
        : {}),
      ...(routedOutputId !== mixer.soundCardOutputId
        ? { soundCardOutputId: routedOutputId }
        : {}),
      ...(headsetLabel ? { headsetOutputLabel: headsetLabel } : {}),
    });
    onSetDeckPlaying?.(resolved.shouldPlayMusicDeck, nextMixer);
    onRefreshMeters();
  };

  const applyF998Mode = (
    mode: NonNullable<MixerState['soundCardMode']>
  ) => {
    if (mode === 'PRO') {
      updateMixer({
        soundCardMode: 'PRO',
        eqEnabled: true,
        eqPreset: 'Normal',
        eqBands: [1, 1, 0, 1, 2, 3, 3, 2, 1, 1],
        reverbOn: true,
        reverb: 28,
        clarityMode: 'Vocal',
      });
    } else if (mode === 'POP') {
      updateMixer({
        soundCardMode: 'POP',
        eqEnabled: true,
        eqPreset: 'Dance',
        eqBands: [4, 3, 1, 0, 1, 2, 3, 3, 4, 3],
        reverbOn: true,
        reverb: 38,
        clarityMode: 'Vocal',
      });
    } else if (mode === 'MC') {
      updateMixer({
        soundCardMode: 'MC',
        eqEnabled: true,
        eqPreset: 'Podcast',
        eqBands: [-2, 0, 2, 3, 4, 4, 3, 2, 1, 0],
        reverbOn: true,
        reverb: 45,
        autoDucking: true,
        clarityMode: 'Voice',
      });
    } else if (mode === 'Recording studio') {
      updateMixer({
        soundCardMode: 'Recording studio',
        eqEnabled: true,
        eqPreset: 'Normal',
        eqBands: [0, 0, 0, 1, 1, 2, 2, 1, 1, 0],
        reverbOn: false,
        reverb: 10,
        noiseFilter: true,
        clarityMode: 'Vocal',
      });
    }
  };

  const toggleLock = (key: string) => {
    updateMixer({
      locks: { ...mixer.locks, [key]: !mixer.locks[key] },
    });
  };

  const handlePresetSelect = (presetName: string) => {
    const bands = EQ_PRESETS[presetName] || EQ_PRESETS.Normal;
    updateMixer({ eqPreset: presetName, eqBands: [...bands] });
  };

  const handleEqBandChange = (idx: number, val: number) => {
    const next = [...mixer.eqBands];
    next[idx] = val;
    updateMixer({ eqBands: next, eqPreset: 'Custom' });
  };

  const micLitCount = computeLedSegmentCount(liveMeters.micRms, 20);
  const musicLitCount = computeLedSegmentCount(liveMeters.musicRms, 20);

  return (
    <div className="space-y-5">
      {/* MASTER CONSOLE Header Card (Screenshot 6) */}
      <section className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-white">MASTER CONSOLE</h2>
          <p className="text-xs font-semibold tracking-widest text-cyan-400 uppercase mt-0.5">
            PRO AUDIO ENGINE
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={onToggleDeckPlay}
            aria-label={deckPlaying ? 'Pause current deck track' : 'Play current deck track'}
            className="flex items-center gap-2.5 px-3.5 py-2 rounded-xl bg-[#171c22] hover:border-cyan-400/40 border border-white/[0.08] transition-colors"
          >
            {deckPlaying ? (
              <Pause className="h-4 w-4 text-cyan-400 shrink-0 fill-current" aria-hidden="true" />
            ) : (
              <Play className="h-4 w-4 text-cyan-400 shrink-0 fill-current" aria-hidden="true" />
            )}
            <div className="text-xs text-left">
              <span className="text-cyan-400 font-semibold mr-1.5">
                {deckPlaying ? 'PLAYING:' : 'DECK READY:'}
              </span>
              <span className="text-white font-medium">
                {currentTrack ? `${currentTrack.title} — ${currentTrack.artist}` : 'No Track Selected'}
              </span>
            </div>
          </button>

          <span
            className={`px-3 py-2 rounded-xl border text-xs font-bold tracking-wider whitespace-nowrap ${
              station.isLiveOnAir
                ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300'
                : 'border-white/10 bg-[#171c22] text-slate-400'
            }`}
          >
            {station.isLiveOnAir ? 'ON AIR' : 'OFFLINE'}
          </span>
        </div>
      </section>

      {/* F998 Live Sound Card & Bidirectional Voice-Over Strip */}
      <section className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div
              className={`h-10 w-10 rounded-xl flex items-center justify-center border shrink-0 ${
                liveMeters.micConnected || hardwareDetected
                  ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300'
                  : 'bg-[#171c22] border-white/10 text-cyan-400'
              }`}
            >
              <Usb className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-bold text-white">
                  LIVE SOUND CARD · F998 / USB OTG
                </h3>
                <span className="px-2 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-400/30 text-[10px] font-mono text-cyan-300">
                  44.1 kHz · 16-bit
                </span>
                {(liveMeters.micConnected || hardwareDetected) && (
                  <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-[10px] font-bold text-emerald-300">
                    {liveMeters.micConnected ? 'LIVE INPUT ACTIVE' : 'HARDWARE READY'}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                {liveMeters.micConnected
                  ? `Receiving live mic audio from ${liveMeters.micDeviceLabel || 'Sound Card'}`
                  : 'Plug in your F998 Live Sound Card via USB/OTG or tap Speak on Mic for Voice Over priority.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleToggleManualSpeak}
              aria-pressed={manualSpeak}
              className={`min-h-[42px] px-3.5 rounded-xl text-xs font-bold border inline-flex items-center gap-2 transition-colors whitespace-nowrap ${
                manualSpeak || liveMeters.isSpeaking
                  ? 'bg-emerald-400 text-slate-950 border-emerald-300 shadow-[0_0_14px_rgba(52,211,153,0.4)]'
                  : 'bg-[#171c22] text-slate-200 border-white/10 hover:border-cyan-400/40'
              }`}
            >
              <Radio className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {manualSpeak
                  ? 'Speaking on Mic (Tap to Release)'
                  : liveMeters.isSpeaking
                    ? 'Mic Voice Detected'
                    : 'Speak on Mic (Voice Over)'}
              </span>
            </button>

            <button
              type="button"
              onClick={handleConnectSoundCard}
              className={`min-h-[42px] px-3.5 rounded-xl text-xs font-bold border inline-flex items-center gap-2 transition-colors whitespace-nowrap ${
                liveMeters.micConnected
                  ? 'bg-red-500/20 text-red-200 border-red-400/40'
                  : 'bg-cyan-400 text-slate-950 border-cyan-300 hover:bg-cyan-300'
              }`}
            >
              <Mic className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{liveMeters.micConnected ? 'Disconnect Sound Card' : 'Connect Sound Card'}</span>
            </button>

            <button
              type="button"
              aria-label="Refresh connected sound cards"
              onClick={async () => {
                const info = await refreshDevices();
                setSoundCardNotice({
                  message: info.isHardwareDetected
                    ? `Detected Sound Card: ${info.hardwareLabel}`
                    : `Scanned audio hardware: ${info.inputs.length} input(s), ${info.outputs.length} output(s).`,
                });
              }}
              className="min-h-[42px] px-3 rounded-xl text-xs font-semibold border border-white/10 bg-[#171c22] text-slate-200 hover:border-cyan-400/40 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <RefreshCw className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 pt-1">
          <div className="md:col-span-4">
            <label htmlFor="sc-input-select" className="block text-[11px] font-semibold text-slate-400 mb-1">
              Sound Card / Mic Input
            </label>
            <select
              id="sc-input-select"
              value={mixer.soundCardInputId || ''}
              onChange={(e) => {
                const devId = e.target.value;
                updateMixer({ soundCardInputId: devId });
                if (liveMeters.micConnected) {
                  studioAudio
                    .connectSoundCardMic(
                      devId || undefined,
                      Boolean(mixer.noiseFilter || (mixer.denoiseEnabled ?? true))
                    )
                    .then(() => {
                      onRefreshMeters();
                    });
                }
              }}
              className="w-full min-h-[40px] rounded-xl bg-[#0b0e12] border border-white/10 px-3 text-xs text-white"
            >
              <option value="">Auto-detect (F998 / Default Mic)</option>
              {audioInputs.map((dev, i) => (
                <option key={dev.deviceId || i} value={dev.deviceId}>
                  {dev.label || `Audio Input ${i + 1}`}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-4">
            <label htmlFor="sc-output-select" className="block text-[11px] font-semibold text-slate-400 mb-1">
              Sound Card / Monitor Output
            </label>
            <select
              id="sc-output-select"
              value={mixer.soundCardOutputId || ''}
              onChange={(e) => {
                const devId = e.target.value;
                updateMixer({ soundCardOutputId: devId });
                studioAudio.setOutputDevice(devId);
              }}
              className="w-full min-h-[40px] rounded-xl bg-[#0b0e12] border border-white/10 px-3 text-xs text-white"
            >
              <option value="">System Default Output</option>
              {audioOutputs.map((dev, i) => (
                <option key={dev.deviceId || i} value={dev.deviceId}>
                  {dev.label || `Audio Output ${i + 1}`}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-4">
            <span className="block text-[11px] font-semibold text-slate-400 mb-1">
              F998 Sound Card Mode
            </span>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
              {(['PRO', 'POP', 'MC', 'Recording studio'] as const).map((mode) => {
                const active = (mixer.soundCardMode || 'PRO') === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => applyF998Mode(mode)}
                    className={`min-h-[40px] px-2 rounded-lg text-xs font-bold border whitespace-nowrap transition-colors ${
                      active
                        ? 'bg-cyan-400 text-slate-950 border-cyan-300'
                        : 'bg-[#0b0e12] text-slate-300 border-white/10 hover:border-cyan-400/40'
                    }`}
                  >
                    {mode === 'Recording studio' ? 'Studio' : mode}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {soundCardNotice && (
          <div
            role="status"
            className={`rounded-xl border px-3.5 py-3 text-xs space-y-2.5 ${
              soundCardNotice.permissionBlocked
                ? 'bg-amber-500/10 border-amber-400/35 text-amber-200'
                : 'bg-[#0d1f23] border-cyan-400/25 text-cyan-200'
            }`}
          >
            <p className="leading-relaxed font-semibold">{soundCardNotice.message}</p>
            {soundCardNotice.steps && soundCardNotice.steps.length > 0 && (
              <ol className="list-decimal list-inside space-y-1 text-[11px] text-amber-100/90">
                {soundCardNotice.steps.map((step, idx) => (
                  <li key={idx}>{step}</li>
                ))}
              </ol>
            )}
            <div className="flex flex-wrap items-center gap-2">
              {(soundCardNotice.permissionBlocked || (soundCardNotice.steps?.length ?? 0) > 0) && (
                <button
                  type="button"
                  onClick={handleConnectSoundCard}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-400 text-slate-950 font-bold hover:bg-cyan-300"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Retry Mic Access</span>
                </button>
              )}
              {(soundCardNotice.inIframe || soundCardNotice.isStandalonePwa) &&
                typeof window !== 'undefined' && (
                  <a
                    href={window.location.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-400 text-slate-950 font-bold hover:bg-amber-300"
                  >
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Open App in Browser Tab</span>
                  </a>
                )}
            </div>
          </div>
        )}
      </section>

      {/* Row 1: Monitoring + Pro Broadcast FX + Channel Faders */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Monitoring & Pro Broadcast FX (Screenshots 6, 9) */}
        <div className="lg:col-span-5 space-y-5">
          <section className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-cyan-400 font-bold text-sm tracking-wide">
                <Settings className="h-4 w-4" aria-hidden="true" />
                <span>MONITORING</span>
              </div>
              <button
                type="button"
                onClick={() => updateMixer({ monitorEnabled: !mixer.monitorEnabled })}
                className={`px-2.5 py-1 rounded text-xs font-semibold border whitespace-nowrap ${
                  mixer.monitorEnabled
                    ? 'border-cyan-400/40 bg-cyan-500/15 text-cyan-300'
                    : 'border-white/10 text-slate-400'
                }`}
              >
                {mixer.monitorEnabled ? 'ON' : 'OFF'}
              </button>
            </div>

            <div className="flex items-center gap-3">
              <label htmlFor="monitor-level" className="text-sm text-slate-300 whitespace-nowrap">
                Level
              </label>
              <input
                id="monitor-level"
                type="range"
                min={0}
                max={100}
                value={mixer.monitorLevel}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  updateMixer({ monitorLevel: val });
                }}
                className="flex-1 accent-cyan-400 h-2 bg-[#1c2229] rounded-lg cursor-pointer"
              />
              <span className="font-mono tabular-nums text-sm font-semibold text-white w-10 text-right">
                {mixer.monitorLevel}%
              </span>
            </div>

            <div className="rounded-xl bg-[#2a1f10] border border-amber-500/25 p-3.5 flex items-start gap-2.5 text-xs text-amber-300">
              <Headphones className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>Use headphones for the best stream quality and avoid echo</span>
            </div>

            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="block text-xs font-semibold tracking-wider text-slate-400 uppercase">
                  MONITOR SOURCE
                </span>
                <span className="text-[11px] font-medium text-cyan-300 text-right">
                  {mixer.monitorSource === 'Music'
                    ? 'Music only · Mic stopped'
                    : mixer.monitorSource === 'Mic'
                      ? 'Mic only · Music stopped'
                      : mixer.monitorSource === 'Headset'
                        ? `Headset · ${mixer.monitorEnabled ? 'Monitor ON' : 'Monitor OFF'}`
                        : 'Both playing'}
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1.5 sm:gap-2">
                {(['Music', 'Mic', 'Both', 'Headset'] as const).map((src) => {
                  const active = mixer.monitorSource === src;
                  return (
                    <button
                      key={src}
                      type="button"
                      data-testid={`monitor-source-${src.toLowerCase()}`}
                      aria-pressed={active}
                      onClick={() => handleSelectChannelSource(src)}
                      className={`min-h-[44px] px-1 sm:px-2 rounded-xl text-[11px] sm:text-xs font-semibold border transition-colors whitespace-nowrap inline-flex items-center justify-center gap-1 ${
                        active
                          ? 'bg-cyan-400 text-slate-950 border-cyan-300'
                          : 'bg-[#171c22] text-slate-300 border-white/10 hover:text-white'
                      }`}
                    >
                      {src === 'Headset' && (
                        <Headphones className="h-3 w-3 sm:h-3.5 sm:w-3.5 shrink-0" aria-hidden="true" />
                      )}
                      <span>{src}</span>
                    </button>
                  );
                })}
              </div>

              {mixer.monitorSource === 'Headset' && (
                <div
                  data-testid="headset-control-panel"
                  className="rounded-xl bg-[#0d1920] border border-cyan-400/25 p-3 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Headphones className="h-3.5 w-3.5 text-cyan-400 shrink-0" aria-hidden="true" />
                      <span className="text-xs font-bold text-white truncate">
                        Headset Output{mixer.headsetOutputLabel ? ` · ${mixer.headsetOutputLabel}` : ''}
                      </span>
                    </div>
                    <button
                      type="button"
                      data-testid="headset-monitor-toggle"
                      onClick={() => updateMixer({ monitorEnabled: !mixer.monitorEnabled })}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border whitespace-nowrap ${
                        mixer.monitorEnabled
                          ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-300'
                          : 'bg-[#171c22] border-white/10 text-slate-400'
                      }`}
                    >
                      {mixer.monitorEnabled ? 'Headset Audio ON' : 'Headset Audio OFF'}
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <select
                      id="headset-output-select"
                      aria-label="Headset output device"
                      value={mixer.soundCardOutputId || ''}
                      onChange={(e) => {
                        const devId = e.target.value;
                        const selected = audioOutputs.find((d) => d.deviceId === devId);
                        updateMixer({
                          soundCardOutputId: devId,
                          headsetOutputLabel: selected?.label || 'System Default Headset',
                        });
                        studioAudio.setOutputDevice(devId);
                      }}
                      className="w-full min-h-[36px] rounded-lg bg-[#090d12] border border-white/10 px-2.5 text-[11px] text-white"
                    >
                      <option value="">Auto Headset / Default Output</option>
                      {audioOutputs.map((dev, i) => (
                        <option key={dev.deviceId || i} value={dev.deviceId}>
                          {dev.label || `Headset Output ${i + 1}`}
                        </option>
                      ))}
                    </select>

                    <button
                      type="button"
                      data-testid="headset-mic-cue-toggle"
                      onClick={() => {
                        const nextMicActive = !(mixer.micActive && !mixer.micMuted);
                        updateMixer({
                          micActive: nextMicActive,
                          micMuted: !nextMicActive,
                          monitorSource: 'Headset',
                        });
                      }}
                      className={`min-h-[36px] px-3 rounded-lg text-[11px] font-semibold border whitespace-nowrap ${
                        mixer.micActive && !mixer.micMuted
                          ? 'bg-cyan-500/15 border-cyan-400/35 text-cyan-200'
                          : 'bg-[#171c22] border-white/10 text-slate-400'
                      }`}
                    >
                      {mixer.micActive && !mixer.micMuted
                        ? 'Mic in Headset: Active'
                        : 'Mic in Headset: Muted'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* Pro Broadcast FX (Screenshot 9) */}
          <section className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 space-y-3">
            <h3 className="text-sm font-bold text-cyan-400">Pro Broadcast FX</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-2.5">
              {[
                { key: 'autoDucking' as const, label: 'Auto Ducking', defaultVal: true },
                { key: 'compressorEnabled' as const, label: 'Broadcast Compressor', defaultVal: true },
                { key: 'denoiseEnabled' as const, label: 'Studio Denoise (Zero BG Noise)', defaultVal: true },
                { key: 'noiseFilter' as const, label: 'Noise Filter', defaultVal: true },
                { key: 'musicMono' as const, label: 'Music Mono', defaultVal: false },
              ].map((fx) => {
                const checked = Boolean(mixer[fx.key] ?? fx.defaultVal);
                return (
                  <label
                    key={fx.key}
                    className="flex items-center justify-between p-3 rounded-xl bg-[#171c22] border border-white/[0.06] cursor-pointer"
                  >
                    <span className="text-sm font-medium text-white">{fx.label}</span>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => updateMixer({ [fx.key]: e.target.checked })}
                      className="h-4 w-4 accent-cyan-400"
                    />
                  </label>
                );
              })}
            </div>
          </section>
        </div>

        {/* Vertical Mic & Music Channel Faders + 10-Band EQ (Screenshots 9, 10) */}
        <div className="lg:col-span-7 space-y-5">
          {/* Dual Vertical Faders with Side LED Displays & Clear Voice Auto-Ducking */}
          <section className="grid grid-cols-2 gap-4">
            {[
              {
                key: 'mic',
                label: 'Mic',
                icon: Mic,
                baseLevel: mixer.micLevel,
                effectiveLevel: liveMeters.effectiveMicLevel,
                litSegments: micLitCount,
                active: mixer.micActive && !mixer.micMuted,
                locked: Boolean(mixer.locks['fader_mic']),
                duckedByMusic:
                  liveMeters.priorityMode === 'music-priority' &&
                  mixer.micActive &&
                  !mixer.micMuted &&
                  liveMeters.effectiveMicLevel < mixer.micLevel,
                micPriorityActive: liveMeters.priorityMode === 'mic-priority',
                showClearVoiceBracket: false,
                clearVoiceActive: false,
                onLevel: (v: number) => updateMixer({ micLevel: v }),
                onToggleActive: () => {
                  const nextMicActive = !mixer.micActive;
                  const nextMicMuted = mixer.micActive;
                  if (!nextMicActive && manualSpeak) {
                    setManualSpeak(false);
                    studioAudio.setManualSpeak(false);
                  }
                  updateMixer({
                    micActive: nextMicActive,
                    micMuted: nextMicMuted,
                    monitorSource: deriveMonitorSourceFromChannels(
                      mixer.musicActive,
                      nextMicActive,
                      nextMicMuted,
                      mixer.monitorSource
                    ),
                  });
                },
              },
              {
                key: 'music',
                label: 'Music',
                icon: Music,
                baseLevel: mixer.musicLevel,
                effectiveLevel: liveMeters.effectiveMusicLevel,
                litSegments: musicLitCount,
                active: mixer.musicActive,
                locked: Boolean(mixer.locks['fader_music']),
                duckedByMusic: false,
                micPriorityActive: false,
                showClearVoiceBracket: true,
                clearVoiceActive: liveMeters.clearVoiceActive,
                onLevel: (v: number) => updateMixer({ musicLevel: v }),
                onToggleActive: () => {
                  const nextMusicActive = !mixer.musicActive;
                  const nextSource = deriveMonitorSourceFromChannels(
                    nextMusicActive,
                    mixer.micActive,
                    mixer.micMuted,
                    mixer.monitorSource
                  );
                  const nextMixer: MixerState = {
                    ...mixer,
                    musicActive: nextMusicActive,
                    monitorSource: nextSource,
                  };
                  updateMixer({
                    musicActive: nextMusicActive,
                    monitorSource: nextSource,
                  });
                  onSetDeckPlaying?.(nextMusicActive, nextMixer);
                },
              },
            ].map((ch) => (
              <div
                key={ch.key}
                data-testid={`fader-card-${ch.key}`}
                data-effective-level={ch.effectiveLevel}
                data-lit-leds={ch.litSegments}
                className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-4 sm:p-5 flex flex-col justify-between gap-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-base font-bold text-cyan-400">{ch.label}</span>
                    {ch.duckedByMusic && (
                      <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-400/35 text-[10px] font-bold text-amber-300 whitespace-nowrap">
                        DUCKED
                      </span>
                    )}
                    {ch.micPriorityActive && (
                      <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/35 text-[10px] font-bold text-emerald-300 whitespace-nowrap">
                        VOICE ON
                      </span>
                    )}
                    {ch.clearVoiceActive && (
                      <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/45 text-[10px] font-bold text-emerald-300 whitespace-nowrap">
                        CLEAR VOICE
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => toggleLock(`fader_${ch.key}`)}
                    aria-label={`Lock ${ch.label} fader`}
                    className={`p-2 rounded-lg border shrink-0 ${
                      ch.locked
                        ? 'border-amber-400/40 bg-amber-500/15 text-amber-300'
                        : 'border-white/10 bg-[#171c22] text-slate-400 hover:text-white'
                    }`}
                  >
                    {ch.locked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
                  </button>
                </div>

                <div className="flex items-center justify-center gap-2.5 sm:gap-3.5 h-56 py-2">
                  {/* Side Segmented LED Meter Bar (20 LEDs: Green -> Amber -> Red) */}
                  <div
                    role="meter"
                    aria-label={`${ch.label} side LED level meter`}
                    aria-valuemin={0}
                    aria-valuemax={20}
                    aria-valuenow={ch.litSegments}
                    className="h-full w-3.5 rounded-md bg-[#090c10] border border-white/[0.06] p-0.5 flex flex-col-reverse justify-between"
                  >
                    {Array.from({ length: 20 }, (_, idx) => {
                      const activeIdleDot = idx === 0 && ch.active;
                      const lit = idx < ch.litSegments || activeIdleDot;
                      const colorClass = !lit
                        ? 'bg-[#1a2026]'
                        : idx >= 17
                          ? 'bg-red-500 shadow-[0_0_6px_rgba(239,68,68,0.8)]'
                          : idx >= 12
                            ? 'bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.75)]'
                            : idx < ch.litSegments
                              ? 'bg-emerald-400 shadow-[0_0_7px_rgba(52,211,153,0.85)]'
                              : 'bg-emerald-500/75';
                      return (
                        <span
                          key={idx}
                          className={`block w-full h-[5px] rounded-[1px] transition-colors duration-75 ${colorClass}`}
                        />
                      );
                    })}
                  </div>

                  {/* Vertical VU Ladder */}
                  <div className="flex flex-col justify-between h-full text-[11px] font-mono tabular-nums text-slate-400 text-right">
                    <span>100%</span>
                    <span>75%</span>
                    <span>50%</span>
                    <span>25%</span>
                    <span>0%</span>
                  </div>

                  {/* Vertical Fader Input with Moving Thumb & Target Marker */}
                  <div className="relative h-full w-12 flex items-center justify-center">
                    <div className="w-2 h-full rounded-full bg-[#1e252c] overflow-hidden flex flex-col justify-end relative">
                      <div
                        className={`w-full transition-all duration-150 ${
                          ch.clearVoiceActive
                            ? 'bg-gradient-to-t from-emerald-500 to-emerald-300'
                            : ch.duckedByMusic
                              ? 'bg-gradient-to-t from-amber-500 to-cyan-400'
                              : 'bg-gradient-to-t from-cyan-500 to-teal-300'
                        }`}
                        style={{ height: `${ch.effectiveLevel}%` }}
                      />
                    </div>

                    {/* Base target reference marker when auto-ducked */}
                    {ch.effectiveLevel !== ch.baseLevel && ch.active && (
                      <div
                        title={`Base target ${ch.baseLevel}%`}
                        className="pointer-events-none absolute left-1/2 -translate-x-1/2 w-5 h-0.5 bg-white/40 rounded-full"
                        style={{ bottom: `calc(${ch.baseLevel}% - 1px)` }}
                      />
                    )}

                    {/* Studio Fader Cap Thumb matching hardware aesthetic */}
                    <div
                      aria-hidden="true"
                      className={`pointer-events-none absolute left-1/2 -translate-x-1/2 w-10 h-7 rounded-lg bg-gradient-to-b from-[#2b333c] to-[#14181d] border shadow-lg flex items-center justify-center transition-all duration-150 ${
                        ch.clearVoiceActive
                          ? 'border-emerald-400 shadow-emerald-500/25'
                          : ch.duckedByMusic
                            ? 'border-amber-400/70'
                            : 'border-cyan-400/80 shadow-cyan-500/20'
                      }`}
                      style={{
                        bottom: `calc(${Math.max(4, Math.min(92, ch.effectiveLevel))}% - 14px)`,
                      }}
                    >
                      <span
                        className={`w-6 h-[3px] rounded-full ${
                          ch.clearVoiceActive ? 'bg-emerald-400' : 'bg-cyan-400'
                        }`}
                      />
                    </div>

                    <input
                      type="range"
                      aria-label={`${ch.label} fader level`}
                      min={0}
                      max={100}
                      disabled={ch.locked}
                      value={ch.baseLevel}
                      onChange={(e) => ch.onLevel(Number(e.target.value))}
                      className="studio-fader-v absolute inset-0 h-full w-12 mx-auto opacity-0 cursor-pointer disabled:cursor-not-allowed"
                    />
                  </div>

                  {/* Clear Voice Green Target Bracket (0-30% on Music card) or Numeric % */}
                  {ch.showClearVoiceBracket ? (
                    <div className="relative h-full flex flex-col justify-between items-start min-w-[44px]">
                      <div className="font-mono tabular-nums text-xs sm:text-sm font-bold text-white">
                        {ch.effectiveLevel}%
                        {ch.effectiveLevel !== ch.baseLevel && (
                          <span className="block text-[10px] text-slate-400 font-normal">
                            /{ch.baseLevel}%
                          </span>
                        )}
                      </div>
                      <div
                        className={`flex items-center gap-1 text-[10px] font-bold transition-colors ${
                          ch.clearVoiceActive ? 'text-emerald-400' : 'text-emerald-500/60'
                        }`}
                        style={{ height: '30%' }}
                      >
                        <div
                          className={`w-1.5 h-full border-y-2 border-r-2 rounded-r-sm ${
                            ch.clearVoiceActive ? 'border-emerald-400' : 'border-emerald-500/50'
                          }`}
                        />
                        <span className="leading-tight whitespace-nowrap flex items-center gap-0.5">
                          <Check className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                          Clear
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="font-mono tabular-nums text-xs sm:text-sm font-bold text-white min-w-[44px]">
                      {ch.effectiveLevel}%
                      {ch.effectiveLevel !== ch.baseLevel && ch.active && (
                        <span className="block text-[10px] text-slate-400 font-normal">
                          /{ch.baseLevel}%
                        </span>
                      )}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={ch.onToggleActive}
                  className={`w-full min-h-[44px] rounded-xl text-xs font-bold tracking-wider transition-colors ${
                    ch.active
                      ? 'bg-[#113d42] text-cyan-300 border border-cyan-400/30'
                      : 'bg-[#191f25] text-slate-400 border border-white/10'
                  }`}
                >
                  {ch.active ? 'ACTIVE' : 'MUTED'}
                </button>
              </div>
            ))}
          </section>

          {/* Master 10-Band EQ (Screenshot 10) */}
          <section className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Sliders className="h-4 w-4 text-cyan-400" aria-hidden="true" />
                <h3 className="text-base font-bold text-white">Master 10-Band EQ</h3>
              </div>
              <button
                type="button"
                onClick={() => updateMixer({ eqEnabled: !mixer.eqEnabled })}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold border whitespace-nowrap ${
                  mixer.eqEnabled
                    ? 'border-cyan-400/40 bg-cyan-500/15 text-cyan-300'
                    : 'border-white/10 bg-[#171c22] text-slate-400'
                }`}
              >
                {mixer.eqEnabled ? 'ON' : 'OFF'}
              </button>
            </div>

            <div className="flex flex-wrap gap-2">
              {Object.keys(EQ_PRESETS).map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => handlePresetSelect(preset)}
                  className={`px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors whitespace-nowrap ${
                    mixer.eqPreset === preset
                      ? 'bg-cyan-400 text-slate-950 border-cyan-300'
                      : 'bg-[#171c22] text-slate-300 border-white/10 hover:text-white'
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-10 gap-1.5 pt-2">
              {EQ_FREQS.map((freq, idx) => {
                const dbVal = mixer.eqBands[idx] ?? 0;
                const fillPct = ((dbVal + 12) / 24) * 100;
                return (
                  <div key={freq} className="flex flex-col items-center gap-2">
                    <div className="relative h-32 w-full flex items-center justify-center">
                      <div className="w-1 h-full rounded-full bg-[#1e252c] overflow-hidden flex flex-col justify-end">
                        <div
                          className={`w-full ${
                            mixer.eqEnabled ? 'bg-cyan-400' : 'bg-slate-600'
                          }`}
                          style={{ height: `${fillPct}%` }}
                        />
                      </div>
                      <input
                        type="range"
                        aria-label={`EQ band ${freq} Hz`}
                        min={-12}
                        max={12}
                        step={1}
                        disabled={!mixer.eqEnabled}
                        value={dbVal}
                        onChange={(e) => handleEqBandChange(idx, Number(e.target.value))}
                        className="studio-fader-v absolute inset-0 h-full w-6 mx-auto opacity-0 cursor-pointer"
                      />
                    </div>
                    <span className="font-mono text-[10px] text-slate-400">{freq}</span>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      </div>

      {/* Row 2: Bass Boost, Mic Boost, Virtualizer (Screenshot 5) */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 flex justify-center">
          <RotaryKnob
            label="Bass Boost"
            value={mixer.bassBoost}
            min={0}
            max={100}
            unit="%"
            enabled={mixer.bassBoostOn}
            onToggleEnabled={() => updateMixer({ bassBoostOn: !mixer.bassBoostOn })}
            locked={Boolean(mixer.locks['bassBoost'])}
            onToggleLock={() => toggleLock('bassBoost')}
            onChange={(v) => updateMixer({ bassBoost: v })}
          />
        </div>

        <div className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 flex justify-center">
          <RotaryKnob
            label="Mic Boost"
            value={mixer.micBoostDb}
            min={0}
            max={12}
            step={0.1}
            unit="dB"
            enabled={mixer.micBoostOn}
            onToggleEnabled={() => updateMixer({ micBoostOn: !mixer.micBoostOn })}
            locked={Boolean(mixer.locks['micBoost'])}
            onToggleLock={() => toggleLock('micBoost')}
            onChange={(v) => updateMixer({ micBoostDb: v })}
          />
        </div>

        <div className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 flex justify-center">
          <RotaryKnob
            label="Virtualizer"
            value={mixer.virtualizer}
            min={0}
            max={100}
            unit="%"
            enabled={mixer.virtualizerOn}
            onToggleEnabled={() => updateMixer({ virtualizerOn: !mixer.virtualizerOn })}
            locked={Boolean(mixer.locks['virtualizer'])}
            onToggleLock={() => toggleLock('virtualizer')}
            onChange={(v) => updateMixer({ virtualizer: v })}
          />
        </div>
      </section>

      {/* Row 3: Studio DSP + Voice Changer (Screenshots 2, 3, 12) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <section className="lg:col-span-7 rounded-2xl bg-[#12161a] border border-white/[0.08] p-6 space-y-6">
          <div className="flex items-center gap-2">
            <Settings className="h-4 w-4 text-cyan-400" aria-hidden="true" />
            <h3 className="text-base font-bold text-cyan-400">Studio DSP</h3>
          </div>

          <div className="space-y-4">
            <h4 className="text-xs font-semibold tracking-wider text-slate-400 uppercase">
              VOICE TRANSFORMATION
            </h4>
            <div className="grid grid-cols-2 gap-4">
              <RotaryKnob
                label="Pitch"
                value={mixer.pitch}
                min={-12}
                max={12}
                step={0.5}
                unit=""
                enabled={mixer.pitchOn}
                onToggleEnabled={() => updateMixer({ pitchOn: !mixer.pitchOn })}
                locked={Boolean(mixer.locks['pitch'])}
                onToggleLock={() => toggleLock('pitch')}
                onChange={(v) => updateMixer({ pitch: v })}
              />
              <RotaryKnob
                label="AutoTune"
                value={mixer.autoTune}
                min={0}
                max={100}
                unit="%"
                enabled={mixer.autoTuneOn}
                onToggleEnabled={() => updateMixer({ autoTuneOn: !mixer.autoTuneOn })}
                locked={Boolean(mixer.locks['autoTune'])}
                onToggleLock={() => toggleLock('autoTune')}
                onChange={(v) => updateMixer({ autoTune: v })}
              />
            </div>
          </div>

          <div className="pt-4 border-t border-white/[0.08] space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-semibold tracking-wider text-slate-400 uppercase">
                DYNAMICS &amp; DENOISE CLARITY
              </h4>
              <span
                data-testid="denoise-status-pill"
                className={`px-2.5 py-0.5 rounded-full border text-[10px] font-bold uppercase ${
                  !(mixer.denoiseEnabled ?? true)
                    ? 'bg-slate-500/15 border-white/10 text-slate-400'
                    : liveMeters.denoiseGateOpen
                      ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300'
                      : 'bg-cyan-500/15 border-cyan-400/35 text-cyan-300'
                }`}
              >
                {!(mixer.denoiseEnabled ?? true)
                  ? 'Denoise Bypassed'
                  : liveMeters.denoiseGateOpen
                    ? 'Voice Open'
                    : `BG Noise Silenced (-${liveMeters.noiseReductionDb} dB)`}
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 items-center gap-4">
              <RotaryKnob
                label="Denoise"
                value={mixer.denoiseStrength ?? 85}
                min={0}
                max={100}
                unit="%"
                enabled={mixer.denoiseEnabled ?? true}
                onToggleEnabled={() =>
                  updateMixer({ denoiseEnabled: !(mixer.denoiseEnabled ?? true) })
                }
                compact
                onChange={(v) => updateMixer({ denoiseStrength: v, denoiseEnabled: true })}
              />
              <RotaryKnob
                label="Noise Gate"
                value={mixer.noiseGateDb}
                min={-60}
                max={0}
                unit="dB"
                enabled
                compact
                onChange={(v) => updateMixer({ noiseGateDb: v })}
              />
              <div className="col-span-2 sm:col-span-1 w-full space-y-2.5">
                {(['Vocal', 'Voice'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => updateMixer({ clarityMode: mode })}
                    className={`w-full min-h-[44px] rounded-xl border text-sm font-semibold transition-colors ${
                      mixer.clarityMode === mode
                        ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-300'
                        : 'border-white/10 bg-[#171c22] text-slate-300 hover:text-white'
                    }`}
                  >
                    {mode}
                  </button>
                ))}
              </div>
            </div>

            {/* Dynamics Compressor Controls */}
            <div className="rounded-xl bg-[#171c22] border border-white/[0.06] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-white">Dynamics Compressor</span>
                <button
                  type="button"
                  onClick={() =>
                    updateMixer({ compressorEnabled: !(mixer.compressorEnabled ?? true) })
                  }
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border ${
                    mixer.compressorEnabled ?? true
                      ? 'border-cyan-400/40 bg-cyan-500/15 text-cyan-300'
                      : 'border-white/10 text-slate-400'
                  }`}
                >
                  {mixer.compressorEnabled ?? true ? 'ON' : 'BYPASSED'}
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <label className="flex items-center gap-2 text-slate-300">
                  <span className="whitespace-nowrap">Threshold</span>
                  <input
                    type="range"
                    min={-40}
                    max={0}
                    step={1}
                    value={mixer.compressorThresholdDb ?? -18}
                    onChange={(e) =>
                      updateMixer({
                        compressorThresholdDb: Number(e.target.value),
                        compressorEnabled: true,
                      })
                    }
                    className="flex-1 accent-cyan-400"
                  />
                  <span className="font-mono tabular-nums text-white w-12 text-right">
                    {mixer.compressorThresholdDb ?? -18}dB
                  </span>
                </label>
                <label className="flex items-center gap-2 text-slate-300">
                  <span className="whitespace-nowrap">Ratio</span>
                  <input
                    type="range"
                    min={2}
                    max={12}
                    step={1}
                    value={mixer.compressorRatio ?? 4}
                    onChange={(e) =>
                      updateMixer({
                        compressorRatio: Number(e.target.value),
                        compressorEnabled: true,
                      })
                    }
                    className="flex-1 accent-cyan-400"
                  />
                  <span className="font-mono tabular-nums text-white w-8 text-right">
                    {mixer.compressorRatio ?? 4}:1
                  </span>
                </label>
              </div>
            </div>
          </div>

          <div className="pt-4 border-t border-white/[0.08] space-y-4">
            <h4 className="text-xs font-semibold tracking-wider text-slate-400 uppercase">
              AMBIANCE
            </h4>
            <div className="grid grid-cols-2 gap-4">
              <RotaryKnob
                label="Reverb"
                value={mixer.reverb}
                min={0}
                max={100}
                unit="%"
                enabled={mixer.reverbOn}
                onToggleEnabled={() => updateMixer({ reverbOn: !mixer.reverbOn })}
                locked={Boolean(mixer.locks['reverb'])}
                onToggleLock={() => toggleLock('reverb')}
                onChange={(v) => updateMixer({ reverb: v })}
              />
              <RotaryKnob
                label="Jingle"
                value={mixer.jingleLevel}
                min={0}
                max={100}
                unit="%"
                enabled
                locked={Boolean(mixer.locks['jingle'])}
                onToggleLock={() => toggleLock('jingle')}
                onChange={(v) => updateMixer({ jingleLevel: v })}
              />
            </div>

            <button
              type="button"
              onClick={() => setJingleModalOpen(true)}
              className="w-full min-h-[48px] rounded-xl border border-cyan-400/35 bg-[#10262b] hover:bg-[#14333a] text-cyan-400 font-bold text-sm tracking-wider flex items-center justify-center gap-2 transition-colors"
            >
              <Grid className="h-4 w-4" aria-hidden="true" />
              <span>OPEN JINGLE</span>
            </button>
          </div>
        </section>

        {/* Voice Changer Card (Screenshot 12) */}
        <section className="lg:col-span-5 rounded-2xl bg-[#12161a] border border-white/[0.08] p-6 space-y-5">
          <div className="flex items-center gap-2">
            <Mic className="h-4 w-4 text-cyan-400" aria-hidden="true" />
            <h3 className="text-base font-bold text-cyan-400">Voice Changer</h3>
          </div>

          {[
            {
              group: 'BROADCAST & PRO',
              items: ['None', 'Radio', 'Telephone'],
            },
            {
              group: 'CHARACTERS',
              items: ['Chipmunk', 'Monster', 'Alien'],
            },
            {
              group: 'ENVIRONMENT',
              items: ['Cave', 'Studio Booth', 'Arena'],
            },
          ].map((sec) => (
            <div key={sec.group} className="space-y-2.5 pt-2 border-t border-white/[0.06] first:border-t-0 first:pt-0">
              <h4 className="text-xs font-semibold tracking-wider text-slate-400 uppercase">
                {sec.group}
              </h4>
              <div className="grid grid-cols-3 gap-2">
                {sec.items.map((item) => {
                  const active = mixer.voiceChanger === item;
                  return (
                    <button
                      key={item}
                      type="button"
                      onClick={() => updateMixer({ voiceChanger: item })}
                      className={`min-h-[44px] px-2 rounded-xl text-xs font-semibold border transition-colors whitespace-nowrap ${
                        active
                          ? 'bg-cyan-400 text-slate-950 border-cyan-300'
                          : 'bg-[#1a1f25] text-slate-200 border-white/10 hover:border-cyan-400/40'
                      }`}
                    >
                      {item}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}

          <div className="rounded-xl bg-[#171c22] border border-white/[0.06] p-3.5 text-xs text-slate-300 flex items-center gap-2.5">
            <AlertTriangle className="h-4 w-4 text-cyan-400 shrink-0" aria-hidden="true" />
            <span>
              Active DSP Profile: <strong className="text-white">{mixer.voiceChanger}</strong> ·{' '}
              Clarity: <strong className="text-white">{mixer.clarityMode}</strong>
            </span>
          </div>
        </section>
      </div>

      <JinglePadsModal
        open={jingleModalOpen}
        jingleVolume={mixer.jingleLevel}
        jingles={station.jingles}
        onUpdateJingles={(updater) =>
          onUpdateStation((prev) => ({
            ...prev,
            jingles: updater(prev.jingles || []),
          }))
        }
        onClose={() => setJingleModalOpen(false)}
      />
    </div>
  );
};
