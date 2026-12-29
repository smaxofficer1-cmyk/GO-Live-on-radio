import React, { useMemo, useState } from 'react';
import {
  Check,
  Code2,
  Copy,
  Download,
  Eye,
  EyeOff,
  Shuffle,
} from 'lucide-react';
import { buildLiquidsoapAutomationConfig } from '../utils/liquidsoapLogic';

interface LiquidsoapAutomationCardProps {
  variant?: 'hosting' | 'studio';
  stationName: string;
  genre: string;
  shuffleAudio: boolean;
  onToggleShuffleAudio: () => void;
  host?: string;
  port?: number;
  mountPoint?: string;
  username?: string;
  password?: string;
  bitrateKbps?: number;
  sampleRate?: number;
  defaultOutputType?: 'shoutcast' | 'icecast';
  testIdPrefix?: string;
}

export const LiquidsoapAutomationCard: React.FC<LiquidsoapAutomationCardProps> = ({
  variant = 'studio',
  stationName,
  genre,
  shuffleAudio,
  onToggleShuffleAudio,
  host,
  port,
  mountPoint,
  username,
  password,
  bitrateKbps = 128,
  sampleRate = 44100,
  defaultOutputType = 'shoutcast',
  testIdPrefix = 'liquidsoap',
}) => {
  const [outputType, setOutputType] = useState<'shoutcast' | 'icecast'>(defaultOutputType);
  const [includeStationSecrets, setIncludeStationSecrets] = useState(false);
  const [musicDir, setMusicDir] = useState('/home/radio/music');
  const [backupFile, setBackupFile] = useState('/home/radio/backup.mp3');
  const [harborPort, setHarborPort] = useState(8005);
  const [copied, setCopied] = useState(false);

  const isHosting = variant === 'hosting';

  const scriptText = useMemo(
    () =>
      buildLiquidsoapAutomationConfig({
        stationName,
        genre,
        shuffleAudio,
        musicDir,
        backupFile,
        harborPort,
        harborPassword: includeStationSecrets && password ? password : 'CHANGE_LIVE_PASSWORD',
        outputType,
        host: includeStationSecrets && host ? host : undefined,
        port: includeStationSecrets && port ? port : 8000,
        mountPoint,
        username,
        password: includeStationSecrets && password ? password : 'YOUR_SOURCE_PASSWORD',
        bitrateKbps,
        sampleRate,
      }),
    [
      backupFile,
      bitrateKbps,
      genre,
      harborPort,
      host,
      includeStationSecrets,
      mountPoint,
      musicDir,
      outputType,
      password,
      port,
      sampleRate,
      shuffleAudio,
      stationName,
      username,
    ]
  );

  const handleCopy = () => {
    navigator.clipboard?.writeText(scriptText).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  const handleDownload = () => {
    const slug =
      stationName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'radio-station';
    const blob = new Blob([scriptText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${slug}-24-7-automation.liq`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <section
      data-testid={`${testIdPrefix}-automation-card`}
      className={`rounded-3xl border p-5 sm:p-6 space-y-4 ${
        isHosting
          ? 'bg-[#11161d] border-white/[0.08]'
          : 'bg-[#12161a] border-white/[0.08]'
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div
            className={`h-10 w-10 rounded-xl border flex items-center justify-center shrink-0 ${
              isHosting
                ? 'bg-[#FF6B1A]/15 border-[#FF6B1A]/35 text-[#FF7A2F]'
                : 'bg-cyan-500/15 border-cyan-400/30 text-cyan-300'
            }`}
          >
            <Code2 className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <h3 className="text-base font-bold text-white">
              24/7 Radio Automation · Liquidsoap Configuration
            </h3>
            <p className="text-xs text-slate-400">
              Live DJ gets priority over <code className="text-slate-300">input.harbor</code>; when the DJ disconnects, AutoDJ plays your playlist &amp; backup nonstop.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid={`${testIdPrefix}-shuffle-audio-btn`}
            aria-pressed={shuffleAudio}
            onClick={onToggleShuffleAudio}
            className={`min-h-[38px] px-3.5 rounded-xl border text-xs font-bold inline-flex items-center gap-2 transition-colors ${
              shuffleAudio
                ? 'border-sky-400/55 bg-sky-500/15 text-sky-200'
                : 'border-white/10 bg-[#0b0f14] text-slate-300 hover:border-white/25'
            }`}
          >
            <Shuffle className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Shuffle Audio: {shuffleAudio ? 'ON' : 'OFF'}</span>
          </button>

          <button
            type="button"
            data-testid={`${testIdPrefix}-copy-liq-btn`}
            onClick={handleCopy}
            className={`min-h-[38px] px-3.5 rounded-xl border text-xs font-bold inline-flex items-center gap-1.5 ${
              isHosting
                ? 'bg-[#FF6B1A] hover:bg-[#ff7d38] border-[#FF6B1A] text-white'
                : 'bg-cyan-400 hover:bg-cyan-300 border-cyan-400 text-slate-950'
            }`}
          >
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            <span>{copied ? 'Copied Script' : 'Copy Liquidsoap'}</span>
          </button>

          <button
            type="button"
            onClick={handleDownload}
            className="min-h-[38px] px-3 rounded-xl bg-[#0b0f14] hover:border-white/25 border border-white/10 text-xs font-semibold text-slate-200 inline-flex items-center gap-1.5"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>.liq</span>
          </button>
        </div>
      </div>

      {/* Controls Bar: Output Engine, Paths & Credential Fill */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div>
          <span className="block text-[11px] font-semibold text-slate-400 mb-1">
            Output Target
          </span>
          <div className="grid grid-cols-2 p-0.5 rounded-xl bg-[#0b0f14] border border-white/10">
            {[
              { id: 'shoutcast' as const, label: 'SHOUTcast' },
              { id: 'icecast' as const, label: 'Icecast' },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setOutputType(item.id)}
                className={`min-h-[34px] rounded-lg text-xs font-bold transition-colors ${
                  outputType === item.id
                    ? isHosting
                      ? 'bg-[#FF6B1A] text-white'
                      : 'bg-cyan-400 text-slate-950'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label
            htmlFor={`${testIdPrefix}-music-dir`}
            className="block text-[11px] font-semibold text-slate-400 mb-1"
          >
            Music Library Path
          </label>
          <input
            id={`${testIdPrefix}-music-dir`}
            type="text"
            value={musicDir}
            onChange={(e) => setMusicDir(e.target.value)}
            className="w-full min-h-[38px] rounded-xl bg-[#0b0f14] border border-white/10 px-3 text-xs font-mono text-white"
          />
        </div>

        <div>
          <label
            htmlFor={`${testIdPrefix}-backup-file`}
            className="block text-[11px] font-semibold text-slate-400 mb-1"
          >
            Emergency Backup File
          </label>
          <input
            id={`${testIdPrefix}-backup-file`}
            type="text"
            value={backupFile}
            onChange={(e) => setBackupFile(e.target.value)}
            className="w-full min-h-[38px] rounded-xl bg-[#0b0f14] border border-white/10 px-3 text-xs font-mono text-white"
          />
        </div>

        <div className="flex items-end gap-2">
          <div className="w-24">
            <label
              htmlFor={`${testIdPrefix}-harbor-port`}
              className="block text-[11px] font-semibold text-slate-400 mb-1"
            >
              Harbor Port
            </label>
            <input
              id={`${testIdPrefix}-harbor-port`}
              type="number"
              min={1}
              max={65535}
              value={harborPort}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isFinite(n)) setHarborPort(n);
              }}
              className="w-full min-h-[38px] rounded-xl bg-[#0b0f14] border border-white/10 px-2.5 text-xs font-mono text-white"
            />
          </div>

          <button
            type="button"
            onClick={() => setIncludeStationSecrets((v) => !v)}
            className={`flex-1 min-h-[38px] px-3 rounded-xl border text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap ${
              includeStationSecrets
                ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300'
                : 'bg-[#0b0f14] border-white/10 text-slate-300 hover:text-white'
            }`}
          >
            {includeStationSecrets ? (
              <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{includeStationSecrets ? 'Hide Keys' : 'Fill Station Keys'}</span>
          </button>
        </div>
      </div>

      {/* Generated Liquidsoap Configuration */}
      <pre
        data-testid={`${testIdPrefix}-script-code`}
        className="rounded-2xl bg-[#090c10] border border-white/[0.07] p-4 text-xs font-mono leading-relaxed text-emerald-200 overflow-x-auto"
      >
        <code>{scriptText}</code>
      </pre>
    </section>
  );
};
