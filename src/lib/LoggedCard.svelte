<script>
  import { onMount } from 'svelte';
  import { autoGrow } from '$lib/autoGrow.js';
  import Icon from '$lib/Icon.svelte';
  import { getPrimaryVideoExt, THE_MOVIES_ROOT, MEDIA_ROOT, TV_ROOT, getCachedRecordCoverUrl } from '$lib/guppyStore.js';
  import { exists } from '@tauri-apps/plugin-fs';
  import { revealItemInDir, openPath } from '@tauri-apps/plugin-opener';
  import { getMediaRoot, fetchMovieKeywords, computeSeasonWatchStatus, playInVlc, resolveLocalMediaPath, probeVideoPath, splitTagsList, fetchImdbKeywords, saveImdbKeywordsForEntry } from '$lib/guppyStore.js';
  export let item;
  export let layout = 'cards';
  export let onDrive = true;
  export let results = null;
  export let onLookup;
  export let onWikiLookup;
  export let onSelect;
  export let onDelete;
  export let onPersonClick;
  function resolveCardPersonId(personName) {
    const needle = String(personName || '').trim().toLowerCase();
    if (!needle || !item?.detail_json) return null;
    try {
      const d = JSON.parse(item.detail_json);
      for (const list of [d.directorPeople, d.writerPeople, d.dpPeople, d.fullCast, d.fullCrew]) {
        const hit = (list || []).find(p => Number(p?.id) > 0 && String(p?.name || '').trim().toLowerCase() === needle);
        if (hit) return Number(hit.id);
      }
    } catch (_) {}
    return null;
  }
  export let onTagClick;
  export let onSaveTags;
  export let onWatchStatus;
  export let onOpenMovie;
  export let auditIconTitle = false;
  export let onProbeQuality = null;
  export let probeTitle = 'Probe video resolution from file';
  export let showFolderPath = false;
  export let statusNote = '';
  let probingQuality = false;
  let dupSizeNote = '';
  let dupFileName = '';
  onMount(async () => {
    try {
      if (!showFolderPath || !item?.folder_name) return;
      const root = getMediaRoot(item);
      if (!root) return;
      const info = await probeVideoPath(`${root}/${item.folder_name}`);
      dupSizeNote = info?.sizeText || '';
      dupFileName = info?.file || '';
    } catch (_) {}
  });
  export let successMessage = '';
  export let cardNotice = null;
  export let undoBusy = false;
  export let onUndoActivity = null;

  $: cardRuntime = (() => {
    if (item?.runtime) return item.runtime;
    if (item?.media_type === 'audio' && item?.episodes_json) {
      try { return computeRecordRuntimeMinutes(JSON.parse(item.episodes_json)); } catch (_) {}
    }
    return '';
  })();
  $: isAdultCard = String(item?.tags || '').toLowerCase().split(',').map(s => s.trim()).includes('adult');
  $: auditIconColor = item?.watch_status === 'liked'
    ? '#2b7a3d'
    : item?.watch_status === 'unfinished'
      ? '#8a8578'
      : item?.watch_status === 'disliked'
        ? '#9e2a2b'
        : '#111111';

  const posterSmall = ["https:/", "image.tmdb.org", "t", "p", "w154"].join("/");
  const imdbBase = ["https:/", "www.imdb.com", "title", ""].join("/");
  const imdbSourceLabels = {
    tmdb: 'TMDb',
    'imdb-suggestion': 'IMDb title suggestions',
    wikidata: 'Wikidata',
    'folder-name': 'Existing folder name',
    'imdb-id-lookup': 'IMDb ID lookup',
    provided: 'Provided metadata'
  };
  $: imdbSourceLabel = imdbSourceLabels[item?.imdb_id_source] || 'Unknown';

  let editingTags = false;
  let draftTags = item.tags || '';
  let draftClips = item.clips || '';
  let suggestedTags = [];
  let extendedSuggestedTags = [];
  let loadingTags = false;
  let copiedNote = false;
  let confirmDelete = false;
  let confirmTimer = null;

  let showLookupBox = false;
  let queryTitle = item.title || '';
  let queryYear = item.year || '';
  let queryDirector = item.director || '';
  let queryMediaType = item.media_type === 'audio' ? 'audio' : item.media_type === 'tv' ? 'tv' : 'movie';
  let editingPoster = false;
  let justMatched = false;
  let localSuccessMessage = '';
  let localSuccessIsError = false;
  let successTimer = null;
  let successSequence = 0;
  let draftPosterUrl = item.poster_url || '';
  let combinedLookup = `${item.title || ''}${item.year ? ` (${item.year})` : ''}${item.director ? ` [${item.director}]` : ''}`.trim();
  function parseCombinedLookup() {
    let w = (combinedLookup || '').trim();
    let dir = '';
    w = w.replace(/\[([^\]]+)\]/g, (_, d) => { dir = d.trim(); return ' '; });
    let yr = '';
    w = w.replace(/\(\s*((?:19|20)\d{2})(?:\s*[-–]\s*(?:19|20)\d{2})?\s*\)/g, (_, y1) => { yr = y1; return ' '; });
    queryTitle = w.replace(/\s+/g, ' ').trim();
    queryYear = yr;
    queryDirector = dir;
  }

  let localWatch = item.watch_status || '';
  let lastFolder = item.folder_name;

  $: if (item?.folder_name && item.folder_name !== lastFolder) {
    lastFolder = item.folder_name;
    localWatch = item.watch_status || '';
    confirmDelete = false;
  }

  $: activeTagSet = new Set(draftTags.split(',').map(s => s.trim().toLowerCase()).filter(Boolean));

  $: effectiveWatch = (() => {
    if (item.media_type === 'tv') {
        try {
        const eps = item.episodes_json ? JSON.parse(item.episodes_json) : [];
        if (eps.length > 0) return computeSeasonWatchStatus(eps);
        } catch (_) {}
    }
    return localWatch;
    })();

  function handleTrashClick() {
    if (!confirmDelete) {
      confirmDelete = true;
      if (confirmTimer) clearTimeout(confirmTimer);
      confirmTimer = setTimeout(() => { confirmDelete = false; }, 3200);
      return;
    }
    if (confirmTimer) clearTimeout(confirmTimer);
    confirmDelete = false;
    onDelete?.();
  }

  const isDesktopTauri = typeof window !== 'undefined' && Boolean(window.__TAURI_INTERNALS__);

  async function openMovieFolder() {
    try {
      const primaryRoot = getMediaRoot(item);
      const candidates = item.media_type === 'tv'
        ? [primaryRoot, TV_ROOT]
        : [primaryRoot, THE_MOVIES_ROOT, MEDIA_ROOT];
      let targetPath = await resolveLocalMediaPath(`${primaryRoot}/${item.folder_name}`);
      for (const root of [...new Set(candidates)]) {
        const candidate = await resolveLocalMediaPath(`${root}/${item.folder_name}`);
        if (await exists(candidate).catch(() => false)) {
          targetPath = candidate;
          break;
        }
      }
      await openPath(targetPath);
    } catch (err) {
      alert(`Could not open folder: ${err}`);
    }
  }

  async function setWatch(nextStatus) {
    localWatch = nextStatus;
    await onWatchStatus?.(item.folder_name, nextStatus);
  }

  async function copyImdb() {
    if (!item.imdb_id) return;
    const url = imdbBase + item.imdb_id;
    if (!isDesktopTauri) {
      window.open(url, '_blank', 'noopener');
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      copiedNote = true;
      setTimeout(() => copiedNote = false, 1400);
    } catch (_) {}
  }

  function toggleLookupBox() {
    queryTitle = item.title || '';
    queryYear = item.year || '';
    queryDirector = item.director || '';
    queryMediaType = item.media_type === 'audio' ? 'audio' : item.media_type === 'tv' ? 'tv' : 'movie';
    showLookupBox = !showLookupBox;
  }

  async function selectMatch(match) {
    if (!onSelect) return;
    localSuccessIsError = false;
    localSuccessMessage = `Applying "${match.title || item.title}"…`;
    const result = await onSelect?.(match);
    if (result === false) {
      localSuccessIsError = true;
      localSuccessMessage = `Failed to update "${match.title || item.title}".`;
      return;
    }

    const sequence = ++successSequence;
    const isAudioMatch = item.media_type === 'audio' || match.media_type === 'audio';
    const imdbId = result?.imdb_id || match.imdb_id || '';
    const mbid = result?.mbid || match.mbid || '';
    localSuccessIsError = !isAudioMatch && ['failed', 'incomplete'].includes(result?.imdb_lookup_status);
    if (isAudioMatch) {
      localSuccessMessage = `Updated "${match.title || item.title}"${mbid ? ` · MusicBrainz ${mbid.slice(0, 8)}` : ''}`;
    } else
    if (localSuccessIsError) {
      const lookupOutcome = result.imdb_lookup_status === 'incomplete' ? 'was incomplete' : 'failed';
      localSuccessMessage = `Updated "${match.title || item.title}", but IMDb lookup ${lookupOutcome}: ${result.imdb_lookup_error || 'lookup service unavailable.'}`;
    } else if (!imdbId) {
      localSuccessMessage = `Updated "${match.title || item.title}", but no IMDb match was found; it remains unmatched.`;
    } else {
      localSuccessMessage = `Updated "${match.title || item.title}" · IMDb ${imdbId}`;
    }
    justMatched = true;
    if (successTimer) clearTimeout(successTimer);
    successTimer = setTimeout(() => {
      if (sequence === successSequence) {
        localSuccessMessage = '';
        localSuccessIsError = false;
        justMatched = false;
      }
    }, 4000);
  }

  async function openTagEditor() {
    draftTags = item.tags || '';
    draftClips = item.clips || '';
    editingTags = !editingTags;
    if (editingTags && suggestedTags.length === 0 && extendedSuggestedTags.length === 0) {
      loadingTags = true;
      const [tmdbList, extList] = await Promise.all([
        fetchMovieKeywords(item).catch(() => []),
        item?.imdb_id ? fetchImdbKeywords(item.imdb_id).catch(() => []) : Promise.resolve([])
      ]);
      suggestedTags = tmdbList;
      extendedSuggestedTags = extList;
      loadingTags = false;
    }
  }

  function toggleSuggestedTag(tag) {
    const current = splitTagsList(draftTags);
    const lower = tag.toLowerCase();
    if (current.some(t => t.toLowerCase() === lower)) {
      draftTags = current.filter(t => t.toLowerCase() !== lower).join(', ');
    } else {
      draftTags = [...current, lower].join(', ');
    }
  }

  async function submitTags() {
    if (extendedSuggestedTags.length > 0 && !item?.imdb_keywords) {
      const savedCsv = await saveImdbKeywordsForEntry(item, extendedSuggestedTags).catch(() => '');
      if (savedCsv) item = { ...item, imdb_keywords: savedCsv, imdb_keywords_synced_at: new Date().toISOString() };
    }
    await onSaveTags?.(item.folder_name, draftTags, draftClips);
    editingTags = false;
  }

  function extractCardQuality(entry) {
    if (entry.quality?.trim()) return entry.quality.trim();
    const match = entry.folder_name?.match(/\[([^\]]+)\]/);
    return match && !match.at(1).startsWith('imdbid-') ? match.at(1).trim() : '';
  }

  $: tagList = splitTagsList(item.tags);
  $: clipList = splitTagsList(item.clips);
  $: tmdbKwList = splitTagsList(item.tmdb_keywords);
  $: extKwList = splitTagsList(item.imdb_keywords);

  $: tvEpisodeCounts = (() => {
    if (item?.media_type !== 'tv' || !item?.episodes_json) return { owned: 0, total: 0 };
    try {
      const eps = JSON.parse(item.episodes_json);
      if (!Array.isArray(eps)) return { owned: 0, total: 0 };
      return { owned: eps.filter(e => Boolean(e.file_name)).length, total: eps.length };
    } catch (_) {
      return { owned: 0, total: 0 };
    }
  })();
  $: isIncompleteSeason = item?.media_type === 'tv' && tvEpisodeCounts.owned > 0 && (item?.status === 'wanted' || tvEpisodeCounts.owned < tvEpisodeCounts.total);
  $: fileExt = '';
  let extCheckedKey = '';
  $: if (onDrive && item?.folder_name && item.status !== 'wanted' && (isDesktopTauri || item.media_type === 'tv')) {
    const k = `${item.folder_name}:${item.episodes_json || ''}`;
    if (k !== extCheckedKey) {
      extCheckedKey = k;
      getPrimaryVideoExt(item).then(ext => { fileExt = ext; });
    }
  } else {
    fileExt = '';
  }

  $: displayQuality = (() => {
    const ownQual = extractCardQuality(item);
    if (onDrive && item.status !== 'wanted') {
      const base = ownQual || '???';
      return fileExt ? `${base} ${fileExt}` : base;
    }
    return ownQual;
  })();
</script>

{#if layout === 'posters'}
  <button
    type="button"
    class="poster-tile"
    title="{item.title} ({item.year || 'n.d.'})"
    on:click={() => onOpenMovie?.(item)}
  >
    <div class="poster-frame" style={item.media_type === 'audio' ? 'aspect-ratio: 1 / 1;' : ''}>
      {#if item.poster_url}
        <img
          src={item.media_type === 'audio' && item.poster_url ? item.poster_url.replace('/front-500', '/front-250') : item.poster_url}
          alt={item.title}
          on:error={(e) => { e.currentTarget.style.display = 'none'; }}
        />
      {:else}
        <div class="poster-tile-blank">{item.title}</div>
      {/if}
      {#if isIncompleteSeason}
        <span class="tile-badge tag-wanted">Incomplete</span>
      {:else if item.status === 'wanted'}
        <span class="tile-badge tag-wanted">Not Available</span>
      {:else if !onDrive}
        <span class="tile-badge tag-missing">Missing</span>
      {:else if displayQuality && displayQuality !== '???'}
        <span class="tile-badge">{displayQuality}</span>
      {:else if item.media_type === 'tv' && item.season_number}
        <span class="tile-badge">S{String(item.season_number).padStart(2, '0')}</span>
      {/if}
    </div>

    <div class="tile-caption">
    <strong>
        {item.title}
        {#if item.media_type === 'tv' && item.season_number} · S{String(item.season_number).padStart(2, '0')}{/if}
    </strong>
    <span class="mono">({item.year || 'n.d.'})</span>
    </div>

  </button>
{:else}
  <article
    class="catalog-entry"
    class:entry-row={auditIconTitle}
    class:is-ready={justMatched || Boolean(successMessage) || Boolean(cardNotice)}
    class:has-card-overlay={Boolean(cardNotice)}
    class:media-tv={item.media_type === 'tv'}
    class:media-movie={(item.media_type || 'movie') === 'movie'}
    class:flag-owned={onDrive && item.status !== 'wanted'}
    class:flag-missing={!onDrive && item.status !== 'wanted'}
    class:flag-wanted={item.status === 'wanted'}
  >
    {#if cardNotice}
      <div class="success-banner card-status-overlay" role="status" aria-live="polite">
        <span class="card-status-overlay-text">{cardNotice.message}</span>
        {#if cardNotice.id && onUndoActivity}
          <button type="button" class="btn btn-sm" disabled={undoBusy} on:click|stopPropagation={() => onUndoActivity(cardNotice.id)}>
            {undoBusy ? 'Undoing…' : 'Undo'}
          </button>
        {/if}
      </div>
    {/if}
    {#if successMessage || localSuccessMessage}
      <div class:success-banner={!localSuccessIsError} class:error-banner={localSuccessIsError} class="card-success-banner" role={localSuccessIsError ? 'alert' : 'status'} aria-live="polite">{successMessage || localSuccessMessage}</div>
    {/if}
    <div class="entry-body">
      <button type="button" class="poster-btn" on:click={() => { if (auditIconTitle) { draftPosterUrl = item.poster_url || ''; editingPoster = !editingPoster; } else { onOpenMovie?.(item); } }} title={auditIconTitle ? 'Click to set Poster URL' : 'Open movie details'}>
        {#if item.poster_url}
          <img
            src={item.poster_url}
            alt={item.title}
            class="poster"
            on:error={(e) => { e.currentTarget.style.display = 'none'; }}
          />
        {:else}
          <div class="poster-blank">No Poster</div>
        {/if}
      </button>


      <div class="meta-col">
        <div class="title-line">
          {#if auditIconTitle}
            <span class="title">
              {item.title || item.folder_name}
              {#if item.media_type === 'tv' && item.season_number}
                <span class="season-tag">· Season {item.season_number}</span>
              {/if}
            </span>
            <span class="mono">({item.year || 'n.d.'})</span>
          {:else}
            <button
              type="button"
              class="title title-link-btn"
              on:click={() => onOpenMovie?.(item)}
              title="Open movie details"
            >
              {item.title || item.folder_name}
              {#if item.media_type === 'tv' && item.season_number}
                <span class="season-tag">· Season {item.season_number}</span>
              {/if}
            </button>
            <span class="mono">({item.year || 'n.d.'})</span>
          {/if}
        </div>

        {#if showFolderPath && item.folder_name}
          <div class="mono" style="font-size: 0.73rem; color: #555; word-break: break-all; margin: 2px 0 4px;">
            <div>{getMediaRoot(item).split('/').pop()}/{item.folder_name}{#if dupSizeNote}{' '}<span>{dupSizeNote}</span>{/if}</div>
            {#if dupFileName}<div style="color: #7a7568; margin-top: 1px;">{dupFileName}</div>{/if}
          </div>
        {/if}
        {#if statusNote}
          <div class="mono" style="font-size: 0.74rem; color: #8a5300; margin: 2px 0 4px;">{statusNote}</div>
        {/if}
        {#if item.media_type === 'audio' && item.director}
          {@const audioArtists = item.director.split(',').map(s => s.trim()).filter(Boolean)}
          <div class="credits" style="margin: 2px 0 4px;">
            {#each audioArtists as dir, idx}
              <button type="button" class="person-link" on:click|stopPropagation={() => onPersonClick?.(dir, resolveCardPersonId(dir), { title: item.title, ttId: item.imdb_id, tmdbId: item.tmdb_id || item.id, mediaType: item.media_type || 'movie' })}>{dir}{idx < audioArtists.length - 1 ? ',' : ''}</button>{idx < audioArtists.length - 1 ? ' ' : ''}
            {/each}
          </div>
        {/if}
        <div class="badge-action-row">
          <button
            type="button"
            class="icon-btn"
            style={auditIconTitle ? `color: ${auditIconColor}; border-color: ${auditIconColor};` : ''}
            title="Open details"
            aria-label="Open details"
            on:click={() => onOpenMovie?.(item)}
          >
            {#if item.media_type === 'audio'}
              <Icon name="disc" size={13} />
            {:else if item.media_type === 'tv'}
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="15" x="2" y="7" rx="2" ry="2"/><polyline points="17 2 12 7 7 2"/></svg>
            {:else if isAdultCard}
              <Icon name="adult" size={13} />
            {:else}
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M7 3v18"/><path d="M17 3v18"/><path d="M3 12h18"/></svg>
            {/if}
          </button>
          {#if isIncompleteSeason}
            <span class="tag tag-wanted">Incomplete</span>
          {:else if item.status === 'wanted'}
            <span class="tag tag-wanted">Not Available</span>
          {:else if !onDrive}
            <span class="tag tag-missing">Missing</span>
          {:else if displayQuality}
            <span class="tag">{displayQuality}</span>
          {/if}

          <div class="icon-actions">
            {#if copiedNote}<span class="copied-note">Copied</span>{/if}

            <button
              type="button"
              class="icon-btn icon-danger"
              class:confirm-del={confirmDelete}
              on:click={handleTrashClick}
              title={confirmDelete ? 'Click again to confirm moving folder to /deleted/' : 'Remove from library'}
              aria-label="Remove"
            >
              {#if confirmDelete}
                <span>Delete?</span>
              {:else}
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
              {/if}
            </button>

            {#if onProbeQuality && onDrive && item.status !== 'wanted' && (item.media_type || 'movie') === 'movie'}
              <button type="button" class="icon-btn" disabled={probingQuality} on:click={async () => { if (probingQuality) return; probingQuality = true; try { await onProbeQuality(item); } finally { probingQuality = false; } }} title={probeTitle} aria-label="Probe video resolution"><svg class:spin={probingQuality} width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="14" x="2" y="5" rx="2"/><polyline points="15 9 18 9 18 12"/><polyline points="9 15 6 15 6 12"/><line x1="18" y1="9" x2="14" y2="13"/><line x1="6" y1="15" x2="10" y2="11"/></svg></button>
            {/if}
            <button type="button" class="icon-btn" on:click={toggleLookupBox} title="Edit search & re-lookup metadata" aria-label="Lookup">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
            </button>

            {#if item.imdb_id}
              <button
                type="button"
                class="icon-btn"
                on:click={copyImdb}
                title={`IMDb ID source: ${imdbSourceLabel}`}
                aria-label="Copy IMDb link"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
              </button>
            {/if}

            <button type="button" class="icon-btn" on:click={openTagEditor} title="Edit Tags & Clips" aria-label="Tags">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2H2v10l9.29 9.29c.94.94 2.48.94 3.42 0l6.58-6.58c.94-.94.94-2.48 0-3.42L12 2Z"/><path d="M7 7h.01"/></svg>
            </button>

            {#if isDesktopTauri && onDrive && item.status !== 'wanted'}
              <button type="button" class="icon-btn" on:click={openMovieFolder} title="Open folder in Finder" aria-label="Open folder">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>
              </button>
            {/if}
            {#if onDrive && item.status !== 'wanted'}
              <button
                type="button"
                class="icon-btn"
                on:click={() => playInVlc(item.folder_name, '', item.media_type)}
                title="Play in VLC"
                aria-label="Play in VLC"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 3 20 12 6 21 6 3"/></svg>
              </button>
            {/if}

            <span class="watch-triad">
              <button
                type="button"
                class="icon-btn"
                class:active-watch={(item.media_type === 'tv' ? effectiveWatch : localWatch) === ''}
                on:click|stopPropagation={() => setWatch('')}
                title="Unseen"
                aria-label="Mark Unseen"
              >
                <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="4.5" fill="#fffff8" stroke="#111" stroke-width="1.5" /></svg>
              </button>
              <button
                type="button"
                class="icon-btn"
                class:active-watch={(item.media_type === 'tv' ? effectiveWatch : localWatch) === 'liked'}
                on:click|stopPropagation={() => setWatch('liked')}
                title="Seen & Liked"
                aria-label="Mark Seen and Liked"
              >
                <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#2b7a3d" /></svg>
              </button>
              <button
                type="button"
                class="icon-btn"
                class:active-watch={(item.media_type === 'tv' ? effectiveWatch : localWatch) === 'unfinished'}
                on:click|stopPropagation={() => setWatch('unfinished')}
                title="Unfinished"
                aria-label="Mark Unfinished"
              >
                <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#8a8578" /></svg>
              </button>
              <button
                type="button"
                class="icon-btn"
                class:active-watch={(item.media_type === 'tv' ? effectiveWatch : localWatch) === 'disliked'}
                on:click|stopPropagation={() => setWatch('disliked')}
                title="Seen & Disliked"
                aria-label="Mark Seen and Disliked"
              >
                <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#9e2a2b" /></svg>
              </button>
            </span>
          </div>
        </div>
            {#if cardRuntime || item.countries || (item.media_type !== 'audio' && item.genres)}<div class="spec-strip" style="margin: 2px 0 4px;">{#if cardRuntime}<span>{cardRuntime} min</span>{/if}{#if item.countries}<span class="spec-item">{#if item.media_type === 'audio'}{@const lblList = item.countries.split(',').map(s => s.trim()).filter(Boolean)}{#each lblList as lbl, lIdx}<button type="button" class="person-link" style="color: inherit;" on:click|stopPropagation={() => onTagClick?.(`label:"${lbl}"`)} title={`Filter records on ${lbl}`}>{lbl}{lIdx < lblList.length - 1 ? ',' : ''}</button>{lIdx < lblList.length - 1 ? ' ' : ''}{/each}{:else}{item.countries}{/if}</span>{/if}{#if item.media_type !== 'audio' && item.genres}{@const genreList = item.genres.split(',').map(s => s.trim()).filter(Boolean)}<span class="spec-item">{#each genreList as g, gIdx}<button type="button" class="person-link" style="color: inherit;" on:click|stopPropagation={() => onTagClick?.(g.toLowerCase())}>{g}{gIdx < genreList.length - 1 ? ',' : ''}</button>{gIdx < genreList.length - 1 ? ' ' : ''}{/each}</span>{/if}</div>{/if}
            {#if (item.media_type !== 'audio' && item.director) || item.cast_list}
            <div class="credits">
                {#if item.director}
                {#if item.media_type !== 'audio'}Dir. {/if}
                {@const dirList = item.director.split(',').map(s => s.trim()).filter(Boolean)}
                {#each dirList as dir, idx}
                    <button type="button" class="person-link" on:click|stopPropagation={() => onPersonClick?.(dir, resolveCardPersonId(dir), { title: item.title, ttId: item.imdb_id, tmdbId: item.tmdb_id || item.id, mediaType: item.media_type || 'movie' })}>{dir}{idx < dirList.length - 1 ? ',' : ''}</button>{idx < dirList.length - 1 ? ' ' : ''}
                {/each}
                {/if}
                {#if item.director && item.cast_list} · {/if}
                {#if item.cast_list}
                {@const castList = item.cast_list.split(',').map(s => s.trim()).filter(Boolean)}
                {#each castList as actor, idx}
                    <button type="button" class="person-link" on:click|stopPropagation={() => onPersonClick?.(actor, resolveCardPersonId(actor), { title: item.title, ttId: item.imdb_id, tmdbId: item.tmdb_id || item.id, mediaType: item.media_type || 'movie' })}>{actor}{idx < castList.length - 1 ? ',' : ''}</button>{idx < castList.length - 1 ? ' ' : ''}
                {/each}
                {/if}
            </div>
            {/if}

        {#if tagList.length > 0 || tmdbKwList.length > 0 || extKwList.length > 0 || clipList.length > 0}
          {@const seenLower = new Set(tagList.map(t => t.toLowerCase()))}
          {@const uniqueTmdb = tmdbKwList.filter(kw => { const k = kw.toLowerCase(); if (seenLower.has(k)) return false; seenLower.add(k); return true; })}
          {@const uniqueExt = extKwList.filter(kw => { const k = kw.toLowerCase(); if (seenLower.has(k)) return false; seenLower.add(k); return true; })}
          {@const mergedCardTags = [
            ...tagList.map(name => ({ name, kind: 'local' })),
            ...uniqueTmdb.map(name => ({ name, kind: 'tmdb' })),
            ...uniqueExt.map(name => ({ name, kind: 'extended' }))
          ]}
          <div class="taxonomy-rows">
            {#if mergedCardTags.length > 0}
              <div class="tax-line">
                {#each mergedCardTags as t}
                  <button
                    type="button"
                    class="tax-pill"
                    style={t.kind === 'local'
                      ? 'color: #111; border-color: #111;'
                      : t.kind === 'extended'
                        ? 'color: #7a7568; border: 1px dashed #9e998b;'
                        : 'color: #7a7568; border-color: #c8c4b8;'}
                    on:click={() => onTagClick?.(t.name)}
                    title={t.kind === 'local' ? `Tag: ${t.name}` : t.kind === 'extended' ? `Extended keyword: ${t.name}` : `TMDb keyword: ${t.name}`}
                  >{t.name}</button>
                {/each}
              </div>
            {/if}
            {#if clipList.length > 0}
              <div class="tax-line">
                <span class="tax-label">Clips:</span>
                {#each clipList as clip}
                  <button type="button" class="tax-pill clip-pill" on:click={() => onTagClick?.(clip)}>{clip}</button>
                {/each}
              </div>
            {/if}
          </div>
        {/if}

        {#if editingTags}
          <form class="tag-editor" on:submit|preventDefault={submitTags}>
            <textarea rows="1" use:autoGrow={draftTags} placeholder="Tags (comma-separated: noir, space opera)" bind:value={draftTags} on:keydown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitTags(); } }} style="resize: none; overflow: hidden; min-height: 30px; line-height: 1.3; padding: 5px 8px; box-sizing: border-box; width: 100%; font-family: inherit; font-size: 0.8rem; background: #fff; color: #111; border: 1px solid #b8b4a6;"></textarea>

            {#if loadingTags}
              <div class="muted g-st-3a883c">Loading tags…</div>
            {:else}
              {#if suggestedTags.length > 0}
                <div class="suggest-row">
                  <span class="tax-label">TMDb:</span>
                  {#each suggestedTags as tag}
                    <button
                      type="button"
                      class="tax-pill suggest-pill"
                      class:active-pill={activeTagSet.has(tag)}
                      on:click={() => toggleSuggestedTag(tag)}
                    >
                      {activeTagSet.has(tag) ? '✓ ' : ''}{tag}
                    </button>
                  {/each}
                </div>
              {/if}
              {#if extendedSuggestedTags.length > 0}
                <div class="suggest-row">
                  <span class="tax-label">Extended:</span>
                  {#each extendedSuggestedTags as tag}
                    <button
                      type="button"
                      class="tax-pill suggest-pill"
                      class:active-pill={activeTagSet.has(tag)}
                      on:click={() => toggleSuggestedTag(tag)}
                    >
                      {activeTagSet.has(tag) ? '✓ ' : ''}{tag}
                    </button>
                  {/each}
                </div>
              {/if}
            {/if}

            <textarea rows="1" use:autoGrow={draftClips} placeholder="Clips (comma-separated: nazi salute, beheading)" bind:value={draftClips} on:keydown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitTags(); } }} style="resize: none; overflow: hidden; min-height: 30px; line-height: 1.3; padding: 5px 8px; box-sizing: border-box; width: 100%; font-family: inherit; font-size: 0.8rem; background: #fff; color: #111; border: 1px solid #b8b4a6;"></textarea>
            <div class="editor-btns">
              <button type="submit" class="btn-save">Save</button>
              <button type="button" class="btn-cancel" on:click={() => editingTags = false}>Cancel</button>
            </div>
          </form>
        {/if}

        {#if layout === 'cards' && item.overview && !(item.media_type === 'audio' && /^Album(?:\s*·\s*Original:\s*\d{4})?$/i.test(item.overview.trim()))}
          <p class="synopsis">{item.overview}</p>
        {/if}
      </div>
    </div>

    {#if editingPoster}
      <form class="relookup-bar" style="display: flex; align-items: center; gap: 6px;" on:submit|preventDefault={() => { selectMatch({ ...item, poster_url: draftPosterUrl.trim() }); editingPoster = false; }}>
        <input type="text" style="flex: 1; min-width: 200px;" placeholder="Paste poster image URL (https://…)" bind:value={draftPosterUrl} />
        <button type="submit" class="btn-save">Save Poster</button>
        <button type="button" class="btn-cancel" on:click={() => editingPoster = false}>Cancel</button>
      </form>
    {/if}

    {#if showLookupBox}
      <form class="relookup-bar" style="display: flex; align-items: center; gap: 6px;" on:submit|preventDefault={() => { parseCombinedLookup(); onLookup?.(queryTitle, queryYear, queryDirector, queryMediaType); }}>
        <div style="display: flex; align-items: stretch; flex: 1; min-width: 0;">
          <button
            type="button"
            class="btn-secondary"
            style="display: inline-flex; align-items: center; justify-content: center; width: 32px; padding: 0; border-right: none; flex-shrink: 0;"
            on:click={() => queryMediaType = queryMediaType === 'movie' ? 'tv' : queryMediaType === 'tv' ? 'audio' : 'movie'}
            title={queryMediaType === 'audio' ? 'Record lookup (click to switch to Movie)' : queryMediaType === 'tv' ? 'TV lookup (click to switch to Record)' : 'Movie lookup (click to switch to TV)'}
            aria-label={queryMediaType === 'tv' ? 'TV lookup' : 'Movie lookup'}
          >
            <Icon name={queryMediaType === 'audio' ? 'disc' : queryMediaType === 'tv' ? 'tv' : 'movie'} size={14} />
          </button>
          <input
            type="text"
            style="flex: 1; min-width: 160px; width: 100%;"
            placeholder="title (year) [director] or tt1234567"
            bind:value={combinedLookup}
          />
        </div>
        <button type="submit" class="btn-save">{queryMediaType === 'audio' ? 'MusicBrainz' : 'TMDb'}</button>
        {#if onWikiLookup}
          <button type="button" class="btn-secondary" on:click={() => { parseCombinedLookup(); onWikiLookup?.(queryTitle, queryYear, queryDirector); }}>Wiki</button>
        {/if}
        <button type="button" class="btn-cancel" on:click={() => showLookupBox = false}>Close</button>
      </form>
    {/if}

    {#if results}
      <div class="candidates">
        {#each results as match}
          <div
            class="candidate-row"
            role="button"
            tabindex="0"
            on:click={() => { selectMatch(match); showLookupBox = false; }}
            on:keydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectMatch(match); showLookupBox = false; } }}
          >
            {#if match.poster_url || match.poster_path}
              <img src={match.poster_url || (posterSmall + match.poster_path)} alt={match.title} />
            {/if}
            <div class="candidate-info">
              <div>
                <strong>{match.title}</strong>
                {#if match.season_number}
                  <span class="tag">Season {match.season_number}</span>
                {/if}
                <span class="mono">({match.year || match.release_date?.slice(0, 4) || 'n.d.'})</span>
              </div>
              {#if match.media_type === 'tv' && match.seasons?.length > 0}
                <div class="season-badges g-st-ad95c7">
                  {#each match.seasons as sNum}
                    <button
                      type="button"
                      class="tax-pill season-pill"
                      on:click|stopPropagation={() => { selectMatch({ ...match, season_number: sNum }); showLookupBox = false; }}
                    >
                      S{String(sNum).padStart(2, '0')}
                    </button>
                  {/each}
                </div>
              {/if}
              {#if match.director || match.cast_list}

                <div class="credits">
                  {#if match.director}
                    {#if match.media_type !== 'audio'}Dir. {/if}
                    {#each match.director.split(',').map(s => s.trim()).filter(Boolean) as dir, idx}
                      {#if idx > 0}, {/if}
                      <button type="button" class="person-link" on:click|stopPropagation={() => onPersonClick?.(dir, resolveCardPersonId(dir), { title: item.title, ttId: item.imdb_id, tmdbId: item.tmdb_id || item.id, mediaType: item.media_type || 'movie' })}>{dir}</button>
                    {/each}
                  {/if}
                  {#if match.director && match.cast_list} · {/if}
                  {#if match.cast_list}
                    {#each match.cast_list.split(',').map(s => s.trim()).filter(Boolean) as actor, idx}
                      {#if idx > 0}, {/if}
                      <button type="button" class="person-link" on:click|stopPropagation={() => onPersonClick?.(actor, resolveCardPersonId(actor), { title: item.title, ttId: item.imdb_id, tmdbId: item.tmdb_id || item.id, mediaType: item.media_type || 'movie' })}>{actor}</button>
                    {/each}
                  {/if}
                </div>
              {/if}
              {#if match.overview}<p class="synopsis">{match.overview}</p>{/if}
            </div>
          </div>
        {:else}
          <div class="empty-note">No matches found.</div>
        {/each}
      </div>
    {/if}
  </article>
{/if}
