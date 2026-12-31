import 'dotenv/config';
import {
  spawn,
  type ChildProcess,
  type ChildProcessWithoutNullStreams,
} from 'child_process';
import crypto from 'crypto';
import dns from 'dns/promises';
import express from 'express';
import fs from 'fs';
import http from 'http';
import https from 'https';
import net from 'net';
import path from 'path';
import { PassThrough } from 'node:stream';
import tls from 'tls';
import {
  getApp as getFirebaseAdminApp,
  getApps as getFirebaseAdminApps,
  initializeApp as initFirebaseAdminApp,
} from 'firebase-admin/app';
import { getAuth as getFirebaseAdminAuth } from 'firebase-admin/auth';
import {
  formatLiveMetadataSong,
  getMountSlug,
  inferAudioMimeType,
  isPrivateOrMetadataHost,
  mapCodecToContentType,
  parseExternalServerString,
  validateBroadcastServerInput,
} from './src/utils/studioLogic.ts';
import {
  buildAccessibleStationLinks,
  buildAutoDjRotationList,
  buildStationHostingCredentials,
  computeHostedAnalyticsSnapshot,
  computeServerAutoDjPosition,
  detectListenerDevice,
  findHostedStationByAccessPoint,
  generateHostingPassword,
  isSelfHostMatch,
  resolveHostedStationForBroadcast,
  resolvePublicShareOrigin,
  sanitizeSafeId,
  slugifyStationName,
  validateCreateStationInput,
  validateRasterLogoBuffer,
  verifyStationSourceCredentials,
} from './src/utils/hostingLogic.ts';
import { buildNetlifyDropZipBytes } from './src/utils/netlifyDropZip.ts';
import type {
  EncoderConfig,
  HostedPlaylist,
  HostedStation,
  HostedTrack,
  UserAccount,
  VideoPictureSource,
  VideoPlatformId,
  VideoQualityPreset,
} from './src/types/studio.ts';
import {
  sanitizeTextForRtmpLog,
  validateAndBuildRtmpTarget,
  VIDEO_QUALITY_PROFILES,
} from './src/utils/videoStreamLogic.ts';
import {
  countUserStations,
  phonesMatch,
  validateLoginInput,
  validateSignUpInput,
} from './src/utils/authLogic.ts';
import {
  connectIcecast,
  connectIcecastHandshake,
  connectShoutcastHandshake,
  formatTlsErrorHint,
  getTransportOrder,
  isTlsProtocolMismatchError,
} from './src/utils/broadcastHandshakes.ts';
import {
  buildFfmpegIcecastRelayArgs,
  redactRelayError,
  validateExternalBroadcastStartInput,
  verifyRadioApiKey,
} from './src/utils/externalRelayLogic.ts';
import { isAllowedCorsOrigin } from './src/utils/apiOrigin.ts';

export { connectIcecast };
import { isSqlDatabaseConfigured } from './src/db/index.ts';
import {
  countAllDbUsers,
  createDbSession,
  createDbUser,
  deleteDbHostedAudioByStationId,
  deleteDbHostedAudioByTrackId,
  deleteDbHostedStation,
  deleteDbSession,
  deleteDbStationLogo,
  findDbUserByEmail,
  findDbUserByPhone,
  findDbUserBySessionToken,
  findDbUserByUid,
  getDbHostedAudioBuffer,
  getDbStationLogo,
  getDbStudioWorkspace,
  linkDbUserFirebaseUid,
  listDbHostedAudioTrackIds,
  listDbHostedStations,
  saveDbHostedAudioBuffer,
  upsertDbHostedStation,
  upsertDbStationLogo,
  upsertDbStudioWorkspace,
  type DbUserRecord,
} from './src/db/repository.ts';
import {
  sanitizeStudioStationsForVault,
  type StudioWorkspaceSnapshot,
} from './src/utils/stationPersistenceLogic.ts';

const PORT = Number(process.env.PORT) || 3000;
const APP_ROOT = import.meta.dirname ? path.resolve(import.meta.dirname) : process.cwd();
const distDir = path.resolve(APP_ROOT, 'dist');
const distIndexPath = path.resolve(distDir, 'index.html');
const isDevLifecycle = process.env.npm_lifecycle_event === 'dev';
const isProd =
  process.env.NODE_ENV === 'production' ||
  (!isDevLifecycle && fs.existsSync(distIndexPath));

function resolveWritableDataRoot(): string {
  const candidates = [
    process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : null,
    path.resolve(APP_ROOT, '.data'),
    path.resolve('/tmp', 'go-live-radio-data'),
  ].filter((p): p is string => Boolean(p));

  for (const dir of candidates) {
    try {
      fs.mkdirSync(path.resolve(dir, 'audio'), { recursive: true });
      fs.accessSync(dir, fs.constants.W_OK);
      return dir;
    } catch {
      // Try next writable candidate
    }
  }
  return path.resolve('/tmp', 'go-live-radio-data');
}

const DATA_ROOT = resolveWritableDataRoot();
const AUDIO_DIR = path.resolve(DATA_ROOT, 'audio');
const LOGOS_DIR = path.resolve(DATA_ROOT, 'logos');
const UPLOAD_TMP_DIR = path.resolve(DATA_ROOT, 'upload_tmp');
const HOSTED_DB_PATH = path.resolve(DATA_ROOT, 'hosted-stations.json');
const USERS_DB_PATH = path.resolve(DATA_ROOT, 'users.json');
const STUDIO_DB_PATH = path.resolve(DATA_ROOT, 'studio-data.json');

const SESSION_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16
    ? process.env.SESSION_SECRET.trim()
    : crypto.randomBytes(32).toString('hex');

interface StoredUserRecord {
  id: string;
  firebaseUid?: string | null;
  name: string;
  email: string;
  phone: string;
  passwordSalt: string;
  passwordHash: string;
  createdAt: string;
}

function getFirebaseTokenVerifier() {
  if (getFirebaseAdminApps().length > 0) {
    return getFirebaseAdminAuth(getFirebaseAdminApp());
  }
  let projectId = process.env.GOOGLE_CLOUD_PROJECT || '';
  try {
    const cfgPath = path.resolve(APP_ROOT, 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { projectId?: string };
      if (parsed.projectId && parsed.projectId !== 'remixed-project-id') {
        projectId = parsed.projectId;
      }
    }
  } catch {
    // Fallback cleanly to env project ID
  }
  const fbApp = projectId
    ? initFirebaseAdminApp({ projectId })
    : initFirebaseAdminApp();
  return getFirebaseAdminAuth(fbApp);
}

function ensureStorageDirs() {
  try {
    fs.mkdirSync(AUDIO_DIR, { recursive: true });
    fs.mkdirSync(LOGOS_DIR, { recursive: true });
    fs.mkdirSync(UPLOAD_TMP_DIR, { recursive: true });
  } catch {
    // Ignore storage creation errors gracefully
  }
}

function writeJsonAtomic(filePath: string, data: unknown) {
  ensureStorageDirs();
  const tmpPath = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function buildDefaultHostedStations(): HostedStation[] {
  return [];
}

function loadHostedStations(): HostedStation[] {
  ensureStorageDirs();
  try {
    if (fs.existsSync(HOSTED_DB_PATH)) {
      const raw = fs.readFileSync(HOSTED_DB_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        let backfilled = false;
        const stations = (parsed as HostedStation[]).map((st) => {
          if (!st.hostingCredentials || !st.hostingCredentials.sourcePassword) {
            backfilled = true;
            return {
              ...st,
              hostingCredentials: buildStationHostingCredentials(st.slug),
            };
          }
          return st;
        });
        if (backfilled) {
          saveHostedStations(stations);
        }
        return stations;
      }
    }
  } catch {
    // Fallback cleanly to empty station list
  }
  const initial = buildDefaultHostedStations();
  saveHostedStations(initial);
  return initial;
}

function saveHostedStations(list: HostedStation[]) {
  try {
    writeJsonAtomic(HOSTED_DB_PATH, list);
  } catch (err) {
    console.error('Failed to persist hosted stations:', err);
  }
}

function loadUsers(): StoredUserRecord[] {
  ensureStorageDirs();
  try {
    if (fs.existsSync(USERS_DB_PATH)) {
      const raw = fs.readFileSync(USERS_DB_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed as StoredUserRecord[];
      }
    }
  } catch {
    // Fallback to empty users list
  }
  return [];
}

function saveUsers(users: StoredUserRecord[]) {
  try {
    writeJsonAtomic(USERS_DB_PATH, users);
  } catch (err) {
    console.error('Failed to persist users:', err);
  }
}

function loadStudioWorkspaces(): Record<string, StudioWorkspaceSnapshot> {
  ensureStorageDirs();
  try {
    if (fs.existsSync(STUDIO_DB_PATH)) {
      const raw = fs.readFileSync(STUDIO_DB_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, StudioWorkspaceSnapshot>;
      }
    }
  } catch {
    // Fallback cleanly to empty workspace map
  }
  return {};
}

function saveStudioWorkspaces(map: Record<string, StudioWorkspaceSnapshot>) {
  try {
    writeJsonAtomic(STUDIO_DB_PATH, map);
  } catch (err) {
    console.error('Failed to persist studio workspaces:', err);
  }
}

function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function verifyPassword(password: string, salt: string, expectedHashHex: string): boolean {
  const actualHex = hashPassword(password, salt);
  const a = Buffer.from(actualHex, 'hex');
  const b = Buffer.from(expectedHashHex, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function signSessionToken(userId: string): string {
  const payload = Buffer.from(
    JSON.stringify({ uid: userId, exp: Date.now() + 30 * 24 * 60 * 60 * 1000 }),
    'utf8'
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySessionToken(token: string): string | null {
  const parts = String(token || '').split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!payload || !sig) return null;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      uid?: string;
      exp?: number;
    };
    if (!parsed.uid || typeof parsed.exp !== 'number' || parsed.exp < Date.now()) {
      return null;
    }
    return parsed.uid;
  } catch {
    return null;
  }
}

function parseCookieHeader(rawCookie: string | undefined, name: string): string | null {
  if (!rawCookie) return null;
  for (const part of rawCookie.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    if (key === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return part.slice(eq + 1).trim();
      }
    }
  }
  return null;
}

function setSessionCookie(req: express.Request, res: express.Response, token: string) {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const attrs = isHttps
    ? `golive_session=${encodeURIComponent(token)}; Path=/; HttpOnly; Max-Age=2592000; SameSite=None; Secure; Partitioned`
    : `golive_session=${encodeURIComponent(token)}; Path=/; HttpOnly; Max-Age=2592000; SameSite=Lax`;
  res.setHeader('Set-Cookie', attrs);
}

function clearSessionCookie(req: express.Request, res: express.Response) {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const attrs = isHttps
    ? 'golive_session=; Path=/; HttpOnly; Max-Age=0; SameSite=None; Secure; Partitioned'
    : 'golive_session=; Path=/; HttpOnly; Max-Age=0; SameSite=Lax';
  res.setHeader('Set-Cookie', attrs);
}

function toPublicUser(rec: StoredUserRecord): UserAccount {
  return {
    id: rec.id,
    name: rec.name,
    email: rec.email,
    phone: rec.phone,
    createdAt: rec.createdAt,
    stationsCreatedCount: countUserStations(hostedStations, rec.id),
  };
}

function safeAudioPath(fileName: string): string | null {
  const cleanName = path.basename(fileName).replace(/[^a-zA-Z0-9._-]/g, '');
  if (!cleanName) return null;
  const resolved = path.resolve(AUDIO_DIR, cleanName);
  if (!resolved.startsWith(AUDIO_DIR + path.sep)) return null;
  return resolved;
}

function safeLogoPath(fileName: string): string | null {
  const cleanName = path.basename(fileName).replace(/[^a-zA-Z0-9._-]/g, '');
  if (!cleanName) return null;
  const resolved = path.resolve(LOGOS_DIR, cleanName);
  if (!resolved.startsWith(LOGOS_DIR + path.sep)) return null;
  return resolved;
}

async function ensureAudioFileMaterialized(track: HostedTrack): Promise<string | null> {
  ensureStorageDirs();
  const audioPath = safeAudioPath(track.fileName);
  if (!audioPath) return null;
  if (fs.existsSync(audioPath)) {
    try {
      const stat = fs.statSync(audioPath);
      if (stat.size > 0) return audioPath;
    } catch {
      // Try restoring from DB below
    }
  }
  const dbAudio = await getDbHostedAudioBuffer(track.id);
  if (dbAudio && dbAudio.data.length > 0) {
    try {
      fs.writeFileSync(audioPath, dbAudio.data);
      return audioPath;
    } catch {
      return null;
    }
  }
  return null;
}

function hasHostedTrackOnDisk(track: HostedTrack): boolean {
  const audioPath = safeAudioPath(track.fileName);
  if (!audioPath || !fs.existsSync(audioPath)) return false;
  try {
    return fs.statSync(audioPath).size > 0;
  } catch {
    return false;
  }
}

function resolvePublicOriginFromRequest(req: express.Request): string {
  const protoHeader = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const proto = protoHeader === 'https' || req.secure ? 'https' : 'http';
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`)
    .split(',')[0]
    .trim();
  const reqOrigin = host ? `${proto}://${host}` : `http://localhost:${PORT}`;
  const configured =
    process.env.PUBLIC_APP_URL ||
    process.env.SHARED_APP_URL ||
    process.env.APP_URL ||
    '';
  return resolvePublicShareOrigin(reqOrigin, configured);
}

function applyPublicStreamHeaders(
  res: express.Response,
  stationName: string,
  stationGenre: string,
  contentType = 'audio/mpeg'
) {
  res.setHeader('Content-Type', contentType);
  res.setHeader('Accept-Ranges', 'none');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader(
    'Access-Control-Expose-Headers',
    'Content-Type, icy-name, icy-genre, icy-br, icy-pub, icy-url'
  );
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader('X-Accel-Buffering', 'no');
  res.setHeader('icy-name', sanitizeHeaderValue(stationName));
  res.setHeader('icy-genre', sanitizeHeaderValue(stationGenre || 'Radio'));
  res.setHeader('icy-br', '192');
  res.setHeader('icy-pub', '1');
}

const hostedStations: HostedStation[] = loadHostedStations();
const userRecords: StoredUserRecord[] = loadUsers();
const studioWorkspaces: Record<string, StudioWorkspaceSnapshot> = loadStudioWorkspaces();

let dbStationsHydrated = false;
let dbStationsHydratePromise: Promise<void> | null = null;

async function ensureHostedStationsLoadedFromDb(): Promise<void> {
  if (!isSqlDatabaseConfigured() || dbStationsHydrated) return;
  if (dbStationsHydratePromise) {
    await dbStationsHydratePromise;
    return;
  }
  dbStationsHydratePromise = (async () => {
    try {
      const dbStations = await listDbHostedStations();
      if (dbStations.length > 0) {
        const byId = new Map<string, HostedStation>();
        for (const st of hostedStations) {
          byId.set(st.id, st);
        }
        for (const dbSt of dbStations) {
          const normalized =
            !dbSt.hostingCredentials || !dbSt.hostingCredentials.sourcePassword
              ? { ...dbSt, hostingCredentials: buildStationHostingCredentials(dbSt.slug) }
              : dbSt;
          byId.set(normalized.id, normalized);
        }
        const merged = Array.from(byId.values()).sort(
          (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
        hostedStations.splice(0, hostedStations.length, ...merged);
        saveHostedStations(hostedStations);
      }
      dbStationsHydrated = true;
    } catch (err) {
      console.error('Failed to load hosted stations from PostgreSQL:', err);
    } finally {
      dbStationsHydratePromise = null;
    }
  })();
  await dbStationsHydratePromise;
}

async function persistHostedStation(station: HostedStation): Promise<void> {
  saveHostedStations(hostedStations);
  if (!isSqlDatabaseConfigured()) return;
  try {
    await upsertDbHostedStation(station);
  } catch (err) {
    console.error('Failed to persist station to PostgreSQL:', err);
  }
}

async function removePersistedHostedStation(stationId: string): Promise<void> {
  saveHostedStations(hostedStations);
  if (!isSqlDatabaseConfigured()) return;
  try {
    await deleteDbHostedStation(stationId);
  } catch (err) {
    console.error('Failed to remove station from PostgreSQL:', err);
  }
}

function toStoredRecord(dbUser: DbUserRecord): StoredUserRecord {
  return {
    id: dbUser.id,
    firebaseUid: dbUser.firebaseUid ?? null,
    name: dbUser.name,
    email: dbUser.email,
    phone: dbUser.phone,
    passwordSalt: dbUser.passwordSalt,
    passwordHash: dbUser.passwordHash,
    createdAt: dbUser.createdAt,
  };
}

async function resolveUserFromToken(token: string): Promise<StoredUserRecord | null> {
  if (!token) return null;
  if (isSqlDatabaseConfigured()) {
    try {
      const dbUser = await findDbUserBySessionToken(token);
      if (dbUser) return toStoredRecord(dbUser);
    } catch {
      // Fall through cleanly
    }
  }
  const uid = verifySessionToken(token);
  if (uid) {
    if (isSqlDatabaseConfigured()) {
      try {
        const dbUser = await findDbUserByUid(uid);
        if (dbUser) return toStoredRecord(dbUser);
      } catch {
        // Fall through cleanly
      }
    }
    const localUser = userRecords.find((u) => u.id === uid);
    if (localUser) return localUser;
  }
  return null;
}

async function resolveAuthenticatedUser(req: express.Request): Promise<StoredUserRecord | null> {
  const authHeader = String(req.headers.authorization || '');
  if (authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    const sessionUser = await resolveUserFromToken(bearer);
    if (sessionUser) return sessionUser;
  }

  const cookieToken = parseCookieHeader(req.headers.cookie, 'golive_session');
  if (!cookieToken) return null;

  // Verify CSRF / same-origin expectations on cookie-authenticated mutations
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method.toUpperCase())) {
    const customHdr = req.headers['x-requested-with'];
    const origin = String(req.headers.origin || '');
    const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '');
    const originMatches =
      Boolean(origin && expectedHost) &&
      (() => {
        try {
          return new URL(origin).host === expectedHost;
        } catch {
          return false;
        }
      })();
    if (customHdr !== 'GO-Live-Studio' && !originMatches) {
      return null;
    }
  }

  return await resolveUserFromToken(cookieToken);
}

function canMutateHostedStation(station: HostedStation, user: StoredUserRecord | null): boolean {
  if (!station.ownerUserId) return true;
  return Boolean(user && user.id === station.ownerUserId);
}

function parseRssEpisodesFromXml(xmlText: string) {
  const itemMatches = xmlText.match(/<item[\s\S]*?<\/item>/gi) || [];
  const decodeXml = (val: string) =>
    val
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const extractTag = (block: string, tag: string): string => {
    const match = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
    return match ? decodeXml(match[1]) : '';
  };

  return itemMatches.slice(0, 10).map((item, idx) => {
    const title = extractTag(item, 'title') || `Imported Episode ${idx + 1}`;
    const description =
      extractTag(item, 'description') ||
      extractTag(item, 'itunes:summary') ||
      'Imported via RSS feed.';
    const pubDateRaw = extractTag(item, 'pubDate');
    const parsedDate = pubDateRaw ? new Date(pubDateRaw) : new Date();
    const publishedAt = Number.isNaN(parsedDate.getTime())
      ? new Date().toISOString().slice(0, 10)
      : parsedDate.toISOString().slice(0, 10);

    const enclosureMatch = item.match(/<enclosure[^>]*url=["']([^"']+)["']/i);
    const audioUrl = enclosureMatch ? enclosureMatch[1] : undefined;

    const durRaw = extractTag(item, 'itunes:duration');
    let durationSec = 1800;
    if (/^\d+$/.test(durRaw)) {
      durationSec = Number(durRaw);
    } else if (/^\d+:\d+(:\d+)?$/.test(durRaw)) {
      const parts = durRaw.split(':').map(Number);
      durationSec =
        parts.length === 3
          ? parts[0] * 3600 + parts[1] * 60 + parts[2]
          : parts[0] * 60 + parts[1];
    }

    return {
      title,
      description,
      publishedAt,
      audioUrl,
      durationSec,
    };
  });
}

interface ActiveBroadcastSession {
  sessionId: string;
  stationId: string;
  stationName: string;
  slug: string;
  protocol: string;
  mode: 'external' | 'studio-relay';
  targetDisplay: string;
  connectedAt: string;
  lastActivityAt: number;
  bytesSent: number;
  mimeType: string;
  inputMimeType?: string;
  upstreamSocket?: net.Socket | tls.TLSSocket | null;
  externalHost?: string;
  externalPort?: number;
  externalMount?: string;
  externalUsername?: string;
  externalPassword?: string;
  useTls?: boolean;
  shoutcastVersion?: 'v1' | 'v2';
  codec?: EncoderConfig['codec'];
  bitrateKbps?: number;
  channels?: 1 | 2;
  sampleRate?: 44100 | 48000;
  transcoder?: ChildProcessWithoutNullStreams | null;
  transcoderFailed?: boolean;
  listenerTranscoder?: ChildProcessWithoutNullStreams | null;
  listenerTranscoderFailed?: boolean;
  hlsIngestUrl?: string;
  authHeader?: string;
  chunkedTransfer?: boolean;
  nowPlaying?: {
    title: string;
    artist: string;
    updatedAt: string;
  };
  initHeaderChunk?: Buffer | null;
  chunks: { seq: number; data: Buffer; createdAt: number }[];
  nextSeq: number;
  listeners: Set<express.Response>;
  listenerMp3Chunks: { seq: number; data: Buffer; createdAt: number }[];
  listenerMp3Seq: number;
  mp3Listeners: Set<express.Response>;
  universalIcecastStream?: PassThrough | null;
  universalIcecastReq?: http.ClientRequest | null;
}

const activeSessions = new Map<string, ActiveBroadcastSession>();
const latestSlugSession = new Map<string, string>();

async function assertSafeExternalTarget(host: string): Promise<string | null> {
  if (isPrivateOrMetadataHost(host)) {
    return 'Private or localhost addresses cannot be dialed as external stream targets. Switch to Built-in Studio Relay instead.';
  }
  try {
    const records = await dns.lookup(host, { all: true });
    if (!records || records.length === 0) {
      return `Could not resolve hostname "${host}".`;
    }
    for (const rec of records) {
      if (isPrivateOrMetadataHost(rec.address)) {
        return `Hostname "${host}" resolved to a private/internal IP address, which is blocked.`;
      }
    }
    return null;
  } catch {
    if (host.toLowerCase().includes('linh.zeno.fm')) {
      return `DNS lookup failed for "${host}". Did you mean "link.zeno.fm" (Zeno.fm ingest host)?`;
    }
    return `DNS lookup failed for "${host}". Verify the server host name.`;
  }
}

function sanitizeHeaderValue(val: string): string {
  return String(val || '').replace(/[\r\n]+/g, ' ').trim();
}

function writeUpstreamAudioBytes(session: ActiveBroadcastSession, bytes: Buffer) {
  const sock = session.upstreamSocket;
  if (!sock || sock.destroyed || bytes.length === 0) return;
  try {
    if (session.chunkedTransfer) {
      const hexLen = bytes.length.toString(16);
      sock.write(`${hexLen}\r\n`);
      sock.write(bytes);
      sock.write('\r\n');
    } else {
      sock.write(bytes);
    }
  } catch {
    // Ignore socket write errors cleanly
  }
}

function stopSessionTranscoder(session: ActiveBroadcastSession) {
  if (session.transcoder) {
    try {
      session.transcoder.stdin.end();
    } catch {
      // Ignore stdin end errors
    }
    try {
      session.transcoder.kill('SIGKILL');
    } catch {
      // Ignore kill errors
    }
    session.transcoder = null;
  }
  if (session.listenerTranscoder) {
    try {
      session.listenerTranscoder.stdin.end();
    } catch {
      // Ignore stdin end errors
    }
    try {
      session.listenerTranscoder.kill('SIGKILL');
    } catch {
      // Ignore kill errors
    }
    session.listenerTranscoder = null;
  }
  if (session.universalIcecastStream) {
    try {
      session.universalIcecastStream.end();
    } catch {
      // Ignore stream end errors
    }
    session.universalIcecastStream = null;
  }
  if (session.universalIcecastReq) {
    try {
      session.universalIcecastReq.destroy();
    } catch {
      // Ignore request destroy errors
    }
    session.universalIcecastReq = null;
  }
}

async function startEnvIcecastRelayIfConfigured(session: ActiveBroadcastSession) {
  const rawUrl = (process.env.ICECAST_URL || '').trim();
  if (!rawUrl) return;
  try {
    const parsed = new URL(rawUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      console.error('ICECAST ERROR: Only HTTP and HTTPS are supported');
      return;
    }
    const targetErr = await assertSafeExternalTarget(parsed.hostname);
    if (targetErr) {
      console.error('ICECAST ERROR:', targetErr);
      return;
    }
    const pass = new PassThrough();
    pass.on('error', () => {
      session.universalIcecastStream = null;
    });
    const req = connectIcecast(pass, {
      contentType: 'audio/mpeg',
    });
    req.on('close', () => {
      if (session.universalIcecastReq === req) {
        session.universalIcecastReq = null;
      }
      if (session.universalIcecastStream === pass) {
        session.universalIcecastStream = null;
      }
    });
    req.on('error', () => {
      if (session.universalIcecastReq === req) {
        session.universalIcecastReq = null;
      }
      if (session.universalIcecastStream === pass) {
        session.universalIcecastStream = null;
      }
    });
    session.universalIcecastStream = pass;
    session.universalIcecastReq = req;
  } catch (err) {
    console.error('ICECAST ERROR:', err instanceof Error ? err.message : 'Invalid ICECAST_URL');
  }
}

function getLiveSessionIfFresh(slug: string): ActiveBroadcastSession | undefined {
  const sid = latestSlugSession.get(slug);
  if (!sid) return undefined;
  const session = activeSessions.get(sid);
  if (!session) return undefined;
  // Prune stale ghost sessions older than 90s with no incoming chunks/metadata (e.g. crashed tab)
  if (Date.now() - session.lastActivityAt > 90_000) {
    stopSessionTranscoder(session);
    for (const listener of session.listeners) {
      if (!listener.writableEnded) listener.end();
    }
    for (const listener of session.mp3Listeners) {
      if (!listener.writableEnded) listener.end();
    }
    activeSessions.delete(sid);
    latestSlugSession.delete(slug);
    const hs = hostedStations.find((item) => item.id === session.stationId || item.slug === slug);
    if (hs && hs.isLiveDjActive) {
      hs.isLiveDjActive = false;
      void persistHostedStation(hs);
    }
    return undefined;
  }
  return session;
}

function teardownPreviousSlugSession(slug: string) {
  const prevSid = latestSlugSession.get(slug);
  if (!prevSid) return;
  const prev = activeSessions.get(prevSid);
  if (prev) {
    stopSessionTranscoder(prev);
    if (prev.upstreamSocket && !prev.upstreamSocket.destroyed) {
      prev.upstreamSocket.destroy();
    }
    for (const listener of prev.listeners) {
      if (!listener.writableEnded) listener.end();
    }
    for (const listener of prev.mp3Listeners) {
      if (!listener.writableEnded) listener.end();
    }
    activeSessions.delete(prevSid);
  }
}

function ensureListenerMp3Transcoder(
  session: ActiveBroadcastSession,
  inputMime: string
): ChildProcessWithoutNullStreams | null {
  if (session.listenerTranscoderFailed) return null;
  if (session.listenerTranscoder && !session.listenerTranscoder.killed) {
    return session.listenerTranscoder;
  }

  const lowerMime = (inputMime || 'audio/webm').toLowerCase();
  if (lowerMime.includes('mpeg') || lowerMime.includes('mp3')) {
    return null;
  }

  const inputFormat = lowerMime.includes('mp4') || lowerMime.includes('aac')
    ? 'mp4'
    : lowerMime.includes('ogg')
      ? 'ogg'
      : 'webm';
  const bitrate = Math.min(320, Math.max(64, Number(session.bitrateKbps) || 192));

  try {
    const proc = spawn(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        inputFormat,
        '-i',
        'pipe:0',
        '-vn',
        '-ac',
        '2',
        '-ar',
        '44100',
        '-c:a',
        'libmp3lame',
        '-b:a',
        `${bitrate}k`,
        '-flush_packets',
        '1',
        '-f',
        'mp3',
        'pipe:1',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    );

    proc.stdout.on('data', (mp3Chunk: Buffer) => {
      if (!mp3Chunk || mp3Chunk.length === 0) return;
      const seq = session.listenerMp3Seq++;
      session.listenerMp3Chunks.push({ seq, data: mp3Chunk, createdAt: Date.now() });
      if (session.listenerMp3Chunks.length > 36) {
        session.listenerMp3Chunks.shift();
      }
      for (const listener of session.mp3Listeners) {
        if (!listener.writableEnded) {
          try {
            listener.write(mp3Chunk);
          } catch {
            session.mp3Listeners.delete(listener);
          }
        }
      }
      if (
        session.universalIcecastStream &&
        !session.universalIcecastStream.writableEnded &&
        !session.universalIcecastReq?.destroyed
      ) {
        try {
          session.universalIcecastStream.write(mp3Chunk);
        } catch {
          // Ignore pipe backpressure/end error cleanly
        }
      }
    });

    proc.stdin.on('error', () => {
      // Prevent unhandled EPIPE on stdin
    });
    proc.stderr.on('data', () => {
      // Drain stderr so ffmpeg buffer never blocks
    });
    proc.once('error', () => {
      session.listenerTranscoderFailed = true;
      session.listenerTranscoder = null;
    });
    proc.once('exit', () => {
      if (session.listenerTranscoder === proc) {
        session.listenerTranscoder = null;
      }
    });

    session.listenerTranscoder = proc;
    return proc;
  } catch {
    session.listenerTranscoderFailed = true;
    return null;
  }
}

function streamLiveSessionToListener(
  session: ActiveBroadcastSession,
  stationName: string,
  stationGenre: string,
  req: express.Request,
  res: express.Response
) {
  const inputIsMp3 = (session.inputMimeType || session.mimeType || '')
    .toLowerCase()
    .includes('mpeg');
  const useMp3Pipeline =
    inputIsMp3 || !session.listenerTranscoderFailed;

  applyPublicStreamHeaders(
    res,
    stationName,
    stationGenre,
    useMp3Pipeline ? 'audio/mpeg' : session.mimeType || 'audio/webm'
  );
  if (req.method === 'HEAD') {
    res.status(200).end();
    return;
  }
  res.flushHeaders?.();

  if (useMp3Pipeline && !inputIsMp3) {
    for (const c of session.listenerMp3Chunks.slice(-4)) {
      if (!res.writableEnded) res.write(c.data);
    }
    session.mp3Listeners.add(res);
    req.on('close', () => {
      session.mp3Listeners.delete(res);
    });
    return;
  }

  // Raw passthrough (native MP3 ingest or WebM fallback with preserved init header)
  const tail = session.chunks.slice(-4);
  if (
    session.initHeaderChunk &&
    !tail.some((c) => c.seq === 1) &&
    !inputIsMp3
  ) {
    if (!res.writableEnded) res.write(session.initHeaderChunk);
  }
  for (const c of tail) {
    if (!res.writableEnded) res.write(c.data);
  }
  session.listeners.add(res);
  req.on('close', () => {
    session.listeners.delete(res);
  });
}

function ensureSessionTranscoder(
  session: ActiveBroadcastSession,
  inputMime: string
): ChildProcessWithoutNullStreams | null {
  if (session.transcoderFailed) return null;
  if (session.transcoder && !session.transcoder.killed) {
    return session.transcoder;
  }

  const lowerMime = inputMime.toLowerCase();
  const codec = session.codec || 'MP3';
  const inputFormat = lowerMime.includes('mp4') || lowerMime.includes('aac')
    ? 'mp4'
    : lowerMime.includes('ogg')
      ? 'ogg'
      : 'webm';

  // Skip transcoding only if input bytes already match target container/codec
  if (
    (codec === 'MP3' && lowerMime.includes('mpeg')) ||
    (codec === 'Opus' && inputFormat === 'ogg') ||
    (codec === 'Ogg Vorbis' && inputFormat === 'ogg')
  ) {
    return null;
  }

  const bitrate = Math.min(320, Math.max(32, Number(session.bitrateKbps) || 192));
  const channels = session.channels === 1 ? 1 : 2;
  const sampleRate = session.sampleRate === 48000 ? 48000 : 44100;

  let encoderArgs: string[];
  switch (codec) {
    case 'AAC+':
      encoderArgs = ['-c:a', 'aac', '-b:a', `${bitrate}k`, '-f', 'adts', 'pipe:1'];
      break;
    case 'Ogg Vorbis':
      encoderArgs = ['-c:a', 'libvorbis', '-b:a', `${bitrate}k`, '-f', 'ogg', 'pipe:1'];
      break;
    case 'Opus':
      encoderArgs = ['-c:a', 'libopus', '-b:a', `${bitrate}k`, '-f', 'ogg', 'pipe:1'];
      break;
    case 'MP3':
    default:
      encoderArgs = ['-c:a', 'libmp3lame', '-b:a', `${bitrate}k`, '-f', 'mp3', 'pipe:1'];
      break;
  }

  try {
    const proc = spawn(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        inputFormat,
        '-i',
        'pipe:0',
        '-vn',
        '-ac',
        String(channels),
        '-ar',
        String(sampleRate),
        ...encoderArgs,
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    );

    proc.stdout.on('data', (chunk: Buffer) => {
      writeUpstreamAudioBytes(session, chunk);
    });

    proc.stdin.on('error', () => {
      // Prevent unhandled EPIPE on stdin
    });

    proc.stderr.on('data', () => {
      // Drain stderr so ffmpeg buffer never blocks
    });

    proc.once('error', () => {
      session.transcoderFailed = true;
      session.transcoder = null;
    });

    proc.once('exit', () => {
      if (session.transcoder === proc) {
        session.transcoder = null;
      }
    });

    session.transcoder = proc;
    return proc;
  } catch {
    session.transcoderFailed = true;
    return null;
  }
}

function attachUpstreamSocketGuards(session: ActiveBroadcastSession) {
  const sock = session.upstreamSocket;
  if (!sock) return;
  sock.on('error', () => {
    stopSessionTranscoder(session);
    try {
      sock.destroy();
    } catch {
      // Ignore cleanup errors
    }
    session.upstreamSocket = null;
  });
  sock.on('close', () => {
    stopSessionTranscoder(session);
    session.upstreamSocket = null;
  });
}

async function probeHlsIngestEndpoint(params: {
  host: string;
  port: number;
  mountPoint: string;
  username: string;
  password: string;
  useTls?: boolean;
}): Promise<{
  ok: boolean;
  ingestUrl: string;
  authHeader: string;
  usedTls: boolean;
  message: string;
}> {
  const cleanMount = params.mountPoint.startsWith('/') ? params.mountPoint : `/${params.mountPoint}`;
  const authHeader =
    params.username || params.password
      ? `Basic ${Buffer.from(`${params.username || 'source'}:${params.password}`).toString('base64')}`
      : '';

  const attemptProbe = (useTls: boolean) =>
    new Promise<{
      ok: boolean;
      ingestUrl: string;
      authHeader: string;
      usedTls: boolean;
      tlsMismatch?: boolean;
      message: string;
    }>((resolve) => {
      const scheme = useTls ? 'https' : 'http';
      const defaultPort = useTls ? 443 : 80;
      const portSuffix = params.port === defaultPort ? '' : `:${params.port}`;
      const ingestUrl = `${scheme}://${params.host}${portSuffix}${cleanMount}`;
      const client = useTls ? https : http;
      const req = client.request(
        ingestUrl,
        {
          method: 'OPTIONS',
          timeout: 7000,
          headers: {
            'User-Agent': 'GO-Live-on-radio-HLS-Ingest/1.0',
            ...(authHeader ? { Authorization: authHeader } : {}),
          },
        },
        (res) => {
          res.resume();
          const code = res.statusCode || 0;
          if (code === 401 || code === 403) {
            resolve({
              ok: false,
              ingestUrl,
              authHeader,
              usedTls: useTls,
              message: `HLS Ingest server rejected credentials (${code}). Check your stream username/password and ingest path.`,
            });
            return;
          }
          if (code >= 200 && code < 500) {
            resolve({
              ok: true,
              ingestUrl,
              authHeader,
              usedTls: useTls,
              message: `Connected to HLS Ingest endpoint (${ingestUrl}, HTTP ${code}).`,
            });
            return;
          }
          resolve({
            ok: false,
            ingestUrl,
            authHeader,
            usedTls: useTls,
            message: `HLS Ingest server returned HTTP ${code}.`,
          });
        }
      );
      req.on('timeout', () => {
        req.destroy();
        resolve({
          ok: false,
          ingestUrl,
          authHeader,
          usedTls: useTls,
          tlsMismatch: useTls,
          message: `HLS Ingest timed out reaching ${ingestUrl}. Check host and port.`,
        });
      });
      req.on('error', (err: NodeJS.ErrnoException) => {
        resolve({
          ok: false,
          ingestUrl,
          authHeader,
          usedTls: useTls,
          tlsMismatch: useTls && isTlsProtocolMismatchError(err),
          message: formatTlsErrorHint(err, params.host, params.port, useTls),
        });
      });
      req.end();
    });

  const transports = getTransportOrder(params.port, params.useTls);
  let lastResult = await attemptProbe(transports[0] ?? false);
  if (lastResult.ok) return lastResult;

  if (transports.length > 1 && (lastResult.tlsMismatch || params.useTls === undefined)) {
    const fallback = await attemptProbe(transports[1]);
    if (fallback.ok) return fallback;
    lastResult = fallback;
  }

  return lastResult;
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use((req, res, next) => {
    // Allow microphone and audio playback in top-level tabs, PWA windows, and parent preview iframes
    res.setHeader('Permissions-Policy', 'microphone=*, autoplay=*');

    const reqPath = req.path || '';
    if (
      reqPath.startsWith('/api/') ||
      reqPath.startsWith('/stream/') ||
      reqPath.startsWith('/listen/')
    ) {
      const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : '';
      const hostHeader = typeof req.headers.host === 'string' ? req.headers.host : '';
      if (originHeader && isAllowedCorsOrigin(originHeader, hostHeader)) {
        res.setHeader('Access-Control-Allow-Origin', originHeader);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Vary', 'Origin');
      } else if (reqPath.startsWith('/stream/') || reqPath.startsWith('/api/hosting/')) {
        res.setHeader('Access-Control-Allow-Origin', '*');
      }
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, X-Requested-With, x-api-key, x-file-name, x-track-title, x-track-artist, x-track-duration, x-playlist-id, x-track-id, Range'
      );
      res.setHeader(
        'Access-Control-Expose-Headers',
        'Content-Type, Content-Length, Accept-Ranges, icy-name, icy-genre, icy-br, icy-pub, icy-url'
      );
      if (req.method === 'OPTIONS') {
        return res.status(204).end();
      }
    }

    next();
  });
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'GO Live on radio' });
  });

  // =========================================================================
  // USER AUTHENTICATION (PHONE NUMBER & EMAIL ADDRESS)
  // =========================================================================

  app.get('/api/auth/me', async (req, res) => {
    try {
      await ensureHostedStationsLoadedFromDb();
      const user = await resolveAuthenticatedUser(req);
      if (!user) {
        return res.json({ user: null, stationsCreatedCount: 0 });
      }
      const pub = toPublicUser(user);
      return res.json({ user: pub, stationsCreatedCount: pub.stationsCreatedCount });
    } catch (error) {
      console.error('Failed to resolve auth session:', error);
      return res.status(500).json({ error: 'Unable to verify session right now.' });
    }
  });

  app.post('/api/auth/signup', async (req, res) => {
    try {
      await ensureHostedStationsLoadedFromDb();
      const { name = '', email = '', phone = '', password = '', claimStationIds = [] } =
        req.body ?? {};
      const validated = validateSignUpInput({ name, email, phone, password });
      if (!validated.valid) {
        return res.status(400).json({ error: validated.error || 'Invalid account details.' });
      }

      const existingByEmail = isSqlDatabaseConfigured()
        ? await findDbUserByEmail(validated.email)
        : userRecords.find((u) => u.email === validated.email) || null;
      if (existingByEmail) {
        return res.status(409).json({
          error: 'An account with this email address already exists. Please log in instead.',
        });
      }

      const existingByPhone = isSqlDatabaseConfigured()
        ? await findDbUserByPhone(validated.phone)
        : userRecords.find((u) => phonesMatch(u.phone, validated.phone)) || null;
      if (existingByPhone) {
        return res.status(409).json({
          error: 'An account with this phone number already exists. Please log in instead.',
        });
      }

      const salt = crypto.randomBytes(16).toString('hex');
      const passwordHash = hashPassword(validated.password, salt);
      const uid = `usr-${crypto.randomBytes(6).toString('hex')}`;

      let rec: StoredUserRecord;
      if (isSqlDatabaseConfigured()) {
        const dbRec = await createDbUser({
          uid,
          name: validated.name,
          email: validated.email,
          phone: validated.phone,
          passwordSalt: salt,
          passwordHash,
        });
        rec = toStoredRecord(dbRec);
      } else {
        rec = {
          id: uid,
          name: validated.name,
          email: validated.email,
          phone: validated.phone,
          passwordSalt: salt,
          passwordHash,
          createdAt: new Date().toISOString(),
        };
      }

      if (!userRecords.some((u) => u.id === rec.id)) {
        userRecords.push(rec);
        saveUsers(userRecords);
      }

      if (Array.isArray(claimStationIds) && claimStationIds.length > 0) {
        for (const st of hostedStations) {
          if (!st.ownerUserId && claimStationIds.includes(st.id)) {
            st.ownerUserId = rec.id;
            st.ownerLabel = rec.name;
            await persistHostedStation(st);
          }
        }
      }

      const token = isSqlDatabaseConfigured()
        ? await createDbSession(rec.id, 30)
        : signSessionToken(rec.id);
      setSessionCookie(req, res, token);
      const pub = toPublicUser(rec);
      return res.status(201).json({
        user: pub,
        token,
        stationsCreatedCount: pub.stationsCreatedCount,
      });
    } catch (error) {
      console.error('Signup failed:', error);
      return res.status(500).json({
        error: error instanceof Error ? error.message : 'Could not create account.',
      });
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    try {
      await ensureHostedStationsLoadedFromDb();
      const rawIdentifier = String(
        req.body?.identifier || req.body?.email || req.body?.phone || ''
      );
      const { password = '', claimStationIds = [] } = req.body ?? {};
      const validated = validateLoginInput({ identifier: rawIdentifier, password });
      if (!validated.valid) {
        return res.status(400).json({ error: validated.error || 'Invalid login credentials.' });
      }

      let found: StoredUserRecord | null = null;
      if (isSqlDatabaseConfigured()) {
        const dbFound =
          validated.kind === 'email'
            ? await findDbUserByEmail(validated.normalizedIdentifier)
            : await findDbUserByPhone(validated.normalizedIdentifier);
        if (dbFound) {
          found = toStoredRecord(dbFound);
        }
      }

      if (!found) {
        found =
          userRecords.find((u) =>
            validated.kind === 'email'
              ? u.email === validated.normalizedIdentifier
              : phonesMatch(u.phone, validated.normalizedIdentifier)
          ) || null;
      }

      if (!found) {
        await countAllDbUsers().catch(() => 0);
        return res.status(401).json({
          error:
            'No studio account found for that email or phone number yet. Tap "Sign Up" to create an account, or use "Continue with Google / Gmail".',
        });
      }

      if (!found.passwordSalt || !found.passwordHash) {
        return res.status(401).json({
          error:
            'This account uses Google Sign-In. Tap "Continue with Google / Gmail" above to log in.',
        });
      }

      if (!verifyPassword(validated.password, found.passwordSalt, found.passwordHash)) {
        return res.status(401).json({
          error: 'Incorrect email/phone number or password.',
        });
      }

      if (Array.isArray(claimStationIds) && claimStationIds.length > 0) {
        for (const st of hostedStations) {
          if (!st.ownerUserId && claimStationIds.includes(st.id)) {
            st.ownerUserId = found.id;
            st.ownerLabel = found.name;
            await persistHostedStation(st);
          }
        }
      }

      const token = isSqlDatabaseConfigured()
        ? await createDbSession(found.id, 30)
        : signSessionToken(found.id);
      setSessionCookie(req, res, token);
      const pub = toPublicUser(found);
      return res.json({ user: pub, token, stationsCreatedCount: pub.stationsCreatedCount });
    } catch (error) {
      console.error('Login failed:', error);
      return res.status(500).json({
        error: error instanceof Error ? error.message : 'Unable to log in right now.',
      });
    }
  });

  app.post('/api/auth/firebase', async (req, res) => {
    try {
      await ensureHostedStationsLoadedFromDb();
      const authHeader = String(req.headers.authorization || '');
      const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const rawIdToken = String(req.body?.idToken || bearer || '').trim();
      const claimStationIds = Array.isArray(req.body?.claimStationIds)
        ? req.body.claimStationIds
        : [];

      if (!rawIdToken) {
        return res.status(400).json({ error: 'Firebase ID token is required.' });
      }

      let decoded: Awaited<ReturnType<ReturnType<typeof getFirebaseTokenVerifier>['verifyIdToken']>>;
      try {
        decoded = await getFirebaseTokenVerifier().verifyIdToken(rawIdToken);
      } catch (verifyErr) {
        console.error('Firebase token verification failed:', verifyErr);
        return res.status(401).json({ error: 'Invalid or expired Google Sign-In session.' });
      }

      const firebaseUid = String(decoded.uid || '').trim();
      const email = String(decoded.email || '')
        .trim()
        .toLowerCase();
      const phone = String(decoded.phone_number || '').trim();
      const displayName =
        String(decoded.name || email.split('@')[0] || 'Google Broadcaster')
          .trim()
          .slice(0, 60) || 'Google Broadcaster';

      if (!firebaseUid) {
        return res.status(401).json({ error: 'Google account UID missing from token.' });
      }

      if (email && decoded.email_verified === false) {
        return res.status(403).json({
          error: 'Verify your Google / Gmail email address before signing in.',
        });
      }

      let rec: StoredUserRecord | null = null;
      if (isSqlDatabaseConfigured()) {
        const byFb = await findDbUserByUid(firebaseUid);
        if (byFb) {
          rec = toStoredRecord(byFb);
        } else if (email) {
          const byEmail = await findDbUserByEmail(email);
          if (byEmail) {
            const linked = await linkDbUserFirebaseUid(byEmail.id, firebaseUid, displayName);
            rec = toStoredRecord(linked || { ...byEmail, firebaseUid });
          }
        }
      }

      if (!rec) {
        const localByFb = userRecords.find(
          (u) => u.firebaseUid === firebaseUid || u.id === firebaseUid
        );
        if (localByFb) {
          rec = localByFb;
        } else if (email) {
          const localByEmail = userRecords.find((u) => u.email === email);
          if (localByEmail) {
            localByEmail.firebaseUid = firebaseUid;
            saveUsers(userRecords);
            rec = localByEmail;
          }
        }
      }

      if (!rec) {
        const uid = `usr-${crypto.randomBytes(6).toString('hex')}`;
        const safeEmail = email || `${firebaseUid}@users.firebase.local`;
        if (isSqlDatabaseConfigured()) {
          const dbRec = await createDbUser({
            uid,
            firebaseUid,
            name: displayName,
            email: safeEmail,
            phone,
            passwordSalt: '',
            passwordHash: '',
          });
          rec = toStoredRecord(dbRec);
        } else {
          rec = {
            id: uid,
            firebaseUid,
            name: displayName,
            email: safeEmail,
            phone,
            passwordSalt: '',
            passwordHash: '',
            createdAt: new Date().toISOString(),
          };
        }
      }

      if (!userRecords.some((u) => u.id === rec!.id)) {
        userRecords.push(rec);
        saveUsers(userRecords);
      }

      if (claimStationIds.length > 0) {
        for (const st of hostedStations) {
          if (!st.ownerUserId && claimStationIds.includes(st.id)) {
            st.ownerUserId = rec.id;
            st.ownerLabel = rec.name;
            await persistHostedStation(st);
          }
        }
      }

      const token = isSqlDatabaseConfigured()
        ? await createDbSession(rec.id, 30)
        : signSessionToken(rec.id);
      setSessionCookie(req, res, token);
      const pub = toPublicUser(rec);
      return res.json({
        user: pub,
        token,
        stationsCreatedCount: pub.stationsCreatedCount,
      });
    } catch (error) {
      console.error('Firebase auth failed:', error);
      return res.status(500).json({
        error: error instanceof Error ? error.message : 'Could not complete Google Sign-In.',
      });
    }
  });

  app.post('/api/auth/logout', async (req, res) => {
    try {
      const authHeader = String(req.headers.authorization || '');
      const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const cookieToken = parseCookieHeader(req.headers.cookie, 'golive_session') || '';
      if (bearer && isSqlDatabaseConfigured()) {
        await deleteDbSession(bearer).catch(() => {});
      }
      if (cookieToken && isSqlDatabaseConfigured()) {
        await deleteDbSession(cookieToken).catch(() => {});
      }
    } finally {
      clearSessionCookie(req, res);
    }
    res.json({ ok: true });
  });

  // =========================================================================
  // PERSISTENT APP DATA SAVING BASE (STUDIO WORKSPACES PER CREATOR)
  // =========================================================================

  app.get('/api/studio/state', async (req, res) => {
    try {
      const user = await resolveAuthenticatedUser(req);
      if (!user) {
        return res.status(401).json({ error: 'Sign in required to read saved studio data.' });
      }
      const dbWorkspace = isSqlDatabaseConfigured()
        ? await getDbStudioWorkspace(user.id)
        : null;
      const workspace = dbWorkspace || studioWorkspaces[user.id] || null;
      return res.json({ workspace });
    } catch (error) {
      console.error('Failed to read studio workspace:', error);
      return res.status(500).json({ error: 'Failed to load studio workspace.' });
    }
  });

  app.put('/api/studio/state', async (req, res) => {
    try {
      const user = await resolveAuthenticatedUser(req);
      if (!user) {
        return res.status(401).json({ error: 'Sign in required to save studio data.' });
      }
      const { activeStationId = '', workspaceMode = 'live', stations = [], updatedAt } =
        req.body ?? {};
      const sanitizedStations = sanitizeStudioStationsForVault(stations);
      if (sanitizedStations.length === 0) {
        return res.status(400).json({ error: 'At least one station profile is required.' });
      }
      const snapshot: StudioWorkspaceSnapshot = {
        ownerUid: user.id,
        activeStationId:
          typeof activeStationId === 'string' && activeStationId.trim()
            ? activeStationId.trim().slice(0, 64)
            : sanitizedStations[0].id,
        workspaceMode: workspaceMode === 'station' ? 'station' : 'live',
        stations: sanitizedStations,
        updatedAt:
          typeof updatedAt === 'string' && updatedAt.trim()
            ? updatedAt.trim().slice(0, 64)
            : new Date().toISOString(),
      };
      if (isSqlDatabaseConfigured()) {
        await upsertDbStudioWorkspace(snapshot);
      }
      studioWorkspaces[user.id] = snapshot;
      saveStudioWorkspaces(studioWorkspaces);
      return res.json({ ok: true, workspace: snapshot });
    } catch (error) {
      console.error('Failed to save studio workspace:', error);
      return res.status(500).json({ error: 'Failed to save studio workspace.' });
    }
  });

  app.get('/api/broadcast/icecast-universal/status', (_req, res) => {
    return res.json({
      configured: Boolean(process.env.ICECAST_URL && process.env.ICECAST_URL.trim()),
      hasUsername: Boolean(process.env.ICECAST_USERNAME && process.env.ICECAST_USERNAME.trim()),
      hasPassword: Boolean(process.env.ICECAST_PASSWORD && process.env.ICECAST_PASSWORD.trim()),
    });
  });

  app.post('/api/broadcast/connect', async (req, res) => {
    try {
      await ensureHostedStationsLoadedFromDb();
      const authUser = await resolveAuthenticatedUser(req);
      const {
        stationId = 'station',
        stationName = 'GO Live on radio',
        hostedStationId = '',
        hostedStationSlug = '',
        protocol = 'Icecast',
        mode = 'external',
        shoutcastVersion = 'v2',
        useTls,
        serverAddress = '',
        port = 80,
        mountPoint = '/live',
        username = 'source',
        password = '',
        bitrateKbps = 192,
        codec = 'MP3',
        channels = 2,
        sampleRate = 44100,
      } = req.body ?? {};

      const parsedTarget = parseExternalServerString(String(serverAddress || ''));
      const requestHosts = [
        String(req.headers['x-forwarded-host'] || ''),
        String(req.headers.host || ''),
        String(req.hostname || ''),
      ];
      const selfHostedTarget = isSelfHostMatch(parsedTarget.host, requestHosts);

      const validated = validateBroadcastServerInput({
        protocol,
        mode: selfHostedTarget ? 'studio-relay' : mode,
        useTls: typeof useTls === 'boolean' ? useTls : undefined,
        serverAddress,
        port: Number(port),
        mountPoint,
      });

      if (!validated.valid) {
        return res.status(400).json({
          connected: false,
          status: 'error',
          message: validated.error || 'Invalid broadcast configuration.',
        });
      }

      const { matchedByAccessPoint, matchedHostedStation } = resolveHostedStationForBroadcast(
        hostedStations,
        {
          mountPoint: validated.mountPoint,
          stationId: String(stationId),
          hostedStationId: String(hostedStationId || ''),
          hostedStationSlug: String(hostedStationSlug || ''),
          ownerUserId: authUser?.id || null,
          allowOwnerFallback: mode === 'studio-relay' || selfHostedTarget || protocol === 'Shoutcast',
        }
      );

      // If another creator or external host config dials THIS platform's Icecast/Shoutcast host,
      // authenticate directly against that hosted station's source username & password.
      if (selfHostedTarget && mode === 'external') {
        const authTargetStation = matchedByAccessPoint || matchedHostedStation;
        if (!authTargetStation) {
          return res.status(404).json({
            connected: false,
            status: 'error',
            protocol,
            targetDisplay: `${parsedTarget.host || 'hosting'}${validated.mountPoint}`,
            message: `Hosted access point "${validated.mountPoint}" was not found. Copy the exact Mount Point from Station Hosting first.`,
          });
        }

        if (
          !verifyStationSourceCredentials(
            authTargetStation,
            String(username || ''),
            String(password || '')
          )
        ) {
          return res.status(401).json({
            connected: false,
            status: 'error',
            protocol,
            targetDisplay: `${parsedTarget.host || 'hosting'}${validated.mountPoint}`,
            message: `Authentication failed for "${authTargetStation.name}". Check your Source Username and Stream Password.`,
          });
        }
      }

      const targetSlug = matchedHostedStation?.slug || getMountSlug(validated.mountPoint);
      const sessionId = `bc-${crypto.randomBytes(8).toString('hex')}`;
      teardownPreviousSlugSession(targetSlug);

      const markHostedLiveState = async (live: boolean) => {
        if (matchedHostedStation) {
          matchedHostedStation.isLiveDjActive = live;
          if (live) {
            matchedHostedStation.liveMetadata = {
              title: `${matchedHostedStation.name} — Live Broadcast`,
              artist: `Live Host · ${protocol}`,
              updatedAt: new Date().toISOString(),
            };
          }
          await persistHostedStation(matchedHostedStation);
        }
      };

      const bindSlugSessionAliases = () => {
        latestSlugSession.set(targetSlug, sessionId);
        const mountSlug = getMountSlug(validated.mountPoint);
        if (
          (mode === 'studio-relay' || selfHostedTarget) &&
          mountSlug &&
          mountSlug !== targetSlug &&
          !hostedStations.some((item) => item.slug === mountSlug && item.id !== matchedHostedStation?.id)
        ) {
          latestSlugSession.set(mountSlug, sessionId);
        }
      };

      if (mode === 'studio-relay' || selfHostedTarget) {
        const displayHost =
          selfHostedTarget && parsedTarget.host
            ? `${parsedTarget.host}${validated.mountPoint}`
            : `Built-in Studio Relay (${protocol} · ${validated.mountPoint})`;
        const session: ActiveBroadcastSession = {
          sessionId,
          stationId: matchedHostedStation?.id || String(stationId),
          stationName: matchedHostedStation?.name || String(stationName),
          slug: targetSlug,
          protocol,
          mode: 'studio-relay',
          targetDisplay: displayHost,
          connectedAt: new Date().toISOString(),
          lastActivityAt: Date.now(),
          bytesSent: 0,
          mimeType: 'audio/mpeg',
          bitrateKbps: Number(bitrateKbps) || 192,
          channels: channels === 1 ? 1 : 2,
          sampleRate: sampleRate === 48000 ? 48000 : 44100,
          initHeaderChunk: null,
          chunks: [],
          nextSeq: 1,
          listeners: new Set(),
          listenerMp3Chunks: [],
          listenerMp3Seq: 1,
          mp3Listeners: new Set(),
        };
        activeSessions.set(sessionId, session);
        bindSlugSessionAliases();
        await markHostedLiveState(true);
        void startEnvIcecastRelayIfConfigured(session);

        return res.json({
          connected: true,
          sessionId,
          status: 'connected',
          protocol,
          relayMode: 'studio-relay',
          hostedStationId: matchedHostedStation?.id,
          hostedStationSlug: matchedHostedStation?.slug,
          targetDisplay: session.targetDisplay,
          listenerUrl: `/listen/${targetSlug}`,
          streamUrl: `/api/hosting/stations/${targetSlug}/stream`,
          hlsUrl: `/api/stream/hls/${targetSlug}/playlist.m3u8`,
          message: matchedHostedStation
            ? `Connected to hosted station "${matchedHostedStation.name}" (${protocol} · ${validated.mountPoint}). Live on air!`
            : `Connected to Built-in Studio ${protocol} Relay (${validated.mountPoint}). Ready to broadcast live audio.`,
        });
      }

      const slug = targetSlug;

      const ssrfError = await assertSafeExternalTarget(validated.host);
      if (ssrfError) {
        return res.status(400).json({
          connected: false,
          status: 'error',
          message: ssrfError,
        });
      }

      if (protocol === 'Shoutcast') {
        const sc = await connectShoutcastHandshake({
          host: validated.host,
          port: validated.port,
          password: String(password || ''),
          username: String(username || ''),
          mountPoint: validated.mountPoint,
          stationName: String(stationName),
          bitrateKbps: Number(bitrateKbps) || 192,
          codec: String(codec || 'MP3'),
          shoutcastVersion: shoutcastVersion === 'v1' ? 'v1' : 'v2',
          useTls: typeof useTls === 'boolean' ? useTls : undefined,
        });
        if (!sc.ok) {
          return res.status(502).json({
            connected: false,
            status: 'error',
            protocol,
            targetDisplay: `${validated.host}:${validated.port}`,
            message: sc.message,
          });
        }
        const effectivePort = sc.effectivePort || validated.port;
        const effectiveTls = typeof sc.usedTls === 'boolean' ? sc.usedTls : validated.useTls;
        const session: ActiveBroadcastSession = {
          sessionId,
          stationId: matchedHostedStation?.id || String(stationId),
          stationName: matchedHostedStation?.name || String(stationName),
          slug,
          protocol,
          mode: 'external',
          targetDisplay: `${validated.host}:${effectivePort}`,
          connectedAt: new Date().toISOString(),
          lastActivityAt: Date.now(),
          bytesSent: 0,
          mimeType: mapCodecToContentType(String(codec || 'MP3') as EncoderConfig['codec']),
          upstreamSocket: sc.socket,
          externalHost: validated.host,
          externalPort: effectivePort,
          externalMount: validated.mountPoint,
          externalUsername: String(username || 'admin'),
          externalPassword: String(password || ''),
          useTls: effectiveTls,
          shoutcastVersion: shoutcastVersion === 'v1' ? 'v1' : 'v2',
          codec: (String(codec || 'MP3') as EncoderConfig['codec']),
          bitrateKbps: Number(bitrateKbps) || 192,
          channels: channels === 1 ? 1 : 2,
          sampleRate: sampleRate === 48000 ? 48000 : 44100,
          initHeaderChunk: null,
          chunks: [],
          nextSeq: 1,
          listeners: new Set(),
          listenerMp3Chunks: [],
          listenerMp3Seq: 1,
          mp3Listeners: new Set(),
        };
        attachUpstreamSocketGuards(session);
        activeSessions.set(sessionId, session);
        latestSlugSession.set(slug, sessionId);
        await markHostedLiveState(true);
        void startEnvIcecastRelayIfConfigured(session);
        return res.json({
          connected: true,
          sessionId,
          status: 'connected',
          protocol,
          relayMode: 'external',
          usedTls: effectiveTls,
          effectivePort,
          hostedStationId: matchedHostedStation?.id,
          hostedStationSlug: matchedHostedStation?.slug,
          listenerUrl: matchedHostedStation ? `/listen/${matchedHostedStation.slug}` : undefined,
          targetDisplay: session.targetDisplay,
          message: matchedHostedStation
            ? `${sc.message} Linked to listener page /listen/${matchedHostedStation.slug}.`
            : sc.message,
        });
      }

      if (protocol === 'HLS Ingest') {
        const hls = await probeHlsIngestEndpoint({
          host: validated.host,
          port: validated.port,
          mountPoint: validated.mountPoint,
          username: String(username || ''),
          password: String(password || ''),
          useTls: typeof useTls === 'boolean' ? useTls : undefined,
        });
        if (!hls.ok) {
          return res.status(502).json({
            connected: false,
            status: 'error',
            protocol,
            targetDisplay: hls.ingestUrl,
            message: hls.message,
          });
        }
        const session: ActiveBroadcastSession = {
          sessionId,
          stationId: matchedHostedStation?.id || String(stationId),
          stationName: matchedHostedStation?.name || String(stationName),
          slug,
          protocol,
          mode: 'external',
          targetDisplay: hls.ingestUrl,
          connectedAt: new Date().toISOString(),
          lastActivityAt: Date.now(),
          bytesSent: 0,
          mimeType: 'audio/mpeg',
          bitrateKbps: Number(bitrateKbps) || 192,
          useTls: hls.usedTls,
          hlsIngestUrl: hls.ingestUrl,
          authHeader: hls.authHeader,
          initHeaderChunk: null,
          chunks: [],
          nextSeq: 1,
          listeners: new Set(),
          listenerMp3Chunks: [],
          listenerMp3Seq: 1,
          mp3Listeners: new Set(),
        };
        activeSessions.set(sessionId, session);
        latestSlugSession.set(slug, sessionId);
        await markHostedLiveState(true);
        void startEnvIcecastRelayIfConfigured(session);
        return res.json({
          connected: true,
          sessionId,
          status: 'connected',
          protocol,
          relayMode: 'external',
          usedTls: hls.usedTls,
          hostedStationId: matchedHostedStation?.id,
          hostedStationSlug: matchedHostedStation?.slug,
          listenerUrl: matchedHostedStation ? `/listen/${matchedHostedStation.slug}` : undefined,
          targetDisplay: session.targetDisplay,
          hlsUrl: `/api/stream/hls/${slug}/playlist.m3u8`,
          message: hls.message,
        });
      }

      // Default: Icecast 2.x handshake (SOURCE first, automatic PUT & SOURCE-HTTP fallback)
      const ice = await connectIcecastHandshake({
        host: validated.host,
        port: validated.port,
        mountPoint: validated.mountPoint,
        username: String(username || 'source'),
        password: String(password || ''),
        stationName: String(stationName),
        bitrateKbps: Number(bitrateKbps) || 192,
        codec: String(codec || 'MP3'),
        useTls: typeof useTls === 'boolean' ? useTls : undefined,
      });
      if (!ice.ok) {
        return res.status(502).json({
          connected: false,
          status: 'error',
          protocol,
          targetDisplay: `${validated.host}:${validated.port}${validated.mountPoint}`,
          message: ice.message,
        });
      }

      const effectiveIceTls = typeof ice.usedTls === 'boolean' ? ice.usedTls : validated.useTls;
      const session: ActiveBroadcastSession = {
        sessionId,
        stationId: matchedHostedStation?.id || String(stationId),
        stationName: matchedHostedStation?.name || String(stationName),
        slug,
        protocol,
        mode: 'external',
        targetDisplay: `${validated.host}:${validated.port}${validated.mountPoint}`,
        connectedAt: new Date().toISOString(),
        lastActivityAt: Date.now(),
        bytesSent: 0,
        mimeType: mapCodecToContentType(String(codec || 'MP3') as EncoderConfig['codec']),
        upstreamSocket: ice.socket,
        externalHost: validated.host,
        externalPort: validated.port,
        externalMount: validated.mountPoint,
        externalUsername: String(username || 'source'),
        externalPassword: String(password || ''),
        useTls: effectiveIceTls,
        codec: (String(codec || 'MP3') as EncoderConfig['codec']),
        bitrateKbps: Number(bitrateKbps) || 192,
        channels: channels === 1 ? 1 : 2,
        sampleRate: sampleRate === 48000 ? 48000 : 44100,
        chunkedTransfer: ice.chunkedTransfer,
        initHeaderChunk: null,
        chunks: [],
        nextSeq: 1,
        listeners: new Set(),
        listenerMp3Chunks: [],
        listenerMp3Seq: 1,
        mp3Listeners: new Set(),
      };
      attachUpstreamSocketGuards(session);
      activeSessions.set(sessionId, session);
      latestSlugSession.set(slug, sessionId);
      await markHostedLiveState(true);
      void startEnvIcecastRelayIfConfigured(session);
      return res.json({
        connected: true,
        sessionId,
        status: 'connected',
        protocol,
        relayMode: 'external',
        usedTls: effectiveIceTls,
        methodUsed: ice.methodUsed,
        hostedStationId: matchedHostedStation?.id,
        hostedStationSlug: matchedHostedStation?.slug,
        listenerUrl: matchedHostedStation ? `/listen/${matchedHostedStation.slug}` : undefined,
        targetDisplay: session.targetDisplay,
        message: matchedHostedStation
          ? `${ice.message} Linked to listener page /listen/${matchedHostedStation.slug}.`
          : ice.message,
      });
    } catch (error) {
      return res.status(500).json({
        connected: false,
        status: 'error',
        message: error instanceof Error ? error.message : 'Broadcast connection failed.',
      });
    }
  });

  app.post('/api/broadcast/metadata/:sessionId', async (req, res) => {
    await ensureHostedStationsLoadedFromDb();
    const session = activeSessions.get(req.params.sessionId);
    if (!session) {
      return res.status(404).json({ ok: false, error: 'Broadcast session not found.' });
    }
    session.lastActivityAt = Date.now();
    const cleanTitle = sanitizeHeaderValue(String(req.body?.title || 'Live Studio Mix'));
    const cleanArtist = sanitizeHeaderValue(String(req.body?.artist || session.stationName));
    const formattedSong = formatLiveMetadataSong(cleanTitle, cleanArtist);
    const updatedAt = new Date().toISOString();

    session.nowPlaying = { title: cleanTitle, artist: cleanArtist, updatedAt };

    const hs = hostedStations.find(
      (item) => item.id === session.stationId || item.slug === session.slug
    );
    if (hs) {
      hs.liveMetadata = session.nowPlaying;
      await persistHostedStation(hs);
    }

    // Forward live track metadata to external Icecast / Shoutcast servers when active
    let externalForwarded = false;
    if (session.mode === 'external' && session.externalHost && session.externalPort) {
      try {
        const useTls =
          typeof session.useTls === 'boolean'
            ? session.useTls
            : session.externalPort === 443 || session.externalPort === 8443;
        const scheme = useTls ? 'https' : 'http';
        if (session.protocol === 'Icecast' && session.externalMount) {
          const url = `${scheme}://${session.externalHost}:${session.externalPort}/admin/metadata?mount=${encodeURIComponent(
            session.externalMount
          )}&mode=updinfo&song=${encodeURIComponent(formattedSong)}`;
          const auth = Buffer.from(
            `${session.externalUsername || 'source'}:${session.externalPassword || ''}`
          ).toString('base64');
          const r = await fetch(url, {
            headers: { Authorization: `Basic ${auth}`, 'User-Agent': 'GO-Live-on-radio/1.0' },
            signal: AbortSignal.timeout(3500),
          });
          externalForwarded = r.ok;
        } else if (session.protocol === 'Shoutcast') {
          const url = `${scheme}://${session.externalHost}:${session.externalPort}/admin.cgi?pass=${encodeURIComponent(
            session.externalPassword || ''
          )}&mode=updinfo&song=${encodeURIComponent(formattedSong)}`;
          const r = await fetch(url, {
            headers: { 'User-Agent': 'Mozilla/5.0 GO-Live-on-radio/1.0' },
            signal: AbortSignal.timeout(3500),
          });
          externalForwarded = r.ok;
        }
      } catch {
        externalForwarded = false;
      }
    }

    return res.json({
      ok: true,
      song: formattedSong,
      updatedAt,
      externalForwarded,
    });
  });

  app.post(
    '/api/broadcast/chunk/:sessionId',
    express.raw({ type: '*/*', limit: '2mb' }),
    (req, res) => {
      const session = activeSessions.get(req.params.sessionId);
      if (!session) {
        return res.status(404).json({ ok: false, error: 'Broadcast session not found.' });
      }
      session.lastActivityAt = Date.now();
      const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (data.length === 0) {
        return res.json({ ok: true, bytesSent: session.bytesSent });
      }

      const mimeHeader = String(req.headers['content-type'] || '');
      const cleanMime = mimeHeader ? mimeHeader.split(';')[0].trim() : '';
      if (cleanMime) {
        session.inputMimeType = cleanMime;
        if (session.listenerTranscoderFailed) {
          session.mimeType = cleanMime;
        }
      }

      session.bytesSent += data.length;
      const seq = session.nextSeq++;
      if (!session.initHeaderChunk) {
        session.initHeaderChunk = data;
      }
      session.chunks.push({ seq, data, createdAt: Date.now() });
      if (session.chunks.length > 36) {
        session.chunks.shift();
      }

      // Mirror audio live to raw/fallback listeners
      for (const listener of session.listeners) {
        if (!listener.writableEnded) {
          try {
            listener.write(data);
          } catch {
            session.listeners.delete(listener);
          }
        }
      }

      // Feed continuous MP3 transcoder for browser/VLC/Shoutcast listener links
      const inputMime = session.inputMimeType || cleanMime || 'audio/webm';
      if (inputMime.toLowerCase().includes('mpeg')) {
        session.listenerMp3Chunks.push({ seq, data, createdAt: Date.now() });
        if (session.listenerMp3Chunks.length > 36) {
          session.listenerMp3Chunks.shift();
        }
        for (const listener of session.mp3Listeners) {
          if (!listener.writableEnded) {
            try {
              listener.write(data);
            } catch {
              session.mp3Listeners.delete(listener);
            }
          }
        }
        if (
          session.universalIcecastStream &&
          !session.universalIcecastStream.writableEnded &&
          !session.universalIcecastReq?.destroyed
        ) {
          try {
            session.universalIcecastStream.write(data);
          } catch {
            // Ignore pipe error cleanly
          }
        }
      } else {
        const listenerProc = ensureListenerMp3Transcoder(session, inputMime);
        if (listenerProc && listenerProc.stdin.writable) {
          try {
            listenerProc.stdin.write(data);
          } catch {
            // Ignore transient stdin write error
          }
        }
      }

      // Forward live audio bytes (transcoded to MP3/Ogg/Opus/AAC+ for external hosts)
      if (session.upstreamSocket && !session.upstreamSocket.destroyed) {
        const transcoder = ensureSessionTranscoder(session, inputMime);
        if (transcoder && transcoder.stdin.writable) {
          try {
            transcoder.stdin.write(data);
          } catch {
            writeUpstreamAudioBytes(session, data);
          }
        } else {
          writeUpstreamAudioBytes(session, data);
        }
      }

      return res.json({ ok: true, bytesSent: session.bytesSent, seq });
    }
  );

  app.post('/api/broadcast/disconnect', async (req, res) => {
    await ensureHostedStationsLoadedFromDb();
    let parsedBody: { sessionId?: string } = {};
    if (typeof req.body === 'string') {
      try {
        parsedBody = JSON.parse(req.body) as { sessionId?: string };
      } catch {
        parsedBody = {};
      }
    } else if (req.body && typeof req.body === 'object') {
      parsedBody = req.body as { sessionId?: string };
    }
    const { sessionId } = parsedBody;
    const session = sessionId ? activeSessions.get(String(sessionId)) : undefined;
    if (session) {
      stopSessionTranscoder(session);
      if (session.upstreamSocket && !session.upstreamSocket.destroyed) {
        if (session.chunkedTransfer) {
          try {
            session.upstreamSocket.write('0\r\n\r\n');
          } catch {
            // Ignore flush errors
          }
        }
        session.upstreamSocket.destroy();
      }
      for (const listener of session.listeners) {
        if (!listener.writableEnded) listener.end();
      }
      for (const listener of session.mp3Listeners) {
        if (!listener.writableEnded) listener.end();
      }
      const hs = hostedStations.find(
        (item) => item.id === session.stationId || item.slug === session.slug
      );
      if (hs) {
        hs.isLiveDjActive = false;
        await persistHostedStation(hs);
      }
      if (latestSlugSession.get(session.slug) === session.sessionId) {
        latestSlugSession.delete(session.slug);
      }
      activeSessions.delete(session.sessionId);
    }
    res.json({ ok: true, status: 'disconnected' });
  });

  // =========================================================================
  // EXTERNAL FFMPEG ICECAST RELAY MANAGEMENT API (PROTECTED BY RADIO_API_KEY)
  // =========================================================================

  const broadcasts = new Map<
    string,
    {
      process: ChildProcess;
      status: 'connecting' | 'running' | 'failed' | 'stopped';
      error: string | null;
    }
  >();

  function allowExternalRelayCors(
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-api-key');
    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    next();
  }

  function requireRadioApiKey(
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) {
    if (!verifyRadioApiKey(req.headers['x-api-key'], process.env.RADIO_API_KEY)) {
      return res.status(401).json({
        success: false,
        error: 'Unauthorized',
      });
    }
    next();
  }

  app.options('/api/broadcast/start', allowExternalRelayCors);
  app.options('/api/broadcast/:id', allowExternalRelayCors);
  app.options('/api/broadcast/:id/stop', allowExternalRelayCors);

  app.post('/api/broadcast/start', allowExternalRelayCors, requireRadioApiKey, async (req, res) => {
    const validated = validateExternalBroadcastStartInput(req.body);
    if (!validated.valid) {
      return res.status(400).json({
        success: false,
        error: validated.error,
      });
    }

    const { sourceUrl, host, password } = validated.data;
    const sourceHostErr = await assertSafeExternalTarget(new URL(sourceUrl).hostname);
    if (sourceHostErr) {
      return res.status(400).json({
        success: false,
        error: sourceHostErr,
      });
    }

    const targetHostErr = await assertSafeExternalTarget(host);
    if (targetHostErr) {
      return res.status(400).json({
        success: false,
        error: targetHostErr,
      });
    }

    const id = `radio-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const args = buildFfmpegIcecastRelayArgs(validated.data);

    const ffmpeg = spawn(process.env.FFMPEG_PATH || 'ffmpeg', args, {
      stdio: ['ignore', 'ignore', 'pipe'],
    });

    let errorOutput = '';
    ffmpeg.stderr?.on('data', (data: Buffer) => {
      errorOutput += redactRelayError(data.toString('utf8'), password);
      errorOutput = errorOutput.slice(-3000);
    });

    broadcasts.set(id, {
      process: ffmpeg,
      status: 'connecting',
      error: null,
    });

    ffmpeg.on('spawn', () => {
      const item = broadcasts.get(id);
      if (item) item.status = 'running';
    });

    ffmpeg.on('error', (error) => {
      const item = broadcasts.get(id);
      if (item) {
        item.status = 'failed';
        item.error = redactRelayError(error.message, password);
      }
    });

    ffmpeg.on('exit', (code) => {
      const item = broadcasts.get(id);
      if (item) {
        item.status = code === 0 ? 'stopped' : 'failed';
        item.error = code === 0 ? null : redactRelayError(errorOutput, password);
      }
    });

    return res.json({
      success: true,
      id,
      status: 'connecting',
      message: 'Broadcast relay started',
    });
  });

  app.get('/api/broadcast/:id', allowExternalRelayCors, requireRadioApiKey, (req, res, next) => {
    const reserved = new Set(['connect', 'disconnect', 'metadata', 'chunk', 'icecast-universal']);
    if (reserved.has(req.params.id)) {
      return next();
    }
    const item = broadcasts.get(req.params.id);
    if (!item) {
      return res.status(404).json({
        success: false,
        error: 'Broadcast not found',
      });
    }
    return res.json({
      success: true,
      status: item.status,
      error: item.error,
    });
  });

  app.post('/api/broadcast/:id/stop', allowExternalRelayCors, requireRadioApiKey, (req, res) => {
    const item = broadcasts.get(req.params.id);
    if (!item) {
      return res.status(404).json({
        success: false,
        error: 'Broadcast not found',
      });
    }
    try {
      item.process.kill('SIGTERM');
    } catch {
      // Ignore already exited process errors
    }
    return res.json({
      success: true,
      message: 'Broadcast stop requested',
    });
  });

  // =========================================================================
  // VIDEO LIVE STREAM & MULTI-PLATFORM RTMP/RTMPS SIMULCAST RELAY API
  // =========================================================================

  interface ActiveVideoTarget {
    platform: VideoPlatformId;
    label: string;
    rtmpUrl: string;
    maskedTarget: string;
    status: 'connecting' | 'live' | 'error';
    error?: string;
  }

  interface ActiveVideoSession {
    sessionId: string;
    stationId: string;
    stationName: string;
    ownerUserId?: string;
    quality: VideoQualityPreset;
    pictureSource: VideoPictureSource;
    effectiveResolution: string;
    bitrateKbps: number;
    audioBitrateKbps: number;
    startedAt: string;
    lastActivityAt: number;
    bytesSent: number;
    chunkCount: number;
    targets: ActiveVideoTarget[];
    ffmpegProc?: ChildProcessWithoutNullStreams;
    ffmpegExited: boolean;
    lastError?: string;
    inputMimeType?: string;
  }

  const activeVideoSessions = new Map<string, ActiveVideoSession>();

  function stopVideoSessionFfmpeg(session: ActiveVideoSession) {
    if (session.ffmpegProc) {
      try {
        session.ffmpegProc.stdin.end();
      } catch {
        // Ignore stdin close failure
      }
      try {
        session.ffmpegProc.kill('SIGTERM');
      } catch {
        // Ignore kill error
      }
      session.ffmpegProc = undefined;
    }
  }

  function ensureVideoRtmpPusher(
    session: ActiveVideoSession,
    inputMime: string
  ): ChildProcessWithoutNullStreams | null {
    if (session.ffmpegProc) return session.ffmpegProc;
    if (session.ffmpegExited) return null;

    const lower = (inputMime || '').toLowerCase();
    const inputFormat = lower.includes('mp4') ? 'mp4' : 'webm';
    const vBitrate = `${session.bitrateKbps}k`;
    const maxRate = `${Math.round(session.bitrateKbps * 1.15)}k`;
    const bufSize = `${session.bitrateKbps * 2}k`;
    const aBitrate = `${session.audioBitrateKbps}k`;

    const args: string[] = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-fflags',
      '+genpts+discardcorrupt',
      '-f',
      inputFormat,
      '-i',
      'pipe:0',
      '-map',
      '0:v:0?',
      '-map',
      '0:a:0?',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-tune',
      'zerolatency',
      '-pix_fmt',
      'yuv420p',
      '-g',
      '60',
      '-keyint_min',
      '60',
      '-b:v',
      vBitrate,
      '-maxrate',
      maxRate,
      '-bufsize',
      bufSize,
      '-c:a',
      'aac',
      '-b:a',
      aBitrate,
      '-ar',
      '44100',
      '-ac',
      '2',
    ];

    if (session.targets.length === 1) {
      args.push('-f', 'flv', '-flvflags', 'no_duration_filesize', session.targets[0].rtmpUrl);
    } else {
      const teeTargets = session.targets
        .map((t) => `[f=flv:onfail=ignore]${t.rtmpUrl}`)
        .join('|');
      args.push('-f', 'tee', teeTargets);
    }

    try {
      const proc = spawn('ffmpeg', args, { stdio: ['pipe', 'pipe', 'pipe'] });
      let stderrTail = '';
      proc.stderr.on('data', (chunk: Buffer) => {
        const clean = sanitizeTextForRtmpLog(chunk.toString('utf8'));
        stderrTail = `${stderrTail}\n${clean}`.slice(-1000).trim();
        session.lastError = stderrTail.split('\n').filter(Boolean).pop() || session.lastError;
      });
      proc.on('error', (err) => {
        session.ffmpegExited = true;
        session.ffmpegProc = undefined;
        session.lastError = sanitizeTextForRtmpLog(err.message);
        for (const target of session.targets) {
          target.status = 'error';
          target.error = session.lastError || 'Video encoder unavailable on server.';
        }
      });
      proc.on('close', (code) => {
        session.ffmpegProc = undefined;
        if (!session.ffmpegExited && code && code !== 0) {
          session.ffmpegExited = true;
          const cleanErr =
            session.lastError ||
            'Destination RTMP ingest rejected connection or disconnected. Verify your stream key and ingest URL.';
          session.lastError = cleanErr;
          for (const target of session.targets) {
            target.status = 'error';
            target.error = cleanErr;
          }
        }
      });
      session.ffmpegProc = proc;
      return proc;
    } catch (err) {
      session.ffmpegExited = true;
      session.lastError =
        err instanceof Error ? sanitizeTextForRtmpLog(err.message) : 'Failed to start RTMP encoder.';
      return null;
    }
  }

  function toPublicVideoStatus(session: ActiveVideoSession) {
    const anyLive = session.targets.some((t) => t.status === 'live');
    const allError = session.targets.every((t) => t.status === 'error') || session.ffmpegExited;
    const status = allError ? 'error' : anyLive ? 'live' : 'connecting';
    return {
      sessionId: session.sessionId,
      status,
      pictureSource: session.pictureSource,
      quality: session.quality,
      effectiveResolution: session.effectiveResolution,
      bitrateKbps: session.bitrateKbps,
      bytesSent: session.bytesSent,
      startedAt: session.startedAt,
      message: allError
        ? session.lastError || 'RTMP stream could not connect to the selected platform.'
        : status === 'live'
          ? `Streaming live to ${session.targets.map((t) => t.label).join(' & ')}`
          : `Connecting video stream to ${session.targets.map((t) => t.label).join(' & ')}...`,
      destinations: session.targets.map((t) => ({
        platform: t.platform,
        label: t.label,
        maskedTarget: t.maskedTarget,
        status: t.status,
        error: t.error,
      })),
    };
  }

  // Sweep abandoned video sessions every 20s
  setInterval(() => {
    const now = Date.now();
    for (const [sid, session] of activeVideoSessions.entries()) {
      if (now - session.lastActivityAt > 65_000) {
        stopVideoSessionFfmpeg(session);
        activeVideoSessions.delete(sid);
      }
    }
  }, 20_000).unref();

  app.post('/api/video-stream/connect', async (req, res) => {
    try {
      const authUser = await resolveAuthenticatedUser(req);
      const {
        stationId = 'studio-primary',
        stationName = 'GO Live on radio',
        quality = 'auto',
        pictureSource = 'banner',
        destinations = [],
      } = req.body || {};

      const rawDestinations = Array.isArray(destinations) ? destinations.slice(0, 6) : [];
      if (rawDestinations.length === 0) {
        return res.status(400).json({
          connected: false,
          status: 'error',
          message: 'Select at least one platform and enter its stream key.',
        });
      }

      const validatedTargets: ActiveVideoTarget[] = [];
      for (const item of rawDestinations) {
        if (!item || typeof item !== 'object') continue;
        const check = validateAndBuildRtmpTarget({
          platform: item.platform,
          serverUrl: item.serverUrl,
          streamKey: item.streamKey,
        });
        if (!check.valid || !check.rtmpUrl || !check.maskedTarget) {
          return res.status(400).json({
            connected: false,
            status: 'error',
            message: check.error || 'Invalid streaming destination.',
          });
        }

        try {
          const parsedUrl = new URL(check.rtmpUrl);
          if (isPrivateOrMetadataHost(parsedUrl.hostname)) {
            return res.status(400).json({
              connected: false,
              status: 'error',
              message: `${check.label} ingest host is not permitted.`,
            });
          }
          const dnsRes = await dns.lookup(parsedUrl.hostname, { all: true }).catch(() => []);
          for (const entry of dnsRes) {
            if (isPrivateOrMetadataHost(entry.address)) {
              return res.status(400).json({
                connected: false,
                status: 'error',
                message: `${check.label} ingest domain resolved to a restricted network address.`,
              });
            }
          }
        } catch {
          return res.status(400).json({
            connected: false,
            status: 'error',
            message: `Invalid ingest URL for ${check.label}.`,
          });
        }

        validatedTargets.push({
          platform: check.platform,
          label: check.label,
          rtmpUrl: check.rtmpUrl,
          maskedTarget: check.maskedTarget,
          status: 'connecting',
        });
      }

      if (validatedTargets.length === 0) {
        return res.status(400).json({
          connected: false,
          status: 'error',
          message: 'Select at least one streaming platform with a valid stream key.',
        });
      }

      const qualityKey: VideoQualityPreset =
        typeof quality === 'string' && quality in VIDEO_QUALITY_PROFILES
          ? (quality as VideoQualityPreset)
          : 'auto';
      const profile = VIDEO_QUALITY_PROFILES[qualityKey];
      const picMode: VideoPictureSource = pictureSource === 'camera' ? 'camera' : 'banner';
      const sessionId = `vs-${crypto.randomBytes(12).toString('hex')}`;

      const session: ActiveVideoSession = {
        sessionId,
        stationId: String(stationId),
        stationName: String(stationName).slice(0, 60),
        ownerUserId: authUser?.id,
        quality: qualityKey,
        pictureSource: picMode,
        effectiveResolution: `${profile.width}×${profile.height}`,
        bitrateKbps: profile.videoBitrateKbps,
        audioBitrateKbps: profile.audioBitrateKbps,
        startedAt: new Date().toISOString(),
        lastActivityAt: Date.now(),
        bytesSent: 0,
        chunkCount: 0,
        targets: validatedTargets,
        ffmpegExited: false,
      };
      activeVideoSessions.set(sessionId, session);

      return res.json({
        connected: true,
        ...toPublicVideoStatus(session),
      });
    } catch (err) {
      return res.status(500).json({
        connected: false,
        status: 'error',
        message: err instanceof Error ? err.message : 'Unable to start video stream session.',
      });
    }
  });

  app.post(
    '/api/video-stream/chunk/:sessionId',
    express.raw({ type: '*/*', limit: '6mb' }),
    (req, res) => {
      const session = activeVideoSessions.get(req.params.sessionId);
      if (!session) {
        return res.status(404).json({ ok: false, status: 'error', error: 'Video stream session ended.' });
      }
      session.lastActivityAt = Date.now();
      const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (data.length === 0) {
        return res.json({ ok: true, ...toPublicVideoStatus(session) });
      }

      const contentType = String(req.headers['content-type'] || 'video/webm');
      if (!session.inputMimeType) {
        session.inputMimeType = contentType;
      }

      session.bytesSent += data.length;
      session.chunkCount += 1;

      const proc = ensureVideoRtmpPusher(session, session.inputMimeType);
      if (!proc || session.ffmpegExited) {
        return res.status(502).json({
          ok: false,
          ...toPublicVideoStatus(session),
        });
      }

      if (proc.stdin.writable) {
        try {
          proc.stdin.write(data);
        } catch {
          // Wait for close handler to update error status
        }
      }

      // After first 2 chunks flow cleanly without FFmpeg aborting, mark targets live
      if (session.chunkCount >= 2 && !session.ffmpegExited) {
        for (const t of session.targets) {
          if (t.status === 'connecting') {
            t.status = 'live';
          }
        }
      }

      return res.json({ ok: true, ...toPublicVideoStatus(session) });
    }
  );

  app.get('/api/video-stream/status/:sessionId', (req, res) => {
    const session = activeVideoSessions.get(req.params.sessionId);
    if (!session) {
      return res.status(404).json({ status: 'idle', error: 'Video stream session not found.' });
    }
    return res.json(toPublicVideoStatus(session));
  });

  app.post('/api/video-stream/disconnect', (req, res) => {
    let parsedBody: { sessionId?: string } = {};
    if (typeof req.body === 'string') {
      try {
        parsedBody = JSON.parse(req.body) as { sessionId?: string };
      } catch {
        parsedBody = {};
      }
    } else if (req.body && typeof req.body === 'object') {
      parsedBody = req.body as { sessionId?: string };
    }
    const sid = parsedBody.sessionId ? String(parsedBody.sessionId) : '';
    const session = sid ? activeVideoSessions.get(sid) : undefined;
    if (session) {
      session.ffmpegExited = true;
      stopVideoSessionFfmpeg(session);
      activeVideoSessions.delete(sid);
    }
    res.json({ ok: true, status: 'idle' });
  });

  // =========================================================================
  // RADIO HOSTING & 24/7 OFFLINE AUTODJ API
  // =========================================================================

  // Public non-secret station directory so listeners & other creators can see hosted stations & open live links
  app.get('/api/hosting/directory', async (_req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    await ensureHostedStationsLoadedFromDb();
    const nowMs = Date.now();
    const stations = hostedStations.map((st) => {
      const liveSession = getLiveSessionIfFresh(st.slug);
      const hasLive = Boolean(liveSession);
      return {
        id: st.id,
        slug: st.slug,
        name: st.name,
        tagline: st.tagline,
        genre: st.genre,
        ...(st.logoUrl ? { logoUrl: st.logoUrl } : {}),
        ownerLabel: st.ownerLabel || 'Independent Creator',
        autoDjEnabled: st.autoDjEnabled,
        isLiveDjActive: hasLive,
        trackCount: st.tracks.length,
        icecastMount: st.hostingCredentials?.icecastMount || `/live/${st.slug}`,
        shoutcastSid: st.hostingCredentials?.shoutcastSid || '1',
        sourceUsername: st.hostingCredentials?.sourceUsername || 'source',
        listenPath: `/listen/${st.slug}`,
        streamPath: `/api/hosting/stations/${st.slug}/stream.mp3`,
        m3uPath: `/api/hosting/stations/${st.slug}/listen.m3u`,
        plsPath: `/api/hosting/stations/${st.slug}/listen.pls`,
        nowPlaying: computeServerAutoDjPosition(st, nowMs, hasLive),
      };
    });
    res.json({ stations });
  });

  app.get('/api/hosting/public-origin', (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.json({ publicOrigin: resolvePublicOriginFromRequest(req) });
  });

  app.get('/api/hosting/stations', async (req, res) => {
    await ensureHostedStationsLoadedFromDb();
    const authUser = await resolveAuthenticatedUser(req);
    const nowMs = Date.now();
    const visibleStations = hostedStations.filter(
      (st) => !st.ownerUserId || (authUser && st.ownerUserId === authUser.id)
    );
    const dbTrackIds = authUser ? await listDbHostedAudioTrackIds() : new Set<string>();
    const missingAudioTrackIds: string[] = [];
    const items = visibleStations.map((st) => {
      const hasLive = Boolean(getLiveSessionIfFresh(st.slug));
      if (authUser && st.ownerUserId === authUser.id) {
        for (const tr of st.tracks) {
          if (!hasHostedTrackOnDisk(tr) && !dbTrackIds.has(tr.id)) {
            missingAudioTrackIds.push(tr.id);
          }
        }
      }
      return {
        station: st,
        nowPlaying: computeServerAutoDjPosition(st, nowMs, hasLive),
        analytics: computeHostedAnalyticsSnapshot(st, nowMs),
      };
    });
    res.json({
      stations: items,
      stationsCreatedCount: countUserStations(hostedStations, authUser?.id),
      user: authUser ? toPublicUser(authUser) : null,
      missingAudioTrackIds,
    });
  });

  app.post('/api/hosting/stations/hydrate', async (req, res) => {
    await ensureHostedStationsLoadedFromDb();
    const authUser = await resolveAuthenticatedUser(req);
    if (!authUser) {
      return res.status(401).json({ error: 'Authentication required to hydrate stations.' });
    }
    const incomingList = Array.isArray(req.body?.stations) ? req.body.stations.slice(0, 100) : [];
    const dirtyStations = new Set<HostedStation>();
    const missingAudioTrackIds: string[] = [];

    for (const raw of incomingList) {
      if (!raw || typeof raw !== 'object') continue;
      const cleanId = sanitizeSafeId(String(raw.id || ''));
      const cleanSlug = sanitizeSafeId(String(raw.slug || slugifyStationName(String(raw.name || ''))));
      const cleanName = String(raw.name || '').trim().slice(0, 60);
      if (!cleanId || !cleanSlug || cleanName.length < 2) continue;

      const existing = hostedStations.find((s) => s.id === cleanId || s.slug === cleanSlug);
      if (existing && existing.ownerUserId && existing.ownerUserId !== authUser.id) {
        continue;
      }

      const creds =
        raw.hostingCredentials && typeof raw.hostingCredentials === 'object'
          ? {
              ...buildStationHostingCredentials(cleanSlug),
              ...raw.hostingCredentials,
            }
          : buildStationHostingCredentials(cleanSlug);

      const safePlaylists: HostedPlaylist[] =
        Array.isArray(raw.playlists) && raw.playlists.length > 0
          ? raw.playlists.slice(0, 25)
          : [
              {
                id: `pl-${crypto.randomBytes(4).toString('hex')}`,
                name: 'default',
                isDefault: true,
                weight: 3,
                shuffle: true,
                enabled: true,
              },
            ];

      const safeTracks: HostedTrack[] = Array.isArray(raw.tracks) ? raw.tracks : [];
      const safeQueueIds: string[] = Array.isArray(raw.queueIds)
        ? raw.queueIds.map((qid: unknown) => String(qid))
        : [];
      const rawLogoUrl =
        typeof raw.logoUrl === 'string' && raw.logoUrl.startsWith('/api/hosting/')
          ? raw.logoUrl.slice(0, 300)
          : undefined;

      if (!existing) {
        const restored: HostedStation = {
          id: cleanId,
          slug: cleanSlug,
          name: cleanName,
          tagline: String(raw.tagline || '').trim().slice(0, 120),
          genre: String(raw.genre || '').trim().slice(0, 40),
          ...(rawLogoUrl ? { logoUrl: rawLogoUrl } : {}),
          createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
          ownerUserId: authUser.id,
          ownerLabel: String(raw.ownerLabel || authUser.name || 'Creator').slice(0, 60),
          hostingCredentials: creds,
          autoDjEnabled: raw.autoDjEnabled !== false,
          shuffleAudio: Boolean(raw.shuffleAudio),
          autoJinglesAfterThreeSongs: Boolean(raw.autoJinglesAfterThreeSongs),
          autoDjEpochMs: Number(raw.autoDjEpochMs) || Date.now(),
          isLiveDjActive: Boolean(raw.isLiveDjActive),
          ...(raw.liveMetadata ? { liveMetadata: raw.liveMetadata } : {}),
          playlists: safePlaylists,
          tracks: safeTracks,
          queueIds: safeQueueIds,
          sessions: Array.isArray(raw.sessions) ? raw.sessions.slice(0, 50) : [],
        };
        hostedStations.push(restored);
        dirtyStations.add(restored);
      } else if (!existing.ownerUserId) {
        existing.ownerUserId = authUser.id;
        existing.ownerLabel = String(raw.ownerLabel || authUser.name || 'Creator').slice(0, 60);
        dirtyStations.add(existing);
      }

      const targetStation = hostedStations.find((s) => s.id === cleanId || s.slug === cleanSlug);
      if (targetStation) {
        for (const tr of targetStation.tracks) {
          const materialized = await ensureAudioFileMaterialized(tr);
          if (!materialized) {
            missingAudioTrackIds.push(tr.id);
          }
        }
      }
    }

    if (dirtyStations.size > 0) {
      hostedStations.sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
      saveHostedStations(hostedStations);
      for (const dirty of dirtyStations) {
        await persistHostedStation(dirty);
      }
    }

    const nowMs = Date.now();
    const visibleStations = hostedStations.filter(
      (st) => !st.ownerUserId || st.ownerUserId === authUser.id
    );
    return res.json({
      stations: visibleStations.map((st) => {
        const liveId = latestSlugSession.get(st.slug);
        const hasLive = Boolean(liveId && activeSessions.has(liveId));
        return {
          station: st,
          nowPlaying: computeServerAutoDjPosition(st, nowMs, hasLive),
          analytics: computeHostedAnalyticsSnapshot(st, nowMs),
        };
      }),
      stationsCreatedCount: countUserStations(hostedStations, authUser.id),
      missingAudioTrackIds,
    });
  });

  app.post('/api/hosting/public-hydrate', async (req, res) => {
    await ensureHostedStationsLoadedFromDb();
    const raw = req.body?.station;
    if (!raw || typeof raw !== 'object') {
      return res.status(400).json({ error: 'Invalid station payload.' });
    }
    const cleanId = sanitizeSafeId(String(raw.id || raw.stationId || ''));
    const cleanSlug = sanitizeSafeId(String(raw.slug || ''));
    const cleanName = String(raw.name || '').trim().slice(0, 60);
    if (!cleanId || !cleanSlug || cleanName.length < 2) {
      return res.status(400).json({ error: 'Invalid public station details.' });
    }

    const existing = hostedStations.find((s) => s.id === cleanId || s.slug === cleanSlug);
    if (!existing) {
      const creds = buildStationHostingCredentials(cleanSlug);
      if (typeof raw.hostingCredentials?.sourceUsername === 'string') {
        creds.sourceUsername = raw.hostingCredentials.sourceUsername.slice(0, 40);
      }
      const rawLogoUrl =
        typeof raw.logoUrl === 'string' && raw.logoUrl.startsWith('/api/hosting/')
          ? raw.logoUrl.slice(0, 300)
          : undefined;
      const restored: HostedStation = {
        id: cleanId,
        slug: cleanSlug,
        name: cleanName,
        tagline: String(raw.tagline || '').trim().slice(0, 120),
        genre: String(raw.genre || '').trim().slice(0, 40),
        ...(rawLogoUrl ? { logoUrl: rawLogoUrl } : {}),
        createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
        ...(raw.ownerUserId ? { ownerUserId: String(raw.ownerUserId).slice(0, 128) } : {}),
        ...(raw.ownerLabel ? { ownerLabel: String(raw.ownerLabel).slice(0, 60) } : {}),
        hostingCredentials: creds,
        autoDjEnabled: raw.autoDjEnabled !== false,
        shuffleAudio: Boolean(raw.shuffleAudio),
        autoJinglesAfterThreeSongs: Boolean(raw.autoJinglesAfterThreeSongs),
        autoDjEpochMs: Number(raw.autoDjEpochMs) || Date.now(),
        isLiveDjActive: Boolean(raw.isLiveDjActive),
        ...(raw.liveMetadata ? { liveMetadata: raw.liveMetadata } : {}),
        playlists: Array.isArray(raw.playlists) && raw.playlists.length > 0 ? raw.playlists.slice(0, 25) : [],
        tracks: Array.isArray(raw.tracks) ? raw.tracks : [],
        queueIds: Array.isArray(raw.queueIds) ? raw.queueIds : [],
        sessions: [],
      };
      hostedStations.push(restored);
      await persistHostedStation(restored);
    }

    const target = hostedStations.find((s) => s.slug === cleanSlug) || existing;
    if (!target) {
      return res.status(404).json({ error: 'Station not found.' });
    }
    return res.json(computeServerAutoDjPosition(target, Date.now(), false));
  });

  app.post('/api/hosting/stations', async (req, res) => {
    await ensureHostedStationsLoadedFromDb();
    const authUser = await resolveAuthenticatedUser(req);
    const { name = '', genre = '', tagline = '', autoDjEnabled = true } = req.body ?? {};
    const validated = validateCreateStationInput({ name, genre, tagline });
    if (!validated.valid) {
      return res.status(400).json({ error: validated.error || 'Invalid station name.' });
    }

    const baseSlug = slugifyStationName(validated.name);
    let uniqueSlug = baseSlug;
    let suffix = 2;
    while (hostedStations.some((s) => s.slug === uniqueSlug)) {
      uniqueSlug = `${baseSlug}-${suffix}`;
      suffix += 1;
    }

    const station: HostedStation = {
      id: `st-${crypto.randomBytes(5).toString('hex')}`,
      slug: uniqueSlug,
      name: validated.name,
      tagline: validated.tagline,
      genre: validated.genre,
      createdAt: new Date().toISOString(),
      ...(authUser ? { ownerUserId: authUser.id, ownerLabel: authUser.name } : {}),
      hostingCredentials: buildStationHostingCredentials(uniqueSlug),
      autoDjEnabled: Boolean(autoDjEnabled),
      autoDjEpochMs: Date.now(),
      isLiveDjActive: false,
      playlists: [
        {
          id: `pl-${crypto.randomBytes(4).toString('hex')}`,
          name: 'default',
          isDefault: true,
          weight: 3,
          shuffle: true,
          enabled: true,
        },
      ],
      tracks: [],
      queueIds: [],
      sessions: [],
    };

    hostedStations.unshift(station);
    await persistHostedStation(station);

    const nowMs = Date.now();
    res.status(201).json({
      station,
      nowPlaying: computeServerAutoDjPosition(station, nowMs, false),
      analytics: computeHostedAnalyticsSnapshot(station, nowMs),
      stationsCreatedCount: countUserStations(hostedStations, authUser?.id),
    });
  });

  app.post('/api/hosting/stations/:id/rotate-credentials', async (req, res) => {
    await ensureHostedStationsLoadedFromDb();
    const authUser = await resolveAuthenticatedUser(req);
    const station = hostedStations.find(
      (s) => s.id === req.params.id || s.slug === req.params.id
    );
    if (!station) {
      return res.status(404).json({ error: 'Hosted station not found.' });
    }
    if (!canMutateHostedStation(station, authUser)) {
      return res.status(403).json({
        error: 'Sign in with the station owner account to rotate stream credentials.',
      });
    }
    const existing = station.hostingCredentials || buildStationHostingCredentials(station.slug);
    station.hostingCredentials = {
      ...existing,
      sourcePassword: generateHostingPassword(12),
      rotatedAt: new Date().toISOString(),
    };
    await persistHostedStation(station);
    return res.json({ station, hostingCredentials: station.hostingCredentials });
  });

  app.patch('/api/hosting/stations/:id', async (req, res) => {
    await ensureHostedStationsLoadedFromDb();
    const authUser = await resolveAuthenticatedUser(req);
    const station = hostedStations.find(
      (s) => s.id === req.params.id || s.slug === req.params.id
    );
    if (!station) {
      return res.status(404).json({ error: 'Hosted station not found.' });
    }
    if (!canMutateHostedStation(station, authUser)) {
      return res.status(403).json({ error: 'Sign in with the station owner account to modify this station.' });
    }
    const body = req.body ?? {};
    if (typeof body.name === 'string' && body.name.trim().length >= 2) {
      station.name = body.name.trim().slice(0, 60);
    }
    if (typeof body.tagline === 'string') {
      station.tagline = body.tagline.trim().slice(0, 120);
    }
    if (typeof body.genre === 'string') {
      station.genre = body.genre.trim().slice(0, 40);
    }
    if (typeof body.autoDjEnabled === 'boolean') {
      station.autoDjEnabled = body.autoDjEnabled;
    }
    if (typeof body.shuffleAudio === 'boolean') {
      station.shuffleAudio = body.shuffleAudio;
    }
    if (typeof body.autoJinglesAfterThreeSongs === 'boolean') {
      station.autoJinglesAfterThreeSongs = body.autoJinglesAfterThreeSongs;
    }
    if (typeof body.isLiveDjActive === 'boolean') {
      station.isLiveDjActive = body.isLiveDjActive;
    }
    await persistHostedStation(station);
    const nowMs = Date.now();
    res.json({
      station,
      nowPlaying: computeServerAutoDjPosition(station, nowMs, station.isLiveDjActive),
    });
  });

  app.post(
    '/api/hosting/stations/:id/logo',
    express.raw({ type: '*/*', limit: '10mb' }),
    async (req, res) => {
      await ensureHostedStationsLoadedFromDb();
      const authUser = await resolveAuthenticatedUser(req);
      const station = hostedStations.find(
        (s) => s.id === req.params.id || s.slug === req.params.id
      );
      if (!station) {
        return res.status(404).json({ error: 'Hosted station not found.' });
      }
      if (!canMutateHostedStation(station, authUser)) {
        return res.status(403).json({
          error: 'Sign in with the station owner account to upload a station logo.',
        });
      }
      const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const check = validateRasterLogoBuffer(
        rawBody,
        String(req.headers['content-type'] || '')
      );
      if (!check.valid) {
        return res.status(400).json({ error: check.error || 'Invalid logo image.' });
      }

      ensureStorageDirs();
      const fileName = `${station.id}${check.ext}`;
      const destPath = safeLogoPath(fileName);
      if (!destPath) {
        return res.status(400).json({ error: 'Invalid logo path.' });
      }
      // Clean any previous extension logo cache files
      for (const candidateExt of ['.png', '.jpg', '.webp', '.gif']) {
        const oldPath = safeLogoPath(`${station.id}${candidateExt}`);
        if (oldPath && oldPath !== destPath && fs.existsSync(oldPath)) {
          try {
            fs.unlinkSync(oldPath);
          } catch {
            // Ignore cleanup errors
          }
        }
      }
      fs.writeFileSync(destPath, rawBody);

      const logoUrl = `/api/hosting/stations/${encodeURIComponent(station.slug)}/logo?v=${Date.now()}`;
      station.logoUrl = logoUrl;
      await persistHostedStation(station);
      await upsertDbStationLogo({
        stationId: station.id,
        mimeType: check.mimeType,
        fileName,
        data: rawBody,
      });

      const nowMs = Date.now();
      return res.json({
        station,
        logoUrl,
        nowPlaying: computeServerAutoDjPosition(station, nowMs, Boolean(getLiveSessionIfFresh(station.slug))),
      });
    }
  );

  app.delete('/api/hosting/stations/:id/logo', async (req, res) => {
    await ensureHostedStationsLoadedFromDb();
    const authUser = await resolveAuthenticatedUser(req);
    const station = hostedStations.find(
      (s) => s.id === req.params.id || s.slug === req.params.id
    );
    if (!station) {
      return res.status(404).json({ error: 'Hosted station not found.' });
    }
    if (!canMutateHostedStation(station, authUser)) {
      return res.status(403).json({
        error: 'Sign in with the station owner account to remove a station logo.',
      });
    }
    for (const ext of ['.png', '.jpg', '.webp', '.gif']) {
      const oldPath = safeLogoPath(`${station.id}${ext}`);
      if (oldPath && fs.existsSync(oldPath)) {
        try {
          fs.unlinkSync(oldPath);
        } catch {
          // Ignore cleanup errors
        }
      }
    }
    delete station.logoUrl;
    await persistHostedStation(station);
    await deleteDbStationLogo(station.id);
    return res.json({ station });
  });

  app.get('/api/hosting/stations/:idOrSlug/logo', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    await ensureHostedStationsLoadedFromDb();
    const key = sanitizeSafeId(req.params.idOrSlug);
    if (!key) return res.status(400).end();
    const station = hostedStations.find((s) => s.id === key || s.slug === key);
    if (!station) {
      return res.status(404).end();
    }

    ensureStorageDirs();
    const mimeByExt: Record<string, string> = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.webp': 'image/webp',
      '.gif': 'image/gif',
    };
    for (const ext of ['.png', '.jpg', '.webp', '.gif']) {
      const candidatePath = safeLogoPath(`${station.id}${ext}`);
      if (candidatePath && fs.existsSync(candidatePath)) {
        res.setHeader('Content-Type', mimeByExt[ext] || 'image/png');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'public, max-age=3600');
        fs.createReadStream(candidatePath).pipe(res);
        return;
      }
    }

    const dbLogo = await getDbStationLogo(station.id);
    if (!dbLogo || dbLogo.data.length === 0) {
      return res.status(404).end();
    }
    const cachePath = safeLogoPath(dbLogo.fileName || `${station.id}.png`);
    if (cachePath) {
      try {
        fs.writeFileSync(cachePath, dbLogo.data);
      } catch {
        // Serve directly from memory even if disk write fails
      }
    }
    res.setHeader('Content-Type', dbLogo.mimeType || 'image/png');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.send(dbLogo.data);
  });

  app.delete('/api/hosting/stations/:id', async (req, res) => {
    await ensureHostedStationsLoadedFromDb();
    const authUser = await resolveAuthenticatedUser(req);
    const idx = hostedStations.findIndex(
      (s) => s.id === req.params.id || s.slug === req.params.id
    );
    if (idx === -1) {
      return res.status(404).json({ error: 'Hosted station not found.' });
    }
    const station = hostedStations[idx];
    if (!canMutateHostedStation(station, authUser)) {
      return res.status(403).json({ error: 'Sign in with the station owner account to delete this station.' });
    }
    for (const tr of station.tracks) {
      const targetPath = safeAudioPath(tr.fileName);
      if (targetPath && fs.existsSync(targetPath)) {
        try {
          fs.unlinkSync(targetPath);
        } catch {
          // Ignore file unlink errors
        }
      }
    }
    for (const ext of ['.png', '.jpg', '.webp', '.gif']) {
      const logoPath = safeLogoPath(`${station.id}${ext}`);
      if (logoPath && fs.existsSync(logoPath)) {
        try {
          fs.unlinkSync(logoPath);
        } catch {
          // Ignore unlink errors
        }
      }
    }
    await deleteDbHostedAudioByStationId(station.id);
    await deleteDbStationLogo(station.id);
    hostedStations.splice(idx, 1);
    await removePersistedHostedStation(station.id);
    return res.json({
      ok: true,
      stationsCreatedCount: countUserStations(hostedStations, authUser?.id),
    });
  });

  app.post('/api/hosting/stations/:id/playlists', async (req, res) => {
    await ensureHostedStationsLoadedFromDb();
    const authUser = await resolveAuthenticatedUser(req);
    const station = hostedStations.find(
      (s) => s.id === req.params.id || s.slug === req.params.id
    );
    if (!station) return res.status(404).json({ error: 'Hosted station not found.' });
    if (!canMutateHostedStation(station, authUser)) {
      return res.status(403).json({ error: 'Sign in with the station owner account to modify playlists.' });
    }

    const name = String(req.body?.name || '').trim().slice(0, 50);
    if (!name) return res.status(400).json({ error: 'Playlist name is required.' });

    const isDefault = Boolean(req.body?.isDefault);
    if (isDefault) {
      station.playlists.forEach((p) => {
        p.isDefault = false;
      });
    }

    const pl: HostedPlaylist = {
      id: `pl-${crypto.randomBytes(4).toString('hex')}`,
      name,
      isDefault,
      weight: Math.max(1, Math.min(10, Number(req.body?.weight) || 3)),
      shuffle: req.body?.shuffle !== false,
      enabled: req.body?.enabled !== false,
    };
    station.playlists.push(pl);
    await persistHostedStation(station);
    res.status(201).json({ station, playlist: pl });
  });

  app.patch('/api/hosting/stations/:id/playlists/:playlistId', async (req, res) => {
    await ensureHostedStationsLoadedFromDb();
    const authUser = await resolveAuthenticatedUser(req);
    const station = hostedStations.find(
      (s) => s.id === req.params.id || s.slug === req.params.id
    );
    if (!station) return res.status(404).json({ error: 'Hosted station not found.' });
    if (!canMutateHostedStation(station, authUser)) {
      return res.status(403).json({ error: 'Sign in with the station owner account to update playlists.' });
    }

    const pl = station.playlists.find((p) => p.id === req.params.playlistId);
    if (!pl) return res.status(404).json({ error: 'Playlist not found.' });

    const body = req.body ?? {};
    if (typeof body.enabled === 'boolean') pl.enabled = body.enabled;
    if (typeof body.shuffle === 'boolean') pl.shuffle = body.shuffle;
    if (typeof body.weight === 'number') {
      pl.weight = Math.max(1, Math.min(10, Math.round(body.weight)));
    }
    if (typeof body.name === 'string' && body.name.trim()) {
      pl.name = body.name.trim().slice(0, 50);
    }
    if (body.isDefault === true) {
      station.playlists.forEach((item) => {
        item.isDefault = item.id === pl.id;
      });
    }
    await persistHostedStation(station);
    res.json({ station, playlist: pl });
  });

  app.delete('/api/hosting/stations/:id/playlists/:playlistId', async (req, res) => {
    await ensureHostedStationsLoadedFromDb();
    const authUser = await resolveAuthenticatedUser(req);
    const station = hostedStations.find(
      (s) => s.id === req.params.id || s.slug === req.params.id
    );
    if (!station) return res.status(404).json({ error: 'Hosted station not found.' });
    if (!canMutateHostedStation(station, authUser)) {
      return res.status(403).json({ error: 'Sign in with the station owner account to delete playlists.' });
    }
    station.playlists = station.playlists.filter((p) => p.id !== req.params.playlistId);
    if (station.playlists.length === 0) {
      station.playlists.push({
        id: `pl-${crypto.randomBytes(4).toString('hex')}`,
        name: 'default',
        isDefault: true,
        weight: 3,
        shuffle: true,
        enabled: true,
      });
    }
    await persistHostedStation(station);
    res.json({ station });
  });

  interface PendingChunkUpload {
    uploadId: string;
    stationId: string;
    trackId: string;
    storedFileName: string;
    tempPath: string;
    title: string;
    artist: string;
    durationSec: number;
    playlistId: string;
    mimeType: string;
    receivedBytes: number;
    createdAt: number;
  }
  const pendingChunkUploads = new Map<string, PendingChunkUpload>();

  function finalizeStationTrackRecord(
    station: HostedStation,
    params: {
      trackId: string;
      storedFileName: string;
      title: string;
      artist: string;
      durationSec: number;
      mimeType: string;
      playlistId: string;
      sizeBytes: number;
    }
  ): HostedTrack {
    const targetPlaylist =
      station.playlists.find((p) => p.id === params.playlistId) ||
      station.playlists.find((p) => p.isDefault) ||
      station.playlists[0];
    const existingIdx = station.tracks.findIndex((t) => t.id === params.trackId);
    const track: HostedTrack = {
      id: params.trackId,
      title: params.title,
      artist: params.artist,
      durationSec: params.durationSec,
      fileName: params.storedFileName,
      mimeType: params.mimeType,
      playlistId: targetPlaylist?.id || '',
      uploadedAt: new Date().toISOString(),
      sizeBytes: params.sizeBytes,
    };

    if (existingIdx >= 0) {
      station.tracks[existingIdx] = track;
    } else {
      const hadZeroTracks = station.tracks.length === 0;
      station.tracks.unshift(track);
      if (hadZeroTracks) {
        station.autoDjEpochMs = Date.now();
        station.autoDjEnabled = true;
      }
    }
    return track;
  }

  app.post('/api/hosting/stations/:id/tracks/upload-init', async (req, res) => {
    await ensureHostedStationsLoadedFromDb();
    const authUser = await resolveAuthenticatedUser(req);
    const station = hostedStations.find(
      (s) => s.id === req.params.id || s.slug === req.params.id
    );
    if (!station) return res.status(404).json({ error: 'Hosted station not found.' });
    if (!canMutateHostedStation(station, authUser)) {
      return res.status(403).json({ error: 'Sign in with the station owner account to upload media.' });
    }

    ensureStorageDirs();
    const body = req.body ?? {};
    const rawFileName = String(body.fileName || 'track.mp3');
    const safeFileBase = path.basename(rawFileName).replace(/[^a-zA-Z0-9._-]/g, '_') || 'track.mp3';
    const extMatch = safeFileBase.match(/\.(mp3|wav|m4a|ogg|oga|opus|flac|webm|aac)$/i);
    const ext = extMatch ? extMatch[0].toLowerCase() : '.mp3';
    const requestedTrackId = sanitizeSafeId(String(body.trackId || ''));
    const trackId = requestedTrackId || `ht-${crypto.randomBytes(6).toString('hex')}`;
    const storedFileName = `${trackId}${ext}`;
    const uploadId = `up-${crypto.randomBytes(8).toString('hex')}`;
    const tempPath = path.resolve(UPLOAD_TMP_DIR, `${uploadId}.part`);
    if (!tempPath.startsWith(UPLOAD_TMP_DIR + path.sep)) {
      return res.status(400).json({ error: 'Invalid upload path.' });
    }
    fs.writeFileSync(tempPath, Buffer.alloc(0));

    pendingChunkUploads.set(uploadId, {
      uploadId,
      stationId: station.id,
      trackId,
      storedFileName,
      tempPath,
      title:
        String(body.title || '').trim().slice(0, 120) ||
        safeFileBase.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' '),
      artist: String(body.artist || '').trim().slice(0, 120) || 'AutoDJ Upload',
      durationSec: Math.max(10, Math.round(Number(body.durationSec) || 180)),
      playlistId: sanitizeSafeId(String(body.playlistId || '')),
      mimeType: inferAudioMimeType(safeFileBase, String(body.mimeType || '')),
      receivedBytes: 0,
      createdAt: Date.now(),
    });

    // Prune stale unfinished uploads older than 2 hours
    const cutoff = Date.now() - 2 * 60 * 60 * 1000;
    for (const [k, v] of pendingChunkUploads.entries()) {
      if (v.createdAt < cutoff) {
        try {
          if (fs.existsSync(v.tempPath)) fs.unlinkSync(v.tempPath);
        } catch {
          // Ignore temp cleanup failure
        }
        pendingChunkUploads.delete(k);
      }
    }

    return res.status(201).json({ uploadId, trackId, chunkSizeBytes: 2 * 1024 * 1024 });
  });

  app.post(
    '/api/hosting/stations/:id/tracks/upload-chunk/:uploadId',
    express.raw({ type: '*/*', limit: '6mb' }),
    async (req, res) => {
      await ensureHostedStationsLoadedFromDb();
      const authUser = await resolveAuthenticatedUser(req);
      const station = hostedStations.find(
        (s) => s.id === req.params.id || s.slug === req.params.id
      );
      if (!station) return res.status(404).json({ error: 'Hosted station not found.' });
      if (!canMutateHostedStation(station, authUser)) {
        return res.status(403).json({ error: 'Sign in with the station owner account to upload media.' });
      }
      const uploadId = sanitizeSafeId(req.params.uploadId);
      const pending = pendingChunkUploads.get(uploadId);
      if (!pending || pending.stationId !== station.id) {
        return res.status(404).json({ error: 'Upload session not found or expired.' });
      }
      const chunk = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (chunk.length > 0) {
        fs.appendFileSync(pending.tempPath, chunk);
        pending.receivedBytes += chunk.length;
      }
      return res.json({ ok: true, receivedBytes: pending.receivedBytes });
    }
  );

  app.post('/api/hosting/stations/:id/tracks/upload-complete/:uploadId', async (req, res) => {
    await ensureHostedStationsLoadedFromDb();
    const authUser = await resolveAuthenticatedUser(req);
    const station = hostedStations.find(
      (s) => s.id === req.params.id || s.slug === req.params.id
    );
    if (!station) return res.status(404).json({ error: 'Hosted station not found.' });
    if (!canMutateHostedStation(station, authUser)) {
      return res.status(403).json({ error: 'Sign in with the station owner account to finalize upload.' });
    }
    const uploadId = sanitizeSafeId(req.params.uploadId);
    const pending = pendingChunkUploads.get(uploadId);
    if (!pending || pending.stationId !== station.id) {
      return res.status(404).json({ error: 'Upload session not found.' });
    }
    pendingChunkUploads.delete(uploadId);

    const destPath = safeAudioPath(pending.storedFileName);
    if (!destPath || !fs.existsSync(pending.tempPath)) {
      return res.status(400).json({ error: 'Uploaded audio file could not be finalized.' });
    }
    const data = fs.readFileSync(pending.tempPath);
    try {
      fs.unlinkSync(pending.tempPath);
    } catch {
      // Ignore temp removal error
    }
    if (data.length === 0) {
      return res.status(400).json({ error: 'Uploaded audio file was empty.' });
    }
    fs.writeFileSync(destPath, data);

    const track = finalizeStationTrackRecord(station, {
      trackId: pending.trackId,
      storedFileName: pending.storedFileName,
      title: pending.title,
      artist: pending.artist,
      durationSec: pending.durationSec,
      mimeType: pending.mimeType,
      playlistId: pending.playlistId,
      sizeBytes: data.length,
    });

    await persistHostedStation(station);
    await saveDbHostedAudioBuffer({
      stationId: station.id,
      trackId: track.id,
      fileName: track.fileName,
      mimeType: track.mimeType,
      data,
    });
    return res.status(201).json({ station, track });
  });

  app.post(
    '/api/hosting/stations/:id/tracks/upload',
    express.raw({ type: '*/*', limit: '50mb' }),
    async (req, res) => {
      await ensureHostedStationsLoadedFromDb();
      const authUser = await resolveAuthenticatedUser(req);
      const station = hostedStations.find(
        (s) => s.id === req.params.id || s.slug === req.params.id
      );
      if (!station) return res.status(404).json({ error: 'Hosted station not found.' });
      if (!canMutateHostedStation(station, authUser)) {
        return res.status(403).json({ error: 'Sign in with the station owner account to upload media.' });
      }

      const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (rawBody.length === 0) {
        return res.status(400).json({ error: 'Uploaded audio file was empty.' });
      }

      const decodeHeader = (name: string) => {
        const val = req.headers[name];
        const first = Array.isArray(val) ? val[0] : val;
        if (!first) return '';
        try {
          return decodeURIComponent(first);
        } catch {
          return String(first);
        }
      };

      const rawFileName = decodeHeader('x-file-name') || 'track.mp3';
      const safeFileBase = path.basename(rawFileName).replace(/[^a-zA-Z0-9._-]/g, '_') || 'track.mp3';
      const extMatch = safeFileBase.match(/\.(mp3|wav|m4a|ogg|oga|opus|flac|webm|aac)$/i);
      const ext = extMatch ? extMatch[0].toLowerCase() : '.mp3';

      const requestedTrackId = sanitizeSafeId(decodeHeader('x-track-id'));
      const trackId = requestedTrackId || `ht-${crypto.randomBytes(6).toString('hex')}`;
      const storedFileName = `${trackId}${ext}`;
      const destPath = safeAudioPath(storedFileName);
      if (!destPath) {
        return res.status(400).json({ error: 'Invalid upload filename.' });
      }

      fs.writeFileSync(destPath, rawBody);

      const requestedPlaylistId = sanitizeSafeId(decodeHeader('x-playlist-id'));
      const title =
        decodeHeader('x-track-title').trim() ||
        safeFileBase.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' ');
      const artist = decodeHeader('x-track-artist').trim() || 'AutoDJ Upload';
      const durationSec = Math.max(10, Math.round(Number(decodeHeader('x-track-duration')) || 180));
      const mimeType = inferAudioMimeType(safeFileBase, String(req.headers['content-type'] || ''));

      const track = finalizeStationTrackRecord(station, {
        trackId,
        storedFileName,
        title,
        artist,
        durationSec,
        mimeType,
        playlistId: requestedPlaylistId,
        sizeBytes: rawBody.length,
      });

      await persistHostedStation(station);
      await saveDbHostedAudioBuffer({
        stationId: station.id,
        trackId: track.id,
        fileName: track.fileName,
        mimeType: track.mimeType,
        data: rawBody,
      });
      res.status(201).json({ station, track });
    }
  );

  app.delete('/api/hosting/stations/:id/tracks/:trackId', async (req, res) => {
    await ensureHostedStationsLoadedFromDb();
    const authUser = await resolveAuthenticatedUser(req);
    const station = hostedStations.find(
      (s) => s.id === req.params.id || s.slug === req.params.id
    );
    if (!station) return res.status(404).json({ error: 'Hosted station not found.' });
    if (!canMutateHostedStation(station, authUser)) {
      return res.status(403).json({ error: 'Sign in with the station owner account to delete tracks.' });
    }

    const safeTrackId = sanitizeSafeId(req.params.trackId);
    const removed = station.tracks.find((t) => t.id === safeTrackId);
    if (removed) {
      const targetPath = safeAudioPath(removed.fileName);
      if (targetPath && fs.existsSync(targetPath)) {
        try {
          fs.unlinkSync(targetPath);
        } catch {
          // Ignore file unlink errors
        }
      }
    }
    station.tracks = station.tracks.filter((t) => t.id !== safeTrackId);
    station.queueIds = station.queueIds.filter((qid) => qid !== safeTrackId);
    await deleteDbHostedAudioByTrackId(safeTrackId);
    await persistHostedStation(station);
    res.json({ station });
  });

  app.delete('/api/hosting/stations/:id/tracks', async (req, res) => {
    await ensureHostedStationsLoadedFromDb();
    const authUser = await resolveAuthenticatedUser(req);
    const station = hostedStations.find(
      (s) => s.id === req.params.id || s.slug === req.params.id
    );
    if (!station) return res.status(404).json({ error: 'Hosted station not found.' });
    if (!canMutateHostedStation(station, authUser)) {
      return res.status(403).json({ error: 'Sign in with the station owner account to clear tracks.' });
    }
    for (const tr of station.tracks) {
      const targetPath = safeAudioPath(tr.fileName);
      if (targetPath && fs.existsSync(targetPath)) {
        try {
          fs.unlinkSync(targetPath);
        } catch {
          // Ignore file unlink errors
        }
      }
    }
    station.tracks = [];
    station.queueIds = [];
    await deleteDbHostedAudioByStationId(station.id);
    await persistHostedStation(station);
    res.json({ station });
  });

  app.post('/api/hosting/stations/:id/queue', async (req, res) => {
    await ensureHostedStationsLoadedFromDb();
    const authUser = await resolveAuthenticatedUser(req);
    const station = hostedStations.find(
      (s) => s.id === req.params.id || s.slug === req.params.id
    );
    if (!station) return res.status(404).json({ error: 'Hosted station not found.' });
    if (!canMutateHostedStation(station, authUser)) {
      return res.status(403).json({ error: 'Sign in with the station owner account to update queue.' });
    }

    const action = String(req.body?.action || 'add');
    const trackId = sanitizeSafeId(String(req.body?.trackId || ''));

    if (action === 'clear') {
      station.queueIds = [];
    } else if (action === 'remove' && trackId) {
      station.queueIds = station.queueIds.filter((id) => id !== trackId);
    } else if (action === 'skip') {
      if (station.queueIds.length > 0) {
        station.queueIds.shift();
      } else {
        station.autoDjEpochMs -= 200_000;
      }
    } else if (trackId && station.tracks.some((t) => t.id === trackId)) {
      if (!station.queueIds.includes(trackId)) {
        station.queueIds.push(trackId);
      }
    }
    await persistHostedStation(station);
    res.json({ station });
  });

  app.options('/api/hosting/audio/:trackId', (_req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.status(204).end();
  });

  app.get('/api/hosting/audio/:trackId', async (req, res) => {
    await ensureHostedStationsLoadedFromDb();
    const safeTrackId = sanitizeSafeId(req.params.trackId);
    if (!safeTrackId) return res.status(400).end();

    let foundTrack: HostedTrack | undefined;
    for (const st of hostedStations) {
      foundTrack = st.tracks.find((t) => t.id === safeTrackId);
      if (foundTrack) break;
    }
    if (!foundTrack) return res.status(404).json({ error: 'Audio track not found.' });

    const audioPath = await ensureAudioFileMaterialized(foundTrack);
    if (!audioPath) {
      return res.status(404).json({ error: 'Audio file missing on server.' });
    }

    const stat = fs.statSync(audioPath);
    const total = stat.size;
    const range = req.headers.range;
    res.setHeader('Content-Type', foundTrack.mimeType || 'audio/mpeg');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

    if (req.method === 'HEAD') {
      res.setHeader('Content-Length', String(total));
      res.status(200).end();
      return;
    }

    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = Math.max(0, parseInt(parts[0], 10) || 0);
      const end = parts[1] ? Math.min(total - 1, parseInt(parts[1], 10)) : total - 1;
      if (start > end || start >= total) {
        return res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
      res.setHeader('Content-Length', String(end - start + 1));
      fs.createReadStream(audioPath, { start, end }).pipe(res);
      return;
    }

    res.setHeader('Content-Length', String(total));
    fs.createReadStream(audioPath).pipe(res);
  });

  app.get('/api/hosting/stations/:slug/now-playing', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    await ensureHostedStationsLoadedFromDb();
    const cleanSlug = sanitizeSafeId(req.params.slug);
    const station = hostedStations.find(
      (s) => s.slug === cleanSlug || s.id === cleanSlug
    );
    if (!station) {
      return res.status(404).json({ error: 'Hosted station not found.' });
    }
    const liveSession = getLiveSessionIfFresh(station.slug);
    const hasLive = Boolean(liveSession);
    if (hasLive && !station.isLiveDjActive) {
      station.isLiveDjActive = true;
    } else if (!hasLive && station.isLiveDjActive) {
      station.isLiveDjActive = false;
    }
    const fallbackStreamUrl = `/api/hosting/stations/${encodeURIComponent(station.slug)}/stream.mp3`;
    const nowPlaying = computeServerAutoDjPosition(station, Date.now(), hasLive);
    if (nowPlaying.mode === 'autodj' && nowPlaying.currentTrack) {
      const onDisk = hasHostedTrackOnDisk(nowPlaying.currentTrack);
      let hasAudio = onDisk;
      if (!onDisk) {
        const dbTrackIds = await listDbHostedAudioTrackIds(station.id);
        hasAudio = dbTrackIds.has(nowPlaying.currentTrack.id);
      }
      if (!hasAudio) {
        nowPlaying.audioUrl = fallbackStreamUrl;
      }
    } else if (!nowPlaying.audioUrl) {
      nowPlaying.audioUrl = fallbackStreamUrl;
    }
    res.json({
      ...nowPlaying,
      streamUrl: fallbackStreamUrl,
    });
  });

  // Direct HTTP Icecast 2.4 (PUT) & Shoutcast/SOURCE (POST / SOURCE) external encoder ingest
  app.all(['/live/:slug', '/api/hosting/icecast/:slug'], async (req, res, next) => {
    const method = req.method.toUpperCase();
    if (!['PUT', 'POST', 'SOURCE'].includes(method)) {
      return next();
    }
    await ensureHostedStationsLoadedFromDb();

    const cleanSlug = sanitizeSafeId(req.params.slug);
    const station =
      findHostedStationByAccessPoint(hostedStations, `/live/${cleanSlug}`) ||
      hostedStations.find((s) => s.slug === cleanSlug || s.id === cleanSlug);
    if (!station) {
      return res.status(404).json({ error: 'Hosted station access point not found.' });
    }

    let user = '';
    let pass = '';
    const authHdr = String(req.headers.authorization || '');
    if (authHdr.toLowerCase().startsWith('basic ')) {
      try {
        const decoded = Buffer.from(authHdr.slice(6).trim(), 'base64').toString('utf8');
        const colonIdx = decoded.indexOf(':');
        if (colonIdx >= 0) {
          user = decoded.slice(0, colonIdx);
          pass = decoded.slice(colonIdx + 1);
        }
      } catch {
        // Invalid base64 header
      }
    } else if (req.headers['x-stream-password']) {
      user = String(req.headers['x-stream-username'] || 'source');
      pass = String(req.headers['x-stream-password'] || '');
    } else if (typeof req.query.pass === 'string') {
      user = typeof req.query.user === 'string' ? req.query.user : 'source';
      pass = req.query.pass;
    }

    if (!verifyStationSourceCredentials(station, user, pass)) {
      res.setHeader('WWW-Authenticate', 'Basic realm="GO Live Hosting Server"');
      return res.status(401).json({ error: 'Invalid source username or stream password.' });
    }

    teardownPreviousSlugSession(station.slug);
    const sessionId = `ext-${crypto.randomBytes(8).toString('hex')}`;
    const contentType = String(req.headers['content-type'] || 'audio/mpeg').split(';')[0].trim();
    const session: ActiveBroadcastSession = {
      sessionId,
      stationId: station.id,
      stationName: station.name,
      slug: station.slug,
      protocol: method === 'SOURCE' ? 'Icecast SOURCE' : 'Icecast HTTP',
      mode: 'studio-relay',
      targetDisplay: `/live/${station.slug}`,
      connectedAt: new Date().toISOString(),
      lastActivityAt: Date.now(),
      bytesSent: 0,
      mimeType: contentType || 'audio/mpeg',
      inputMimeType: contentType || 'audio/mpeg',
      initHeaderChunk: null,
      chunks: [],
      nextSeq: 1,
      listeners: new Set(),
      listenerMp3Chunks: [],
      listenerMp3Seq: 1,
      mp3Listeners: new Set(),
    };
    activeSessions.set(sessionId, session);
    latestSlugSession.set(station.slug, sessionId);
    station.isLiveDjActive = true;
    await persistHostedStation(station);

    if (String(req.headers.expect || '').toLowerCase() === '100-continue') {
      try {
        res.writeContinue();
      } catch {
        // Ignore if proxy already handled 100 Continue
      }
    }

    req.on('data', (chunk: Buffer) => {
      if (!chunk || chunk.length === 0) return;
      session.lastActivityAt = Date.now();
      session.bytesSent += chunk.length;
      const seq = session.nextSeq++;
      if (!session.initHeaderChunk) {
        session.initHeaderChunk = chunk;
      }
      session.chunks.push({ seq, data: chunk, createdAt: Date.now() });
      if (session.chunks.length > 36) session.chunks.shift();
      for (const listener of session.listeners) {
        if (!listener.writableEnded) listener.write(chunk);
      }
      if ((session.inputMimeType || '').toLowerCase().includes('mpeg')) {
        session.listenerMp3Chunks.push({ seq, data: chunk, createdAt: Date.now() });
        if (session.listenerMp3Chunks.length > 36) session.listenerMp3Chunks.shift();
        for (const listener of session.mp3Listeners) {
          if (!listener.writableEnded) listener.write(chunk);
        }
      }
    });

    const cleanup = () => {
      if (activeSessions.has(sessionId)) {
        stopSessionTranscoder(session);
        for (const listener of session.listeners) {
          if (!listener.writableEnded) listener.end();
        }
        for (const listener of session.mp3Listeners) {
          if (!listener.writableEnded) listener.end();
        }
        activeSessions.delete(sessionId);
        if (latestSlugSession.get(station.slug) === sessionId) {
          latestSlugSession.delete(station.slug);
        }
        station.isLiveDjActive = false;
        void persistHostedStation(station);
      }
    };

    req.on('end', () => {
      cleanup();
      if (!res.headersSent) {
        res.status(200).json({ ok: true, station: station.name, bytesReceived: session.bytesSent });
      }
    });
    req.on('close', cleanup);
  });

  app.options(
    [
      '/api/hosting/directory',
      '/api/hosting/stations/:idOrSlug/logo',
      '/api/hosting/stations/:slug/now-playing',
      '/api/hosting/stations/:slug/listen-ping',
      '/api/hosting/stations/:slug/listen.m3u',
      '/api/hosting/stations/:slug/listen.pls',
      '/api/hosting/stations/:slug/stream-check',
      '/api/hosting/stations/:slug/stream',
      '/api/hosting/stations/:slug/stream.mp3',
      '/api/hosting/stations/:slug/netlify-drop.zip',
      '/stream/:slug',
      '/stream/:slug/stream.mp3',
      '/api/stream/live/:slug',
      '/api/stream/live/:slug.mp3',
      '/api/stream/hls/:slug/playlist.m3u8',
      '/api/stream/hls/:slug/segment-:seq.bin',
    ],
    (_req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, HEAD, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      res.status(204).end();
    }
  );

  app.get('/api/hosting/stations/:slug/netlify-drop.zip', async (req, res) => {
    await ensureHostedStationsLoadedFromDb();
    const cleanSlug = sanitizeSafeId(req.params.slug);
    const station = hostedStations.find(
      (s) => s.slug === cleanSlug || s.id === cleanSlug
    );
    if (!station) return res.status(404).json({ error: 'Station not found.' });
    const customOrigin =
      typeof req.query.origin === 'string' && req.query.origin.trim()
        ? req.query.origin.trim()
        : resolvePublicOriginFromRequest(req);
    const links = buildAccessibleStationLinks(station.slug, customOrigin);
    const zipBytes = buildNetlifyDropZipBytes({
      stationName: station.name,
      slug: station.slug,
      tagline: station.tagline,
      genre: station.genre,
      backendOrigin: links.publicOrigin,
      streamUrl: links.streamUrl,
      m3uUrl: links.m3uUrl,
      plsUrl: links.plsUrl,
      logoUrl: station.logoUrl,
    });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${station.slug}-netlify-drop.zip"`
    );
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.send(Buffer.from(zipBytes));
  });

  app.get('/api/hosting/stations/:slug/listen.m3u', async (req, res) => {
    await ensureHostedStationsLoadedFromDb();
    const cleanSlug = sanitizeSafeId(req.params.slug);
    const station = hostedStations.find(
      (s) => s.slug === cleanSlug || s.id === cleanSlug
    );
    if (!station) return res.status(404).send('Station not found');
    const origin = resolvePublicOriginFromRequest(req);
    const links = buildAccessibleStationLinks(station.slug, origin);
    const body = [
      '#EXTM3U',
      `#EXTINF:-1,${station.name} — ${station.genre || 'Live Radio'}`,
      links.streamUrl,
    ].join('\n');
    res.setHeader('Content-Type', 'audio/x-mpegurl; charset=utf-8');
    res.setHeader('Content-Disposition', `inline; filename="${station.slug}.m3u"`);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    if (req.method === 'HEAD') return res.status(200).end();
    res.send(body);
  });

  app.get('/api/hosting/stations/:slug/listen.pls', async (req, res) => {
    await ensureHostedStationsLoadedFromDb();
    const cleanSlug = sanitizeSafeId(req.params.slug);
    const station = hostedStations.find(
      (s) => s.slug === cleanSlug || s.id === cleanSlug
    );
    if (!station) return res.status(404).send('Station not found');
    const origin = resolvePublicOriginFromRequest(req);
    const links = buildAccessibleStationLinks(station.slug, origin);
    const body = [
      '[playlist]',
      'NumberOfEntries=1',
      `File1=${links.streamUrl}`,
      `Title1=${station.name} — ${station.genre || 'Live Radio'}`,
      'Length1=-1',
      'Version=2',
    ].join('\n');
    res.setHeader('Content-Type', 'audio/x-scpls; charset=utf-8');
    res.setHeader('Content-Disposition', `inline; filename="${station.slug}.pls"`);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    if (req.method === 'HEAD') return res.status(200).end();
    res.send(body);
  });

  app.get('/api/hosting/stations/:slug/stream-check', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    await ensureHostedStationsLoadedFromDb();
    const cleanSlug = sanitizeSafeId(req.params.slug);
    const station = hostedStations.find(
      (s) => s.slug === cleanSlug || s.id === cleanSlug
    );
    if (!station) {
      return res.status(404).json({ accessible: false, error: 'Station not found.' });
    }
    const liveSession = getLiveSessionIfFresh(station.slug);
    const hasLive = Boolean(liveSession);
    const dbTrackIds = await listDbHostedAudioTrackIds(station.id);
    const materializedTrackCount = station.tracks.filter(
      (t) => hasHostedTrackOnDisk(t) || dbTrackIds.has(t.id)
    ).length;
    const origin = resolvePublicOriginFromRequest(req);
    const links = buildAccessibleStationLinks(station.slug, origin);
    return res.json({
      accessible: true,
      status: 200,
      stationId: station.id,
      slug: station.slug,
      name: station.name,
      mode: hasLive ? 'live' : 'autodj',
      contentType: 'audio/mpeg',
      bitrateKbps: 192,
      trackCount: station.tracks.length,
      materializedTrackCount,
      standbyActive: !hasLive && materializedTrackCount === 0,
      links,
    });
  });

  async function streamAutoDjContinuouslyToListener(
    station: HostedStation,
    req: express.Request,
    res: express.Response
  ) {
    applyPublicStreamHeaders(res, station.name, station.genre || 'Radio', 'audio/mpeg');
    if (req.method === 'HEAD') {
      res.status(200).end();
      return;
    }
    res.flushHeaders?.();

    const { orderedTracks } = buildAutoDjRotationList(station);
    const initialPos = computeServerAutoDjPosition(station, Date.now(), false);
    const initialIdx = initialPos.currentTrack
      ? Math.max(0, orderedTracks.findIndex((t) => t.id === initialPos.currentTrack?.id))
      : 0;

    let closed = false;
    let currentProc: ChildProcessWithoutNullStreams | null = null;
    const closeHandler = () => {
      closed = true;
      if (currentProc && !currentProc.killed) {
        try {
          currentProc.kill('SIGKILL');
        } catch {
          // Ignore kill errors
        }
      }
    };
    req.on('close', closeHandler);
    res.on('close', closeHandler);

    const streamStandbyMp3Slice = () =>
      new Promise<boolean>((resolve) => {
        if (closed) {
          resolve(false);
          return;
        }
        let sentBytes = 0;
        // Generate continuous real-time stereo 192kbps MP3 audio frames immediately
        // so browsers, Safari, Google players, and radio directories never hit 0-byte timeout.
        const args = [
          '-hide_banner',
          '-loglevel',
          'error',
          '-re',
          '-f',
          'lavfi',
          '-t',
          '15',
          '-i',
          'aevalsrc=0.015*sin(2*PI*440*t)*lt(mod(t\\,15)\\,0.25):s=44100:c=stereo',
          '-ac',
          '2',
          '-ar',
          '44100',
          '-c:a',
          'libmp3lame',
          '-b:a',
          '192k',
          '-flush_packets',
          '1',
          '-f',
          'mp3',
          'pipe:1',
        ];
        const proc = spawn('ffmpeg', args, { stdio: ['pipe', 'pipe', 'pipe'] });
        currentProc = proc;
        proc.stdout.on('data', (chunk: Buffer) => {
          if (closed || res.writableEnded || !chunk || chunk.length === 0) return;
          sentBytes += chunk.length;
          try {
            res.write(chunk);
          } catch {
            closed = true;
          }
        });
        proc.stderr.on('data', () => {
          // Drain stderr so ffmpeg never blocks
        });
        proc.once('error', () => {
          if (currentProc === proc) currentProc = null;
          resolve(sentBytes > 0);
        });
        proc.once('close', () => {
          if (currentProc === proc) currentProc = null;
          resolve(sentBytes > 0);
        });
      });

    let cursorIdx = initialIdx;
    let seekOffsetSec = Math.max(0, Math.floor(initialPos.elapsedSec || 0));

    while (!closed) {
      const liveNow = getLiveSessionIfFresh(station.slug);
      if (liveNow) {
        streamLiveSessionToListener(liveNow, station.name, station.genre || 'Radio', req, res);
        return;
      }

      const freshStation = hostedStations.find((s) => s.id === station.id) || station;
      const rotation = buildAutoDjRotationList(freshStation).orderedTracks;

      // Scan up to one full pass for a track whose audio file exists on disk or in PostgreSQL
      let chosenTrack: HostedTrack | null = null;
      let chosenAudioPath: string | null = null;
      if (rotation.length > 0 && freshStation.autoDjEnabled) {
        for (let attempt = 0; attempt < rotation.length && !closed; attempt += 1) {
          const idx = (cursorIdx + attempt) % rotation.length;
          const candidate = rotation[idx];
          const audioPath = await ensureAudioFileMaterialized(candidate);
          if (audioPath) {
            chosenTrack = candidate;
            chosenAudioPath = audioPath;
            cursorIdx = (idx + 1) % rotation.length;
            if (attempt > 0) {
              seekOffsetSec = 0;
            }
            break;
          }
        }
      }

      if (!chosenTrack || !chosenAudioPath) {
        seekOffsetSec = 0;
        const ok = await streamStandbyMp3Slice();
        if (!ok && !closed) {
          await new Promise((r) => setTimeout(r, 400));
        }
        continue;
      }

      const startSec =
        seekOffsetSec > 0 && seekOffsetSec < Math.max(1, (chosenTrack.durationSec || 180) - 2)
          ? seekOffsetSec
          : 0;
      seekOffsetSec = 0;

      const streamedAnyBytes = await new Promise<boolean>((resolve) => {
        if (closed) {
          resolve(false);
          return;
        }
        let sentBytes = 0;
        const args = [
          '-hide_banner',
          '-loglevel',
          'error',
          '-re',
          ...(startSec > 0 ? ['-ss', String(startSec)] : []),
          '-i',
          chosenAudioPath,
          '-vn',
          '-ac',
          '2',
          '-ar',
          '44100',
          '-c:a',
          'libmp3lame',
          '-b:a',
          '192k',
          '-flush_packets',
          '1',
          '-f',
          'mp3',
          'pipe:1',
        ];
        const proc = spawn('ffmpeg', args, { stdio: ['pipe', 'pipe', 'pipe'] });
        currentProc = proc;

        proc.stdout.on('data', (chunk: Buffer) => {
          if (closed || res.writableEnded || !chunk || chunk.length === 0) return;
          sentBytes += chunk.length;
          try {
            res.write(chunk);
          } catch {
            closed = true;
          }
        });
        proc.stderr.on('data', () => {
          // Drain stderr so ffmpeg buffer never blocks
        });
        proc.once('error', () => {
          if (currentProc === proc) currentProc = null;
          resolve(sentBytes > 0);
        });
        proc.once('close', () => {
          if (currentProc === proc) currentProc = null;
          resolve(sentBytes > 0);
        });
      });

      if (!streamedAnyBytes && !closed) {
        await new Promise((r) => setTimeout(r, 400));
      }
    }

    if (!res.writableEnded) {
      res.end();
    }
  }

  app.get(
    [
      '/api/hosting/stations/:slug/stream',
      '/api/hosting/stations/:slug/stream.mp3',
      '/stream/:slug',
      '/stream/:slug/stream.mp3',
    ],
    async (req, res) => {
      await ensureHostedStationsLoadedFromDb();
      const rawSlug = String(req.params.slug || '').replace(/\.mp3$/i, '');
      const cleanSlug = sanitizeSafeId(rawSlug);
      const station = hostedStations.find(
        (s) => s.slug === cleanSlug || s.id === cleanSlug
      );
      if (!station) return res.status(404).json({ error: 'Station not found.' });

      const liveSession = getLiveSessionIfFresh(station.slug);
      if (liveSession) {
        streamLiveSessionToListener(liveSession, station.name, station.genre || 'Radio', req, res);
        return;
      }

      await streamAutoDjContinuouslyToListener(station, req, res);
    }
  );

  app.post('/api/hosting/stations/:slug/listen-ping', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    await ensureHostedStationsLoadedFromDb();
    const cleanSlug = sanitizeSafeId(req.params.slug);
    const station = hostedStations.find(
      (s) => s.slug === cleanSlug || s.id === cleanSlug
    );
    if (!station) return res.status(404).json({ error: 'Hosted station not found.' });

    const listenerSessionId = sanitizeSafeId(String(req.body?.sessionId || '')) || `ls-${crypto.randomBytes(5).toString('hex')}`;
    const addSec = Math.max(0, Math.min(120, Number(req.body?.deltaSec) || 15));
    const userAgent = String(req.headers['user-agent'] || '');
    const device = detectListenerDevice(userAgent);
    const headerCountry = String(
      req.headers['cf-ipcountry'] ||
        req.headers['x-vercel-ip-country'] ||
        req.body?.countryCode ||
        ''
    )
      .trim()
      .toUpperCase()
      .slice(0, 2);
    const countryCode = /^[A-Z]{2}$/.test(headerCountry) ? headerCountry : '';
    const nowIso = new Date().toISOString();

    const existing = station.sessions.find((s) => s.id === listenerSessionId);
    if (existing) {
      existing.lastPingIso = nowIso;
      existing.durationSec += addSec;
    } else {
      station.sessions.push({
        id: listenerSessionId,
        device,
        countryCode,
        startedAtIso: nowIso,
        lastPingIso: nowIso,
        durationSec: addSec,
      });
    }
    if (station.sessions.length > 500) {
      station.sessions = station.sessions.slice(-500);
    }
    await persistHostedStation(station);

    res.json({
      ok: true,
      sessionId: listenerSessionId,
      analytics: computeHostedAnalyticsSnapshot(station, Date.now()),
    });
  });

  app.get('/api/hosting/stations/:slug/analytics', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    await ensureHostedStationsLoadedFromDb();
    const cleanSlug = sanitizeSafeId(req.params.slug);
    const station = hostedStations.find(
      (s) => s.slug === cleanSlug || s.id === cleanSlug
    );
    if (!station) return res.status(404).json({ error: 'Hosted station not found.' });
    res.json({ analytics: computeHostedAnalyticsSnapshot(station, Date.now()) });
  });

  app.get(['/api/stream/live/:slug', '/api/stream/live/:slug.mp3'], async (req, res) => {
    await ensureHostedStationsLoadedFromDb();
    const rawSlug = String(req.params.slug || 'live').replace(/\.mp3$/i, '');
    const slug = rawSlug.replace(/[^a-zA-Z0-9_-]/g, '');
    const session = getLiveSessionIfFresh(slug);
    if (session) {
      streamLiveSessionToListener(session, session.stationName, '', req, res);
      return;
    }

    const matchedHosted =
      findHostedStationByAccessPoint(hostedStations, `/live/${slug}`) ||
      hostedStations.find((s) => s.slug === slug || s.id === slug) ||
      (slug === 'live' && hostedStations.length > 0 ? hostedStations[0] : undefined);

    if (matchedHosted) {
      await streamAutoDjContinuouslyToListener(matchedHosted, req, res);
      return;
    }

    // Keep public studio URLs responsive across Google, Safari, and web directories even before DJ connects
    const fallbackStation: HostedStation = {
      id: `studio-${slug || 'live'}`,
      slug: slug || 'live',
      name: 'GO Live on radio',
      tagline: '24/7 Live Studio Stream',
      genre: 'Music',
      createdAt: new Date().toISOString(),
      autoDjEnabled: true,
      autoDjEpochMs: Date.now(),
      isLiveDjActive: false,
      playlists: [],
      tracks: [],
      queueIds: [],
      sessions: [],
    };
    await streamAutoDjContinuouslyToListener(fallbackStation, req, res);
  });

  app.get('/api/stream/hls/:slug/playlist.m3u8', (req, res) => {
    const slug = String(req.params.slug || 'live').replace(/[^a-zA-Z0-9_-]/g, '');
    const sessionId = latestSlugSession.get(slug);
    const session = sessionId ? activeSessions.get(sessionId) : undefined;
    const chunks = session?.chunks.slice(-6) || [];
    const mediaSequence = chunks.length > 0 ? chunks[0].seq : 1;
    const lines = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-TARGETDURATION:2',
      `#EXT-X-MEDIA-SEQUENCE:${mediaSequence}`,
      ...chunks.flatMap((c) => [
        '#EXTINF:1.000,',
        `/api/stream/hls/${slug}/segment-${c.seq}.bin`,
      ]),
    ];
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.send(lines.join('\n'));
  });

  app.get('/api/stream/hls/:slug/segment-:seq.bin', (req, res) => {
    const slug = String(req.params.slug || 'live').replace(/[^a-zA-Z0-9_-]/g, '');
    const seq = Number(req.params.seq);
    const sessionId = latestSlugSession.get(slug);
    const session = sessionId ? activeSessions.get(sessionId) : undefined;
    const chunk = session?.chunks.find((c) => c.seq === seq);
    if (!chunk) {
      return res.status(404).end();
    }
    res.setHeader('Content-Type', session?.mimeType || 'audio/webm');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.send(chunk.data);
  });

  app.post('/api/rss/import', async (req, res) => {
    try {
      const { feedUrl, rawXml } = req.body ?? {};
      let xmlContent = typeof rawXml === 'string' ? rawXml.trim() : '';

      if (!xmlContent) {
        if (!feedUrl || typeof feedUrl !== 'string') {
          return res.status(400).json({ error: 'Provide an RSS feed URL or XML payload.' });
        }
        let parsedUrl: URL;
        try {
          parsedUrl = new URL(feedUrl.trim());
        } catch {
          return res.status(400).json({ error: 'Invalid RSS feed URL format.' });
        }
        if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
          return res.status(400).json({ error: 'Only HTTP and HTTPS RSS URLs are supported.' });
        }

        const rssHostError = await assertSafeExternalTarget(parsedUrl.hostname);
        if (rssHostError) {
          return res.status(400).json({ error: rssHostError });
        }

        const upstream = await fetch(parsedUrl.toString(), {
          headers: { 'User-Agent': 'GO-Live-On-Radio-RSS-Importer/1.0' },
          signal: AbortSignal.timeout(10000),
        });
        if (!upstream.ok) {
          return res.status(502).json({
            error: `Upstream RSS server returned HTTP ${upstream.status}.`,
          });
        }
        xmlContent = await upstream.text();
      }

      const episodes = parseRssEpisodesFromXml(xmlContent);
      if (episodes.length === 0) {
        return res.status(422).json({
          error: 'No <item> episodes found in the provided RSS XML feed.',
        });
      }
      return res.json({ episodes });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to fetch or parse RSS feed.';
      return res.status(500).json({ error: message });
    }
  });

  app.post('/api/ads-txt/verify', (req, res) => {
    const { domain, entries } = req.body ?? {};
    const cleanDomain = String(domain || '').trim();
    const rawEntries = String(entries || '').trim();
    if (!cleanDomain) {
      return res.status(400).json({ verified: false, error: 'Publisher domain is required.' });
    }
    const lines = rawEntries
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('#'));

    const invalid = lines.filter((line) => {
      const cols = line.split(',').map((c) => c.trim());
      return cols.length < 3 || !['DIRECT', 'RESELLER'].includes(cols[2].toUpperCase());
    });

    if (lines.length === 0 || invalid.length > 0) {
      return res.json({
        verified: false,
        checkedAt: new Date().toISOString(),
        message:
          lines.length === 0
            ? 'No valid ads.txt seller lines present.'
            : `${invalid.length} line(s) failed IAB ads.txt syntax validation.`,
      });
    }

    return res.json({
      verified: true,
      checkedAt: new Date().toISOString(),
      message: `Verified ${lines.length} authorized seller record(s) for ${cleanDomain}/ads.txt`,
    });
  });

  app.all('/api/*', (_req, res) => {
    return res.status(404).json({ error: 'API endpoint not found.' });
  });

  const httpServer = http.createServer(app);

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      if (fs.existsSync(distIndexPath)) {
        res.sendFile(distIndexPath);
      } else {
        res.status(503).send('Application build not found. Run npm run build.');
      }
    });
  }

  await ensureHostedStationsLoadedFromDb();

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`GO Live on radio server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
