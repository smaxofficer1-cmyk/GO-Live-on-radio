import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { PassThrough } from 'node:stream';
import net from 'net';
import {
  connectIcecast,
  connectIcecastHandshake,
  connectShoutcastHandshake,
} from './broadcastHandshakes.ts';

async function listenEphemeral(server: net.Server): Promise<number> {
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Expected TCP port address');
  }
  return addr.port;
}

test('connectIcecastHandshake succeeds via SOURCE with Host header and Zeno-style mount', async () => {
  let receivedHeaders = '';
  const server = net.createServer((socket) => {
    socket.on('data', (chunk) => {
      receivedHeaders += chunk.toString('utf8');
      if (receivedHeaders.includes('\r\n\r\n')) {
        socket.write('HTTP/1.0 200 OK\r\n\r\n');
      }
    });
  });

  try {
    const port = await listenEphemeral(server);
    const res = await connectIcecastHandshake({
      host: '127.0.0.1',
      port,
      mountPoint: 'tzgxpw2cprhvv/source',
      username: 'source',
      password: 'secret-password',
      stationName: 'Lagos Beats',
      bitrateKbps: 192,
      codec: 'MP3',
      useTls: false,
    });

    assert.equal(res.ok, true);
    assert.equal(res.methodUsed, 'SOURCE');
    assert.equal(res.chunkedTransfer, false);
    assert.match(receivedHeaders, /^SOURCE \/tzgxpw2cprhvv\/source ICE\/1\.0\r\n/);
    assert.match(receivedHeaders, /\r\nHost: 127\.0\.0\.1:/);
    assert.match(receivedHeaders, /\r\nice-audio-info: bitrate=192/);
    res.socket?.destroy();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('connectIcecastHandshake falls back automatically to PUT when SOURCE returns 405', async () => {
  const methodsSeen: string[] = [];
  const server = net.createServer((socket) => {
    let buf = '';
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (!buf.includes('\r\n\r\n')) return;
      const firstLine = buf.split('\r\n')[0] || '';
      methodsSeen.push(firstLine);
      if (firstLine.startsWith('SOURCE ')) {
        socket.write('HTTP/1.1 405 Method Not Allowed\r\n\r\n');
        socket.end();
      } else if (firstLine.startsWith('PUT ')) {
        socket.write('HTTP/1.1 100 Continue\r\n\r\n');
      }
    });
  });

  try {
    const port = await listenEphemeral(server);
    const res = await connectIcecastHandshake({
      host: '127.0.0.1',
      port,
      mountPoint: '/live',
      username: 'source',
      password: 'secret',
      stationName: 'Fallback FM',
      bitrateKbps: 128,
      codec: 'MP3',
      useTls: false,
    });

    assert.equal(res.ok, true);
    assert.equal(res.methodUsed, 'PUT');
    assert.equal(res.chunkedTransfer, true);
    assert.equal(methodsSeen.length, 2);
    assert.match(methodsSeen[0], /^SOURCE \/live ICE\/1\.0/);
    assert.match(methodsSeen[1], /^PUT \/live HTTP\/1\.1/);
    res.socket?.destroy();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('connectShoutcastHandshake retries credential formats on v2 and sends icy headers', async () => {
  const attempts: string[] = [];
  let acceptedHeaders = '';

  const server = net.createServer((socket) => {
    let stage: 'auth' | 'headers' = 'auth';
    let buf = '';
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (stage === 'auth') {
        const nl = buf.indexOf('\n');
        if (nl < 0) return;
        const line = buf.slice(0, nl).trim();
        attempts.push(line);
        if (line === 'source:sc-pass') {
          stage = 'headers';
          buf = buf.slice(nl + 1);
          socket.write('OK2\r\nicy-caps:11\r\n\r\n');
        } else {
          socket.write('Invalid Password\r\n');
          socket.end();
        }
      } else {
        acceptedHeaders += buf;
        buf = '';
      }
    });
  });

  try {
    const port = await listenEphemeral(server);
    const res = await connectShoutcastHandshake({
      host: '127.0.0.1',
      port,
      password: 'sc-pass',
      username: 'source',
      stationName: 'Shoutcast Hub',
      bitrateKbps: 192,
      codec: 'MP3',
      shoutcastVersion: 'v2',
      useTls: false,
    });

    assert.equal(res.ok, true);
    assert.deepEqual(attempts, ['sc-pass', 'source:sc-pass']);
    await new Promise((r) => setTimeout(r, 30));
    assert.match(acceptedHeaders, /icy-name:Shoutcast Hub/);
    assert.match(acceptedHeaders, /content-type:audio\/mpeg/);
    res.socket?.destroy();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('connectShoutcastHandshake v1 falls back cleanly to port + 1 when primary port refuses', async () => {
  const sourcePortServer = net.createServer((socket) => {
    let buf = '';
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (buf.includes('\n')) {
        const firstLine = buf.split(/\r?\n/)[0];
        if (firstLine === 'v1pass') {
          socket.write('OK\r\n');
        } else {
          socket.write('invalid password\r\n');
          socket.end();
        }
      }
    });
  });

  let sourcePort = 0;
  try {
    // Bind two adjacent TCP ports dynamically by finding a free base port where port and port+1 work
    const baseProbe = net.createServer();
    sourcePort = await listenEphemeral(baseProbe);
    const closedBasePort = sourcePort - 1;
    await new Promise<void>((r) => baseProbe.close(() => r()));

    await new Promise<void>((resolve) => {
      sourcePortServer.listen(sourcePort, '127.0.0.1', () => resolve());
    });

    const res = await connectShoutcastHandshake({
      host: '127.0.0.1',
      port: closedBasePort,
      password: 'v1pass',
      stationName: 'SCv1 Station',
      bitrateKbps: 128,
      codec: 'MP3',
      shoutcastVersion: 'v1',
      useTls: false,
    });

    assert.equal(res.ok, true);
    assert.equal(res.effectivePort, sourcePort);
    res.socket?.destroy();
  } finally {
    await new Promise<void>((resolve) => sourcePortServer.close(() => resolve()));
  }
});

test('connectShoutcastHandshake v2 falls back to port + 1 and uses Stream ID from mountPoint', async () => {
  const { extractShoutcastStreamId } = await import('./broadcastHandshakes.ts');
  assert.equal(extractShoutcastStreamId('/2'), '2');
  assert.equal(extractShoutcastStreamId('sid=3'), '3');
  assert.equal(extractShoutcastStreamId('/live'), '1');

  const sourceServer = net.createServer((socket) => {
    let buf = '';
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (buf.includes('\n')) {
        const firstLine = buf.split(/\r?\n/)[0];
        if (firstLine === '2:dj:pass99') {
          socket.write('OK2\r\nicy-caps:11\r\n\r\n');
        } else {
          socket.write('Invalid Password\r\n');
          socket.end();
        }
      }
    });
  });

  const baseProbe = net.createServer();
  const sourcePort = await listenEphemeral(baseProbe);
  const closedBasePort = sourcePort - 1;
  await new Promise<void>((r) => baseProbe.close(() => r()));

  await new Promise<void>((resolve) => {
    sourceServer.listen(sourcePort, '127.0.0.1', () => resolve());
  });

  try {
    const res = await connectShoutcastHandshake({
      host: '127.0.0.1',
      port: closedBasePort,
      password: 'pass99',
      username: 'dj',
      mountPoint: '/2',
      stationName: 'Centova v2 SC',
      bitrateKbps: 192,
      codec: 'MP3',
      shoutcastVersion: 'v2',
      useTls: false,
    });
    assert.equal(res.ok, true);
    assert.equal(res.effectivePort, sourcePort);
    res.socket?.destroy();
  } finally {
    await new Promise<void>((resolve) => sourceServer.close(() => resolve()));
  }
});

test('connectIcecastHandshake falls back to SOURCE HTTP/1.0 when ICE/1.0 and PUT both reject', async () => {
  const seen: string[] = [];
  const server = net.createServer((socket) => {
    let buf = '';
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (!buf.includes('\r\n\r\n')) return;
      const line = buf.split('\r\n')[0] || '';
      seen.push(line);
      if (line.endsWith('ICE/1.0')) {
        socket.write('HTTP/1.0 505 Version Not Supported\r\n\r\n');
        socket.end();
      } else if (line.startsWith('PUT ')) {
        socket.write('HTTP/1.1 405 Method Not Allowed\r\n\r\n');
        socket.end();
      } else if (line.endsWith('HTTP/1.0')) {
        socket.write('HTTP/1.0 200 OK\r\n\r\n');
      }
    });
  });

  try {
    const port = await listenEphemeral(server);
    const res = await connectIcecastHandshake({
      host: '127.0.0.1',
      port,
      mountPoint: 'live',
      username: 'source',
      password: 'pw',
      stationName: 'FastCast Bridge',
      bitrateKbps: 128,
      codec: 'MP3',
      useTls: false,
    });

    assert.equal(res.ok, true);
    assert.equal(res.methodUsed, 'SOURCE-HTTP');
    assert.equal(seen.length, 3);
    res.socket?.destroy();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('connectIcecastHandshake recovers via Plain TCP when forced useTls hits a plaintext port (ERR_SSL_WRONG_VERSION_NUMBER)', async () => {
  const server = net.createServer((socket) => {
    let buf = '';
    socket.on('data', (chunk) => {
      // If a TLS ClientHello arrives (starts with 0x16), reply with plaintext HTTP 400 so OpenSSL throws ERR_SSL_WRONG_VERSION_NUMBER
      if (buf.length === 0 && chunk[0] === 0x16) {
        socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
        return;
      }
      buf += chunk.toString('utf8');
      if (buf.includes('\r\n\r\n')) {
        socket.write('HTTP/1.0 200 OK\r\n\r\n');
      }
    });
  });

  try {
    const port = await listenEphemeral(server);
    const res = await connectIcecastHandshake({
      host: '127.0.0.1',
      port,
      mountPoint: '/tzgxpw2cprhvv/source',
      username: 'source',
      password: 'secret',
      stationName: 'Zeno Plain Port Test',
      bitrateKbps: 192,
      codec: 'MP3',
      useTls: true,
    });

    assert.equal(res.ok, true);
    assert.equal(res.usedTls, false);
    assert.equal(res.methodUsed, 'SOURCE');
    assert.match(res.message, /auto-switched to Plain TCP/i);
    res.socket?.destroy();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('connectIcecastHandshake retries PUT when proxy resets (ECONNRESET) SOURCE ICE/1.0', async () => {
  const seenMethods: string[] = [];
  const server = net.createServer((socket) => {
    let buf = '';
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (!buf.includes('\r\n\r\n')) return;
      const firstLine = buf.split('\r\n')[0] || '';
      seenMethods.push(firstLine);
      if (firstLine.startsWith('SOURCE ') && firstLine.endsWith('ICE/1.0')) {
        // Hard TCP RST simulating reverse proxy rejecting legacy ICE/1.0 verb
        socket.resetAndDestroy();
        return;
      }
      if (firstLine.startsWith('PUT ')) {
        socket.write('HTTP/1.1 100 Continue\r\n\r\n');
      }
    });
  });

  try {
    const port = await listenEphemeral(server);
    const res = await connectIcecastHandshake({
      host: '127.0.0.1',
      port,
      mountPoint: '/tzgxpw2cprhvv/source',
      username: 'source',
      password: 'secret',
      stationName: 'Proxy Reset Test',
      bitrateKbps: 128,
      codec: 'MP3',
      useTls: false,
    });

    assert.equal(res.ok, true);
    assert.equal(res.methodUsed, 'PUT');
    assert.equal(seenMethods.length, 2);
    assert.match(seenMethods[0], /^SOURCE \/tzgxpw2cprhvv\/source ICE\/1\.0/);
    assert.match(seenMethods[1], /^PUT \/tzgxpw2cprhvv\/source HTTP\/1\.1/);
    res.socket?.destroy();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('connectShoutcastHandshake recovers via Plain TCP when forced useTls hits plaintext port', async () => {
  const server = net.createServer((socket) => {
    let buf = '';
    socket.on('data', (chunk) => {
      if (buf.length === 0 && chunk[0] === 0x16) {
        socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
        return;
      }
      buf += chunk.toString('utf8');
      if (buf.includes('\n')) {
        const line = buf.split(/\r?\n/)[0];
        if (line === 'sc-secret') {
          socket.write('OK2\r\nicy-caps:11\r\n\r\n');
        } else {
          socket.end('Invalid Password\r\n');
        }
      }
    });
  });

  try {
    const port = await listenEphemeral(server);
    const res = await connectShoutcastHandshake({
      host: '127.0.0.1',
      port,
      password: 'sc-secret',
      stationName: 'SC Plain Fallback',
      bitrateKbps: 128,
      codec: 'MP3',
      shoutcastVersion: 'v2',
      useTls: true,
    });

    assert.equal(res.ok, true);
    assert.equal(res.usedTls, false);
    res.socket?.destroy();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('formatTlsErrorHint gives friendly guidance and strips raw OpenSSL source paths', async () => {
  const { formatTlsErrorHint } = await import('./broadcastHandshakes.ts');
  const err = Object.assign(
    new Error(
      '8058E0036B7F0000:error:0A00010B:ssl routines:tls_validate_record_header:wrong version number:../deps/openssl/openssl/ssl/record/methods/tlsany_meth.c:848:'
    ),
    { code: 'ERR_SSL_WRONG_VERSION_NUMBER' }
  );
  const hint = formatTlsErrorHint(err, 'link.zeno.fm', 80, true);
  assert.match(hint, /Port 80 on link\.zeno\.fm expects an unencrypted TCP connection/i);
  assert.equal(hint.includes('openssl'), false);
});

test('connectIcecast validates required ICECAST_URL, protocol, and private-host protection', () => {
  const prevUrl = process.env.ICECAST_URL;
  const dummyStream = new PassThrough();

  try {
    delete process.env.ICECAST_URL;
    assert.throws(() => connectIcecast(dummyStream), /ICECAST_URL environment variable is required/);

    process.env.ICECAST_URL = 'ftp://stream.example.com:21/live.mp3';
    assert.throws(() => connectIcecast(dummyStream), /Only HTTP and HTTPS are supported/);

    process.env.ICECAST_URL = 'http://127.0.0.1:8000/live.mp3';
    assert.throws(() => connectIcecast(dummyStream), /Private or localhost Icecast targets are blocked/);

    process.env.ICECAST_URL = 'http://169.254.169.254/latest/meta-data';
    assert.throws(() => connectIcecast(dummyStream), /Private or localhost Icecast targets are blocked/);
  } finally {
    if (prevUrl === undefined) delete process.env.ICECAST_URL;
    else process.env.ICECAST_URL = prevUrl;
    dummyStream.destroy();
  }
});

test('connectIcecast pipes audio over HTTP PUT with Basic auth and Icecast headers from env vars', async () => {
  const prevUrl = process.env.ICECAST_URL;
  const prevUser = process.env.ICECAST_USERNAME;
  const prevPass = process.env.ICECAST_PASSWORD;

  let capturedMethod = '';
  let capturedUrl = '';
  let capturedAuth = '';
  let capturedContentType = '';
  let capturedUserAgent = '';
  const receivedChunks: Buffer[] = [];

  const server = http.createServer((req, res) => {
    capturedMethod = req.method || '';
    capturedUrl = req.url || '';
    capturedAuth = req.headers.authorization || '';
    capturedContentType = String(req.headers['content-type'] || '');
    capturedUserAgent = String(req.headers['user-agent'] || '');
    req.on('data', (chunk: Buffer) => receivedChunks.push(chunk));
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('OK');
    });
  });

  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    process.env.ICECAST_URL = `http://127.0.0.1:${port}/live.mp3?quality=high`;
    process.env.ICECAST_USERNAME = 'source';
    process.env.ICECAST_PASSWORD = 'super-secret-password';

    const audioStream = new PassThrough();
    const req = connectIcecast(audioStream, { allowPrivateHost: true });

    const responseStatus = await new Promise<number>((resolve, reject) => {
      req.on('response', (res) => resolve(res.statusCode || 0));
      req.on('error', reject);
      audioStream.write(Buffer.from('ID3-MP3-FRAME-1|'));
      audioStream.write(Buffer.from('ID3-MP3-FRAME-2'));
      audioStream.end();
    });

    assert.equal(responseStatus, 200);
    assert.equal(capturedMethod, 'PUT');
    assert.equal(capturedUrl, '/live.mp3?quality=high');
    assert.equal(
      capturedAuth,
      `Basic ${Buffer.from('source:super-secret-password').toString('base64')}`
    );
    assert.equal(capturedContentType, 'audio/mpeg');
    assert.equal(capturedUserAgent, 'MyRadioApp/1.0');
    assert.equal(Buffer.concat(receivedChunks).toString('utf8'), 'ID3-MP3-FRAME-1|ID3-MP3-FRAME-2');
  } finally {
    if (prevUrl === undefined) delete process.env.ICECAST_URL;
    else process.env.ICECAST_URL = prevUrl;
    if (prevUser === undefined) delete process.env.ICECAST_USERNAME;
    else process.env.ICECAST_USERNAME = prevUser;
    if (prevPass === undefined) delete process.env.ICECAST_PASSWORD;
    else process.env.ICECAST_PASSWORD = prevPass;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('connectIcecastHandshake falls back to PUT-DIRECT when PUT with Expect: 100-continue returns 417', async () => {
  const requestsSeen: string[] = [];
  const server = net.createServer((socket) => {
    let buf = '';
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (!buf.includes('\r\n\r\n')) return;
      requestsSeen.push(buf);
      const firstLine = buf.split('\r\n')[0] || '';
      if (firstLine.startsWith('SOURCE ')) {
        socket.end('HTTP/1.1 405 Method Not Allowed\r\n\r\n');
      } else if (firstLine.startsWith('PUT ') && buf.includes('Expect: 100-continue')) {
        socket.end('HTTP/1.1 417 Expectation Failed\r\n\r\n');
      } else if (firstLine.startsWith('PUT ')) {
        socket.write('HTTP/1.1 200 OK\r\n\r\n');
      }
    });
  });

  try {
    const port = await listenEphemeral(server);
    const res = await connectIcecastHandshake({
      host: '127.0.0.1',
      port,
      mountPoint: '/live',
      username: 'source',
      password: 'secret',
      stationName: 'Direct PUT FM',
      bitrateKbps: 192,
      codec: 'MP3',
      useTls: false,
    });

    assert.equal(res.ok, true);
    assert.equal(res.methodUsed, 'PUT-DIRECT');
    assert.equal(res.chunkedTransfer, true);
    assert.equal(requestsSeen.length, 3);
    assert.equal(requestsSeen[2].includes('Expect: 100-continue'), false);
    res.socket?.destroy();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('formatTlsErrorHint suggests link.zeno.fm when linh.zeno.fm fails ENOTFOUND', async () => {
  const { formatTlsErrorHint } = await import('./broadcastHandshakes.ts');
  const err = Object.assign(new Error('getaddrinfo ENOTFOUND linh.zeno.fm'), {
    code: 'ENOTFOUND',
  });
  const hint = formatTlsErrorHint(err, 'linh.zeno.fm', 80, false);
  assert.match(hint, /Did you mean "link\.zeno\.fm"/i);
});

test('connectShoutcastHandshake preserves primary port invalid-password error when port + 1 refuses connection', async () => {
  const server = net.createServer((socket) => {
    let buf = '';
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (buf.includes('\n')) {
        socket.end('Invalid Password\r\n');
      }
    });
  });

  try {
    const port = await listenEphemeral(server);
    const res = await connectShoutcastHandshake({
      host: '127.0.0.1',
      port,
      password: 'wrong-password',
      stationName: 'SC Auth Preserve Test',
      bitrateKbps: 128,
      codec: 'MP3',
      shoutcastVersion: 'v2',
      useTls: false,
    });
    assert.equal(res.ok, false);
    assert.match(res.message, /rejected the source credentials/i);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('connectIcecastHandshake extracts JSON error body on HTTP 400 and does not try TLS on a plain-HTTP port', async () => {
  let tlsHandshakeAttempted = false;
  const server = net.createServer((socket) => {
    let sawFirstByte = false;
    socket.on('data', (chunk) => {
      if (!sawFirstByte) {
        sawFirstByte = true;
        if (chunk[0] === 0x16) {
          tlsHandshakeAttempted = true;
          socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
          return;
        }
      }
      socket.end(
        'HTTP/1.1 400 Bad Request\r\n\r\n{"message":"Mount: live or contentType: audio/mpeg is invalid"}'
      );
    });
  });

  try {
    const port = await listenEphemeral(server);
    const res = await connectIcecastHandshake({
      host: '127.0.0.1',
      port,
      mountPoint: '/live',
      username: 'source',
      password: 'secret',
      stationName: 'HTTP 400 Extract Test',
      bitrateKbps: 128,
      codec: 'MP3',
      useTls: undefined,
    });

    assert.equal(res.ok, false);
    assert.equal(tlsHandshakeAttempted, false);
    assert.match(res.message, /Mount: live or contentType: audio\/mpeg is invalid/i);
    assert.equal(/expects an unencrypted/i.test(res.message), false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
