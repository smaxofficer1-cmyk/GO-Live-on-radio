import assert from 'node:assert/strict';
import test from 'node:test';
import type { HostedStation, HostedTrack } from '../types/studio.ts';
import {
  buildAccessibleStationLinks,
  buildAutoDjRotationList,
  computeServerAutoDjPosition,
  isPrivateDevPreviewOrigin,
  normalizePublicOriginUrl,
  resolvePublicShareOrigin,
  validateRasterLogoBuffer,
} from './hostingLogic.ts';

function makeTrack(id: string, title: string, durationSec = 100, playlistId = 'pl-1'): HostedTrack {
  return {
    id,
    title,
    artist: 'Test Artist',
    durationSec,
    fileName: `${id}.mp3`,
    mimeType: 'audio/mpeg',
    playlistId,
    uploadedAt: '2026-12-01T00:00:00.000Z',
    sizeBytes: 1024,
  };
}

function makeStation(overrides: Partial<HostedStation> = {}): HostedStation {
  return {
    id: 'st-test-1',
    slug: 'test-fm',
    name: 'Test FM',
    tagline: 'Nonstop Music',
    genre: 'Afrobeats',
    logoUrl: '/api/hosting/stations/test-fm/logo?v=1',
    createdAt: '2026-12-01T00:00:00.000Z',
    autoDjEnabled: true,
    shuffleAudio: false,
    autoJinglesAfterThreeSongs: false,
    autoDjEpochMs: 1_000_000_000_000,
    isLiveDjActive: false,
    playlists: [
      {
        id: 'pl-1',
        name: 'default',
        isDefault: true,
        weight: 3,
        shuffle: false,
        enabled: true,
      },
    ],
    tracks: [
      makeTrack('tr-1', 'Song One', 60),
      makeTrack('tr-2', 'Song Two', 60),
      makeTrack('tr-3', 'Song Three', 60),
      makeTrack('tr-4', 'Song Four', 60),
    ],
    queueIds: [],
    sessions: [],
    ...overrides,
  };
}

test('validateRasterLogoBuffer accepts valid PNG, JPEG, WebP, GIF and rejects SVG or empty files', () => {
  const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
  assert.deepEqual(validateRasterLogoBuffer(pngHeader, 'image/png'), {
    valid: true,
    mimeType: 'image/png',
    ext: '.png',
  });

  const jpegHeader = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  assert.equal(validateRasterLogoBuffer(jpegHeader, 'image/jpeg').ext, '.jpg');

  const webpHeader = new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
  ]);
  assert.equal(validateRasterLogoBuffer(webpHeader, 'image/webp').ext, '.webp');

  const gifHeader = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
  assert.equal(validateRasterLogoBuffer(gifHeader, 'image/gif').ext, '.gif');

  const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  assert.equal(validateRasterLogoBuffer(svgBytes, 'image/svg+xml').valid, false);
  assert.equal(validateRasterLogoBuffer(new Uint8Array([]), 'image/png').valid, false);
});

test('computeServerAutoDjPosition plays continuously 24/7 while host is offline and propagates logoUrl', () => {
  const station = makeStation();
  const epoch = station.autoDjEpochMs;

  // 75 seconds after epoch -> inside Song Two at 15s
  const posMid = computeServerAutoDjPosition(station, epoch + 75_000, false);
  assert.equal(posMid.mode, 'autodj');
  assert.equal(posMid.currentTrack?.id, 'tr-2');
  assert.equal(posMid.nextTrack?.id, 'tr-3');
  assert.equal(posMid.elapsedSec, 15);
  assert.equal(posMid.logoUrl, '/api/hosting/stations/test-fm/logo?v=1');

  // 260 seconds after epoch (total loop 240s) -> seamlessly wrapped back to Song One at 20s
  const posLooped = computeServerAutoDjPosition(station, epoch + 260_000, false);
  assert.equal(posLooped.mode, 'autodj');
  assert.equal(posLooped.currentTrack?.id, 'tr-1');
  assert.equal(posLooped.elapsedSec, 20);
});

test('buildAutoDjRotationList honors queueIds and deterministic shuffleAudio', () => {
  const sequential = makeStation({ shuffleAudio: false });
  assert.deepEqual(
    buildAutoDjRotationList(sequential).orderedTracks.map((t) => t.id),
    ['tr-1', 'tr-2', 'tr-3', 'tr-4']
  );

  const shuffled = makeStation({ shuffleAudio: true, queueIds: ['tr-4'] });
  const resultIds = buildAutoDjRotationList(shuffled).orderedTracks.map((t) => t.id);
  assert.equal(resultIds[0], 'tr-4');
  assert.equal(new Set(resultIds).size, 4);
});

test('resolvePublicShareOrigin maps private ais-dev origins to public ais-pre Shared App URL and respects custom domains', () => {
  const devUrl = 'https://ais-dev-abc123.europe-west1.run.app';
  assert.equal(isPrivateDevPreviewOrigin(devUrl), true);
  assert.equal(
    resolvePublicShareOrigin(devUrl),
    'https://ais-pre-abc123.europe-west1.run.app'
  );

  // When running on localhost during dev, configured public origin maps ais-dev -> ais-pre
  assert.equal(
    resolvePublicShareOrigin('http://localhost:3000', devUrl),
    'https://ais-pre-abc123.europe-west1.run.app'
  );

  // Explicit custom domain overrides all defaults
  assert.equal(
    resolvePublicShareOrigin(devUrl, undefined, 'radio.mystation.fm/'),
    'https://radio.mystation.fm'
  );

  assert.equal(normalizePublicOriginUrl('ftp://bad.example.com'), '');
  assert.equal(isPrivateDevPreviewOrigin('https://ais-pre-abc123.europe-west1.run.app'), false);
});

test('buildAccessibleStationLinks produces browser, web directory .mp3, .m3u, and .pls URLs', () => {
  const links = buildAccessibleStationLinks(
    's-music-fm',
    'https://ais-pre-abc123.europe-west1.run.app/'
  );
  assert.equal(
    links.listenerPageUrl,
    'https://ais-pre-abc123.europe-west1.run.app/listen/s-music-fm'
  );
  assert.equal(
    links.websiteUrl,
    'https://ais-pre-abc123.europe-west1.run.app/listen/s-music-fm'
  );
  assert.equal(
    links.streamUrl,
    'https://ais-pre-abc123.europe-west1.run.app/api/hosting/stations/s-music-fm/stream.mp3'
  );
  assert.equal(
    links.legacyStreamUrl,
    'https://ais-pre-abc123.europe-west1.run.app/api/hosting/stations/s-music-fm/stream'
  );
  assert.equal(
    links.m3uUrl,
    'https://ais-pre-abc123.europe-west1.run.app/api/hosting/stations/s-music-fm/listen.m3u'
  );
  assert.equal(
    links.plsUrl,
    'https://ais-pre-abc123.europe-west1.run.app/api/hosting/stations/s-music-fm/listen.pls'
  );
});

