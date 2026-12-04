<script>
  import { onMount } from 'svelte';
  import { autoGrow } from '$lib/autoGrow.js';
  import Icon from '$lib/Icon.svelte';
  import { revealItemInDir, openPath } from '@tauri-apps/plugin-opener';
  import { initDb, getMediaRoot, splitTagsList, fetchMovieDetails, refreshMovieDetailCache, computeAgeAtRelease, getCachedPersonsMap, ensurePersonsCached, upsertUncatalogedTitles, getUncatalogedTitle, getMovieFolderFiles, fetchMovieKeywords, computeSeasonWatchStatus, computeRecordRuntimeMinutes, fetchEnrichedRecord, getCachedRecordCoverUrl, writeJellyfinSidecars, RECORDS_ROOT, fetchTvSeasonDetails, playInVlc, resolveLocalMediaPath } from '$lib/guppyStore.js';

  export let movie;
  $: isAudio = movie?.media_type === 'audio';
  $: detailRuntime = extra?.runtime || movie?.runtime || (isAudio ? computeRecordRuntimeMinutes(episodesList) : '');
  export let onDrive = true;
  export let onBack;
  export let onPersonClick;
  export let onFilterCatalog = null;
  export let onSaveTags;
  export let onProbeQuality = null;
  let probeNotes = {};
  let probingQuality = false;
  let probeStatusNote = '';
  export let onSaveEpisodes;
  export let onWatchStatus;
  export let onDelete;
  export let onAddWanted;
  export let onDetailRefreshed = null;

  const imdbBase = ["https:/", "://imdb.com", "title", ""].join("/");
  const isDesktopTauri = typeof window !== 'undefined' && Boolean(window.__TAURI_INTERNALS__);
  let activeStream = null;
  let streamError = "";

  let extra = null;
  let files = [];
  $: mainVideoFile = (Array.isArray(files) ? files : [])
    .filter(f => /\.(mp4|mkv|avi|mov|m4v|wmv|webm)$/i.test(f) && !/trailer|sample/i.test(f))
    .sort((a, b) => a.localeCompare(b))
    .at(0) || '';
  let episodesList = [];
  $: ownedEpCount = (Array.isArray(episodesList) ? episodesList : []).filter(e => Boolean(e.file_name)).length;
  $: tvFallbackExt = (() => {
    const owned = (Array.isArray(episodesList) ? episodesList : []).find(e => e.file_name);
    return owned?.file_name && owned.file_name.includes('.') ? owned.file_name.split('.').pop().toUpperCase() : '';
  })();
  $: videoExt = mainVideoFile ? mainVideoFile.split('.').pop().toUpperCase() : tvFallbackExt;
  $: detailQualityBadge = (() => {
    const base = movie?.quality?.trim() || (onDrive && movie?.status !== 'wanted' ? '???' : '');
    if (!base) return '';
    if (isAudio || (videoExt && base.toLowerCase().includes(videoExt.toLowerCase()))) return base;
    return videoExt ? `${base} ${videoExt}` : base;
  })();
  let suggestedTags = [];
  let loadingExtra = true;
  let refreshingDetails = false;
  let personsMap = {};
  function genderColor(g, pid) {
    const code = Number(g) || Number(personsMap[pid]?.gender) || 0;
    if (code === 1) return '#b84a68';
    if (code === 2) return '#2b5b84';
    if (code === 3) return '#6b4c8a';
    return '#111';
  }
  function personAge(pid, overrideDate = '') {
    const b = personsMap[pid]?.birthday;
    const rel = overrideDate || extra?.release_date || (movie?.year ? String(movie.year) : '');
    return computeAgeAtRelease(b, rel);
  }
  async function hydratePersonCache(detailData, eps = episodesList) {
    const ids = new Set();
    for (const list of [detailData?.directorPeople, detailData?.writerPeople, detailData?.dpPeople, detailData?.fullCast, detailData?.fullCrew]) {
      for (const p of (list || [])) if (Number(p?.id) > 0) ids.add(Number(p.id));
    }
    for (const ep of (eps || [])) {
      for (const gs of (ep?.guest_stars || [])) if (Number(gs?.id) > 0) ids.add(Number(gs.id));
    }
    const allIds = [...ids];
    if (allIds.length === 0) return;
    personsMap = await getCachedPersonsMap(allIds).catch(() => ({}));
    personsMap = await ensurePersonsCached(allIds, (updated) => { personsMap = updated; }).catch(() => personsMap);
  }
  let draftTags = movie.tags || '';
  let draftClips = movie.clips || '';
  let savedNote = '';
  let copiedNote = false;
  let confirmDelete = false;
  let confirmTimer = null;

  let localWatch = movie.watch_status || '';
  let lastFolder = movie.folder_name;
  let lastDetailKey = '';
  let seasonPickerOpen = false;
  let episodesDirty = false;
  let savingEpisodes = false;

  $: currentDetailKey = `${movie?.folder_name || ''}::${movie?.mbid || ''}::${movie?.tmdb_id || movie?.id || ''}`;
  $: if (currentDetailKey && currentDetailKey !== lastDetailKey) {
    lastDetailKey = currentDetailKey;
    lastFolder = movie?.folder_name || '';
    extra = null;
    files = [];
    suggestedTags = [];
    localWatch = movie?.watch_status || '';
    draftTags = movie?.tags || '';
    draftClips = movie?.clips || '';
    confirmDelete = false;
    try {
      episodesList = movie?.episodes_json ? JSON.parse(movie.episodes_json) : [];
    } catch (_) {
      episodesList = [];
    }
    if (typeof loadDetailData === 'function') loadDetailData(movie);
  }

  $: activeTagSet = new Set(splitTagsList(draftTags).map(s => s.toLowerCase()));
  $: combinedTmdbTags = (() => {
    const map = new Map();
    for (const t of [...splitTagsList(movie?.tmdb_keywords), ...suggestedTags]) {
      const k = t.toLowerCase();
      if (!map.has(k)) map.set(k, { name: t, kind: 'tmdb' });
    }
    for (const t of splitTagsList(movie?.imdb_keywords)) {
      const k = t.toLowerCase();
      if (!map.has(k)) map.set(k, { name: t, kind: 'extended' });
    }
    return [...map.values()];
  })();

  $: remoteLargePoster = movie.poster_url ? movie.poster_url.replace('/w300/', '/w500/').replace('/w185/', '/w500/') : '';
  $: largePoster = (isAudio && onDrive && movie.folder_name ? getCachedRecordCoverUrl(movie) : '') || remoteLargePoster;

  $: rootDir = getMediaRoot(movie);

  let lastEpisodesJson = '';
  $: if (movie && (movie.episodes_json || '') !== lastEpisodesJson) {
    lastEpisodesJson = movie.episodes_json || '';
    try {
      episodesList = lastEpisodesJson ? JSON.parse(lastEpisodesJson) : [];
    } catch (_) {}
  }
    let editingEpNum = null;
    let epDraftTags = '';
    let epDraftClips = '';

    $: if (movie?.folder_name) {
    try {
        episodesList = movie.episodes_json ? JSON.parse(movie.episodes_json) : [];
    } catch (_) {
        episodesList = [];
    }
    }

    $: seasonWatch = movie.media_type === 'tv' ? computeSeasonWatchStatus(episodesList) : localWatch;

    async function setEpisodeWatch(epNumber, nextStatus) {
    const updated = episodesList.map(ep =>
        Number(ep.episode_number) === Number(epNumber)
        ? { ...ep, watch_status: nextStatus }
        : ep
    );
    episodesList = updated;
    await onSaveEpisodes?.(movie.folder_name, updated);
    }

    function openEpisodeEditor(ep) {
    if (editingEpNum === ep.episode_number) {
        editingEpNum = null;
        return;
    }
    editingEpNum = ep.episode_number;
    epDraftTags = ep.tags || '';
    epDraftClips = ep.clips || '';
    }

    async function saveEpisodeMeta(epNumber) {
    const updated = episodesList.map(ep =>
        Number(ep.episode_number) === Number(epNumber)
        ? { ...ep, tags: epDraftTags.trim(), clips: epDraftClips.trim() }
        : ep
    );
    episodesList = updated;
    editingEpNum = null;
    await onSaveEpisodes?.(movie.folder_name, updated);
    }

  async function loadDetailData(targetMovie = movie) {
    if (!targetMovie) return;
    const reqKey = `${targetMovie?.folder_name || ''}::${targetMovie?.mbid || ''}::${targetMovie?.tmdb_id || targetMovie?.id || ''}`;
    const baseRoot = getMediaRoot(targetMovie);
    const isLogged = Boolean(targetMovie.folder_name);
    let cachedExtra = null;
    try { cachedExtra = targetMovie?.detail_json ? JSON.parse(targetMovie.detail_json) : null; } catch (_) {}
    if (cachedExtra || targetMovie.media_type === 'audio') {
      extra = cachedExtra;
      loadingExtra = false;
    }
    const [folderFiles, keywords] = await Promise.all([
      isLogged && onDrive && targetMovie.status !== 'wanted' ? getMovieFolderFiles(targetMovie.folder_name, baseRoot) : Promise.resolve([]),
      fetchMovieKeywords(targetMovie).catch(() => [])
    ]);
    if (currentDetailKey !== reqKey) return;
    files = folderFiles;
    suggestedTags = keywords;
    const hasPersonCredits = Boolean(cachedExtra?.directorPeople?.length || cachedExtra?.fullCast?.length || cachedExtra?.creatorPeople?.length);
    if ((!cachedExtra || !hasPersonCredits) && targetMovie.media_type !== 'audio') {
      const refreshed = await refreshMovieDetailCache(movie, { suppressLog: true }).catch(() => null);
      if (refreshed?.details) {
        extra = refreshed.details;
        movie = {
          ...targetMovie,
          detail_json: refreshed.detail_json,
          detail_synced_at: refreshed.detail_synced_at,
          episodes_json: refreshed.episodes_json || targetMovie.episodes_json
        };
        onDetailRefreshed?.(movie);
      }
    }

    if (targetMovie.media_type === 'tv' && episodesList.length === 0 && (targetMovie.tmdb_id || targetMovie.id)) {
      const seasonData = await fetchTvSeasonDetails(targetMovie.tmdb_id || targetMovie.id, targetMovie.season_number || 1).catch(() => null);
      if (seasonData?.episodes?.length > 0) {
        episodesList = seasonData.episodes;
        movie = {
          ...movie,
          poster_url: seasonData.poster_url || targetMovie.poster_url,
          year: seasonData.air_date ? Number(seasonData.air_date.slice(0, 4)) : targetMovie.year,
          overview: seasonData.overview || targetMovie.overview
        };
      }
    }

    if (targetMovie.media_type === 'audio') {
      const needsHydration = Boolean(targetMovie.mbid) && (
        episodesList.length === 0 ||
        !targetMovie.runtime ||
        !targetMovie.countries ||
        !targetMovie.detail_json ||
        episodesList.every(t => !t.runtime) ||
        !targetMovie.overview ||
        /^Album(?:\s*·\s*Original:\s*\d{4})?$/i.test(targetMovie.overview.trim())
      );
      if (needsHydration) {
        const enr = await fetchEnrichedRecord({ ...targetMovie, trackCount: episodesList.length }).catch(() => null);
        if (currentDetailKey !== reqKey) return;
        if (enr) {
          const audioDriveFiles = (Array.isArray(folderFiles) ? folderFiles : []).filter(fn => /\.(flac|mp3|m4a|aac|ogg|opus|wav|aiff|alac|wma)$/i.test(fn));
          const mergedTracks = Array.isArray(enr.episodes) && enr.episodes.length > 0
            ? enr.episodes.map((t, idx) => {
                const trNum = Number(t.episode_number) || (idx + 1);
                const matchedDisk = audioDriveFiles.find(fn => {
                  const base = fn.replace(/^.*\//, '');
                  const m = base.match(/^(?:\d+-)?0*(\d+)[\s._-]/);
                  return m && Number(m[1]) === trNum;
                }) || audioDriveFiles[idx] || '';
                return {
                  ...t,
                  file_name: episodesList[idx]?.file_name || t.file_name || matchedDisk,
                  watch_status: episodesList[idx]?.watch_status || t.watch_status || '',
                  tags: episodesList[idx]?.tags || t.tags || '',
                  clips: episodesList[idx]?.clips || t.clips || ''
                };
              })
            : episodesList;
          const nextRuntime = enr.runtime || computeRecordRuntimeMinutes(mergedTracks) || targetMovie.runtime || '';
          const nextOverview = enr.overview || (/^Album/i.test((targetMovie.overview || '').trim()) ? '' : targetMovie.overview) || '';
          const nextKeywords = enr.tmdb_keywords || targetMovie.tmdb_keywords || '';
          const nextGenres = enr.genres || targetMovie.genres || '';
          const nextLabel = enr.countries || targetMovie.countries || '';
          const nextDetailJson = enr.detail_json || targetMovie.detail_json || '';
          if (nextDetailJson) {
            try { extra = JSON.parse(nextDetailJson); } catch (_) {}
          }
          episodesList = mergedTracks;
          const updatedMovie = {
            ...targetMovie,
            runtime: nextRuntime,
            countries: nextLabel,
            overview: nextOverview,
            genres: nextGenres,
            tmdb_keywords: nextKeywords,
            detail_json: nextDetailJson,
            episodes_json: JSON.stringify(mergedTracks)
          };
          movie = updated;
          onDetailRefreshed?.(updated);
          if (targetMovie.folder_name) {
            const db = await initDb().catch(() => null);
            if (db) {
              await db.execute(
                `UPDATE wishlist_videos SET runtime = ?, countries = ?, overview = ?, genres = ?, tmdb_keywords = ?, detail_json = ?, episodes_json = ? WHERE folder_name = ?`,
                [nextRuntime, nextLabel, nextOverview, nextGenres, nextKeywords, nextDetailJson, JSON.stringify(mergedTracks), targetMovie.folder_name]
              ).catch(() => {});
            }
          }
        }
      }
    }

    if (currentDetailKey !== reqKey) return;
    loadingExtra = false;
    if (extra) hydratePersonCache(extra, episodesList);
  }

  onMount(() => {
    lastDetailKey = currentDetailKey;
    loadDetailData(movie);
  });

  function toggleSuggestedTag(tag) {
    const current = draftTags.split(',').map(s => s.trim()).filter(Boolean);
    const lower = tag.toLowerCase();
    if (current.some(t => t.toLowerCase() === lower)) {
      draftTags = current.filter(t => t.toLowerCase() !== lower).join(', ');
    } else {
      draftTags = [...current, lower].join(', ');
    }
  }

  function handleTrashClick() {
    if (!confirmDelete) {
      confirmDelete = true;
      if (confirmTimer) clearTimeout(confirmTimer);
      confirmTimer = setTimeout(() => { confirmDelete = false; }, 3200);
      return;
    }
    if (confirmTimer) clearTimeout(confirmTimer);
    onDelete(movie.folder_name);
    onBack();
  }

    async function openMovieFolder() {
        try {
            const target = await resolveLocalMediaPath(`${rootDir}/${movie.folder_name}`);
            await openPath(target);
        } catch (err) {
            alert(`Could not open folder: ${err}`);
        }
    }

  async function setWatch(nextStatus) {
    localWatch = nextStatus;
    await onWatchStatus?.(movie.folder_name, nextStatus);
  }

  async function copyImdbUrl() {
    if (!movie.imdb_id) return;
    try {
      await navigator.clipboard.writeText(imdbBase + movie.imdb_id);
      copiedNote = true;
      setTimeout(() => copiedNote = false, 1500);
    } catch (_) {}
  }

  async function saveTaxonomy() {
    await onSaveTags?.(movie.folder_name, draftTags, draftClips);
    savedNote = 'Saved';
    setTimeout(() => savedNote = '', 1800);
  }

  function applySeasonWatchToAll(status) {
    episodesList = episodesList.map(ep => ({ ...ep, watch_status: status }));
    episodesDirty = true;
    seasonPickerOpen = false;
  }

  function setEpisodeWatchLocal(epNum, status) {
    episodesList = episodesList.map(ep =>
      Number(ep.episode_number) === Number(epNum) ? { ...ep, watch_status: status } : ep
    );
    episodesDirty = true;
  }

  async function saveEpisodeStatuses() {
    if (!movie.folder_name || savingEpisodes) return;
    savingEpisodes = true;
    try {
      await onSaveEpisodes?.(movie.folder_name, episodesList);
      episodesDirty = false;
    } finally {
      savingEpisodes = false;
    }
  }
  onMount(() => {
    const onStream = (ev) => { streamError = ""; activeStream = ev.detail || null; };
    window.addEventListener('guppy:stream', onStream);
    return () => window.removeEventListener('guppy:stream', onStream);
  });
</script>

<section class="detail-page">
  {#if activeStream}
    <div class="g-st-bf6881">
      <div class="g-st-b10f11">
        <strong class="g-st-d3348a">{activeStream.title}</strong>
        <div class="g-st-e9cd00">
          <a class="g-st-d79314"
            href={`vlc-x-callback://x-callback-url/stream?url=${encodeURIComponent(activeStream.url)}`}
           
          >Open in VLC</a>
          <a class="g-st-9bdeae"
            href={activeStream.url}
            target="_blank"
            rel="noopener"
           
          >Direct Stream</a>
          <button
            type="button"
            on:click={() => { activeStream = null; streamError = ""; }}
            style="background: #374151; color: #fff; border: none; border-radius: 4px; padding: 3px 8px; cursor: pointer; font-size: 0.78rem;"
          >Close</button>
        </div>
      </div>
      {#if streamError}
        <div class="g-st-b6ede6">
          {streamError}
        </div>
      {/if}
      <!-- svelte-ignore a11y-media-has-caption -->
      <video
        src={activeStream.url}
        controls
        autoplay
        playsinline
        on:error={() => {
          const ext = (activeStream?.title || '').split('.').pop()?.toUpperCase() || 'this format';
          streamError = `Safari cannot play ${ext} natively in-browser. Tap "Open in VLC" above (requires the free VLC for Mobile app on iPad).`;
        }}
        style="width: 100%; max-height: 60vh; border-radius: 4px; background: #000;"
      ></video>
    </div>
  {/if}
  <div class="top-bar">
    <div style="display: flex; align-items: center; gap: 8px;">
      <button type="button" class="icon-btn" on:click={onBack} title="Back" aria-label="Back">
        <Icon name={movie.media_type === 'audio' ? 'disc' : movie.media_type === 'tv' ? 'tv' : (activeTagSet.has('adult') ? 'adult' : 'movie')} size={15} />
      </button>
      {#if !movie.folder_name}
        <span class="tag tag-wanted">Not in Catalog</span>
      {:else if (movie.media_type === 'tv' || isAudio) && ownedEpCount > 0 && (movie.status === 'wanted' || ownedEpCount < episodesList.length)}
        <span class="tag tag-wanted">Incomplete</span>
      {:else if movie.status === 'wanted'}
        <span class="tag tag-wanted">Not Available</span>
      {:else if !onDrive}
        <span class="tag tag-missing">Missing</span>
      {:else if detailQualityBadge}
        <span class="tag" title={mainVideoFile || ''}>{detailQualityBadge}</span>
      {/if}
    </div>

    <div class="icon-actions">
      {#if copiedNote}
        <span class="copied-note">Copied</span>
      {/if}

      {#if movie.folder_name}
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
      {/if}

      {#if onProbeQuality && movie.folder_name && onDrive && movie.status !== 'wanted' && (movie.media_type || 'movie') === 'movie'}
        <button
          type="button"
          class="icon-btn"
          disabled={probingQuality}
          on:click={async () => {
            if (probingQuality) return;
            probingQuality = true;
            try {
              const res = await onProbeQuality(movie);
              probeStatusNote = res?.renameSkippedExists
                ? `Skipped: folder "${res.candidateFolder}" already exists`
                : res?.quality
                  ? `Probed: ${res.quality}${res.width && res.height ? ` (${res.width}×${res.height})` : ''}`
                  : 'Could not read video dimensions';
              setTimeout(() => { probeStatusNote = ''; }, 4000);
            } catch (err) {
              probeStatusNote = `Probe failed: ${String(err?.message || err)}`;
              setTimeout(() => { probeStatusNote = ''; }, 4000);
            } finally {
              probingQuality = false;
            }
          }}
          title="Probe video resolution from file"
          aria-label="Probe video resolution"
        >
          <svg class:spin={probingQuality} width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="14" x="2" y="5" rx="2"/><polyline points="15 9 18 9 18 12"/><polyline points="9 15 6 15 6 12"/><line x1="18" y1="9" x2="14" y2="13"/><line x1="6" y1="15" x2="10" y2="11"/></svg>
        </button>
      {/if}
      {#if probeStatusNote}
        <span class="mono" style="font-size: 0.78rem; color: #2b7a3d;">{probeStatusNote}</span>
      {/if}

      {#if movie.folder_name}
        <button
          type="button"
          class="icon-btn"
          disabled={refreshingDetails}
          on:click={async () => {
            if (refreshingDetails) return;
            refreshingDetails = true;
            try {
              const res = await refreshMovieDetailCache(movie);
              if (res?.details) {
                extra = res.details;
                movie = {
                  ...movie,
                  detail_json: res.detail_json,
                  detail_synced_at: res.detail_synced_at,
                  episodes_json: res.episodes_json || movie.episodes_json
                };
                movie = updatedMovie;
          onDetailRefreshed?.(updatedMovie);
                hydratePersonCache(extra, episodesList);
                probeStatusNote = `Updated "${movie.title}" details`;
              } else {
                probeStatusNote = `Could not refresh "${movie.title}" details`;
              }
              setTimeout(() => { probeStatusNote = ''; }, 4000);
            } finally {
              refreshingDetails = false;
            }
          }}
          title="Refresh cast, crew & episode guest stars"
          aria-label="Lookup"
        >
          <svg class:spin={refreshingDetails} width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
        </button>
      {/if}

      {#if isAudio && movie.mbid}
        <button
          type="button"
          class="icon-btn"
          on:click={() => {
            navigator.clipboard?.writeText(`https://musicbrainz.org${movie.mbid}`).catch(() => {});
            copiedNote = true;
            setTimeout(() => { copiedNote = false; }, 1600);
          }}
          title="Copy MusicBrainz link (https://musicbrainz.org{movie.mbid})"
          aria-label="Copy MusicBrainz link"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
        </button>
      {/if}
          {#if movie.imdb_id}
        <button
          type="button"
          class="icon-btn"
          on:click={copyImdbUrl}
          title="Copy IMDb link ({imdbBase + movie.imdb_id})"
          aria-label="Copy IMDb link"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
        </button>
      {/if}

      {#if isDesktopTauri && movie.folder_name && onDrive && movie.status !== 'wanted'}
        <button
          type="button"
          class="icon-btn"
          on:click={openMovieFolder}
          title="Open folder in Finder"
          aria-label="Open folder"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>
        </button>
      {/if}

      {#if onDrive && movie.status !== 'wanted'}
        <button
        type="button"
        class="icon-btn"
        on:click={() => playInVlc(movie.folder_name, '', movie.media_type)}
        title="Play in VLC"
        aria-label="Play in VLC"
        >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 3 20 12 6 21 6 3"/></svg>
        </button>
      {/if}

      {#if movie.folder_name && movie.media_type === 'tv'}
        {#if !seasonPickerOpen}
          <button
            type="button"
            class="icon-btn"
            on:click={() => { seasonPickerOpen = true; }}
            title="Season status: {seasonWatch || 'Unseen'} (click to set status for all episodes)"
            aria-label="Season watch status"
          >
            {#if seasonWatch === 'liked'}
              <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#2b7a3d" /></svg>
            {:else if seasonWatch === 'disliked'}
              <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#9e2a2b" /></svg>
            {:else if seasonWatch === 'unfinished'}
              <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#8a8578" /></svg>
            {:else}
              <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="4.5" fill="#fffff8" stroke="#111" stroke-width="1.5" /></svg>
            {/if}
          </button>
        {:else}
          <span class="watch-triad">
            <button type="button" class="icon-btn" on:click={() => applySeasonWatchToAll('')} title="Set all episodes to Unseen" aria-label="All Unseen">
              <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="4.5" fill="#fffff8" stroke="#111" stroke-width="1.5" /></svg>
            </button>
            <button type="button" class="icon-btn" on:click={() => applySeasonWatchToAll('liked')} title="Set all episodes to Seen & Liked" aria-label="All Liked">
              <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#2b7a3d" /></svg>
            </button>
            <button type="button" class="icon-btn" on:click={() => applySeasonWatchToAll('unfinished')} title="Set all episodes to Unfinished" aria-label="All Unfinished">
              <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#8a8578" /></svg>
            </button>
            <button type="button" class="icon-btn" on:click={() => applySeasonWatchToAll('disliked')} title="Set all episodes to Seen & Disliked" aria-label="All Disliked">
              <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#9e2a2b" /></svg>
            </button>
          </span>
        {/if}

        <button
          type="button"
          class="{episodesDirty ? 'btn-primary' : 'btn-secondary'} g-st-77de87"
         
          disabled={!episodesDirty || savingEpisodes}
          on:click={saveEpisodeStatuses}
          title={episodesDirty ? 'Save episode watch statuses' : 'No unsaved episode changes'}
        >
          {savingEpisodes ? 'Saving…' : 'Save'}
        </button>
      {:else}
        <span class="watch-triad">
          <button
            type="button"
            class="icon-btn"
            class:active-watch={Boolean(movie.folder_name) && localWatch === ''}
            on:click={() => movie.folder_name ? setWatch('') : onAddWanted?.({ ...movie, id: movie.tmdb_id || movie.id, watch_status: '' })}
            title={movie.folder_name ? 'Unseen' : 'Add to Not Available as Unseen'}
            aria-label="Unseen"
          >
            <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="4.5" fill="#fffff8" stroke="#111" stroke-width="1.5" /></svg>
          </button>
          <button
            type="button"
            class="icon-btn"
            class:active-watch={Boolean(movie.folder_name) && localWatch === 'liked'}
            on:click={() => movie.folder_name ? setWatch('liked') : onAddWanted?.({ ...movie, id: movie.tmdb_id || movie.id, watch_status: 'liked' })}
            title={movie.folder_name ? 'Seen & Liked' : 'Add to Not Available as Seen & Liked'}
            aria-label="Seen and Liked"
          >
            <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#2b7a3d" /></svg>
          </button>
          <button
            type="button"
            class="icon-btn"
            class:active-watch={Boolean(movie.folder_name) && localWatch === 'unfinished'}
            on:click={() => movie.folder_name ? setWatch('unfinished') : onAddWanted?.({ ...movie, id: movie.tmdb_id || movie.id, watch_status: 'unfinished' })}
            title={movie.folder_name ? 'Unfinished' : 'Add to Not Available as Unfinished'}
            aria-label="Unfinished"
          >
            <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#8a8578" /></svg>
          </button>
          <button
            type="button"
            class="icon-btn"
            class:active-watch={Boolean(movie.folder_name) && localWatch === 'disliked'}
            on:click={() => movie.folder_name ? setWatch('disliked') : onAddWanted?.({ ...movie, id: movie.tmdb_id || movie.id, watch_status: 'disliked' })}
            title={movie.folder_name ? 'Seen & Disliked' : 'Add to Not Available as Seen & Disliked'}
            aria-label="Seen and Disliked"
          >
            <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#9e2a2b" /></svg>
          </button>
        </span>
      {/if}
    </div>
  </div>

  <div class="detail-grid">
    <div class="poster-col">
      {#if largePoster}
        <img src={largePoster} alt={movie.title} class="hero-poster" on:error={(e) => { if (remoteLargePoster && e.currentTarget.src !== remoteLargePoster) e.currentTarget.src = remoteLargePoster; }} />
      {:else}
        <div class="hero-blank">No Poster</div>
      {/if}
      <form class="tax-form" on:submit|preventDefault={saveTaxonomy}>
        <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px;">
          <h3 style="margin: 0;">Tags & Clips</h3>
          <div style="display: flex; align-items: center; gap: 8px;">
            {#if savedNote}<span class="saved-note">{savedNote}</span>{/if}
            <button type="submit" class="btn-primary">Save Tags & Clips</button>
          </div>
        </div>

        {#if combinedTmdbTags.length > 0}
          <div class="suggest-row">
            {#each combinedTmdbTags as tagObj}
              {@const isUsed = activeTagSet.has(tagObj.name.toLowerCase())}
              <button
                type="button"
                class="tax-pill suggest-pill"
                class:active-pill={isUsed}
                style={isUsed
                  ? 'color: #111; border: 1px solid #111; background: #f0eee4;'
                  : tagObj.kind === 'extended'
                    ? 'color: #7a7568; border: 1px dashed #9e998b;'
                    : 'color: #7a7568; border: 1px solid #c8c4b8;'}
                on:click={() => toggleSuggestedTag(tagObj.name)}
                title={isUsed ? 'Included in your personal tags (click to remove)' : tagObj.kind === 'extended' ? 'Extended keyword (click to add to personal tags)' : 'TMDb keyword (click to add to personal tags)'}
              >
                {isUsed ? '✓ ' : ''}{tagObj.name}
              </button>
            {/each}
          </div>
        {/if}

        <label>
          <span>Tags</span>
          <textarea rows="1" use:autoGrow={draftTags} placeholder="noir, space opera, adult" bind:value={draftTags} on:keydown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); saveTaxonomy(); } }} style="resize: none; overflow: hidden; min-height: 30px; line-height: 1.3; padding: 5px 8px; box-sizing: border-box; width: 100%; font-family: inherit; font-size: 0.85rem; background: #fff; color: #111; border: 1px solid #b8b4a6;"></textarea>
        </label>

        <label>
          <span>Clips</span>
          <textarea rows="1" use:autoGrow={draftClips} placeholder="nazi salute, beheading, fake suicide" bind:value={draftClips} on:keydown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); saveTaxonomy(); } }} style="resize: none; overflow: hidden; min-height: 30px; line-height: 1.3; padding: 5px 8px; box-sizing: border-box; width: 100%; font-family: inherit; font-size: 0.85rem; background: #fff; color: #111; border: 1px solid #b8b4a6;"></textarea>
        </label>
      </form>
    </div>

    <div class="info-col">
      <div class="title-block">
        {#if extra?.tagline}
          <div class="tagline" style="margin-top: 0; margin-bottom: 4px;">“{extra.tagline}”</div>
        {/if}
        <h2 style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
          {movie.title}
          {#if movie.media_type === 'tv' && movie.season_number}· Season {movie.season_number}{/if}
          <span class="year">({movie.year || 'n.d.'})</span>
        </h2>

        {#if extra?.original_title}
          <div class="orig-title">Original title: <em>{extra.original_title}</em></div>
        {/if}
        {#if Array.isArray(extra?.altTitles) && extra.altTitles.length > 0}
          <div class="orig-title" style="color: #111; font-style: normal;">
            <span style="color: #555;">{extra.altTitles.length === 1 ? 'Alternate title:' : 'Alternate titles:'}</span>{' '}{#each extra.altTitles as alt, aIdx}{#if aIdx > 0}{', '}{/if}{alt.title}{#if alt.country}{' '}<span style="color: #666; font-size: 0.85em;">({alt.country})</span>{/if}{/each}
          </div>
        {/if}
      </div>

      {#if detailRuntime || extra?.countries || (isAudio && movie.countries) || extra?.genres || (isAudio && (movie.genres || movie.tmdb_keywords))}
        <div class="spec-strip">
          {#if detailRuntime}<span>{detailRuntime} min</span>{/if}
          {#if (extra?.countries || (isAudio && movie.countries))}<span class="spec-item">{#if isAudio}{#each (extra?.countries || movie.countries).split(',').map(s => s.trim()).filter(Boolean) as lbl, lIdx}{#if lIdx > 0}{', '}{/if}<button type="button" class="person-link" style="color: inherit;" on:click={() => onFilterCatalog?.(`label:"${lbl}"`)} title={`Filter records on ${lbl}`}>{lbl}</button>{/each}{:else}{extra.countries}{/if}</span>{/if}
          {#if !isAudio && extra?.genres}<span class="spec-item">{#each extra.genres.split(',').map(s => s.trim()).filter(Boolean) as g, gIdx}{#if gIdx > 0}{ ', ' }{/if}<button type="button" class="person-link" style="color: inherit;" on:click={() => onFilterCatalog?.(`[${g.toLowerCase()}]`)}>{g}</button>{/each}</span>{/if}
          {#if isAudio && (movie.genres || movie.tmdb_keywords)}<span class="spec-item">{#each (movie.genres || movie.tmdb_keywords).split(',').map(s => s.trim()).filter(Boolean).slice(0, 3) as g, gIdx}{#if gIdx > 0}{ ', ' }{/if}<button type="button" class="person-link" style="color: inherit;" on:click={() => onFilterCatalog?.(`[${g.toLowerCase()}]`)}>{g}</button>{/each}</span>{/if}
        </div>
      {/if}

      <dl class="credits-table">
        {#if extra?.directorPeople?.length > 0 || movie.director || extra?.director}
          <dt>{isAudio ? 'Artist' : 'Director'}</dt>
          <dd>
            {#if extra?.directorPeople?.length > 0}
              {#each extra.directorPeople as dir, i}
                {@const age = personAge(dir.id)}
                {#if i > 0}, {/if}
                <button type="button" class="person-link" style="color: {genderColor(dir.gender, dir.id)};" on:click={() => onPersonClick?.(dir.name, dir.id, { title: movie.title, ttId: movie.imdb_id, tmdbId: movie.tmdb_id || movie.id, mediaType: movie.media_type || 'movie' })}>{dir.name}</button>{#if age !== null}{' '}<span style="color: #666;">({age})</span>{/if}
              {/each}
            {:else}
              {#each (movie.director || extra?.director || '').split(',').map(s => s.trim()).filter(Boolean) as dir, i}
                {#if i > 0}, {/if}
                <button type="button" class="person-link" on:click={() => onPersonClick?.(dir, null, { title: movie.title, ttId: movie.imdb_id, tmdbId: movie.tmdb_id || movie.id, mediaType: movie.media_type || 'movie' })}>{dir}</button>
              {/each}
            {/if}
          </dd>
        {/if}
        {#if extra?.writerPeople?.length > 0 || extra?.writers}
          <dt>Writing</dt>
          <dd>
            {#if extra?.writerPeople?.length > 0}
              {#each [...new Map(extra.writerPeople.map(w => [w.name, w])).values()] as writer, i}
                {@const age = personAge(writer.id)}
                {#if i > 0}, {/if}
                <button type="button" class="person-link" style="color: {genderColor(writer.gender, writer.id)};" on:click={() => onPersonClick?.(writer.name, writer.id, { title: movie.title, ttId: movie.imdb_id, tmdbId: movie.tmdb_id || movie.id, mediaType: movie.media_type || 'movie' })}>{writer.name}</button>{#if age !== null}{' '}<span style="color: #666;">({age})</span>{/if}
              {/each}
            {:else}
              {#each extra.writers.split(',').map(s => s.trim()).filter(Boolean) as writer, i}
                {#if i > 0}, {/if}
                <button type="button" class="person-link" on:click={() => onPersonClick?.(writer, null, { title: movie.title, ttId: movie.imdb_id, tmdbId: movie.tmdb_id || movie.id, mediaType: movie.media_type || 'movie' })}>{writer}</button>
              {/each}
            {/if}
          </dd>
        {/if}
        {#if extra?.dpPeople?.length > 0 || extra?.cinematographer}
          <dt>Cinematography</dt>
          <dd>
            {#if extra?.dpPeople?.length > 0}
              {#each extra.dpPeople as dp, i}
                {@const age = personAge(dp.id)}
                {#if i > 0}, {/if}
                <button type="button" class="person-link" style="color: {genderColor(dp.gender, dp.id)};" on:click={() => onPersonClick?.(dp.name, dp.id, { title: movie.title, ttId: movie.imdb_id, tmdbId: movie.tmdb_id || movie.id, mediaType: movie.media_type || 'movie' })}>{dp.name}</button>{#if age !== null}{' '}<span style="color: #666;">({age})</span>{/if}
              {/each}
            {:else}
              <button type="button" class="person-link" on:click={() => onPersonClick?.(extra.cinematographer, null, { title: movie.title, ttId: movie.imdb_id, tmdbId: movie.tmdb_id || movie.id, mediaType: movie.media_type || 'movie' })}>{extra.cinematographer}</button>
            {/if}
          </dd>
        {/if}
      </dl>

      {#if (movie.overview || extra?.overview) && !(isAudio && /^Album(?:\s*·\s*Original:\s*\d{4})?$/i.test((movie.overview || extra?.overview || '').trim()))}
        <p class="overview">{movie.overview || extra?.overview}</p>
      {/if}


      {#if extra?.fullCast?.length > 0}
        {@const castLeftCh = Math.min(25, Math.max(10, ...extra.fullCast.map(c => c.name.length + (personAge(c.id) !== null ? 5 : 0))))}
        <div class="sub-block">
          <h3>Cast ({extra.fullCast.length})</h3>
          <div class="cast-grid" style="--cast-left: {castLeftCh}ch;">
            {#each extra.fullCast as c}
              {@const age = personAge(c.id)}
              <div class="cast-row">
                <span class="cast-person"><button type="button" class="person-link" style="color: {genderColor(c.gender, c.id)};" on:click={() => onPersonClick?.(c.name, c.id, { title: movie.title, ttId: movie.imdb_id, tmdbId: movie.tmdb_id || movie.id, mediaType: movie.media_type || 'movie' })}>{c.name}</button>{#if age !== null}{' '}<span style="color: #666;">({age})</span>{/if}</span>
                <span class="char">{c.character ? `as ${c.character}` : ''}</span>
              </div>
            {/each}
          </div>
        </div>
      {/if}
      {#if extra?.fullCrew?.length > 0}
        {@const crewLeftCh = Math.min(25, Math.max(10, ...extra.fullCrew.map(cr => cr.name.length + (personAge(cr.id) !== null ? 5 : 0))))}
        <div class="sub-block">
          <h3>{isAudio ? 'Credits & Players' : 'Crew'} ({extra.fullCrew.length})</h3>
          <div class="cast-grid" style="--cast-left: {crewLeftCh}ch;">
            {#each extra.fullCrew as cr}
              {@const age = personAge(cr.id)}
              <div class="cast-row">
                <span class="cast-person"><button type="button" class="person-link" style="color: {genderColor(cr.gender, cr.id)};" on:click={() => onPersonClick?.(cr.name, cr.id, { title: movie.title, ttId: movie.imdb_id, tmdbId: movie.tmdb_id || movie.id, mediaType: movie.media_type || 'movie' })}>{cr.name}</button>{#if age !== null}{' '}<span style="color: #666;">({age})</span>{/if}</span>
                <span class="char">{cr.job || ''}</span>
              </div>
            {/each}
          </div>
        </div>
      {:else if movie.cast_list}
        <div class="sub-block">
          <h3>Cast</h3>
          <div>
            {#each movie.cast_list.split(',').map(s => s.trim()).filter(Boolean) as actor, i}
              {#if i > 0}, {/if}
              <button type="button" class="person-link" on:click={() => onPersonClick?.(actor, null, { title: movie.title, ttId: movie.imdb_id, tmdbId: movie.tmdb_id || movie.id, mediaType: movie.media_type || 'movie' })}>{actor}</button>
            {/each}
          </div>
        </div>
      {:else if loadingExtra && !isAudio}
        <p class="muted">Loading extended credits…</p>
      {/if}

      {#if episodesList.length > 0}
        <div class="sub-block">
          <h3>
            {isAudio ? 'Tracklist' : 'Episodes'}{#if !(isAudio && movie.status === 'wanted')} ({ownedEpCount} of {episodesList.length} on Drive){/if}
            {#if ownedEpCount < episodesList.length && !(isAudio && movie.status === 'wanted')}
              <span class="tag tag-wanted g-st-541143">Incomplete · Not Available</span>
            {/if}
          </h3>
          <div class="episode-list">
            {#each episodesList as ep, epIdx (`${ep.season_number || 1}-${ep.episode_number ?? ep.track_number ?? epIdx}-${epIdx}`)}
              {@const epWatch = ep.watch_status || ''}
              {@const epTags = (ep.tags || '').split(',').map(s => s.trim()).filter(Boolean)}
              {@const epClips = (ep.clips || '').split(',').map(s => s.trim()).filter(Boolean)}
              {@const hasFile = Boolean(ep.file_name)}
              <div class="episode-row" class:ep-missing={!hasFile}>
                <div class="episode-top">
                  <div>
                    {#if isAudio}<span class="mono">{episodesList.some(t => Number(t.season_number) > 1) ? `${Number(ep.season_number) || 1}-` : ''}{String(ep.episode_number).padStart(2, '0')}</span>{:else}<span class="mono">S{String(movie.season_number || 1).padStart(2, '0')}E{String(ep.episode_number).padStart(2, '0')}</span>{/if}
                    <strong>{ep.name}</strong>
                    {#if ep.air_date}<span class="muted">({ep.air_date})</span>{/if}{#if isAudio && ep.runtime}<span class="mono muted"> ({ep.runtime})</span>{/if}
                    {#if !hasFile}
                      <span class="tag tag-wanted g-st-e3ec32">Not Available</span>
                    {/if}
                  </div>

                  <div class="icon-actions g-st-9b2237">
                    {#if hasFile}
                      {@const epExt = ep.file_name.includes('.') ? ep.file_name.split('.').pop().toUpperCase() : ''}
                      {@const epQualBase = ep.quality?.trim() || movie.quality?.trim() || '???'}
                      {@const dupEpExt = epExt && epQualBase.toLowerCase().includes(epExt.toLowerCase())}
                      <span class="tag" title={ep.file_name}>{epExt && !dupEpExt ? `${epQualBase} ${epExt}` : epQualBase}</span>
                    {/if}
                    <button
                      type="button"
                      class="icon-btn"
                      on:click={() => openEpisodeEditor(ep)}
                      title="Edit episode tags & clips"
                      aria-label="Edit episode tags and clips"
                    >
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2H2v10l9.29 9.29c.94.94 2.48.94 3.42 0l6.58-6.58c.94-.94.94-2.48 0-3.42L12 2Z"/><path d="M7 7h.01"/></svg>
                    </button>
                    {#if ep.file_name}
                    <button
                    type="button"
                    class="icon-btn"
                    on:click={() => playInVlc(movie.folder_name, ep.file_name, isAudio ? 'audio' : true)}
                    title="Play {ep.file_name} in VLC"
                    aria-label="Play episode in VLC"
                    >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 3 20 12 6 21 6 3"/></svg>
                    </button>
                    {/if}
                    <span class="watch-triad">
                      <button
                        type="button"
                        class="icon-btn"
                        class:active-watch={epWatch === ''}
                        on:click={() => setEpisodeWatch(ep.episode_number, '')}
                        title="Unseen"
                        aria-label="Mark Episode Unseen"
                      >
                        <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="4.5" fill="#fffff8" stroke="#111" stroke-width="1.5" /></svg>
                      </button>
                      <button
                        type="button"
                        class="icon-btn"
                        class:active-watch={epWatch === 'liked'}
                        on:click={() => setEpisodeWatch(ep.episode_number, 'liked')}
                        title="Seen & Liked"
                        aria-label="Mark Episode Seen and Liked"
                      >
                        <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#2b7a3d" /></svg>
                      </button>
                      <button
                        type="button"
                        class="icon-btn"
                        class:active-watch={epWatch === 'unfinished'}
                        on:click={() => setEpisodeWatch(ep.episode_number, 'unfinished')}
                        title="Unfinished"
                        aria-label="Mark Episode Unfinished"
                      >
                        <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#8a8578" /></svg>
                      </button>
                      <button
                        type="button"
                        class="icon-btn"
                        class:active-watch={epWatch === 'disliked'}
                        on:click={() => setEpisodeWatch(ep.episode_number, 'disliked')}
                        title="Seen & Disliked"
                        aria-label="Mark Episode Seen and Disliked"
                      >
                        <svg width="10" height="10" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#9e2a2b" /></svg>
                      </button>
                    </span>
                  </div>
                </div>

                {#if ep.overview}
                  <p class="synopsis">{ep.overview}</p>
                {/if}
                {#if Array.isArray(ep.guest_stars) && ep.guest_stars.length > 0}
                  <div class="credits" style="font-size: 0.78rem; margin-top: 3px; color: #555;">
                    <span style="color: #777;">Guests:</span>
                    {#each ep.guest_stars as gs, gIdx}
                      {#if gIdx > 0}, {/if}
                      {@const gAge = personAge(gs.id, ep.air_date)}<button type="button" class="person-link" style="color: {genderColor(gs.gender, gs.id)};" on:click|stopPropagation={() => onPersonClick?.(gs.name, gs.id, { title: movie.title, ttId: movie.imdb_id, tmdbId: movie.tmdb_id || movie.id, mediaType: movie.media_type || 'movie' })}>{gs.name}</button>{#if gAge !== null}{' '}<span style="color: #666;">({gAge})</span>{/if}{#if gs.character}{' '}<span style="color: #666; font-size: inherit;">({gs.character})</span>{/if}
                    {/each}
                  </div>
                {/if}

                {#if epTags.length > 0 || epClips.length > 0}
                  <div class="tax-pills g-st-07c6a7">
                    {#each epTags as t}<span class="tax-pill">{t}</span>{/each}
                    {#each epClips as c}<span class="tax-pill tax-clip">clip: {c}</span>{/each}
                  </div>
                {/if}

                {#if editingEpNum === ep.episode_number}
                  <form class="ep-tax-form" on:submit|preventDefault={() => saveEpisodeMeta(ep.episode_number)}>
                    <input type="text" placeholder="Episode tags (comma-separated)" bind:value={epDraftTags} />
                    <input type="text" placeholder="Episode clips (comma-separated)" bind:value={epDraftClips} />
                    <button type="submit" class="btn-primary">Save</button>
                    <button type="button" class="btn-secondary" on:click={() => editingEpNum = null}>Cancel</button>
                  </form>
                {/if}
              </div>
            {/each}

          </div>
        </div>
      {/if}



      {#if movie.folder_name && onDrive && movie.status !== 'wanted'}
        <div class="sub-block">
          <h3>Drive Storage</h3>
           <div class="mono path">{rootDir}/{movie.folder_name}</div>
          {#if files.length > 0}
            <ul class="file-list">
              {#each files as f}<li class="mono">{f}</li>{/each}
            </ul>
          {/if}
        </div>
      {/if}

    </div>
  </div>
</section>
