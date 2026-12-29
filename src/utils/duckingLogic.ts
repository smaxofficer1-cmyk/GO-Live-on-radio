// Pure logic for bidirectional Mic/Music Auto-Ducking, F998 Live Sound Card detection, and LED meters

export interface AutoDuckingInput {
  micBaseLevel: number;
  musicBaseLevel: number;
  micActive: boolean;
  micMuted: boolean;
  musicActive: boolean;
  isMusicPlaying: boolean;
  isMicSpeaking: boolean;
  autoDucking: boolean;
}

export type DuckingPriorityMode =
  | 'mic-priority'
  | 'music-priority'
  | 'balanced'
  | 'manual';

export interface AutoDuckingOutput {
  effectiveMicLevel: number;
  effectiveMusicLevel: number;
  priorityMode: DuckingPriorityMode;
  clearVoiceActive: boolean;
}

export interface AudioDeviceInfoLite {
  deviceId: string;
  kind: string;
  label: string;
}

export function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

/**
 * Bidirectional priority ducking:
 * 1) Speaking on mic -> Mic holds full target level; Music drops cleanly into Clear Voice range (<= 22%).
 * 2) Playing music without mic speech -> Mic drops smoothly (<= 18%) so room noise stays muted; Music plays at full target level.
 */
export function computeAutoDuckingLevels(
  input: AutoDuckingInput
): AutoDuckingOutput {
  const micTarget =
    input.micActive && !input.micMuted ? clampPercent(input.micBaseLevel) : 0;
  const musicTarget = input.musicActive
    ? clampPercent(input.musicBaseLevel)
    : 0;

  if (!input.autoDucking) {
    return {
      effectiveMicLevel: micTarget,
      effectiveMusicLevel: musicTarget,
      priorityMode: 'manual',
      clearVoiceActive: false,
    };
  }

  // Speaking on Mic takes top priority: drop music down into Clear Voice range (0-30%)
  if (input.micActive && !input.micMuted && input.isMicSpeaking) {
    return {
      effectiveMicLevel: micTarget,
      effectiveMusicLevel: input.musicActive ? Math.min(musicTarget, 22) : 0,
      priorityMode: 'mic-priority',
      clearVoiceActive: input.musicActive && input.isMusicPlaying,
    };
  }

  // Playing Music takes priority when not speaking: lower mic level cleanly
  if (input.musicActive && input.isMusicPlaying) {
    return {
      effectiveMicLevel:
        input.micActive && !input.micMuted ? Math.min(micTarget, 18) : 0,
      effectiveMusicLevel: musicTarget,
      priorityMode: 'music-priority',
      clearVoiceActive: false,
    };
  }

  return {
    effectiveMicLevel: micTarget,
    effectiveMusicLevel: musicTarget,
    priorityMode: 'balanced',
    clearVoiceActive: false,
  };
}

const SOUND_CARD_LABEL_REGEX =
  /f998|live\s*sound\s*card|sound\s*card|usb\s*audio|usb\s*pnp|usb-c|type-c|otg|accompany|ktv|shenzhen|jieli|mv-silicone|c-media|cm108|wired\s*headset|external\s*mic|line\s*in/i;

export function matchLiveSoundCardDevices(devices: AudioDeviceInfoLite[]) {
  const inputs = devices.filter((d) => d.kind === 'audioinput');
  const outputs = devices.filter((d) => d.kind === 'audiooutput');

  const matchedInput =
    inputs.find((d) => SOUND_CARD_LABEL_REGEX.test(d.label || '')) || null;
  const matchedOutput =
    outputs.find((d) => SOUND_CARD_LABEL_REGEX.test(d.label || '')) || null;

  return {
    inputs,
    outputs,
    matchedInputId: matchedInput?.deviceId || inputs[0]?.deviceId || '',
    matchedOutputId: matchedOutput?.deviceId || outputs[0]?.deviceId || '',
    isHardwareDetected: Boolean(matchedInput || matchedOutput),
    hardwareLabel:
      matchedInput?.label || matchedOutput?.label || 'Standard Audio Device',
  };
}

export function computeLedSegmentCount(
  level01: number,
  totalSegments = 20
): number {
  if (!Number.isFinite(level01) || level01 <= 0.008) return 0;
  const clamped = Math.max(0, Math.min(1, level01));
  const curved = Math.pow(clamped, 0.72);
  return Math.max(1, Math.min(totalSegments, Math.round(curved * totalSegments)));
}

export interface DenoiseGateInput {
  rms: number;
  noiseFloorRms: number;
  noiseGateDb: number;
  denoiseEnabled: boolean;
  denoiseStrength: number; // 0 to 100
  isManualSpeak?: boolean;
}

export interface DenoiseGateOutput {
  targetGain: number;
  speechDetected: boolean;
  updatedNoiseFloorRms: number;
  noiseReductionDb: number;
}

/**
 * Adaptive spectral-floor downward expander & noise gate:
 * Learns steady background noise (AC, fan, static hiss, USB hum) and clamps gain
 * down to silence (-72 dB) between words so zero background noise leaks into broadcast.
 */
export function computeDenoiseGateGain(input: DenoiseGateInput): DenoiseGateOutput {
  const rms = Number.isFinite(input.rms) ? Math.max(0, input.rms) : 0;
  const prevFloor = Number.isFinite(input.noiseFloorRms)
    ? Math.max(0.002, Math.min(0.18, input.noiseFloorRms))
    : 0.012;

  if (!input.denoiseEnabled) {
    const manualOrLevel =
      Boolean(input.isManualSpeak) || rms > Math.pow(10, input.noiseGateDb / 20);
    return {
      targetGain: 1,
      speechDetected: manualOrLevel,
      updatedNoiseFloorRms: prevFloor,
      noiseReductionDb: 0,
    };
  }

  const strength01 = Math.max(0, Math.min(1, clampPercent(input.denoiseStrength) / 100));
  const gateDbLinear = Math.pow(10, Math.max(-60, Math.min(0, input.noiseGateDb)) / 20);

  // Threshold combines user Noise Gate dB + adaptive noise floor multiplied by denoise strength
  const adaptiveMultiplier = 1.35 + strength01 * 1.45;
  const effectiveThreshold = Math.max(
    0.014,
    gateDbLinear * (0.45 + strength01 * 0.85),
    prevFloor * adaptiveMultiplier
  );

  // Hysteresis margin so trailing syllables don't chop while idle noise stays locked out
  const closeThreshold = effectiveThreshold * 0.78;
  const speechDetected = Boolean(input.isManualSpeak) || rms >= effectiveThreshold;

  // Slowly adapt noise floor ONLY when signal looks like steady background noise
  let updatedNoiseFloorRms = prevFloor;
  if (rms < effectiveThreshold * 1.05) {
    const alpha = rms < prevFloor ? 0.14 : 0.04;
    updatedNoiseFloorRms = prevFloor * (1 - alpha) + rms * alpha;
  }
  updatedNoiseFloorRms = Math.max(0.002, Math.min(0.16, updatedNoiseFloorRms));

  if (speechDetected) {
    return {
      targetGain: 1,
      speechDetected: true,
      updatedNoiseFloorRms,
      noiseReductionDb: 0,
    };
  }

  // Smooth downward expansion below threshold down to ultra-quiet floor (-72 dB at 100% strength)
  const floorAttenuation = Math.max(0.00025, Math.pow(1 - strength01, 2.4) * 0.12);
  const ratio = closeThreshold > 0 ? Math.min(1, rms / closeThreshold) : 0;
  const targetGain =
    ratio <= 0.65
      ? floorAttenuation
      : floorAttenuation + (1 - floorAttenuation) * Math.pow((ratio - 0.65) / 0.35, 2) * 0.35;

  const noiseReductionDb = Math.round(
    Math.min(72, Math.max(0, -20 * Math.log10(Math.max(0.00025, targetGain))))
  );

  return {
    targetGain: Number(targetGain.toFixed(5)),
    speechDetected: false,
    updatedNoiseFloorRms: Number(updatedNoiseFloorRms.toFixed(5)),
    noiseReductionDb,
  };
}

export interface DiagnosticDeviceEntry {
  deviceId: string;
  kind: 'audioinput' | 'audiooutput';
  label: string;
  labelMasked: boolean;
  isF998OrUsbMatch: boolean;
}

export function classifyDiagnosticDevices(
  rawDevices: AudioDeviceInfoLite[]
): {
  inputs: DiagnosticDeviceEntry[];
  outputs: DiagnosticDeviceEntry[];
  hasMaskedLabels: boolean;
  f998Detected: boolean;
} {
  const inputs: DiagnosticDeviceEntry[] = [];
  const outputs: DiagnosticDeviceEntry[] = [];
  let hasMaskedLabels = false;
  let f998Detected = false;

  for (const d of rawDevices) {
    if (d.kind !== 'audioinput' && d.kind !== 'audiooutput') continue;
    const rawLabel = (d.label || '').trim();
    const labelMasked =
      rawLabel.length === 0 ||
      /^Sound Card \/ Mic Input \d+$/.test(rawLabel) ||
      /^Audio Output \d+$/.test(rawLabel);
    if (labelMasked) hasMaskedLabels = true;
    const isMatch = SOUND_CARD_LABEL_REGEX.test(rawLabel);
    if (isMatch) f998Detected = true;

    const entry: DiagnosticDeviceEntry = {
      deviceId: d.deviceId || 'default',
      kind: d.kind,
      label: rawLabel || (d.kind === 'audioinput' ? 'Hidden Audio Input (Permission Required)' : 'Hidden Audio Output (Permission Required)'),
      labelMasked,
      isF998OrUsbMatch: isMatch,
    };
    if (d.kind === 'audioinput') inputs.push(entry);
    else outputs.push(entry);
  }

  return { inputs, outputs, hasMaskedLabels, f998Detected };
}

const HEADSET_LABEL_REGEX =
  /headset|headphone|earbud|earphone|airpod|buds|bluetooth|wired|usb-c|f998/i;

export function matchHeadsetDevices(devices: AudioDeviceInfoLite[]) {
  const inputs = devices.filter((d) => d.kind === 'audioinput');
  const outputs = devices.filter((d) => d.kind === 'audiooutput');

  const matchedInput =
    inputs.find((d) => HEADSET_LABEL_REGEX.test(d.label || '')) || null;
  const matchedOutput =
    outputs.find((d) => HEADSET_LABEL_REGEX.test(d.label || '')) || null;

  return {
    inputs,
    outputs,
    matchedInputId: matchedInput?.deviceId || inputs[0]?.deviceId || '',
    matchedOutputId: matchedOutput?.deviceId || outputs[0]?.deviceId || '',
    isHeadsetDetected: Boolean(matchedInput || matchedOutput),
    headsetLabel:
      matchedOutput?.label ||
      matchedInput?.label ||
      outputs[0]?.label ||
      'Device Headset / Headphones',
  };
}

export type ChannelSourceMode = 'Music' | 'Mic' | 'Both' | 'Headset';

export interface ChannelSourceResolution {
  monitorSource: ChannelSourceMode;
  musicActive: boolean;
  micActive: boolean;
  micMuted: boolean;
  shouldPlayMusicDeck: boolean;
  monitorEnabled?: boolean;
}

/**
 * Enforces exclusive or combined channel playback:
 * - 'Music': plays Music only, stops/mutes Mic.
 * - 'Mic': plays Mic only, stops Music.
 * - 'Both': plays Music and Mic together.
 * - 'Headset': enables headphone/headset monitoring with both Music and Mic active.
 */
export function resolveChannelSourceSelection(
  source: ChannelSourceMode
): ChannelSourceResolution {
  if (source === 'Music') {
    return {
      monitorSource: 'Music',
      musicActive: true,
      micActive: false,
      micMuted: true,
      shouldPlayMusicDeck: true,
    };
  }
  if (source === 'Mic') {
    return {
      monitorSource: 'Mic',
      musicActive: false,
      micActive: true,
      micMuted: false,
      shouldPlayMusicDeck: false,
    };
  }
  if (source === 'Headset') {
    return {
      monitorSource: 'Headset',
      musicActive: true,
      micActive: true,
      micMuted: false,
      shouldPlayMusicDeck: true,
      monitorEnabled: true,
    };
  }
  return {
    monitorSource: 'Both',
    musicActive: true,
    micActive: true,
    micMuted: false,
    shouldPlayMusicDeck: true,
  };
}

export function deriveMonitorSourceFromChannels(
  musicActive: boolean,
  micActive: boolean,
  micMuted: boolean,
  fallback: ChannelSourceMode = 'Both'
): ChannelSourceMode {
  const micOn = micActive && !micMuted;
  if (musicActive && micOn) {
    return fallback === 'Headset' ? 'Headset' : 'Both';
  }
  if (musicActive && !micOn) return 'Music';
  if (!musicActive && micOn) return 'Mic';
  return fallback;
}

export interface MicConnectFailureInfo {
  errorKind: 'permission' | 'not-found' | 'busy' | 'unsupported';
  permissionBlocked: boolean;
  message: string;
  steps: string[];
}

export function classifyMicConnectFailure(input: {
  errorName?: string;
  errorMessage?: string;
  inIframe?: boolean;
  isStandalonePwa?: boolean;
}): MicConnectFailureInfo {
  const name = (input.errorName || '').trim();
  const msg = (input.errorMessage || '').trim();
  const lowerMsg = msg.toLowerCase();

  if (
    name === 'NotAllowedError' ||
    name === 'PermissionDeniedError' ||
    name === 'SecurityError' ||
    /permission|denied|not allowed|blocked/i.test(lowerMsg)
  ) {
    if (input.inIframe) {
      return {
        errorKind: 'permission',
        permissionBlocked: true,
        message:
          'Microphone permission is blocked inside the preview frame. Open the app in its own browser tab to allow your F998 Sound Card or microphone.',
        steps: [
          'Tap Open App in Full Browser Tab below.',
          'When Chrome asks for Microphone access, tap Allow.',
          'Tap Connect Sound Card again.',
        ],
      };
    }

    if (input.isStandalonePwa) {
      return {
        errorKind: 'permission',
        permissionBlocked: true,
        message:
          'Microphone permission is blocked for the installed app (address bar is hidden in standalone mode).',
        steps: [
          'Long-press the GO Live on radio app icon -> App info -> Permissions -> Microphone -> Allow (or Android Settings -> Apps -> GO Live on radio -> Permissions -> Microphone).',
          'Also check Chrome -> Settings -> Site settings -> Microphone and remove this site from Blocked.',
          'Return and tap Retry Mic Access (or tap Open in Browser Tab below).',
        ],
      };
    }

    return {
      errorKind: 'permission',
      permissionBlocked: true,
      message:
        'Microphone permission is blocked by this browser. Allow Microphone access for this site, then tap Connect Sound Card again.',
      steps: [
        'Tap the tune/lock icon next to the browser address bar -> Permissions -> Microphone -> Allow.',
        'If on Android, also check Settings -> Apps -> Chrome -> Permissions -> Microphone -> Allow.',
        'Reload or tap Retry Mic Access.',
      ],
    };
  }

  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return {
      errorKind: 'not-found',
      permissionBlocked: false,
      message:
        'No F998 Sound Card or microphone detected yet. Check your USB-C/OTG cable and phone headset plug, then tap Retry.',
      steps: [
        'Make sure your F998 Sound Card is powered on and plugged into USB-C OTG (OTG / Live port).',
        'Enable OTG connection in Android Settings if your phone requires manual OTG toggle.',
        'Tap Scan Devices, then Connect Sound Card.',
      ],
    };
  }

  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return {
      errorKind: 'busy',
      permissionBlocked: false,
      message:
        'Your microphone or F998 Sound Card is currently in use by another app or call.',
      steps: [
        'Close voice recorders, calls, or camera apps using the microphone.',
        'Unplug and reconnect the USB OTG cable, then tap Retry.',
      ],
    };
  }

  return {
    errorKind: 'unsupported',
    permissionBlocked: false,
    message:
      msg ||
      'Could not open audio input device. Check your USB/OTG cable connection and tap Retry.',
    steps: [
      'Ensure the page is loaded over HTTPS.',
      'Reconnect your F998 USB OTG cable and tap Scan Devices.',
    ],
  };
}
