export interface LiquidsoapConfigOptions {
  stationName?: string;
  genre?: string;
  shuffleAudio: boolean;
  musicDir?: string;
  backupFile?: string;
  harborMount?: string;
  harborPort?: number;
  harborPassword?: string;
  outputType?: 'shoutcast' | 'icecast';
  host?: string;
  port?: number;
  mountPoint?: string;
  username?: string;
  password?: string;
  bitrateKbps?: number;
  sampleRate?: number;
}

/**
 * Escapes any user-provided string for safe inclusion inside a Liquidsoap
 * double-quoted literal by removing CR/LF characters and escaping quotes/backslashes.
 */
export function escapeLiquidsoapString(value: string | undefined, fallback: string): string {
  const cleaned = String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim();
  const target = cleaned || fallback;
  return target.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function clampInt(value: number | undefined, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  const rounded = Math.round(n);
  if (rounded < min || rounded > max) return fallback;
  return rounded;
}

/**
 * Builds the 24/7 Radio Automation Liquidsoap script for both the Radio Hosting Panel
 * and the Normal Studio Panel. Honors Shuffle Audio (`mode="randomize"` vs `"normal"`).
 */
export function buildLiquidsoapAutomationConfig(options: LiquidsoapConfigOptions): string {
  const playlistMode = options.shuffleAudio ? 'randomize' : 'normal';
  const musicDir = escapeLiquidsoapString(options.musicDir, '/home/radio/music');
  const backupFile = escapeLiquidsoapString(options.backupFile, '/home/radio/backup.mp3');
  const harborMount = escapeLiquidsoapString(
    options.harborMount?.replace(/^\/+/, ''),
    'live'
  );
  const harborPort = clampInt(options.harborPort, 1, 65535, 8005);
  const harborPassword = escapeLiquidsoapString(
    options.harborPassword,
    'CHANGE_LIVE_PASSWORD'
  );
  const outputType = options.outputType === 'icecast' ? 'icecast' : 'shoutcast';
  const defaultHostFallback =
    outputType === 'icecast' ? 'YOUR_ICECAST_HOST' : 'YOUR_SHOUTCAST_HOST';
  const host = escapeLiquidsoapString(options.host, defaultHostFallback);
  const port = clampInt(options.port, 1, 65535, 8000);
  const password = escapeLiquidsoapString(options.password, 'YOUR_SOURCE_PASSWORD');
  const stationName = escapeLiquidsoapString(options.stationName, 'My Radio Station');
  const genre = escapeLiquidsoapString(options.genre, 'Music');
  const bitrate = clampInt(options.bitrateKbps, 32, 320, 128);
  const sampleRate = clampInt(options.sampleRate, 22050, 96000, 44100);
  const normalizedMount = escapeLiquidsoapString(
    options.mountPoint ? `/${options.mountPoint.replace(/^\/+/, '')}` : '/live',
    '/live'
  );
  const icecastUser = escapeLiquidsoapString(options.username, 'source');

  const outputBlock =
    outputType === 'icecast'
      ? [
          '# Send audio to your Icecast server',
          'output.icecast(',
          `  %mp3(bitrate=${bitrate}, samplerate=${sampleRate}),`,
          `  host="${host}",`,
          `  port=${port},`,
          `  user="${icecastUser}",`,
          `  password="${password}",`,
          `  mount="${normalizedMount}",`,
          `  name="${stationName}",`,
          `  genre="${genre}",`,
          '  radio',
          ')',
        ].join('\n')
      : [
          '# Send audio to your SHOUTcast server',
          'output.shoutcast(',
          `  %mp3(bitrate=${bitrate}, samplerate=${sampleRate}),`,
          `  host="${host}",`,
          `  port=${port},`,
          `  password="${password}",`,
          `  name="${stationName}",`,
          `  genre="${genre}",`,
          '  radio',
          ')',
        ].join('\n');

  return [
    '# 24/7 RADIO AUTOMATION',
    '# Liquidsoap configuration',
    '',
    'settings.log.stdout := true',
    'settings.log.level := 3',
    '',
    '# Your music library',
    'music = playlist(',
    `  mode="${playlistMode}",`,
    '  loop=true,',
    `  "${musicDir}"`,
    ')',
    '',
    '# Emergency backup song',
    `backup = single("${backupFile}")`,
    '',
    '# Live DJ connection',
    'live_dj = input.harbor(',
    `  "${harborMount}",`,
    `  port=${harborPort},`,
    `  password="${harborPassword}"`,
    ')',
    '',
    '# Live DJ gets priority.',
    '# When the DJ disconnects, Auto DJ takes over.',
    'radio = fallback(',
    '  track_sensitive=false,',
    '  [live_dj, music, backup]',
    ')',
    '',
    outputBlock,
  ].join('\n');
}
