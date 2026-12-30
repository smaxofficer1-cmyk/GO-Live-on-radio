import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildApiUrl,
  DEFAULT_SHARED_BACKEND_ORIGIN,
  formatStudioNetworkError,
  getEffectiveBackendDisplayOrigin,
  isAllowedCorsOrigin,
  isNativeCapacitorRuntime,
  parseJsonResponseSafe,
  resolveApiBaseUrl,
  resolveMediaUrl,
} from './apiOrigin.ts';

test('isNativeCapacitorRuntime detects Capacitor Android APK vs web dev & Cloud Run', () => {
  assert.equal(
    isNativeCapacitorRuntime({ protocol: 'https:', hostname: 'localhost', port: '' }),
    true
  );
  assert.equal(
    isNativeCapacitorRuntime({ protocol: 'capacitor:', hostname: 'localhost', port: '' }),
    true
  );
  assert.equal(
    isNativeCapacitorRuntime({ protocol: 'http:', hostname: 'localhost', port: '' }),
    true
  );
  assert.equal(
    isNativeCapacitorRuntime({ protocol: 'http:', hostname: 'localhost', port: '3000' }),
    false
  );
  assert.equal(
    isNativeCapacitorRuntime({
      protocol: 'https:',
      hostname: 'ais-pre-swhq5qnfdpu23ixwb7upvj-72385080803.europe-west1.run.app',
      port: '',
    }),
    false
  );
  assert.equal(
    isNativeCapacitorRuntime({
      protocol: 'https:',
      hostname: 'ais-dev-demo.europe-west1.run.app',
      isCapacitorNative: true,
    }),
    true
  );
});

test('resolveApiBaseUrl & buildApiUrl keep same-origin on web and use Render backend inside Android APK', () => {
  const webUrl = buildApiUrl('/api/auth/login', {
    protocol: 'http:',
    hostname: 'localhost',
    port: '3000',
  });
  assert.equal(webUrl, '/api/auth/login');

  const apkUrl = buildApiUrl('/api/auth/login', {
    protocol: 'https:',
    hostname: 'localhost',
    port: '',
  });
  assert.equal(apkUrl, `${DEFAULT_SHARED_BACKEND_ORIGIN}/api/auth/login`);
  assert.equal(DEFAULT_SHARED_BACKEND_ORIGIN, 'https://go-live-on-radio.onrender.com');

  const customUrl = resolveApiBaseUrl({
    protocol: 'https:',
    hostname: 'localhost',
    port: '',
    customBackendOrigin: 'https://radio.example.com/',
  });
  assert.equal(customUrl, 'https://radio.example.com');

  assert.equal(
    getEffectiveBackendDisplayOrigin({
      protocol: 'https:',
      hostname: 'ais-dev-demo.europe-west1.run.app',
      origin: 'https://ais-dev-demo.europe-west1.run.app',
    }),
    DEFAULT_SHARED_BACKEND_ORIGIN
  );
});

test('resolveMediaUrl prefixes relative /api/ media paths on APK while leaving blobs intact', () => {
  const apkEnv = { protocol: 'https:', hostname: 'localhost', port: '' };
  assert.equal(
    resolveMediaUrl('/api/hosting/stations/test-fm/logo?v=2', apkEnv),
    `${DEFAULT_SHARED_BACKEND_ORIGIN}/api/hosting/stations/test-fm/logo?v=2`
  );
  assert.equal(resolveMediaUrl('blob:https://localhost/abc-123', apkEnv), 'blob:https://localhost/abc-123');
});

test('parseJsonResponseSafe rejects HTML index.html fallbacks with a friendly error instead of Unexpected token <', async () => {
  const htmlResp = new Response('<!doctype html><html><body>SPA</body></html>', {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
  await assert.rejects(() => parseJsonResponseSafe(htmlResp), /received web HTML instead of JSON/i);

  const jsonResp = new Response(JSON.stringify({ ok: true, token: 'abc' }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
  const parsed = await parseJsonResponseSafe<{ ok: boolean; token: string }>(jsonResp);
  assert.deepEqual(parsed, { ok: true, token: 'abc' });
});

test('isAllowedCorsOrigin allows Capacitor APK, Cloud Run, Render, Vercel, and Netlify origins', () => {
  assert.equal(isAllowedCorsOrigin('https://localhost'), true);
  assert.equal(isAllowedCorsOrigin('http://localhost'), true);
  assert.equal(isAllowedCorsOrigin('capacitor://localhost'), true);
  assert.equal(isAllowedCorsOrigin('https://my-site.netlify.app'), true);
  assert.equal(isAllowedCorsOrigin('https://go-live-on-radio.onrender.com'), true);
  assert.equal(isAllowedCorsOrigin('https://go-live-on-radio.vercel.app'), true);
  assert.equal(
    isAllowedCorsOrigin('https://ais-pre-swhq5qnfdpu23ixwb7upvj-72385080803.europe-west1.run.app'),
    true
  );
  assert.equal(isAllowedCorsOrigin('https://evil-domain.example'), false);
});

test('formatStudioNetworkError replaces raw Failed to fetch with actionable Android/offline guidance', () => {
  const authOnline = formatStudioNetworkError(
    new TypeError('Failed to fetch'),
    'https://ais-pre-example.run.app',
    'auth',
    true
  );
  assert.match(authOnline, /Continue with Google \/ Gmail/i);
  assert.match(authOnline, /Published Server URL/i);
  assert.equal(authOnline.includes('TypeError'), false);

  const broadcastOnline = formatStudioNetworkError(
    new TypeError('Failed to fetch'),
    'https://ais-pre-example.run.app',
    'broadcast',
    true
  );
  assert.match(broadcastOnline, /Backend Server URL/i);
  assert.match(broadcastOnline, /Android APK/i);

  const offlineMsg = formatStudioNetworkError(
    new TypeError('Failed to fetch'),
    'https://ais-pre-example.run.app',
    'auth',
    false
  );
  assert.match(offlineMsg, /currently offline/i);

  const explicitMsg = formatStudioNetworkError(
    new Error('Custom backend error'),
    'https://ais-pre-example.run.app',
    'broadcast',
    true
  );
  assert.equal(explicitMsg, 'Custom backend error');
});
