import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Folder,
  Globe,
  Hash,
  Lock,
  Plus,
  Plug,
  Radio,
  Server,
  ShieldAlert,
  Shuffle,
  Trash2,
  Usb,
  User,
} from 'lucide-react';
import type {
  BroadcastSessionInfo,
  EncoderProtocol,
  GeoIpMode,
  GeoIpRule,
  StationProfile,
} from '../types/studio';
import type { LiveStudioMeters } from '../utils/audioEngine';
import {
  buildPublicStreamUrls,
  evaluateGeoAccess,
  generateEncoderSnippet,
  parseExternalServerString,
  resolveUseTlsAfterPortChange,
  validateGeoIpRuleInput,
} from '../utils/studioLogic';
import { MonetizationView } from './MonetizationView';
import { AnalyticsTeamView } from './AnalyticsTeamView';
import { AudioDiagnosticsPanel } from './AudioDiagnosticsPanel';
import { getEffectiveBackendDisplayOrigin } from '../utils/apiOrigin';
import { resolvePublicShareOrigin } from '../utils/hostingLogic';
import { fetchPublicOrigin } from '../utils/hostingClient';
import { buildNetlifyDropZipBytes } from '../utils/netlifyDropZip';
import { ExternalRadioPlayer } from './ExternalRadioPlayer';
import { LiquidsoapAutomationCard } from './LiquidsoapAutomationCard';
import { PWAInstallButton } from './PWAInstallButton';
import { AndroidOfflinePermissionsCard } from './AndroidOfflinePermissionsCard';

export type SettingsSubTab =
  | 'broadcast'
  | 'diagnostics'
  | 'android'
  | 'relays'
  | 'monetization'
  | 'analytics';

interface SettingsTabProps {
  station: StationProfile;
  stations: StationProfile[];
  initialSubTab?: SettingsSubTab;
  offlineTrackCount?: number;
  deckPlaying?: boolean;
  liveMeters?: LiveStudioMeters;
  broadcastSession?: BroadcastSessionInfo;
  onToggleDeckPlay?: () => void;
  onConnectBroadcastServer?: (overrideStation?: StationProfile) => Promise<BroadcastSessionInfo>;
  onDisconnectBroadcastServer?: () => Promise<BroadcastSessionInfo>;
  onRefreshMeters?: () => void;
  onSelectStation: (id: string) => void;
  onUpdateStation: (updater: (prev: StationProfile) => StationProfile) => void;
}

export const SettingsTab: React.FC<SettingsTabProps> = ({
  station,
  stations,
  initialSubTab,
  offlineTrackCount,
  deckPlaying,
  liveMeters,
  broadcastSession,
  onToggleDeckPlay,
  onConnectBroadcastServer,
  onDisconnectBroadcastServer,
  onRefreshMeters,
  onSelectStation,
  onUpdateStation,
}) => {
  const [subTab, setSubTab] = useState<SettingsSubTab>(initialSubTab || 'broadcast');
  const [showPassword, setShowPassword] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [portDraft, setPortDraft] = useState<string | null>(null);

  // Relay mirror inputs
  const [relayRegion, setRelayRegion] = useState('');
  const [relayEdge, setRelayEdge] = useState('');
  const [relayUrl, setRelayUrl] = useState('');

  // Geo/IP rule inputs
  const [ruleKind, setRuleKind] = useState<GeoIpRule['kind']>('country');
  const [ruleValue, setRuleValue] = useState('');
  const [ruleLabel, setRuleLabel] = useState('');
  const [ruleError, setRuleError] = useState<string | null>(null);
  const [testCountry, setTestCountry] = useState('');
  const [testIp, setTestIp] = useState('');
  const [serverPublicOrigin, setServerPublicOrigin] = useState('');

  useEffect(() => {
    if (initialSubTab) {
      setSubTab(initialSubTab);
    }
  }, [initialSubTab]);

  useEffect(() => {
    let active = true;
    fetchPublicOrigin()
      .then((orig) => {
        if (active && orig) setServerPublicOrigin(orig);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const rawOrigin = typeof window !== 'undefined' ? getEffectiveBackendDisplayOrigin() : '';
  const appOrigin = resolvePublicShareOrigin(rawOrigin, serverPublicOrigin);
  const streamUrls = buildPublicStreamUrls(station.encoder, appOrigin);
  const hasAccessTestInput = Boolean(testCountry.trim() || testIp.trim());
  const accessTest = hasAccessTestInput
    ? evaluateGeoAccess(testCountry, testIp, station.geoIpMode, station.geoIpRules)
    : null;

  const copyText = (key: string, text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(null), 1500);
  };

  const handleProtocolChange = (protocol: EncoderProtocol) => {
    const standardDefaults = new Set([80, 8040, 8443]);
    const suggestedDefault = protocol === 'Shoutcast' ? 8040 : protocol === 'Icecast' ? 80 : 8443;
    const nextPort = standardDefaults.has(station.encoder.port)
      ? suggestedDefault
      : station.encoder.port;
    setPortDraft(null);
    const updated: StationProfile = {
      ...station,
      encoder: { ...station.encoder, protocol, port: nextPort },
    };
    onUpdateStation(() => updated);
    if (
      broadcastSession?.status === 'connected' ||
      broadcastSession?.status === 'streaming'
    ) {
      if ((updated.encoder.mode || 'studio-relay') === 'studio-relay') {
        onConnectBroadcastServer?.(updated);
      } else {
        onDisconnectBroadcastServer?.();
      }
    } else if (broadcastSession?.status === 'error') {
      onDisconnectBroadcastServer?.();
    }
  };

  const applyHostInput = (raw: string, normalizeExtracted: boolean) => {
    const parsed = parseExternalServerString(raw);
    const hasFullUrlShape =
      normalizeExtracted ||
      /^[a-z][a-z0-9+.-]*:\/\//i.test(raw.trim()) ||
      raw.includes('/');
    onUpdateStation((prev) => {
      const nextEncoder = {
        ...prev.encoder,
        serverAddress: hasFullUrlShape && parsed.host ? parsed.host : raw,
      };
      if (parsed.port) {
        nextEncoder.port = parsed.port;
        setPortDraft(null);
      }
      if (parsed.mountPath && (!prev.encoder.mountPoint || prev.encoder.mountPoint === '/live')) {
        nextEncoder.mountPoint = parsed.mountPath;
      }
      if (typeof parsed.useTls === 'boolean') {
        nextEncoder.useTls = parsed.useTls;
      } else if (parsed.port) {
        nextEncoder.useTls = resolveUseTlsAfterPortChange(parsed.port, prev.encoder.useTls);
      }
      return { ...prev, encoder: nextEncoder };
    });
  };

  const applyConnectionPreset = (
    preset: 'builtin' | 'icecast-https' | 'icecast-8000' | 'shoutcast-v2'
  ) => {
    setPortDraft(null);
    onUpdateStation((prev) => {
      if (preset === 'builtin') {
        return {
          ...prev,
          encoder: {
            ...prev.encoder,
            protocol: 'Icecast',
            mode: 'studio-relay',
            port: 80,
            mountPoint: prev.encoder.mountPoint || '/live',
          },
        };
      }
      if (preset === 'icecast-https') {
        return {
          ...prev,
          encoder: {
            ...prev.encoder,
            protocol: 'Icecast',
            mode: 'external',
            port: 443,
            useTls: undefined,
            username: prev.encoder.username || 'source',
          },
        };
      }
      if (preset === 'icecast-8000') {
        return {
          ...prev,
          encoder: {
            ...prev.encoder,
            protocol: 'Icecast',
            mode: 'external',
            port: 8000,
            useTls: undefined,
            mountPoint: prev.encoder.mountPoint || '/live',
            username: prev.encoder.username || 'source',
          },
        };
      }
      return {
        ...prev,
        encoder: {
          ...prev.encoder,
          protocol: 'Shoutcast',
          shoutcastVersion: 'v2',
          mode: 'external',
          port: 8000,
          useTls: undefined,
          mountPoint: '1',
        },
      };
    });
  };

  const handleAddGeoRule = (e: React.FormEvent) => {
    e.preventDefault();
    const check = validateGeoIpRuleInput(ruleKind, ruleValue);
    if (!check.valid) {
      setRuleError(check.error || 'Invalid rule.');
      return;
    }
    setRuleError(null);
    const rule: GeoIpRule = {
      id: `geo-${Date.now()}`,
      kind: ruleKind,
      value: check.normalized,
      label: ruleLabel.trim() || check.normalized,
      action: station.geoIpMode === 'blocklist' ? 'block' : 'allow',
      enabled: true,
      createdAt: new Date().toISOString().slice(0, 10),
    };
    onUpdateStation((prev) => ({
      ...prev,
      geoIpRules: [rule, ...prev.geoIpRules],
    }));
    setRuleValue('');
    setRuleLabel('');
  };

  return (
    <div className="space-y-5">
      {/* Settings Section Sub-Nav */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2">
          {[
            { id: 'broadcast' as const, label: 'Broadcast & Audio' },
            { id: 'diagnostics' as const, label: 'F998 Diagnostics' },
            { id: 'android' as const, label: 'Android & Offline' },
            { id: 'relays' as const, label: 'Relays & Geo-Block' },
            { id: 'monetization' as const, label: 'Monetization & Ads' },
            { id: 'analytics' as const, label: 'Analytics, Widget & Team' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              data-testid={`settings-subtab-${tab.id}`}
              onClick={() => setSubTab(tab.id)}
              className={`min-h-[44px] px-3.5 rounded-xl text-xs font-bold border transition-colors whitespace-nowrap ${
                subTab === tab.id
                  ? 'bg-cyan-400 text-slate-950 border-cyan-300'
                  : 'bg-[#12161a] text-slate-300 border-white/10 hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <select
          aria-label="Select active station profile"
          value={station.id}
          onChange={(e) => onSelectStation(e.target.value)}
          className="min-h-[44px] rounded-xl bg-[#12161a] border border-white/10 px-3.5 text-xs font-semibold text-white"
        >
          {stations.map((st) => (
            <option key={st.id} value={st.id}>
              {st.name} ({st.callSign})
            </option>
          ))}
        </select>
      </div>

      {/* BROADCAST CONFIGURATION & STREAM SETTINGS (Screenshots 13, 14, 15) */}
      {subTab === 'broadcast' && (
        <div className="space-y-5">
          {/* Quick Banner for F998 Sound Card & Permissions Troubleshooting */}
          <div className="rounded-2xl bg-[#12161a] border border-cyan-400/25 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="h-9 w-9 rounded-xl bg-cyan-500/15 border border-cyan-400/30 text-cyan-400 flex items-center justify-center shrink-0">
                <Usb className="h-4 w-4" aria-hidden="true" />
              </div>
              <div>
                <div className="text-sm font-bold text-white">
                  F998 Sound Card &amp; Mic Connectivity Troubleshooter
                </div>
                <p className="text-xs text-slate-400">
                  Check recognized audio input/output names, browser permissions, and USB OTG signal status.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setSubTab('diagnostics')}
              className="min-h-[40px] px-4 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-xs font-bold whitespace-nowrap shrink-0"
            >
              Open F998 Diagnostics
            </button>
          </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Broadcast Configuration Column */}
          <div className="lg:col-span-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-2xl font-bold text-cyan-400">Broadcast Configuration</h2>
                <p className="text-xs font-semibold text-slate-400 mt-1">Server Type</p>
              </div>
              <button
                type="button"
                data-testid="settings-shuffle-audio-btn"
                aria-pressed={Boolean(station.shuffleAudio)}
                onClick={() =>
                  onUpdateStation((prev) => ({
                    ...prev,
                    shuffleAudio: !prev.shuffleAudio,
                  }))
                }
                className={`min-h-[38px] px-3.5 rounded-xl border text-xs font-bold inline-flex items-center gap-2 transition-colors ${
                  station.shuffleAudio
                    ? 'border-sky-400/55 bg-sky-500/15 text-sky-200'
                    : 'border-white/10 bg-[#12161a] text-slate-300 hover:border-white/25'
                }`}
              >
                <Shuffle className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Shuffle Audio: {station.shuffleAudio ? 'ON' : 'OFF'}</span>
              </button>
            </div>

            <div className="inline-flex w-full p-1 rounded-full bg-[#12161a] border border-white/[0.08]">
              {(['Icecast', 'Shoutcast', 'HLS Ingest'] as EncoderProtocol[]).map((proto) => {
                const active = station.encoder.protocol === proto;
                const displayLabel =
                  proto === 'Icecast' ? 'Icecast 2.x' : proto === 'Shoutcast' ? 'Shoutcast v1/v2' : proto;
                return (
                  <button
                    key={proto}
                    type="button"
                    onClick={() => handleProtocolChange(proto)}
                    className={`flex-1 min-h-[44px] rounded-full text-xs font-bold transition-colors whitespace-nowrap ${
                      active ? 'bg-cyan-400 text-slate-950' : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {displayLabel}
                  </button>
                );
              })}
            </div>

            {station.encoder.protocol === 'Shoutcast' && (
              <div className="rounded-xl bg-[#12161a] border border-white/[0.08] p-3 flex items-center justify-between gap-3">
                <span className="text-xs font-semibold text-slate-300">Shoutcast Version</span>
                <div className="inline-flex p-0.5 rounded-lg bg-[#0b0e12] border border-white/10">
                  {(['v1', 'v2'] as const).map((ver) => {
                    const activeVer = (station.encoder.shoutcastVersion || 'v2') === ver;
                    return (
                      <button
                        key={ver}
                        type="button"
                        onClick={() =>
                          onUpdateStation((prev) => ({
                            ...prev,
                            encoder: { ...prev.encoder, shoutcastVersion: ver },
                          }))
                        }
                        className={`px-3 py-1 rounded-md text-xs font-bold uppercase ${
                          activeVer ? 'bg-cyan-400 text-slate-950' : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        {ver}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Connection Details Card (Screenshot 13) */}
            <section className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-bold text-white">Connection Details</h3>
                <button
                  type="button"
                  onClick={() =>
                    copyText(
                      'preset',
                      generateEncoderSnippet(station.encoder, station.name)
                    )
                  }
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-cyan-400 hover:text-cyan-300"
                >
                  {copiedKey === 'preset' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  <span>{copiedKey === 'preset' ? 'Copied' : 'Copy Config'}</span>
                </button>
              </div>

              {/* Target Server Mode: Built-in Studio Relay vs External Host */}
              <div className="space-y-1.5">
                <span className="block text-xs font-semibold text-slate-300">
                  Server Mode
                </span>
                <div className="grid grid-cols-2 gap-2">
                  {[
                    { id: 'studio-relay' as const, label: 'Built-in Studio Server' },
                    { id: 'external' as const, label: 'External Host' },
                  ].map((opt) => {
                    const active = (station.encoder.mode || 'studio-relay') === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          const nextUseTls =
                            opt.id === 'external'
                              ? resolveUseTlsAfterPortChange(
                                  station.encoder.port,
                                  station.encoder.useTls
                                )
                              : station.encoder.useTls;
                          const updated: StationProfile = {
                            ...station,
                            encoder: { ...station.encoder, mode: opt.id, useTls: nextUseTls },
                          };
                          onUpdateStation(() => updated);
                          if (broadcastSession?.status === 'error') {
                            onDisconnectBroadcastServer?.();
                          }
                        }}
                        className={`min-h-[40px] px-3 rounded-xl border text-xs font-bold transition-colors ${
                          active
                            ? 'bg-cyan-400/15 border-cyan-400 text-cyan-300'
                            : 'bg-[#0b0e12] border-white/10 text-slate-400 hover:text-white'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Quick Presets Bar for 1-Tap Setup */}
              <div className="space-y-1.5">
                <span className="block text-[11px] font-semibold text-slate-400">
                  Quick Presets
                </span>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                  {[
                    { id: 'builtin' as const, label: 'Built-in Server' },
                    { id: 'icecast-https' as const, label: 'Icecast SSL :443' },
                    { id: 'icecast-8000' as const, label: 'Icecast :8000' },
                    { id: 'shoutcast-v2' as const, label: 'Shoutcast v2' },
                  ].map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      data-testid={`preset-${item.id}`}
                      onClick={() => applyConnectionPreset(item.id)}
                      className="min-h-[34px] px-2.5 rounded-lg bg-[#0b0e12] hover:border-cyan-400/45 border border-white/10 text-[11px] font-semibold text-slate-200 transition-colors whitespace-nowrap truncate"
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              {(station.encoder.mode || 'studio-relay') === 'external' ? (
                <>
                  <div>
                    <label htmlFor="cfg-host" className="block text-xs font-semibold text-slate-300 mb-1.5">
                      Server Host (or paste stream URL)
                    </label>
                    <div className="flex items-center gap-2.5 rounded-xl bg-[#0b0e12] border border-white/10 px-3.5 py-2.5">
                      <Server className="h-4 w-4 text-cyan-400 shrink-0" aria-hidden="true" />
                      <input
                        id="cfg-host"
                        type="text"
                        placeholder="stream.yourhost.com:8000 or https://link.zeno.fm/mount"
                        value={station.encoder.serverAddress}
                        onChange={(e) => applyHostInput(e.target.value, false)}
                        onBlur={(e) => applyHostInput(e.target.value, true)}
                        className="w-full bg-transparent text-sm font-mono text-white focus:outline-none"
                      />
                    </div>
                    {station.encoder.serverAddress.toLowerCase().includes('linh.zeno.fm') && (
                      <div className="mt-1.5 flex items-center justify-between gap-2 rounded-lg bg-amber-500/10 border border-amber-400/30 px-2.5 py-1.5 text-[11px] text-amber-200">
                        <span>Did you mean <strong>link.zeno.fm</strong> (Zeno.fm ingest host)?</span>
                        <button
                          type="button"
                          data-testid="fix-zeno-host-btn"
                          onClick={() =>
                            applyHostInput(
                              station.encoder.serverAddress.replace(/linh\.zeno\.fm/gi, 'link.zeno.fm'),
                              true
                            )
                          }
                          className="px-2 py-0.5 rounded bg-amber-400 text-slate-950 font-bold whitespace-nowrap"
                        >
                          Use link.zeno.fm
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="cfg-port" className="block text-xs font-semibold text-slate-300 mb-1.5">
                        Port
                      </label>
                      <div className="flex items-center gap-2.5 rounded-xl bg-[#0b0e12] border border-white/10 px-3.5 py-2.5">
                        <Hash className="h-4 w-4 text-cyan-400 shrink-0" aria-hidden="true" />
                        <input
                          id="cfg-port"
                          type="number"
                          min={1}
                          max={65535}
                          value={portDraft !== null ? portDraft : String(station.encoder.port)}
                          onChange={(e) => {
                            const raw = e.target.value;
                            setPortDraft(raw);
                            const n = Number(raw);
                            if (Number.isInteger(n) && n >= 1 && n <= 65535) {
                              onUpdateStation((prev) => ({
                                ...prev,
                                encoder: {
                                  ...prev.encoder,
                                  port: n,
                                  useTls: resolveUseTlsAfterPortChange(n, prev.encoder.useTls),
                                },
                              }));
                            }
                          }}
                          onBlur={() => {
                            const n = Number(portDraft ?? station.encoder.port);
                            const validPort =
                              Number.isInteger(n) && n >= 1 && n <= 65535
                                ? n
                                : station.encoder.port || 80;
                            setPortDraft(null);
                            onUpdateStation((prev) => ({
                              ...prev,
                              encoder: {
                                ...prev.encoder,
                                port: validPort,
                                useTls: resolveUseTlsAfterPortChange(validPort, prev.encoder.useTls),
                              },
                            }));
                          }}
                          className="w-full bg-transparent text-sm font-mono tabular-nums text-white focus:outline-none"
                        />
                      </div>
                    </div>

                    <div>
                      <span className="block text-xs font-semibold text-slate-300 mb-1.5">
                        Security (SSL / TLS)
                      </span>
                      <button
                        type="button"
                        data-testid="cfg-tls-toggle"
                        onClick={() =>
                          onUpdateStation((prev) => {
                            const curr = prev.encoder.useTls;
                            const next =
                              curr === undefined ? true : curr === true ? false : undefined;
                            return {
                              ...prev,
                              encoder: { ...prev.encoder, useTls: next },
                            };
                          })
                        }
                        className={`w-full min-h-[44px] px-3.5 rounded-xl border text-xs font-bold transition-colors ${
                          station.encoder.useTls === true
                            ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300'
                            : station.encoder.useTls === false
                              ? 'bg-[#0b0e12] border-white/10 text-slate-300'
                              : 'bg-cyan-500/10 border-cyan-400/30 text-cyan-200'
                        }`}
                      >
                        {station.encoder.useTls === true
                          ? 'SSL / TLS: ON'
                          : station.encoder.useTls === false
                            ? 'Plain TCP: ON'
                            : 'SSL / TLS: Auto'}
                      </button>
                      <p className="text-[10px] text-slate-400 mt-1">
                        {station.encoder.useTls === true
                          ? 'Forces encrypted HTTPS/TLS stream connection'
                          : station.encoder.useTls === false
                            ? 'Forces standard unencrypted TCP'
                            : 'Auto-tries Plain TCP & TLS fallback for any port'}
                      </p>
                    </div>
                  </div>
                </>
              ) : (
                <div className="rounded-xl bg-[#0b0e12] border border-cyan-400/25 p-3.5 text-xs text-slate-300 space-y-1">
                  <div className="font-bold text-cyan-300">
                    Built-in Studio {station.encoder.protocol} Relay Ready
                  </div>
                  <p className="text-slate-400">
                    Streams live audio directly through this app server with instant Icecast, Shoutcast, and HLS listener URLs—no external account required.
                  </p>
                </div>
              )}

              {/* Live Connect / Disconnect Action & Real Status Feedback */}
              {onConnectBroadcastServer && (
                <div className="pt-2 border-t border-white/[0.08] space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-300">
                      Ingest Status
                    </span>
                    <span
                      data-testid="broadcast-ingest-status"
                      className={`px-2.5 py-0.5 rounded-full border text-[11px] font-bold uppercase ${
                        broadcastSession?.status === 'connected' ||
                        broadcastSession?.status === 'streaming'
                          ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300'
                          : broadcastSession?.status === 'connecting'
                            ? 'bg-cyan-500/15 border-cyan-400/40 text-cyan-300'
                            : broadcastSession?.status === 'error'
                              ? 'bg-red-500/15 border-red-400/40 text-red-300'
                              : 'bg-slate-500/15 border-white/15 text-slate-300'
                      }`}
                    >
                      {broadcastSession?.status === 'streaming'
                        ? 'STREAMING LIVE'
                        : broadcastSession?.status === 'connected'
                          ? 'CONNECTED'
                          : broadcastSession?.status === 'connecting'
                            ? 'CONNECTING...'
                            : broadcastSession?.status === 'error'
                              ? 'CONNECTION FAILED'
                              : 'DISCONNECTED'}
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {broadcastSession?.status === 'connected' ||
                    broadcastSession?.status === 'streaming' ? (
                      <button
                        type="button"
                        onClick={() => onDisconnectBroadcastServer?.()}
                        className="flex-1 min-h-[44px] px-4 rounded-xl bg-red-500/20 hover:bg-red-500/30 border border-red-400/40 text-red-200 text-xs font-bold inline-flex items-center justify-center gap-2"
                      >
                        <Radio className="h-4 w-4" aria-hidden="true" />
                        <span>Disconnect {station.encoder.protocol}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={broadcastSession?.status === 'connecting'}
                        onClick={() => onConnectBroadcastServer(station)}
                        className="flex-1 min-h-[44px] px-4 rounded-xl bg-cyan-400 hover:bg-cyan-300 disabled:opacity-60 text-slate-950 text-xs font-bold inline-flex items-center justify-center gap-2"
                      >
                        <Plug className="h-4 w-4" aria-hidden="true" />
                        <span>
                          {broadcastSession?.status === 'connecting'
                            ? `Connecting ${station.encoder.protocol}...`
                            : `Connect ${station.encoder.protocol}`}
                        </span>
                      </button>
                    )}

                    {(station.encoder.mode || 'studio-relay') === 'external' &&
                      broadcastSession?.status === 'error' && (
                        <button
                          type="button"
                          onClick={() => {
                            const updated: StationProfile = {
                              ...station,
                              encoder: { ...station.encoder, mode: 'studio-relay' },
                            };
                            onUpdateStation(() => updated);
                            onConnectBroadcastServer(updated);
                          }}
                          className="min-h-[44px] px-3.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/40 text-emerald-300 text-xs font-bold"
                        >
                          Use Built-in Studio Server
                        </button>
                      )}
                    {broadcastSession?.status === 'error' &&
                      /backend server url|standalone android apk|could not reach/i.test(
                        broadcastSession.message || ''
                      ) && (
                        <button
                          type="button"
                          data-testid="jump-to-android-server-btn"
                          onClick={() => setSubTab('android')}
                          className="min-h-[44px] px-3.5 rounded-xl bg-[#0b0e12] hover:border-cyan-400/50 border border-white/15 text-cyan-300 text-xs font-bold"
                        >
                          Configure Server URL
                        </button>
                      )}
                  </div>

                  {broadcastSession?.message && (
                    <div
                      role="status"
                      className={`text-xs rounded-xl border px-3 py-2 space-y-1 break-words overflow-hidden ${
                        broadcastSession.status === 'error'
                          ? 'bg-red-500/10 border-red-400/30 text-red-200'
                          : broadcastSession.status === 'connected' ||
                              broadcastSession.status === 'streaming'
                            ? 'bg-emerald-500/10 border-emerald-400/30 text-emerald-200'
                            : 'bg-[#0b0e12] border-white/10 text-slate-300'
                      }`}
                    >
                      <p className="break-words">
                        {broadcastSession.message}
                        {broadcastSession.bytesSent > 0
                          ? ` · ${(broadcastSession.bytesSent / 1024).toFixed(1)} KB streamed`
                          : ''}
                      </p>
                      {broadcastSession.nowPlayingTitle && (
                        <p className="text-[11px] font-mono text-cyan-300">
                          Live Metadata: {broadcastSession.nowPlayingArtist || station.name} —{' '}
                          {broadcastSession.nowPlayingTitle}
                        </p>
                      )}
                      {(broadcastSession.status === 'connected' ||
                        broadcastSession.status === 'streaming') &&
                        broadcastSession.listenerUrl && (
                          <div className="pt-1.5 flex flex-wrap items-center gap-2">
                            <a
                              href={broadcastSession.listenerUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="px-2.5 py-1 rounded-lg bg-emerald-400 text-slate-950 text-[11px] font-bold inline-flex items-center gap-1"
                            >
                              <ExternalLink className="h-3 w-3" aria-hidden="true" />
                              <span>Open Listener Link</span>
                            </a>
                            <button
                              type="button"
                              onClick={() =>
                                copyText(
                                  'live-listener-url',
                                  `${appOrigin}${broadcastSession.listenerUrl}`
                                )
                              }
                              className="px-2.5 py-1 rounded-lg bg-[#0b0e12] border border-white/15 text-slate-200 text-[11px] font-bold inline-flex items-center gap-1"
                            >
                              {copiedKey === 'live-listener-url' ? (
                                <Check className="h-3 w-3" aria-hidden="true" />
                              ) : (
                                <Copy className="h-3 w-3" aria-hidden="true" />
                              )}
                              <span>
                                {copiedKey === 'live-listener-url'
                                  ? 'Link Copied'
                                  : 'Copy Listener Link'}
                              </span>
                            </button>
                          </div>
                        )}
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* Authentication Card (Screenshot 15) */}
            <section className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-bold text-white">Authentication</h3>
                <span className="px-2.5 py-1 rounded-full bg-cyan-400 text-slate-950 text-[11px] font-bold uppercase">
                  {station.encoder.protocol}
                </span>
              </div>

              <div>
                <label htmlFor="cfg-mount" className="block text-xs font-semibold text-slate-300 mb-1.5">
                  {station.encoder.protocol === 'Shoutcast'
                    ? 'Stream ID / Mount (Optional for Shoutcast)'
                    : 'Mount Point'}
                </label>
                <div className="flex items-center gap-2.5 rounded-xl bg-[#0b0e12] border border-white/10 px-3.5 py-2.5">
                  <Folder className="h-4 w-4 text-cyan-400 shrink-0" aria-hidden="true" />
                  <input
                    id="cfg-mount"
                    type="text"
                    placeholder={
                      station.encoder.protocol === 'Shoutcast'
                        ? '1 (Stream ID for Shoutcast v2)'
                        : '/live or your-mount'
                    }
                    value={station.encoder.mountPoint}
                    onChange={(e) =>
                      onUpdateStation((prev) => ({
                        ...prev,
                        encoder: { ...prev.encoder, mountPoint: e.target.value },
                      }))
                    }
                    className="w-full bg-transparent text-sm font-mono text-white focus:outline-none"
                  />
                </div>
                {station.encoder.protocol !== 'Shoutcast' &&
                  station.encoder.mountPoint.trim() &&
                  !station.encoder.mountPoint.trim().startsWith('/') && (
                    <p className="text-[11px] text-slate-400 mt-1 font-mono">
                      Normalized path: /{station.encoder.mountPoint.trim().replace(/^\/+/, '')}
                    </p>
                  )}
              </div>

              <div>
                <label htmlFor="cfg-user" className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Username
                </label>
                <div className="flex items-center gap-2.5 rounded-xl bg-[#0b0e12] border border-white/10 px-3.5 py-2.5">
                  <User className="h-4 w-4 text-cyan-400 shrink-0" aria-hidden="true" />
                  <input
                    id="cfg-user"
                    type="text"
                    value={station.encoder.username}
                    onChange={(e) =>
                      onUpdateStation((prev) => ({
                        ...prev,
                        encoder: { ...prev.encoder, username: e.target.value },
                      }))
                    }
                    className="w-full bg-transparent text-sm font-mono text-white focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="cfg-pass" className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Password
                </label>
                <div className="flex items-center gap-2.5 rounded-xl bg-[#0b0e12] border border-white/10 px-3.5 py-2.5">
                  <Lock className="h-4 w-4 text-cyan-400 shrink-0" aria-hidden="true" />
                  <input
                    id="cfg-pass"
                    type={showPassword ? 'text' : 'password'}
                    value={station.encoder.password}
                    onChange={(e) =>
                      onUpdateStation((prev) => ({
                        ...prev,
                        encoder: { ...prev.encoder, password: e.target.value },
                      }))
                    }
                    className="w-full bg-transparent text-sm font-mono text-white focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Hide password' : 'Reveal password'}
                    className="text-slate-400 hover:text-white p-1"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
            </section>

            <PWAInstallButton variant="card" />
          </div>

          {/* Stream Settings / Audio Quality Column (Screenshot 14) */}
          <div className="lg:col-span-6 space-y-5">
            <section className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 space-y-4">
              <div>
                <h2 className="text-xl font-bold text-cyan-400">Stream Settings</h2>
                <p className="text-sm font-bold text-white mt-1">Audio Quality</p>
              </div>

              <div>
                <label htmlFor="cfg-codec" className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Encoding
                </label>
                <select
                  id="cfg-codec"
                  value={station.encoder.codec}
                  onChange={(e) =>
                    onUpdateStation((prev) => ({
                      ...prev,
                      encoder: {
                        ...prev.encoder,
                        codec: e.target.value as StationProfile['encoder']['codec'],
                      },
                    }))
                  }
                  className="w-full min-h-[46px] rounded-xl bg-[#0b0e12] border border-white/10 px-3.5 text-sm text-white"
                >
                  <option value="MP3">MP3</option>
                  <option value="AAC+">AAC+</option>
                  <option value="Ogg Vorbis">Ogg Vorbis</option>
                  <option value="Opus">Opus</option>
                </select>
              </div>

              <div>
                <label htmlFor="cfg-bitrate" className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Bitrate (32 – 320 kbps)
                </label>
                <select
                  id="cfg-bitrate"
                  value={station.encoder.bitrateKbps}
                  onChange={(e) =>
                    onUpdateStation((prev) => ({
                      ...prev,
                      encoder: {
                        ...prev.encoder,
                        bitrateKbps: Number(e.target.value) as StationProfile['encoder']['bitrateKbps'],
                      },
                    }))
                  }
                  className="w-full min-h-[46px] rounded-xl bg-[#0b0e12] border border-white/10 px-3.5 text-sm font-mono text-white"
                >
                  <option value={32}>32 kbps</option>
                  <option value={64}>64 kbps</option>
                  <option value={96}>96 kbps</option>
                  <option value={128}>128 kbps</option>
                  <option value={192}>192 kbps</option>
                  <option value={256}>256 kbps</option>
                  <option value={320}>320 kbps</option>
                </select>
              </div>

              <div>
                <label htmlFor="cfg-buffer" className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Buffer Size
                </label>
                <select
                  id="cfg-buffer"
                  value={station.encoder.bufferSize}
                  onChange={(e) =>
                    onUpdateStation((prev) => ({
                      ...prev,
                      encoder: {
                        ...prev.encoder,
                        bufferSize: Number(e.target.value) as StationProfile['encoder']['bufferSize'],
                      },
                    }))
                  }
                  className="w-full min-h-[46px] rounded-xl bg-[#0b0e12] border border-white/10 px-3.5 text-sm font-mono text-white"
                >
                  <option value={1024}>1024</option>
                  <option value={2048}>2048</option>
                  <option value={4096}>4096</option>
                  <option value={8192}>8192</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="cfg-channels" className="block text-xs font-semibold text-slate-300 mb-1.5">
                    Channels
                  </label>
                  <select
                    id="cfg-channels"
                    value={station.encoder.channels}
                    onChange={(e) =>
                      onUpdateStation((prev) => ({
                        ...prev,
                        encoder: {
                          ...prev.encoder,
                          channels: Number(e.target.value) as 1 | 2,
                        },
                      }))
                    }
                    className="w-full min-h-[46px] rounded-xl bg-[#0b0e12] border border-white/10 px-3.5 text-sm font-mono text-white"
                  >
                    <option value={1}>1 (Mono)</option>
                    <option value={2}>2 (Stereo)</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="cfg-samplerate" className="block text-xs font-semibold text-slate-300 mb-1.5">
                    Sample Rate
                  </label>
                  <select
                    id="cfg-samplerate"
                    value={station.encoder.sampleRate}
                    onChange={(e) =>
                      onUpdateStation((prev) => ({
                        ...prev,
                        encoder: {
                          ...prev.encoder,
                          sampleRate: Number(e.target.value) as 44100 | 48000,
                        },
                      }))
                    }
                    className="w-full min-h-[46px] rounded-xl bg-[#0b0e12] border border-white/10 px-3.5 text-sm font-mono text-white"
                  >
                    <option value={44100}>44100 Hz</option>
                    <option value={48000}>48000 Hz</option>
                  </select>
                </div>
              </div>
            </section>

            {/* Public Stream URLs Quick Box */}
            <section className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 space-y-3">
              <h3 className="text-sm font-bold text-white">Public Listener Stream URLs</h3>
              {[
                { key: 'direct', label: 'Direct Stream', value: streamUrls.directUrl },
                { key: 'hls', label: 'HLS Playlist', value: streamUrls.hlsUrl },
              ].map((u) => (
                <div key={u.key} className="space-y-1">
                  <span className="text-xs text-slate-400">{u.label}</span>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 truncate rounded-xl bg-[#0b0e12] border border-white/10 px-3 py-2 text-xs font-mono text-cyan-300">
                      {u.value}
                    </code>
                    <button
                      type="button"
                      onClick={() => copyText(u.key, u.value)}
                      className="px-3 py-2 rounded-xl bg-[#171c22] border border-white/10 text-xs font-semibold text-white whitespace-nowrap"
                    >
                      {copiedKey === u.key ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                </div>
              ))}
              <div className="pt-2 border-t border-white/[0.06] flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-slate-400">
                  Host a public web player on Netlify Drop for Chrome, Safari &amp; mobile
                </span>
                <button
                  type="button"
                  data-testid="studio-download-netlify-zip-btn"
                  onClick={() => {
                    const slug =
                      (station.encoder.mountPoint || station.callSign || station.name || 'live')
                        .replace(/^\/+/, '')
                        .replace(/[^a-z0-9-]+/gi, '-')
                        .toLowerCase() || 'live';
                    const zipBytes = buildNetlifyDropZipBytes({
                      stationName: station.name,
                      slug,
                      tagline: station.tagline,
                      genre: station.category || 'Music',
                      backendOrigin: appOrigin,
                      streamUrl: streamUrls.directUrl,
                      m3uUrl: streamUrls.plsUrl,
                      plsUrl: streamUrls.plsUrl,
                    });
                    const blob = new Blob([zipBytes.buffer as ArrayBuffer], {
                      type: 'application/zip',
                    });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `${slug}-netlify-drop.zip`;
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                    URL.revokeObjectURL(url);
                  }}
                  className="min-h-[36px] px-3.5 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Download Netlify Drop (.zip)</span>
                </button>
              </div>
            </section>
          </div>
        </div>

        <LiquidsoapAutomationCard
          variant="studio"
          testIdPrefix="studio-liquidsoap"
          stationName={station.name}
          genre={station.category || 'Music'}
          shuffleAudio={Boolean(station.shuffleAudio)}
          host={station.encoder.serverAddress}
          port={station.encoder.port}
          mountPoint={station.encoder.mountPoint}
          username={station.encoder.username}
          password={station.encoder.password}
          bitrateKbps={station.encoder.bitrateKbps}
          sampleRate={station.encoder.sampleRate}
          onToggleShuffleAudio={() =>
            onUpdateStation((prev) => ({
              ...prev,
              shuffleAudio: !prev.shuffleAudio,
            }))
          }
        />
        </div>
      )}

      {/* F998 AUDIO DIAGNOSTICS SUB-TAB */}
      {subTab === 'diagnostics' && (
        <AudioDiagnosticsPanel
          station={station}
          liveMeters={liveMeters}
          onRefreshMeters={onRefreshMeters}
          onUpdateStation={onUpdateStation}
        />
      )}

      {/* ANDROID & OFFLINE PERMISSIONS SUB-TAB */}
      {subTab === 'android' && (
        <AndroidOfflinePermissionsCard
          stationName={station.name}
          offlineTrackCount={
            offlineTrackCount ??
            stations.reduce((sum, st) => sum + st.tracks.length, 0)
          }
          savedStationCount={stations.length}
          backendOrigin={appOrigin}
        />
      )}

      {/* RELAYS & GEO-BLOCKING SUB-TAB */}
      {subTab === 'relays' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <section className="lg:col-span-5 rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 space-y-4">
            <h3 className="text-base font-bold text-cyan-400">Regional Relay Mirrors</h3>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!relayRegion.trim() || !relayUrl.trim()) return;
                onUpdateStation((prev) => ({
                  ...prev,
                  relays: [
                    ...prev.relays,
                    {
                      id: `relay-${Date.now()}`,
                      regionLabel: relayRegion.trim(),
                      edgeLocation: relayEdge.trim() || 'Primary Relay',
                      url: relayUrl.trim(),
                      latencyMs: 0,
                      listeners: 0,
                      enabled: true,
                    },
                  ],
                }));
                setRelayRegion('');
                setRelayEdge('');
                setRelayUrl('');
              }}
              className="space-y-2"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  placeholder="Region label"
                  aria-label="Relay region label"
                  value={relayRegion}
                  onChange={(e) => setRelayRegion(e.target.value)}
                  className="rounded-xl bg-[#0b0e12] border border-white/10 px-3 py-2 text-xs text-white"
                />
                <input
                  type="text"
                  placeholder="Server location"
                  aria-label="Relay server location"
                  value={relayEdge}
                  onChange={(e) => setRelayEdge(e.target.value)}
                  className="rounded-xl bg-[#0b0e12] border border-white/10 px-3 py-2 text-xs text-white"
                />
              </div>
              <div className="flex gap-2">
                <input
                  type="url"
                  placeholder="https://relay.yourhost.com/stream"
                  aria-label="Relay stream URL"
                  value={relayUrl}
                  onChange={(e) => setRelayUrl(e.target.value)}
                  className="flex-1 rounded-xl bg-[#0b0e12] border border-white/10 px-3 py-2 text-xs font-mono text-white"
                />
                <button
                  type="submit"
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-bold text-xs whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Add Relay</span>
                </button>
              </div>
            </form>

            {station.relays.length === 0 ? (
              <p className="text-xs text-slate-400 py-3">
                No relay mirrors configured yet. Add an external relay URL above if you distribute across multiple edges.
              </p>
            ) : (
              <div className="space-y-2.5">
                {station.relays.map((r) => (
                  <div
                    key={r.id}
                    className="p-3.5 rounded-xl bg-[#0b0e12] border border-white/[0.07] flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-white truncate">{r.regionLabel}</div>
                      <div className="text-xs text-slate-400 truncate">
                        {r.edgeLocation} · <span className="font-mono">{r.url}</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <input
                        type="checkbox"
                        aria-label={`Toggle relay ${r.regionLabel}`}
                        checked={r.enabled}
                        onChange={() =>
                          onUpdateStation((prev) => ({
                            ...prev,
                            relays: prev.relays.map((item) =>
                              item.id === r.id ? { ...item, enabled: !item.enabled } : item
                            ),
                          }))
                        }
                        className="h-4 w-4 accent-cyan-400"
                      />
                      <button
                        type="button"
                        aria-label={`Delete relay ${r.regionLabel}`}
                        onClick={() =>
                          onUpdateStation((prev) => ({
                            ...prev,
                            relays: prev.relays.filter((item) => item.id !== r.id),
                          }))
                        }
                        className="p-1 text-slate-400 hover:text-red-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="lg:col-span-7 rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-cyan-400">Geo-Blocking & IP Controls</h3>
                <p className="text-xs text-slate-400">
                  Block or allow listeners by ISO country code, IPv4, or CIDR subnet
                </p>
              </div>
              <div className="inline-flex p-1 rounded-xl bg-[#0b0e12] border border-white/10">
                {(['blocklist', 'allowlist'] as GeoIpMode[]).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => onUpdateStation((prev) => ({ ...prev, geoIpMode: mode }))}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold capitalize ${
                      station.geoIpMode === mode ? 'bg-cyan-400 text-slate-950' : 'text-slate-400'
                    }`}
                  >
                    {mode}
                  </button>
                ))}
              </div>
            </div>

            <form onSubmit={handleAddGeoRule} className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
              <select
                aria-label="Geo/IP rule type"
                value={ruleKind}
                onChange={(e) => {
                  setRuleKind(e.target.value as GeoIpRule['kind']);
                  setRuleError(null);
                }}
                className="rounded-xl bg-[#0b0e12] border border-white/10 px-3 py-2 text-xs text-white"
              >
                <option value="country">Country ISO</option>
                <option value="ip">IPv4</option>
                <option value="cidr">CIDR</option>
              </select>
              <input
                type="text"
                placeholder="Country code, IPv4, or CIDR"
                aria-label="Target country or IP"
                value={ruleValue}
                onChange={(e) => setRuleValue(e.target.value)}
                className="rounded-xl bg-[#0b0e12] border border-white/10 px-3 py-2 text-xs font-mono text-white"
              />
              <input
                type="text"
                placeholder="Reason"
                aria-label="Rule reason"
                value={ruleLabel}
                onChange={(e) => setRuleLabel(e.target.value)}
                className="rounded-xl bg-[#0b0e12] border border-white/10 px-3 py-2 text-xs text-white"
              />
              <button
                type="submit"
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-bold text-xs"
              >
                <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Add Rule</span>
              </button>
            </form>
            {ruleError && (
              <p role="alert" className="text-xs text-red-400">
                {ruleError}
              </p>
            )}

            <div className="space-y-2">
              {station.geoIpRules.map((rule) => (
                <div
                  key={rule.id}
                  className="p-3 rounded-xl bg-[#0b0e12] border border-white/[0.06] flex items-center justify-between text-xs"
                >
                  <div>
                    <span className="font-mono text-white font-semibold">{rule.value}</span>
                    <span className="text-slate-400 ml-2">
                      ({rule.kind}) · {rule.label}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateStation((prev) => ({
                        ...prev,
                        geoIpRules: prev.geoIpRules.filter((x) => x.id !== rule.id),
                      }))
                    }
                    aria-label={`Delete rule ${rule.value}`}
                    className="p-1.5 text-slate-400 hover:text-red-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>

            <div className="pt-3 border-t border-white/[0.08] flex flex-wrap items-center gap-2 text-xs">
              <Globe className="h-4 w-4 text-cyan-400" aria-hidden="true" />
              <input
                type="text"
                placeholder="Country"
                aria-label="Test country code"
                value={testCountry}
                onChange={(e) => setTestCountry(e.target.value)}
                className="w-20 rounded-lg bg-[#0b0e12] border border-white/10 px-2 py-1 font-mono text-white"
              />
              <input
                type="text"
                placeholder="IPv4 address"
                aria-label="Test IP"
                value={testIp}
                onChange={(e) => setTestIp(e.target.value)}
                className="w-36 rounded-lg bg-[#0b0e12] border border-white/10 px-2 py-1 font-mono text-white"
              />
              {accessTest && (
                <span className={accessTest.allowed ? 'text-emerald-400' : 'text-red-400'}>
                  {accessTest.allowed ? 'Allowed' : 'Blocked'} — {accessTest.reason}
                </span>
              )}
            </div>
          </section>

          <div className="lg:col-span-12">
            <ExternalRadioPlayer />
          </div>
        </div>
      )}

      {/* MONETIZATION & ADS SUB-TAB */}
      {subTab === 'monetization' && (
        <MonetizationView station={station} onUpdateStation={onUpdateStation} />
      )}

      {/* ANALYTICS, WIDGET & TEAM SUB-TAB */}
      {subTab === 'analytics' && (
        <AnalyticsTeamView
          station={station}
          deckPlaying={deckPlaying}
          onToggleDeckPlay={onToggleDeckPlay}
          onUpdateStation={onUpdateStation}
        />
      )}
    </div>
  );
};
