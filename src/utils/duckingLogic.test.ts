import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyDiagnosticDevices,
  computeAutoDuckingLevels,
  computeDenoiseGateGain,
  computeLedSegmentCount,
  deriveMonitorSourceFromChannels,
  matchLiveSoundCardDevices,
  resolveChannelSourceSelection,
} from './duckingLogic';

test('computeAutoDuckingLevels lowers mic when music plays without speech', () => {
  const res = computeAutoDuckingLevels({
    micBaseLevel: 75,
    musicBaseLevel: 80,
    micActive: true,
    micMuted: false,
    musicActive: true,
    isMusicPlaying: true,
    isMicSpeaking: false,
    autoDucking: true,
  });

  assert.equal(res.priorityMode, 'music-priority');
  assert.equal(res.effectiveMicLevel, 18);
  assert.equal(res.effectiveMusicLevel, 80);
  assert.equal(res.clearVoiceActive, false);
});

test('computeAutoDuckingLevels ducks music into Clear Voice zone and restores mic when speaking', () => {
  const res = computeAutoDuckingLevels({
    micBaseLevel: 75,
    musicBaseLevel: 80,
    micActive: true,
    micMuted: false,
    musicActive: true,
    isMusicPlaying: true,
    isMicSpeaking: true,
    autoDucking: true,
  });

  assert.equal(res.priorityMode, 'mic-priority');
  assert.equal(res.effectiveMicLevel, 75);
  assert.equal(res.effectiveMusicLevel, 22);
  assert.equal(res.clearVoiceActive, true);
});

test('computeAutoDuckingLevels respects manual mode and muted channels', () => {
  const manual = computeAutoDuckingLevels({
    micBaseLevel: 75,
    musicBaseLevel: 80,
    micActive: true,
    micMuted: false,
    musicActive: true,
    isMusicPlaying: true,
    isMicSpeaking: true,
    autoDucking: false,
  });
  assert.equal(manual.priorityMode, 'manual');
  assert.equal(manual.effectiveMicLevel, 75);
  assert.equal(manual.effectiveMusicLevel, 80);

  const mutedMic = computeAutoDuckingLevels({
    micBaseLevel: 75,
    musicBaseLevel: 80,
    micActive: true,
    micMuted: true,
    musicActive: true,
    isMusicPlaying: true,
    isMicSpeaking: true,
    autoDucking: true,
  });
  assert.equal(mutedMic.effectiveMicLevel, 0);
  assert.equal(mutedMic.effectiveMusicLevel, 80);
});

test('matchLiveSoundCardDevices detects F998 USB/OTG live sound cards accurately', () => {
  const result = matchLiveSoundCardDevices([
    { deviceId: 'default-in', kind: 'audioinput', label: 'Built-in Microphone' },
    { deviceId: 'f998-in', kind: 'audioinput', label: 'Live Sound Card F998 USB Audio' },
    { deviceId: 'f998-out', kind: 'audiooutput', label: 'USB Audio F998 Sound Card' },
  ]);

  assert.equal(result.isHardwareDetected, true);
  assert.equal(result.matchedInputId, 'f998-in');
  assert.equal(result.matchedOutputId, 'f998-out');
});

test('computeLedSegmentCount maps signal level to 0-20 lit LED segments', () => {
  assert.equal(computeLedSegmentCount(0, 20), 0);
  assert.ok(computeLedSegmentCount(0.5, 20) >= 10);
  assert.equal(computeLedSegmentCount(1.0, 20), 20);
});

test('computeDenoiseGateGain silences steady background noise and opens for clear speech', () => {
  const silenced = computeDenoiseGateGain({
    rms: 0.014,
    noiseFloorRms: 0.014,
    noiseGateDb: -40,
    denoiseEnabled: true,
    denoiseStrength: 90,
  });
  assert.equal(silenced.speechDetected, false);
  assert.ok(silenced.targetGain < 0.01);
  assert.ok(silenced.noiseReductionDb >= 40);

  const speaking = computeDenoiseGateGain({
    rms: 0.24,
    noiseFloorRms: 0.014,
    noiseGateDb: -40,
    denoiseEnabled: true,
    denoiseStrength: 90,
  });
  assert.equal(speaking.speechDetected, true);
  assert.equal(speaking.targetGain, 1);
  assert.equal(speaking.noiseReductionDb, 0);

  const bypassed = computeDenoiseGateGain({
    rms: 0.014,
    noiseFloorRms: 0.014,
    noiseGateDb: -40,
    denoiseEnabled: false,
    denoiseStrength: 90,
  });
  assert.equal(bypassed.targetGain, 1);
});

test('classifyDiagnosticDevices identifies F998 devices and masked browser labels', () => {
  const masked = classifyDiagnosticDevices([
    { deviceId: '', kind: 'audioinput', label: '' },
    { deviceId: '', kind: 'audiooutput', label: '' },
  ]);
  assert.equal(masked.hasMaskedLabels, true);
  assert.equal(masked.f998Detected, false);
  assert.equal(masked.inputs[0].labelMasked, true);

  const unlocked = classifyDiagnosticDevices([
    { deviceId: 'usb-1', kind: 'audioinput', label: 'USB OTG F998 Sound Card' },
    { deviceId: 'spk-1', kind: 'audiooutput', label: 'Headphones (F998 Audio)' },
  ]);
  assert.equal(unlocked.hasMaskedLabels, false);
  assert.equal(unlocked.f998Detected, true);
  assert.equal(unlocked.inputs[0].isF998OrUsbMatch, true);
  assert.equal(unlocked.outputs[0].isF998OrUsbMatch, true);
});

test('resolveChannelSourceSelection enforces Music-only, Mic-only, and Both playback', () => {
  const musicOnly = resolveChannelSourceSelection('Music');
  assert.equal(musicOnly.musicActive, true);
  assert.equal(musicOnly.micActive, false);
  assert.equal(musicOnly.micMuted, true);
  assert.equal(musicOnly.shouldPlayMusicDeck, true);
  const musicLevels = computeAutoDuckingLevels({
    micBaseLevel: 100,
    musicBaseLevel: 75,
    micActive: musicOnly.micActive,
    micMuted: musicOnly.micMuted,
    musicActive: musicOnly.musicActive,
    isMusicPlaying: true,
    isMicSpeaking: false,
    autoDucking: true,
  });
  assert.equal(musicLevels.effectiveMicLevel, 0);
  assert.equal(musicLevels.effectiveMusicLevel, 75);

  const micOnly = resolveChannelSourceSelection('Mic');
  assert.equal(micOnly.musicActive, false);
  assert.equal(micOnly.micActive, true);
  assert.equal(micOnly.micMuted, false);
  assert.equal(micOnly.shouldPlayMusicDeck, false);
  const micLevels = computeAutoDuckingLevels({
    micBaseLevel: 100,
    musicBaseLevel: 75,
    micActive: micOnly.micActive,
    micMuted: micOnly.micMuted,
    musicActive: micOnly.musicActive,
    isMusicPlaying: false,
    isMicSpeaking: true,
    autoDucking: true,
  });
  assert.equal(micLevels.effectiveMicLevel, 100);
  assert.equal(micLevels.effectiveMusicLevel, 0);

  const both = resolveChannelSourceSelection('Both');
  assert.equal(both.musicActive, true);
  assert.equal(both.micActive, true);
  assert.equal(both.micMuted, false);
  assert.equal(both.shouldPlayMusicDeck, true);

  const headset = resolveChannelSourceSelection('Headset');
  assert.equal(headset.monitorSource, 'Headset');
  assert.equal(headset.musicActive, true);
  assert.equal(headset.micActive, true);
  assert.equal(headset.micMuted, false);
  assert.equal(headset.shouldPlayMusicDeck, true);
  assert.equal(headset.monitorEnabled, true);

  assert.equal(deriveMonitorSourceFromChannels(true, false, true), 'Music');
  assert.equal(deriveMonitorSourceFromChannels(false, true, false), 'Mic');
  assert.equal(deriveMonitorSourceFromChannels(true, true, false), 'Both');
  assert.equal(deriveMonitorSourceFromChannels(true, true, false, 'Headset'), 'Headset');
});

test('matchHeadsetDevices identifies wired/Bluetooth headsets and headphones', async () => {
  const { matchHeadsetDevices } = await import('./duckingLogic');
  const res = matchHeadsetDevices([
    { deviceId: 'spk-1', kind: 'audiooutput', label: 'Built-in Speaker' },
    { deviceId: 'bt-out', kind: 'audiooutput', label: 'Sony Bluetooth Headphones' },
    { deviceId: 'mic-1', kind: 'audioinput', label: 'Internal Microphone' },
    { deviceId: 'bt-in', kind: 'audioinput', label: 'Wired Headset Mic' },
  ]);
  assert.equal(res.isHeadsetDetected, true);
  assert.equal(res.matchedOutputId, 'bt-out');
  assert.equal(res.matchedInputId, 'bt-in');
  assert.equal(res.headsetLabel, 'Sony Bluetooth Headphones');
});

test('classifyMicConnectFailure returns platform-accurate recovery steps', async () => {
  const { classifyMicConnectFailure } = await import('./duckingLogic');

  const pwaBlocked = classifyMicConnectFailure({
    errorName: 'NotAllowedError',
    inIframe: false,
    isStandalonePwa: true,
  });
  assert.equal(pwaBlocked.errorKind, 'permission');
  assert.equal(pwaBlocked.permissionBlocked, true);
  assert.match(pwaBlocked.message, /installed app/i);
  assert.ok(pwaBlocked.steps.some((s) => /App info/i.test(s)));

  const iframeBlocked = classifyMicConnectFailure({
    errorName: 'NotAllowedError',
    inIframe: true,
    isStandalonePwa: false,
  });
  assert.equal(iframeBlocked.errorKind, 'permission');
  assert.match(iframeBlocked.message, /preview frame/i);

  const notFound = classifyMicConnectFailure({
    errorName: 'NotFoundError',
  });
  assert.equal(notFound.errorKind, 'not-found');
  assert.equal(notFound.permissionBlocked, false);
});

