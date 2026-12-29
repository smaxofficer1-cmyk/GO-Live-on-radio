import crypto from 'node:crypto';

export interface ValidatedExternalBroadcastStart {
  sourceUrl: string;
  host: string;
  port: number;
  mount: string;
  username: string;
  password: string;
  tls: boolean;
  stationName: string;
  legacy: boolean;
}

export function validHttpUrl(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  try {
    const u = new URL(trimmed);
    return ['http:', 'https:'].includes(u.protocol);
  } catch {
    return false;
  }
}

export function sanitizeRelayText(value: unknown, fallback: string, maxLen = 120): string {
  const cleaned = String(value ?? '')
    .replace(/[\r\n\0]+/g, ' ')
    .trim()
    .slice(0, maxLen);
  return cleaned || fallback;
}

export function validateExternalBroadcastStartInput(body: unknown):
  | { valid: true; data: ValidatedExternalBroadcastStart }
  | { valid: false; error: string } {
  const input = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const sourceUrl = typeof input.sourceUrl === 'string' ? input.sourceUrl.trim() : '';
  const host = typeof input.host === 'string' ? input.host.trim() : '';
  const portNum = Number(input.port);
  const mount = typeof input.mount === 'string' ? input.mount.trim() : '';
  const password = typeof input.password === 'string' ? input.password : '';
  const username = sanitizeRelayText(input.username, 'source', 64);
  const stationName = sanitizeRelayText(input.stationName, 'My Radio FM', 100);
  const tls = Boolean(input.tls);
  const legacy = Boolean(input.legacy);

  if (
    !validHttpUrl(sourceUrl) ||
    !host ||
    !Number.isInteger(portNum) ||
    portNum < 1 ||
    portNum > 65535 ||
    !mount ||
    !password
  ) {
    return {
      valid: false,
      error: 'Invalid streaming connection details',
    };
  }

  if (!/^[a-zA-Z0-9.-]+$/.test(host)) {
    return {
      valid: false,
      error: 'Invalid server hostname',
    };
  }

  return {
    valid: true,
    data: {
      sourceUrl,
      host,
      port: portNum,
      mount,
      username,
      password,
      tls,
      stationName,
      legacy,
    },
  };
}

export function buildFfmpegIcecastRelayArgs(
  params: ValidatedExternalBroadcastStart
): string[] {
  const safeMount = params.mount.replace(/^\/+/, '');
  const destination =
    `icecast://${encodeURIComponent(params.username)}:` +
    `${encodeURIComponent(params.password)}@${params.host}:` +
    `${Number(params.port)}/${safeMount}`;

  const args: string[] = [
    '-nostdin',
    '-hide_banner',
    '-loglevel',
    'warning',
    '-reconnect',
    '1',
    '-reconnect_streamed',
    '1',
    '-reconnect_delay_max',
    '5',
    '-i',
    params.sourceUrl,
    '-vn',
    '-c:a',
    'libmp3lame',
    '-b:a',
    '128k',
    '-ar',
    '44100',
    '-ac',
    '2',
    '-content_type',
    'audio/mpeg',
    '-ice_name',
    params.stationName,
  ];

  if (params.tls) {
    args.push('-tls', '1');
  }

  if (params.legacy) {
    args.push('-legacy_icecast', '1');
  }

  args.push('-f', 'mp3', destination);
  return args;
}

export function redactRelayError(rawError: string, password?: string): string {
  let cleaned = String(rawError || '')
    .replace(/(icecast:\/\/)([^:@/\s]+):([^@/\s]+)@/gi, '$1***:***@')
    .replace(/(https?:\/\/)([^:@/\s]+):([^@/\s]+)@/gi, '$1***:***@');
  if (password && password.length > 0) {
    cleaned = cleaned.split(password).join('***');
    const encoded = encodeURIComponent(password);
    if (encoded && encoded !== '***') {
      cleaned = cleaned.split(encoded).join('***');
    }
  }
  return cleaned;
}

export function verifyRadioApiKey(
  providedKey: unknown,
  expectedKey: string | undefined
): boolean {
  if (!expectedKey || typeof expectedKey !== 'string') return false;
  const expectedTrimmed = expectedKey.trim();
  if (!expectedTrimmed) return false;
  if (typeof providedKey !== 'string' || !providedKey) return false;
  const a = Buffer.from(providedKey, 'utf8');
  const b = Buffer.from(expectedTrimmed, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
