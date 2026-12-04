import { test, expect } from '@playwright/test';

const INITIAL_ROWS = [
  {
    folder_name: 'Miroir (1947)',
    title: 'Miroir',
    year: 1947,
    quality: '1080p',
    imdb_id: 'tt0039629',
    poster_url: '',
    director: 'Raymond Lamy',
    cast_list: 'Jean Gabin, Daniel Gélin',
    overview: 'French crime drama.',
    tags: 'noir, french',
    clips: '',
    runtime: '95',
    countries: 'France',
    genres: 'Crime, Drama',
    watch_status: 'liked',
    status: 'owned',
    media_type: 'movie',
    season_number: null,
    episodes_json: '',
    tmdb_id: 12345
  },
  {
    folder_name: 'Star Crash (1978)',
    title: 'Star Crash',
    year: 1978,
    quality: '1080p',
    imdb_id: 'tt0079946',
    poster_url: '',
    director: 'Luigi Cozzi',
    cast_list: 'Caroline Munro, Marjoe Gortner',
    overview: 'Space opera adventure.',
    tags: 'outer space, gorilla suit',
    clips: '',
    runtime: '92',
    countries: 'Italy',
    genres: 'Action, Science Fiction',
    watch_status: '',
    status: 'owned',
    media_type: 'movie',
    season_number: null,
    episodes_json: '',
    tmdb_id: 22191
  },
  {
    folder_name: 'Happy Days - s02',
    title: 'Happy Days',
    year: 1975,
    quality: '720p',
    imdb_id: 'tt0070992',
    poster_url: '',
    director: 'Jerry Paris',
    cast_list: 'Ron Howard, Henry Winkler',
    overview: 'Season 2.',
    tags: 'sitcom',
    clips: '',
    runtime: '',
    countries: 'United States',
    genres: 'Comedy',
    watch_status: 'liked',
    status: 'owned',
    media_type: 'tv',
    season_number: 2,
    episodes_json: JSON.stringify([
      { episode_number: 1, name: 'Richie Moves Out', file_name: 'Happy Days S02E01.mp4', watch_status: 'liked' }
    ]),
    tmdb_id: 2557
  }
];

function setupMockBackend(page) {
  let rows = INITIAL_ROWS.map(r => ({ ...r }));
  let schemaVersions = [];
  let executeStatements = [];
  let executeCalls = [];
  let nextActivityId = 2;
  let activity = [
    { id: 1, created_at: '2026-11-23 12:00', action: 'Watch Status', title: 'Miroir', detail: 'Seen & Liked', undo_payload: '' }
  ];
  const pageErrors = [];
  page.on('pageerror', err => pageErrors.push(String(err)));

  const install = async () => {
    await page.route('**/health', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) })
    );
    await page.route('**/api/**', async route => {
      const url = route.request().url();
    if (url.includes('musicbrainz')) console.log('MB_URL:', url);
      if (url.includes('/sql/select')) {
        const body = JSON.parse(route.request().postData() || '{}');
        const sql = String(body.sql || '');
        if (sql.includes('schema_migrations')) {
          const selected = sql.includes('WHERE version = ?')
            ? schemaVersions.filter(entry => entry.version === Number((body.params || [])[0]))
            : schemaVersions;
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ rows: selected }) });
        }
        if (sql.includes('pragma_table_info')) {
          const table = sql.match(/pragma_table_info\('([^']+)'\)/)?.[1];
          const names = table === 'activity_log'
            ? ['id', 'created_at', 'action', 'title', 'detail', 'undo_payload']
            : ['id', 'folder_name', 'title', 'year', 'quality', 'imdb_id', 'imdb_id_source', 'poster_url', 'director', 'cast_list', 'overview', 'status', 'tags', 'clips', 'watch_status', 'media_type', 'season_number', 'episodes_json', 'tmdb_id', 'runtime', 'countries', 'genres', 'collected_at', 'tmdb_keywords', 'tmdb_synced_at', 'mbid'];
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ rows: names.map(name => ({ name })) })
          });
        }
        if (sql.includes('activity_log')) {
          const selected = sql.includes('WHERE id = ?')
            ? activity.filter(entry => entry.id === Number((body.params || [])[0]))
            : activity;
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ rows: selected }) });
        }
        if (sql.includes('SELECT id FROM wishlist_videos WHERE LOWER(title)')) {
          const [title, year] = body.params || [];
          const selected = rows.filter(row =>
            row.title?.toLowerCase() === String(title || '').toLowerCase() &&
            (!Number(year) || Number(row.year) === Number(year)) &&
            (row.media_type || 'movie') === 'movie'
          ).map(row => ({ id: row.id }));
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ rows: selected }) });
        }
        if (sql.includes('watch_status FROM wishlist_videos')) {
          const folderName = (body.params || [])[0];
          const row = rows.find(entry => entry.folder_name === folderName);
          const selected = row && sql.includes('SELECT title')
            ? [{ title: row.title, year: row.year, watch_status: row.watch_status }]
            : row ? [{ watch_status: row.watch_status }] : [];
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ rows: selected }) });
        }
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ rows }) });
      }
      if (url.includes('/sql/execute')) {
        const body = JSON.parse(route.request().postData() || '{}');
        const sql = String(body.sql || '');
        const params = body.params || [];
        executeStatements.push(sql);
        executeCalls.push({ sql, params });
        if (sql.includes('INSERT INTO schema_migrations')) {
          schemaVersions.push({ version: Number(params[0]) });
        }
        if (sql.includes('INSERT INTO activity_log')) {
          const id = nextActivityId++;
          activity.unshift({
            id,
            created_at: '2026-11-23 12:01',
            action: params[0],
            title: params[1],
            detail: params[2],
            undo_payload: params[3]
          });
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ changes: 1, lastInsertRowid: id })
          });
        }
        if (sql.startsWith('UPDATE wishlist_videos SET folder_name=')) {
          const [folder_name, title, year, imdb_id, poster_url, director, cast_list, overview, runtime, countries, genres, tmdb_keywords] = params; const oldFolderName = params.at(-1); const imdb_id_source = params.at(-2); const tmdb_id = params.at(-3);
          rows = rows.map(row => row.folder_name === oldFolderName
            ? { ...row, folder_name, title, year: Number(year), imdb_id, imdb_id_source, poster_url, director, cast_list, overview, runtime, countries, genres, tmdb_keywords, tmdb_id }
            : row);
        } else if (sql.includes('DELETE FROM wishlist_videos')) {
          rows = rows.filter(r => r.folder_name !== params.at(0));
        } else if (sql.includes('SET watch_status')) {
          rows = rows.map(r => r.folder_name === params.at(1) ? { ...r, watch_status: params.at(0) } : r);
        } else if (sql.includes('SET tags')) {
          rows = rows.map(r => r.folder_name === params.at(2) ? { ...r, tags: params.at(0), clips: params.at(1) } : r);
        } else if (sql.includes("UPDATE activity_log SET undo_payload")) {
          activity = activity.map(entry => entry.id === Number(params.at(0))
            ? { ...entry, undo_payload: '' }
            : entry);
        }
        const changes = sql.startsWith('UPDATE wishlist_videos SET folder_name=')
          ? Number(rows.some(row => row.folder_name === params[0]))
          : 1;
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ changes, ok: true }) });
      }
      if (url.toLowerCase().includes('/fs/readdir')) {
        const body = JSON.parse(route.request().postData() || '{}');
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ entries: rows.map(r => ({ name: r.folder_name, isDirectory: true, isFile: false })) })
        });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
    });
    await page.route('https://themoviedb.org**', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ results: [], episodes: [] }) })
    );
  };

  return {
    install,
    pageErrors,
    getRows: () => rows,
    getExecuteStatements: () => executeStatements,
    getExecuteCalls: () => executeCalls
  };
}

test('Catalog filters, tabs, layout modes, sort dropdown, watch status, and tag editor work without errors', async ({ page }) => {
  const { install, pageErrors, getRows } = setupMockBackend(page);
  await install();
  await page.goto('/');
  await page.locator('a[href="#listed"]').click();

  // Filter: combined title + year range + multi-tag AND
  const filterInput = page.getByPlaceholder('Filter title, director/artist, cast, tags, clips…');
  await filterInput.fill('star (1970-1980) [outer space, gorilla suit]');
  await expect(page.getByText('Star Crash')).toBeVisible();
  await expect(page.getByText('Miroir')).toHaveCount(0);

  // Filter: Damerau-Levenshtein fuzzy typo match
  await filterInput.fill('miroire');
  await expect(page.getByText('Miroir')).toBeVisible();
  await filterInput.click();

  // Type & layout & sort controls
  await page.getByRole('button', { name: 'TV', exact: true }).click();
  await expect(page.getByText('Happy Days')).toBeVisible();
  await expect(page.getByText('Miroir')).toHaveCount(0);
  await page.getByRole('button', { name: 'All', exact: true }).first().click();

  await page.getByRole('button', { name: 'Compact view' }).click();
  await page.getByRole('button', { name: 'Posters view' }).click();
  await page.getByRole('button', { name: 'Cards view' }).click();

  await page.getByRole('button', { name: 'Sort by availability' }).click();
  await page.getByRole('button', { name: 'Sort by release date' }).click();
  await page.getByRole('button', { name: 'Sort by shuffle' }).click();

  // Watch status & Tag editor on Star Crash
  const starCard = page.locator('article', { hasText: 'Star Crash' });
  await starCard.getByRole('button', { name: 'Mark Seen and Liked' }).click();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
  await expect.poll(() => getRows().find(row => row.folder_name === 'Star Crash (1978)')?.watch_status).toBe('liked');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.locator('.success-banner')).toContainText('Action undone.');
  await expect.poll(() => getRows().find(row => row.folder_name === 'Star Crash (1978)')?.watch_status).toBe('');
  await starCard.getByRole('button', { name: 'Tags' }).click();
  await starCard.getByPlaceholder(/Tags \(comma-separated/).fill('outer space, gorilla suit, cult');
  await starCard.getByRole('button', { name: 'Save' }).click();
  await expect(starCard.getByText('cult')).toBeVisible();

  expect(pageErrors).toEqual([]);
});

test('Audit unmatched cards remain inside the three-column grid', async ({ page }) => {
  await page.addInitScript(() => { window.__GUPPY_FORCE_HOST__ = true; });
  const { install, getRows } = setupMockBackend(page);
  await install();
  for (const row of getRows()) row.imdb_id = '';
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto('/');
  await page.locator('a[href="#listed"]').click();

  await page.getByRole('button', { name: 'Switch to Audit and Import' }).click();
  await page.getByRole('button', { name: /IMDb/ }).click();

  const grid = page.locator('.grid-3').first();
  await expect(grid.locator(':scope > article.catalog-entry')).toHaveCount(3);
  const layout = await grid.evaluate(element => {
    const gridRight = element.getBoundingClientRect().right;
    const cards = [...element.querySelectorAll(':scope > article.catalog-entry')];
    return {
      columns: getComputedStyle(element).gridTemplateColumns.split(/\s+/).length,
      gridRight,
      cardRights: cards.map(card => card.getBoundingClientRect().right)
    };
  });
  expect(layout.columns).toBe(3);
  expect(Math.max(...layout.cardRights)).toBeLessThanOrEqual(layout.gridRight + 1);
});

test('Undo remains available from Recent Activity', async ({ page }) => {
  await page.addInitScript(() => { window.__GUPPY_FORCE_HOST__ = true; });
  const { install, pageErrors, getRows } = setupMockBackend(page);
  await install();
  await page.goto('/');
  await page.locator('a[href="#listed"]').click();

  const starCard = page.locator('article', { hasText: 'Star Crash' });
  await starCard.getByRole('button', { name: 'Mark Seen and Liked' }).click();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Switch to Audit and Import' }).click();

  const activityRow = page.locator('.activity-log-row').filter({ hasText: 'Star Crash' });
  await expect(activityRow.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
  await activityRow.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => getRows().find(row => row.folder_name === 'Star Crash (1978)')?.watch_status).toBe('');
  await expect(activityRow.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0);

  expect(pageErrors).toEqual([]);
});

test('Movie & TV season detail views, header status filters, and Remove confirmation work without errors', async ({ page }) => {
  const { install, pageErrors } = setupMockBackend(page);
  await install();
  await page.goto('/');
  await page.getByRole('link', { name: '3 Listed' }).click();

  // Open TV Season detail page & go back
  await page.getByRole('button', { name: /Happy Days/i }).click();
  await expect(page.getByRole('heading', { name: /Happy Days.*Season 2/i })).toBeVisible();
  await page.getByRole('button', { name: 'Back', exact: true }).click();

  // Open Movie detail page & go back
  await page.getByRole('button', { name: 'Miroir', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Miroir/i })).toBeVisible();
  await page.getByRole('button', { name: 'Back', exact: true }).click();

  // Header status filter buttons
  await page.getByRole('link', { name: '2 Liked' }).click();
  await expect(page.getByText('Miroir')).toBeVisible();
  await page.getByRole('link', { name: '3 Listed' }).click();

  // Remove -> Delete? confirmation
  const miroCard = page.locator('article', { hasText: 'Miroir' });
  await miroCard.getByRole('button', { name: 'Remove' }).click();
  await miroCard.getByText('Delete?').click();
  await expect(page.getByText('Remove failed')).toHaveCount(0);

  expect(pageErrors).toEqual([]);
});

test('Universal Search displays results and Return to Catalog works without errors', async ({ page }) => {
  const { install, pageErrors } = setupMockBackend(page);
  await install();
  await page.goto('/');
  const listedBtn = page.locator('.status-filter-link').first();
  if (await listedBtn.isVisible().catch(() => false)) await listedBtn.click();

  const searchBox = page.getByLabel('Universal search');
  await searchBox.fill('Miroir');
  await searchBox.press('Enter');
  await expect(page.getByRole('heading', { name: /Results for “Miroir”/i })).toBeVisible();
  await page.getByRole('button', { name: 'Return to Catalog' }).click();
  await expect(page.getByText('Star Crash')).toBeVisible();

  expect(pageErrors).toEqual([]);
});

test('Audit / Import view renders Add Titles, Rescan Library, Catalog Health, and Recent Activity without errors', async ({ page }) => {
  await page.addInitScript(() => { window.__GUPPY_FORCE_HOST__ = true; });
  const { install, pageErrors } = setupMockBackend(page);
  await install();
  await page.goto('/');
  const listedBtn = page.locator('.status-filter-link').first();
  if (await listedBtn.isVisible().catch(() => false)) await listedBtn.click();

  await page.getByRole('button', { name: 'Switch to Audit and Import' }).click();
  await expect(page.getByRole('button', { name: 'Add Titles' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Library', exact: true })).toBeVisible();
  // File Library and Import Folder use distinct icons
  const fileLibSvg = await page.getByRole('button', { name: 'Audit', exact: true }).locator('svg').innerHTML();
  const importFolderSvg = await page.getByRole('button', { name: 'Import Folder' }).locator('svg').innerHTML();
  expect(fileLibSvg).not.toBe(importFolderSvg);
  await expect(page.getByRole('heading', { name: /Recent Activity/i })).toBeVisible();

  await page.getByRole('button', { name: 'Statistics', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Statistics/i })).toBeVisible();
  await expect(page.getByRole('heading', { name: /^Directors$/i })).toBeVisible();
  await expect(page.getByRole('heading', { name: /^Years/i })).toBeVisible();
  await page.getByRole('button', { name: /1947/ }).click();
  await expect(page.getByPlaceholder('Filter title, director/artist, cast, tags, clips…')).toHaveValue('(1947)');
  await page.getByRole('button', { name: 'Switch to Audit and Import' }).click();

  await page.getByRole('button', { name: 'Add Titles' }).click();
  await expect(page.locator('textarea').first()).toBeVisible();

  await page.locator('header').getByRole('button', { name: 'Help' }).click();
  await expect(page.getByRole('heading', { name: /Guppy Help & Reference/i })).toBeVisible();

  expect(pageErrors).toEqual([]);
});

test('Bulk import supports repeated removals and performs lightweight lookups', async ({ page }) => {
  await page.addInitScript(() => { window.__GUPPY_FORCE_HOST__ = true; });
  const { install, pageErrors } = setupMockBackend(page);
  await install();
  let movieSearches = 0;
  let bulkCandidateDetails = 0;
  await page.route(/themoviedb\.org/, async route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/search/movie')) {
      movieSearches++;
      const title = url.searchParams.get('query') || '';
      const year = url.searchParams.get('primary_release_year') || '2000';
      await new Promise(resolve => setTimeout(resolve, 80));
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          results: [{
            id: 1000 + Number(title.match(/(\d+)$/)?.[1] || 0),
            title,
            release_date: `${year}-01-01`,
            poster_path: '',
            adult: false
          }]
        })
      });
    }
    const movieId = Number(url.pathname.match(/\/3\/movie\/(\d+)(?:\/|$)/)?.[1]);
    if (movieId >= 1001 && movieId <= 1010) bulkCandidateDetails++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ results: [] }) });
  });

  await page.goto('/');
  const listedBtn = page.locator('.status-filter-link').first();
  if (await listedBtn.isVisible().catch(() => false)) await listedBtn.click();
  await page.getByRole('button', { name: 'Switch to Audit and Import' }).click();
  await expect(page.getByRole('button', { name: 'Library', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add Titles' }).click();
  const searchCountBefore = movieSearches;
  const detailCountBefore = bulkCandidateDetails;
  const bulkTitles = Array.from({ length: 10 }, (_, index) =>
    `Import Film ${index + 1} (${2000 + index})`
  );
  await page.locator('.bulk-box textarea').fill(bulkTitles.join('\n'));
  await page.getByRole('button', { name: 'Lookup All' }).click();

  const rows = page.locator('.bulk-box .bulk-row');
  await expect(rows).toHaveCount(10);
  await expect(rows.first().getByText('Searching TMDb…')).toBeVisible();
  await rows.first().getByRole('button', { name: 'Remove row' }).click();
  await expect(rows).toHaveCount(9);
  await expect(page.locator('.bulk-box select')).toHaveCount(9);
  expect(movieSearches - searchCountBefore).toBeLessThanOrEqual(20);
  expect(bulkCandidateDetails).toBe(detailCountBefore);

  for (let remaining = 8; remaining >= 0; remaining--) {
    await page.locator('.bulk-box button[aria-label="Remove row"]').first().click();
    await expect(rows).toHaveCount(remaining);
  }
  expect(pageErrors).toEqual([]);
});

test('Bulk import lets each row update status or import independently', async ({ page }) => {
  await page.addInitScript(() => { window.__GUPPY_FORCE_HOST__ = true; });
  const { install, getExecuteCalls, pageErrors } = setupMockBackend(page);
  await install();
  await page.route(/themoviedb\.org/, async route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/search/movie')) {
      const title = url.searchParams.get('query') || '';
      const year = url.searchParams.get('primary_release_year') || '2000';
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          results: [{
            id: title === 'Miroir' ? 12345 : 99001,
            title,
            release_date: `${year}-01-01`,
            poster_path: '',
            adult: false
          }]
        })
      });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({}) });
  });

  await page.goto('/');
  const listedBtn = page.locator('.status-filter-link').first();
  if (await listedBtn.isVisible().catch(() => false)) await listedBtn.click();
  await page.getByRole('button', { name: 'Switch to Audit and Import' }).click();
  await page.getByRole('button', { name: 'Add Titles' }).click();
  await page.locator('.bulk-box textarea').fill('Miroir (1947)\nFresh Batch Film (2024)');
  await page.getByRole('button', { name: 'Lookup All' }).click();

  const miroir = page.locator('.bulk-box .bulk-row').filter({ hasText: 'Already Logged' });
  const fresh = page.locator('.bulk-box .bulk-row').filter({ hasText: 'Fresh Batch Film' });
  await expect(miroir).toHaveCount(1);
  await expect(fresh).toHaveCount(1);
  await expect(page.getByRole('button', { name: /Add \d+ Matched to Not Available/ })).toHaveCount(0);

  await miroir.getByRole('button', { name: 'Mark Seen and Disliked' }).click();
  await miroir.getByRole('button', { name: 'Save Status' }).click();
  await expect(miroir).toHaveCount(0);
  await expect(page.locator('.bulk-box textarea')).toHaveValue('Fresh Batch Film (2024)');
  expect(getExecuteCalls().some(call =>
    call.sql.includes('UPDATE wishlist_videos SET watch_status = ? WHERE folder_name = ?') &&
    call.params[0] === 'disliked' &&
    call.params[1] === 'Miroir (1947)'
  )).toBe(true);

  await fresh.getByRole('button', { name: 'Import Fresh Batch Film' }).click();
  await expect(fresh).toHaveCount(0);
  await expect(page.locator('.bulk-box textarea')).toHaveValue('');
  expect(getExecuteCalls().some(call =>
    call.sql.includes('INSERT INTO wishlist_videos') &&
    call.params.includes('Fresh Batch Film')
  )).toBe(true);
  expect(pageErrors).toEqual([]);
});

test('Re-matching Cannon Fodder attaches IMDb link automatically in Audit view', async ({ page }) => {
  await page.addInitScript(() => { window.__GUPPY_FORCE_HOST__ = true; });
  const { install, getExecuteCalls, getRows } = setupMockBackend(page);
  await install();
  const cannonFodder = getRows()[0];
  cannonFodder.folder_name = '1971 - Cannon Fodder [1080p]';
  cannonFodder.title = 'Cannon Fodder';
  cannonFodder.year = 1971;
  cannonFodder.director = 'Vera Neubauer';
  cannonFodder.imdb_id = '';
  cannonFodder.imdb_id_source = '';
  cannonFodder.tmdb_id = 959521;
  await page.route('**/api/imdb-suggest**', async route => {
    const query = new URL(route.request().url()).searchParams.get('q');
    const suggestions = query === 'Cannon Fodder 1971'
      ? [{ id: 'tt37545848', l: 'Cannon fodder', y: 1971 }]
      : [];
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ d: suggestions })
    });
  });
  await page.route(/themoviedb\.org|imdb\.com|wikidata\.org/, async (route) => {
    const url = route.request().url();
    if (url.includes('themoviedb.org/3/search/movie')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          results: [{ id: 959521, title: 'Cannon Fodder', release_date: '1971-01-01', poster_path: '/cf71.jpg', overview: 'Animated short.' }]
        })
      });
    }
    if (url.includes('themoviedb.org/3/movie/959521')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 959521,
          title: 'Cannon Fodder',
          release_date: '1971-01-01',
          poster_path: '/cf71.jpg',
          imdb_id: null,
          overview: 'Animated short.',
          credits: { crew: [{ job: 'Director', name: 'Vera Neubauer' }], cast: [] }
        })
      });
    }
    if (url.includes('media-imdb.com') || url.includes('wikidata.org')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({}) });
    }
    return route.continue();
  });

  await page.goto('/');
  const listedBtn = page.locator('.status-filter-link').first();
  if (await listedBtn.isVisible().catch(() => false)) await listedBtn.click();
  await page.getByRole('button', { name: 'Switch to Audit and Import' }).click();
  await page.getByRole('button', { name: /IMDb 1/ }).click();

  const firstCard = page.locator('article.catalog-entry').filter({ hasText: 'Cannon Fodder' }).first();
  await firstCard.hover();
  await firstCard.getByRole('button', { name: 'Lookup' }).click();
  const lookupInput = page.locator('form.relookup-bar input[type="text"]').first();
  await lookupInput.fill('Cannon Fodder (1971) [Vera Neubauer]');
  await page.locator('form.relookup-bar button[type="submit"]').first().click();

  const candidate = page.locator('.candidate-row').first();
  await expect(candidate).toBeVisible();
  await candidate.click();

  await expect(page.getByRole('button', { name: /IMDb 0/ })).toBeVisible();
  expect(getRows()[0].imdb_id).toBe('tt37545848');
  const updateCall = getExecuteCalls().find(call => call.sql.startsWith('UPDATE wishlist_videos SET folder_name='));
  expect(updateCall?.params[3]).toBe('tt37545848');
  expect(updateCall?.params.at(-1)).toBe('1971 - Cannon Fodder [1080p]');
  expect(updateCall?.params.at(-2)).toBe('imdb-suggestion');
  const metadataActivityCalls = getExecuteCalls().filter(call =>
    call.sql.includes('INSERT INTO activity_log') && call.params[0] === 'Updated Metadata'
  );
  expect(metadataActivityCalls).toHaveLength(1);
  expect(metadataActivityCalls[0].params[2]).toContain('tt37545848');
});

test('Unmatched metadata lookup reports unavailable IMDb services instead of a no-match', async ({ page }) => {
  await page.addInitScript(() => { window.__GUPPY_FORCE_HOST__ = true; });
  const { install, getRows } = setupMockBackend(page);
  await install();
  const target = getRows()[0];
  target.folder_name = '1971 - Cannon Fodder [1080p]';
  target.title = 'Cannon Fodder';
  target.year = 1971;
  target.director = 'Vera Neubauer';
  target.imdb_id = '';
  target.imdb_id_source = '';
  target.tmdb_id = 959524;

  await page.route('**/api/imdb-suggest**', route =>
    route.fulfill({ status: 503, body: 'IMDb lookup unavailable' })
  );
  await page.route(/themoviedb\.org|wikidata\.org/, async route => {
    const url = route.request().url();
    if (url.includes('/3/search/movie')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          results: [{ id: 959524, title: 'Cannon Fodder', release_date: '1971-01-01' }]
        })
      });
    }
    if (url.includes('/3/movie/959524/external_ids')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ imdb_id: null }) });
    }
    if (url.includes('/3/movie/959524')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 959524,
          title: 'Cannon Fodder',
          release_date: '1971-01-01',
          external_ids: {},
          credits: { crew: [{ job: 'Director', name: 'Vera Neubauer' }], cast: [] }
        })
      });
    }
    if (url.includes('wikidata.org')) {
      return route.fulfill({ status: 503, body: 'Wikidata unavailable' });
    }
    return route.continue();
  });

  await page.goto('/');
  const listedBtn = page.locator('.status-filter-link').first();
  if (await listedBtn.isVisible().catch(() => false)) await listedBtn.click();
  await page.getByRole('button', { name: 'Switch to Audit and Import' }).click();
  await page.getByRole('button', { name: /IMDb 1/ }).click();
  const card = page.locator('article.catalog-entry').filter({ hasText: 'Cannon Fodder' }).first();
  await card.hover();
  await card.getByRole('button', { name: 'Lookup' }).click();
  await page.locator('form.relookup-bar input[type="text"]').first().fill('Cannon Fodder (1971) [Vera Neubauer]');
  await page.locator('form.relookup-bar button[type="submit"]').first().click();
  await page.locator('.candidate-row').first().click();

  await expect(page.getByRole('alert').filter({ hasText: 'IMDb lookup failed' })).toBeVisible();
  await expect(page.getByRole('button', { name: /IMDb 1/ })).toBeVisible();
  expect(getRows()[0].imdb_id).toBe('');
});

test('Connection refresh disables and animates the refresh control while checking', async ({ page }) => {
  const { install } = setupMockBackend(page);
  await install();
  await page.route('**/health', async route => {
    await new Promise(resolve => setTimeout(resolve, 600));
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true })
    });
  });

  await page.goto('/');
  const listedBtn = page.locator('.status-filter-link').first();
  if (await listedBtn.isVisible().catch(() => false)) await listedBtn.click();
  await expect(page.getByText('Remote', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'http://192.168.50' })).toBeVisible();
  await page.getByRole('button', { name: 'Recheck' }).click();
  const refreshing = page.getByRole('button', { name: 'Refreshing connection' });
  await expect(refreshing).toBeDisabled();
  await expect(refreshing.locator('svg')).toHaveClass(/spin/);
  await expect(page.getByRole('button', { name: 'Recheck' })).toBeEnabled({ timeout: 5000 });
});

test('MovieDetailView renders tagline above title, full crew, ages, and PersonView caches bio without match pills', async ({ page }) => {
  const { install, getRows } = setupMockBackend(page);
  getRows().push({
    folder_name: '1984 - Gremlins [1080p] [imdbid-tt0087363]',
    title: 'Gremlins',
    year: 1984,
    quality: '1080p',
    director: 'Joe Dante',
    cast_list: 'Zach Galligan, Dick Miller',
    tmdb_id: 927,
    imdb_id: 'tt0087363',
    media_type: 'movie',
    status: 'owned',
    watch_status: 'liked',
    detail_json: JSON.stringify({
      release_date: '1984-06-08',
      tagline: 'Cute. Clever. Mischievous. Intelligent. Dangerous.',
      overview: 'A gadget salesman brings home a Mogwai.',
      director: 'Joe Dante',
      directorPeople: [{ id: 10308, name: 'Joe Dante', gender: 2, job: 'Director' }],
      writers: 'Chris Columbus',
      writerPeople: [{ id: 10965, name: 'Chris Columbus', gender: 2, job: 'Writer' }],
      cinematographer: 'John Hora',
      dpPeople: [{ id: 12001, name: 'John Hora', gender: 2, job: 'Director of Photography' }],
      fullCast: [
        { id: 14101, name: 'Zach Galligan', gender: 2, character: 'Billy Peltzer' },
        { id: 4176, name: 'Dick Miller', gender: 2, character: 'Murray Futterman' }
      ],
      fullCrew: [
        { id: 15001, name: 'Jerry Goldsmith', gender: 2, job: 'Original Music Composer' },
        { id: 15002, name: 'Linda Matthews', gender: 1, job: 'Costume Design' }
      ],
      altTitles: [
        { title: 'Gremlins: Kleine Monster', country: 'DE', type: '' }
      ],
      runtime: 106,
      countries: 'United States',
      genres: 'Fantasy, Horror, Comedy'
    })
  });
  await install();

  await page.route('**://api.themoviedb.org/**', async route => {
    const url = route.request().url();
    if (url.includes('/3/movie/927')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 927,
          title: 'Gremlins',
          release_date: '1984-06-08',
          tagline: 'Cute. Clever. Mischievous. Intelligent. Dangerous.',
          overview: 'A gadget salesman brings home a Mogwai.',
          runtime: 106,
          production_countries: [{ name: 'United States' }],
          genres: [{ name: 'Fantasy' }, { name: 'Horror' }, { name: 'Comedy' }],
          titles: [{ title: 'Gremlins: Kleine Monster', iso_3166_1: 'DE', type: '' }], results: [{ title: 'Gremlins: Kleine Monster', iso_3166_1: 'DE', type: '' }], alternative_titles: { titles: [{ title: 'Gremlins: Kleine Monster', iso_3166_1: 'DE', type: '' }], results: [{ title: 'Gremlins: Kleine Monster', iso_3166_1: 'DE', type: '' }] },
          credits: {
            cast: [
              { id: 14101, name: 'Zach Galligan', gender: 2, character: 'Billy Peltzer' },
              { id: 4176, name: 'Dick Miller', gender: 2, character: 'Murray Futterman' }
            ],
            crew: [
              { id: 10308, name: 'Joe Dante', gender: 2, job: 'Director', department: 'Directing' },
              { id: 10965, name: 'Chris Columbus', gender: 2, job: 'Writer', department: 'Writing' },
              { id: 12001, name: 'John Hora', gender: 2, job: 'Director of Photography', department: 'Camera' },
              { id: 15001, name: 'Jerry Goldsmith', gender: 2, job: 'Original Music Composer', department: 'Sound' },
              { id: 15002, name: 'Linda Matthews', gender: 1, job: 'Costume Design', department: 'Costume & Make-Up' }
            ]
          }
        })
      });
    }
    if (url.includes('/3/person/4176/combined_credits')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          cast: [{ id: 927, media_type: 'movie', title: 'Gremlins', release_date: '1984-06-08', character: 'Murray Futterman' }],
          crew: []
        })
      });
    }
    if (url.includes('/3/person/4176')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 4176,
          name: 'Dick Miller',
          gender: 2,
          birthday: '1928-12-25',
          deathday: '2019-01-30',
          place_of_birth: 'New York City, New York, USA'
        })
      });
    }
    if (url.includes('/3/person/')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ id: 10308, name: 'Joe Dante', gender: 2, birthday: '1946-11-28', deathday: '', place_of_birth: 'Morristown, New Jersey, USA' })
      });
    }
    if (url.includes('/3/search/person')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          results: [
            { id: 4176, name: 'Dick Miller', known_for_department: 'Acting', known_for: [{ title: 'Gremlins' }] },
            { id: 99999, name: 'Dick Miller', known_for_department: 'Crew', known_for: [{ title: 'Other Film' }] }
          ]
        })
      });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({}) });
  });

  await page.goto('/');
  await page.locator('a[href="#listed"]').click();
  const card = page.locator('article.catalog-entry').filter({ hasText: 'Gremlins' }).first();
  await card.getByRole('button', { name: 'Gremlins', exact: true }).click();

  await expect(page.getByText('Cute. Clever. Mischievous. Intelligent. Dangerous.')).toBeVisible();
  await expect(page.getByText(/Gremlins: Kleine Monster/)).toBeVisible();
  await expect(page.getByText('Crew (2)')).toBeVisible();
  await expect(page.getByText('Jerry Goldsmith')).toBeVisible();
  await expect(page.getByText('Costume Design')).toBeVisible();

  await page.getByRole('button', { name: 'Dick Miller' }).first().click();
  await expect(page.getByText('Born 1928-12-25 in New York City, New York, USA · Died 2019-01-30')).toBeVisible();
  await expect(page.getByText('Matches:')).toHaveCount(0);
});

test('Host drive status resolves without hanging and PersonView separates Records with band roles from Film Credits', async ({ page }) => {
  await page.addInitScript(() => { window.__GUPPY_FORCE_HOST__ = true; });
  const { install, pageErrors } = setupMockBackend(page);
  await install();

  const okJson = (route, data) => route.fulfill({
    status: 200,
    headers: { 'Access-Control-Allow-Origin': '*' },
    contentType: 'application/json',
    body: JSON.stringify(data)
  });

  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.includes('/health')) return okJson(route, { ok: true });
    if (url.includes('/3/search/person')) return okJson(route, { results: [{ id: 10592, name: 'Paul McCartney', known_for_department: 'Sound', known_for: [{ title: "A Hard Day's Night" }] }] });
    if (url.includes('/3/person/10592/combined_credits')) return okJson(route, { cast: [{ id: 704, media_type: 'movie', title: "A Hard Day's Night", release_date: '1964-07-06', character: 'Paul' }], crew: [] });
    if (url.includes('/3/person/10592')) return okJson(route, { id: 10592, name: 'Paul McCartney', gender: 2, birthday: '1942-06-18', deathday: '', place_of_birth: 'Liverpool, England, UK' });
    if (url.includes('/artist/ba550d0a-3ac5-4aca-81de-82527e96573c')) return okJson(route, { id: 'ba550d0a-3ac5-4aca-81de-82527e96573c', name: 'Paul McCartney', relations: [{ type: 'member of band', direction: 'forward', attributes: ['bass guitar', 'vocals'], artist: { id: 'b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d', name: 'The Beatles' } }] });
    if (url.includes('musicbrainz') && url.includes('/artist')) return okJson(route, { artists: [{ id: 'ba550d0a-3ac5-4aca-81de-82527e96573c', name: 'Paul McCartney', score: 100 }] });
    if (url.includes('musicbrainz') && url.includes('/release-group')) {
      const isBeatles = url.includes('b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d');
      return okJson(route, { 'release-groups': isBeatles ? [{ id: 'rg-abbey', title: 'Abbey Road', 'first-release-date': '1969-09-26', 'primary-type': 'Album', 'artist-credit': [{ name: 'The Beatles' }] }] : [{ id: 'rg-ram', title: 'Ram', 'first-release-date': '1971-05-17', 'primary-type': 'Album', 'artist-credit': [{ name: 'Paul McCartney' }] }] });
    }
    if (url.includes('musicbrainz') && url.includes('/recording')) return okJson(route, { recordings: [] });
    return route.fallback();
  });

  await page.goto('/');
  await expect(page.locator('.conn-bar')).toContainText('Local');
  await expect(page.locator('.conn-bar')).not.toContainText('Checking…');

  const searchBox = page.getByLabel('Universal search');
  await searchBox.fill('Paul McCartney');
  await searchBox.press('Enter');
  await page.getByRole('button', { name: 'Paul McCartney', exact: true }).first().click();

  await expect(page.getByRole('heading', { name: /1 Film Credits/i })).toBeVisible();
  await expect(page.getByRole('heading', { name: /2 Records/i })).toBeVisible({ timeout: 10000 });
  await expect(page.getByText('Abbey Road')).toBeVisible();
  await expect(page.getByRole('button', { name: 'The Beatles' })).toBeVisible();
  await expect(page.getByText('bass guitar, vocals')).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test('PersonView renders discography when TMDB has no person match and adds Wanted record on dot click', async ({ page }) => {
  await page.addInitScript(() => { window.__GUPPY_FORCE_HOST__ = true; });
  const { install, pageErrors, getExecuteCalls } = setupMockBackend(page);
  await install();

  const okJson = (route, data) => route.fulfill({
    status: 200,
    headers: { 'Access-Control-Allow-Origin': '*' },
    contentType: 'application/json',
    body: JSON.stringify(data)
  });

  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.includes('/health')) return okJson(route, { ok: true });
    if (url.includes('/3/search/person')) return okJson(route, { results: [] });
    if (url.includes('/3/search/multi')) return okJson(route, { results: [] });
    if (url.includes('/artist/ck-mbid')) return okJson(route, { id: 'ck-mbid', name: 'Carol Kaye', relations: [] });
    if (url.includes('musicbrainz') && url.includes('/artist')) return okJson(route, { artists: [{ id: 'ck-mbid', name: 'Carol Kaye', score: 100 }] });
    if (url.includes('musicbrainz') && url.includes('/release-group')) return okJson(route, { 'release-groups': [] });
    if (url.includes('musicbrainz') && url.includes('/recording')) {
      return okJson(route, {
        recordings: [{
          id: 'rec-pet',
          title: "Wouldn't It Be Nice",
          relations: [{ type: 'instrument', attributes: ['bass guitar'], artist: { id: 'ck-mbid', name: 'Carol Kaye' } }],
          'release-groups': [{ id: 'rg-pet-sounds', title: 'Pet Sounds', 'first-release-date': '1966-05-16', 'primary-type': 'Album', 'artist-credit': [{ name: 'The Beach Boys' }] }]
        }]
      });
    }
    return route.fallback();
  });

  await page.goto('/');
  const searchBox = page.getByLabel('Universal search');
  await searchBox.fill('Carol Kaye');
  await searchBox.press('Enter');
  await page.getByRole('button', { name: /Browse Credits & Discography for “Carol Kaye”/i }).click();

  await expect(page.getByRole('heading', { name: /1 Session Appearance/i })).toBeVisible({ timeout: 10000 });
  await expect(page.getByText('Pet Sounds')).toBeVisible();
  await expect(page.getByText('bass guitar')).toBeVisible();

  await page.getByRole('button', { name: 'Liked' }).first().click();
  await expect.poll(() => getExecuteCalls().some(c => c.sql.includes('INSERT OR REPLACE INTO wishlist_videos') && c.params.includes('Pet Sounds'))).toBe(true);
  expect(pageErrors).toEqual([]);
});

test('Clicking another person from inside PersonView loads the new person instead of reusing the previous person', async ({ page }) => {
  await page.addInitScript(() => { window.__GUPPY_FORCE_HOST__ = true; });
  const { install, pageErrors } = setupMockBackend(page);
  await install();

  const okJson = (route, data) => route.fulfill({
    status: 200,
    headers: { 'Access-Control-Allow-Origin': '*' },
    contentType: 'application/json',
    body: JSON.stringify(data)
  });

  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.includes('/health')) return okJson(route, { ok: true });
    if (url.includes('/3/search/person')) {
      const isRaquel = url.includes('Raquel');
      return okJson(route, {
        results: isRaquel
          ? [{ id: 17191, name: 'Raquel Welch', known_for_department: 'Acting', known_for: [{ title: 'One Million Years B.C.' }] }]
          : [{ id: 15149, name: 'Richard Benjamin', known_for_department: 'Directing', known_for: [{ title: 'My Favorite Year' }] }]
      });
    }
    if (url.includes('/3/movie/18442')) return okJson(route, { id: 18442, title: 'My Favorite Year', credits: { cast: [{ id: 17191, name: 'Raquel Welch' }], crew: [] } });
    if (url.includes('/3/person/15149/combined_credits')) {
      return okJson(route, {
        cast: [],
        crew: [{ id: 18442, media_type: 'movie', title: 'My Favorite Year', release_date: '1982-10-01', job: 'Director', department: 'Directing', cast: [{ id: 17191, name: 'Raquel Welch' }] }]
      });
    }
    if (url.includes('/3/person/15149')) {
      return okJson(route, { id: 15149, name: 'Richard Benjamin', gender: 2, birthday: '1938-05-22', deathday: '', place_of_birth: 'New York City, New York, USA' });
    }
    if (url.includes('/3/person/17191/combined_credits')) {
      return okJson(route, {
        cast: [{ id: 11525, media_type: 'movie', title: 'One Million Years B.C.', release_date: '1966-12-30', character: 'Loana' }],
        crew: []
      });
    }
    if (url.includes('/3/person/17191')) {
      return okJson(route, { id: 17191, name: 'Raquel Welch', gender: 1, birthday: '1940-09-05', deathday: '2023-02-15', place_of_birth: 'Chicago, Illinois, USA' });
    }
    if (url.includes('musicbrainz')) return okJson(route, { artists: [], 'release-groups': [], recordings: [] });
    return route.fallback();
  });

  await page.goto('/');
  const searchBox = page.getByLabel('Universal search');
  await searchBox.fill('Richard Benjamin');
  await searchBox.press('Enter');
  await page.getByRole('button', { name: 'Richard Benjamin', exact: true }).first().click();

  await expect(page.getByRole('heading', { name: /1 Directed by Richard Benjamin/i })).toBeVisible();
  await page.getByRole('button', { name: 'Raquel Welch' }).first().click();

  await expect(page.getByRole('heading', { name: 'Raquel Welch' })).toBeVisible();
  await expect(page.getByText('Born 1940-09-05 in Chicago, Illinois, USA · Died 2023-02-15')).toBeVisible();
  await expect(page.getByRole('heading', { name: /1 Film Credits/i })).toBeVisible();
  await expect(page.getByText('One Million Years B.C.')).toBeVisible();
  await expect(page.getByText('My Favorite Year')).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

test('PersonView separates main Records, Compilations, and Session Appearances into distinct sections', async ({ page }) => {
  await page.addInitScript(() => { window.__GUPPY_FORCE_HOST__ = true; });
  const { install, pageErrors } = setupMockBackend(page);
  await install();

  const okJson = (route, data) => route.fulfill({
    status: 200,
    headers: { 'Access-Control-Allow-Origin': '*' },
    contentType: 'application/json',
    body: JSON.stringify(data)
  });

  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.includes('/health')) return okJson(route, { ok: true });
    if (url.includes('/3/search/person')) return okJson(route, { results: [{ id: 1210, name: 'Sting', known_for_department: 'Acting', known_for: [{ title: 'Dune' }] }] });
    if (url.includes('/3/person/1210/combined_credits')) return okJson(route, { cast: [{ id: 841, media_type: 'movie', title: 'Dune', release_date: '1984-12-14', character: 'Feyd-Rautha' }], crew: [] });
    if (url.includes('/3/person/1210')) return okJson(route, { id: 1210, name: 'Sting', gender: 2, birthday: '1951-10-02', deathday: '', place_of_birth: 'Wallsend, England, UK' });
    if (url.includes('/artist/sting-mbid')) return okJson(route, { id: 'sting-mbid', name: 'Sting', relations: [{ type: 'member of band', direction: 'forward', attributes: ['bass guitar', 'vocals'], artist: { id: 'police-mbid', name: 'The Police' } }] });
    if (url.includes('musicbrainz') && url.includes('/artist')) return okJson(route, { artists: [{ id: 'sting-mbid', name: 'Sting', score: 100 }] });
    if (url.includes('musicbrainz') && url.includes('/release-group')) {
      const isPolice = url.includes('police-mbid');
      return okJson(route, {
        'release-groups': isPolice
          ? [{ id: 'rg-synch', title: 'Synchronicity', 'first-release-date': '1983-06-17', 'primary-type': 'Album', 'secondary-types': [], 'artist-credit': [{ name: 'The Police' }] }]
          : [
              { id: 'rg-ten', title: "Ten Summoner's Tales", 'first-release-date': '1993-03-09', 'primary-type': 'Album', 'secondary-types': [], 'artist-credit': [{ name: 'Sting' }] },
              { id: 'rg-comp', title: 'Fields of Gold', 'first-release-date': '1994-11-08', 'primary-type': 'Album', 'secondary-types': ['Compilation'], 'artist-credit': [{ name: 'Sting' }] }
            ]
      });
    }
    if (url.includes('musicbrainz') && url.includes('/recording')) {
      return okJson(route, {
        recordings: [{
          id: 'rec-bia',
          title: 'Money for Nothing',
          relations: [{ type: 'vocal', attributes: ['backing vocals'], artist: { id: 'sting-mbid', name: 'Sting' } }],
          'release-groups': [{ id: 'rg-bia', title: 'Brothers in Arms', 'first-release-date': '1985-05-13', 'primary-type': 'Album', 'secondary-types': [], 'artist-credit': [{ name: 'Dire Straits' }] }]
        }]
      });
    }
    return route.fallback();
  });

  await page.goto('/');
  const searchBox = page.getByLabel('Universal search');
  await searchBox.fill('Sting');
  await searchBox.press('Enter');
  await page.getByRole('button', { name: 'Sting', exact: true }).first().click();

  await expect(page.getByRole('heading', { name: /2 Records/i })).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole('heading', { name: /1 Compilation/i })).toBeVisible();
  await expect(page.getByRole('heading', { name: /1 Session Appearance/i })).toBeVisible();
  await expect(page.getByText('Synchronicity')).toBeVisible();
  await expect(page.getByText('Fields of Gold')).toBeVisible();
  await expect(page.getByText('Brothers in Arms')).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test('Universal search separates and orders results cleanly by Cast and Crew, Movies, TV Shows, and Records', async ({ page }) => {
  await page.addInitScript(() => { window.__GUPPY_FORCE_HOST__ = true; });
  const { install, pageErrors } = setupMockBackend(page);
  await install();

  const okJson = (route, data) => route.fulfill({
    status: 200,
    headers: { 'Access-Control-Allow-Origin': '*' },
    contentType: 'application/json',
    body: JSON.stringify(data)
  });

  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.includes('/health')) return okJson(route, { ok: true });
    if (url.includes('/3/search/person')) {
      return okJson(route, { results: [{ id: 138, name: 'Quentin Tarantino', known_for_department: 'Directing', popularity: 30, known_for: [{ title: 'Pulp Fiction' }] }] });
    }
    if (url.includes('/3/search/movie')) {
      return okJson(route, { results: [
        { id: 680, title: 'Pulp Fiction', release_date: '1994-09-10', popularity: 55, overview: 'Hitmen in LA.' },
        { id: 500, title: 'Reservoir Dogs', release_date: '1992-09-02', popularity: 40, overview: 'Heist gone wrong.' }
      ] });
    }
    if (url.includes('/3/search/tv')) {
      return okJson(route, { results: [{ id: 1412, name: 'CSI: Crime Scene Investigation', first_air_date: '2000-10-06', popularity: 35, overview: 'Las Vegas forensics.' }] });
    }
    if (url.includes('/3/movie/680') || url.includes('/3/movie/500') || url.includes('/3/tv/1412')) {
      return okJson(route, { credits: { cast: [], crew: [] }, external_ids: {} });
    }
    if (url.includes('musicbrainz') && url.includes('/release-group')) {
      return okJson(route, { 'release-groups': [{ id: 'rg-pf-ost', title: 'Pulp Fiction (Music From the Motion Picture)', 'first-release-date': '1994-09-27', 'primary-type': 'Album', 'artist-credit': [{ name: 'Various Artists' }] }] });
    }
    return route.fallback();
  });

  await page.goto('/');
  const searchBox = page.getByLabel('Universal search');
  await searchBox.fill('Pulp Fiction');
  await searchBox.press('Enter');

  const peopleH = page.getByRole('heading', { name: /1 Cast and Crew/i });
  const moviesH = page.getByRole('heading', { name: /2 Movies/i });
  const tvH = page.getByRole('heading', { name: /1 TV Show/i });
  const recordsH = page.getByRole('heading', { name: /1 Record/i });

  await expect(peopleH).toBeVisible({ timeout: 10000 });
  await expect(moviesH).toBeVisible();
  await expect(tvH).toBeVisible();
  await expect(recordsH).toBeVisible();

  const yPeople = (await peopleH.boundingBox()).y;
  const yMovies = (await moviesH.boundingBox()).y;
  const yTv = (await tvH.boundingBox()).y;
  const yRecords = (await recordsH.boundingBox()).y;
  expect(yPeople).toBeLessThan(yMovies);
  expect(yMovies).toBeLessThan(yTv);
  expect(yTv).toBeLessThan(yRecords);
  expect(pageErrors).toEqual([]);
});

test('Help view opens from header and displays keyboard shortcuts and setup guide', async ({ page }) => {
  await page.addInitScript(() => { window.__GUPPY_FORCE_HOST__ = true; });
  const { install, pageErrors } = setupMockBackend(page);
  await install();

  await page.goto('/');
  await page.getByRole('button', { name: 'Switch to Audit and Import' }).click();
  await page.getByRole('button', { name: 'Help' }).click();
  await expect(page.getByRole('heading', { name: /Help|Guide|Shortcuts|Search/i }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Return to Catalog' }).click();
  await expect(page.getByText('Star Crash')).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test('Record detail view renders tracklist, label, and runtime cleanly', async ({ page }) => {
  await page.addInitScript(() => { window.__GUPPY_FORCE_HOST__ = true; });
  const { install, getRows, pageErrors } = setupMockBackend(page);
  await install();

  getRows().push({
    id: 99,
    folder_name: '1959 - Miles Davis - Kind of Blue [FLAC] [mbid-rg-kob]',
    title: 'Kind of Blue',
    year: '1959',
    director: 'Miles Davis',
    cast_list: 'John Coltrane, Bill Evans, Cannonball Adderley',
    genres: 'Modal Jazz, Jazz',
    countries: 'Columbia',
    quality: 'FLAC',
    media_type: 'audio',
    mbid: 'rg-kob',
    status: 'owned',
    watch_status: 'liked',
    overview: '1. So What (9:22)\n2. Freddie Freeloader (9:49)',
    episodes_json: JSON.stringify([
      { track_number: 1, name: 'So What', duration_ms: 562000, file_name: '01 - So What.flac' },
      { track_number: 2, name: 'Freddie Freeloader', duration_ms: 589000, file_name: '02 - Freddie Freeloader.flac' }
    ])
  });

  await page.goto('/');
  await page.locator('a[href="#listed"]').click();
  await page.getByRole('button', { name: 'Kind of Blue' }).first().click();

  await expect(page.getByText('Kind of Blue').first()).toBeVisible();
  await expect(page.getByText('So What').first()).toBeVisible();
  await expect(page.getByText('Freddie Freeloader').first()).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test('Catalog entry lookup editor opens inline title/year fields cleanly', async ({ page }) => {
  await page.addInitScript(() => { window.__GUPPY_FORCE_HOST__ = true; });
  const { install, pageErrors } = setupMockBackend(page);
  await install();

  await page.goto('/');
  await page.locator('a[href="#listed"]').click();
  const card = page.locator('article', { hasText: 'Star Crash' }).first();
  await card.getByRole('button', { name: 'Lookup' }).click();
  const titleInput = card.getByPlaceholder(/Title/i).first();
  await expect(titleInput).toBeVisible();
  await titleInput.fill('Starcrash');
  await expect(titleInput).toHaveValue('Starcrash');
  expect(pageErrors).toEqual([]);
});

test('PersonView lists exact guest episodes below season pills for TV shows', async ({ page }) => {
  await page.addInitScript(() => { window.__GUPPY_FORCE_HOST__ = true; });
  const { install, pageErrors } = setupMockBackend(page);
  await install();

  const okJson = (route, data) => route.fulfill({
    status: 200,
    headers: { 'Access-Control-Allow-Origin': '*' },
    contentType: 'application/json',
    body: JSON.stringify(data)
  });

  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.includes('/health')) return okJson(route, { ok: true });
    if (url.includes('/3/search/person')) {
      return okJson(route, { results: [{ id: 88101, name: 'Tina Louise', known_for_department: 'Acting', popularity: 12 }] });
    }
    if (url.includes('/3/person/88101/combined_credits')) {
      return okJson(route, {
        cast: [{ id: 1900, media_type: 'tv', name: 'Knight Rider', first_air_date: '1982-09-26', character: 'Anne Tyler', episode_count: 1 }],
        crew: []
      });
    }
    if (url.includes('/3/tv/1900/season/1')) {
      return okJson(route, {
        season_number: 1,
        episodes: [{
          episode_number: 17,
          name: 'Chariot of Gold',
          air_date: '1983-02-11',
          guest_stars: [{ id: 88101, name: 'Tina Louise', character: 'Anne Tyler' }]
        }]
      });
    }
    if (url.includes('/3/tv/1900/season/2')) {
      return okJson(route, { season_number: 2, episodes: [] });
    }
    if (url.includes('/3/tv/1900')) {
      return okJson(route, { id: 1900, name: 'Knight Rider', seasons: [{ season_number: 1 }, { season_number: 2 }] });
    }
    if (url.includes('/3/person/88101')) {
      return okJson(route, { id: 88101, name: 'Tina Louise', gender: 1, birthday: '1934-02-11' });
    }
    return route.fallback();
  });

  await page.goto('/');
  const searchBox = page.getByLabel('Universal search');
  await searchBox.fill('Tina Louise');
  await searchBox.press('Enter');
  await page.getByRole('button', { name: 'Tina Louise', exact: true }).first().click();

  await expect(page.getByRole('button', { name: 'S01', exact: true })).toBeVisible({ timeout: 10000 });
  await expect(page.getByRole('button', { name: 'S02' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'S01E17' })).toBeVisible();
  await expect(page.getByText('Chariot of Gold')).toBeVisible();
  expect(pageErrors).toEqual([]);
});


test('Card status overlay displays From -> To status and Activity Log filters by title, type, and date', async ({ page }) => {
  await page.addInitScript(() => { window.__GUPPY_FORCE_HOST__ = true; });
  const { install, pageErrors, getRows } = setupMockBackend(page);
  await install();
  await page.goto('/');
  await page.locator('a[href="#listed"]').click();

  const starCard = page.locator("article", { hasText: "Star Crash" });
  await starCard.getByRole("button", { name: "Mark Seen and Liked" }).click();

  await expect(starCard).toHaveClass(/has-card-overlay/);
  await expect(starCard.locator(".card-status-overlay")).toContainText("Star Crash");
  await expect(starCard.locator(".card-status-overlay")).toContainText("Unseen");
  await expect(starCard.locator(".card-status-overlay")).toContainText("Seen & Liked");
  await expect(page.locator(".undo-status-banner")).toHaveCount(0);

  await page.getByRole("button", { name: "Switch to Audit and Import" }).click();
  await expect(page.getByLabel("Search activity log by title")).toBeVisible();
  await expect(page.getByLabel("Filter by activity type")).toBeVisible();
  await expect(page.getByLabel("Filter by date")).toBeVisible();

  await page.getByLabel("Search activity log by title").fill("Star Crash");
  await expect(page.locator(".activity-log-row").filter({ hasText: "Star Crash" })).toBeVisible();
  await page.getByLabel("Search activity log by title").fill("zzzz-nonexistent-title");
  await expect(page.locator(".activity-log-row")).toHaveCount(0);
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(page.locator(".activity-log-row").filter({ hasText: "Star Crash" })).toBeVisible();
});
