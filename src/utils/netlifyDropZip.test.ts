import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildNetlifyDropBundleFiles,
  buildNetlifyDropZipBytes,
  computeCrc32,
  createZipArchive,
} from './netlifyDropZip.ts';

test('computeCrc32 computes standard IEEE CRC-32 checksum', () => {
  const crc = computeCrc32(new TextEncoder().encode('123456789'));
  assert.equal(crc, 0xcbf43926);
});

test('createZipArchive writes valid PKZIP local headers, central directory, and EOCD', () => {
  const bytes = createZipArchive([
    { name: 'hello.txt', content: 'Hello Radio' },
    { name: '_redirects', content: '/* /index.html 200' },
  ]);

  // Local file header signature PK\x03\x04
  assert.equal(bytes[0], 0x50);
  assert.equal(bytes[1], 0x4b);
  assert.equal(bytes[2], 0x03);
  assert.equal(bytes[3], 0x04);

  // End of Central Directory signature PK\x05\x06 at bytes.length - 22
  const eocdOffset = bytes.length - 22;
  assert.equal(bytes[eocdOffset], 0x50);
  assert.equal(bytes[eocdOffset + 1], 0x4b);
  assert.equal(bytes[eocdOffset + 2], 0x05);
  assert.equal(bytes[eocdOffset + 3], 0x06);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(view.getUint16(eocdOffset + 8, true), 2);
  assert.equal(view.getUint16(eocdOffset + 10, true), 2);
});

test('buildNetlifyDropBundleFiles builds HTML5 listener page, _redirects, netlify.toml, playlists, and escapes XSS safely', () => {
  const files = buildNetlifyDropBundleFiles({
    stationName: 'S Music <FM>',
    slug: 's-music-fm',
    genre: 'Afrobeats',
    tagline: '24/7 Nonstop Vibes',
    backendOrigin: 'https://ais-pre-example.europe-west1.run.app/',
  });

  const fileMap = new Map(files.map((f) => [f.name, String(f.content)]));
  assert.ok(fileMap.has('index.html'));
  assert.ok(fileMap.has('_redirects'));
  assert.ok(fileMap.has('netlify.toml'));
  assert.ok(fileMap.has('listen.m3u'));
  assert.ok(fileMap.has('listen.pls'));
  assert.ok(fileMap.has('README.txt'));

  const html = fileMap.get('index.html') || '';
  assert.match(html, /S Music &lt;FM&gt;/);
  assert.match(html, /https:\/\/ais-pre-example\.europe-west1\.run\.app\/api\/hosting\/stations\/s-music-fm\/stream\.mp3/);
  assert.doesNotMatch(html, /<FM> — Listen Live/);

  const redirects = fileMap.get('_redirects') || '';
  assert.match(redirects, /\/stream\.mp3\s+https:\/\/ais-pre-example\.europe-west1\.run\.app\/api\/hosting\/stations\/s-music-fm\/stream\.mp3\s+200!/);
  assert.match(redirects, /\/api\/\*\s+https:\/\/ais-pre-example\.europe-west1\.run\.app\/api\/:splat\s+200!/);
  assert.match(redirects, /\/\*\s+\/index\.html\s+200/);

  const toml = fileMap.get('netlify.toml') || '';
  assert.match(toml, /Access-Control-Allow-Origin = "\*"/);
  assert.match(toml, /Content-Type = "audio\/mpeg"/);

  const zip = buildNetlifyDropZipBytes({
    stationName: 'S Music FM',
    slug: 's-music-fm',
    backendOrigin: 'https://ais-pre-example.europe-west1.run.app',
  });
  assert.ok(zip.length > 2000);
});
