import http from 'node:http';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);
import { DatabaseSync } from 'node:sqlite';

const PORT = Number(process.env.GUPPY_PORT || 3456);
const DB_PATH = path.join(process.env.HOME || '/Users/je', 'Library/Application Support/com.je.guppy/local_media.db');
const cfgCandidates = [
  new URL('../src/lib/guppyConfig.js', import.meta.url).pathname,
  path.join(process.env.HOME || '/Users/je', 'guppy/src/lib/guppyConfig.js')
];
const cfgPath = cfgCandidates.find(p => fsSync.existsSync(p));
const { GUPPY_CONFIG } = cfgPath ? await import(cfgPath) : {
  GUPPY_CONFIG: {
    hostDriveRoot: '/Volumes/4TB0-SEAGATE',
    hostJellyRoot: '/Volumes/4TB0-SEAGATE/jelly',
    artFilmsRoot: '/Volumes/4TB0-SEAGATE/art-films',
    localShareMount: '/Volumes/jelly'
  }
};
const HOST_DRIVE_ROOT = process.env.GUPPY_HOST_DRIVE || GUPPY_CONFIG.hostDriveRoot;
const HOST_JELLY_ROOT = process.env.GUPPY_HOST_JELLY || GUPPY_CONFIG.hostJellyRoot;
const ALLOWED_ROOTS = [HOST_DRIVE_ROOT];
const ART_FILMS_ROOT = process.env.GUPPY_ART_FILMS || GUPPY_CONFIG.artFilmsRoot;
const LAN_API_TOKEN = process.env.GUPPY_LAN_API_TOKEN || GUPPY_CONFIG.lanApiToken || '';
const LOCAL_BUILD = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../build');
const STATIC_DIR = fsSync.existsSync(LOCAL_BUILD) ? LOCAL_BUILD : '/Users/je/guppy/build';
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.mp4': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v',
  '.webm': 'video/webm',
  '.avi': 'video/x-msvideo'
};

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA busy_timeout = 5000;');

const sseClients = new Set();

function broadcastDbChanged(source = 'server') {
  const payload = `data: ${JSON.stringify({ type: 'db_changed', source, ts: Date.now() })}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(payload);
      if (ext === '.avi') {
      for (let i = 0; i + 48 <= slice.length; i++) {
        if (slice[i] === 0x61 && slice[i + 1] === 0x76 && slice[i + 2] === 0x69 && slice[i + 3] === 0x68) {
          const w = slice.readUInt32LE(i + 40);
          const h = slice.readUInt32LE(i + 44);
          if (w >= 160 && h >= 120 && w <= 8192 && h <= 4320) {
            return { width: w, height: h, tool: 'avi-avih' };
          }
        }
      }
    }
  } catch (_) {
      sseClients.delete(client);
    }
  }
}

setInterval(() => {
  for (const client of sseClients) {
    try {
      client.write(': ping\n\n');
    } catch (_) {
      sseClients.delete(client);
    }
  }
}, 20000);

function assertSafePath(targetPath, isRemoteClient = false) {
  const resolved = path.resolve(String(targetPath || ''));
  if (!ALLOWED_ROOTS.some(root => resolved === root || resolved.startsWith(root + '/'))) {
    throw new Error(`Access denied outside ${ALLOWED_ROOTS.join(', ')}: ${resolved}`);
  }
  if (isRemoteClient && (resolved === ART_FILMS_ROOT || resolved.startsWith(ART_FILMS_ROOT + '/'))) {
    throw new Error(`Access denied to restricted folder: ${resolved}`);
  }
  return resolved;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); }
      catch (err) { reject(err); }
    });
    req.on('error', reject);
  });
}

const HOST_IP = ['192', '168', '50', '164'].join('.');

function getClientLabel(req, isRemoteClient) {
  const rawIp = String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
  const ip = !rawIp || rawIp === '::1' || rawIp === '127.0.0.1' ? HOST_IP : rawIp;
  const role = isRemoteClient ? 'client' : 'host';
  return `${ip} (${role})`;
}

function readEbmlVint(buf, offset) {
  if (offset >= buf.length) return null;
  const first = buf[offset];
  if (!first) return null;
  let len = 1;
  let mask = 0x80;
  while (len <= 8 && (first & mask) === 0) { len += 1; mask >>= 1; }
  if (len > 8 || offset + len > buf.length) return null;
  let val = first & (mask - 1);
  for (let i = 1; i < len; i++) val = val * 256 + buf[offset + i];
  return { val, len };
}

function readEbmlId(buf, offset) {
  if (offset >= buf.length) return null;
  const first = buf[offset];
  if (!first) return null;
  let len = 1;
  let mask = 0x80;
  while (len <= 4 && (first & mask) === 0) { len += 1; mask >>= 1; }
  if (len > 4 || offset + len > buf.length) return null;
  let id = 0;
  for (let i = 0; i < len; i++) id = id * 256 + buf[offset + i];
  return { id, len };
}

function readUintBE(buf, offset, size) {
  let v = 0;
  for (let i = 0; i < size && offset + i < buf.length; i++) v = v * 256 + buf[offset + i];
  return v;
}

function scanEbmlTracksBuffer(slice) {
  const containers = new Set([0x18538067, 0x1654ae6b, 0xae, 0xe0]);
  let width = 0;
  let height = 0;
  const walk = (pos, end) => {
    while (pos < end - 2) {
      const idInfo = readEbmlId(slice, pos);
      if (!idInfo) break;
      const sizeInfo = readEbmlVint(slice, pos + idInfo.len);
      if (!sizeInfo) break;
      const dataPos = pos + idInfo.len + sizeInfo.len;
      const dataEnd = Math.min(end, dataPos + sizeInfo.val);
      if (idInfo.id === 0xb0 && sizeInfo.val <= 4) width = readUintBE(slice, dataPos, sizeInfo.val);
      else if (idInfo.id === 0xba && sizeInfo.val <= 4) height = readUintBE(slice, dataPos, sizeInfo.val);
      else if (containers.has(idInfo.id)) walk(dataPos, dataEnd);
      if (width > 0 && height > 0) return;
      if (dataEnd <= pos) break;
      pos = dataEnd;
    }
  };
  walk(0, slice.length);
  return { width, height };
}

async function probeNativeVideoDimensions(filePath) {
  let fd;
  try {
    fd = await fs.open(filePath, 'r');
    const stat = await fd.stat();
    const headSize = Math.min(stat.size, 1048576);
    const slice = Buffer.alloc(headSize);
    await fd.read(slice, 0, headSize, 0);
    const ext = path.extname(filePath).toLowerCase();

    if (ext === '.mkv' || ext === '.webm') {
      const direct = scanEbmlTracksBuffer(slice);
      if (direct.width > 0 && direct.height > 0) return { ...direct, tool: 'ebml' };

      // Check tail of file (last 512 KB) where mkvmerge/ffmpeg often writes Tracks
      if (stat.size > headSize) {
        const tailLen = Math.min(stat.size, 524288);
        const tailBuf = Buffer.alloc(tailLen);
        await fd.read(tailBuf, 0, tailLen, stat.size - tailLen);
        for (let i = 0; i + 12 < tailBuf.length; i++) {
          if (tailBuf[i] === 0x16 && tailBuf[i + 1] === 0x54 && tailBuf[i + 2] === 0xae && tailBuf[i + 3] === 0x6b) {
            const tailHit = scanEbmlTracksBuffer(tailBuf.subarray(i));
            if (tailHit.width > 0 && tailHit.height > 0) return { ...tailHit, tool: 'ebml-tail' };
          }
        }
      }
    }

    if (ext === '.mp4' || ext === '.m4v' || ext === '.mov') {
      let bestW = 0;
      let bestH = 0;
      for (let i = 0; i + 104 <= slice.length; i++) {
        if (slice[i + 4] === 0x74 && slice[i + 5] === 0x6b && slice[i + 6] === 0x68 && slice[i + 7] === 0x64) {
          const version = slice[i + 8];
          const wOff = version === 1 ? i + 96 : i + 84;
          if (wOff + 8 <= slice.length) {
            const w = slice.readUInt16BE(wOff);
            const h = slice.readUInt16BE(wOff + 4);
            if (w >= 160 && h >= 120 && w <= 8192 && h <= 4320 && w * h > bestW * bestH) {
              bestW = w;
              bestH = h;
            }
          }
        }
      }
      if (bestW > 0 && bestH > 0) return { width: bestW, height: bestH, tool: 'mp4-tkhd' };
    }
  } catch (_) {
  } finally {
    await fd?.close().catch(() => {});
  }
  return { width: 0, height: 0, tool: '' };
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Guppy-Client, X-Guppy-Token');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

  const rawClientIp = String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
  const isRemoteClient = req.headers['x-guppy-client'] === 'remote' || (rawClientIp && rawClientIp !== '::1' && rawClientIp !== '127.0.0.1' && rawClientIp !== HOST_IP);

  try {
    if (req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, db: DB_PATH }));
      return;
    }

    if (req.url === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': '*'
      });
      res.write(`data: ${JSON.stringify({ type: 'connected' })}\n\n`);
      sseClients.add(res);
      req.on('close', () => {
        sseClients.delete(res);
      });
      return;
    }

    if (req.url === '/api/notify') {
      if (!LAN_API_TOKEN || req.headers['x-guppy-token'] !== LAN_API_TOKEN) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }
      broadcastDbChanged('host');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, clients: sseClients.size }));
      return;
    }

    if (req.method === 'GET' && req.url.startsWith('/api/imdb-suggest?')) {
      const requestUrl = new URL(req.url, 'http://localhost');
      const query = String(requestUrl.searchParams.get('q') || '').trim();
      if (!query || query.length > 200) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'A search query between 1 and 200 characters is required.' }));
        return;
      }

      const firstChar = query.toLowerCase().replace(/[^a-z0-9]/g, '').charAt(0) || 'x';
      const upstreamUrl = `https://v2.sg.media-imdb.com/suggestion/${firstChar}/${encodeURIComponent(query)}.json`;
      const upstream = await fetch(upstreamUrl, { headers: { Accept: 'application/json' } });
      const responseBody = await upstream.text();
      res.writeHead(upstream.status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=300'
      });
      res.end(responseBody);
      return;
    }

    const body = await readJsonBody(req);

    if (req.url === '/api/sql/select') {
      const stmt = db.prepare(body.sql);
      let rows = stmt.all(...(body.params || []));
      if (isRemoteClient && String(body.sql || '').toLowerCase().includes('wishlist_videos')) {
        rows = rows.filter(r => !(r.tags || '').toLowerCase().split(',').map(t => t.trim()).includes('adult'));
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ rows }));
      return;
    }

    if (req.url === '/api/sql/execute') {
      if (!LAN_API_TOKEN || req.headers['x-guppy-token'] !== LAN_API_TOKEN) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }
      const sourceLabel = getClientLabel(req, isRemoteClient);
      const params = (body.params || []).map(p =>
        typeof p === 'string' ? p.replace('__SOURCE__', sourceLabel) : p
      );
      const stmt = db.prepare(body.sql);
      const info = stmt.run(...params);
      if (info.changes > 0) {
        broadcastDbChanged(isRemoteClient ? 'remote' : 'host');
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ changes: info.changes, lastInsertRowid: Number(info.lastInsertRowid) }));
      return;
    }

    if (req.url === '/api/fs/readDir') {
      const dir = assertSafePath(body.path, isRemoteClient);
      const dirents = await fs.readdir(dir, { withFileTypes: true });
      const entries = dirents.map(d => ({
        name: d.name,
        isDirectory: d.isDirectory(),
        isFile: d.isFile(),
        isSymlink: d.isSymbolicLink()
      }));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ entries }));
      return;
    }

    if (req.url === '/api/fs/exists') {
      const target = assertSafePath(body.path, isRemoteClient);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ exists: fsSync.existsSync(target) }));
      return;
    }

    if (req.url === '/api/fs/mkdir') {
      if (!LAN_API_TOKEN || req.headers['x-guppy-token'] !== LAN_API_TOKEN) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }
      const target = assertSafePath(body.path, isRemoteClient);
      await fs.mkdir(target, { recursive: Boolean(body.recursive) });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.url === '/api/fs/rename') {
      if (!LAN_API_TOKEN || req.headers['x-guppy-token'] !== LAN_API_TOKEN) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }
      const from = assertSafePath(body.oldPath, isRemoteClient);
      const to = assertSafePath(body.newPath, isRemoteClient);
      await fs.rename(from, to);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.url === '/api/fs/remove') {
      if (!LAN_API_TOKEN || req.headers['x-guppy-token'] !== LAN_API_TOKEN) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }
      const target = assertSafePath(body.path, isRemoteClient);
      await fs.rm(target, { recursive: Boolean(body.recursive), force: true });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.url === '/api/fs/writeTextFile') {
      if (!LAN_API_TOKEN || req.headers['x-guppy-token'] !== LAN_API_TOKEN) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }
      const target = assertSafePath(body.path, isRemoteClient);
      await fs.writeFile(target, String(body.contents ?? ''), 'utf8');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.url === '/api/fs/writeFile') {
      if (!LAN_API_TOKEN || req.headers['x-guppy-token'] !== LAN_API_TOKEN) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }
      const target = assertSafePath(body.path, isRemoteClient);
      await fs.writeFile(target, Buffer.from(body.bytesBase64 || '', 'base64'));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && req.url.startsWith('/stream')) {
      const u = new URL(req.url, 'http://localhost');
      const reqPath = u.searchParams.get('path') || '';
      const sharePrefix = `${GUPPY_CONFIG.localShareMount}/`;
      const mapped = reqPath.startsWith(sharePrefix)
        ? `${HOST_JELLY_ROOT}/` + reqPath.slice(sharePrefix.length)
        : reqPath;
      const safeFile = assertSafePath(mapped, true);
      const stat = fsSync.statSync(safeFile);
      const ext = path.extname(safeFile).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const range = req.headers.range;
      if (range) {
        const parts = range.replace(/bytes=/, '').split('-');
        const start = parseInt(parts[0], 10);
        const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': (end - start) + 1,
          'Content-Type': contentType
        });
        fsSync.createReadStream(safeFile, { start, end }).pipe(res);
      } else {
        res.writeHead(200, {
          'Content-Length': stat.size,
          'Accept-Ranges': 'bytes',
          'Content-Type': contentType
        });
        fsSync.createReadStream(safeFile).pipe(res);
      }
      return;
    }

    if (req.method === 'POST' && req.url === '/api/media/probe') {
      const chunks = []; for await (const c of req) chunks.push(c); const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      let folderPath = String(body.folderPath || '').trim();
      const shareMount = GUPPY_CONFIG.localShareMount || '/Volumes/jelly';
      if (folderPath === shareMount || folderPath.startsWith(shareMount + '/')) {
        folderPath = HOST_JELLY_ROOT + folderPath.slice(shareMount.length);
      }
      const safeDir = folderPath && ALLOWED_ROOTS.some(r => folderPath === r || folderPath.startsWith(r + '/')) ? folderPath : '';
      if (!safeDir || !fsSync.existsSync(safeDir)) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ quality: '', width: 0, height: 0, file: '' }));
        return;
      }
      const videoExts = new Set([...(GUPPY_CONFIG.videoExts || []), '.ts', '.vob']);
      let bestFile = '';
      let bestSize = -1;
      const scanCandidates = [safeDir];
      for (const ent of await fs.readdir(safeDir, { withFileTypes: true }).catch(() => [])) {
        if (ent.isDirectory() && !ent.name.startsWith('.')) scanCandidates.push(path.join(safeDir, ent.name));
      }
      for (const dir of scanCandidates) {
        for (const ent of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
          if (!ent.isFile() || ent.name.startsWith('.')) continue;
          const ext = path.extname(ent.name).toLowerCase();
          if (!videoExts.has(ext)) continue;
          const full = path.join(dir, ent.name);
          const st = await fs.stat(full).catch(() => null);
          if (st && st.size > bestSize) {
            bestSize = st.size;
            bestFile = full;
          }
        }
      }
      if (!bestFile) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ quality: '', width: 0, height: 0, file: '' }));
        return;
      }
      let width = 0;
      let height = 0;
      try {
        const { stdout } = await execFileAsync('ffprobe', [
          '-v', 'error', '-select_streams', 'v:0',
          '-show_entries', 'stream=width,height', '-of', 'csv=p=0', bestFile
        ], { timeout: 8000 });
        const parts = String(stdout || '').trim().split(',').map(Number);
        if (parts[0] > 0 && parts[1] > 0) { width = parts[0]; height = parts[1]; }
      } catch (_) {}
      if ((!width || !height) && fsSync.existsSync('/usr/bin/mdls')) {
        try {
          const { stdout: wOut } = await execFileAsync('/usr/bin/mdls', ['-raw', '-name', 'kMDItemPixelWidth', bestFile], { timeout: 5000 });
          const { stdout: hOut } = await execFileAsync('/usr/bin/mdls', ['-raw', '-name', 'kMDItemPixelHeight', bestFile], { timeout: 5000 });
          const w = Number(String(wOut || '').trim());
          const h = Number(String(hOut || '').trim());
          if (w > 0 && h > 0) { width = w; height = h; }
        } catch (_) {}
      }
      let quality = '';
      if (width > 0 && height > 0) {
        quality = (width >= 3800 || height >= 2100) ? '2160p'
          : (width >= 1900 || height >= 1000) ? '1080p'
          : (width >= 1200 || height >= 700) ? '720p'
          : (height >= 540) ? '576p'
          : '480p';
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ quality, width, height, file: path.basename(bestFile), tool: tool || (width > 0 ? 'mdls' : 'none') }));
      return;
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && !req.url.startsWith('/api/')) {
      const urlPath = decodeURIComponent(req.url.split('?').at(0));
      let filePath = path.join(STATIC_DIR, urlPath === '/' ? 'index.html' : urlPath);
      if (!filePath.startsWith(STATIC_DIR)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      if (!fsSync.existsSync(filePath) || fsSync.statSync(filePath).isDirectory()) {
        filePath = path.join(STATIC_DIR, 'index.html');
      }
      if (fsSync.existsSync(filePath)) {
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream', ...(ext === '.html' ? { 'Cache-Control': 'no-store' } : {}) });
        fsSync.createReadStream(filePath).pipe(res);
        return;
      }
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: String(err?.message || err) }));
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Guppy LAN server running at http://0.0.0.0:${PORT}`);
});
