import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildLiquidsoapAutomationConfig,
  escapeLiquidsoapString,
} from './liquidsoapLogic.ts';

test('escapeLiquidsoapString strips newlines and escapes quotes and backslashes', () => {
  assert.equal(escapeLiquidsoapString('  ', 'Fallback'), 'Fallback');
  assert.equal(
    escapeLiquidsoapString('My "Live"\nStation\\FM', 'Fallback'),
    'My \\"Live\\" Station\\\\FM'
  );
});

test('buildLiquidsoapAutomationConfig renders 24/7 Shoutcast Liquidsoap template with Shuffle Audio toggle', () => {
  const shuffled = buildLiquidsoapAutomationConfig({
    shuffleAudio: true,
    stationName: 'My Radio Station',
    genre: 'Music',
  });

  assert.match(shuffled, /^# 24\/7 RADIO AUTOMATION/m);
  assert.match(shuffled, /settings\.log\.stdout := true/);
  assert.match(shuffled, /settings\.log\.level := 3/);
  assert.match(shuffled, /mode="randomize"/);
  assert.match(shuffled, /loop=true,/);
  assert.match(shuffled, /"\/home\/radio\/music"/);
  assert.match(shuffled, /backup = single\("\/home\/radio\/backup\.mp3"\)/);
  assert.match(shuffled, /live_dj = input\.harbor\(/);
  assert.match(shuffled, /port=8005,/);
  assert.match(shuffled, /password="CHANGE_LIVE_PASSWORD"/);
  assert.match(shuffled, /radio = fallback\(\s*track_sensitive=false,\s*\[live_dj, music, backup\]/m);
  assert.match(shuffled, /output\.shoutcast\(/);
  assert.match(shuffled, /%mp3\(bitrate=128, samplerate=44100\)/);
  assert.match(shuffled, /host="YOUR_SHOUTCAST_HOST"/);
  assert.match(shuffled, /port=8000,/);
  assert.match(shuffled, /password="YOUR_SOURCE_PASSWORD"/);
  assert.match(shuffled, /name="My Radio Station"/);
  assert.match(shuffled, /genre="Music"/);

  const sequential = buildLiquidsoapAutomationConfig({
    shuffleAudio: false,
    stationName: 'Gospel Hits FM',
    genre: 'Gospel',
    bitrateKbps: 192,
    sampleRate: 48000,
    host: 'stream.example.com',
    port: 8040,
  });

  assert.match(sequential, /mode="normal"/);
  assert.match(sequential, /%mp3\(bitrate=192, samplerate=48000\)/);
  assert.match(sequential, /host="stream\.example\.com"/);
  assert.match(sequential, /port=8040,/);
  assert.match(sequential, /name="Gospel Hits FM"/);
  assert.match(sequential, /genre="Gospel"/);
});

test('buildLiquidsoapAutomationConfig supports Icecast output and clamps invalid ports', () => {
  const icecastConfig = buildLiquidsoapAutomationConfig({
    shuffleAudio: true,
    outputType: 'icecast',
    host: 'radio.host.example',
    port: 99999,
    mountPoint: 'live.mp3',
    username: 'source',
    password: 'secret"pass',
  });

  assert.match(icecastConfig, /output\.icecast\(/);
  assert.match(icecastConfig, /port=8000,/);
  assert.match(icecastConfig, /mount="\/live\.mp3"/);
  assert.match(icecastConfig, /user="source"/);
  assert.match(icecastConfig, /password="secret\\"pass"/);
});
