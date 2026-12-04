import { GUPPY_CONFIG } from '$lib/guppyConfig.js';
import { runDbMigrations } from '$lib/dbMigrations.js';
export { GUPPY_CONFIG };
export const TMDB_API_KEY = GUPPY_CONFIG.tmdbApiKey;

export const MEDIA_ROOT = GUPPY_CONFIG.artFilmsRoot;
export const THE_MOVIES_ROOT = GUPPY_CONFIG.theMoviesRoot;
export const TV_ROOT = GUPPY_CONFIG.tvRoot;
export const RECORDS_ROOT = GUPPY_CONFIG.recordsRoot;
export const DELETED_ROOT = GUPPY_CONFIG.deletedRoot;
export const VIDEO_EXTS = GUPPY_CONFIG.videoExts;
export const AUDIO_EXTS = GUPPY_CONFIG.audioExts;

export function notifyRemoteClients() {
  window.fetch(`${GUPPY_CONFIG.serverUrl}/api/notify`, {
    method: 'POST',
    headers: { 'X-Guppy-Token': GUPPY_CONFIG.lanApiToken }
  }).catch(() => {});
}

import * as tauriFs from '@tauri-apps/plugin-fs';
import { fetch as pluginFetch } from '@tauri-apps/plugin-http';
import TauriDatabase from '@tauri-apps/plugin-sql';

let resolvedRemoteServer = null;

function getLanFetcher() {
  return window.fetch.bind(window);
}

async function fetchWithTimeout(url, ms = 1500) {
  const fetcher = getLanFetcher();
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), ms) : null;
  try {
    return await fetcher(url, { method: 'GET', ...(ctrl ? { signal: ctrl.signal } : {}) });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function hasHostDrive() {
  for (const p of [GUPPY_CONFIG.hostJellyRoot, GUPPY_CONFIG.theMoviesRoot, GUPPY_CONFIG.recordsRoot, GUPPY_CONFIG.hostDriveRoot]) {
    if (p && await tauriFs.exists(p).catch(() => false)) return true;
  }
  return false;
}

async function getRemoteServer() {
  if (resolvedRemoteServer !== null) return resolvedRemoteServer;
  if (typeof window !== 'undefined') {
    if (window.__GUPPY_FORCE_HOST__) { resolvedRemoteServer = ''; return ''; }
    if (!window.__TAURI_INTERNALS__) {
      resolvedRemoteServer = `${window.location.protocol}//${window.location.hostname}:${GUPPY_CONFIG.hostPort}`;
      return resolvedRemoteServer;
    }
    const isHostMac = await hasHostDrive();
    if (!isHostMac) {
      try {
        const localProbe = await fetchWithTimeout(`http://127.0.0.1:${GUPPY_CONFIG.hostPort}/health`, 600);
        if (localProbe.ok) { resolvedRemoteServer = ''; return resolvedRemoteServer; }
      } catch (_) {}
      const ipBase = GUPPY_CONFIG.serverUrl;
      const mdnsBase = `http://${GUPPY_CONFIG.hostMdns}:${GUPPY_CONFIG.hostPort}`;
      for (const lanBase of [ipBase, mdnsBase]) {
        try {
          const probe = await fetchWithTimeout(`${lanBase}/health`, 1500);
          if (probe.ok) { resolvedRemoteServer = lanBase; return resolvedRemoteServer; }
        } catch (_) {}
      }
      resolvedRemoteServer = ipBase;
      return resolvedRemoteServer;
    }
  }
  resolvedRemoteServer = '';
  return resolvedRemoteServer;
}

export async function getConnectionStatus() {
  resolvedRemoteServer = null;
  const remote = await getRemoteServer();
  const isRemote = Boolean(remote);
  let serverOk = false;
  if (isRemote) {
    try { serverOk = (await fetchWithTimeout(`${remote}/health`, 1500)).ok; } catch (_) {}
  } else {
    for (const url of [`http://127.0.0.1:${GUPPY_CONFIG.hostPort}/health`, `${GUPPY_CONFIG.serverUrl}/health`]) {
      try { if ((await fetchWithTimeout(url, 1000)).ok) { serverOk = true; break; } } catch (_) {}
    }
  }
  let driveMounted = false;
  if (typeof window !== 'undefined' && !window.__TAURI_INTERNALS__) {
    driveMounted = serverOk;
  } else {
    try {
      driveMounted = (await hasHostDrive()) ||
        (await tauriFs.exists(`${GUPPY_CONFIG.localShareMount}/the-movies`).catch(() => false)) ||
        (await tauriFs.exists(`${GUPPY_CONFIG.localShareMount}/tv-shows`).catch(() => false));
    } catch (_) {}
  }
  return { mode: isRemote ? 'remote' : 'host', serverUrl: remote || GUPPY_CONFIG.serverUrl, serverOk, driveMounted };
}

export async function isRemoteClient() {
  const remote = await getRemoteServer();
  return Boolean(remote);
}

const tauriFetch = (url, opts) => (typeof window !== 'undefined' && !window.__TAURI_INTERNALS__ ? window.fetch(url, opts) : pluginFetch(url, opts));

async function callRemote(endpoint, payload) {
  const remote = await getRemoteServer();
  const fetcher = getLanFetcher();
  const res = await fetcher(`${remote}${endpoint}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Guppy-Client': 'remote',
      'X-Guppy-Token': GUPPY_CONFIG.lanApiToken
    },
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `Server error ${res.status}`);
  return data;
}

const Database = {
  load: async (connStr) => {
    if ((await getRemoteServer()) || (typeof window !== 'undefined' && !window.__TAURI_INTERNALS__)) {
      return {
        select: async (sql, params = []) => (await callRemote('/api/sql/select', { sql, params })).rows,
        execute: async (sql, params = []) => await callRemote('/api/sql/execute', { sql, params })
      };
    }
    return await TauriDatabase.load(connStr);
  }
};

export const readDir = async (path) =>
  (await getRemoteServer()) ? (await callRemote('/api/fs/readDir', { path })).entries : tauriFs.readDir(path);

const exists = async (path) =>
  (await getRemoteServer()) ? (await callRemote('/api/fs/exists', { path })).exists : tauriFs.exists(path);

const mkdir = async (path, opts = {}) =>
  (await getRemoteServer()) ? void (await callRemote('/api/fs/mkdir', { path, ...opts })) : tauriFs.mkdir(path, opts);

const rename = async (oldPath, newPath) =>
  (await getRemoteServer()) ? void (await callRemote('/api/fs/rename', { oldPath, newPath })) : tauriFs.rename(oldPath, newPath);

const remove = async (path, opts = {}) =>
  (await getRemoteServer()) ? void (await callRemote('/api/fs/remove', { path, ...opts })) : tauriFs.remove(path, opts);

export const writeTextFile = async (path, contents) =>
  (await getRemoteServer()) ? void (await callRemote('/api/fs/writeTextFile', { path, contents })) : tauriFs.writeTextFile(path, contents);

const writeFile = async (path, bytes) => {
  if (await getRemoteServer()) {
    let binary = '';
    const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    for (let i = 0; i < arr.length; i++) binary += String.fromCharCode(arr[i]);
    await callRemote('/api/fs/writeFile', { path, bytesBase64: btoa(binary) });
    return;
  }
  return tauriFs.writeFile(path, bytes);
};

import { invoke } from '@tauri-apps/api/core';
import { openPath } from '@tauri-apps/plugin-opener';

export function isAdultEntry(item) {
  return (item?.tags || '')
    .toLowerCase()
    .split(',')
    .map(t => t.trim())
    .includes('adult');
}

export function getMediaRoot(itemOrMeta) {
  if (!itemOrMeta) return THE_MOVIES_ROOT;
  if (isAdultEntry(itemOrMeta)) return MEDIA_ROOT;
  if (itemOrMeta.media_type === "tv") return TV_ROOT;
  if (itemOrMeta.media_type === "audio") return RECORDS_ROOT;
  return THE_MOVIES_ROOT;
}

export async function migrateNonAdultMovies() {
  const db = await initDb();
  await mkdir(THE_MOVIES_ROOT, { recursive: true }).catch(() => {});
  const rows = await db.select(
    `SELECT folder_name, tags FROM wishlist_videos
     WHERE (media_type IS NULL OR media_type = 'movie')
       AND COALESCE(status, 'owned') != 'wanted'
       AND folder_name IS NOT NULL AND folder_name != ''`
  );
  let movedCount = 0;
  for (const row of rows) {
    if (isAdultEntry(row)) continue;
    const src = `${MEDIA_ROOT}/${row.folder_name}`;
    const dst = `${THE_MOVIES_ROOT}/${row.folder_name}`;
    if ((await exists(src).catch(() => false)) && !(await exists(dst).catch(() => false))) {
      try {
        await rename(src, dst);
        movedCount += 1;
      } catch (err) {
        console.warn(`Could not migrate ${row.folder_name} to the-movies:`, err);
      }
    }
  }
  return movedCount;
}

function extractQuality(text) {
  const s = String(text || '');
  if (!s) return '';

  // 1. Honor explicit bracketed quality tag first (e.g. [WEBDL-1080p], [BluRay-720p])
  const bracketMatches = [...s.matchAll(/\[([^\]]+)\]/g)];
  for (const m of bracketMatches) {
    const inner = m.at(1).trim();
    if (!inner.toLowerCase().startsWith('imdbid-') && /\b(2160p|4k|1080p|720p|480p|360p|bluray|bdrip|brrip|web-?dl|webrip|dvd|hdtv|vhs|remux)\b/i.test(inner)) {
      return inner;
    }
  }

  // 2. Detect resolution + source anywhere in the folder/file name (including inside parentheses)
  const resMatch = s.match(/(?:^|[^0-9a-z])(2160p?|4k|1080p?|720p?|576p?|480p?|360p?)(?:$|[^0-9a-z])/i);
  const res = resMatch
    ? (() => {
        const rawR = resMatch.at(1).toLowerCase();
        if (rawR === '4k' || rawR === '2160' || rawR === '2160p') return '2160p';
        return rawR.endsWith('p') ? rawR : `${rawR}p`;
      })()
    : '';

  let src = '';
  if (/\bremux\b/i.test(s)) src = 'Remux';
  else if (/\bweb[\s._-]?dl\b/i.test(s)) src = 'WEBDL';
  else if (/\bweb[\s._-]?rip\b/i.test(s)) src = 'WEBRip';
  else if (/\bblu[\s._-]?ray\b|\bbd[\s._-]?rip\b|\bbr[\s._-]?rip\b/i.test(s)) src = 'BluRay';
  else if (/\bdvd[\s._-]?rip\b|\bdvd\b/i.test(s)) src = 'DVD';
  else if (/\bhdtv\b/i.test(s)) src = 'HDTV';
  else if (/\bvhs\b/i.test(s)) src = 'VHS';

  if (src && res) return `${src}-${res}`;
  if (res) return res;
  if (src) return src;
  return '';
}


export function editDistance(a, b) {
  const s = String(a || '');
  const t = String(b || '');
  if (s === t) return 0;
  if (!s.length) return t.length;
  if (!t.length) return s.length;
  const dp = Array.from({ length: t.length + 1 }, (_, j) => j);
  for (let i = 1; i <= s.length; i++) {
    let prev = i - 1;
    dp[0] = i;
    for (let j = 1; j <= t.length; j++) {
      const tmp = dp[j];
      dp[j] = s.charCodeAt(i - 1) === t.charCodeAt(j - 1)
        ? prev
        : 1 + Math.min(prev, dp[j], dp[j - 1]);
      prev = tmp;
    }
  }
  return dp[t.length];
}

export function fuzzyTextIncludes(haystack, query) {
  const h = String(haystack || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  const q = String(query || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  if (!q) return true;
  if (!h) return false;
  if (h.includes(q)) return true;
  const qTokens = q.split(/[^a-z0-9]+/).filter(w => w.length >= 4);
  if (qTokens.length === 0) return false;
  const hTokens = h.split(/[^a-z0-9]+/).filter(w => w.length >= 3);
  return qTokens.every(qt => {
    const maxEdits = qt.length >= 7 ? 2 : 1;
    return hTokens.some(ht => ht.includes(qt) || (Math.abs(ht.length - qt.length) <= maxEdits && editDistance(ht, qt) <= maxEdits));
  });
}

export function inferMetadata(rawName) {
  let cleaned = rawName.replace(/\.[^/.]+$/, '');
  const imdbMatch = cleaned.match(/\[imdbid-(tt\d+)\]/i);
  const imdb_id = imdbMatch ? imdbMatch.at(1) : '';
  const quality = extractQuality(cleaned);

  cleaned = cleaned.replace(/\[[^\]]*\]/g, '').replace(/^(?:\d{1,2}[._-]\d{1,2}[._-](?:19|20)\d{2}|(?:19|20)\d{2}[._-]\d{1,2}[._-]\d{1,2})[\s._-]+/, '').trim();

  const yearMatch = cleaned.match(/[\(\.\s_-]?(19\d{2}|20\d{2})[\)\.\s_-]?/);
  let year = yearMatch ? String(yearMatch.at(1)) : '';
  let rawTitle = cleaned;

  if (yearMatch) {
    const beforeYear = cleaned.slice(0, yearMatch.index).trim();
    const afterYear = cleaned.slice(yearMatch.index + yearMatch.at(0).length).trim();
    if (beforeYear.length > 0) rawTitle = beforeYear;
    else if (afterYear.length > 0) rawTitle = afterYear;
    else { rawTitle = year; year = ''; }
  }

  rawTitle = rawTitle
    .replace(/(?:^|[\s._-])(?:RET_[A-Z0-9_]+|2160p?|4K|1080p?|720p?|576p?|480p?|360p?|BluRay|BDRip|BRRip|WEB-?DL|WEBRip|DVDRip|DVD|HDTV|VHS|x264|x265|HEVC|AAC|AC3)(?:$|[\s._-]).*$/i, '');
  const title = rawTitle.replace(/^[-\s._]+/, '').replace(/[-\s._]+$/, '').replace(/[._]/g, ' ').replace(/\s+/g, ' ').trim();

  return {
    title,
    year,
    quality,
    poster_url: '',
    imdb_id,
    imdb_id_source: imdb_id ? 'folder-name' : '',
    director: '',
    cast_list: '',
    overview: ''
  };
}

export async function inferFolder(folderPath, folderName) {
  const meta = inferMetadata(folderName);
  if (!meta.quality) {
    try {
      const innerFiles = await readDir(folderPath);
      for (const f of innerFiles) {
        if (!f.isDirectory && VIDEO_EXTS.some(ext => f.name.toLowerCase().endsWith(ext))) {
          const q = extractQuality(f.name);
          if (q) { meta.quality = q; break; }
        }
      }
    } catch (_) {}
  }
  return meta;
}

let initDbPromise = null;

async function initializeDb() {
  const db = await Database.load("sqlite:local_media.db");
  await runDbMigrations(db);
  const origExecute = db.execute.bind(db);
  db.execute = async (...args) => {
    const res = await origExecute(...args);
    notifyRemoteClients();
    return res;
  };

  return db;
}

export async function initDb() {
  if (!initDbPromise) {
    initDbPromise = initializeDb().catch(err => {
      initDbPromise = null;
      throw err;
    });
  }
  return initDbPromise;
}

function formatWatchLabel(status) {
  if (status === 'liked') return 'Seen & Liked';
  if (status === 'unfinished') return 'Unfinished';
  if (status === 'disliked') return 'Seen & Disliked';
  return 'Unseen';
}

export async function logActivity(action, title, detail = '', undoPayload = null) {
  try {
    const remote = await getRemoteServer();
    const isRemote = Boolean(remote);
    const fullDetail = ['__SOURCE__', detail].filter(Boolean).join(' · ');
    const fetcher = getLanFetcher();
    const insertRes = await fetcher(`${GUPPY_CONFIG.serverUrl}/api/sql/execute`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Guppy-Client': isRemote ? 'remote' : 'host',
        'X-Guppy-Token': GUPPY_CONFIG.lanApiToken
      },
      body: JSON.stringify({
        sql: `INSERT INTO activity_log (action, title, detail, undo_payload) VALUES (?, ?, ?, ?)`,
        params: [String(action || ''), String(title || ''), fullDetail, undoPayload ? JSON.stringify(undoPayload) : '']
      })
    });
    if (!insertRes.ok) throw new Error(`Activity log write failed (${insertRes.status})`);
    const inserted = await insertRes.json();
    await fetcher(`${GUPPY_CONFIG.serverUrl}/api/sql/execute`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Guppy-Client': isRemote ? 'remote' : 'host',
        'X-Guppy-Token': GUPPY_CONFIG.lanApiToken
      },
      body: JSON.stringify({
        sql: `DELETE FROM activity_log WHERE id NOT IN (SELECT id FROM activity_log ORDER BY id DESC LIMIT 500)`,
        params: []
      })
    });
    return undoPayload ? Number(inserted.lastInsertRowid) || null : null;
  } catch (_) {}
}

export async function loadActivityLog(limit = 40) {
  const db = await initDb();
  return await db.select(
    `SELECT id, created_at, action, title, detail, undo_payload FROM activity_log ORDER BY id DESC LIMIT ?`,
    [Number(limit) || 40]
  );
}

const libraryEntryColumns = [
  'id', 'folder_name', 'title', 'year', 'quality', 'imdb_id', 'imdb_id_source', 'poster_url', 'director',
  'cast_list', 'overview', 'status', 'tags', 'clips', 'watch_status', 'media_type',
  'season_number', 'episodes_json', 'tmdb_id', 'runtime', 'countries', 'genres', 'tmdb_keywords', 'imdb_keywords', 'collected_at', 'tmdb_synced_at', 'imdb_keywords_synced_at', 'detail_json', 'detail_synced_at'
];

function matchesLibraryEntry(row, expected) {
  return Boolean(expected) &&
    libraryEntryColumns.every(column => (row[column] ?? null) === (expected[column] ?? null));
}

async function restoreLibraryEntry(db, entry) {
  const placeholders = libraryEntryColumns.map(() => '?').join(', ');
  await db.execute(
    `INSERT INTO wishlist_videos (${libraryEntryColumns.join(', ')}) VALUES (${placeholders})`,
    libraryEntryColumns.map(column => entry[column] ?? null)
  );
}

export async function undoActivity(activityId) {
  const db = await initDb();
  const logs = await db.select(
    `SELECT id, action, title, undo_payload FROM activity_log WHERE id = ?`,
    [Number(activityId)]
  );
  const log = logs.at(0);
  if (!log?.undo_payload) throw new Error('This activity can no longer be undone.');

  let payload;
  try {
    payload = JSON.parse(log.undo_payload);
  } catch {
    throw new Error('The saved undo data is invalid.');
  }

  let undoDetail = '';
  if (payload.type === 'watch-status') {
    const rows = await db.select(
      `SELECT watch_status FROM wishlist_videos WHERE folder_name = ?`,
      [payload.folder_name]
    );
    if (!rows.length) throw new Error('The title no longer exists in the catalog.');
    if ((rows[0].watch_status || '') !== payload.after) {
      throw new Error('Watch status changed since this action; refusing to overwrite the newer value.');
    }
    await db.execute(
      `UPDATE wishlist_videos SET watch_status = ? WHERE folder_name = ?`,
      [payload.before, payload.folder_name]
    );
    undoDetail = `${formatWatchLabel(payload.after)} → ${formatWatchLabel(payload.before)}`;
  } else if (payload.type === 'tags-clips') {
    const rows = await db.select(
      `SELECT tags, clips FROM wishlist_videos WHERE folder_name = ?`,
      [payload.folder_name]
    );
    if (!rows.length) throw new Error('The title no longer exists in the catalog.');
    if ((rows[0].tags || '') !== payload.afterTags || (rows[0].clips || '') !== payload.afterClips) {
      throw new Error('Tags or clips changed since this action; refusing to overwrite the newer values.');
    }
    await db.execute(
      `UPDATE wishlist_videos SET tags = ?, clips = ? WHERE folder_name = ?`,
      [payload.beforeTags, payload.beforeClips, payload.folder_name]
    );
    const restoredRows = await db.select(`SELECT * FROM wishlist_videos WHERE folder_name = ?`, [payload.folder_name]);
    const restored = restoredRows.at(0);
    undoDetail = 'Restored tags & clips';
    if (restored && restored.status !== 'wanted') {
      try {
        const targetRoot = getMediaRoot(restored);
        const nonAdultRoot = restored.media_type === 'tv' ? TV_ROOT : restored.media_type === 'audio' ? RECORDS_ROOT : THE_MOVIES_ROOT;
        const otherRoot = targetRoot === MEDIA_ROOT ? nonAdultRoot : MEDIA_ROOT;
        const targetPath = `${targetRoot}/${restored.folder_name}`;
        const otherPath = `${otherRoot}/${restored.folder_name}`;
        if (await exists(otherPath).catch(() => false) && !(await exists(targetPath).catch(() => false))) {
          await mkdir(targetRoot, { recursive: true });
          await rename(otherPath, targetPath);
        }
        if (await exists(targetPath).catch(() => false)) await writeEntrySidecars(restored);
      } catch (err) {
        undoDetail = `Sidecar update failed: ${String(err)}`;
      }
    }
  } else if (payload.type === 'delete-created-entry') {
    const rows = await db.select(
      `SELECT * FROM wishlist_videos WHERE id = ?`,
      [payload.entry_id]
    );
    if (!rows.length || rows[0].folder_name !== payload.folder_name ||
        rows[0].status !== 'wanted' || !matchesLibraryEntry(rows[0], payload.expectedEntry)) {
      throw new Error('The wanted title changed since it was added; refusing to delete the newer entry.');
    }
    await db.execute(`DELETE FROM wishlist_videos WHERE id = ?`, [payload.entry_id]);
    undoDetail = 'Removed wanted entry';
  } else if (payload.type === 'replace-entry') {
    const rows = await db.select(
      `SELECT * FROM wishlist_videos WHERE id = ?`,
      [payload.entry_id]
    );
    if (!rows.length || rows[0].folder_name !== payload.entry.folder_name ||
        rows[0].status !== 'wanted' || !matchesLibraryEntry(rows[0], payload.expectedEntry)) {
      throw new Error('The wanted title changed since it was added; refusing to replace the newer entry.');
    }
    const assignments = libraryEntryColumns.map(column => `${column} = ?`).join(', ');
    await db.execute(
      `UPDATE wishlist_videos SET ${assignments} WHERE id = ?`,
      [...libraryEntryColumns.map(column => payload.entry[column] ?? null), payload.entry_id]
    );
    undoDetail = 'Reverted entry changes';
  } else if (payload.type === 'restore-entry') {
    const conflicts = await db.select(
      `SELECT id FROM wishlist_videos WHERE folder_name = ? OR id = ?`,
      [payload.entry.folder_name, payload.entry.id]
    );
    if (conflicts.length) throw new Error('A catalog entry now conflicts with the original title.');

    if (payload.trashPath) {
      if (!(await exists(payload.trashPath).catch(() => false))) {
        throw new Error('The removed folder is no longer in the Deleted folder.');
      }
      if (await exists(payload.sourcePath).catch(() => false)) {
        throw new Error('The original folder path is occupied; move that folder before undoing.');
      }
      const sourceParent = payload.sourcePath.split('/').slice(0, -1).join('/');
      await mkdir(sourceParent, { recursive: true });
      await rename(payload.trashPath, payload.sourcePath);
      try {
        await restoreLibraryEntry(db, payload.entry);
      } catch (err) {
        await rename(payload.sourcePath, payload.trashPath);
        throw err;
      }
    } else {
      await restoreLibraryEntry(db, payload.entry);
    }
    undoDetail = 'Restored to catalog';
  } else {
    throw new Error('This activity type does not support undo.');
  }

  await db.execute(`UPDATE activity_log SET undo_payload = '' WHERE id = ?`, [Number(activityId)]);
  await logActivity(`Undid ${log.action}`, log.title, undoDetail);
  return true;
}

export async function recordStatusChange(db, { folder_name, title = '', event_type, old_value = '', new_value = '' }) {
  if (!folder_name || !event_type) return;
  if (String(old_value || '') === String(new_value || '')) return;
  await db.execute(
    `INSERT INTO status_history (folder_name, title, event_type, old_value, new_value) VALUES (?, ?, ?, ?, ?)`,
    [folder_name, title, event_type, String(old_value || ''), String(new_value || '')]
  );
}

export async function loadStatusHistory(folderName = '', limit = 100) {
  const db = await initDb();
  const safeLimit = Number(limit) || 100;
  if (folderName) {
    return await db.select(
      `SELECT id, folder_name, title, event_type, old_value, new_value, changed_at
       FROM status_history WHERE folder_name = ? ORDER BY id DESC LIMIT ?`,
      [folderName, safeLimit]
    );
  }
  return await db.select(
    `SELECT id, folder_name, title, event_type, old_value, new_value, changed_at
     FROM status_history ORDER BY id DESC LIMIT ?`,
    [safeLimit]
  );
}

export async function clearActivityLog() {
  const db = await initDb();
  await db.execute(`DELETE FROM activity_log`);
}

async function fetchImdbSuggestion(query) {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) return { d: [] };

  const browserOrigin = typeof window !== 'undefined' && !window.__TAURI_INTERNALS__
    ? window.location?.origin
    : '';
  let url;
  if (browserOrigin) {
    url = new URL('/api/imdb-suggest', browserOrigin);
    url.searchParams.set('q', cleanQuery);
  } else {
    const firstChar = cleanQuery.toLowerCase().replace(/[^a-z0-9]/g, '').charAt(0) || 'x';
    url = `${GUPPY_CONFIG.imdbSuggestBase}/${firstChar}/${encodeURIComponent(cleanQuery)}.json`;
  }

  const response = await tauriFetch(url.toString(), {
    method: 'GET',
    headers: { Accept: 'application/json' }
  });
  if (!response.ok) throw new Error(`IMDb suggestion lookup failed (${response.status}).`);
  return response.json();
}

async function lookupImdbTtFallback(title, year, director = '') {
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) return { imdb_id: '', imdb_id_source: '', imdb_lookup_status: 'not_attempted', imdb_lookup_error: '' };
  const failures = [];
  const cleanDir = String(director || '').split(',').at(0).trim();
  const norm = (s) => String(s || '')
    .replace(/\s*\((?:[IVX]+|(?:19|20)\d{2})\)\s*$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
  const targetNorm = norm(cleanTitle);
  const targetYear = Number(year) || 0;
  let lookupSucceeded = false;

  // 1. Query IMDb public suggestion endpoint with Title + Director, Title + Year, and Title
  const suggestQueries = [
    ...(cleanDir ? [`${cleanTitle} ${cleanDir}`] : []),
    ...(targetYear ? [`${cleanTitle} ${targetYear}`] : []),
    cleanTitle
  ];
  for (const sq of suggestQueries) {
    try {
      const data = await fetchImdbSuggestion(sq);
      lookupSucceeded = true;
      const list = Array.isArray(data?.d) ? data.d : [];
      const exactTitleHits = list
        .filter(entry => entry?.id && /^tt\d{6,9}$/i.test(entry.id) && norm(entry.l) === targetNorm)
        .sort((a, b) => {
          if (!targetYear) return 0;
          const da = a.y ? Math.abs(Number(a.y) - targetYear) : 50;
          const db = b.y ? Math.abs(Number(b.y) - targetYear) : 50;
          return da - db;
        });
      if (exactTitleHits.length > 0) {
        const best = exactTitleHits.at(0);
        if (!targetYear || !best.y || Math.abs(Number(best.y) - targetYear) <= 5) {
          return {
            imdb_id: best.id.toLowerCase(),
            imdb_id_source: 'imdb-suggestion',
            imdb_lookup_status: 'matched',
            imdb_lookup_error: ''
          };
        }
      }
    } catch (err) {
      failures.push(err);
    }
  }

  // 2. Fallback to Wikidata film search + P345 (IMDb ID)
  const srQueries = [
    ...(cleanDir ? [`"${cleanTitle}" "${cleanDir}"`] : []),
    ...(targetYear ? [`"${cleanTitle}" film ${targetYear}`] : []),
    `"${cleanTitle}" film`
  ];
  if (Date.now() < (globalThis.__guppyWikidataCooldownUntil || 0)) return [];
  const qIdSet = new Set();
  for (const srq of srQueries) {
    try {
      const wdSearch = new URL(GUPPY_CONFIG.wikidataApiBase);
      wdSearch.searchParams.set('action', 'query');
      wdSearch.searchParams.set('list', 'search');
      wdSearch.searchParams.set('srsearch', srq);
      wdSearch.searchParams.set('srlimit', '8');
      wdSearch.searchParams.set('format', 'json');
      const sRes = await tauriFetch(wdSearch.toString(), { method: 'GET', headers: { Accept: 'application/json', 'Api-User-Agent': 'GuppyCatalog/1.0' } });
      if (sRes.status === 429) {
        globalThis.__guppyWikidataCooldownUntil = Date.now() + 5 * 60 * 1000;
        lookupSucceeded = true;
        break;
      }
      if (!sRes.ok) throw new Error(`Wikidata search failed (${sRes.status}).`);
      const sData = await sRes.json();
      lookupSucceeded = true;
      for (const item of (sData?.query?.search || [])) {
        if (/^Q\d+$/.test(item.title)) qIdSet.add(item.title);
      }
      if (qIdSet.size > 0) break;
    } catch (err) {
      failures.push(err);
    }
  }
  const qIds = [...qIdSet];
  if (qIds.length > 0) {
    try {
      const wdGet = new URL(GUPPY_CONFIG.wikidataApiBase);
      wdGet.searchParams.set('action', 'wbgetentities');
      wdGet.searchParams.set('ids', qIds.join('|'));
      wdGet.searchParams.set('props', 'claims');
      wdGet.searchParams.set('format', 'json');
      const gRes = await tauriFetch(wdGet.toString(), { method: 'GET', headers: { Accept: 'application/json' } });
      if (!gRes.ok) throw new Error(`Wikidata entity lookup failed (${gRes.status}).`);
      const gData = await gRes.json();
      for (const qId of qIds) {
        const ttVal = gData?.entities?.[qId]?.claims?.P345?.at(0)?.mainsnak?.datavalue?.value;
        if (ttVal && /^tt\d{6,9}$/i.test(ttVal)) {
          return {
            imdb_id: ttVal.toLowerCase(),
            imdb_id_source: 'wikidata',
            imdb_lookup_status: 'matched',
            imdb_lookup_error: ''
          };
        }
      }
    } catch (err) {
      failures.push(err);
    }
  }

  const error = failures.map(err => String(err?.message || err)).filter(Boolean).join(' ');
  return {
    imdb_id: '',
    imdb_id_source: '',
    imdb_lookup_status: failures.length
      ? (lookupSucceeded ? 'incomplete' : 'failed')
      : (lookupSucceeded ? 'no_match' : 'failed'),
    imdb_lookup_error: error || (!lookupSucceeded ? 'IMDb ID lookup services did not respond.' : '')
  };
}

const enrichedMovieCache = new Map();
export async function fetchEnrichedMovie(movie) {
  if (movie?.id && enrichedMovieCache.has(movie.id) && enrichedMovieCache.get(movie.id)?.imdb_id) return enrichedMovieCache.get(movie.id);
  const host = ["api", "themoviedb", "org"].join(".");
  const path = ["3", "movie", movie.id].join("/");
  const url = new URL(`https://${host}/${path}`);
  url.searchParams.set("api_key", TMDB_API_KEY);
  url.searchParams.set("append_to_response", "credits,external_ids,keywords");

  const res = await tauriFetch(url.toString(), { method: 'GET', headers: { 'Accept': 'application/json' } });
  if (!res.ok) throw new Error(`TMDb metadata lookup failed (${res.status}).`);
  const details = await res.json();
  const directorObj = details.credits?.crew?.find(c => c.job === 'Director');
  const topCast = (details.credits?.cast || []).slice(0, 5).map(c => c.name).join(', ');
  const runtime = details.runtime ? String(details.runtime) : '';
  const countries = (details.production_countries || []).map(c => c.name).filter(Boolean).join(', ');
  const genres = (details.genres || []).map(g => g.name).filter(Boolean).join(', ');
  const rawTmdbKws = details.keywords?.keywords || details.keywords?.results || [];
  const tmdb_keywords = rawTmdbKws.map(k => k.name).filter(Boolean).join(', ');
  const posterBase = ["https:/", "image.tmdb.org", "t", "p", "w300"].join("/");
  let tmdbExternalImdb = details.external_ids?.imdb_id || details.imdb_id || '';
  tmdbExternalImdb = /^tt\d{6,9}$/i.test(tmdbExternalImdb) ? tmdbExternalImdb.toLowerCase() : '';

  if (!tmdbExternalImdb && movie?.id) {
    try {
      const externalUrl = `https://${host}/3/movie/${movie.id}/external_ids`;
      const externalRes = await tauriFetch(`${externalUrl}?api_key=${encodeURIComponent(TMDB_API_KEY)}`, {
        method: 'GET',
        headers: { Accept: 'application/json' }
      });
      const external = await externalRes.json();
      if (/^tt\d{6,9}$/i.test(external?.imdb_id || '')) {
        tmdbExternalImdb = external.imdb_id.toLowerCase();
      }
    } catch {}
  }

  const suppliedImdb = /^tt\d{6,9}$/i.test(movie?.imdb_id || '') ? movie.imdb_id.toLowerCase() : '';
  const fallback = tmdbExternalImdb || suppliedImdb
    ? { imdb_id: '', imdb_id_source: '', imdb_lookup_status: 'matched', imdb_lookup_error: '' }
    : await lookupImdbTtFallback(movie.title, movie.release_date?.slice(0, 4), directorObj ? directorObj.name : '');
  const imdbId = tmdbExternalImdb || suppliedImdb || fallback.imdb_id;
  const imdb_keywords = imdbId ? mergeKeywordsCsv(await fetchImdbKeywords(imdbId)) : '';
  const rawCrew1 = details.credits?.crew || [];
  const rawCast1 = details.credits?.cast || [];
  const directorPeople = rawCrew1.filter(c => c.job === 'Director').map(c => ({ id: c.id, name: c.name, gender: c.gender || 0, job: 'Director' }));
  const writerPeople = rawCrew1.filter(c => ['Writer', 'Screenplay', 'Story'].includes(c.job)).map(c => ({ id: c.id, name: c.name, gender: c.gender || 0, job: c.job }));
  const dpPeople = rawCrew1.filter(c => c.job === 'Director of Photography').map(c => ({ id: c.id, name: c.name, gender: c.gender || 0, job: c.job }));
  const topJobs = new Set(['Director', 'Writer', 'Screenplay', 'Story', 'Director of Photography']);
  const fullCrew = rawCrew1.filter(c => !topJobs.has(c.job)).map(c => ({ id: c.id, name: c.name, gender: c.gender || 0, job: c.job || '', department: c.department || '' }));
  const writers = [...new Set(writerPeople.map(c => c.name))].join(', ');
  const dpObj = dpPeople[0] || null;
  const fullCast = rawCast1.map(c => ({ id: c.id, name: c.name, gender: c.gender || 0, character: c.character || '' }));
  const usRel = (details.release_dates?.results || []).find(r => r.iso_3166_1 === 'US');
  const cert = (usRel?.release_dates || []).find(rd => rd.certification)?.certification || '';
  const detailObj = {
    release_date: details.release_date || '',
    tagline: details.tagline || '',
    original_title: details.original_title && details.original_title !== details.title ? details.original_title : '',
    altTitles: (() => {
      const seen = new Set([details.title, details.original_title].filter(Boolean).map(s => s.toLowerCase()));
      const out = [];
      for (const a of (details.alternative_titles?.titles || details.alternative_titles?.results || [])) {
        const t = String(a?.title || '').trim();
        if (!t || seen.has(t.toLowerCase())) continue;
        seen.add(t.toLowerCase());
        out.push({ title: t, country: a.iso_3166_1 || '', type: a.type || '' });
      }
      return out;
    })(),
    overview: details.overview || '',
    director: directorObj ? directorObj.name : '',
    directorPeople,
    writers,
    writerPeople,
    cinematographer: dpObj ? dpObj.name : '',
    dpPeople,
    fullCast,
    fullCrew,
    runtime: details.runtime || null,
    certification: cert,
    countries,
    languages: details.original_language || '',
    genres,
    studios: (details.production_companies || []).map(c => c.name).slice(0, 3)
  };
  const detail_json = JSON.stringify(detailObj);
  const allDetailPersonIds = [directorPeople, writerPeople, dpPeople, fullCast, fullCrew].flat().map(p => Number(p?.id)).filter(n => n > 0);
  if (allDetailPersonIds.length > 0 && typeof ensurePersonsCached === "function") {
    ensurePersonsCached(allDetailPersonIds).catch(() => {});
  }
  const detail_synced_at = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const enrichedObj = {
    ...movie,
    title: movie.title,
    year: movie.release_date ? movie.release_date.slice(0, 4) : '',
    poster_url: movie.poster_path ? posterBase + movie.poster_path : '',
    imdb_id: imdbId,
    imdb_id_source: tmdbExternalImdb ? 'tmdb' : (movie?.imdb_id_source || (suppliedImdb ? 'provided' : fallback.imdb_id_source)),
    imdb_lookup_status: imdbId ? 'matched' : fallback.imdb_lookup_status,
    imdb_lookup_error: imdbId ? '' : fallback.imdb_lookup_error,
    director: directorObj ? directorObj.name : '',
    cast_list: topCast,
    overview: details.overview || '',
    runtime,
    countries,
    genres,
    tmdb_keywords,
    imdb_keywords,
    detail_json,
    detail_synced_at
  };
  if (movie?.id) enrichedMovieCache.set(movie.id, enrichedObj);
  return enrichedObj;
}

export async function searchTmdb(title, year = '', director = '', limit = 8, { includeEnrichment = true } = {}) {
  const rawTitle = (title || '').trim();
  const inlineYearMatch = rawTitle.match(/\s*[\(\[]\s*((?:19|20)\d{2})\s*[\)\]]\s*$/);
  const qTitle = inlineYearMatch ? rawTitle.replace(inlineYearMatch.at(0), '').trim() : rawTitle;
  const qYear = String(year || (inlineYearMatch ? inlineYearMatch.at(1) : '') || '').trim();
  const qDir = (director || '').trim().toLowerCase();
  if (!qTitle && !qYear && !qDir) return [];

  const host = ["api", "themoviedb", "org"].join(".");
  const imgBase = ["https:/", "image.tmdb.org", "t", "p", "w300"].join("/");

  const fetchCandidates = async (withYear) => {
    const url = new URL(`https://${host}/3/search/movie`);
    url.searchParams.set("api_key", TMDB_API_KEY);
    url.searchParams.set("query", qTitle || qDir);
    url.searchParams.set("include_adult", "true");
    if (withYear && qYear) {
      url.searchParams.set("primary_release_year", qYear);
    }
    const res = await tauriFetch(url.toString(), { method: 'GET', headers: { 'Accept': 'application/json' } });
    if (!res.ok) throw new Error(`TMDb movie search failed (${res.status}).`);
    const data = await res.json();
    return data.results || [];
  };

  // When searching by Director + Year without a Title, look up the director via /3/search/person and pull their directed credits
  const fetchDirectorCandidates = async () => {
    if (!qDir) return [];
    const searchPerson = async (nameQuery) => {
      const pUrl = new URL(`https://${host}/3/search/person`);
      pUrl.searchParams.set("api_key", TMDB_API_KEY);
      pUrl.searchParams.set("query", nameQuery);
      pUrl.searchParams.set("include_adult", "true");
      const pRes = await tauriFetch(pUrl.toString(), { method: 'GET', headers: { 'Accept': 'application/json' } });
      if (!pRes.ok) throw new Error(`TMDb person search failed (${pRes.status}).`);
      const pData = await pRes.json();
      return pData.results || [];
    };

    let people = await searchPerson(qDir);
    if (people.length === 0 && qDir.includes(' ')) {
      const lastName = qDir.split(/\s+/).filter(Boolean).pop();
      if (lastName && lastName.length >= 2) people = await searchPerson(lastName);
    }

    const sortedPeople = [...people].sort((a, b) => {
      const aDir = a.known_for_department === 'Directing' ? 0 : 1;
      const bDir = b.known_for_department === 'Directing' ? 0 : 1;
      if (aDir !== bDir) return aDir - bDir;
      return (b.popularity || 0) - (a.popularity || 0);
    }).slice(0, 3);

    const creditLists = await Promise.all(
      sortedPeople.map(async (p) => {
        const cUrl = new URL(`https://${host}/3/person/${p.id}/movie_credits`);
        cUrl.searchParams.set("api_key", TMDB_API_KEY);
        const cRes = await tauriFetch(cUrl.toString(), { method: 'GET', headers: { 'Accept': 'application/json' } });
        if (!cRes.ok) throw new Error(`TMDb director credits lookup failed (${cRes.status}).`);
        const cData = await cRes.json();
        return (cData.crew || []).filter(c => c.job === 'Director');
      })
    );
    return creditLists.flat();
  };

  // Always search by title broadly so ±1 year release discrepancies (like 1986 vs 1987) are never dropped
  const [broadResults, exactYearResults, directorOnlyResults] = await Promise.all([
    qTitle ? fetchCandidates(false) : Promise.resolve([]),
    (qTitle && qYear) ? fetchCandidates(true) : Promise.resolve([]),
    (!qTitle && qDir) ? fetchDirectorCandidates() : Promise.resolve([])
  ]);

  let rawCombined = [...exactYearResults, ...broadResults, ...directorOnlyResults];
  if (rawCombined.length === 0 && qTitle.length >= 5) {
    const trimmedTitle = qTitle.slice(0, -1);
    const retryUrl = new URL(`https://${host}/3/search/movie`);
    retryUrl.searchParams.set("api_key", TMDB_API_KEY);
    retryUrl.searchParams.set("query", trimmedTitle);
    retryUrl.searchParams.set("include_adult", "true");
    if (qYear) retryUrl.searchParams.set("primary_release_year", qYear);
    const retryRes = await tauriFetch(retryUrl.toString(), { method: 'GET', headers: { 'Accept': 'application/json' } });
    if (!retryRes.ok) throw new Error(`TMDb movie search failed (${retryRes.status}).`);
    const retryData = await retryRes.json();
    rawCombined = retryData.results || [];
  }
  const seenIds = new Set();
  const combined = rawCombined.filter(m => {
    if (!m.id || seenIds.has(m.id)) return false;
    seenIds.add(m.id);
    return true;
  });

  const norm = (s) => (s || '').toLowerCase().replace(/^the\s+|^a\s+|^an\s+/i, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const targetNorm = norm(qTitle);
  const targetExact = qTitle.toLowerCase();
  const targetYearNum = Number(qYear) || 0;

  const targetWords = targetNorm ? targetNorm.split(' ').filter(Boolean) : [];

  const scoreCandidate = (m) => {
    const mExact = (m.title || '').toLowerCase();
    const mOrigExact = (m.original_title || '').toLowerCase();
    const mNorm = norm(m.title);
    const mOrigNorm = norm(m.original_title);
    const mYear = m.release_date ? Number(m.release_date.slice(0, 4)) : 0;
    const yearDiff = (targetYearNum && mYear) ? Math.abs(mYear - targetYearNum) : 99;

    const isExactTitle = Boolean(
      (targetExact && (mExact === targetExact || mOrigExact === targetExact)) ||
      (targetNorm && (mNorm === targetNorm || mOrigNorm === targetNorm))
    );

    const hasAllWords = targetWords.length > 0 && targetWords.every(w =>
      mNorm.includes(w) || mOrigNorm.includes(w)
    );
    const isCloseTitle = !isExactTitle && Boolean(
      targetNorm && (
        mNorm.startsWith(targetNorm) ||
        mNorm.includes(targetNorm) ||
        mOrigNorm.includes(targetNorm) ||
        hasAllWords ||
        fuzzyTextIncludes(mNorm, targetNorm) ||
        fuzzyTextIncludes(mOrigNorm, targetNorm)
      )
    );

    let tier = 5;
    if (!targetYearNum) {
      tier = isExactTitle ? 1 : (isCloseTitle ? 2 : 5);
    } else if (yearDiff === 0 && isExactTitle) {
      tier = 1;
    } else if (yearDiff === 0 && isCloseTitle) {
      tier = 2;
    } else if (yearDiff > 0 && isExactTitle) {
      tier = 3;
    } else if (yearDiff <= 5 && isCloseTitle) {
      tier = 4;
    } else if (yearDiff === 0) {
      tier = 5;
    }

    return { tier, yearDiff, pop: m.popularity || 0 };
  };

  const ranked = combined.sort((a, b) => {
    const sa = scoreCandidate(a);
    const sb = scoreCandidate(b);
    if (sa.tier !== sb.tier) return sa.tier - sb.tier;
    if (sa.yearDiff !== sb.yearDiff) return sa.yearDiff - sb.yearDiff;
    return sb.pop - sa.pop;
  });

  const cap = Math.max(8, Number(limit) || 8);
  const rawTop = ranked.slice(0, cap).map(m => ({
    id: m.id,
    title: m.title,
    year: m.release_date ? Number(m.release_date.slice(0, 4)) : 0,
    release_date: m.release_date || '',
    poster_path: m.poster_path || '',
    poster_url: m.poster_path ? `${imgBase}${m.poster_path}` : '',
    overview: m.overview || '',
    director: '',
    cast_list: '',
    imdb_id: '',
    ...(!includeEnrichment ? { metadata_pending: true } : {})
  }));

  const enriched = includeEnrichment
    ? await enrichFilmBatch(rawTop).catch(() => rawTop)
    : rawTop;
  const finalList = enriched.map((m, idx) => ({
    ...m,
    poster_path: m.poster_path || rawTop[idx]?.poster_path || '',
    poster_url: m.poster_url || rawTop[idx]?.poster_url || ''
  }));

  finalList.hasMoreMatches = ranked.length > cap;
  finalList.totalRankedCount = ranked.length;

  if (qDir) {
    const sortedByDir = finalList.sort((a, b) => {
      const aDir = (a.director || '').toLowerCase().includes(qDir) ? 0 : 1;
      const bDir = (b.director || '').toLowerCase().includes(qDir) ? 0 : 1;
      return aDir - bDir;
    });
    sortedByDir.hasMoreMatches = finalList.hasMoreMatches;
    sortedByDir.totalRankedCount = finalList.totalRankedCount;
    return sortedByDir;
  }

  return finalList;
}

export async function saveToLibrary(item, entry) {
  const db = await initDb();
  const safeTitle = entry.title.replace(/[/\\:]/g, " -").trim();
  const cleanFolderName = `${entry.year} - ${safeTitle} [${(entry.quality || "").trim()}]${entry.imdb_id?.trim() ? ` [imdbid-${entry.imdb_id.trim()}]` : ""}`;
  const targetRoot = getMediaRoot(entry);
  await mkdir(targetRoot, { recursive: true }).catch(() => {});
  const destFolder = `${targetRoot}/${cleanFolderName}`;

  if (item.sourcePath !== destFolder && await exists(destFolder)) {
    throw new Error(`Duplicate folder already exists: "${cleanFolderName}". Remove the old copy first or use a different quality label.`);
  }

  if (item.isDirectory) {
    if (item.sourcePath !== destFolder) await rename(item.sourcePath, destFolder);
  } else {
    await mkdir(destFolder, { recursive: true });
    await rename(item.sourcePath, `${destFolder}/${item.name}`);
  }
  const prevImportRows = await db.select(
    `SELECT status, watch_status FROM wishlist_videos WHERE folder_name = ?`,
    [cleanFolderName]
  );
  const prevImport = prevImportRows.at(0);
  await db.execute(
    `INSERT OR REPLACE INTO wishlist_videos (folder_name, title, year, quality, imdb_id, imdb_id_source, poster_url, director, cast_list, overview, tags, clips, runtime, countries, genres, tmdb_keywords, watch_status, status, collected_at, tmdb_synced_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'owned', datetime('now', 'localtime'), datetime('now', 'localtime'))`,
    [
      cleanFolderName,
      entry.title.trim(),
      parseInt(entry.year),
      entry.quality?.trim() || "",
      entry.imdb_id || "",
      entry.imdb_id_source || (entry.imdb_id ? 'provided' : ''),
      entry.poster_url || "",
      entry.director || "",
      entry.cast_list || "",
      entry.overview || "",
      String(entry.tags || "").trim(),
      String(entry.clips || "").trim(),
      String(entry.runtime || "").trim(),
      String(entry.countries || "").trim(),
      String(entry.genres || "").trim(),
      String(entry.tmdb_keywords || "").trim(),
      entry.watch_status || ""
    ]
  );
  await recordStatusChange(db, {
    folder_name: cleanFolderName,
    title: entry.title.trim(),
    event_type: 'availability',
    old_value: prevImport?.status || 'unstaged',
    new_value: 'owned'
  });
  if (entry.watch_status) {
    await recordStatusChange(db, {
      folder_name: cleanFolderName,
      title: entry.title.trim(),
      event_type: 'watch_status',
      old_value: prevImport?.watch_status || '',
      new_value: entry.watch_status
    });
  }
  await writeJellyfinSidecars(destFolder, entry);
  await logActivity("Imported Movie", entry.title || cleanFolderName, entry.quality || "");
}

export async function saveWantedMovie(movie) {
  const db = await initDb();
  const title = (movie.title || '').trim();
  const year = Number(movie.year) || 0;
  if (!title) return;

  const existing = await db.select(
    `SELECT id FROM wishlist_videos WHERE LOWER(title) = LOWER(?) AND (year = ? OR ? = 0) AND (media_type IS NULL OR media_type = 'movie')`,
    [title, year, year]
  );
  if (existing.length > 0) return;

  let tmdbId = Number(movie.tmdb_id || movie.movie_id || movie.id) || 0;
  if (!tmdbId) {
    try {
      const hits = await searchTmdb(title, year ? String(year) : '', movie.director || '');
      if (hits.length > 0) tmdbId = Number(hits.at(0).id) || 0;
    } catch (_) {}
  }

  let enriched = movie;
  if (tmdbId && (!movie.imdb_id || !movie.cast_list || !movie.director)) {
    try {
      enriched = await fetchEnrichedMovie({ ...movie, id: tmdbId });
    } catch (_) {}
  }

  const safeTitle = title.replace(/[/\\:]/g, ' -').trim();
  const folderName = `${year ? year + ' - ' : ''}${safeTitle}`;
  const watchStatus = movie.watch_status || '';

  await db.execute(
    `INSERT INTO wishlist_videos (
      folder_name, title, year, quality, imdb_id, imdb_id_source, poster_url, director, cast_list, overview, tags, clips, runtime, countries, genres,
      watch_status, status, media_type, tmdb_id
    ) VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'wanted', 'movie', ?)`,
    [
      folderName,
      title,
      year,
      enriched.imdb_id || movie.imdb_id || '',
      enriched.imdb_id_source || movie.imdb_id_source || ((enriched.imdb_id || movie.imdb_id) ? 'provided' : ''),
      enriched.poster_url || movie.poster_url || '',
      enriched.director || movie.director || '',
      enriched.cast_list || movie.cast_list || '',
      enriched.overview || movie.overview || '',
      movie.tags || '',
      movie.clips || '',
      enriched.runtime || movie.runtime || '',
      enriched.countries || movie.countries || '',
      enriched.genres || movie.genres || '',
      watchStatus,
      tmdbId
    ]
  );
  const savedRows = await db.select(
    `SELECT * FROM wishlist_videos WHERE folder_name = ?`,
    [folderName]
  );
  const saved = savedRows.at(0);
  return await logActivity(
    'Added Wanted',
    title,
    year ? String(year) : '',
    saved ? {
      type: 'delete-created-entry',
      entry_id: saved.id,
      folder_name: saved.folder_name,
      expectedEntry: saved
    } : null
  );
}

export async function updateExistingMovie(oldFolderName, existing, movie, onDisk) {
  const db = await initDb();
  const current = existing || (await db.select(
    `SELECT * FROM wishlist_videos WHERE folder_name = ?`,
    [oldFolderName]
  )).at(0);
  if (!current) throw new Error(`Catalog entry "${oldFolderName}" no longer exists.`);

  let enriched = { ...movie };
  const tmdbId = Number(movie.tmdb_id || movie.id) || 0;
  let fetchedMetadata = false;
  let metadataError = '';
  if (tmdbId) {
    try {
      const full = await fetchEnrichedMovie({ ...movie, id: tmdbId });
      fetchedMetadata = true;
      enriched = {
        ...enriched,
        imdb_id: movie.imdb_id || full.imdb_id || '',
        imdb_id_source: movie.imdb_id_source || full.imdb_id_source || '',
        imdb_lookup_status: movie.imdb_id ? 'matched' : full.imdb_lookup_status,
        imdb_lookup_error: movie.imdb_id ? '' : full.imdb_lookup_error,
        director: movie.director || full.director || '',
        cast_list: movie.cast_list || full.cast_list || '',
        overview: movie.overview || full.overview || '',
        poster_url: movie.poster_url || full.poster_url || '',
        runtime: movie.runtime || full.runtime || '',
        countries: movie.countries || full.countries || '',
        genres: movie.genres || full.genres || '',
        tmdb_keywords: movie.tmdb_keywords || full.tmdb_keywords || '',
        imdb_keywords: movie.imdb_keywords || full.imdb_keywords || ''
      };
    } catch (err) {
      metadataError = String(err?.message || err);
    }
  }
  if (!enriched.imdb_id && !fetchedMetadata && (enriched.title || current.title)) {
    const fallback = await lookupImdbTtFallback(
      enriched.title || current.title,
      enriched.year || current.year,
      enriched.director || current.director
    );
    enriched = { ...enriched, ...fallback };
    if (metadataError && fallback.imdb_lookup_status === 'failed') {
      enriched.imdb_lookup_error = [metadataError, fallback.imdb_lookup_error].filter(Boolean).join(' ');
    }
  }

  const year = enriched.year || current.year || '';
  const safeTitle = String(enriched.title || current.title || oldFolderName).replace(/[/\\:]/g, ' -').trim();
  enriched.title = safeTitle;
  const isSameTitle = String(enriched.title || '').trim().toLowerCase() ===
    String(current.title || '').trim().toLowerCase();
  const isSameYear = !enriched.year || !current.year ||
    Number(enriched.year) === Number(current.year);
  const finalImdb = enriched.imdb_id || (isSameTitle && isSameYear ? current.imdb_id : '') || '';
  const finalImdbSource = enriched.imdb_id
    ? (enriched.imdb_id_source || 'provided')
    : (isSameTitle && isSameYear ? current.imdb_id_source || '' : '');
  const newFolderName = `${year} - ${safeTitle} [${(current.quality || '').trim()}]${finalImdb ? ` [imdbid-${finalImdb.trim()}]` : ''}`;
  const oldRoot = getMediaRoot(current);
  const newRoot = getMediaRoot({ ...current, ...enriched });

  if (current.status !== 'wanted' && onDisk) {
    const actualOldPath = (await exists(`${oldRoot}/${oldFolderName}`).catch(() => false))
      ? `${oldRoot}/${oldFolderName}`
      : `${MEDIA_ROOT}/${oldFolderName}`;
    const targetNewPath = `${newRoot}/${newFolderName}`;
    if (actualOldPath !== targetNewPath && (await exists(actualOldPath).catch(() => false))) {
      await mkdir(newRoot, { recursive: true }).catch(() => {});
      await rename(actualOldPath, targetNewPath);
    }
  }
  const updateResult = await db.execute(
    `UPDATE wishlist_videos SET folder_name=?, title=?, year=COALESCE(NULLIF(?,''),year), imdb_id=?, poster_url=?, director=?, cast_list=?, overview=?, runtime=COALESCE(NULLIF(?,''),runtime), countries=COALESCE(NULLIF(?,''),countries), genres=COALESCE(NULLIF(?,''),genres), tmdb_keywords=COALESCE(NULLIF(?,''),tmdb_keywords), imdb_keywords=COALESCE(NULLIF(?,''),imdb_keywords), detail_json=COALESCE(NULLIF(?,''),detail_json), detail_synced_at=CASE WHEN NULLIF(?,'') IS NOT NULL THEN ? ELSE detail_synced_at END, tmdb_synced_at=datetime('now', 'localtime'), imdb_keywords_synced_at=CASE WHEN NULLIF(?,'') IS NOT NULL THEN datetime('now', 'localtime') ELSE imdb_keywords_synced_at END, tmdb_id=COALESCE(NULLIF(?,0),tmdb_id), imdb_id_source=? WHERE folder_name=?`,
    [newFolderName, enriched.title, year, finalImdb, enriched.poster_url || '', enriched.director || '', enriched.cast_list || '', enriched.overview || '', enriched.runtime || '', enriched.countries || '', enriched.genres || '', enriched.tmdb_keywords || '', enriched.imdb_keywords || '', enriched.detail_json || '', enriched.detail_json || '', enriched.detail_synced_at || '', enriched.imdb_keywords || '', tmdbId, finalImdbSource, oldFolderName]
  );
  const rowsAffected = updateResult?.changes ?? updateResult?.rowsAffected;
  if (rowsAffected === 0) throw new Error(`Catalog entry "${oldFolderName}" was not updated.`);
  const metaLabel = enriched.title || oldFolderName;
  await logActivity('Updated Metadata', metaLabel, finalImdb || enriched.director || '');

  if (current.status !== 'wanted' && onDisk) {
    await writeJellyfinSidecars(`${newRoot}/${newFolderName}`, {
      ...enriched,
      imdb_id: finalImdb,
      year,
      tags: current.tags || '',
      clips: current.clips || ''
    });
  }
  return {
    ...current,
    ...enriched,
    folder_name: newFolderName,
    year,
    imdb_id: finalImdb,
    imdb_id_source: finalImdbSource,
    imdb_lookup_status: finalImdb ? 'matched' : (enriched.imdb_lookup_status || 'no_match')
  };
}

export function mergeTvSeasonEpisodes(previousEpisodes, freshEpisodes = []) {
  if (freshEpisodes.length === 0) return previousEpisodes;
  const previousByNumber = new Map(previousEpisodes.map(episode => [Number(episode.episode_number), episode]));
  return freshEpisodes.map(episode => {
    const previous = previousByNumber.get(Number(episode.episode_number)) || {};
    return {
      ...episode,
      file_name: previous.file_name || '',
      watch_status: previous.watch_status || '',
      tags: previous.tags || '',
      clips: previous.clips || ''
    };
  });
}

export async function updateExistingTvSeason(oldFolderName, existing, movie, onDisk) {
  const seasonNumber = Number(movie.season_number) || Number(existing?.season_number) || 1;
  let tvId = Number(movie.media_type === 'tv' ? movie.id : existing?.tmdb_id) || 0;

  if (!tvId && movie.title) {
    const matches = await searchTmdbTv(movie.title, movie.year || existing?.year || '').catch(() => []);
    tvId = Number(matches.at(0)?.id) || 0;
  }

  const seasonData = tvId
    ? await fetchTvSeasonDetails(tvId, seasonNumber).catch(() => ({}))
    : {};
  const tvMetadata = tvId
    ? await fetchEnrichedTvShow(tvId).catch(() => ({}))
    : {};

  let previousEpisodes = [];
  try {
    previousEpisodes = existing?.episodes_json ? JSON.parse(existing.episodes_json) : [];
  } catch (_) {}
  const episodes = mergeTvSeasonEpisodes(previousEpisodes, seasonData.episodes || []);
  const watchStatus = computeSeasonWatchStatus(episodes);
  const db = await initDb();
  const year = seasonData.air_date
    ? Number(seasonData.air_date.slice(0, 4))
    : (movie.release_date ? Number(movie.release_date.slice(0, 4)) : (Number(movie.year) || existing?.year || 0));
  const posterUrl = seasonData.poster_url || movie.poster_url || existing?.poster_url || '';
  const overview = seasonData.overview || movie.overview || existing?.overview || '';
  const castList = seasonData.cast_list || movie.cast_list || tvMetadata.cast_list || existing?.cast_list || '';
  const imdbId = seasonData.imdb_id || movie.imdb_id || tvMetadata.imdb_id || existing?.imdb_id || '';
  const imdbIdSource = seasonData.imdb_id
    ? 'tmdb'
    : (movie.imdb_id_source || tvMetadata.imdb_id_source || existing?.imdb_id_source || (imdbId ? 'provided' : ''));
  const director = movie.director || tvMetadata.director || existing?.director || '';

  const updateResult = await db.execute(
    `UPDATE wishlist_videos
     SET title = ?, year = ?, poster_url = ?, overview = ?, cast_list = ?, director = ?, imdb_id = ?, tmdb_id = ?, episodes_json = ?, watch_status = ?, media_type = 'tv', season_number = ?, imdb_id_source = ?
     WHERE folder_name = ?`,
    [movie.title, year, posterUrl, overview, castList, director, imdbId, tvId, JSON.stringify(episodes), watchStatus, seasonNumber, imdbIdSource, oldFolderName]
  );
  const rowsAffected = updateResult?.changes ?? updateResult?.rowsAffected;
  if (rowsAffected === 0) throw new Error(`Catalog entry "${oldFolderName}" was not updated.`);

  await logActivity('Updated Metadata', `${movie.title} · Season ${seasonNumber}`, imdbId || '');

  if (existing?.status !== 'wanted' && onDisk) {
    await writeJellyfinTvSidecars(`${getMediaRoot(existing)}/${oldFolderName}`, {
      ...existing,
      title: movie.title,
      year,
      poster_url: posterUrl,
      overview,
      season_number: seasonNumber
    }, episodes);
  }

  return {
    ...existing,
    ...movie,
    title: movie.title,
    year,
    folder_name: oldFolderName,
    imdb_id: imdbId,
    imdb_id_source: imdbIdSource
  };
}

export async function updateExistingRecord(oldFolderName, existing, record, onDisk) {
  const db = await initDb();
  let prevTracks = [];
  try { prevTracks = existing?.episodes_json ? JSON.parse(existing.episodes_json) : []; } catch (_) {}
  const enriched = record?.mbid
    ? await fetchEnrichedRecord({ ...record, trackCount: prevTracks.length }).catch(() => record)
    : record;

  let diskAudioFiles = [];
  if (onDisk && existing?.status !== 'wanted') {
    const entries = await readDir(`${getMediaRoot(existing)}/${oldFolderName}`).catch(() => []);
    diskAudioFiles = entries
      .filter(e => e?.isFile && !e.name.startsWith('.') && AUDIO_EXTS.some(ext => e.name.toLowerCase().endsWith(ext)))
      .map(e => e.name)
      .sort((a, b) => a.localeCompare(b));
  }

  const nextTracks = Array.isArray(enriched?.episodes) && enriched.episodes.length > 0
    ? enriched.episodes.map((t, idx) => {
        const trNum = Number(t.episode_number) || (idx + 1);
        const diskMatch = diskAudioFiles.find(fn => {
          const m = fn.replace(/^.*\//, '').match(/^(?:\d+-)?0*(\d+)[\s._-]/);
          return m && Number(m[1]) === trNum;
        }) || diskAudioFiles[idx] || '';
        return {
          ...t,
          file_name: prevTracks[idx]?.file_name || t.file_name || diskMatch,
          watch_status: prevTracks[idx]?.watch_status || t.watch_status || '',
          tags: prevTracks[idx]?.tags || t.tags || '',
          clips: prevTracks[idx]?.clips || t.clips || ''
        };
      })
    : prevTracks;

  const nextTitle = enriched?.title || existing?.title || '';
  const nextYear = Number(enriched?.year) || Number(existing?.year) || 0;
  const nextMbid = enriched?.mbid || existing?.mbid || '';
  const nextPoster = enriched?.poster_url || existing?.poster_url || '';
  const nextArtist = enriched?.director || existing?.director || '';
  const nextOverview = enriched?.overview || '';
  const nextRuntime = computeRecordRuntimeMinutes(nextTracks) || String(enriched?.runtime || existing?.runtime || '');
  const nextLabel = enriched?.countries || existing?.countries || '';
  const nextGenres = enriched?.genres || existing?.genres || '';
  const nextKeywords = enriched?.tmdb_keywords || existing?.tmdb_keywords || '';
  const nextDetailJson = enriched?.detail_json || existing?.detail_json || '';

  const updateResult = await db.execute(
    `UPDATE wishlist_videos SET title = ?, year = COALESCE(NULLIF(?,0),year), mbid = ?, poster_url = ?, director = ?, overview = ?, runtime = ?, countries = ?, genres = ?, tmdb_keywords = ?, detail_json = ?, episodes_json = ?, media_type = 'audio' WHERE folder_name = ?`,
    [nextTitle, nextYear, nextMbid, nextPoster, nextArtist, nextOverview, nextRuntime, nextLabel, nextGenres, nextKeywords, nextDetailJson, JSON.stringify(nextTracks), oldFolderName]
  );
  const rowsAffected = updateResult?.changes ?? updateResult?.rowsAffected;
  if (rowsAffected === 0) throw new Error(`Catalog entry "${oldFolderName}" was not updated.`);

  await logActivity('Updated Metadata', nextTitle, nextMbid || '');

  const updated = {
    ...existing,
    ...enriched,
    media_type: 'audio',
    folder_name: oldFolderName,
    title: nextTitle,
    year: nextYear,
    mbid: nextMbid,
    poster_url: nextPoster,
    director: nextArtist,
    overview: nextOverview,
    runtime: nextRuntime,
    countries: nextLabel,
    genres: nextGenres,
    tmdb_keywords: nextKeywords,
    detail_json: nextDetailJson,
    episodes_json: JSON.stringify(nextTracks)
  };

  if (existing?.status !== 'wanted' && onDisk) {
    await writeJellyfinSidecars(`${getMediaRoot(existing)}/${oldFolderName}`, { ...updated, forceCover: true }).catch(() => {});
  }

  return updated;
}

export async function updateExistingCatalogEntry(oldFolderName, existing, movie, onDisk) {
  const isAudio = movie.media_type === 'audio' || existing?.media_type === 'audio';
  if (isAudio) return updateExistingRecord(oldFolderName, existing, movie, onDisk);
  const isTv = movie.media_type === 'tv' || existing?.media_type === 'tv';
  return isTv
    ? updateExistingTvSeason(oldFolderName, existing, movie, onDisk)
    : updateExistingMovie(oldFolderName, existing, movie, onDisk);
}

export async function enrichFilmBatch(list) {
  let localRows = [];
  try {
    const db = await initDb();
    const mainRows = await db.select("SELECT tmdb_id, title, year, director, cast_list, imdb_id, imdb_id_source, runtime, countries, genres, tags, tmdb_keywords FROM wishlist_videos");
    let uncatRows = [];
    try { uncatRows = await db.select("SELECT tmdb_id, title, year, director, cast_list, imdb_id, runtime, countries, genres, tags, tmdb_keywords FROM uncataloged_titles"); } catch (_) {
      try { uncatRows = await db.select("SELECT tmdb_id, title, year, director, cast_list, imdb_id, runtime, countries, genres, tmdb_keywords FROM uncataloged_titles"); } catch (_) {}
    }
    localRows = [...mainRows, ...uncatRows];
  } catch (_) {}

  const findLocalMeta = (item) => {
    const yr = item.year ? String(item.year) : (item.release_date ? item.release_date.slice(0, 4) : '');
    return localRows.find(d =>
      (item.id && Number(d.tmdb_id) === Number(item.id)) ||
      (d.title?.toLowerCase() === item.title?.toLowerCase() && (!yr || String(d.year) === yr))
    );
  };

  const out = [];
  const newlyEnriched = [];
  for (let i = 0; i < list.length; i += 6) {
    const batch = list.slice(i, i + 6);
    const enrichedBatch = await Promise.all(
      batch.map(async (item) => {
        const local = findLocalMeta(item);
        const merged = {
          ...item,
          director: item.director || local?.director || '',
          cast_list: item.cast_list || local?.cast_list || '',
          imdb_id: item.imdb_id || local?.imdb_id || '',
          imdb_id_source: item.imdb_id_source || local?.imdb_id_source || '',
          runtime: item.runtime || local?.runtime || '',
          countries: item.countries || local?.countries || '',
          genres: item.genres || local?.genres || '',
          tags: item.tags || local?.tags || '',
          tmdb_keywords: item.tmdb_keywords || local?.tmdb_keywords || ''
        };
        if ((merged.director || merged.cast_list) && (merged.runtime || merged.countries || merged.genres) && merged.imdb_id && (merged.tmdb_keywords || merged.tags)) return merged;
        try {
          const det = await fetchMovieDetails(item).catch(() => null);
          const full = (det && (det.director || det.cast_list || det.runtime || det.genres || det.tmdb_keywords))
            ? det
            : await fetchEnrichedMovie({
                id: item.id,
                title: item.title,
                release_date: item.release_date,
                poster_path: item.poster_path,
                overview: item.overview
              });
          const hydrated = {
            ...merged,
            director: full.director || merged.director,
            cast_list: full.cast_list || merged.cast_list,
            imdb_id: full.imdb_id || merged.imdb_id,
            imdb_id_source: full.imdb_id_source || merged.imdb_id_source,
            runtime: full.runtime ? String(full.runtime) : merged.runtime,
            countries: full.countries || merged.countries,
            genres: full.genres || merged.genres,
            tmdb_keywords: full.tmdb_keywords || merged.tmdb_keywords,
            imdb_lookup_status: full.imdb_lookup_status,
            imdb_lookup_error: full.imdb_lookup_error
          };
          newlyEnriched.push(hydrated);
          return hydrated;
        } catch (err) {
          return {
            ...merged,
            imdb_lookup_status: 'failed',
            imdb_lookup_error: String(err?.message || err)
          };
        }
      })
    );
    out.push(...enrichedBatch);
  }
  if (newlyEnriched.length > 0) {
    upsertUncatalogedTitles(newlyEnriched).catch(() => {});
  }
  return out;
}

export async function fetchPersonFilmography(personName, selectedPersonId = null, explicitTitleHint = '', sourceRef = null) {
  const host = ["api", "themoviedb", "org"].join(".");
  const parsedHint = (String(personName || '').match(/\(([^)]+)\)/)?.[1] || '').toLowerCase().trim();
  const titleHint = String(explicitTitleHint || parsedHint || '').toLowerCase().trim();
  const fromKnownTitle = Boolean(selectedPersonId || titleHint || (explicitTitleHint && typeof explicitTitleHint === "object") || sourceRef);
  const cleanName = String(personName || '').replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleanName && !selectedPersonId) throw new Error("No person name provided.");

  let matches = [];
  let activePerson = null;
  let resolvedId = Number(selectedPersonId) || null;
  const refObj = (explicitTitleHint && typeof explicitTitleHint === "object") ? explicitTitleHint : sourceRef;

  if (!resolvedId && refObj && cleanName) {
    try {
      let tmdbTitleId = Number(refObj.tmdbId) || null;
      let mType = refObj.mediaType === "tv" ? "tv" : "movie";
      if (!tmdbTitleId && refObj.ttId && /^tt\d+$/i.test(String(refObj.ttId).trim())) {
        const findRes = await tauriFetch(`https://${host}/3/find/${String(refObj.ttId).trim()}?api_key=${TMDB_API_KEY}&external_source=imdb_id`, { method: "GET", headers: { "Accept": "application/json" } });
        if (findRes.ok) {
          const fd = await findRes.json();
          if (fd.movie_results?.length) { tmdbTitleId = fd.movie_results[0].id; mType = "movie"; }
          else if (fd.tv_results?.length) { tmdbTitleId = fd.tv_results[0].id; mType = "tv"; }
        }
      }
      if (tmdbTitleId) {
        const crRes = await tauriFetch(`https://${host}/3/${mType}/${tmdbTitleId}/credits?api_key=${TMDB_API_KEY}`, { method: "GET", headers: { "Accept": "application/json" } });
        if (crRes.ok) {
          const cr = await crRes.json();
          const allPeople = [...(cr.cast || []), ...(cr.crew || [])];
          const hit = allPeople.find(p => String(p.name || "").trim().toLowerCase() === cleanName.toLowerCase())
            || allPeople.find(p => String(p.name || "").toLowerCase().includes(cleanName.toLowerCase()));
          if (hit?.id) resolvedId = Number(hit.id);
        }
      }
    } catch (_) {}
  }
  if (resolvedId) selectedPersonId = resolvedId;

  if (cleanName) {
    const fetchPage = async (page) => {
      const u = new URL(`https://${host}/3/search/person`);
      u.searchParams.set("api_key", TMDB_API_KEY);
      u.searchParams.set("query", cleanName);
      u.searchParams.set("page", String(page));
      u.searchParams.set("include_adult", "true");
      const r = await tauriFetch(u.toString(), { method: 'GET', headers: { 'Accept': 'application/json' } });
      const d = await r.json();
      return d.results || [];
    };

    const page1 = await fetchPage(1);
    const seenIds = new Set();

    matches = page1
      .filter(p => {
        if (!p.id || seenIds.has(p.id)) return false;
        seenIds.add(p.id);
        const hasFullName = p.name.trim().includes(' ');
        const hasCredits = Array.isArray(p.known_for) && p.known_for.length > 0;
        const exactName = (p.name || '').toLowerCase() === cleanName.toLowerCase();
        return exactName || (hasFullName ? hasCredits : (hasCredits && p.popularity > 1.5));
      })
      .slice(0, 12)
      .map(p => {
        const topCredit = p.known_for?.at(0);
        const knownTitle = topCredit?.title || topCredit?.name || '';
        return {
          id: p.id,
          name: p.name,
          knownFor: p.known_for_department || '',
          knownTitle
        };
      });

    const hintedMatch = titleHint
      ? matches.find(p => (p.knownTitle || '').toLowerCase().includes(titleHint))
      : null;
    activePerson = selectedPersonId
      ? matches.find(p => Number(p.id) === Number(selectedPersonId)) || { id: Number(selectedPersonId), name: cleanName, knownFor: '', knownTitle: '' }
      : hintedMatch || null;
    if (!activePerson && titleHint && matches.length > 1) {
      for (const cand of matches.slice(0, 6)) {
        try {
          const checkRes = await tauriFetch(`https://${host}/3/person/${cand.id}/combined_credits?api_key=${TMDB_API_KEY}`, { method: 'GET', headers: { 'Accept': 'application/json' } });
          if (!checkRes.ok) continue;
          const checkData = await checkRes.json();
          const allTitles = [...(checkData.cast || []), ...(checkData.crew || [])].map(x => String(x.title || x.name || '').toLowerCase());
          if (allTitles.some(t => t === titleHint || t.includes(titleHint))) {
            activePerson = cand;
            break;
          }
        } catch (_) {}
      }
    }
    if (!activePerson) activePerson = matches.at(0);
  } else if (selectedPersonId) {
    activePerson = { id: selectedPersonId, name: '', knownFor: '' };
  }

  if (!activePerson) return { name: cleanName, knownFor: "", matches: [], directed: [], acted: [], tvShows: [] };
  if (fromKnownTitle) {
    matches = [];
  } else {
    const namedWithTitle = new Set(matches.filter(m => m.knownTitle).map(m => m.name.toLowerCase()));
    matches = matches.filter(m => m.knownTitle || !namedWithTitle.has(m.name.toLowerCase()));
  }

  const creditsUrl = new URL(`https://${host}/3/person/${activePerson.id}/combined_credits`);
  creditsUrl.searchParams.set("api_key", TMDB_API_KEY);
  const mcUrl = new URL(`https://${host}/3/person/${activePerson.id}/movie_credits`);
  mcUrl.searchParams.set("api_key", TMDB_API_KEY);
  const [cRes, mcRes] = await Promise.all([
    tauriFetch(creditsUrl.toString(), { method: "GET", headers: { "Accept": "application/json" } }),
    tauriFetch(mcUrl.toString(), { method: "GET", headers: { "Accept": "application/json" } }).catch(() => null)
  ]);
  const cData = await cRes.json();
  if (mcRes && mcRes.ok) {
    const mcData = await mcRes.json();
    cData.cast = [...(cData.cast || []), ...(mcData.cast || []).map(x => ({ ...x, media_type: "movie" }))];
    cData.crew = [...(cData.crew || []), ...(mcData.crew || []).map(x => ({ ...x, media_type: "movie" }))];
  }

  const posterBase = ["https:/", "image.tmdb.org", "t", "p", "w185"].join("/");
  const formatMovieCredit = (m, roleLabel = '') => ({
    id: m.id,
    media_type: 'movie',
    title: m.title,
    year: m.release_date ? m.release_date.slice(0, 4) : '',
    release_date: m.release_date || '',
    poster_path: m.poster_path || '',
    poster_url: m.poster_path ? posterBase + m.poster_path : '',
    overview: m.overview || '',
    role: roleLabel
  });

  const seenDir = new Set();
  const rawDirected = (cData.crew || [])
    .filter(m => m.media_type === 'movie' && m.job === 'Director' && m.id && !seenDir.has(m.id) && seenDir.add(m.id))
    .map(m => formatMovieCredit(m, 'Director'))
    .sort((a, b) => b.release_date.localeCompare(a.release_date));

  const seenCast = new Set();
  const rawActed = (cData.cast || [])
    .filter(m => m.media_type === 'movie' && m.id && !seenCast.has(m.id) && seenCast.add(m.id))
    .map(m => formatMovieCredit(m, m.character || 'Cast'))
    .sort((a, b) => b.release_date.localeCompare(a.release_date));

  const [enrichedDirHead, enrichedActHead] = await Promise.all([
    enrichFilmBatch(rawDirected.slice(0, 160)).catch(() => rawDirected.slice(0, 160)),
    enrichFilmBatch(rawActed.slice(0, 160)).catch(() => rawActed.slice(0, 160))
  ]);
  const directed = [...enrichedDirHead, ...rawDirected.slice(160)];
  const acted = [...enrichedActHead, ...rawActed.slice(160)];

  const tvMap = new Map();
  for (const item of [...(cData.cast || []), ...(cData.crew || [])]) {
    if (item.media_type !== 'tv' || !item.id) continue;
    const role = item.character || item.job || '';
    if (!tvMap.has(item.id)) {
      tvMap.set(item.id, {
        id: item.id,
        media_type: 'tv',
        title: item.name,
        year: item.first_air_date ? Number(item.first_air_date.slice(0, 4)) : 0,
        release_date: item.first_air_date || '',
        poster_path: item.poster_path || '',
        poster_url: item.poster_path ? posterBase + item.poster_path : '',
        overview: item.overview || '',
        role,
        episode_count: item.episode_count || 0,
        seasons: [1]
      });
    } else if (role && !tvMap.get(item.id).role.includes(role)) {
      tvMap.get(item.id).role = [tvMap.get(item.id).role, role].filter(Boolean).join(', ');
    }
  }

    const rawTvList = [...tvMap.values()]
    .sort((a, b) => String(b.release_date || b.year || '0000').localeCompare(String(a.release_date || a.year || '0000')))
    .slice(0, 60);

  let tvCreditIdsByShow = new Map();
  try {
    const tvcUrl = new URL(`https://${host}/3/person/${activePerson.id}/tv_credits`);
    tvcUrl.searchParams.set("api_key", TMDB_API_KEY);
    const tvcRes = await tauriFetch(tvcUrl.toString(), { method: 'GET', headers: { 'Accept': 'application/json' } });
    if (tvcRes.ok) {
      const tvcData = await tvcRes.json();
      for (const c of [...(tvcData.cast || []), ...(tvcData.crew || [])]) {
        if (!c?.id || !c?.credit_id) continue;
        if (!tvCreditIdsByShow.has(c.id)) tvCreditIdsByShow.set(c.id, []);
        tvCreditIdsByShow.get(c.id).push({ credit_id: c.credit_id, role: c.character || c.job || '' });
      }
    }
  } catch (_) {}

  const tvShows = await Promise.all(
    rawTvList.map(async (show, idx) => {
      if (idx >= 30) return { ...show, seasons: Array.of(1), matched_episodes: [] };
      let seasons = Array.of(1);
      let matched_episodes = [];
      try {
        const dUrl = new URL(`https://${host}/3/tv/${show.id}`);
        dUrl.searchParams.set("api_key", TMDB_API_KEY);
        const dRes = await tauriFetch(dUrl.toString(), { method: 'GET', headers: { 'Accept': 'application/json' } });
        const dData = await dRes.json();
        const valid = (dData.seasons || [])
          .filter(s => Number(s.season_number) > 0)
          .map(s => Number(s.season_number));
        if (valid.length > 0) seasons = valid;

        const creditRefs = tvCreditIdsByShow.get(show.id) || [];
        if (creditRefs.length > 0) {
          const epMap = new Map();
          await Promise.all(creditRefs.slice(0, 4).map(async (ref) => {
            try {
              const crUrl = new URL(`https://${host}/3/credit/${ref.credit_id}`);
              crUrl.searchParams.set("api_key", TMDB_API_KEY);
              const crRes = await tauriFetch(crUrl.toString(), { method: 'GET', headers: { 'Accept': 'application/json' } });
              if (!crRes.ok) return;
              const crData = await crRes.json();
              const roleLabel = crData?.media?.character || ref.role || show.role || '';
              for (const ep of (crData?.media?.episodes || [])) {
                const sNum = Number(ep.season_number) || 0;
                const eNum = Number(ep.episode_number) || 0;
                if (sNum <= 0 || eNum <= 0) continue;
                const key = `${sNum}-${eNum}`;
                if (!epMap.has(key)) {
                  epMap.set(key, {
                    season_number: sNum,
                    episode_number: eNum,
                    name: ep.name || '',
                    air_date: ep.air_date || '',
                    role: roleLabel
                  });
                }
              }
            } catch (_) {}
          }));
          matched_episodes = [...epMap.values()].sort((a, b) => (a.season_number - b.season_number) || (a.episode_number - b.episode_number));
        }

        const targetPid = Number(activePerson.id);
        const epCount = Number(show.episode_count) || 0;
        if (matched_episodes.length === 0 && targetPid > 0 && epCount > 0 && epCount <= 12 && seasons.length <= 12) {
          const seasonResults = await Promise.all(
            seasons.map(async (sNum) => {
              try {
                const sUrl = new URL(`https://${host}/3/tv/${show.id}/season/${sNum}`);
                sUrl.searchParams.set("api_key", TMDB_API_KEY);
                const sRes = await tauriFetch(sUrl.toString(), { method: 'GET', headers: { 'Accept': 'application/json' } });
                if (!sRes.ok) return [];
                const sData = await sRes.json();
                const hits = [];
                for (const ep of (sData.episodes || [])) {
                  const gHit = (ep.guest_stars || []).find(g => Number(g.id) === targetPid);
                  const cHit = (ep.crew || []).find(c => Number(c.id) === targetPid);
                  const rHit = (ep.cast || []).find(c => Number(c.id) === targetPid);
                  const matched = gHit || cHit || rHit;
                  if (matched) {
                    hits.push({
                      season_number: Number(sNum),
                      episode_number: Number(ep.episode_number) || 0,
                      name: ep.name || '',
                      air_date: ep.air_date || '',
                      role: matched.character || matched.job || show.role || ''
                    });
                  }
                }
                return hits;
              } catch (_) {
                return [];
              }
            })
          );
          matched_episodes = seasonResults.flat().sort((a, b) => (a.season_number - b.season_number) || (a.episode_number - b.episode_number));
        }
      } catch (_) {}
      return { ...show, seasons, matched_episodes };
    })
  );

  let bio = { gender: Number(activePerson.gender) || 0, birthday: '', deathday: '', place_of_birth: '' };
  try {
    const pRes = await tauriFetch(`https://${host}/3/person/${activePerson.id}?api_key=${TMDB_API_KEY}`, { method: 'GET', headers: { 'Accept': 'application/json' } });
    if (pRes.ok) {
      const p = await pRes.json();
      bio = {
        gender: Number(p.gender) || bio.gender || 0,
        birthday: p.birthday || '',
        deathday: p.deathday || '',
        place_of_birth: p.place_of_birth || ''
      };
      const db = await initDb();
      try { await db.execute(`ALTER TABLE persons ADD COLUMN credits_json TEXT DEFAULT ''`); } catch (_) {}
      try { await db.execute(`ALTER TABLE persons ADD COLUMN credits_synced_at TEXT DEFAULT ''`); } catch (_) {}
      const nowStr = new Date().toISOString().slice(0, 16).replace('T', ' ');
      const creditsPayload = JSON.stringify({ directed, acted, tvShows, matches });
      await db.execute(
        `INSERT OR REPLACE INTO persons (person_id, name, gender, birthday, deathday, place_of_birth, synced_at, credits_json, credits_synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [Number(activePerson.id), p.name || activePerson.name, bio.gender, bio.birthday, bio.deathday, bio.place_of_birth, nowStr, creditsPayload, nowStr]
      ).catch(() => {});
    }
  } catch (_) {}

  upsertUncatalogedTitles([...directed, ...acted, ...tvShows]).catch(() => {});
  const hydratedCredits = await mergeCachedUncatalogedMeta(null, { directed, acted, tvShows });
  return {
    id: activePerson.id,
    name: activePerson.name,
    knownFor: activePerson.knownFor,
    ...bio,
    matches: fromKnownTitle ? [] : matches,
    directed: hydratedCredits.directed,
    acted: hydratedCredits.acted,
    tvShows: hydratedCredits.tvShows
  };
}


export async function findTmdbByImdbId(imdbId) {
  const mTt = String(imdbId || '').match(/\b(tt\d{6,9})\b/i);
  if (!mTt) return [];
  const cleanTt = mTt.at(1).toLowerCase();
  const host = ["api", "themoviedb", "org"].join(".");
  const url = new URL(`https://${host}/3/find/${cleanTt}`);
  url.searchParams.set("api_key", TMDB_API_KEY);
  url.searchParams.set("external_source", "imdb_id");

  const res = await tauriFetch(url.toString(), { method: 'GET', headers: { 'Accept': 'application/json' } });
  if (!res.ok) throw new Error(`TMDb IMDb-ID lookup failed (${res.status}).`);
  const data = await res.json();
  const movieHits = await Promise.all((data.movie_results || []).slice(0, 3).map(m => fetchEnrichedMovie(m)));
  const tvHits = await Promise.all((data.tv_results || []).slice(0, 3).map(t => fetchEnrichedTvShow(t)));
  return [...movieHits, ...tvHits].map(hit => ({
    ...hit,
    imdb_id: hit.imdb_id || cleanTt,
    imdb_id_source: hit.imdb_id ? hit.imdb_id_source : 'imdb-id-lookup'
  }));
}

export function parseBulkLines(rawText) {
  return rawText
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .map((line, idx) => {
      let working = line;

      // 1. Extract IMDb ID (tt1234567) anywhere on the line
      const imdbMatch = working.match(/\b(tt\d{6,9})\b/i);
      const imdbId = imdbMatch ? imdbMatch.at(1).toLowerCase() : '';
      if (imdbMatch) working = working.replace(imdbMatch.at(0), '');

      // 2. Split by comma, tab, or pipe if present; otherwise extract (Year)
      const parts = working.split(/[,|\t]+/).map(p => p.trim()).filter(Boolean);
      let title = '';
      let year = '';
      let director = '';

      if (parts.length >= 2) {
        title = parts.at(0);
        for (const part of parts.slice(1)) {
          const yMatch = part.match(/^(19\d{2}|20\d{2})$/);
          if (yMatch && !year) year = yMatch.at(1);
          else if (!director) director = part;
        }
      } else {
        const yMatch = working.match(/[\(\[]?(19\d{2}|20\d{2})[\)\]]?/);
        if (yMatch) {
          year = yMatch.at(1);
          title = working.slice(0, yMatch.index).replace(/[-–—\s]+$/, '').trim();
          director = working.slice(yMatch.index + yMatch.at(0).length).replace(/^[-–—\s]+/, '').trim();
        } else {
          title = working.trim();
        }
      }

      return {
        key: `bulk:${idx}:${Date.now()}`,
        raw: line,
        title,
        year,
        director,
        imdbId,
        matches: [],
        selected: null,
        status: 'pending'
      };
    });
}

export async function searchWikipediaMovie(title, year = '', director = '') {
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) throw new Error("Enter a movie title to search Wikipedia.");

  const wikiHost = ["en", "wikipedia", "org"].join(".");
  const apiPath = ["w", "api.php"].join("/");

  const runWikiSearch = async (srsearch) => {
    const searchUrl = new URL(`https://${wikiHost}/${apiPath}`);
    searchUrl.searchParams.set("action", "query");
    searchUrl.searchParams.set("list", "search");
    searchUrl.searchParams.set("srsearch", srsearch);
    searchUrl.searchParams.set("srlimit", "10");
    searchUrl.searchParams.set("format", "json");
    searchUrl.searchParams.set("origin", "*");

    const sRes = await tauriFetch(searchUrl.toString(), { method: 'GET', headers: { 'Accept': 'application/json' } });
    const sData = await sRes.json();
    return sData.query?.search || [];
  };

  const safeTitle = cleanTitle.replace(/"/g, '');
  const filmFilter = '(hastemplate:"Infobox film" OR hastemplate:"Infobox adult film" OR hastemplate:"Infobox television" OR intitle:"film")';

  let rawHits = await runWikiSearch(`intitle:"${safeTitle}" ${year} ${filmFilter}`.trim());
  if (rawHits.length === 0) {
    rawHits = await runWikiSearch(`intitle:"${safeTitle}" ${filmFilter}`);
  }
  if (rawHits.length === 0) {
    const keywords = safeTitle.split(/\s+/).filter(w => w.length > 2).map(w => `intitle:${w}`).join(' ');
    if (keywords) rawHits = await runWikiSearch(`${keywords} film`);
  }

  const hits = rawHits
    .filter(h => !/^\d{4}\s+in\s+film$/i.test(h.title) && !/^list\s+of\s+/i.test(h.title))
    .slice(0, 6);

  const enriched = await Promise.all(
    hits.map(async (hit) => {
      const pageTitle = hit.title;
      const encoded = encodeURIComponent(pageTitle.replace(/ /g, '_'));
      const summaryPath = ["api", "rest_v1", "page", "summary", encoded].join("/");

      let overview = '';
      let poster_url = '';
      try {
        const sumRes = await tauriFetch(`https://${wikiHost}/${summaryPath}`, { method: 'GET', headers: { 'Accept': 'application/json' } });
        if (sumRes.ok) {
          const sumData = await sumRes.json();
          overview = sumData.extract || '';
          poster_url = sumData.thumbnail?.source || '';
        }
      } catch (_) {}

      let isFilmArticle = /\(film\)|\(\d{4}\s+film\)|\(TV\s+film\)|\(miniseries\)/i.test(pageTitle);
      let parsedDirector = '';
      let parsedCast = '';
      let parsedYear = String(year || '').replace(/\D/g, '').slice(0, 4);
      let parsedImdb = '';

      try {
        const parseUrl = new URL(`https://${wikiHost}/${apiPath}`);
        parseUrl.searchParams.set("action", "parse");
        parseUrl.searchParams.set("page", pageTitle);
        parseUrl.searchParams.set("prop", "wikitext");
        parseUrl.searchParams.set("section", "0");
        parseUrl.searchParams.set("format", "json");
        parseUrl.searchParams.set("origin", "*");

        const pRes = await tauriFetch(parseUrl.toString(), { method: 'GET', headers: { 'Accept': 'application/json' } });
        const pData = await pRes.json();
        const wiki = pData.parse?.wikitext?.['*'] || '';

        if (/\{\{\s*Infobox\s+(?:film|adult\s+film|television|hollywood\s+cartoon|animanga)/i.test(wiki)) {
          isFilmArticle = true;
        }
        if (!isFilmArticle && /\bis\s+a(?:n)?\s+\d{4}\s+[^.]{0,60}\b(?:film|documentary|feature|movie)\b/i.test(overview)) {
          isFilmArticle = true;
        }

        const cleanWikiVal = (raw) =>
          raw
            .replace(/\{\{(?:plainlist|flatlist|unbulleted list|ubl|hlist)\s*\|?/gi, '')
            .replace(/\{\{small\s*\|([^}]*)\}\}/gi, '$1')
            .replace(/\[\[(?:[^|\]]*\|)?([^\]]+)\]\]/g, '$1')
            .replace(/\{\{[^}]*\}\}/g, '')
            .replace(/\}\}/g, '')
            .replace(/<[^>]+>/g, ', ')
            .replace(/\s*\*\s*/g, ', ')
            .replace(/\|/g, ', ')
            .replace(/'''?/g, '')
            .replace(/\s+/g, ' ')
            .replace(/,\s*,+/g, ',')
            .replace(/^[\s,]+|[\s,]+$/g, '')
            .trim();

        const dirMatch = wiki.match(/\|\s*director\s*=\s*([\s\S]*?)(?=\n\s*\||\n\}\})/i);
        if (dirMatch) {
          parsedDirector = cleanWikiVal(dirMatch.at(1))
            .replace(/\s*\([^)]*\)/g, '')
            .replace(/,\s*,+/g, ',')
            .replace(/^[\s,]+|[\s,]+$/g, '')
            .trim();
        }

        const castMatch = wiki.match(/\|\s*starring\s*=\s*([\s\S]*?)(?=\n\s*\||\n\}\})/i);
        if (castMatch) {
          parsedCast = cleanWikiVal(castMatch.at(1))
            .split(',')
            .map(s => s.trim())
            .filter(Boolean)
            .slice(0, 5)
            .join(', ');
        }

        const yearMatch = wiki.match(/\|\s*released\s*=\s*[^\n]*?(19\d{2}|20\d{2})/i) || pageTitle.match(/\((19\d{2}|20\d{2})/);
        if (yearMatch) parsedYear = yearMatch.at(1);

        const imdbMatch = wiki.match(/\b(tt\d{6,9})\b/i);
        if (imdbMatch) parsedImdb = imdbMatch.at(1).toLowerCase();
      } catch (_) {}

      const cleanMovieTitle = pageTitle.replace(/\s*\([^)]*(?:film|miniseries|series)[^)]*\)\s*$/i, '').trim();

      return {
        id: `wiki:${hit.pageid}`,
        isFilmArticle,
        title: cleanMovieTitle,
        year: parsedYear,
        release_date: parsedYear ? `${parsedYear}-01-01` : '',
        poster_url,
        poster_path: '',
        imdb_id: parsedImdb,
        director: parsedDirector,
        cast_list: parsedCast,
        overview
      };
    })
  );

  return enriched.filter(m => m.isFilmArticle).slice(0, 5);
}

export async function updateMovieTagsAndClips(folderName, tags, clips) {
  const db = await initDb();
  const cleanTags = String(tags || '').trim();
  const cleanClips = String(clips || '').trim();
  const previousRows = await db.select(
    `SELECT tags, clips FROM wishlist_videos WHERE folder_name = ?`,
    [folderName]
  );
  const previous = previousRows.at(0);

  await db.execute(
    `UPDATE wishlist_videos SET tags = ?, clips = ? WHERE folder_name = ?`,
    [cleanTags, cleanClips, folderName]
  );

  const rows = await db.select("SELECT * FROM wishlist_videos WHERE folder_name = ?", [folderName]);
  const entry = rows.at(0);
  const tagLabel = entry ? `${entry.title}${entry.year ? ` (${entry.year})` : ''}` : folderName;
  const tagSummary = [cleanTags ? `Tags: ${cleanTags}` : '', cleanClips ? `Clips: ${cleanClips}` : ''].filter(Boolean).join(' · ') || 'Cleared';
  const activityId = await logActivity(
    'Updated Tags',
    tagLabel,
    tagSummary,
    previous ? {
      type: 'tags-clips',
      folder_name: folderName,
      beforeTags: previous.tags || '',
      beforeClips: previous.clips || '',
      afterTags: cleanTags,
      afterClips: cleanClips
    } : null
  );
  if (entry && entry.status !== 'wanted') {
    const targetRoot = getMediaRoot(entry);
    const nonAdultRoot = entry.media_type === 'tv' ? TV_ROOT : entry.media_type === 'audio' ? RECORDS_ROOT : THE_MOVIES_ROOT;
    const otherRoot = targetRoot === MEDIA_ROOT ? nonAdultRoot : MEDIA_ROOT;
    if ((await exists(`${otherRoot}/${folderName}`).catch(() => false)) && !(await exists(`${targetRoot}/${folderName}`).catch(() => false))) {
      await mkdir(targetRoot, { recursive: true }).catch(() => {});
      await rename(`${otherRoot}/${folderName}`, `${targetRoot}/${folderName}`).catch(() => {});
    }
    try {
      await writeEntrySidecars(entry);
    } catch (_) {}
  }
  return activityId;
}

export function getCachedRecordCoverUrl(item) {
  try {
    if (!item || item.media_type !== 'audio' || !item.folder_name || item.status === 'wanted') return '';
    const fullPath = `${RECORDS_ROOT}/${item.folder_name}/cover.jpg`;
    if (typeof window !== 'undefined' && window.__TAURI_INTERNALS__ && typeof convertFileSrc === 'function') {
      return convertFileSrc(fullPath);
    }
    return `${GUPPY_CONFIG.serverUrl}/stream?path=${encodeURIComponent(fullPath)}`;
  } catch (_) {
    return '';
  }
}

export async function writeJellyfinSidecars(folderPath, entry) {
  const esc = (s) => String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  const directors = (entry.director || '').split(',').map(s => s.trim()).filter(Boolean);
  const actors = (entry.cast_list || '').split(',').map(s => s.trim()).filter(Boolean);
  const tags = [
    ...(entry.tags || '').split(',').map(s => s.trim()),
    ...(entry.clips || '').split(',').map(s => s.trim())
  ].filter(Boolean);

  const isAudio = entry.media_type === 'audio';
  const genres = (entry.genres || '').split(',').map(s => s.trim()).filter(Boolean);
  const nfoXml = isAudio
    ? [
        '<?xml version="1.0" encoding="utf-8" standalone="yes"?>',
        '<album>',
        `  <title>${esc(entry.title)}</title>`,
        entry.year ? `  <year>${esc(entry.year)}</year>` : '',
        entry.overview ? `  <review>${esc(entry.overview)}</review>` : '',
        entry.countries ? `  <label>${esc(entry.countries)}</label>` : '',
        entry.mbid ? `  <musicbrainzreleasegroupid>${esc(entry.mbid)}</musicbrainzreleasegroupid>` : '',
        ...directors.map(a => `  <artist>${esc(a)}</artist>`),
        ...directors.map(a => `  <albumartist>${esc(a)}</albumartist>`),
        ...genres.map(g => `  <genre>${esc(g)}</genre>`),
        ...tags.map(t => `  <tag>${esc(t)}</tag>`),
        '</album>'
      ].filter(Boolean).join('\n')
    : [
        '<?xml version="1.0" encoding="utf-8" standalone="yes"?>',
        '<movie>',
        `  <title>${esc(entry.title)}</title>`,
        entry.year ? `  <year>${esc(entry.year)}</year>` : '',
        entry.overview ? `  <plot>${esc(entry.overview)}</plot>` : '',
        entry.imdb_id ? `  <imdbid>${esc(entry.imdb_id)}</imdbid>` : '',
        entry.imdb_id ? `  <uniqueid type="imdb" default="true">${esc(entry.imdb_id)}</uniqueid>` : '',
        ...directors.map(d => `  <director>${esc(d)}</director>`),
        ...actors.map(a => `  <actor><name>${esc(a)}</name></actor>`),
        ...tags.map(t => `  <tag>${esc(t)}</tag>`),
        '</movie>'
      ].filter(Boolean).join('\n');

  await writeTextFile(`${folderPath}/${isAudio ? 'album.nfo' : 'movie.nfo'}`, nfoXml);

  const coverFileName = isAudio ? 'cover.jpg' : 'poster.jpg';
  const coverExists = !entry.forceCover && await exists(`${folderPath}/${coverFileName}`).catch(() => false);
  if (entry.poster_url && !coverExists) {
    const imgRes = await tauriFetch(entry.poster_url, {
      method: 'GET',
      headers: { 'User-Agent': 'GuppyMediaCatalog/1.0' }
    });
    if (!imgRes.ok) {
      throw new Error(`Poster HTTP ${imgRes.status} for ${entry.poster_url}`);
    }
    const bytes = new Uint8Array(await imgRes.arrayBuffer());
    await writeFile(`${folderPath}/${coverFileName}`, bytes);
  }
}

async function writeEntrySidecars(entry) {
  const isTv = entry.media_type === 'tv';
  if (isTv) {
    let eps = [];
    try {
      eps = entry.episodes_json ? JSON.parse(entry.episodes_json) : [];
    } catch (_) {}
    await writeJellyfinTvSidecars(`${TV_ROOT}/${entry.folder_name}`, entry, eps);
  } else {
    await writeJellyfinSidecars(`${getMediaRoot(entry)}/${entry.folder_name}`, entry);
  }
}

export async function scanMissingSidecarsOnDisk(databaseEntries, diskFolders) {
  const diskSet = new Set(diskFolders || []);
  const onDiskEntries = (databaseEntries || []).filter(
    e => e.folder_name && diskSet.has(e.folder_name)
  );
  if (typeof window !== 'undefined' && window.__TAURI_INTERNALS__ && onDiskEntries.length > 0) {
    try {
      const pathMap = new Map(onDiskEntries.map(e => [`${getMediaRoot(e)}/${e.folder_name}`, e]));
      const missingPaths = await window.__TAURI_INTERNALS__.invoke('find_missing_sidecar_folders', {
        folderPaths: [...pathMap.keys()]
      });
      if (Array.isArray(missingPaths)) {
        return missingPaths.map(p => pathMap.get(p)).filter(Boolean);
      }
    } catch (_) {}
  }
  const missing = [];

  for (let i = 0; i < onDiskEntries.length; i += 10) {
    const batch = onDiskEntries.slice(i, i + 10);
    await Promise.all(
      batch.map(async (entry) => {
        try {
          const base = getMediaRoot(entry);
          const entries = await readDir(`${base}/${entry.folder_name}`);
          const names = entries.map(f => f.name.toLowerCase());
          const hasPoster = names.includes('poster.jpg') || names.includes('poster.png') || names.includes('cover.jpg') || names.includes('cover.png');
          const hasNfo = names.some(n => n.endsWith('.nfo'));
          if (!hasPoster || !hasNfo) {
            missing.push({
              ...entry,
              missingFiles: [!hasPoster ? 'poster.jpg' : '', !hasNfo ? '.nfo' : ''].filter(Boolean).join(', ')
            });
          }
        } catch (_) {}
      })
    );
  }
  return missing;
}

export async function syncMissingJellyfinSidecars(entries, onProgress) {
  const list = entries || [];
  let done = 0;
  let written = 0;
  let firstError = '';

  for (let i = 0; i < list.length; i += 5) {
    const batch = list.slice(i, i + 5);
    await Promise.all(
      batch.map(async (entry) => {
        try {
          await writeEntrySidecars(entry);
          written += 1;
        } catch (err) {
          if (!firstError) firstError = `${entry.folder_name}: ${err}`;
        }
        done += 1;
        onProgress?.(done, list.length);
      })
    );
  }

  if (firstError && written === 0) throw new Error(firstError);
  await logActivity('Wrote Missing Metafiles', written + ' folders updated', '');
  return { written, total: list.length, firstError };
}

export async function syncAllJellyfinSidecars(diskFolders, onProgress) {
  const db = await initDb();
  const rows = await db.select("SELECT * FROM wishlist_videos ORDER BY title ASC");
  const onDisk = rows.filter(r => r.folder_name && diskFolders.includes(r.folder_name));

  let done = 0;
  let written = 0;
  let firstError = '';

  for (let i = 0; i < onDisk.length; i += 5) {
    const batch = onDisk.slice(i, i + 5);
    await Promise.all(
      batch.map(async (entry) => {
        try {
          await writeEntrySidecars(entry);
          written += 1;
        } catch (err) {
          if (!firstError) firstError = `${entry.folder_name}: ${err}`;
        }
        done += 1;
        onProgress?.(done, onDisk.length);
      })
    );
  }

  if (firstError && written === 0) throw new Error(firstError);
  await logActivity('Rewrote Metafiles', written + ' folders updated', '');
  return { written, total: onDisk.length, firstError };
}

async function resolveTmdbId(movie) {
  if (!movie) return null;
  if (Number(movie.tmdb_id)) return Number(movie.tmdb_id);

  const host = ["api", "themoviedb", "org"].join(".");
  const isTv = movie.media_type === 'tv';

  if (movie.imdb_id) {
    try {
      const findRes = await tauriFetch(
        `https://${host}/3/find/${encodeURIComponent(movie.imdb_id)}?api_key=${TMDB_API_KEY}&external_source=imdb_id`,
        { method: 'GET', headers: { 'Accept': 'application/json' } }
      );
      if (findRes.ok) {
        const findData = await findRes.json();
        const hit = isTv
          ? (findData.tv_results?.at(0) || findData.movie_results?.at(0))
          : (findData.movie_results?.at(0) || findData.tv_results?.at(0));
        if (hit?.id) return Number(hit.id);
      }
    } catch (_) {}
  }

  if (movie.title) {
    try {
      const kind = isTv ? 'tv' : 'movie';
      const url = new URL(`https://${host}/3/search/${kind}`);
      url.searchParams.set("api_key", TMDB_API_KEY);
      url.searchParams.set("query", movie.title);
      if (movie.year) {
        url.searchParams.set(isTv ? "first_air_date_year" : "primary_release_year", String(movie.year));
      }
      const searchRes = await tauriFetch(url.toString(), { method: 'GET', headers: { 'Accept': 'application/json' } });
      if (searchRes.ok) {
        const searchData = await searchRes.json();
        const hit = searchData.results?.at(0);
        if (hit?.id) return Number(hit.id);
      }
    } catch (_) {}
  }

  return null;
}

export async function fetchMovieDetails(movie) {
  const isTv = movie?.media_type === 'tv';
  const kind = isTv ? 'tv' : 'movie';
  const rawTmdbId = movie.tmdb_id || (!movie.folder_name && movie.status !== 'wanted' ? movie.id : 0);
  const id = rawTmdbId || await resolveTmdbId(movie);
  if (!id) return null;

  const host = ["api", "themoviedb", "org"].join(".");
  const res = await tauriFetch(
    `https://${host}/3/${kind}/${id}?api_key=${TMDB_API_KEY}&append_to_response=credits,release_dates,alternative_titles,content_ratings,keywords`,
    { method: 'GET', headers: { 'Accept': 'application/json' } }
  );
  if (!res.ok) return null;
  const d = await res.json();

  const crew = d.credits?.crew || [];
  const cast = d.credits?.cast || [];
  const directorPeople = isTv
    ? (d.created_by || []).map(c => ({ id: c.id, name: c.name, gender: c.gender || 0, job: 'Creator' }))
    : crew.filter(c => c.job === 'Director').map(c => ({ id: c.id, name: c.name, gender: c.gender || 0, job: 'Director' }));
  const writerPeople = crew.filter(c => ['Writer', 'Screenplay', 'Story'].includes(c.job)).map(c => ({ id: c.id, name: c.name, gender: c.gender || 0, job: c.job }));
  const dpPeople = crew.filter(c => c.job === 'Director of Photography').map(c => ({ id: c.id, name: c.name, gender: c.gender || 0, job: c.job }));
  const topJobs = new Set(['Director', 'Writer', 'Screenplay', 'Story', 'Director of Photography']);
  const fullCrew = crew.filter(c => !topJobs.has(c.job)).map(c => ({ id: c.id, name: c.name, gender: c.gender || 0, job: c.job || '', department: c.department || '' }));
  const directors = directorPeople.map(c => c.name);
  const writers = [...new Set(writerPeople.map(c => c.name))].join(', ');
  const cinematographer = dpPeople[0]?.name || '';
  const fullCast = cast.map(c => ({ id: c.id, name: c.name, gender: c.gender || 0, character: c.character || '' }));
  const shared = {
    release_date: isTv ? (d.first_air_date || '') : (d.release_date || ''),
    tagline: d.tagline || '',
    original_title: isTv ? (d.original_name && d.original_name !== d.name ? d.original_name : '') : (d.original_title && d.original_title !== d.title ? d.original_title : ''),
    altTitles: (() => {
      const mainT = isTv ? d.name : d.title;
      const origT = isTv ? d.original_name : d.original_title;
      const seen = new Set([mainT, origT].filter(Boolean).map(s => s.toLowerCase()));
      const out = [];
      for (const a of (d.alternative_titles?.titles || d.alternative_titles?.results || [])) {
        const t = String(a?.title || '').trim();
        if (!t || seen.has(t.toLowerCase())) continue;
        seen.add(t.toLowerCase());
        out.push({ title: t, country: a.iso_3166_1 || '', type: a.type || '' });
      }
      return out;
    })(),
    overview: d.overview || '',
    director: directors.join(', '),
    directorPeople,
    writers,
    writerPeople,
    cinematographer,
    dpPeople,
    fullCast,
    fullCrew,
    languages: d.original_language || '',
    genres: (d.genres || []).map(g => g.name).join(', '),
    tmdb_keywords: (d.keywords?.keywords || d.keywords?.results || []).map(k => k.name).filter(Boolean).join(', '),
    cast_list: cast.slice(0, 12).map(c => c.name).filter(Boolean).join(', '),
    imdb_id: d.imdb_id || '',
    studios: (isTv ? (d.networks || d.production_companies || []) : (d.production_companies || [])).map(c => c.name).slice(0, 3)
  };
  if (isTv) {
    const usRating = (d.content_ratings?.results || []).find(r => r.iso_3166_1 === 'US')?.rating || '';
    const epRuntime = Array.isArray(d.episode_run_time) && d.episode_run_time.length > 0 ? d.episode_run_time[0] : null;
    return { ...shared, runtime: epRuntime, certification: usRating, countries: (d.origin_country || []).map(c => { try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(c) || c; } catch { return c; } }).join(', ') };
  }
  const usRelease = (d.release_dates?.results || []).find(r => r.iso_3166_1 === 'US');
  const cert = (usRelease?.release_dates || []).find(rd => rd.certification)?.certification || '';
  return { ...shared, runtime: d.runtime || null, certification: cert, countries: (d.production_countries || []).map(c => c.name).join(', ') };
}


const KNOWN_COMMA_PLACES = new Set([
  'london, england', 'london, uk', 'london, united kingdom', 'paris, france', 'rome, italy', 'berlin, germany',
  'madrid, spain', 'tokyo, japan', 'hong kong, china', 'toronto, canada', 'montreal, canada', 'vancouver, canada',
  'sydney, australia', 'melbourne, australia', 'dublin, ireland', 'edinburgh, scotland', 'glasgow, scotland',
  'amsterdam, netherlands', 'brussels, belgium', 'vienna, austria', 'zurich, switzerland', 'stockholm, sweden',
  'oslo, norway', 'copenhagen, denmark', 'warsaw, poland', 'athens, greece', 'istanbul, turkey', 'cairo, egypt',
  'jerusalem, israel', 'tel aviv, israel', 'seoul, south korea', 'taipei, taiwan', 'bangkok, thailand',
  'buenos aires, argentina', 'santiago, chile', 'mexico city, mexico', 'havana, cuba', 'johannesburg, south africa',
  'washington, d.c.', 'washington, dc', 'new york, new york', 'new york, ny', 'los angeles, california', 'los angeles, ca',
  'san francisco, california', 'san francisco, ca', 'chicago, illinois', 'chicago, il', 'boston, massachusetts', 'boston, ma',
  'philadelphia, pennsylvania', 'philadelphia, pa', 'miami, florida', 'miami, fl', 'dallas, texas', 'houston, texas',
  'austin, texas', 'seattle, washington', 'portland, oregon', 'denver, colorado', 'phoenix, arizona',
  'las vegas, nevada', 'new orleans, louisiana', 'atlanta, georgia', 'detroit, michigan', 'baltimore, maryland'
]);

export function splitTagsList(raw) {
  const parts = String(raw || '').split(',').map(s => s.trim()).filter(Boolean);
  const out = [];
  for (const part of parts) {
    if (out.length > 0 && KNOWN_COMMA_PLACES.has(`${out[out.length - 1]}, ${part}`.toLowerCase())) {
      out[out.length - 1] = `${out[out.length - 1]}, ${part}`;
    } else {
      out.push(part);
    }
  }
  return out;
}

export function mergeKeywordsCsv(...sources) {
  const seen = new Set();
  const out = [];
  for (const src of sources) {
    const list = Array.isArray(src)
      ? src
      : splitTagsList(src);
    for (const raw of list) {
      const clean = String(raw || '').trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
    }
  }
  return out.join(', ');
}

export async function fetchImdbKeywords(imdbId) {
  const cleanId = String(imdbId || '').trim().toLowerCase();
  if (!/^tt\d{6,9}$/.test(cleanId)) return [];
  const found = [];
  const seen = new Set();
  const pushKw = (raw) => {
    const clean = String(raw || '').trim().toLowerCase();
    if (!clean || clean.length > 60 || seen.has(clean)) return;
    seen.add(clean);
    found.push(clean);
  };

  try {
    const apiBase = GUPPY_CONFIG.wikidataApiBase;
    const srUrl = new URL(apiBase);
    srUrl.searchParams.set('action', 'query');
    srUrl.searchParams.set('list', 'search');
    srUrl.searchParams.set('srsearch', `haswbstatement:P345=${cleanId}`);
    srUrl.searchParams.set('srlimit', '3');
    srUrl.searchParams.set('format', 'json');
    const srRes = await tauriFetch(srUrl.toString(), { method: 'GET', headers: { 'Accept': 'application/json' } });
    if (srRes.ok) {
      const srData = await srRes.json().catch(() => null);
      const qIds = (srData?.query?.search || []).map(s => s.title).filter(Boolean);
      if (qIds.length > 0) {
        const entUrl = new URL(apiBase);
        entUrl.searchParams.set('action', 'wbgetentities');
        entUrl.searchParams.set('ids', qIds.join('|'));
        entUrl.searchParams.set('props', 'claims');
        entUrl.searchParams.set('format', 'json');
        const entRes = await tauriFetch(entUrl.toString(), { method: 'GET', headers: { 'Accept': 'application/json' } });
        if (entRes.ok) {
          const entData = await entRes.json().catch(() => null);
          const propIds = new Set();
          for (const qId of qIds) {
            const claims = entData?.entities?.[qId]?.claims || {};
            for (const prop of ['P921', 'P840', 'P136', 'P135']) {
              for (const st of claims[prop] || []) {
                const targetId = st?.mainsnak?.datavalue?.value?.id;
                if (targetId) propIds.add(targetId);
              }
            }
          }
          const targetList = [...propIds].slice(0, 45);
          if (targetList.length > 0) {
            const lblUrl = new URL(apiBase);
            lblUrl.searchParams.set('action', 'wbgetentities');
            lblUrl.searchParams.set('ids', targetList.join('|'));
            lblUrl.searchParams.set('props', 'labels');
            lblUrl.searchParams.set('languages', 'en');
            lblUrl.searchParams.set('format', 'json');
            const lblRes = await tauriFetch(lblUrl.toString(), { method: 'GET', headers: { 'Accept': 'application/json' } });
            if (lblRes.ok) {
              const lblData = await lblRes.json().catch(() => null);
              for (const tid of targetList) {
                pushKw(lblData?.entities?.[tid]?.labels?.en?.value);
              }
            }
          }
        }
      }
    }
  } catch (_) {}

  return found;
}

export async function fetchMovieKeywords(movie) {
  const isTv = movie?.media_type === 'tv';
  const kind = isTv ? 'tv' : 'movie';
  const id = isTv ? (movie.tmdb_id || await resolveTmdbId(movie)) : await resolveTmdbId(movie);
  if (!id) return [];

  const host = ["api", "themoviedb", "org"].join(".");
  const [detailsRes, kwRes] = await Promise.all([
    tauriFetch(`https://${host}/3/${kind}/${id}?api_key=${TMDB_API_KEY}`, { method: 'GET', headers: { 'Accept': 'application/json' } }),
    tauriFetch(`https://${host}/3/${kind}/${id}/keywords?api_key=${TMDB_API_KEY}`, { method: 'GET', headers: { 'Accept': 'application/json' } })
  ]);

  const details = detailsRes.ok ? await detailsRes.json().catch(() => ({})) : {};
  const kwData = kwRes.ok ? await kwRes.json().catch(() => ({})) : {};

  const genres = (details.genres || []).map(g => g.name.toLowerCase());
  const rawKeywords = kwData.keywords || kwData.results || [];
  const keywords = rawKeywords.map(k => k.name.toLowerCase());

  return [...new Set([...genres, ...keywords])];
}

export async function getMovieFolderFiles(folderName, root = THE_MOVIES_ROOT) {
  try {
    let entries = await readDir(`${root}/${folderName}`).catch(() => null);
    if (!entries && root !== MEDIA_ROOT) {
      entries = await readDir(`${MEDIA_ROOT}/${folderName}`).catch(() => null);
    }
    return (entries || []).filter(e => e.isFile && !e.name.startsWith('.')).map(e => e.name).sort();
  } catch (_) {
    return [];
  }
}

export async function removeMovieFromLibrary(folderName, isOnDisk = false, targetId = null) {
  const db = await initDb();
  const rows = await db.select("SELECT * FROM wishlist_videos WHERE folder_name = ?", [folderName]);
  if (rows.length > 1) {
    const victim = (targetId != null ? rows.find(r => r.id === targetId) : null) || rows.at(-1);
    const kept = rows.find(r => r.id !== victim.id) || rows.at(0);
    const victimRoot = getMediaRoot(victim);
    const keptRoot = getMediaRoot(kept);
    const victimPath = `${victimRoot}/${folderName}`;
    let movedTrashPath = '';
    if (isOnDisk && folderName && victimRoot !== keptRoot && await exists(victimPath).catch(() => false)) {
      try { await mkdir(DELETED_ROOT, { recursive: true }); } catch (_) {}
      let destPath = `${DELETED_ROOT}/${folderName}`;
      try {
        const existingDeleted = await readDir(DELETED_ROOT);
        if (existingDeleted.some(e => e.name === folderName)) {
          destPath = `${DELETED_ROOT}/${folderName} (${Date.now()})`;
        }
      } catch (_) {}
      await rename(victimPath, destPath);
      movedTrashPath = destPath;
    }
    await db.execute("DELETE FROM wishlist_videos WHERE id = ?", [victim.id]);
    const cleanLabel = victim?.title
      ? (victim.media_type === 'tv' && victim.season_number ? `${victim.title} · Season ${victim.season_number}` : victim.title)
      : folderName;
    return await logActivity(
      movedTrashPath ? 'Removed' : 'Removed Duplicate Entry',
      cleanLabel,
      victim?.year ? String(victim.year) : '',
      { type: 'restore-entry', entry: victim, sourcePath: movedTrashPath ? victimPath : '', trashPath: movedTrashPath }
    );
  }
  const info = rows.at(0);
  const rootDir = getMediaRoot(rows.at(0) || {});
  const candidatePaths = [rootDir, THE_MOVIES_ROOT, TV_ROOT, MEDIA_ROOT, RECORDS_ROOT].map(r => `${r}/${folderName}`);
  let sourcePath = `${rootDir}/${folderName}`;
  let trashPath = '';
  for (const p of candidatePaths) {
    if (await exists(p).catch(() => false)) { sourcePath = p; break; }
  }

  if (isOnDisk && folderName && await exists(sourcePath).catch(() => false)) {
    try {
      await mkdir(DELETED_ROOT, { recursive: true });
    } catch (_) {}

    let destPath = `${DELETED_ROOT}/${folderName}`;
    try {
      const existingDeleted = await readDir(DELETED_ROOT);
      if (existingDeleted.some(e => e.name === folderName)) {
        destPath = `${DELETED_ROOT}/${folderName} (${Date.now()})`;
      }
    } catch (_) {}

    await rename(sourcePath, destPath);
    trashPath = destPath;
  }
  await db.execute("DELETE FROM wishlist_videos WHERE folder_name = ?", [folderName]);
  const cleanLabel = info?.title
    ? (info.media_type === 'tv' && info.season_number ? `${info.title} · Season ${info.season_number}` : info.title)
    : folderName;
  const yearNote = info?.year ? String(info.year) : '';
  return await logActivity(
    'Removed',
    cleanLabel,
    yearNote,
    info ? {
      type: 'restore-entry',
      entry: info,
      sourcePath: trashPath ? sourcePath : '',
      trashPath
    } : null
  );
}

export async function updateMovieWatchStatus(folderName, watchStatus) {
  const db = await initDb();
  const prevRows = await db.select(`SELECT title, year, watch_status FROM wishlist_videos WHERE folder_name = ?`, [folderName]);
  const prev = prevRows.at(0);
  const nextStatus = watchStatus || '';
  await db.execute(
    `UPDATE wishlist_videos SET watch_status = ? WHERE folder_name = ?`,
    [nextStatus, folderName]
  );
  await recordStatusChange(db, {
    folder_name: folderName,
    title: prev?.title || folderName,
    event_type: 'watch_status',
    old_value: prev?.watch_status || '',
    new_value: nextStatus
  });
  const label = prev ? `${prev.title}${prev.year ? ` (${prev.year})` : ''}` : folderName;
  return await logActivity(
    'Watch Status',
    label,
    `${formatWatchLabel(prev?.watch_status || '')} → ${formatWatchLabel(nextStatus)}`,
    prev ? {
      type: 'watch-status',
      folder_name: folderName,
      before: prev.watch_status || '',
      after: nextStatus
    } : null
  );
}

export async function searchUniversal(query) {
  const rawQ = (query || '').trim();
  if (!rawQ) return { queryName: '', people: [], movies: [], tvShows: [], records: [] };
  const host = 'api.themoviedb.org';
  const imgBase = ["https:/", "image.tmdb.org", "t", "p", "w300"].join("/");
  const fetchJson = async (a, b) => {
    const u = b || a;
    try { const r = await tauriFetch(u.toString(), { method: 'GET', headers: { Accept: 'application/json' } }); return await r.json(); }
    catch { return { results: [] }; }
  };
  let work = rawQ;
  const kws = [];
  work = work.replace(/\[([^\]]+)\]/g, (_, s) => { s.split(',').map(x => x.trim()).filter(Boolean).forEach(x => kws.push(x)); return ' '; });
  const hasAdult = kws.some(k => k.toLowerCase() === 'adult');
  const terms = kws.filter(k => k.toLowerCase() !== 'adult');
  const adultFlag = hasAdult ? 'true' : 'false';
  let y1 = null, y2 = null;
  work = work.replace(/\(\s*((?:19|20)\d{2})(?:\s*[-–]\s*((?:19|20)\d{2}))?\s*\)/g, (_, a, b) => { y1 = +a; y2 = b ? +b : +a; return ' '; });
  if (y1 === null) work = work.replace(/\b((?:19|20)\d{2})\s*[-–]\s*((?:19|20)\d{2})\b/g, (_, a, b) => { y1 = +a; y2 = +b; return ' '; });
  const q = work.replace(/\s+/g, ' ').trim();
  const kwIds = (await Promise.all(terms.map(async kw => {
    const u = new URL(`https://${host}/3/search/keyword`);
    u.searchParams.set('api_key', TMDB_API_KEY); u.searchParams.set('query', kw);
    const d = await fetchJson(u);
    return (d.results || []).find(r => r.name?.toLowerCase() === kw.toLowerCase())?.id || d.results?.at(0)?.id || null;
  }))).filter(Boolean);
  const hasStructuredConstraint = kws.length > 0 || (y1 !== null && y2 !== null);
  let pData = { results: [] }, mData = { results: [] }, tData = { results: [] };
  if (q) {
    const mk = (p) => { const u = new URL(`https://${host}/3/search/${p}`); u.searchParams.set('api_key', TMDB_API_KEY); u.searchParams.set('query', q); u.searchParams.set('include_adult', adultFlag); return u; };
    const mu = mk('movie'), tu = mk('tv');
    if (y1 !== null && y1 === y2) { mu.searchParams.set('primary_release_year', String(y1)); tu.searchParams.set('first_air_date_year', String(y1)); }
    if (hasStructuredConstraint) {
      [mData, tData] = await Promise.all([fetchJson(mu), fetchJson(tu)]);
    } else {
      [pData, mData, tData] = await Promise.all([fetchJson(mk('person')), fetchJson(mu), fetchJson(tu)]);
    }
    if (y1 !== null && y2 !== null) {
      const lo = Math.min(y1, y2), hi = Math.max(y1, y2);
      mData.results = (mData.results || []).filter(m => { const y = +(m.release_date || '').slice(0, 4); return y >= lo && y <= hi; });
      tData.results = (tData.results || []).filter(t => { const y = +(t.first_air_date || '').slice(0, 4); return y >= lo && y <= hi; });
    }
  } else if (y1 !== null || kwIds.length > 0 || hasAdult) {
    const mkD = (p, f) => {
      const u = new URL(`https://${host}/3/discover/${p}`);
      u.searchParams.set('api_key', TMDB_API_KEY); u.searchParams.set('include_adult', adultFlag); u.searchParams.set('sort_by', 'popularity.desc');
      if (y1 !== null && y2 !== null) { u.searchParams.set(`${f}.gte`, `${Math.min(y1, y2)}-01-01`); u.searchParams.set(`${f}.lte`, `${Math.max(y1, y2)}-12-31`); }
      if (kwIds.length) u.searchParams.set('with_keywords', kwIds.join(','));
      return u;
    };
    [mData, tData] = await Promise.all([fetchJson(mkD('movie', 'primary_release_date')), fetchJson(mkD('tv', 'first_air_date'))]);
  }
  if (q && kwIds.length > 0) {
    const hasKw = async (kind, id) => {
      const ku = new URL(`https://${host}/3/${kind}/${id}/keywords`);
      ku.searchParams.set('api_key', TMDB_API_KEY);
      const kd = await fetchJson(ku);
      const list = kd.keywords || kd.results || [];
      return kwIds.every(targetId => list.some(k => Number(k.id) === Number(targetId)));
    };
    const [mFlags, tFlags] = await Promise.all([
      Promise.all((mData.results || []).slice(0, 20).map(m => hasKw('movie', m.id))),
      Promise.all((tData.results || []).slice(0, 12).map(t => hasKw('tv', t.id)))
    ]);
    mData.results = (mData.results || []).slice(0, 20).filter((_, idx) => mFlags[idx]);
    tData.results = (tData.results || []).slice(0, 12).filter((_, idx) => tFlags[idx]);
  }
  if (!hasAdult) {
    pData.results = (pData.results || []).filter(p => !p.adult);
    mData.results = (mData.results || []).filter(m => !m.adult);
    tData.results = (tData.results || []).filter(t => !t.adult);
  } else {
    pData.results = (pData.results || []).filter(p => Boolean(p.adult));
    mData.results = (mData.results || []).filter(m => Boolean(m.adult));
    tData.results = (tData.results || []).filter(t => Boolean(t.adult));
  }
  console.log('[Guppy Search] 2. Initial 3 searches finished');

  const rawPeople = (pData.results || []).slice(0, 8);
  const people = await Promise.all(
    rawPeople.map(async (p) => {
      const pDetailUrl = new URL(`https://${host}/3/person/${p.id}`);
      pDetailUrl.searchParams.set("api_key", TMDB_API_KEY);
      const pd = await fetchJson(`person-${p.id}`, pDetailUrl);
      const birthYear = pd.birthday ? pd.birthday.slice(0, 4) : '';
      const deathYear = pd.deathday ? pd.deathday.slice(0, 4) : '';
      const profileUrl = p.profile_path
        ? `${imgBase}${p.profile_path}`
        : (pd.profile_path ? `${imgBase}${pd.profile_path}` : '');

      const yearSpan = birthYear
        ? (deathYear ? `${birthYear}–${deathYear}` : `${birthYear}–`)
        : '';

      return {
        id: p.id,
        name: p.name,
        yearSpan,
        poster_url: profileUrl,
        department: p.known_for_department || '',
        knownFor: (p.known_for || []).slice(0, 4).map(k => k.title || k.name).filter(Boolean).join(', ')
      };
    })
  );

  console.log('[Guppy Search] 3. People enriched:', people.length);

  const rawMovies = (mData.results || []).slice(0, 12).map(m => ({
    id: m.id,
    title: m.title,
    year: m.release_date ? Number(m.release_date.slice(0, 4)) : 0,
    poster_path: m.poster_path || '',
    poster_url: m.poster_path ? `${imgBase}${m.poster_path}` : '',
    overview: m.overview || '',
    director: '',
    cast_list: '',
    imdb_id: ''
  }));

  console.log('[Guppy Search] 4. Running enrichFilmBatch on', rawMovies.length, 'movies');
  const enriched = await enrichFilmBatch(rawMovies).catch((err) => {
    console.error('[Guppy Search] enrichFilmBatch FAILED:', err);
    return rawMovies;
  });
  console.log('[Guppy Search] 5. enrichFilmBatch finished');

  const movies = enriched.map((m, idx) => {
    const pPath = m.poster_path || rawMovies[idx]?.poster_path || '';
    const pUrl = m.poster_url || rawMovies[idx]?.poster_url || (pPath ? `${imgBase}${pPath}` : '');
    return { ...m, poster_path: pPath, poster_url: pUrl };
  });

  let rawTv = (tData.results || []).slice(0, 6);
  if (rawTv.length === 0 && rawPeople.length > 0) {
    const topPersonId = rawPeople.at(0).id;
    const pTvUrl = new URL(`https://${host}/3/person/${topPersonId}/tv_credits`);
    pTvUrl.searchParams.set("api_key", TMDB_API_KEY);
    const pTvData = await fetchJson(`person-tv-${topPersonId}`, pTvUrl);
    const seenTv = new Set();
    rawTv = [...(pTvData.cast || []), ...(pTvData.crew || [])]
      .filter(s => s.id && !seenTv.has(s.id) && seenTv.add(s.id))
      .sort((a, b) => (b.episode_count || 0) - (a.episode_count || 0))
      .slice(0, 6);
  }

  const tvShows = await Promise.all(
    rawTv.map(async (show) => {
      let seasons = Array.of(1);
      const startYear = show.first_air_date ? show.first_air_date.slice(0, 4) : '';
      const dUrl = new URL(`https://${host}/3/tv/${show.id}`);
      dUrl.searchParams.set("api_key", TMDB_API_KEY);
      dUrl.searchParams.set("append_to_response", "credits,external_ids");
      const dData = await fetchJson(`tv-${show.id}`, dUrl);

      const valid = (dData.seasons || [])
        .filter(s => Number(s.season_number) > 0)
        .map(s => Number(s.season_number));
      if (valid.length > 0) seasons = valid;
      const endYear = dData.last_air_date ? dData.last_air_date.slice(0, 4) : '';
      const inProduction = Boolean(dData.in_production);

      const yearSpan = startYear
        ? (inProduction ? `${startYear}–` : (endYear && endYear !== startYear ? `${startYear}–${endYear}` : startYear))
        : '';

      const tvCast = (dData.credits?.cast || []).slice(0, 4).map(c => c.name).join(', ');
      const tvImdb = dData.external_ids?.imdb_id || '';
      return {
        id: show.id,
        media_type: 'tv',
        title: show.name,
        year: Number(startYear) || 0,
        yearSpan,
        poster_path: show.poster_path || '',
        poster_url: show.poster_path ? `${imgBase}${show.poster_path}` : '',
        overview: show.overview || '',
        cast_list: tvCast,
        imdb_id: tvImdb,
        seasons
      };
    })
  );

  console.log('[Guppy Search] 6. Returning results:', { people: people.length, movies: movies.length, tvShows: tvShows.length });
  return { queryName: q, people, movies, tvShows, records: [] };
}

export async function searchTmdbTv(title, year = '', { includeSeasonDetails = true } = {}) {
  const rawInput = (title || '').trim();
  if (!rawInput) return [];

  let parsedSeason = null;
  const seasonMatch = rawInput.match(/(?:^|\s|[-–:])(?:season|s)\s*0*(\d{1,2})\b/i);
  if (seasonMatch) {
    parsedSeason = Number(seasonMatch[1]);
  }
  const cleanTitle = rawInput
    .replace(/(?:^|\s|[-–:])(?:season|s)\s*0*\d{1,2}\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleanTitle) return [];

  const host = ["api", "themoviedb", "org"].join(".");
  const imgBase = ["https:/", "image.tmdb.org", "t", "p", "w300"].join("/");

  const url = new URL(`https://${host}/3/search/tv`);
  url.searchParams.set("api_key", TMDB_API_KEY);
  url.searchParams.set("query", cleanTitle);
  url.searchParams.set("include_adult", "true");

  const res = await tauriFetch(url.toString(), { method: 'GET', headers: { 'Accept': 'application/json' } });
  if (!res.ok) throw new Error(`TMDb TV search failed (${res.status}).`);
  const data = await res.json();
  const target = cleanTitle.toLowerCase();

  const sorted = (data.results || []).sort((a, b) => {
    const aExact = (a.name || '').toLowerCase() === target ? 0 : 1;
    const bExact = (b.name || '').toLowerCase() === target ? 0 : 1;
    if (aExact !== bExact) return aExact - bExact;
    const aStarts = (a.name || '').toLowerCase().startsWith(target) ? 0 : 1;
    const bStarts = (b.name || '').toLowerCase().startsWith(target) ? 0 : 1;
    if (aStarts !== bStarts) return aStarts - bStarts;
    const aYear = year && a.first_air_date?.startsWith(String(year)) ? 0 : 1;
    const bYear = year && b.first_air_date?.startsWith(String(year)) ? 0 : 1;
    if (aYear !== bYear) return aYear - bYear;
    return (b.popularity || 0) - (a.popularity || 0);
  });

  const topShows = sorted.slice(0, 6);
  return await Promise.all(
    topShows.map(async (show) => {
      let seasons = Array.of(1);
      if (includeSeasonDetails) {
        try {
          const dUrl = new URL(`https://${host}/3/tv/${show.id}`);
          dUrl.searchParams.set("api_key", TMDB_API_KEY);
          const dRes = await tauriFetch(dUrl.toString(), { method: 'GET', headers: { 'Accept': 'application/json' } });
          const dData = await dRes.json();
          const valid = (dData.seasons || [])
            .filter(s => Number(s.season_number) > 0)
            .map(s => Number(s.season_number));
          if (valid.length > 0) seasons = valid;
        } catch (_) {}
      }

      return {
        id: show.id,
        media_type: 'tv',
        title: show.name,
        season_number: parsedSeason,
        seasons,
        release_date: show.first_air_date || '',
        poster_path: show.poster_path || '',
        poster_url: show.poster_path ? `${imgBase}${show.poster_path}` : '',
        overview: show.overview || '',
        director: '',
        cast_list: '',
        imdb_id: ''
      };
    })
  );
}


export async function fetchTvSeasonDetails(tvId, seasonNumber) {
  const host = ["api", "themoviedb", "org"].join(".");
  const imgBase = ["https:/", "image.tmdb.org", "t", "p", "w300"].join("/");

  const seasonUrl = new URL(`https://${host}/3/tv/${tvId}/season/${seasonNumber}`);
  seasonUrl.searchParams.set("api_key", TMDB_API_KEY);
  seasonUrl.searchParams.set("append_to_response", "credits,external_ids");

  const showUrl = new URL(`https://${host}/3/tv/${tvId}`);
  showUrl.searchParams.set("api_key", TMDB_API_KEY);

  const [sRes, showRes] = await Promise.all([
    tauriFetch(seasonUrl.toString(), { method: 'GET', headers: { 'Accept': 'application/json' } }),
    tauriFetch(showUrl.toString(), { method: 'GET', headers: { 'Accept': 'application/json' } })
  ]);

  const [data, showData] = await Promise.all([sRes.json(), showRes.json()]);

  const posterPath = data.poster_path || showData.poster_path || '';
  const castList = (data.credits?.cast || showData.credits?.cast || []).slice(0, 8).map(c => c.name).join(', ');
  const episodes = (data.episodes || []).map(ep => ({
    episode_number: ep.episode_number,
    name: ep.name || `Episode ${ep.episode_number}`,
    air_date: ep.air_date || '',
    runtime: ep.runtime || null,
    overview: ep.overview || '',
    guest_stars: (ep.guest_stars || []).filter(g => g?.name).map(g => ({
      id: g.id || null,
      name: g.name,
      gender: g.gender || 0,
      character: g.character || ''
    }))
  }));

  return {
    season_number: Number(seasonNumber),
    air_date: data.air_date || showData.first_air_date || '',
    poster_url: posterPath ? `${imgBase}${posterPath}` : '',
    overview: data.overview || showData.overview || '',
    cast_list: castList,
    imdb_id: data.external_ids?.imdb_id || '',
    imdb_id_source: data.external_ids?.imdb_id ? 'tmdb' : '',
    episodes
  };
}

function parseFallbackShowFolder(folderName) {
  const cleanFolder = String(folderName || '').replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleanFolder) return null;
  const generic = new Set(['downloads', 'desktop', 'documents', 'movies', 'videos', 'tv', 'tv shows', 'incoming', 'media', 'temp', 'tmp']);
  if (generic.has(cleanFolder.toLowerCase())) return null;

  let seasonNum = 1;
  let working = cleanFolder;
  const seasonMatch = working.match(/(?:[-–:]\s*)?(?:season|series|s)\s*0*(\d{1,2})\b/i);
  if (seasonMatch) {
    seasonNum = Number(seasonMatch.at(1)) || 1;
    working = working.replace(seasonMatch, ' ').replace(/[-–:\s]+$/, '').trim();
  }
  const yearMatch = working.match(/\(?((?:19|20)\d{2})(?:\s*series)?\)?$/i);
  const year = yearMatch ? yearMatch.at(1) : '';
  const title = yearMatch
    ? working.replace(/\(?((?:19|20)\d{2})(?:\s*series)?\)?$/i, '').replace(/[-–:\s]+$/, '').trim()
    : working;
  if (!title) return null;
  return { title, year, season_number: seasonNum };
}

export function parseLooseTvFilename(fileName, fallbackFolderName = '') {
  const noExt = fileName.replace(/\.[^.]+$/, '');
  const clean = noExt.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim();
  const fallback = parseFallbackShowFolder(fallbackFolderName);

  const m = clean.match(/^(.*?)\b(?:s(\d{1,2})\s*e(\d{1,3})|(\d{1,2})x(\d{1,3})|season\s*0*(\d{1,2})\s*(?:episode|ep|e)\s*0*(\d{1,3})|(?:episode|ep)\.?\s*0*(\d{1,3}))\b/i);
  if (m) {
    const rawTitle = (m.at(1) || '').replace(/[-–:\s]+$/, '').trim();
    const seasonNum = Number(m.at(2) || m.at(4) || m.at(6)) || fallback?.season_number || 1;
    const epNum = Number(m.at(3) || m.at(5) || m.at(7) || m.at(8)) || 1;
    const resolvedRaw = rawTitle || (fallback ? `${fallback.title}${fallback.year ? ` (${fallback.year})` : ''}` : '');
    if (!resolvedRaw) return null;

    const yearMatch = resolvedRaw.match(/\(?((?:19|20)\d{2})(?:\s*series)?\)?$/i);
    const year = yearMatch ? yearMatch.at(1) : (fallback?.year || '');
    const title = yearMatch
      ? resolvedRaw.replace(/\(?((?:19|20)\d{2})(?:\s*series)?\)?$/i, '').replace(/[-–:\s]+$/, '').trim()
      : resolvedRaw;

    return {
      title,
      year,
      season_number: seasonNum,
      episode_number: epNum,
      normKey: `${title.toLowerCase().replace(/[^a-z0-9]+/g, '')}::s${seasonNum}`
    };
  }

  if (fallback) {
    const leadMatch = clean.match(/^0*(\d{1,2})(?:\s*[-–.)]\s*|\s+)(.+)$/);
    if (leadMatch) {
      const epNum = Number(leadMatch.at(1));
      const rest = (leadMatch.at(2) || '').trim();
      if (epNum >= 1 && epNum <= 99 && rest && !/^(?:19|20)\d{2}\b/.test(clean)) {
        return {
          title: fallback.title,
          year: fallback.year,
          season_number: fallback.season_number,
          episode_number: epNum,
          normKey: `${fallback.title.toLowerCase().replace(/[^a-z0-9]+/g, '')}::s${fallback.season_number}`
        };
      }
    }
  }

  return null;
}

export async function saveTvSeasonToLibrary(item, entry) {
  const db = await initDb();
  const seasonNum = Number(entry.season_number) || 1;
  const sPad = String(seasonNum).padStart(2, '0');
  const safeShow = entry.title.replace(/[/\\:]/g, ' -').trim();
  const seasonYear = entry.year || (entry.air_date ? entry.air_date.slice(0, 4) : '');
  const cleanFolderName = `${seasonYear ? seasonYear + ' - ' : ''}${safeShow} - s${sPad}`;
  const destFolder = `${getMediaRoot({ ...entry, media_type: 'tv' })}/${cleanFolderName}`;

  await mkdir(destFolder, { recursive: true });

  const videoExts = new Set(['mp4', 'mkv', 'avi', 'mov', 'm4v', 'wmv', 'ts', 'webm', 'mpg', 'mpeg']);
  const incomingEpisodes = Array.isArray(entry.episodes) ? entry.episodes.map(e => ({ ...e })) : [];
  const epMap = new Map(incomingEpisodes.map(e => [Number(e.episode_number), e]));
  const movedEpNums = new Set();

  // Move files from grouped loose files (item.files), single file, or season directory into destFolder
  if (Array.isArray(item.files) && item.files.length > 0) {
    for (const f of item.files) {
      const targetPath = `${destFolder}/${f.name}`;
      if (f.sourcePath && f.sourcePath !== targetPath && !(await exists(targetPath))) {
        await rename(f.sourcePath, targetPath);
      }
    }
  } else if (item.sourcePath && item.sourcePath !== destFolder) {
    if (item.isDirectory) {
      const srcEntries = await readDir(item.sourcePath).catch(() => []);
      for (const f of srcEntries) {
        const targetPath = `${destFolder}/${f.name}`;
        if (f.isFile && !f.name.startsWith('.') && !(await exists(targetPath))) {
          await rename(`${item.sourcePath}/${f.name}`, targetPath);
        }
      }
      const leftover = await readDir(item.sourcePath).catch(() => []);
      if (leftover.filter(e => !e.name.startsWith('.')).length === 0) {
        await remove(item.sourcePath, { recursive: true }).catch(() => {});
      }
    } else {
      const targetPath = `${destFolder}/${item.name}`;
      if (!(await exists(targetPath))) {
        await rename(item.sourcePath, targetPath);
      }
    }
  }

  // Rename episode video files inside destFolder to: Show Name - s03e02 - Episode Title.ext
  const renamedFilesByEp = new Map();
  const dirEntries = await readDir(destFolder).catch(() => []);
  for (const file of dirEntries) {
    if (!file.isFile || file.name.startsWith('.')) continue;
    const dotIdx = file.name.lastIndexOf('.');
    if (dotIdx === -1) continue;
    const ext = file.name.slice(dotIdx + 1).toLowerCase();
    if (!videoExts.has(ext)) continue;

    const match = file.name.match(/s\d{1,2}[\s._-]*e(\d{1,3})/i)
      || file.name.match(/\b\d{1,2}x(\d{1,3})\b/i)
      || file.name.match(/\b(?:episode|ep|e)\.?\s*0*(\d{1,3})\b/i)
      || file.name.match(/^0*(\d{1,2})(?:[\s._-]+|$)/);
    if (!match) continue;

    const epNum = Number(match.at(1));
    if (!Number.isInteger(epNum) || epNum <= 0) continue;

    const epMeta = epMap.get(epNum);
    const ePad = String(epNum).padStart(2, '0');
    const safeEpTitle = (epMeta?.name || `Episode ${epNum}`).replace(/[/\\:*?"<>|]/g, ' -').trim();
    const newFileName = `${safeShow} - s${sPad}e${ePad} - ${safeEpTitle}.${ext}`;

    if (file.name !== newFileName) {
      const targetPath = `${destFolder}/${newFileName}`;
      if (await exists(targetPath)) {
        // Never overwrite an existing episode file on disk
        continue;
      }
      await rename(`${destFolder}/${file.name}`, targetPath);
    }
    if (epMeta) epMeta.file_name = newFileName;
    renamedFilesByEp.set(epNum, newFileName);
    movedEpNums.add(epNum);
  }

  // Merge with any existing DB row (e.g. partial season or wanted season) so existing progress isn't lost
  const existingRows = await db.select(`SELECT * FROM wishlist_videos WHERE folder_name = ?`, [cleanFolderName]);
  const existing = existingRows.at(0);
  const prevEpisodes = (() => {
    try {
      return existing?.episodes_json ? JSON.parse(existing.episodes_json) : [];
    } catch (_) {
      return [];
    }
  })();
  const prevByNum = new Map(prevEpisodes.map(ep => [Number(ep.episode_number), ep]));

  const bulkWatch = (entry.watch_status === 'liked' || entry.watch_status === 'disliked')
    ? entry.watch_status
    : '';

  const allEpNums = [...new Set([
    ...incomingEpisodes.map(e => Number(e.episode_number)),
    ...prevEpisodes.map(e => Number(e.episode_number)),
    ...movedEpNums
  ])].sort((a, b) => a - b);

  const mergedEpisodes = allEpNums.map(epNum => {
    const fresh = epMap.get(epNum) || {};
    const old = prevByNum.get(epNum) || {};
    const alreadyOwned = Boolean(old.file_name);
    const finalFile = renamedFilesByEp.get(epNum) || fresh.file_name || old.file_name || '';

    const epWatch = alreadyOwned
      ? (old.watch_status || '')
      : (fresh.watch_status || (movedEpNums.has(epNum) ? (bulkWatch || old.watch_status || '') : (old.watch_status || '')));

    return {
      episode_number: epNum,
      name: fresh.name || old.name || `Episode ${epNum}`,
      air_date: fresh.air_date || old.air_date || '',
      overview: fresh.overview || old.overview || '',
      file_name: finalFile,
      watch_status: epWatch,
      tags: old.tags || '',
      clips: old.clips || ''
    };
  });

  const rolledWatch = computeSeasonWatchStatus(mergedEpisodes);
  const mergedTags = [...new Set([
    ...(existing?.tags || '').split(',').map(s => s.trim()).filter(Boolean),
    ...(entry.tags || '').split(',').map(s => s.trim()).filter(Boolean)
  ])].join(', ');

  const totalEps = mergedEpisodes.length;
  const ownedEps = mergedEpisodes.filter(ep => Boolean(ep.file_name)).length;
  const seasonStatus = (totalEps > 0 && ownedEps >= totalEps) ? 'owned' : 'wanted';
  const imdbId = entry.imdb_id || existing?.imdb_id || '';
  const imdbIdSource = entry.imdb_id_source || existing?.imdb_id_source || (imdbId ? 'provided' : '');

  await db.execute(
    `INSERT OR REPLACE INTO wishlist_videos (
      folder_name, title, year, quality, imdb_id, imdb_id_source, poster_url, director, cast_list, overview, tags,
      watch_status, status, media_type, season_number, episodes_json, tmdb_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'tv', ?, ?, ?)`,
    [
      cleanFolderName,
      entry.title.trim(),
      Number(seasonYear) || 0,
      entry.quality?.trim() || existing?.quality || '',
      imdbId,
      imdbIdSource,
      entry.poster_url || existing?.poster_url || '',
      entry.director || existing?.director || '',
      entry.cast_list || existing?.cast_list || '',
      entry.overview || existing?.overview || '',
      mergedTags,
      rolledWatch,
      seasonStatus,
      seasonNum,
      JSON.stringify(mergedEpisodes),
      Number(entry.tmdb_id) || existing?.tmdb_id || 0
    ]
  );
  const epCount = mergedEpisodes.filter(e => e.file_name).length;
  await logActivity('Imported TV Season', entry.title + ' · Season ' + seasonNum, epCount + ' episode files');
  await writeJellyfinTvSidecars(destFolder, {
    ...entry,
    season_number: seasonNum,
    year: seasonYear
  }, mergedEpisodes);
}

export async function fetchEnrichedTvShow(tvId) {
  const host = ["api", "themoviedb", "org"].join(".");
  const path = ["3", "tv", tvId].join("/");
  const url = new URL(`https://${host}/${path}`);
  url.searchParams.set("api_key", TMDB_API_KEY);
  url.searchParams.set("append_to_response", "aggregate_credits,credits,external_ids");

  const res = await tauriFetch(url.toString(), { method: 'GET', headers: { 'Accept': 'application/json' } });
  if (!res.ok) throw new Error(`TMDb TV metadata lookup failed (${res.status}).`);
  const d = await res.json();
  const aggCast = d.aggregate_credits?.cast || d.credits?.cast || [];
  const posterBase = ["https:/", "image.tmdb.org", "t", "p", "w300"].join("/");
  return {
    imdb_id: d.external_ids?.imdb_id || '',
    imdb_id_source: d.external_ids?.imdb_id ? 'tmdb' : '',
    cast_list: aggCast.slice(0, 6).map(c => c.name).join(', '),
    director: Array.isArray(d.created_by) ? d.created_by.map(c => c.name).join(', ') : '',
    overview: d.overview || '',
    poster_url: d.poster_path ? posterBase + d.poster_path : ''
  };
}

export async function saveWantedTvSeason(show, seasonNumber = 1, opts = {}) {
  const db = await initDb();
  const seasonNum = Number(seasonNumber) || 1;
  let tvId = Number(show.tmdb_id || show.show_id || show.id) || 0;

  if (!tvId && show.title) {
    try {
      const tvHits = await searchTmdbTv(show.title, show.year ? String(show.year) : '');
      if (tvHits.length > 0) tvId = Number(tvHits.at(0).id) || 0;
    } catch (_) {}
  }

  const sPad = String(seasonNum).padStart(2, '0');
  const seasonData = tvId ? await fetchTvSeasonDetails(tvId, seasonNum).catch(() => ({})) : {};
  const tvMeta = tvId ? await fetchEnrichedTvShow(tvId).catch(() => ({})) : {};

  const safeShow = show.title.replace(/[/\\:]/g, ' -').trim();
  const seasonYear = seasonData.air_date
    ? Number(seasonData.air_date.slice(0, 4))
    : (Number(show.year) || 0);
  const cleanFolderName = `${seasonYear ? seasonYear + ' - ' : ''}${safeShow} - s${sPad}`;
  const previousRows = await db.select(
    `SELECT * FROM wishlist_videos WHERE folder_name = ?`,
    [cleanFolderName]
  );
  const previousEntry = previousRows.at(0) || null;

  const initWatch = opts.watch_status ?? show.watch_status ?? '';
  const initTags = opts.tags ?? show.tags ?? '';
  const imdbId = seasonData.imdb_id || show.imdb_id || tvMeta.imdb_id || '';
  const imdbIdSource = seasonData.imdb_id
    ? 'tmdb'
    : (show.imdb_id_source || tvMeta.imdb_id_source || (imdbId ? 'provided' : ''));
  const episodes = (seasonData.episodes || []).map(ep => ({
    ...ep,
    file_name: '',
    watch_status: initWatch,
    tags: '',
    clips: ''
  }));

  await db.execute(
    `INSERT OR REPLACE INTO wishlist_videos (
      folder_name, title, year, quality, imdb_id, imdb_id_source, poster_url, director, cast_list, overview, tags,
      watch_status, status, media_type, season_number, episodes_json, tmdb_id
    ) VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, 'wanted', 'tv', ?, ?, ?)`,
    [
      cleanFolderName,
      show.title.trim(),
      seasonYear,
      imdbId,
      imdbIdSource,
      seasonData.poster_url || show.poster_url || tvMeta.poster_url || '',
      show.director || tvMeta.director || '',
      seasonData.cast_list || show.cast_list || tvMeta.cast_list || '',
      seasonData.overview || show.overview || tvMeta.overview || '',
      initTags,
      initWatch,
      seasonNum,
      JSON.stringify(episodes),
      tvId
    ]
  );
  const savedRows = await db.select(
    `SELECT * FROM wishlist_videos WHERE folder_name = ?`,
    [cleanFolderName]
  );
  const saved = savedRows.at(0);
  const undoPayload = saved
    ? previousEntry
      ? { type: 'replace-entry', entry_id: saved.id, entry: previousEntry, expectedEntry: saved }
      : {
        type: 'delete-created-entry',
        entry_id: saved.id,
        folder_name: saved.folder_name,
        expectedEntry: saved
      }
    : null;
  return await logActivity(
    'Added Wanted TV',
    show.title.trim() + ' · Season ' + seasonNum,
    seasonYear ? String(seasonYear) : '',
    undoPayload
  );
}

export async function backfillMissingTvMetadata() {
  const db = await initDb();
  const missingRows = await db.select(
    `SELECT id, tmdb_id, title, year, imdb_id, imdb_id_source, cast_list, director, tags FROM wishlist_videos
     WHERE media_type = 'tv' AND (imdb_id IS NULL OR imdb_id = '' OR cast_list IS NULL OR cast_list = '')`
  );
  if (missingRows.length === 0) return false;

  const cache = new Map();
  let updatedAny = false;
  const lookupErrors = [];

  for (const row of missingRows) {
    let tvId = Number(row.tmdb_id) || 0;
    if (!tvId && row.title) {
      try {
        const hits = await searchTmdbTv(row.title, row.year ? String(row.year) : '');
        if (hits.length > 0) tvId = Number(hits.at(0).id) || 0;
      } catch (err) {
        lookupErrors.push(`${row.title}: ${String(err?.message || err)}`);
        continue;
      }
    }
    if (!tvId) continue;

    let meta = cache.get(tvId);
    if (!meta) {
      try {
        meta = await fetchEnrichedTvShow(tvId);
      } catch (err) {
        lookupErrors.push(`${row.title}: ${String(err?.message || err)}`);
      }
      if (meta) cache.set(tvId, meta);
    }
    if (!meta) continue;

    const nextImdb = row.imdb_id || meta.imdb_id || '';
    const nextImdbSource = row.imdb_id_source || meta.imdb_id_source || (nextImdb ? 'tmdb' : '');
    const nextCast = row.cast_list || meta.cast_list || '';
    const nextDir = row.director || meta.director || '';
    if (nextImdb !== (row.imdb_id || '') || nextImdbSource !== (row.imdb_id_source || '') || nextCast !== (row.cast_list || '') || tvId !== Number(row.tmdb_id || 0)) {
      await db.execute(
        `UPDATE wishlist_videos SET tmdb_id = ?, imdb_id = ?, imdb_id_source = ?, cast_list = ?, director = ? WHERE id = ?`,
        [tvId, nextImdb, nextImdbSource, nextCast, nextDir, row.id]
      );
      updatedAny = true;
    }
  }
  if (lookupErrors.length > 0) {
    throw new Error(`${lookupErrors.length} TV metadata lookup(s) failed. ${lookupErrors.slice(0, 3).join(' | ')}`);
  }
  return updatedAny;
}

export async function backfillMissingMovieMetadata() {
  const db = await initDb();
  const missingRows = await db.select(
    `SELECT id, tmdb_id, title, year, imdb_id, imdb_id_source, cast_list, director, overview, poster_url, runtime, countries, genres, tags FROM wishlist_videos
     WHERE (media_type IS NULL OR media_type = 'movie')
       AND (imdb_id IS NULL OR imdb_id = '' OR cast_list IS NULL OR cast_list = '' OR genres IS NULL OR genres = '')`
  );
  if (missingRows.length === 0) return false;

  let updatedAny = false;
  const lookupErrors = [];
  for (const row of missingRows) {
    let tmdbId = Number(row.tmdb_id) || 0;
    if (!tmdbId && row.title) {
      try {
        const hits = await searchTmdb(row.title, row.year ? String(row.year) : '', row.director || '');
        if (hits.length > 0) tmdbId = Number(hits.at(0).id) || 0;
      } catch (err) {
        lookupErrors.push(`${row.title}: ${String(err?.message || err)}`);
        continue;
      }
    }
    if (!tmdbId) continue;

    let meta;
    try {
      meta = await fetchEnrichedMovie({
        id: tmdbId,
        title: row.title,
        release_date: row.year ? `${row.year}-01-01` : '',
        poster_path: ''
      });
    } catch (err) {
      lookupErrors.push(`${row.title}: ${String(err?.message || err)}`);
      continue;
    }
    if (['failed', 'incomplete'].includes(meta.imdb_lookup_status)) {
      lookupErrors.push(`${row.title}: ${meta.imdb_lookup_error || 'IMDb lookup service unavailable.'}`);
    }

    const nextImdb = row.imdb_id || meta.imdb_id || '';
    const nextImdbSource = row.imdb_id_source || meta.imdb_id_source || (nextImdb ? 'tmdb' : '');
    const nextCast = row.cast_list || meta.cast_list || '';
    const nextDir = row.director || meta.director || '';
    const nextOver = row.overview || meta.overview || '';
    const nextPoster = row.poster_url || meta.poster_url || '';
    const nextRuntime = row.runtime || meta.runtime || '';
    const nextCountries = row.countries || meta.countries || '';
    const nextGenres = row.genres || meta.genres || '';

    if (
      nextImdb !== (row.imdb_id || '') ||
      nextImdbSource !== (row.imdb_id_source || '') ||
      nextCast !== (row.cast_list || '') ||
      nextGenres !== (row.genres || '') ||
      nextRuntime !== (row.runtime || '') ||
      nextCountries !== (row.countries || '') ||
      tmdbId !== Number(row.tmdb_id || 0)
    ) {
      await db.execute(
        `UPDATE wishlist_videos SET tmdb_id = ?, imdb_id = ?, imdb_id_source = ?, cast_list = ?, director = ?, overview = ?, poster_url = ?, runtime = ?, countries = ?, genres = ? WHERE id = ?`,
        [tmdbId, nextImdb, nextImdbSource, nextCast, nextDir, nextOver, nextPoster, nextRuntime, nextCountries, nextGenres, row.id]
      );
      updatedAny = true;
    }
  }
  const nonRateLimitErrors = lookupErrors.filter(msg => !/\(429\)/.test(msg));
  if (nonRateLimitErrors.length > 0) {
    throw new Error(`${nonRateLimitErrors.length} movie metadata lookup(s) failed. ${nonRateLimitErrors.slice(0, 3).join(' | ')}`);
  }
  return updatedAny;
}

export async function writeJellyfinTvSidecars(folderPath, entry, episodes = []) {
  const esc = (s) => String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  const seasonNum = Number(entry.season_number) || 1;
  const seasonTags = (entry.tags || '').split(',').map(s => s.trim()).filter(Boolean);
  const seasonClips = (entry.clips || '').split(',').map(s => s.trim()).filter(Boolean);

  const seasonXml = [
    `<?xml version="1.0" encoding="utf-8" standalone="yes"?>`,
    `<season>`,
    `  <title>Season ${seasonNum}</title>`,
    `  <seasonnumber>${seasonNum}</seasonnumber>`,
    entry.year ? `  <year>${esc(entry.year)}</year>` : '',
    entry.overview ? `  <plot>${esc(entry.overview)}</plot>` : '',
    ...seasonTags.map(t => `  <tag>${esc(t)}</tag>`),
    ...seasonClips.map(c => `  <tag>clip: ${esc(c)}</tag>`),
    `</season>`
  ].filter(Boolean).join('\n');

  await writeTextFile(`${folderPath}/season.nfo`, seasonXml);

  if (entry.poster_url) {
    try {
      const imgRes = await tauriFetch(entry.poster_url, { method: 'GET' });
      const buf = await imgRes.arrayBuffer();
      await writeFile(`${folderPath}/poster.jpg`, new Uint8Array(buf));
    } catch (_) {}
  }

  for (const ep of episodes) {
    if (!ep.file_name) continue;
    const baseName = ep.file_name.replace(/\.[^/.]+$/, '');
    const epTags = (ep.tags || '').split(',').map(s => s.trim()).filter(Boolean);
    const epClips = (ep.clips || '').split(',').map(s => s.trim()).filter(Boolean);
    const watched = ep.watch_status === 'liked' || ep.watch_status === 'disliked' ? 'true' : 'false';

    const epXml = [
      `<?xml version="1.0" encoding="utf-8" standalone="yes"?>`,
      `<episodedetails>`,
      `  <title>${esc(ep.name)}</title>`,
      `  <season>${seasonNum}</season>`,
      `  <episode>${Number(ep.episode_number)}</episode>`,
      ep.air_date ? `  <aired>${esc(ep.air_date)}</aired>` : '',
      ep.overview ? `  <plot>${esc(ep.overview)}</plot>` : '',
      `  <watched>${watched}</watched>`,
      ...epTags.map(t => `  <tag>${esc(t)}</tag>`),
      ...epClips.map(c => `  <tag>clip: ${esc(c)}</tag>`),
      `</episodedetails>`
    ].filter(Boolean).join('\n');

    await writeTextFile(`${folderPath}/${baseName}.nfo`, epXml);
  }
}

export async function updateSeasonEpisodes(folderName, episodes) {
  const db = await initDb();
  const prevRows = await db.select(`SELECT * FROM wishlist_videos WHERE folder_name = ?`, [folderName]);
  const prevEntry = prevRows.at(0);
  let prevEps = [];
  try {
    prevEps = prevEntry?.episodes_json ? JSON.parse(prevEntry.episodes_json) : [];
  } catch (_) {}

  const rolledWatch = computeSeasonWatchStatus(episodes);
  await db.execute(
    `UPDATE wishlist_videos SET episodes_json = ?, watch_status = ? WHERE folder_name = ?`,
    [JSON.stringify(episodes), rolledWatch, folderName]
  );

  const changedDetails = [];
  for (const ep of episodes) {
    const oldEp = prevEps.find(p => Number(p.episode_number) === Number(ep.episode_number));
    const oldWs = oldEp?.watch_status || '';
    const newWs = ep.watch_status || '';
    if (oldWs !== newWs) {
      changedDetails.push(`Ep ${ep.episode_number}: ${formatWatchLabel(oldWs)} → ${formatWatchLabel(newWs)}`);
    }
  }
  if (changedDetails.length > 0) {
    const showLabel = prevEntry
      ? `${prevEntry.title}${prevEntry.season_number ? ` S${String(prevEntry.season_number).padStart(2, '0')}` : ''}`
      : folderName;
    await logActivity('Episode Status', showLabel, changedDetails.join(', '));
  }

  try {
    const entry = prevEntry ? { ...prevEntry, episodes_json: JSON.stringify(episodes), watch_status: rolledWatch } : null;
    if (entry && entry.status !== 'wanted') {
      const destFolder = `${getMediaRoot(entry)}/${folderName}`;
      if (await exists(destFolder)) {
        await writeJellyfinTvSidecars(destFolder, entry, episodes);
      }
    }
  } catch (err) {
    console.warn('TV sidecar sync warning:', err);
  }
}

export function computeSeasonWatchStatus(episodes = []) {
  if (!Array.isArray(episodes) || episodes.length === 0) return '';
  const statuses = episodes.map(ep => ep.watch_status || '');
  if (statuses.every(s => s === '')) return '';
  if (statuses.every(s => s === 'disliked')) return 'disliked';
  if (statuses.every(s => s === 'liked' || s === 'disliked')) return 'liked';
  return 'unfinished';
}

export async function reconcileTvEpisodesOnDisk() {
  const db = await initDb();
  const tvRows = await db.select(`SELECT * FROM wishlist_videos WHERE media_type = 'tv'`);
  const videoExts = new Set(['mp4', 'mkv', 'avi', 'mov', 'm4v', 'wmv', 'ts', 'webm', 'mpg', 'mpeg']);

  for (const row of tvRows) {
    if (!row.folder_name) continue;
    let episodes = [];
    try {
      episodes = row.episodes_json ? JSON.parse(row.episodes_json) : [];
    } catch (_) {
      episodes = [];
    }
    if (!Array.isArray(episodes) || episodes.length === 0) continue;

    const folderPath = `${getMediaRoot(row)}/${row.folder_name}`;
    const dirEntries = await readDir(folderPath).catch(() => null);
    const actualFilesByEp = new Map();

    if (Array.isArray(dirEntries)) {
      for (const f of dirEntries) {
        if (!f.isFile || f.name.startsWith('.')) continue;
        const dotIdx = f.name.lastIndexOf('.');
        if (dotIdx === -1) continue;
        const ext = f.name.slice(dotIdx + 1).toLowerCase();
        if (!videoExts.has(ext)) continue;

        const noExt = f.name.replace(/\.[^.]+$/, '');
        const m = noExt.match(/s\d{1,2}[\s._-]*e(\d{1,3})/i)
          || noExt.match(/\b\d{1,2}x(\d{1,3})\b/i)
          || noExt.match(/\b(?:episode|ep|e)\.?\s*0*(\d{1,3})\b/i)
          || (!/^(?:19|20)\d{2}\b/.test(noExt.trim()) && noExt.trim().match(/^0*(\d{1,3})(?:[\s._-]+|$)/));
        const epNum = m ? Number(m.at(1)) : 0;
        if (Number.isInteger(epNum) && epNum > 0 && !actualFilesByEp.has(epNum)) {
          actualFilesByEp.set(epNum, f.name);
        }
      }
    }

    let changed = false;
    const updatedEpisodes = episodes.map(ep => {
      const num = Number(ep.episode_number);
      const diskFile = actualFilesByEp.get(num) || '';
      if ((ep.file_name || '') !== diskFile) {
        changed = true;
        return { ...ep, file_name: diskFile };
      }
      return ep;
    });

    const totalEps = updatedEpisodes.length;
    const ownedEps = updatedEpisodes.filter(ep => Boolean(ep.file_name)).length;
    const nextStatus = (totalEps > 0 && ownedEps >= totalEps) ? 'owned' : 'wanted';

    if (changed || row.status !== nextStatus) {
      await db.execute(
        `UPDATE wishlist_videos SET episodes_json = ?, status = ? WHERE folder_name = ?`,
        [JSON.stringify(updatedEpisodes), nextStatus, row.folder_name]
      );
    }
  }
}

export async function exportCatalogToJson() {
  const db = await initDb();
  const rows = await db.select(`SELECT * FROM wishlist_videos ORDER BY title ASC, year ASC, season_number ASC`);

  const VIDEO_EXTS = new Set(['mp4', 'mkv', 'avi', 'mov', 'm4v', 'wmv', 'ts', 'webm', 'mpg', 'mpeg']);
  const exportedItems = [];

  for (const row of rows) {
    const isTv = row.media_type === 'tv';
    const rootDir = getMediaRoot(row);
    const folderPath = row.folder_name ? `${rootDir}/${row.folder_name}` : '';
    const onDisk = row.status !== 'wanted' && folderPath ? await exists(folderPath).catch(() => false) : false;

    let filesOnDisk = [];
    if (onDisk) {
      const dirEntries = await readDir(folderPath).catch(() => []);
      filesOnDisk = dirEntries
        .filter(e => e.isFile && VIDEO_EXTS.has((e.name.split('.').pop() || '').toLowerCase()))
        .map(e => e.name)
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    }

    const baseRecord = {
      media_type: isTv ? 'tv' : 'movie',
      status: row.status || 'owned',
      on_disk: onDisk,
      title: row.title || '',
      year: Number(row.year) || null,
      quality: row.quality || '',
      watch_status: row.watch_status || 'unseen',
      tags: (row.tags || '').split(',').map(s => s.trim()).filter(Boolean),
      clips: row.clips || '',
      director: row.director || '',
      cast: (row.cast_list || '').split(',').map(s => s.trim()).filter(Boolean),
      overview: row.overview || '',
      imdb_id: row.imdb_id || '',
      tmdb_id: Number(row.tmdb_id) || null,
      poster_url: row.poster_url || '',
      folder_name: row.folder_name || '',
      folder_path: onDisk ? folderPath : ''
    };

    if (isTv) {
      let parsedEpisodes = [];
      try {
        parsedEpisodes = row.episodes_json ? JSON.parse(row.episodes_json) : [];
      } catch (_) {}

      const filesSet = new Set(filesOnDisk);
      const episodes = parsedEpisodes.map(ep => {
        const epFile = ep.file_name || '';
        const epOnDisk = Boolean(epFile && filesSet.has(epFile));
        return {
          episode_number: Number(ep.episode_number) || 0,
          name: ep.name || '',
          air_date: ep.air_date || '',
          overview: ep.overview || '',
          watch_status: ep.watch_status || 'unseen',
          tags: (ep.tags || '').split(',').map(s => s.trim()).filter(Boolean),
          clips: ep.clips || '',
          file_name: epFile,
          file_path: epOnDisk ? `${folderPath}/${epFile}` : '',
          on_disk: epOnDisk
        };
      });

      exportedItems.push({
        ...baseRecord,
        season_number: Number(row.season_number) || 1,
        files_on_disk: filesOnDisk,
        episodes
      });
    } else {
      const primaryFile = filesOnDisk.at(0) || '';
      exportedItems.push({
        ...baseRecord,
        file_name: primaryFile,
        file_path: primaryFile ? `${folderPath}/${primaryFile}` : '',
        files_on_disk: filesOnDisk
      });
    }
  }

  return {
    exported_at: new Date().toISOString(),
    total_entries: exportedItems.length,
    movies_count: exportedItems.filter(i => i.media_type === 'movie').length,
    tv_seasons_count: exportedItems.filter(i => i.media_type === 'tv').length,
    items: exportedItems
  };
}

export async function resolveLocalMediaPath(fullPath) {
  if (!fullPath) return fullPath;
  if (fullPath.startsWith(GUPPY_CONFIG.hostJellyRoot)) {
    const remote = await getRemoteServer();
    if (remote) {
      return fullPath.replace(GUPPY_CONFIG.hostJellyRoot, GUPPY_CONFIG.localShareMount);
    }
  }
  return fullPath;
}

export async function mountSharedDrive() {
  return await invoke('mount_shared_drive');
}

export async function playInVlc(folderName, specificFileName = '', mediaTypeOrIsTv = false) {
  if (!folderName) return;
  const isAudio = mediaTypeOrIsTv === 'audio';
  const isTv = mediaTypeOrIsTv === true || mediaTypeOrIsTv === 'tv';
  try {
    let rootDir = isAudio ? RECORDS_ROOT : isTv ? TV_ROOT : THE_MOVIES_ROOT;
    if (!isAudio && !(await exists(`${rootDir}/${folderName}`).catch(() => false))) {
      rootDir = MEDIA_ROOT;
    }
    const folderPath = `${rootDir}/${folderName}`;
    let targetPath = '';

    if (specificFileName) {
      targetPath = `${folderPath}/${specificFileName}`;
    } else if (isAudio) {
      targetPath = folderPath;
    } else {
      const entries = await readDir(folderPath);
      const videoFile = entries
        .filter(e => {
          if (!e.isFile) return false;
          const lower = e.name.toLowerCase();
          return VIDEO_EXTS.some(ext => lower.endsWith(ext)) && !/trailer|sample/i.test(lower);
        })
        .sort((a, b) => a.name.localeCompare(b.name))
        .at(0);
      if (!videoFile) {
        throw new Error(`No video file found in ${folderName}`);
      }
      targetPath = `${folderPath}/${videoFile.name}`;
    }

    if (typeof window !== 'undefined' && !window.__TAURI_INTERNALS__) {
      const streamUrl = `${GUPPY_CONFIG.serverUrl}/stream?path=${encodeURIComponent(targetPath)}`;
      const fileName = targetPath.split('/').pop() || folderName;
      window.dispatchEvent(new CustomEvent('guppy:stream', { detail: { url: streamUrl, title: fileName } }));
      return;
    }

    targetPath = await resolveLocalMediaPath(targetPath);

    try {
      await openPath(targetPath, 'VLC');
    } catch (_) {
      try {
        await openPath(targetPath);
      } catch (err) {
        alert(`Could not play video: ${err}`);
      }
    }
  } catch (err) {
    alert(`Could not start playback: ${err?.message || err}`);
  }
}

const videoExtCache = new Map();
let activeExtRequests = 0;
const extQueue = [];
function enqueueExtTask(fn) {
  return new Promise((resolve) => {
    const run = () => {
      activeExtRequests++;
      fn().then(resolve).finally(() => {
        activeExtRequests--;
        const next = extQueue.shift();
        if (next) next();
      });
    };
    if (activeExtRequests < 4) run();
    else extQueue.push(run);
  });
}
export async function getPrimaryVideoExt(item) {
  if (!item?.folder_name) return '';
  if (item.media_type === 'tv' && item.episodes_json) {
    try {
      const eps = JSON.parse(item.episodes_json);
      const owned = Array.isArray(eps) ? eps.find(e => e.file_name) : null;
      if (owned?.file_name && owned.file_name.includes('.')) {
        return owned.file_name.split('.').pop().toUpperCase();
      }
    } catch (_) {}
  }
  const cacheKey = `${item.media_type || 'movie'}:${item.folder_name}`;
  if (videoExtCache.has(cacheKey)) return videoExtCache.get(cacheKey);
  return enqueueExtTask(async () => {
    if (videoExtCache.has(cacheKey)) return videoExtCache.get(cacheKey);
    try {
      const root = getMediaRoot(item);
      const files = await getMovieFolderFiles(item.folder_name, root);
    const vid = (Array.isArray(files) ? files : [])
      .filter(f => /\.(mp4|mkv|avi|mov|m4v|wmv|webm)$/i.test(f) && !/trailer|sample/i.test(f))
      .sort((a, b) => a.localeCompare(b))
      .at(0);
    const ext = vid ? vid.split('.').pop().toUpperCase() : '';
    videoExtCache.set(cacheKey, ext);
      return ext;
    } catch (_) {
      return '';
    }
  });
}


export async function backfillMissingTmdbKeywords(onProgress = null) {
  const db = await initDb();
  try { await db.execute(`ALTER TABLE wishlist_videos ADD COLUMN tmdb_keywords TEXT DEFAULT ''`); } catch (_) {}
  try { await db.execute(`ALTER TABLE wishlist_videos ADD COLUMN tmdb_synced_at TEXT DEFAULT ''`); } catch (_) {}
  try { await db.execute(`ALTER TABLE wishlist_videos ADD COLUMN imdb_keywords TEXT DEFAULT ''`); } catch (_) {}
  try { await db.execute(`ALTER TABLE wishlist_videos ADD COLUMN imdb_keywords_synced_at TEXT DEFAULT ''`); } catch (_) {}
  const rows = await db.select(
    `SELECT id, folder_name, title, year, media_type, tmdb_id, imdb_id, tmdb_keywords, tmdb_synced_at, imdb_keywords, imdb_keywords_synced_at
     FROM wishlist_videos
     WHERE ((tmdb_keywords IS NULL OR TRIM(tmdb_keywords) = '') AND (tmdb_synced_at IS NULL OR TRIM(tmdb_synced_at) = '') AND ((tmdb_id IS NOT NULL AND tmdb_id > 0) OR (imdb_id IS NOT NULL AND TRIM(imdb_id) != '')))
        OR ((imdb_keywords IS NULL OR TRIM(imdb_keywords) = '') AND (imdb_keywords_synced_at IS NULL OR TRIM(imdb_keywords_synced_at) = '') AND (imdb_id IS NOT NULL AND TRIM(imdb_id) != ''))`
  );
  const host = ['api', 'themoviedb', 'org'].join('.');
  let updated = 0;
  let emptyOnTmdb = 0;
  let imdbCallCount = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (onProgress) onProgress(i + 1, rows.length, null, row.title || row.folder_name);
    try {
      const needTmdb = (!row.tmdb_keywords || !row.tmdb_keywords.trim()) && (!row.tmdb_synced_at || !row.tmdb_synced_at.trim());
      const cleanImdb = String(row.imdb_id || '').trim().toLowerCase();
      const needImdb = Boolean(cleanImdb) && (!row.imdb_keywords || !row.imdb_keywords.trim()) && (!row.imdb_keywords_synced_at || !row.imdb_keywords_synced_at.trim());
      let tmdbId = Number(row.tmdb_id) || 0;
      const isTv = row.media_type === 'tv';
      let tmdbCsv = row.tmdb_keywords || '';
      let tmdbSynced = row.tmdb_synced_at || '';
      if (needTmdb) {
        if (!tmdbId && cleanImdb) {
          const findUrl = `https://${host}/3/find/${encodeURIComponent(cleanImdb)}?api_key=${encodeURIComponent(TMDB_API_KEY)}&external_source=imdb_id`;
          const fRes = await tauriFetch(findUrl, { method: 'GET', headers: { Accept: 'application/json' } });
          if (fRes.ok) {
            const fData = await fRes.json();
            const hit = isTv ? (fData.tv_results?.at(0) || fData.movie_results?.at(0)) : (fData.movie_results?.at(0) || fData.tv_results?.at(0));
            tmdbId = Number(hit?.id) || 0;
          }
        }
        if (tmdbId) {
          const kind = isTv ? 'tv' : 'movie';
          const kwUrl = `https://${host}/3/${kind}/${tmdbId}/keywords?api_key=${encodeURIComponent(TMDB_API_KEY)}`;
          let kRes = await tauriFetch(kwUrl, { method: 'GET', headers: { Accept: 'application/json' } });
          if (kRes.status === 429) {
            const retrySec = Math.min(10, Math.max(1, Number(kRes.headers?.get?.('retry-after')) || 2));
            await new Promise(r => setTimeout(r, retrySec * 1000));
            kRes = await tauriFetch(kwUrl, { method: 'GET', headers: { Accept: 'application/json' } });
          }
          if (kRes.ok) {
            const kData = await kRes.json();
            const rawList = kData.keywords || kData.results || [];
            tmdbCsv = mergeKeywordsCsv(rawList.map(k => k.name));
            tmdbSynced = new Date().toISOString();
          }
        }
      }
      let imdbCsv = row.imdb_keywords || '';
      let imdbSynced = row.imdb_keywords_synced_at || '';
      if (needImdb) {
        if (imdbCallCount > 0) await new Promise(r => setTimeout(r, 500));
        imdbCallCount += 1;
        const imdbNames = await fetchImdbKeywords(cleanImdb);
        imdbCsv = mergeKeywordsCsv(imdbNames);
        imdbSynced = new Date().toISOString();
      }
      await db.execute(
        `UPDATE wishlist_videos SET tmdb_keywords = ?, tmdb_synced_at = ?, imdb_keywords = ?, imdb_keywords_synced_at = ?, tmdb_id = COALESCE(NULLIF(?, 0), tmdb_id) WHERE id = ?`,
        [tmdbCsv, tmdbSynced, imdbCsv, imdbSynced, tmdbId, row.id]
      );
      const gotNew = (needTmdb && Boolean(tmdbCsv)) || (needImdb && Boolean(imdbCsv));
      if (gotNew) {
        const addedDetail = mergeKeywordsCsv(needTmdb ? tmdbCsv : '', needImdb ? imdbCsv : '');
        await logActivity('Fetched Keywords', row.title || row.folder_name, addedDetail);
      }
      if (onProgress) onProgress(i + 1, rows.length, { id: row.id, tmdb_keywords: tmdbCsv, tmdb_synced_at: tmdbSynced, imdb_keywords: imdbCsv, imdb_keywords_synced_at: imdbSynced, tmdb_id: tmdbId }, row.title || row.folder_name);
      if (gotNew) updated += 1;
      else emptyOnTmdb += 1;
    } catch (_) {}
  }
  return { updated, checked: rows.length, emptyOnTmdb };
}

export function normalizeQualityResolution(q) {
  const s = String(q || '').trim().toLowerCase();
  if (!s) return '';
  if (s.includes('2160') || s === '4k' || s === 'uhd') return '2160p';
  if (s.includes('1080')) return '1080p';
  if (s.includes('720')) return '720p';
  if (s.includes('576')) return '576p';
  if (s.includes('480')) return '480p';
  if (s.includes('dvd') || s.includes('vhs') || s.includes('sdtv')) return '480p';
  return '';
}

export function mergeSourceWithResolution(existingQuality, detectedRes) {
  const res = normalizeQualityResolution(detectedRes) || String(detectedRes || '').trim();
  const cur = String(existingQuality || '').trim();
  if (!cur || !res) return res || cur;
  const parts = cur.split('-').map(p => p.trim()).filter(Boolean);
  const nonRes = parts.filter(p => !/^(480|576|720|1080|2160)p?$/i.test(p) && !/^(4k|uhd)$/i.test(p));
  return nonRes.length > 0 ? `${nonRes.join('-')}-${res}` : res;
}

export function formatBytesCompact(b) {
  const n = Number(b) || 0;
  if (n <= 0) return '';
  const gb = n / (1024 ** 3);
  return gb >= 1 ? `${gb.toFixed(gb >= 10 ? 1 : 2)}GB` : `${Math.round(n / (1024 ** 2))}MB`;
}

export async function probeVideoPath(fullPath) {
  if (!fullPath || typeof window === 'undefined' || !window.__TAURI_INTERNALS__) {
    return { quality: '', width: 0, height: 0, file: '', bytes: 0, sizeText: '' };
  }
  const r = await window.__TAURI_INTERNALS__.invoke('probe_video_resolution', { folderPath: fullPath }).catch(() => null);
  const bytes = Number(r?.bytes || 0);
  return {
    quality: r?.quality || '',
    width: Number(r?.width || 0),
    height: Number(r?.height || 0),
    file: r?.file || '',
    bytes,
    sizeText: formatBytesCompact(bytes)
  };
}

export async function applyProbedQuality(row, nextQuality, { suppressLog = false } = {}) {
  const db = await initDb();
  const rootDir = getMediaRoot(row);
  const folderPath = `${rootDir}/${row.folder_name}`;
  let nextFolderName = row.folder_name;
  if (row.media_type !== 'tv') {
    let candidateFolder = row.folder_name;
    if (candidateFolder.includes('[]')) {
      candidateFolder = candidateFolder.replace('[]', `[${nextQuality}]`);
    } else if (/\[(?!imdbid-)[^\]]*\]/i.test(candidateFolder)) {
      candidateFolder = candidateFolder.replace(/\[(?!imdbid-)[^\]]*\]/i, `[${nextQuality}]`);
    } else if (/\s*\[imdbid-/i.test(candidateFolder)) {
      candidateFolder = candidateFolder.replace(/\s*\[imdbid-/i, ` [${nextQuality}] [imdbid-`);
    } else {
      candidateFolder = `${candidateFolder} [${nextQuality}]`;
    }
    const newPath = `${rootDir}/${candidateFolder}`;
    if (candidateFolder !== row.folder_name) {
      if (!(await exists(newPath).catch(() => false))) {
        await rename(folderPath, newPath);
        nextFolderName = candidateFolder;
      } else {
        return { quality: row.quality || '', folder_name: row.folder_name, renameSkippedExists: true, candidateFolder };
      }
    }
  }
  await db.execute(
    `UPDATE wishlist_videos SET quality = ?, folder_name = ? WHERE id = ?`,
    [nextQuality, nextFolderName, row.id]
  );
  if (row.media_type !== 'tv') {
    await writeJellyfinSidecars(`${rootDir}/${nextFolderName}`, { ...row, quality: nextQuality, folder_name: nextFolderName });
  }
  if (!suppressLog) {
    await logActivity('Detected Video Quality', row.title || nextFolderName, nextQuality);
  }
  return { quality: nextQuality, folder_name: nextFolderName, renameSkippedExists: false };
}

export async function probeItemQuality(row, { suppressLog = false } = {}) {
  const rootDir = getMediaRoot(row);
  const probed = await probeVideoPath(`${rootDir}/${row.folder_name}`);
  if (!probed?.quality) return { ...probed, applied: false };
  const nextQuality = mergeSourceWithResolution(row.quality, probed.quality);
  const res = await applyProbedQuality(row, nextQuality, { suppressLog });
  return { ...probed, quality: nextQuality, ...res, applied: !res.renameSkippedExists };
}

export async function auditAllQualityMismatches(entries, onProgress = null) {
  const ownedMovies = (entries || []).filter(i => i.status !== 'wanted' && (i.media_type || 'movie') === 'movie' && i.folder_name);
  const mismatches = [];
  for (let i = 0; i < ownedMovies.length; i++) {
    const item = ownedMovies[i];
    if (onProgress) onProgress(i + 1, ownedMovies.length);
    const probed = await probeVideoPath(`${getMediaRoot(item)}/${item.folder_name}`);
    if (!probed?.quality) continue;
    const folderQual = extractQuality(item.folder_name);
    const folderRes = normalizeQualityResolution(folderQual);
    const dbRes = normalizeQualityResolution(item.quality);
    const probedRes = normalizeQualityResolution(probed.quality);
    if (!probedRes) continue;
    if ((folderRes && folderRes !== probedRes) || (dbRes && dbRes !== probedRes) || (!folderRes && !dbRes)) {
      mismatches.push({
        ...item,
        folderRes: folderQual || 'none',
        probedRes,
        probedWidth: probed.width,
        probedHeight: probed.height,
        suggestedQuality: mergeSourceWithResolution(item.quality || folderQual, probedRes)
      });
    }
  }
  return mismatches;
}

export async function detectMissingQualities(entries, onProgress = null) {
  const missing = (entries || []).filter(i => i.status !== 'wanted' && (i.media_type || 'movie') === 'movie' && i.folder_name && (!i.quality || !i.quality.trim()));
  let updated = 0;
  for (let i = 0; i < missing.length; i++) {
    const item = missing[i];
    if (onProgress) onProgress(i + 1, missing.length);
    const res = await probeItemQuality(item, { suppressLog: true }).catch(() => null);
    if (res?.applied) updated += 1;
  }
  if (updated > 0) {
    await logActivity('Detected Video Quality', `${updated} title(s)`, '');
  }
  return { updated, checked: missing.length };
}

export async function saveImdbKeywordsForEntry(entry, explicitList = null) {
  const cleanImdb = String(entry?.imdb_id || '').trim().toLowerCase();
  if (!explicitList && !/^tt\d{6,9}$/.test(cleanImdb)) return '';
  const kws = explicitList || await fetchImdbKeywords(cleanImdb);
  const csv = mergeKeywordsCsv(kws);
  const db = await initDb();
  try { await db.execute(`ALTER TABLE wishlist_videos ADD COLUMN imdb_keywords TEXT DEFAULT ''`); } catch (_) {}
  try { await db.execute(`ALTER TABLE wishlist_videos ADD COLUMN imdb_keywords_synced_at TEXT DEFAULT ''`); } catch (_) {}
  if (entry?.id) {
    await db.execute(
      `UPDATE wishlist_videos SET imdb_keywords = ?, imdb_keywords_synced_at = datetime('now', 'localtime') WHERE id = ?`,
      [csv, entry.id]
    );
  }
  return csv;
}

export async function refreshMovieDetailCache(movie, { suppressLog = false } = {}) {
  const details = await fetchMovieDetails(movie).catch(() => null);
  let nextEpisodesJson = movie?.episodes_json || '';
  if (movie?.media_type === 'tv' && (movie.tmdb_id || movie.id)) {
    const tmdbId = movie.tmdb_id || await resolveTmdbId(movie);
    if (tmdbId) {
      const seasonData = await fetchTvSeasonDetails(tmdbId, movie.season_number || 1).catch(() => null);
      if (seasonData?.episodes?.length > 0) {
        let existing = [];
        try { existing = nextEpisodesJson ? JSON.parse(nextEpisodesJson) : []; } catch (_) {}
        const byNum = new Map(existing.map(e => [Number(e.episode_number), e]));
        const merged = seasonData.episodes.map(ep => {
          const prev = byNum.get(Number(ep.episode_number)) || {};
          return {
            ...prev,
            ...ep,
            watch_status: prev.watch_status || '',
            tags: prev.tags || '',
            clips: prev.clips || '',
            file_name: prev.file_name || ''
          };
        });
        nextEpisodesJson = JSON.stringify(merged);
      }
    }
  }
  const detailJson = details ? JSON.stringify(details) : (movie?.detail_json || '');
  const nowStr = new Date().toISOString().slice(0, 16).replace('T', ' ');
  if (movie?.id && detailJson) {
    const db = await initDb();
    try { await db.execute(`ALTER TABLE wishlist_videos ADD COLUMN detail_json TEXT DEFAULT ''`); } catch (_) {}
    try { await db.execute(`ALTER TABLE wishlist_videos ADD COLUMN detail_synced_at TEXT DEFAULT ''`); } catch (_) {}
    await db.execute(
      `UPDATE wishlist_videos SET detail_json = ?, detail_synced_at = ?, episodes_json = COALESCE(NULLIF(?, ''), episodes_json) WHERE id = ?`,
      [detailJson, nowStr, nextEpisodesJson, movie.id]
    );
    if (!suppressLog) {
      await logActivity('Refreshed Details', movie.title || movie.folder_name, '');
    }
  }
  return { details, detail_json: detailJson, detail_synced_at: nowStr, episodes_json: nextEpisodesJson };
}

export async function backfillMissingDetails(onProgress = null) {
  const db = await initDb();
  try { await db.execute(`ALTER TABLE wishlist_videos ADD COLUMN detail_json TEXT DEFAULT ''`); } catch (_) {}
  try { await db.execute(`ALTER TABLE wishlist_videos ADD COLUMN detail_synced_at TEXT DEFAULT ''`); } catch (_) {}
  const rows = await db.select(
    `SELECT * FROM wishlist_videos
     WHERE (detail_json IS NULL OR TRIM(detail_json) = '')
       AND ((tmdb_id IS NOT NULL AND tmdb_id > 0) OR (imdb_id IS NOT NULL AND TRIM(imdb_id) != ''))`
  );
  let updated = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (onProgress) onProgress(i + 1, rows.length, null, row.title || row.folder_name);
    const res = await refreshMovieDetailCache(row, { suppressLog: true }).catch(() => null);
    if (res?.detail_json) {
      updated += 1;
      try {
        const d = JSON.parse(res.detail_json);
        const ids = [d.directorPeople, d.writerPeople, d.dpPeople, d.fullCast, d.fullCrew].flat().map(p => Number(p?.id)).filter(n => n > 0);
        if (ids.length > 0) await ensurePersonsCached(ids).catch(() => {});
      } catch (_) {}
      await logActivity('Cached Details', row.title || row.folder_name, '');
      if (onProgress) {
        onProgress(i + 1, rows.length, {
          id: row.id,
          detail_json: res.detail_json,
          detail_synced_at: res.detail_synced_at,
          episodes_json: res.episodes_json || row.episodes_json
        }, row.title || row.folder_name);
      }
    }
  }
  return { updated, checked: rows.length };
}

export function computeAgeAtRelease(birthday, releaseDate) {
  const b = String(birthday || '').trim();
  const r = String(releaseDate || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b)) return null;
  const ref = /^\d{4}-\d{2}-\d{2}$/.test(r) ? r : (/^\d{4}$/.test(r) ? `${r}-07-01` : '');
  if (!ref) return null;
  const [by, bm, bd] = b.split('-').map(Number);
  const [ry, rm, rd] = ref.split('-').map(Number);
  let age = ry - by;
  if (rm < bm || (rm === bm && rd < bd)) age -= 1;
  return age >= 0 && age <= 125 ? age : null;
}

export async function getCachedPersonsMap(personIds = []) {
  const ids = [...new Set((personIds || []).map(Number).filter(n => n > 0))];
  if (ids.length === 0) return {};
  const db = await initDb();
  try { await db.execute(`CREATE TABLE IF NOT EXISTS persons (person_id INTEGER PRIMARY KEY, name TEXT DEFAULT '', gender INTEGER DEFAULT 0, birthday TEXT DEFAULT '', deathday TEXT DEFAULT '', place_of_birth TEXT DEFAULT '', synced_at TEXT DEFAULT '')`); } catch (_) {}
  const map = {};
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const rows = await db.select(`SELECT * FROM persons WHERE person_id IN (${chunk.join(',')})`);
    for (const r of rows) map[Number(r.person_id)] = r;
  }
  return map;
}

export async function ensurePersonsCached(personIds = [], onBatchUpdate = null) {
  const ids = [...new Set((personIds || []).map(Number).filter(n => n > 0))];
  if (ids.length === 0) return {};
  const existing = await getCachedPersonsMap(ids);
  const missing = ids.filter(id => !existing[id] || !existing[id].synced_at);
  if (missing.length === 0) return existing;
  const db = await initDb();
  const host = ['api', 'themoviedb', 'org'].join('.');
  const nowStr = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const combined = { ...existing };
  let cursor = 0;
  async function worker() {
    while (cursor < missing.length) {
      const idx = cursor++;
      const pid = missing[idx];
      try {
        const res = await tauriFetch(`https://${host}/3/person/${pid}?api_key=${TMDB_API_KEY}`, { method: 'GET', headers: { 'Accept': 'application/json' } });
        if (!res.ok) continue;
        const p = await res.json().catch(() => null);
        if (!p?.id) continue;
        const row = { person_id: Number(p.id), name: p.name || '', gender: Number(p.gender) || 0, birthday: p.birthday || '', deathday: p.deathday || '', place_of_birth: p.place_of_birth || '', synced_at: nowStr };
        await db.execute(`INSERT OR REPLACE INTO persons (person_id, name, gender, birthday, deathday, place_of_birth, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, [row.person_id, row.name, row.gender, row.birthday, row.deathday, row.place_of_birth, row.synced_at]);
        combined[row.person_id] = row;
        if (onBatchUpdate && (idx % 6 === 5 || idx === missing.length - 1)) onBatchUpdate({ ...combined });
      } catch (_) {}
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, missing.length) }, () => worker()));
  return combined;
}

export async function getUncachedPersonsList() {
  const db = await initDb();
  let rows = [];
  try {
    rows = await db.select(`SELECT title, year, detail_json, episodes_json FROM wishlist_videos WHERE (detail_json IS NOT NULL AND TRIM(detail_json) != '') OR (episodes_json IS NOT NULL AND TRIM(episodes_json) != '')`);
  } catch (_) {}
  const byId = new Map();
  const addPerson = (p, role, sampleTitle) => {
    const pid = Number(p?.id);
    if (!pid) return;
    if (!byId.has(pid)) {
      byId.set(pid, { id: pid, name: String(p.name || '').trim() || `Person #${pid}`, role: role || '', sampleTitle: sampleTitle || '' });
    }
  };
  for (const r of rows) {
    const label = r.year ? `${r.title} (${r.year})` : (r.title || '');
    try {
      if (r.detail_json) {
        const d = JSON.parse(r.detail_json);
        for (const p of (d.directorPeople || [])) addPerson(p, 'Director', label);
        for (const p of (d.writerPeople || [])) addPerson(p, p.job || 'Writer', label);
        for (const p of (d.dpPeople || [])) addPerson(p, 'Cinematography', label);
        for (const p of (d.fullCast || [])) addPerson(p, p.character ? `Cast (${p.character})` : 'Cast', label);
        for (const p of (d.fullCrew || [])) addPerson(p, p.job || p.department || 'Crew', label);
      }
      if (r.episodes_json) {
        for (const ep of JSON.parse(r.episodes_json)) {
          for (const gs of (ep?.guest_stars || [])) addPerson(gs, 'Guest Star', label);
        }
      }
    } catch (_) {}
  }
  const ids = [...byId.keys()];
  const existing = await getCachedPersonsMap(ids);
  return ids
    .filter(id => !existing[id] || !existing[id].synced_at)
    .map(id => byId.get(id))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

export async function backfillAllPersons(onProgress = null) {
  const db = await initDb();
  const rows = await db.select(`SELECT detail_json, episodes_json FROM wishlist_videos WHERE (detail_json IS NOT NULL AND TRIM(detail_json) != '') OR (episodes_json IS NOT NULL AND TRIM(episodes_json) != '')`);
  const idToName = new Map();
  for (const r of rows) {
    try {
      if (r.detail_json) {
        const d = JSON.parse(r.detail_json);
        for (const list of [d.directorPeople, d.writerPeople, d.dpPeople, d.fullCast, d.fullCrew]) {
          for (const p of (list || [])) if (Number(p?.id) > 0) idToName.set(Number(p.id), p.name || idToName.get(Number(p.id)) || '');
        }
      }
      if (r.episodes_json) {
        for (const ep of JSON.parse(r.episodes_json)) {
          for (const gs of (ep?.guest_stars || [])) if (Number(gs?.id) > 0) idToName.set(Number(gs.id), gs.name || idToName.get(Number(gs.id)) || '');
        }
      }
    } catch (_) {}
  }
  const ids = [...idToName.keys()];
  const existing = await getCachedPersonsMap(ids);
  const missing = ids.filter(id => !existing[id] || !existing[id].synced_at);
  let done = 0;
  let loggedStart = false;
  for (let i = 0; i < missing.length; i += 12) {
    const batch = missing.slice(i, i + 12);
    const sampleName = idToName.get(batch[batch.length - 1]) || '';
    if (onProgress) onProgress(done, missing.length, sampleName, []);
    await ensurePersonsCached(batch);
    done = Math.min(missing.length, i + batch.length);
    if (!loggedStart && done > 0) {
      loggedStart = true;
      await logActivity('Cached Persons', `${done} of ${missing.length} person(s)`, sampleName || 'Birthdays & Places');
    }
    if (onProgress) onProgress(done, missing.length, sampleName, batch);
  }
  if (done > 0) await logActivity('Cached Persons', `${done} person(s)`, 'Birthdays & Places');
  return { updated: done, total: ids.length };
}

export async function buildLocalPersonFilmography(name, personId = null, entries = []) {
  const cleanName = String(name || '').trim();
  const needle = cleanName.toLowerCase();
  const db = await initDb();
  let personRow = null;
  try {
    if (Number(personId) > 0) {
      const rows = await db.select('SELECT * FROM persons WHERE person_id = ? LIMIT 1', [Number(personId)]);
      personRow = rows?.[0] || null;
    }
    if (!personRow && needle) {
      const rows = await db.select('SELECT * FROM persons WHERE LOWER(name) = ? LIMIT 1', [needle]);
      personRow = rows?.[0] || null;
    }
  } catch (_) {}

  const directed = [];
  const acted = [];
  const tvShows = [];
  const records = [];
  const seenIds = new Set();

  for (const item of (entries || [])) {
    const key = item.folder_name || `id:${item.id}`;
    if (seenIds.has(key)) continue;
    let d = null;
    try { d = item.detail_json ? JSON.parse(item.detail_json) : null; } catch (_) {}

    const matchesPerson = (p) => {
      if (!p) return false;
      if (Number(personId) > 0 && Number(p.id) === Number(personId)) return true;
      return needle && String(p.name || '').trim().toLowerCase() === needle;
    };

    const isDir = (item.director || '').split(',').map(s => s.trim().toLowerCase()).includes(needle) ||
      (d?.directorPeople || []).some(matchesPerson);
    const inCast = (item.cast_list || '').split(',').map(s => s.trim().toLowerCase()).includes(needle) ||
      (d?.fullCast || []).some(matchesPerson);
    const inCrew = (d?.writerPeople || []).some(matchesPerson) ||
      (d?.dpPeople || []).some(matchesPerson) ||
      (d?.fullCrew || []).some(matchesPerson);

    let inEpGuest = false;
    if (!inCast && item.episodes_json && item.episodes_json.includes('guest_stars')) {
      try {
        for (const ep of JSON.parse(item.episodes_json)) {
          if ((ep?.guest_stars || []).some(matchesPerson)) { inEpGuest = true; break; }
        }
      } catch (_) {}
    }

    if (!isDir && !inCast && !inCrew && !inEpGuest) continue;
    seenIds.add(key);

    const cardObj = {
      ...item,
      id: item.tmdb_id || item.id,
      release_date: item.year ? `${item.year}-01-01` : ''
    };
    if ((item.media_type || 'movie') === 'audio') {
      records.push(cardObj);
    } else if ((item.media_type || 'movie') === 'tv') {
      tvShows.push(cardObj);
    } else if (isDir) {
      directed.push(cardObj);
    } else {
      acted.push(cardObj);
    }
  }

  const sortNewestFirst = (arr) => arr.sort((a, b) => String(b.release_date || b.year || '0000').localeCompare(String(a.release_date || a.year || '0000')));
  sortNewestFirst(directed);
  sortNewestFirst(acted);
  sortNewestFirst(tvShows);
  sortNewestFirst(records);
  let cachedCredits = null;
  try { cachedCredits = personRow?.credits_json ? JSON.parse(personRow.credits_json) : null; } catch (_) {}
  const mergeCached = (remoteList = [], localList = []) => {
    const seen = new Set(remoteList.map(x => Number(x.id) || String(x.title || '').toLowerCase()));
    const extraLocal = localList.filter(x => !seen.has(Number(x.id)) && !seen.has(String(x.title || '').toLowerCase()));
    return [...extraLocal, ...remoteList];
  };
  const mergedRaw = {
    directed: sortNewestFirst(cachedCredits ? mergeCached(cachedCredits.directed || [], directed) : directed).filter(x => (x.media_type || 'movie') !== 'audio'),
    acted: sortNewestFirst(cachedCredits ? mergeCached(cachedCredits.acted || [], acted) : acted).filter(x => (x.media_type || 'movie') !== 'audio'),
    tvShows: sortNewestFirst(cachedCredits ? mergeCached(cachedCredits.tvShows || [], tvShows) : tvShows)
  };
  const hydratedLocal = await mergeCachedUncatalogedMeta(db, mergedRaw);
  return {
    id: personRow?.person_id || personId || null,
    name: personRow?.name || cleanName,
    gender: Number(personRow?.gender) || 0,
    birthday: personRow?.birthday || '',
    deathday: personRow?.deathday || '',
    place_of_birth: personRow?.place_of_birth || '',
    directed: hydratedLocal.directed,
    acted: hydratedLocal.acted,
    tvShows: hydratedLocal.tvShows,
    records,
    matches: cachedCredits?.matches || [],
    hasCachedCredits: Boolean(cachedCredits),
    isLocalSeed: !cachedCredits
  };
}

async function mergeCachedUncatalogedMeta(db, lists) {
  try {
    const activeDb = db || await initDb();
    const rows = await activeDb.select(
      "SELECT tmdb_id, media_type, director, cast_list, imdb_id, runtime, countries, genres, tmdb_keywords, overview, poster_url FROM uncataloged_titles"
    ).catch(() => []);
    if (!Array.isArray(rows) || rows.length === 0) return lists;
    const byKey = new Map();
    for (const r of rows) {
      const tid = Number(r.tmdb_id);
      if (!tid) continue;
      const mtype = (r.media_type || "movie") === "tv" ? "tv" : "movie";
      byKey.set(`${mtype}:${tid}`, r);
      if (!byKey.has(`any:${tid}`)) byKey.set(`any:${tid}`, r);
    }
    const hydrateList = (arr = []) => arr.map(item => {
      const tid = Number(item?.tmdb_id || item?.id);
      if (!tid) return item;
      const mtype = (item?.media_type || "movie") === "tv" ? "tv" : "movie";
      const cached = byKey.get(`${mtype}:${tid}`) || byKey.get(`any:${tid}`);
      if (!cached) return item;
      return {
        ...item,
        director: item.director || cached.director || "",
        cast_list: item.cast_list || cached.cast_list || "",
        imdb_id: item.imdb_id || cached.imdb_id || "",
        runtime: item.runtime || cached.runtime || "",
        countries: item.countries || cached.countries || "",
        genres: item.genres || cached.genres || "",
        tmdb_keywords: item.tmdb_keywords || cached.tmdb_keywords || "",
        overview: item.overview || cached.overview || "",
        poster_url: item.poster_url || cached.poster_url || ""
      };
    });
    return {
      directed: hydrateList(lists.directed),
      acted: hydrateList(lists.acted),
      tvShows: hydrateList(lists.tvShows)
    };
  } catch (_) {
    return lists;
  }
}

export async function upsertUncatalogedTitles(items = []) {
  const valid = (items || []).filter(m => Number(m?.tmdb_id || m?.id) > 0 && (m?.title || m?.name));
  if (valid.length === 0) return;
  const db = await initDb();
  try {
    await db.execute(`CREATE TABLE IF NOT EXISTS uncataloged_titles (
      tmdb_id INTEGER NOT NULL,
      media_type TEXT NOT NULL DEFAULT 'movie',
      title TEXT DEFAULT '',
      year INTEGER DEFAULT 0,
      release_date TEXT DEFAULT '',
      poster_url TEXT DEFAULT '',
      overview TEXT DEFAULT '',
      director TEXT DEFAULT '',
      cast_list TEXT DEFAULT '',
      imdb_id TEXT DEFAULT '',
      runtime INTEGER,
      countries TEXT DEFAULT '',
      genres TEXT DEFAULT '',
      tmdb_keywords TEXT DEFAULT '',
      detail_json TEXT DEFAULT '',
      synced_at TEXT DEFAULT '',
      PRIMARY KEY (tmdb_id, media_type)
    )`);
  } catch (_) {}
  const nowStr = new Date().toISOString().slice(0, 16).replace('T', ' ');
  for (const m of valid) {
    const tid = Number(m.tmdb_id || m.id);
    const mtype = (m.media_type || 'movie') === 'tv' ? 'tv' : 'movie';
    const yr = Number(m.year) || (m.release_date ? Number(String(m.release_date).slice(0, 4)) : 0) || 0;
    await db.execute(
      `INSERT INTO uncataloged_titles (tmdb_id, media_type, title, year, release_date, poster_url, overview, director, cast_list, imdb_id, runtime, countries, genres, tmdb_keywords, detail_json, synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(tmdb_id, media_type) DO UPDATE SET
         title = COALESCE(NULLIF(excluded.title, ''), uncataloged_titles.title),
         year = CASE WHEN excluded.year > 0 THEN excluded.year ELSE uncataloged_titles.year END,
         release_date = COALESCE(NULLIF(excluded.release_date, ''), uncataloged_titles.release_date),
         poster_url = COALESCE(NULLIF(excluded.poster_url, ''), uncataloged_titles.poster_url),
         overview = COALESCE(NULLIF(excluded.overview, ''), uncataloged_titles.overview),
         director = COALESCE(NULLIF(excluded.director, ''), uncataloged_titles.director),
         cast_list = COALESCE(NULLIF(excluded.cast_list, ''), uncataloged_titles.cast_list),
         imdb_id = COALESCE(NULLIF(excluded.imdb_id, ''), uncataloged_titles.imdb_id),
         runtime = COALESCE(excluded.runtime, uncataloged_titles.runtime),
         countries = COALESCE(NULLIF(excluded.countries, ''), uncataloged_titles.countries),
         genres = COALESCE(NULLIF(excluded.genres, ''), uncataloged_titles.genres),
         tmdb_keywords = COALESCE(NULLIF(excluded.tmdb_keywords, ''), uncataloged_titles.tmdb_keywords),
         detail_json = COALESCE(NULLIF(excluded.detail_json, ''), uncataloged_titles.detail_json),
         synced_at = excluded.synced_at`,
      [
        tid, mtype, String(m.title || m.name || '').trim(), yr,
        String(m.release_date || '').trim(), String(m.poster_url || '').trim(),
        String(m.overview || '').trim(), String(m.director || '').trim(),
        String(m.cast_list || '').trim(), String(m.imdb_id || '').trim(),
        m.runtime ? Number(m.runtime) : null, String(m.countries || '').trim(),
        String(m.genres || '').trim(), String(m.tmdb_keywords || '').trim(),
        String(m.detail_json || '').trim(), nowStr
      ]
    ).catch(() => {});
  }
}

export async function getUncatalogedTitle(tmdbId, mediaType = 'movie') {
  const tid = Number(tmdbId);
  if (!tid) return null;
  const mtype = mediaType === 'tv' ? 'tv' : 'movie';
  const db = await initDb();
  try {
    const rows = await db.select('SELECT * FROM uncataloged_titles WHERE tmdb_id = ? AND media_type = ? LIMIT 1', [tid, mtype]);
    return rows?.[0] || null;
  } catch (_) {
    return null;
  }
}

export function matchesCatalogQuery(item, qText) {
  let remaining = String(qText || '').toLowerCase().trim();
  if (!remaining) return true;

  // 0. Exact person & record label tokens: dir:"Name" / cast:"Name" / label:"Name"
  let exactDir = null;
  let exactCast = null;
  let exactLabel = null;
  remaining = remaining.replace(/\bdir:"([^"]+)"/gi, (_, name) => { exactDir = name.trim().toLowerCase(); return ' '; });
  remaining = remaining.replace(/\bcast:"([^"]+)"/gi, (_, name) => { exactCast = name.trim().toLowerCase(); return ' '; });
  remaining = remaining.replace(/\blabel:"([^"]+)"/gi, (_, name) => { exactLabel = name.trim().toLowerCase(); return ' '; });

  if (exactLabel) {
    if (item.media_type !== 'audio') return false;
    const labelSet = new Set(String(item.countries || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean));
    if (!labelSet.has(exactLabel)) return false;
  }

  if (exactDir) {
    const dirSet = new Set(String(item.director || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean));
    if (item.detail_json && item.detail_json.includes('directorPeople')) {
      try {
        for (const p of (JSON.parse(item.detail_json).directorPeople || [])) {
          if (p?.name) dirSet.add(String(p.name).trim().toLowerCase());
        }
      } catch (_) {}
    }
    if (!dirSet.has(exactDir)) return false;
  }

  if (exactCast) {
    const castSet = new Set(String(item.cast_list || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean));
    if (item.detail_json && item.detail_json.includes('fullCast')) {
      try {
        for (const p of (JSON.parse(item.detail_json).fullCast || [])) {
          if (p?.name) castSet.add(String(p.name).trim().toLowerCase());
        }
      } catch (_) {}
    }
    if (item.episodes_json && item.episodes_json.includes('guest_stars')) {
      try {
        for (const ep of JSON.parse(item.episodes_json)) {
          for (const g of (ep.guest_stars || [])) {
            if (g?.name) castSet.add(String(g.name).trim().toLowerCase());
          }
        }
      } catch (_) {}
    }
    if (!castSet.has(exactCast)) return false;
  }

  // 1. Bracketed tag sets: [tag1, tag2, ...]
  const requiredTags = [];
  remaining = remaining.replace(/\[([^\]]+)\]/g, (_, inner) => {
    for (const rawTag of inner.split(',')) {
      const t = rawTag.trim();
      if (t) requiredTags.push(t);
    }
    return ' ';
  });

  if (requiredTags.length > 0) {
    const itemTags = [item.tags, item.tmdb_keywords, item.imdb_keywords, item.genres]
      .filter(Boolean)
      .join(',')
      .toLowerCase()
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    if (!requiredTags.every(req => itemTags.includes(req))) return false;
  }

  // 2. Year range (1970-1980) / 1972-1973 or single parenthesized year (1971)
  let yearMin = null;
  let yearMax = null;
  remaining = remaining.replace(/\(\s*((?:19|20)\d{2})(?:\s*[-–]\s*((?:19|20)\d{2}))?\s*\)/g, (_, y1, y2) => {
    const a = Number(y1);
    const b = y2 ? Number(y2) : a;
    yearMin = Math.min(a, b);
    yearMax = Math.max(a, b);
    return ' ';
  });
  if (yearMin === null) {
    remaining = remaining.replace(/\b((?:19|20)\d{2})\s*[-–]\s*((?:19|20)\d{2})\b/g, (_, y1, y2) => {
      const a = Number(y1);
      const b = Number(y2);
      yearMin = Math.min(a, b);
      yearMax = Math.max(a, b);
      return ' ';
    });
  }

  if (yearMin !== null && yearMax !== null) {
    const y = Number(item.year) || 0;
    if (!y || y < yearMin || y > yearMax) return false;
  }

  // 3. Remaining free text
  const textQuery = remaining.replace(/\s+/g, ' ').trim();
  if (!textQuery) return true;

  const hasStructuredConstraint = Boolean(exactDir || exactCast || exactLabel) || requiredTags.length > 0 || (yearMin !== null && yearMax !== null);
  if (hasStructuredConstraint) {
    let altText = '';
    if (item.detail_json && item.detail_json.includes('altTitles')) {
      try { altText = (JSON.parse(item.detail_json).altTitles || []).map(a => a.title).join(', '); } catch (_) {}
    }
    return fuzzyTextIncludes(item.title, textQuery) || (altText && fuzzyTextIncludes(altText, textQuery));
  }

  let epGuestText = '';
  let trackNamesText = '';
  if (item.episodes_json) {
    try {
      const eps = JSON.parse(item.episodes_json);
      if (item.media_type === 'audio') {
        trackNamesText = eps.map(t => t.name).filter(Boolean).join(', ');
      } else if (item.episodes_json.includes('guest_stars')) {
        epGuestText = eps.flatMap(ep => (ep.guest_stars || []).map(g => g.name)).join(', ');
      }
    } catch (_) {}
  }
  return [
    item.title,
    item.director,
    item.cast_list,
    item.media_type === 'audio' ? item.countries : '',
    epGuestText,
    trackNamesText
  ].some(v => fuzzyTextIncludes(v, textQuery));
}

export function inferAudioQuality(audioFiles = []) {
  const names = (Array.isArray(audioFiles) ? audioFiles : []).map(f => String(typeof f === 'string' ? f : f?.name || '').toLowerCase());
  if (names.some(n => n.endsWith('.flac'))) return 'FLAC';
  if (names.some(n => n.endsWith('.alac'))) return 'ALAC';
  if (names.some(n => n.endsWith('.wav'))) return 'WAV';
  if (names.some(n => n.endsWith('.aiff') || n.endsWith('.aif'))) return 'AIFF';
  if (names.some(n => n.endsWith('.wv'))) return 'WavPack';
  if (names.some(n => n.endsWith('.ape'))) return 'APE';
  if (names.some(n => n.endsWith('.opus'))) return 'OPUS';
  if (names.some(n => n.endsWith('.ogg'))) return 'OGG';
  if (names.some(n => n.endsWith('.m4a') || n.endsWith('.aac'))) return 'AAC';
  if (names.some(n => n.endsWith('.mp3'))) return 'MP3';
  return '';
}

export function fixMojibake(text) {
  return String(text || '')
    .replace(/\u00C2([\u0080-\u00BF\u2018-\u201F\u2013\u2014\u2026])/g, '$1')
    .replace(/\u00E2\u0080\u0099/g, '\u2019')
    .replace(/\u00E2\u0080\u0098/g, '\u2018')
    .replace(/\u00E2\u0080\u009C/g, '\u201C')
    .replace(/\u00E2\u0080\u009D/g, '\u201D')
    .replace(/\u00E2\u0080\u0093/g, '\u2013')
    .replace(/\u00E2\u0080\u0094/g, '\u2014')
    .replace(/['\u2019]['\u2019]+/g, '\u2019');
}

function stripDecorativeSymbols(text) {
  return fixMojibake(text)
    .replace(/[\p{Extended_Pictographic}\p{So}\uFE0E\uFE0F]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseAudioFolderName(folderName, audioFiles = []) {
  let raw = String(folderName || '').trim();
  const mbidMatch = raw.match(/\[mbid-([0-9a-f-]{36})\]/i);
  const mbid = mbidMatch ? mbidMatch.at(1).toLowerCase() : '';
  let quality = '';
  let bracketArtist = '';
  const editionNotes = [];
  for (const m of raw.matchAll(/\[([^\]]+)\]/g)) {
    const inner = m.at(1).trim();
    if (/^mbid-/i.test(inner)) continue;
    if (/\b(flac|alac|wav|aiff|mp3|320|v0|v2|aac|ogg|opus|24-?bit|16-?bit)\b/i.test(inner)) {
      if (!quality) quality = inner;
    } else if (/\b(remaster|deluxe|anniversary|expanded|edition|remix|bonus|mono|stereo|reissue|special|collector|box\s*set)\b/i.test(inner)) {
      editionNotes.push(inner);
    } else if (!bracketArtist) {
      bracketArtist = inner;
    }
  }
  let cleaned = raw.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!quality) {
    const inlineQ = cleaned.match(/\b(mp3\s*320\s*kbps|320\s*kbps|mp3\s*v0|flac|alac|wav|aiff|opus|ogg|aac)\b/i);
    if (inlineQ) {
      quality = inlineQ.at(1).replace(/\s+/g, ' ').trim();
      cleaned = cleaned.replace(inlineQ.at(0), ' ').replace(/\s+/g, ' ').trim();
    }
  }
  if (!quality) quality = inferAudioQuality(audioFiles);
  let editionYear = '';
  cleaned = cleaned.replace(/\(\s*((?:19|20)\d{2})\s+(remaster(?:ed)?|remix|reissue|edition|deluxe|anniversary|expanded)[^)]*\)/gi, (_, y, kind) => {
    editionYear = y;
    editionNotes.push(`${y} ${kind}`.trim());
    return ' ';
  }).replace(/\s+/g, ' ').trim();
  cleaned = cleaned.replace(/\(\s*(remaster(?:ed)?|deluxe(?:\s+edition)?|expanded(?:\s+edition)?|anniversary(?:\s+edition)?|bonus\s+tracks?|reissue|mono|stereo)\s*\)/gi, (_, note) => {
    editionNotes.push(note.trim());
    return ' ';
  }).replace(/\s+/g, ' ').trim();

  let year = '', artist = '', title = cleaned;
  const canonical = cleaned.match(/^((?:19|20)\d{2})\s+-\s+(.+?)\s+-\s+(.+)$/);
  if (canonical) {
    year = canonical.at(1); artist = canonical.at(2).trim(); title = canonical.at(3).trim();
  } else {
    const leadYear = cleaned.match(/^\(\s*((?:19|20)\d{2})\s*\)\s*(.+?)\s+-\s+(.+)$/);
    if (leadYear) {
      year = leadYear.at(1); artist = leadYear.at(2).trim(); title = leadYear.at(3).trim();
    } else {
      const ayt = cleaned.match(/^(.+?)\s+-\s+\(?((?:19|20)\d{2})\)?\s*(?:-\s*)?(.+)$/);
      if (ayt) { artist = ayt.at(1).trim(); year = ayt.at(2); title = ayt.at(3).trim(); }
      else {
        const yp = cleaned.match(/\(\s*((?:19|20)\d{2})\s*\)/);
        if (yp) { year = yp.at(1); cleaned = cleaned.replace(/\(\s*(?:19|20)\d{2}\s*\)/, '').trim(); }
        const parts = cleaned.split(/\s+-\s+/);
        if (parts.length >= 2) { artist = parts.at(0).trim(); title = parts.slice(1).join(' - ').trim(); }
        else { title = cleaned; }
      }
    }
  }
  return {
    title: title || folderName,
    year,
    edition_year: editionYear || year,
    edition: [...new Set(editionNotes)].join(', '),
    trackCount: Array.isArray(audioFiles) ? audioFiles.length : 0,
    director: artist || bracketArtist,
    quality,
    mbid,
    media_type: 'audio'
  };
}

export function buildRecordFolderName({ year = '', artist = '', title = '', quality = '', mbid = '' }) {
  const safe = (s) => String(s || '').replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim();
  const head = [safe(year), safe(artist), safe(title) || 'Untitled'].filter(Boolean).join(' - ');
  return `${head}${safe(quality) ? ` [${safe(quality)}]` : ''}${safe(mbid) ? ` [mbid-${safe(mbid).toLowerCase()}]` : ''}`;
}

let mbQueue = Promise.resolve();
let lastMbRequestAt = 0;
const mbResponseCache = new Map();
function mbFetchJson(url) {
  if (mbResponseCache.has(url)) {
    return Promise.resolve(mbResponseCache.get(url));
  }
  const task = async () => {
    if (mbResponseCache.has(url)) return mbResponseCache.get(url);
    for (let attempt = 0; attempt < 4; attempt++) {
      const wait = Math.max(0, 1050 - (Date.now() - lastMbRequestAt));
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
      const res = await tauriFetch(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          ...(typeof window !== 'undefined' && window.__TAURI_INTERNALS__ ? { 'User-Agent': 'GuppyMediaCatalog/1.0 ( guppy-catalog@localhost )' } : {})
        }
      });
      lastMbRequestAt = Date.now();
      if (res.status === 503 || res.status === 429) {
        await new Promise(r => setTimeout(r, 2000 * (attempt + 1)));
        continue;
      }
      if (!res.ok) throw new Error(`MusicBrainz HTTP ${res.status}`);
      const json = await res.json();
      mbResponseCache.set(url, json);
      return json;
    }
    throw new Error('MusicBrainz rate limit (HTTP 503) — try again in a moment');
  };
  const run = mbQueue.then(task, task);
  mbQueue = run.catch(() => {});
  return run;
}

export async function searchMusicBrainz(title, year = '', artist = '', limit = 8) {
  const cleanTitle = String(title || '').trim(), cleanArtist = String(artist || '').trim(), cleanYear = String(year || '').trim();
  if (!cleanTitle && !cleanArtist) return [];
  const escLucene = (s) => String(s || '').replace(/([+\-!(){}\[\]^"~*?:\\/])/g, '\\$1').trim();
  const buildQuery = (withArtist) => {
    const clauses = [];
    if (cleanTitle) clauses.push(`releasegroup:(${escLucene(cleanTitle)})`);
    if (withArtist && cleanArtist) clauses.push(`artist:(${escLucene(cleanArtist)})`);
    return clauses.join(' AND ');
  };
  const runQuery = async (qStr) => {
    const u = new URL(`${GUPPY_CONFIG.musicbrainzApiBase}/release-group/`);
    u.searchParams.set('query', qStr);
    u.searchParams.set('limit', String(Math.max(limit, 12)));
    u.searchParams.set('fmt', 'json');
    const data = await mbFetchJson(u.toString());
    return Array.isArray(data?.['release-groups']) ? data['release-groups'] : [];
  };
  let groups = await runQuery(buildQuery(true));
  if (groups.length === 0 && cleanTitle && cleanArtist) {
    groups = await runQuery(buildQuery(false));
  }
  const mapped = groups.map(rg => {
    const mbid = String(rg.id || '').toLowerCase();
    const artistName = (rg['artist-credit'] || []).map(ac => ac.name || ac.artist?.name || '').join(', ').trim();
    const relYear = String(rg['first-release-date'] || '').slice(0, 4);
    const genres = [rg['primary-type'] || '', ...(rg['secondary-types'] || []), ...(rg.tags || []).slice(0, 6).map(t => t.name)].filter(Boolean).join(', ');
    return {
      id: mbid, mbid, media_type: 'audio', title: rg.title || cleanTitle, year: relYear || '',
      director: artistName || cleanArtist, genres,
      tmdb_keywords: [...new Set([...(rg.genres || []).map(g => g.name), ...(rg.tags || []).slice(0, 10).map(t => t.name)].filter(t => t && !/^(album|ep|single)$/i.test(t.trim())))].join(', '),
      releases: Array.isArray(rg.releases) ? rg.releases : [],
      poster_url: mbid ? `${GUPPY_CONFIG.coverArtArchiveBase}/release-group/${mbid}/front-500` : '',
      overview: ''
    };
  });
  if (/^(?:19|20)\d{2}$/.test(cleanYear)) {
    mapped.sort((a, b) => (a.year === cleanYear ? 0 : 1) - (b.year === cleanYear ? 0 : 1));
  }
  return mapped.slice(0, limit);
}

const artistDiscogCache = new Map();

export async function fetchArtistDiscography(artistName, limit = 300) {
  const cleanArtist = String(artistName || '').replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleanArtist) return [];
  const cacheKey = cleanArtist.toLowerCase();
  if (artistDiscogCache.has(cacheKey)) return artistDiscogCache.get(cacheKey).slice(0, limit);
  const escLucene = (s) => String(s || '').replace(/([+\-!(){}\[\]^"~*?:\\/])/g, '\\$1').trim();
  const byKey = new Map();
  const addGroups = (groups = [], fallbackArtist = cleanArtist, defaultRole = '', sourceKind = 'main') => {
    for (const rg of groups) {
      const mbid = String(rg?.id || '').toLowerCase(), title = String(rg?.title || '').trim();
      if (!title) continue;
      const relDate = String(rg['first-release-date'] || ''), relYear = relDate.slice(0, 4);
      const key = mbid || `${title.toLowerCase()}|${relYear}`;
      const secTypes = Array.isArray(rg['secondary-types']) ? rg['secondary-types'] : [];
      const isComp = secTypes.some(t => /^compilation$/i.test(String(t || '').trim()));
      const category = isComp ? 'compilation' : (sourceKind === 'session' ? 'session' : 'main');
      const creditArtist = (rg['artist-credit'] || []).map(ac => ac.name || ac.artist?.name || '').join(', ').trim();
      const artistLabel = creditArtist || fallbackArtist || cleanArtist;
      const role = String(rg._role || defaultRole || '').trim();
      const existing = byKey.get(key);
      if (existing) {
        if (role && !existing.role) existing.role = role;
        if (creditArtist && existing.director === cleanArtist && creditArtist !== cleanArtist) existing.director = creditArtist;
        if (existing.record_category === 'session' && category !== 'session') existing.record_category = category;
        continue;
      }
      const genres = [rg['primary-type'] || '', ...secTypes, ...(rg.tags || []).slice(0, 6).map(t => t.name)].filter(Boolean).join(', ');
      byKey.set(key, {
        id: mbid || key, mbid, media_type: 'audio', record_category: category, title, year: relYear || '',
        release_date: relDate || (relYear ? `${relYear}-01-01` : ''),
        director: artistLabel, role, genres,
        tmdb_keywords: [...new Set([...(rg.genres || []).map(g => g.name), ...(rg.tags || []).slice(0, 10).map(t => t.name)].filter(t => t && !/^(album|ep|single)$/i.test(t.trim())))].join(', '),
        releases: Array.isArray(rg.releases) ? rg.releases : [],
        poster_url: mbid ? `${GUPPY_CONFIG.coverArtArchiveBase}/release-group/${mbid}/front-500` : '', overview: ''
      });
    }
  };
  const fetchArtistRgs = async (arid, max = 100) => {
    const u = new URL(`${GUPPY_CONFIG.musicbrainzApiBase}/release-group`, typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'https://musicbrainz.org');
    u.searchParams.set('artist', arid); u.searchParams.set('type', 'album|ep'); u.searchParams.set('limit', String(max)); u.searchParams.set('fmt', 'json');
    const d = await mbFetchJson(u.toString());
    return d?.['release-groups'] || [];
  };
  try {
    const u = new URL(`${GUPPY_CONFIG.musicbrainzApiBase}/artist/`, typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'https://musicbrainz.org');
    const nameTokens = cleanArtist.split(/\s+/).filter(Boolean).map(t => `artist:${escLucene(t)}`).join(' AND ');
    u.searchParams.set('query', nameTokens ? `artist:"${cleanArtist.replace(/"/g, '')}" OR (${nameTokens})` : `artist:"${cleanArtist.replace(/"/g, '')}"`);
    u.searchParams.set('limit', '5'); u.searchParams.set('fmt', 'json');
    const aData = await mbFetchJson(u.toString()), artists = aData?.artists || [], needle = cleanArtist.toLowerCase();
    const hit = artists.find(a => String(a.name || '').trim().toLowerCase() === needle) || artists.find(a => (a.aliases || []).some(al => String(al.name || '').trim().toLowerCase() === needle)) || null;
    if (hit?.id) {
      addGroups(await fetchArtistRgs(hit.id, 100), hit.name || cleanArtist, '', 'main');
      const relUrl = new URL(`${GUPPY_CONFIG.musicbrainzApiBase}/artist/${hit.id}`, typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'https://musicbrainz.org');
      relUrl.searchParams.set('inc', 'artist-rels+release-group-rels'); relUrl.searchParams.set('fmt', 'json');
      const fullArtist = await mbFetchJson(relUrl.toString()).catch(() => null), rels = fullArtist?.relations || [];
      const bandMap = new Map();
      for (const r of rels) {
        if (r.type === 'member of band' && r.direction === 'forward' && r.artist?.id) {
          const prev = bandMap.get(r.artist.id);
          bandMap.set(r.artist.id, { id: r.artist.id, name: r.artist.name || prev?.name || '', attrs: [...new Set([...(prev?.attrs || []), ...(r.attributes || []).filter(Boolean)])] });
        }
      }
      for (const band of bandMap.values()) {
        addGroups(await fetchArtistRgs(band.id, 100).catch(() => []), band.name, band.attrs.join(', '), 'main');
      }
      for (const r of rels) {
        const rg = r['release-group'];
        if (rg && /^(album|ep)$/i.test(rg['primary-type'] || '')) {
          const roleText = (r.attributes || []).join(', ') || (r.type && r.type !== 'artist' ? r.type : '');
          addGroups([{ ...rg, _role: roleText }], '', roleText, 'session');
        }
      }
      const recUrl = new URL(`${GUPPY_CONFIG.musicbrainzApiBase}/recording`, typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'https://musicbrainz.org');
      recUrl.searchParams.set('artist', hit.id); recUrl.searchParams.set('inc', 'release-groups+artist-rels'); recUrl.searchParams.set('limit', '100'); recUrl.searchParams.set('fmt', 'json');
      const recData = await mbFetchJson(recUrl.toString()).catch(() => null);
      for (const rec of (recData?.recordings || [])) {
        const sessionRoles = [...new Set((rec.relations || []).filter(r => r.artist?.id === hit.id).flatMap(r => (r.attributes?.length ? r.attributes : (r.type ? [r.type] : []))))].join(', ');
        addGroups((rec['release-groups'] || []).filter(rg => /^(album|ep)$/i.test(rg['primary-type'] || '')), '', sessionRoles, 'session');
      }
    }
  } catch (_) {}
  if (byKey.size === 0) {
    try {
      const fb = new URL(`${GUPPY_CONFIG.musicbrainzApiBase}/release-group/`, typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'https://musicbrainz.org');
      fb.searchParams.set('query', `artist:"${cleanArtist.replace(/"/g, '')}" AND (primarytype:album OR primarytype:ep)`);
      fb.searchParams.set('limit', '100'); fb.searchParams.set('fmt', 'json');
      addGroups((await mbFetchJson(fb.toString()))?.['release-groups'] || [], cleanArtist, '', 'main');
    } catch (_) {}
  }
  const finalResults = [...byKey.values()].sort((a, b) => String(b.release_date || b.year || '0000').localeCompare(String(a.release_date || a.year || '0000')));
  if (finalResults.length > 0) artistDiscogCache.set(cacheKey, finalResults);
  return finalResults.slice(0, limit);
}

const enrichedRecordCache = new Map();

export async function fetchAlbumWikipediaSummary(title, artist = '') {
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) return '';
  const cleanArtist = String(artist || '').split(',')[0].trim();
  const wikiHost = ['en', 'wikipedia', 'org'].join('.');
  const apiUrl = `https://${wikiHost}/${['w', 'api.php'].join('/')}`;
  const getJson = async (urlObj) => {
    for (const fn of [
      (u) => tauriFetch(u, { method: 'GET', headers: { Accept: 'application/json' } }),
      (u) => (typeof window !== 'undefined' && typeof window.fetch === 'function') ? window.fetch(u, { method: 'GET', headers: { Accept: 'application/json' } }) : Promise.reject()
    ]) {
      try {
        const r = await fn(urlObj.toString());
        if (r && r.ok) return await r.json();
      } catch (_) {}
    }
    return null;
  };

  const fetchExtract = async (pageTitle) => {
    const u = new URL(apiUrl);
    u.searchParams.set('action', 'query');
    u.searchParams.set('prop', 'extracts');
    u.searchParams.set('exintro', '1');
    u.searchParams.set('explaintext', '1');
    u.searchParams.set('redirects', '1');
    u.searchParams.set('titles', pageTitle);
    u.searchParams.set('format', 'json');
    u.searchParams.set('origin', '*');
    const d = await getJson(u);
    const page = Object.values(d?.query?.pages || {}).find(p => p && !p.missing && p.extract);
    const ex = String(page?.extract || '').replace(/\s+/g, ' ').trim();
    return (!ex || /may refer to:/i.test(ex.slice(0, 140))) ? '' : ex;
  };

  for (const pt of [...new Set([`${cleanTitle} (album)`, cleanTitle])]) {
    const ex = await fetchExtract(pt);
    if (!ex) continue;
    if (pt === cleanTitle && !/album|record|ep|soundtrack|mixtape|band|singer|musician/i.test(ex.slice(0, 320))) continue;
    return ex;
  }

  const su = new URL(apiUrl);
  su.searchParams.set('action', 'query');
  su.searchParams.set('list', 'search');
  const safeTitle = cleanTitle.replace(/"/g, '');
  const safeArtist = cleanArtist.replace(/"/g, '');
  su.searchParams.set('srsearch', safeArtist ? `"${safeTitle}" "${safeArtist}" album` : `"${safeTitle}" album`);
  su.searchParams.set('srlimit', '4');
  su.searchParams.set('format', 'json');
  su.searchParams.set('origin', '*');
  const sd = await getJson(su);
  for (const hit of (sd?.query?.search || [])) {
    if (!hit?.title) continue;
    const ex = await fetchExtract(hit.title);
    if (ex) return ex;
  }
  return '';
}

export function computeRecordRuntimeMinutes(tracks = []) {
  if (!Array.isArray(tracks) || tracks.length === 0) return '';
  let totalSec = 0;
  for (const t of tracks) {
    const parts = String(t?.runtime || '').split(':').map(Number);
    if (parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
      totalSec += parts[0] * 60 + parts[1];
    } else if (parts.length === 3 && Number.isFinite(parts[0]) && Number.isFinite(parts[1]) && Number.isFinite(parts[2])) {
      totalSec += parts[0] * 3600 + parts[1] * 60 + parts[2];
    }
  }
  return totalSec > 0 ? String(Math.max(1, Math.round(totalSec / 60))) : '';
}

export async function fetchEnrichedRecord(record) {
  const mbid = String(record?.mbid || record?.id || '').trim().toLowerCase();
  if (!mbid) return record;
  const cacheKey = `${mbid}::${Number(record?.trackCount) || 0}::${String(record?.edition || '').toLowerCase()}`;
  if (enrichedRecordCache.has(cacheKey)) {
    return { ...record, ...enrichedRecordCache.get(cacheKey) };
  }
  try {
    const wikiPromise = fetchAlbumWikipediaSummary(record.title || '', record.director || '');
    let rg = null;
    if (!Array.isArray(record.releases) || record.releases.length === 0 || !record.releases.some(r => Array.isArray(r.media) && r.media.length > 0)) {
      const u = new URL(`${GUPPY_CONFIG.musicbrainzApiBase}/release-group/${mbid}`);
      u.searchParams.set('inc', 'artists+releases+tags+genres');
      u.searchParams.set('fmt', 'json');
      rg = await mbFetchJson(u.toString());
    }
    const artistName = (rg?.['artist-credit'] || []).map(ac => ac.name || ac.artist?.name || '').join(', ').trim() || record.director || '';
    const origYear = String(rg?.['first-release-date'] || '').slice(0, 4) || record.year || '';
    const genres = rg
      ? [...new Set([...(rg.genres || []).map(g => g.name), ...(rg.tags || []).map(t => t.name)].filter(n => n && !/^(album|ep|single|seen live)$/i.test(n.trim())).slice(0, 3))].join(', ')
      : (record.genres || '');
    const targetCount = Number(record.trackCount) || 0;
    const edHint = String(record.edition || '').toLowerCase();
    const rawReleases = rg?.releases || record.releases || [];
    const releases = rawReleases.slice().sort((a, b) => {
      const aTracks = (a.media || []).reduce((s, m) => s + (Number(m['track-count']) || 0), 0);
      const bTracks = (b.media || []).reduce((s, m) => s + (Number(m['track-count']) || 0), 0);
      if (targetCount > 0) {
        const aDiff = aTracks > 0 ? Math.abs(aTracks - targetCount) : 999;
        const bDiff = bTracks > 0 ? Math.abs(bTracks - targetCount) : 999;
        if (aDiff !== bDiff) return aDiff - bDiff;
      }
      if (edHint) {
        const aMatch = String(a.disambiguation || '').toLowerCase().includes(edHint) ? 0 : 1;
        const bMatch = String(b.disambiguation || '').toLowerCase().includes(edHint) ? 0 : 1;
        if (aMatch !== bMatch) return aMatch - bMatch;
      }
      const aOff = String(a.status || '').toLowerCase() === 'official' ? 0 : 1;
      const bOff = String(b.status || '').toLowerCase() === 'official' ? 0 : 1;
      if (aOff !== bOff) return aOff - bOff;
      const aScore = (a.barcode ? 0 : 2) + (a.country === 'US' || a.country === 'GB' ? 0 : 1);
      const bScore = (b.barcode ? 0 : 2) + (b.country === 'US' || b.country === 'GB' ? 0 : 1);
      if (aScore !== bScore) return aScore - bScore;
      return String(a.date || '9999').localeCompare(String(b.date || '9999'));
    });
    const chosen = releases.at(0);
    const chosenYear = String(chosen?.date || '').slice(0, 4) || record.edition_year || origYear;
    const chosenEdition = [record.edition, chosen?.disambiguation].filter(Boolean).filter((v, i, arr) => arr.indexOf(v) === i).join(' · ');
    let tracks = [];
    let recordLabel = record.countries || '';
    const creditRoleMap = new Map();
    if (chosen?.id) {
      const ru = new URL(`${GUPPY_CONFIG.musicbrainzApiBase}/release/${chosen.id}`);
      ru.searchParams.set('inc', 'recordings+labels+artist-rels+recording-level-rels'); ru.searchParams.set('fmt', 'json');
      const rd = await mbFetchJson(ru.toString()).catch(() => null);
      const labels = [...new Set((rd?.['label-info'] || []).map(li => li?.label?.name).filter(n => n && !/^\[no label\]$/i.test(n)))];
      if (labels.length > 0) recordLabel = labels.join(', ');
      if (!recordLabel && releases.length > 1) {
        for (const altRel of releases.slice(1, 4)) {
          if (!altRel?.id) continue;
          const aru = new URL(`${GUPPY_CONFIG.musicbrainzApiBase}/release/${altRel.id}`);
          aru.searchParams.set('inc', 'labels+artist-rels+recording-level-rels');
          aru.searchParams.set('fmt', 'json');
          const ard = await mbFetchJson(aru.toString()).catch(() => null);
          const altLabels = [...new Set((ard?.['label-info'] || []).map(li => li?.label?.name).filter(n => n && !/^\[no label\]$/i.test(n)))];
          if (altLabels.length > 0) {
            recordLabel = altLabels.join(', ');
            for (const rel of (ard?.relations || [])) addCredit(rel);
            for (const m of (ard?.media || [])) {
              for (const tr of (m.tracks || [])) {
                for (const rel of (tr?.recording?.relations || [])) addCredit(rel);
              }
            }
            break;
          }
        }
      }
      const addCredit = (rel) => {
        const personName = rel?.artist?.name || '';
        if (!personName) return;
        const attrs = Array.isArray(rel.attributes) && rel.attributes.length > 0 ? rel.attributes.join(', ') : '';
        const role = attrs || rel.type || '';
        if (!creditRoleMap.has(personName)) creditRoleMap.set(personName, new Set());
        if (role) creditRoleMap.get(personName).add(role);
      };
      for (const rel of (rd?.relations || [])) addCredit(rel);
      let idx = 0;
      for (const m of (rd?.media || [])) {
        for (const tr of (m.tracks || [])) {
          idx += 1;
          for (const rel of (tr?.recording?.relations || [])) addCredit(rel);
          const ms = Number(tr.length) || 0;
          tracks.push({ episode_number: idx, season_number: Number(m.position) || 1, name: tr.title || `Track ${idx}`, runtime: ms ? `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}` : '', file_name: '', watch_status: '' });
        }
      }
    }
    const wikiSummary = (await wikiPromise) || (rg?.title && rg.title !== record.title ? await fetchAlbumWikipediaSummary(rg.title, artistName) : '');
    const editionNote = chosenYear && origYear && chosenYear !== origYear
      ? `Original: ${origYear} · Edition: ${chosenYear}${chosenEdition ? ` (${chosenEdition})` : ''}`
      : (chosenEdition ? `Edition: ${chosenEdition}` : '');
    const cleanPrev = /^Album(?:\s*·\s*Original:\s*\d{4})?$/i.test(String(record.overview || '').trim()) ? '' : String(record.overview || '').trim();
    const finalOverview = [wikiSummary || cleanPrev, editionNote].filter(Boolean).join(' — ');
    const totalRuntime = computeRecordRuntimeMinutes(tracks) || record.runtime || '';
    const result = {
      ...record,
      mbid,
      media_type: 'audio',
      title: rg?.title || record.title || '',
      year: origYear,
      edition_year: chosenYear,
      edition: chosenEdition,
      director: artistName,
      genres,
      tmdb_keywords: rg ? [...new Set([...(rg.genres || []).map(g => g.name), ...(rg.tags || []).slice(0, 12).map(t => t.name)].filter(t => t && !/^(album|ep|single)$/i.test(t.trim())))].join(', ') : (record.tmdb_keywords || ''),
      poster_url: `${GUPPY_CONFIG.coverArtArchiveBase}/release-group/${mbid}/front-500`,
      runtime: totalRuntime,
      countries: recordLabel,
      detail_json: creditRoleMap.size > 0
        ? JSON.stringify({ fullCrew: [...creditRoleMap.entries()].map(([name, roles]) => ({ id: null, name, job: [...roles].join(', ') })) })
        : (record.detail_json || ''),
      overview: finalOverview,
      episodes: tracks
    };
    enrichedRecordCache.set(cacheKey, result);
    return result;
  } catch (_) { return { ...record, mbid, media_type: 'audio' }; }
}

export function buildTrackFileName({ discNumber = 1, multiDisc = false, trackNumber = 1, title = '', ext = '' }) {
  const safeTitle = stripDecorativeSymbols(title)
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim() || `Track ${trackNumber}`;
  const tPad = String(Number(trackNumber) || 1).padStart(2, '0');
  const prefix = multiDisc ? `${Number(discNumber) || 1}-${tPad}` : tPad;
  const cleanExt = ext ? (ext.startsWith('.') ? ext.toLowerCase() : `.${ext.toLowerCase()}`) : '';
  return `${prefix} - ${safeTitle}${cleanExt}`;
}

export async function inferAudioFolder(fullPath, folderName) {
  const audioFiles = [];
  const entries = await readDir(fullPath).catch(() => []);
  for (const e of entries) {
    if (!e?.name || e.name.startsWith('.')) continue;
    if (e.isFile) {
      const ext = e.name.split('.').pop()?.toLowerCase() || '';
      if (AUDIO_EXTS.has(ext)) audioFiles.push({ name: e.name });
    } else if (e.isDirectory && /^(?:disc|cd|disk)\s*\d+/i.test(e.name.trim())) {
      const subEntries = await readDir(`${fullPath}/${e.name}`).catch(() => []);
      for (const se of subEntries) {
        if (se?.isFile && !se.name.startsWith('.')) {
          const ext = se.name.split('.').pop()?.toLowerCase() || '';
          if (AUDIO_EXTS.has(ext)) audioFiles.push({ name: `${e.name}/${se.name}` });
        }
      }
    }
  }
  audioFiles.sort((a, b) => a.name.localeCompare(b.name));
  const parsed = parseAudioFolderName(folderName, audioFiles.map(f => f.name));
  return { ...parsed, files: audioFiles };
}

export async function saveRecordToLibrary(item, entry) {
  const db = await initDb();
  const enriched = (entry.mbid && (!Array.isArray(entry.episodes) || entry.episodes.length === 0)) ? await fetchEnrichedRecord(entry) : entry;
  const folderName = buildRecordFolderName({ year: enriched.year, artist: enriched.director, title: enriched.title, quality: enriched.quality, mbid: enriched.mbid });
  await mkdir(RECORDS_ROOT, { recursive: true }).catch(() => {});
  const destFolder = `${RECORDS_ROOT}/${folderName}`;
  if (item?.sourcePath && item.sourcePath !== destFolder) await rename(item.sourcePath, destFolder);
  else await mkdir(destFolder, { recursive: true }).catch(() => {});

  const diskFiles = (item?.files || []).map(f => f.name);
  let tracks = Array.isArray(enriched.episodes) && enriched.episodes.length > 0
    ? enriched.episodes.map((t, idx) => ({ ...t, file_name: diskFiles[idx] || t.file_name || '' }))
    : diskFiles.map((fn, idx) => ({
        episode_number: idx + 1,
        season_number: 1,
        name: stripDecorativeSymbols(fn.replace(/^.*\//, '').replace(/\.[^.]+$/, '').replace(/^\d+[\s._-]+/, '')),
        runtime: '',
        file_name: fn,
        watch_status: ''
      }));

  const multiDisc = tracks.some(t => Number(t.season_number) > 1);
  for (let idx = 0; idx < tracks.length; idx++) {
    const tr = tracks.at(idx);
    const oldRel = tr?.file_name || diskFiles.at(idx) || '';
    if (!oldRel) continue;
    const dotIdx = oldRel.lastIndexOf('.');
    const ext = dotIdx >= 0 ? oldRel.slice(dotIdx) : '';
    const newName = buildTrackFileName({
      discNumber: tr.season_number || 1,
      multiDisc,
      trackNumber: tr.episode_number || idx + 1,
      title: tr.name,
      ext
    });
    if (oldRel !== newName) {
      await rename(`${destFolder}/${oldRel}`, `${destFolder}/${newName}`).catch(() => {});
    }
    tracks[idx] = { ...tr, file_name: newName };
  }

  await db.execute("ALTER TABLE wishlist_videos ADD COLUMN mbid TEXT DEFAULT ''").catch(() => {});
  await db.execute("ALTER TABLE wishlist_videos ADD COLUMN collected_at TEXT DEFAULT ''").catch(() => {});
  await db.execute("ALTER TABLE wishlist_videos ADD COLUMN tmdb_keywords TEXT DEFAULT ''").catch(() => {});
  const recRuntime = computeRecordRuntimeMinutes(tracks) || String(enriched.runtime || '');
  const nowStr = new Date().toISOString().slice(0, 19).replace('T', ' ');
  await db.execute(
    `INSERT OR REPLACE INTO wishlist_videos (folder_name, title, year, quality, imdb_id, mbid, poster_url, director, cast_list, overview, status, tags, clips, runtime, countries, watch_status, media_type, episodes_json, genres, tmdb_keywords, collected_at) VALUES (?, ?, ?, ?, '', ?, ?, ?, '', ?, 'owned', ?, '', ?, ?, ?, 'audio', ?, ?, ?, ?)`,
    [folderName, enriched.title || '', Number(enriched.year) || 0, enriched.quality || '', enriched.mbid || '', enriched.poster_url || '', enriched.director || '', enriched.overview || '', enriched.tags || 'record', recRuntime, enriched.countries || '', enriched.watch_status || '', JSON.stringify(tracks), enriched.genres || '', enriched.tmdb_keywords || '', nowStr]
  );
  try { await writeJellyfinSidecars(destFolder, { ...enriched, media_type: 'audio', folder_name: folderName }); } catch (_) {}
  return await logActivity('Added Record', enriched.title || '', [enriched.director, enriched.year].filter(Boolean).join(' · '));
}

export async function saveWantedRecord(record) {
  const db = await initDb();
  const enriched = (record.mbid && (!Array.isArray(record.episodes) || record.episodes.length === 0)) ? await fetchEnrichedRecord(record) : record;
  const folderName = buildRecordFolderName({ year: enriched.year, artist: enriched.director, title: enriched.title, quality: enriched.quality, mbid: enriched.mbid });
  await db.execute("ALTER TABLE wishlist_videos ADD COLUMN mbid TEXT DEFAULT ''").catch(() => {});
  await db.execute("ALTER TABLE wishlist_videos ADD COLUMN tmdb_keywords TEXT DEFAULT ''").catch(() => {});
  const wantedRuntime = computeRecordRuntimeMinutes(enriched.episodes) || String(enriched.runtime || '');
  await db.execute(
    `INSERT OR REPLACE INTO wishlist_videos (folder_name, title, year, quality, imdb_id, mbid, poster_url, director, cast_list, overview, status, tags, clips, runtime, countries, watch_status, media_type, episodes_json, genres, tmdb_keywords) VALUES (?, ?, ?, ?, '', ?, ?, ?, '', ?, 'wanted', ?, '', ?, '', '', 'audio', ?, ?, ?)`,
    [folderName, enriched.title || '', Number(enriched.year) || 0, enriched.quality || '', enriched.mbid || '', enriched.poster_url || '', enriched.director || '', enriched.overview || '', enriched.tags || 'record', wantedRuntime, JSON.stringify(enriched.episodes || []), enriched.genres || '', enriched.tmdb_keywords || '']
  );
  const createdRows = await db.select(`SELECT * FROM wishlist_videos WHERE folder_name = ?`, [folderName]);
  const created = createdRows.at(0);
  const undoPayload = created ? { type: 'delete-created-entry', entry_id: created.id, folder_name: folderName, expectedEntry: created } : null;
  return await logActivity('Added Wanted Record', enriched.title || '', [enriched.director, enriched.year].filter(Boolean).join(' · '), undoPayload);
}
