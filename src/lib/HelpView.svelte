<section class="staged-section">
  <div class="section-bar">
    <h2>Guppy Help &amp; Reference</h2>
  </div>
  <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 20px; align-items: start;">
    <div style="border: 1px solid #e2ddd2; padding: 14px 16px; background: #fffdf7;">
      <h3 style="margin: 0 0 8px; font-size: 0.95rem;">Catalog Filter &amp; Universal Search Syntax</h3>
      <ul style="margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 6px; font-size: 0.88rem; line-height: 1.45;">
        <li><strong>Plain text</strong> (e.g. <code>sherri smith</code>): When no year or bracketed keywords are included, searches <strong>title OR person</strong> (title, director, cast in Catalog; people, movies, and TV in Universal Search).</li>
        <li><strong>Year or range</strong>: <code>(1971)</code>, <code>(1970-1971)</code>, or <code>1970-1971</code> filters by release year.</li>
        <li><strong>Tags &amp; keywords</strong>: <code>[noir]</code> or <code>[noir, french]</code> requires <strong>all</strong> listed tags/keywords (matching personal tags, TMDb keywords, and genres).</li>
        <li><strong>Constrained text</strong>: Combining text with a year or <code>[keyword]</code> (e.g. <code>some (1970-1975) [adult]</code>) treats text as <strong>title-only</strong>.</li>
        <li><strong>Standalone constraints</strong>: <code>[noir, slasher]</code>, <code>(1970-1971)</code>, or <code>(1970-1971) [adult]</code> alone returns all matching titles.</li>
        <li><strong>Multi-tag browsing</strong>: Clicking multiple tags in <strong>Statistics</strong> combines them into <code>[tag1, tag2]</code> with removable pills above the Catalog grid.</li>
      </ul>
    </div>
    <div style="border: 1px solid #e2ddd2; padding: 14px 16px; background: #fffdf7;">
      <h3 style="margin: 0 0 8px; font-size: 0.95rem;">Header Status Dots &amp; Safe/Adult Mode</h3>
      <ul style="margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 6px; font-size: 0.88rem; line-height: 1.45;">
        <li><strong>Hollow circle</strong>: <em>Unwatched</em> filter active (default Catalog view).</li>
        <li><strong>Solid black dot</strong>: <em>Listed</em> (all statuses) or non-Catalog view.</li>
        <li><strong>Grey dot</strong>: <em>Unfinished</em> titles.</li>
        <li><strong>Green dot</strong>: <em>Liked</em> titles.</li>
        <li><strong>Red dot</strong>: <em>Hated</em> titles.</li>
        <li><strong>Double ring (Host Mac only)</strong>: Press and hold the top-left dot to toggle <strong>Adult mode</strong>. Typing or clicking <code>[adult]</code> in Safe mode previews adult titles temporarily without flipping the toggle.</li>
      </ul>
    </div>
    <div style="border: 1px solid #e2ddd2; padding: 14px 16px; background: #fffdf7;">
      <h3 style="margin: 0 0 8px; font-size: 0.95rem;">Sort Controls, Layouts &amp; Metadata</h3>
      <ul style="margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 6px; font-size: 0.88rem; line-height: 1.45;">
        <li><strong>Shuffle icon</strong>: Randomizes catalog order (click again to reshuffle).</li>
        <li><strong>Clock icon (Availability)</strong>: Sorts by most recently added to your file library (<code>collected_at</code>).</li>
        <li><strong>Calendar icon (Release Date)</strong>: Sorts newest-to-oldest by release year.</li>
        <li><strong>Layout icons</strong>: Switch between <em>Compact list</em>, <em>Cards with summaries</em>, and <em>Poster wall</em>.</li>
        <li><strong>Personal Tags vs. TMDb Keywords</strong>: Personal <code>Tags</code> and <code>Clips</code> stay separate from fetched <code>TMDb Keywords</code> and <code>Genres</code>.</li>
      </ul>
    </div>
    <div style="border: 1px solid #e2ddd2; padding: 14px 16px; background: #fffdf7;">
      <h3 style="margin: 0 0 8px; font-size: 0.95rem;">Audit, Statistics &amp; LAN Sync</h3>
      <ul style="margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 6px; font-size: 0.88rem; line-height: 1.45;">
        <li><strong>Audit</strong>: Checks <em>Missing Metafiles</em>, <em>Unknown Quality</em>, <em>Unmatched</em> IMDb IDs, <em>Missing Episodes</em>, and <em>Missing Keywords</em> (recording <code>tmdb_synced_at</code>).</li>
        <li><strong>Statistics</strong>: Shows counts for personal <em>Tags</em>, <em>TMDb Keywords</em>, <em>Top Directors</em>, <em>Top Cast</em>, and <em>Release Years</em>—click any item to filter the Catalog.</li>
        <li><strong>Import Folder &amp; Add Titles</strong>: Stage local folders/files or bulk-add Wanted titles with TMDb/Wikidata lookup.</li>
        <li><strong>Host &amp; Client Sync</strong>: The top bar shows server sharing/connection status and whether the media drive is <em>Local</em>, <em>Remote</em>, or <em>Not Mounted</em>.</li>
      </ul>
    </div>
  </div>
</section>
