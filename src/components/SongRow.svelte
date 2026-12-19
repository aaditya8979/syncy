<script>
  import { createEventDispatcher } from 'svelte';
  import { playing, currentSong, addToQueue, playNow, playNext, startRadio } from '$lib/stores/player.js';
  import { liked, playlists, showToast, addSongToPlaylist, toggleLike, page, navigateTo, downloadTrack, downloads, shareItem } from '$lib/stores/app.js';
  import { searchState } from '$lib/stores/search.js';
  import { portal } from '$lib/utils/portal.js';
  import Icon from './Icon.svelte';

  export let song;
  export let index       = null;
  export let context     = 'default'; // 'queue' | 'default'
  export let compact     = false;
  export let canMoveUp   = false;
  export let canMoveDown = false;

  const D = createEventDispatcher();
  let sheetMode = null; // null | 'options' | 'playlist'
  let addingToPl = false;
  let pressTimer = null;
  let didLongPress = false;
  let pressing = false;
  let startX = 0;
  let startY = 0;
  let swipeX = 0;
  let swiping = false;

  $: thumbSrc     = song?.coverUrl || song?.art || '';
  $: active       = $currentSong?.id != null && String($currentSong.id) === String(song.id);
  $: isPlay       = active && $playing;
  $: isLiked      = $liked.some(s => String(s.id) === String(song.id));
  $: isDownloaded = String(song.id) in $downloads || song.id in $downloads;
  const fmt       = s => (s > 0 ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '');

  function closeSheet() {
    sheetMode = null;
  }

  function openMovieAlbum() {
    closeSheet();
    if (song.albumId) {
      navigateTo('collection', song.albumId, 'albums');
    } else if (song.album) {
      searchState.update(s => ({ ...s, q: song.album, lastFetchedQuery: '' }));
      navigateTo('search');
    }
  }

  // ── Advanced Gesture: Tap = Queue/Play, Long Press = Play Now, Swipe Right = Queue ──
  function handlePointerDown(e) {
    didLongPress = false;
    pressing = true;
    swiping = false;
    swipeX = 0;
    startX = e.clientX ?? 0;
    startY = e.clientY ?? 0;
    pressTimer = setTimeout(() => {
      if (swiping) return;
      didLongPress = true;
      pressing = false;
      playNow(song);
      page.set('player');
      showToast(`Playing "${song.title}"`);
      if (navigator.vibrate) navigator.vibrate(30);
    }, 500);
  }

  function handlePointerMove(e) {
    if (!pressing) return;
    const dx = (e.clientX ?? 0) - startX;
    const dy = (e.clientY ?? 0) - startY;
    if (!swiping && Math.abs(dy) > 12) {
      clearTimeout(pressTimer);
      pressing = false;
      return;
    }
    if (dx > 16 && dx > Math.abs(dy) * 1.5) {
      swiping = true;
      clearTimeout(pressTimer);
      swipeX = Math.min(64, dx - 12);
    }
  }

  function handlePointerUp() {
    clearTimeout(pressTimer);
    pressing = false;
    if (swiping) {
      const triggered = swipeX >= 40;
      swipeX = 0;
      swiping = false;
      if (triggered) {
        addToQueue(song);
        showToast(`Queued "${song.title}"`);
        if (navigator.vibrate) navigator.vibrate(15);
      }
      return;
    }
    if (didLongPress) { didLongPress = false; return; }
    if (context === 'queue') {
      D('play', song);
    } else {
      addToQueue(song);
      showToast(`"${song.title}" added to queue`);
    }
  }

  function handlePointerLeave() {
    clearTimeout(pressTimer);
    pressing = false;
    swipeX = 0;
    swiping = false;
  }

  async function handleAddToPL(pid) {
    if (addingToPl) return;
    addingToPl = true;
    const success = await addSongToPlaylist(pid, song);
    addingToPl = false;
    closeSheet();
    if (success) {
      showToast('Added to playlist');
    } else {
      showToast('Already in playlist or could not add');
    }
  }
</script>

<div class="song-row" class:active class:pressing class:pl-open={!!sheetMode} role="button" tabindex="0"
  style={swipeX > 0 ? `transform: translateX(${swipeX}px); background: rgba(245, 158, 11, 0.08);` : ''}
  on:pointerdown={handlePointerDown}
  on:pointermove={handlePointerMove}
  on:pointerup={handlePointerUp}
  on:pointercancel={handlePointerLeave}
  on:pointerleave={handlePointerLeave}
  on:contextmenu|preventDefault
  on:keydown={e => e.key === 'Enter' && D('play', song)}
>
  <!-- Left index (Desktop only — hidden cleanly on mobile so titles have max room) -->
  <div class="sr-idx">
    {#if isPlay}
      <div class="eq">
        <div class="eq-bar" style="--d:.42s;--delay:0s"></div>
        <div class="eq-bar" style="--d:.38s;--delay:.07s"></div>
        <div class="eq-bar" style="--d:.48s;--delay:.14s"></div>
      </div>
    {:else if index !== null}
      <span class="sr-num">{index}</span>
    {:else}
      <Icon name="music" size={13} />
    {/if}
  </div>

  <!-- Thumbnail (+ compact playing badge overlay on mobile) -->
  <div class="s-thumb-wrap">
    {#if thumbSrc}
      <img src={thumbSrc} alt="" class="s-thumb" loading="lazy" />
    {:else}
      <div class="s-thumb">
        <Icon name="music" size={16} />
      </div>
    {/if}
    {#if isPlay}
      <div class="mob-playing-dot" aria-hidden="true">
        <div class="eq">
          <div class="eq-bar" style="--d:.42s;--delay:0s"></div>
          <div class="eq-bar" style="--d:.38s;--delay:.07s"></div>
          <div class="eq-bar" style="--d:.48s;--delay:.14s"></div>
        </div>
      </div>
    {/if}
  </div>

  <!-- Clean Title + Artist (never squished on mobile, no movie clutter in playlists) -->
  <div class="s-meta">
    <div class="s-title" class:on={active}>{song.title}</div>
    <div class="s-artist">
      {#if isDownloaded}
        <span class="st-badge dl" title="Saved offline" aria-label="Saved offline">
          <Icon name="check" size={9} />
        </span>
      {/if}
      {#if isLiked}
        <span class="st-badge fav" title="Liked" aria-label="Liked">
          <Icon name="heart" size={10} filled={true} />
        </span>
      {/if}
      <span class="s-artist-name">{song.artist}</span>
      {#if song.source}
        <span class="src-pill {song.source}">{song.source}</span>
      {/if}
    </div>
  </div>

  {#if !compact && song.duration > 0}
    <span class="s-dur">{fmt(song.duration)}</span>
  {/if}

  <!-- Desktop quick actions + unified Mobile Menu button -->
  {#if !compact}
    <div class="sr-acts" on:click|stopPropagation on:pointerdown|stopPropagation on:pointerup|stopPropagation role="none">
      <button class="ibtn desk-only" class:liked={isLiked} title={isLiked ? 'Unlike' : 'Like'} aria-label={isLiked ? 'Unlike' : 'Like'}
        on:click={() => { toggleLike(song); showToast(isLiked ? 'Removed from liked' : 'Added to liked'); }}>
        <Icon name="heart" size={14} filled={isLiked} />
      </button>

      <button class="ibtn desk-only" title="Add to playlist" aria-label="Add to playlist"
        on:click={() => (sheetMode = 'playlist')}>
        <Icon name="plus" size={14} />
      </button>

      <button class="ibtn desk-only" class:downloaded={isDownloaded} title={isDownloaded ? 'Saved offline' : 'Download Offline'} aria-label="Download offline"
        on:click={() => downloadTrack(song)}>
        <Icon name="download" size={14} />
      </button>

      {#if context === 'queue'}
        {#if canMoveUp}
          <button class="ibtn desk-only" title="Move Up" aria-label="Move Up" on:click={() => D('moveup', song)}>
            <Icon name="arrowUp" size={12} />
          </button>
        {/if}
        {#if canMoveDown}
          <button class="ibtn desk-only" style="transform:rotate(180deg)" title="Move Down" aria-label="Move Down" on:click={() => D('movedown', song)}>
            <Icon name="arrowUp" size={12} />
          </button>
        {/if}
        <button class="ibtn desk-only" title="Remove from queue" aria-label="Remove from queue" on:click={() => D('remove', song)}>
          <Icon name="close" size={12} />
        </button>
      {/if}

      <button class="ibtn more-btn" title="Track options" aria-label="Track options"
        on:click={() => (sheetMode = 'options')}>
        <Icon name="moreVertical" size={16} />
      </button>
    </div>
  {/if}
</div>

{#if sheetMode}
  <div class="sheet-backdrop song-sheet-bg" use:portal
    on:click|self={closeSheet}
    on:keydown={e => e.key === 'Escape' && closeSheet()}
    role="presentation" tabindex="-1">
    <div class="sheet-panel song-sheet" role="dialog" aria-modal="true" aria-label="Track options">
      <!-- Track Summary Header (shows full untruncated name even for very long titles) -->
      <div class="ss-head">
        {#if thumbSrc}
          <img src={thumbSrc} alt="" class="ss-art" />
        {:else}
          <div class="ss-art ss-art-fb"><Icon name="music" size={18} /></div>
        {/if}
        <div class="ss-meta">
          <div class="ss-title">{song.title}</div>
          <div class="ss-sub">
            {song.artist}{#if song.album && song.album !== song.title} · {song.album}{/if}{#if song.duration > 0} · {fmt(song.duration)}{/if}
          </div>
        </div>
        <button class="ibtn" on:click={closeSheet} aria-label="Close">
          <Icon name="close" size={16} />
        </button>
      </div>

      {#if sheetMode === 'playlist'}
        <div class="ss-subhead">
          <button class="chip" style="padding:4px 10px;font-size:11px" on:click={() => (sheetMode = 'options')}>
            <Icon name="arrowLeft" size={12} />
            <span>Back</span>
          </button>
          <span class="ss-label">Save to Playlist</span>
        </div>
        <div class="ss-list">
          {#if addingToPl}
            <div class="pl-empty" style="display:flex;align-items:center;gap:8px;padding:14px">
              <div class="spinner" style="width:14px;height:14px;border-width:2px"></div>
              Adding to playlist…
            </div>
          {:else if $playlists.length === 0}
            <div class="pl-empty" style="padding:18px;text-align:center">Create a playlist in Your Library first.</div>
          {:else}
            {#each $playlists as pl (pl.id)}
              <button class="ss-opt" on:click={() => handleAddToPL(pl.id)}>
                <Icon name="list" size={15} />
                <span class="pl-opt-name">{pl.name}</span>
                <span style="font-family:var(--fm);font-size:11px;color:var(--t3)">{pl.songs.length}</span>
              </button>
            {/each}
          {/if}
        </div>
      {:else}
        <!-- Quick Pill Actions Row -->
        <div class="ss-quick">
          <button class="ss-qbtn" class:on={isLiked} on:click={() => { toggleLike(song); showToast(isLiked ? 'Removed from liked' : 'Added to liked'); closeSheet(); }}>
            <Icon name="heart" size={16} filled={isLiked} />
            <span>{isLiked ? 'Liked' : 'Like'}</span>
          </button>
          <button class="ss-qbtn" on:click={() => (sheetMode = 'playlist')}>
            <Icon name="plus" size={16} />
            <span>Add to Playlist</span>
          </button>
          <button class="ss-qbtn" class:on={isDownloaded} on:click={() => { downloadTrack(song); closeSheet(); }}>
            <Icon name="download" size={16} />
            <span>{isDownloaded ? 'Offline Ready' : 'Download'}</span>
          </button>
        </div>

        <div class="ss-list">
          <button class="ss-opt" on:click={() => { closeSheet(); playNow(song); page.set('player'); }}>
            <Icon name="play" size={15} />
            <span>Play Now</span>
          </button>
          {#if context !== 'queue'}
            <button class="ss-opt" on:click={() => { closeSheet(); playNext(song); showToast(`"${song.title}" plays next`); }}>
              <Icon name="skipNext" size={15} />
              <span>Play Next</span>
            </button>
            <button class="ss-opt" on:click={() => { closeSheet(); addToQueue(song); showToast(`"${song.title}" added to queue`); }}>
              <Icon name="queue" size={15} />
              <span>Add to Queue</span>
            </button>
          {:else}
            {#if canMoveUp}
              <button class="ss-opt" on:click={() => { closeSheet(); D('moveup', song); }}>
                <Icon name="arrowUp" size={15} />
                <span>Move Up in Queue</span>
              </button>
            {/if}
            {#if canMoveDown}
              <button class="ss-opt" on:click={() => { closeSheet(); D('movedown', song); }}>
                <span style="display:inline-flex;transform:rotate(180deg)"><Icon name="arrowUp" size={15} /></span>
                <span>Move Down in Queue</span>
              </button>
            {/if}
            <button class="ss-opt danger" on:click={() => { closeSheet(); D('remove', song); }}>
              <Icon name="close" size={15} />
              <span>Remove from Queue</span>
            </button>
          {/if}
          <button class="ss-opt" on:click={() => { closeSheet(); startRadio(song); }}>
            <Icon name="sparkles" size={15} />
            <span>Start Song Radio</span>
          </button>
          {#if song.album || song.albumId}
            <button class="ss-opt" on:click={openMovieAlbum}>
              <Icon name="music" size={15} />
              <span>Go to Movie / Album</span>
            </button>
          {/if}
          <button class="ss-opt" on:click={() => { closeSheet(); shareItem(song.id, 'track'); }}>
            <Icon name="share" size={15} />
            <span>Share Track</span>
          </button>
        </div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .song-row {
    container: songrow / inline-size;
    user-select: none;
    -webkit-user-select: none;
    touch-action: pan-y;
    transition: transform .12s ease, background .12s;
  }
  .song-row:active, .song-row.pressing {
    transform: scale(0.985);
    background: rgba(255,255,255,.03);
  }
  .song-row.pl-open {
    position: relative;
    z-index: 80;
    content-visibility: visible !important;
    contain: none !important;
    transform: none !important;
    background: rgba(255,255,255,.02);
  }

  .sr-idx { width: 22px; flex-shrink: 0; display: flex; align-items: center; justify-content: center; color: var(--t4); }
  .sr-num { font-family: var(--fm); font-size: 11px; color: var(--t3); }

  .s-thumb-wrap { position: relative; flex-shrink: 0; width: 46px; height: 46px; }
  .s-thumb-wrap :global(.s-thumb), .s-thumb-wrap .s-thumb {
    width: 46px; height: 46px; border-radius: 9px;
    background: var(--su2); display: flex; align-items: center; justify-content: center;
    overflow: hidden; object-fit: cover; color: var(--t4);
  }
  .mob-playing-dot {
    display: none;
    position: absolute; inset: 0;
    background: rgba(6, 6, 14, 0.62);
    border-radius: 9px;
    align-items: center; justify-content: center;
  }

  .s-meta { flex: 1; min-width: 0; }
  .s-title {
    font-size: 14px; font-weight: 600; color: var(--t1); line-height: 1.3;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .s-title.on { color: var(--a6); }

  .s-artist {
    display: flex; align-items: center; gap: 5px;
    font-size: 12px; color: var(--t3); margin-top: 2px; min-width: 0;
  }
  .s-artist-name {
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0;
  }
  .st-badge {
    display: inline-flex; align-items: center; justify-content: center;
    flex-shrink: 0;
  }
  .st-badge.dl {
    width: 14px; height: 14px; border-radius: 50%;
    background: rgba(16, 185, 129, 0.16); color: var(--g);
  }
  .st-badge.fav { color: var(--a5); }

  .s-dur { font-family: var(--fm); font-size: 10.5px; color: var(--t3); flex-shrink: 0; margin-right: 2px; }
  .sr-acts { display: flex; align-items: center; flex-shrink: 0; gap: 2px; }
  .more-btn { width: 38px; height: 40px; min-width: 38px; min-height: 40px; }
  .ibtn.downloaded { color: var(--g); }
  .ibtn.downloaded:hover { background: rgba(34, 197, 94, .12); }

  /* Responsive adaptation: container-aware AND mobile viewport-aware */
  @container songrow (inline-size < 460px) {
    .sr-idx { display: none; }
    .s-dur { display: none; }
    .src-pill { display: none; }
    .desk-only { display: none !important; }
    .mob-playing-dot { display: flex; }
  }
  @media (max-width: 720px) {
    .sr-idx { display: none; }
    .s-dur { display: none; }
    .src-pill { display: none; }
    .desk-only { display: none !important; }
    .mob-playing-dot { display: flex; }
  }

  /* Portaled Bottom Sheet / Action Dialog */
  .song-sheet-bg { z-index: 900; }
  .song-sheet { padding: 16px; }
  .ss-head {
    display: flex; align-items: center; gap: 12px;
    padding-bottom: 12px; border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  }
  .ss-art {
    width: 48px; height: 48px; border-radius: 10px;
    object-fit: cover; flex-shrink: 0; background: var(--su2);
  }
  .ss-art-fb { display: flex; align-items: center; justify-content: center; color: var(--t3); }
  .ss-meta { flex: 1; min-width: 0; }
  .ss-title {
    font-family: var(--fn); font-size: 15px; font-weight: 700; color: var(--t1);
    line-height: 1.3; word-break: break-word;
  }
  .ss-sub {
    font-size: 12px; color: var(--t2); margin-top: 2px;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .ss-subhead {
    display: flex; align-items: center; gap: 10px; margin: 12px 0 8px;
  }
  .ss-label { font-family: var(--fn); font-size: 13px; font-weight: 700; color: var(--t1); }
  .ss-quick {
    display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px;
    margin: 12px 0;
  }
  .ss-qbtn {
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    gap: 5px; padding: 10px 6px; border-radius: 12px;
    background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.08);
    color: var(--t2); font-size: 11px; font-weight: 600; cursor: pointer;
    min-height: 54px; transition: background 0.12s, border-color 0.12s;
  }
  .ss-qbtn:hover { background: rgba(255, 255, 255, 0.08); color: var(--t1); }
  .ss-qbtn.on {
    color: var(--a6); border-color: rgba(245, 158, 11, 0.45);
    background: rgba(245, 158, 11, 0.12);
  }
  .ss-list {
    display: flex; flex-direction: column; gap: 2px;
    max-height: 46dvh; overflow-y: auto; overscroll-behavior: contain;
    margin-top: 6px;
  }
  .ss-opt {
    width: 100%; display: flex; align-items: center; gap: 12px;
    padding: 12px 10px; border-radius: 10px; background: none; border: none;
    color: var(--t1); font-size: 14px; font-weight: 500; text-align: left;
    cursor: pointer; min-height: 44px; transition: background 0.1s;
  }
  .ss-opt:hover { background: rgba(255, 255, 255, 0.06); }
  .ss-opt.danger { color: var(--r6); }
  .pl-opt-name { flex: 1; text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pl-empty { font-size: 12.5px; color: var(--t3); }
</style>
