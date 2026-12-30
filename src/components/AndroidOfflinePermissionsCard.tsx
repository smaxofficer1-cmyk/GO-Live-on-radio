import React, { useCallback, useEffect, useState } from 'react';
import {
  BatteryCharging,
  Bell,
  Camera,
  CheckCircle2,
  Download,
  Globe,
  HardDrive,
  Mic,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Usb,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  getEffectiveBackendDisplayOrigin,
  setCustomBackendOrigin,
  testBackendHealth,
} from '../utils/apiOrigin';
import {
  ANDROID_EXTRA_PERMISSIONS,
  buildAndroidStudioProjectZipBytes,
  buildGithubActionsApkWorkflowYml,
  computeOfflineCapabilityReport,
  type AndroidManifestPermissionSpec,
  type AndroidPermissionKey,
  type RuntimePermissionState,
} from '../utils/androidAppLogic';
import {
  collectAndroidRuntimeSnapshot,
  preCacheStudioAssetsForOffline,
  requestAndroidExtraPermission,
  requestWakeLock,
  type AndroidRuntimeSnapshot,
} from '../utils/androidPermissions';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

interface AndroidOfflinePermissionsCardProps {
  stationName: string;
  offlineTrackCount: number;
  savedStationCount: number;
  backendOrigin: string;
}

const DEFAULT_SNAPSHOT: AndroidRuntimeSnapshot = {
  permissions: {
    microphone: 'prompt',
    camera: 'prompt',
    wakeLock: 'prompt',
    persistentStorage: 'prompt',
    notifications: 'prompt',
    usbAudio: 'prompt',
  },
  wakeLockActive: false,
  storagePersisted: false,
  storageUsedBytes: 0,
  storageQuotaBytes: 0,
  serviceWorkerActive: false,
  offlineCacheEntries: 0,
  hardware: {
    inputs: [],
    outputs: [],
    hasUsbOrBluetooth: false,
  },
};

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 MB';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function getPermissionIcon(spec: AndroidManifestPermissionSpec) {
  switch (spec.runtimeGroup) {
    case 'microphone':
      return Mic;
    case 'camera':
      return Camera;
    case 'wakeLock':
      return BatteryCharging;
    case 'persistentStorage':
      return HardDrive;
    case 'notifications':
      return Bell;
    case 'usbAudio':
      return Usb;
    default:
      return ShieldCheck;
  }
}

function getStatusBadge(state: RuntimePermissionState | 'manifest-only') {
  if (state === 'granted' || state === 'active') {
    return {
      text: state === 'active' ? 'Active' : 'Granted',
      cls: 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300',
    };
  }
  if (state === 'denied') {
    return {
      text: 'Blocked',
      cls: 'bg-red-500/15 border-red-400/40 text-red-300',
    };
  }
  if (state === 'unsupported') {
    return {
      text: 'APK / HTTPS',
      cls: 'bg-amber-500/15 border-amber-400/35 text-amber-300',
    };
  }
  if (state === 'manifest-only') {
    return {
      text: 'APK Manifest',
      cls: 'bg-cyan-500/15 border-cyan-400/35 text-cyan-300',
    };
  }
  return {
    text: 'Tap to Grant',
    cls: 'bg-white/[0.04] border-white/15 text-slate-300',
  };
}

export const AndroidOfflinePermissionsCard: React.FC<AndroidOfflinePermissionsCardProps> = ({
  stationName,
  offlineTrackCount,
  savedStationCount,
  backendOrigin,
}) => {
  const isOnline = useOnlineStatus();
  const { isInstallable, isInstalled, install } = usePWAInstall();
  const [snapshot, setSnapshot] = useState<AndroidRuntimeSnapshot>(DEFAULT_SNAPSHOT);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [customServerDraft, setCustomServerDraft] = useState(() => getEffectiveBackendDisplayOrigin());
  const [serverCheckResult, setServerCheckResult] = useState<{ ok: boolean; text: string } | null>(
    null
  );
  const [checkingServer, setCheckingServer] = useState(false);

  const refreshSnapshot = useCallback(async () => {
    const next = await collectAndroidRuntimeSnapshot();
    setSnapshot(next);
  }, []);

  useEffect(() => {
    void refreshSnapshot();
  }, [refreshSnapshot]);

  const runtimeGroupValues = Object.values(snapshot.permissions);
  const grantedCount = runtimeGroupValues.filter(
    (s) => s === 'granted' || s === 'active'
  ).length;

  const report = computeOfflineCapabilityReport({
    isOnline,
    serviceWorkerReady: snapshot.serviceWorkerActive || snapshot.offlineCacheEntries > 0,
    persistentStorageGranted: snapshot.storagePersisted,
    offlineTrackCount,
    savedStationCount,
    pendingSyncCount: 0,
    grantedExtraPermissions: grantedCount,
    totalExtraPermissions: runtimeGroupValues.length,
  });

  const handlePermissionAction = async (key: AndroidPermissionKey) => {
    setBusyKey(key);
    try {
      if (key === 'wakeLock' && snapshot.wakeLockActive) {
        await requestWakeLock(false);
        setStatusMessage('Broadcast Wake Lock released.');
      } else {
        const res = await requestAndroidExtraPermission(key);
        setStatusMessage(res.detail);
      }
      await refreshSnapshot();
    } finally {
      setBusyKey(null);
    }
  };

  const handleGrantAllSupported = async () => {
    setBusyKey('all');
    try {
      const ordered: AndroidPermissionKey[] = [
        'persistentStorage',
        'wakeLock',
        'notifications',
        'microphone',
        'usbAudio',
        'camera',
      ];
      let successCount = 0;
      for (const k of ordered) {
        const res = await requestAndroidExtraPermission(k);
        if (res.granted) successCount += 1;
      }
      await refreshSnapshot();
      setStatusMessage(
        `Android runtime check finished: ${successCount} permission group(s) granted or active.`
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handlePreCacheOffline = async () => {
    setBusyKey('precache');
    try {
      const res = await preCacheStudioAssetsForOffline();
      await refreshSnapshot();
      setStatusMessage(
        res.ok
          ? `Cached ${res.cachedCount} core studio files for 50% offline launch on Android.`
          : 'Offline cache unavailable in this context.'
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleDownloadAndroidApkProject = () => {
    const zipBytes = buildAndroidStudioProjectZipBytes({
      appName: stationName || 'GO Live on radio',
      backendOrigin,
    });
    const blob = new Blob([zipBytes.buffer as ArrayBuffer], {
      type: 'application/zip',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'go-live-android-apk-project.zip';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setStatusMessage(
      'Downloaded Android APK Studio + GitHub Actions workflow bundle (.zip).'
    );
  };

  const handleDownloadGithubWorkflow = () => {
    const yaml = buildGithubActionsApkWorkflowYml({
      appName: stationName || 'GO Live on radio',
    });
    const blob = new Blob([yaml], { type: 'text/yaml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'build-android-apk.yml';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setStatusMessage(
      'Downloaded build-android-apk.yml — already saved in your repo under .github/workflows/build-android-apk.yml.'
    );
  };

  return (
    <div className="space-y-5" data-testid="android-offline-panel">
      {/* 50% Offline / 50% Online Hybrid Engine Overview */}
      <section className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="h-10 w-10 rounded-xl bg-cyan-500/15 border border-cyan-400/35 text-cyan-300 flex items-center justify-center shrink-0">
              <Smartphone className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-white">
                Independent 50% Offline Android App &amp; Extra Permissions
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Runs Dual-Deck, 10-band EQ, jingles, local recording, and saved playlists offline on Android — switches seamlessly to live Icecast, Shoutcast, HLS, and RTMP when online.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span
              data-testid="android-network-badge"
              className={`px-3 py-1.5 rounded-full border text-xs font-bold inline-flex items-center gap-1.5 ${
                isOnline
                  ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300'
                  : 'bg-amber-500/15 border-amber-400/40 text-amber-300'
              }`}
            >
              {isOnline ? (
                <Wifi className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{isOnline ? 'Online + Offline Hybrid' : 'Offline Mode Active'}</span>
            </span>
          </div>
        </div>

        {/* Hybrid Readiness Split Meter */}
        <div className="rounded-xl bg-[#0b0e12] border border-white/[0.08] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-bold text-slate-200">
              Hybrid Studio Architecture ({report.offlineEnginePercent}% Offline +{' '}
              {report.onlineEnginePercent}% Online Ready)
            </span>
            <span className="font-mono text-cyan-300">
              Vault: {offlineTrackCount} tracks · {savedStationCount} station(s) ·{' '}
              {snapshot.offlineCacheEntries} cached asset(s)
            </span>
          </div>
          <div className="h-3 w-full rounded-full bg-white/[0.06] overflow-hidden flex">
            <div
              className="h-full bg-gradient-to-r from-emerald-500 to-cyan-400 transition-all"
              style={{ width: `${report.offlineEnginePercent}%` }}
              title={`Offline Engine: ${report.offlineEnginePercent}%`}
            />
            <div
              className="h-full bg-gradient-to-r from-orange-500 to-amber-400 transition-all"
              style={{ width: `${report.onlineEnginePercent}%` }}
              title={`Online Broadcast: ${report.onlineEnginePercent}%`}
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
            <div className="rounded-xl bg-[#12161a] border border-emerald-400/20 p-3 space-y-1.5">
              <div className="text-xs font-bold text-emerald-300">
                50% Offline Studio Features (Works Without Internet)
              </div>
              <ul className="space-y-1 text-xs text-slate-300">
                {report.offlineCapabilities.map((item) => (
                  <li key={item} className="flex items-start gap-1.5">
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="rounded-xl bg-[#12161a] border border-orange-400/20 p-3 space-y-1.5">
              <div className="text-xs font-bold text-orange-300">
                50% Online Broadcast Features (Syncs When Connected)
              </div>
              <ul className="space-y-1 text-xs text-slate-300">
                {report.onlineCapabilities.map((item) => (
                  <li key={item} className="flex items-start gap-1.5">
                    <Wifi className="h-3.5 w-3.5 text-orange-400 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 pt-1">
            <span>
              Storage Vault: {formatBytes(snapshot.storageUsedBytes)} used
              {snapshot.storageQuotaBytes > 0
                ? ` / ${formatBytes(snapshot.storageQuotaBytes)} available`
                : ''}
              {snapshot.storagePersisted ? ' (Persistent)' : ' (Standard)'}
            </span>
            <span>
              Audio Hardware: {snapshot.hardware.inputs.length} input(s) ·{' '}
              {snapshot.hardware.outputs.length} output(s)
              {snapshot.hardware.hasUsbOrBluetooth ? ' · USB/Bluetooth Detected' : ''}
            </span>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex flex-wrap gap-2.5">
          <button
            type="button"
            data-testid="android-precache-btn"
            disabled={busyKey === 'precache'}
            onClick={handlePreCacheOffline}
            className="min-h-[44px] px-4 rounded-xl bg-emerald-400 hover:bg-emerald-300 disabled:opacity-60 text-slate-950 text-xs font-bold inline-flex items-center gap-2 whitespace-nowrap"
          >
            <HardDrive className="h-4 w-4" aria-hidden="true" />
            <span>
              {busyKey === 'precache' ? 'Caching Offline Files...' : 'Pre-Cache Studio Offline'}
            </span>
          </button>

          <button
            type="button"
            data-testid="android-grant-all-btn"
            disabled={busyKey === 'all'}
            onClick={handleGrantAllSupported}
            className="min-h-[44px] px-4 rounded-xl bg-cyan-400 hover:bg-cyan-300 disabled:opacity-60 text-slate-950 text-xs font-bold inline-flex items-center gap-2 whitespace-nowrap"
          >
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            <span>
              {busyKey === 'all' ? 'Checking Permissions...' : 'Grant All Extra Permissions'}
            </span>
          </button>

          {!isInstalled && isInstallable && (
            <button
              type="button"
              onClick={() => {
                void install();
              }}
              className="min-h-[44px] px-4 rounded-xl bg-[#FF6B1A] hover:bg-[#ff7d38] text-white text-xs font-bold inline-flex items-center gap-2 whitespace-nowrap"
            >
              <Smartphone className="h-4 w-4" aria-hidden="true" />
              <span>Install Android App</span>
            </button>
          )}

          <button
            type="button"
            data-testid="download-android-apk-zip-btn"
            onClick={handleDownloadAndroidApkProject}
            className="min-h-[44px] px-4 rounded-xl bg-[#0b0e12] hover:border-cyan-400/50 border border-white/15 text-slate-100 text-xs font-bold inline-flex items-center gap-2 whitespace-nowrap"
          >
            <Download className="h-4 w-4 text-cyan-400" aria-hidden="true" />
            <span>Download Android APK Project (.zip)</span>
          </button>

          <button
            type="button"
            onClick={() => void refreshSnapshot()}
            aria-label="Refresh Android permission status"
            className="min-h-[44px] px-3.5 rounded-xl bg-[#0b0e12] hover:border-white/25 border border-white/10 text-slate-300 text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Refresh</span>
          </button>
        </div>

        {statusMessage && (
          <div
            role="status"
            data-testid="android-permission-status-msg"
            className="rounded-xl bg-cyan-500/10 border border-cyan-400/30 px-3.5 py-2.5 text-xs text-cyan-200"
          >
            {statusMessage}
          </div>
        )}

        {/* GitHub app-debug.apk Builder Card */}
        <div
          data-testid="github-apk-builder-card"
          className="rounded-xl bg-[#0b0e12] border border-cyan-400/25 p-4 space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-bold text-cyan-300">
                GitHub Actions: Automatic app-debug.apk Build Ready
              </div>
              <p className="text-[11px] text-slate-400 mt-0.5">
                This workspace includes <code className="text-slate-200">.github/workflows/build-android-apk.yml</code> and <code className="text-slate-200">scripts/prepare-android-apk.mjs</code>.
              </p>
            </div>
            <button
              type="button"
              data-testid="download-github-workflow-btn"
              onClick={handleDownloadGithubWorkflow}
              className="min-h-[36px] px-3 rounded-lg bg-[#151d26] hover:border-cyan-400/50 border border-white/10 text-[11px] font-bold text-slate-100 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
              <span>Download Workflow (.yml)</span>
            </button>
          </div>
          <ol className="list-decimal list-inside space-y-1 text-[11px] text-slate-300">
            <li>Export or push this project to GitHub.</li>
            <li>GitHub Actions automatically runs <code className="text-cyan-300">./gradlew assembleDebug</code> with all 12 extra Android permissions.</li>
            <li>Download <strong className="text-white">app-debug.apk</strong> directly from GitHub <strong className="text-white">Actions → Artifacts</strong> or <strong className="text-white">Releases</strong>.</li>
          </ol>
        </div>

        {/* APK Backend Server URL Card */}
        <div
          data-testid="android-backend-server-card"
          className="rounded-xl bg-[#0b0e12] border border-white/10 p-4 space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Globe className="h-4 w-4 text-cyan-400 shrink-0" aria-hidden="true" />
              <div>
                <div className="text-xs font-bold text-white">
                  Studio Backend Server URL (Live Icecast / Shoutcast &amp; Account Bridge)
                </div>
                <p className="text-[11px] text-slate-400">
                  Standalone Android APKs need a publicly published backend URL (not a private preview login URL).
                </p>
              </div>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <input
              type="url"
              aria-label="Backend Server URL"
              data-testid="android-backend-url-input"
              value={customServerDraft}
              onChange={(e) => setCustomServerDraft(e.target.value)}
              placeholder="https://go-live-on-radio.onrender.com"
              className="flex-1 min-w-[200px] rounded-lg bg-[#12161a] border border-white/10 px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-cyan-400/50"
            />
            <button
              type="button"
              data-testid="android-backend-save-test-btn"
              disabled={checkingServer}
              onClick={async () => {
                setCheckingServer(true);
                setServerCheckResult(null);
                try {
                  const saved = setCustomBackendOrigin(customServerDraft);
                  const target = saved || getEffectiveBackendDisplayOrigin();
                  setCustomServerDraft(target);
                  const check = await testBackendHealth(target);
                  setServerCheckResult({ ok: check.ok, text: check.message });
                } finally {
                  setCheckingServer(false);
                }
              }}
              className="min-h-[38px] px-3.5 rounded-lg bg-cyan-400 hover:bg-cyan-300 disabled:opacity-60 text-slate-950 text-xs font-bold whitespace-nowrap"
            >
              {checkingServer ? 'Testing...' : 'Save & Test'}
            </button>
            <button
              type="button"
              data-testid="android-backend-reset-btn"
              onClick={() => {
                setCustomBackendOrigin(null);
                const def = getEffectiveBackendDisplayOrigin();
                setCustomServerDraft(def);
                setServerCheckResult({ ok: true, text: `Reset to default URL: ${def}` });
              }}
              className="min-h-[38px] px-3 rounded-lg bg-[#18202a] hover:border-white/25 border border-white/10 text-slate-300 text-xs font-semibold whitespace-nowrap"
            >
              Reset
            </button>
          </div>
          {serverCheckResult && (
            <p
              data-testid="android-backend-test-result"
              className={`text-[11px] ${
                serverCheckResult.ok ? 'text-emerald-300' : 'text-amber-300'
              }`}
            >
              {serverCheckResult.text}
            </p>
          )}
        </div>
      </section>

      {/* Extra Permissions Matrix */}
      <section className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-bold text-white">
              Android Extra Permissions ({grantedCount}/{runtimeGroupValues.length} Runtime Active ·{' '}
              {ANDROID_EXTRA_PERMISSIONS.length} APK Manifest Rules)
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Tap Enable on each permission for Chrome/WebAPK right now, or bundle all 12 native Android permissions via the downloadable APK Studio project.
            </p>
          </div>
          <span className="px-2.5 py-1 rounded-full bg-cyan-500/15 border border-cyan-400/30 text-cyan-300 text-[11px] font-bold">
            {report.permissionScorePercent}% Active
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {ANDROID_EXTRA_PERMISSIONS.map((spec) => {
            const Icon = getPermissionIcon(spec);
            const runtimeState: RuntimePermissionState | 'manifest-only' = spec.runtimeGroup
              ? snapshot.permissions[spec.runtimeGroup]
              : 'manifest-only';
            const badge = getStatusBadge(runtimeState);
            const canTrigger = Boolean(spec.runtimeGroup) && runtimeState !== 'unsupported';
            const isWakeLock = spec.runtimeGroup === 'wakeLock';

            return (
              <div
                key={spec.id}
                data-testid={`perm-row-${spec.id}`}
                className="rounded-xl bg-[#0b0e12] border border-white/[0.08] p-3.5 flex items-start justify-between gap-3"
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <div className="h-9 w-9 rounded-lg bg-[#151b22] border border-white/10 text-cyan-300 flex items-center justify-center shrink-0 mt-0.5">
                    <Icon className="h-4 w-4" aria-hidden="true" />
                  </div>
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-xs font-bold text-white truncate">{spec.label}</div>
                    <div className="text-[10px] font-mono text-cyan-300/80 truncate">
                      {spec.androidConstant}
                    </div>
                    <p className="text-[11px] text-slate-400 leading-snug">{spec.purpose}</p>
                  </div>
                </div>

                <div className="flex flex-col items-end gap-1.5 shrink-0">
                  <span
                    className={`px-2 py-0.5 rounded-full border text-[10px] font-bold whitespace-nowrap ${badge.cls}`}
                  >
                    {badge.text}
                  </span>
                  {canTrigger && spec.runtimeGroup && (
                    <button
                      type="button"
                      data-testid={`perm-btn-${spec.id}`}
                      disabled={busyKey === spec.runtimeGroup}
                      onClick={() => void handlePermissionAction(spec.runtimeGroup!)}
                      className="min-h-[34px] px-3 rounded-lg bg-[#18202a] hover:border-cyan-400/50 border border-white/10 text-[11px] font-bold text-white whitespace-nowrap"
                    >
                      {busyKey === spec.runtimeGroup
                        ? 'Working...'
                        : isWakeLock && snapshot.wakeLockActive
                          ? 'Release'
                          : runtimeState === 'granted' || runtimeState === 'active'
                            ? 'Re-check'
                            : 'Enable'}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
};
