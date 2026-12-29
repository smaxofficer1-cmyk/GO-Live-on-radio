import { createZipArchive, type ZipEntryInput } from './netlifyDropZip.ts';

export type AndroidPermissionKey =
  | 'microphone'
  | 'camera'
  | 'wakeLock'
  | 'persistentStorage'
  | 'notifications'
  | 'usbAudio';

export type RuntimePermissionState =
  | 'granted'
  | 'denied'
  | 'prompt'
  | 'active'
  | 'unsupported';

export interface AndroidManifestPermissionSpec {
  id: string;
  androidConstant: string;
  label: string;
  category: 'audio' | 'offline' | 'background' | 'hardware';
  purpose: string;
  runtimeGroup?: AndroidPermissionKey;
}

export const ANDROID_EXTRA_PERMISSIONS: AndroidManifestPermissionSpec[] = [
  {
    id: 'record-audio',
    androidConstant: 'android.permission.RECORD_AUDIO',
    label: 'Microphone & Live Voice',
    category: 'audio',
    purpose: 'Capture mic input and live DJ voiceovers with auto-ducking.',
    runtimeGroup: 'microphone',
  },
  {
    id: 'modify-audio',
    androidConstant: 'android.permission.MODIFY_AUDIO_SETTINGS',
    label: 'DSP Mixer & Routing',
    category: 'audio',
    purpose: 'Control 10-band EQ, limiter, channels, and external audio routing.',
    runtimeGroup: 'usbAudio',
  },
  {
    id: 'wake-lock',
    androidConstant: 'android.permission.WAKE_LOCK',
    label: 'Broadcast Wake Lock',
    category: 'background',
    purpose: 'Keep CPU & screen active during live sets and offline AutoDJ playback.',
    runtimeGroup: 'wakeLock',
  },
  {
    id: 'fg-media',
    androidConstant: 'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
    label: 'Background Media Service',
    category: 'background',
    purpose: 'Continue deck & AutoDJ playback when screen locks or app minimizes.',
    runtimeGroup: 'notifications',
  },
  {
    id: 'fg-mic',
    androidConstant: 'android.permission.FOREGROUND_SERVICE_MICROPHONE',
    label: 'Background Mic Broadcast',
    category: 'background',
    purpose: 'Keep live radio broadcast mic active in Android foreground service.',
    runtimeGroup: 'microphone',
  },
  {
    id: 'bluetooth-connect',
    androidConstant: 'android.permission.BLUETOOTH_CONNECT',
    label: 'Bluetooth Audio Devices',
    category: 'hardware',
    purpose: 'Connect Bluetooth studio headphones, mixers, and car receivers.',
    runtimeGroup: 'usbAudio',
  },
  {
    id: 'usb-host',
    androidConstant: 'android.hardware.usb.host',
    label: 'USB OTG Sound Cards (F998)',
    category: 'hardware',
    purpose: 'Direct USB OTG audio capture and playback for F998 & USB interfaces.',
    runtimeGroup: 'usbAudio',
  },
  {
    id: 'read-media-audio',
    androidConstant: 'android.permission.READ_MEDIA_AUDIO',
    label: 'Offline Music & MP3 Library',
    category: 'offline',
    purpose: 'Import and play offline MP3, WAV, AAC, and M4A tracks from device storage.',
    runtimeGroup: 'persistentStorage',
  },
  {
    id: 'post-notifications',
    androidConstant: 'android.permission.POST_NOTIFICATIONS',
    label: 'Lock-Screen Media Controls',
    category: 'background',
    purpose: 'Display live On-Air badge and Android lock-screen Play/Pause controls.',
    runtimeGroup: 'notifications',
  },
  {
    id: 'ignore-battery',
    androidConstant: 'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
    label: 'Unrestricted Background Power',
    category: 'background',
    purpose: 'Prevent Android Doze mode from pausing 24/7 radio automation.',
    runtimeGroup: 'wakeLock',
  },
  {
    id: 'camera',
    androidConstant: 'android.permission.CAMERA',
    label: 'Video Simulcast Camera',
    category: 'hardware',
    purpose: 'Optional live studio camera feed for RTMP video streaming.',
    runtimeGroup: 'camera',
  },
  {
    id: 'network-state',
    androidConstant: 'android.permission.ACCESS_NETWORK_STATE',
    label: 'Hybrid Offline/Online Sync',
    category: 'offline',
    purpose: 'Auto-switch between offline local studio and online live broadcast.',
  },
];

export interface OfflineCapabilityStats {
  isOnline: boolean;
  serviceWorkerReady: boolean;
  persistentStorageGranted: boolean;
  offlineTrackCount: number;
  savedStationCount: number;
  pendingSyncCount: number;
  grantedExtraPermissions: number;
  totalExtraPermissions: number;
}

export interface OfflineCapabilityReport {
  offlineReady: boolean;
  offlineEnginePercent: number;
  onlineEnginePercent: number;
  offlineCapabilities: string[];
  onlineCapabilities: string[];
  permissionScorePercent: number;
}

export function computeOfflineCapabilityReport(
  stats: OfflineCapabilityStats
): OfflineCapabilityReport {
  const offlineCapabilities = [
    'Dual-Deck & 10-Band Mixer DSP (Local WebAudio)',
    `Offline Audio Library (${Math.max(0, stats.offlineTrackCount)} tracks in IndexedDB)`,
    `Saved Radio Stations & Playlists (${Math.max(0, stats.savedStationCount)} local vaults)`,
    'Local MP3/WAV Podcast Recording & Jingle Pads',
  ];

  const onlineCapabilities = [
    'Live Icecast 2.x / Shoutcast / HLS Streaming',
    '24/7 Remote AutoDJ Server & Public Listener URLs',
    'RTMP Video Simulcast & Audience Analytics Sync',
    'Cloud Workspace Backup & Team Access',
  ];

  const offlineScoreParts = [
    stats.serviceWorkerReady ? 1 : 0,
    stats.persistentStorageGranted ? 1 : 0,
    stats.savedStationCount > 0 ? 1 : 0,
    stats.offlineTrackCount > 0 ? 1 : 0,
  ];
  const readinessRatio =
    offlineScoreParts.reduce((a, b) => a + b, 0) / offlineScoreParts.length;

  // Hybrid 50% Offline / 50% Online studio architecture
  const offlineEnginePercent = Math.round(25 + readinessRatio * 25);
  const onlineEnginePercent = stats.isOnline ? 50 : 0;

  const totalPerms = Math.max(1, stats.totalExtraPermissions);
  const granted = Math.max(0, Math.min(totalPerms, stats.grantedExtraPermissions));
  const permissionScorePercent = Math.round((granted / totalPerms) * 100);

  return {
    offlineReady: stats.savedStationCount > 0 || stats.serviceWorkerReady,
    offlineEnginePercent,
    onlineEnginePercent,
    offlineCapabilities,
    onlineCapabilities,
    permissionScorePercent,
  };
}

export interface AndroidProjectExportOptions {
  appName: string;
  appId?: string;
  backendOrigin: string;
  versionName?: string;
  versionCode?: number;
}

function sanitizePackageId(raw?: string): string {
  const candidate = (raw || 'com.goliveonradio.studio').trim().toLowerCase();
  if (/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){1,4}$/.test(candidate)) {
    return candidate;
  }
  return 'com.goliveonradio.studio';
}

function escapeXml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildAndroidManifestXml(
  options: AndroidProjectExportOptions
): string {
  const appName = (options.appName || 'GO Live on radio').trim();

  return `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">

    <!-- Core Network & Offline Sync Permissions -->
    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
    <uses-permission android:name="android.permission.ACCESS_WIFI_STATE" />

    <!-- Extra Audio, Studio Mic, Bluetooth & USB OTG Permissions -->
    <uses-permission android:name="android.permission.RECORD_AUDIO" />
    <uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />
    <uses-permission android:name="android.permission.CAMERA" />
    <uses-permission android:name="android.permission.BLUETOOTH" android:maxSdkVersion="30" />
    <uses-permission android:name="android.permission.BLUETOOTH_CONNECT" />

    <!-- Background 24/7 Broadcast, Wake Lock & Battery Exemption -->
    <uses-permission android:name="android.permission.WAKE_LOCK" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_MICROPHONE" />
    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
    <uses-permission android:name="android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS" />

    <!-- Offline MP3 / Podcast Storage & External Media Library -->
    <uses-permission android:name="android.permission.READ_MEDIA_AUDIO" />
    <uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" android:maxSdkVersion="32" />
    <uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="29" />

    <uses-feature android:name="android.hardware.microphone" android:required="false" />
    <uses-feature android:name="android.hardware.usb.host" android:required="false" />
    <uses-feature android:name="android.hardware.camera" android:required="false" />

    <application
        android:allowBackup="true"
        android:icon="@mipmap/ic_launcher"
        android:roundIcon="@mipmap/ic_launcher_round"
        android:label="${escapeXml(appName)}"
        android:supportsRtl="true"
        android:usesCleartextTraffic="true"
        android:theme="@style/AppTheme">

        <activity
            android:name=".MainActivity"
            android:exported="true"
            android:launchMode="singleTask"
            android:configChanges="orientation|keyboardHidden|keyboard|screenSize|locale|smallestScreenSize|screenLayout|uiMode"
            android:windowSoftInputMode="adjustResize">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="audio/*" />
            </intent-filter>
        </activity>
    </application>
</manifest>
`;
}

export function buildMainActivityJava(rawAppId?: string): string {
  const appId = sanitizePackageId(rawAppId);
  return `package ${appId};

import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import java.util.ArrayList;
import java.util.List;

public class MainActivity extends BridgeActivity {
    private static final int STUDIO_PERMISSIONS_REQ = 9001;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // Keep Android screen & audio engine awake while broadcasting
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        requestAllStudioPermissions();

        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView != null) {
            WebSettings settings = webView.getSettings();
            settings.setJavaScriptEnabled(true);
            settings.setDomStorageEnabled(true);
            settings.setMediaPlaybackRequiresUserGesture(false);
            settings.setAllowFileAccess(true);
            settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        }
    }

    private void requestAllStudioPermissions() {
        List<String> needed = new ArrayList<>();
        needed.add(Manifest.permission.RECORD_AUDIO);
        needed.add(Manifest.permission.CAMERA);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            needed.add(Manifest.permission.BLUETOOTH_CONNECT);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            needed.add(Manifest.permission.READ_MEDIA_AUDIO);
            needed.add(Manifest.permission.POST_NOTIFICATIONS);
        } else {
            needed.add(Manifest.permission.READ_EXTERNAL_STORAGE);
        }

        List<String> toAsk = new ArrayList<>();
        for (String perm : needed) {
            if (ContextCompat.checkSelfPermission(this, perm) != PackageManager.PERMISSION_GRANTED) {
                toAsk.add(perm);
            }
        }
        if (!toAsk.isEmpty()) {
            ActivityCompat.requestPermissions(this, toAsk.toArray(new String[0]), STUDIO_PERMISSIONS_REQ);
        }
    }
}
`;
}

export function buildCapacitorConfigJson(
  options: AndroidProjectExportOptions
): string {
  const appId = sanitizePackageId(options.appId);
  const appName = (options.appName || 'GO Live on radio').trim();
  const backendOrigin = (options.backendOrigin || 'https://localhost:3000').replace(/\/+$/, '');

  return JSON.stringify(
    {
      appId,
      appName,
      webDir: 'dist',
      bundledWebDir: 'dist',
      server: {
        androidScheme: 'https',
        cleartext: true,
        allowNavigation: ['*'],
      },
      android: {
        allowMixedContent: true,
        captureInput: true,
        webContentsDebuggingEnabled: false,
      },
      plugins: {
        SplashScreen: {
          launchAutoHide: true,
          backgroundColor: '#06090c',
        },
      },
      offlineHybrid: {
        offlineCapablePercent: 50,
        onlineBroadcastUrl: backendOrigin,
        localStores: ['IndexedDB Audio Vault', 'Service Worker Cache', 'LocalStationConfig'],
      },
    },
    null,
    2
  );
}

export function buildGithubActionsApkWorkflowYml(
  options?: Pick<AndroidProjectExportOptions, 'appName'>
): string {
  const appLabel = (options?.appName || 'GO Live on radio').trim();
  return `name: Build Android app-debug.apk

on:
  push:
    branches: [ main, master ]
  workflow_dispatch:

permissions:
  contents: write

jobs:
  build-android-apk:
    name: Build Debug APK (${appLabel})
    runs-on: ubuntu-24.04

    steps:
      - name: Checkout repository
        uses: actions/checkout@v4

      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: '22'

      - name: Setup Java 21 JDK
        uses: actions/setup-java@v4
        with:
          distribution: 'temurin'
          java-version: '21'

      - name: Configure Android SDK & Licenses
        run: |
          SDK_DIR="\${ANDROID_HOME:-\${ANDROID_SDK_ROOT:-/usr/local/lib/android/sdk}}"
          echo "Using Android SDK directory: $SDK_DIR"
          if [ ! -d "$SDK_DIR" ]; then
            SDK_DIR="$HOME/android-sdk"
            mkdir -p "$SDK_DIR"
          fi

          if [ ! -w "$SDK_DIR" ] && command -v sudo >/dev/null 2>&1; then
            sudo mkdir -p "$SDK_DIR/licenses" "$SDK_DIR/platforms" "$SDK_DIR/build-tools" "$SDK_DIR/platform-tools"
            sudo chmod -R a+rwx "$SDK_DIR/licenses"
          fi

          for LIC_DIR in "$SDK_DIR/licenses" "$HOME/.android/licenses"; do
            mkdir -p "$LIC_DIR" || true
            printf "\\n24333f8a63b6825ea9c5514f83c2829b004d1fee\\n8933bad161af4178b1185d1a37fbf41ea5269c55\\nd56f5187479451eabf01fb78af6dfcb131a6481e\\n" > "$LIC_DIR/android-sdk-license"
            printf "\\n84831b9409646a918e30573bab4c9c91346d8abd\\n504667f4c0de7af1a06de9f4b1727b84351f2910\\n" > "$LIC_DIR/android-sdk-preview-license"
            printf "\\n33b6a2b64607f11b759f320ef9dff4ae5c47d97a\\n" > "$LIC_DIR/google-gdk-license"
          done

          echo "ANDROID_HOME=$SDK_DIR" >> "$GITHUB_ENV"
          echo "ANDROID_SDK_ROOT=$SDK_DIR" >> "$GITHUB_ENV"
          if [ -d "$SDK_DIR/platform-tools" ]; then
            echo "$SDK_DIR/platform-tools" >> "$GITHUB_PATH"
          fi

          if [ ! -d "$SDK_DIR/platforms/android-35" ] || [ ! -d "$SDK_DIR/build-tools/35.0.0" ]; then
            if [ ! -w "$SDK_DIR" ] && command -v sudo >/dev/null 2>&1; then
              sudo chmod -R a+rwx "$SDK_DIR/platforms" "$SDK_DIR/build-tools" "$SDK_DIR/platform-tools"
            fi
            SDKMANAGER=$(find "$SDK_DIR/cmdline-tools" -name sdkmanager \\( -type f -o -type l \\) 2>/dev/null | head -n 1 || true)
            if [ -z "$SDKMANAGER" ]; then
              SDKMANAGER=$(command -v sdkmanager || true)
            fi
            if [ -z "$SDKMANAGER" ]; then
              echo "Downloading Android command-line tools..."
              mkdir -p "$HOME/android-cmdline/cmdline-tools"
              curl -fsSL https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip -o /tmp/cmdline-tools.zip
              unzip -q /tmp/cmdline-tools.zip -d /tmp/cmdline-unpack
              rm -rf "$HOME/android-cmdline/cmdline-tools/latest"
              mv /tmp/cmdline-unpack/cmdline-tools "$HOME/android-cmdline/cmdline-tools/latest"
              SDKMANAGER="$HOME/android-cmdline/cmdline-tools/latest/bin/sdkmanager"
              chmod +x "$SDKMANAGER"
            fi
            printf 'y\\ny\\ny\\ny\\ny\\ny\\ny\\ny\\n' | "$SDKMANAGER" --sdk_root="$SDK_DIR" --licenses >/dev/null 2>&1 || true
            "$SDKMANAGER" --sdk_root="$SDK_DIR" "platform-tools" "platforms;android-35" "build-tools;35.0.0"
          else
            echo "Preinstalled Android SDK API 35 & build-tools 35.0.0 verified."
          fi

          ls -la "$SDK_DIR/platforms" "$SDK_DIR/build-tools" "$SDK_DIR/licenses"

      - name: Install web dependencies
        run: npm install --legacy-peer-deps

      - name: Build offline-ready web bundle (dist/)
        run: npm run build

      - name: Install Capacitor Android toolchain
        run: npm install --no-save --legacy-peer-deps @capacitor/core@^7.0.0 @capacitor/cli@^7.0.0 @capacitor/android@^7.0.0

      - name: Add Android platform & inject extra permissions
        run: |
          if [ ! -d "android" ]; then
            npx cap add android
          fi
          if [ -f "scripts/prepare-android-apk.mjs" ]; then
            node scripts/prepare-android-apk.mjs
          fi
          npx cap sync android
          echo "sdk.dir=$ANDROID_HOME" > android/local.properties

      - name: Compile app-debug.apk via Gradle
        run: |
          chmod +x android/gradlew
          cd android
          ./gradlew assembleDebug --no-daemon --stacktrace
          ls -lh app/build/outputs/apk/debug/app-debug.apk

      - name: Upload app-debug.apk to GitHub Actions Artifacts
        uses: actions/upload-artifact@v4
        with:
          name: app-debug-apk
          path: android/app/build/outputs/apk/debug/app-debug.apk
          if-no-files-found: error
          retention-days: 90

      - name: Publish downloadable APK to GitHub Releases
        uses: softprops/action-gh-release@v2
        continue-on-error: true
        with:
          tag_name: app-debug-latest
          name: "GO Live on radio — Android APK (Latest Debug Build)"
          body: |
            Independent 50% offline / 50% online Android APK built automatically via GitHub Actions.
            Includes extra runtime & manifest permissions (RECORD_AUDIO, WAKE_LOCK, FOREGROUND_SERVICE_MEDIA_PLAYBACK, BLUETOOTH_CONNECT, USB OTG host, READ_MEDIA_AUDIO, POST_NOTIFICATIONS, CAMERA).
          files: android/app/build/outputs/apk/debug/app-debug.apk
          make_latest: true
`;
}

export function buildAndroidStudioProjectFiles(
  options: AndroidProjectExportOptions
): ZipEntryInput[] {
  const appId = sanitizePackageId(options.appId);
  const appName = (options.appName || 'GO Live on radio').trim();
  const versionName = (options.versionName || '2.0.0').trim();
  const backendOrigin = (options.backendOrigin || 'https://localhost:3000').replace(/\/+$/, '');
  const packagePath = appId.replace(/\./g, '/');

  const manifestXml = buildAndroidManifestXml(options);
  const mainActivityJava = buildMainActivityJava(appId);
  const capacitorConfigJson = buildCapacitorConfigJson(options);
  const workflowYml = buildGithubActionsApkWorkflowYml({ appName });

  const packageJson = JSON.stringify(
    {
      name: 'go-live-on-radio-android',
      version: versionName,
      private: true,
      scripts: {
        'cap:add': 'npx cap add android',
        'cap:sync': 'npx cap sync android',
        'apk:debug': 'cd android && ./gradlew assembleDebug',
        'apk:release': 'cd android && ./gradlew assembleRelease',
      },
      dependencies: {
        '@capacitor/android': '^7.0.0',
        '@capacitor/core': '^7.0.0',
      },
      devDependencies: {
        '@capacitor/cli': '^7.0.0',
      },
    },
    null,
    2
  );

  const readmeTxt = [
    `${appName} — Independent 50% Offline Android App + app-debug.apk Builder`,
    '====================================================================',
    '',
    'OPTION A: Download app-debug.apk Directly in GitHub (No PC Setup Needed)',
    '1. Push/upload your project to GitHub (the .github/workflows/build-android-apk.yml file runs automatically).',
    '2. In GitHub, open the "Actions" tab -> "Build Android app-debug.apk" -> download "app-debug-apk" (app-debug.apk),',
    '   OR open "Releases" -> "GO Live on radio — Android APK (Latest Debug Build)" -> download app-debug.apk.',
    '3. Open app-debug.apk on your Android phone and tap Install.',
    '',
    'OPTION B: Build app-debug.apk Locally (Android Studio / Gradle)',
    '1. Run in project root: npm install && npm run build',
    '2. Run: npm install --no-save @capacitor/core@^7.0.0 @capacitor/cli@^7.0.0 @capacitor/android@^7.0.0',
    '3. Run: npx cap add android && node scripts/prepare-android-apk.mjs && npx cap sync android',
    '4. Run: cd android && ./gradlew assembleDebug',
    '5. Output APK: android/app/build/outputs/apk/debug/app-debug.apk',
    '',
    `Online Live Broadcast & Sync Backend: ${backendOrigin}`,
    '',
  ].join('\n');

  return [
    { name: 'capacitor.config.json', content: capacitorConfigJson },
    { name: 'package.json', content: packageJson },
    { name: '.github/workflows/build-android-apk.yml', content: workflowYml },
    { name: 'android/app/src/main/AndroidManifest.xml', content: manifestXml },
    { name: `android/app/src/main/java/${packagePath}/MainActivity.java`, content: mainActivityJava },
    { name: 'README_ANDROID_APK.txt', content: readmeTxt },
  ];
}

export function buildAndroidStudioProjectZipBytes(
  options: AndroidProjectExportOptions
): Uint8Array {
  return createZipArchive(buildAndroidStudioProjectFiles(options));
}
