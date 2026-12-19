<script>
  import { onMount, tick } from 'svelte';
  import { fly, fade } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import WaveCanvas from '../components/WaveCanvas.svelte';
  import SongRow from '../components/SongRow.svelte';
  import Icon from '../components/Icon.svelte';
  import { user, page, currentView, playlists, liked, recentPlayed, isOnline, showToast, navigateTo, saveViewScroll, getViewScroll } from '$lib/stores/app.js';
  import { queue, qIdx, playing, playNow, playSong, playPlaylist, addToQueue } from '$lib/stores/player.js';
  import { signOut } from '$lib/services/supabase.js';
  import { logoutEverywhere } from '$lib/services/faceAuth.js';
  import { fetchHomeModules, peekHomeModules, getCollection } from '$lib/services/musicApi.js';

  const hour = new Date().getHours();
  const greet = hour < 5 ? 'Late night' : hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';

  $: rawName = $user?.user_metadata?.username || $user?.email?.split('@')[0] || 'there';
  $: name    = rawName.length > 14 ? rawName.slice(0,13)+'…' : rawName;
  $: initial = rawName.charAt(0).toUpperCase();

  const cachedHome = peekHomeModules('all');
  let mounted = !!cachedHome, mood = 'all', homeLoading = !cachedHome, offlineCached = false;
  let scrollEl;
  let moods = cachedHome?.moods?.length ? cachedHome.moods : [
    { id: 'all', label: 'All' },
    { id: 'hindi', label: 'Hindi Hits' },
    { id: 'punjabi', label: 'Punjabi' },
    { id: 'chill', label: 'Late Night' },
    { id: 'party', label: 'Party' },
    { id: 'workout', label: 'Workout' },
    { id: 'indie', label: 'Indie Gems' },
    { id: 'retro', label: 'Retro Gold' },
    { id: 'devotional', label: 'Devotional' },
  ];
  let editorialBanner = cachedHome?.editorialBanner || null;
  let charts = cachedHome?.charts || [];
  let featuredPlaylists = cachedHome?.featuredPlaylists || [];
  let allPlaylists = cachedHome?.allPlaylists || [];
  let newReleases = cachedHome?.newReleases || [];
  let trending = cachedHome?.trending || [];
  let trendingAlbums = cachedHome?.trendingAlbums || [];
  let artists = cachedHome?.artists || [];
  let cacheMeta = cachedHome?.cacheMeta || null;
  let showAllPlaylists = false;

  $: quickItems = ($recentPlayed.length > 0 ? $recentPlayed : $liked).slice(0, 4);
  $: featCard   = editorialBanner || featuredPlaylists[0] || null;
  $: horizItems = featuredPlaylists.filter(p => p.id !== featCard?.id);

  async function loadHome(selectedMood = 'all') {
    const pre = peekHomeModules(selectedMood);
    if (!pre) homeLoading = true;
    const safetyTimer = setTimeout(() => { homeLoading = false; }, 7000);
    try {
      const d = await fetchHomeModules(selectedMood);
      if (d.moods?.length) moods = d.moods;
      editorialBanner   = d.editorialBanner;
      charts            = d.charts ?? [];
      featuredPlaylists = d.featuredPlaylists ?? [];
      allPlaylists      = d.allPlaylists ?? d.featuredPlaylists ?? [];
      newReleases       = d.newReleases ?? [];
      trending          = d.trending ?? [];
      trendingAlbums    = d.trendingAlbums ?? [];
      artists           = d.artists ?? [];
      cacheMeta         = d.cacheMeta;
      offlineCached     = !!d.offlineCached;
    } catch {}
    finally { homeLoading = false; clearTimeout(safetyTimer); }
  }

  onMount(async () => {
    mounted = true;
    await tick();
    const saved = getViewScroll({ page: 'home' });
    if (scrollEl && saved > 0) scrollEl.scrollTop = saved;
    loadHome('all');
  });

  async function doSignOut() { await logoutEverywhere(); user.set(null); }

  function selectMood(m) {
    if (mood === m) return;
    mood = m;
    loadHome(m);
  }

  function playItem(item) {
    if (item.url) { playNow(item); page.set('player'); }
    else if (item.id && (item.collectionType || item.type === 'playlist' || item.type === 'album')) {
      navigateTo('collection', item.id, item.collectionType || (item.type === 'album' ? 'albums' : 'playlists'));
    } else {
      showToast(`Opening search for "${item.title}"…`);
      page.set('search');
    }
  }

  async function playCollectionNow(item) {
    if (item.url && item.type === 'song') {
      playNow(item); page.set('player'); return;
    }
    const cType = item.collectionType || (item.type === 'album' ? 'albums' : 'playlists');
    const col = await getCollection(cType, item.id);
    if (col?.songs?.length) {
      playPlaylist(col.songs, 0);
      page.set('player');
    } else {
      navigateTo('collection', item.id, cType);
    }
  }

  async function queueItem(item) {
    if (item.url) { addToQueue(item); showToast(`"${item.title}" added to queue`); return; }
    const cType = item.collectionType || (item.type === 'album' ? 'albums' : 'playlists');
    const col = await getCollection(cType, item.id);
    if (col?.songs?.length) {
      col.songs.forEach(s => addToQueue(s));
      showToast(`Queued ${col.songs.length} tracks from "${item.title}"`);
    } else {
      showToast('No direct stream available');
    }
  }
</script>

<div class="home">
  <WaveCanvas intensity={1.2} />
  <div class="top-fade" aria-hidden="true"></div>

  <header class="h-hdr">
    <div class="h-logo">
      <div class="h-logo-mark">S</div>
      <span class="wordmark">YNCY</span>
    </div>
    <div class="hdr-sep"></div>
    {#if !$isOnline}
      <div class="sync-pill offline" title="Offline — saved downloads remain playable">
        <span class="sync-dot"></span>
        OFFLINE
      </div>
    {:else if cacheMeta?.cachedSongs > 0}
      <div class="sync-pill" class:offline={offlineCached} title="Synced Syncy Catalog Cache">
        <span class="sync-dot"></span>
        {offlineCached ? 'CACHE' : `${cacheMeta.cachedSongs} SYNCED`}
      </div>
    {/if}
    {#if $playing}
      <div class="live-chip" in:fly={{ x:10, duration:200 }}>
        <div class="live-dot"></div>LIVE
      </div>
    {/if}
    <button class="chip" style="padding:4px 10px;font-size:11px" title="Syncy Wrapped" on:click={() => navigateTo('wrapped')}>
      <Icon name="sparkles" size={12} />
      <span>Wrapped</span>
    </button>
    <button class="ibtn" style="width:32px;height:32px" title="Audio & Profile Settings" on:click={() => navigateTo('settings')}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
    </button>
    <button class="avatar-btn" title="Sign out" on:click={doSignOut}>
      <div class="avatar">{initial}</div>
      <div class="avatar-tooltip">Sign out</div>
    </button>
  </header>

  <div class="h-scroll" bind:this={scrollEl} on:scroll={e => saveViewScroll({ page: 'home' }, e.currentTarget.scrollTop)}>
    {#if mounted}
      <div class="hero" in:fly={{ y:20, duration:460, easing:cubicOut, delay:60 }}>
        <div class="hero-greet">{greet}</div>
        <h1 class="hero-name">{name}</h1>
      </div>
    {/if}

    <!-- Curated Mood Pills -->
    {#if mounted}
      <div class="filter-pills" in:fly={{ y:10, duration:340, easing:cubicOut, delay:100 }}>
        {#each moods as m (m.id)}
          <button class="fpill" class:on={mood===m.id} on:click={() => selectMood(m.id)}>{m.label}</button>
        {/each}
      </div>
    {/if}

    <!-- Jump Back In / Quick Resume 2-col grid -->
    {#if quickItems.length > 0 && mounted}
      <div class="section" in:fly={{ y:12, duration:360, easing:cubicOut, delay:130 }}>
        <div class="sec-hdr">
          <span class="sec-label">{$recentPlayed.length > 0 ? 'JUMP BACK IN' : 'QUICK FAVORITES'}</span>
        </div>
        <div class="qr-grid">
          {#each quickItems as song (song.id)}
            <button class="qr-card" on:click={() => playItem(song)}>
              {#if song.coverUrl}
                <img src={song.coverUrl} alt="" class="qr-art" />
              {:else}
                <div class="qr-art qr-art-fb"></div>
              {/if}
              <div class="qr-text">
                <div class="qr-title">{song.title}</div>
                <div class="qr-artist">{song.artist}</div>
              </div>
            </button>
          {/each}
        </div>
      </div>
    {/if}

    <!-- Editorial Feature Card -->
    {#if homeLoading}
      <div class="skel" style="height:150px;border-radius:18px;margin-bottom:22px"></div>
    {:else if featCard}
      <div class="feat-card" in:fly={{ y:12, duration:360, easing:cubicOut, delay:160 }}>
        {#if featCard.coverUrl}
          <div class="feat-img-bg" style="background-image:url({featCard.coverUrl})"></div>
        {/if}
        <div class="feat-overlay"></div>
        <div class="feat-body">
          <div class="feat-eye">SYNCY EDITORIAL · {mood === 'all' ? 'FEATURED' : mood.toUpperCase()}</div>
          <div class="feat-title">{featCard.title}</div>
          <div class="feat-sub">{featCard.subtitle || (featCard.songCount>0 ? `${featCard.songCount} curated tracks` : 'Curated mix ready anytime')}</div>
          <div class="feat-actions">
            <button class="btn-primary" style="padding:9px 20px;font-size:12.5px;gap:6px" on:click={() => playCollectionNow(featCard)}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
              Play Mix
            </button>
            <button class="btn-ghost" style="padding:9px 16px;font-size:12.5px" on:click={() => queueItem(featCard)}>+ Queue</button>
          </div>
        </div>
        {#if featCard.coverUrl}
          <img src={featCard.coverUrl} alt="" class="feat-art" />
        {/if}
      </div>
    {/if}

    <!-- Curated Playlists -->
    {#if !homeLoading && horizItems.length > 0}
      <div class="section" in:fly={{ y:12, duration:360, easing:cubicOut, delay:190 }}>
        <div class="sec-hdr">
          <span class="sec-label">CURATED PLAYLISTS ({allPlaylists.length || horizItems.length})</span>
          <div style="display:flex;align-items:center;gap:10px">
            {#if allPlaylists.length > 10}
              <button class="sec-link" on:click={() => (showAllPlaylists = !showAllPlaylists)}>
                {showAllPlaylists ? 'Compact' : `All ${allPlaylists.length} Mixes`}
              </button>
            {/if}
            <button class="sec-link" on:click={() => page.set('search')}>Explore →</button>
          </div>
        </div>
        {#if showAllPlaylists}
          <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(132px,1fr));gap:12px">
            {#each allPlaylists as item (item.id)}
              <button class="h-card" style="width:100%" on:click={() => navigateTo('collection', item.id, 'playlists')}>
                <div class="h-art" style="width:100%;height:auto;aspect-ratio:1">{#if item.coverUrl}<img src={item.coverUrl} alt="" loading="lazy" />{/if}</div>
                <div class="h-card-title">{item.title}</div>
                <div class="h-card-sub">{item.songCount ? `${item.songCount} songs` : item.subtitle}</div>
              </button>
            {/each}
          </div>
        {:else}
          <div class="h-row">
            {#each horizItems as item (item.id)}
              <button class="h-card" on:click={() => navigateTo('collection', item.id, 'playlists')}>
                <div class="h-art">{#if item.coverUrl}<img src={item.coverUrl} alt="" loading="lazy" />{/if}</div>
                <div class="h-card-title">{item.title}</div>
                <div class="h-card-sub">{item.songCount ? `${item.songCount} songs` : item.subtitle}</div>
              </button>
            {/each}
          </div>
        {/if}
      </div>
    {/if}

    <!-- Spotlight Artists (circular) -->
    {#if !homeLoading && artists.length > 0}
      <div class="section" in:fly={{ y:12, duration:360, easing:cubicOut, delay:210 }}>
        <div class="sec-hdr"><span class="sec-label">SPOTLIGHT ARTISTS</span></div>
        <div class="h-row">
          {#each artists as ar (ar.id)}
            <button class="st-card" on:click={() => navigateTo('artist', ar.id)}>
              <div class="st-art">{#if ar.coverUrl}<img src={ar.coverUrl} alt="" loading="lazy" />{/if}</div>
              <div class="st-title">{ar.name}</div>
            </button>
          {/each}
        </div>
      </div>
    {/if}

    <!-- Trending Tracks (instant SongRows) -->
    {#if !homeLoading && trending.length > 0}
      <div class="section" in:fly={{ y:12, duration:360, easing:cubicOut, delay:230 }}>
        <div class="sec-hdr">
          <span class="sec-label">TRENDING NOW</span>
          <button class="sec-link" on:click={() => {
            playPlaylist(trending.slice(0, 20), 0); page.set('player');
          }}>Play All →</button>
        </div>
        <div class="trend-list">
          {#each trending.slice(0, 8) as song, i (song.id)}
            <SongRow {song} index={i + 1} />
          {/each}
        </div>
      </div>
    {/if}

    <!-- Charts -->
    {#if !homeLoading && charts.length > 0}
      <div class="section" in:fly={{ y:12, duration:360, easing:cubicOut, delay:250 }}>
        <div class="sec-hdr"><span class="sec-label">TOP CHARTS</span></div>
        <div class="h-row">
          {#each charts as chart (chart.id)}
            <button class="h-card" on:click={() => navigateTo('collection', chart.id, 'playlists')}>
              <div class="h-art">{#if chart.coverUrl}<img src={chart.coverUrl} alt="" loading="lazy" />{/if}</div>
              <div class="h-card-title">{chart.title}</div>
              <div class="h-card-sub">{chart.subtitle || 'Syncy Charts'}</div>
            </button>
          {/each}
        </div>
      </div>
    {/if}

    <!-- New Releases -->
    {#if homeLoading}
      <div class="sec-hdr"><div class="skel" style="width:100px;height:12px;border-radius:4px"></div></div>
      <div class="h-row" style="margin-bottom:22px">
        {#each [1,2,3,4] as _}<div class="skel" style="flex-shrink:0;width:130px;height:158px;border-radius:12px;scroll-snap-align:start"></div>{/each}
      </div>
    {:else if newReleases.length > 0}
      <div class="section" in:fly={{ y:12, duration:360, easing:cubicOut, delay:270 }}>
        <div class="sec-hdr">
          <span class="sec-label">NEW RELEASES</span>
          <button class="sec-link" on:click={() => page.set('search')}>See all →</button>
        </div>
        <div class="h-row">
          {#each newReleases as album (album.id)}
            <button class="h-card" on:click={() => navigateTo('collection', album.id, 'albums')}>
              <div class="h-art">{#if album.coverUrl}<img src={album.coverUrl} alt="" loading="lazy" />{/if}</div>
              <div class="h-card-title">{album.title}</div>
              <div class="h-card-sub">{album.artist}{#if album.year} · {album.year}{/if}</div>
            </button>
          {/each}
        </div>
      </div>
    {/if}

    {#if !homeLoading && trendingAlbums.length > 0}
      <div class="section" in:fly={{ y:12, duration:360, easing:cubicOut, delay:280 }}>
        <div class="sec-hdr"><span class="sec-label">TRENDING ALBUMS</span></div>
        <div class="h-row">
          {#each trendingAlbums as album (album.id)}
            <button class="h-card" on:click={() => navigateTo('collection', album.id, 'albums')}>
              <div class="h-art">{#if album.coverUrl}<img src={album.coverUrl} alt="" loading="lazy" />{/if}</div>
              <div class="h-card-title">{album.title}</div>
              <div class="h-card-sub">{album.artist || album.year}</div>
            </button>
          {/each}
        </div>
      </div>
    {/if}

    <!-- My playlists -->
    {#if mounted && $playlists.length > 0}
      <div class="section" in:fly={{ y:12, duration:360, easing:cubicOut, delay:290 }}>
        <div class="sec-hdr">
          <span class="sec-label">MY PLAYLISTS</span>
          <button class="sec-link" on:click={() => page.set('library')}>See all →</button>
        </div>
        <div class="h-row">
          {#each $playlists.slice(0,6) as pl (pl.id)}
            <button class="h-card" on:click={() => navigateTo('library', pl.id, 'playlist')}>
              <div class="h-art">{#if pl.songs[0]?.coverUrl}<img src={pl.songs[0].coverUrl} alt="" />{/if}</div>
              <div class="h-card-title">{pl.name}</div>
              <div class="h-card-sub">{pl.songs.length} songs</div>
            </button>
          {/each}
        </div>
      </div>
    {:else if mounted && $playlists.length === 0 && $liked.length === 0 && !homeLoading}
      <div class="start-hint" in:fade={{ duration:300, delay:350 }}>
        <div class="hint-text">Start by searching or playing any curated mix above</div>
        <button class="btn-primary" style="margin-top:12px" on:click={() => page.set('search')}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/>
          </svg>
          Search songs
        </button>
      </div>
    {/if}

    <!-- Stats bar -->
    {#if mounted}
      <div class="stats-bar" in:fly={{ y:10, duration:360, easing:cubicOut, delay:320 }}>
        <div class="stat-item"><div class="stat-val">{$queue.length}</div><div class="stat-key">IN QUEUE</div></div>
        <div class="stat-div"></div>
        <div class="stat-item"><div class="stat-val">{$playlists.length}</div><div class="stat-key">PLAYLISTS</div></div>
        <div class="stat-div"></div>
        <div class="stat-item"><div class="stat-val">{$liked.length}</div><div class="stat-key">LIKED</div></div>
        <div class="stat-div"></div>
        <div class="stat-item">
          <div class="stat-val" style="color:{$playing?'var(--g)':'var(--t3)'}">
            {#if $playing}
              <div class="eq" style="display:inline-flex">
                <div class="eq-bar" style="--d:.38s;--delay:0s"></div>
                <div class="eq-bar" style="--d:.44s;--delay:.06s"></div>
                <div class="eq-bar" style="--d:.36s;--delay:.12s"></div>
              </div>
            {:else}—{/if}
          </div>
          <div class="stat-key">{$playing ? 'PLAYING' : 'IDLE'}</div>
        </div>
      </div>
    {/if}

    <div style="height:20px"></div>
  </div>
</div>

<style>
  .home { height:100%;display:flex;flex-direction:column;overflow:hidden;position:relative;background:var(--bg0); }
  .top-fade { position:absolute;top:0;left:0;right:0;height:120px;background:linear-gradient(to bottom,var(--bg0) 0%,transparent 100%);pointer-events:none;z-index:2; }

  .h-hdr { position:relative;z-index:10;flex-shrink:0;display:flex;align-items:center;gap:10px;padding:calc(var(--st) + 10px) 16px 10px; }
  .h-logo { display:flex;align-items:center; }
  .h-logo-mark { width:30px;height:30px;border-radius:8px;background:linear-gradient(135deg,var(--a4),var(--r3));display:flex;align-items:center;justify-content:center;font-family:var(--fn);font-size:15px;font-weight:800;color:#fff;box-shadow:0 2px 12px rgba(245,158,11,.35);flex-shrink:0; }
  .wordmark { font-family:var(--fn);font-size:18px;font-weight:800;letter-spacing:.18em;color:var(--t1);padding-left:2px; }
  .hdr-sep { flex:1; }
  .sync-pill { display:inline-flex;align-items:center;gap:5px;padding:4px 9px;border-radius:100px;background:rgba(16,185,129,.1);border:1px solid rgba(16,185,129,.22);font-family:var(--fm);font-size:9px;color:var(--g);letter-spacing:.06em;white-space:nowrap;flex-shrink:0; }
  .sync-pill.offline { background:rgba(245,158,11,.12);border-color:rgba(245,158,11,.3);color:var(--a5); }
  .sync-dot { width:5px;height:5px;border-radius:50%;background:currentColor; }
  .avatar-btn { position:relative;background:none;border:none;cursor:pointer;padding:0;min-width:44px;min-height:44px;display:flex;align-items:center;justify-content:center; }
  .avatar { width:32px;height:32px;border-radius:50%;background:linear-gradient(135deg,var(--a3),var(--r3));display:flex;align-items:center;justify-content:center;font-family:var(--fn);font-size:13px;font-weight:800;color:#fff;border:1.5px solid rgba(245,158,11,.2);transition:box-shadow .15s; }
  .avatar-btn:hover .avatar { box-shadow:0 0 0 2px var(--a4); }
  .avatar-tooltip { position:absolute;top:calc(100% + 6px);right:0;background:var(--bg3);border:1px solid var(--brd);border-radius:6px;padding:4px 9px;font-size:11px;color:var(--t2);white-space:nowrap;opacity:0;pointer-events:none;transition:opacity .15s; }
  .avatar-btn:hover .avatar-tooltip { opacity:1; }

  .h-scroll { flex:1;overflow-y:auto;position:relative;z-index:1;padding:0 14px; }

  .hero { padding:14px 2px 14px; }
  .hero-greet { font-size:13px;color:var(--t3);margin-bottom:3px; }
  .hero-name { font-family:var(--fn);font-size:clamp(24px, 7.5vw, 34px);font-weight:800;line-height:1.1;letter-spacing:-.01em;overflow-wrap:break-word;background:linear-gradient(135deg,var(--t1) 50%,var(--a5) 100%);-webkit-background-clip:text;-webkit-text-fill-color:transparent;background-clip:text; }

  .filter-pills { display:flex;gap:8px;margin-bottom:18px;overflow-x:auto;scrollbar-width:none; }
  .filter-pills::-webkit-scrollbar { display:none; }
  .fpill { padding:7px 16px;border-radius:100px;font-size:12.5px;font-weight:600;border:1px solid var(--brd);cursor:pointer;background:var(--su2);color:var(--t2);transition:all .15s;white-space:nowrap;min-height:34px;flex-shrink:0; }
  .fpill.on { background:var(--t1);color:var(--bg0);border-color:var(--t1); }
  .fpill:active { transform:scale(.94); }

  .qr-grid { display:grid;grid-template-columns:1fr 1fr;gap:8px; }
  .qr-card { display:flex;align-items:center;background:rgba(20,20,40,.9);border-radius:8px;overflow:hidden;cursor:pointer;border:none;text-align:left;min-height:56px;transition:background .1s; }
  .qr-card:hover { background:var(--su2); }
  .qr-card:active { transform:scale(.97); }
  .qr-art { width:56px;height:56px;object-fit:cover;flex-shrink:0; }
  .qr-art-fb { width:56px;height:56px;background:var(--su2);flex-shrink:0; }
  .qr-text { padding:6px 8px;min-width:0;flex:1; }
  .qr-title { font-size:12px;font-weight:600;color:var(--t1);overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }
  .qr-artist { font-size:10.5px;color:var(--t3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:2px; }

  .feat-card { position:relative;border-radius:18px;overflow:hidden;margin-bottom:22px;min-height:146px;display:flex;align-items:flex-end;border:1px solid var(--br2); }
  .feat-img-bg { position:absolute;inset:0;background-size:cover;background-position:center;filter:blur(22px) brightness(.42);transform:scale(1.12); }
  .feat-overlay { position:absolute;inset:0;background:linear-gradient(120deg,rgba(6,6,14,.92) 0%,rgba(6,6,14,.25) 100%); }
  .feat-body { position:relative;z-index:2;padding:16px 18px;flex:1;max-width:72%; }
  .feat-eye { font-family:var(--fm);font-size:9px;color:var(--a5);letter-spacing:.16em;margin-bottom:6px; }
  .feat-title { font-family:var(--fn);font-size:20px;font-weight:800;color:#fff;line-height:1.2;margin-bottom:4px; }
  .feat-sub { font-size:12px;color:rgba(255,255,255,.55);margin-bottom:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }
  .feat-actions { display:flex;gap:8px;align-items:center; }
  .feat-art { position:absolute;right:10px;bottom:-8px;width:108px;height:108px;object-fit:cover;border-radius:14px;box-shadow:-8px 8px 24px rgba(0,0,0,.6);transform:rotate(-4deg);z-index:1;opacity:.88; }

  .trend-list { background:rgba(12,12,24,.65);border:1px solid var(--brd);border-radius:16px;padding:6px; }

  .section { margin-bottom:22px; }
  .sec-hdr { display:flex;align-items:center;justify-content:space-between;margin-bottom:10px; }
  .sec-label { font-family:var(--fm);font-size:10px;color:var(--t3);letter-spacing:.14em; }
  .sec-link { background:none;border:none;cursor:pointer;color:var(--a5);font-size:12px;font-weight:600;min-height:36px;display:flex;align-items:center; }

  .h-row { display:flex;gap:12px;overflow-x:auto;scroll-snap-type:x mandatory;-webkit-overflow-scrolling:touch;padding-bottom:8px;scrollbar-width:none; }
  .h-row::-webkit-scrollbar { display:none; }
  .h-card { flex-shrink:0;width:130px;background:none;border:none;cursor:pointer;text-align:left;scroll-snap-align:start;padding:0; }
  .h-card:active { transform:scale(.96); }
  .h-art { width:130px;height:130px;border-radius:12px;background:var(--su2);overflow:hidden;display:flex;align-items:center;justify-content:center;margin-bottom:8px; }
  .h-art img { width:100%;height:100%;object-fit:cover; }
  .h-card-title { font-size:12.5px;font-weight:600;color:var(--t1);overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }
  .h-card-sub { font-size:11px;color:var(--t3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:2px; }

  .st-card { flex-shrink:0;width:90px;background:none;border:none;cursor:pointer;text-align:center;scroll-snap-align:start;padding:0; }
  .st-card:active { transform:scale(.92); }
  .st-art { width:90px;height:90px;border-radius:50%;background:var(--su2);overflow:hidden;margin:0 auto 8px;border:2px solid var(--br2); }
  .st-art img { width:100%;height:100%;object-fit:cover; }
  .st-title { font-size:11px;font-weight:500;color:var(--t2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }

  .stats-bar { display:flex;align-items:center;background:rgba(12,12,24,.9);border:1px solid var(--brd);border-radius:var(--r-m);padding:14px 6px;margin-bottom:20px;backdrop-filter:blur(20px); }
  .stat-item { flex:1;text-align:center; }
  .stat-val { font-family:var(--fn);font-size:22px;font-weight:800;color:var(--a5);line-height:1;min-height:26px;display:flex;align-items:center;justify-content:center; }
  .stat-key { font-family:var(--fm);font-size:8.5px;color:var(--t4);letter-spacing:.12em;margin-top:4px; }
  .stat-div { width:1px;height:36px;background:var(--brd);flex-shrink:0; }

  .start-hint { background:rgba(12,12,24,.9);border:1px dashed var(--br2);border-radius:var(--r-l);padding:28px 20px;text-align:center;margin-bottom:20px; }
  .hint-text { font-size:13px;color:var(--t3);line-height:1.6; }

  @media (max-width: 520px) {
    .h-hdr { gap: 5px; padding: calc(var(--st) + 8px) 10px 8px; }
    .wordmark { font-size: 14px; letter-spacing: .1em; }
    .sync-pill { padding: 3px 7px; font-size: 8px; letter-spacing: .04em; max-width: 112px; overflow: hidden; text-overflow: ellipsis; }
    .h-hdr .chip { padding: 4px 8px !important; font-size: 10.5px !important; }
    .h-hdr .ibtn { width: 30px !important; height: 30px !important; min-width: 30px !important; min-height: 30px !important; }
    .avatar-btn { width: 34px; min-width: 34px; min-height: 34px; flex-shrink: 0; }
    .avatar { width: 30px; height: 30px; font-size: 12px; }
    .feat-body { max-width: 78%; padding: 14px; }
    .feat-title { font-size: 17px; }
    .feat-art { width: 84px; height: 84px; right: 6px; }
  }
</style>
