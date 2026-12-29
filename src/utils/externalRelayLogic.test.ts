import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFfmpegIcecastRelayArgs,
  redactRelayError,
  validateExternalBroadcastStartInput,
  validHttpUrl,
  verifyRadioApiKey,
} from './externalRelayLogic.ts';

test('validHttpUrl accepts only http and https URLs', () => {
  assert.equal(validHttpUrl('https://stream.example.com:8443/live.mp3'), true);
  assert.equal(validHttpUrl('http://radio.example.com/stream'), true);
  assert.equal(validHttpUrl('ftp://radio.example.com/stream'), false);
  assert.equal(validHttpUrl('file:///etc/passwd'), false);
  assert.equal(validHttpUrl('not a url'), false);
});

test('validateExternalBroadcastStartInput validates fields and rejects invalid hostname or port', () => {
  const valid = validateExternalBroadcastStartInput({
    sourceUrl: 'https://source.example.com/feed.mp3',
    host: 'icecast.example.com',
    port: 8000,
    mount: '/live.mp3',
    username: 'source',
    password: 'my-password',
    tls: true,
    stationName: 'Example Radio',
    legacy: false,
  });
  assert.equal(valid.valid, true);
  if (valid.valid) {
    assert.equal(valid.data.port, 8000);
    assert.equal(valid.data.tls, true);
  }

  const badPort = validateExternalBroadcastStartInput({
    sourceUrl: 'https://source.example.com/feed.mp3',
    host: 'icecast.example.com',
    port: 70000,
    mount: '/live',
    password: 'pw',
  });
  assert.equal(badPort.valid, false);

  const badHost = validateExternalBroadcastStartInput({
    sourceUrl: 'https://source.example.com/feed.mp3',
    host: 'icecast.example.com;rm -rf /',
    port: 8000,
    mount: '/live',
    password: 'pw',
  });
  assert.equal(badHost.valid, false);
});

test('buildFfmpegIcecastRelayArgs produces expected flags and redacts passwords cleanly', () => {
  const args = buildFfmpegIcecastRelayArgs({
    sourceUrl: 'https://source.example.com/feed.mp3',
    host: 'cast.example.com',
    port: 8443,
    mount: '//live.mp3',
    username: 'source',
    password: 'secret@value!',
    tls: true,
    stationName: 'Test FM',
    legacy: true,
  });

  assert.equal(args.includes('-tls'), true);
  assert.equal(args.includes('-legacy_icecast'), true);
  const dest = args[args.length - 1];
  assert.equal(
    dest,
    'icecast://source:secret%40value!@cast.example.com:8443/live.mp3'
  );

  const redacted = redactRelayError(
    `Error opening output ${dest}: 401 Unauthorized`,
    'secret@value!'
  );
  assert.equal(redacted.includes('secret'), false);
  assert.equal(redacted.includes('icecast://***:***@cast.example.com:8443/live.mp3'), true);
});

test('verifyRadioApiKey validates non-empty API keys safely', () => {
  assert.equal(verifyRadioApiKey('abc123456', 'abc123456'), true);
  assert.equal(verifyRadioApiKey('wrong', 'abc123456'), false);
  assert.equal(verifyRadioApiKey('abc123456', ''), false);
  assert.equal(verifyRadioApiKey(undefined, 'abc123456'), false);
});
