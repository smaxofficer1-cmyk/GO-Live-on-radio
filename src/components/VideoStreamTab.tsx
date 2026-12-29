import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  Check,
  Eye,
  EyeOff,
  Image as ImageIcon,
  MonitorPlay,
  RefreshCw,
  Upload,
  Video,
  VideoOff,
} from 'lucide-react';
import type {
  StationProfile,
  VideoPlatformId,
  VideoQualityPreset,
  VideoStreamConfig,
  VideoStreamSessionInfo,
} from '../types/studio';
import {
  normalizeVideoStreamConfig,
  ORDERED_VIDEO_PLATFORM_IDS,
  VIDEO_PLATFORM_PRESETS,
  VIDEO_QUALITY_PROFILES,
} from '../utils/videoStreamLogic';
import {
  videoStreamClient,
  type CameraDeviceOption,
} from '../utils/videoStreamClient';

interface VideoStreamTabProps {
  station: StationProfile;
  videoSession: VideoStreamSessionInfo;
  onStartVideoStream: () => Promise<VideoStreamSessionInfo>;
  onStopVideoStream: () => Promise<VideoStreamSessionInfo>;
  onUpdateStation: (updater: (prev: StationProfile) => StationProfile) => void;
  onNavigateBack: () => void;
}

export const VideoStreamTab: React.FC<VideoStreamTabProps> = ({
  station,
  videoSession,
  onStartVideoStream,
  onStopVideoStream,
  onUpdateStation,
  onNavigateBack,
}) => {
  const cfg = normalizeVideoStreamConfig(station.videoStream, station.coverImage);
  const [revealedKeys, setRevealedKeys] = useState<Record<string, boolean>>({});
  const [cameras, setCameras] = useState<CameraDeviceOption[]>([]);
  const [cameraStatusMsg, setCameraStatusMsg] = useState<string | null>(null);
  const [showAdvancedServer, setShowAdvancedServer] = useState<Record<string, boolean>>({});
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const bannerInputRef = useRef<HTMLInputElement | null>(null);

  const isStreamingOrConnecting =
    videoSession.status === 'live' ||
    videoSession.status === 'connecting' ||
    videoSession.status === 'reconnecting';

  useEffect(() => {
    const el = previewCanvasRef.current;
    if (!el) return;
    return videoStreamClient.attachPreviewCanvas(el);
  }, []);

  useEffect(() => {
    if (cfg.pictureSource !== 'camera') return;
    let active = true;
    const bootCamera = async () => {
      const ok = await videoStreamClient.ensureCameraActive(cfg.cameraDeviceId || undefined);
      if (!active) return;
      if (!ok) {
        setCameraStatusMsg(
          videoStreamClient.getCameraError() ||
            'Allow camera permissions or switch Picture to Banner image.'
        );
      } else {
        setCameraStatusMsg(null);
      }
      const list = await videoStreamClient.enumerateCameras();
      if (active) setCameras(list);
    };
    void bootCamera();
    return () => {
      active = false;
    };
  }, [cfg.pictureSource, cfg.cameraDeviceId]);

  const updateVideoConfig = (updater: (prevCfg: VideoStreamConfig) => VideoStreamConfig) => {
    onUpdateStation((prev) => {
      const current = normalizeVideoStreamConfig(prev.videoStream, prev.coverImage);
      return {
        ...prev,
        videoStream: updater(current),
      };
    });
  };

  const updatePlatformField = (
    platformId: VideoPlatformId,
    patch: Partial<{ enabled: boolean; streamKey: string; customServerUrl: string }>
  ) => {
    updateVideoConfig((prevCfg) => ({
      ...prevCfg,
      platforms: {
        ...prevCfg.platforms,
        [platformId]: {
          ...prevCfg.platforms[platformId],
          ...patch,
        },
      },
    }));
  };

  const handleBannerUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      if (!result) return;
      updateVideoConfig((prevCfg) => ({
        ...prevCfg,
        pictureSource: 'banner',
        bannerImageUrl: result,
      }));
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const formatTimer = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const primaryPreset = VIDEO_PLATFORM_PRESETS[cfg.primaryPlatform];
  const primaryPlatformState = cfg.platforms[cfg.primaryPlatform];
  const secondaryPlatformIds = ORDERED_VIDEO_PLATFORM_IDS.filter(
    (id) => id !== cfg.primaryPlatform
  );
  const enabledSecondaryPlatforms = secondaryPlatformIds.filter(
    (id) => cfg.platforms[id]?.enabled
  );
  const activeQualityProfile = VIDEO_QUALITY_PROFILES[cfg.quality];

  return (
    <div className="space-y-5" data-testid="video-stream-page">
      {/* Header matching studio aesthetic & reference screens */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <button
            type="button"
            onClick={onNavigateBack}
            aria-label="Back to Broadcast console"
            className="min-h-[44px] min-w-[44px] rounded-xl bg-[#12161a] border border-white/10 hover:border-white/25 text-slate-200 flex items-center justify-center shrink-0"
          >
            <ArrowLeft className="h-5 w-5" aria-hidden="true" />
          </button>
          <div className="space-y-1">
            <h1 className="text-2xl sm:text-3xl font-bold text-white tracking-tight">
              Video stream
            </h1>
            <p className="text-sm text-slate-300 max-w-2xl leading-relaxed">
              Stream your show as video to Facebook, YouTube, X, TikTok, or Instagram Live. The picture is a banner or your camera; the sound is exactly what&apos;s on air.
            </p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* LEFT COLUMN: Status, Primary Platform Key, Simulcast Platforms */}
        <div className="lg:col-span-6 space-y-5">
          {/* Status + Go Live CTA + Show on Live screen */}
          <section className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold">
              <div className="flex items-center gap-2 text-slate-300">
                <span
                  className={`h-2 w-2 rounded-full ${
                    videoSession.status === 'live'
                      ? 'bg-emerald-400'
                      : videoSession.status === 'connecting' || videoSession.status === 'reconnecting'
                        ? 'bg-amber-400'
                        : videoSession.status === 'error'
                          ? 'bg-red-400'
                          : 'bg-slate-500'
                  }`}
                  aria-hidden="true"
                />
                <span data-testid="video-stream-status-text">
                  {videoSession.status === 'live'
                    ? 'Live on video'
                    : videoSession.status === 'connecting'
                      ? 'Connecting video stream...'
                      : videoSession.status === 'reconnecting'
                        ? 'Reconnecting stream...'
                        : videoSession.status === 'error'
                          ? 'Connection issue'
                          : 'Not streaming'}
                </span>
              </div>

              {isStreamingOrConnecting && (
                <div className="font-mono tabular-nums text-cyan-300">
                  {formatTimer(videoSession.durationSec)} · {(videoSession.bytesSent / 1024).toFixed(0)} KB
                </div>
              )}
            </div>

            <button
              type="button"
              data-testid="video-go-live-btn"
              onClick={() => {
                if (isStreamingOrConnecting) {
                  void onStopVideoStream();
                } else {
                  void onStartVideoStream();
                }
              }}
              className={`w-full min-h-[50px] rounded-xl font-bold text-sm flex items-center justify-center gap-2.5 transition-colors whitespace-nowrap ${
                isStreamingOrConnecting
                  ? 'bg-red-500 hover:bg-red-400 text-white'
                  : primaryPlatformState.streamKey.trim()
                    ? 'bg-[#FF6B1A] hover:bg-[#ff7d38] text-white'
                    : 'bg-[#1c232d] hover:bg-[#242d3a] text-slate-200 border border-white/10'
              }`}
            >
              {isStreamingOrConnecting ? (
                <>
                  <VideoOff className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>End video stream</span>
                </>
              ) : (
                <>
                  <Video className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Go live on video</span>
                </>
              )}
            </button>

            {videoSession.status === 'error' && videoSession.message && (
              <div
                role="alert"
                data-testid="video-stream-error"
                className="rounded-xl bg-red-500/10 border border-red-400/35 px-3.5 py-2.5 text-xs text-red-200 flex items-start gap-2.5"
              >
                <AlertTriangle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{videoSession.message}</span>
              </div>
            )}

            {videoSession.destinations.length > 0 && isStreamingOrConnecting && (
              <div className="space-y-1.5 pt-1 text-xs">
                {videoSession.destinations.map((dest) => (
                  <div
                    key={dest.platform}
                    className="flex items-center justify-between gap-2 text-slate-300 border-b border-white/[0.05] pb-1.5 last:border-0 last:pb-0"
                  >
                    <span className="font-semibold text-white">{dest.label}</span>
                    <span className="font-mono text-[11px] text-cyan-300 truncate">
                      {dest.status === 'live' ? 'Live' : dest.status === 'error' ? 'Failed' : 'Connecting'} · {dest.maskedTarget}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="pt-3 border-t border-white/[0.08] flex items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-sm font-bold text-white">
                  <MonitorPlay className="h-4 w-4 text-slate-400 shrink-0" aria-hidden="true" />
                  <span>Show on Live screen</span>
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  A small preview and platform status appear on the Live screen, just below Go Live, while video is connecting, live or reconnecting.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-label="Show on Live screen"
                aria-checked={cfg.showOnLiveScreen}
                onClick={() =>
                  updateVideoConfig((prevCfg) => ({
                    ...prevCfg,
                    showOnLiveScreen: !prevCfg.showOnLiveScreen,
                  }))
                }
                className={`relative inline-flex h-7 w-12 shrink-0 cursor-pointer rounded-full border transition-colors ${
                  cfg.showOnLiveScreen
                    ? 'bg-[#FF6B1A] border-[#FF6B1A]'
                    : 'bg-[#0b0e12] border-white/15'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white transition-transform mt-0.5 ${
                    cfg.showOnLiveScreen ? 'translate-x-6' : 'translate-x-0.5'
                  }`}
                />
              </button>
            </div>
          </section>

          {/* WHERE TO / CONNECT (Primary Social Live Platform & Stream Key) */}
          <section className="space-y-3">
            <h2 className="text-xs font-bold tracking-wider uppercase text-slate-400 px-1">
              Where To · Connect
            </h2>

            <div className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 space-y-4">
              <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-[#0b0e12] border border-white/10">
                {ORDERED_VIDEO_PLATFORM_IDS.map((pid) => {
                  const preset = VIDEO_PLATFORM_PRESETS[pid];
                  const active = cfg.primaryPlatform === pid;
                  return (
                    <button
                      key={pid}
                      type="button"
                      data-testid={`primary-platform-${pid}`}
                      onClick={() =>
                        updateVideoConfig((prevCfg) => ({
                          ...prevCfg,
                          primaryPlatform: pid,
                          platforms: {
                            ...prevCfg.platforms,
                            [pid]: {
                              ...prevCfg.platforms[pid],
                              enabled: true,
                            },
                          },
                        }))
                      }
                      className={`min-h-[42px] px-2 rounded-lg text-xs font-bold transition-colors whitespace-nowrap flex items-center justify-center gap-1 ${
                        active
                          ? 'bg-cyan-400 text-slate-950'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      {active && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                      <span className="truncate">{preset.shortLabel}</span>
                    </button>
                  );
                })}
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="primary-video-stream-key"
                    className="text-sm font-bold text-white"
                  >
                    Paste {primaryPreset.label} stream key
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      setShowAdvancedServer((prev) => ({
                        ...prev,
                        [cfg.primaryPlatform]: !prev[cfg.primaryPlatform],
                      }))
                    }
                    className="text-xs font-semibold text-cyan-400 hover:text-cyan-300 whitespace-nowrap"
                  >
                    {showAdvancedServer[cfg.primaryPlatform] || primaryPreset.requiresCustomUrl
                      ? 'Hide Server URL'
                      : 'Edit Server URL'}
                  </button>
                </div>

                {(showAdvancedServer[cfg.primaryPlatform] || primaryPreset.requiresCustomUrl) && (
                  <div className="space-y-1">
                    <label
                      htmlFor="primary-video-server-url"
                      className="block text-xs font-medium text-slate-400"
                    >
                      RTMP / RTMPS Server URL
                    </label>
                    <input
                      id="primary-video-server-url"
                      type="url"
                      placeholder={primaryPreset.placeholderUrl}
                      value={primaryPlatformState.customServerUrl || primaryPreset.defaultRtmpUrl}
                      onChange={(e) =>
                        updatePlatformField(cfg.primaryPlatform, {
                          customServerUrl: e.target.value,
                        })
                      }
                      className="w-full min-h-[44px] rounded-xl bg-[#0b0e12] border border-white/10 px-3.5 text-xs font-mono text-cyan-300 focus:border-cyan-400 focus:outline-none"
                    />
                  </div>
                )}

                <div className="flex items-center gap-2 rounded-xl bg-[#0b0e12] border border-white/10 px-3.5 min-h-[46px] focus-within:border-cyan-400">
                  <input
                    id="primary-video-stream-key"
                    data-testid="primary-stream-key-input"
                    type={revealedKeys[cfg.primaryPlatform] ? 'text' : 'password'}
                    placeholder={`${primaryPreset.label} stream key`}
                    value={primaryPlatformState.streamKey}
                    onChange={(e) =>
                      updatePlatformField(cfg.primaryPlatform, {
                        streamKey: e.target.value,
                      })
                    }
                    autoComplete="off"
                    className="w-full bg-transparent text-sm font-mono text-white placeholder:text-slate-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    aria-label={
                      revealedKeys[cfg.primaryPlatform]
                        ? `Hide ${primaryPreset.label} stream key`
                        : `Reveal ${primaryPreset.label} stream key`
                    }
                    onClick={() =>
                      setRevealedKeys((prev) => ({
                        ...prev,
                        [cfg.primaryPlatform]: !prev[cfg.primaryPlatform],
                      }))
                    }
                    className="min-h-[36px] min-w-[36px] flex items-center justify-center text-slate-400 hover:text-white shrink-0"
                  >
                    {revealedKeys[cfg.primaryPlatform] ? (
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Eye className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                </div>

                <p className="text-xs text-slate-400 leading-relaxed">
                  {primaryPreset.helpText}
                </p>
              </div>
            </div>
          </section>

          {/* STREAM TO ADDITIONAL PLATFORMS AT ONCE (Simulcast) */}
          <section className="space-y-3">
            <h2 className="text-xs font-bold tracking-wider uppercase text-slate-400 px-1">
              Stream To More Platforms Too
            </h2>

            <div className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 space-y-4">
              <div className="flex items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="text-base font-bold text-white">
                    Stream to multiple platforms at once
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Your studio encodes the video once and sends it to all selected platforms — this increases upload bandwidth, not encoding load.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  data-testid="simulcast-toggle"
                  aria-label="Stream to multiple platforms at once"
                  aria-checked={cfg.simulcastEnabled}
                  onClick={() =>
                    updateVideoConfig((prevCfg) => {
                      const nextEnabled = !prevCfg.simulcastEnabled;
                      const anySecondary = secondaryPlatformIds.some(
                        (id) => prevCfg.platforms[id]?.enabled
                      );
                      const fallbackSecondary =
                        prevCfg.primaryPlatform === 'facebook' ? 'youtube' : 'facebook';
                      return {
                        ...prevCfg,
                        simulcastEnabled: nextEnabled,
                        platforms:
                          nextEnabled && !anySecondary
                            ? {
                                ...prevCfg.platforms,
                                [fallbackSecondary]: {
                                  ...prevCfg.platforms[fallbackSecondary],
                                  enabled: true,
                                },
                              }
                            : prevCfg.platforms,
                      };
                    })
                  }
                  className={`relative inline-flex h-7 w-12 shrink-0 cursor-pointer rounded-full border transition-colors ${
                    cfg.simulcastEnabled
                      ? 'bg-[#FF6B1A] border-[#FF6B1A]'
                      : 'bg-[#0b0e12] border-white/15'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white transition-transform mt-0.5 ${
                      cfg.simulcastEnabled ? 'translate-x-6' : 'translate-x-0.5'
                    }`}
                  />
                </button>
              </div>

              {cfg.simulcastEnabled && (
                <div className="space-y-3 pt-2 border-t border-white/[0.08]">
                  <div className="flex flex-wrap gap-2">
                    {secondaryPlatformIds.map((pid) => {
                      const preset = VIDEO_PLATFORM_PRESETS[pid];
                      const isChecked = Boolean(cfg.platforms[pid]?.enabled);
                      return (
                        <button
                          key={pid}
                          type="button"
                          data-testid={`simulcast-platform-${pid}`}
                          aria-pressed={isChecked}
                          onClick={() =>
                            updatePlatformField(pid, { enabled: !isChecked })
                          }
                          className={`min-h-[40px] px-3 rounded-xl border text-xs font-bold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                            isChecked
                              ? 'bg-[#2a170e] border-[#FF6B1A]/60 text-[#FF8A47]'
                              : 'bg-[#0b0e12] border-white/10 text-slate-300 hover:text-white'
                          }`}
                        >
                          {isChecked && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                          <span>{preset.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  {enabledSecondaryPlatforms.length === 0 ? (
                    <p className="text-xs text-slate-400">
                      Select one or more platforms above to add their live stream keys.
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {enabledSecondaryPlatforms.map((pid) => {
                        const preset = VIDEO_PLATFORM_PRESETS[pid];
                        const state = cfg.platforms[pid];
                        const revKey = `sec-${pid}`;
                        return (
                          <div
                            key={pid}
                            className="rounded-xl bg-[#0b0e12] border border-white/10 p-3 space-y-2"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <label
                                htmlFor={`secondary-key-${pid}`}
                                className="text-xs font-bold text-white"
                              >
                                {preset.label} stream key
                              </label>
                              <button
                                type="button"
                                onClick={() =>
                                  setShowAdvancedServer((prev) => ({
                                    ...prev,
                                    [revKey]: !prev[revKey],
                                  }))
                                }
                                className="text-[11px] font-semibold text-cyan-400 hover:text-cyan-300"
                              >
                                {showAdvancedServer[revKey] || preset.requiresCustomUrl
                                  ? 'Hide URL'
                                  : 'Server URL'}
                              </button>
                            </div>

                            {(showAdvancedServer[revKey] || preset.requiresCustomUrl) && (
                              <input
                                type="url"
                                aria-label={`${preset.label} RTMP server URL`}
                                placeholder={preset.placeholderUrl}
                                value={state.customServerUrl || preset.defaultRtmpUrl}
                                onChange={(e) =>
                                  updatePlatformField(pid, {
                                    customServerUrl: e.target.value,
                                  })
                                }
                                className="w-full min-h-[38px] rounded-lg bg-[#12161a] border border-white/10 px-3 text-xs font-mono text-cyan-300 focus:border-cyan-400 focus:outline-none"
                              />
                            )}

                            <div className="flex items-center gap-2 rounded-lg bg-[#12161a] border border-white/10 px-3 min-h-[42px] focus-within:border-cyan-400">
                              <input
                                id={`secondary-key-${pid}`}
                                data-testid={`simulcast-key-${pid}`}
                                type={revealedKeys[revKey] ? 'text' : 'password'}
                                placeholder={`Paste ${preset.label} stream key`}
                                value={state.streamKey}
                                onChange={(e) =>
                                  updatePlatformField(pid, { streamKey: e.target.value })
                                }
                                autoComplete="off"
                                className="w-full bg-transparent text-xs font-mono text-white placeholder:text-slate-500 focus:outline-none"
                              />
                              <button
                                type="button"
                                aria-label={
                                  revealedKeys[revKey]
                                    ? `Hide ${preset.label} stream key`
                                    : `Reveal ${preset.label} stream key`
                                }
                                onClick={() =>
                                  setRevealedKeys((prev) => ({
                                    ...prev,
                                    [revKey]: !prev[revKey],
                                  }))
                                }
                                className="min-h-[32px] min-w-[32px] flex items-center justify-center text-slate-400 hover:text-white shrink-0"
                              >
                                {revealedKeys[revKey] ? (
                                  <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                                ) : (
                                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                                )}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <p className="text-xs text-amber-200/85 leading-relaxed">
                    Streaming to multiple platforms simultaneously needs higher upload throughput. On a weak Wi-Fi or mobile signal, keep Streaming Quality on Auto or 480p.
                  </p>
                </div>
              )}
            </div>
          </section>
        </div>

        {/* RIGHT COLUMN: Live Output Preview, Picture Source, Streaming Quality */}
        <div className="lg:col-span-6 space-y-5">
          {/* Live Program Preview Canvas */}
          <section className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2 text-xs text-slate-300">
              <span className="font-bold text-white">Program Preview</span>
              <span className="font-mono tabular-nums text-slate-400">
                {activeQualityProfile.width}×{activeQualityProfile.height} · {cfg.pictureSource === 'camera' ? 'Camera' : 'Banner'}
              </span>
            </div>
            <div className="aspect-video w-full rounded-xl overflow-hidden bg-[#080b0f] border border-white/10">
              <canvas
                ref={previewCanvasRef}
                width={640}
                height={360}
                data-testid="video-preview-canvas"
                className="w-full h-full object-cover block"
              />
            </div>
          </section>

          {/* PICTURE SOURCE (Banner image vs Camera) */}
          <section className="space-y-3">
            <h2 className="text-xs font-bold tracking-wider uppercase text-slate-400 px-1">
              Picture
            </h2>

            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                data-testid="picture-source-banner"
                onClick={() => {
                  videoStreamClient.stopCameraOnly();
                  updateVideoConfig((prevCfg) => ({
                    ...prevCfg,
                    pictureSource: 'banner',
                  }));
                }}
                className={`rounded-2xl border p-4 text-left space-y-1.5 transition-colors ${
                  cfg.pictureSource === 'banner'
                    ? 'bg-[#2a170e]/90 border-[#FF6B1A]/70'
                    : 'bg-[#12161a] border-white/[0.08] hover:border-white/25'
                }`}
              >
                <div
                  className={`text-sm font-bold ${
                    cfg.pictureSource === 'banner' ? 'text-[#FF8A47]' : 'text-white'
                  }`}
                >
                  Banner image
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">
                  A still image — your station artwork — with the on-air sound.
                </p>
              </button>

              <button
                type="button"
                data-testid="picture-source-camera"
                onClick={() =>
                  updateVideoConfig((prevCfg) => ({
                    ...prevCfg,
                    pictureSource: 'camera',
                  }))
                }
                className={`rounded-2xl border p-4 text-left space-y-1.5 transition-colors ${
                  cfg.pictureSource === 'camera'
                    ? 'bg-[#2a170e]/90 border-[#FF6B1A]/70'
                    : 'bg-[#12161a] border-white/[0.08] hover:border-white/25'
                }`}
              >
                <div
                  className={`text-sm font-bold ${
                    cfg.pictureSource === 'camera' ? 'text-[#FF8A47]' : 'text-white'
                  }`}
                >
                  Camera
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Live video from your device or webcam.
                </p>
              </button>
            </div>

            {cfg.pictureSource === 'banner' ? (
              <div className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-4 space-y-3">
                <input
                  ref={bannerInputRef}
                  type="file"
                  accept="image/*"
                  onChange={handleBannerUpload}
                  className="sr-only"
                  aria-label="Upload video banner image"
                />

                <div className="aspect-video w-full rounded-xl bg-[#0b0e12] border border-white/[0.07] overflow-hidden flex items-center justify-center relative">
                  {cfg.bannerImageUrl ? (
                    <img
                      src={cfg.bannerImageUrl}
                      alt={`${station.name} stream banner`}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="flex flex-col items-center gap-2 text-slate-400">
                      <ImageIcon className="h-8 w-8" aria-hidden="true" />
                      <span className="text-xs font-semibold">Default artwork</span>
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => bannerInputRef.current?.click()}
                    className="min-h-[44px] px-4 rounded-xl border border-[#FF6B1A]/50 bg-[#2a170e]/60 hover:bg-[#2a170e] text-[#FF8A47] text-xs font-bold inline-flex items-center gap-2 whitespace-nowrap"
                  >
                    <Upload className="h-4 w-4" aria-hidden="true" />
                    <span>Choose banner...</span>
                  </button>
                  <span className="text-xs text-slate-400">
                    Best at 16:9, e.g. 1920 × 1080.
                  </span>
                </div>
              </div>
            ) : (
              <div className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-white">
                    <Camera className="h-4 w-4 text-cyan-400 shrink-0" aria-hidden="true" />
                    <span>Camera Input</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      void videoStreamClient.ensureCameraActive(cfg.cameraDeviceId || undefined);
                    }}
                    className="min-h-[38px] px-3 rounded-lg bg-[#192028] hover:bg-[#222b36] border border-white/10 text-xs font-semibold text-cyan-300 inline-flex items-center gap-1.5"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Reconnect Camera</span>
                  </button>
                </div>

                {cameras.length > 0 && (
                  <select
                    aria-label="Select camera device"
                    value={cfg.cameraDeviceId || cameras[0]?.deviceId || ''}
                    onChange={(e) =>
                      updateVideoConfig((prevCfg) => ({
                        ...prevCfg,
                        cameraDeviceId: e.target.value,
                      }))
                    }
                    className="w-full min-h-[44px] rounded-xl bg-[#0b0e12] border border-white/10 px-3.5 text-xs font-medium text-white"
                  >
                    {cameras.map((cam) => (
                      <option key={cam.deviceId} value={cam.deviceId}>
                        {cam.label}
                      </option>
                    ))}
                  </select>
                )}

                {cameraStatusMsg && (
                  <p className="text-xs text-amber-300 leading-relaxed">{cameraStatusMsg}</p>
                )}
              </div>
            )}
          </section>

          {/* STREAMING QUALITY (Auto / 480p / 720p / 1080p) */}
          <section className="space-y-3">
            <h2 className="text-xs font-bold tracking-wider uppercase text-slate-400 px-1">
              Streaming Quality
            </h2>

            <div className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-4 space-y-3">
              <div className="grid grid-cols-4 rounded-xl bg-[#0b0e12] border border-white/10 overflow-hidden">
                {(['auto', '480p', '720p', '1080p'] as VideoQualityPreset[]).map((q) => {
                  const prof = VIDEO_QUALITY_PROFILES[q];
                  const active = cfg.quality === q;
                  return (
                    <button
                      key={q}
                      type="button"
                      data-testid={`quality-btn-${q}`}
                      onClick={() =>
                        updateVideoConfig((prevCfg) => ({
                          ...prevCfg,
                          quality: q,
                        }))
                      }
                      className={`min-h-[44px] px-2 text-xs font-bold inline-flex items-center justify-center gap-1 border-r border-white/10 last:border-r-0 transition-colors whitespace-nowrap ${
                        active
                          ? 'bg-[#2a170e] text-[#FF8A47]'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      {active && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                      <span>{prof.label}</span>
                    </button>
                  );
                })}
              </div>

              <p className="text-xs text-slate-400 leading-relaxed">
                {activeQualityProfile.description}
              </p>
            </div>

            <p className="text-xs text-slate-400 px-1 leading-relaxed">
              Sound comes from the deck&apos;s on-air mix — mic, music, jingles — not just the device microphone.
            </p>
          </section>
        </div>
      </div>
    </div>
  );
};
