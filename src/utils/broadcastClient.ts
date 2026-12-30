import type { BroadcastSessionInfo, StationProfile } from '../types/studio';
import {
  buildApiUrl,
  formatStudioNetworkError,
  getEffectiveBackendDisplayOrigin,
  parseJsonResponseSafe,
} from './apiOrigin';
import { studioAudio } from './audioEngine';
import { computeReconnectDelayMs } from './studioLogic';

class BroadcastStreamClient {
  private recorder: MediaRecorder | null = null;
  private backupRecorder: MediaRecorder | null = null;
  private backupChunks: Blob[] = [];
  private backupStartedAtMs = 0;
  private desiredStation: StationProfile | null = null;
  private desiredHostedOptions: { hostedStationId?: string; hostedStationSlug?: string } | null = null;
  private progressHandler: ((info: BroadcastSessionInfo) => void) | null = null;
  private reconnectTimer: number | null = null;
  private reconnectAttempt = 0;
  private consecutiveChunkFailures = 0;
  private intentionalDisconnect = false;
  private offlineListenerAttached = false;

  private currentSession: BroadcastSessionInfo = {
    sessionId: null,
    status: 'disconnected',
    protocol: 'Icecast',
    targetDisplay: '',
    message: 'Not connected yet.',
    bytesSent: 0,
  };

  public getSession(): BroadcastSessionInfo {
    return { ...this.currentSession };
  }

  private ensureNetworkListeners() {
    if (typeof window === 'undefined' || this.offlineListenerAttached) return;
    this.offlineListenerAttached = true;
    window.addEventListener('offline', () => {
      if (this.desiredStation && !this.intentionalDisconnect) {
        this.beginOutageReconnectAndBackup('Internet connection lost. Recording local backup...');
      }
    });
    window.addEventListener('online', () => {
      if (
        this.desiredStation &&
        !this.intentionalDisconnect &&
        this.currentSession.reconnecting
      ) {
        this.scheduleReconnect(200);
      }
    });
    window.addEventListener('beforeunload', () => {
      const sid = this.currentSession.sessionId;
      if (sid && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
        const blob = new Blob([JSON.stringify({ sessionId: sid })], { type: 'application/json' });
        navigator.sendBeacon(buildApiUrl('/api/broadcast/disconnect'), blob);
      }
    });
  }

  private emitProgress() {
    this.progressHandler?.(this.getSession());
  }

  public async connect(
    station: StationProfile,
    onProgress?: (info: BroadcastSessionInfo) => void,
    options?: { keepOutageBackup?: boolean; hostedStationId?: string; hostedStationSlug?: string }
  ): Promise<BroadcastSessionInfo> {
    this.ensureNetworkListeners();
    this.intentionalDisconnect = false;
    this.desiredStation = station;
    if (options?.hostedStationId || options?.hostedStationSlug) {
      this.desiredHostedOptions = {
        hostedStationId: options.hostedStationId,
        hostedStationSlug: options.hostedStationSlug,
      };
    } else if (!options?.keepOutageBackup) {
      this.desiredHostedOptions = null;
    }
    if (onProgress) this.progressHandler = onProgress;

    if (this.reconnectTimer) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (!options?.keepOutageBackup) {
      await this.disconnect({ keepDesired: true });
    } else {
      this.stopStreamRecorder();
    }

    this.currentSession = {
      ...this.currentSession,
      sessionId: null,
      status: 'connecting',
      protocol: station.encoder.protocol,
      targetDisplay:
        (station.encoder.mode || 'studio-relay') === 'studio-relay'
          ? `Built-in Studio Relay (${station.encoder.protocol})`
          : `${station.encoder.serverAddress}:${station.encoder.port}${station.encoder.mountPoint}`,
      message: `Connecting to ${station.encoder.protocol}...`,
      bytesSent: 0,
      relayMode: station.encoder.mode || 'studio-relay',
      reconnecting: Boolean(options?.keepOutageBackup),
    };
    this.emitProgress();

    try {
      const resp = await fetch(buildApiUrl('/api/broadcast/connect'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          stationId: station.id,
          stationName: station.name,
          hostedStationId: this.desiredHostedOptions?.hostedStationId || '',
          hostedStationSlug: this.desiredHostedOptions?.hostedStationSlug || '',
          protocol: station.encoder.protocol,
          mode: station.encoder.mode || 'studio-relay',
          shoutcastVersion: station.encoder.shoutcastVersion || 'v2',
          useTls: station.encoder.useTls,
          serverAddress: station.encoder.serverAddress,
          port: station.encoder.port,
          mountPoint: station.encoder.mountPoint,
          username: station.encoder.username,
          password: station.encoder.password,
          bitrateKbps: station.encoder.bitrateKbps,
          codec: station.encoder.codec,
          channels: station.encoder.channels,
          sampleRate: station.encoder.sampleRate,
        }),
      });

      interface ConnectApiResponse {
        connected?: boolean;
        sessionId?: string;
        targetDisplay?: string;
        message?: string;
        relayMode?: 'external' | 'studio-relay';
        listenerUrl?: string;
        hlsUrl?: string;
      }

      const contentType = resp.headers.get('content-type') || '';
      const rawText = await resp.text();
      let data: ConnectApiResponse = {};
      if (contentType.includes('application/json') && rawText) {
        try {
          data = JSON.parse(rawText) as ConnectApiResponse;
        } catch {
          data = {};
        }
      }

      if (!resp.ok || !data.connected || !data.sessionId) {
        const fallbackMsg =
          typeof data.message === 'string' && data.message
            ? data.message
            : resp.status === 404 || !contentType.includes('application/json')
              ? 'Broadcast server API is unreachable from this window. Ensure the app server is running or reload to refresh.'
              : `Could not connect to ${station.encoder.protocol} (HTTP ${resp.status}).`;

        if (options?.keepOutageBackup) {
          this.scheduleReconnect();
          return this.getSession();
        }

        this.currentSession = {
          sessionId: null,
          status: 'error',
          protocol: station.encoder.protocol,
          targetDisplay:
            typeof data.targetDisplay === 'string' && data.targetDisplay
              ? data.targetDisplay
              : this.currentSession.targetDisplay,
          message: fallbackMsg,
          bytesSent: 0,
          relayMode: station.encoder.mode || 'external',
        };
        this.emitProgress();
        return this.getSession();
      }

      // If recovering from outage backup recording, finalize the outage MP3/WebM clip cleanly
      const finishedBackup = this.stopBackupRecorder();
      this.reconnectAttempt = 0;
      this.consecutiveChunkFailures = 0;

      const origin = getEffectiveBackendDisplayOrigin();
      this.currentSession = {
        ...this.currentSession,
        sessionId: data.sessionId,
        status: 'connected',
        protocol: station.encoder.protocol,
        targetDisplay: data.targetDisplay || this.currentSession.targetDisplay,
        message: finishedBackup
          ? `Reconnected to ${station.encoder.protocol}. Local outage backup saved (${finishedBackup.durationSec}s).`
          : data.message || `Connected to ${station.encoder.protocol}.`,
        bytesSent: 0,
        connectedAt: new Date().toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
        relayMode: data.relayMode || station.encoder.mode || 'external',
        listenerUrl: data.listenerUrl ? `${origin}${data.listenerUrl}` : undefined,
        hlsUrl: data.hlsUrl ? `${origin}${data.hlsUrl}` : undefined,
        reconnecting: false,
        reconnectAttempt: 0,
        backupRecordingActive: false,
        backupDownloadUrl: finishedBackup?.url || this.currentSession.backupDownloadUrl,
        backupDurationSec: finishedBackup?.durationSec || this.currentSession.backupDurationSec,
      };

      this.startAudioPump(data.sessionId);
      this.emitProgress();
      return this.getSession();
    } catch (err) {
      if (options?.keepOutageBackup) {
        this.scheduleReconnect();
        return this.getSession();
      }
      this.currentSession = {
        sessionId: null,
        status: 'error',
        protocol: station.encoder.protocol,
        targetDisplay: this.currentSession.targetDisplay,
        message: formatStudioNetworkError(
          err,
          getEffectiveBackendDisplayOrigin(),
          'broadcast'
        ),
        bytesSent: 0,
      };
      this.emitProgress();
      return this.getSession();
    }
  }

  public async pushMetadata(title: string, artist: string): Promise<boolean> {
    const sid = this.currentSession.sessionId;
    if (!sid || !title) return false;
    this.currentSession = {
      ...this.currentSession,
      nowPlayingTitle: title,
      nowPlayingArtist: artist,
    };
    this.emitProgress();

    try {
      const resp = await fetch(buildApiUrl(`/api/broadcast/metadata/${encodeURIComponent(sid)}`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, artist }),
      });
      return resp.ok;
    } catch {
      return false;
    }
  }

  public beginOutageReconnectAndBackup(reason = 'Connection dropped. Recording local backup & reconnecting...') {
    if (!this.desiredStation) return;
    this.stopStreamRecorder();
    this.startBackupRecorder();

    this.currentSession = {
      ...this.currentSession,
      status: 'reconnecting',
      reconnecting: true,
      reconnectAttempt: this.reconnectAttempt + 1,
      backupRecordingActive: true,
      message: reason,
    };
    this.emitProgress();
    this.scheduleReconnect();
  }

  private scheduleReconnect(overrideMs?: number) {
    if (this.intentionalDisconnect || !this.desiredStation) return;
    if (this.reconnectTimer) {
      window.clearTimeout(this.reconnectTimer);
    }
    const delayMs = overrideMs ?? computeReconnectDelayMs(this.reconnectAttempt);
    this.reconnectAttempt += 1;
    this.currentSession = {
      ...this.currentSession,
      status: 'reconnecting',
      reconnecting: true,
      reconnectAttempt: this.reconnectAttempt,
      backupRecordingActive: Boolean(this.backupRecorder),
    };
    this.emitProgress();

    this.reconnectTimer = window.setTimeout(() => {
      if (this.desiredStation && !this.intentionalDisconnect) {
        this.connect(this.desiredStation, undefined, {
          keepOutageBackup: true,
          hostedStationId: this.desiredHostedOptions?.hostedStationId,
          hostedStationSlug: this.desiredHostedOptions?.hostedStationSlug,
        });
      }
    }, delayMs);
  }

  private startBackupRecorder() {
    if (this.backupRecorder || typeof MediaRecorder === 'undefined') return;
    const mixStream = studioAudio.getMixStream();
    if (!mixStream || mixStream.getAudioTracks().length === 0) return;

    try {
      this.backupChunks = [];
      this.backupStartedAtMs = Date.now();
      const rec = new MediaRecorder(mixStream);
      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          this.backupChunks.push(ev.data);
        }
      };
      rec.start(500);
      this.backupRecorder = rec;
    } catch {
      // Fallback safely if browser blocks local capture
    }
  }

  private stopBackupRecorder(): { url: string; durationSec: number } | null {
    if (!this.backupRecorder) return null;
    try {
      if (this.backupRecorder.state !== 'inactive') {
        this.backupRecorder.stop();
      }
    } catch {
      // Ignore stop errors
    }
    this.backupRecorder = null;
    const durationSec = Math.max(
      1,
      Math.round((Date.now() - (this.backupStartedAtMs || Date.now())) / 1000)
    );
    if (this.backupChunks.length === 0) return null;
    const blob = new Blob(this.backupChunks, { type: 'audio/mpeg' });
    this.backupChunks = [];
    return {
      url: URL.createObjectURL(blob),
      durationSec,
    };
  }

  private stopStreamRecorder() {
    if (this.recorder && this.recorder.state !== 'inactive') {
      try {
        this.recorder.stop();
      } catch {
        // Ignore stop errors
      }
    }
    this.recorder = null;
  }

  private startAudioPump(sessionId: string) {
    if (typeof MediaRecorder === 'undefined') return;
    const mixStream = studioAudio.getMixStream();
    if (!mixStream || mixStream.getAudioTracks().length === 0) return;

    try {
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : '';
      const recorder = mimeType
        ? new MediaRecorder(mixStream, { mimeType })
        : new MediaRecorder(mixStream);

      recorder.ondataavailable = async (ev) => {
        if (!ev.data || ev.data.size === 0) return;
        if (this.currentSession.sessionId !== sessionId) return;
        try {
          const resp = await fetch(buildApiUrl(`/api/broadcast/chunk/${encodeURIComponent(sessionId)}`), {
            method: 'POST',
            headers: {
              'Content-Type': ev.data.type || 'audio/webm',
            },
            body: ev.data,
          });
          if (resp.ok) {
            this.consecutiveChunkFailures = 0;
            const resData = await parseJsonResponseSafe<{ bytesSent?: number }>(resp);
            if (this.currentSession.sessionId === sessionId) {
              this.currentSession = {
                ...this.currentSession,
                status: 'streaming',
                bytesSent: Number(resData.bytesSent) || this.currentSession.bytesSent,
              };
              this.emitProgress();
            }
          } else if (resp.status >= 500 || resp.status === 404) {
            this.consecutiveChunkFailures += 1;
            if (this.consecutiveChunkFailures >= 3) {
              this.beginOutageReconnectAndBackup(
                'Stream drop detected. Recording local backup & reconnecting...'
              );
            }
          }
        } catch {
          this.consecutiveChunkFailures += 1;
          if (this.consecutiveChunkFailures >= 2) {
            this.beginOutageReconnectAndBackup(
              'Network interrupted. Recording local backup & reconnecting...'
            );
          }
        }
      };

      recorder.start(1000);
      this.recorder = recorder;
    } catch {
      // Recorder unsupported for mix stream on this browser; session remains connected
    }
  }

  public async disconnect(options?: { keepDesired?: boolean }): Promise<BroadcastSessionInfo> {
    if (!options?.keepDesired) {
      this.intentionalDisconnect = true;
      this.desiredStation = null;
      if (this.reconnectTimer) {
        window.clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      this.stopBackupRecorder();
    }

    this.stopStreamRecorder();

    const prevId = this.currentSession.sessionId;
    if (prevId) {
      fetch(buildApiUrl('/api/broadcast/disconnect'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: prevId }),
      }).catch(() => {});
    }

    this.currentSession = {
      sessionId: null,
      status: 'disconnected',
      protocol: this.currentSession.protocol,
      targetDisplay: '',
      message: 'Disconnected from broadcast server.',
      bytesSent: 0,
      reconnecting: false,
      backupRecordingActive: false,
    };
    this.emitProgress();
    return this.getSession();
  }
}

export const broadcastClient = new BroadcastStreamClient();
