<script>
  import { fly } from 'svelte/transition';
  import { queue, qIdx, playing, pos, dur, pct, vol, muted, shuffle, repeat,
    currentSong, buffering, togglePlay, skipNext, skipPrev, seekTo, addToQueue,
    removeFromQueue, clearQueue, playSong, getAudio,
    shuffleMode, cycleShuffleMode, startRadio, playNext, reorderQueue,
    eqEnabled, eqPreset, EQ_PRESETS, applyEqPreset, crossfadeSec,
    playbackRate, sleepMode, sleepRemainingSec, setSleepTimer,
    setPlayerVolume, togglePlayerMute } from '$lib/stores/player.js';
  import { liked, toggleLike, playlists, addSongToPlaylist, page, showToast, shareItem, downloadTrack, navigateTo, navigateBack } from '$lib/stores/app.js';
  import { connectDevices, activeTargetDevice, selectConnectTarget, connectDeviceId } from '$lib/services/connect.js';
  import SongRow from '../components/SongRow.svelte';
  import Lyrics from '../components/Lyrics.svelte';
  import ConnectModal from '../components/ConnectModal.svelte';
  import Icon from '../components/Icon.svelte';

  $: isLiked = $currentSong ? $liked.some(s => s.id === $currentSong.id) : false;
  const fmt = s => s > 0 ? `${Math.floor(s/60)}:${String(Math.floor(s%60)).padStart(2,'0')}` : '0:00';

  let showQueue  = false;
  let showLyrics = false;
  let showMenu   = false;
  let showMenuPL = false;
  let showDspSheet = false;
  let showConnectModal = false;

  const SLEEP_OPTS = [
    { id: 'off', label: 'Off' },
    { id: 5, label: '5m' },
    { id: 15, label: '15m' },
    { id: 30, label: '30m' },
    { id: 60, label: '60m' },
    { id: 'track', label: 'End of track' },
  ];
  const SPEED_OPTS = [0.8, 1.0, 1.2, 1.5];

  function closeMenu() { showMenu = false; showMenuPL = false; }
  $: sliderVal = $pct;
  $: volVal = Math.round(($vol ?? 0.85) * 100);

  function onSeek(e) { seekTo((parseFloat(e.target.value)/100) * $dur); }
  function cycleRepeat() { repeat.update(r => r==='off'?'all':r==='all'?'one':'off'); }

  // ── Animation Logic Updates ──────────────────────────────────────────────
  let discPhase = 'stopped';
  let spinAngle = 0;
  let spinRaf;
  let lastTs;
  let spinSpeed = 0;

  const NORMAL_SPEED   = 360 / 18000;
  // Removed MAX_SPIN_SPEED as we don't want it to spin crazy fast anymore
  const SPINUP_RATE    = 0.0004;
  const SPINDOWN_RATE  = 0.0012; // Increased braking power for "sudden" stop

  function animateDisc(ts) {
    if (!lastTs) lastTs = ts;
    const dt = Math.min(ts - lastTs, 64);
    lastTs = ts;

    if (discPhase === 'spinup') {
      spinSpeed = Math.min(spinSpeed + SPINUP_RATE * dt, NORMAL_SPEED);
      spinAngle += spinSpeed * dt;
      if (spinSpeed >= NORMAL_SPEED - 0.00001) discPhase = 'playing';
      spinRaf = requestAnimationFrame(animateDisc);

    } else if (discPhase === 'playing') {
      spinAngle += NORMAL_SPEED * dt;
      spinRaf = requestAnimationFrame(animateDisc);

    } else if (discPhase === 'spindown') {
      // FIX 1: Removed the "ramp up to max speed" logic.
      // Now it strictly decelerates (brakes) from current speed.
      spinSpeed = Math.max(spinSpeed - SPINDOWN_RATE * dt, 0);
      spinAngle += spinSpeed * dt;

      if (spinSpeed <= 0) {
        discPhase = 'stopped';
        spinSpeed = 0;
        // Bug 5 fix: do NOT reset spinAngle — disc freezes at its natural stop angle
      } else {
        spinRaf = requestAnimationFrame(animateDisc);
      }
    }
  }

  // React to $playing changes
  let prevPlaying = false;
  $: {
    if ($playing && !prevPlaying) {
      cancelAnimationFrame(spinRaf);
      lastTs = null;
      if (discPhase === 'stopped') spinSpeed = 0;
      discPhase = 'spinup';
      spinRaf = requestAnimationFrame(animateDisc);
    } else if (!$playing && prevPlaying) {
      if (discPhase === 'playing' || discPhase === 'spinup') {
        cancelAnimationFrame(spinRaf);
        lastTs = null;
        discPhase = 'spindown';
        spinRaf = requestAnimationFrame(animateDisc);
      }
    }
    prevPlaying = $playing;
  }

  $: discTransform = `rotate(${spinAngle % 360}deg)`;
  $: discGlow = discPhase !== 'stopped'
    ? '0 0 60px rgba(245,158,11,.5), 0 0 120px rgba(220,38,38,.2), 0 0 200px rgba(245,158,11,.08)'
    : '0 16px 48px rgba(0,0,0,.7)';

  // FIX 3: Safe Play Handler
  // Prevents toggling if no song is loaded or if player state is desynced
  const handlePlayPause = () => {
    if (!$currentSong) return;
    togglePlay();
  };
</script>

<div class="ps" in:fly={{ y:20, duration:300 }}>
  {#if $currentSong?.coverUrl}
    <div class="amb-bg">
      <img src={$currentSong.coverUrl} alt="" class="amb-img" />
      <div class="amb-overlay"></div>
    </div>
  {/if}
  <header class="hdr">
    <button class="ctrl-btn" on:click={navigateBack} aria-label="Back">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
        <path d="M19 12H5M12 5l-7 7 7 7"/>
      </svg>
    </button>
    <div style="flex:1;text-align:center">
      <span style="font-family:var(--fm);font-size:9px;color:var(--t3);letter-spacing:.15em;text-transform:uppercase">
        {showQueue ? 'Queue' : 'Now Playing'}
      </span>
    </div>
    <button class="ctrl-btn" class:on={showQueue} on:click={() => showQueue=!showQueue}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
        <line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/>
        <line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/>
        <line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/>
      </svg>
    </button>
  </header>

  {#if !showQueue}
    <div class="player-body">

      <div class="art-outer" style="box-shadow:{discGlow}">
        <div class="vinyl-ring">
          <div class="vinyl-disc" style="transform:{discTransform}">
            {#if $currentSong?.coverUrl}
              <img src={$currentSong.coverUrl} alt="" class="art-img"/>
            {:else}
              <div class="art-fallback">
                <div class="art-grooves"></div>
                <div class="disc-hub"><div class="disc-dot"></div></div>
              </div>
            {/if}
            <div class="vinyl-shine"></div>
          </div>
          <div class="vinyl-center-hole"></div>
        </div>

        <div class="speed-ring" class:fast={discPhase==='spindown' && spinSpeed > NORMAL_SPEED}></div>

        {#if $buffering}
          <div class="art-loading"><span class="spinner"></span></div>
        {:else if discPhase !== 'stopped'}
          <div class="art-eq-badge">
            <div class="eq">
              {#each ['.42s','.36s','.48s','.4s'] as d,i}
                <div class="eq-bar" style="--d:{d};--delay:{i*.09}s"></div>
              {/each}
            </div>
          </div>
        {/if}
      </div>

      <div class="song-info">
        <div class="si-title">{$currentSong?.title ?? 'Nothing playing'}</div>
        <div class="si-artist">{$currentSong?.artist ?? 'Search & add songs to play'}</div>
        {#if $currentSong?.album}
          <div style="margin-top:6px;display:flex;align-items:center;justify-content:center">
            <button class="chip" style="font-size:11px;padding:3px 10px"
              on:click={() => {
                if ($currentSong.albumId) navigateTo('collection', $currentSong.albumId, 'albums');
                else navigateTo('search');
              }}>
              <Icon name="music" size={11} />
              <span>Movie / Album: {$currentSong.album}</span>
            </button>
          </div>
        {/if}
        {#if $currentSong?.source}
          <span class="src-pill {$currentSong.source}" style="margin-top:8px;display:inline-flex">{$currentSong.source}</span>
        {/if}
        {#if $activeTargetDevice}
          <div style="margin-top:8px;display:flex;align-items:center;justify-content:center;gap:8px;flex-wrap:wrap">
            <span class="chip on" style="font-size:11px;padding:3px 10px">
              <Icon name="cast" size={12} />
              <span>Playing on {$activeTargetDevice.name}</span>
            </span>
            <button class="chip" style="font-size:11px;padding:3px 10px" on:click={() => selectConnectTarget(connectDeviceId)}>Switch Here</button>
          </div>
        {/if}
      </div>

      <div class="like-row">
        <button class="ibtn" class:liked={isLiked} style="width:38px;height:38px"
          on:click={() => $currentSong && toggleLike($currentSong)}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill={isLiked?'currentColor':'none'} stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>
          </svg>
        </button>
        <button class="chip" style="padding:5px 10px;font-size:11px;display:inline-flex;align-items:center;gap:5px"
          class:on={$eqEnabled || ($sleepMode && $sleepMode !== 'off') || $playbackRate !== 1}
          on:click={() => (showDspSheet = true)} title="EQ, Crossfade & Sleep Timer">
          <span>EQ{$eqEnabled ? ` · ${$eqPreset}` : ''}</span>
          {#if $sleepMode && $sleepMode !== 'off'}
            <span style="display:inline-flex;align-items:center;gap:3px;color:var(--a6)">
              <span>·</span>
              <Icon name="clock" size={11} />
              <span>{$sleepMode === 'track' ? 'End' : `${Math.max(1, Math.ceil(($sleepRemainingSec || 0) / 60))}m`}</span>
            </span>
          {/if}
        </button>
        <button class="ibtn" style="width:36px;height:36px;position:relative" title="Syncy Connect Devices"
          on:click={() => (showConnectModal = true)}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/>
          </svg>
          {#if $connectDevices.length > 1}
            <span style="position:absolute;top:5px;right:5px;width:6px;height:6px;border-radius:50%;background:var(--a4)"></span>
          {/if}
        </button>
        <div style="flex:1"></div>
        <!-- 3-dot menu -->
        <div style="position:relative">
          <button class="ibtn" style="width:38px;height:38px" title="More options"
            on:click={() => { showMenu = !showMenu; showMenuPL = false; }}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" stroke="none">
              <circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/>
            </svg>
          </button>
          {#if showMenu}
            <div class="td-dropdown">
              <button class="td-opt" on:click={() => { $currentSong && startRadio($currentSong); closeMenu(); }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="2"/><path d="M16.24 7.76a6 6 0 0 1 0 8.49m-8.48-.01a6 6 0 0 1 0-8.49m11.31-2.82a10 10 0 0 1 0 14.14m-14.14 0a10 10 0 0 1 0-14.14"/></svg>
                <span>Start Song Radio</span>
              </button>
              <button class="td-opt" on:click={() => { $currentSong && playNext($currentSong); showToast('Playing next'); closeMenu(); }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polygon points="5 4 15 12 5 20 5 4"/><line x1="19" y1="5" x2="19" y2="19"/></svg>
                <span>Play Next</span>
              </button>
              <button class="td-opt" on:click={() => { $currentSong && shareItem($currentSong.id, 'track'); closeMenu(); }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>
                <span>Share</span>
              </button>
              <button class="td-opt" on:click={() => { showLyrics = !showLyrics; closeMenu(); }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="3" y1="8" x2="21" y2="8"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="16" x2="12" y2="16"/></svg>
                <span>Lyrics</span>
              </button>
              <button class="td-opt" on:click={() => { showDspSheet = true; closeMenu(); }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/></svg>
                <span>EQ, Speed & Sleep Timer</span>
              </button>
              <button class="td-opt" on:click={() => { navigateTo('settings'); closeMenu(); }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4"/></svg>
                <span>Audio Settings</span>
              </button>
              <button class="td-opt" on:click={() => { $currentSong && downloadTrack($currentSong); closeMenu(); }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>
                <span>Download Offline</span>
              </button>
              <div class="td-divider"></div>
              <button class="td-opt" on:click={() => showMenuPL = !showMenuPL}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                <span>Add to Playlist</span>
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" style="margin-left:auto"><polyline points="9 18 15 12 9 6"/></svg>
              </button>
              {#if showMenuPL}
                <div class="td-sub">
                  {#if $playlists.length === 0}
                    <div style="padding:8px 14px;font-size:12px;color:var(--t3)">No playlists yet</div>
                  {:else}
                    {#each $playlists as pl}
                      <button class="td-opt" on:click={() => { addSongToPlaylist(pl.id, $currentSong); showToast(`Added to "${pl.name}"`); closeMenu(); }}>
                        <span>{pl.name}</span>
                        <span style="font-family:var(--fm);font-size:10px;color:var(--t3);margin-left:auto">{pl.songs.length}</span>
                      </button>
                    {/each}
                  {/if}
                </div>
              {/if}
              <button class="td-opt" on:click={() => { $currentSong && addToQueue($currentSong); showToast('Added to queue'); closeMenu(); }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>
                <span>Add to Queue</span>
              </button>
              <div class="td-divider"></div>
              <button class="td-opt" class:liked={isLiked} on:click={() => { $currentSong && toggleLike($currentSong); showToast(isLiked?'Removed from favourites':'Added to favourites'); closeMenu(); }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill={isLiked?'currentColor':'none'} stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
                <span>{isLiked ? 'Remove from Favourites' : 'Add to Favourites'}</span>
              </button>
            </div>
          {/if}
        </div>
      </div>
      {#if showMenu}
        <div style="position:fixed;inset:0;z-index:48" on:click={closeMenu} role="button" tabindex="-1" on:keydown={() => {}}></div>
      {/if}

      <div class="seek-area">
        <input type="range" min="0" max="100" step="0.1" value={sliderVal}
          style="--pct:{sliderVal}%" on:input={onSeek} disabled={!$currentSong} />
        <div class="time-row">
          <span style="font-family:var(--fm);font-size:10.5px;color:var(--t3)">{fmt($pos)}</span>
          <span style="font-family:var(--fm);font-size:10.5px;color:var(--t3)">{fmt($dur)}</span>
        </div>
      </div>

      <div class="controls">
        <button class="ctrl-btn" class:on={$shuffleMode !== 'off'} style="position:relative"
          title={$shuffleMode === 'smart' ? 'Smart Shuffle' : $shuffleMode === 'on' ? 'Shuffle On' : 'Shuffle Off'}
          on:click={cycleShuffleMode}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
            <polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/>
            <polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/>
          </svg>
          {#if $shuffleMode === 'smart'}
            <span style="position:absolute;top:-2px;right:-2px;background:var(--a5);border-radius:50%;width:13px;height:13px;display:flex;align-items:center;justify-content:center;color:#05050d">
              <Icon name="sparkles" size={8} />
            </span>
          {/if}
        </button>
        <button class="ctrl-btn" style="padding:9px" on:click={skipPrev} disabled={!$currentSong}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
            <path d="M6 6h2v12H6zm3.5 6 8.5 6V6l-8.5 6z"/>
          </svg>
        </button>
        
        <button class="ctrl-play" on:click={handlePlayPause} disabled={!$currentSong}>
          {#if $playing}
            <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>
          {:else}
            <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
          {/if}
        </button>
        
        <button class="ctrl-btn" style="padding:9px" on:click={skipNext} disabled={!$currentSong}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
            <path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z"/>
          </svg>
        </button>
        <button class="ctrl-btn" class:on={$repeat!=='off'} style="position:relative" on:click={cycleRepeat}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
            <polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/>
            <polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>
          </svg>
          {#if $repeat==='one'}
            <span style="position:absolute;top:-2px;right:-2px;background:var(--a4);border-radius:50%;width:12px;height:12px;font-size:7px;display:flex;align-items:center;justify-content:center;color:#000;font-weight:800;font-family:var(--fm)">1</span>
          {/if}
        </button>
      </div>

      <div class="vol-row">
        <button class="ctrl-btn" style="padding:5px" on:click={togglePlayerMute}>
          {#if $muted}
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
              <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>
              <line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/>
            </svg>
          {:else}
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
              <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>
              <path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07"/>
            </svg>
          {/if}
        </button>
        <input type="range" min="0" max="100" value={volVal} style="--pct:{volVal}%" on:input={e => setPlayerVolume(Number(e.target.value) / 100)} />
        <span style="font-family:var(--fm);font-size:10px;color:var(--t3);width:28px;text-align:right">{volVal}</span>
      </div>

      <div style="height: 8px"></div>
      {#if $currentSong}
        <Lyrics songId={$currentSong.id} onClose={() => {}} />
      {/if}

    </div>

  {:else}
    <div class="queue-panel">
      <div class="qhdr">
        <span style="font-family:var(--fn);font-size:14px;font-weight:700">Queue</span>
        <span style="color:var(--t3);font-size:12px">({$queue.length})</span>
        <div style="flex:1"></div>
        {#if $queue.length > 0}
          <button style="background:none;border:none;cursor:pointer;color:var(--t3);font-size:12px"
            on:click={clearQueue}>Clear</button>
        {/if}
      </div>
      <div class="qlist">
        {#if $queue.length === 0}
          <div style="padding:48px;text-align:center;color:var(--t3);font-size:13px">Queue is empty</div>
        {:else}
          {#each $queue as song, i (`${song.id}_${i}`)}
            <div style="display:flex;align-items:center;gap:4px">
              <div style="flex:1;min-width:0">
                <SongRow {song} index={i+1} context="queue"
                  on:play={() => { qIdx.set(i); playSong(song); }}
                  on:remove={() => removeFromQueue(i)}
                />
              </div>
              <div style="display:flex;flex-direction:column;gap:2px;padding-right:6px">
                {#if i > 0}
                  <button class="ibtn" style="width:24px;height:22px;min-width:24px;min-height:22px" title="Move Up" on:click={() => reorderQueue(i, i - 1)}>
                    <Icon name="arrowUp" size={11} />
                  </button>
                {/if}
                {#if i < $queue.length - 1}
                  <button class="ibtn" style="width:24px;height:22px;min-width:24px;min-height:22px;transform:rotate(180deg)" title="Move Down" on:click={() => reorderQueue(i, i + 1)}>
                    <Icon name="arrowUp" size={11} />
                  </button>
                {/if}
              </div>
            </div>
          {/each}
          {#if $currentSong}
            <div style="padding:12px 14px">
              <button class="chip" style="width:100%;padding:9px;font-size:12px" on:click={() => startRadio($currentSong)}>
                <Icon name="sparkles" size={13} />
                <span>Replenish with Song Radio</span>
              </button>
            </div>
          {/if}
        {/if}
      </div>
    </div>
  {/if}
</div>

{#if showDspSheet}
  <div class="sheet-backdrop" on:click|self={() => (showDspSheet = false)} on:keydown={e => e.key === 'Escape' && (showDspSheet = false)} role="presentation" tabindex="-1">
    <div class="sheet-panel" role="dialog" aria-modal="true" aria-label="Audio DSP and Sleep Timer">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px">
        <div style="font-family:var(--fd);font-size:16px;font-weight:800;color:var(--t1)">Audio DSP & Sleep Timer</div>
        <button class="ibtn" on:click={() => (showDspSheet = false)} aria-label="Close">
          <Icon name="close" size={16} />
        </button>
      </div>

      <div style="margin-bottom:14px">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">
          <span style="font-size:12.5px;font-weight:700;color:var(--t2)">10-Band Equalizer</span>
          <button class="chip" class:on={$eqEnabled} style="font-size:11px;padding:3px 10px"
            on:click={() => eqEnabled.update(v => !v)}>{$eqEnabled ? 'Enabled' : 'Bypassed'}</button>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:6px">
          {#each Object.keys(EQ_PRESETS) as preset}
            <button class="chip" class:on={$eqPreset === preset} style="font-size:11.5px;padding:5px 10px;text-transform:capitalize"
              on:click={() => applyEqPreset(preset)}>{preset}</button>
          {/each}
        </div>
      </div>

      <div style="margin-bottom:14px">
        <div style="display:flex;justify-content:space-between;font-size:12.5px;color:var(--t2);margin-bottom:6px">
          <span>Crossfade Duration</span>
          <span style="font-family:var(--fm);color:var(--a6)">{$crossfadeSec}s</span>
        </div>
        <input type="range" min="0" max="12" step="1" bind:value={$crossfadeSec} style="--pct:{($crossfadeSec/12)*100}%" />
      </div>

      <div style="margin-bottom:14px">
        <div style="font-size:12.5px;font-weight:700;color:var(--t2);margin-bottom:8px">Playback Speed</div>
        <div style="display:flex;gap:6px">
          {#each SPEED_OPTS as spd}
            <button class="chip" class:on={$playbackRate === spd} style="flex:1;padding:6px;font-size:12px"
              on:click={() => playbackRate.set(spd)}>{spd}x</button>
          {/each}
        </div>
      </div>

      <div>
        <div style="font-size:12.5px;font-weight:700;color:var(--t2);margin-bottom:8px">
          Sleep Timer {#if $sleepMode && $sleepMode !== 'off' && $sleepRemainingSec}· {Math.ceil($sleepRemainingSec / 60)}m left{/if}
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:6px">
          {#each SLEEP_OPTS as opt}
            <button class="chip" class:on={($sleepMode || 'off') === opt.id} style="font-size:11.5px;padding:6px 10px"
              on:click={() => { setSleepTimer(opt.id); showToast(opt.id === 'off' ? 'Sleep timer cancelled' : `Sleep timer: ${opt.label}`); }}>
              {opt.label}
            </button>
          {/each}
        </div>
      </div>
    </div>
  </div>
{/if}

{#if showConnectModal}
  <ConnectModal on:close={() => (showConnectModal = false)} />
{/if}

<style>
  .ps { height:100%;display:flex;flex-direction:column;overflow:hidden;position:relative;background:transparent; }
  .player-body { flex:1;overflow-y:auto;padding:8px 20px 20px;display:flex;flex-direction:column;align-items:center;gap:14px;position:relative;z-index:1; }
  /* Cinematic ambient background */
  .amb-bg { position:absolute;inset:0;z-index:0;overflow:hidden;pointer-events:none; }
  .amb-img { position:absolute;width:160%;height:160%;top:-30%;left:-30%;object-fit:cover;filter:blur(40px) brightness(.35) saturate(1.4);animation:ambPan 28s ease-in-out infinite alternate;will-change:transform; }
  @keyframes ambPan { from{transform:scale(1) translate(0,0)} to{transform:scale(1.14) translate(6%,-7%)} }
  .amb-overlay { position:absolute;inset:0;background:linear-gradient(to bottom,rgba(5,5,14,.7) 0%,rgba(5,5,14,.2) 45%,rgba(5,5,14,.92) 100%); }

  /* ── VINYL DISC ─────────────────────────────────── */
  .art-outer {
    width:min(240px,66vw); aspect-ratio:1;
    border-radius:50%; flex-shrink:0;
    position:relative; margin-top:6px;
    transition:box-shadow 1.2s ease;
  }
  .vinyl-ring {
    width:100%; height:100%; border-radius:50%;
    background:conic-gradient(
      from 0deg,
      #161024 0deg 20deg, #0c0818 20deg 40deg,
      #161024 40deg 60deg, #0c0818 60deg 80deg,
      #161024 80deg 100deg, #0c0818 100deg 120deg,
      #161024 120deg 140deg, #0c0818 140deg 160deg,
      #161024 160deg 180deg, #0c0818 180deg 200deg,
      #161024 200deg 220deg, #0c0818 220deg 240deg,
      #161024 240deg 260deg, #0c0818 260deg 280deg,
      #161024 280deg 300deg, #0c0818 300deg 320deg,
      #161024 320deg 340deg, #0c0818 340deg 360deg
    );
    position:relative; overflow:hidden;
    border:2px solid rgba(245,158,11,.08);
    box-shadow:inset 0 0 30px rgba(0,0,0,.8);
  }
  .vinyl-disc {
    width:100%; height:100%; border-radius:50%;
    position:relative; overflow:hidden;
    will-change:transform;
  }
  .art-img   { width:100%;height:100%;object-fit:cover;border-radius:50%; }
  .art-fallback {
    width:100%;height:100%;border-radius:50%;
    background:radial-gradient(circle at 40% 35%, #2a1a4a 0%, #0f0a1a 60%, #07050f 100%);
    display:flex;align-items:center;justify-content:center;position:relative;
  }
  .art-grooves {
    position:absolute;inset:0;border-radius:50%;
    background:repeating-radial-gradient(circle,transparent 0px,transparent 8px,rgba(255,255,255,.015) 8px,rgba(255,255,255,.015) 9px);
  }
  .disc-hub {
    width:28%;height:28%;border-radius:50%;
    background:radial-gradient(circle,#1a1028,#08050f);
    border:1.5px solid rgba(245,158,11,.15);
    display:flex;align-items:center;justify-content:center;
    position:relative;z-index:2;
  }
  .disc-dot { width:8px;height:8px;border-radius:50%;background:var(--a5);box-shadow:0 0 14px var(--ga); }
  .vinyl-shine {
    position:absolute;inset:0;border-radius:50%;
    background:conic-gradient(from 120deg, rgba(255,255,255,.07) 0deg 40deg, transparent 40deg 360deg);
    pointer-events:none;
  }
  .vinyl-center-hole {
    position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);
    width:6%;height:6%;border-radius:50%;background:#000;
    border:1px solid rgba(255,255,255,.1);z-index:10;
  }
  .speed-ring {
    position:absolute;inset:-3px;border-radius:50%;
    border:2px solid transparent;
    transition:border-color .3s, box-shadow .3s;pointer-events:none;
  }
  .speed-ring.fast {
    border-color:rgba(245,158,11,.6);
    box-shadow:0 0 30px rgba(245,158,11,.4), inset 0 0 20px rgba(245,158,11,.1);
    animation:fastRing .15s linear infinite;
  }
  @keyframes fastRing {
    0%   { border-color: rgba(245,158,11,.6); }
    33%  { border-color: rgba(220,38,38,.7); }
    66%  { border-color: rgba(245,158,11,.5); }
    100% { border-color: rgba(220,38,38,.6); }
  }
  .art-eq-badge { position:absolute;bottom:14px;right:14px; }
  .art-loading  { position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.35);border-radius:50%; }

  .song-info   { width:100%;text-align:center; }
  .si-title    { font-family:var(--fn);font-size:20px;font-weight:700;line-height:1.3; }
  .si-artist   { font-size:13px;color:var(--t2);margin-top:5px; }
  .like-row    { width:100%;display:flex;justify-content:flex-end; }
  .seek-area   { width:100%; }
  .time-row    { display:flex;justify-content:space-between;margin-top:5px; }
  .controls    { display:flex;align-items:center;gap:8px;width:100%;justify-content:center; }
  .vol-row     { display:flex;align-items:center;gap:8px;width:100%; }

  .queue-panel { flex:1;display:flex;flex-direction:column;overflow:hidden; }
  .qhdr        { display:flex;align-items:center;gap:6px;padding:12px 16px;border-bottom:1px solid var(--brd); }
  .qlist       { flex:1;overflow-y:auto;padding:6px 8px; }

  /* ── 3-DOT DROPDOWN ──────────────────────────── */
  .td-dropdown {
    position:absolute; right:0; bottom:calc(100% + 8px);
    background:var(--bg3, #1a1a2e); border:1px solid rgba(255,255,255,.08);
    border-radius:14px; padding:6px; z-index:55;
    min-width:220px; max-height:380px; overflow-y:auto;
    box-shadow:0 12px 40px rgba(0,0,0,.7), 0 0 0 1px rgba(255,255,255,.04);
    backdrop-filter:blur(20px);
  }
  .td-opt {
    display:flex; align-items:center; gap:12px;
    width:100%; padding:11px 14px; background:none; border:none;
    cursor:pointer; color:var(--t1, #e5e5e5); font-size:14px; font-family:var(--fn, system-ui);
    border-radius:10px; transition:background .12s;
    text-align:left;
  }
  .td-opt:hover { background:rgba(255,255,255,.06); }
  .td-opt:active { background:rgba(255,255,255,.1); transform:scale(.97); }
  .td-opt.liked svg { color:var(--a5, #f59e0b); }
  .td-opt span { flex-shrink:0; }
  .td-divider { height:1px; background:rgba(255,255,255,.06); margin:4px 8px; }
  .td-sub {
    margin:0 6px 4px; padding:4px; border-radius:8px;
    background:rgba(255,255,255,.03); max-height:160px; overflow-y:auto;
  }
  .td-sub .td-opt { padding:8px 12px; font-size:13px; }
</style>