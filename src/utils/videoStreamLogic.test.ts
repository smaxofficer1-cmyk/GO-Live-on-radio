import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildActiveVideoDestinations,
  createDefaultVideoStreamConfig,
  maskStreamKey,
  normalizeVideoStreamConfig,
  ORDERED_VIDEO_PLATFORM_IDS,
  sanitizeTextForRtmpLog,
  validateAndBuildRtmpTarget,
  VIDEO_PLATFORM_PRESETS,
  VIDEO_QUALITY_PROFILES,
} from './videoStreamLogic';

test('ordered video platforms include Facebook, YouTube, X, TikTok, Instagram, and Custom', () => {
  assert.deepEqual(ORDERED_VIDEO_PLATFORM_IDS, [
    'facebook',
    'youtube',
    'x',
    'tiktok',
    'instagram',
    'custom',
  ]);
  for (const id of ORDERED_VIDEO_PLATFORM_IDS) {
    assert.ok(VIDEO_PLATFORM_PRESETS[id].label.length > 0);
  }
});

test('validateAndBuildRtmpTarget validates stream keys, blocks SSRF hosts and injection delimiters, and masks keys', () => {
  const missingKey = validateAndBuildRtmpTarget({
    platform: 'youtube',
    streamKey: '',
  });
  assert.equal(missingKey.valid, false);

  const validYt = validateAndBuildRtmpTarget({
    platform: 'youtube',
    streamKey: 'abcd-1234-efgh-5678',
  });
  assert.equal(validYt.valid, true);
  assert.equal(validYt.rtmpUrl, 'rtmp://a.rtmp.youtube.com/live2/abcd-1234-efgh-5678');
  assert.equal(validYt.maskedTarget, 'rtmp://a.rtmp.youtube.com/live2/••••5678');

  const validFb = validateAndBuildRtmpTarget({
    platform: 'facebook',
    streamKey: 'FB-live-9999',
  });
  assert.equal(validFb.valid, true);
  assert.equal(
    validFb.rtmpUrl,
    'rtmps://live-api-s.facebook.com:443/rtmp/FB-live-9999'
  );

  // Reject private/loopback SSRF addresses
  const ssrfLocal = validateAndBuildRtmpTarget({
    platform: 'custom',
    serverUrl: 'rtmp://127.0.0.1:1935/live',
    streamKey: 'mykey',
  });
  assert.equal(ssrfLocal.valid, false);

  const ssrfLan = validateAndBuildRtmpTarget({
    platform: 'custom',
    serverUrl: 'rtmps://192.168.1.10/live',
    streamKey: 'mykey',
  });
  assert.equal(ssrfLan.valid, false);

  // Reject tee-muxer / shell metacharacters in stream key
  const badDelims = validateAndBuildRtmpTarget({
    platform: 'youtube',
    streamKey: 'key|[f=flv]rtmp://evil.com/x',
  });
  assert.equal(badDelims.valid, false);

  assert.equal(maskStreamKey('secret12345'), '••••2345');
  assert.equal(
    sanitizeTextForRtmpLog('Error opening rtmps://live-api-s.facebook.com:443/rtmp/SECRET_KEY_123'),
    'Error opening rtmps://live-api-s.facebook.com:443/rtmp/****'
  );
});

test('buildActiveVideoDestinations collects primary plus simulcast platforms without duplicates', () => {
  const cfg = createDefaultVideoStreamConfig('/cover.jpg');
  cfg.primaryPlatform = 'youtube';
  cfg.platforms.youtube.streamKey = 'yt-key-1';
  cfg.platforms.facebook = { enabled: true, streamKey: 'fb-key-2', customServerUrl: '' };
  cfg.platforms.tiktok = {
    enabled: true,
    streamKey: 'tt-key-3',
    customServerUrl: 'rtmps://push-rtmp-custom.tiktokv.com/stage/',
  };

  // When simulcast is off, only primary is included
  cfg.simulcastEnabled = false;
  const single = buildActiveVideoDestinations(cfg);
  assert.equal(single.length, 1);
  assert.equal(single[0].platform, 'youtube');

  // When simulcast is on, primary + enabled secondary platforms are included
  cfg.simulcastEnabled = true;
  const multi = buildActiveVideoDestinations(cfg);
  assert.deepEqual(
    multi.map((d) => d.platform),
    ['youtube', 'facebook', 'tiktok']
  );
  assert.equal(multi[2].serverUrl, 'rtmps://push-rtmp-custom.tiktokv.com/stage/');
});

test('normalizeVideoStreamConfig and quality profiles fill defaults safely', () => {
  const normalized = normalizeVideoStreamConfig(undefined, '/fallback.jpg');
  assert.equal(normalized.primaryPlatform, 'youtube');
  assert.equal(normalized.quality, 'auto');
  assert.equal(normalized.pictureSource, 'banner');
  assert.equal(normalized.bannerImageUrl, '/fallback.jpg');
  assert.equal(normalized.showOnLiveScreen, true);
  assert.equal(VIDEO_QUALITY_PROFILES['1080p'].width, 1920);
  assert.equal(VIDEO_QUALITY_PROFILES.auto.width, 1280);
});
