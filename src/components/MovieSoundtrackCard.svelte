<script>
  import { getMovieSoundtrack } from '$lib/services/musicApi.js';
  import { currentSong, playPlaylist } from '$lib/stores/player.js';
  import { saveCollectionAsPlaylist, navigateTo, showToast, page } from '$lib/stores/app.js';
  import Icon from './Icon.svelte';

  export let song = null;
  export let compact = false;

  let movie = null;
  let loading = false;
  let expanded = false;
  let lastKey = '';
  let reqSeq = 0;

  $: songKey = song ? `${song.id || ''}:${song.albumId || ''}:${song.album || ''}` : '';
  $: if (songKey && songKey !== lastKey) {
    lastKey = songKey;
    loadMovie(song);
  } else if (!songKey && (movie || lastKey)) {
    lastKey = '';
    movie = null;
    loading = false;
  }

  async function loadMovie(s) {
    const seq = ++reqSeq;
    loading = true;
    expanded = false;
    try {
      const res = await getMovieSoundtrack(s);
      if (seq !== reqSeq) return;
      movie = res?.songs?.length ? res : null;
    } catch {
      if (seq === reqSeq) movie = null;
    } finally {
      if (seq === reqSeq) loading = false;
    }
  }

  function playMovieTrack(idx = 0) {
    if (!movie?.songs?.length) return;
    playPlaylist(movie.songs, idx);
    if (!compact) page.set('player');
  }

  async function saveMovie() {
    if (!movie?.songs?.length) return;
    await saveCollectionAsPlaylist(`${movie.title} — Soundtrack`, movie.songs);
    showToast(`Saved "${movie.title}" (${movie.songs.length} songs)`);
  }

  const fmt = s => (s > 0 ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '');
  $: visibleSongs = movie?.songs ? (expanded ? movie.songs : movie.songs.slice(0, compact ? 5 : 6)) : [];
</script>

{#if loading && (song?.album || song?.albumId)}
  <div class="mv-card mv-loading">
    <div class="mv-kicker">
      <Icon name="music" size={11} />
      <span>LOADING MOVIE SOUNDTRACK…</span>
    </div>
  </div>
{:else if movie && movie.songs?.length > 0}
  <section class="mv-card" class:compact aria-label="Movie Soundtrack">
    <div class="mv-hdr">
      {#if movie.coverUrl}
        <img src={movie.coverUrl} alt="" class="mv-art" />
      {/if}
      <div class="mv-head-meta">
        <div class="mv-kicker">
          <Icon name="music" size={11} />
          <span>FROM THE MOVIE / ALBUM</span>
        </div>
        <div class="mv-title">{movie.title}{movie.year ? ` (${movie.year})` : ''}</div>
        <div class="mv-sub">
          {movie.songs.length} songs{#if movie.artist} · {movie.artist}{/if}
        </div>
      </div>
    </div>

    <div class="mv-actions">
      <button class="btn-primary mv-btn-play" on:click={() => playMovieTrack(0)}>
        <Icon name="play" size={11} />
        <span>Play Movie</span>
      </button>
      <button class="chip on mv-chip" on:click={saveMovie}>
        <Icon name="plus" size={11} />
        <span>Save Playlist</span>
      </button>
      {#if movie.id && !String(movie.id).startsWith('movie-')}
        <button class="chip mv-chip" on:click={() => navigateTo('collection', movie.id, 'albums')}>
          Open Album
        </button>
      {/if}
    </div>

    <div class="mv-list">
      {#each visibleSongs as ms, i (ms.id)}
        {@const isCurrent = $currentSong?.id && String($currentSong.id) === String(ms.id)}
        {@const fullIdx = movie.songs.findIndex(x => String(x.id) === String(ms.id))}
        <button
          class="mv-row"
          class:current={isCurrent}
          on:click={() => playMovieTrack(fullIdx >= 0 ? fullIdx : i)}
        >
          <span class="mv-num">
            {#if isCurrent}
              <Icon name="play" size={10} />
            {:else}
              {i + 1}
            {/if}
          </span>
          {#if ms.coverUrl}
            <img src={ms.coverUrl} alt="" class="mv-row-art" loading="lazy" />
          {/if}
          <div class="mv-row-meta">
            <div class="mv-row-title">{ms.title}</div>
            <div class="mv-row-artist">{ms.artist}</div>
          </div>
          {#if ms.duration > 0}
            <span class="mv-row-dur">{fmt(ms.duration)}</span>
          {/if}
        </button>
      {/each}
    </div>

    {#if movie.songs.length > (compact ? 5 : 6)}
      <button class="chip mv-more" on:click={() => (expanded = !expanded)}>
        {expanded ? 'Show fewer tracks' : `Show all ${movie.songs.length} songs from ${movie.title}`}
      </button>
    {/if}
  </section>
{/if}

<style>
  .mv-card {
    width: 100%;
    margin-top: 8px;
    padding: 14px;
    border-radius: 16px;
    background: rgba(12, 12, 24, 0.78);
    border: 1px solid rgba(245, 158, 11, 0.24);
    backdrop-filter: blur(20px);
    -webkit-backdrop-filter: blur(20px);
    text-align: left;
  }
  .mv-card.compact {
    margin-top: 12px;
    padding: 11px;
    border-radius: 13px;
  }
  .mv-loading {
    padding: 12px 14px;
    opacity: 0.75;
  }
  .mv-hdr {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .mv-art {
    width: 54px;
    height: 54px;
    border-radius: 10px;
    object-fit: cover;
    flex-shrink: 0;
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45);
  }
  .mv-card.compact .mv-art {
    width: 44px;
    height: 44px;
  }
  .mv-head-meta {
    flex: 1;
    min-width: 0;
  }
  .mv-kicker {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-family: var(--fm);
    font-size: 9px;
    font-weight: 700;
    letter-spacing: 0.12em;
    color: var(--a6);
  }
  .mv-title {
    font-family: var(--fn);
    font-size: 16px;
    font-weight: 800;
    color: var(--t1);
    margin-top: 2px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .mv-card.compact .mv-title {
    font-size: 14px;
  }
  .mv-sub {
    font-size: 11.5px;
    color: var(--t2);
    margin-top: 2px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .mv-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 7px;
    margin-top: 10px;
  }
  .mv-btn-play {
    padding: 6px 13px;
    font-size: 11.5px;
    min-height: 32px;
  }
  .mv-chip {
    padding: 5px 11px;
    font-size: 11px;
    min-height: 32px;
  }
  .mv-list {
    display: flex;
    flex-direction: column;
    gap: 3px;
    margin-top: 12px;
    padding-top: 10px;
    border-top: 1px solid rgba(255, 255, 255, 0.08);
  }
  .mv-row {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 9px;
    padding: 7px 6px;
    border-radius: 10px;
    background: transparent;
    border: none;
    cursor: pointer;
    text-align: left;
    transition: background 0.12s;
    min-width: 0;
  }
  .mv-row:hover {
    background: rgba(255, 255, 255, 0.05);
  }
  .mv-row.current {
    background: rgba(245, 158, 11, 0.13);
  }
  .mv-num {
    width: 16px;
    flex-shrink: 0;
    font-family: var(--fm);
    font-size: 10.5px;
    color: var(--t3);
    text-align: center;
  }
  .mv-row.current .mv-num {
    color: var(--a5);
  }
  .mv-row-art {
    width: 36px;
    height: 36px;
    border-radius: 7px;
    object-fit: cover;
    flex-shrink: 0;
  }
  .mv-row-meta {
    flex: 1;
    min-width: 0;
  }
  .mv-row-title {
    font-size: 13px;
    font-weight: 600;
    color: var(--t1);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .mv-row.current .mv-row-title {
    color: var(--a6);
  }
  .mv-row-artist {
    font-size: 11px;
    color: var(--t3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    margin-top: 1px;
  }
  .mv-row-dur {
    font-family: var(--fm);
    font-size: 10px;
    color: var(--t3);
    flex-shrink: 0;
  }
  .mv-more {
    width: 100%;
    margin-top: 8px;
    padding: 7px 10px;
    font-size: 11.5px;
  }
</style>
