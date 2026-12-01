<script>
  import '$lib/guppy.css';
  import { onMount } from 'svelte';
  import { save, open } from '@tauri-apps/plugin-dialog';
  import MovieCard from '$lib/MovieCard.svelte';
  import CollectionView from '$lib/CollectionView.svelte';
  import AuditorView from '$lib/AuditorView.svelte';
  import HelpView from '$lib/HelpView.svelte';
  import PersonView from '$lib/PersonView.svelte';
  import MovieDetailView from '$lib/MovieDetailView.svelte';
  import SearchResultsView from '$lib/SearchResultsView.svelte';
  import GuppyHeader from '$lib/GuppyHeader.svelte';
  import { discoverImportFolder } from '$lib/importDiscovery.js';
  import { scanLibrary } from '$lib/libraryScan.js';
  import { GUPPY_CONFIG, MEDIA_ROOT, TV_ROOT, THE_MOVIES_ROOT, RECORDS_ROOT, VIDEO_EXTS, AUDIO_EXTS, parseAudioFolderName, searchMusicBrainz, fetchEnrichedRecord, saveRecordToLibrary, saveWantedRecord, readDir, writeTextFile, initDb, inferMetadata, inferFolder, searchTmdb, findTmdbByImdbId, searchWikipediaMovie, fetchPersonFilmography, buildLocalPersonFilmography, fetchEnrichedMovie, saveToLibrary, saveWantedMovie, updateExistingCatalogEntry, updateMovieTagsAndClips, syncAllJellyfinSidecars, removeMovieFromLibrary, updateMovieWatchStatus, undoActivity, searchUniversal, searchTmdbTv, fetchTvSeasonDetails, saveTvSeasonToLibrary, saveWantedTvSeason, updateSeasonEpisodes, computeSeasonWatchStatus, parseLooseTvFilename, exportCatalogToJson, reconcileTvEpisodesOnDisk, backfillMissingTvMetadata, backfillMissingMovieMetadata, backfillMissingTmdbKeywords, backfillMissingDetails, backfillAllPersons, detectMissingQualities, probeItemQuality, probeVideoPath, mergeSourceWithResolution, auditAllQualityMismatches, applyProbedQuality, isRemoteClient, getConnectionStatus, mountSharedDrive,migrateNonAdultMovies , matchesCatalogQuery } from '$lib/guppyStore.js';

  let viewMode = 'collection';
  let catalogShuffleSeed = Math.random();
  let catalogVisibleLimit = 60;
  let catalogSortBy = 'shuffle';
  let catalogLayoutMode = 'cards';
  let savedCatalogScrollY = 0;
  let prevViewMode = 'collection';
  $: if (viewMode !== prevViewMode) {
    if (prevViewMode === 'split' && viewMode !== 'split') {
      importQueue = [];
      showAddForm = false;
      showBulkForm = false;
      inputs = { ...inputs, wishlist: { title: '', year: '', director: '', quality: '', poster_url: '', imdb_id: '', cast_list: '', overview: '' } };
    }
    prevViewMode = viewMode;
  }
  let previousView = 'split';
  let showAddForm = false;
  let diskFolders = [];
  let orphans = [];
  let databaseEntries = [];
  let importQueue = [];
  let inputs = { wishlist: { title: '', year: '', director: '', quality: '', poster_url: '', imdb_id: '', cast_list: '', overview: '' } };
  let searchResults = {};
  let loadingLookup = {};
  let activePersonData = null;
  let loadingPerson = false;
  let statusMsg = '';
  let statusTimer = null;
  let undoNotice = null;
  let undoTimer = null;
  let undoBusy = false;
  let stagedCompletionToken = 0;
  function showStagedImportSuccess(key, message) {
    const token = ++stagedCompletionToken;
    importQueue = importQueue.map(item =>
      item.key === key ? { ...item, successMessage: message, successToken: token } : item
    );
    setTimeout(() => {
      importQueue = importQueue.filter(item => item.key !== key || item.successToken !== token);
    }, 4000);
  }
  function flashStatus(msg) {
    statusMsg = msg;
    if (statusTimer) clearTimeout(statusTimer);
    statusTimer = setTimeout(() => {
      if (statusMsg === msg) statusMsg = '';
    }, 4000);
  }
  function offerUndo(activityId, message) {
    if (!activityId) return;
    undoNotice = { id: activityId, message };
    if (undoTimer) clearTimeout(undoTimer);
    undoTimer = setTimeout(() => {
      if (undoNotice?.id === activityId) undoNotice = null;
    }, 8000);
  }
  async function handleUndoActivity(activityId) {
    if (undoBusy) return;
    undoBusy = true;
    try {
      await undoActivity(activityId);
      void runAudit();
      undoNotice = { id: null, message: 'Action undone.' };
      if (undoTimer) clearTimeout(undoTimer);
      undoTimer = setTimeout(() => {
        if (undoNotice?.message === 'Action undone.') undoNotice = null;
      }, 4000);
    } catch (err) {
      if (undoNotice?.id === activityId) {
        undoNotice = { id: activityId, message: `Undo failed: ${String(err)}` };
      }
      throw err;
    } finally {
      undoBusy = false;
    }
  }
  let personQuery = '';
  let showBulkForm = false;
  let showHelp = false;
  let auditResetNonce = 0;
  let openMetafilesNonce = 0;
  let activeAuditHealthFilter = '';
  let showAdultOnly = false;
  let isRemote = true;
  let adultHoldRaf = null;
  let adultProgress = 0;
  let adultHoldTriggered = false;
  let universalResults = null;
  let loadingUniversal = false;
  let viewHistory = [];
  let activeMovie = null;

  async function runUniversalSearch(query) {
    const q = (query || '').trim();
    if (!q) return;
    viewHistory = [];
    viewMode = 'search';
    loadingUniversal = true;
    try {
      universalResults = await searchUniversal(q);
    } catch (err) {
      statusMsg = `Search failed: ${err}`;
    } finally {
      loadingUniversal = false;
    }
  }

  function startAdultHold() {
    adultHoldTriggered = false;
    if (isRemote || viewMode !== 'collection') {
      if (isRemote) showAdultOnly = false;
      adultProgress = 0;
      return;
    }
    if (showAdultOnly) {
      showAdultOnly = false;
      adultProgress = 0;
      adultHoldTriggered = true;
      return;
    }
    if (adultHoldRaf) cancelAnimationFrame(adultHoldRaf);
    const startTime = performance.now();

    const tick = (now) => {
      const elapsed = now - startTime;
      adultProgress = Math.min(1, elapsed / 4000);
      if (adultProgress >= 1) {
        showAdultOnly = true;
        adultHoldTriggered = true;
        adultProgress = 0;
        adultHoldRaf = null;
      } else {
        adultHoldRaf = requestAnimationFrame(tick);
      }
    };
    adultHoldRaf = requestAnimationFrame(tick);
  }

  function handleCatalogAuditToggle() {
    if (adultHoldTriggered) {
      adultHoldTriggered = false;
      return;
    }
    if (viewMode === 'collection') {
      if (!isRemote) {
        viewHistory = []; activeMovie = null; activePersonData = null; showHelp = false; viewMode = 'split';
      }
    } else {
      viewHistory = []; activeMovie = null; activePersonData = null; showHelp = false;
      watchFilter = 'unseen'; catalogTypeFilter = 'all'; catalogCollectionFilter = 'collected'; catalogSearchFilter = '';
      viewMode = 'collection';
    }
  }

  function cancelAdultHold() {
    if (adultHoldRaf) {
      cancelAnimationFrame(adultHoldRaf);
      adultHoldRaf = null;
    }
    adultProgress = 0;
  }

  let auditRunning = false;
  let auditQueued = false;

  async function runAudit() {
    if (auditRunning) {
      auditQueued = true;
      return;
    }
    auditRunning = true;
    try {
      do {
        auditQueued = false;
        try {
      const snapshot = await scanLibrary({
        initDb,
        readDir,
        roots: { movies: THE_MOVIES_ROOT, media: MEDIA_ROOT, tv: TV_ROOT, records: RECORDS_ROOT },
        isRemote,
        reconcileTvEpisodesOnDisk
      });
      databaseEntries = snapshot.databaseEntries;
      diskFolders = snapshot.diskFolders;
      orphans = snapshot.orphans;
      if (activeMovie?.folder_name) {
        const refreshed = databaseEntries.find(e => e.folder_name === activeMovie.folder_name);
        if (refreshed) activeMovie = refreshed;
      }

      const nextInputs = { ...inputs };
      if (!isRemote) for (const folder of orphans) {
        const key = `root:${folder}`;
        const orphanRoot = snapshot.orphanRoots[folder];
        if (!Reflect.get(nextInputs, key)) Reflect.set(nextInputs, key, await inferFolder(`${orphanRoot}/${folder}`, folder));
      }
      inputs = nextInputs;
      statusMsg = '';
        } catch (err) { statusMsg = `Scan error: ${err}`; }
      } while (auditQueued);
    } finally {
      auditRunning = false;
    }
  }

  async function pickImportFolder() {
    try {
      const selected = await open({ directory: true, multiple: false, defaultPath: GUPPY_CONFIG.hostJellyRoot });
      if (!selected) return;
      const result = await discoverImportFolder(selected, inputs, {
        readDir,
        videoExts: VIDEO_EXTS,
        audioExts: AUDIO_EXTS,
        parseAudioFolderName,
        inferMetadata,
        inferFolder,
        parseLooseTvFilename,
        probePath: probeVideoPath,
        mergeSourceWithResolution
      });
      const { items } = result;
      inputs = result.inputs;
      showBulkForm = false;
      auditResetNonce += 1;
      importQueue = items;
      viewMode = 'split';

      for (let i = 0; i < items.length; i += 3) {
        await Promise.all(items.slice(i, i + 3).map(item =>
          handleLookup(item.key, '', '', '', '', 8, true)
        ));
      }
    } catch (err) { statusMsg = `Import error: ${err}`; }
  }

  async function handleLookup(key, t = '', y = '', d = '', mediaOverride = '', limit = 8, lightweight = false) {
    const cur = Reflect.get(inputs, key);
    const dbItem = key.startsWith('db:')
      ? databaseEntries.find(item => `db:${item.folder_name}` === key)
      : null;
    const mediaType = mediaOverride || cur?.media_type || dbItem?.media_type || 'movie';
    const isTv = mediaType === 'tv';
    const isAudio = mediaType === 'audio';

    const title = t || cur?.title || dbItem?.title;
    const year = y || cur?.year || dbItem?.year;
    const director = d || cur?.director || dbItem?.director;
    if (!title && !year && !director) { statusMsg = "Enter a Title, Year, or Director first."; return; }
    loadingLookup = { ...loadingLookup, [key]: true };
    statusMsg = '';
    const pendingResults = { ...searchResults };
    Reflect.deleteProperty(pendingResults, key);
    searchResults = pendingResults;
    try {
      const ttMatch = String(title || '').match(/\b(tt\d{6,9})\b/i);
      if (ttMatch) {
        const cleanTt = ttMatch.at(1).toLowerCase();
        const found = await findTmdbByImdbId(cleanTt);
        if (found.length > 0) {
          searchResults = { ...searchResults, [key]: found };
        } else if (dbItem) {
          const updated = await handleUpdate(dbItem.folder_name, {
            ...dbItem,
            imdb_id: cleanTt,
            imdb_id_source: 'imdb-id-lookup'
          });
          if (updated) flashStatus(`Attached IMDb ID ${cleanTt}`);
        } else if (cur) {
          inputs = { ...inputs, [key]: { ...cur, imdb_id: cleanTt, imdb_id_source: 'imdb-id-lookup' } };
          flashStatus(`Attached IMDb ID ${cleanTt}`);
        } else {
          statusMsg = `IMDb ID ${cleanTt} did not match a TMDb title.`;
        }
        return;
      }
      const res = isAudio
        ? await searchMusicBrainz(title, year, director, limit)
        : isTv
          ? await searchTmdbTv(title, year, { includeSeasonDetails: !lightweight })
          : await searchTmdb(title, year, director, limit, { includeEnrichment: !lightweight });
      searchResults = { ...searchResults, [key]: res };
      if (res.length === 0) statusMsg = `No ${isAudio ? 'record' : isTv ? 'TV' : 'movie'} matches found. Check the title/artist/year and try again.`;
    } catch (err) { statusMsg = `Lookup failed: ${err}`; }
    finally { loadingLookup = { ...loadingLookup, [key]: false }; }
  }

  async function handleWikiLookup(key, t = '', y = '', d = '') {
    const cur = Reflect.get(inputs, key);
    const title = t || cur?.title;
    const year = y || cur?.year;
    const director = d || cur?.director;
    if (!title) { statusMsg = "Enter a Title first for Wikipedia lookup."; return; }
    loadingLookup = { ...loadingLookup, [key]: true };
    statusMsg = '';
    const pendingResults = { ...searchResults };
    Reflect.deleteProperty(pendingResults, key);
    searchResults = pendingResults;
    try {
      const res = await searchWikipediaMovie(title, year, director);
      searchResults = { ...searchResults, [key]: res };
      if (res.length === 0) statusMsg = 'No Wikipedia matches found.';
    } catch (err) { statusMsg = `Wikipedia lookup failed: ${err}`; }
    finally { loadingLookup = { ...loadingLookup, [key]: false }; }
  }

  async function handleSelect(key, movie) {
    const cur = Reflect.get(inputs, key) || {};

    if (movie.media_type === 'audio') {
      loadingLookup = { ...loadingLookup, [key]: true };
      try {
        const enriched = await fetchEnrichedRecord(movie);
        inputs = {
          ...inputs,
          [key]: {
            ...cur,
            ...enriched,
            media_type: 'audio',
            year: enriched.year || cur.year || '',
            quality: cur.quality || ''
          }
        };
        const next = { ...searchResults };
        Reflect.deleteProperty(next, key);
        searchResults = next;
      } catch (err) {
        saveErrors = { ...saveErrors, [key]: `Record lookup failed: ${err}` };
      } finally {
        loadingLookup = { ...loadingLookup, [key]: false };
      }
      return;
    }

    if (movie.media_type === 'tv') {
      const seasonNum = Number(movie.season_number) || Number(cur.season_number) || 1;
      loadingLookup = { ...loadingLookup, [key]: true };
      try {
        const seasonData = await fetchTvSeasonDetails(movie.id, seasonNum);
        inputs = {
          ...inputs,
          [key]: {
            ...cur,
            ...movie,
            media_type: 'tv',
            tmdb_id: movie.id,
            season_number: seasonNum,
            title: movie.title,
            year: seasonData.air_date
              ? Number(seasonData.air_date.slice(0, 4))
              : (movie.release_date ? Number(movie.release_date.slice(0, 4)) : cur.year || ''),
            quality: cur.quality || '',
            poster_url: seasonData.poster_url || movie.poster_url || '',
            overview: seasonData.overview || movie.overview || '',
            cast_list: seasonData.cast_list || '',
            imdb_id: seasonData.imdb_id || '',
            air_date: seasonData.air_date || '',
            episodes: seasonData.episodes || []
          }
        };
        const next = { ...searchResults };
        Reflect.deleteProperty(next, key);
        searchResults = next;
      } catch (err) {
        saveErrors = { ...saveErrors, [key]: `Season lookup failed: ${err}` };
      } finally {
        loadingLookup = { ...loadingLookup, [key]: false };
      }
      return;
    }

    let selectedMovie = movie;
    if (movie.metadata_pending) {
      loadingLookup = { ...loadingLookup, [key]: true };
      try {
        selectedMovie = { ...movie, ...await fetchEnrichedMovie(movie), metadata_pending: false };
        const nextErrors = { ...saveErrors };
        delete nextErrors[key];
        saveErrors = nextErrors;
      } catch (err) {
        selectedMovie = { ...movie, metadata_pending: false };
        saveErrors = { ...saveErrors, [key]: `Metadata enrichment failed: ${String(err?.message || err)}` };
      } finally {
        loadingLookup = { ...loadingLookup, [key]: false };
      }
    }

    inputs = {
      ...inputs,
      [key]: {
        ...selectedMovie,
        year: selectedMovie.year || cur.year || '',
        quality: cur.quality || ''
      }
    };
    const next = { ...searchResults };
    Reflect.deleteProperty(next, key);
    searchResults = next;
  }

  let saveErrors = {};

  async function handleSave(item) {
    const entry = Reflect.get(inputs, item.key);
    if (!entry?.title || !entry?.year) {
      saveErrors = { ...saveErrors, [item.key]: 'Enter both Title and Year.' };
      return;
    }
    if (Reflect.get(searchResults, item.key)?.length > 0 && !entry.poster_url && !entry.imdb_id && !entry.mbid) {
      saveErrors = { ...saveErrors, [item.key]: "Select a match below first." };
      return;
    }
    saveErrors = { ...saveErrors, [item.key]: '' };
    try {
      if (entry.media_type === 'audio') {
        await saveRecordToLibrary(item, entry);
      } else if (entry.media_type === 'tv') {
        await saveTvSeasonToLibrary(item, entry);
      } else {
        await saveToLibrary(item, entry);
      }
      const nextErrors = { ...saveErrors };
      delete nextErrors[item.key];
      saveErrors = nextErrors;
      const watchLabels = { liked: 'Seen & Liked', unfinished: 'Unfinished', disliked: 'Seen & Disliked' };
      const wLabel = watchLabels[entry.watch_status] || 'Unseen';
      const doneMsg = `Imported "${entry.title || item.name}" (${wLabel})`;
      showStagedImportSuccess(item.key, doneMsg);
      await runAudit();
    } catch (err) {
      saveErrors = { ...saveErrors, [item.key]: String(err?.message || err) };
    }
  }

  function clearAddForm() {
    inputs = {
      ...inputs,
      wishlist: { title: '', year: '', director: '', quality: '', poster_url: '', imdb_id: '', cast_list: '', overview: '' }
    };
    const nextResults = { ...searchResults };
    Reflect.deleteProperty(nextResults, 'wishlist');
    searchResults = nextResults;
    statusMsg = '';
  }

  async function handleUpdate(oldFolder, movie, showStatus = true) {
    try {
      const existing = databaseEntries.find(e => e.folder_name === oldFolder);
      const isTv = movie.media_type === 'tv' || existing?.media_type === 'tv';
      const updatedEntry = await updateExistingCatalogEntry(
        oldFolder,
        existing,
        movie,
        diskFolders.includes(oldFolder)
      );
      const next = { ...searchResults };
      Reflect.deleteProperty(next, `db:${oldFolder}`);
      Reflect.deleteProperty(next, oldFolder);
      searchResults = next;
      await runAudit();
      if (!isTv && showStatus && ['failed', 'incomplete'].includes(updatedEntry?.imdb_lookup_status)) {
        const lookupOutcome = updatedEntry.imdb_lookup_status === 'incomplete' ? 'was incomplete' : 'failed';
        statusMsg = `Metadata updated, but IMDb lookup ${lookupOutcome}: ${updatedEntry.imdb_lookup_error || 'lookup service unavailable.'}`;
      } else if (!isTv && showStatus && !updatedEntry?.imdb_id) {
        statusMsg = `Metadata updated, but no IMDb ID match was found for "${updatedEntry?.title || movie.title}".`;
      }
      return updatedEntry;
    } catch (err) {
      statusMsg = `Update failed: ${err}`;
      return false;
    }
  }

  async function handleDelete(folderName, targetId = null) {
    try {
      const isOnDisk = diskFolders.includes(folderName);
      const targetItem = (targetId != null ? databaseEntries.find(e => e.id === targetId) : null) || databaseEntries.find(e => e.folder_name === folderName);
      const activityId = await removeMovieFromLibrary(folderName, isOnDisk, targetId);
      await runAudit();
      offerUndo(activityId, `Removed "${targetItem?.title || folderName}".`);
    } catch (err) {
      statusMsg = `Remove failed: ${err}`;
    }
  }

  function navigateTo(nextMode) {
    if (viewMode && viewMode !== nextMode) {
      viewHistory = [...viewHistory, viewMode];
    }
    viewMode = nextMode;
  }

  let personReqId = 0;

  async function openPersonPage(name, personId = null, titleHint = '', forceRefresh = false) {
    const cleanName = (name || '').trim();
    if (!cleanName && !personId) return;

    const reqId = ++personReqId;
    const isSwitchingMatchPill = viewMode === 'person' && Boolean(personId) && Boolean(activePersonData?.queryName);
    const searchTerm = isSwitchingMatchPill ? activePersonData.queryName : cleanName;

    if (viewMode !== 'person') {
      viewHistory = [...viewHistory, viewMode];
    }
    activePersonData = { name: cleanName, queryName: searchTerm, directed: [], acted: [], tvShows: [], matches: [], isLocalSeed: true };
    loadingPerson = true;
    statusMsg = '';
    viewMode = 'person';

    try {
      const localSeed = await buildLocalPersonFilmography(searchTerm, personId, databaseEntries).catch(() => null);
      if (reqId !== personReqId) return;
      if (localSeed) {
        activePersonData = { ...localSeed, queryName: searchTerm };
        if (localSeed.hasCachedCredits && !forceRefresh) {
          loadingPerson = false;
          return;
        }
      }
      const data = await fetchPersonFilmography(searchTerm, personId, titleHint);
      if (reqId !== personReqId) return;
      const mergeList = (remoteList = [], localList = []) => {
        const seen = new Set(remoteList.map(x => Number(x.id) || String(x.title || '').toLowerCase()));
        const extraLocal = localList.filter(x => !seen.has(Number(x.id)) && !seen.has(String(x.title || '').toLowerCase()));
        return [...extraLocal, ...remoteList];
      };
      activePersonData = {
        ...localSeed,
        ...data,
        directed: mergeList(data.directed, localSeed?.directed),
        acted: mergeList(data.acted, localSeed?.acted),
        tvShows: mergeList(data.tvShows, localSeed?.tvShows),
        gender: data.gender || localSeed?.gender || 0,
        birthday: data.birthday || localSeed?.birthday || '',
        deathday: data.deathday || localSeed?.deathday || '',
        place_of_birth: data.place_of_birth || localSeed?.place_of_birth || '',
        queryName: searchTerm,
        isLocalSeed: false
      };
    } catch (err) {
      if (reqId !== personReqId) return;
      statusMsg = `Person lookup failed: ${err}`;
    } finally {
      if (reqId === personReqId) loadingPerson = false;
    }
  }

  function goBack() {
    personReqId++;
    loadingPerson = false;
    while (viewHistory.length > 0) {
      const prev = viewHistory.at(-1);
      viewHistory = viewHistory.slice(0, -1);
      if (prev && prev !== viewMode) {
        viewMode = prev;
        if (prev === 'collection' && typeof window !== 'undefined') {
          const targetY = savedCatalogScrollY;
          requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo(0, targetY)));
        }
        return;
      }
    }
    viewMode = 'collection';
  }


  function openMoviePage(movie) {
    if (!movie) return;
    if (viewMode === 'collection' && typeof window !== 'undefined') {
      savedCatalogScrollY = window.scrollY || 0;
    }
    if (viewMode !== 'movie') {
      viewHistory = [...viewHistory, viewMode];
    }

    const dbMatch = movie.folder_name
      ? databaseEntries.find(e => e.folder_name === movie.folder_name)
      : databaseEntries.find(
          e => (e.media_type || 'movie') === (movie.media_type || 'movie') &&
            e.title?.toLowerCase() === movie.title?.toLowerCase() &&
            (!movie.year || String(e.year) === String(movie.year)) &&
            (!movie.season_number || Number(e.season_number) === Number(movie.season_number))
        );

    if (dbMatch) {
      activeMovie = dbMatch;
    } else {
      activeMovie = {
        ...movie,
        folder_name: '',
        status: 'unlogged',
        tmdb_id: movie.tmdb_id || movie.id || 0,
        media_type: movie.media_type || 'movie',
        season_number: movie.season_number || (movie.media_type === 'tv' ? 1 : null),
        watch_status: ''
      };
    }
    viewMode = 'movie';
  }



  async function handleSaveTags(folderName, tags, clips) {
    const activityId = await updateMovieTagsAndClips(folderName, tags, clips);
    const hasAdult = String(tags || '').toLowerCase().split(',').map(s => s.trim()).includes('adult');
    if (isRemote && hasAdult) {
      databaseEntries = databaseEntries.filter(e => e.folder_name !== folderName);
      if (activeMovie?.folder_name === folderName) activeMovie = null;
    } else {
      databaseEntries = databaseEntries.map(e =>
        e.folder_name === folderName ? { ...e, tags, clips } : e
      );
    }
    await runAudit();
    return activityId;
  }

  let syncStatus = '';

  async function handleSyncSidecars() {
    syncStatus = 'Writing NFOs…';
    statusMsg = '';
    try {
      const res = await syncAllJellyfinSidecars(diskFolders, (done, total) => {
        syncStatus = `Writing NFOs (${done}/${total})…`;
      });
      statusMsg = `Wrote movie.nfo & poster.jpg for ${res.written} of ${res.total} folders.${res.firstError ? ` Note: ${res.firstError}` : ''}`;
    } catch (err) {
      statusMsg = `NFO sync failed: ${err}`;
    } finally {
      syncStatus = '';
    }
  }

  async function handleExportJson() {
    try {
      const dateStamp = new Date().toISOString().slice(0, 10);
      const filePath = await save({
        defaultPath: `${String(GUPPY_CONFIG.hostJellyRoot || '').replace(/\/+$/, '').replace(/\/[^/]+$/, '') || GUPPY_CONFIG.hostJellyRoot}/guppy-catalog-${dateStamp}.json`,
        filters: [{ name: 'JSON', extensions: ['json'] }]
      });
      if (!filePath) return;

      statusMsg = 'Exporting catalog JSON…';
      const payload = await exportCatalogToJson();
      await writeTextFile(filePath, JSON.stringify(payload, null, 2));
      statusMsg = `Exported ${payload.total_entries} titles to ${filePath}`;
      setTimeout(() => { if (statusMsg.startsWith('Exported ')) statusMsg = ''; }, 4000);
    } catch (err) {
      statusMsg = `Export failed: ${err}`;
    }
  }

  let watchFilter = 'unseen'; // 'all' | 'unseen' | 'liked' | 'disliked' | 'unfinished'
  let catalogTypeFilter = 'all';
  let catalogCollectionFilter = 'collected';
  let catalogSearchFilter = '';
  let tempIncludeAdult = false;
  $: if (!catalogSearchFilter) tempIncludeAdult = false;
  function applyCatalogFilter(q, appendTag = false, collectionMode = null, includeAdult = false) {
    tempIncludeAdult = Boolean(includeAdult);
    const nextRaw = String(q || '').trim();
    if (appendTag && /^\[[^\]]+\]$/.test(nextRaw)) {
      const addTag = nextRaw.slice(1, -1).trim();
      const existingTags = [];
      const stripped = String(catalogSearchFilter || '').replace(/\[([^\]]+)\]/g, (_, inner) => {
        inner.split(',').map(s => s.trim()).filter(Boolean).forEach(t => existingTags.push(t));
        return ' ';
      }).replace(/\s+/g, ' ').trim();
      const merged = [...new Set([...existingTags.map(t => t.toLowerCase()), addTag.toLowerCase()])];
      const tagToken = merged.length > 0 ? `[${merged.join(', ')}]` : '';
      catalogSearchFilter = [stripped, tagToken].filter(Boolean).join(' ');
    } else {
      catalogSearchFilter = nextRaw;
    }
    watchFilter = 'all';
    catalogTypeFilter = 'all';
    catalogCollectionFilter = collectionMode || ((nextRaw.startsWith('[') || /^year:/i.test(nextRaw) || /^\(\d{4}\)$/.test(nextRaw)) ? 'all' : 'collected');
    activeMovie = null;
    activePersonData = null;
    viewMode = 'collection';
  }
  let confirmRewrite = false;
  let confirmRescan = false;

  $: ownedCount = visibleEntries.filter(i => i.status !== 'wanted' && diskFolders.includes(i.folder_name)).length;

  $: catalogCountPool = (adultFilteredEntries.length > 0 ? adultFilteredEntries : visibleEntries).filter(item => {
    if (catalogTypeFilter === 'movie' && (item.media_type || 'movie') !== 'movie') return false;
    if (catalogTypeFilter === 'tv' && item.media_type !== 'tv') return false;
    if (catalogTypeFilter === 'audio' && item.media_type !== 'audio') return false;
    if (catalogCollectionFilter === 'collected' && item.status === 'wanted') return false;
    if (catalogCollectionFilter === 'wanted' && item.status !== 'wanted') return false;
    return matchesCatalogQuery(item, catalogSearchFilter);
  });

  $: listedCount = catalogCountPool.length;
  $: unwatchedCount = catalogCountPool.filter(i => !i.watch_status || i.watch_status === '').length;
  $: unfinishedCount = catalogCountPool.filter(i => i.watch_status === 'unfinished').length;
  $: likedCount = catalogCountPool.filter(i => i.watch_status === 'liked').length;
  $: hatedCount = catalogCountPool.filter(i => i.watch_status === 'disliked').length;

  function cycleWatchFilter() {
    const order = ['all', 'unseen', 'unfinished', 'liked', 'disliked'];
    watchFilter = order[(order.indexOf(watchFilter) + 1) % order.length];
  }


  async function handleWatchStatusChange(folderName, nextStatus) {
    const previousStatus = databaseEntries.find(e => e.folder_name === folderName)?.watch_status || '';
    databaseEntries = databaseEntries.map(e =>
      e.folder_name === folderName ? { ...e, watch_status: nextStatus } : e
    );
    if (activeMovie?.folder_name === folderName) {
      activeMovie = { ...activeMovie, watch_status: nextStatus };
    }
    try {
      const activityId = await updateMovieWatchStatus(folderName, nextStatus);
      const title = databaseEntries.find(e => e.folder_name === folderName)?.title || folderName;
      offerUndo(activityId, `Updated watch status for "${title}".`);
    } catch (err) {
      databaseEntries = databaseEntries.map(e =>
        e.folder_name === folderName ? { ...e, watch_status: previousStatus } : e
      );
      if (activeMovie?.folder_name === folderName) {
        activeMovie = { ...activeMovie, watch_status: previousStatus };
      }
      statusMsg = `Watch status save failed: ${err}`;
      return false;
    }
  }

  $: filterRequestsAdult = /\[\s*[^\]]*\badult\b[^\]]*\]/i.test(catalogSearchFilter || '');
  $: effectiveAdultMode = !isRemote && (showAdultOnly || filterRequestsAdult || tempIncludeAdult);
  $: adultFilteredEntries = databaseEntries.filter(item => {
    const hasAdultTag = (item.tags || '').toLowerCase().split(',').map(t => t.trim()).includes('adult');
    return effectiveAdultMode ? hasAdultTag : !hasAdultTag;
  });

  $: visibleEntries = adultFilteredEntries.filter(item => {
    const ws = item.watch_status || '';
    if (watchFilter === 'unseen' && ws !== '') return false;
    if (watchFilter === 'liked' && ws !== 'liked') return false;
    if (watchFilter === 'disliked' && ws !== 'disliked') return false;
    if (watchFilter === 'unfinished' && ws !== 'unfinished') return false;
    return true;
  });

  let connStatus = { mode: 'checking', serverUrl: '', serverOk: false, driveMounted: false };
  let mountingDrive = false;

  async function refreshConnectionStatus() {
    connStatus = await getConnectionStatus();
    isRemote = connStatus.mode === 'remote';
    if (isRemote) showAdultOnly = false;
  }

  let refreshingConnection = false;
  async function handleRefreshConnection() {
    if (refreshingConnection) return;
    refreshingConnection = true;
    try {
      await refreshConnectionStatus();
      await runAudit();
    } catch (err) {
      statusMsg = `Refresh failed: ${err}`;
    } finally {
      refreshingConnection = false;
    }
  }

  async function handleRetryMissingMetadata() {
    const db = await initDb();
    const missingBeforeRows = await db.select(
      `SELECT imdb_id, tags FROM wishlist_videos WHERE imdb_id IS NULL OR TRIM(imdb_id) = ''`
    );
    const missingBefore = missingBeforeRows.length;
    const errors = [];
    let updated = false;
    try {
      updated = await backfillMissingTvMetadata() || updated;
    } catch (err) {
      errors.push(String(err?.message || err));
    }
    try {
      updated = await backfillMissingMovieMetadata() || updated;
    } catch (err) {
      errors.push(String(err?.message || err));
    }
    await runAudit();
    const missingAfterRows = await db.select(
      `SELECT imdb_id, tags FROM wishlist_videos WHERE imdb_id IS NULL OR TRIM(imdb_id) = ''`
    );
    const remaining = missingAfterRows.length;
    if (errors.length > 0) {
      throw new Error(`${errors.join(' ')} ${remaining} catalog entries still lack IMDb IDs.`);
    }
    return {
      updated,
      resolved: Math.max(0, missingBefore - remaining),
      remaining
    };
  }

  async function handleMountDrive() {
    mountingDrive = true;
    try {
      await mountSharedDrive();
    } catch (err) {
      statusMsg = `Mount failed: ${err}`;
    } finally {
      mountingDrive = false;
      await refreshConnectionStatus();
    }
  }

  onMount(async () => {
    await refreshConnectionStatus();
    if (!connStatus.serverOk) {
      setTimeout(() => { refreshConnectionStatus(); }, 1500);
    }
    await runAudit();
    if (!isRemote) {
      let updatedTv = false;
      let updatedMovies = false;
      let movedMovies = 0;
      const metadataErrors = [];
      try {
        updatedTv = await backfillMissingTvMetadata();
      } catch (err) {
        metadataErrors.push(String(err?.message || err));
      }
      try {
        updatedMovies = await backfillMissingMovieMetadata();
      } catch (err) {
        metadataErrors.push(String(err?.message || err));
      }
      try {
        movedMovies = await migrateNonAdultMovies();
      } catch (err) {
        metadataErrors.push(String(err?.message || err));
      }
      if (updatedTv || updatedMovies || movedMovies > 0) {
        await runAudit();
      }
      if (metadataErrors.length > 0) statusMsg = `Metadata refresh warning: ${metadataErrors.join(' ')}`;
    }
    const evSource = new EventSource(`${GUPPY_CONFIG.serverUrl}/api/events`);
    evSource.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data || '{}');
        if (msg.type === 'db_changed' && !showAddForm && !showBulkForm) {
          runAudit();
        }
      } catch (_) {}
    };
    return () => {
      evSource.close();
    };
  });

</script>

<main class="container">
  <GuppyHeader
    {viewMode}
    {isRemote}
    {connStatus}
    {mountingDrive}
    {showAdultOnly}
    {adultProgress}
    {watchFilter}
    {listedCount}
    {unwatchedCount}
    {unfinishedCount}
    {likedCount}
    {hatedCount}
    {showBulkForm}
    {showHelp}
    {importQueue}
    {activeAuditHealthFilter}
    {refreshingConnection}
    bind:personQuery
    onMountDrive={handleMountDrive}
    onRefresh={handleRefreshConnection}
    onSwitchAudit={() => { viewHistory = []; activeMovie = null; activePersonData = null; showHelp = false; viewMode = 'split'; }}
    onReturnCatalog={() => { viewHistory = []; activeMovie = null; activePersonData = null; showHelp = false; tempIncludeAdult = false; watchFilter = 'unseen'; catalogTypeFilter = 'all'; catalogCollectionFilter = 'collected'; catalogSearchFilter = ''; viewMode = 'collection'; }}
    onAdultMousedown={startAdultHold}
    onAdultMouseup={cancelAdultHold}
    onAdultMouseleave={cancelAdultHold}
    onCatalogAuditToggle={handleCatalogAuditToggle}
    onWatchFilter={(filter) => { tempIncludeAdult = false; watchFilter = filter; activeMovie = null; viewMode = 'collection'; }}
    onStatistics={() => { showBulkForm = false; showHelp = false; importQueue = []; activeAuditHealthFilter = activeAuditHealthFilter === 'stats' ? '' : 'stats'; }}
    onFileLibrary={() => { showBulkForm = false; showHelp = false; importQueue = []; activeAuditHealthFilter = ''; auditResetNonce += 1; }}
    onPickImport={pickImportFolder}
    onToggleBulk={() => { const next = !showBulkForm; showBulkForm = next; if (next) { showHelp = false; importQueue = []; activeAuditHealthFilter = ''; auditResetNonce += 1; } }}
    onToggleHelp={() => {
      if (viewMode !== 'split') {
        viewHistory = []; activeMovie = null; activePersonData = null;
        showBulkForm = false; importQueue = []; activeAuditHealthFilter = '';
        viewMode = 'split'; showHelp = true;
      } else {
        const next = !showHelp;
        showHelp = next;
        if (next) { showBulkForm = false; importQueue = []; activeAuditHealthFilter = ''; }
      }
    }}
    onUniversalSearch={runUniversalSearch}
  />


  {#if undoNotice}
    <div class="success-banner undo-status-banner" role="status">
      <span>{undoNotice.message}</span>
      {#if undoNotice.id}
        <button type="button" class="btn btn-sm" disabled={undoBusy} on:click={() => handleUndoActivity(undoNotice.id)}>
          {undoBusy ? 'Undoing…' : 'Undo'}
        </button>
      {/if}
    </div>
  {/if}
  {#if statusMsg}<div class="error-banner" role="alert">{statusMsg}</div>{/if}

  {#if showAddForm}
    <section class="add-section">
      <div class="section-bar">
        <h2>Add Title to Database</h2>
        <div class="bar-links">
          <button class="btn-text" on:click={clearAddForm}>Clear</button>
          <span class="sep">·</span>
          <button class="btn-text" on:click={() => showAddForm = false}>Close</button>
        </div>
      </div>
      <MovieCard
        item={{ key: 'wishlist', name: 'New Catalog Entry', isDirectory: false }}
        bind:data={inputs.wishlist}
        buttonLabel="Save Title"
        loading={loadingLookup.wishlist}
        results={searchResults.wishlist}
        onLookup={() => handleLookup('wishlist')}
        onWikiLookup={() => handleWikiLookup('wishlist')}
        onSelect={(m) => handleSelect('wishlist', m)}
        onSave={handleAddTitle}
        onPersonClick={openPersonPage}
      />
    </section>
  {/if}

  {#if viewMode === 'search'}
    <SearchResultsView
      results={universalResults}
      loading={loadingUniversal}
      databaseEntries={visibleEntries}
      allDatabaseEntries={databaseEntries}
      {diskFolders}
      {searchResults}
      onSelectPerson={(name, id, force = false) => openPersonPage(name, id, '', force)}
      onPersonClick={openPersonPage}
      onOpenMovie={openMoviePage}
      onWatchStatus={handleWatchStatusChange}
      onLookup={handleLookup}
      onWikiLookup={handleWikiLookup}
      onSelect={handleUpdate}
      onDelete={handleDelete}
      onSaveTags={handleSaveTags}
      onAddWanted={async (film) => {
        const activityId = await saveWantedMovie(film);
        await runAudit();
        offerUndo(activityId, `Added "${film.title}" to Wanted.`);
      }}
      onRemoveWanted={async (film) => {
        const match = film.media_type === 'tv'
          ? databaseEntries.find(
              d => d.status === 'wanted' && d.media_type === 'tv' &&
                Number(d.season_number) === Number(film.season_number || 1) &&
                (Number(d.tmdb_id) === Number(film.id) || d.title?.toLowerCase() === film.title?.toLowerCase())
            )
          : databaseEntries.find(
              d => d.status === 'wanted' && (d.media_type || 'movie') === 'movie' &&
                d.title?.toLowerCase() === film.title?.toLowerCase() && (!film.year || String(d.year) === String(film.year))
            );
        if (match) await handleDelete(match.folder_name);
      }}
      onAddWantedTv={async (show, seasonNum) => {
        const activityId = await saveWantedTvSeason(show, seasonNum);
        await runAudit();
        offerUndo(activityId, `Added "${show.title}" season ${seasonNum} to Wanted.`);
      }}
    />

  {:else if viewMode === 'movie' && activeMovie}
    <MovieDetailView
      onProbeQuality={async (item) => {
        const res = await probeItemQuality(item);
        if (res?.quality) {
          activeMovie = { ...activeMovie, quality: res.quality, folder_name: res.folder_name || activeMovie.folder_name };
          databaseEntries = databaseEntries.map(e => e.id === item.id ? { ...e, quality: res.quality, folder_name: res.folder_name || e.folder_name } : e);
          await runAudit();
        }
        return res;
      }}
      onFilterCatalog={(q) => applyCatalogFilter(q, false)}
      movie={activeMovie}
      onDetailRefreshed={(updated) => {
        activeMovie = updated;
        databaseEntries = databaseEntries.map(e => e.id === updated.id ? { ...e, detail_json: updated.detail_json, detail_synced_at: updated.detail_synced_at, episodes_json: updated.episodes_json || e.episodes_json } : e);
      }}
      onDrive={Boolean(activeMovie.folder_name) && diskFolders.includes(activeMovie.folder_name)}
      onBack={goBack}
      onPersonClick={openPersonPage}
      onAddWanted={async (film) => {
        let activityId;
        if (film.media_type === 'tv') {
          activityId = await saveWantedTvSeason(film, film.season_number || 1);
        } else {
          activityId = await saveWantedMovie(film);
        }
        await runAudit();
        offerUndo(activityId, `Added "${film.title}" to Wanted.`);
        const saved = databaseEntries.find(
          e => e.title?.toLowerCase() === film.title?.toLowerCase() && (!film.year || String(e.year) === String(film.year))
        );
        if (saved) activeMovie = saved;
      }}
      onSaveTags={async (fn, t, c) => {
        await handleSaveTags(fn, t, c);
        activeMovie = databaseEntries.find(e => e.folder_name === fn) || activeMovie;
      }}
      onWatchStatus={handleWatchStatusChange}
      onDelete={handleDelete}
      onSaveEpisodes={async (fn, eps) => {
        const episodesJson = JSON.stringify(eps);
        const rolledWatch = computeSeasonWatchStatus(eps);
        databaseEntries = databaseEntries.map(e =>
          e.folder_name === fn ? { ...e, episodes_json: episodesJson, watch_status: rolledWatch } : e
        );
        if (activeMovie?.folder_name === fn) {
          activeMovie = { ...activeMovie, episodes_json: episodesJson, watch_status: rolledWatch };
        }
        await updateSeasonEpisodes(fn, eps);
        await runAudit();
        activeMovie = databaseEntries.find(e => e.folder_name === fn) || activeMovie;
      }}
    />

  {:else if viewMode === 'person'}
    <PersonView
      personData={activePersonData}
      loading={loadingPerson}
      databaseEntries={visibleEntries}
      allDatabaseEntries={databaseEntries}
      {diskFolders}
      {searchResults}
      {watchFilter}
      onSelectPerson={(name, id, force = false) => openPersonPage(name, id, '', force)}
      onPersonClick={openPersonPage}
      onBack={goBack}
      onOpenMovie={openMoviePage}
      onWatchStatus={handleWatchStatusChange}
      onLookup={handleLookup}
      onWikiLookup={handleWikiLookup}
      onSelect={handleUpdate}
      onDelete={handleDelete}
      onSaveTags={handleSaveTags}
      onAddWanted={async (film, fallbackDirector = '') => {
        const activityId = await saveWantedMovie({
          ...film,
          director: film.director || fallbackDirector
        });
        await runAudit();
        offerUndo(activityId, `Added "${film.title}" to Wanted.`);
      }}
      onRemoveWanted={async (film) => {
        const match = databaseEntries.find(
          d => d.status === 'wanted' && (d.media_type || 'movie') === 'movie' &&
            d.title?.toLowerCase() === film.title?.toLowerCase() && (!film.year || String(d.year) === String(film.year))
        );
        if (match) await handleDelete(match.folder_name);
      }}
      onAddWantedTv={async (show, seasonNum) => {
        const activityId = await saveWantedTvSeason(show, seasonNum);
        await runAudit();
        offerUndo(activityId, `Added "${show.title}" season ${seasonNum} to Wanted.`);
      }}
    />

  {:else if viewMode === 'collection'}
    <CollectionView
      onProbeQuality={async (item) => {
        const res = await probeItemQuality(item);
        if (res?.folder_name && res.folder_name !== item.folder_name) {
          diskFolders = diskFolders.map(f => f === item.folder_name ? res.folder_name : f);
        }
        databaseEntries = databaseEntries.map(e => e.id === item.id ? { ...e, quality: res.quality || e.quality, folder_name: res.folder_name || e.folder_name } : e);
        return res;
      }}
      databaseEntries={visibleEntries}
      {diskFolders}
      {searchResults}
      bind:typeFilter={catalogTypeFilter}
      bind:collectionFilter={catalogCollectionFilter}
      bind:searchFilter={catalogSearchFilter}
      bind:shuffleSeed={catalogShuffleSeed}
      bind:visibleLimit={catalogVisibleLimit}
      bind:sortBy={catalogSortBy}
      bind:layoutMode={catalogLayoutMode}
      onLookup={handleLookup}
      onWikiLookup={handleWikiLookup}
      onSelect={handleUpdate}
      onDelete={handleDelete}
      onPersonClick={openPersonPage}
      onSaveTags={handleSaveTags}
      onWatchStatus={handleWatchStatusChange}
      onOpenMovie={openMoviePage}
    />
  {:else if showHelp}
    <HelpView />
  {:else}
    <AuditorView
      onFilterCatalog={(q, appendTag = false, collectionMode = null, includeAdult = false) => applyCatalogFilter(q, appendTag, collectionMode, includeAdult)}
      onLookupMore={(key, nextLimit) => handleLookup(key, '', '', '', '', nextLimit)}
      {orphans}
      {databaseEntries}
      {diskFolders}
      {importQueue}
      bind:inputs
      {searchResults}
      {loadingLookup}
      {saveErrors}
      {showBulkForm}
      {auditResetNonce}
      {openMetafilesNonce}
      bind:activeHealthFilter={activeAuditHealthFilter}
      {syncStatus}
      {ownedCount}
      onRewriteMetafiles={handleSyncSidecars}
      onRescanLibrary={async () => {
        statusMsg = 'Rescanning library folders…';
        await runAudit();
        statusMsg = 'Library folders rescanned.';
        setTimeout(() => { if (statusMsg === 'Library folders rescanned.') statusMsg = ''; }, 2500);
      }}
      onExportJson={handleExportJson}
      onRetryMissingMetadata={handleRetryMissingMetadata}
      onAuditQualityMismatches={auditAllQualityMismatches}
      onApplyProbedQuality={async (item, nextQuality) => {
        const res = await applyProbedQuality(item, nextQuality);
        if (!res?.renameSkippedExists) {
          if (res.folder_name && res.folder_name !== item.folder_name) {
            diskFolders = [...diskFolders.filter(f => f !== item.folder_name), res.folder_name];
          }
          databaseEntries = databaseEntries.map(e => e.id === item.id ? { ...e, quality: res.quality, folder_name: res.folder_name } : e);
        }
        await runAudit();
        return res;
      }}
      onProbeSingleQuality={async (item) => {
        const res = await probeItemQuality(item);
        if (res?.quality && !res?.renameSkippedExists) {
          if (res.folder_name && res.folder_name !== item.folder_name) {
            diskFolders = [...diskFolders.filter(f => f !== item.folder_name), res.folder_name];
          }
          databaseEntries = databaseEntries.map(e => e.id === item.id ? { ...e, quality: res.quality, folder_name: res.folder_name } : e);
          await runAudit();
        }
        return res;
      }}
      onDetectQuality={async (onProgress) => {
        const pendingPatches = new Map();
        const flushPatches = () => {
          if (pendingPatches.size === 0) return;
          databaseEntries = databaseEntries.map(e => pendingPatches.has(e.id) ? { ...e, ...pendingPatches.get(e.id) } : e);
          pendingPatches.clear();
        };
        const res = await detectMissingQualities((done, total, rowPatch) => {
          if (rowPatch?.id) {
            pendingPatches.set(rowPatch.id, rowPatch);
            if (pendingPatches.size >= 15 || done === total) flushPatches();
          }
          onProgress?.(done, total, rowPatch);
        });
        flushPatches();
        await runAudit();
        return res;
      }}
      onBackfillKeywords={async (onProgress) => {
        const pendingPatches = new Map();
        const flushPatches = () => {
          if (pendingPatches.size === 0) return;
          databaseEntries = databaseEntries.map(e => pendingPatches.has(e.id) ? { ...e, ...pendingPatches.get(e.id) } : e);
          pendingPatches.clear();
        };
        const res = await backfillMissingTmdbKeywords((done, total, rowPatch) => {
          if (rowPatch?.id) {
            pendingPatches.set(rowPatch.id, rowPatch);
            if (pendingPatches.size >= 15 || done === total) flushPatches();
          }
          onProgress?.(done, total, rowPatch);
        });
        flushPatches();
        await runAudit();
        return res;
      }}
      onBackfillDetails={async (onProgress) => {
        const pendingPatches = new Map();
        const flushPatches = () => {
          if (pendingPatches.size === 0) return;
          databaseEntries = databaseEntries.map(e => pendingPatches.has(e.id) ? { ...e, ...pendingPatches.get(e.id) } : e);
          pendingPatches.clear();
        };
        const res = await backfillMissingDetails((done, total, rowPatch, title) => {
          if (rowPatch?.id) {
            pendingPatches.set(rowPatch.id, rowPatch);
            if (pendingPatches.size >= 15 || done === total) flushPatches();
          }
          onProgress?.(done, total, rowPatch, title);
        });
        flushPatches();
        await runAudit();
        return res;
      }}
      onBackfillPersons={backfillAllPersons}
      onClearSubViews={() => { showBulkForm = false; importQueue = []; }}
      onToggleBulk={() => { const next = !showBulkForm; showBulkForm = next; if (next) { importQueue = []; auditResetNonce += 1; } }}
      onAudit={async (addedCount = 0) => {
        await runAudit();
        if (addedCount > 0) {
          statusMsg = `Added ${addedCount} ${addedCount === 1 ? 'title' : 'titles'} to Wanted.`;
          setTimeout(() => { if (statusMsg.startsWith('Added ')) statusMsg = ''; }, 3500);
        }
      }}
      onClearImport={() => importQueue = []}
      onRemoveImport={(key) => importQueue = importQueue.filter(item => item.key !== key)}
      onUndoActivity={handleUndoActivity}
      onLookup={handleLookup}
      onWikiLookup={handleWikiLookup}
      onSelect={handleSelect}
      onSave={handleSave}
      onUpdateLogged={(folderName, movie) => handleUpdate(folderName, movie, false)}
      onDeleteLogged={handleDelete}
      onPersonClick={openPersonPage}
      onSaveTags={handleSaveTags}
      onWatchStatus={handleWatchStatusChange}
      onOpenMovie={openMoviePage}
    />
  {/if}



</main>
