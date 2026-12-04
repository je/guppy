<script>
  import { parseBulkLines, findTmdbByImdbId, searchTmdb, searchTmdbTv, searchMusicBrainz, saveWantedMovie, saveWantedTvSeason, saveWantedRecord } from '$lib/guppyStore.js';

  export let databaseEntries = [];
  export let diskFolders = [];
  export let onClose;
  export let onComplete;
  export let onWatchStatus;

  const posterSmall = ["https:/", "image.tmdb.org", "t", "p", "w154"].join("/");

  let rawText = '';
  let rows = [];
  let running = false;
  let saving = false;
  let defaultWatch = '';
  let defaultMediaType = 'auto';

  function findExistingInCatalog(match) {
    if (!match) return null;
    const mTitle = (match.title || '').toLowerCase().trim();
    if (match.media_type === 'tv') {
      const sNum = Number(match.season_number) || 1;
      return databaseEntries.find(d =>
        d.media_type === 'tv' &&
        Number(d.season_number) === sNum &&
        (Number(d.tmdb_id) === Number(match.id) || (d.title || '').toLowerCase().trim() === mTitle)
      ) || null;
    }
    if (match.media_type === 'audio') {
      return databaseEntries.find(d => d.media_type === 'audio' && ((match.mbid && d.mbid === match.mbid) || ((d.title || '').toLowerCase().trim() === mTitle && (!match.director || (d.director || '').toLowerCase().trim() === match.director.toLowerCase().trim())))) || null;
    }
    const mYear = String(match.year || match.release_date?.slice(0, 4) || '');
    return databaseEntries.find(d => {
      if ((d.media_type || 'movie') !== 'movie') return false;
      if ((d.title || '').toLowerCase().trim() !== mTitle) return false;
      if (mYear && d.year && String(d.year) !== mYear) return false;
      return true;
    }) || null;
  }

  function parseLinesWithTags(text) {
    const rawLines = (text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    return rawLines.map((rawLine, idx) => {
      const pipeIdx = rawLine.indexOf('|');
      let moviePart = pipeIdx >= 0 ? rawLine.slice(0, pipeIdx).trim() : rawLine;
      let bracketDirector = '';
      moviePart = moviePart.replace(/\[([^\]]+)\]/g, (_, inner) => { if (!bracketDirector) bracketDirector = inner.trim(); return ' '; }).replace(/\s+/g, ' ').trim();
      let yearFrom = '', yearTo = '';
      moviePart = moviePart.replace(/\(\s*((?:19|20)\d{2})\s*[-–]\s*((?:19|20)\d{2})\s*\)/g, (_, a, b) => { yearFrom = a; yearTo = b; return ' '; }).replace(/\s+/g, ' ').trim();
      const tagsPart = pipeIdx >= 0 ? rawLine.slice(pipeIdx + 1).trim() : '';

      const seasonMatch = moviePart.match(/(?:^|\s|[-–:])(?:season|s)\s*0*(\d{1,2})\b/i)
        || moviePart.match(/(?:^|\s|[-–:])season\s*$/i);
      const hasSeasonKeyword = Boolean(seasonMatch);
      const seasonNumber = seasonMatch?.[1] ? Number(seasonMatch[1]) : (hasSeasonKeyword ? 1 : null);
      const cleanedForMovie = hasSeasonKeyword
        ? moviePart
            .replace(/(?:^|\s|[-–:])(?:season|s)\s*0*\d{1,2}\b/gi, ' ')
            .replace(/(?:^|\s|[-–:])season\s*$/gi, ' ')
            .replace(/\s+/g, ' ')
            .trim()
        : moviePart;

      const quotedMatch = cleanedForMovie.match(/^"([^"]+)"(.*)$/);
      let base;
      if (quotedMatch) {
        const quotedTitle = quotedMatch[1].trim();
        const rest = quotedMatch[2].replace(/^[\s,]+/, '').trim();
        const restParsed = rest ? parseBulkLines(rest).at(0) : null;
        const yearMatch = rest.match(/\b(19\d{2}|20\d{2})\b/);
        base = {
          raw: moviePart,
          title: quotedTitle,
          year: restParsed?.year || (yearMatch ? yearMatch[1] : ''),
          director: restParsed?.director || '',
          imdbId: restParsed?.imdbId || ''
        };
      } else {
        base = parseBulkLines(cleanedForMovie).at(0) || { raw: moviePart, title: cleanedForMovie, year: '', director: '', imdbId: '' };
      }
      return {
        ...base,
        draftTitle: base.title || '',
        draftYear: base.year || '',
        draftDirector: base.director || '',
        key: `${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        raw: rawLine,
        title: base.title || '',
        year: yearFrom || base.year || '',
        yearTo,
        director: bracketDirector || base.director || '',
        draftTitle: base.title || '',
        draftYear: yearFrom && yearTo ? `${yearFrom}-${yearTo}` : (yearFrom || base.year || ''),
        draftDirector: bracketDirector || base.director || '',
        mediaType: defaultMediaType === 'audio' ? 'audio' : defaultMediaType === 'tv' ? 'tv' : defaultMediaType === 'movie' ? 'movie' : (hasSeasonKeyword ? 'tv' : 'movie'),
        isTv: defaultMediaType === 'tv' || (defaultMediaType === 'auto' && hasSeasonKeyword),
        seasonNumber: seasonNumber || ((defaultMediaType === 'tv' || (defaultMediaType === 'auto' && hasSeasonKeyword)) ? 1 : null),
        tags: tagsPart,
        watch_status: defaultWatch,
        refining: false,
        matches: [],
        selected: null,
        previewMatch: null,
        existingMatch: null,
        status: 'pending'
      };
    });
  }

  function isTitleMismatch(row, sel) {
    if (!sel) return false;
    const norm = (s) => (s || '')
      .toLowerCase()
      .replace(/\b(the|a|an)\b/g, ' ')
      .replace(/[^a-z0-9]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const inTitle = norm(row.title);
    const outTitle = norm(sel.title);
    return Boolean(inTitle && outTitle && inTitle !== outTitle);
  }

  function normTitle(s) {
    return (s || '')
      .toLowerCase()
      .replace(/\b(the|a|an)\b/g, ' ')
      .replace(/[^a-z0-9]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function rankMatches(queryTitle, list) {
    const target = normTitle(queryTitle);
    if (!target || !Array.isArray(list)) return list || [];
    return [...list].sort((a, b) => {
      const aExact = normTitle(a.title) === target ? 0 : 1;
      const bExact = normTitle(b.title) === target ? 0 : 1;
      return aExact - bExact;
    });
  }

  async function lookupSingleRow(row) {
    const qTitle = (row.title || '').trim();
    const qYear = (row.year || '').trim();
    const qDir = (row.director || '').trim();
    const imdbMatch = qTitle.match(/^(?:tt)?(\d{7,8})$/i);

    if (imdbMatch) {
      return await findTmdbByImdbId(`tt${imdbMatch[1]}`);
    }
    if (row.imdbId) {
      const normalizedImdb = /^tt/i.test(row.imdbId) ? row.imdbId : `tt${row.imdbId}`;
      return await findTmdbByImdbId(normalizedImdb);
    }
    const rangeM = qYear.match(/^((?:19|20)\d{2})\s*[-–]\s*((?:19|20)\d{2})$/);
    const yLo = rangeM ? Math.min(+rangeM[1], +rangeM[2]) : (row.yearTo ? Math.min(+qYear, +row.yearTo) : null);
    const yHi = rangeM ? Math.max(+rangeM[1], +rangeM[2]) : (row.yearTo ? Math.max(+qYear, +row.yearTo) : null);
    const apiYear = yLo !== null ? '' : qYear;
    const byRange = (list) => yLo === null ? list : list.filter(m => { const y = Number(String(m.year || m.release_date || '').slice(0, 4)); return y >= yLo && y <= yHi; });
    if (row.mediaType === 'audio') return rankMatches(qTitle, byRange(await searchMusicBrainz(qTitle, apiYear, qDir, 8)));
    if (row.isTv || row.mediaType === 'tv') {
      const tvRes = await searchTmdbTv(qTitle, apiYear, { includeSeasonDetails: false });
      return rankMatches(qTitle, byRange(tvRes).map(s => ({ ...s, season_number: row.seasonNumber || 1 })));
    }

    const movieRes = await searchTmdb(qTitle, qYear, qDir, 8, { includeEnrichment: false });
    const rankedMovies = rankMatches(qTitle, movieRes);
    const topMovie = rankedMovies.at(0);
    if (!topMovie || isTitleMismatch(row, topMovie)) {
      const tvRes = await searchTmdbTv(qTitle, qYear, { includeSeasonDetails: false });
      if (tvRes.length > 0) {
        const taggedTv = rankMatches(qTitle, tvRes.map(s => ({ ...s, season_number: row.seasonNumber || 1 })));
        return !isTitleMismatch(row, taggedTv.at(0)) ? [...taggedTv, ...rankedMovies] : [...rankedMovies, ...taggedTv];
      }
    }
    return rankedMovies;
  }

  async function runBulkLookup() {
    const parsed = parseLinesWithTags(rawText);
    if (parsed.length === 0) return;
    rows = parsed;
    running = true;

    for (const row of parsed) {
      updateRow(row.key, current => ({ ...current, errorMessage: '', status: 'searching' }));
      try {
        const results = await lookupSingleRow(row);
        const topMatch = results.at(0) || null;
        const existing = findExistingInCatalog(topMatch);
        const mismatch = isTitleMismatch(row, topMatch);

        updateRow(row.key, current => ({
          ...current,
          matches: results,
          errorMessage: '',
          existingMatch: existing,
          selected: (existing || mismatch) ? null : topMatch,
          watch_status: existing ? (existing.watch_status || '') : (current.watch_status || defaultWatch),
          status: results.length > 0 ? 'matched' : 'none'
        }));
      } catch (err) {
        updateRow(row.key, current => ({
          ...current,
          errorMessage: String(err?.message || err),
          status: 'error'
        }));
      }
    }
    running = false;
  }

  async function refineRow(index) {
    const row = rows.at(index);
    if (!row) return;
    const updatedQuery = {
      ...row,
      title: (row.draftTitle ?? row.title).trim(),
      year: (row.draftYear ?? row.year).trim(),
      director: (row.draftDirector ?? row.director).trim(),
      status: 'searching'
    };
    updateRow(row.key, current => ({ ...current, ...updatedQuery }));
    try {
      const results = await lookupSingleRow(updatedQuery);
      const topMatch = results.at(0) || null;
      const existing = findExistingInCatalog(topMatch);
      const mismatch = isTitleMismatch(updatedQuery, topMatch);
      updateRow(row.key, current => ({
        ...current,
        errorMessage: '',
        previewMatch: null,
        matches: results,
        existingMatch: existing,
        selected: (existing || mismatch) ? null : topMatch,
        watch_status: existing ? (existing.watch_status || '') : (current.watch_status || defaultWatch),
        status: results.length > 0 ? 'matched' : 'none'
      }));
    } catch (err) {
      updateRow(row.key, current => ({
        ...current,
        errorMessage: String(err?.message || err),
        status: 'error'
      }));
    }
  }

  function setBatchWatch(nextWatch) {
    defaultWatch = nextWatch;
    rows = rows.map(r => ({ ...r, watch_status: nextWatch }));
  }

  function setRowWatch(key, nextWatch) {
    rows = rows.map(r => r.key === key ? { ...r, watch_status: nextWatch } : r);
  }

  function updateRow(key, update) {
    rows = rows.map(row => row.key === key ? update(row) : row);
  }

  function removeRow(key) {
    rows = rows.filter(r => r.key !== key);
  }

  function removeProcessedLine(rawLine) {
    let removed = false;
    rawText = rawText.split(/\r?\n/).filter(line => {
      if (!removed && line.trim() === rawLine) {
        removed = true;
        return false;
      }
      return true;
    }).join('\n');
  }

  let savingKey = '';

  async function importRow(key) {
    if (saving || running) return;
    const row = rows.find(r => r.key === key);
    if (!row || (!row.existingMatch && !row.selected)) return;

    saving = true;
    savingKey = key;
    updateRow(key, current => ({ ...current, actionError: '' }));
    try {
      if (row.existingMatch) {
        if (!onWatchStatus) throw new Error('Watch status updates are unavailable.');
        const updated = await onWatchStatus(row.existingMatch.folder_name, row.watch_status || '');
        if (updated === false) throw new Error('Could not save the existing title’s watch status.');
        removeProcessedLine(row.raw);
        removeRow(key);
        try {
          await onComplete?.(0);
        } catch (err) {
          alert(`Watch status was updated, but the catalog could not be refreshed: ${String(err?.message || err)}`);
        }
        return;
      }

      if (row.selected.media_type === 'audio' || row.mediaType === 'audio') {
        await saveWantedRecord({ ...row.selected, media_type: 'audio', quality: '', tags: row.tags || '', watch_status: row.watch_status || '' });
      } else if (row.selected.media_type === 'tv') {
        await saveWantedTvSeason(row.selected, row.selected.season_number || row.seasonNumber || 1, {
          tags: row.tags || '',
          watch_status: row.watch_status || ''
        });
      } else {
        await saveWantedMovie({
          ...row.selected,
          quality: '',
          tags: row.tags || '',
          watch_status: row.watch_status || ''
        });
      }
      removeProcessedLine(row.raw);
      removeRow(key);
      try {
        await onComplete?.(1);
      } catch (err) {
        alert(`Imported "${row.selected.title}", but the catalog could not be refreshed: ${String(err?.message || err)}`);
      }
    } catch (err) {
      updateRow(key, current => ({
        ...current,
        actionError: String(err?.message || err)
      }));
    } finally {
      saving = false;
      savingKey = '';
    }
  }

  function getMismatchNote(row, sel) {
    if (!sel) return '';
    const norm = (s) => (s || '').toLowerCase().replace(/^the\s+|^a\s+|^an\s+/i, '').replace(/[^a-z0-9]+/g, ' ').trim();
    const inTitle = norm(row.title);
    const outTitle = norm(sel.title);
    const inYear = String(row.year || '').trim();
    const outYear = String(sel.release_date?.slice(0, 4) || sel.year || '').trim();

    const titleDiff = inTitle && outTitle && inTitle !== outTitle;
    const yearDiff = inYear && outYear && inYear !== outYear;

    if (titleDiff && yearDiff) return `Mismatch: expected "${row.title}" (${inYear})`;
    if (titleDiff) return `Title differs from "${row.title}"`;
    if (yearDiff) return `Year differs (${outYear} vs ${inYear})`;
    return '';
  }

</script>

<section class="bulk-box staged-section">
  <div class="section-bar">
    <h2>Bulk Add to Not Available List</h2>
    <div class="bar-links">
      {#if rows.length > 0}
        <button class="btn-text" on:click={() => { rows = []; rawText = ''; }}>Clear</button>
        <span class="sep">·</span>
      {/if}
      <button class="btn-text" on:click={onClose}>Close</button>
    </div>
  </div>

  <p class="hint">
    Paste one title per line using <code>Title (Year) [Director / Artist]</code> (or <code>Year-Year</code>), with optional tags after <code>|</code>.
  </p>


  <textarea
    rows="5"
    placeholder="The 'Burbs (1989) [Joe Dante] | horror comedy
Horses (1975) [Patti Smith] | art punk
Better Call Saul Season 6 | drama"
    bind:value={rawText}
  ></textarea>

  <div class="toolbar g-st-8800ba">
      <div class="filter-tabs" title="Default media type for lines without a season number">
        <button type="button" class:active={defaultMediaType === 'auto'} on:click={() => defaultMediaType = 'auto'}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>
          <span>Auto</span>
        </button>
        <button type="button" class:active={defaultMediaType === 'movie'} on:click={() => defaultMediaType = 'movie'}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M7 3v18"/><path d="M3 7.5h4"/><path d="M3 12h18"/><path d="M3 16.5h4"/><path d="M17 3v18"/><path d="M17 7.5h4"/><path d="M17 16.5h4"/></svg>
          <span>Movie</span>
        </button>
        <button type="button" class:active={defaultMediaType === 'tv'} on:click={() => defaultMediaType = 'tv'}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="15" x="2" y="7" rx="2" ry="2"/><polyline points="17 2 12 7 7 2"/></svg>
          <span>TV</span>
        </button>
        <button type="button" class:active={defaultMediaType === 'audio'} on:click={() => defaultMediaType = 'audio'}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="3"/></svg>
          <span>Record</span>
        </button>
      </div>
    <button class="btn-primary" disabled={running || !rawText.trim()} on:click={runBulkLookup}>
      {running ? 'Looking up…' : 'Lookup All'}
    </button>

    <div class="g-st-598951">
      <span class="watch-triad" title="Default watch status for batch">
        <button
          type="button"
          class="icon-btn"
          class:active-watch={defaultWatch === ''}
          on:click={() => setBatchWatch('')}
          title="Default: Unseen"
          aria-label="Default Unseen"
        >
          <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="4.5" fill="#fffff8" stroke="#111" stroke-width="1.5" /></svg>
        </button>
        <button
          type="button"
          class="icon-btn"
          class:active-watch={defaultWatch === 'liked'}
          on:click={() => setBatchWatch('liked')}
          title="Default: Seen & Liked"
          aria-label="Default Seen and Liked"
        >
          <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#2b7a3d" /></svg>
        </button>
        <button
          type="button"
          class="icon-btn"
          class:active-watch={defaultWatch === 'unfinished'}
          on:click={() => setBatchWatch('unfinished')}
          title="Default: Unfinished"
          aria-label="Default Unfinished"
        >
          <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#8a8578" /></svg>
        </button>
        <button
          type="button"
          class="icon-btn"
          class:active-watch={defaultWatch === 'disliked'}
          on:click={() => setBatchWatch('disliked')}
          title="Default: Seen & Disliked"
          aria-label="Default Seen and Disliked"
        >
          <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#9e2a2b" /></svg>
        </button>
      </span>

    </div>
  </div>


  {#if rows.length > 0}
    <div class="results-list">
      {#each rows as row, i (row.key)}
        {@const sel = row.selected || row.previewMatch || row.matches.at(0)}
        {@const poster = sel?.poster_url || (sel?.poster_path ? posterSmall + sel.poster_path : '')}
        {@const ex = row.existingMatch}
        {@const mismatchNote = getMismatchNote(row, sel)}
        {@const unconfirmedMismatch = !ex && !row.selected && isTitleMismatch(row, sel)}
            <div
            class="bulk-row"
            class:bulk-row-duplicate={Boolean(ex)}
            class:bulk-row-mismatch={unconfirmedMismatch}
            >
          <div class="poster-slot">
            {#if poster}
              <img
                src={poster}
                alt={sel?.title || row.title}
                on:error={(e) => { e.currentTarget.style.display = 'none'; }}
              />
            {:else}
              <div class="poster-empty">—</div>
            {/if}
          </div>

          <div class="query-col">
            <div class="raw-line">
              {#if sel}
                <span>
                  {sel.title}{sel.season_number ? ` · Season ${sel.season_number}` : ''}
                  <span class="mono g-st-ca0ed0">({sel.year || sel.release_date?.slice(0, 4) || 'n.d.'})</span>
                </span>
              {:else}
                <span>{row.title}{row.year ? ` (${row.year})` : ''}</span>
              {/if}

              {#if ex}
                {#if ex.status === 'wanted'}
                  <span class="tag tag-wanted g-st-e3ec32">Already Not Available</span>
                {:else if diskFolders.includes(ex.folder_name)}
                  <span class="tag g-st-e3ec32">Already Logged{ex.quality ? ` · ${ex.quality}` : ''}</span>
                {:else}
                  <span class="tag tag-missing g-st-e3ec32">Already Logged (Missing)</span>
                {/if}
              {:else if mismatchNote}
                <span class="tag tag-wanted g-st-e3ec32">{mismatchNote}</span>
              {/if}
            </div>

            <div class="parsed-meta mono">
              Input: {row.raw}
            </div>

            {#if row.refining}
              <form class="relookup-bar refine-bar" on:submit|preventDefault={() => refineRow(i)}>
                <button
                  type="button"
                  class="btn-secondary"
                  on:click={() => {
                    const curM = row.mediaType || (row.isTv ? 'tv' : 'movie');
                    const nextM = curM === 'movie' ? 'tv' : curM === 'tv' ? 'audio' : 'movie';
                    rows[i] = { ...row, mediaType: nextM, isTv: nextM === 'tv', seasonNumber: nextM === 'tv' ? (row.seasonNumber || 1) : null };
                  }}
                  title="Toggle Movie vs. TV Show"
                >
                  {row.mediaType === 'audio' ? 'Record' : row.isTv ? 'TV' : 'Movie'}
                </button>
                <input
                  type="text"
                  placeholder="Title or tt1234567"
                  bind:value={rows[i].draftTitle}
                />
                <input
                  type="text"
                  class="g-st-d4da31"
                  placeholder="Year"
                  bind:value={rows[i].draftYear}
                />
                <input
                  type="text"
                  placeholder="Director"
                  bind:value={rows[i].draftDirector}
                />
                <button type="submit" class="btn-primary" disabled={row.status === 'searching'}>
                  {row.status === 'searching' ? '…' : 'Search'}
                </button>
              </form>
            {/if}

            {#if row.tags}
              <div class="tag-preview">
                {#each row.tags.split(',').map(s => s.trim()).filter(Boolean) as t}
                  <span class="mini-tag">{t}</span>
                {/each}
              </div>
            {/if}

            {#if sel}
              <div class="match-detail">
                {#if sel.director}<span>{(sel.media_type === 'audio' || row.mediaType === 'audio') ? sel.director : `Dir. ${sel.director}`}</span>{/if}
                {#if sel.director && sel.cast_list}<span> · </span>{/if}
                {#if sel.cast_list}<span>{sel.cast_list}</span>{/if}
              </div>
              {#if sel.overview}
                <p class="match-synopsis">{sel.overview}</p>
              {/if}
            {/if}
          </div>


          <div class="match-col">
            {#if row.status === 'searching'}
              <span class="muted">Searching TMDb…</span>
            {:else if row.matches.length > 0}
              <select
                value={ex ? '' : (row.selected?.id || '')}
                on:change={(e) => {
                  const chosen = row.matches.find(m => String(m.id) === e.target.value) || null;
                  const existing = findExistingInCatalog(chosen);
                  rows[i] = {
                    ...row,
                    previewMatch: chosen,
                    existingMatch: existing,
                    selected: existing ? null : chosen,
                    watch_status: existing ? (existing.watch_status || '') : row.watch_status,
                    title: chosen ? chosen.title : row.title,
                    year: chosen ? (chosen.release_date?.slice(0, 4) || String(chosen.year || '') || row.year) : row.year
                  };
                }}
              >
                <option value="">
                  {ex ? '— Will Not Import (Already Logged) —' : unconfirmedMismatch ? '— Review Mismatch (Skipped) —' : '— Skip —'}
                </option>
                {#each row.matches as m (m.id)}
                  <option value={m.id}>
                    {m.title}{m.season_number ? ` · Season ${m.season_number}` : ''} ({m.release_date?.slice(0, 4) || 'n.d.'}){m.director ? ` — Dir. ${m.director}` : ''}
                  </option>
                {/each}
              </select>
            {:else if row.status === 'none'}
              <span class="miss">No match found</span>
            {:else if row.status === 'error'}
              <span class="miss" title={row.errorMessage || 'Lookup failed'}>
                Lookup error{row.errorMessage ? `: ${row.errorMessage}` : ''}
              </span>
            {/if}

            <button
              type="button"
              class="icon-btn"
              on:click={() => { rows[i] = { ...row, refining: !row.refining }; }}
              title="Refine search (edit title, year, director, or IMDb ID)"
              aria-label="Refine search"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
            </button>

            <span class="watch-triad">
              <button
                type="button"
                class="icon-btn"
                class:active-watch={row.watch_status === ''}
                on:click={() => setRowWatch(row.key, '')}
                title="Unseen"
                aria-label="Mark Unseen"
              >
                <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="4.5" fill="#fffff8" stroke="#111" stroke-width="1.5" /></svg>
              </button>
              <button
                type="button"
                class="icon-btn"
                class:active-watch={row.watch_status === 'liked'}
                on:click={() => setRowWatch(row.key, 'liked')}
                title="Seen & Liked"
                aria-label="Mark Seen and Liked"
              >
                <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#2b7a3d" /></svg>
              </button>
              <button
                type="button"
                class="icon-btn"
                class:active-watch={row.watch_status === 'unfinished'}
                on:click={() => setRowWatch(row.key, 'unfinished')}
                title="Unfinished"
                aria-label="Mark Unfinished"
              >
                <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#8a8578" /></svg>
              </button>
              <button
                type="button"
                class="icon-btn"
                class:active-watch={row.watch_status === 'disliked'}
                on:click={() => setRowWatch(row.key, 'disliked')}
                title="Seen & Disliked"
                aria-label="Mark Seen and Disliked"
              >
                <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#9e2a2b" /></svg>
              </button>
            </span>

            <button
              type="button"
              class="btn-primary"
              disabled={saving || running || (!ex && !row.selected) || (ex && (row.watch_status || '') === (ex.watch_status || ''))}
              on:click={() => importRow(row.key)}
              aria-label={ex ? `Save status for ${ex.title}` : `Import ${row.selected?.title || row.title}`}
            >
              {savingKey === row.key
                ? (ex ? 'Saving…' : 'Importing…')
                : (ex ? 'Save Status' : 'Import')}
            </button>

            <button
              type="button"
              class="icon-btn icon-danger"
              on:click={() => removeRow(row.key)}
              title="Remove from import list"
              aria-label="Remove row"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
            </button>
            {#if row.actionError}
              <span class="miss" role="alert">{row.actionError}</span>
            {/if}
          </div>
        </div>
      {/each}
    </div>

  {/if}
</section>
