import { normalizePublicOriginUrl } from './hostingLogic.ts';

export interface ZipEntryInput {
  name: string;
  content: string | Uint8Array;
}

export interface NetlifyDropBundleOptions {
  stationName: string;
  slug: string;
  tagline?: string;
  genre?: string;
  backendOrigin: string;
  streamUrl?: string;
  m3uUrl?: string;
  plsUrl?: string;
  nowPlayingUrl?: string;
  logoUrl?: string;
}

const textEncoder = new TextEncoder();

// Standard IEEE 802.3 CRC-32 lookup table
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function encodeDosTimeDate(date = new Date()): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getFullYear());
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);

  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

/**
 * Builds a standards-compliant PKZIP archive (Store method 0, UTF-8 filenames)
 * cleanly in both Browser and Node.js without external dependencies.
 */
export function createZipArchive(entries: ZipEntryInput[], timestamp = new Date()): Uint8Array {
  const { dosTime, dosDate } = encodeDosTimeDate(timestamp);
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const cleanName = entry.name.replace(/^\/+/, '');
    const nameBytes = textEncoder.encode(cleanName);
    const dataBytes =
      typeof entry.content === 'string' ? textEncoder.encode(entry.content) : entry.content;
    const crc = computeCrc32(dataBytes);
    const size = dataBytes.length;

    // Local file header (30 bytes + filename)
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true); // Local file header signature
    lv.setUint16(4, 20, true); // Version needed to extract (2.0)
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // Compression method 0 (Store)
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, dataBytes);

    // Central directory header (46 bytes + filename)
    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true); // Central directory signature
    cv.setUint16(4, 20, true); // Version made by
    cv.setUint16(6, 20, true); // Version needed
    cv.setUint16(8, 0x0800, true); // UTF-8 flag
    cv.setUint16(10, 0, true); // Store
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true); // Extra field length
    cv.setUint16(32, 0, true); // File comment length
    cv.setUint16(34, 0, true); // Disk number start
    cv.setUint16(36, 0, true); // Internal attrs
    cv.setUint32(38, 0, true); // External attrs
    cv.setUint32(42, offset, true); // Relative offset of local header
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + dataBytes.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true); // End of central directory signature
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLength = offset + centralSize + eocd.length;
  const archive = new Uint8Array(totalLength);
  let cursor = 0;
  for (const part of localParts) {
    archive.set(part, cursor);
    cursor += part.length;
  }
  for (const part of centralParts) {
    archive.set(part, cursor);
    cursor += part.length;
  }
  archive.set(eocd, cursor);
  return archive;
}

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJsonForInlineScript(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
}

function normalizeSafeUrl(raw: string | undefined, fallback: string): string {
  const normalized = raw ? normalizePublicOriginUrl(raw) : '';
  if (!raw?.trim()) return fallback;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    if (normalized) return normalized;
  }
  return fallback;
}

export function buildNetlifyDropBundleFiles(
  options: NetlifyDropBundleOptions
): ZipEntryInput[] {
  const safeSlug =
    (options.slug || 'live-radio')
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'live-radio';
  const stationName = (options.stationName || 'GO Live Radio Station').trim();
  const genre = (options.genre || 'Music & Live Radio').trim();
  const tagline = (options.tagline || '24/7 Live Internet Radio · Works on Every Browser').trim();
  const backendOrigin =
    normalizePublicOriginUrl(options.backendOrigin) || 'http://localhost:3000';

  const defaultStream = `${backendOrigin}/api/hosting/stations/${encodeURIComponent(safeSlug)}/stream.mp3`;
  const directStreamUrl = normalizeSafeUrl(options.streamUrl, defaultStream);
  const directM3uUrl = normalizeSafeUrl(
    options.m3uUrl,
    `${backendOrigin}/api/hosting/stations/${encodeURIComponent(safeSlug)}/listen.m3u`
  );
  const directPlsUrl = normalizeSafeUrl(
    options.plsUrl,
    `${backendOrigin}/api/hosting/stations/${encodeURIComponent(safeSlug)}/listen.pls`
  );
  const nowPlayingUrl = normalizeSafeUrl(
    options.nowPlayingUrl,
    `${backendOrigin}/api/hosting/stations/${encodeURIComponent(safeSlug)}/now-playing`
  );
  const logoUrl = options.logoUrl
    ? options.logoUrl.startsWith('http://') || options.logoUrl.startsWith('https://')
      ? options.logoUrl
      : `${backendOrigin}${options.logoUrl.startsWith('/') ? '' : '/'}${options.logoUrl}`
    : `${backendOrigin}/api/hosting/stations/${encodeURIComponent(safeSlug)}/logo`;

  const redirectsContent = [
    '# Netlify Drop Reverse Proxy & SPA Rules for Cross-Browser Streaming',
    `/stream.mp3        ${directStreamUrl}  200!`,
    `/stream            ${directStreamUrl}  200!`,
    `/listen.m3u        ${directM3uUrl}     200!`,
    `/listen.pls        ${directPlsUrl}     200!`,
    `/api/*             ${backendOrigin}/api/:splat  200!`,
    '/listen/*          /index.html         200',
    '/*                 /index.html         200',
    '',
  ].join('\n');

  const netlifyTomlContent = [
    '[build]',
    '  publish = "."',
    '',
    '[[headers]]',
    '  for = "/*"',
    '  [headers.values]',
    '    Access-Control-Allow-Origin = "*"',
    '    Cross-Origin-Resource-Policy = "cross-origin"',
    '    X-Content-Type-Options = "nosniff"',
    '',
    '[[headers]]',
    '  for = "/stream*"',
    '  [headers.values]',
    '    Access-Control-Allow-Origin = "*"',
    '    Cross-Origin-Resource-Policy = "cross-origin"',
    '    Cache-Control = "no-store, no-cache, must-revalidate"',
    '    Content-Type = "audio/mpeg"',
    '',
  ].join('\n');

  const m3uContent = [
    '#EXTM3U',
    `#EXTINF:-1,${stationName} — ${genre}`,
    directStreamUrl,
    '',
  ].join('\n');

  const plsContent = [
    '[playlist]',
    'NumberOfEntries=1',
    `File1=${directStreamUrl}`,
    `Title1=${stationName} — ${genre}`,
    'Length1=-1',
    'Version=2',
    '',
  ].join('\n');

  const readmeContent = [
    `${stationName} — Netlify Drop Web Listener Package`,
    '================================================',
    '',
    'How to put your radio listener page & stream URL live in 30 seconds:',
    '1. Open https://app.netlify.com/drop in Chrome, Safari, or any browser.',
    '2. Drag and drop THIS .zip file onto the Netlify Drop page.',
    '3. Copy your new https://<site>.netlify.app URL!',
    '',
    'Working Web & Directory URLs once deployed:',
    '- Listener Player Page: https://<your-site>.netlify.app/',
    '- Direct MP3 Stream (Proxied): https://<your-site>.netlify.app/stream.mp3',
    `- Direct Origin MP3 Stream: ${directStreamUrl}`,
    '- M3U Playlist: https://<your-site>.netlify.app/listen.m3u',
    '- PLS Playlist: https://<your-site>.netlify.app/listen.pls',
    '',
  ].join('\n');

  const configPayload = safeJsonForInlineScript({
    stationName,
    slug: safeSlug,
    genre,
    tagline,
    backendOrigin,
    directStreamUrl,
    nowPlayingUrl,
    logoUrl,
    m3uUrl: directM3uUrl,
    plsUrl: directPlsUrl,
  });

  const indexHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(stationName)} — Listen Live</title>
  <meta name="description" content="${escapeHtml(tagline)}" />
  <meta property="og:title" content="${escapeHtml(stationName)} — Live Internet Radio" />
  <meta property="og:description" content="${escapeHtml(tagline)}" />
  <meta name="theme-color" content="#070a0f" />
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
      background: radial-gradient(circle at top, #1f130d 0%, #070a0f 55%);
      color: #f0f6fc;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
    }
    .card {
      width: 100%;
      max-width: 520px;
      background: #11161d;
      border: 1px solid rgba(255,255,255,0.08);
      border-radius: 24px;
      padding: 24px;
      box-shadow: 0 24px 60px rgba(0,0,0,0.55);
    }
    .hero {
      text-align: center;
      background: linear-gradient(180deg, #25150e 0%, #10141b 100%);
      border: 1px solid rgba(255,107,26,0.25);
      border-radius: 18px;
      padding: 24px 16px;
      margin-bottom: 18px;
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 5px 12px;
      border-radius: 999px;
      background: rgba(0,0,0,0.45);
      border: 1px solid rgba(255,107,26,0.35);
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: #ffb07a;
    }
    .dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #34d399;
      display: inline-block;
    }
    .logo-wrap {
      width: 84px;
      height: 84px;
      margin: 16px auto 12px;
      border-radius: 50%;
      background: rgba(255,107,26,0.14);
      border: 1px solid rgba(255,107,26,0.4);
      overflow: hidden;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .logo-wrap img { width: 100%; height: 100%; object-fit: cover; }
    h1 { margin: 0 0 6px; font-size: 24px; line-height: 1.2; }
    .sub { margin: 0; font-size: 13px; color: #9fb0c3; }
    .panel {
      background: #0b0f14;
      border: 1px solid rgba(255,255,255,0.07);
      border-radius: 16px;
      padding: 16px;
      margin-bottom: 14px;
    }
    .player-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
    }
    .meta { min-width: 0; flex: 1; }
    .label {
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #8b9bb0;
      font-weight: 700;
      margin-bottom: 4px;
    }
    .track {
      font-size: 16px;
      font-weight: 700;
      color: #ffffff;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .artist {
      font-size: 12px;
      color: #ffb07a;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      margin-top: 2px;
    }
    .play-btn {
      width: 56px;
      height: 56px;
      border-radius: 50%;
      border: 0;
      background: #ff6b1a;
      color: #fff;
      font-size: 14px;
      font-weight: 800;
      cursor: pointer;
      flex-shrink: 0;
      box-shadow: 0 8px 24px rgba(255,107,26,0.38);
    }
    .play-btn:hover { background: #ff7e38; }
    .vol-row {
      display: flex;
      align-items: center;
      gap: 10px;
      margin-top: 14px;
      font-size: 12px;
      color: #9fb0c3;
    }
    .vol-row input[type="range"] { flex: 1; accent-color: #ff6b1a; }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 10px;
    }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 36px;
      padding: 0 12px;
      border-radius: 10px;
      background: #17202b;
      border: 1px solid rgba(255,255,255,0.1);
      color: #d7e3f0;
      font-size: 12px;
      font-weight: 600;
      text-decoration: none;
      cursor: pointer;
    }
    .btn:hover { border-color: rgba(56,189,248,0.5); color: #fff; }
    .url-box {
      margin-top: 10px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11px;
      color: #67e8f9;
      background: #070a0f;
      border: 1px solid rgba(255,255,255,0.08);
      border-radius: 10px;
      padding: 8px 10px;
      word-break: break-all;
    }
    .status {
      margin-top: 10px;
      font-size: 12px;
      color: #34d399;
    }
  </style>
</head>
<body>
  <main class="card">
    <section class="hero">
      <div class="pill"><span class="dot" id="status-dot"></span><span id="mode-text">24/7 LIVE STREAM READY</span></div>
      <div class="logo-wrap" id="logo-wrap">
        <img id="station-logo" alt="${escapeHtml(stationName)} logo" />
      </div>
      <h1>${escapeHtml(stationName)}</h1>
      <p class="sub">${escapeHtml(genre)} · ${escapeHtml(tagline)}</p>
    </section>

    <section class="panel">
      <div class="player-row">
        <div class="meta">
          <div class="label">Now Playing</div>
          <div class="track" id="track-title">${escapeHtml(stationName)}</div>
          <div class="artist" id="track-artist">Press Play to Tune In</div>
        </div>
        <button type="button" class="play-btn" id="play-btn" aria-label="Play station stream">PLAY</button>
      </div>
      <div class="vol-row">
        <span>Volume</span>
        <input type="range" id="vol-slider" min="0" max="100" value="90" aria-label="Stream volume" />
        <span id="vol-val">90%</span>
      </div>
      <div class="status" id="stream-status">Ready on Chrome, Safari, iOS, Android &amp; Desktop</div>
    </section>

    <section class="panel">
      <div class="label">Direct Stream &amp; Web Player Links</div>
      <div class="actions">
        <button type="button" class="btn" id="copy-page-btn">Copy Web Page URL</button>
        <button type="button" class="btn" id="copy-stream-btn">Copy Stream URL</button>
        <a class="btn" id="m3u-link" href="./listen.m3u" download="${escapeHtml(safeSlug)}.m3u">.M3U</a>
        <a class="btn" id="pls-link" href="./listen.pls" download="${escapeHtml(safeSlug)}.pls">.PLS</a>
      </div>
      <div class="url-box" id="stream-url-box"></div>
    </section>

    <audio id="radio-audio" preload="none" playsinline></audio>
  </main>

  <script>
    (function () {
      var cfg = ${configPayload};
      var audio = document.getElementById('radio-audio');
      var playBtn = document.getElementById('play-btn');
      var volSlider = document.getElementById('vol-slider');
      var volVal = document.getElementById('vol-val');
      var trackTitle = document.getElementById('track-title');
      var trackArtist = document.getElementById('track-artist');
      var modeText = document.getElementById('mode-text');
      var statusEl = document.getElementById('stream-status');
      var logoImg = document.getElementById('station-logo');
      var logoWrap = document.getElementById('logo-wrap');
      var urlBox = document.getElementById('stream-url-box');
      var copyPageBtn = document.getElementById('copy-page-btn');
      var copyStreamBtn = document.getElementById('copy-stream-btn');
      var m3uLink = document.getElementById('m3u-link');
      var plsLink = document.getElementById('pls-link');

      var isHttpHost = window.location.protocol === 'http:' || window.location.protocol === 'https:';
      var proxyStreamUrl = isHttpHost ? (window.location.origin + '/stream.mp3') : cfg.directStreamUrl;
      var activeStreamUrl = cfg.directStreamUrl;
      var playing = false;
      var triedFallback = false;

      urlBox.textContent = isHttpHost && window.location.hostname.indexOf('netlify.app') !== -1
        ? proxyStreamUrl
        : cfg.directStreamUrl;

      if (isHttpHost && window.location.hostname.indexOf('netlify.app') !== -1) {
        m3uLink.href = window.location.origin + '/listen.m3u';
        plsLink.href = window.location.origin + '/listen.pls';
      } else {
        m3uLink.href = cfg.m3uUrl;
        plsLink.href = cfg.plsUrl;
      }

      logoImg.onerror = function () {
        logoWrap.innerHTML = '<span style="font-size:26px;font-weight:800;color:#ff7a2f;">FM</span>';
      };
      logoImg.src = cfg.logoUrl;

      function startStream(useProxy) {
        var base = useProxy && isHttpHost ? proxyStreamUrl : cfg.directStreamUrl;
        activeStreamUrl = base;
        var sep = base.indexOf('?') === -1 ? '?' : '&';
        audio.src = base + sep + 't=' + Date.now();
        audio.volume = Math.max(0, Math.min(1, Number(volSlider.value) / 100));
        audio.load();
        statusEl.textContent = 'Connecting to audio stream...';
        var playPromise = audio.play();
        if (playPromise && typeof playPromise.then === 'function') {
          playPromise.then(function () {
            playing = true;
            playBtn.textContent = 'PAUSE';
            statusEl.textContent = 'Streaming live audio';
          }).catch(function () {
            playing = false;
            playBtn.textContent = 'PLAY';
            statusEl.textContent = 'Tap PLAY again to allow browser audio playback';
          });
        }
      }

      playBtn.addEventListener('click', function () {
        if (playing) {
          playing = false;
          audio.pause();
          audio.removeAttribute('src');
          playBtn.textContent = 'PLAY';
          statusEl.textContent = 'Paused';
          return;
        }
        triedFallback = false;
        var preferProxy = isHttpHost && window.location.hostname.indexOf('netlify.app') !== -1;
        startStream(preferProxy);
      });

      var originLooksPrivate = cfg.backendOrigin.indexOf('ais-dev-') !== -1 || cfg.backendOrigin.indexOf('ais-pre-') !== -1;

      audio.addEventListener('error', function () {
        if (!playing) return;
        if (!triedFallback) {
          triedFallback = true;
          startStream(activeStreamUrl === cfg.directStreamUrl);
          return;
        }
        statusEl.textContent = originLooksPrivate
          ? 'Preview backend requires AI Studio Publish/Deploy or a custom domain URL. Retrying...'
          : 'Reconnecting stream...';
        window.setTimeout(function () {
          if (playing) startStream(false);
        }, 2200);
      });

      volSlider.addEventListener('input', function () {
        volVal.textContent = volSlider.value + '%';
        audio.volume = Math.max(0, Math.min(1, Number(volSlider.value) / 100));
      });

      copyPageBtn.addEventListener('click', function () {
        var pageUrl = isHttpHost ? window.location.href : cfg.directStreamUrl;
        if (navigator.clipboard) navigator.clipboard.writeText(pageUrl).catch(function () {});
        copyPageBtn.textContent = 'Copied Page URL';
        window.setTimeout(function () { copyPageBtn.textContent = 'Copy Web Page URL'; }, 1600);
      });

      copyStreamBtn.addEventListener('click', function () {
        var target = urlBox.textContent || cfg.directStreamUrl;
        if (navigator.clipboard) navigator.clipboard.writeText(target).catch(function () {});
        copyStreamBtn.textContent = 'Copied Stream URL';
        window.setTimeout(function () { copyStreamBtn.textContent = 'Copy Stream URL'; }, 1600);
      });

      function pollNowPlaying() {
        var endpoint = (isHttpHost && window.location.hostname.indexOf('netlify.app') !== -1)
          ? (window.location.origin + '/api/hosting/stations/' + encodeURIComponent(cfg.slug) + '/now-playing')
          : cfg.nowPlayingUrl;
        fetch(endpoint).then(function (r) {
          var ct = (r.headers.get('content-type') || '').toLowerCase();
          if (!r.ok || ct.indexOf('application/json') === -1) return null;
          return r.json();
        }).then(function (data) {
          if (!data) return;
          if (data.mode === 'live') {
            modeText.textContent = 'LIVE STUDIO ON AIR';
            trackTitle.textContent = (data.liveMetadata && data.liveMetadata.title) || cfg.stationName;
            trackArtist.textContent = (data.liveMetadata && data.liveMetadata.artist) || 'Live Broadcast';
          } else if (data.currentTrack) {
            modeText.textContent = 'AUTODJ 24/7 NONSTOP';
            trackTitle.textContent = data.currentTrack.title || cfg.stationName;
            trackArtist.textContent = data.currentTrack.artist || data.activePlaylistName || 'AutoDJ';
          } else if (data.liveMetadata && data.liveMetadata.title) {
            modeText.textContent = 'AUTODJ 24/7 NONSTOP';
            trackTitle.textContent = data.liveMetadata.title;
            trackArtist.textContent = data.liveMetadata.artist || cfg.stationName;
          }
        }).catch(function () {});
      }

      pollNowPlaying();
      window.setInterval(pollNowPlaying, 6000);
    })();
  </script>
</body>
</html>
`;

  return [
    { name: 'index.html', content: indexHtml },
    { name: '_redirects', content: redirectsContent },
    { name: 'netlify.toml', content: netlifyTomlContent },
    { name: 'listen.m3u', content: m3uContent },
    { name: 'listen.pls', content: plsContent },
    { name: 'README.txt', content: readmeContent },
  ];
}

export function buildNetlifyDropZipBytes(options: NetlifyDropBundleOptions): Uint8Array {
  return createZipArchive(buildNetlifyDropBundleFiles(options));
}
