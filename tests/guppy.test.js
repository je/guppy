import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { compile } from 'svelte/compiler';
import { createServer } from 'vite';
import { runDbMigrations } from '../src/lib/dbMigrations.js';

const vite = await createServer({
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'silent'
});

const store = await vite.ssrLoadModule('/src/lib/guppyStore.js');
const importDiscovery = await vite.ssrLoadModule('/src/lib/importDiscovery.js');
const libraryScan = await vite.ssrLoadModule('/src/lib/libraryScan.js');

test.after(async () => {
  await vite.close();
});

function createTestDatabase() {
  const sqlite = new DatabaseSync(':memory:');
  return {
    sqlite,
    db: {
      execute: async (sql, params = []) => sqlite.prepare(sql).run(...params),
      select: async (sql, params = []) => sqlite.prepare(sql).all(...params)
    }
  };
}

test('database migrations initialize the current schema on an empty database', async () => {
  const { sqlite, db } = createTestDatabase();
  await runDbMigrations(db);

  const videoColumns = sqlite.prepare("SELECT name FROM pragma_table_info('wishlist_videos')").all().map(row => row.name);
  const activityColumns = sqlite.prepare("SELECT name FROM pragma_table_info('activity_log')").all().map(row => row.name);
  assert.ok(videoColumns.includes('imdb_id'));
  assert.ok(videoColumns.includes('imdb_id_source'));
  assert.ok(videoColumns.includes('genres'));
  assert.ok(activityColumns.includes('undo_payload'));
  sqlite.close();
});

test('database migrations upgrade legacy tables, preserve rows, and run idempotently', async () => {
  const { sqlite, db } = createTestDatabase();
  sqlite.exec(`
    CREATE TABLE wishlist_videos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      folder_name TEXT UNIQUE,
      title TEXT,
      year INTEGER
    );
    INSERT INTO wishlist_videos (folder_name, title, year)
      VALUES ('1971 - Cannon Fodder [imdbid-tt37545848]', 'Cannon Fodder', 1971);
    CREATE TABLE activity_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT,
      action TEXT,
      title TEXT,
      detail TEXT
    );
  `);

  await runDbMigrations(db);
  await runDbMigrations(db);

  const title = sqlite.prepare('SELECT title, year, imdb_id, imdb_id_source FROM wishlist_videos').get();
  const videoColumns = sqlite.prepare("SELECT name FROM pragma_table_info('wishlist_videos')").all().map(row => row.name);
  const activityColumns = sqlite.prepare("SELECT name FROM pragma_table_info('activity_log')").all().map(row => row.name);
  const versions = sqlite.prepare('SELECT version FROM schema_migrations').all();
  assert.equal(title.title, 'Cannon Fodder');
  assert.equal(title.year, 1971);
  assert.equal(title.imdb_id, 'tt37545848');
  assert.equal(title.imdb_id_source, 'folder-name');
  assert.ok(videoColumns.includes('imdb_id'));
  assert.ok(videoColumns.includes('imdb_id_source'));
  assert.ok(videoColumns.includes('episodes_json'));
  assert.ok(activityColumns.includes('undo_payload'));
  assert.ok(videoColumns.includes('mbid'));
  assert.equal(versions.length, 6);
  assert.deepEqual(versions.map(row => row.version), Array.from({ length: 6 }, (_, i) => i + 1));
  sqlite.close();
});

test('database migration errors are reported and not recorded as applied', async () => {
  const { sqlite, db } = createTestDatabase();
  const failingDb = {
    ...db,
    execute: async (sql, params = []) => {
      if (sql.includes('CREATE TABLE IF NOT EXISTS activity_log')) {
        throw new Error('simulated migration failure');
      }
      return db.execute(sql, params);
    }
  };

  await assert.rejects(
    runDbMigrations(failingDb),
    /Database migration 1 \(baseline-catalog-schema\) failed: simulated migration failure/
  );
  assert.equal(sqlite.prepare('SELECT version FROM schema_migrations').all().length, 0);
  sqlite.close();
});

test('library scan reconciles local TV folders and reports movie orphans with their roots', async () => {
  const roots = { movies: '/movies', media: '/media', tv: '/tv' };
  const entries = {
    '/movies': [
      { name: 'Known', isDirectory: true },
      { name: 'New Movie', isDirectory: true },
      { name: '.hidden', isDirectory: true },
      { name: 'deleted', isDirectory: true },
      { name: 'not-a-folder.mkv', isDirectory: false }
    ],
    '/media': [
      { name: 'New Movie', isDirectory: true },
      { name: 'Art Movie', isDirectory: true }
    ],
    '/tv': [
      { name: 'Series', isDirectory: true },
      { name: 'deleted', isDirectory: true }
    ]
  };
  let selectCount = 0;
  let reconcileCount = 0;
  const snapshot = await libraryScan.scanLibrary({
    initDb: async () => ({
      select: async () => {
        selectCount += 1;
        return selectCount === 1
          ? [{ folder_name: 'Before reconciliation' }]
          : [{ folder_name: 'Known' }, { folder_name: 'Series' }];
      }
    }),
    readDir: async path => entries[path],
    roots,
    isRemote: false,
    reconcileTvEpisodesOnDisk: async () => { reconcileCount += 1; }
  });

  assert.equal(selectCount, 2);
  assert.equal(reconcileCount, 1);
  assert.deepEqual(snapshot.databaseEntries, [{ folder_name: 'Known' }, { folder_name: 'Series' }]);
  assert.deepEqual(snapshot.diskFolders, ['Art Movie', 'Known', 'New Movie', 'Series']);
  assert.deepEqual(snapshot.orphans, ['Art Movie', 'New Movie']);
  assert.deepEqual(snapshot.orphanRoots, {
    'Art Movie': roots.media,
    'New Movie': roots.movies
  });
});

test('remote library scan skips local media roots and TV reconciliation', async () => {
  const roots = { movies: '/movies', media: '/media', tv: '/tv' };
  const snapshot = await libraryScan.scanLibrary({
    initDb: async () => ({ select: async () => [{ folder_name: 'Present' }] }),
    readDir: async path => {
      if (path === roots.movies) return [{ name: 'Present', isDirectory: true }];
      if (path === roots.tv) return [{ name: 'Series', isDirectory: true }];
      assert.fail(`Unexpected folder scan: ${path}`);
    },
    roots,
    isRemote: true,
    reconcileTvEpisodesOnDisk: async () => assert.fail('Remote scan should not reconcile local episodes')
  });

  assert.deepEqual(snapshot.diskFolders, ['Present', 'Series']);
  assert.deepEqual(snapshot.orphans, []);
  assert.deepEqual(snapshot.orphanRoots, {});
});

test('inferMetadata parses release codes, bare 1080 resolution, and year', () => {
  const res = store.inferMetadata('Blondes Have More Fun RET_BHMF_1080_1979.mp4');
  assert.equal(res.title, 'Blondes Have More Fun');
  assert.equal(res.year, '1979');
  assert.equal(res.quality, '1080p');

  const res2 = store.inferMetadata('2001 - A Space Odyssey (1968) [1080p] [imdbid-tt0062622].mkv');
  assert.equal(res2.year, '2001');
  assert.equal(res2.quality, '1080p');
  assert.equal(res2.imdb_id, 'tt0062622');
  assert.equal(res2.imdb_id_source, 'folder-name');
});

test('computeSeasonWatchStatus rolls up episode watch states', () => {
  assert.equal(store.computeSeasonWatchStatus([]), '');
  assert.equal(store.computeSeasonWatchStatus([{ watch_status: '' }, { watch_status: '' }]), '');
  assert.equal(store.computeSeasonWatchStatus([{ watch_status: 'liked' }, { watch_status: 'liked' }]), 'liked');
  assert.equal(store.computeSeasonWatchStatus([{ watch_status: 'liked' }, { watch_status: '' }]), 'unfinished');
  assert.equal(store.computeSeasonWatchStatus([{ watch_status: 'disliked' }, { watch_status: 'disliked' }]), 'disliked');
});

test('TV metadata updates retain episode files, watch states, tags, and clips', () => {
  const previous = [
    { episode_number: 1, name: 'Old name', file_name: 'episode-1.mkv', watch_status: 'liked', tags: 'favorite', clips: 'intro' },
    { episode_number: 2, file_name: '', watch_status: '', tags: '', clips: '' }
  ];
  const fresh = [
    { episode_number: 1, name: 'Updated name', overview: 'New metadata' },
    { episode_number: 2, name: 'Second episode' },
    { episode_number: 3, name: 'New episode' }
  ];

  assert.deepEqual(store.mergeTvSeasonEpisodes(previous, fresh), [
    { ...fresh[0], file_name: 'episode-1.mkv', watch_status: 'liked', tags: 'favorite', clips: 'intro' },
    { ...fresh[1], file_name: '', watch_status: '', tags: '', clips: '' },
    { ...fresh[2], file_name: '', watch_status: '', tags: '', clips: '' }
  ]);
  assert.deepEqual(store.mergeTvSeasonEpisodes(previous, []), previous);
});

test('parseLooseTvFilename extracts show, season, and episode', () => {
  const ep = store.parseLooseTvFilename('Star Trek S01E05 The Enemy Within 1080p.mkv');
  assert.ok(ep);
  assert.equal(ep.season_number, 1);
  assert.equal(ep.episode_number, 5);
});

test('import discovery filters files, groups TV episodes, and preserves existing input edits', async () => {
  const root = '/media';
  const directories = {
    [root]: [
      { name: '.hidden.mkv', isDirectory: false },
      { name: 'notes.txt', isDirectory: false },
      { name: 'Nested', isDirectory: true },
      { name: 'Loose Show S01E01 Pilot.mkv', isDirectory: false },
      { name: 'Loose Show S01E02 Return.mkv', isDirectory: false },
      { name: 'Standalone.mkv', isDirectory: false }
    ],
    [`${root}/Nested`]: [
      { name: 'Nested Show S02E01 Premiere.mkv', isDirectory: false },
      { name: '.hidden.mkv', isDirectory: false }
    ]
  };
  const parseLooseTvFilename = (name) => {
    const match = name.match(/^(.*?) S(\d{2})E(\d{2})/i);
    if (!match) return null;
    return {
      title: match[1],
      year: '2024',
      season_number: Number(match[2]),
      normKey: `${match[1].toLowerCase().replaceAll(' ', '-')}-s${match[2]}`
    };
  };
  const result = await importDiscovery.discoverImportFolder(root, {
    'import:Standalone.mkv': { title: 'Manually edited title' }
  }, {
    readDir: async path => directories[path],
    videoExts: ['.mkv', '.mp4'],
    inferMetadata: name => ({ title: name }),
    inferFolder: async (_path, name) => ({ title: name }),
    parseLooseTvFilename
  });

  assert.deepEqual(result.items.map(item => item.key), [
    'import:tv:loose-show-s01',
    'import:Nested',
    'import:Standalone.mkv'
  ]);
  assert.equal(result.items[0].files.length, 2);
  assert.equal(result.items[0].sourcePath, `${root}/Loose Show S01E01 Pilot.mkv`);
  assert.deepEqual(result.items[1].files.map(file => file.name), ['Nested Show S02E01 Premiere.mkv']);
  assert.equal(result.inputs['import:tv:loose-show-s01'].media_type, 'tv');
  assert.equal(result.inputs['import:Nested'].season_number, 2);
  assert.equal(result.inputs['import:Standalone.mkv'].title, 'Manually edited title');
});

test('All Svelte components compile cleanly without syntax or template errors', () => {
  const components = [
    'src/lib/Icon.svelte',
    'src/lib/MovieDetailView.svelte',
    'src/lib/AuditorView.svelte',
    'src/lib/CollectionView.svelte',
    'src/lib/LoggedCard.svelte',
    'src/lib/MovieCard.svelte',
    'src/lib/SearchResultsView.svelte',
    'src/lib/PersonView.svelte',
    'src/routes/+page.svelte'
  ];
  for (const file of components) {
    const src = fs.readFileSync(file, 'utf8');
    const out = compile(src, { filename: file, generate: 'client' });
    assert.ok(out.js?.code, `Expected compiled output for ${file}`);
  }
});

test('Critical regressions stay guarded across components', () => {
  const md = fs.readFileSync('src/lib/MovieDetailView.svelte', 'utf8');
  assert.ok(md.includes('ownedEpCount ='), 'MovieDetailView must define ownedEpCount for TV seasons');
  assert.ok(md.includes('<Icon '), 'MovieDetailView must render shared <Icon>');

  const av = fs.readFileSync('src/lib/AuditorView.svelte', 'utf8');
  assert.ok(av.includes('loadActivityLog(activityLimit)'), 'AuditorView must pass activityLimit to loadActivityLog');
  assert.ok(!av.includes('targetKey.includes(k)'), 'AuditorView findLogEntry must not use loose substring matching');

  const cv = fs.readFileSync('src/lib/CollectionView.svelte', 'utf8');
  const storeSrc = fs.readFileSync('src/lib/guppyStore.js', 'utf8');
  assert.ok(cv.includes('matchesCatalogQuery') && storeSrc.includes('requiredTags'), 'CollectionView must support [tag1, tag2] multi-tag filter');
  assert.ok(cv.includes('matchesCatalogQuery') && storeSrc.includes('yearMin'), 'CollectionView must support YYYY-YYYY year range filter');
});

test('CollectionView imports fuzzyTextIncludes and has no undefined helpers', () => {
  const cv = fs.readFileSync('src/lib/CollectionView.svelte', 'utf8');
  const storeSrc = fs.readFileSync('src/lib/guppyStore.js', 'utf8');
  assert.ok(cv.includes('fuzzyTextIncludes') && cv.includes('matchesCatalogQuery'), 'CollectionView must import fuzzyTextIncludes and matchesCatalogQuery');
  assert.ok(storeSrc.includes('fuzzyTextIncludes(v, textQuery)'), 'matchesCatalogQuery must call fuzzyTextIncludes');
});

test('searchUniversal builds valid image.tmdb.org poster URLs and resolves missing IMDb IDs', async () => {
  const origWindow = globalThis.window;
  const mockFetch = async (url) => {
    const u = String(url);
    if (u.includes('/3/search/movie')) {
      return new Response(JSON.stringify({
        results: [{ id: 999111, title: 'Cannon Fodder', release_date: '2025-05-01', poster_path: '/cf.jpg', overview: 'Test' }]
      }), { status: 200 });
    }
    if (u.includes('/3/movie/999111')) {
      return new Response(JSON.stringify({
        id: 999111, title: 'Cannon Fodder', release_date: '2025-05-01', poster_path: '/cf.jpg', imdb_id: null, credits: { crew: [], cast: [] }
      }), { status: 200 });
    }
    if (u.includes('list=search')) {
      return new Response(JSON.stringify({
        query: { search: [{ title: 'Q123456' }] }
      }), { status: 200 });
    }
    if (u.includes('wbgetentities')) {
      return new Response(JSON.stringify({
        entities: { Q123456: { claims: { P345: [{ mainsnak: { datavalue: { value: 'tt37545848' } } }] } } }
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ results: [] }), { status: 200 });
  };
  globalThis.window = { fetch: mockFetch };
  try {
    const res = await store.searchUniversal('Cannon Fodder');
    assert.equal(res.movies.length, 1);
    assert.equal(res.movies.at(0).poster_url, ["https:/", "image.tmdb.org", "t", "p", "w300", "cf.jpg"].join("/"));
    assert.equal(res.movies.at(0).imdb_id, 'tt37545848');
  } finally {
    globalThis.window = origWindow;
  }
});

test('fetchEnrichedMovie resolves missing IMDb ID via IMDb suggestion first-letter bucket', async () => {
  const origWindow = globalThis.window;
  globalThis.window = {
    fetch: async (url) => {
      const u = String(url);
      if (u.includes('/3/movie/888222')) {
        return new Response(JSON.stringify({
          id: 888222, title: 'Cannon Fodder', release_date: '2025-05-01', poster_path: '/cf.jpg', imdb_id: null, credits: { crew: [], cast: [] }
        }), { status: 200 });
      }
      if (u.includes('/suggestion/c/Cannon%20Fodder.json')) {
        return new Response(JSON.stringify({
          d: [{ id: 'tt37545848', l: 'Cannon Fodder', y: 2025 }]
        }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }
  };
  try {
    const enriched = await store.fetchEnrichedMovie({ id: 888222, title: 'Cannon Fodder', release_date: '2025-05-01' });
    assert.equal(enriched.imdb_id, 'tt37545848');
  } finally {
    globalThis.window = origWindow;
  }
});

test('fetchEnrichedMovie prefers TMDB external IMDb ID for Cannon Fodder', async () => {
  const origWindow = globalThis.window;
  globalThis.window = {
    fetch: async (url) => {
      const u = String(url);
      if (u.includes('/3/movie/777333/external_ids')) {
        return new Response(JSON.stringify({ imdb_id: 'tt37545848' }), { status: 200 });
      }
      if (u.includes('/3/movie/777333')) {
        return new Response(JSON.stringify({
          id: 777333,
          title: 'Cannon Fodder',
          release_date: '1971-01-01',
          poster_path: '/cf71.jpg',
          imdb_id: null,
          external_ids: {},
          credits: { crew: [{ job: 'Director', name: 'Vera Neubauer' }], cast: [] }
        }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }
  };
  try {
    const enriched = await store.fetchEnrichedMovie({
      id: 777333,
      title: 'Cannon Fodder',
      release_date: '1971-01-01'
    });
    assert.equal(enriched.imdb_id, 'tt37545848');
    assert.equal(enriched.imdb_id_source, 'tmdb');
  } finally {
    globalThis.window = origWindow;
  }
});

test('fetchEnrichedMovie resolves the 1971 Cannon Fodder IMDb ID from the title-year suggestion', async () => {
  const origWindow = globalThis.window;
  const suggestionQueries = [];
  globalThis.window = {
    fetch: async (url) => {
      const u = String(url);
      if (u.includes('/3/movie/959521/external_ids')) {
        return new Response(JSON.stringify({ imdb_id: null }), { status: 200 });
      }
      if (u.includes('/3/movie/959521')) {
        return new Response(JSON.stringify({
          id: 959521,
          title: 'Cannon Fodder',
          release_date: '1971-01-01',
          imdb_id: null,
          external_ids: {},
          credits: { crew: [{ job: 'Director', name: 'Vera Neubauer' }], cast: [] }
        }), { status: 200 });
      }
      if (u.includes('/suggestion/')) {
        const query = decodeURIComponent(u.slice(u.lastIndexOf('/') + 1).replace(/\.json$/, ''));
        suggestionQueries.push(query);
        return new Response(JSON.stringify({
          d: query === 'Cannon Fodder 1971'
            ? [{ id: 'tt37545848', l: 'Cannon fodder', y: 1971 }]
            : []
        }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }
  };
  try {
    const enriched = await store.fetchEnrichedMovie({
      id: 959521,
      title: 'Cannon Fodder',
      release_date: '1971-01-01'
    });
    assert.equal(enriched.imdb_id, 'tt37545848');
    assert.equal(enriched.imdb_id_source, 'imdb-suggestion');
    assert.ok(suggestionQueries.includes('Cannon Fodder 1971'));
  } finally {
    globalThis.window = origWindow;
  }
});

test('IMDb fallback prefers an exact title and closest year over similar-title collisions', async () => {
  const origWindow = globalThis.window;
  globalThis.window = {
    fetch: async (url) => {
      const u = String(url);
      if (u.includes('/3/movie/959522/external_ids')) {
        return new Response(JSON.stringify({ imdb_id: null }), { status: 200 });
      }
      if (u.includes('/3/movie/959522')) {
        return new Response(JSON.stringify({
          id: 959522,
          title: 'Cannon Fodder',
          release_date: '1971-01-01',
          external_ids: {},
          credits: { crew: [{ job: 'Director', name: 'Vera Neubauer' }], cast: [] }
        }), { status: 200 });
      }
      if (u.includes('/suggestion/')) {
        return new Response(JSON.stringify({
          d: [
            { id: 'tt9000001', l: 'Cannon Fodder', y: 2018 },
            { id: 'tt9000002', l: 'Cannon Fodder: The Sequel', y: 1971 },
            { id: 'tt37545848', l: 'Cannon fodder', y: 1971 }
          ]
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ query: { search: [] } }), { status: 200 });
    }
  };
  try {
    const enriched = await store.fetchEnrichedMovie({
      id: 959522,
      title: 'Cannon Fodder',
      release_date: '1971-01-01'
    });
    assert.equal(enriched.imdb_id, 'tt37545848');
    assert.equal(enriched.imdb_id_source, 'imdb-suggestion');
  } finally {
    globalThis.window = origWindow;
  }
});

test('IMDb fallback distinguishes service failures from a successful no-match result', async () => {
  const origWindow = globalThis.window;
  const makeFetch = (fail) => async (url) => {
    const u = String(url);
    if (u.includes('/3/movie/959523/external_ids')) {
      return new Response(JSON.stringify({ imdb_id: null }), { status: 200 });
    }
    if (u.includes('/3/movie/959523')) {
      return new Response(JSON.stringify({
        id: 959523,
        title: 'Unknown Obscure Film',
        release_date: '1971-01-01',
        external_ids: {},
        credits: { crew: [], cast: [] }
      }), { status: 200 });
    }
    if (fail && (u.includes('/suggestion/') || u.includes('wikidata.org'))) {
      return new Response('unavailable', { status: 503 });
    }
    if (u.includes('/suggestion/')) return new Response(JSON.stringify({ d: [] }), { status: 200 });
    if (u.includes('wikidata.org')) return new Response(JSON.stringify({ query: { search: [] } }), { status: 200 });
    return new Response(JSON.stringify({}), { status: 200 });
  };

  try {
    globalThis.window = { fetch: makeFetch(false) };
    const noMatch = await store.fetchEnrichedMovie({
      id: 959523,
      title: 'Unknown Obscure Film',
      release_date: '1971-01-01'
    });
    assert.equal(noMatch.imdb_lookup_status, 'no_match');
    assert.equal(noMatch.imdb_lookup_error, '');

    globalThis.window = { fetch: makeFetch(true) };
    const failed = await store.fetchEnrichedMovie({
      id: 959523,
      title: 'Unknown Obscure Film',
      release_date: '1971-01-01'
    });
    assert.equal(failed.imdb_lookup_status, 'failed');
    assert.match(failed.imdb_lookup_error, /503/);
  } finally {
    globalThis.window = origWindow;
  }
});

test('TMDb bulk-search mode returns candidates without enriching each result', async () => {
  const origWindow = globalThis.window;
  const urls = [];
  globalThis.window = {
    fetch: async (url) => {
      urls.push(String(url));
      return new Response(JSON.stringify({
        results: [{
          id: 123,
          title: 'Fast Lookup',
          release_date: '2000-01-01',
          poster_path: '/poster.jpg',
          adult: false
        }]
      }), { status: 200 });
    }
  };
  try {
    const results = await store.searchTmdb('Fast Lookup', '2000', '', 8, { includeEnrichment: false });
    assert.equal(results.length, 1);
    assert.equal(results[0].title, 'Fast Lookup');
    assert.ok(urls.every(url => url.includes('/3/search/movie')));
    assert.equal(urls.length, 2);
  } finally {
    globalThis.window = origWindow;
  }
});

test('TV bulk-search mode skips per-show season detail requests', async () => {
  const origWindow = globalThis.window;
  const urls = [];
  globalThis.window = {
    fetch: async (url) => {
      urls.push(String(url));
      return new Response(JSON.stringify({
        results: [{ id: 456, name: 'Fast Show', first_air_date: '2020-01-01' }]
      }), { status: 200 });
    }
  };
  try {
    const results = await store.searchTmdbTv('Fast Show', '2020', { includeSeasonDetails: false });
    assert.equal(results.length, 1);
    assert.deepEqual(results[0].seasons, [1]);
    assert.equal(urls.length, 1);
    assert.ok(urls[0].includes('/3/search/tv'));
  } finally {
    globalThis.window = origWindow;
  }
});

test('Tauri HTTP capability allows IMDb suggestion and Wikidata fallback endpoints', () => {
  const capabilities = JSON.parse(fs.readFileSync('src-tauri/capabilities/default.json', 'utf8'));
  const http = capabilities.permissions.find(permission => permission.identifier === 'http:default');
  const allowedUrls = http.allow.map(entry => entry.url);
  assert.ok(allowedUrls.includes('https://v2.sg.media-imdb.com/**'));
  assert.ok(allowedUrls.includes('https://www.wikidata.org/**'));
});

test('searchUniversal enforces strict [adult] filtering and title + date range + keyword filtering', async () => {
  const origWindow = globalThis.window;
  globalThis.window = {
    fetch: async (url) => {
      const u = String(url);
      if (u.includes('/3/search/keyword')) {
        return new Response(JSON.stringify({ results: [{ id: 555, name: 'comedy' }] }), { status: 200 });
      }
      if (u.includes('/3/search/movie')) {
        return new Response(JSON.stringify({
          results: [
            { id: 101, title: 'Some Like It Hot', release_date: '1959-03-29', adult: false, poster_path: '/slih.jpg' },
            { id: 102, title: 'Some Adult Title', release_date: '1975-06-01', adult: true, poster_path: '/sat.jpg' },
            { id: 103, title: 'Some Later Comedy', release_date: '1962-04-10', adult: false, poster_path: '/slc.jpg' }
          ]
        }), { status: 200 });
      }
      if (u.includes('/3/movie/101/keywords')) {
        return new Response(JSON.stringify({ keywords: [{ id: 555, name: 'comedy' }] }), { status: 200 });
      }
      if (u.includes('/3/movie/103/keywords')) {
        return new Response(JSON.stringify({ keywords: [] }), { status: 200 });
      }
      if (u.includes('/3/movie/')) {
        return new Response(JSON.stringify({ id: 101, credits: { crew: [], cast: [] } }), { status: 200 });
      }
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }
  };
  try {
    const adultRes = await store.searchUniversal('some [adult]');
    assert.deepEqual(adultRes.movies.map(m => m.title), ['Some Adult Title']);

    const safeRes = await store.searchUniversal('some');
    assert.deepEqual(safeRes.movies.map(m => m.title), ['Some Like It Hot', 'Some Later Comedy']);

    const comboRes = await store.searchUniversal('some (1955-1965) [comedy]');
    assert.deepEqual(comboRes.movies.map(m => m.title), ['Some Like It Hot']);
  } finally {
    globalThis.window = origWindow;
  }
});

test('searchUniversal treats text as title-only when year/keywords present, title-or-person otherwise, and supports standalone year/keyword discover', async () => {
  const origWindow = globalThis.window;
  const calledUrls = [];
  globalThis.window = {
    fetch: async (url) => {
      const u = String(url);
      calledUrls.push(u);
      if (u.includes('/3/search/keyword')) {
        const qKw = new URL(u).searchParams.get('query');
        const idMap = { noir: 701, slasher: 702 };
        return new Response(JSON.stringify({ results: idMap[qKw] ? [{ id: idMap[qKw], name: qKw }] : [] }), { status: 200 });
      }
      if (u.includes('/3/search/person')) {
        return new Response(JSON.stringify({
          results: [{ id: 50, name: 'Sherri Smith', adult: false, profile_path: '/ss.jpg', known_for_department: 'Acting', known_for: [] }]
        }), { status: 200 });
      }
      if (u.includes('/3/person/50')) {
        return new Response(JSON.stringify({ id: 50, name: 'Sherri Smith', birthday: '1950-01-01' }), { status: 200 });
      }
      if (u.includes('/3/search/movie')) {
        return new Response(JSON.stringify({
          results: [
            { id: 201, title: 'Sherri Smith Story', release_date: '1970-06-01', adult: true, poster_path: '/sss.jpg' },
            { id: 202, title: 'Other Movie', release_date: '1971-03-01', adult: false, poster_path: '/om.jpg' }
          ]
        }), { status: 200 });
      }
      if (u.includes('/3/discover/movie')) {
        const parsed = new URL(u);
        const kws = parsed.searchParams.get('with_keywords') || '';
        const gte = parsed.searchParams.get('primary_release_date.gte') || '';
        return new Response(JSON.stringify({
          results: [{
            id: 301,
            title: `Discover (${gte || 'all'}) [${kws || 'none'}]`,
            release_date: gte || '1975-01-01',
            adult: parsed.searchParams.get('include_adult') === 'true',
            poster_path: '/disc.jpg'
          }]
        }), { status: 200 });
      }
      if (u.includes('/3/movie/')) {
        return new Response(JSON.stringify({ id: 201, credits: { crew: [], cast: [] } }), { status: 200 });
      }
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }
  };
  try {
    // 1. Plain text without year/keywords -> searches both person and title
    calledUrls.length = 0;
    const plainRes = await store.searchUniversal('Sherri Smith');
    assert.equal(plainRes.people.length, 1);
    assert.equal(plainRes.people.at(0).name, 'Sherri Smith');

    // 2. Text WITH year range + [adult] -> searches title-only (does NOT search person)
    calledUrls.length = 0;
    const constrainedRes = await store.searchUniversal('Sherri Smith (1970-1971) [adult]');
    assert.equal(constrainedRes.people.length, 0);
    assert.equal(calledUrls.some(u => u.includes('/3/search/person')), false);
    assert.deepEqual(constrainedRes.movies.map(m => m.title), ['Sherri Smith Story']);

    // 3. Keywords + year range alone -> returns discover results in range with all keywords
    const kwYearRes = await store.searchUniversal('(1970-1971) [noir, slasher]');
    assert.equal(kwYearRes.movies.at(0).title, 'Discover (1970-01-01) [701,702]');

    // 4. Keywords alone -> returns every title with all searched keywords
    const kwOnlyRes = await store.searchUniversal('[noir, slasher]');
    assert.equal(kwOnlyRes.movies.at(0).title, 'Discover (all) [701,702]');

    // 5. Year range alone -> returns titles in that release year range
    const yearOnlyRes = await store.searchUniversal('(1970-1971)');
    assert.equal(yearOnlyRes.movies.at(0).title, 'Discover (1970-01-01) [none]');
  } finally {
    globalThis.window = origWindow;
  }
});

test('Migration v3 backfills collected_at and creates status_history table', async () => {
  const executed = [];
  const mockDb = {
    async select(sql) {
      if (sql.includes('SELECT version FROM schema_migrations')) return [{ version: 1 }, { version: 2 }];
      if (sql.includes("pragma_table_info('wishlist_videos')")) return [{ name: 'id' }, { name: 'status' }];
      return [];
    },
    async execute(sql, params = []) {
      executed.push({ sql, params });
    }
  };
  const { runDbMigrations } = await import('../src/lib/dbMigrations.js');
  await runDbMigrations(mockDb);
  assert.equal(executed.some(e => e.sql.includes('ADD COLUMN collected_at')), true);
  assert.equal(executed.some(e => e.sql.includes('SET collected_at =')), true);
  assert.equal(executed.some(e => e.sql.includes('CREATE TABLE IF NOT EXISTS status_history')), true);
  assert.equal(executed.some(e => e.params?.[0] === 3 && e.params?.[1] === 'availability-and-status-history'), true);
});

test('fetchEnrichedMovie captures tmdb_keywords separately from personal tags', async () => {
  const origWindow = globalThis.window;
  globalThis.window = {
    fetch: async (url) => {
      if (String(url).includes('/3/movie/991122')) {
        return new Response(JSON.stringify({
          id: 991122,
          title: 'Keyword Test Film',
          release_date: '1974-05-01',
          imdb_id: 'tt0071234',
          genres: [{ name: 'Thriller' }],
          keywords: { keywords: [{ id: 1, name: 'giallo' }, { id: 2, name: 'venice, italy' }] },
          credits: { crew: [{ job: 'Director', name: 'Aldo Lado' }], cast: [] }
        }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }
  };
  try {
    const res = await store.fetchEnrichedMovie({ id: 991122, title: 'Keyword Test Film', release_date: '1974-05-01' });
    assert.equal(res.tmdb_keywords, 'giallo, venice, italy');
    assert.equal(res.genres, 'Thriller');
  } finally {
    globalThis.window = origWindow;
  }
});

test('normalizeQualityResolution and mergeSourceWithResolution preserve source tags while normalizing resolution', () => {
  assert.equal(store.normalizeQualityResolution('WEBDL-1080p'), '1080p');
  assert.equal(store.normalizeQualityResolution('BluRay-720p'), '720p');
  assert.equal(store.normalizeQualityResolution('4K'), '2160p');
  assert.equal(store.normalizeQualityResolution('DVDRip'), '480p');
  assert.equal(store.normalizeQualityResolution('VHS'), '480p');
  assert.equal(store.normalizeQualityResolution(''), '');

  assert.equal(store.mergeSourceWithResolution('WEBDL-720p', '1080p'), 'WEBDL-1080p');
  assert.equal(store.mergeSourceWithResolution('BluRay-1080p', '480p'), 'BluRay-480p');
  assert.equal(store.mergeSourceWithResolution('DVDRip', '480p'), 'DVDRip-480p');
  assert.equal(store.mergeSourceWithResolution('', '1080p'), '1080p');
});

test('computeAgeAtRelease calculates exact age at release and handles partial/invalid dates', () => {
  assert.equal(store.computeAgeAtRelease('1940-04-25', '1979-10-19'), 39);
  assert.equal(store.computeAgeAtRelease('1940-04-25', '1979-03-01'), 38);
  assert.equal(store.computeAgeAtRelease('1940-04-25', '1979'), 39);
  assert.equal(store.computeAgeAtRelease('', '1979-10-19'), null);
  assert.equal(store.computeAgeAtRelease('1940-04-25', ''), null);
});

test('upsertUncatalogedTitles and getUncatalogedTitle persist and coalesce metadata', async () => {
  const uncatStore = new Map();
  const origWindow = globalThis.window;
  globalThis.window = {
    __TAURI_INTERNALS__: {
      invoke: async (cmd, args) => {
        const q = String(args?.query || '');
        const v = args?.values || [];
        if (q.includes('INSERT INTO uncataloged_titles')) {
          const key = `${v[0]}:${v[1]}`;
          const prev = uncatStore.get(key) || {};
          uncatStore.set(key, {
            tmdb_id: v[0],
            media_type: v[1],
            title: v[2] || prev.title || '',
            year: v[3] > 0 ? v[3] : (prev.year || 0),
            release_date: v[4] || prev.release_date || '',
            poster_url: v[5] || prev.poster_url || '',
            overview: v[6] || prev.overview || '',
            director: v[7] || prev.director || '',
            cast_list: v[8] || prev.cast_list || '',
            imdb_id: v[9] || prev.imdb_id || '',
            runtime: v[10] ?? prev.runtime ?? null,
            countries: v[11] || prev.countries || '',
            genres: v[12] || prev.genres || '',
            tmdb_keywords: v[13] || prev.tmdb_keywords || '',
            detail_json: v[14] || prev.detail_json || '',
            synced_at: v[15]
          });
          return { rowsAffected: 1 };
        }
        if (q.includes('SELECT * FROM uncataloged_titles WHERE tmdb_id = ?')) {
          const row = uncatStore.get(`${v[0]}:${v[1]}`);
          return row ? [row] : [];
        }
        return [];
      }
    }
  };
  try {
    await store.upsertUncatalogedTitles([{ id: 4242, media_type: 'movie', title: 'Test Uncataloged', year: 1978, director: 'John Carpenter', countries: 'United States' }]);
    await store.upsertUncatalogedTitles([{ id: 4242, media_type: 'movie', title: 'Test Uncataloged', runtime: 91, genres: 'Horror' }]);
    const saved = await store.getUncatalogedTitle(4242, 'movie');
    assert.equal(saved.director, 'John Carpenter');
    assert.equal(saved.countries, 'United States');
    assert.equal(saved.runtime, 91);
    assert.equal(saved.genres, 'Horror');
  } finally {
    globalThis.window = origWindow;
  }
});

test('buildLocalPersonFilmography hydrates cached bio, credits_json, and local catalog matches', async () => {
  const origWindow = globalThis.window;
  globalThis.window = {
    __TAURI_INTERNALS__: {
      invoke: async (cmd, args) => {
        const q = String(args?.query || '');
        if (q.includes('SELECT * FROM persons')) {
          return [{
            person_id: 4176,
            name: 'Dick Miller',
            gender: 2,
            birthday: '1928-12-25',
            deathday: '2019-01-30',
            place_of_birth: 'New York City, New York, USA',
            credits_json: JSON.stringify({
              directed: [],
              acted: [{ id: 927, title: 'Gremlins', year: 1984, release_date: '1984-06-08' }],
              tvShows: [],
              matches: []
            })
          }];
        }
        return [];
      }
    }
  };
  try {
    const res = await store.buildLocalPersonFilmography('Dick Miller', 4176, [
      { id: 1, tmdb_id: 1122, media_type: 'movie', title: 'A Bucket of Blood', year: 1959, cast_list: 'Dick Miller', folder_name: '1959 - A Bucket of Blood [1080p]' }
    ]);
    assert.equal(res.gender, 2);
    assert.equal(res.birthday, '1928-12-25');
    assert.equal(res.deathday, '2019-01-30');
    assert.equal(res.place_of_birth, 'New York City, New York, USA');
    assert.equal(res.hasCachedCredits, true);
    assert.equal(res.acted.length, 2);
    assert.equal(res.acted[0].title, 'Gremlins');
    assert.equal(res.acted[1].title, 'A Bucket of Blood');
  } finally {
    globalThis.window = origWindow;
  }
});

test('audio record helpers parse canonical folders, infer audio quality, and resolve RECORDS_ROOT', () => {
  const parsed = store.parseAudioFolderName(
    '1975 - Patti Smith - Horses [FLAC] [mbid-38e3d970-926d-38f8-a169-094326939a17]',
    ['01 - Gloria.flac']
  );
  assert.equal(parsed.media_type, 'audio');
  assert.equal(parsed.year, '1975');
  assert.equal(parsed.director, 'Patti Smith');
  assert.equal(parsed.title, 'Horses');
  assert.equal(parsed.quality, 'FLAC');
  assert.equal(parsed.mbid, '38e3d970-926d-38f8-a169-094326939a17');

  const loose = store.parseAudioFolderName('Broadcast - Tender Buttons (2005)', ['01 - I Found the F.mp3']);
  assert.equal(loose.director, 'Broadcast');
  assert.equal(loose.title, 'Tender Buttons');
  assert.equal(loose.year, '2005');
  assert.equal(loose.quality, 'MP3');

  assert.equal(
    store.buildRecordFolderName({ year: 1975, artist: 'Patti Smith', title: 'Horses', quality: 'FLAC', mbid: '38e3d970-926d-38f8-a169-094326939a17' }),
    '1975 - Patti Smith - Horses [FLAC] [mbid-38e3d970-926d-38f8-a169-094326939a17]'
  );
  assert.equal(store.getMediaRoot({ media_type: 'audio' }), store.RECORDS_ROOT);
});

test('library scan and import discovery detect audio records and multi-disc album folders', async () => {
  const { sqlite, db } = createTestDatabase();
  await runDbMigrations(db);
  await db.execute(
    `INSERT INTO wishlist_videos (folder_name, title, year, director, status, media_type, mbid) VALUES (?, ?, ?, ?, 'owned', 'audio', ?)`,
    ['1975 - Patti Smith - Horses [FLAC] [mbid-38e3d970-926d-38f8-a169-094326939a17]', 'Horses', 1975, 'Patti Smith', '38e3d970-926d-38f8-a169-094326939a17']
  );

  const dirMap = {
    '/movies': [],
    '/adult': [],
    '/tv': [],
    '/records': [
      { name: '1975 - Patti Smith - Horses [FLAC] [mbid-38e3d970-926d-38f8-a169-094326939a17]', isDirectory: true },
      { name: '1971 - Can - Tago Mago [FLAC]', isDirectory: true }
    ],
    '/import': [
      { name: 'Can - Tago Mago (1971)', isDirectory: true }
    ],
    '/import/Can - Tago Mago (1971)': [
      { name: 'Disc 1', isDirectory: true }
    ],
    '/import/Can - Tago Mago (1971)/Disc 1': [
      { name: '01 - Paperhouse.flac', isDirectory: false }
    ]
  };
  const readDir = async (p) => dirMap[p] || [];

  const snap = await libraryScan.scanLibrary({
    initDb: async () => db,
    readDir,
    roots: { movies: '/movies', media: '/adult', tv: '/tv', records: '/records' },
    isRemote: false,
    reconcileTvEpisodesOnDisk: async () => {}
  });
  assert.ok(snap.diskFolders.includes('1975 - Patti Smith - Horses [FLAC] [mbid-38e3d970-926d-38f8-a169-094326939a17]'));
  assert.deepEqual(snap.orphans, ['1971 - Can - Tago Mago [FLAC]']);
  assert.equal(snap.orphanRoots['1971 - Can - Tago Mago [FLAC]'], '/records');
  assert.equal(snap.orphanMediaTypes['1971 - Can - Tago Mago [FLAC]'], 'audio');

  const discovered = await importDiscovery.discoverImportFolder('/import', {}, {
    readDir,
    videoExts: store.VIDEO_EXTS,
    audioExts: store.AUDIO_EXTS,
    inferMetadata: store.inferMetadata,
    inferFolder: store.inferFolder,
    parseLooseTvFilename: store.parseLooseTvFilename,
    parseAudioFolderName: store.parseAudioFolderName
  });
  assert.equal(discovered.items.length, 1);
  assert.equal(discovered.items.at(0).files.length, 1);
  const input = discovered.inputs['import:Can - Tago Mago (1971)'];
  assert.equal(input.media_type, 'audio');
  assert.equal(input.director, 'Can');
  assert.equal(input.title, 'Tago Mago');
  assert.equal(input.year, '1971');
  assert.equal(input.quality, 'FLAC');
  sqlite.close();
});

test('searchMusicBrainz builds Cover Art Archive URLs and Tauri HTTP allows MusicBrainz + Cover Art Archive', async () => {
  const cap = JSON.parse(fs.readFileSync('src-tauri/capabilities/default.json', 'utf8'));
  const httpAllow = cap.permissions.find(p => typeof p === 'object' && p.identifier === 'http:default').allow.map(e => e.url);
  assert.ok(httpAllow.includes('https://musicbrainz.org**'));
  assert.ok(httpAllow.includes('https://coverartarchive.org**'));
  assert.ok(httpAllow.includes('https://*.archive.org/**'));

  const origWindow = globalThis.window;
  globalThis.window = {
    fetch: async () => ({
      ok: true,
      json: async () => ({
        'release-groups': [{
          id: '38e3d970-926d-38f8-a169-094326939a17',
          title: 'Horses',
          'first-release-date': '1975-11-10',
          'primary-type': 'Album',
          'artist-credit': [{ name: 'Patti Smith' }],
          tags: [{ name: 'punk' }, { name: 'art punk' }]
        }]
      })
    })
  };
  try {
    const results = await store.searchMusicBrainz('Horses', '1975', 'Patti Smith');
    assert.equal(results.length, 1);
    assert.equal(results.at(0).media_type, 'audio');
    assert.equal(results.at(0).director, 'Patti Smith');
    assert.equal(results.at(0).poster_url, 'https://coverartarchive.org/release-group/38e3d970-926d-38f8-a169-094326939a17/front-500');
  } finally {
    globalThis.window = origWindow;
  }
});

test('matchesCatalogQuery enforces exact dir:"..." and cast:"..." credits without fuzzy collisions', () => {
  const kenFilm = { title: 'The Devils', director: 'Ken Russell', cast_list: 'Oliver Reed, Vanessa Redgrave', year: 1971 };
  const karenFilm = { title: 'Some Indie Film', director: 'Karen Russell', cast_list: '', year: 2010 };
  assert.equal(store.matchesCatalogQuery(kenFilm, 'dir:"Ken Russell"'), true);
  assert.equal(store.matchesCatalogQuery(karenFilm, 'dir:"Ken Russell"'), false);
  assert.equal(store.matchesCatalogQuery(kenFilm, 'cast:"Oliver Reed"'), true);
  assert.equal(store.matchesCatalogQuery(karenFilm, 'cast:"Oliver Reed"'), false);
});

test('adult-tagged TV seasons resolve to MEDIA_ROOT (/art-films) instead of TV_ROOT', () => {
  assert.equal(store.getMediaRoot({ media_type: 'tv', tags: 'adult' }), store.MEDIA_ROOT);
  assert.equal(store.getMediaRoot({ media_type: 'tv', tags: 'erotica, adult' }), store.MEDIA_ROOT);
  assert.equal(store.getMediaRoot({ media_type: 'tv', tags: 'sitcom' }), store.TV_ROOT);
});

test('parseAudioFolderName parses remaster/edition years separately from album title', () => {
  const remaster = store.parseAudioFolderName(
    'Swordfishtrombones (2023 Remaster) Mp3 320kbps (2023) [Tom Waits]',
    ['01 - Underground.mp3', '02 - Shore Leave.mp3']
  );
  assert.equal(remaster.title, 'Swordfishtrombones');
  assert.equal(remaster.director, 'Tom Waits');
  assert.equal(remaster.edition_year, '2023');
  assert.match(remaster.edition, /2023 Remaster/i);
  assert.match(remaster.quality, /320/i);
  assert.equal(remaster.trackCount, 2);

  const deluxe = store.parseAudioFolderName(
    '(2022) Black Country, New Road - Ants from Up There [Deluxe Edition] [FLAC]',
    ['01 - Intro.flac']
  );
  assert.equal(deluxe.year, '2022');
  assert.equal(deluxe.director, 'Black Country, New Road');
  assert.equal(deluxe.title, 'Ants from Up There');
  assert.equal(deluxe.edition, 'Deluxe Edition');
  assert.equal(deluxe.quality, 'FLAC');
});

test('buildTrackFileName formats tracks cleanly as 01 - Track Title.ext', () => {
  assert.equal(
    store.buildTrackFileName({ trackNumber: 1, title: 'Underground', ext: '.mp3' }),
    '01 - Underground.mp3'
  );
  assert.equal(
    store.buildTrackFileName({ discNumber: 2, multiDisc: true, trackNumber: 3, title: 'Track Three', ext: '.flac' }),
    '2-03 - Track Three.flac'
  );
});

test('fixMojibake and buildTrackFileName repair UTF-8 apostrophe mojibake', () => {
  assert.equal(store.fixMojibake("Mark\u00C2\u2019's Theme"), 'Mark\u2019s Theme');
  assert.equal(
    store.buildTrackFileName({ trackNumber: 7, title: "Mark\u00C2\u2019's Theme", ext: '.flac' }),
    '07 - Mark\u2019s Theme.flac'
  );
});

test('buildLocalPersonFilmography separates audio records from film and TV credits', async () => {
  const entries = [
    { id: 1, folder_name: 'A Hard Days Night (1964)', title: "A Hard Day's Night", year: 1964, media_type: 'movie', cast_list: 'Paul McCartney, John Lennon' },
    { id: 2, folder_name: '1969 - The Beatles - Abbey Road', title: 'Abbey Road', year: 1969, media_type: 'audio', director: 'The Beatles', cast_list: 'Paul McCartney' }
  ];
  const res = await store.buildLocalPersonFilmography('Paul McCartney', null, entries);
  assert.equal(res.acted.length, 1);
  assert.equal(res.acted[0].title, "A Hard Day's Night");
  assert.equal(res.records.length, 1);
  assert.equal(res.records[0].title, 'Abbey Road');
});

test('fetchArtistDiscography merges solo albums, band memberships, and instrument roles', async () => {
  const origFetch = globalThis.fetch;
  const origWindow = globalThis.window;
  globalThis.window = { fetch: (...a) => globalThis.fetch(...a) };
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/ws/2/artist/ba550d0a')) {
      return new Response(JSON.stringify({
        id: 'ba550d0a',
        name: 'Paul McCartney',
        relations: [{
          type: 'member of band',
          direction: 'forward',
          attributes: ['bass guitar', 'vocals'],
          artist: { id: 'b10bbbfc', name: 'The Beatles' }
        }]
      }), { status: 200 });
    }
    if (u.includes('/ws/2/artist')) {
      return new Response(JSON.stringify({ artists: [{ id: 'ba550d0a', name: 'Paul McCartney', score: 100 }] }), { status: 200 });
    }
    if (u.includes('artist=b10bbbfc')) {
      return new Response(JSON.stringify({
        'release-groups': [{ id: 'rg-abbey', title: 'Abbey Road', 'first-release-date': '1969-09-26', 'primary-type': 'Album', 'artist-credit': [{ name: 'The Beatles' }] }]
      }), { status: 200 });
    }
    if (u.includes('artist=ba550d0a')) {
      return new Response(JSON.stringify({
        'release-groups': [{ id: 'rg-ram', title: 'Ram', 'first-release-date': '1971-05-17', 'primary-type': 'Album', 'artist-credit': [{ name: 'Paul McCartney' }] }]
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ recordings: [] }), { status: 200 });
  };
  try {
    const discog = await store.fetchArtistDiscography('Paul McCartney', 50);
    assert.equal(discog.length, 2);
    const abbey = discog.find(r => r.title === 'Abbey Road');
    assert.equal(abbey.director, 'The Beatles');
    assert.equal(abbey.role, 'bass guitar, vocals');
  } finally {
    globalThis.fetch = origFetch;
    globalThis.window = origWindow;
  }
});

test('getConnectionStatus aborts stalled health probes cleanly without hanging', async () => {
  const origFetch = globalThis.fetch;
  const origWindow = globalThis.window;
  globalThis.window = { location: { protocol: 'http:', hostname: 'localhost' }, fetch: (...a) => globalThis.fetch(...a) };
  globalThis.fetch = (_url, opts = {}) => new Promise((_resolve, reject) => {
    if (opts.signal) opts.signal.addEventListener('abort', () => reject(new Error('aborted')));
  });
  try {
    const t0 = Date.now();
    const status = await store.getConnectionStatus();
    assert.ok(Date.now() - t0 < 3000, 'Expected stalled health probe to abort within timeout');
    assert.equal(status.serverOk, false);
  } finally {
    globalThis.fetch = origFetch;
    globalThis.window = origWindow;
  }
});

test('fetchArtistDiscography resolves session-player recording roles and serves repeat queries from cache', async () => {
  const origFetch = globalThis.fetch;
  const origWindow = globalThis.window;
  let fetchCount = 0;
  globalThis.window = { fetch: (...a) => globalThis.fetch(...a) };
  globalThis.fetch = async (url) => {
    fetchCount++;
    const u = String(url);
    if (u.includes('/ws/2/artist/ck-id')) {
      return new Response(JSON.stringify({ id: 'ck-id', name: 'Carol Kaye', relations: [] }), { status: 200 });
    }
    if (u.includes('/ws/2/artist')) {
      return new Response(JSON.stringify({ artists: [{ id: 'ck-id', name: 'Carol Kaye', score: 100 }] }), { status: 200 });
    }
    if (u.includes('/ws/2/release-group')) {
      return new Response(JSON.stringify({ 'release-groups': [] }), { status: 200 });
    }
    if (u.includes('/ws/2/recording')) {
      return new Response(JSON.stringify({
        recordings: [{
          id: 'rec-gv',
          title: 'Good Vibrations',
          relations: [{ type: 'instrument', attributes: ['bass guitar'], artist: { id: 'ck-id', name: 'Carol Kaye' } }],
          'release-groups': [{ id: 'rg-smiley', title: 'Smiley Smile', 'first-release-date': '1967-09-18', 'primary-type': 'Album', 'artist-credit': [{ name: 'The Beach Boys' }] }]
        }]
      }), { status: 200 });
    }
    return new Response(JSON.stringify({}), { status: 200 });
  };
  try {
    const first = await store.fetchArtistDiscography('Carol Kaye', 50);
    assert.equal(first.length, 1);
    assert.equal(first[0].title, 'Smiley Smile');
    assert.equal(first[0].director, 'The Beach Boys');
    assert.equal(first[0].role, 'bass guitar');

    const countAfterFirst = fetchCount;
    const second = await store.fetchArtistDiscography('Carol Kaye', 50);
    assert.equal(second.length, 1);
    assert.equal(fetchCount, countAfterFirst, 'Expected second lookup to hit in-memory cache');
  } finally {
    globalThis.fetch = origFetch;
    globalThis.window = origWindow;
  }
});

test('fetchArtistDiscography falls back to release-group search when artist search has no match', async () => {
  const origFetch = globalThis.fetch;
  const origWindow = globalThis.window;
  globalThis.window = { fetch: (...a) => globalThis.fetch(...a) };
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/ws/2/artist')) {
      return new Response(JSON.stringify({ artists: [] }), { status: 200 });
    }
    if (u.includes('/ws/2/release-group')) {
      return new Response(JSON.stringify({
        'release-groups': [{ id: 'rg-fb', title: 'Studio Session Vol. 1', 'first-release-date': '1972-04-01', 'primary-type': 'Album', 'artist-credit': [{ name: 'Tommy Tedesco' }] }]
      }), { status: 200 });
    }
    return new Response(JSON.stringify({}), { status: 200 });
  };
  try {
    const res = await store.fetchArtistDiscography('Tommy Tedesco', 50);
    assert.equal(res.length, 1);
    assert.equal(res[0].title, 'Studio Session Vol. 1');
    assert.equal(res[0].year, '1972');
  } finally {
    globalThis.fetch = origFetch;
    globalThis.window = origWindow;
  }
});

test('getConnectionStatus reports host serverOk when loopback health responds', async () => {
  const origFetch = globalThis.fetch;
  const origWindow = globalThis.window;
  globalThis.window = { __GUPPY_FORCE_HOST__: true,
    fetch: async () => new Response('{}', { status: 200 }), location: { protocol: 'http:', hostname: 'localhost' }, fetch: (...a) => globalThis.fetch(...a) };
  globalThis.fetch = async (url) => {
    if (String(url).includes('127.0.0.1') && String(url).includes('/health')) {
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };
  try {
    const status = await store.getConnectionStatus();
    assert.equal(status.mode, 'host');
    assert.equal(status.serverOk, true);
  } finally {
    globalThis.fetch = origFetch;
    globalThis.window = origWindow;
  }
});

test('fetchArtistDiscography categorizes main, compilation, and session releases separately', async () => {
  const origFetch = globalThis.fetch;
  const origWindow = globalThis.window;
  globalThis.window = { fetch: (...a) => globalThis.fetch(...a) };
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/ws/2/artist/sting-id')) {
      return new Response(JSON.stringify({
        id: 'sting-id',
        name: 'Sting',
        relations: [{ type: 'member of band', direction: 'forward', attributes: ['bass guitar', 'vocals'], artist: { id: 'police-id', name: 'The Police' } }]
      }), { status: 200 });
    }
    if (u.includes('/ws/2/artist')) {
      return new Response(JSON.stringify({ artists: [{ id: 'sting-id', name: 'Sting', score: 100 }] }), { status: 200 });
    }
    if (u.includes('artist=sting-id') && u.includes('/release-group')) {
      return new Response(JSON.stringify({
        'release-groups': [
          { id: 'rg-ten', title: "Ten Summoner's Tales", 'first-release-date': '1993-03-09', 'primary-type': 'Album', 'secondary-types': [], 'artist-credit': [{ name: 'Sting' }] },
          { id: 'rg-fields', title: 'Fields of Gold: The Best of Sting', 'first-release-date': '1994-11-08', 'primary-type': 'Album', 'secondary-types': ['Compilation'], 'artist-credit': [{ name: 'Sting' }] }
        ]
      }), { status: 200 });
    }
    if (u.includes('artist=police-id') && u.includes('/release-group')) {
      return new Response(JSON.stringify({
        'release-groups': [
          { id: 'rg-synch', title: 'Synchronicity', 'first-release-date': '1983-06-17', 'primary-type': 'Album', 'secondary-types': [], 'artist-credit': [{ name: 'The Police' }] }
        ]
      }), { status: 200 });
    }
    if (u.includes('/ws/2/recording')) {
      return new Response(JSON.stringify({
        recordings: [{
          id: 'rec-money',
          title: 'Money for Nothing',
          relations: [{ type: 'vocal', attributes: ['backing vocals'], artist: { id: 'sting-id', name: 'Sting' } }],
          'release-groups': [{ id: 'rg-bia', title: 'Brothers in Arms', 'first-release-date': '1985-05-13', 'primary-type': 'Album', 'secondary-types': [], 'artist-credit': [{ name: 'Dire Straits' }] }]
        }]
      }), { status: 200 });
    }
    return new Response(JSON.stringify({}), { status: 200 });
  };
  try {
    const discog = await store.fetchArtistDiscography('Sting', 50);
    assert.deepEqual(discog.filter(r => r.record_category === 'main').map(r => r.title).sort(), ['Synchronicity', "Ten Summoner's Tales"]);
    assert.deepEqual(discog.filter(r => r.record_category === 'compilation').map(r => r.title), ['Fields of Gold: The Best of Sting']);
    assert.deepEqual(discog.filter(r => r.record_category === 'session').map(r => r.title), ['Brothers in Arms']);
  } finally {
    globalThis.fetch = origFetch;
    globalThis.window = origWindow;
  }
});

test('vite.config.js exposes port 1420 to the LAN when TAURI_DEV_HOST is unset', () => {
  const cfg = fs.readFileSync('vite.config.js', 'utf8');
  assert.ok(cfg.includes('port: GUPPY_CONFIG.webPort'));
  assert.ok(cfg.includes('host: host || true'));
});

test('+page.svelte imports inferAudioFolder and all helpers used by pickImportFolder and runAudit', () => {
  const src = fs.readFileSync('src/routes/+page.svelte', 'utf8');
  const importLine = src.split('\n').find(l => l.includes("from '$lib/guppyStore.js'")) || '';
  for (const sym of ['inferAudioFolder', 'parseAudioFolderName', 'inferMetadata', 'inferFolder', 'parseLooseTvFilename']) {
    assert.ok(importLine.includes(sym), `Expected +page.svelte to import ${sym}`);
  }
});

test('pure text, tag, adult, byte, and runtime helpers behave accurately', () => {
  assert.equal(store.editDistance('kitten', 'sitting'), 3);
  assert.equal(store.editDistance('guppy', 'guppy'), 0);

  assert.equal(store.isAdultEntry({ tags: 'cult, adult, 80s' }), true);
  assert.equal(store.isAdultEntry({ tags: 'cult, sci-fi' }), false);

  assert.deepEqual(store.splitTagsList(' noir, Thriller , 1970s '), ['noir', 'Thriller', '1970s']);
  assert.equal(store.mergeKeywordsCsv('heist, noir', 'Noir, paris'), 'heist, noir, paris');

  assert.equal(store.formatBytesCompact(0), '');
  assert.equal(store.formatBytesCompact(5 * 1024 * 1024), '5MB');
  assert.equal(store.formatBytesCompact(2 * 1024 * 1024 * 1024), '2.00GB');

  assert.equal(store.computeRecordRuntimeMinutes([{ runtime: '3:00' }, { runtime: '4:00' }]), '7');

  const parsed = store.parseBulkLines('The Third Man (1949) - Carol Reed\nSolaris (1972)\n');
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].title, 'The Third Man');
  assert.equal(parsed[0].year, '1949');
  assert.equal(parsed[0].director, 'Carol Reed');
  assert.equal(parsed[1].title, 'Solaris');
  assert.equal(parsed[1].year, '1972');
});

test('findTmdbByImdbId and searchWikipediaMovie return normalized candidates', async () => {
  const origFetch = globalThis.fetch;
  const origWindow = globalThis.window;
  globalThis.window = { fetch: (...a) => globalThis.fetch(...a) };
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/3/find/tt0041959')) {
      return new Response(JSON.stringify({
        movie_results: [{ id: 1092, title: 'The Third Man', release_date: '1949-08-31', overview: 'Postwar Vienna.' }],
        tv_results: []
      }), { status: 200 });
    }
    if (u.includes('/3/movie/1092')) {
      return new Response(JSON.stringify({
        id: 1092,
        title: 'The Third Man',
        release_date: '1949-08-31',
        credits: { crew: [{ job: 'Director', name: 'Carol Reed' }], cast: [{ name: 'Joseph Cotten' }] },
        external_ids: { imdb_id: 'tt0041959' }
      }), { status: 200 });
    }
    if (u.includes('/api/rest_v1/page/summary/')) {
      return new Response(JSON.stringify({
        title: 'The Third Man (1949 film)',
        extract: 'The Third Man is a 1949 British film noir directed by Carol Reed and starring Joseph Cotten.'
      }), { status: 200 });
    }
    if (u.includes('wikipedia.org/w/api.php')) {
      return new Response(JSON.stringify({
        query: {
          search: [{ pageid: 42, title: 'The Third Man (1949 film)', snippet: '1949 British film noir directed by Carol Reed' }]
        }
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ results: [] }), { status: 200 });
  };
  try {
    const tmdbHits = await store.findTmdbByImdbId('tt0041959');
    assert.equal(tmdbHits.length, 1);
    assert.equal(tmdbHits[0].title, 'The Third Man');
    assert.equal(tmdbHits[0].director, 'Carol Reed');

    const wikiHits = await store.searchWikipediaMovie('The Third Man', '1949', 'Carol Reed');
    assert.ok(wikiHits.length >= 1);
    assert.ok(wikiHits[0].title.includes('The Third Man'));
  } finally {
    globalThis.fetch = origFetch;
    globalThis.window = origWindow;
  }
});

test('fetchEnrichedRecord fetches tracklist and cover art from MusicBrainz', async () => {
  const origFetch = globalThis.fetch;
  const origWindow = globalThis.window;
  globalThis.window = { fetch: (...a) => globalThis.fetch(...a) };
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/ws/2/release-group/rg-kind-of-blue')) {
      return new Response(JSON.stringify({
        id: 'rg-kind-of-blue',
        title: 'Kind of Blue',
        'first-release-date': '1959-08-17',
        'artist-credit': [{ name: 'Miles Davis' }],
        releases: [{ id: 'rel-kob-1', status: 'Official', 'track-count': 2 }]
      }), { status: 200 });
    }
    if (u.includes('/ws/2/release/rel-kob-1')) {
      return new Response(JSON.stringify({
        id: 'rel-kob-1',
        title: 'Kind of Blue',
        date: '1959-08-17',
        'label-info': [{ label: { name: 'Columbia' } }],
        media: [{
          position: 1,
          tracks: [
            { number: '1', title: 'So What', length: 562000, recording: { id: 'rec-1', title: 'So What', length: 562000 } },
            { number: '2', title: 'Freddie Freeloader', length: 589000, recording: { id: 'rec-2', title: 'Freddie Freeloader', length: 589000 } }
          ]
        }]
      }), { status: 200 });
    }
    return new Response(JSON.stringify({}), { status: 200 });
  };
  try {
    const enriched = await store.fetchEnrichedRecord({ mbid: 'rg-kind-of-blue', title: 'Kind of Blue', director: 'Miles Davis', year: '1959' });
    assert.equal(enriched.title, 'Kind of Blue');
    assert.equal(enriched.year, '1959');
    assert.equal(enriched.countries, 'Columbia');
  } finally {
    globalThis.fetch = origFetch;
    globalThis.window = origWindow;
  }
});

test('saveWantedMovie and saveWantedRecord persist wanted movie and audio entries via Tauri SQL', async () => {
  const origWindow = globalThis.window;
  const sqlCalls = [];
  globalThis.window = {
    __GUPPY_FORCE_HOST__: true,
    fetch: async () => new Response('{}', { status: 200 }),
    __TAURI_INTERNALS__: {
      invoke: async (cmd, args) => {
        if (cmd === 'plugin:sql|load') return 'sqlite:local_media.db';
        if (cmd === 'plugin:sql|select') return [];
        if (cmd === 'plugin:sql|execute') {
          sqlCalls.push({ sql: args.query, params: args.values || [] });
          return [1, 1];
        }
        return null;
      }
    }
  };
  try {
    await store.saveWantedMovie({ id: 777, title: 'Le Samourai', year: '1967', director: 'Jean-Pierre Melville', watch_status: 'liked' });
    await store.saveWantedRecord({ mbid: 'rg-blue-train', title: 'Blue Train', year: '1958', director: 'John Coltrane', watch_status: '' });
    assert.ok(sqlCalls.some(q => q.sql.includes('INSERT INTO wishlist_videos') && q.params.includes('Le Samourai')));
    assert.ok(sqlCalls.some(q => /INSERT(?: OR REPLACE)? INTO wishlist_videos/.test(q.sql) && q.params.includes('Blue Train') && q.sql.includes("'audio'")));
  } finally {
    globalThis.window = origWindow;
  }
});

test('MovieDetailView and PersonView preserve pink/blue/purple gender coloring', () => {
  const mdvSrc = fs.readFileSync('src/lib/MovieDetailView.svelte', 'utf8');
  const pvSrc = fs.readFileSync('src/lib/PersonView.svelte', 'utf8');
  for (const hex of ['#b84a68', '#2b5b84', '#6b4c8a']) {
    assert.ok(mdvSrc.includes(hex), `MovieDetailView missing gender color ${hex}`);
    assert.ok(pvSrc.includes(hex), `PersonView missing gender color ${hex}`);
  }
});

test('enrichFilmBatch hydrates tmdb_keywords, runtime, genres, and persists to uncataloged_titles', async () => {
  const origWindow = globalThis.window;
  const origFetch = globalThis.fetch;
  const sqlWrites = [];
  globalThis.window = {
    __GUPPY_FORCE_HOST__: true,
    fetch: (...a) => globalThis.fetch(...a),
    location: { protocol: 'http:', hostname: '192.168.50.50' }
  };
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/3/movie/1092')) {
      return new Response(JSON.stringify({
        id: 1092,
        title: 'The Third Man',
        release_date: '1949-08-31',
        runtime: 104,
        production_countries: [{ iso_3166_1: 'GB', name: 'United Kingdom' }],
        genres: [{ name: 'Film-Noir' }, { name: 'Thriller' }],
        keywords: { keywords: [{ name: 'vienna' }, { name: 'penicillin' }] },
        credits: { crew: [{ job: 'Director', name: 'Carol Reed' }], cast: [{ name: 'Joseph Cotten' }] },
        external_ids: { imdb_id: 'tt0041959' }
      }), { status: 200 });
    }
    return new Response(JSON.stringify({}), { status: 200 });
  };
  try {
    const res = await store.enrichFilmBatch([{ id: 1092, title: 'The Third Man', release_date: '1949-08-31' }]);
    assert.equal(res[0].runtime, '104');
    assert.equal(res[0].genres, 'Film-Noir, Thriller');
    assert.ok(res[0].tmdb_keywords.includes('vienna'));
    await new Promise(r => setTimeout(r, 20));
    assert.equal(res[0].countries, 'United Kingdom');
  } finally {
    globalThis.window = origWindow;
    globalThis.fetch = origFetch;
  }
});

test('LoggedCard and MovieDetailView pass media_type to playInVlc so audio records open in RECORDS_ROOT', () => {
  const lcSrc = fs.readFileSync('src/lib/LoggedCard.svelte', 'utf8');
  const mdvSrc = fs.readFileSync('src/lib/MovieDetailView.svelte', 'utf8');
  assert.ok(lcSrc.includes("playInVlc(item.folder_name, '', item.media_type)"));
  assert.ok(mdvSrc.includes("playInVlc(movie.folder_name, '', movie.media_type)"));
});

test('fetchArtistDiscography does not attach Horace Silver records to Fawn Silver', async () => {
  const origFetch = globalThis.fetch;
  const origWindow = globalThis.window;
  globalThis.window = { fetch: (...a) => globalThis.fetch(...a) };
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/ws/2/artist/')) {
      return new Response(JSON.stringify({
        artists: [{ id: 'horace-silver-id', name: 'Horace Silver', score: 96, aliases: [] }]
      }), { status: 200 });
    }
    if (u.includes('/ws/2/release-group')) {
      const q = decodeURIComponent(u);
      const hits = q.includes('Horace Silver') ? [{ id: 'rg-song-for-my-father', title: 'Song for My Father', 'first-release-date': '1965-01-01', 'primary-type': 'Album' }] : [];
      return new Response(JSON.stringify({ 'release-groups': hits }), { status: 200 });
    }
    return new Response(JSON.stringify({}), { status: 200 });
  };
  try {
    const res = await store.fetchArtistDiscography('Fawn Silver');
    assert.deepEqual(res, []);
  } finally {
    globalThis.fetch = origFetch;
    globalThis.window = origWindow;
  }
});

test('fetchPersonFilmography resolves exact guest episode appearances on TV shows', async () => {
  const origFetch = globalThis.fetch;
  const origWindow = globalThis.window;
  globalThis.window = { fetch: (...a) => globalThis.fetch(...a) };
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/3/search/person')) {
      return new Response(JSON.stringify({ results: [{ id: 88101, name: 'Tina Louise', known_for_department: 'Acting', popularity: 12 }] }), { status: 200 });
    }
    if (u.includes('/3/person/88101/combined_credits')) {
      return new Response(JSON.stringify({
        cast: [{ id: 1900, media_type: 'tv', name: 'Knight Rider', first_air_date: '1982-09-26', character: 'Anne Tyler', episode_count: 1 }],
        crew: []
      }), { status: 200 });
    }
    if (u.includes('/3/tv/1900/season/1')) {
      return new Response(JSON.stringify({
        season_number: 1,
        episodes: [{
          episode_number: 17,
          name: 'Chariot of Gold',
          air_date: '1983-02-11',
          guest_stars: [{ id: 88101, name: 'Tina Louise', character: 'Anne Tyler' }]
        }]
      }), { status: 200 });
    }
    if (u.includes('/3/tv/1900/season/2')) {
      return new Response(JSON.stringify({ season_number: 2, episodes: [] }), { status: 200 });
    }
    if (u.includes('/3/tv/1900')) {
      return new Response(JSON.stringify({
        id: 1900,
        name: 'Knight Rider',
        seasons: [{ season_number: 1 }, { season_number: 2 }]
      }), { status: 200 });
    }
    if (u.includes('/3/person/88101')) {
      return new Response(JSON.stringify({ id: 88101, name: 'Tina Louise', gender: 1, birthday: '1934-02-11' }), { status: 200 });
    }
    return new Response(JSON.stringify({ results: [] }), { status: 200 });
  };
  try {
    const res = await store.fetchPersonFilmography('Tina Louise');
    assert.equal(res.tvShows.length, 1);
    assert.equal(res.tvShows[0].matched_episodes.length, 1);
    assert.equal(res.tvShows[0].matched_episodes[0].episode_number, 17);
    assert.equal(res.tvShows[0].matched_episodes[0].name, 'Chariot of Gold');
  } finally {
    globalThis.fetch = origFetch;
    globalThis.window = origWindow;
  }
});

test('fetchPersonFilmography resolves episodes via person tv_credits and credit endpoint even beyond 8 shows', async () => {
  const origFetch = globalThis.fetch;
  const origWindow = globalThis.window;
  globalThis.window = { fetch: (...a) => globalThis.fetch(...a) };
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/3/search/person')) {
      return new Response(JSON.stringify({ results: [{ id: 55123, name: 'Frankie Avalon', known_for_department: 'Acting', popularity: 15 }] }), { status: 200 });
    }
    if (u.includes('/3/person/55123/combined_credits')) {
      const extraShows = Array.from({ length: 9 }, (_, i) => ({
        id: 2000 + i, media_type: 'tv', name: `Show ${i + 1}`, first_air_date: `198${i}-01-01`, character: 'Guest', episode_count: 1
      }));
      return new Response(JSON.stringify({
        cast: [
          ...extraShows,
          { id: 3001, media_type: 'tv', name: 'Police Story', first_air_date: '1973-09-25', character: 'Louie', episode_count: 1 },
          { id: 3002, media_type: 'tv', name: 'Easy Does It... Starring Frankie Avalon', first_air_date: '1976-08-25', character: 'Host', episode_count: 4 }
        ],
        crew: []
      }), { status: 200 });
    }
    if (u.includes('/3/person/55123/tv_credits')) {
      return new Response(JSON.stringify({
        cast: [{ id: 3001, credit_id: 'cred-ps-1', character: 'Louie' }],
        crew: []
      }), { status: 200 });
    }
    if (u.includes('/3/credit/cred-ps-1')) {
      return new Response(JSON.stringify({
        media: {
          character: 'Louie',
          episodes: [{ season_number: 2, episode_number: 14, name: 'The Execution', air_date: '1975-01-14' }]
        }
      }), { status: 200 });
    }
    if (u.includes('/3/tv/')) {
      return new Response(JSON.stringify({ seasons: [{ season_number: 1 }, { season_number: 2 }] }), { status: 200 });
    }
    if (u.includes('/3/person/55123')) {
      return new Response(JSON.stringify({ id: 55123, name: 'Frankie Avalon', gender: 2, birthday: '1940-09-18' }), { status: 200 });
    }
    return new Response(JSON.stringify({ results: [] }), { status: 200 });
  };
  try {
    const res = await store.fetchPersonFilmography('Frankie Avalon');
    const policeStory = res.tvShows.find(s => s.id === 3001);
    const easyDoesIt = res.tvShows.find(s => s.id === 3002);
    assert.equal(policeStory.matched_episodes.length, 1);
    assert.equal(policeStory.matched_episodes[0].season_number, 2);
    assert.equal(policeStory.matched_episodes[0].episode_number, 14);
    assert.equal(policeStory.matched_episodes[0].name, 'The Execution');
    assert.equal(easyDoesIt.role, 'Host');
  } finally {
    globalThis.fetch = origFetch;
    globalThis.window = origWindow;
  }
});
