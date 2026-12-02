/**
 * Minimal HTTP toolkit for `docslit dev` and the component preview, on node:http only
 * (replaces express + ws). It covers what those servers use and nothing more:
 *   - createApp(): GET routes and middleware with an express-like req/res surface
 *   - serveStatic(dir): files under a directory, with path-traversal protection
 *   - attachLiveReload(server): a send-only WebSocket endpoint for reload messages
 */
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

const MIME = {
  '.html': 'text/html', '.htm': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.map': 'application/json', '.md': 'text/markdown',
  '.txt': 'text/plain', '.xml': 'application/xml', '.yaml': 'text/yaml', '.yml': 'text/yaml',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wasm': 'application/wasm',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject', '.pdf': 'application/pdf',
};

const TEXTUAL = /^(text\/|application\/(json|javascript|xml)|image\/svg\+xml)/;

export function mimeType(file) {
  return MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

function withCharset(type) {
  return TEXTUAL.test(type) && !/charset=/i.test(type) ? `${type}; charset=utf-8` : type;
}

/** True when the request's Accept header allows `type` (no header accepts everything). */
export function accepts(header, type) {
  if (!header) return true;
  const [major] = type.split('/');
  return header.split(',').some((part) => {
    const [range, ...params] = part.trim().toLowerCase().split(';');
    const q = params.map(p => p.trim()).find(p => p.startsWith('q='));
    if (q && !(parseFloat(q.slice(2)) > 0)) return false;
    return range === type || range === '*/*' || range === `${major}/*`;
  });
}

function decodePath(pathname) {
  try { return decodeURIComponent(pathname); } catch { return null; }
}

function enhance(req, res) {
  const url = new URL(req.url, 'http://localhost');
  req.path = url.pathname;
  req.query = Object.fromEntries(url.searchParams);
  req.params = {};
  req.accepts = (type) => accepts(req.headers.accept, type);

  res.status = (code) => { res.statusCode = code; return res; };
  res.type = (type) => { res.setHeader('Content-Type', withCharset(type.includes('/') ? type : mimeType('.' + type))); return res; };
  res.send = (body) => {
    if (body == null) body = '';
    if (typeof body === 'object' && !Buffer.isBuffer(body)) return res.json(body);
    if (!res.getHeader('Content-Type')) res.type(Buffer.isBuffer(body) ? 'application/octet-stream' : 'text/html');
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
    res.setHeader('Content-Length', buf.length);
    res.end(req.method === 'HEAD' ? undefined : buf);
    return res;
  };
  res.json = (data) => {
    if (!res.getHeader('Content-Type')) res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.send(JSON.stringify(data));
  };
  res.sendFile = (file) => sendFile(req, res, file);
}

async function sendFile(req, res, file) {
  let info;
  try { info = await stat(file); } catch { info = null; }
  if (!info?.isFile()) return res.status(404).send('Not found');
  res.setHeader('Content-Type', withCharset(mimeType(file)));
  res.setHeader('Content-Length', info.size);
  res.setHeader('Last-Modified', info.mtime.toUTCString());
  res.setHeader('Cache-Control', 'no-cache');
  if (req.method === 'HEAD') return res.end();
  await new Promise((resolve) => {
    const stream = createReadStream(file);
    stream.on('error', () => { res.destroy(); resolve(); });
    stream.on('end', resolve);
    stream.pipe(res);
  });
}

/** Middleware serving files under `root`; anything outside it, or missing, falls through. */
export function serveStatic(root) {
  const base = path.resolve(root);
  return async (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const rel = decodePath(req.path);
    if (rel == null || rel.includes('\0')) return next();
    const file = path.resolve(base, '.' + path.posix.normalize('/' + rel.replace(/\\/g, '/')));
    if (file !== base && !file.startsWith(base + path.sep)) return next();
    let info;
    try { info = await stat(file); } catch { return next(); }
    if (!info.isFile()) return next();
    return sendFile(req, res, file);
  };
}

/**
 * Route patterns: a RegExp tested against the path, or a string made of literal segments,
 * `:name` segments (one path segment) and an optional trailing `/{*name}` (the rest of the path,
 * possibly empty). Parameter values are URL-decoded.
 */
function compile(pattern) {
  if (pattern instanceof RegExp) return (p) => (pattern.test(p) ? {} : null);
  const names = [];
  let source = '';
  let rest = pattern;
  const wildcard = rest.match(/\/\{\*(\w+)\}$/);
  if (wildcard) rest = rest.slice(0, -wildcard[0].length);
  for (const part of rest.split(/(:\w+)/)) {
    if (part.startsWith(':')) {
      names.push(part.slice(1));
      source += '([^/]+)';
    } else {
      source += part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  if (wildcard) {
    names.push(wildcard[1]);
    source += '(?:/(.*))?';
  }
  const re = new RegExp(`^${source || '/'}$`);
  return (p) => {
    const m = re.exec(p);
    if (!m) return null;
    const params = {};
    for (let i = 0; i < names.length; i++) {
      const value = decodePath(m[i + 1] ?? '');
      if (value == null) return null;
      params[names[i]] = value;
    }
    return params;
  };
}

export function createApp() {
  const stack = [];
  const app = (req, res) => app.handle(req, res);

  /** app.use(fn) or app.use('/prefix', fn): the prefix is stripped from req.path for fn. */
  app.use = (prefixOrFn, maybeFn) => {
    const fn = maybeFn || prefixOrFn;
    const prefix = maybeFn ? prefixOrFn.replace(/\/$/, '') : '';
    stack.push({ kind: 'use', prefix, fn });
    return app;
  };
  app.get = (pattern, ...handlers) => {
    stack.push({ kind: 'get', match: compile(pattern), handlers });
    return app;
  };

  app.handle = async (req, res) => {
    enhance(req, res);
    const fullPath = req.path;
    const layers = [];
    for (const layer of stack) {
      if (layer.kind === 'use') {
        if (!layer.prefix) { layers.push({ fn: layer.fn, path: fullPath }); continue; }
        if (fullPath === layer.prefix || fullPath.startsWith(layer.prefix + '/')) {
          layers.push({ fn: layer.fn, path: fullPath.slice(layer.prefix.length) || '/' });
        }
      } else if (req.method === 'GET' || req.method === 'HEAD') {
        const params = layer.match(fullPath);
        if (params) for (const fn of layer.handlers) layers.push({ fn, path: fullPath, params });
      }
    }
    let i = 0;
    const next = async (err) => {
      if (err) return fail(err);
      const layer = layers[i++];
      if (!layer) {
        if (!res.headersSent) res.status(404).type('text/plain').send('Not found');
        return;
      }
      req.path = layer.path;
      req.params = layer.params || {};
      try {
        await layer.fn(req, res, next);
      } catch (e) {
        fail(e);
      }
    };
    const fail = (e) => {
      if (res.headersSent) { res.destroy(); return; }
      res.status(500).type('text/plain').send(e?.message || 'Internal Server Error');
    };
    await next();
  };
  return app;
}

// ── Live reload ────────────────────────────────────────────────────────────────
// Browsers only ever receive messages on this socket, so the server implements the
// RFC 6455 handshake, unfragmented text frames out, and close/ping frames in.

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_CLIENT_FRAME = 64 * 1024;

function encodeFrame(opcode, payload = Buffer.alloc(0)) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode; header[1] = 126; header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode; header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

/** Parse complete client frames from `buf`. Returns { frames, rest } or null on a protocol error. */
function parseFrames(buf) {
  const frames = [];
  let offset = 0;
  while (buf.length - offset >= 2) {
    const opcode = buf[offset] & 0x0f;
    const masked = (buf[offset + 1] & 0x80) !== 0;
    let len = buf[offset + 1] & 0x7f;
    let pos = offset + 2;
    if (len === 126) {
      if (buf.length < pos + 2) break;
      len = buf.readUInt16BE(pos); pos += 2;
    } else if (len === 127) {
      if (buf.length < pos + 8) break;
      const big = buf.readBigUInt64BE(pos); pos += 8;
      if (big > BigInt(MAX_CLIENT_FRAME)) return null;
      len = Number(big);
    }
    if (!masked || len > MAX_CLIENT_FRAME) return null;
    if (buf.length < pos + 4 + len) break;
    const mask = buf.subarray(pos, pos + 4); pos += 4;
    const payload = Buffer.from(buf.subarray(pos, pos + len));
    for (let j = 0; j < payload.length; j++) payload[j] ^= mask[j & 3];
    frames.push({ opcode, payload });
    offset = pos + len;
  }
  return { frames, rest: buf.subarray(offset) };
}

/** Accept WebSocket upgrades on `server`; returns { broadcast(obj), clients }. */
export function attachLiveReload(server) {
  const clients = new Set();

  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    const isWs = String(req.headers.upgrade || '').toLowerCase() === 'websocket';
    if (req.method !== 'GET' || !isWs || !key || req.headers['sec-websocket-version'] !== '13') {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      return;
    }
    const accept = createHash('sha1').update(key + WS_GUID).digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
      + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.setNoDelay(true);
    clients.add(socket);

    let pending = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      const parsed = parseFrames(pending);
      if (!parsed) { socket.destroy(); return; }
      pending = parsed.rest;
      for (const { opcode, payload } of parsed.frames) {
        if (opcode === 0x8) {
          socket.end(encodeFrame(0x8, payload.subarray(0, 2)));
          clients.delete(socket);
          return;
        }
        if (opcode === 0x9) socket.write(encodeFrame(0xA, payload));
      }
    });
    const drop = () => clients.delete(socket);
    socket.on('close', drop);
    socket.on('error', drop);
  });

  function broadcast(event) {
    const frame = encodeFrame(0x1, Buffer.from(JSON.stringify(event)));
    for (const socket of clients) {
      if (!socket.destroyed && socket.writable) socket.write(frame);
    }
  }

  return { broadcast, clients };
}
