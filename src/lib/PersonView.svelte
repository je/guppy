<script>
  import LoggedCard from '$lib/LoggedCard.svelte';
  import Icon from '$lib/Icon.svelte';
  import { autoGrow } from '$lib/autoGrow.js';
  import { enrichFilmBatch, computeSeasonWatchStatus } from '$lib/guppyStore.js';

  export let searchResults = {};
  export let onPersonClick;
  export let onLookup;
  export let onWikiLookup;
  export let onSelect;
  export let onDelete;
  export let onSaveTags;
  export let personData;
  export let loading = false;
  export let databaseEntries = [];
  export let allDatabaseEntries = null;

  $: hiddenAdultEntries = (allDatabaseEntries || databaseEntries).filter(d => {
    const isAdult = String(d.tags || '').toLowerCase().split(',').map(s => s.trim()).includes('adult');
    return isAdult && !databaseEntries.some(v => v.folder_name === d.folder_name);
  });

  function isHiddenAdultMatch(item, kind = 'movie') {
    if (!item || hiddenAdultEntries.length === 0) return false;
    const yr = item.year ? String(item.year) : (item.release_date ? item.release_date.slice(0, 4) : '');
    return hiddenAdultEntries.some(d =>
      (d.media_type || 'movie') === kind &&
      ((item.id && Number(d.tmdb_id) === Number(item.id)) ||
        (d.title?.toLowerCase() === item.title?.toLowerCase() && (!yr || String(d.year) === yr)))
    );
  }
  export let diskFolders = [];
  export let watchFilter = 'all';
  export let onSelectPerson;
  export let onBack;
  void onBack;
  export let onAddWanted;
  export let onRemoveWanted;
  export let onWatchStatus;
  export let onOpenMovie;

  let visibleActed = 500;
  export let statusFilter = "all";
  let typeFilter = "all";
  let layoutMode = "cards";
  let sortBy = "year_desc";
  let searchFilter = "";
  let shuffleSeed = Math.random();
  function seededWeight(str, seed) { let h = Math.floor(seed * 2147483647) || 1; const s = String(str || ""); for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 2654435761); return ((h ^ (h >>> 16)) >>> 0) / 4294967295; }
  $: pGenderColor = Number(personData?.gender) === 1 ? '#b84a68' : (Number(personData?.gender) === 2 ? '#2b5b84' : (Number(personData?.gender) === 3 ? '#6b4c8a' : '#111'));
  let loadingMore = false;
  let lastPersonId = null;
  let justAddedIds = new Set();
  let justRemovedIds = new Set();
  let addedWatchById = {};
  let editingPendingTagId = null;
  let draftPendingTags = '';
  let draftPendingClips = '';
  let savedTagIds = new Set();

  function openPendingTagEditor(film) {
    if (editingPendingTagId === film.id) {
      editingPendingTagId = null;
      return;
    }
    editingPendingTagId = film.id;
    draftPendingTags = film.tags || '';
    draftPendingClips = film.clips || '';
  }

  async function savePendingTags(film) {
    const match = databaseEntries.find(
      d => (d.media_type || 'movie') === 'movie' &&
        d.title?.toLowerCase() === film.title?.toLowerCase() &&
        (!film.year || String(d.year) === String(film.year))
    );
    if (match && onSaveTags) {
      await onSaveTags(match.folder_name, draftPendingTags, draftPendingClips);
    } else if (onAddWanted) {
      const nextRemoved = new Set(justRemovedMovies);
      nextRemoved.delete(film.id);
      justRemovedMovies = nextRemoved;
      justAddedMovies = new Set([...justAddedMovies, film.id]);
      addedWatchById = { ...addedWatchById, [film.id]: '' };
      await onAddWanted({
        ...film,
        watch_status: '',
        tags: draftPendingTags,
        clips: draftPendingClips
      });
    }
    savedTagIds = new Set([...savedTagIds, film.id]);
    editingPendingTagId = null;
  }

  $: if (personData?.id && personData.id !== lastPersonId) {
    lastPersonId = personData.id;
    visibleActed = 500;
    justAddedIds = new Set();
    justRemovedIds = new Set();
    addedWatchById = {};
  }

  async function showMoreActed() {
    loadingMore = true;
    const nextEnd = visibleActed + 24;
    const sliceToEnrich = personData.acted.slice(visibleActed, nextEnd);
    const enriched = await enrichFilmBatch(sliceToEnrich);
    personData = {
      ...personData,
      acted: [
        ...personData.acted.slice(0, visibleActed),
        ...enriched,
        ...personData.acted.slice(nextEnd)
      ]
    };
    visibleActed = nextEnd;
    loadingMore = false;
  }

  async function handleDotAction(film, nextStatus, fallbackDirector = '') {
    const match = getCatalogMatch(film, databaseEntries).at(0);
    if (match) {
      await onWatchStatus?.(match.folder_name, nextStatus);
      return;
    }

    const nextRemoved = new Set(justRemovedIds);
    nextRemoved.delete(film.id);
    justRemovedIds = nextRemoved;
    justAddedIds = new Set([...justAddedIds, film.id]);
    addedWatchById = { ...addedWatchById, [film.id]: nextStatus };

    await onAddWanted({
      ...film,
      director: film.director || fallbackDirector,
      watch_status: nextStatus
    }, fallbackDirector);
  }

  async function handleRemoveClick(film) {
    const nextAdded = new Set(justAddedIds);
    nextAdded.delete(film.id);
    justAddedIds = nextAdded;
    const nextWatchMap = { ...addedWatchById };
    delete nextWatchMap[film.id];
    addedWatchById = nextWatchMap;
    justRemovedIds = new Set([...justRemovedIds, film.id]);
    await onRemoveWanted?.(film);
  }

  function getCatalogMatch(movie, entries) {
    const targetType = movie.media_type || 'movie';
    return entries.filter(d => {
      const entryType = d.media_type || 'movie';
      if (targetType === 'audio' || entryType === 'audio') {
        if (entryType !== targetType) return false;
        if (movie.mbid && d.mbid && String(d.mbid).toLowerCase() === String(movie.mbid).toLowerCase()) return true;
        return d.title?.toLowerCase() === movie.title?.toLowerCase();
      }
      return d.title?.toLowerCase() === movie.title?.toLowerCase() && (!movie.year || String(d.year) === String(movie.year));
    });
  }

  function findSeasonMatch(show, seasonNum, entries) {
    return entries.find(
      d => d.media_type === 'tv' &&
        Number(d.season_number) === Number(seasonNum) &&
        (Number(d.tmdb_id) === Number(show.id) || d.title?.toLowerCase() === show.title?.toLowerCase())
    );
  }

  let copiedImdbId = '';
  const imdbBase = ['https:/', '://imdb.com', 'title', ''].join('/');
  async function copyPersonFilmImdb(imdbId) {
    if (!imdbId) return;
    if (typeof window !== 'undefined' && !window.__TAURI_INTERNALS__) {
      window.open(imdbBase + (typeof imdbId !== 'undefined' ? imdbId : arguments[1]), '_blank', 'noopener');
      return;
    }
    try {
      await navigator.clipboard.writeText(imdbBase + imdbId);
      copiedImdbId = imdbId;
      setTimeout(() => { if (copiedImdbId === imdbId) copiedImdbId = ''; }, 1800);
    } catch (_) {}
  }

  function hasSeasonFiles(sMatch) {
    if (!sMatch || sMatch.status === 'wanted' && !sMatch.episodes_json) return false;
    try {
      const eps = JSON.parse(sMatch.episodes_json || '[]');
      if (Array.isArray(eps) && eps.length > 0) return eps.some(e => Boolean(e.file_name));
    } catch (_) {}
    return sMatch.status !== 'wanted';
  }

  function getSeasonStatus(sMatch) {
    if (!sMatch) return '';
    try {
      const eps = sMatch.episodes_json ? JSON.parse(sMatch.episodes_json) : [];
      if (eps.length > 0) return computeSeasonWatchStatus(eps);
    } catch (_) {}
    return sMatch.watch_status || '';
  }

  function matchesPersonFilters(movie, entries, wFilter, sFilter, qText = "") {
    if (qText && qText.trim()) { const q = qText.trim().toLowerCase(); const hay = [movie.title, movie.year, movie.director, movie.cast_list, movie.role, movie.genres, movie.tags].filter(Boolean).join(" ").toLowerCase(); if (!hay.includes(q)) return false; }
    const matches = getCatalogMatch(movie, entries);
    const isListed = matches.length > 0;
    const isCollected = matches.some(m => m.status !== "wanted");
    if (sFilter === "listed" && !isListed) return false;
    if (sFilter === "collected" && !isCollected) return false;
    if (sFilter === "unlisted" && isListed) return false;
    if (sFilter === "wanted" && !matches.some(m => m.status === "wanted")) return false;
    return matchesWatchFilter(movie, entries, wFilter);
  }
  function matchesWatchFilter(movie, entries, filter) {
    if (filter === 'all') return true;
    const matches = getCatalogMatch(movie, entries);
    const ws = matches.at(0)?.watch_status || '';
    if (filter === 'unseen') return ws === '';
    return ws === filter;
  }

  $: filteredDirected = (typeFilter === 'all' || typeFilter === 'movie') ? (personData?.directed || []).filter(f => (f.media_type || 'movie') !== 'audio' && matchesPersonFilters(f, databaseEntries, watchFilter, statusFilter, searchFilter)) : [];
  $: filteredActed = (typeFilter === 'all' || typeFilter === 'movie') ? (personData?.acted || []).filter(f => (f.media_type || 'movie') !== 'audio' && matchesPersonFilters(f, databaseEntries, watchFilter, statusFilter, searchFilter)) : [];
  function sortCredits(a, b) {
    if (sortBy === "shuffle") return seededWeight(String(a.id ?? a.mbid ?? a.folder_name ?? a.title), shuffleSeed) - seededWeight(String(b.id ?? b.mbid ?? b.folder_name ?? b.title), shuffleSeed);
    if (sortBy === "recent") { const ma = getCatalogMatch(a, databaseEntries).at(0); const mb = getCatalogMatch(b, databaseEntries).at(0); const ca = String(ma?.collected_at || ""); const cb = String(mb?.collected_at || ""); if (ca !== cb) return cb.localeCompare(ca); return (Number(mb?.id) || 0) - (Number(ma?.id) || 0) || byReverseChrono(a, b); }
    return byReverseChrono(a, b);
  }
  function byReverseChrono(a, b) {
    const da = String(a?.release_date || (a?.year ? `${a.year}-01-01` : '0000-00-00'));
    const db = String(b?.release_date || (b?.year ? `${b.year}-01-01` : '0000-00-00'));
    if (db !== da) return db.localeCompare(da);
    return String(a?.title || '').localeCompare(String(b?.title || ''));
  }

  function classifyRecordCategory(r) {
    if (r?.record_category) return r.record_category;
    if (/\bcompilation\b/i.test(String(r?.genres || ''))) return 'compilation';
    return 'main';
  }
  $: filteredRecords = (typeFilter === 'all' || typeFilter === 'audio') ? (personData?.records || []).filter(r => matchesPersonFilters(r, databaseEntries, watchFilter, statusFilter, searchFilter)) : [];
  $: filteredTvShows = (typeFilter === 'all' || typeFilter === 'tv') ? (personData?.tvShows || []).filter(s => matchesPersonFilters(s, databaseEntries, watchFilter, statusFilter, searchFilter)) : [];
  $: mainRecords = filteredRecords.filter(r => classifyRecordCategory(r) === 'main');
  $: compilationRecords = filteredRecords.filter(r => classifyRecordCategory(r) === 'compilation');
  $: sessionRecords = filteredRecords.filter(r => classifyRecordCategory(r) === 'session');

  function getCatalogStatus(movie, entries, addedSet, removedSet) {
    if (removedSet.has(movie.id)) return null;
    if (addedSet.has(movie.id)) return 'Not Available';

    const matches = getCatalogMatch(movie, entries);
    if (matches.length === 0) return null;

    if (matches.every(m => m.status === 'wanted')) return 'Not Available';

    const owned = matches.filter(m => m.status !== 'wanted');
    const missingAll = owned.every(m => !diskFolders.includes(m.folder_name));
    if (missingAll) return 'Missing';

    const quals = owned
      .filter(m => diskFolders.includes(m.folder_name))
      .map(m => {
        if (m.quality?.trim()) return m.quality.trim();
        const bracketMatch = m.folder_name.match(/\[([^\]]+)\]/);
        return bracketMatch && !bracketMatch.at(1).startsWith('imdbid-') ? bracketMatch.at(1) : '';
      })
      .filter(Boolean);

    return quals.length > 0 ? [...new Set(quals)].join(', ') : '???';
  }
</script>

<section class="collection-section person-page">
  <div class="section-bar">
    <div class="controls">
      <div class="filter-tabs" role="group" aria-label="Filter by media type">
        <button type="button" class:active={typeFilter === 'all'} on:click={() => typeFilter = 'all'} title="All media" aria-label="All">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>
        </button>
        <button type="button" class:active={typeFilter === 'movie'} on:click={() => typeFilter = 'movie'} title="Movies" aria-label="Movies">
          <Icon name="movie" size={13} />
        </button>
        <button type="button" class:active={typeFilter === 'tv'} on:click={() => typeFilter = 'tv'} title="TV Shows" aria-label="TV">
          <Icon name="tv" size={13} />
        </button>
        <button type="button" class:active={typeFilter === 'audio'} on:click={() => typeFilter = 'audio'} title="Records" aria-label="Records">
          <Icon name="disc" size={13} />
        </button>
      </div>

      <div class="filter-tabs" role="group" aria-label="Filter by collection status">
        <button type="button" class:active={statusFilter === 'all'} on:click={() => statusFilter = 'all'} title="All statuses" aria-label="All">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>
        </button>
        <button type="button" class:active={statusFilter === 'listed'} on:click={() => statusFilter = 'listed'} title="Listed in catalog" aria-label="Listed">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
        </button>
        <button type="button" class:active={statusFilter === 'unlisted'} on:click={() => statusFilter = 'unlisted'} title="Not in catalog" aria-label="Unlisted">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
        </button>
      </div>

      <div class="filter-tabs layout-tabs" title="Switch catalog layout">
        <button
          type="button"
          class:active={layoutMode === 'compact'}
          on:click={() => layoutMode = 'compact'}
          title="Compact view (no summaries)"
          aria-label="Compact view"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="8" x2="21" y1="6" y2="6"/><line x1="8" x2="21" y1="12" y2="12"/><line x1="8" x2="21" y1="18" y2="18"/><line x1="3" x2="3.01" y1="6" y2="6"/><line x1="3" x2="3.01" y1="12" y2="12"/><line x1="3" x2="3.01" y1="18" y2="18"/></svg>
        </button>
        <button
          type="button"
          class:active={layoutMode === 'cards'}
          on:click={() => layoutMode = 'cards'}
          title="Cards view (with summaries)"
          aria-label="Cards view"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M7 8h4v8H7z"/><path d="M14 9h3"/><path d="M14 13h3"/><path d="M14 16h2"/></svg>
        </button>
        <button
          type="button"
          class:active={layoutMode === 'posters'}
          on:click={() => layoutMode = 'posters'}
          title="Posters wall view"
          aria-label="Posters view"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/></svg>
        </button>
      </div>

      <div class="filter-tabs sort-tabs" role="group" aria-label="Sort catalog">
        <button
          type="button"
          class:active={sortBy === 'shuffle'}
          on:click={() => { sortBy = 'shuffle'; shuffleSeed = Math.random(); }}
          title="Shuffle order"
          aria-label="Sort by shuffle"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/></svg>
        </button>
        <button
          type="button"
          class:active={sortBy === 'recent'}
          on:click={() => sortBy = 'recent'}
          title="Availability (recently added to library)"
          aria-label="Sort by availability"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
        </button>
        <button
          type="button"
          class:active={sortBy === 'year_desc'}
          on:click={() => sortBy = 'year_desc'}
          title="Release date (recently released)"
          aria-label="Sort by release date"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="4" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
        </button>
      </div>

      <textarea rows="1" class="search-input" use:autoGrow={searchFilter} placeholder={typeFilter === 'audio' ? 'Filter album, artist, tags…' : 'Filter title, director/artist, cast, tags, clips…'} bind:value={searchFilter} on:click={() => { if (searchFilter) searchFilter = ''; }} on:keydown={(e) => { if (e.key === 'Enter' && !e.shiftKey) e.preventDefault(); }} style="flex: 1 1 180px; min-width: 140px; height: 28px; min-height: 28px; resize: none; overflow: hidden; line-height: 1.25; padding: 4px 8px; box-sizing: border-box;"></textarea>
    </div>
  </div>
  <div class="section-bar">
    <div>
      <div style="display: flex; align-items: center; gap: 6px;">
        <h2 style="color: {pGenderColor}; margin: 0;">{personData?.name || (loading ? 'Loading…' : 'Filmography')}</h2>
        {#if personData?.name && onSelectPerson}
          <button
            type="button"
            class="icon-btn"
            disabled={loading}
            on:click={() => onSelectPerson(personData.queryName || personData.name, personData.id || null, true)}
            title="Refresh person bio & filmography"
            aria-label="Refresh person"
          >
            <svg class:spin={loading} width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
          </button>
        {/if}
      </div>
      {#if personData?.birthday || personData?.deathday || personData?.place_of_birth}
        <div class="muted" style="font-style: normal; font-size: 0.84rem; margin-top: 2px;">
          {#if personData.birthday}Born {personData.birthday}{/if}{#if personData.place_of_birth}{personData.birthday ? ' in ' : 'From '}{personData.place_of_birth}{/if}
          {#if personData.deathday}{(personData.birthday || personData.place_of_birth) ? ' · ' : ''}Died {personData.deathday}{/if}
        </div>
      {/if}
    </div>
  </div>

  {#if loading}
    <p class="loading-note">Loading full filmography…</p>
  {/if}

  {#if personData}
    {#if personData.matches?.length > 1}
      <div class="person-matches">
        <span class="match-label">Matches:</span>
        {#each personData.matches as person (person.id)}
          <button
            class="person-pill"
            class:active={person.id === personData.id}
            on:click={() => onSelectPerson(personData.queryName || person.name, person.id)}
          >
            {person.name}
            {#if person.knownTitle}
              <span class="dept">({person.knownTitle})</span>
            {:else if person.knownFor}
              <span class="dept">({person.knownFor})</span>
            {/if}
          </button>
        {/each}
      </div>
    {/if}

    
    {#if filteredDirected.length > 0}
      <h3>{filteredDirected.length} Directed by {personData.name}</h3>
      <div class:grid-3={layoutMode === 'cards' || layoutMode === 'compact'} class:poster-wall={layoutMode === 'posters'} class:compact-view={layoutMode === 'compact'}>
        {#each filteredDirected.filter(f => !isHiddenAdultMatch(f, 'movie')) as film (film.id)}
          {@const dbMatch = justRemovedIds.has(film.id) ? null : (film.folder_name ? databaseEntries.find(d => d.folder_name === film.folder_name) : null) || getCatalogMatch(film, databaseEntries).at(0)}
          {#if dbMatch}
            <LoggedCard
              item={dbMatch}
              onDrive={dbMatch.status !== 'wanted' && diskFolders.includes(dbMatch.folder_name)}
              results={searchResults[dbMatch.folder_name]}
              onLookup={(t, y, d, m) => onLookup?.(dbMatch.folder_name, t || dbMatch.title, y || dbMatch.year, d, m)}
              onWikiLookup={() => onWikiLookup?.(dbMatch.folder_name, dbMatch.title, dbMatch.year)}
              onSelect={(m) => onSelect?.(dbMatch.folder_name, m)}
              onDelete={async () => {
                await onDelete?.(dbMatch.folder_name);
              }}
              onPersonClick={onPersonClick || ((n) => onSelectPerson?.(n, null))}
              onSaveTags={(t, c) => onSaveTags?.(dbMatch.folder_name, t, c)}
              onWatchStatus={(st) => onWatchStatus?.(dbMatch.folder_name, st)}
              {onOpenMovie}
            />
          {:else}
            {@const isPendingWanted = justAddedIds.has(film.id)}
            {@const curWatch = isPendingWanted ? (addedWatchById[film.id] || '') : ''}
            <article class="catalog-entry">
              <div class="entry-body">
                <button type="button" class="poster-btn" on:click={() => onOpenMovie?.(film)} title="Open details">
                  {#if film.poster_url}
                    <img src={film.poster_url} alt={film.title} class="poster" />
                  {:else}
                    <div class="poster-blank">No Poster</div>
                  {/if}
                </button>
                <div class="meta-col">
                  <div class="title-line">
                    <button type="button" class="person-link title g-st-6599cf" on:click={() => onOpenMovie?.(film)}>{film.title}</button>
                    <span class="mono">({film.year || 'n.d.'})</span>
                  </div>
                  <div class="badge-action-row g-st-62766d">
                    <div style="display: inline-flex; align-items: center; gap: 6px;">
                      <button type="button" class="icon-btn" title="Open details" aria-label="Open details" on:click={() => onOpenMovie?.(film)}>
                        {#if film.media_type === 'audio'}
                          <Icon name="disc" size={13} />
                        {:else if film.media_type === 'tv'}
                          <Icon name="tv" size={13} />
                        {:else if (Boolean(film?.adult) || String(film?.tags || '').toLowerCase().split(',').map(s => s.trim()).includes('adult'))}
                          <Icon name="adult" size={13} />
                        {:else}
                          <Icon name="movie" size={13} />
                        {/if}
                      </button>
                      {#if isPendingWanted}<span class="tag tag-wanted">Not Available</span>{:else}<span class="tag tag-wanted">Not in Catalog</span>{/if}
                    </div>
                    <div class="icon-actions g-st-9b2237">
                      {#if film.imdb_id && copiedImdbId === film.imdb_id}<span class="copied-note">Copied</span>{/if}
                      {#if film.imdb_id}
                        <button
                          type="button"
                          class="icon-btn"
                          on:click|stopPropagation={() => copyPersonFilmImdb(film.imdb_id)}
                          title="Copy IMDb link ({imdbBase + film.imdb_id})"
                          aria-label="Copy IMDb link"
                        >
                          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
                        </button>
                      {/if}
                      <button
                          type="button"
                          class="icon-btn"
                          on:click|stopPropagation={() => openPendingTagEditor(film)}
                          title={savedTagIds.has(film.id) ? 'Tags saved (click to edit)' : 'Add Tags & Clips'}
                          aria-label="Edit Tags & Clips"
                        >
                          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2H2v10l9.29 9.29c.94.94 2.48.94 3.42 0l6.58-6.58c.94-.94.94-2.48 0-3.42L12 2Z"/><path d="M7 7h.01"/></svg>
                        </button>
                      <span class="watch-triad">
                        <button type="button" class="icon-btn" class:active-watch={isPendingWanted && curWatch === ''} on:click|stopPropagation={() => handleDotAction(film, '', personData.name)} title="Add to Not Available as Unseen" aria-label="Unseen">
                          <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="4.5" fill="#fffff8" stroke="#111" stroke-width="1.5" /></svg>
                        </button>
                        <button type="button" class="icon-btn" on:click|stopPropagation={() => handleDotAction(film, 'liked', personData.name)} title="Add to Not Available as Seen & Liked" aria-label="Seen and Liked">
                          <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#2b7a3d" /></svg>
                        </button>
                        <button type="button" class="icon-btn" on:click|stopPropagation={() => handleDotAction(film, 'unfinished', personData.name)} title="Add to Not Available as Unfinished" aria-label="Unfinished">
                          <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#8a8578" /></svg>
                        </button>
                        <button type="button" class="icon-btn" on:click|stopPropagation={() => handleDotAction(film, 'disliked', personData.name)} title="Add to Not Available as Seen & Disliked" aria-label="Seen and Disliked">
                          <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#9e2a2b" /></svg>
                        </button>
                      </span>
                    </div>
                  </div>
                  {#if film.runtime || film.countries || film.genres}
                    <div class="spec-strip" style="margin: 2px 0 4px;">
                      {#if film.runtime}<span>{film.runtime} min</span>{/if}
                      {#if film.countries}<span class:spec-item={Boolean(film.runtime)}>{film.countries}</span>{/if}
                      {#if film.genres}<span class:spec-item={Boolean(film.runtime || film.countries)}>{film.genres}</span>{/if}
                    </div>
                  {/if}
                  {#if film.tmdb_keywords || film.tags}
                    {@const kws = [...new Set([...String(film.tags || '').split(','), ...String(film.tmdb_keywords || '').split(',')].map(s => s.trim()).filter(Boolean))].slice(0, 8)}
                    {#if kws.length > 0}
                      <div class="suggest-row" style="margin: 2px 0 4px;">
                        {#each kws as kw}<span class="tax-pill">{kw}</span>{/each}
                      </div>
                    {/if}
                  {/if}
                  {#if film.director || film.cast_list}
                    {@const topActors = (film.cast_list || '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 4)}
                    <div class="credits">
                      {#if film.director}
                        <span>Dir. </span>
                        {#each film.director.split(',').map(s => s.trim()).filter(Boolean) as dir, i}
                          {#if i > 0}, {/if}
                          <button type="button" class="person-link" on:click|stopPropagation={() => onPersonClick?.(dir, null, { title: film.title, ttId: film.imdb_id, tmdbId: film.id, mediaType: film.media_type || "movie" })}>{dir}</button>
                        {/each}
                      {/if}
                      {#if film.director && topActors.length > 0} · {/if}
                      {#if topActors.length > 0}
                        {#each topActors as actor, i}
                          {#if i > 0}, {/if}
                          <button type="button" class="person-link" on:click|stopPropagation={() => onPersonClick?.(actor, null, { title: film.title, ttId: film.imdb_id, tmdbId: film.id, mediaType: film.media_type || "movie" })}>{actor}</button>
                        {/each}
                      {/if}
                    </div>
                  {/if}
                  {#if editingPendingTagId === film.id}
                    <div class="tag-editor">
                      <div class="tag-row">
                        <input type="text" placeholder="Tags (comma-separated, e.g. noir, 4k, adult)…" bind:value={draftPendingTags} />
                        <input type="text" placeholder="Clips / scenes…" bind:value={draftPendingClips} />
                        <button type="button" class="btn btn-sm" on:click|stopPropagation={() => savePendingTags(film)}>Save</button>
                      </div>
                    </div>
                  {/if}
                  {#if film.overview}<p class="synopsis">{film.overview}</p>{/if}
                </div>
              </div>
            </article>
          {/if}
        {/each}
      </div>
    {/if}

    {#if filteredActed.length > 0}
      {@const orderedActed = [...filteredActed].sort(sortCredits)}
      <h3>{orderedActed.length} Film Credits</h3>
      <div class:grid-3={layoutMode === 'cards' || layoutMode === 'compact'} class:poster-wall={layoutMode === 'posters'} class:compact-view={layoutMode === 'compact'}>
        {#each orderedActed.slice(0, visibleActed) as film (film.id)}
          {@const dbMatch = justRemovedIds.has(film.id) ? null : getCatalogMatch(film, databaseEntries).at(0)}
          {#if dbMatch}
            <LoggedCard
              item={dbMatch}
              onDrive={dbMatch.status !== 'wanted' && diskFolders.includes(dbMatch.folder_name)}
              results={searchResults[dbMatch.folder_name]}
              onLookup={(t, y, d, m) => onLookup?.(dbMatch.folder_name, t || dbMatch.title, y || dbMatch.year, d, m)}
              onWikiLookup={() => onWikiLookup?.(dbMatch.folder_name, dbMatch.title, dbMatch.year)}
              onSelect={(m) => onSelect?.(dbMatch.folder_name, m)}
              onDelete={async () => {
                await onDelete?.(dbMatch.folder_name);
              }}
              onPersonClick={onPersonClick || ((n) => onSelectPerson?.(n, null))}
              onSaveTags={(t, c) => onSaveTags?.(dbMatch.folder_name, t, c)}
              onWatchStatus={(st) => onWatchStatus?.(dbMatch.folder_name, st)}
              {onOpenMovie}
            />
          {:else}
            {@const isPendingWanted = justAddedIds.has(film.id)}
            {@const curWatch = isPendingWanted ? (addedWatchById[film.id] || '') : ''}
            <article class="catalog-entry">
              <div class="entry-body">
                <button type="button" class="poster-btn" on:click={() => onOpenMovie?.(film)} title="Open details">
                  {#if film.poster_url}
                    <img src={film.poster_url} alt={film.title} class="poster" />
                  {:else}
                    <div class="poster-blank">No Poster</div>
                  {/if}
                </button>
                <div class="meta-col">
                  <div class="title-line">
                    <button type="button" class="person-link title g-st-6599cf" on:click={() => onOpenMovie?.(film)}>{film.title}</button>
                    <span class="mono">({film.year || 'n.d.'})</span>
                  </div>
                  <div class="badge-action-row g-st-62766d">
                    <div style="display: inline-flex; align-items: center; gap: 6px;">
                      <button type="button" class="icon-btn" title="Open details" aria-label="Open details" on:click={() => onOpenMovie?.(film)}>
                        {#if film.media_type === 'audio'}
                          <Icon name="disc" size={13} />
                        {:else if film.media_type === 'tv'}
                          <Icon name="tv" size={13} />
                        {:else if (Boolean(film?.adult) || String(film?.tags || '').toLowerCase().split(',').map(s => s.trim()).includes('adult'))}
                          <Icon name="adult" size={13} />
                        {:else}
                          <Icon name="movie" size={13} />
                        {/if}
                      </button>
                      {#if isPendingWanted}<span class="tag tag-wanted">Not Available</span>{:else}<span class="tag tag-wanted">Not in Catalog</span>{/if}
                    </div>
                    <div class="icon-actions g-st-9b2237">
                      {#if film.imdb_id && copiedImdbId === film.imdb_id}<span class="copied-note">Copied</span>{/if}
                      {#if film.imdb_id}
                        <button
                          type="button"
                          class="icon-btn"
                          on:click|stopPropagation={() => copyPersonFilmImdb(film.imdb_id)}
                          title="Copy IMDb link ({imdbBase + film.imdb_id})"
                          aria-label="Copy IMDb link"
                        >
                          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
                        </button>
                      {/if}
                      <span class="watch-triad">
                        <button type="button" class="icon-btn" class:active-watch={isPendingWanted && curWatch === ''} on:click|stopPropagation={() => handleDotAction(film, '', '')} title="Add to Not Available as Unseen" aria-label="Unseen">
                          <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="4.5" fill="#fffff8" stroke="#111" stroke-width="1.5" /></svg>
                        </button>
                        <button type="button" class="icon-btn" on:click|stopPropagation={() => handleDotAction(film, 'liked', '')} title="Add to Not Available as Seen & Liked" aria-label="Seen and Liked">
                          <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#2b7a3d" /></svg>
                        </button>
                        <button type="button" class="icon-btn" on:click|stopPropagation={() => handleDotAction(film, 'unfinished', '')} title="Add to Not Available as Unfinished" aria-label="Unfinished">
                          <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#8a8578" /></svg>
                        </button>
                        <button type="button" class="icon-btn" on:click|stopPropagation={() => handleDotAction(film, 'disliked', '')} title="Add to Not Available as Seen & Disliked" aria-label="Seen and Disliked">
                          <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#9e2a2b" /></svg>
                        </button>
                      </span>
                    </div>
                  </div>
                  {#if film.director || film.cast_list}
                    {@const topActors = (film.cast_list || '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 4)}
                    <div class="credits">
                      {#if film.director}
                        <span>Dir. </span>
                        {#each film.director.split(',').map(s => s.trim()).filter(Boolean) as dir, i}
                          {#if i > 0}, {/if}
                          <button type="button" class="person-link" on:click|stopPropagation={() => onPersonClick?.(dir, null, { title: film.title, ttId: film.imdb_id, tmdbId: film.id, mediaType: film.media_type || "movie" })}>{dir}</button>
                        {/each}
                      {/if}
                      {#if film.director && topActors.length > 0} · {/if}
                      {#if topActors.length > 0}
                        {#each topActors as actor, i}
                          {#if i > 0}, {/if}
                          <button type="button" class="person-link" on:click|stopPropagation={() => onPersonClick?.(actor)}>{actor}</button>
                        {/each}
                      {/if}
                    </div>
                  {/if}
                  {#if film.overview}<p class="synopsis">{film.overview}</p>{/if}
                </div>
              </div>
            </article>
          {/if}
        {/each}
      </div>
    {/if}

    {#each [
      { key: 'main', list: mainRecords, singular: 'Record', plural: 'Records' },
      { key: 'compilation', list: compilationRecords, singular: 'Compilation', plural: 'Compilations' },
      { key: 'session', list: sessionRecords, singular: 'Session Appearance', plural: 'Session Appearances' }
    ] as sec (sec.key)}
      {#if sec.list.length > 0}
      {@const orderedRecords = [...sec.list].sort(sortCredits)}
      <h3 class="g-st-b861c5">{orderedRecords.length} {orderedRecords.length === 1 ? sec.singular : sec.plural}</h3>
      <div class:grid-3={layoutMode === 'cards' || layoutMode === 'compact'} class:poster-wall={layoutMode === 'posters'} class:compact-view={layoutMode === 'compact'}>
        {#each orderedRecords as rec (rec.folder_name || rec.mbid || rec.id)}
          {@const dbMatch = justRemovedIds.has(rec.id) ? null : ((rec.folder_name ? databaseEntries.find(d => d.folder_name === rec.folder_name) : null) || getCatalogMatch(rec, databaseEntries).at(0))}
          {#if dbMatch}
            <LoggedCard
              item={dbMatch}
              onDrive={dbMatch.status !== 'wanted' && diskFolders.includes(dbMatch.folder_name)}
              results={searchResults[dbMatch.folder_name]}
              onLookup={(t, y, d, m) => onLookup?.(dbMatch.folder_name, t || dbMatch.title, y || dbMatch.year, d, m)}
              onWikiLookup={() => onWikiLookup?.(dbMatch.folder_name, dbMatch.title, dbMatch.year)}
              onSelect={(m) => onSelect?.(dbMatch.folder_name, m)}
              onDelete={async () => { await onDelete?.(dbMatch.folder_name); }}
              onPersonClick={onPersonClick || ((n) => onSelectPerson?.(n, null))}
              onSaveTags={(t, c) => onSaveTags?.(dbMatch.folder_name, t, c)}
              onWatchStatus={(st) => onWatchStatus?.(dbMatch.folder_name, st)}
              {onOpenMovie}
            />
          {:else}
            {@const isPendingWanted = justAddedIds.has(rec.id)}
            {@const curWatch = isPendingWanted ? (addedWatchById[rec.id] || '') : ''}
            <article class="catalog-entry">
              <div class="entry-body">
                <button type="button" class="poster-btn" on:click={() => onOpenMovie?.(rec)} title="Open record details">
                  {#if rec.poster_url}
                    <img src={rec.poster_url.replace('/front-500', '/front-250')} alt={rec.title} class="poster" loading="lazy" decoding="async" on:error={(e) => { e.currentTarget.style.display = 'none'; if (e.currentTarget.nextElementSibling) e.currentTarget.nextElementSibling.style.display = 'flex'; }} />
                    <div class="poster-blank" style="display: none;">No Cover</div>
                  {:else}
                    <div class="poster-blank">No Cover</div>
                  {/if}
                </button>
                <div class="meta-col">
                  <div class="title-line">
                    <button type="button" class="person-link title g-st-6599cf" on:click={() => onOpenMovie?.(rec)}>{rec.title}</button>
                    <span class="mono">({rec.year || 'n.d.'})</span>
                  </div>
                  <div class="badge-action-row g-st-62766d">
                    <div style="display: inline-flex; align-items: center; gap: 6px;">
                      <button type="button" class="icon-btn" title="Open details" aria-label="Open details" on:click={() => onOpenMovie?.(rec)}>
                        <Icon name="disc" size={13} />
                      </button>
                      {#if isPendingWanted}<span class="tag tag-wanted">Not Available</span>{:else}<span class="tag tag-wanted">Not in Catalog</span>{/if}
                    </div>
                    <div class="icon-actions g-st-9b2237">
                      <span class="watch-triad">
                        <button type="button" class="icon-btn" class:active-watch={isPendingWanted && curWatch === ''} on:click|stopPropagation={() => handleDotAction(rec, '', personData?.name || '')} title="Add record to Not Available as Unlistened" aria-label="Unlistened">
                          <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="4.5" fill="#fffff8" stroke="#111" stroke-width="1.5" /></svg>
                        </button>
                        <button type="button" class="icon-btn" on:click|stopPropagation={() => handleDotAction(rec, 'liked', personData?.name || '')} title="Add record to Not Available as Listened & Liked" aria-label="Liked">
                          <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#2b7a3d" /></svg>
                        </button>
                        <button type="button" class="icon-btn" on:click|stopPropagation={() => handleDotAction(rec, 'unfinished', personData?.name || '')} title="Add record to Not Available as Unfinished" aria-label="Unfinished">
                          <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#8a8578" /></svg>
                        </button>
                        <button type="button" class="icon-btn" on:click|stopPropagation={() => handleDotAction(rec, 'disliked', personData?.name || '')} title="Add record to Not Available as Listened & Disliked" aria-label="Disliked">
                          <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#9e2a2b" /></svg>
                        </button>
                      </span>
                    </div>
                  </div>
                  {#if rec.director || rec.role || rec.genres}
                    <div class="credits">
                      {#if rec.director}
                        {#each rec.director.split(',').map(s => s.trim()).filter(Boolean) as artistPart, i}
                          {#if i > 0}, {/if}
                          <button type="button" class="person-link" on:click|stopPropagation={() => onPersonClick?.(artistPart)}>{artistPart}</button>
                        {/each}
                      {/if}
                      {#if rec.director && (rec.role || rec.genres)} · {/if}
                      {#if rec.role}<span>{rec.role}</span>{:else if rec.genres}<span>{rec.genres}</span>{/if}
                    </div>
                  {/if}
                </div>
              </div>
            </article>
          {/if}
        {/each}
      </div>
      {/if}
    {/each}

    {#if filteredTvShows.length > 0}
      <h3 class="g-st-b861c5">{filteredTvShows.length} TV Shows with {personData.name}</h3>
      <div class="film-grid">
        {#each [...filteredTvShows].sort(sortCredits) as show (show.id)}
          <article class="film-card">
            <button
              type="button"
              class="poster-btn g-st-42cb28"
             
              on:click={() => {
                const s1 = findSeasonMatch(show, 1, databaseEntries);
                onOpenMovie?.(s1 || { ...show, tmdb_id: show.id, media_type: 'tv', season_number: 1 });
              }}
              title="Open show details"
            >
              {#if show.poster_url}
                <img
                  src={show.poster_url}
                  alt={show.title}
                  on:error={(e) => { e.currentTarget.style.display = 'none'; }}
                />
              {:else}
                <div class="no-poster">No Poster</div>
              {/if}
            </button>
            <div class="film-meta">
              <div class="film-title-row">
                <div class="title-left">
                  <button
                    type="button"
                    class="person-link g-st-c1cb70"
                   
                    on:click={() => {
                      const s1 = findSeasonMatch(show, 1, databaseEntries);
                      onOpenMovie?.(s1 || { ...show, tmdb_id: show.id, media_type: 'tv', season_number: 1 });
                    }}
                  >{show.title}</button> <span class="mono">({show.year || 'n.d.'})</span>
                </div>
              </div>

              {#if !(show.seasons || Array.of(1)).some(s => Boolean(findSeasonMatch(show, s, databaseEntries)))}
                <div class="g-st-ad95c7"><span class="tag tag-wanted">Not in Catalog</span></div>
              {/if}
              <div class="season-badges g-st-ad95c7">
                {#each (show.seasons || Array.of(1)) as sNum}
                  {@const sMatch = findSeasonMatch(show, sNum, databaseEntries)}
                  {@const sLabel = `S${String(sNum).padStart(2, '0')}`}
                  {@const sWatch = getSeasonStatus(sMatch)}
                  <button
                    type="button"
                    class="tax-pill season-pill"
                    class:season-owned={hasSeasonFiles(sMatch)}
                    class:season-wanted={sMatch && !hasSeasonFiles(sMatch)}
                    title={sMatch
                      ? `Open ${show.title} ${sLabel} (${sMatch.status === 'wanted' ? 'Not Available' : 'On Drive'} · ${sWatch || 'Unseen'})`
                      : `Open ${show.title} ${sLabel} details`}
                    on:click={() => onOpenMovie?.(sMatch || { ...show, tmdb_id: show.id, media_type: 'tv', season_number: Number(sNum) || 1 })}
                  >
                    {#if sMatch}
                      {#if sWatch === 'liked'}
                        <svg width="8" height="8" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#2b7a3d" /></svg>
                      {:else if sWatch === 'disliked'}
                        <svg width="8" height="8" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#9e2a2b" /></svg>
                      {:else if sWatch === 'unfinished'}
                        <svg width="8" height="8" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#8a8578" /></svg>
                      {:else}
                        <svg width="8" height="8" viewBox="0 0 12 12"><circle cx="6" cy="6" r="4.5" fill="#fffff8" stroke="#111" stroke-width="1.5" /></svg>
                      {/if}
                    {/if}
                    <span>{sLabel}</span>
                  </button>
                {/each}
              </div>

              {#if (!show.matched_episodes || show.matched_episodes.length === 0) && show.role}
                <div class="muted" style="font-size: 0.82rem; margin: 4px 0 2px;">{show.role}{show.episode_count ? ` (${show.episode_count} ${show.episode_count === 1 ? 'episode' : 'episodes'})` : ''}</div>
              {/if}

              {#if show.matched_episodes?.length > 0}
                <div class="matched-episodes" style="margin: 6px 0 4px; display: flex; flex-direction: column; gap: 3px; font-size: 0.82rem;">
                  {#each show.matched_episodes as ep (`${ep.season_number}-${ep.episode_number}`)}
                    {@const epSeasonMatch = findSeasonMatch(show, ep.season_number, databaseEntries)}
                    <div style="display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap;">
                      <button
                        type="button"
                        class="person-link mono"
                        style="font-weight: 600;"
                        on:click={() => onOpenMovie?.(epSeasonMatch || { ...show, tmdb_id: show.id, media_type: 'tv', season_number: ep.season_number })}
                      >S{String(ep.season_number).padStart(2, '0')}E{String(ep.episode_number).padStart(2, '0')}</button>
                      <span>{ep.name}</span>
                      {#if ep.air_date}<span class="muted">({ep.air_date.slice(0, 4)})</span>{/if}
                      {#if ep.role}<span class="muted">— {ep.role}</span>{/if}
                    </div>
                  {/each}
                </div>
              {/if}

              {#if show.overview}
                <p class="synopsis">{show.overview}</p>
              {/if}
            </div>
          </article>
        {/each}
      </div>
    {/if}
  {/if}
</section>
