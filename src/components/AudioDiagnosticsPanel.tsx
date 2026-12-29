import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  Headphones,
  Mic,
  RefreshCw,
  ShieldCheck,
  Usb,
} from 'lucide-react';
import type { StationProfile } from '../types/studio';
import {
  studioAudio,
  type AudioDiagnosticsSnapshot,
  type LiveStudioMeters,
} from '../utils/audioEngine';

interface AudioDiagnosticsPanelProps {
  station: StationProfile;
  liveMeters?: LiveStudioMeters;
  onRefreshMeters?: () => void;
  onUpdateStation: (updater: (prev: StationProfile) => StationProfile) => void;
}

export const AudioDiagnosticsPanel: React.FC<AudioDiagnosticsPanelProps> = ({
  station,
  liveMeters,
  onRefreshMeters,
  onUpdateStation,
}) => {
  const [diag, setDiag] = useState<AudioDiagnosticsSnapshot | null>(null);
  const [scanning, setScanning] = useState(false);
  const [testNotice, setTestNotice] = useState<{
    message: string;
    steps?: string[];
    isError?: boolean;
    inIframe?: boolean;
    isStandalonePwa?: boolean;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  const runScan = useCallback(async () => {
    setScanning(true);
    try {
      const snap = await studioAudio.getAudioDiagnosticsSnapshot();
      setDiag(snap);
    } finally {
      setScanning(false);
    }
  }, []);

  useEffect(() => {
    runScan();
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.addEventListener) return;
    const onDeviceChange = () => {
      runScan();
    };
    navigator.mediaDevices.addEventListener('devicechange', onDeviceChange);
    return () => navigator.mediaDevices.removeEventListener('devicechange', onDeviceChange);
  }, [runScan]);

  const handleRequestPermissionAndTest = async () => {
    if (diag?.micConnected) {
      studioAudio.disconnectSoundCardMic();
      setTestNotice({ message: 'Disconnected test microphone stream.' });
      await runScan();
      onRefreshMeters?.();
      return;
    }

    const res = await studioAudio.connectSoundCardMic(
      station.mixer.soundCardInputId || undefined,
      Boolean(station.mixer.noiseFilter || (station.mixer.denoiseEnabled ?? true))
    );
    await runScan();
    onRefreshMeters?.();

    if (res.connected) {
      setTestNotice({
        message: `Audio input unlocked & connected: ${res.label}`,
      });
      onUpdateStation((prev) => ({
        ...prev,
        mixer: { ...prev.mixer, micActive: true, micMuted: false },
      }));
    } else {
      setTestNotice({
        message:
          res.error ||
          'Unable to open audio input. Check microphone permissions and USB/OTG cable.',
        steps: res.steps,
        isError: true,
        inIframe: res.inIframe,
        isStandalonePwa: res.isStandalonePwa,
      });
    }
  };

  const handleCopyReport = () => {
    if (!diag) return;
    const report = {
      station: station.name,
      checkedAt: diag.checkedAt,
      permissionState: diag.permissionState,
      isSecureContext: diag.isSecureContext,
      inIframe: diag.inIframe,
      mediaDevicesSupported: diag.mediaDevicesSupported,
      setSinkIdSupported: diag.setSinkIdSupported,
      audioContextState: diag.audioContextState,
      sampleRate: diag.sampleRate,
      micConnected: diag.micConnected,
      activeMicLabel: diag.activeMicLabel,
      activeMicSettings: diag.activeMicSettings,
      f998Detected: diag.f998Detected,
      hasMaskedLabels: diag.hasMaskedLabels,
      denoiseEnabled: station.mixer.denoiseEnabled ?? true,
      denoiseStrength: station.mixer.denoiseStrength ?? 85,
      inputs: diag.inputs,
      outputs: diag.outputs,
    };
    navigator.clipboard?.writeText(JSON.stringify(report, null, 2)).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  const permissionBadge = (() => {
    const state = diag?.permissionState || 'unsupported';
    if (state === 'granted') {
      return {
        label: 'GRANTED',
        cls: 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300',
      };
    }
    if (state === 'denied') {
      return {
        label: 'DENIED / BLOCKED',
        cls: 'bg-red-500/15 border-red-400/40 text-red-300',
      };
    }
    if (state === 'prompt') {
      return {
        label: 'PROMPT (NOT ASKED YET)',
        cls: 'bg-amber-500/15 border-amber-400/40 text-amber-300',
      };
    }
    return {
      label: 'BROWSER DEFAULT',
      cls: 'bg-slate-500/15 border-white/15 text-slate-300',
    };
  })();

  const micPercent = diag?.micConnected ? Math.round((liveMeters?.micRms || 0) * 100) : 0;

  return (
    <div className="space-y-5">
      {/* Header + Quick Troubleshooting Toolbar */}
      <section className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="h-11 w-11 rounded-xl bg-cyan-500/15 border border-cyan-400/35 text-cyan-400 flex items-center justify-center shrink-0">
              <Usb className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-cyan-400">
                F998 Sound Card &amp; Audio Diagnostics
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Inspect browser permissions, USB/OTG device labels, and live audio routing to troubleshoot F998 connectivity.
                {diag?.checkedAt ? ` Last scanned at ${diag.checkedAt}.` : ''}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={runScan}
              disabled={scanning}
              className="min-h-[42px] px-3.5 rounded-xl bg-[#171c22] hover:bg-[#1e252d] border border-white/10 text-xs font-semibold text-white inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 text-cyan-400 ${scanning ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Scan Devices</span>
            </button>

            <button
              type="button"
              onClick={handleRequestPermissionAndTest}
              className={`min-h-[42px] px-4 rounded-xl text-xs font-bold border inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                diag?.micConnected
                  ? 'bg-red-500/20 text-red-200 border-red-400/40'
                  : 'bg-cyan-400 hover:bg-cyan-300 text-slate-950 border-cyan-300'
              }`}
            >
              <Mic className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {diag?.micConnected ? 'Disconnect Test Mic' : 'Request Mic & Test F998'}
              </span>
            </button>

            <button
              type="button"
              onClick={handleCopyReport}
              className="min-h-[42px] px-3.5 rounded-xl bg-[#171c22] hover:bg-[#1e252d] border border-white/10 text-xs font-semibold text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
              )}
              <span>{copied ? 'Copied Report' : 'Copy Report'}</span>
            </button>
          </div>
        </div>

        {testNotice && (
          <div
            role="status"
            className={`rounded-xl border px-3.5 py-3 text-xs space-y-2.5 ${
              testNotice.isError
                ? 'bg-amber-500/10 border-amber-400/35 text-amber-200'
                : 'bg-emerald-500/10 border-emerald-400/35 text-emerald-200'
            }`}
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1.5">
                <p className="font-semibold">{testNotice.message}</p>
                {testNotice.steps && testNotice.steps.length > 0 && (
                  <ol className="list-decimal list-inside space-y-1 text-[11px] text-amber-100/90">
                    {testNotice.steps.map((step, i) => (
                      <li key={i}>{step}</li>
                    ))}
                  </ol>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {testNotice.isError && (
                <button
                  type="button"
                  onClick={handleRequestPermissionAndTest}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-400 text-slate-950 font-bold hover:bg-cyan-300"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Retry Mic Access</span>
                </button>
              )}
              {(testNotice.inIframe || testNotice.isStandalonePwa) &&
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

        {/* Environment & Permissions Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-xl bg-[#0b0e12] border border-white/[0.07] p-3.5 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Mic Permission</span>
              <ShieldCheck className="h-4 w-4 text-cyan-400" aria-hidden="true" />
            </div>
            <div>
              <span
                data-testid="diag-mic-permission"
                className={`inline-block px-2 py-0.5 rounded-full border text-[11px] font-bold ${permissionBadge.cls}`}
              >
                {permissionBadge.label}
              </span>
            </div>
            <p className="text-[11px] text-slate-400">
              {diag?.permissionState === 'denied'
                ? 'Allow Microphone in Chrome/Android Site Settings, then re-scan.'
                : diag?.hasMaskedLabels
                  ? 'Grant mic access to reveal full USB hardware device names.'
                  : (diag?.inputs.length ?? 0) === 0 && (diag?.outputs.length ?? 0) === 0
                    ? 'Tap Request Mic & Test F998 to unlock hardware device enumeration.'
                    : 'Hardware device names are unlocked.'}
            </p>
          </div>

          <div className="rounded-xl bg-[#0b0e12] border border-white/[0.07] p-3.5 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>F998 / USB Detection</span>
              <Usb className="h-4 w-4 text-cyan-400" aria-hidden="true" />
            </div>
            <div className="text-sm font-bold text-white">
              {diag?.f998Detected
                ? 'F998 / USB Sound Card Found'
                : diag?.micConnected
                  ? 'Active Input Connected'
                  : 'No USB Card Matched Yet'}
            </div>
            <p className="text-[11px] text-slate-400">
              {diag?.inputs.length ?? 0} input(s) · {diag?.outputs.length ?? 0} output(s) detected
            </p>
          </div>

          <div className="rounded-xl bg-[#0b0e12] border border-white/[0.07] p-3.5 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Browser &amp; Frame Context</span>
              <Activity className="h-4 w-4 text-cyan-400" aria-hidden="true" />
            </div>
            <div className="text-sm font-bold text-white">
              {diag?.isSecureContext ? 'HTTPS Secure Context' : 'Insecure HTTP Context'}
            </div>
            <p className="text-[11px] text-slate-400">
              {diag?.inIframe
                ? 'Running inside preview iframe (some browsers block USB mic here).'
                : 'Standalone browser tab / installed PWA window.'}
            </p>
          </div>

          <div className="rounded-xl bg-[#0b0e12] border border-white/[0.07] p-3.5 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>DSP &amp; Output Sink</span>
              <Headphones className="h-4 w-4 text-cyan-400" aria-hidden="true" />
            </div>
            <div className="text-sm font-bold text-white font-mono">
              {diag?.sampleRate ? `${diag.sampleRate} Hz` : '44.1 / 48 kHz Auto'}
            </div>
            <p className="text-[11px] text-slate-400">
              Output routing:{' '}
              <strong className="text-slate-200">
                {diag?.setSinkIdSupported ? 'Supported (setSinkId)' : 'OS Default Only'}
              </strong>
            </p>
          </div>
        </div>

        {/* Live Signal & Denoise Status Bar */}
        <div className="rounded-xl bg-[#0b0e12] border border-white/[0.07] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1 flex-1">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-white">
                Live Input Signal ({diag?.micConnected ? diag.activeMicLabel : 'Standby'})
              </span>
              <span className="font-mono text-cyan-300">
                {micPercent}% · Denoise{' '}
                {(station.mixer.denoiseEnabled ?? true)
                  ? `ON (${station.mixer.denoiseStrength ?? 85}%)`
                  : 'OFF'}
              </span>
            </div>
            <div className="h-2.5 w-full rounded-full bg-[#192027] overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-emerald-400 via-cyan-400 to-amber-400 transition-all duration-100"
                style={{ width: `${Math.max(diag?.micConnected ? 4 : 0, micPercent)}%` }}
              />
            </div>
            {diag?.activeMicSettings && (
              <p className="text-[11px] font-mono text-slate-400 pt-1">
                Active Stream: {diag.activeMicSettings.sampleRate || 'Auto'} Hz ·{' '}
                {diag.activeMicSettings.channelCount || 1}ch · Browser NS:{' '}
                {String(Boolean(diag.activeMicSettings.noiseSuppression))} · AGC:{' '}
                {String(Boolean(diag.activeMicSettings.autoGainControl))}
              </p>
            )}
          </div>
        </div>
      </section>

      {/* Recognized Input & Output Device Lists */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <section className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Mic className="h-4 w-4 text-cyan-400" aria-hidden="true" />
              <span>Recognized Audio Inputs ({diag?.inputs.length ?? 0})</span>
            </h3>
            {diag?.hasMaskedLabels && (
              <span className="text-[11px] text-amber-300">Permission needed for names</span>
            )}
          </div>

          {!diag || diag.inputs.length === 0 ? (
            <div className="rounded-xl bg-[#0b0e12] border border-white/[0.06] p-4 text-xs text-slate-400">
              No audio input devices reported by this browser yet. Connect your F998 via USB/OTG and click <strong>Scan Devices</strong>.
            </div>
          ) : (
            <div className="space-y-2" data-testid="diag-inputs-list">
              {diag.inputs.map((dev, idx) => (
                <div
                  key={`${dev.deviceId}-${idx}`}
                  className="rounded-xl bg-[#0b0e12] border border-white/[0.07] p-3 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-white truncate">
                        {dev.label}
                      </span>
                      {dev.isF998OrUsbMatch && (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/35 text-[10px] font-bold text-emerald-300">
                          F998 / USB MATCH
                        </span>
                      )}
                      {dev.labelMasked && (
                        <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-400/35 text-[10px] font-bold text-amber-300">
                          MASKED
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] font-mono text-slate-500 truncate mt-0.5">
                      ID: {dev.deviceId}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Headphones className="h-4 w-4 text-cyan-400" aria-hidden="true" />
              <span>Recognized Audio Outputs ({diag?.outputs.length ?? 0})</span>
            </h3>
          </div>

          {!diag || diag.outputs.length === 0 ? (
            <div className="rounded-xl bg-[#0b0e12] border border-white/[0.06] p-4 text-xs text-slate-400">
              No explicit audio output devices enumerated (using OS default playback route).
            </div>
          ) : (
            <div className="space-y-2" data-testid="diag-outputs-list">
              {diag.outputs.map((dev, idx) => (
                <div
                  key={`${dev.deviceId}-${idx}`}
                  className="rounded-xl bg-[#0b0e12] border border-white/[0.07] p-3 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-white truncate">
                        {dev.label}
                      </span>
                      {dev.isF998OrUsbMatch && (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/35 text-[10px] font-bold text-emerald-300">
                          F998 / USB MATCH
                        </span>
                      )}
                      {dev.labelMasked && (
                        <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-400/35 text-[10px] font-bold text-amber-300">
                          MASKED
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] font-mono text-slate-500 truncate mt-0.5">
                      ID: {dev.deviceId}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
