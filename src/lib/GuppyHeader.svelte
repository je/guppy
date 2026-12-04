<script>
  import { GUPPY_CONFIG } from './guppyConfig.js';
  let copiedWebUrl = false;
  function copyWebUrl() {
    navigator.clipboard?.writeText(GUPPY_CONFIG.webUrl).catch(() => {});
    copiedWebUrl = true;
    setTimeout(() => { copiedWebUrl = false; }, 1800);
  }
  import { autoGrow } from '$lib/autoGrow.js';
  export let viewMode = 'collection';
  export let isRemote = true;
  export let connStatus = { mode: 'checking', serverUrl: '', serverOk: false, driveMounted: false };
  export let mountingDrive = false;
  export let refreshingConnection = false;
  export let activeBackfillText = '';
  export let watchFilter = 'all';
  export let personTotalCount = null;
  export let personStatusFilter = 'all';
  export let listedCount = 0;
  export let unwatchedCount = 0;
  export let unfinishedCount = 0;
  export let likedCount = 0;
  export let hatedCount = 0;
  export let showBulkForm = false;
  export let showHelp = false;
  export let importQueue = [];
  export let activeAuditHealthFilter = '';
  export let personQuery = '';

  export let onMountDrive;
  export let onRefresh;
  export let onSwitchAudit;
  export let onReturnCatalog;
  export let onWatchFilter;
  export let onFileLibrary;
  export let onStatistics = () => {};
  export let onPickImport;
  export let onToggleBulk;
  export let onToggleHelp = () => {};
  export let onUniversalSearch;
</script>

<div class="conn-bar g-st-6a0b66" style="display: flex; align-items: center; gap: 8px; padding: 4px 0; margin-bottom: 0; width: 100%;">
  <span style="display: inline-flex; align-items: center; gap: 5px;">
    {#if connStatus.mode === 'remote'}
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-label="Remote"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>
      <strong style="color: {connStatus.serverOk ? '#2b7a3d' : '#9e2a2b'};">{connStatus.serverOk ? 'Remote' : 'Unreachable'}</strong>
    {:else if connStatus.mode === 'host'}
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-label="Local"><line x1="22" y1="12" x2="2" y2="12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/><line x1="6" y1="16" x2="6.01" y2="16"/><line x1="10" y1="16" x2="10.01" y2="16"/></svg>
      <strong style="color: {connStatus.driveMounted ? '#2b7a3d' : '#9e2a2b'};">{connStatus.driveMounted ? 'Local' : 'Not Mounted'}</strong>
    {:else}
      <strong>Checking…</strong>
    {/if}
  </span>

  <span>·</span>
  <button type="button" class="person-link mono" style="font-weight: 600; color: {connStatus.serverOk ? '#2b7a3d' : '#8a8578'};" on:click={copyWebUrl} title="Click to copy web address ({GUPPY_CONFIG.webUrl})">
    {copiedWebUrl ? 'Copied!' : GUPPY_CONFIG.webUrl}
  </button>

  {#if !connStatus.driveMounted}
    <button type="button" class="btn-secondary g-st-ab0b11" disabled={mountingDrive} on:click={onMountDrive}>{mountingDrive ? 'Mounting…' : 'Mount Drive'}</button>
  {/if}

  <button type="button" class="icon-btn" disabled={refreshingConnection} aria-busy={refreshingConnection} title={refreshingConnection ? 'Refreshing connection and drive status…' : 'Recheck connection & drive status'} aria-label={refreshingConnection ? 'Refreshing connection' : 'Recheck'} on:click={onRefresh}>
    <svg class:spin={refreshingConnection} width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>
  </button>
</div>

<header class="app-header" style="padding-top: 8px;">
  {#if !(viewMode === 'collection' && isRemote)}
  <div class="header-left" style="margin: 0; padding: 0;">
    {#if viewMode === 'collection'}
      <button
        type="button"
        class="icon-btn"
        style="width: {activeBackfillText ? 'auto' : '16px'}; height: 24px; padding: 0; margin: 0; justify-content: flex-start; gap: 5px;"
        on:click={onSwitchAudit}
        title={activeBackfillText ? `Catalog · Audit running: ${activeBackfillText}` : 'Catalog (Switch to Audit & Import)'}
        aria-label="Switch to Audit and Import"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/></svg>
        {#if activeBackfillText}<span class="mono muted" style="font-size: 0.74rem; white-space: nowrap;">{activeBackfillText}</span>{/if}
      </button>
    {:else}
      <button
        type="button"
        class="icon-btn"
        style="width: 16px; height: 24px; padding: 0; margin: 0; justify-content: flex-start;"
        on:click={onReturnCatalog}
        title="Audit & Import (Return to Catalog)"
        aria-label="Return to Catalog"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="m9 14 2 2 4-4"/></svg>
      </button>
    {/if}
  </div>
  {/if}

  <div class="header-mid">
    {#if viewMode !== 'split'}
      <h2 class="watch-status-bar g-st-1c244e" style="display: inline; gap: 0; color: #111;">{#if viewMode === 'person' && personTotalCount !== null}<a href="#total" class="status-filter-link" class:active={personStatusFilter === 'all' && watchFilter === 'all'} style="color: #111; font-weight: {personStatusFilter === 'all' && watchFilter === 'all' ? 800 : 400};" on:click|preventDefault={() => onWatchFilter('person_total')}>{personTotalCount} Total</a>,{' '}{/if}<a href="#listed" class="status-filter-link" class:active={viewMode === 'person' ? (personStatusFilter === 'listed' && watchFilter === 'all') : (viewMode === 'collection' && watchFilter === 'all')} style="color: #111; font-weight: {(viewMode === 'person' ? (personStatusFilter === 'listed' && watchFilter === 'all') : (viewMode === 'collection' && watchFilter === 'all')) ? 800 : 400};" on:click|preventDefault={() => onWatchFilter('all')}>{listedCount} Listed</a>, <a href="#unseen" class="status-filter-link" class:active={(viewMode === 'collection' || viewMode === 'person') && watchFilter === 'unseen'} style="color: #111; font-weight: {(viewMode === 'collection' || viewMode === 'person') && watchFilter === 'unseen' ? 800 : 400};" on:click|preventDefault={() => onWatchFilter('unseen')}>{unwatchedCount} Unseen</a>, <a href="#liked" class="status-filter-link" class:active={(viewMode === 'collection' || viewMode === 'person') && watchFilter === 'liked'} style="color: #111; font-weight: {(viewMode === 'collection' || viewMode === 'person') && watchFilter === 'liked' ? 800 : 400};" on:click|preventDefault={() => onWatchFilter('liked')}>{likedCount} Liked</a>, <a href="#hated" class="status-filter-link" class:active={(viewMode === 'collection' || viewMode === 'person') && watchFilter === 'disliked'} style="color: #111; font-weight: {(viewMode === 'collection' || viewMode === 'person') && watchFilter === 'disliked' ? 800 : 400};" on:click|preventDefault={() => onWatchFilter('disliked')}>{hatedCount} Hated</a>, and <a href="#unfinished" class="status-filter-link" class:active={(viewMode === 'collection' || viewMode === 'person') && watchFilter === 'unfinished'} style="color: #111; font-weight: {(viewMode === 'collection' || viewMode === 'person') && watchFilter === 'unfinished' ? 800 : 400};" on:click|preventDefault={() => onWatchFilter('unfinished')}>{unfinishedCount} Unfinished</a></h2>
    {:else if viewMode === 'split' && !isRemote}
      <button type="button" class="{!showBulkForm && !showHelp && importQueue.length === 0 && !activeAuditHealthFilter ? 'btn-primary' : 'btn-secondary'} g-st-678404" on:click={onFileLibrary}>
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18"/><path d="M3 15h18"/></svg>
        <span>{activeBackfillText ? `Audit (${activeBackfillText})` : 'Audit'}</span>
      </button>
      <button type="button" class="{!showBulkForm && importQueue.length === 0 && activeAuditHealthFilter === 'stats' ? 'btn-primary' : 'btn-secondary'} g-st-678404" on:click={onStatistics}>
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>
        <span>Statistics</span>
      </button>
      <button type="button" class="{importQueue.length > 0 ? 'btn-primary' : 'btn-secondary'} g-st-678404" on:click={onPickImport}>
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>
        <span>Import Folder</span>
      </button>
      <button type="button" class="{showBulkForm ? 'btn-primary' : 'btn-secondary'} g-st-678404" on:click={onToggleBulk}>
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
        <span>Add Titles</span>
      </button>
      <button type="button" class="{showHelp ? 'btn-primary' : 'btn-secondary'} g-st-678404" on:click={onToggleHelp}>
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
        <span>Help</span>
      </button>
    {/if}
  </div>

  <div class="header-right">
    <form class="person-search" on:submit|preventDefault={() => { const q = e.currentTarget?.value || personQuery; personQuery = ''; onUniversalSearch(q); }}>
      <textarea bind:value={personQuery} rows="1" placeholder="name (year-year) [keywords]" aria-label="Universal search" use:autoGrow={personQuery} style="resize: none; overflow: hidden; min-height: 30px !important; line-height: 1.3; padding: 5px 8px; box-sizing: border-box;"
        on:keydown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); const q = personQuery; personQuery = ''; onUniversalSearch(q); } }}>
      </textarea>
    </form>
  </div>
</header>
