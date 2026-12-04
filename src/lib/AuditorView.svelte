<script context="module">
  let cachedMissingSidecars = null;
  let lastSidecarScanKey = '';
</script>
<script>
  import Icon from '$lib/Icon.svelte';
  import { onMount } from 'svelte';
  import MovieCard from '$lib/MovieCard.svelte';
  import LoggedCard from '$lib/LoggedCard.svelte';
  import BulkWantedModal from '$lib/BulkWantedModal.svelte';
  import {
    MEDIA_ROOT,
    loadActivityLog,
    clearActivityLog,
    scanMissingSidecarsOnDisk, splitTagsList,
    syncMissingJellyfinSidecars
  , getUncachedPersonsList } from '$lib/guppyStore.js';

  export let orphans = [];
  export let orphanRoots = {};
  export let databaseEntries = [];
  export let diskFolders = [];
  export let importQueue = [];
  export let inputs = {};
  export let searchResults = {};
  export let loadingLookup = {};
  export let showBulkForm = false;
  export let auditResetNonce = 0;
  export let openMetafilesNonce = 0;
  export let syncStatus = '';
  export let ownedCount = 0;
  export let onRewriteMetafiles = null;
  export let onRescanLibrary = null;
  export let onExportJson = null;
  export let onRetryMissingMetadata = null;
  export let onBackfillKeywords = null;
  export let onBackfillDetails = null;
  export let onBackfillPersons = null;
  export let onDetectQuality = null;
  export let onProbeSingleQuality = null;
  export let onAuditQualityMismatches = null;
  export let onApplyProbedQuality = null;
  let qualityMismatchEntries = [];
  let auditingMismatches = false;
  let mismatchProgressText = '';
  let fixingAllMismatches = false;
  let detectingQuality = false;
  let qualityProgressText = '';
  let fetchingKeywords = false;
  let fetchingDetails = false;
  let detailProgressText = '';
  let fetchingPersons = false;
  let personProgressText = '';
  let keywordProgressText = '';
  let healthDisplayLimit = 60;
  export let onUndoActivity = null;
  let confirmRescan = false;
  let confirmRewrite = false;
  let confirmWriteMissing = false;
  let lastOpenMetafilesNonce = 0;
  $: if (openMetafilesNonce !== lastOpenMetafilesNonce) {
    lastOpenMetafilesNonce = openMetafilesNonce;
    activeHealthFilter = 'metafiles';
    onClearSubViews?.();
  }

  async function undoLogEntry(log) {
    if (!log?.undo_payload || undoingActivityId !== null) return;
    undoingActivityId = log.id;
    undoErrors = { ...undoErrors, [log.id]: '' };
    try {
      await onUndoActivity?.(log.id);
      await refreshAuditExtras(true);
    } catch (err) {
      undoErrors = { ...undoErrors, [log.id]: `Undo failed: ${String(err)}` };
    } finally {
      undoingActivityId = null;
    }
  }
  export let onClearSubViews = null;
  let showRecentActivity = true;
  let lastResetNonce = 0;
  $: if (auditResetNonce !== lastResetNonce) {
    lastResetNonce = auditResetNonce;
    activeHealthFilter = '';
    if (showBulkForm || importQueue.length > 0) showRecentActivity = false;
  }
  $: if (showBulkForm || importQueue.length > 0) {
  }
  export let onAudit;
  export let onClearImport;
  export let onRemoveImport = null;
  export let onLookup;
  export let onLookupMore = null;
  export let onWikiLookup;
  export let onSelect;
  export let onSave;
  export let onUpdateLogged;
  export let onDeleteLogged;
  export let onPersonClick;
  export let onFilterCatalog = null;
  export let onSaveTags;
  export let onOpenMovie;
  export let onWatchStatus;
  export let onToggleBulk;
  export let saveErrors = {};

  export let activeHealthFilter = '';
  let activityEntries = [];
  let activityLimit = 150;
  let activitySearchQuery = '';
  let activityTypeFilter = 'all';
  let activityDateFilter = '';
  $: activityTypes = [...new Set(activityEntries.map(e => String(e.action || '').trim()).filter(Boolean))].sort();
  $: filteredActivityEntries = activityEntries.filter(log => {
    if (activityTypeFilter !== 'all' && String(log.action || '').trim() !== activityTypeFilter) return false;
    if (activityDateFilter && !String(log.created_at || '').startsWith(activityDateFilter)) return false;
    if (activitySearchQuery.trim()) {
      const q = activitySearchQuery.trim().toLowerCase();
      const hay = `${log.title || ''} ${log.detail || ''} ${log.action || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  let missingSidecars = cachedMissingSidecars || [];
  let uncachedPersons = [];
  async function refreshUncachedPersons() {
    uncachedPersons = await getUncachedPersonsList().catch(() => []);
  }
  onMount(() => { refreshUncachedPersons(); });
  let scanningSidecars = false;
  let healthUpdateSequence = 0;
  let retryingMetadata = false;
  let metadataRetryMessage = '';
  let metadataRetryTimer = null;

  async function updateHealthEntry(item, match) {
    const updated = await onUpdateLogged(item.folder_name, match);
    if (!updated || updated === false) return updated;

    const successToken = ++healthUpdateSequence;
    const successMessage = `Updated "${updated.title || item.title}"${updated.imdb_id ? ` · IMDb ${updated.imdb_id}` : ''}`;
    const completedEntry = {
      ...updated,
      missingFiles: item.missingFiles,
      successMessage,
      successToken
    };
    const isSameEntry = (entry) =>
      (item.id && entry.id === item.id) || entry.folder_name === item.folder_name;
    const replaceEntry = (entries) => {
      const found = entries.some(isSameEntry);
      return found
        ? entries.map(entry => isSameEntry(entry) ? completedEntry : entry)
        : [...entries, completedEntry];
    };

    missingSidecars = replaceEntry(missingSidecars);
    cachedMissingSidecars = replaceEntry(cachedMissingSidecars || []);
    setTimeout(async () => {
      const isThisCompletion = (entry) => entry.successToken === successToken;
      missingSidecars = missingSidecars.filter(entry => !isThisCompletion(entry));
      cachedMissingSidecars = (cachedMissingSidecars || []).filter(entry => !isThisCompletion(entry));
      lastSidecarScanKey = '';
      await refreshAuditExtras(true);
    }, 4000);
    return updated;
  }

  async function retryMissingMetadata() {
    if (retryingMetadata || !onRetryMissingMetadata) return;
    retryingMetadata = true;
    setAuditMessage('');
    try {
      const result = await onRetryMissingMetadata();
      await refreshAuditExtras(true);
      if (result && typeof result === 'object' && 'remaining' in result) {
        setAuditMessage(result.remaining === 0
          ? 'All catalog entries now have IMDb IDs.'
          : result.resolved > 0
            ? `Resolved ${result.resolved} IMDb ID(s); ${result.remaining} still unmatched.`
            : `No additional IMDb IDs were found; ${result.remaining} still unmatched.`);
      } else {
        setAuditMessage(result
          ? 'Catalog metadata refreshed.'
          : 'No additional metadata was found.');
      }
    } catch (err) {
      setAuditMessage(`Metadata retry failed: ${err}`);
    } finally {
      retryingMetadata = false;
    }
  }

  function setAuditMessage(msg) {
    clearTimeout(metadataRetryTimer);
    metadataRetryMessage = msg;
    if (msg) {
      metadataRetryTimer = setTimeout(() => { setAuditMessage(''); }, 4000);
    }
  }

  function isAdultEntry(entry) {
    return String(entry?.tags || '')
      .toLowerCase()
      .split(',')
      .map(s => s.trim())
      .includes('adult');
  }

  function getAuditWatchColor(entry) {
    const st = entry?.watch_status || '';
    if (st === 'liked') return '#2b7a3d';
    if (st === 'unfinished') return '#8a8578';
    if (st === 'disliked') return '#9e2a2b';
    return '#111111';
  }

  function getAuditDetailTooltip(entry) {
    const kind = entry?.media_type === 'tv' ? 'TV' : (isAdultEntry(entry) ? 'Adult Movie' : 'Movie');
    const st = entry?.watch_status === 'liked'
      ? 'Seen & Liked'
      : entry?.watch_status === 'unfinished'
        ? 'Unfinished'
        : entry?.watch_status === 'disliked'
          ? 'Seen & Disliked'
          : 'Unseen';
    return `Open ${kind} details (${st})`;
  }

  function normalizeTitleKey(str) {
    return String(str || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/^((?:19|20)\d{2})\s*-\s*/, '')
      .replace(/\s*[-–:]?\s*(?:season|series|s)\s*0*\d{1,2}\b/gi, '')
      .replace(/\s*\((?:19|20)\d{2}(?:\s*series)?\)\s*$/i, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '');
  }

  function findLogEntry(logTitle) {
    const raw = String(logTitle || '').trim();
    if (!raw || !Array.isArray(databaseEntries)) return null;
    const lower = raw.toLowerCase();

    const byFolder = databaseEntries.find(e => String(e.folder_name || '').trim().toLowerCase() === lower);
    if (byFolder) return byFolder;

    const rawKey = normalizeTitleKey(raw);
    const byAudioArtistTitle = databaseEntries.find(e =>
      e.media_type === 'audio' &&
      e.director &&
      normalizeTitleKey(`${e.director} - ${e.title}`) === rawKey
    );
    if (byAudioArtistTitle) return byAudioArtistTitle;

    const seasonMatch = raw.match(/^(.*?)(?:\s*[-–:])?\s+(?:season|s)\s*0*(\d{1,2})$/i);
    if (seasonMatch) {
      const showKey = normalizeTitleKey(seasonMatch.at(1));
      const sNum = Number(seasonMatch.at(2));
      const tvHit = databaseEntries.find(e =>
        e.media_type === 'tv' &&
        Number(e.season_number || 1) === sNum &&
        normalizeTitleKey(e.title) === showKey
      );
      if (tvHit) return tvHit;
    }

    const yearMatch = raw.match(/^((?:19|20)\d{2})\s*-/) || raw.match(/\(((?:19|20)\d{2})\)\s*$/);
    const targetKey = normalizeTitleKey(raw);
    if (!targetKey) return null;

    if (yearMatch) {
      const y = Number(yearMatch.at(1));
      const exactYearHit = databaseEntries.find(e =>
        normalizeTitleKey(e.title) === targetKey && Number(e.year) === y
      );
      if (exactYearHit) return exactYearHit;
    }

    return databaseEntries.find(e => normalizeTitleKey(e.title) === targetKey) || null;
  }
  let writingMissingSidecars = '';
  let undoingActivityId = null;
  let undoErrors = {};

  async function refreshAuditExtras(forceScan = false) {
    activityEntries = await loadActivityLog(activityLimit).catch(() => []);
    if (databaseEntries.length > 0 && diskFolders.length > 0) {
      const scanKey = `${databaseEntries.length}:${diskFolders.length}`;
      if (!forceScan && cachedMissingSidecars !== null && scanKey === lastSidecarScanKey) {
        missingSidecars = cachedMissingSidecars;
        return;
      }
      if (scanningSidecars) return;
      scanningSidecars = true;
      try {
        const found = await scanMissingSidecarsOnDisk(databaseEntries, diskFolders).catch(() => []);
        missingSidecars = found;
        cachedMissingSidecars = found;
        lastSidecarScanKey = scanKey;
      } finally {
        scanningSidecars = false;
      }
    } else {
      missingSidecars = [];
    }
  }

  onMount(() => { setTimeout(() => { refreshAuditExtras(); }, 120); });

  $: if (databaseEntries && diskFolders) {
    refreshAuditExtras();
  }

  $: missingEntries = databaseEntries.filter(i => i.status !== 'wanted' && !diskFolders.includes(i.folder_name));
  $: noPosterEntries = databaseEntries.filter(i => !i.poster_url || !i.poster_url.trim());
  $: noDetailEntries = databaseEntries.filter(
    i => (!i.detail_json || !i.detail_json.trim()) &&
      (Number(i.tmdb_id) > 0 || /^tt\d{6,9}$/i.test(String(i.imdb_id || '').trim()))
  );
  $: noImdbEntries = databaseEntries.filter(
    i => !i.imdb_id || !i.imdb_id.trim()
  );
  $: noKeywordsEntries = databaseEntries.filter(i => {
    const cleanImdb = String(i.imdb_id || '').trim();
    const hasImdb = /^tt\d{6,9}$/i.test(cleanImdb);
    const needTmdb = (!i.tmdb_keywords || !i.tmdb_keywords.trim()) && (!i.tmdb_synced_at || !i.tmdb_synced_at.trim()) && (Number(i.tmdb_id) > 0 || hasImdb);
    const needImdb = hasImdb && (!i.imdb_keywords || !i.imdb_keywords.trim()) && (!i.imdb_keywords_synced_at || !i.imdb_keywords_synced_at.trim());
    return needTmdb || needImdb;
  });
  $: noQualityEntries = databaseEntries.filter(
    i => i.status !== 'wanted' && (i.media_type || 'movie') === 'movie' && (!i.quality || !i.quality.trim())
  );
  $: incompleteTvEntries = databaseEntries.filter(i => {
    if (i.media_type !== 'tv') return false;
    try {
      const eps = i.episodes_json ? JSON.parse(i.episodes_json) : [];
      if (eps.length === 0) return false;
      const hasAnyOnDisk = eps.some(e => Boolean(e.file_name)) || diskFolders.includes(i.folder_name);
      const hasMissingEps = eps.some(e => !e.file_name);
      return hasAnyOnDisk && hasMissingEps;
    } catch (_) {
      return false;
    }
  });

  $: duplicateEntries = (() => {
    const ownedMovies = databaseEntries.filter(i => i.status !== 'wanted' && (i.media_type || 'movie') === 'movie');
    const byKey = new Map();
    for (const item of ownedMovies) {
      const imdb = String(item.imdb_id || '').trim().toLowerCase();
      const titleKey = `${String(item.title || '').trim().toLowerCase()}::${String(item.year || '').trim()}`;
      const key = imdb ? `imdb:${imdb}` : (String(item.title || '').trim() ? `title:${titleKey}` : '');
      if (!key) continue;
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(item);
    }
    const dups = [];
    for (const group of byKey.values()) {
      if (group.length > 1) dups.push(...group);
    }
    return dups.sort((a, b) =>
      String(a.title || a.folder_name || '').localeCompare(String(b.title || b.folder_name || ''), undefined, { sensitivity: 'base' })
      || String(a.quality || '').localeCompare(String(b.quality || ''))
    );
  })();

  $: missingMetafiles = missingSidecars;

  $: combinedQualityEntries = (() => {
    const mismatchById = new Map(qualityMismatchEntries.map(m => [m.id, m]));
    const merged = new Map();
    for (const item of noQualityEntries) merged.set(item.id, mismatchById.get(item.id) || item);
    for (const item of qualityMismatchEntries) if (!merged.has(item.id)) merged.set(item.id, item);
    return [...merged.values()].sort((a, b) =>
      String(a.title || a.folder_name || '').localeCompare(String(b.title || b.folder_name || ''), undefined, { sensitivity: 'base' })
    );
  })();

  $: activeHealthList =
    activeHealthFilter === 'metafiles' ? missingMetafiles :
    activeHealthFilter === 'imdb' ? noImdbEntries :
    activeHealthFilter === 'quality' ? combinedQualityEntries :
    activeHealthFilter === 'tv' ? incompleteTvEntries :
    activeHealthFilter === 'duplicates' ? duplicateEntries :
    activeHealthFilter === 'keywords' ? noKeywordsEntries :
    activeHealthFilter === 'details' ? noDetailEntries :
    activeHealthFilter === 'persons' ? uncachedPersons :
    [];

  $: activeHealthLabel =
    activeHealthFilter === 'metafiles' ? 'Missing Poster or NFO Metafiles' :
    activeHealthFilter === 'imdb' ? 'Missing IMDb IDs' :
    activeHealthFilter === 'quality' ? 'Quality Issues' :
    activeHealthFilter === 'tv' ? 'Seasons with Missing Episodes' :
    activeHealthFilter === 'duplicates' ? 'Duplicate Folders' :
    activeHealthFilter === 'keywords' ? 'Missing Keywords' :
    activeHealthFilter === 'details' ? 'Missing Cached Details' :
    activeHealthFilter === 'persons' ? 'Missing Person Bios' :
    '';

  let selectedStatsTags = [];

  function toggleStatsTag(name) {
    const key = String(name || '').trim();
    if (!key) return;
    const lower = key.toLowerCase();
    if (selectedStatsTags.some(t => t.toLowerCase() === lower)) {
      selectedStatsTags = selectedStatsTags.filter(t => t.toLowerCase() !== lower);
    } else {
      selectedStatsTags = [...selectedStatsTags, key];
    }
  }

  function countDualBreakdown(entries, diskSet, extractor, limit = 0) {
    const counts = new Map();
    for (const item of entries) {
      const isAvail = item.status !== 'wanted' && diskSet.has(item.folder_name);
      const seenInEntry = new Set();
      for (const rawVal of extractor(item)) {
        const label = String(rawVal || '').trim();
        if (!label || seenInEntry.has(label.toLowerCase())) continue;
        seenInEntry.add(label.toLowerCase());
        const cur = counts.get(label) || { name: label, listed: 0, available: 0 };
        cur.listed += 1;
        if (isAvail) cur.available += 1;
        counts.set(label, cur);
      }
    }
    const sorted = [...counts.values()]
      .sort((a, b) => b.listed - a.listed || b.available - a.available || a.name.localeCompare(b.name));
    return limit > 0 ? sorted.slice(0, limit) : sorted;
  }

  $: diskFolderSet = new Set(diskFolders);
  $: allTagStats = (() => {
    const map = new Map();
    for (const item of databaseEntries.filter(i => i.status !== 'wanted')) {
      const personal = splitTagsList(item.tags);
      const tmdb = splitTagsList(item.tmdb_keywords);
      const ext = splitTagsList(item.imdb_keywords);
      for (const t of personal) {
        const k = t.toLowerCase();
        const cur = map.get(k) || { name: t, count: 0, kind: 'local' };
        cur.kind = 'local';
        cur.count += 1;
        map.set(k, cur);
      }
      const seenItem = new Set(personal.map(t => t.toLowerCase()));
      for (const kw of tmdb) {
        const k = kw.toLowerCase();
        if (seenItem.has(k)) continue;
        seenItem.add(k);
        const cur = map.get(k) || { name: kw, count: 0, kind: 'tmdb' };
        if (cur.kind !== 'local') cur.kind = 'tmdb';
        cur.count += 1;
        map.set(k, cur);
      }
      for (const kw of ext) {
        const k = kw.toLowerCase();
        if (seenItem.has(k)) continue;
        seenItem.add(k);
        const cur = map.get(k) || { name: kw, count: 0, kind: 'extended' };
        cur.count += 1;
        map.set(k, cur);
      }
    }
    return [...map.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  })();
  $: directorStats = activeHealthFilter === 'stats' ? countDualBreakdown(databaseEntries, diskFolderSet, i => String(i.director || '').split(','), 40) : [];
  $: yearStats = activeHealthFilter === 'stats' ? countDualBreakdown(databaseEntries.filter(i => i.status !== 'wanted'), diskFolderSet, i => (Number(i.year) ? [String(i.year)] : [])) : [];
  $: castStats = activeHealthFilter === 'stats' ? countDualBreakdown(databaseEntries, diskFolderSet, i => String(i.cast_list || '').split(','), 40) : [];
  $: visibleYearStats = yearStats.slice(0, Math.max(directorStats.length, castStats.length));

  function resetToAuditHome() {
    setAuditMessage('');
    activeHealthFilter = '';
    onClearSubViews?.();
  }

  function toggleHealthFilter(key) {
    setAuditMessage('');
    const next = activeHealthFilter === key ? '' : key;
    activeHealthFilter = next;
    healthDisplayLimit = 60;
    if (next) {
      onClearSubViews?.();
    } else if (!showBulkForm && importQueue.length === 0) {
    }
  }

  async function handleWriteMissingSidecars() {
    if (missingSidecars.length === 0 || writingMissingSidecars) return;
    writingMissingSidecars = `Writing 0/${missingSidecars.length}…`;
    try {
      await syncMissingJellyfinSidecars(missingSidecars, (done, total) => {
        writingMissingSidecars = `Writing ${done}/${total}…`;
      });
      await refreshAuditExtras(true);
    } catch (err) {
      alert(`Failed writing missing metafiles: ${err}`);
    } finally {
      writingMissingSidecars = '';
    }
  }

  async function handleClearLog() {
    await clearActivityLog();
    activityEntries = [];
  }
</script>

{#if !showBulkForm && importQueue.length === 0 && activeHealthFilter !== 'stats'}
<div class="audit-health-bar" style="display: flex; flex-wrap: wrap; align-items: center; gap: 6px; width: 100%;">
  <button
    type="button"
    class="audit-health-pill"
    class:active={activeHealthFilter === 'quality'}
    on:click={() => toggleHealthFilter('quality')}
  >
    Quality {combinedQualityEntries.length}
  </button>
  <button
    type="button"
    class="audit-health-pill"
    class:active={activeHealthFilter === 'metafiles'}
    on:click={() => toggleHealthFilter('metafiles')}
  >
    Metafiles {scanningSidecars ? '…' : missingMetafiles.length}
  </button>
  <button
    type="button"
    class="audit-health-pill"
    class:active={activeHealthFilter === 'imdb'}
    on:click={() => toggleHealthFilter('imdb')}
  >
    IMDb {noImdbEntries.length}
  </button>
  <button
    type="button"
    class="audit-health-pill"
    class:active={activeHealthFilter === 'keywords'}
    on:click={() => toggleHealthFilter('keywords')}
  >
    Keywords {noKeywordsEntries.length}
  </button>
  <button
    type="button"
    class="audit-health-pill"
    class:active={activeHealthFilter === 'details'}
    on:click={() => toggleHealthFilter('details')}
  >
    Details {noDetailEntries.length}
  </button>
  <button
    type="button"
    class="audit-health-pill"
    class:active={activeHealthFilter === 'persons'}
    on:click={() => { toggleHealthFilter('persons'); refreshUncachedPersons(); }}
  >
    Persons {uncachedPersons.length}
  </button>
  <button
    type="button"
    class="audit-health-pill"
    class:active={activeHealthFilter === 'tv'}
    on:click={() => toggleHealthFilter('tv')}
  >
    Episodes {incompleteTvEntries.length}
  </button>
  <button
    type="button"
    class="audit-health-pill"
    class:active={activeHealthFilter === 'duplicates'}
    on:click={() => toggleHealthFilter('duplicates')}
  >
    Duplicates {duplicateEntries.length}
  </button>

  <div style="margin-left: auto; display: inline-flex; align-items: center; gap: 6px;">
    {#if !confirmRescan}
      <button
        type="button"
        class="audit-health-pill"
        style="display: inline-flex; align-items: center; gap: 5px;"
        on:click={() => { confirmRescan = true; resetToAuditHome(); }}
      >
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>
        <span>Library</span>
      </button>
    {:else}
      <button
        type="button"
        class="audit-health-pill active"
        on:click={async () => { confirmRescan = false; cachedMissingSidecars = null; await onRescanLibrary?.(); await refreshAuditExtras(true); }}
      >
        Confirm Rescan?
      </button>
      <button
        type="button"
        class="audit-health-pill"
        on:click={() => { confirmRescan = false; }}
      >
        Cancel
      </button>
    {/if}

    <button
      type="button"
      class="audit-health-pill"
      style="display: inline-flex; align-items: center; gap: 5px;"
      on:click={() => { resetToAuditHome(); onExportJson?.(); }}
    >
      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
      <span>JSON</span>
    </button>
  </div>
</div>
{/if}

{#if activeHealthFilter === 'stats'}
  <section class="staged-section">
    <div class="section-bar">
      <h2>Statistics <span class="count">({databaseEntries.length} listed · {ownedCount} available)</span></h2>
      {#if selectedStatsTags.length > 0}
        <div style="display: inline-flex; align-items: center; gap: 8px;">
          <button type="button" class="btn-primary" on:click={() => { const q = `[${selectedStatsTags.join(', ')}]`; selectedStatsTags = []; onFilterCatalog?.(q, false, null, true); }}>
            Browse Selected {selectedStatsTags.length}
          </button>
          <button type="button" class="btn-text" on:click={() => { selectedStatsTags = []; }}>Clear</button>
        </div>
      {/if}
    </div>

    <div style="display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 22px; align-items: start; margin-bottom: 24px;">
      <div>
        <div style="display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 8px;">
          <h3 style="font-size: 0.85rem; text-transform: uppercase; letter-spacing: 0.04em; color: #555; margin: 0;">Directors</h3>
          <span class="muted mono" style="font-size: 0.74rem;">Listed / Avail</span>
        </div>
        <ul style="list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 4px; font-size: 0.88rem;">
          {#each directorStats as row}
            <li style="display: flex; justify-content: space-between; gap: 8px; border-bottom: 1px solid #ece8dc; padding-bottom: 3px;">
              <button type="button" class="person-link" style="text-align: left;" on:click={() => onPersonClick?.(row.name)}>{row.name}</button>
              <span class="mono"><button type="button" class="person-link mono" title="Show all listed titles by {row.name}" on:click={() => onFilterCatalog?.(`dir:"${row.name}"`, false, 'all', true)}>{row.listed}</button> / <button type="button" class="person-link mono" title="Show available titles by {row.name}" on:click={() => onFilterCatalog?.(`dir:"${row.name}"`, false, 'collected', true)}>{row.available}</button></span>
            </li>
          {/each}
        </ul>
      </div>

      <div>
        <div style="display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 8px;">
          <h3 style="font-size: 0.85rem; text-transform: uppercase; letter-spacing: 0.04em; color: #555; margin: 0;">Years</h3>
          <span class="muted mono" style="font-size: 0.74rem;">Listed / Avail</span>
        </div>
        <ul style="list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 4px; font-size: 0.88rem;">
          {#each visibleYearStats as row}
            <li style="display: flex; justify-content: space-between; gap: 8px; border-bottom: 1px solid #ece8dc; padding-bottom: 3px;">
              <button type="button" class="person-link mono" style="text-align: left;" on:click={() => onFilterCatalog?.(`(${row.name})`, false, 'all', true)}>{row.name}</button>
              <span class="mono"><button type="button" class="person-link mono" title="Show all listed {row.name} titles" on:click={() => onFilterCatalog?.(`(${row.name})`, false, 'all', true)}>{row.listed}</button> / <button type="button" class="person-link mono" title="Show available {row.name} titles" on:click={() => onFilterCatalog?.(`(${row.name})`, false, 'collected', true)}>{row.available}</button></span>
            </li>
          {/each}
        </ul>
      </div>

      <div>
        <div style="display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 8px;">
          <h3 style="font-size: 0.85rem; text-transform: uppercase; letter-spacing: 0.04em; color: #555; margin: 0;">Cast</h3>
          <span class="muted mono" style="font-size: 0.74rem;">Listed / Avail</span>
        </div>
        <ul style="list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 4px; font-size: 0.88rem;">
          {#each castStats as row}
            <li style="display: flex; justify-content: space-between; gap: 8px; border-bottom: 1px solid #ece8dc; padding-bottom: 3px;">
              <button type="button" class="person-link" style="text-align: left;" on:click={() => onPersonClick?.(row.name)}>{row.name}</button>
              <span class="mono"><button type="button" class="person-link mono" title="Show all listed titles with {row.name}" on:click={() => onFilterCatalog?.(`cast:"${row.name}"`, false, 'all', true)}>{row.listed}</button> / <button type="button" class="person-link mono" title="Show available titles with {row.name}" on:click={() => onFilterCatalog?.(`cast:"${row.name}"`, false, 'collected', true)}>{row.available}</button></span>
            </li>
          {/each}
        </ul>
      </div>
    </div>

    <div>
      <div style="display: flex; align-items: baseline; justify-content: space-between; margin-bottom: 8px;">
        <h3 style="font-size: 0.85rem; text-transform: uppercase; letter-spacing: 0.04em; color: #555; margin: 0;">Tags &amp; Keywords {allTagStats.length}</h3>
        <span class="muted" style="font-size: 0.78rem;">Black = personal · Grey = TMDb · Dashed = Extended · Click to multi-select</span>
      </div>
      <div style="display: flex; flex-wrap: wrap; gap: 6px;">
        {#each allTagStats as row}
          {@const isSelected = selectedStatsTags.some(t => t.toLowerCase() === row.name.toLowerCase())}
          <button
            type="button"
            class="tax-pill"
            style="cursor: pointer; {isSelected ? 'background: #111; color: #fffff8; border: 1px solid #111;' : row.kind === 'local' ? 'color: #111; border: 1px solid #111;' : row.kind === 'extended' ? 'color: #7a7568; border: 1px dashed #9e998b;' : 'color: #7a7568; border: 1px solid #c8c4b8;'}"
            on:click={() => toggleStatsTag(row.name)}
          >{row.name} <strong>{row.count}</strong></button>
        {/each}
      </div>
    </div>
  </section>
{:else if activeHealthFilter}
  <section class="staged-section">
    <div class="section-bar">
      <h2>{activeHealthList.length} {activeHealthLabel}</h2>
      <div class="g-st-133d27" style="display: flex; align-items: center; gap: 8px;">
        {#if activeHealthFilter === 'quality'}
          {#if metadataRetryMessage}
            <span style="font-size: 0.85rem; color: #2b7a3d;">{metadataRetryMessage}</span>
          {/if}
          {#if qualityMismatchEntries.length > 0 && onApplyProbedQuality}
            <button
              type="button"
              class="btn-secondary"
              disabled={fixingAllMismatches || auditingMismatches || detectingQuality}
              on:click={async () => {
                if (fixingAllMismatches) return;
                fixingAllMismatches = true;
                let fixed = 0;
                try {
                  let skipped = 0;
                  for (const entry of [...qualityMismatchEntries]) {
                    const res = await onApplyProbedQuality(entry, entry.suggestedQuality);
                    if (res?.renameSkippedExists) {
                      skipped += 1;
                    } else {
                      qualityMismatchEntries = qualityMismatchEntries.filter(m => m.id !== entry.id);
                      fixed += 1;
                    }
                  }
                  setAuditMessage(skipped > 0
                    ? `Updated ${fixed} title(s); skipped ${skipped} because target folder already exists on disk (see Duplicates).`
                    : `Updated ${fixed} mismatched title(s) to match file resolution.`);
                } catch (err) {
                  setAuditMessage(`Mismatch update failed: ${String(err?.message || err)}`);
                } finally {
                  fixingAllMismatches = false;
                }
              }}
            >
              {fixingAllMismatches ? 'Updating…' : `Fix Mismatches (${qualityMismatchEntries.length})`}
            </button>
          {/if}
          <button
            type="button"
            class="btn-secondary"
            disabled={auditingMismatches || detectingQuality}
            on:click={async () => {
              if (auditingMismatches || !onAuditQualityMismatches) return;
              qualityMismatchEntries = [];
              auditingMismatches = true;
              mismatchProgressText = 'Checking 0…';
              try {
                const res = await onAuditQualityMismatches((done, total, found, newItem) => {
                  mismatchProgressText = `Checking ${done}/${total} (${found} mismatch)`;
                  if (newItem && !qualityMismatchEntries.some(m => m.id === newItem.id)) {
                    qualityMismatchEntries = [...qualityMismatchEntries, newItem];
                  }
                });
                qualityMismatchEntries = res?.mismatches || qualityMismatchEntries;
                setAuditMessage(`Checked ${res?.checked ?? 0} of ${res?.total ?? 0} title(s)); found ${qualityMismatchEntries.length} mismatch(es).`);
              } catch (err) {
                setAuditMessage(`Quality audit failed: ${String(err?.message || err)}`);
              } finally {
                auditingMismatches = false;
                mismatchProgressText = '';
              }
            }}
          >
            {auditingMismatches ? mismatchProgressText : 'Check All Files'}
          </button>
          <button
            type="button"
            class="btn-primary"
            disabled={detectingQuality || auditingMismatches || noQualityEntries.length === 0}
            on:click={async () => {
              if (detectingQuality || !onDetectQuality) return;
              detectingQuality = true;
              qualityProgressText = 'Probing 0/' + noQualityEntries.length + '…';
              try {
                const res = await onDetectQuality((done, total) => {
                  qualityProgressText = 'Probing ' + done + '/' + total + '…';
                });
                setAuditMessage(res?.updated > 0
                  ? `Detected quality for ${res.updated} of ${res.checked} title(s).`
                  : `Checked ${res?.checked ?? 0} title(s)); could not read video resolution.`);
              } catch (err) {
                setAuditMessage(`Quality probe failed: ${String(err?.message || err)}`);
              } finally {
                detectingQuality = false;
                qualityProgressText = '';
              }
            }}
          >
            {detectingQuality ? qualityProgressText : `Detect Unknown (${noQualityEntries.length})`}
          </button>
        {:else if activeHealthFilter === 'imdb'}
          <button type="button" class="btn-primary" disabled={retryingMetadata} on:click={retryMissingMetadata}>
            {retryingMetadata ? 'Retrying Metadata…' : 'Retry Metadata Lookups'}
          </button>
        {:else if activeHealthFilter === 'keywords'}
          {#if metadataRetryMessage}
            <span style="font-size: 0.85rem; color: #2b7a3d;">{metadataRetryMessage}</span>
          {/if}
          <button
            type="button"
            class="btn-primary"
            disabled={fetchingKeywords || noKeywordsEntries.length === 0}
            on:click={async () => {
              if (fetchingKeywords || !onBackfillKeywords) return;
              fetchingKeywords = true;
              keywordProgressText = 'Fetching 0/' + noKeywordsEntries.length + '…';
              try {
                const res = await onBackfillKeywords((done, total, _patch, currentTitle) => {
                  keywordProgressText = currentTitle
                    ? `Fetching ${done}/${total}: ${currentTitle}…`
                    : `Fetching ${done}/${total}…`;
                });
                setAuditMessage(res?.updated > 0
                  ? `Fetched TMDb + IMDb keywords for ${res.updated} of ${res.checked} title(s).`
                  : `Checked ${res?.checked ?? 0} title(s); ${res?.emptyOnTmdb ?? 0} had no keywords on TMDb or IMDb.`);
              } catch (err) {
                setAuditMessage(`Keyword fetch failed: ${String(err?.message || err)}`);
              } finally {
                fetchingKeywords = false;
                keywordProgressText = '';
              }
            }}
          >
            {fetchingKeywords ? keywordProgressText : 'Fetch Keywords'}
          </button>
        {:else if activeHealthFilter === 'details'}
          {#if metadataRetryMessage}
            <span style="font-size: 0.85rem; color: #2b7a3d;">{metadataRetryMessage}</span>
          {/if}
          <button
            type="button"
            class="btn-primary"
            disabled={fetchingDetails || noDetailEntries.length === 0}
            on:click={async () => {
              if (fetchingDetails || !onBackfillDetails) return;
              fetchingDetails = true;
              detailProgressText = 'Caching 0/' + noDetailEntries.length + '…';
              try {
                const res = await onBackfillDetails((done, total, _patch, title) => {
                  detailProgressText = title ? `Caching ${done}/${total}: ${title}…` : `Caching ${done}/${total}…`;
                });
                setAuditMessage(res?.updated > 0
                  ? `Cached offline details for ${res.updated} of ${res.checked} title(s).`
                  : `Checked ${res?.checked ?? 0} title(s).`);
              } catch (err) {
                setAuditMessage(`Detail cache failed: ${String(err?.message || err)}`);
              } finally {
                fetchingDetails = false;
                detailProgressText = '';
              }
            }}
          >
            {fetchingDetails ? detailProgressText : 'Fetch Details'}
          </button>
        {:else if activeHealthFilter === 'persons'}
          <button
            type="button"
            class="btn-primary"
            disabled={fetchingPersons || uncachedPersons.length === 0}
            on:click={async () => {
              if (fetchingPersons || !onBackfillPersons) return;
              fetchingPersons = true;
              personProgressText = 'Caching persons…';
              try {
                const res = await onBackfillPersons((done, total, personName = '') => { personProgressText = personName ? `Persons ${done}/${total} (${personName})…` : `Persons ${done}/${total}…`; });
                await refreshUncachedPersons();
                setAuditMessage(`Cached ${res?.updated ?? 0} new person(s) (${res?.total ?? 0} total in cached titles).`);
              } finally {
                fetchingPersons = false;
                personProgressText = '';
              }
            }}
          >
            {fetchingPersons ? personProgressText : `Backfill Persons (${uncachedPersons.length})`}
          </button>
        {:else if activeHealthFilter === 'metafiles'}
          {#if missingSidecars.length > 0}
            {#if writingMissingSidecars}
              <button type="button" class="btn-primary" disabled>{writingMissingSidecars}</button>
            {:else if !confirmWriteMissing}
              <button
                type="button"
                class="btn-primary"
                on:click={() => { confirmWriteMissing = true; confirmRewrite = false; }}
              >
                Write Missing Metafiles ({missingSidecars.length})
              </button>
            {:else}
              <button
                type="button"
                class="btn-primary"
                on:click={() => { confirmWriteMissing = false; handleWriteMissingSidecars(); }}
              >
                Confirm Write ({missingSidecars.length} Folders)?
              </button>
              <button type="button" class="btn-secondary" on:click={() => { confirmWriteMissing = false; }}>Cancel</button>
            {/if}
          {/if}
          {#if syncStatus}
            <button type="button" class="btn-secondary" disabled>{syncStatus}</button>
          {:else if !confirmRewrite}
            <button type="button" class="btn-secondary" disabled={ownedCount === 0} on:click={() => { confirmRewrite = true; confirmWriteMissing = false; }}>
              Write All Metafiles
            </button>
          {:else}
            <button type="button" class="btn-primary" on:click={() => { confirmRewrite = false; onRewriteMetafiles?.(); }}>
              Confirm Rewrite ({ownedCount} Folders)?
            </button>
            <button type="button" class="btn-secondary" on:click={() => { confirmRewrite = false; }}>Cancel</button>
          {/if}
        {/if}
      </div>
    </div>
    {#if metadataRetryMessage}
      <div class:success-banner={!metadataRetryMessage.startsWith('Metadata retry failed:')} class:error-banner={metadataRetryMessage.startsWith('Metadata retry failed:')} role={metadataRetryMessage.startsWith('Metadata retry failed:') ? 'alert' : 'status'} aria-live="polite">
        {metadataRetryMessage}
      </div>
    {/if}
    {#if activeHealthList.length > 0}
      <div class="grid-3">
        {#each activeHealthList.slice(0, healthDisplayLimit) as item, idx (`${item.id ?? ''}:${item.folder_name ?? ''}:${idx}`)}
          {#if activeHealthFilter === 'persons'}
            <article class="catalog-entry" style="padding: 7px 10px;">
              <div style="display: flex; justify-content: space-between; align-items: baseline; gap: 8px;">
                <button type="button" class="person-link title" style="font-size: 0.92rem; text-align: left;" on:click={() => onPersonClick?.(item.name, item.id, item.sampleTitle)}>{item.name}</button>
                <span class="mono muted" style="font-size: 0.76rem;">#{item.id}</span>
              </div>
              {#if item.sampleTitle || item.role}
                <div class="muted" style="font-size: 0.8rem; margin-top: 2px;">
                  {#if item.sampleTitle}{item.sampleTitle}{/if}{#if item.sampleTitle && item.role} · {/if}{#if item.role}{item.role}{/if}
                </div>
              {/if}
            </article>
          {:else}
          <LoggedCard
            {item}
            auditIconTitle={true}
            showFolderPath={activeHealthFilter === 'duplicates'}
            probeTitle={item.suggestedQuality ? `Apply detected quality (${item.suggestedQuality}) to DB & folder` : 'Probe video resolution from file'}
            statusNote={activeHealthFilter === 'quality' && item.probedRes
              ? `DB: ${item.quality || 'none'} · Folder: ${item.folderRes} → File: ${item.probedRes} (${item.probedWidth}×${item.probedHeight})`
              : activeHealthFilter === 'duplicates' && item.folder_name && duplicateEntries.filter(d => d.folder_name === item.folder_name).length > 1
                ? 'Duplicate folder across library roots (removing deletes this copy to /deleted/)'
                : ''}
            onDrive={diskFolders.includes(item.folder_name)}
            results={Reflect.get(searchResults, `db:${item.folder_name}`)}
            onLookup={(t, y, d, m) => onLookup(`db:${item.folder_name}`, t, y, d, m)}
            onWikiLookup={(t, y, d) => onWikiLookup?.(`db:${item.folder_name}`, t, y, d)}
            onSelect={(m) => updateHealthEntry(item, m)}
            onProbeQuality={onProbeSingleQuality ? async (entry) => {
              if (entry.probedRes && entry.suggestedQuality && onApplyProbedQuality) {
                const applied = await onApplyProbedQuality(entry, entry.suggestedQuality);
                if (applied?.renameSkippedExists) {
                  setAuditMessage(`Skipped "${entry.title}": folder "${applied.candidateFolder}" already exists on disk (see Duplicates).`);
                } else {
                  qualityMismatchEntries = qualityMismatchEntries.filter(m => m.id !== entry.id);
                  setAuditMessage(`Updated "${entry.title}" to ${entry.suggestedQuality} (DB & folder).`);
                }
              } else {
                try {
                  const res = await onProbeSingleQuality(entry);
                  if (res?.quality && !res?.renameSkippedExists) {
                    qualityMismatchEntries = qualityMismatchEntries.filter(m => m.id !== entry.id);
                  }
                  setAuditMessage(res?.renameSkippedExists
                    ? `Skipped "${entry.title}": folder "${res.candidateFolder}" already exists on disk (see Duplicates).`
                    : res?.quality
                      ? `Detected ${res.quality} (${res.width}×${res.height}) from ${res.file || entry.title}.`
                      : `Could not read video dimensions for "${entry.title}" (${res?.file || 'no video file found'}).`);
                } catch (err) {
                  setAuditMessage(`Probe failed: ${String(err?.message || err)}`);
                }
              }
            } : null}
            onDelete={() => onDeleteLogged(item.folder_name, item.id)}
            {onPersonClick}
            {onSaveTags}
            {onOpenMovie}
            {onWatchStatus}
          />
          {/if}
        {/each}
      </div>
    {:else}
      <p class="empty-note">None found — everything looks complete.</p>
    {/if}
  </section>
{/if}

{#if showBulkForm}
  <BulkWantedModal
    {databaseEntries}
    {diskFolders}
    {onWatchStatus}
    onClose={onToggleBulk}
    onComplete={async (count) => {
      await onAudit?.(count);
      await refreshAuditExtras();
    }}
  />
{/if}

{#if importQueue.length > 0}
  <section class="staged-section">
    <div class="section-bar">
      <h2>Staged Import <span class="count">({importQueue.filter(item => !item.successMessage).length})</span></h2>
      <button class="btn-text" on:click={onClearImport}>Close</button>
    </div>
    {#each importQueue as item (item.key)}
      {#if item.successMessage}
        <div class="success-banner" role="status" aria-live="polite">{item.successMessage}</div>
      {:else}
        <MovieCard
          {item}
          {databaseEntries}
          bind:data={inputs[item.key]}
          buttonLabel={item.isDirectory ? 'Move, Rename & Log' : 'Pack & Log'}
          loading={Reflect.get(loadingLookup, item.key)}
          results={Reflect.get(searchResults, item.key)}
          onLookup={() => onLookup(item.key)}
          onLookupMore={(nextLimit) => onLookupMore?.(item.key, nextLimit)}
          onRemove={() => onRemoveImport?.(item.key)}
          onWikiLookup={() => onWikiLookup(item.key)}
          onSelect={(m) => onSelect(item.key, m)}
          onSave={() => onSave(item)}
          error={Reflect.get(saveErrors, item.key) || ''}
          {onPersonClick}
        />
      {/if}
    {/each}
  </section>
{/if}

{#if !showBulkForm && importQueue.length === 0 && !activeHealthFilter}
<div class="two-col">
  <section>
    <div class="section-bar"><h2>Unlogged on Drive <span class="count">({orphans.length})</span></h2></div>
    {#each orphans as folder (`root:${folder}`)}
      <MovieCard
        item={{ key: `root:${folder}`, name: folder, isDirectory: true, sourcePath: `${orphanRoots[folder] || MEDIA_ROOT}/${folder}`, files: inputs[`root:${folder}`]?.files || [] }}
        {databaseEntries}
        bind:data={inputs[`root:${folder}`]}
        loading={Reflect.get(loadingLookup, `root:${folder}`)}
        results={Reflect.get(searchResults, `root:${folder}`)}
        onLookup={() => onLookup(`root:${folder}`)}
        onLookupMore={(nextLimit) => onLookupMore?.(`root:${folder}`, nextLimit)}
        onWikiLookup={() => onWikiLookup(`root:${folder}`)}
        onSelect={(m) => onSelect(`root:${folder}`, m)}
        onSave={() => onSave({ key: `root:${folder}`, name: folder, isDirectory: true, sourcePath: `${orphanRoots[folder] || MEDIA_ROOT}/${folder}`, files: inputs[`root:${folder}`]?.files || [] })}
        error={Reflect.get(saveErrors, `root:${folder}`) || ''}
        {onPersonClick}
      />
    {/each}
    {#if orphans.length === 0}
      <p class="empty-note">All folders on drive are accounted for.</p>
    {/if}
  </section>

  <section>
    <div class="section-bar"><h2>Missing <span class="count">({missingEntries.length})</span></h2></div>
    {#each missingEntries as item (item.id || item.folder_name)}
      <LoggedCard
        {item}
        auditIconTitle={true}
        onDrive={false}
        results={Reflect.get(searchResults, `db:${item.folder_name}`)}
        onLookup={(t, y, d, m) => onLookup(`db:${item.folder_name}`, t, y, d, m)}
        onWikiLookup={(t, y, d) => onWikiLookup?.(`db:${item.folder_name}`, t, y, d)}
        onSelect={(m) => onUpdateLogged(item.folder_name, m)}
        onDelete={() => onDeleteLogged(item.folder_name)}
        {onPersonClick}
        {onSaveTags}
        {onOpenMovie}
        {onWatchStatus}
      />
    {:else}
      <p class="empty-note">No missing titles.</p>
    {/each}
  </section>
</div>
{/if}

{#if !showBulkForm && importQueue.length === 0 && !activeHealthFilter}
<section class="activity-log-section">
  <div class="section-bar" style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px;">
    <h2>Recent Activity <span class="count">({filteredActivityEntries.length}{filteredActivityEntries.length !== activityEntries.length ? ` of ${activityEntries.length}` : ''})</span></h2>
    <div class="controls" style="display: flex; flex-wrap: wrap; align-items: center; gap: 6px;">
      <input
        type="search"
        class="search-input"
        style="height: 28px; min-width: 170px; font-size: 0.82rem;"
        placeholder="Search title or detail…"
        aria-label="Search activity log by title"
        bind:value={activitySearchQuery}
      />
      <select
        aria-label="Filter by activity type"
        bind:value={activityTypeFilter}
        style="height: 28px; padding: 0 8px; font-size: 0.82rem; border: 1px solid #b8b4a6; background: #fff; color: #111;"
      >
        <option value="all">All activity types</option>
        {#each activityTypes as actType}
          <option value={actType}>{actType}</option>
        {/each}
      </select>
      <input
        type="date"
        aria-label="Filter by date"
        bind:value={activityDateFilter}
        style="height: 28px; padding: 0 8px; font-size: 0.82rem; border: 1px solid #b8b4a6; background: #fff; color: #111;"
      />
      {#if activitySearchQuery || activityTypeFilter !== 'all' || activityDateFilter}
        <button
          type="button"
          class="btn btn-sm"
          on:click={() => { activitySearchQuery = ''; activityTypeFilter = 'all'; activityDateFilter = ''; }}
        >Clear</button>
      {/if}
    </div>
  </div>
  {#if filteredActivityEntries.length > 0}
    <div class="activity-log-list">
      {#each filteredActivityEntries as log (log.id)}
        {@const matchedEntry = findLogEntry(log.title)}
        <div class="activity-log-row">
          <span class="mono activity-time">{log.created_at}</span>
          <span class="tag" class:tag-wanted={log.action.startsWith('Added')} class:tag-missing={log.action === 'Removed'}>{log.action}</span>
          {#if matchedEntry && onOpenMovie}
            {@const iconColor = getAuditWatchColor(matchedEntry)}
            <button
              type="button"
              class="icon-btn"
              style="color: {iconColor}; border-color: {iconColor}; flex-shrink: 0;"
              title={getAuditDetailTooltip(matchedEntry)}
              aria-label={getAuditDetailTooltip(matchedEntry)}
              on:click={() => onOpenMovie(matchedEntry)}
            >
              <Icon name={matchedEntry.media_type === 'audio' ? 'disc' : matchedEntry.media_type === 'tv' ? 'tv' : (isAdultEntry(matchedEntry) ? 'adult' : 'movie')} size={13} />
            </button>
            <button
              type="button"
              class="title-link-btn activity-title"
              title={getAuditDetailTooltip(matchedEntry)}
              on:click={() => onOpenMovie(matchedEntry)}
            >{log.title}</button>
            {#if matchedEntry.year}
              <span class="mono">({matchedEntry.year})</span>
            {/if}
          {:else}
            <span style="display: inline-block; width: 24px; flex-shrink: 0;"></span>
            <span class="activity-title">{log.title}</span>
          {/if}
          {#if log.detail}
            <span style="color: #666; font-style: normal;">{String(log.detail || '').replace(/^\((.*)\)$/, '$1').replace(/\s+\((host|client)\)$/i, ' · $1')}</span>
          {/if}
          {#if log.undo_payload && onUndoActivity}
            <button
              type="button"
              class="btn btn-sm"
              disabled={undoingActivityId !== null}
              on:click={() => undoLogEntry(log)}
            >{undoingActivityId === log.id ? 'Undoing…' : 'Undo'}</button>
          {/if}
          {#if undoErrors[log.id]}
            <span class="muted" role="alert">{undoErrors[log.id]}</span>
          {/if}
        </div>
      {/each}
    </div>
    <div style="margin-top: 10px; display: flex; align-items: center; gap: 10px;">
      {#if activityEntries.length >= activityLimit}
        <button type="button" class="btn btn-sm" on:click={() => { activityLimit += 60; refreshAuditExtras(); }}>
          Show older entries
        </button>
      {:else}
        <span class="muted">Showing all {activityEntries.length} entries</span>
      {/if}
    </div>
  {:else}
    <p class="empty-note">No recent library changes recorded yet.</p>
  {/if}
</section>
{/if}
