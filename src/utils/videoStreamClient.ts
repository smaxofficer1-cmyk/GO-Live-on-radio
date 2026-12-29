import type {
  StationProfile,
  VideoPictureSource,
  VideoQualityPreset,
  VideoStreamConfig,
  VideoStreamSessionInfo,
} from '../types/studio';
import { buildApiUrl, parseJsonResponseSafe } from './apiOrigin';
import { studioAudio, type LiveStudioMeters } from './audioEngine';
import {
  buildActiveVideoDestinations,
  normalizeVideoStreamConfig,
  validateAndBuildRtmpTarget,
  VIDEO_QUALITY_PROFILES,
} from './videoStreamLogic';

export interface CameraDeviceOption {
  deviceId: string;
  label: string;
}

class VideoStreamClient {
  private canvas: HTMLCanvasElement | null = null;
  private ctx2d: CanvasRenderingContext2D | null = null;
  private previewCanvases = new Set<HTMLCanvasElement>();
  private renderTimer: number | null = null;
  private durationTimer: number | null = null;

  private bannerImg: HTMLImageElement | null = null;
  private bannerImgSrc = '';
  private cameraStream: MediaStream | null = null;
  private cameraVideoEl: HTMLVideoElement | null = null;
  private cameraError: string | null = null;

  private recorder: MediaRecorder | null = null;
  private previewConfig: VideoStreamConfig | null = null;
  private stationMeta: {
    id: string;
    name: string;
    callSign: string;
    trackTitle?: string;
    trackArtist?: string;
    deckPlaying?: boolean;
    meters?: LiveStudioMeters;
  } = {
    id: 'studio-primary',
    name: 'GO Live on radio',
    callSign: 'LIVE-FM',
  };

  private progressHandler: ((info: VideoStreamSessionInfo) => void) | null = null;
  private unloadBound = false;
  private startedAtMs = 0;
  private consecutiveFailures = 0;

  private sessionInfo: VideoStreamSessionInfo = {
    sessionId: null,
    status: 'idle',
    pictureSource: 'banner',
    quality: 'auto',
    effectiveResolution: '1280×720',
    bitrateKbps: 2200,
    bytesSent: 0,
    durationSec: 0,
    message: 'Not streaming',
    destinations: [],
  };

  public getSession(): VideoStreamSessionInfo {
    return {
      ...this.sessionInfo,
      destinations: this.sessionInfo.destinations.map((d) => ({ ...d })),
    };
  }

  public getCameraError(): string | null {
    return this.cameraError;
  }

  public subscribe(handler: (info: VideoStreamSessionInfo) => void): () => void {
    this.progressHandler = handler;
    handler(this.getSession());
    return () => {
      if (this.progressHandler === handler) {
        this.progressHandler = null;
      }
    };
  }

  private emit() {
    this.progressHandler?.(this.getSession());
  }

  private ensureUnloadHook() {
    if (typeof window === 'undefined' || this.unloadBound) return;
    this.unloadBound = true;
    window.addEventListener('beforeunload', () => {
      const sid = this.sessionInfo.sessionId;
      if (sid && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
        const blob = new Blob([JSON.stringify({ sessionId: sid })], {
          type: 'application/json',
        });
        navigator.sendBeacon(buildApiUrl('/api/video-stream/disconnect'), blob);
      }
    });
  }

  private ensureCanvas(quality: VideoQualityPreset): HTMLCanvasElement | null {
    if (typeof document === 'undefined') return null;
    const profile = VIDEO_QUALITY_PROFILES[quality] || VIDEO_QUALITY_PROFILES.auto;
    if (!this.canvas) {
      this.canvas = document.createElement('canvas');
      this.ctx2d = this.canvas.getContext('2d');
    }
    if (this.canvas.width !== profile.width || this.canvas.height !== profile.height) {
      this.canvas.width = profile.width;
      this.canvas.height = profile.height;
    }
    return this.canvas;
  }

  public syncContext(
    station: StationProfile,
    meta: {
      trackTitle?: string;
      trackArtist?: string;
      deckPlaying: boolean;
      meters: LiveStudioMeters;
    }
  ) {
    const cfg = normalizeVideoStreamConfig(station.videoStream, station.coverImage);
    this.previewConfig = cfg;
    this.stationMeta = {
      id: station.id,
      name: station.name,
      callSign: station.callSign,
      trackTitle: meta.trackTitle,
      trackArtist: meta.trackArtist,
      deckPlaying: meta.deckPlaying,
      meters: meta.meters,
    };

    const bannerUrl = cfg.bannerImageUrl || station.coverImage || '';
    if (bannerUrl && bannerUrl !== this.bannerImgSrc && typeof Image !== 'undefined') {
      this.bannerImgSrc = bannerUrl;
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        this.bannerImg = img;
      };
      img.onerror = () => {
        this.bannerImg = null;
      };
      img.src = bannerUrl;
    } else if (!bannerUrl) {
      this.bannerImgSrc = '';
      this.bannerImg = null;
    }

    if (this.renderTimer !== null) {
      this.ensureCanvas(cfg.quality);
    }
  }

  public attachPreviewCanvas(el: HTMLCanvasElement | null): () => void {
    if (!el) return () => {};
    this.previewCanvases.add(el);
    this.ensureRenderLoop();
    return () => {
      this.previewCanvases.delete(el);
      if (this.previewCanvases.size === 0 && !this.recorder) {
        this.stopRenderLoop();
      }
    };
  }

  public async enumerateCameras(): Promise<CameraDeviceOption[]> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
      return [];
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      return devices
        .filter((d) => d.kind === 'videoinput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label || `Camera ${idx + 1}`,
        }));
    } catch {
      return [];
    }
  }

  public async ensureCameraActive(deviceId?: string): Promise<boolean> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      this.cameraError = 'Camera access is not available in this browser.';
      return false;
    }
    this.cameraError = null;
    try {
      const constraints: MediaStreamConstraints = {
        video: deviceId
          ? { deviceId: { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
          : { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
        audio: false,
      };
      const nextStream = await navigator.mediaDevices.getUserMedia(constraints);
      this.stopCameraOnly();
      this.cameraStream = nextStream;

      const vid = document.createElement('video');
      vid.muted = true;
      vid.playsInline = true;
      vid.autoplay = true;
      vid.srcObject = nextStream;
      await vid.play().catch(() => {});
      this.cameraVideoEl = vid;
      this.ensureRenderLoop();
      return true;
    } catch (err) {
      this.cameraError =
        err instanceof Error && /permission|denied|notallowed/i.test(err.message)
          ? 'Camera permission was blocked. Allow camera access or switch Picture to Banner image.'
          : 'No camera detected or camera is busy. Switch Picture to Banner image or reconnect your webcam.';
      return false;
    }
  }

  public stopCameraOnly() {
    if (this.cameraStream) {
      this.cameraStream.getTracks().forEach((t) => t.stop());
      this.cameraStream = null;
    }
    if (this.cameraVideoEl) {
      this.cameraVideoEl.srcObject = null;
      this.cameraVideoEl = null;
    }
  }

  private ensureRenderLoop() {
    if (this.renderTimer !== null || typeof window === 'undefined') return;
    const cfg = this.previewConfig || normalizeVideoStreamConfig(undefined);
    this.ensureCanvas(cfg.quality);
    const drawFrame = () => {
      this.paintCompositionFrame();
    };
    drawFrame();
    this.renderTimer = window.setInterval(drawFrame, 1000 / 24);
  }

  private stopRenderLoop() {
    if (this.renderTimer !== null) {
      window.clearInterval(this.renderTimer);
      this.renderTimer = null;
    }
  }

  private paintCompositionFrame() {
    const cfg = this.previewConfig || normalizeVideoStreamConfig(undefined);
    const canvas = this.ensureCanvas(cfg.quality);
    const ctx = this.ctx2d;
    if (!canvas || !ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    const isCamera =
      cfg.pictureSource === 'camera' &&
      this.cameraVideoEl &&
      this.cameraVideoEl.readyState >= 2 &&
      this.cameraVideoEl.videoWidth > 0;

    // Background fill
    ctx.fillStyle = '#090d13';
    ctx.fillRect(0, 0, w, h);

    if (isCamera && this.cameraVideoEl) {
      const vw = this.cameraVideoEl.videoWidth;
      const vh = this.cameraVideoEl.videoHeight;
      const scale = Math.max(w / vw, h / vh);
      const dw = vw * scale;
      const dh = vh * scale;
      ctx.drawImage(this.cameraVideoEl, (w - dw) / 2, (h - dh) / 2, dw, dh);
    } else if (this.bannerImg && this.bannerImg.naturalWidth > 0) {
      const iw = this.bannerImg.naturalWidth;
      const ih = this.bannerImg.naturalHeight;
      const coverScale = Math.max(w / iw, h / ih);
      const cw = iw * coverScale;
      const ch = ih * coverScale;
      ctx.drawImage(this.bannerImg, (w - cw) / 2, (h - ch) / 2, cw, ch);
    } else {
      const grad = ctx.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, '#0f1722');
      grad.addColorStop(0.55, '#132231');
      grad.addColorStop(1, '#1f1512');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    }

    // Readability bottom scrim & subtle live audio spectrum strip
    const scrim = ctx.createLinearGradient(0, h * 0.52, 0, h);
    scrim.addColorStop(0, 'rgba(6, 9, 12, 0)');
    scrim.addColorStop(1, 'rgba(6, 9, 12, 0.88)');
    ctx.fillStyle = scrim;
    ctx.fillRect(0, h * 0.52, w, h * 0.48);

    const padX = Math.round(w * 0.045);
    const bottomY = Math.round(h * 0.91);

    // Live reactive audio bar indicator synced to studio on-air mix
    const meters = this.stationMeta.meters;
    const micEnergy = (meters?.micRms || 0) * 1.4;
    const musicEnergy = (meters?.musicRms || 0) * 1.4;
    const energy = Math.min(1, Math.max(0.08, micEnergy + musicEnergy));
    const bars = 18;
    const barW = Math.max(3, Math.round(w * 0.005));
    const gap = Math.max(2, Math.round(w * 0.0035));
    const maxBarH = Math.round(h * 0.09);
    const t = Date.now() / 180;
    for (let i = 0; i < bars; i += 1) {
      const wave = 0.35 + 0.65 * Math.abs(Math.sin(t + i * 0.55));
      const bh = Math.max(4, Math.round(maxBarH * energy * wave));
      const bx = w - padX - (bars - i) * (barW + gap);
      const by = bottomY - bh;
      ctx.fillStyle = i % 3 === 0 ? '#FF6B1A' : '#00E5FF';
      ctx.fillRect(bx, by, barW, bh);
    }

    // Station & on-air metadata overlay
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(h * 0.045)}px "Plus Jakarta Sans", system-ui, sans-serif`;
    ctx.fillText(this.stationMeta.name, padX, bottomY - Math.round(h * 0.055));

    const subText =
      this.stationMeta.deckPlaying && this.stationMeta.trackTitle
        ? `${this.stationMeta.trackTitle} · ${this.stationMeta.trackArtist || this.stationMeta.callSign}`
        : `${this.stationMeta.callSign} · On-Air Mix Live`;
    ctx.fillStyle = 'rgba(226, 232, 240, 0.9)';
    ctx.font = `600 ${Math.round(h * 0.028)}px "Public Sans", system-ui, sans-serif`;
    ctx.fillText(subText, padX, bottomY - Math.round(h * 0.01));

    // Mirror onto any attached preview canvases cleanly
    for (const target of this.previewCanvases) {
      const tCtx = target.getContext('2d');
      if (!tCtx || target.width === 0 || target.height === 0) continue;
      tCtx.drawImage(canvas, 0, 0, target.width, target.height);
    }
  }

  public async startStream(
    station: StationProfile,
    configOverride?: VideoStreamConfig
  ): Promise<VideoStreamSessionInfo> {
    this.ensureUnloadHook();
    await this.stopStream();

    const cfg = normalizeVideoStreamConfig(
      configOverride || station.videoStream,
      station.coverImage
    );
    this.previewConfig = cfg;
    const profile = VIDEO_QUALITY_PROFILES[cfg.quality] || VIDEO_QUALITY_PROFILES.auto;
    const destinations = buildActiveVideoDestinations(cfg);

    for (const dest of destinations) {
      const check = validateAndBuildRtmpTarget(dest);
      if (!check.valid) {
        this.sessionInfo = {
          sessionId: null,
          status: 'error',
          pictureSource: cfg.pictureSource,
          quality: cfg.quality,
          effectiveResolution: `${profile.width}×${profile.height}`,
          bitrateKbps: profile.videoBitrateKbps,
          bytesSent: 0,
          durationSec: 0,
          message: check.error || 'Enter a valid stream key to go live.',
          destinations: [],
        };
        this.emit();
        return this.getSession();
      }
    }

    if (cfg.pictureSource === 'camera') {
      const camOk = await this.ensureCameraActive(cfg.cameraDeviceId || undefined);
      if (!camOk) {
        this.sessionInfo = {
          sessionId: null,
          status: 'error',
          pictureSource: cfg.pictureSource,
          quality: cfg.quality,
          effectiveResolution: `${profile.width}×${profile.height}`,
          bitrateKbps: profile.videoBitrateKbps,
          bytesSent: 0,
          durationSec: 0,
          message:
            this.cameraError ||
            'Camera unavailable. Switch Picture source to Banner image or allow camera access.',
          destinations: [],
        };
        this.emit();
        return this.getSession();
      }
    }

    // Unlock audio context so the live video carries the exact studio on-air mix
    studioAudio.unlockAudioContext();
    const mixStream = studioAudio.getMixStream();
    const canvas = this.ensureCanvas(cfg.quality);
    if (!canvas) {
      this.sessionInfo = {
        ...this.sessionInfo,
        status: 'error',
        message: 'Video canvas is not supported in this environment.',
      };
      this.emit();
      return this.getSession();
    }

    this.ensureRenderLoop();

    this.sessionInfo = {
      sessionId: null,
      status: 'connecting',
      pictureSource: cfg.pictureSource,
      quality: cfg.quality,
      effectiveResolution: `${profile.width}×${profile.height}`,
      bitrateKbps: profile.videoBitrateKbps,
      bytesSent: 0,
      durationSec: 0,
      message: `Connecting video stream (${destinations.length} platform${destinations.length > 1 ? 's' : ''})...`,
      destinations: [],
    };
    this.emit();

    try {
      const resp = await fetch(buildApiUrl('/api/video-stream/connect'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          stationId: station.id,
          stationName: station.name,
          quality: cfg.quality,
          pictureSource: cfg.pictureSource,
          destinations,
        }),
      });
      const data = await parseJsonResponseSafe<{
        connected?: boolean;
        sessionId?: string;
        message?: string;
        effectiveResolution?: string;
        bitrateKbps?: number;
        startedAt?: string;
        destinations?: VideoStreamSessionInfo['destinations'];
      }>(resp);
      if (!resp.ok || !data.connected || !data.sessionId) {
        this.sessionInfo = {
          sessionId: null,
          status: 'error',
          pictureSource: cfg.pictureSource,
          quality: cfg.quality,
          effectiveResolution: `${profile.width}×${profile.height}`,
          bitrateKbps: profile.videoBitrateKbps,
          bytesSent: 0,
          durationSec: 0,
          message: data.message || 'Unable to initialize RTMP video relay.',
          destinations: Array.isArray(data.destinations) ? data.destinations : [],
        };
        this.emit();
        return this.getSession();
      }

      this.startedAtMs = Date.now();
      this.consecutiveFailures = 0;
      this.sessionInfo = {
        sessionId: data.sessionId,
        status: 'connecting',
        pictureSource: cfg.pictureSource,
        quality: cfg.quality,
        effectiveResolution: data.effectiveResolution || `${profile.width}×${profile.height}`,
        bitrateKbps: Number(data.bitrateKbps) || profile.videoBitrateKbps,
        bytesSent: 0,
        durationSec: 0,
        startedAt: data.startedAt,
        message: data.message || 'Streaming video & on-air audio...',
        destinations: Array.isArray(data.destinations) ? data.destinations : [],
      };
      this.emit();

      this.durationTimer = window.setInterval(() => {
        this.sessionInfo = {
          ...this.sessionInfo,
          durationSec: Math.max(0, Math.floor((Date.now() - this.startedAtMs) / 1000)),
        };
        this.emit();
      }, 1000);

      // Compose video track + on-air audio mix track
      const videoStream = canvas.captureStream(profile.fps);
      const combined = new MediaStream();
      videoStream.getVideoTracks().forEach((t) => combined.addTrack(t));
      if (mixStream) {
        mixStream.getAudioTracks().forEach((t) => combined.addTrack(t));
      }

      if (typeof MediaRecorder !== 'undefined') {
        const preferredTypes = [
          'video/webm;codecs=vp8,opus',
          'video/webm;codecs=h264,opus',
          'video/webm',
        ];
        const mime = preferredTypes.find((t) => MediaRecorder.isTypeSupported(t)) || '';
        const recorder = mime
          ? new MediaRecorder(combined, {
              mimeType: mime,
              videoBitsPerSecond: profile.videoBitrateKbps * 1000,
              audioBitsPerSecond: profile.audioBitrateKbps * 1000,
            })
          : new MediaRecorder(combined);

        const activeSessionId = String(data.sessionId);
        recorder.ondataavailable = async (ev) => {
          if (!ev.data || ev.data.size === 0) return;
          if (this.sessionInfo.sessionId !== activeSessionId) return;
          try {
            const chunkResp = await fetch(
              buildApiUrl(`/api/video-stream/chunk/${encodeURIComponent(activeSessionId)}`),
              {
                method: 'POST',
                headers: {
                  'Content-Type': ev.data.type || 'video/webm',
                },
                body: ev.data,
              }
            );
            const payload = await parseJsonResponseSafe<{
              ok?: boolean;
              status?: VideoStreamSessionInfo['status'];
              bytesSent?: number;
              message?: string;
              destinations?: VideoStreamSessionInfo['destinations'];
            }>(chunkResp).catch(() => ({
              ok: undefined,
              status: undefined,
              bytesSent: undefined,
              message: undefined,
              destinations: undefined,
            }));
            if (this.sessionInfo.sessionId !== activeSessionId) return;

            if (!chunkResp.ok || payload.ok === false || payload.status === 'error') {
              this.sessionInfo = {
                ...this.sessionInfo,
                status: 'error',
                bytesSent: Number(payload.bytesSent) || this.sessionInfo.bytesSent,
                message:
                  payload.message ||
                  'Platform RTMP connection rejected. Check your stream key and server URL.',
                destinations: Array.isArray(payload.destinations)
                  ? payload.destinations
                  : this.sessionInfo.destinations,
              };
              this.emit();
              this.stopRecorderOnly();
              return;
            }

            this.consecutiveFailures = 0;
            this.sessionInfo = {
              ...this.sessionInfo,
              status: payload.status === 'live' ? 'live' : 'connecting',
              bytesSent: Number(payload.bytesSent) || this.sessionInfo.bytesSent,
              message: payload.message || this.sessionInfo.message,
              destinations: Array.isArray(payload.destinations)
                ? payload.destinations
                : this.sessionInfo.destinations,
            };
            this.emit();
          } catch {
            this.consecutiveFailures += 1;
            if (this.consecutiveFailures >= 3) {
              this.sessionInfo = {
                ...this.sessionInfo,
                status: 'reconnecting',
                message: 'Reconnecting video upload to studio relay...',
              };
              this.emit();
            }
          }
        };

        recorder.start(1000);
        this.recorder = recorder;
      }

      return this.getSession();
    } catch (err) {
      this.sessionInfo = {
        ...this.sessionInfo,
        status: 'error',
        message: err instanceof Error ? err.message : 'Unable to start video stream.',
      };
      this.emit();
      return this.getSession();
    }
  }

  private stopRecorderOnly() {
    if (this.recorder && this.recorder.state !== 'inactive') {
      try {
        this.recorder.stop();
      } catch {
        // Ignore stop error
      }
    }
    this.recorder = null;
    if (this.durationTimer !== null) {
      window.clearInterval(this.durationTimer);
      this.durationTimer = null;
    }
  }

  public async stopStream(): Promise<VideoStreamSessionInfo> {
    this.stopRecorderOnly();
    const prevId = this.sessionInfo.sessionId;
    if (prevId) {
      await fetch(buildApiUrl('/api/video-stream/disconnect'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: prevId }),
      }).catch(() => {});
    }
    if (this.previewCanvases.size === 0) {
      this.stopRenderLoop();
    }
    this.sessionInfo = {
      ...this.sessionInfo,
      sessionId: null,
      status: 'idle',
      durationSec: 0,
      bytesSent: 0,
      message: 'Not streaming',
      destinations: [],
    };
    this.emit();
    return this.getSession();
  }
}

export const videoStreamClient = new VideoStreamClient();
