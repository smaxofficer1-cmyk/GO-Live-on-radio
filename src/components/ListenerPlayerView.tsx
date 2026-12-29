import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Copy,
  Disc3,
  Download,
  ExternalLink,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Volume2,
} from 'lucide-react';
import type { HostedNowPlaying } from '../types/studio';
import { getEffectiveBackendDisplayOrigin, resolveMediaUrl } from '../utils/apiOrigin';
import { fetchHostedNowPlaying, fetchPublicOrigin, pingListenerSession } from '../utils/hostingClient';
import { buildAccessibleStationLinks, resolvePublicShareOrigin } from '../utils/hostingLogic';
import { formatDuration } from '../utils/studioLogic';

interface ListenerPlayerViewProps {
  slug: string;
  onBackToStudio?: () => void;
}

export const ListenerPlayerView: React.FC<ListenerPlayerViewProps> = ({
  slug,
  onBackToStudio,
}) => {
  const [nowPlaying, setNowPlaying] = useState<HostedNowPlaying | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [volume, setVolume] = useState(85);
  const [localElapsed, setLocalElapsed] = useState(0);
  const [logoBroken, setLogoBroken] = useState(false);
  const [copiedStream, setCopiedStream] = useState<'page' | 'stream' | null>(null);
  const [serverPublicOrigin, setServerPublicOrigin] = useState('');

  useEffect(() => {
    fetchPublicOrigin()
      .then((orig) => {
        if (orig) setServerPublicOrigin(orig);
      })
      .catch(() => {});
  }, []);

  const origin = typeof window !== 'undefined' ? getEffectiveBackendDisplayOrigin() : '';
  const publicOrigin = resolvePublicShareOrigin(origin, serverPublicOrigin);
  const accessibleLinks = buildAccessibleStationLinks(slug, publicOrigin);
  const publicListenUrl = accessibleLinks.listenerPageUrl;
  const directStreamUrl = accessibleLinks.streamUrl;
  const m3uUrl = accessibleLinks.m3uUrl;
  const plsUrl = accessibleLinks.plsUrl;

  const copyListenerLink = (kind: 'page' | 'stream', value: string) => {
    navigator.clipboard?.writeText(value).catch(() => {});
    setCopiedStream(kind);
    window.setTimeout(() => setCopiedStream(null), 1600);
  };

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const sessionIdRef = useRef<string | undefined>(undefined);
  const lastAudioUrlRef = useRef<string | null>(null);
  const lastModeRef = useRef<'live' | 'autodj' | 'offline' | null>(null);
  const retryTimerRef = useRef<number | null>(null);

  const buildPlaybackSrc = useCallback((baseUrl: string, mode: 'live' | 'autodj' | 'offline') => {
    const resolved = resolveMediaUrl(baseUrl);
    if (mode !== 'live') return resolved;
    const sep = resolved.includes('?') ? '&' : '?';
    return `${resolved}${sep}live=${Date.now()}`;
  }, []);

  const syncNowPlaying = useCallback(async () => {
    try {
      const data = await fetchHostedNowPlaying(slug);
      setNowPlaying(data);
      setLocalElapsed((prev) => (data.mode === 'live' ? prev : data.elapsedSec || 0));
      setError(null);
      return data;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach station stream.');
      return null;
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    syncNowPlaying();
    const id = window.setInterval(() => {
      syncNowPlaying();
    }, 3500);
    return () => {
      window.clearInterval(id);
      if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current);
    };
  }, [syncNowPlaying]);

  // Register listener session immediately so Analytics reflects real opens & active listening
  useEffect(() => {
    let active = true;
    const sendPing = (deltaSec: number) => {
      pingListenerSession(slug, sessionIdRef.current, deltaSec)
        .then((res) => {
          if (active) {
            sessionIdRef.current = res.sessionId;
          }
        })
        .catch(() => {});
    };
    sendPing(15);
    const id = window.setInterval(() => {
      if (playing) {
        sendPing(15);
      }
    }, 15000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [slug, playing]);

  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(() => {
      const el = audioRef.current;
      if (nowPlaying?.mode !== 'live' && el && Number.isFinite(el.currentTime) && !el.paused) {
        setLocalElapsed(Math.floor(el.currentTime));
        return;
      }
      setLocalElapsed((prev) => {
        const dur = nowPlaying?.durationSec || 0;
        if (dur > 0 && prev + 1 >= dur) {
          return dur;
        }
        return prev + 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [playing, nowPlaying?.durationSec, nowPlaying?.mode]);

  // Sync underlying <audio> element when stream URL or live/autodj mode changes
  useEffect(() => {
    const el = audioRef.current;
    const effectiveAudioUrl = nowPlaying?.audioUrl || nowPlaying?.streamUrl;
    if (!el || !effectiveAudioUrl) return;
    el.volume = Math.max(0, Math.min(1, volume / 100));

    const modeSwitched = lastModeRef.current !== null && lastModeRef.current !== nowPlaying.mode;
    const baseChanged = lastAudioUrlRef.current !== effectiveAudioUrl;

    if (modeSwitched || baseChanged) {
      if (
        !modeSwitched &&
        playing &&
        !el.paused &&
        !el.ended &&
        lastAudioUrlRef.current &&
        nowPlaying.mode === 'autodj'
      ) {
        return;
      }

      lastModeRef.current = nowPlaying.mode;
      lastAudioUrlRef.current = effectiveAudioUrl;
      if (nowPlaying.mode === 'live') {
        setLocalElapsed(0);
      }
      const nextSrc = buildPlaybackSrc(effectiveAudioUrl, nowPlaying.mode);
      el.src = nextSrc;
      el.load();
      if (nowPlaying.mode === 'autodj' && nowPlaying.elapsedSec > 2 && nowPlaying.currentTrack) {
        const applySeek = () => {
          try {
            if (Number.isFinite(el.duration) && nowPlaying.elapsedSec < el.duration) {
              el.currentTime = nowPlaying.elapsedSec;
            }
          } catch {
            // Ignore seek before buffer ready
          }
        };
        el.addEventListener('loadedmetadata', applySeek, { once: true });
      }
      if (playing) {
        el.play().catch(() => setPlaying(false));
      }
    }
  }, [nowPlaying?.audioUrl, nowPlaying?.streamUrl, nowPlaying?.currentTrack, nowPlaying?.elapsedSec, nowPlaying?.mode, playing, volume, buildPlaybackSrc]);

  const handleTogglePlay = async () => {
    const el = audioRef.current;
    if (!el) return;
    if (playing) {
      if (retryTimerRef.current) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      el.pause();
      setPlaying(false);
      return;
    }

    const latest = (await syncNowPlaying()) || nowPlaying;
    const fallbackStreamPath = resolveMediaUrl(
      `/api/hosting/stations/${encodeURIComponent(slug)}/stream.mp3`
    );
    const playableUrl = latest?.audioUrl || latest?.streamUrl || fallbackStreamPath;
    if (!latest && error) {
      setError(error);
      return;
    }
    const mode = latest?.mode || 'autodj';
    if (lastAudioUrlRef.current !== playableUrl || mode === 'live') {
      lastModeRef.current = mode;
      lastAudioUrlRef.current = playableUrl;
      el.src = buildPlaybackSrc(playableUrl, mode);
      el.load();
    }
    if (mode === 'autodj' && latest?.currentTrack && (latest.elapsedSec || 0) > 1) {
      try {
        el.currentTime = latest.elapsedSec;
      } catch {
        // Ignore seek fallback
      }
    }
    el.volume = Math.max(0, Math.min(1, volume / 100));
    try {
      await el.play();
      setPlaying(true);
      setError(null);
    } catch {
      setError('Tap Listen Live again to start playback.');
    }
  };

  const handleAudioEnded = async () => {
    const prevUrl = lastAudioUrlRef.current;
    const el = audioRef.current;
    const latest = await syncNowPlaying();

    if (
      latest?.mode === 'autodj' &&
      latest.audioUrl &&
      latest.audioUrl === prevUrl
    ) {
      if (latest.nextTrack && latest.nextTrack.id !== latest.currentTrack?.id) {
        const nextUrl = resolveMediaUrl(`/api/hosting/audio/${encodeURIComponent(latest.nextTrack.id)}`);
        setNowPlaying((prev) =>
          prev
            ? {
                ...prev,
                currentTrack: latest.nextTrack,
                audioUrl: nextUrl,
                elapsedSec: 0,
                durationSec: latest.nextTrack?.durationSec || prev.durationSec,
              }
            : prev
        );
        setLocalElapsed(0);
        if (el) {
          lastAudioUrlRef.current = nextUrl;
          el.src = nextUrl;
          el.load();
          el.play().catch(() => setPlaying(false));
        }
        return;
      }

      // Single-song AutoDJ or same track repeating nonstop 24/7
      setLocalElapsed(0);
      if (el) {
        try {
          el.currentTime = 0;
        } catch {
          // Ignore seek reset error
        }
        el.play().catch(() => setPlaying(false));
      }
      return;
    }

    lastAudioUrlRef.current = null;
    if (el && latest?.audioUrl) {
      lastModeRef.current = latest.mode;
      lastAudioUrlRef.current = latest.audioUrl;
      setLocalElapsed(0);
      el.src = buildPlaybackSrc(latest.audioUrl, latest.mode);
      el.load();
      el.play().catch(() => setPlaying(false));
    }
  };

  const handleAudioError = () => {
    if (!playing || !audioRef.current) return;
    if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current);
    const relativeStreamFallback = resolveMediaUrl(
      `/api/hosting/stations/${encodeURIComponent(slug)}/stream.mp3`
    );
    retryTimerRef.current = window.setTimeout(async () => {
      const el = audioRef.current;
      if (!el || !playing) return;
      // If individual track file failed or timed out, immediately switch to the continuous MP3 station stream
      if (lastAudioUrlRef.current && !lastAudioUrlRef.current.includes('/stream')) {
        lastAudioUrlRef.current = relativeStreamFallback;
        el.src = `${relativeStreamFallback}?fb=${Date.now()}`;
        el.load();
        el.play().catch(() => {});
        return;
      }
      const latest = await syncNowPlaying();
      const targetUrl =
        lastAudioUrlRef.current === relativeStreamFallback
          ? directStreamUrl
          : latest?.audioUrl || directStreamUrl;
      lastModeRef.current = latest?.mode || 'autodj';
      lastAudioUrlRef.current = targetUrl;
      el.src = buildPlaybackSrc(targetUrl, latest?.mode || 'autodj');
      el.load();
      el.play().catch(() => {});
    }, 1000);
  };

  const trackTitle =
    nowPlaying?.mode === 'live'
      ? nowPlaying.liveMetadata?.title || 'Live Host On Air'
      : nowPlaying?.currentTrack?.title ||
        nowPlaying?.liveMetadata?.title ||
        (nowPlaying?.stationName ? `${nowPlaying.stationName} · 24/7 Stream` : '24/7 AutoDJ Stream');
  const trackArtist =
    nowPlaying?.mode === 'live'
      ? nowPlaying.liveMetadata?.artist || nowPlaying.stationName
      : nowPlaying?.currentTrack?.artist ||
        nowPlaying?.liveMetadata?.artist ||
        nowPlaying?.activePlaylistName ||
        'AutoDJ 24/7';

  return (
    <div className="min-h-screen bg-[#070a0f] text-[#F0F6FC] flex flex-col items-center justify-center p-4 sm:p-8">
      <div className="w-full max-w-xl rounded-3xl bg-[#11161d] border border-white/[0.08] p-6 sm:p-8 space-y-6 shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {onBackToStudio ? (
            <button
              type="button"
              onClick={onBackToStudio}
              className="min-h-[40px] px-3 rounded-xl bg-[#18202a] border border-white/10 text-xs font-semibold text-slate-200 hover:text-white inline-flex items-center gap-1.5"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              <span>Back to Station</span>
            </button>
          ) : (
            <div className="inline-flex items-center gap-2 text-xs font-bold text-[#FF6B1A]">
              <Radio className="h-4 w-4" aria-hidden="true" />
              <span>GO Live on radio · Public Stream</span>
            </div>
          )}

          <div className="flex items-center gap-2">
            <a
              href={`/listen/${encodeURIComponent(slug)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[38px] px-3 rounded-xl bg-[#18202a] border border-white/10 text-xs font-semibold text-slate-300 hover:text-white inline-flex items-center gap-1.5"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              <span>New Tab</span>
            </a>
            <button
              type="button"
              aria-label="Refresh now playing"
              onClick={() => syncNowPlaying()}
              className="h-9 w-9 rounded-xl bg-[#18202a] border border-white/10 flex items-center justify-center text-slate-300 hover:text-white"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Hero Station Badge */}
        <div className="relative overflow-hidden rounded-2xl bg-gradient-to-b from-[#23150e] to-[#11151b] border border-orange-500/20 p-6 text-center space-y-4">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-black/40 border border-orange-400/30 text-[11px] font-bold uppercase tracking-wider text-orange-300">
            <span
              className={`h-2 w-2 rounded-full ${
                nowPlaying?.mode === 'live'
                  ? 'bg-red-400 animate-pulse'
                  : nowPlaying?.mode === 'autodj'
                    ? 'bg-emerald-400 animate-pulse'
                    : 'bg-slate-400'
              }`}
            />
            <span>
              {nowPlaying?.mode === 'live'
                ? 'LIVE · HOST BROADCAST'
                : nowPlaying?.mode === 'autodj'
                  ? `AUTODJ 24/7 · ${nowPlaying.activePlaylistName}`
                  : 'STATION STANDBY'}
            </span>
          </div>

          <div className="mx-auto h-20 w-20 rounded-full bg-[#FF6B1A]/15 border border-[#FF6B1A]/40 flex items-center justify-center overflow-hidden">
            {nowPlaying?.logoUrl && !logoBroken ? (
              <img
                data-testid="listener-station-logo-img"
                src={resolveMediaUrl(nowPlaying.logoUrl)}
                alt={`${nowPlaying.stationName} logo`}
                onError={() => setLogoBroken(true)}
                className="h-full w-full object-cover"
              />
            ) : (
              <Disc3
                className={`h-10 w-10 text-[#FF6B1A] ${playing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
            )}
          </div>

          <div>
            <h1 className="text-2xl font-bold text-white">
              {loading ? 'Tuning Station...' : nowPlaying?.stationName || slug}
            </h1>
            <p className="text-xs text-slate-400 mt-1">
              {nowPlaying?.tagline || '24/7 Hosted Internet Radio'}
            </p>
          </div>
        </div>

        {/* Now Playing & Controls */}
        <div className="rounded-2xl bg-[#0b0f14] border border-white/[0.07] p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Now Playing
              </div>
              <div data-testid="listener-track-title" className="text-base font-bold text-white truncate">
                {trackTitle}
              </div>
              <div className="text-xs text-orange-300 truncate">{trackArtist}</div>
            </div>

            <button
              type="button"
              data-testid="listener-play-btn"
              onClick={handleTogglePlay}
              className="h-14 w-14 rounded-full bg-[#FF6B1A] hover:bg-[#ff7d38] text-white flex items-center justify-center shrink-0 shadow-[0_6px_24px_rgba(255,107,26,0.35)]"
              aria-label={playing ? 'Pause station stream' : 'Play station stream'}
            >
              {playing ? (
                <Pause className="h-6 w-6 fill-current" />
              ) : (
                <Play className="h-6 w-6 fill-current ml-0.5" />
              )}
            </button>
          </div>

          {nowPlaying?.mode === 'live' ? (
            <div
              data-testid="listener-live-indicator"
              className="flex items-center justify-between text-[11px] font-mono tabular-nums text-emerald-300 bg-emerald-500/10 border border-emerald-400/25 rounded-xl px-3 py-2"
            >
              <span className="inline-flex items-center gap-2 font-sans font-bold uppercase tracking-wider">
                <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
                {playing ? 'Streaming Live Studio Audio' : 'Live Studio Ready — Press Play'}
              </span>
              <span>{playing ? formatDuration(localElapsed) : 'LIVE'}</span>
            </div>
          ) : (
            nowPlaying &&
            nowPlaying.durationSec > 0 && (
              <div className="space-y-1.5">
                <div className="flex justify-between text-[11px] font-mono tabular-nums text-slate-400">
                  <span>{formatDuration(localElapsed)}</span>
                  <span>{formatDuration(nowPlaying.durationSec)}</span>
                </div>
                <div className="h-1.5 rounded-full bg-[#1a222c] overflow-hidden">
                  <div
                    className="h-full bg-[#FF6B1A] transition-all duration-500"
                    style={{
                      width: `${Math.min(100, (localElapsed / Math.max(1, nowPlaying.durationSec)) * 100)}%`,
                    }}
                  />
                </div>
              </div>
            )
          )}

          {nowPlaying?.mode !== 'live' && nowPlaying?.nextTrack && (
            <div className="pt-2 border-t border-white/[0.06] flex items-center justify-between text-xs">
              <span className="text-slate-400">Up Next on AutoDJ</span>
              <span className="text-cyan-300 font-semibold truncate max-w-[60%]">
                {nowPlaying.nextTrack.title}
              </span>
            </div>
          )}

          <div className="flex items-center gap-3 pt-1">
            <Volume2 className="h-4 w-4 text-slate-400 shrink-0" aria-hidden="true" />
            <input
              type="range"
              aria-label="Listener volume"
              min={0}
              max={100}
              value={volume}
              onChange={(e) => setVolume(Number(e.target.value))}
              className="flex-1 accent-[#FF6B1A] h-1.5"
            />
            <span className="text-xs font-mono tabular-nums text-slate-300 w-9 text-right">
              {volume}%
            </span>
          </div>
        </div>

        {error && (
          <p role="status" className="text-xs text-amber-300 bg-amber-500/10 border border-amber-400/30 rounded-xl px-3.5 py-2.5">
            {error}
          </p>
        )}

        <div className="rounded-2xl bg-[#0b0f14] border border-white/[0.06] p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Share &amp; External Player
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="listener-copy-page-btn"
                onClick={() => copyListenerLink('page', publicListenUrl)}
                className="min-h-[34px] px-2.5 rounded-lg bg-[#18202a] border border-white/10 text-[11px] font-semibold text-slate-200 hover:text-white inline-flex items-center gap-1.5"
              >
                {copiedStream === 'page' ? (
                  <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{copiedStream === 'page' ? 'Copied Link' : 'Copy Listener Link'}</span>
              </button>
              <button
                type="button"
                data-testid="listener-copy-stream-btn"
                onClick={() => copyListenerLink('stream', directStreamUrl)}
                className="min-h-[34px] px-2.5 rounded-lg bg-[#18202a] border border-white/10 text-[11px] font-semibold text-cyan-300 hover:text-white inline-flex items-center gap-1.5"
              >
                {copiedStream === 'stream' ? (
                  <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{copiedStream === 'stream' ? 'Copied Stream' : 'Copy Stream URL'}</span>
              </button>
              <a
                href={m3uUrl}
                download={`${slug}.m3u`}
                className="min-h-[34px] px-2.5 rounded-lg bg-[#18202a] border border-white/10 text-[11px] font-semibold text-slate-300 hover:text-white inline-flex items-center gap-1.5"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>.m3u</span>
              </a>
              <a
                href={plsUrl}
                download={`${slug}.pls`}
                className="min-h-[34px] px-2.5 rounded-lg bg-[#18202a] border border-white/10 text-[11px] font-semibold text-slate-300 hover:text-white inline-flex items-center gap-1.5"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>.pls</span>
              </a>
            </div>
          </div>
          <div className="text-[11px] font-mono text-slate-400 truncate">
            {publicListenUrl}
          </div>
          <div className="text-[11px] font-mono text-cyan-300/80 truncate">
            {directStreamUrl}
          </div>
        </div>

        <audio
          ref={audioRef}
          preload="none"
          playsInline
          onEnded={() => {
            handleAudioEnded();
          }}
          onError={() => {
            handleAudioError();
          }}
        />
      </div>
    </div>
  );
};
