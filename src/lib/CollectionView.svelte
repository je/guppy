<script>
  import { onDestroy } from 'svelte';
  import LoggedCard from '$lib/LoggedCard.svelte';
  import Icon from '$lib/Icon.svelte';
  import { fuzzyTextIncludes } from '$lib/guppyStore.js';
  import { autoGrow } from '$lib/autoGrow.js';

  export let databaseEntries = [];
  export let diskFolders = [];
  export let searchResults = {};
  export let onLookup;
  export let onWikiLookup;
  export let onSelect;
  export let onDelete;
  export let onPersonClick;
  export let onSaveTags;
  export let onProbeQuality = null;
  let probeNotes = {};
  let probingQuality = false;
  let probeStatusNote = '';
  export let onWatchStatus;
  export let onOpenMovie;
  export let typeFilter = 'all';
  export let searchFilter = '';
  export let collectionFilter = 'collected';

  export let layoutMode = 'cards';
  export let sortBy = 'shuffle';
  export let shuffleSeed = Math.random();
  function seededWeight(str, seed) {
    let h = Math.floor(seed * 2147483647) || 1;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) {
      h = Math.imul(h ^ s.charCodeAt(i), 2654435761);
    }
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  }
  export let visibleLimit = 60;
  let sentinelEl = null;
  let observer = null;

  $: filterKey = `${typeFilter}|${collectionFilter}|${searchFilter}|${sortBy}|${layoutMode}`;
  let prevFilterKey = filterKey;
  $: if (filterKey !== prevFilterKey) {
    prevFilterKey = filterKey;
    visibleLimit = 60;
  }

  $: displayedEntries = sortedEntries.slice(0, visibleLimit);

  $: if (sentinelEl) {
    if (observer) observer.disconnect();
    observer = new IntersectionObserver((entries) => {
      if (entries.some(e => e.isIntersecting) && visibleLimit < sortedEntries.length) {
        visibleLimit += 60;
      }
    }, { rootMargin: '600px' });
    observer.observe(sentinelEl);
  }

  onDestroy(() => {
    if (observer) observer.disconnect();
  });

  $: wantedCount = databaseEntries.filter(i => i.status === 'wanted').length;
  $: collectedCount = databaseEntries.length - wantedCount;

  function matchesBaseFilters(item, tFilter, cFilter, qText) {
    if (tFilter === 'movie' && (item.media_type || 'movie') !== 'movie') return false;
    if (tFilter === 'tv' && item.media_type !== 'tv') return false;
    if (cFilter === 'collected' && item.status === 'wanted') return false;
    if (cFilter === 'wanted' && item.status !== 'wanted') return false;

    let remaining = String(qText || '').toLowerCase().trim();
    if (!remaining) return true;

    // 1. Extract bracketed tag sets: [tag1, tag2, ...] (requires ALL listed tags)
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

    // 2. Extract year range (1970-1980) / 1972-1973 or single parenthesized year (1971)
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

    // 3. Remaining text: if year/range or [keywords] are present, match title only; otherwise match title OR person (title, director, cast_list)
    const textQuery = remaining.replace(/\s+/g, ' ').trim();
    if (!textQuery) return true;

    const hasStructuredConstraint = requiredTags.length > 0 || (yearMin !== null && yearMax !== null);
    if (hasStructuredConstraint) {
      let altText = '';
      if (item.detail_json && item.detail_json.includes('altTitles')) {
        try { altText = (JSON.parse(item.detail_json).altTitles || []).map(a => a.title).join(', '); } catch (_) {}
      }
      return fuzzyTextIncludes(item.title, textQuery) || (altText && fuzzyTextIncludes(altText, textQuery));
    }

    let epGuestText = '';
    if (item.episodes_json && item.episodes_json.includes('guest_stars')) {
      try {
        const eps = JSON.parse(item.episodes_json);
        epGuestText = eps.flatMap(ep => (ep.guest_stars || []).map(g => g.name)).join(', ');
      } catch (_) {}
    }
    return [
      item.title,
      item.director,
      item.cast_list,
      epGuestText
    ].some(v => fuzzyTextIncludes(v, textQuery));
  }

  $: activeFilterTags = (() => {
    const out = [];
    String(searchFilter || '').replace(/\[([^\]]+)\]/g, (_, inner) => {
      inner.split(',').map(s => s.trim()).filter(Boolean).forEach(t => out.push(t));
      return '';
    });
    return out;
  })();

  function removeFilterTag(tagToRemove) {
    const lowerTarget = String(tagToRemove || '').toLowerCase();
    const remainingTags = activeFilterTags.filter(t => t.toLowerCase() !== lowerTarget);
    const stripped = String(searchFilter || '').replace(/\[([^\]]+)\]/g, ' ').replace(/\s+/g, ' ').trim();
    const nextBracket = remainingTags.length > 0 ? `[${remainingTags.join(', ')}]` : '';
    searchFilter = [stripped, nextBracket].filter(Boolean).join(' ');
  }

  $: filtered = databaseEntries.filter(item =>
    matchesBaseFilters(item, typeFilter, collectionFilter, searchFilter)
  );

  $: sortedEntries = [...filtered].sort((a, b) => {
    if (sortBy === 'shuffle') {
      return seededWeight(String(a.id ?? a.folder_name ?? a.title), shuffleSeed) - seededWeight(String(b.id ?? b.folder_name ?? b.title), shuffleSeed);
    }
    if (sortBy === 'title') {
      return (a.title || a.folder_name || '').localeCompare(b.title || b.folder_name || '');
    }
    if (sortBy === 'year_desc') {
      return (Number(b.year) || 0) - (Number(a.year) || 0) || (a.title || '').localeCompare(b.title || '');
    }
    if (sortBy === 'year_asc') {
      return (Number(a.year) || 9999) - (Number(b.year) || 9999) || (a.title || '').localeCompare(b.title || '');
    }
    const ca = String(a.collected_at || '');
    const cb = String(b.collected_at || '');
    if (ca !== cb) return cb.localeCompare(ca);
    return (Number(b.id) || 0) - (Number(a.id) || 0);
  });
</script>

<section class="collection-section">
  <div class="section-bar">
    <div class="controls">
      <div class="filter-tabs">
        <button type="button" class:active={typeFilter === 'all'} on:click={() => typeFilter = 'all'}>
          <span>All</span>
        </button>
        <button type="button" class:active={typeFilter === 'movie'} on:click={() => typeFilter = 'movie'}>
          <Icon name="movie" size={12} />
          <span>Movies</span>
        </button>
        <button type="button" class:active={typeFilter === 'tv'} on:click={() => typeFilter = 'tv'}>
          <Icon name="tv" size={12} />
          <span>TV</span>
        </button>
      </div>

      <div class="filter-tabs">
        <button type="button" class:active={collectionFilter === 'all'} on:click={() => collectionFilter = 'all'}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>
          <span>All</span>
        </button>
        <button type="button" class:active={collectionFilter === 'collected'} on:click={() => collectionFilter = 'collected'}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
          <span>Collected</span>
        </button>
        <button type="button" class:active={collectionFilter === 'wanted'} on:click={() => collectionFilter = 'wanted'}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
          <span>Not Available</span>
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

      <textarea rows="1" class="search-input" use:autoGrow={searchFilter} placeholder="Filter title, director, cast, tags, clips…" bind:value={searchFilter} on:click={() => { if (searchFilter) searchFilter = ''; }} on:keydown={(e) => { if (e.key === 'Enter' && !e.shiftKey) e.preventDefault(); }} style="resize: none; overflow: hidden; min-height: 30px; line-height: 1.3; padding: 5px 8px; box-sizing: border-box;"></textarea>
    </div>
  </div>

  {#if activeFilterTags.length > 0}
    <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-bottom: 10px;">
      <span class="muted" style="font-size: 0.8rem;">Active tags:</span>
      {#each activeFilterTags as tag}
        <button
          type="button"
          class="tax-pill"
          style="cursor: pointer;"
          on:click={() => removeFilterTag(tag)}
          title="Remove tag filter {tag}"
        >{tag} ×</button>
      {/each}
      {#if activeFilterTags.length > 1}
        <button
          type="button"
          class="btn-text"
          style="font-size: 0.78rem;"
          on:click={() => { searchFilter = String(searchFilter || '').replace(/\[([^\]]+)\]/g, ' ').replace(/\s+/g, ' ').trim(); }}
        >Clear tags</button>
      {/if}
    </div>
  {/if}

  <div class:grid-3={layoutMode === 'cards' || layoutMode === 'compact'} class:poster-wall={layoutMode === 'posters'}>
    {#each displayedEntries as item (item.id ?? item.folder_name)}
      <LoggedCard
        {item}
        layout={layoutMode}
        onDrive={diskFolders.includes(item.folder_name)}
        results={Reflect.get(searchResults, `db:${item.folder_name}`)}
        onLookup={(t, y, d, m) => onLookup(`db:${item.folder_name}`, t, y, d, m)}
        onWikiLookup={(t, y, d) => onWikiLookup?.(`db:${item.folder_name}`, t, y, d)}
        onSelect={(m) => onSelect(item.folder_name, m)}
        onDelete={() => onDelete(item.folder_name)}
        statusNote={Reflect.get(probeNotes, item.folder_name) || ''}
        onProbeQuality={onProbeQuality ? async (entry) => {
          try {
            const res = await onProbeQuality(entry);
            const msg = res?.renameSkippedExists
              ? `Skipped: folder "${res.candidateFolder}" already exists`
              : res?.quality
                ? `Probed: ${res.quality}${res.width && res.height ? ` (${res.width}×${res.height})` : ''}`
                : 'Could not read video dimensions';
            probeNotes = { ...probeNotes, [entry.folder_name]: msg };
            setTimeout(() => {
              const next = { ...probeNotes };
              delete next[entry.folder_name];
              probeNotes = next;
            }, 4000);
          } catch (err) {
            probeNotes = { ...probeNotes, [entry.folder_name]: `Probe failed: ${String(err?.message || err)}` };
          }
        } : null}
        {onPersonClick}
        onTagClick={(t) => searchFilter = `[${t}]`}
        {onSaveTags}
        {onWatchStatus}
        {onOpenMovie}
      />
    {/each}
  </div>
  {#if visibleLimit < sortedEntries.length}
    <div bind:this={sentinelEl} style="display:flex;justify-content:center;gap:10px;padding:18px 0;">
      <button type="button" class="btn btn-sm" on:click={() => visibleLimit += 120}>
        Load more ({displayedEntries.length} of {sortedEntries.length})
      </button>
      <button type="button" class="btn btn-sm" on:click={() => visibleLimit = sortedEntries.length}>
        Show all ({sortedEntries.length})
      </button>
    </div>
  {/if}
</section>
