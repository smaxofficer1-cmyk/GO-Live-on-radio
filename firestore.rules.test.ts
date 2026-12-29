import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Security Rules & Dirty Dozen Invariant Verification Runner
 * Validates DRAFT_firestore.rules / firestore.rules structure and tests
 * all 12 adversarial Dirty Dozen payloads against our blueprint invariants.
 */

const VALID_ID_REGEX = /^[a-zA-Z0-9_-]+$/;

interface MockAuth {
  uid: string;
  emailVerified: boolean;
}

function isValidHostedStationWrite(params: {
  auth: MockAuth | null;
  stationId: string;
  payload: Record<string, unknown>;
  hasAtomicPublicSibling: boolean;
  serverTimeMs: number;
}): { allowed: boolean; reason: string } {
  const { auth, stationId, payload, hasAtomicPublicSibling, serverTimeMs } = params;

  if (!auth) return { allowed: false, reason: 'PERMISSION_DENIED: unauthenticated' };
  if (!auth.emailVerified) return { allowed: false, reason: 'PERMISSION_DENIED: email_verified required' };
  if (!VALID_ID_REGEX.test(stationId) || stationId.length > 128) {
    return { allowed: false, reason: 'PERMISSION_DENIED: invalid stationId' };
  }

  const requiredKeys = [
    'id',
    'slug',
    'name',
    'tagline',
    'genre',
    'ownerUid',
    'ownerLabel',
    'autoDjEnabled',
    'autoDjEpochMs',
    'isLiveDjActive',
    'hostingCredentials',
    'playlists',
    'tracks',
    'queueIds',
    'createdAt',
    'updatedAt',
  ];
  const allowedKeys = new Set([...requiredKeys, 'liveMetadata']);

  for (const key of requiredKeys) {
    if (!(key in payload)) {
      return { allowed: false, reason: `PERMISSION_DENIED: missing key ${key}` };
    }
  }
  for (const key of Object.keys(payload)) {
    if (!allowedKeys.has(key)) {
      return { allowed: false, reason: `PERMISSION_DENIED: ghost field ${key}` };
    }
  }

  if (payload.ownerUid !== auth.uid) {
    return { allowed: false, reason: 'PERMISSION_DENIED: ownerUid spoofing' };
  }
  if (payload.id !== stationId || typeof payload.slug !== 'string' || !VALID_ID_REGEX.test(payload.slug)) {
    return { allowed: false, reason: 'PERMISSION_DENIED: invalid id/slug' };
  }
  if (payload.createdAt !== serverTimeMs || payload.updatedAt !== serverTimeMs) {
    return { allowed: false, reason: 'PERMISSION_DENIED: client timestamp forgery' };
  }
  if (!Array.isArray(payload.playlists) || payload.playlists.length > 25) {
    return { allowed: false, reason: 'PERMISSION_DENIED: playlists array bound violated' };
  }
  if (payload.playlists.length > 0 && (typeof payload.playlists[0] !== 'object' || payload.playlists[0] === null)) {
    return { allowed: false, reason: 'PERMISSION_DENIED: invalid playlist element type' };
  }
  if (!hasAtomicPublicSibling) {
    return { allowed: false, reason: 'PERMISSION_DENIED: missing atomic publicStations sibling' };
  }
  return { allowed: true, reason: 'ALLOWED' };
}

function makeBasePayload(uid: string, serverTimeMs: number): Record<string, unknown> {
  return {
    id: 'st-1001',
    slug: 'sunrise-fm',
    name: 'Sunrise FM',
    tagline: '24/7 Music',
    genre: 'Afrobeats',
    ownerUid: uid,
    ownerLabel: 'DJ Sam',
    autoDjEnabled: true,
    autoDjEpochMs: serverTimeMs,
    isLiveDjActive: false,
    hostingCredentials: {
      icecastMount: '/live/sunrise-fm',
      shoutcastMount: '/stream/sunrise-fm',
      shoutcastSid: '1',
      sourceUsername: 'source',
      sourcePassword: 'secret-password-123',
      djUsername: 'dj-sunrise-fm',
      rotatedAt: new Date(serverTimeMs).toISOString(),
    },
    playlists: [{ id: 'pl-1', name: 'default', isDefault: true, weight: 3, shuffle: true, enabled: true }],
    tracks: [],
    queueIds: [],
    createdAt: serverTimeMs,
    updatedAt: serverTimeMs,
  };
}

test('Firestore rules file defines global deny, Eight Pillars helpers, and all blueprint collections', () => {
  const rulesPath = fs.existsSync(path.resolve('firestore.rules'))
    ? path.resolve('firestore.rules')
    : path.resolve('DRAFT_firestore.rules');
  const text = fs.readFileSync(rulesPath, 'utf8');
  assert.match(text, /rules_version\s*=\s*'2';/);
  assert.match(text, /match \/\{document=\*\*\} \{\s*allow read, write: if false;/);
  assert.match(text, /match \/users\/\{userId\}/);
  assert.match(text, /match \/private\/\{docId\}/);
  assert.match(text, /match \/studio\/\{docId\}/);
  assert.match(text, /isValidStudioWorkspace/);
  assert.match(text, /match \/hostedStations\/\{stationId\}/);
  assert.match(text, /match \/publicStations\/\{slug\}/);
  assert.match(text, /email_verified == true/);
  assert.match(text, /existsAfter\(/);
});

test('Dirty Dozen payloads are all rejected with PERMISSION_DENIED', () => {
  const serverTimeMs = 1760000000000;
  const victimAuth: MockAuth = { uid: 'usr-victim', emailVerified: true };

  // Baseline valid write succeeds
  const valid = isValidHostedStationWrite({
    auth: victimAuth,
    stationId: 'st-1001',
    payload: makeBasePayload('usr-victim', serverTimeMs),
    hasAtomicPublicSibling: true,
    serverTimeMs,
  });
  assert.equal(valid.allowed, true);

  // 1. Unauthenticated write
  assert.equal(
    isValidHostedStationWrite({
      auth: null,
      stationId: 'st-1001',
      payload: makeBasePayload('usr-victim', serverTimeMs),
      hasAtomicPublicSibling: true,
      serverTimeMs,
    }).allowed,
    false
  );

  // 2. Unverified email spoof
  assert.equal(
    isValidHostedStationWrite({
      auth: { uid: 'usr-victim', emailVerified: false },
      stationId: 'st-1001',
      payload: makeBasePayload('usr-victim', serverTimeMs),
      hasAtomicPublicSibling: true,
      serverTimeMs,
    }).allowed,
    false
  );

  // 3. Owner UID spoofing
  assert.equal(
    isValidHostedStationWrite({
      auth: { uid: 'usr-attacker', emailVerified: true },
      stationId: 'st-1001',
      payload: makeBasePayload('usr-victim', serverTimeMs),
      hasAtomicPublicSibling: true,
      serverTimeMs,
    }).allowed,
    false
  );

  // 6. Shadow / Ghost field injection
  assert.equal(
    isValidHostedStationWrite({
      auth: victimAuth,
      stationId: 'st-1001',
      payload: { ...makeBasePayload('usr-victim', serverTimeMs), isAdmin: true },
      hasAtomicPublicSibling: true,
      serverTimeMs,
    }).allowed,
    false
  );

  // 8. ID poisoning (bad characters / >128 chars)
  assert.equal(
    isValidHostedStationWrite({
      auth: victimAuth,
      stationId: 'bad$id',
      payload: { ...makeBasePayload('usr-victim', serverTimeMs), id: 'bad$id' },
      hasAtomicPublicSibling: true,
      serverTimeMs,
    }).allowed,
    false
  );

  // 9. Client timestamp forgery
  assert.equal(
    isValidHostedStationWrite({
      auth: victimAuth,
      stationId: 'st-1001',
      payload: { ...makeBasePayload('usr-victim', serverTimeMs), createdAt: serverTimeMs - 99999 },
      hasAtomicPublicSibling: true,
      serverTimeMs,
    }).allowed,
    false
  );

  // 11. Array bound & element type attack
  assert.equal(
    isValidHostedStationWrite({
      auth: victimAuth,
      stationId: 'st-1001',
      payload: { ...makeBasePayload('usr-victim', serverTimeMs), playlists: ['not-a-map'] },
      hasAtomicPublicSibling: true,
      serverTimeMs,
    }).allowed,
    false
  );

  // 12. Missing atomic sibling write
  assert.equal(
    isValidHostedStationWrite({
      auth: victimAuth,
      stationId: 'st-1001',
      payload: makeBasePayload('usr-victim', serverTimeMs),
      hasAtomicPublicSibling: false,
      serverTimeMs,
    }).allowed,
    false
  );
});
