import http from 'node:http';
import https from 'node:https';
import type { Readable } from 'node:stream';
import { URL } from 'node:url';
import net from 'net';
import tls from 'tls';
import type { EncoderConfig } from '../types/studio.ts';
import { isPrivateOrMetadataHost, mapCodecToContentType } from './studioLogic.ts';

function sanitizeHeaderValue(val: string): string {
  return String(val || '').replace(/[\r\n]+/g, ' ').trim();
}

export interface HandshakeResult {
  ok: boolean;
  socket?: net.Socket | tls.TLSSocket;
  chunkedTransfer?: boolean;
  methodUsed?: 'SOURCE' | 'PUT' | 'PUT-DIRECT' | 'SOURCE-HTTP';
  effectivePort?: number;
  usedTls?: boolean;
  message: string;
}

export function isTlsProtocolMismatchError(err: NodeJS.ErrnoException): boolean {
  const code = (err.code || '').toUpperCase();
  const msg = (err.message || '').toLowerCase();
  return (
    code === 'ERR_SSL_WRONG_VERSION_NUMBER' ||
    code === 'ERR_SSL_PACKET_LENGTH_TOO_LONG' ||
    code === 'ERR_SSL_UNKNOWN_PROTOCOL' ||
    code === 'ERR_SSL_HTTP_REQUEST' ||
    code === 'EPROTO' ||
    msg.includes('wrong version number') ||
    msg.includes('packet length too long') ||
    msg.includes('tls_validate_record_header') ||
    msg.includes('http request')
  );
}

export function getTransportOrder(port: number, useTls?: boolean): boolean[] {
  if (typeof useTls === 'boolean') {
    // Allow automatic Plain-TCP recovery if forced SSL/TLS hits a plaintext port (e.g. :80)
    return useTls ? [true, false] : [false];
  }
  return port === 443 || port === 8443 || port === 9443 ? [true, false] : [false, true];
}

export function formatTlsErrorHint(
  err: NodeJS.ErrnoException,
  host: string,
  port: number,
  tlsMode: boolean
): string {
  const code = (err.code || '').toUpperCase();
  if (tlsMode && isTlsProtocolMismatchError(err)) {
    return `Port ${port} on ${host} expects an unencrypted TCP connection rather than SSL/TLS.`;
  }
  if (
    tlsMode &&
    (code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
      code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
      code === 'SELF_SIGNED_CERT_IN_CHAIN' ||
      code === 'ERR_TLS_CERT_ALTNAME_INVALID' ||
      code === 'CERT_HAS_EXPIRED')
  ) {
    return `SSL/TLS certificate verification failed for ${host}:${port}.`;
  }
  if (code === 'ECONNREFUSED') {
    return `Connection refused by ${host}:${port}. Verify the server host, port number, and mount point.`;
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    if (host.toLowerCase().includes('linh.zeno.fm')) {
      return `Could not resolve hostname "${host}". Did you mean "link.zeno.fm" (Zeno.fm ingest host)?`;
    }
    return `Could not resolve hostname "${host}". Check Server Host for typos.`;
  }
  const cleanDetail = String(err.message || code || 'network error')
    .replace(/\.\.\/deps\/openssl\/[^\s)]+/g, 'TLS handshake error')
    .trim();
  return `Cannot reach ${host}:${port} (${cleanDetail}).`;
}

function extractIcecastBodyDetail(buffer: string): string {
  const splitIdx = buffer.indexOf('\r\n\r\n') >= 0
    ? buffer.indexOf('\r\n\r\n') + 4
    : buffer.indexOf('\n\n') >= 0
      ? buffer.indexOf('\n\n') + 2
      : -1;
  if (splitIdx < 0) return '';
  const body = buffer.slice(splitIdx).trim();
  if (!body) return '';
  try {
    const parsed = JSON.parse(body) as { message?: string; error?: string };
    const msg = parsed?.message || parsed?.error;
    if (typeof msg === 'string' && msg.trim()) {
      return msg.trim();
    }
  } catch {
    // Plain-text body fallback
  }
  if (!body.startsWith('<')) {
    return body.replace(/\s+/g, ' ').slice(0, 180);
  }
  return '';
}

export async function connectIcecastHandshake(params: {
  host: string;
  port: number;
  mountPoint: string;
  username: string;
  password: string;
  stationName: string;
  bitrateKbps: number;
  codec: string;
  useTls?: boolean;
  timeoutMs?: number;
}): Promise<HandshakeResult> {
  const timeoutMs = params.timeoutMs ?? 6500;
  const cleanMount = params.mountPoint.startsWith('/')
    ? params.mountPoint
    : `/${params.mountPoint}`;
  const auth = Buffer.from(
    `${sanitizeHeaderValue(params.username || 'source')}:${params.password || ''}`
  ).toString('base64');
  const contentType = mapCodecToContentType(
    (params.codec || 'MP3') as EncoderConfig['codec']
  );
  const safeName = sanitizeHeaderValue(params.stationName || 'GO Live on radio');
  const bitrate = params.bitrateKbps || 192;

  type AttemptResult = HandshakeResult & {
    retryOther?: boolean;
    fatalAuth?: boolean;
    tlsMismatch?: boolean;
    methodNotAllowed?: boolean;
    httpStatus?: number;
  };

  const attemptMethod = (method: 'SOURCE' | 'PUT' | 'PUT-DIRECT' | 'SOURCE-HTTP', useTls: boolean) =>
    new Promise<AttemptResult>((resolve) => {
      let settled = false;
      let bodyWaitTimer: ReturnType<typeof setTimeout> | null = null;
      const done = (res: AttemptResult) => {
        if (settled) return;
        settled = true;
        if (bodyWaitTimer) {
          clearTimeout(bodyWaitTimer);
          bodyWaitTimer = null;
        }
        resolve(res);
      };

      const isDefaultPort = useTls ? params.port === 443 : params.port === 80;
      const hostHeader = isDefaultPort ? params.host : `${params.host}:${params.port}`;

      const socket: net.Socket | tls.TLSSocket = useTls
        ? tls.connect({
            host: params.host,
            port: params.port,
            autoSelectFamily: true,
            autoSelectFamilyAttemptTimeout: 1200,
            ...(net.isIP(params.host) === 0 ? { servername: params.host } : {}),
          } as tls.ConnectionOptions)
        : net.connect({
            host: params.host,
            port: params.port,
            autoSelectFamily: true,
            autoSelectFamilyAttemptTimeout: 1200,
          });

      socket.setTimeout(timeoutMs);

      const isPutMethod = method === 'PUT' || method === 'PUT-DIRECT';
      const reqText = isPutMethod
        ? [
            `PUT ${cleanMount} HTTP/1.1`,
            `Host: ${hostHeader}`,
            `Authorization: Basic ${auth}`,
            `User-Agent: GO-Live-on-radio/1.0`,
            `Content-Type: ${contentType}`,
            `Ice-Name: ${safeName}`,
            `Ice-Public: 1`,
            `Ice-Bitrate: ${bitrate}`,
            `Transfer-Encoding: chunked`,
            ...(method === 'PUT' ? ['Expect: 100-continue'] : []),
            '',
            '',
          ].join('\r\n')
        : [
            `${method === 'SOURCE-HTTP' ? `SOURCE ${cleanMount} HTTP/1.0` : `SOURCE ${cleanMount} ICE/1.0`}`,
            `Host: ${hostHeader}`,
            `Authorization: Basic ${auth}`,
            `User-Agent: GO-Live-on-radio/1.0`,
            `Content-Type: ${contentType}`,
            `ice-name: ${safeName}`,
            `ice-public: 1`,
            `ice-bitrate: ${bitrate}`,
            `ice-audio-info: bitrate=${bitrate};channels=2;samplerate=44100`,
            '',
            '',
          ].join('\r\n');

      let buffer = '';
      let transportConnected = false;

      const evaluateBuffer = (forceEnd: boolean) => {
        if (settled) return;
        const headerTerminatorIdx =
          buffer.indexOf('\r\n\r\n') >= 0
            ? buffer.indexOf('\r\n\r\n') + 4
            : buffer.indexOf('\n\n') >= 0
              ? buffer.indexOf('\n\n') + 2
              : -1;
        const hasTerminator = headerTerminatorIdx >= 0 || buffer.length > 2048;
        if (!hasTerminator && !forceEnd) return;

        const statusLine = buffer.split(/\r?\n/)[0]?.trim() || '';
        const codeMatch = statusLine.match(
          /(?:HTTP\/\d\.\d|ICE\/\d\.\d|ICY)\s+(\d{3})/i
        );
        const code = codeMatch ? Number(codeMatch[1]) : 0;

        if (code === 100 || code === 200 || code === 201 || code === 204) {
          socket.setTimeout(0);
          socket.removeAllListeners('data');
          socket.removeAllListeners('end');
          socket.removeAllListeners('close');
          socket.removeAllListeners('timeout');
          socket.removeAllListeners('error');
          const fallbackNote =
            params.useTls === true && !useTls ? ' (auto-switched to Plain TCP)' : '';
          done({
            ok: true,
            socket,
            chunkedTransfer: method === 'PUT' || method === 'PUT-DIRECT',
            methodUsed: method,
            effectivePort: params.port,
            usedTls: useTls,
            httpStatus: code,
            message: `Connected & authenticated to Icecast (${params.host}:${params.port}${cleanMount}${useTls ? ', TLS' : ''})${fallbackNote}.`,
          });
          return;
        }

        // Wait briefly for an HTTP error body (e.g. Zeno.fm JSON {"message":"..."}) if headers just arrived
        const trailingBody = headerTerminatorIdx >= 0 ? buffer.slice(headerTerminatorIdx).trim() : '';
        if (code > 0 && !forceEnd && !trailingBody && !bodyWaitTimer) {
          bodyWaitTimer = setTimeout(() => evaluateBuffer(true), 120);
          return;
        }

        socket.destroy();

        const bodyDetail = extractIcecastBodyDetail(buffer);
        const isZenoHost = params.host.toLowerCase().includes('zeno.fm');

        if (code === 401) {
          done({
            ok: false,
            fatalAuth: true,
            httpStatus: code,
            message: bodyDetail
              ? `Icecast rejected credentials (401: ${bodyDetail}). Check your Mount Point, Username ("source"), and Source Password.`
              : 'Icecast rejected credentials (401 Unauthorized). Check your mount point, username ("source"), and source password.',
          });
          return;
        }

        if (code === 403) {
          done({
            ok: false,
            fatalAuth: true,
            httpStatus: code,
            message: bodyDetail
              ? `Icecast mount "${cleanMount}" returned 403 Forbidden (${bodyDetail}).`
              : `Icecast mount "${cleanMount}" returned 403 Forbidden (mount already active or invalid credentials).`,
          });
          return;
        }

        if (code === 400 && bodyDetail) {
          const zenoMountHint =
            isZenoHost && /mount/i.test(bodyDetail)
              ? `Zeno.fm rejected mount "${cleanMount}" (${bodyDetail}). Copy your exact Mount Point and Source Password from Zeno Tools → Live Streaming.`
              : `Icecast server error (400): ${bodyDetail}`;
          done({
            ok: false,
            retryOther: true,
            fatalAuth: isZenoHost && /mount/i.test(bodyDetail),
            httpStatus: code,
            message: zenoMountHint,
          });
          return;
        }

        if (
          code === 400 ||
          code === 404 ||
          code === 405 ||
          code === 417 ||
          code === 501 ||
          code === 505 ||
          code === 0
        ) {
          const detailSuffix = bodyDetail ? ` (${bodyDetail})` : '';
          done({
            ok: false,
            retryOther: true,
            tlsMismatch: false,
            httpStatus: code || undefined,
            methodNotAllowed: code === 405 || code === 501,
            message: statusLine
              ? `${statusLine}${detailSuffix}`
              : `Icecast ${method} rejected by server (${useTls ? 'TLS' : 'TCP'}).`,
          });
          return;
        }

        done({
          ok: false,
          retryOther: false,
          httpStatus: code || undefined,
          message: bodyDetail
            ? `Icecast server responded: ${statusLine} (${bodyDetail}).`
            : `Icecast server responded: ${statusLine || 'Unexpected response'}.`,
        });
      };

      const connectEvent = useTls ? 'secureConnect' : 'connect';
      socket.once(connectEvent, () => {
        transportConnected = true;
        socket.write(reqText);
      });

      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        evaluateBuffer(false);
      });

      socket.once('end', () => {
        evaluateBuffer(true);
      });

      socket.once('close', () => {
        if (!settled) {
          evaluateBuffer(true);
        }
      });

      socket.once('timeout', () => {
        socket.destroy();
        done({
          ok: false,
          retryOther: true,
          tlsMismatch: useTls && !transportConnected,
          message: `Connection timed out connecting to Icecast ${params.host}:${params.port}. Check your Server Host and Port.`,
        });
      });

      socket.once('error', (err: NodeJS.ErrnoException) => {
        socket.destroy();
        const code = err.code || '';
        const tlsProtocolMismatch = useTls && isTlsProtocolMismatchError(err);
        const socketReset = code === 'ECONNRESET' || code === 'EPIPE';
        done({
          ok: false,
          retryOther: tlsProtocolMismatch || socketReset,
          tlsMismatch: tlsProtocolMismatch,
          message: formatTlsErrorHint(err, params.host, params.port, useTls),
        });
      });
    });

  const transports = getTransportOrder(params.port, params.useTls);
  let lastMessage = `Cannot reach Icecast ${params.host}:${params.port}.`;

  for (let tIdx = 0; tIdx < transports.length; tIdx += 1) {
    const useTls = transports[tIdx];
    const first = await attemptMethod('SOURCE', useTls);
    if (first.ok) return first;
    lastMessage = first.message;
    if (first.fatalAuth) return first;

    let anyHttpResponse = Boolean(first.httpStatus && first.httpStatus > 0);
    let anyTlsMismatch = Boolean(first.tlsMismatch);

    // If TLS itself mismatched on the TLS attempt, immediately fall back to Plain TCP
    if (first.tlsMismatch) {
      if (tIdx + 1 < transports.length) continue;
      break;
    }

    if (first.retryOther) {
      const second = await attemptMethod('PUT', useTls);
      if (second.ok) return second;
      if (second.httpStatus && second.httpStatus > 0) anyHttpResponse = true;
      if (second.tlsMismatch) anyTlsMismatch = true;
      if (second.fatalAuth) return second;
      if (second.message && !second.message.includes('rejected by server')) {
        lastMessage = second.message;
      }

      if (second.retryOther && !second.tlsMismatch) {
        let shouldTrySourceHttp = true;
        if (!second.methodNotAllowed) {
          const directPut = await attemptMethod('PUT-DIRECT', useTls);
          if (directPut.ok) return directPut;
          if (directPut.httpStatus && directPut.httpStatus > 0) anyHttpResponse = true;
          if (directPut.tlsMismatch) anyTlsMismatch = true;
          if (directPut.fatalAuth) return directPut;
          if (directPut.message && !directPut.message.includes('rejected by server')) {
            lastMessage = directPut.message;
          }
          shouldTrySourceHttp = Boolean(directPut.retryOther && !directPut.tlsMismatch);
        }

        if (shouldTrySourceHttp) {
          const third = await attemptMethod('SOURCE-HTTP', useTls);
          if (third.ok) return third;
          if (third.httpStatus && third.httpStatus > 0) anyHttpResponse = true;
          if (third.tlsMismatch) anyTlsMismatch = true;
          if (third.fatalAuth) return third;
          if (third.message && !third.message.includes('rejected by server')) {
            lastMessage = third.message;
          }
        }
      }
    }

    // Never fall back to the opposite transport once the server already responded with an HTTP status!
    if (anyHttpResponse || (params.useTls === true && !anyTlsMismatch)) {
      break;
    }
  }

  return {
    ok: false,
    message: lastMessage,
  };
}

export function extractShoutcastStreamId(mountPoint?: string): string {
  const clean = (mountPoint || '').replace(/^\/+|\/+$/g, '').trim();
  if (/^\d+$/.test(clean)) return clean;
  const sidMatch = clean.match(/(?:sid|stream)=?(\d+)/i);
  if (sidMatch) return sidMatch[1];
  return '1';
}

export async function connectShoutcastHandshake(params: {
  host: string;
  port: number;
  password: string;
  username?: string;
  mountPoint?: string;
  stationName: string;
  bitrateKbps: number;
  codec?: string;
  shoutcastVersion?: 'v1' | 'v2';
  useTls?: boolean;
  timeoutMs?: number;
}): Promise<HandshakeResult> {
  const version = params.shoutcastVersion || 'v2';
  const timeoutMs = params.timeoutMs ?? 6500;
  const scContentType = mapCodecToContentType(
    (params.codec || 'MP3') as EncoderConfig['codec']
  );

  const cleanUser = sanitizeHeaderValue(params.username || '');
  const cleanPass = sanitizeHeaderValue(params.password || '');
  const sid = extractShoutcastStreamId(params.mountPoint);

  const rawCandidates =
    version === 'v2'
      ? cleanUser && cleanUser !== 'source'
        ? [
            `${cleanUser}:${cleanPass}`,
            `${sid}:${cleanUser}:${cleanPass}`,
            cleanPass,
            `${sid}:${cleanPass}`,
          ]
        : [
            cleanPass,
            `source:${cleanPass}`,
            `${sid}:${cleanPass}`,
            `${sid}:source:${cleanPass}`,
            `admin:${cleanPass}`,
          ]
      : cleanUser && cleanUser !== 'source'
        ? [cleanPass, `${cleanUser}:${cleanPass}`]
        : [cleanPass];

  const passwordCandidates = Array.from(new Set(rawCandidates.filter((c) => c.length > 0)));
  if (passwordCandidates.length === 0) {
    return {
      ok: false,
      message: 'Shoutcast source password is required.',
    };
  }

  const skipAdjacentPort = params.port === 80 || params.port === 443 || params.port === 8443;
  const portsToTry =
    !skipAdjacentPort && params.port < 65535 ? [params.port, params.port + 1] : [params.port];
  const transports = getTransportOrder(params.port, params.useTls);

  const attemptShoutcast = (targetPort: number, sourceLine: string, useTls: boolean) =>
    new Promise<
      HandshakeResult & {
        wrongPort?: boolean;
        authRejected?: boolean;
        transportMismatch?: boolean;
      }
    >((resolve) => {
      let settled = false;
      const done = (
        res: HandshakeResult & {
          wrongPort?: boolean;
          authRejected?: boolean;
          transportMismatch?: boolean;
        }
      ) => {
        if (settled) return;
        settled = true;
        resolve(res);
      };

      const socket: net.Socket | tls.TLSSocket = useTls
        ? tls.connect({
            host: params.host,
            port: targetPort,
            autoSelectFamily: true,
            autoSelectFamilyAttemptTimeout: 1200,
            ...(net.isIP(params.host) === 0 ? { servername: params.host } : {}),
          } as tls.ConnectionOptions)
        : net.connect({
            host: params.host,
            port: targetPort,
            autoSelectFamily: true,
            autoSelectFamilyAttemptTimeout: 1200,
          });

      socket.setTimeout(timeoutMs);
      let buffer = '';

      const connectEvent = useTls ? 'secureConnect' : 'connect';
      socket.once(connectEvent, () => {
        socket.write(`${sourceLine}\r\n`);
      });

      const checkBuffer = (forceEnd: boolean) => {
        const trimmed = buffer.trim();
        if (/^(?:OK2|OK|\+OK)\b/im.test(trimmed)) {
          const headers = [
            `icy-name:${sanitizeHeaderValue(params.stationName || 'GO Live on radio')}`,
            `icy-genre:Radio`,
            `icy-pub:1`,
            `icy-br:${params.bitrateKbps || 192}`,
            `icy-url:https://goliveonradio.fm`,
            `icy-irc:N/A`,
            `icy-icq:N/A`,
            `icy-aim:N/A`,
            `content-type:${scContentType}`,
            '',
            '',
          ].join('\r\n');
          socket.write(headers);
          socket.setTimeout(0);
          socket.removeAllListeners('data');
          socket.removeAllListeners('end');
          socket.removeAllListeners('close');
          socket.removeAllListeners('timeout');
          socket.removeAllListeners('error');
          done({
            ok: true,
            socket,
            effectivePort: targetPort,
            usedTls: useTls,
            message: `Connected & authenticated to Shoutcast ${version} (${params.host}:${targetPort}${useTls ? ', TLS' : ''}).`,
          });
          return;
        }

        if (/^HTTP\/\d\.\d/i.test(trimmed)) {
          socket.destroy();
          done({
            ok: false,
            wrongPort: true,
            message: `Port ${targetPort} responded as a listener web port rather than a Shoutcast source port.`,
          });
          return;
        }

        if (/invalid password|nak/i.test(trimmed) || (forceEnd && trimmed.length > 0) || buffer.length > 512) {
          socket.destroy();
          done({
            ok: false,
            authRejected: true,
            message: `Shoutcast ${version} rejected the source credentials on ${params.host}:${targetPort}.`,
          });
          return;
        }

        if (forceEnd) {
          socket.destroy();
          done({
            ok: false,
            authRejected: true,
            transportMismatch: true,
            message: `Shoutcast ${version} closed the connection during authentication on ${params.host}:${targetPort}.`,
          });
        }
      };

      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        checkBuffer(false);
      });

      socket.once('end', () => checkBuffer(true));
      socket.once('close', () => {
        if (!settled) checkBuffer(true);
      });

      socket.once('timeout', () => {
        socket.destroy();
        done({
          ok: false,
          transportMismatch: true,
          message: `Connection timed out connecting to Shoutcast ${params.host}:${targetPort}.`,
        });
      });

      socket.once('error', (err: NodeJS.ErrnoException) => {
        socket.destroy();
        const code = err.code || '';
        const tlsProtocolMismatch = useTls && isTlsProtocolMismatchError(err);
        done({
          ok: false,
          wrongPort: code === 'ECONNREFUSED',
          transportMismatch: tlsProtocolMismatch || code === 'ECONNRESET',
          message: formatTlsErrorHint(err, params.host, targetPort, useTls),
        });
      });
    });

  let lastMessage = `Cannot reach Shoutcast server ${params.host}:${params.port}.`;
  let primaryAuthMessage = '';

  for (const useTls of transports) {
    let portLevelTransportMismatch = false;
    for (let pIdx = 0; pIdx < portsToTry.length; pIdx += 1) {
      const port = portsToTry[pIdx];
      let shouldTryNextPort = false;

      for (const candidate of passwordCandidates) {
        const res = await attemptShoutcast(port, candidate, useTls);
        if (res.ok) {
          return res;
        }
        lastMessage = res.message;
        if (pIdx === 0 && res.authRejected && !primaryAuthMessage) {
          primaryAuthMessage = res.message;
        }
        if (res.transportMismatch) {
          portLevelTransportMismatch = true;
        }
        if (res.wrongPort) {
          shouldTryNextPort = true;
          break;
        }
        if (!res.authRejected) {
          break;
        }
      }

      // Many Shoutcast v1 & v2 (Centova/SonicPanel/WHMSonic) hosts expose web on `port` and source on `port + 1`
      if (!shouldTryNextPort && pIdx === 0 && portsToTry.length > 1) {
        shouldTryNextPort = true;
      }
      if (!shouldTryNextPort) break;
    }

    if (!portLevelTransportMismatch) {
      break;
    }
  }

  const finalMessage =
    primaryAuthMessage && /connection refused|timed out/i.test(lastMessage)
      ? primaryAuthMessage
      : lastMessage;

  return {
    ok: false,
    message: finalMessage,
  };
}

export interface UniversalIcecastOptions {
  url?: string;
  username?: string;
  password?: string;
  contentType?: string;
  userAgent?: string;
  allowPrivateHost?: boolean;
}

export function connectIcecast(
  audioStream: Readable,
  options?: UniversalIcecastOptions
): http.ClientRequest {
  const rawUrl = (options?.url ?? process.env.ICECAST_URL ?? '').trim();
  if (!rawUrl) {
    throw new Error('ICECAST_URL environment variable is required');
  }

  const streamUrl = new URL(rawUrl);

  if (!['http:', 'https:'].includes(streamUrl.protocol)) {
    throw new Error('Only HTTP and HTTPS are supported');
  }

  if (!options?.allowPrivateHost && isPrivateOrMetadataHost(streamUrl.hostname)) {
    throw new Error('Private or localhost Icecast targets are blocked');
  }

  const username = sanitizeHeaderValue(
    options?.username ?? process.env.ICECAST_USERNAME ?? 'source'
  );
  const password = sanitizeHeaderValue(
    options?.password ?? process.env.ICECAST_PASSWORD ?? ''
  );

  const client = streamUrl.protocol === 'https:' ? https : http;

  const request = client.request({
    hostname: streamUrl.hostname,
    port: streamUrl.port || (streamUrl.protocol === 'https:' ? 443 : 80),
    path: streamUrl.pathname + streamUrl.search,
    method: 'PUT',
    auth: `${username}:${password}`,
    headers: {
      'Content-Type': sanitizeHeaderValue(options?.contentType || 'audio/mpeg'),
      'User-Agent': sanitizeHeaderValue(options?.userAgent || 'MyRadioApp/1.0'),
    },
  });

  request.on('response', (response) => {
    const statusCode = response.statusCode || 0;
    if (statusCode >= 200 && statusCode < 300) {
      console.log('ICECAST CONNECTED SUCCESSFULLY');
    } else {
      console.error('ICECAST CONNECTION FAILED:', statusCode);
    }
    response.resume();
  });

  request.on('error', (error) => {
    console.error('ICECAST ERROR:', error.message);
  });

  audioStream.pipe(request);

  return request;
}

