import assert from 'node:assert/strict';
import test from 'node:test';
import { INITIAL_STATIONS } from '../data/seedData.ts';
import type { HostedStation, HostedTrack, StationProfile, TrackItem } from '../types/studio.ts';
import {
  buildFirestoreStationPayloads,
  isLocalWorkspaceOwner,
  mapCloudDocToHostedStation,
  sanitizeHostedTracksForCloud,
  sanitizeStudioStationsForVault,
} from './stationPersistenceLogic.ts';

test('sanitizeHostedTracksForCloud and sanitizeStudioStationsForVault preserve unlimited (>250) uploaded songs', () => {
  const manyHostedTracks: HostedTrack[] = Array.from({ length: 260 }, (_, idx) => ({
    id: `ht-${idx + 1}`,
    title: `Track ${idx + 1}`,
    artist: 'DJ Unlimited',
    durationSec: 180,
    fileName: `ht-${idx + 1}.mp3`,
    mimeType: 'audio/mpeg',
    playlistId: 'pl-1',
    uploadedAt: '2026-12-01T00:00:00.000Z',
    sizeBytes: 2048,
  }));

  const sanitizedHosted = sanitizeHostedTracksForCloud(manyHostedTracks);
  assert.equal(sanitizedHosted.length, 260);
  assert.equal(sanitizedHosted[259].title, 'Track 260');

  const manyStudioTracks: TrackItem[] = Array.from({ length: 260 }, (_, idx) => ({
    id: `tr-${idx + 1}`,
    title: `Studio Song ${idx + 1}`,
    artist: 'Creator',
    album: 'AutoDJ Vault',
    bpm: 120,
    genre: 'Radio',
    plays: 0,
    durationSec: 180,
    playlistId: INITIAL_STATIONS[0].playlists[0].id,
    waveformSeed: idx + 1,
  }));
  const studioProfile: StationProfile = {
    ...INITIAL_STATIONS[0],
    tracks: manyStudioTracks,
    upNextIds: manyStudioTracks.map((t) => t.id),
  };

  const sanitizedStudio = sanitizeStudioStationsForVault([studioProfile]);
  assert.equal(sanitizedStudio[0].tracks.length, 260);
  assert.equal(sanitizedStudio[0].upNextIds.length, 260);
});

test('buildFirestoreStationPayloads and mapCloudDocToHostedStation preserve logoUrl and AutoDJ settings', () => {
  const station: HostedStation = {
    id: 'st-abc',
    slug: 'abc-radio',
    name: 'ABC Radio',
    tagline: 'Live & 24/7',
    genre: 'Gospel',
    logoUrl: '/api/hosting/stations/abc-radio/logo?v=123',
    createdAt: '2026-12-01T00:00:00.000Z',
    ownerUserId: 'usr-1',
    ownerLabel: 'Host User',
    autoDjEnabled: true,
    shuffleAudio: true,
    autoJinglesAfterThreeSongs: true,
    autoDjEpochMs: 1_700_000_000_000,
    isLiveDjActive: false,
    playlists: [],
    tracks: [],
    queueIds: [],
    sessions: [],
  };

  const { hostedPayload } = buildFirestoreStationPayloads('usr-1', station);
  const mapped = mapCloudDocToHostedStation(hostedPayload);

  assert.ok(mapped);
  assert.equal(mapped.logoUrl, '/api/hosting/stations/abc-radio/logo?v=123');
  assert.equal(mapped.shuffleAudio, true);
  assert.equal(mapped.autoJinglesAfterThreeSongs, true);
});

test('isLocalWorkspaceOwner keeps free open studio and offline local studios off authenticated cloud routes', () => {
  assert.equal(isLocalWorkspaceOwner('local-free-studio'), true);
  assert.equal(isLocalWorkspaceOwner('local-offline-studio'), true);
  assert.equal(isLocalWorkspaceOwner(''), true);
  assert.equal(isLocalWorkspaceOwner(null), true);
  assert.equal(isLocalWorkspaceOwner('usr-cloud-123'), false);
});
