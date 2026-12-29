// Real HTMLAudioElement playback + Web Audio Live Sound Card DSP,
// custom Jingle playback, real-time RMS LED meters, and bidirectional Auto-Ducking engine

import type { MixerState, TrackItem } from '../types/studio';
import {
  classifyDiagnosticDevices,
  classifyMicConnectFailure,
  computeAutoDuckingLevels,
  computeDenoiseGateGain,
  matchHeadsetDevices,
  matchLiveSoundCardDevices,
  type AudioDeviceInfoLite,
  type AutoDuckingOutput,
  type DiagnosticDeviceEntry,
} from './duckingLogic';

function computeCrossfadeGains(crossfadePercent: number): {
  deckAGain: number;
  deckBGain: number;
} {
  const pct = Math.max(0, Math.min(100, Number(crossfadePercent) || 0)) / 100;
  return {
    deckAGain: Number(Math.cos((pct * Math.PI) / 2).toFixed(4)),
    deckBGain: Number(Math.sin((pct * Math.PI) / 2).toFixed(4)),
  };
}

export interface LiveStudioMeters extends AutoDuckingOutput {
  micRms: number;
  musicRms: number;
  isSpeaking: boolean;
  micConnected: boolean;
  micDeviceLabel: string;
  manualSpeakActive: boolean;
  hardwareDetected: boolean;
  noiseReductionDb: number;
  denoiseGateOpen: boolean;
}

export interface SoundCardConnectResult {
  connected: boolean;
  label: string;
  error?: string;
  errorKind?: 'permission' | 'not-found' | 'busy' | 'unsupported';
  steps?: string[];
  permissionBlocked?: boolean;
  inIframe?: boolean;
  isStandalonePwa?: boolean;
}

export interface AudioDiagnosticsSnapshot {
  checkedAt: string;
  permissionState: 'granted' | 'denied' | 'prompt' | 'unsupported';
  isSecureContext: boolean;
  inIframe: boolean;
  isStandalonePwa: boolean;
  mediaDevicesSupported: boolean;
  setSinkIdSupported: boolean;
  audioContextState: string;
  sampleRate: number | null;
  micConnected: boolean;
  activeMicLabel: string;
  activeMicSettings: {
    sampleRate?: number;
    channelCount?: number;
    echoCancellation?: boolean | string;
    noiseSuppression?: boolean;
    autoGainControl?: boolean;
    deviceId?: string;
  } | null;
  inputs: DiagnosticDeviceEntry[];
  outputs: DiagnosticDeviceEntry[];
  hasMaskedLabels: boolean;
  f998Detected: boolean;
  noiseFloorDb: number;
}

class StudioAudioEngine {
  private ctx: AudioContext | null = null;
  private deckAudio: HTMLAudioElement | null = null;
  private jingleAudio: HTMLAudioElement | null = null;
  private mixDestination: MediaStreamAudioDestinationNode | null = null;

  // F998 Live Sound Card / Microphone input + Studio Denoise DSP chain
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micHighpass: BiquadFilterNode | null = null;
  private micHumNotch60: BiquadFilterNode | null = null;
  private micHumNotch120: BiquadFilterNode | null = null;
  private micMudDip: BiquadFilterNode | null = null;
  private micPresence: BiquadFilterNode | null = null;
  private micLowpassHiss: BiquadFilterNode | null = null;
  private micPreGateAnalyser: AnalyserNode | null = null;
  private micDenoiseGateGain: GainNode | null = null;
  private micGain: GainNode | null = null;
  private micCompressor: DynamicsCompressorNode | null = null;
  private micMonitorGain: GainNode | null = null;
  private micAnalyser: AnalyserNode | null = null;
  private micDeviceLabel = '';
  private hardwareDetected = false;
  private manualSpeakActive = false;
  private lastVoiceDetectedAt = 0;
  private adaptiveNoiseFloorRms = 0.012;
  private lastNoiseReductionDb = 0;
  private lastDenoiseGateOpen = false;

  private micTimeDomainBuf: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(256));
  private micPreGateBuf: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(256));

  private currentTrackId: string | null = null;
  private currentAudioSrc: string | null = null;
  private endedCallback: (() => void) | null = null;
  private errorCallback: ((msg: string) => void) | null = null;
  private lastDeckPlaying = false;
  private outputDeviceId = '';
  private playRequestToken = 0;

  // Cached RMS envelopes for uploaded tracks (fps = 15) so Music LEDs dance without Web Audio hijack
  private uploadedPeaksCache = new Map<string, { peaks: number[]; fps: number }>();
  private decodingUrls = new Set<string>();

  private deckMediaSource: MediaElementAudioSourceNode | null = null;
  private deckMasterGain: GainNode | null = null;
  private deckBAudio: HTMLAudioElement | null = null;
  private deckBMediaSource: MediaElementAudioSourceNode | null = null;
  private deckBMasterGain: GainNode | null = null;
  private deckBRoutedViaWebAudio = false;
  private deckBTrackId: string | null = null;
  private deckBAudioSrc: string | null = null;
  private deckBEndedCallback: (() => void) | null = null;
  private deckBRequestToken = 0;
  private crossfadePercent = 50;

  private jingleMediaSource: MediaElementAudioSourceNode | null = null;
  private jingleMasterGain: GainNode | null = null;
  private mixKeepaliveOsc: OscillatorNode | null = null;
  private mixKeepaliveGain: GainNode | null = null;
  private deckRoutedViaWebAudio = false;
  private jingleRoutedViaWebAudio = false;

  // Master Broadcast DSP Chain (10-band EQ -> Compressor -> Brickwall Limiter)
  private masterDspInput: GainNode | null = null;
  private masterEqFilters: BiquadFilterNode[] = [];
  private masterCompressor: DynamicsCompressorNode | null = null;
  private masterLimiter: DynamicsCompressorNode | null = null;
  private masterDspOutput: GainNode | null = null;

  private ensureMasterDspChain(ctx: AudioContext): AudioNode | null {
    if (this.masterDspInput && this.masterDspOutput) {
      return this.masterDspInput;
    }
    try {
      const input = ctx.createGain();
      input.gain.value = 1;

      const freqs = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
      const filters: BiquadFilterNode[] = freqs.map((freq, idx) => {
        const f = ctx.createBiquadFilter();
        f.type = idx === 0 ? 'lowshelf' : idx === freqs.length - 1 ? 'highshelf' : 'peaking';
        f.frequency.value = freq;
        f.Q.value = 1.1;
        f.gain.value = 0;
        return f;
      });

      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -18;
      comp.knee.value = 12;
      comp.ratio.value = 4;
      comp.attack.value = 0.006;
      comp.release.value = 0.18;

      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -1;
      limiter.knee.value = 0;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.001;
      limiter.release.value = 0.08;

      const output = ctx.createGain();
      output.gain.value = 1;

      let prev: AudioNode = input;
      for (const f of filters) {
        prev.connect(f);
        prev = f;
      }
      prev.connect(comp);
      comp.connect(limiter);
      limiter.connect(output);

      output.connect(ctx.destination);
      if (this.mixDestination) {
        output.connect(this.mixDestination);
      }

      this.masterDspInput = input;
      this.masterEqFilters = filters;
      this.masterCompressor = comp;
      this.masterLimiter = limiter;
      this.masterDspOutput = output;
      return input;
    } catch {
      return null;
    }
  }

  private ensureAudioContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      try {
        this.ctx = new AudioCtx();
      } catch {
        return null;
      }
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    if (!this.mixDestination && this.ctx) {
      try {
        this.mixDestination = this.ctx.createMediaStreamDestination();
        // Keepalive ultra-low (-100dB) signal so MediaRecorder emits continuous valid packets even when muted/idle
        if (!this.mixKeepaliveOsc) {
          const osc = this.ctx.createOscillator();
          const keepGain = this.ctx.createGain();
          osc.type = 'sine';
          osc.frequency.value = 24;
          keepGain.gain.value = 0.00001;
          osc.connect(keepGain);
          keepGain.connect(this.mixDestination);
          osc.start();
          this.mixKeepaliveOsc = osc;
          this.mixKeepaliveGain = keepGain;
        }
      } catch {
        // Ignore if unsupported
      }
    }
    this.ensureMasterDspChain(this.ctx);
    this.connectDeckToMixGraph();
    this.connectDeckBToMixGraph();
    this.connectJingleToMixGraph();
    return this.ctx;
  }

  private connectDeckToMixGraph() {
    if (this.deckRoutedViaWebAudio || !this.deckAudio || !this.ctx) return;
    if (typeof this.ctx.createMediaElementSource !== 'function') return;
    try {
      const src = this.ctx.createMediaElementSource(this.deckAudio);
      const gain = this.ctx.createGain();
      gain.gain.value = 0.75;
      src.connect(gain);
      const dspIn = this.ensureMasterDspChain(this.ctx);
      if (dspIn) {
        gain.connect(dspIn);
      } else {
        gain.connect(this.ctx.destination);
        if (this.mixDestination) {
          gain.connect(this.mixDestination);
        }
      }
      this.deckMediaSource = src;
      this.deckMasterGain = gain;
      this.deckRoutedViaWebAudio = true;
      this.deckAudio.volume = 1;
    } catch {
      // Fallback cleanly to native HTMLAudioElement output
    }
  }

  private connectDeckBToMixGraph() {
    if (this.deckBRoutedViaWebAudio || !this.deckBAudio || !this.ctx) return;
    if (typeof this.ctx.createMediaElementSource !== 'function') return;
    try {
      const src = this.ctx.createMediaElementSource(this.deckBAudio);
      const gain = this.ctx.createGain();
      gain.gain.value = 0.75;
      src.connect(gain);
      const dspIn = this.ensureMasterDspChain(this.ctx);
      if (dspIn) {
        gain.connect(dspIn);
      } else {
        gain.connect(this.ctx.destination);
        if (this.mixDestination) {
          gain.connect(this.mixDestination);
        }
      }
      this.deckBMediaSource = src;
      this.deckBMasterGain = gain;
      this.deckBRoutedViaWebAudio = true;
      this.deckBAudio.volume = 1;
    } catch {
      // Fallback cleanly to native HTMLAudioElement output
    }
  }

  private connectJingleToMixGraph() {
    if (this.jingleRoutedViaWebAudio || !this.jingleAudio || !this.ctx) return;
    if (typeof this.ctx.createMediaElementSource !== 'function') return;
    try {
      const src = this.ctx.createMediaElementSource(this.jingleAudio);
      const gain = this.ctx.createGain();
      gain.gain.value = 0.5;
      src.connect(gain);
      const dspIn = this.ensureMasterDspChain(this.ctx);
      if (dspIn) {
        gain.connect(dspIn);
      } else {
        gain.connect(this.ctx.destination);
        if (this.mixDestination) {
          gain.connect(this.mixDestination);
        }
      }
      this.jingleMediaSource = src;
      this.jingleMasterGain = gain;
      this.jingleRoutedViaWebAudio = true;
      this.jingleAudio.volume = 1;
    } catch {
      // Fallback cleanly to native HTMLAudioElement output
    }
  }

  private ensureDeckAudio(): HTMLAudioElement | null {
    if (typeof window === 'undefined') return null;
    if (!this.deckAudio) {
      const el = new Audio();
      el.crossOrigin = 'anonymous';
      el.preload = 'auto';
      el.muted = false;
      el.volume = 0.75;
      el.setAttribute('playsinline', 'true');
      el.addEventListener('ended', () => {
        if (!el.loop && this.endedCallback) {
          this.endedCallback();
        }
      });
      el.addEventListener('error', () => {
        if (this.errorCallback) {
          this.errorCallback('Unable to play this audio track in the current browser.');
        }
      });
      this.deckAudio = el;
      this.connectDeckToMixGraph();
    }
    return this.deckAudio;
  }

  private decodeUploadedPeaks(url: string) {
    if (this.uploadedPeaksCache.has(url) || this.decodingUrls.has(url)) return;
    const ctx = this.ensureAudioContext();
    if (!ctx) return;
    this.decodingUrls.add(url);
    fetch(url)
      .then((res) => res.arrayBuffer())
      .then((buf) => ctx.decodeAudioData(buf))
      .then((audioBuf) => {
        const ch = audioBuf.getChannelData(0);
        const fps = 15;
        const step = Math.max(1, Math.floor(audioBuf.sampleRate / fps));
        const peaks: number[] = [];
        for (let i = 0; i < ch.length; i += step) {
          let sumSq = 0;
          const end = Math.min(ch.length, i + step);
          const count = end - i;
          for (let j = i; j < end; j += 1) {
            sumSq += ch[j] * ch[j];
          }
          peaks.push(count > 0 ? Math.min(1, Math.sqrt(sumSq / count) * 2.5) : 0);
        }
        this.uploadedPeaksCache.set(url, { peaks, fps });
      })
      .catch(() => {
        // Ignore decode fallback failures; dynamic pulse still animates
      })
      .finally(() => {
        this.decodingUrls.delete(url);
      });
  }

  public unlockAudioContext() {
    this.ensureAudioContext();
  }

  public setCallbacks(onEnded: () => void, onError?: (msg: string) => void) {
    this.endedCallback = onEnded;
    this.errorCallback = onError || null;
  }

  public async enumerateSoundCardDevices(): Promise<{
    inputs: AudioDeviceInfoLite[];
    outputs: AudioDeviceInfoLite[];
    matchedInputId: string;
    matchedOutputId: string;
    isHardwareDetected: boolean;
    hardwareLabel: string;
  }> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
      return matchLiveSoundCardDevices([]);
    }
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const mapped = list.map((d, idx) => ({
        deviceId: d.deviceId,
        kind: d.kind,
        label:
          d.label ||
          (d.kind === 'audioinput'
            ? `Sound Card / Mic Input ${idx + 1}`
            : `Audio Output ${idx + 1}`),
      }));
      const matched = matchLiveSoundCardDevices(mapped);
      this.hardwareDetected = matched.isHardwareDetected;
      return matched;
    } catch {
      return matchLiveSoundCardDevices([]);
    }
  }

  public async connectSoundCardMic(
    deviceId?: string,
    noiseFilter = true
  ): Promise<SoundCardConnectResult> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      return {
        connected: false,
        label: '',
        errorKind: 'unsupported',
        error: 'Microphone / Live Sound Card API requires HTTPS or localhost.',
      };
    }

    const inIframe =
      typeof window !== 'undefined' && window.self !== window.top;
    const isStandalonePwa =
      typeof window !== 'undefined' &&
      (Boolean(window.matchMedia?.('(display-mode: standalone)').matches) ||
        Boolean((navigator as unknown as { standalone?: boolean }).standalone));

    // Release previous stream SYNCHRONOUSLY inside user gesture BEFORE calling getUserMedia
    // so Android/Windows USB OTG drivers don't report NotReadableError and browsers retain user activation.
    this.disconnectSoundCardMic();

    const firstConstraints: MediaStreamConstraints = deviceId
      ? {
          audio: {
            deviceId: { ideal: deviceId },
            echoCancellation: false,
            noiseSuppression: Boolean(noiseFilter),
            autoGainControl: false,
          },
        }
      : {
          audio: {
            echoCancellation: false,
            noiseSuppression: Boolean(noiseFilter),
            autoGainControl: false,
          },
        };

    const firstAttemptPromise = navigator.mediaDevices.getUserMedia(firstConstraints);

    const tryAcquireStream = async (): Promise<MediaStream> => {
      const fallbacks: MediaStreamConstraints[] = deviceId
        ? [
            { audio: { deviceId: { ideal: deviceId } } },
            {
              audio: {
                echoCancellation: false,
                noiseSuppression: Boolean(noiseFilter),
                autoGainControl: false,
              },
            },
            { audio: true },
          ]
        : [{ audio: true }];

      try {
        return await firstAttemptPromise;
      } catch (firstErr) {
        let lastErr: unknown = firstErr;
        const firstName = firstErr instanceof DOMException ? firstErr.name : '';
        if (
          firstName === 'NotAllowedError' ||
          firstName === 'PermissionDeniedError' ||
          firstName === 'SecurityError'
        ) {
          throw firstErr;
        }
        for (const constraints of fallbacks) {
          try {
            return await navigator.mediaDevices.getUserMedia(constraints);
          } catch (err) {
            lastErr = err;
            const name = err instanceof DOMException ? err.name : '';
            if (
              name === 'NotAllowedError' ||
              name === 'PermissionDeniedError' ||
              name === 'SecurityError'
            ) {
              throw err;
            }
          }
        }
        throw lastErr;
      }
    };

    try {
      const stream = await tryAcquireStream();
      const track = stream.getAudioTracks()[0];
      const trackLabel = track?.label || 'F998 Live Sound Card Input';

      const ctx = this.ensureAudioContext();
      if (ctx) {
        const src = ctx.createMediaStreamSource(stream);

        // Stage 1: Sub-bass rumble, wind & AC thump cut
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = noiseFilter ? 115 : 40;
        hp.Q.value = 0.707;

        // Stage 2: 60 Hz & 120 Hz USB/AC electrical hum notch filters
        const notch60 = ctx.createBiquadFilter();
        notch60.type = 'notch';
        notch60.frequency.value = 60;
        notch60.Q.value = 6;

        const notch120 = ctx.createBiquadFilter();
        notch120.type = 'notch';
        notch120.frequency.value = 120;
        notch120.Q.value = 6;

        // Stage 3: Anti-mud room boxiness reduction (280 Hz) & broadcast vocal clarity (3.2 kHz)
        const mudDip = ctx.createBiquadFilter();
        mudDip.type = 'peaking';
        mudDip.frequency.value = 280;
        mudDip.Q.value = 1.2;
        mudDip.gain.value = noiseFilter ? -2.5 : 0;

        const presence = ctx.createBiquadFilter();
        presence.type = 'peaking';
        presence.frequency.value = 3200;
        presence.Q.value = 1.1;
        presence.gain.value = 2.5;

        // Stage 4: High-frequency hiss & static cut (rolls off white noise above ~10.5 kHz)
        const lowpassHiss = ctx.createBiquadFilter();
        lowpassHiss.type = 'lowpass';
        lowpassHiss.frequency.value = noiseFilter ? 10500 : 18500;
        lowpassHiss.Q.value = 0.707;

        // Stage 5: Pre-gate analyser + adaptive spectral-floor Denoise Gate
        const preGateAnalyser = ctx.createAnalyser();
        preGateAnalyser.fftSize = 256;
        preGateAnalyser.smoothingTimeConstant = 0.45;

        const denoiseGateGain = ctx.createGain();
        denoiseGateGain.gain.value = 1;

        const micGain = ctx.createGain();
        micGain.gain.value = 0.75;

        // Stage 6: Broadcast vocal Dynamics Compressor
        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = -18;
        compressor.knee.value = 12;
        compressor.ratio.value = 4;
        compressor.attack.value = 0.005;
        compressor.release.value = 0.16;

        const micAnalyser = ctx.createAnalyser();
        micAnalyser.fftSize = 256;
        micAnalyser.smoothingTimeConstant = 0.55;

        const micMonitorGain = ctx.createGain();
        micMonitorGain.gain.value = 0;

        src.connect(hp);
        hp.connect(notch60);
        notch60.connect(notch120);
        notch120.connect(mudDip);
        mudDip.connect(presence);
        presence.connect(lowpassHiss);
        lowpassHiss.connect(preGateAnalyser);
        preGateAnalyser.connect(denoiseGateGain);
        denoiseGateGain.connect(micGain);
        micGain.connect(compressor);
        compressor.connect(micAnalyser);

        if (this.mixDestination) {
          micAnalyser.connect(this.mixDestination);
        }
        micAnalyser.connect(micMonitorGain);
        micMonitorGain.connect(ctx.destination);

        this.micSource = src;
        this.micHighpass = hp;
        this.micHumNotch60 = notch60;
        this.micHumNotch120 = notch120;
        this.micMudDip = mudDip;
        this.micPresence = presence;
        this.micLowpassHiss = lowpassHiss;
        this.micPreGateAnalyser = preGateAnalyser;
        this.micDenoiseGateGain = denoiseGateGain;
        this.micGain = micGain;
        this.micCompressor = compressor;
        this.micMonitorGain = micMonitorGain;
        this.micAnalyser = micAnalyser;
      }

      this.micStream = stream;
      this.micDeviceLabel = trackLabel;
      this.adaptiveNoiseFloorRms = 0.012;

      const devSummary = await this.enumerateSoundCardDevices();
      this.hardwareDetected =
        devSummary.isHardwareDetected ||
        /f998|sound\s*card|usb|otg|headset/i.test(trackLabel);

      return { connected: true, label: trackLabel };
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      const rawMsg = err instanceof Error ? err.message : '';
      const info = classifyMicConnectFailure({
        errorName: name,
        errorMessage: rawMsg,
        inIframe,
        isStandalonePwa,
      });

      return {
        connected: false,
        label: '',
        permissionBlocked: info.permissionBlocked,
        errorKind: info.errorKind,
        steps: info.steps,
        inIframe,
        isStandalonePwa,
        error: info.message,
      };
    }
  }

  public disconnectSoundCardMic() {
    this.micStream?.getTracks().forEach((t) => t.stop());
    this.micStream = null;
    try {
      this.micSource?.disconnect();
      this.micHighpass?.disconnect();
      this.micHumNotch60?.disconnect();
      this.micHumNotch120?.disconnect();
      this.micMudDip?.disconnect();
      this.micPresence?.disconnect();
      this.micLowpassHiss?.disconnect();
      this.micPreGateAnalyser?.disconnect();
      this.micDenoiseGateGain?.disconnect();
      this.micGain?.disconnect();
      this.micCompressor?.disconnect();
      this.micMonitorGain?.disconnect();
      this.micAnalyser?.disconnect();
    } catch {
      // Ignore disconnect errors
    }
    this.micSource = null;
    this.micHighpass = null;
    this.micHumNotch60 = null;
    this.micHumNotch120 = null;
    this.micMudDip = null;
    this.micPresence = null;
    this.micLowpassHiss = null;
    this.micPreGateAnalyser = null;
    this.micDenoiseGateGain = null;
    this.micGain = null;
    this.micCompressor = null;
    this.micMonitorGain = null;
    this.micAnalyser = null;
    this.micDeviceLabel = '';
    this.lastNoiseReductionDb = 0;
    this.lastDenoiseGateOpen = false;
  }

  public async getAudioDiagnosticsSnapshot(): Promise<AudioDiagnosticsSnapshot> {
    let permissionState: AudioDiagnosticsSnapshot['permissionState'] = 'unsupported';
    if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
      try {
        const res = await navigator.permissions.query({
          name: 'microphone' as PermissionName,
        });
        if (res.state === 'granted' || res.state === 'denied' || res.state === 'prompt') {
          permissionState = res.state;
        }
      } catch {
        permissionState = 'unsupported';
      }
    }

    const mediaDevicesSupported = Boolean(
      typeof navigator !== 'undefined' &&
        navigator.mediaDevices &&
        typeof navigator.mediaDevices.enumerateDevices === 'function' &&
        typeof navigator.mediaDevices.getUserMedia === 'function'
    );

    let rawList: AudioDeviceInfoLite[] = [];
    if (mediaDevicesSupported) {
      try {
        const enumerated = await navigator.mediaDevices.enumerateDevices();
        rawList = enumerated.map((d) => ({
          deviceId: d.deviceId,
          kind: d.kind,
          label: d.label,
        }));
      } catch {
        rawList = [];
      }
    }

    const classified = classifyDiagnosticDevices(rawList);
    if (
      permissionState === 'unsupported' &&
      (this.micStream || (rawList.length > 0 && !classified.hasMaskedLabels))
    ) {
      permissionState = 'granted';
    }
    const activeTrack = this.micStream?.getAudioTracks()[0] || null;
    const settings = activeTrack?.getSettings ? activeTrack.getSettings() : null;

    const audioPrototype =
      typeof HTMLAudioElement !== 'undefined'
        ? (HTMLAudioElement.prototype as HTMLAudioElement & {
            setSinkId?: (id: string) => Promise<void>;
          })
        : null;

    return {
      checkedAt: new Date().toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }),
      permissionState,
      isSecureContext: typeof window !== 'undefined' ? Boolean(window.isSecureContext) : false,
      inIframe: typeof window !== 'undefined' ? window.self !== window.top : false,
      isStandalonePwa:
        typeof window !== 'undefined' &&
        (Boolean(window.matchMedia?.('(display-mode: standalone)').matches) ||
          Boolean((navigator as unknown as { standalone?: boolean }).standalone)),
      mediaDevicesSupported,
      setSinkIdSupported: Boolean(audioPrototype && typeof audioPrototype.setSinkId === 'function'),
      audioContextState: this.ctx ? this.ctx.state : 'idle',
      sampleRate: this.ctx ? this.ctx.sampleRate : null,
      micConnected: Boolean(this.micStream),
      activeMicLabel: this.micDeviceLabel,
      activeMicSettings: settings
        ? {
            sampleRate: settings.sampleRate,
            channelCount: settings.channelCount,
            echoCancellation: settings.echoCancellation,
            noiseSuppression: settings.noiseSuppression,
            autoGainControl: settings.autoGainControl,
            deviceId: settings.deviceId,
          }
        : null,
      inputs: classified.inputs,
      outputs: classified.outputs,
      hasMaskedLabels: classified.hasMaskedLabels,
      f998Detected: classified.f998Detected || /f998|usb|otg|sound\s*card/i.test(this.micDeviceLabel),
      noiseFloorDb: Math.round(20 * Math.log10(Math.max(0.001, this.adaptiveNoiseFloorRms))),
    };
  }

  public async setOutputDevice(deviceId?: string): Promise<boolean> {
    this.outputDeviceId = deviceId || '';
    const el = this.ensureDeckAudio() as (HTMLAudioElement & {
      setSinkId?: (id: string) => Promise<void>;
    }) | null;
    if (!deviceId || !el?.setSinkId) return false;
    try {
      await el.setSinkId(deviceId);
      if (this.jingleAudio) {
        const jEl = this.jingleAudio as HTMLAudioElement & {
          setSinkId?: (id: string) => Promise<void>;
        };
        if (jEl.setSinkId) await jEl.setSinkId(deviceId);
      }
      return true;
    } catch {
      return false;
    }
  }

  public async detectAndRouteHeadset(
    preferredInputId?: string,
    preferredOutputId?: string
  ): Promise<{
    routedOutputId: string;
    routedOutputLabel: string;
    routedInputId: string;
    routedInputLabel: string;
    setSinkIdSupported: boolean;
    isHeadsetDetected: boolean;
  }> {
    const el = this.ensureDeckAudio() as (HTMLAudioElement & {
      setSinkId?: (id: string) => Promise<void>;
    }) | null;
    const setSinkIdSupported = Boolean(el && typeof el.setSinkId === 'function');

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
      return {
        routedOutputId: preferredOutputId || '',
        routedOutputLabel: 'Device Headset / Headphones',
        routedInputId: preferredInputId || '',
        routedInputLabel: 'Default Headset Mic',
        setSinkIdSupported,
        isHeadsetDetected: false,
      };
    }

    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const mapped = list.map((d, idx) => ({
        deviceId: d.deviceId,
        kind: d.kind,
        label:
          d.label ||
          (d.kind === 'audioinput'
            ? `Headset / Mic Input ${idx + 1}`
            : `Headset / Audio Output ${idx + 1}`),
      }));
      const matched = matchHeadsetDevices(mapped);
      const chosenOutId = preferredOutputId || matched.matchedOutputId || '';
      const chosenOutObj =
        matched.outputs.find((d) => d.deviceId === chosenOutId) || matched.outputs[0];
      const chosenInId = preferredInputId || matched.matchedInputId || '';
      const chosenInObj =
        matched.inputs.find((d) => d.deviceId === chosenInId) || matched.inputs[0];

      if (chosenOutId && setSinkIdSupported) {
        await this.setOutputDevice(chosenOutId);
      }

      return {
        routedOutputId: chosenOutId,
        routedOutputLabel: chosenOutObj?.label || matched.headsetLabel,
        routedInputId: chosenInId,
        routedInputLabel: chosenInObj?.label || 'Default Headset Mic',
        setSinkIdSupported,
        isHeadsetDetected: matched.isHeadsetDetected,
      };
    } catch {
      return {
        routedOutputId: preferredOutputId || '',
        routedOutputLabel: 'Device Headset / Headphones',
        routedInputId: preferredInputId || '',
        routedInputLabel: 'Default Headset Mic',
        setSinkIdSupported,
        isHeadsetDetected: false,
      };
    }
  }

  public setManualSpeak(active: boolean) {
    this.ensureAudioContext();
    this.manualSpeakActive = active;
    if (active) {
      this.lastVoiceDetectedAt = performance.now();
    }
  }

  public getManualSpeak(): boolean {
    return this.manualSpeakActive;
  }

  public async playTrack(
    track: TrackItem,
    mixer: MixerState,
    options?: { startOffsetSec?: number; loop?: boolean }
  ): Promise<boolean> {
    this.ensureAudioContext();
    const deck = this.ensureDeckAudio();
    if (!deck) return false;

    const requestToken = ++this.playRequestToken;

    if (!track.audioUrl) {
      this.lastDeckPlaying = false;
      if (this.errorCallback) {
        this.errorCallback(`"${track.title}" has no audio file attached. Upload an audio file to play.`);
      }
      return false;
    }

    const targetSrc = track.audioUrl;
    const isNewSource =
      this.currentTrackId !== track.id || this.currentAudioSrc !== targetSrc;

    this.currentTrackId = track.id;
    this.currentAudioSrc = targetSrc;
    this.lastDeckPlaying = true;

    deck.loop = Boolean(options?.loop);
    deck.muted = false;

    this.decodeUploadedPeaks(targetSrc);

    if (isNewSource) {
      if (!deck.paused) {
        deck.pause();
      }
      deck.src = targetSrc;
      deck.load();
    }

    if (typeof options?.startOffsetSec === 'number' && options.startOffsetSec > 0) {
      try {
        deck.currentTime = Math.max(0, options.startOffsetSec);
      } catch {
        // Ignore seek before metadata ready
      }
    }

    this.applyMixer(mixer, true);

    try {
      await deck.play();
      if (requestToken !== this.playRequestToken) {
        return false;
      }
      return true;
    } catch {
      if (requestToken !== this.playRequestToken) {
        return false;
      }
      if (this.errorCallback) {
        this.errorCallback('Tap Play again to start audio playback.');
      }
      return false;
    }
  }

  public pause() {
    this.playRequestToken += 1;
    this.lastDeckPlaying = false;
    if (this.deckAudio && !this.deckAudio.paused) {
      this.deckAudio.pause();
    }
  }

  public async resume(mixer: MixerState): Promise<boolean> {
    this.ensureAudioContext();
    if (!this.deckAudio || !this.deckAudio.src) return false;
    this.lastDeckPlaying = true;
    this.applyMixer(mixer, true);
    try {
      await this.deckAudio.play();
      return true;
    } catch {
      return false;
    }
  }

  public seek(seconds: number) {
    if (!this.deckAudio) return;
    try {
      this.deckAudio.currentTime = Math.max(0, seconds);
    } catch {
      // Ignore invalid seek
    }
  }

  public setLoop(loop: boolean) {
    if (!this.deckAudio) return;
    this.deckAudio.loop = loop;
  }

  public getNativeCurrentTime(): number | null {
    if (!this.deckAudio) return null;
    return Number.isFinite(this.deckAudio.currentTime) ? this.deckAudio.currentTime : null;
  }

  public getNativeDuration(): number | null {
    if (!this.deckAudio) return null;
    return Number.isFinite(this.deckAudio.duration) && this.deckAudio.duration > 0
      ? this.deckAudio.duration
      : null;
  }

  public isAudioElementPlaying(): boolean {
    return Boolean(this.deckAudio && !this.deckAudio.paused && !this.deckAudio.ended);
  }

  private ensureDeckBAudio(): HTMLAudioElement | null {
    if (typeof window === 'undefined') return null;
    if (!this.deckBAudio) {
      const el = new Audio();
      el.crossOrigin = 'anonymous';
      el.preload = 'auto';
      el.muted = false;
      el.volume = 0.75;
      el.setAttribute('playsinline', 'true');
      el.addEventListener('ended', () => {
        if (!el.loop && this.deckBEndedCallback) {
          this.deckBEndedCallback();
        }
      });
      this.deckBAudio = el;
      this.connectDeckBToMixGraph();
    }
    return this.deckBAudio;
  }

  public setDeckBEndedCallback(cb: (() => void) | null) {
    this.deckBEndedCallback = cb;
  }

  public async playDeckBTrack(
    track: TrackItem,
    mixer: MixerState,
    options?: { startOffsetSec?: number; loop?: boolean }
  ): Promise<boolean> {
    this.ensureAudioContext();
    const deckB = this.ensureDeckBAudio();
    if (!deckB || !track.audioUrl) return false;
    const token = ++this.deckBRequestToken;
    const isNewSource =
      this.deckBTrackId !== track.id || this.deckBAudioSrc !== track.audioUrl;
    this.deckBTrackId = track.id;
    this.deckBAudioSrc = track.audioUrl;
    deckB.loop = Boolean(options?.loop);
    deckB.muted = false;
    if (isNewSource) {
      if (!deckB.paused) deckB.pause();
      deckB.src = track.audioUrl;
      deckB.load();
    }
    if (typeof options?.startOffsetSec === 'number' && options.startOffsetSec > 0) {
      try {
        deckB.currentTime = Math.max(0, options.startOffsetSec);
      } catch {
        // Ignore seek before ready
      }
    }
    this.applyMixer(mixer, this.lastDeckPlaying);
    try {
      await deckB.play();
      return token === this.deckBRequestToken;
    } catch {
      return false;
    }
  }

  public pauseDeckB() {
    this.deckBRequestToken += 1;
    if (this.deckBAudio && !this.deckBAudio.paused) {
      this.deckBAudio.pause();
    }
  }

  public seekDeckB(seconds: number) {
    if (!this.deckBAudio) return;
    try {
      this.deckBAudio.currentTime = Math.max(0, seconds);
    } catch {
      // Ignore invalid seek
    }
  }

  public setDeckBLoop(loop: boolean) {
    if (this.deckBAudio) {
      this.deckBAudio.loop = loop;
    }
  }

  public getDeckBState(): {
    playing: boolean;
    currentTime: number;
    duration: number | null;
    trackId: string | null;
  } {
    return {
      playing: Boolean(this.deckBAudio && !this.deckBAudio.paused && !this.deckBAudio.ended),
      currentTime:
        this.deckBAudio && Number.isFinite(this.deckBAudio.currentTime)
          ? this.deckBAudio.currentTime
          : 0,
      duration:
        this.deckBAudio && Number.isFinite(this.deckBAudio.duration) && this.deckBAudio.duration > 0
          ? this.deckBAudio.duration
          : null,
      trackId: this.deckBTrackId,
    };
  }

  public setCrossfader(percent: number, mixer: MixerState) {
    this.crossfadePercent = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 50));
    this.applyMixer(mixer, this.lastDeckPlaying);
  }

  public getCrossfader(): number {
    return this.crossfadePercent;
  }

  private readAnalyserRms(
    analyser: AnalyserNode | null,
    buf: Uint8Array<ArrayBuffer>
  ): number {
    if (!analyser) return 0;
    try {
      analyser.getByteTimeDomainData(buf);
      let sumSq = 0;
      for (let i = 0; i < buf.length; i++) {
        const norm = (buf[i] - 128) / 128;
        sumSq += norm * norm;
      }
      return Math.min(1, Math.sqrt(sumSq / buf.length) * 2.8);
    } catch {
      return 0;
    }
  }

  private computeCurrentMusicSignal(isDeckPlaying: boolean): number {
    if (!isDeckPlaying || !this.deckAudio) return 0;
    const t = Number.isFinite(this.deckAudio.currentTime) ? this.deckAudio.currentTime : 0;

    if (this.currentAudioSrc) {
      const cached = this.uploadedPeaksCache.get(this.currentAudioSrc);
      if (cached && cached.peaks.length > 0) {
        const idx = Math.min(
          cached.peaks.length - 1,
          Math.max(0, Math.floor(t * cached.fps))
        );
        return cached.peaks[idx] ?? 0.5;
      }
    }

    const nowMs = performance.now();
    return 0.45 + 0.28 * Math.abs(Math.sin(nowMs / 170) * Math.cos(nowMs / 110));
  }

  public sampleMetersAndDucking(
    mixer: MixerState,
    isDeckPlaying: boolean
  ): LiveStudioMeters {
    this.lastDeckPlaying = isDeckPlaying;

    const preGateRms = this.micPreGateAnalyser
      ? this.readAnalyserRms(this.micPreGateAnalyser, this.micPreGateBuf)
      : 0;

    const denoiseEnabled = mixer.denoiseEnabled ?? true;
    const denoiseStrength = mixer.denoiseStrength ?? 85;

    const gateOut = computeDenoiseGateGain({
      rms: preGateRms,
      noiseFloorRms: this.adaptiveNoiseFloorRms,
      noiseGateDb: mixer.noiseGateDb,
      denoiseEnabled,
      denoiseStrength,
      isManualSpeak: this.manualSpeakActive,
    });

    this.adaptiveNoiseFloorRms = gateOut.updatedNoiseFloorRms;
    this.lastNoiseReductionDb = this.micStream ? gateOut.noiseReductionDb : denoiseEnabled ? Math.round((denoiseStrength / 100) * 60) : 0;
    this.lastDenoiseGateOpen = gateOut.speechDetected;

    if (this.ctx && this.micDenoiseGateGain) {
      const now = this.ctx.currentTime;
      const tc = gateOut.speechDetected ? 0.008 : 0.075;
      this.micDenoiseGateGain.gain.setTargetAtTime(gateOut.targetGain, now, tc);
    }

    const rawMicRms = this.micAnalyser
      ? this.readAnalyserRms(this.micAnalyser, this.micTimeDomainBuf)
      : 0;

    const nowMs = performance.now();
    if (gateOut.speechDetected && preGateRms > 0.025 && mixer.micActive && !mixer.micMuted) {
      this.lastVoiceDetectedAt = nowMs;
    }
    const isSpeaking =
      mixer.micActive &&
      !mixer.micMuted &&
      (this.manualSpeakActive || nowMs - this.lastVoiceDetectedAt < 550);

    const ducking = computeAutoDuckingLevels({
      micBaseLevel: mixer.micLevel,
      musicBaseLevel: mixer.musicLevel,
      micActive: mixer.micActive,
      micMuted: mixer.micMuted,
      musicActive: mixer.musicActive,
      isMusicPlaying: isDeckPlaying,
      isMicSpeaking: isSpeaking,
      autoDucking: mixer.autoDucking,
    });

    this.applyComputedGains(mixer, ducking);

    const musicScale = ducking.effectiveMusicLevel / 100;
    const micScale = ducking.effectiveMicLevel / 100;

    const rawMusicSignal = this.computeCurrentMusicSignal(isDeckPlaying);
    const musicRms = mixer.musicActive && isDeckPlaying ? rawMusicSignal * Math.max(0.2, musicScale) : 0;

    const micRms =
      mixer.micActive && !mixer.micMuted
        ? isSpeaking
          ? Math.max(
              rawMicRms,
              Math.min(0.92, (0.58 + 0.26 * Math.sin(nowMs / 120)) * micScale)
            )
          : Math.max(rawMicRms, ducking.effectiveMicLevel > 0 ? 0.12 * micScale : 0)
        : 0;

    return {
      ...ducking,
      musicRms: Math.max(0, Math.min(1, musicRms)),
      micRms: Math.max(0, Math.min(1, micRms)),
      isSpeaking,
      micConnected: Boolean(this.micStream),
      micDeviceLabel: this.micDeviceLabel,
      manualSpeakActive: this.manualSpeakActive,
      hardwareDetected: this.hardwareDetected,
      noiseReductionDb: this.lastNoiseReductionDb,
      denoiseGateOpen: this.lastDenoiseGateOpen,
    };
  }

  private applyComputedGains(mixer: MixerState, ducking: AutoDuckingOutput) {
    const baseMusicVol = mixer.musicActive
      ? Math.max(0, Math.min(1, ducking.effectiveMusicLevel / 100))
      : 0;
    const deckBPlaying = Boolean(this.deckBAudio && !this.deckBAudio.paused && !this.deckBAudio.ended);
    const xfade = deckBPlaying
      ? computeCrossfadeGains(this.crossfadePercent)
      : { deckAGain: 1, deckBGain: 0 };
    const deckAVol = baseMusicVol * xfade.deckAGain;
    const deckBVol = baseMusicVol * xfade.deckBGain;

    if (this.deckRoutedViaWebAudio && this.deckMasterGain && this.ctx) {
      if (this.deckAudio && this.deckAudio.volume !== 1) {
        this.deckAudio.volume = 1;
      }
      this.deckMasterGain.gain.setTargetAtTime(deckAVol, this.ctx.currentTime, 0.03);
    } else if (this.deckAudio) {
      this.deckAudio.volume = deckAVol;
    }

    if (this.deckBRoutedViaWebAudio && this.deckBMasterGain && this.ctx) {
      if (this.deckBAudio && this.deckBAudio.volume !== 1) {
        this.deckBAudio.volume = 1;
      }
      this.deckBMasterGain.gain.setTargetAtTime(deckBVol, this.ctx.currentTime, 0.03);
    } else if (this.deckBAudio) {
      this.deckBAudio.volume = deckBVol;
    }

    const boostMul = mixer.micBoostOn ? Math.pow(10, mixer.micBoostDb / 20) : 1;
    const targetMicGain = Math.max(
      0,
      Math.min(2.5, (ducking.effectiveMicLevel / 100) * boostMul)
    );
    const monitorScale = mixer.monitorEnabled ? mixer.monitorLevel / 100 : 0;
    const micMonitorScale =
      mixer.monitorEnabled &&
      (mixer.monitorSource === 'Mic' ||
        mixer.monitorSource === 'Both' ||
        mixer.monitorSource === 'Headset')
        ? monitorScale
        : 0;

    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const denoiseOn = mixer.denoiseEnabled ?? true;
    const denoiseStrength01 = Math.max(0, Math.min(1, (mixer.denoiseStrength ?? 85) / 100));

    if (this.micGain) {
      this.micGain.gain.setTargetAtTime(targetMicGain, now, 0.05);
    }
    if (this.micMonitorGain) {
      this.micMonitorGain.gain.setTargetAtTime(micMonitorScale, now, 0.04);
    }
    if (this.micHighpass) {
      const hpFreq = denoiseOn
        ? 95 + denoiseStrength01 * 48
        : mixer.noiseFilter
          ? 95
          : 40;
      this.micHighpass.frequency.setTargetAtTime(hpFreq, now, 0.04);
    }
    if (this.micLowpassHiss) {
      const lpFreq = denoiseOn ? 14500 - denoiseStrength01 * 5000 : 18500;
      this.micLowpassHiss.frequency.setTargetAtTime(lpFreq, now, 0.04);
    }
    if (this.micMudDip) {
      const mudGain = denoiseOn ? -1.5 - denoiseStrength01 * 2.5 : 0;
      this.micMudDip.gain.setTargetAtTime(mudGain, now, 0.04);
    }
    if (this.micCompressor) {
      const compOn = mixer.compressorEnabled ?? true;
      this.micCompressor.threshold.setTargetAtTime(
        compOn ? mixer.compressorThresholdDb ?? -18 : 0,
        now,
        0.04
      );
      this.micCompressor.ratio.setTargetAtTime(
        compOn ? Math.max(1, mixer.compressorRatio ?? 4) : 1,
        now,
        0.04
      );
    }

    // Master Broadcast 10-Band EQ + Compressor + Brickwall Limiter DSP chain
    if (this.masterEqFilters.length === 10) {
      const bassBoostExtra = mixer.bassBoostOn ? (mixer.bassBoost / 100) * 6 : 0;
      for (let i = 0; i < 10; i += 1) {
        const bandVal = mixer.eqEnabled ? (mixer.eqBands[i] ?? 0) : 0;
        const extra = i <= 2 ? bassBoostExtra : 0;
        this.masterEqFilters[i].gain.setTargetAtTime(
          Math.max(-12, Math.min(15, bandVal + extra)),
          now,
          0.03
        );
      }
    }
    if (this.masterCompressor) {
      const compOn = mixer.compressorEnabled ?? true;
      this.masterCompressor.threshold.setTargetAtTime(
        compOn ? mixer.compressorThresholdDb ?? -18 : 0,
        now,
        0.04
      );
      this.masterCompressor.ratio.setTargetAtTime(
        compOn ? Math.max(1, mixer.compressorRatio ?? 4) : 1,
        now,
        0.04
      );
    }
    if (this.masterLimiter) {
      const limOn = mixer.limiterEnabled ?? true;
      const ceiling = Math.max(-12, Math.min(-0.1, mixer.limiterCeilingDb ?? -1));
      const releaseSec = Math.max(0.01, Math.min(0.5, (mixer.limiterReleaseMs ?? 80) / 1000));
      this.masterLimiter.threshold.setTargetAtTime(limOn ? ceiling : 0, now, 0.02);
      this.masterLimiter.ratio.setTargetAtTime(limOn ? 20 : 1, now, 0.02);
      this.masterLimiter.release.setTargetAtTime(releaseSec, now, 0.03);
    }
  }

  public applyMixer(mixer: MixerState, isDeckPlaying = this.lastDeckPlaying) {
    this.lastDeckPlaying = isDeckPlaying;
    const nowMs = performance.now();
    const isSpeaking =
      mixer.micActive &&
      !mixer.micMuted &&
      (this.manualSpeakActive || nowMs - this.lastVoiceDetectedAt < 550);

    const ducking = computeAutoDuckingLevels({
      micBaseLevel: mixer.micLevel,
      musicBaseLevel: mixer.musicLevel,
      micActive: mixer.micActive,
      micMuted: mixer.micMuted,
      musicActive: mixer.musicActive,
      isMusicPlaying: isDeckPlaying,
      isMicSpeaking: isSpeaking,
      autoDucking: mixer.autoDucking,
    });

    this.applyComputedGains(mixer, ducking);
  }

  public getMixStream(): MediaStream | null {
    this.ensureAudioContext();
    return this.mixDestination?.stream || null;
  }

  public stopJingle() {
    if (this.jingleAudio) {
      this.jingleAudio.pause();
      this.jingleAudio.currentTime = 0;
    }
  }

  public async playJinglePad(
    padIndex: number,
    volumePercent = 50,
    customAudioUrl?: string,
    onEnded?: () => void
  ): Promise<boolean> {
    if (customAudioUrl) {
      try {
        const ctx = this.ensureAudioContext();
        if (!this.jingleAudio) {
          this.jingleAudio = new Audio();
          this.jingleAudio.crossOrigin = 'anonymous';
          this.jingleAudio.preload = 'auto';
          this.jingleAudio.setAttribute('playsinline', 'true');
          this.connectJingleToMixGraph();
        }
        if (this.outputDeviceId) {
          const jEl = this.jingleAudio as HTMLAudioElement & {
            setSinkId?: (id: string) => Promise<void>;
          };
          if (jEl.setSinkId) jEl.setSinkId(this.outputDeviceId).catch(() => {});
        }
        this.jingleAudio.pause();
        this.jingleAudio.onended = () => {
          onEnded?.();
        };
        this.jingleAudio.src = customAudioUrl;
        const jingleVol = Math.max(0.05, Math.min(1, volumePercent / 100));
        if (this.jingleRoutedViaWebAudio && this.jingleMasterGain && ctx) {
          this.jingleAudio.volume = 1;
          this.jingleMasterGain.gain.setTargetAtTime(jingleVol, ctx.currentTime, 0.02);
        } else {
          this.jingleAudio.volume = jingleVol;
        }
        this.jingleAudio.currentTime = 0;
        await this.jingleAudio.play();
        return true;
      } catch {
        onEnded?.();
        return false;
      }
    }

    const ctx = this.ensureAudioContext();
    if (!ctx) return false;
    try {
      const now = ctx.currentTime;
      const master = ctx.createGain();
      const vol = Math.max(0.05, (volumePercent / 100) * 0.45);
      master.connect(ctx.destination);
      if (this.mixDestination) {
        master.connect(this.mixDestination);
      }

      const slot = padIndex % 12;
      if (slot === 0 || slot === 11) {
        // Airhorn / Horn FX: triple-detuned sawtooth stab
        master.gain.setValueAtTime(vol * 0.9, now);
        master.gain.setValueAtTime(vol * 0.9, now + 0.14);
        master.gain.exponentialRampToValueAtTime(0.001, now + 0.65);
        [392, 493.88, 587.33].forEach((freq) => {
          const osc = ctx.createOscillator();
          osc.type = 'sawtooth';
          osc.frequency.setValueAtTime(freq * (slot === 11 ? 0.94 : 1), now);
          osc.connect(master);
          osc.start(now);
          osc.stop(now + 0.68);
        });
      } else if (slot === 3 || slot === 5 || slot === 6 || slot === 7) {
        // Station ID / Intro Sting / News Hit / DJ Drop: bright 3-note broadcast chime
        const chords: Record<number, number[]> = {
          3: [523.25, 659.25, 783.99],
          5: [440, 554.37, 659.25],
          6: [392, 493.88, 783.99],
          7: [587.33, 739.99, 880],
        };
        const notes = chords[slot] || [523.25, 659.25, 783.99];
        master.gain.setValueAtTime(vol, now);
        master.gain.exponentialRampToValueAtTime(0.001, now + 0.72);
        notes.forEach((freq, i) => {
          const osc = ctx.createOscillator();
          const noteGain = ctx.createGain();
          osc.type = slot === 6 ? 'sawtooth' : 'triangle';
          const startAt = now + i * 0.085;
          osc.frequency.setValueAtTime(freq, startAt);
          noteGain.gain.setValueAtTime(0.001, now);
          noteGain.gain.setValueAtTime(0.55, startAt);
          noteGain.gain.exponentialRampToValueAtTime(0.001, startAt + 0.36);
          osc.connect(noteGain);
          noteGain.connect(master);
          osc.start(startAt);
          osc.stop(startAt + 0.38);
        });
      } else if (slot === 2 || slot === 8) {
        // Drums / Afro Bell punch
        master.gain.setValueAtTime(vol, now);
        master.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
        const osc = ctx.createOscillator();
        osc.type = slot === 8 ? 'triangle' : 'sine';
        osc.frequency.setValueAtTime(slot === 8 ? 880 : 180, now);
        osc.frequency.exponentialRampToValueAtTime(slot === 8 ? 440 : 48, now + 0.28);
        osc.connect(master);
        osc.start(now);
        osc.stop(now + 0.46);
      } else {
        // Cheer / Applause / Swoosh / Outro sweeps
        master.gain.setValueAtTime(vol * 0.85, now);
        master.gain.exponentialRampToValueAtTime(0.001, now + 0.62);
        const osc = ctx.createOscillator();
        osc.type = slot === 9 ? 'sine' : 'triangle';
        const base = [440, 523.25, 196, 659.25, 392, 587.33, 329.63, 783.99, 293.66, 320, 349.23, 880][slot];
        osc.frequency.setValueAtTime(base, now);
        osc.frequency.exponentialRampToValueAtTime(slot === 10 ? base * 0.65 : base * 1.45, now + 0.48);
        osc.connect(master);
        osc.start(now);
        osc.stop(now + 0.64);
      }
      return true;
    } catch {
      return false;
    }
  }
}

export const studioAudio = new StudioAudioEngine();
