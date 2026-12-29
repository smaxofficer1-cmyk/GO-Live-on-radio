import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const capConfigPath = path.join(rootDir, 'capacitor.config.json');

let capConfig = {
  appId: 'com.goliveonradio.studio',
  appName: 'GO Live on radio',
  webDir: 'dist',
};

if (fs.existsSync(capConfigPath)) {
  try {
    capConfig = {
      ...capConfig,
      ...JSON.parse(fs.readFileSync(capConfigPath, 'utf8')),
    };
  } catch {
    // Keep defaults cleanly
  }
}

const appId = String(capConfig.appId || 'com.goliveonradio.studio').trim();
const appName = String(capConfig.appName || 'GO Live on radio')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&apos;');
const packagePath = appId.replace(/\./g, '/');

const manifestXml = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="${appId}"
    android:versionCode="200"
    android:versionName="2.0.0">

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
        android:label="${appName}"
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

const mainActivityJava = `package ${appId};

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

const androidMainDir = path.join(rootDir, 'android', 'app', 'src', 'main');
if (fs.existsSync(androidMainDir)) {
  const manifestOut = path.join(androidMainDir, 'AndroidManifest.xml');
  fs.writeFileSync(manifestOut, manifestXml, 'utf8');

  const javaDir = path.join(androidMainDir, 'java', packagePath);
  fs.mkdirSync(javaDir, { recursive: true });
  fs.writeFileSync(path.join(javaDir, 'MainActivity.java'), mainActivityJava, 'utf8');

  const icon512 = path.join(rootDir, 'public', 'pwa-512x512.png');
  const icon192 = path.join(rootDir, 'public', 'pwa-192x192.png');
  const sourceLarge = fs.existsSync(icon512) ? icon512 : icon192;
  const sourceSmall = fs.existsSync(icon192) ? icon192 : icon512;

  if (fs.existsSync(sourceLarge)) {
    const densities = [
      { dir: 'mipmap-mdpi', src: sourceSmall },
      { dir: 'mipmap-hdpi', src: sourceSmall },
      { dir: 'mipmap-xhdpi', src: sourceLarge },
      { dir: 'mipmap-xxhdpi', src: sourceLarge },
      { dir: 'mipmap-xxxhdpi', src: sourceLarge },
    ];
    for (const { dir, src } of densities) {
      const targetDir = path.join(androidMainDir, 'res', dir);
      if (!fs.existsSync(targetDir)) continue;
      fs.copyFileSync(src, path.join(targetDir, 'ic_launcher.png'));
      fs.copyFileSync(src, path.join(targetDir, 'ic_launcher_round.png'));
      if (fs.existsSync(path.join(targetDir, 'ic_launcher_foreground.png'))) {
        fs.copyFileSync(src, path.join(targetDir, 'ic_launcher_foreground.png'));
      }
    }
  }
  console.log('Prepared AndroidManifest.xml, MainActivity.java, and launcher icons.');
} else {
  console.log('Notice: android/ directory not yet created; run "npx cap add android" first.');
}
