// Procedural PCM WAV generator for built-in station tracks and sweepers
// Produces real playable WAV audio buffers tailored to each track's BPM, genre, and ID

export interface SynthTrackSpec {
  id: string;
  bpm: number;
  genre: string;
  durationSec: number;
}

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

const PROGRESSIONS: number[][] = [
  [220.0, 174.61, 196.0, 164.81], // Am - F - G - Em (Afrobeats vibe)
  [261.63, 220.0, 174.61, 196.0], // C - Am - F - G
  [146.83, 196.0, 220.0, 164.81], // Dm - G - Am - Em (Deep House)
  [196.0, 146.83, 174.61, 130.81], // G - Dm - F - C
];

export function renderSynthTrackWavBuffer(spec: SynthTrackSpec): Uint8Array {
  const sampleRate = 22050;
  const safeBpm = Math.max(70, Math.min(160, spec.bpm || 110));
  const beatDur = 60 / safeBpm;
  const isSweeper = spec.genre.toLowerCase().includes('station id') || spec.durationSec <= 20;
  // Generate an exact 4-bar seamless loop (16 beats), or exact duration for short sweepers
  const loopSeconds = isSweeper
    ? Math.max(4, Math.min(16, spec.durationSec))
    : Math.max(6, Math.min(16, beatDur * 16));
  const totalSamples = Math.floor(sampleRate * loopSeconds);

  const seed = hashSeed(spec.id);
  const chords = PROGRESSIONS[seed % PROGRESSIONS.length];
  const isHouse =
    spec.genre.toLowerCase().includes('house') ||
    spec.genre.toLowerCase().includes('electronic');

  const pcm = new Int16Array(totalSamples);

  for (let i = 0; i < totalSamples; i += 1) {
    const t = i / sampleRate;
    const beatFloat = t / beatDur;
    const beatIndex = Math.floor(beatFloat);
    const beatFrac = beatFloat - beatIndex;
    const barIndex = Math.floor(beatIndex / 4) % chords.length;
    const rootHz = chords[barIndex];

    let sample = 0;

    if (isSweeper) {
      // Bright station ID arpeggio chime + warm sub
      const step = Math.floor(t * 4) % 4;
      const chimeFreq = rootHz * [2, 2.5, 3, 4][step];
      const env = Math.exp(-((t * 4) % 1) * 4.5);
      sample += Math.sin(2 * Math.PI * chimeFreq * t) * env * 0.32;
      sample += Math.sin(2 * Math.PI * (rootHz * 0.5) * t) * 0.22;
    } else {
      // 1. Kick drum (4-on-the-floor for House, syncopated Afrobeats pulse otherwise)
      const kickHit = isHouse
        ? beatFrac
        : beatIndex % 4 === 0
        ? beatFrac
        : beatIndex % 4 === 2 && beatFrac > 0.5
        ? beatFrac - 0.5
        : beatIndex % 4 === 1 && beatFrac > 0.75
        ? beatFrac - 0.75
        : 1;
      if (kickHit < 0.22) {
        const kickFreq = 46 + 95 * Math.exp(-kickHit * 28);
        const kickEnv = Math.exp(-kickHit * 18);
        sample += Math.sin(2 * Math.PI * kickFreq * kickHit) * kickEnv * 0.48;
      }

      // 2. Log drum / rhythmic bassline
      const eighthFloat = beatFloat * 2;
      const eighthIdx = Math.floor(eighthFloat);
      const eighthFrac = eighthFloat - eighthIdx;
      if (eighthIdx % 2 === 0 || eighthIdx % 5 === 0) {
        const bassMult = eighthIdx % 4 === 3 ? 1.5 : 0.5;
        const bassHz = rootHz * bassMult;
        const bassEnv = Math.exp(-eighthFrac * 7.5);
        sample +=
          (Math.sin(2 * Math.PI * bassHz * t) +
            0.3 * Math.sin(4 * Math.PI * bassHz * t)) *
          bassEnv *
          0.32;
      }

      // 3. Soft hi-hat / shaker pulse
      const sixteenthFrac = (beatFloat * 4) % 1;
      const noise = Math.sin(i * 12.9898 + seed) * 43758.5453;
      const white = noise - Math.floor(noise) - 0.5;
      const hatEnv = Math.exp(-sixteenthFrac * 26);
      sample += white * hatEnv * 0.14;

      // 4. Warm electric piano / synth pad triad
      const padEnv = 0.55 + 0.45 * Math.sin(Math.PI * beatFrac);
      const chord =
        Math.sin(2 * Math.PI * rootHz * t) +
        0.7 * Math.sin(2 * Math.PI * (rootHz * 1.25) * t) +
        0.5 * Math.sin(2 * Math.PI * (rootHz * 1.5) * t);
      sample += (chord / 2.2) * padEnv * 0.24;
    }

    // Soft limiter
    const clamped = Math.max(-0.92, Math.min(0.92, sample));
    pcm[i] = Math.round(clamped * 32767);
  }

  // Write RIFF/WAV header (44 bytes) + 16-bit mono PCM payload
  const dataByteLength = pcm.length * 2;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) {
      view.setUint8(offset + i, s.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, 'data');
  view.setUint32(40, dataByteLength, true);

  let offset = 44;
  for (let i = 0; i < pcm.length; i += 1) {
    view.setInt16(offset, pcm[i], true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}

export function extractRmsPeaksFromInt16(
  pcm: Int16Array,
  sampleRate: number,
  fps = 20
): number[] {
  const step = Math.max(1, Math.floor(sampleRate / fps));
  const peaks: number[] = [];
  for (let start = 0; start < pcm.length; start += step) {
    let sumSq = 0;
    const end = Math.min(pcm.length, start + step);
    const count = end - start;
    for (let i = start; i < end; i += 1) {
      const s = pcm[i] / 32768;
      sumSq += s * s;
    }
    const rms = count > 0 ? Math.min(1, Math.sqrt(sumSq / count) * 2.4) : 0;
    peaks.push(rms);
  }
  return peaks;
}

const wavUrlCache = new Map<string, string>();
const wavPeakCache = new Map<string, { peaks: number[]; durationSec: number; fps: number }>();

export function getOrCreateSynthTrackUrl(spec: SynthTrackSpec): string {
  const cacheKey = `${spec.id}:${spec.bpm}:${spec.genre}`;
  const existing = wavUrlCache.get(cacheKey);
  if (existing) return existing;
  const wavBytes = renderSynthTrackWavBuffer(spec);
  // Extract PCM 16-bit samples directly after 44-byte WAV header for accurate LED metering
  const pcm = new Int16Array(
    wavBytes.buffer,
    44,
    Math.floor((wavBytes.byteLength - 44) / 2)
  );
  const fps = 20;
  const peaks = extractRmsPeaksFromInt16(pcm, 22050, fps);
  wavPeakCache.set(cacheKey, {
    peaks,
    durationSec: pcm.length / 22050,
    fps,
  });

  const blob = new Blob([wavBytes.buffer as ArrayBuffer], { type: 'audio/wav' });
  const url = URL.createObjectURL(blob);
  wavUrlCache.set(cacheKey, url);
  return url;
}

export function getSynthTrackPeakAt(
  spec: SynthTrackSpec,
  currentTimeSec: number
): number {
  const cacheKey = `${spec.id}:${spec.bpm}:${spec.genre}`;
  const entry = wavPeakCache.get(cacheKey);
  if (!entry || entry.peaks.length === 0) return 0.5;
  const wrapped = ((currentTimeSec % entry.durationSec) + entry.durationSec) % entry.durationSec;
  const idx = Math.min(entry.peaks.length - 1, Math.floor(wrapped * entry.fps));
  return entry.peaks[idx] ?? 0.5;
}
