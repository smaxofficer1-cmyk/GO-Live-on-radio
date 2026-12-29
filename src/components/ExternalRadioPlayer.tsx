import React, { useRef, useState } from 'react';
import { Play, Radio, Square } from 'lucide-react';

export function ExternalRadioPlayer() {
  const [url, setUrl] = useState('');
  const [status, setStatus] = useState('Offline');
  const audioRef = useRef<HTMLAudioElement | null>(null);

  async function play() {
    const trimmed = url.trim();
    if (!trimmed.startsWith('https://') && !trimmed.startsWith('http://')) {
      setStatus('Invalid stream URL');
      return;
    }

    const audioEl = audioRef.current;
    if (!audioEl) {
      setStatus('Connection failed: check stream URL');
      return;
    }

    audioEl.src = trimmed;
    setStatus('Connecting...');

    try {
      await audioEl.play();
      setStatus('LIVE');
    } catch {
      setStatus('Connection failed: check stream URL');
    }
  }

  function stop() {
    const audioEl = audioRef.current;
    if (audioEl) {
      audioEl.pause();
      audioEl.removeAttribute('src');
      audioEl.load();
    }
    setStatus('Offline');
  }

  const isLive = status === 'LIVE';
  const isError =
    status === 'Invalid stream URL' || status === 'Connection failed: check stream URL';

  return (
    <section
      data-testid="external-radio-player"
      className="radio-player rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="h-9 w-9 rounded-xl bg-cyan-500/15 border border-cyan-400/30 flex items-center justify-center text-cyan-400 shrink-0">
            <Radio className="h-4 w-4" aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-sm sm:text-base font-bold text-white">
              External Radio Stations
            </h2>
            <p className="text-xs text-slate-400">
              Monitor or tune into any live Icecast, Shoutcast, or HTTP/HTTPS audio stream URL.
            </p>
          </div>
        </div>

        <span
          role="status"
          data-testid="external-radio-status"
          className={`px-3 py-1 rounded-full text-xs font-bold border whitespace-nowrap ${
            isLive
              ? 'border-emerald-400/45 bg-emerald-500/15 text-emerald-300'
              : isError
                ? 'border-red-400/45 bg-red-500/15 text-red-300'
                : 'border-white/10 bg-[#0b0e12] text-slate-300'
          }`}
        >
          {status}
        </span>
      </div>

      <div className="flex flex-col sm:flex-row gap-2.5">
        <label htmlFor="external-radio-url" className="sr-only">
          External radio stream URL
        </label>
        <input
          id="external-radio-url"
          data-testid="external-radio-url-input"
          type="url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="Enter radio stream URL (https://...)"
          className="flex-1 min-h-[44px] rounded-xl bg-[#0b0e12] border border-white/10 px-3.5 text-sm font-mono text-white placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
        />

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            data-testid="external-radio-play-btn"
            onClick={play}
            className="min-h-[44px] px-4 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-bold text-xs sm:text-sm inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Play className="h-4 w-4 fill-current" aria-hidden="true" />
            <span>Play Radio</span>
          </button>

          <button
            type="button"
            data-testid="external-radio-stop-btn"
            onClick={stop}
            className="min-h-[44px] px-4 rounded-xl bg-[#181f27] hover:bg-[#222b36] border border-white/10 text-slate-200 font-bold text-xs sm:text-sm inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
            <span>Stop Radio</span>
          </button>
        </div>
      </div>

      <audio
        ref={audioRef}
        controls
        aria-label="External radio stream player"
        onPlaying={() => setStatus('LIVE')}
        onError={() => {
          if (audioRef.current?.getAttribute('src')) {
            setStatus('Connection failed: check stream URL');
          }
        }}
        className="w-full h-10 rounded-xl"
      />
    </section>
  );
}

export default ExternalRadioPlayer;
