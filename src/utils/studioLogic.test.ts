import test from 'node:test';
import assert from 'node:assert/strict';
import {
  advanceAutoDjJingleTracker,
  buildAutoDjM3uPlaylist,
  buildPublicStreamUrls,
  buildWidgetEmbedCode,
  calculateCampaignRevenue,
  calculateTotalAdMetrics,
  evaluateGeoAccess,
  findActiveScheduledShow,
  formatDuration,
  getAutoDjStreamState,
  getLoadedJingles,
  hasScheduleConflict,
  inferAudioMimeType,
  pickNextTrackIndex,
  validateAdsTxtContent,
  validateGeoIpRuleInput,
} from './studioLogic';
import { extractRmsPeaksFromInt16, renderSynthTrackWavBuffer } from './synthTrackGenerator';
import type { EncoderConfig, GeoIpRule, Playlist, ScheduledShow, TrackItem } from '../types/studio';

test('formatDuration formats mm:ss and hh:mm:ss cleanly', () => {
  assert.equal(formatDuration(65), '01:05');
  assert.equal(formatDuration(3661), '1:01:01');
  assert.equal(formatDuration(-4), '00:00');
});

test('buildPublicStreamUrls generates Icecast and Shoutcast URLs accurately', () => {
  const icecast: EncoderConfig = {
    protocol: 'Icecast',
    serverAddress: 'ingest.goliveonradio.fm',
    port: 8000,
    mountPoint: '/lagos-live.mp3',
    username: 'source',
    password: 'secret',
    bitrateKbps: 192,
    codec: 'MP3',
    bufferSize: 2048,
    channels: 2,
    sampleRate: 44100,
    publicDirectory: true,
  };
  const urls = buildPublicStreamUrls(icecast);
  assert.equal(urls.directUrl, 'https://ingest.goliveonradio.fm:8000/lagos-live.mp3');
  assert.equal(urls.hlsUrl, 'https://ingest.goliveonradio.fm/hls/lagos-live/playlist.m3u8');

  const shoutcast: EncoderConfig = {
    ...icecast,
    protocol: 'Shoutcast',
    port: 8040,
  };
  const scUrls = buildPublicStreamUrls(shoutcast);
  assert.equal(scUrls.directUrl, 'https://ingest.goliveonradio.fm:8040/;stream.mp3');
});

test('validateGeoIpRuleInput validates ISO countries, IPv4, and CIDR ranges', () => {
  assert.deepEqual(validateGeoIpRuleInput('country', 'ng'), {
    valid: true,
    normalized: 'NG',
  });
  assert.equal(validateGeoIpRuleInput('country', 'Nigeria').valid, false);
  assert.equal(validateGeoIpRuleInput('ip', '102.89.33.14').valid, true);
  assert.equal(validateGeoIpRuleInput('ip', '999.10.1.1').valid, false);
  assert.equal(validateGeoIpRuleInput('cidr', '102.89.0.0/16').valid, true);
  assert.equal(validateGeoIpRuleInput('cidr', '102.89.0.0/40').valid, false);
});

test('evaluateGeoAccess enforces blocklist and allowlist modes', () => {
  const rules: GeoIpRule[] = [
    {
      id: 'r1',
      kind: 'country',
      value: 'NG',
      label: 'Nigeria',
      action: 'allow',
      enabled: true,
      createdAt: '2026-11-01',
    },
    {
      id: 'r2',
      kind: 'ip',
      value: '198.51.100.42',
      label: 'Abuse Scraper',
      action: 'block',
      enabled: true,
      createdAt: '2026-11-01',
    },
  ];

  assert.equal(evaluateGeoAccess('NG', '102.89.1.5', 'allowlist', rules).allowed, true);
  assert.equal(evaluateGeoAccess('DE', '80.10.1.5', 'allowlist', rules).allowed, false);
  assert.equal(evaluateGeoAccess('US', '198.51.100.42', 'blocklist', rules).allowed, false);
  assert.equal(evaluateGeoAccess('US', '198.51.100.10', 'blocklist', rules).allowed, true);
});

test('schedule helpers match overnight wrap-around shows and detect conflicts', () => {
  const shows: ScheduledShow[] = [
    {
      id: 's1',
      title: 'Overnight Afrobeats AutoDJ',
      host: 'AutoDJ',
      days: ['Mon', 'Tue'],
      startTime: '22:00',
      endTime: '02:00',
      playlistId: 'p1',
      autoDjFallback: true,
      recordBroadcast: false,
    },
  ];

  assert.equal(findActiveScheduledShow(shows, 'Mon', '23:30')?.id, 's1');
  assert.equal(findActiveScheduledShow(shows, 'Mon', '01:15')?.id, 's1');
  assert.equal(findActiveScheduledShow(shows, 'Mon', '12:00'), null);

  assert.equal(
    hasScheduleConflict(shows, { days: ['Tue'], startTime: '23:00', endTime: '00:30' }),
    true
  );
  assert.equal(
    hasScheduleConflict(shows, { days: ['Wed'], startTime: '23:00', endTime: '00:30' }),
    false
  );
});

test('validateAdsTxtContent parses DIRECT and RESELLER declarations accurately', () => {
  const validText = [
    '# GO Live on radio Verified Ad Sellers',
    'tritondigital.com, pub-99201, DIRECT, f5ab79cb980f11d1',
    'adswizz.com, aw-44821, RESELLER',
  ].join('\n');

  const res = validateAdsTxtContent(validText);
  assert.equal(res.validLines, 2);
  assert.equal(res.errors.length, 0);
  assert.equal(res.hasDirectSeller, true);

  const badRes = validateAdsTxtContent('invalid-line-without-commas');
  assert.equal(badRes.validLines, 0);
  assert.equal(badRes.errors.length, 1);
});

test('ad revenue calculations respect budget caps and compute blended CPM', () => {
  const c1 = {
    id: 'a1',
    name: 'Lagos Fintech Pre-Roll',
    advertiser: 'Paystack Merchant',
    targetRegions: ['NG', 'GH'],
    placement: 'Pre-Roll' as const,
    cpmUsd: 12,
    budgetUsd: 500,
    impressions: 25000,
    spotDurationSec: 15 as const,
    status: 'Active' as const,
  };
  assert.equal(calculateCampaignRevenue(c1), 300);

  const metrics = calculateTotalAdMetrics([c1]);
  assert.equal(metrics.totalRevenueUsd, 300);
  assert.equal(metrics.blendedCpm, 12);
});

test('buildWidgetEmbedCode returns iframe and script tags with station configuration', () => {
  const embed = buildWidgetEmbedCode(
    {
      id: 'wazobia',
      name: 'Wazobia Diaspora FM',
      encoder: {
        protocol: 'Icecast',
        serverAddress: 'stream.goliveonradio.fm',
        port: 8000,
        mountPoint: '/wazobia.mp3',
        username: 'source',
        password: 'pw',
        bitrateKbps: 192,
        codec: 'MP3',
        bufferSize: 2048,
        channels: 2,
        sampleRate: 44100,
        publicDirectory: true,
      },
    },
    {
      theme: 'dark',
      layout: 'compact-bar',
      accentColor: '#D97706',
      showNowPlaying: true,
      showRequestButton: true,
      autoplayOnLoad: false,
      customTitle: 'Wazobia Live Player',
    }
  );
  assert.match(embed.iframeHtml, /height="88"/);
  assert.match(embed.iframeHtml, /Wazobia Live Player/);
  assert.match(embed.scriptHtml, /golive-player-wazobia/);
});

test('advance date bookings override recurring shows and detect weekday conflicts', () => {
  const shows: ScheduledShow[] = [
    {
      id: 'rec-1',
      title: 'Daily Rotation',
      host: 'AutoDJ',
      days: ['Sat'],
      startTime: '20:00',
      endTime: '22:00',
      playlistId: 'pl-1',
      autoDjFallback: true,
      recordBroadcast: false,
    },
    {
      id: 'adv-1',
      title: 'Guest Vinyl Special',
      host: 'DJ Maya',
      days: ['Sun'],
      scheduledDate: '2026-11-29',
      startTime: '20:00',
      endTime: '22:00',
      playlistId: 'pl-2',
      autoDjFallback: true,
      recordBroadcast: true,
    },
  ];

  // 2026-11-29 is a Sunday; should return the advance date show
  assert.equal(findActiveScheduledShow(shows, 'Sun', '21:00', '2026-11-29')?.id, 'adv-1');
  // On 2026-11-28 (Saturday), matches Sat recurring show
  assert.equal(findActiveScheduledShow(shows, 'Sat', '21:00', '2026-11-28')?.id, 'rec-1');
  // Conflict check catches Saturday date overlapping Sat recurring show
  assert.equal(
    hasScheduleConflict(shows, {
      days: ['Sat'],
      scheduledDate: '2026-11-28',
      startTime: '21:00',
      endTime: '23:00',
    }),
    true
  );
});

test('buildAutoDjM3uPlaylist exports AzuraCast EXTM3U tracks and getAutoDjStreamState reflects off-air continuous stream', () => {
  const playlist: Playlist = {
    id: 'pl-indie',
    name: 'Overnight Ambient',
    type: 'Overnight AutoDJ',
    weight: 5,
    shuffle: true,
    crossfadeSec: 6,
  };
  const tracks: TrackItem[] = [
    {
      id: 't1',
      title: 'Velvet Analog Tape',
      artist: 'Sadeeq',
      album: 'Late Night',
      durationSec: 280,
      bpm: 118,
      genre: 'House',
      playlistId: 'pl-indie',
      plays: 10,
    },
  ];

  const m3u = buildAutoDjM3uPlaylist('Midnight Groove Radio', playlist, tracks);
  assert.match(m3u, /#EXTM3U/);
  assert.match(m3u, /#EXTINF:280,Sadeeq - Velvet Analog Tape/);

  const continuous = getAutoDjStreamState({
    isLiveOnAir: false,
    autoDjEnabled: true,
    automationEngine: 'AzuraCast Bridge',
    encoder: {
      protocol: 'Icecast',
      serverAddress: 'eu-ingest.goliveonradio.fm',
      port: 8010,
      mountPoint: '/live',
      username: 'source',
      password: 'pw',
      bitrateKbps: 320,
      codec: 'MP3',
      bufferSize: 4096,
      channels: 2,
      sampleRate: 48000,
      publicDirectory: true,
    },
  });
  assert.equal(continuous.mode, 'autodj-continuous');
  assert.match(continuous.badgeLabel, /AUTODJ 24\/7/);
});

test('pickNextTrackIndex prioritizes Up Next queue before advancing sequentially', () => {
  const tracks: TrackItem[] = [
    { id: 't1', title: 'A', artist: 'X', album: '', durationSec: 120, bpm: 100, genre: 'Pop', playlistId: 'p1', plays: 0 },
    { id: 't2', title: 'B', artist: 'Y', album: '', durationSec: 120, bpm: 100, genre: 'Pop', playlistId: 'p1', plays: 0 },
    { id: 't3', title: 'C', artist: 'Z', album: '', durationSec: 120, bpm: 100, genre: 'Pop', playlistId: 'p1', plays: 0 },
  ];

  const first = pickNextTrackIndex({ tracks, currentTrackIndex: 0, upNextIds: ['t3', 't2'] });
  assert.equal(first.nextIndex, 2);
  assert.deepEqual(first.remainingUpNextIds, ['t2']);

  const wrap = pickNextTrackIndex({ tracks, currentTrackIndex: 2, upNextIds: [] });
  assert.equal(wrap.nextIndex, 0);
  assert.deepEqual(wrap.remainingUpNextIds, []);
});

test('renderSynthTrackWavBuffer generates valid RIFF WAVE PCM audio buffer', () => {
  const bytes = renderSynthTrackWavBuffer({
    id: 'tr-1',
    bpm: 108,
    genre: 'Afrobeats',
    durationSec: 180,
  });
  const header = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  const wave = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
  assert.equal(header, 'RIFF');
  assert.equal(wave, 'WAVE');
  assert.ok(bytes.byteLength > 44000);

  const pcm = new Int16Array(bytes.buffer, 44, Math.floor((bytes.byteLength - 44) / 2));
  const peaks = extractRmsPeaksFromInt16(pcm, 22050, 20);
  assert.ok(peaks.length > 50);
  assert.ok(Math.max(...peaks) > 0.1);
});

test('inferAudioMimeType normalizes missing Android audio MIME types from extensions', () => {
  assert.equal(inferAudioMimeType('afrobeats-mix.mp3', ''), 'audio/mpeg');
  assert.equal(inferAudioMimeType('voice_note.m4a', 'application/octet-stream'), 'audio/mp4');
  assert.equal(inferAudioMimeType('studio.wav', ''), 'audio/wav');
  assert.equal(inferAudioMimeType('track.flac', ''), 'audio/flac');
  assert.equal(inferAudioMimeType('song.ogg', 'audio/ogg'), 'audio/ogg');
});

test('validateBroadcastServerInput blocks private SSRF hosts, invalid ports, and supports studio-relay', async () => {
  const { validateBroadcastServerInput, isPrivateOrMetadataHost } = await import('./studioLogic');

  assert.equal(isPrivateOrMetadataHost('127.0.0.1'), true);
  assert.equal(isPrivateOrMetadataHost('169.254.169.254'), true);
  assert.equal(isPrivateOrMetadataHost('192.168.1.10'), true);
  assert.equal(isPrivateOrMetadataHost('link.zeno.fm'), false);

  const localBlocked = validateBroadcastServerInput({
    protocol: 'Icecast',
    mode: 'external',
    serverAddress: '127.0.0.1',
    port: 8000,
    mountPoint: '/live',
  });
  assert.equal(localBlocked.valid, false);

  const validExternal = validateBroadcastServerInput({
    protocol: 'Icecast',
    mode: 'external',
    serverAddress: 'https://link.zeno.fm/foo',
    port: 80,
    mountPoint: 'tzgxpw2cprhvv',
  });
  assert.equal(validExternal.valid, true);
  assert.equal(validExternal.host, 'link.zeno.fm');
  assert.equal(validExternal.mountPoint, '/tzgxpw2cprhvv');

  const validRelay = validateBroadcastServerInput({
    protocol: 'HLS Ingest',
    mode: 'studio-relay',
    serverAddress: '',
    port: 8443,
    mountPoint: '/live',
  });
  assert.equal(validRelay.valid, true);
  assert.equal(validRelay.host, 'studio-relay');

  const relayUrls = buildPublicStreamUrls(
    {
      protocol: 'HLS Ingest',
      mode: 'studio-relay',
      serverAddress: 'studio.goliveonradio.fm',
      port: 8443,
      mountPoint: '/wazobia',
      username: 'source',
      password: 'pw',
      bitrateKbps: 192,
      codec: 'MP3',
      bufferSize: 2048,
      channels: 2,
      sampleRate: 44100,
      publicDirectory: true,
    },
    'https://radio.example.com'
  );
  assert.equal(relayUrls.directUrl, 'https://radio.example.com/api/stream/live/wazobia');
  assert.equal(relayUrls.hlsUrl, 'https://radio.example.com/api/stream/hls/wazobia/playlist.m3u8');
});

test('formatLiveMetadataSong, computeReconnectDelayMs, and mapCodecToContentType behave cleanly', async () => {
  const {
    computeReconnectDelayMs,
    formatLiveMetadataSong,
    mapCodecToContentType,
  } = await import('./studioLogic');

  assert.equal(formatLiveMetadataSong('Essence', 'Wizkid'), 'Wizkid - Essence');
  assert.equal(formatLiveMetadataSong('Morning News\nShow', ''), 'Morning News Show');
  assert.equal(computeReconnectDelayMs(0), 1500);
  assert.equal(computeReconnectDelayMs(2), 6000);
  assert.equal(computeReconnectDelayMs(10), 24000);
  assert.equal(mapCodecToContentType('Ogg Vorbis'), 'audio/ogg');
  assert.equal(mapCodecToContentType('Opus'), 'audio/ogg');
  assert.equal(mapCodecToContentType('AAC+'), 'audio/aacp');
  assert.equal(mapCodecToContentType('MP3'), 'audio/mpeg');
});

test('parseExternalServerString extracts host, port, mountPath, and TLS flag from pasted URLs', async () => {
  const { parseExternalServerString, validateBroadcastServerInput } = await import('./studioLogic');

  assert.deepEqual(parseExternalServerString('https://stream.radio.co:8443/s88a12/live'), {
    host: 'stream.radio.co',
    port: 8443,
    mountPath: '/s88a12/live',
    useTls: true,
  });

  assert.deepEqual(parseExternalServerString('source:secret@link.zeno.fm:80/tzgxpw2cprhvv/source'), {
    host: 'link.zeno.fm',
    port: 80,
    mountPath: '/tzgxpw2cprhvv/source',
    useTls: undefined,
  });

  assert.deepEqual(parseExternalServerString('[2001:db8::1]:8000/autodj'), {
    host: '2001:db8::1',
    port: 8000,
    mountPath: '/autodj',
    useTls: undefined,
  });

  const zenoValidation = validateBroadcastServerInput({
    protocol: 'Icecast',
    mode: 'external',
    serverAddress: 'link.zeno.fm:80',
    port: 80,
    mountPoint: 'tzgxpw2cprhvv/source',
  });
  assert.equal(zenoValidation.valid, true);
  assert.equal(zenoValidation.host, 'link.zeno.fm');
  assert.equal(zenoValidation.port, 80);
  assert.equal(zenoValidation.mountPoint, '/tzgxpw2cprhvv/source');
  assert.equal(zenoValidation.useTls, false);

  const explicitTls = validateBroadcastServerInput({
    protocol: 'Icecast',
    mode: 'external',
    useTls: true,
    serverAddress: 'caster.centova.example',
    port: 8000,
    mountPoint: '/stream',
  });
  assert.equal(explicitTls.valid, true);
  assert.equal(explicitTls.useTls, true);

  const zenoOverDefaultPort = validateBroadcastServerInput({
    protocol: 'Icecast',
    mode: 'external',
    serverAddress: 'link.zeno.fm:80/tzgxpw2cprhvv/source',
    port: 8000,
    mountPoint: '/live',
  });
  assert.equal(zenoOverDefaultPort.valid, true);
  assert.equal(zenoOverDefaultPort.port, 80);
  assert.equal(zenoOverDefaultPort.mountPoint, '/tzgxpw2cprhvv/source');

  const { resolveUseTlsAfterPortChange } = await import('./studioLogic');
  assert.equal(resolveUseTlsAfterPortChange(80, true), undefined);
  assert.equal(resolveUseTlsAfterPortChange(8000, true), undefined);
  assert.equal(resolveUseTlsAfterPortChange(443, false), undefined);
  assert.equal(resolveUseTlsAfterPortChange(443, true), true);
  assert.equal(resolveUseTlsAfterPortChange(80, false), false);
});

test('pickNextTrackIndex shuffles audio without repeating current track when shuffleAudio is enabled', () => {
  const tracks: TrackItem[] = [
    { id: 't1', title: 'One', artist: 'A', album: '', durationSec: 120, bpm: 100, genre: 'Pop', playlistId: 'p1', plays: 0 },
    { id: 't2', title: 'Two', artist: 'B', album: '', durationSec: 120, bpm: 100, genre: 'Pop', playlistId: 'p1', plays: 0 },
    { id: 't3', title: 'Three', artist: 'C', album: '', durationSec: 120, bpm: 100, genre: 'Pop', playlistId: 'p1', plays: 0 },
  ];

  // With currentTrackIndex=0, candidate indices are [1, 2]. rng=0 -> index 1; rng=0.9 -> index 2
  const pickA = pickNextTrackIndex(
    { tracks, currentTrackIndex: 0, upNextIds: [], shuffleAudio: true },
    () => 0
  );
  assert.equal(pickA.nextIndex, 1);

  const pickB = pickNextTrackIndex(
    { tracks, currentTrackIndex: 0, upNextIds: [], shuffleAudio: true },
    () => 0.9
  );
  assert.equal(pickB.nextIndex, 2);

  // Manual queue override still plays before random shuffle
  const queued = pickNextTrackIndex(
    { tracks, currentTrackIndex: 0, upNextIds: ['t2'], shuffleAudio: true },
    () => 0.9
  );
  assert.equal(queued.nextIndex, 1);
  assert.deepEqual(queued.remainingUpNextIds, []);
});

test('advanceAutoDjJingleTracker plays loaded jingles after every 3 songs completed', () => {
  const pads = [
    { id: 'jingle-1', label: 'Default Unloaded Pad' },
    { id: 'jingle-custom-1', label: 'Station ID Drop', audioUrl: 'blob:jingle-1', isCustom: true },
    { id: 'jingle-custom-2', label: 'Top Of Hour Sting', audioUrl: 'blob:jingle-2', isCustom: true },
  ];
  const loaded = getLoadedJingles(pads);
  assert.equal(loaded.length, 2);

  // Disabled state never fires a jingle
  const off = advanceAutoDjJingleTracker({
    songsCompletedSinceJingle: 2,
    nextJingleCursor: 0,
    enabled: false,
    intervalSongs: 3,
    loadedJingles: loaded,
  });
  assert.equal(off.jingleToPlay, null);
  assert.equal(off.nextSongsCompleted, 0);

  // Song 1 -> count 1, no jingle
  const s1 = advanceAutoDjJingleTracker({
    songsCompletedSinceJingle: 0,
    nextJingleCursor: 0,
    enabled: true,
    intervalSongs: 3,
    loadedJingles: loaded,
  });
  assert.equal(s1.nextSongsCompleted, 1);
  assert.equal(s1.jingleToPlay, null);

  // Song 2 -> count 2, no jingle
  const s2 = advanceAutoDjJingleTracker({
    songsCompletedSinceJingle: s1.nextSongsCompleted,
    nextJingleCursor: s1.nextJingleCursor,
    enabled: true,
    intervalSongs: 3,
    loadedJingles: loaded,
  });
  assert.equal(s2.nextSongsCompleted, 2);
  assert.equal(s2.jingleToPlay, null);

  // Song 3 -> plays 1st loaded jingle, resets song count to 0, advances cursor to 1
  const s3 = advanceAutoDjJingleTracker({
    songsCompletedSinceJingle: s2.nextSongsCompleted,
    nextJingleCursor: s2.nextJingleCursor,
    enabled: true,
    intervalSongs: 3,
    loadedJingles: loaded,
  });
  assert.equal(s3.nextSongsCompleted, 0);
  assert.equal(s3.jingleToPlay?.id, 'jingle-custom-1');
  assert.equal(s3.nextJingleCursor, 1);

  // Songs 4, 5, 6 -> plays 2nd loaded jingle on song 6
  const s4 = advanceAutoDjJingleTracker({
    songsCompletedSinceJingle: s3.nextSongsCompleted,
    nextJingleCursor: s3.nextJingleCursor,
    enabled: true,
    intervalSongs: 3,
    loadedJingles: loaded,
  });
  const s5 = advanceAutoDjJingleTracker({
    songsCompletedSinceJingle: s4.nextSongsCompleted,
    nextJingleCursor: s4.nextJingleCursor,
    enabled: true,
    intervalSongs: 3,
    loadedJingles: loaded,
  });
  const s6 = advanceAutoDjJingleTracker({
    songsCompletedSinceJingle: s5.nextSongsCompleted,
    nextJingleCursor: s5.nextJingleCursor,
    enabled: true,
    intervalSongs: 3,
    loadedJingles: loaded,
  });
  assert.equal(s6.nextSongsCompleted, 0);
  assert.equal(s6.jingleToPlay?.id, 'jingle-custom-2');
  assert.equal(s6.nextJingleCursor, 0);
});



