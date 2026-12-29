import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ANDROID_EXTRA_PERMISSIONS,
  buildAndroidStudioProjectFiles,
  buildAndroidStudioProjectZipBytes,
  buildGithubActionsApkWorkflowYml,
  computeOfflineCapabilityReport,
} from './androidAppLogic.ts';

test('ANDROID_EXTRA_PERMISSIONS defines audio, background, offline, and hardware Android permissions', () => {
  const constants = new Set(ANDROID_EXTRA_PERMISSIONS.map((p) => p.androidConstant));
  assert.ok(constants.has('android.permission.RECORD_AUDIO'));
  assert.ok(constants.has('android.permission.WAKE_LOCK'));
  assert.ok(constants.has('android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK'));
  assert.ok(constants.has('android.permission.BLUETOOTH_CONNECT'));
  assert.ok(constants.has('android.permission.READ_MEDIA_AUDIO'));
  assert.ok(constants.has('android.permission.POST_NOTIFICATIONS'));
  assert.ok(constants.has('android.hardware.usb.host'));
});

test('computeOfflineCapabilityReport computes 50% offline vs 50% online hybrid studio readiness', () => {
  const offlineReport = computeOfflineCapabilityReport({
    isOnline: false,
    serviceWorkerReady: true,
    persistentStorageGranted: true,
    offlineTrackCount: 4,
    savedStationCount: 2,
    pendingSyncCount: 1,
    grantedExtraPermissions: 4,
    totalExtraPermissions: 6,
  });

  assert.equal(offlineReport.offlineReady, true);
  assert.equal(offlineReport.offlineEnginePercent, 50);
  assert.equal(offlineReport.onlineEnginePercent, 0);
  assert.equal(offlineReport.permissionScorePercent, 67);
  assert.ok(offlineReport.offlineCapabilities.some((c) => c.includes('4 tracks')));

  const onlineReport = computeOfflineCapabilityReport({
    isOnline: true,
    serviceWorkerReady: true,
    persistentStorageGranted: true,
    offlineTrackCount: 1,
    savedStationCount: 1,
    pendingSyncCount: 0,
    grantedExtraPermissions: 6,
    totalExtraPermissions: 6,
  });

  assert.equal(onlineReport.offlineEnginePercent, 50);
  assert.equal(onlineReport.onlineEnginePercent, 50);
  assert.equal(onlineReport.permissionScorePercent, 100);
});

test('buildAndroidStudioProjectFiles generates AndroidManifest.xml with extra permissions, MainActivity.java, GitHub APK workflow, and valid ZIP', () => {
  const files = buildAndroidStudioProjectFiles({
    appName: 'S Music FM & Studio',
    appId: 'com.goliveonradio.smusic',
    backendOrigin: 'https://ais-pre-example.run.app',
  });

  const manifest = files.find((f) => f.name.endsWith('AndroidManifest.xml'));
  const activity = files.find((f) => f.name.endsWith('MainActivity.java'));
  const capConfig = files.find((f) => f.name === 'capacitor.config.json');
  const workflow = files.find((f) => f.name === '.github/workflows/build-android-apk.yml');

  assert.ok(manifest && typeof manifest.content === 'string');
  assert.ok(manifest.content.includes('android.permission.RECORD_AUDIO'));
  assert.ok(manifest.content.includes('android.permission.WAKE_LOCK'));
  assert.ok(manifest.content.includes('android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK'));
  assert.ok(manifest.content.includes('android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS'));
  assert.ok(manifest.content.includes('android.permission.READ_MEDIA_AUDIO'));
  assert.ok(manifest.content.includes('android.hardware.usb.host'));

  assert.ok(activity && typeof activity.content === 'string');
  assert.ok(activity.content.includes('package com.goliveonradio.smusic;'));
  assert.ok(activity.content.includes('FLAG_KEEP_SCREEN_ON'));
  assert.ok(activity.content.includes('requestAllStudioPermissions'));

  assert.ok(capConfig && typeof capConfig.content === 'string');
  const parsedCap = JSON.parse(capConfig.content);
  assert.equal(parsedCap.appId, 'com.goliveonradio.smusic');
  assert.equal(parsedCap.offlineHybrid.offlineCapablePercent, 50);

  assert.ok(workflow && typeof workflow.content === 'string');
  assert.ok(workflow.content.includes('./gradlew assembleDebug'));
  assert.ok(workflow.content.includes('app-debug.apk'));
  assert.ok(workflow.content.includes('actions/upload-artifact@v4'));

  const directWorkflow = buildGithubActionsApkWorkflowYml({ appName: 'GO Live on radio' });
  assert.ok(directWorkflow.includes('softprops/action-gh-release@v2'));
  assert.ok(directWorkflow.includes('ANDROID_HOME='));
  assert.ok(directWorkflow.includes('sdk.dir='));
  assert.ok(directWorkflow.includes('--legacy-peer-deps @capacitor/core'));
  assert.ok(directWorkflow.includes("java-version: '21'"));
  assert.ok(!directWorkflow.includes('android-actions/setup-android@v3'));

  const zipBytes = buildAndroidStudioProjectZipBytes({
    appName: 'GO Live on radio',
    backendOrigin: 'https://ais-pre-example.run.app',
  });
  // PKZIP local header signature PK\x03\x04
  assert.equal(zipBytes[0], 0x50);
  assert.equal(zipBytes[1], 0x4b);
  assert.equal(zipBytes[2], 0x03);
  assert.equal(zipBytes[3], 0x04);
});
