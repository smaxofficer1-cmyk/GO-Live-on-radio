import type { AndroidPermissionKey, RuntimePermissionState } from './androidAppLogic';

export interface AudioHardwareSummary {
  inputs: { id: string; label: string }[];
  outputs: { id: string; label: string }[];
  hasUsbOrBluetooth: boolean;
}

export interface AndroidRuntimeSnapshot {
  permissions: Record<AndroidPermissionKey, RuntimePermissionState>;
  wakeLockActive: boolean;
  storagePersisted: boolean;
  storageUsedBytes: number;
  storageQuotaBytes: number;
  serviceWorkerActive: boolean;
  offlineCacheEntries: number;
  hardware: AudioHardwareSummary;
}

interface WakeLockSentinelLike {
  released: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: string, listener: () => void) => void;
}

let activeWakeLock: WakeLockSentinelLike | null = null;
let wakeLockDesired = false;
let visibilityBound = false;

function hasWindow(): boolean {
  return typeof window !== 'undefined' && typeof navigator !== 'undefined';
}

async function queryBrowserPermission(name: string): Promise<RuntimePermissionState> {
  if (!hasWindow() || !navigator.permissions?.query) return 'prompt';
  try {
    const status = await navigator.permissions.query({ name: name as PermissionName });
    if (status.state === 'granted') return 'granted';
    if (status.state === 'denied') return 'denied';
    return 'prompt';
  } catch {
    return 'prompt';
  }
}

export async function inspectAudioHardware(): Promise<AudioHardwareSummary> {
  if (!hasWindow() || !navigator.mediaDevices?.enumerateDevices) {
    return { inputs: [], outputs: [], hasUsbOrBluetooth: false };
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const inputs = devices
      .filter((d) => d.kind === 'audioinput')
      .map((d, i) => ({
        id: d.deviceId || `in-${i}`,
        label: d.label || `Audio Input ${i + 1}`,
      }));
    const outputs = devices
      .filter((d) => d.kind === 'audiooutput')
      .map((d, i) => ({
        id: d.deviceId || `out-${i}`,
        label: d.label || `Audio Output ${i + 1}`,
      }));
    const hasUsbOrBluetooth = [...inputs, ...outputs].some((d) =>
      /(usb|otg|f998|bluetooth|bt|headset|scarlett|behringer)/i.test(d.label)
    );
    return { inputs, outputs, hasUsbOrBluetooth };
  } catch {
    return { inputs: [], outputs: [], hasUsbOrBluetooth: false };
  }
}

export async function collectAndroidRuntimeSnapshot(): Promise<AndroidRuntimeSnapshot> {
  const [micState, camState, hardware] = await Promise.all([
    queryBrowserPermission('microphone'),
    queryBrowserPermission('camera'),
    inspectAudioHardware(),
  ]);

  let notificationsState: RuntimePermissionState = 'unsupported';
  if (hasWindow() && 'Notification' in window) {
    notificationsState =
      Notification.permission === 'granted'
        ? 'granted'
        : Notification.permission === 'denied'
          ? 'denied'
          : 'prompt';
  }

  let storagePersisted = false;
  let storageUsedBytes = 0;
  let storageQuotaBytes = 0;
  if (hasWindow() && navigator.storage) {
    try {
      storagePersisted = await navigator.storage.persisted();
    } catch {
      storagePersisted = false;
    }
    try {
      const est = await navigator.storage.estimate();
      storageUsedBytes = Number(est.usage) || 0;
      storageQuotaBytes = Number(est.quota) || 0;
    } catch {
      // Ignore storage estimate failure
    }
  }

  let serviceWorkerActive = false;
  let offlineCacheEntries = 0;
  if (hasWindow() && 'serviceWorker' in navigator) {
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      serviceWorkerActive = Boolean(reg?.active || reg?.waiting || reg?.installing);
    } catch {
      serviceWorkerActive = false;
    }
  }
  if (hasWindow() && 'caches' in window) {
    try {
      const names = await caches.keys();
      for (const name of names) {
        const cache = await caches.open(name);
        const keys = await cache.keys();
        offlineCacheEntries += keys.length;
      }
    } catch {
      offlineCacheEntries = 0;
    }
  }

  const wakeLockSupported = hasWindow() && 'wakeLock' in navigator;
  const wakeLockActive = Boolean(activeWakeLock && !activeWakeLock.released);

  return {
    permissions: {
      microphone: hasWindow() && navigator.mediaDevices ? micState : 'unsupported',
      camera: hasWindow() && navigator.mediaDevices ? camState : 'unsupported',
      wakeLock: wakeLockSupported ? (wakeLockActive ? 'active' : 'prompt') : 'unsupported',
      persistentStorage:
        hasWindow() && typeof navigator.storage?.persist === 'function'
          ? storagePersisted
            ? 'granted'
            : 'prompt'
          : 'unsupported',
      notifications: notificationsState,
      usbAudio:
        hasWindow() && navigator.mediaDevices
          ? hardware.inputs.length > 0
            ? 'granted'
            : 'prompt'
          : 'unsupported',
    },
    wakeLockActive,
    storagePersisted,
    storageUsedBytes,
    storageQuotaBytes,
    serviceWorkerActive,
    offlineCacheEntries,
    hardware,
  };
}

export async function requestWakeLock(enable: boolean): Promise<boolean> {
  if (!hasWindow()) return false;
  wakeLockDesired = enable;

  if (!enable) {
    if (activeWakeLock && !activeWakeLock.released) {
      try {
        await activeWakeLock.release();
      } catch {
        // Ignore release error
      }
    }
    activeWakeLock = null;
    return false;
  }

  if (!visibilityBound && typeof document !== 'undefined') {
    visibilityBound = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && wakeLockDesired && (!activeWakeLock || activeWakeLock.released)) {
        void requestWakeLock(true);
      }
    });
  }

  const navWithWakeLock = navigator as Navigator & {
    wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
  };
  if (!navWithWakeLock.wakeLock?.request) return false;
  try {
    activeWakeLock = await navWithWakeLock.wakeLock.request('screen');
    activeWakeLock.addEventListener?.('release', () => {
      activeWakeLock = null;
    });
    return true;
  } catch {
    return false;
  }
}

export async function requestAndroidExtraPermission(
  key: AndroidPermissionKey
): Promise<{ granted: boolean; detail: string }> {
  if (!hasWindow()) {
    return { granted: false, detail: 'Browser runtime unavailable.' };
  }

  if (key === 'microphone') {
    if (!navigator.mediaDevices?.getUserMedia) {
      return { granted: false, detail: 'Microphone capture API unavailable in this browser.' };
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
      return { granted: true, detail: 'Microphone & live DJ audio permission granted.' };
    } catch (err) {
      return {
        granted: false,
        detail: err instanceof Error ? err.message : 'Microphone permission denied.',
      };
    }
  }

  if (key === 'camera') {
    if (!navigator.mediaDevices?.getUserMedia) {
      return { granted: false, detail: 'Camera capture API unavailable.' };
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true });
      stream.getTracks().forEach((t) => t.stop());
      return { granted: true, detail: 'Video camera permission granted for studio simulcast.' };
    } catch (err) {
      return {
        granted: false,
        detail: err instanceof Error ? err.message : 'Camera permission denied.',
      };
    }
  }

  if (key === 'wakeLock') {
    const ok = await requestWakeLock(true);
    return ok
      ? { granted: true, detail: 'Broadcast Wake Lock active — screen & CPU stay awake.' }
      : {
          granted: false,
          detail: 'Wake Lock blocked by battery saver or unsupported browser context.',
        };
  }

  if (key === 'persistentStorage') {
    if (!navigator.storage?.persist) {
      return { granted: false, detail: 'Persistent storage API unavailable.' };
    }
    try {
      const ok = await navigator.storage.persist();
      return {
        granted: ok,
        detail: ok
          ? 'Persistent offline vault granted — Android will preserve your MP3 library.'
          : 'Android kept standard cache storage; install app to home screen to upgrade to persistent storage.',
      };
    } catch {
      return { granted: false, detail: 'Could not request persistent storage.' };
    }
  }

  if (key === 'notifications') {
    if (!('Notification' in window)) {
      return { granted: false, detail: 'Notification API unavailable on this browser.' };
    }
    try {
      const result = await Notification.requestPermission();
      return {
        granted: result === 'granted',
        detail:
          result === 'granted'
            ? 'Live On-Air & lock-screen media notifications enabled.'
            : 'Notification permission dismissed or blocked.',
      };
    } catch {
      return { granted: false, detail: 'Notification permission request failed.' };
    }
  }

  if (key === 'usbAudio') {
    if (!navigator.mediaDevices?.getUserMedia) {
      return { granted: false, detail: 'USB/Bluetooth audio enumeration unavailable.' };
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
      const hw = await inspectAudioHardware();
      return {
        granted: hw.inputs.length > 0,
        detail: `Detected ${hw.inputs.length} input(s) & ${hw.outputs.length} output(s)${hw.hasUsbOrBluetooth ? ' (USB/Bluetooth ready)' : ''}.`,
      };
    } catch (err) {
      return {
        granted: false,
        detail: err instanceof Error ? err.message : 'Unable to probe audio hardware.',
      };
    }
  }

  return { granted: false, detail: 'Unknown permission.' };
}

export async function preCacheStudioAssetsForOffline(): Promise<{
  cachedCount: number;
  ok: boolean;
}> {
  if (!hasWindow() || !('caches' in window)) {
    return { cachedCount: 0, ok: false };
  }
  const coreUrls = [
    '/',
    '/index.html',
    '/manifest.webmanifest',
    '/icon.svg',
    '/pwa-192x192.png',
    '/pwa-512x512.png',
    '/pwa-maskable-512x512.png',
    '/apple-touch-icon.png',
  ];
  try {
    const cache = await caches.open('golive-offline-vault-v1');
    let cachedCount = 0;
    await Promise.all(
      coreUrls.map(async (url) => {
        try {
          const resp = await fetch(url, { cache: 'reload' });
          if (resp.ok) {
            await cache.put(url, resp);
            cachedCount += 1;
          }
        } catch {
          // Ignore single URL miss while offline
        }
      })
    );
    return { cachedCount, ok: cachedCount > 0 };
  } catch {
    return { cachedCount: 0, ok: false };
  }
}

export function updateAndroidLockScreenMediaSession(params: {
  title: string;
  artist: string;
  stationName: string;
  playing: boolean;
  onPlay?: () => void;
  onPause?: () => void;
  onNext?: () => void;
}): void {
  if (!hasWindow() || !('mediaSession' in navigator)) return;
  try {
    if (typeof MediaMetadata !== 'undefined') {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: params.title || params.stationName,
        artist: params.artist || params.stationName,
        album: params.stationName,
        artwork: [
          { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png' },
        ],
      });
    }
    navigator.mediaSession.playbackState = params.playing ? 'playing' : 'paused';
    navigator.mediaSession.setActionHandler('play', params.onPlay || null);
    navigator.mediaSession.setActionHandler('pause', params.onPause || null);
    navigator.mediaSession.setActionHandler('nexttrack', params.onNext || null);
  } catch {
    // Ignore unsupported MediaSession actions cleanly
  }
}
