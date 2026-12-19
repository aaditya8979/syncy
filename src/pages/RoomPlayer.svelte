<script>
  import { onMount, onDestroy, createEventDispatcher } from 'svelte';
  import { fly, fade, scale } from 'svelte/transition';
  import { backOut } from 'svelte/easing';
  import { user, showToast } from '$lib/stores/app.js';
  import { searchMusic } from '$lib/services/musicApi.js';
  import Icon from '../components/Icon.svelte';
  import {
    roomState, roomName, roomMembers, roomQueue, roomSong, roomPlaying,
    roomPos, roomDur, roomPoll, isRoomHost, coHostMode, canControlRoom,
    syncLatencyMs, roomReactions, roomNeedsUnmute,
    joinRoom, joinRoomApi, leaveRoom, deleteRoom, resumeRoomAudio,
    roomTogglePlay, roomSeek, roomSetVolume,
    addToRoomQueue, nextTrack, prevTrack, removeFromRoomQueue,
    upvoteRoomQueue, sendRoomReaction, toggleCoHostMode,
    startPoll, votePoll, endPoll, getInviteLink, playTrack,
  } from '$lib/services/room.js';

  export let roomId;
  const D = createEventDispatcher();

  let loading = true, vol = 0.85, tab = 'queue';
  let searchQ = '', results = [], searching = false, sTimer;
  let copied = false;
  let pollQ = '', pollOpts = ['', ''], showPollCreate = false;
  let needsPass = false, passInput = '', passErr = '', entering = false;

  const REACTIONS = [
    { icon: 'flame', label: 'Fire' },
    { icon: 'heart', label: 'Love' },
    { icon: 'bolt', label: 'Vibe' },
    { icon: 'music', label: 'Note' },
    { icon: 'sparkles', label: 'Magic' },
  ];

  $: {
    clearTimeout(sTimer);
    if (searchQ.trim()) {
      searching = true;
      sTimer = setTimeout(async () => {
        try { results = await searchMusic(searchQ); }
        catch { results = []; }
        finally { searching = false; }
      }, 360);
    } else { results = []; searching = false; }
  }

  async function attemptEnter(pass = '') {
    entering = true;
    passErr = '';
    try {
      const meta = await joinRoomApi(roomId, pass);
      needsPass = false;
      const username = $user.user_metadata?.username || $user.email?.split('@')[0] || 'Guest';
      await joinRoom(roomId, $user.id, username, meta.isHost, () => D('leave'), meta);
      loading = false;
    } catch (e) {
      if (e.requiresPasscode) {
        needsPass = true;
        loading = false;
        passErr = pass ? (e.message || 'Incorrect passcode') : '';
      } else {
        showToast(e.message || 'Unable to enter room');
        D('leave');
      }
    } finally {
      entering = false;
    }
  }

  onMount(() => attemptEnter(''));
  onDestroy(() => { leaveRoom(); });

  function doAddSong(song) {
    addToRoomQueue(song);
    showToast(`Added "${song.title}"`);
  }

  function copyInvite() {
    const link = getInviteLink();
    navigator.clipboard?.writeText(link).catch(() => {});
    copied = true;
    showToast('Invite link copied');
    setTimeout(() => copied = false, 2000);
  }

  function doCreatePoll() {
    const opts = pollOpts.filter(o => o.trim());
    if (!pollQ.trim() || opts.length < 2) { showToast('Need question + 2 options'); return; }
    startPoll(pollQ.trim(), opts.map(o => o.trim()));
    showPollCreate = false;
    pollQ = ''; pollOpts = ['', ''];
    showToast('Poll started');
  }

  async function handleEndRoom() {
    await deleteRoom(roomId);
    showToast('Room closed');
    D('leave');
  }

  const fmt = s => s > 0 ? `${Math.floor(s/60)}:${String(Math.floor(s%60)).padStart(2,'0')}` : '0:00';
  $: pct = $roomDur > 0 ? ($roomPos / $roomDur) * 100 : 0;
  $: myVote = $roomPoll?.options?.findIndex(o => o.voters?.includes($user.id)) ?? -1;
  $: totalVotes = $roomPoll?.options?.reduce((a, o) => a + (o.votes || 0), 0) ?? 0;
</script>

{#if loading}
  <div style="height:100%;display:flex;align-items:center;justify-content:center;background:var(--bg0)">
    <span class="spinner"></span>
  </div>
{:else if needsPass}
  <div style="height:100%;display:flex;align-items:center;justify-content:center;padding:20px;background:var(--bg0)">
    <div style="width:100%;max-width:360px;background:var(--bg2);border:1px solid var(--br2);border-radius:18px;padding:22px;display:flex;flex-direction:column;gap:12px">
      <div style="display:flex;align-items:center;gap:8px;color:var(--a6);font-family:var(--fn);font-size:16px;font-weight:800">
        <Icon name="lock" size={18} />
        <span>Protected Jam Room</span>
      </div>
      <div style="font-size:12.5px;color:var(--t2)">Enter the passcode shared by the host to join this session.</div>
      <input class="inp" type="password" bind:value={passInput} placeholder="Room passcode…" on:keydown={e => e.key === 'Enter' && attemptEnter(passInput)} />
      {#if passErr}
        <div class="auth-err">{passErr}</div>
      {/if}
      <div style="display:flex;gap:8px">
        <button class="btn-ghost" style="flex:1" on:click={() => D('leave')}>Back</button>
        <button class="btn-primary" style="flex:1" disabled={entering || !passInput.trim()} on:click={() => attemptEnter(passInput)}>
          {entering ? 'Joining…' : 'Unlock'}
        </button>
      </div>
    </div>
  </div>
{:else}
<div class="rp" in:fly={{ y: 20, duration: 280 }}>

  <!-- Header -->
  <header class="rp-hdr">
    <button class="ctrl-btn" on:click={() => { leaveRoom(); D('leave'); }} aria-label="Leave room">
      <Icon name="arrowLeft" size={18} />
    </button>
    <div style="flex:1;min-width:0">
      <div class="rp-room-name">{$roomName || 'Jam Room'}</div>
      <div class="rp-meta">
        {$isRoomHost ? 'HOST' : ($coHostMode ? 'CO-HOST' : 'LISTENER')} · {$roomMembers.length} online
        {#if !$isRoomHost && $syncLatencyMs > 0}
          · <span style="color:var(--g)">{$syncLatencyMs}ms sync</span>
        {/if}
      </div>
    </div>
    {#if $isRoomHost}
      <button class="chip" class:on={$coHostMode} style="font-size:10.5px;padding:4px 9px" on:click={toggleCoHostMode} title="Allow guests to control playback">
        <Icon name="users" size={12} />
        <span>{$coHostMode ? 'Co-Host ON' : 'Co-Host'}</span>
      </button>
      <button class="chip" style="font-size:10.5px;padding:4px 9px;color:var(--r6);border-color:rgba(239,68,68,0.3)" on:click={handleEndRoom} title="Close session for everyone">
        End
      </button>
    {/if}
    {#if $roomPlaying}
      <div class="live-chip"><div class="live-dot"></div>LIVE</div>
    {/if}
    <button class="chip on" style="font-size:11px;padding:4px 10px" on:click={copyInvite}>
      <Icon name={copied ? 'check' : 'link'} size={12} />
      <span>{copied ? 'Copied' : 'Invite'}</span>
    </button>
  </header>

  {#if $roomNeedsUnmute}
    <div style="padding:8px 14px;background:rgba(245,158,11,0.14);border-bottom:1px solid rgba(245,158,11,0.3);display:flex;align-items:center;justify-content:space-between;gap:10px">
      <span style="font-size:12px;color:var(--a6);font-weight:600">Browser paused autoplay until you tap</span>
      <button class="btn-primary" style="padding:6px 12px;font-size:11.5px;border-radius:999px" on:click={resumeRoomAudio}>
        Tap to Sync Audio
      </button>
    </div>
  {/if}

  <!-- Player -->
  <div class="rp-player">
    <div class="rp-art" style="box-shadow:{$roomPlaying ? '0 0 50px rgba(245,158,11,.35)' : 'none'}">
      {#if $roomSong?.coverUrl}
        <img src={$roomSong.coverUrl} alt="" />
      {:else}
        <div class="rp-art-empty">
          <Icon name="music" size={28} strokeWidth={1.3} />
        </div>
      {/if}
    </div>

    <div class="rp-info">
      <div class="rp-title">{$roomSong?.title ?? 'Nothing playing'}</div>
      <div class="rp-artist">{$roomSong?.artist ?? 'Search and add songs below to start'}</div>
      {#if !$isRoomHost}
        <div class="rp-listener-tag">{$coHostMode ? 'CO-HOST PLAYBACK ENABLED' : 'HOST CONTROLS PLAYBACK'}</div>
      {/if}
    </div>

    <!-- Seek bar -->
    <div style="width:100%;padding:0 4px">
      <input type="range" min="0" max="100" step="0.1" value={pct}
        style="--pct:{pct}%"
        disabled={!$canControlRoom || !$roomSong}
        on:input={e => roomSeek((parseFloat(e.target.value) / 100) * $roomDur)} />
      <div style="display:flex;justify-content:space-between;margin-top:4px">
        <span class="rp-time">{fmt($roomPos)}</span>
        <span class="rp-time">{fmt($roomDur)}</span>
      </div>
    </div>

    <!-- Controls -->
    <div class="rp-controls">
      <button class="ctrl-btn" on:click={prevTrack} disabled={!$canControlRoom}>
        <Icon name="skipPrev" size={18} />
      </button>
      <button class="ctrl-play" on:click={roomTogglePlay} disabled={!$canControlRoom || !$roomSong}>
        <Icon name={$roomPlaying ? 'pause' : 'play'} size={20} />
      </button>
      <button class="ctrl-btn" on:click={nextTrack} disabled={!$canControlRoom}>
        <Icon name="skipNext" size={18} />
      </button>
      <input type="range" min="0" max="1" step="0.01" bind:value={vol}
        style="--pct:{vol*100}%;flex:1;margin-left:8px"
        on:input={() => roomSetVolume(vol)} />
    </div>

    <!-- Live SVG Reactions Bar -->
    <div style="display:flex;align-items:center;justify-content:center;gap:6px;margin-top:4px;flex-wrap:wrap">
      {#each REACTIONS as rx}
        <button class="chip" style="padding:5px 10px;font-size:11px"
          on:click={() => sendRoomReaction(rx.icon, rx.label)}>
          <Icon name={rx.icon} size={13} />
          <span>{rx.label}</span>
        </button>
      {/each}
    </div>
  </div>

  <!-- Tab Pills -->
  <div class="rp-tabs">
    <button class="pill" class:on={tab==='queue'} on:click={() => tab='queue'}>Queue ({$roomQueue.length})</button>
    <button class="pill" class:on={tab==='search'} on:click={() => tab='search'}>Search</button>
    <button class="pill" class:on={tab==='members'} on:click={() => tab='members'}>Online ({$roomMembers.length})</button>
    {#if $isRoomHost}
      <button class="pill" class:on={tab==='polls'} on:click={() => tab='polls'}>Polls</button>
    {/if}
  </div>

  <!-- Tab Content -->
  <div class="rp-content">
    {#if tab === 'queue'}
      {#if $roomQueue.length === 0}
        <div class="rp-empty">Queue empty. Switch to Search tab to add songs.</div>
      {:else}
        {#each $roomQueue as song, i}
          {@const hasVoted = (song.voters || []).includes($user.id)}
          <div class="song-row" class:active={$roomSong?.id === song.id}
            role="button" tabindex="0"
            on:click={() => { if ($canControlRoom) playTrack(song); }}
            on:keydown={e => e.key==='Enter' && $canControlRoom && playTrack(song)}>
            <span class="s-idx">{i + 1}</span>
            {#if song.coverUrl}<img src={song.coverUrl} alt="" class="s-thumb" />{:else}<div class="s-thumb"></div>{/if}
            <div class="s-meta">
              <div class="s-title" class:on={$roomSong?.id === song.id}>{song.title}</div>
              <div class="s-artist">{song.artist}</div>
            </div>
            <button class="chip" class:on={hasVoted} style="padding:3px 8px;font-size:11px;margin-right:4px"
              on:click|stopPropagation={() => upvoteRoomQueue(song.id)} title="Vote to play sooner">
              <Icon name="arrowUp" size={11} />
              <span>{song.votes || 0}</span>
            </button>
            {#if $isRoomHost}
              <button class="ibtn" style="width:28px;height:28px;min-width:28px;min-height:28px" on:click|stopPropagation={() => removeFromRoomQueue(song.id)} title="Remove">
                <Icon name="close" size={12} />
              </button>
            {/if}
          </div>
        {/each}
      {/if}

    {:else if tab === 'search'}
      <div class="srch" style="margin-bottom:10px">
        <span class="srch-ic">
          <Icon name="search" size={14} />
        </span>
        <input class="srch-inp" type="search" bind:value={searchQ} placeholder="Search songs to queue…" autocomplete="off" />
        {#if searching}<span class="srch-clr"><span class="spinner" style="width:13px;height:13px"></span></span>{/if}
      </div>
      {#each results as song}
        <div class="song-row" role="button" tabindex="0" style="cursor:pointer"
          on:click={() => doAddSong(song)} on:keydown={e => e.key==='Enter' && doAddSong(song)}>
          {#if song.coverUrl}<img src={song.coverUrl} alt="" class="s-thumb" />{:else}<div class="s-thumb"></div>{/if}
          <div class="s-meta">
            <div class="s-title">{song.title}</div>
            <div class="s-artist">{song.artist}</div>
          </div>
          <button class="ibtn" title="Add to room queue">
            <Icon name="plus" size={14} />
          </button>
        </div>
      {/each}

    {:else if tab === 'members'}
      {#each $roomMembers as m}
        <div class="member-row">
          <div class="m-avatar">{(m.username || '?').charAt(0).toUpperCase()}</div>
          <div style="flex:1;font-size:13px;font-weight:500">{m.username || 'Guest'}</div>
          {#if m.isHost}<span class="host-tag">HOST</span>{/if}
        </div>
      {/each}

    {:else if tab === 'polls'}
      {#if $roomPoll?.active}
        <div class="poll-card" in:scale={{ duration: 220, easing: backOut }}>
          <div class="poll-q">{$roomPoll.question}</div>
          {#each $roomPoll.options as opt, i}
            <button class="poll-opt"
              class:voted={myVote === i}
              class:disabled={myVote >= 0}
              on:click={() => votePoll(i)}>
              <span class="poll-opt-text">{opt.text}</span>
              <span class="poll-opt-count">{opt.votes}</span>
              {#if totalVotes > 0}
                <div class="poll-bar" style="width:{(opt.votes / totalVotes) * 100}%"></div>
              {/if}
            </button>
          {/each}
          {#if $isRoomHost}
            <button class="btn-ghost" style="margin-top:8px;width:100%;padding:10px;font-size:12px"
              on:click={endPoll}>End Poll</button>
          {/if}
        </div>
      {/if}

      {#if $isRoomHost}
        {#if !showPollCreate}
          <button class="btn-primary" style="width:100%;padding:12px;margin-top:8px"
            on:click={() => showPollCreate = true}>
            + Create Poll
          </button>
        {:else}
          <div class="poll-create" in:fly={{ y: 10, duration: 200 }}>
            <input class="inp" bind:value={pollQ} placeholder="Poll question…" />
            {#each pollOpts as _, i}
              <input class="inp" bind:value={pollOpts[i]} placeholder="Option {i + 1}" />
            {/each}
            <button class="btn-ghost" style="font-size:12px;padding:8px"
              on:click={() => pollOpts = [...pollOpts, '']}>+ Add option</button>
            <div style="display:flex;gap:8px">
              <button class="btn-primary" style="flex:1;padding:10px" on:click={doCreatePoll}>Start Poll</button>
              <button class="btn-ghost" style="padding:10px" on:click={() => showPollCreate = false}>Cancel</button>
            </div>
          </div>
        {/if}
      {:else if $roomPoll && !$roomPoll.active}
        <div class="rp-empty">No active polls</div>
      {:else if !$roomPoll}
        <div class="rp-empty">No polls yet. Host can create one.</div>
      {/if}
    {/if}
  </div>
</div>
{/if}

{#each $roomReactions as rx (rx.id)}
  <div class="jam-reaction-float" style="left:{rx.x}%;display:flex;flex-direction:column;align-items:center;gap:3px">
    <div style="width:36px;height:36px;border-radius:50%;background:rgba(245,158,11,0.22);border:1px solid rgba(245,158,11,0.5);color:var(--a6);display:flex;align-items:center;justify-content:center">
      <Icon name={rx.icon} size={18} />
    </div>
    <span style="font-size:10px;text-align:center;color:var(--t1);font-family:var(--fm)">{rx.username}</span>
  </div>
{/each}

{#if $roomPoll?.active && !$isRoomHost && tab !== 'polls' && myVote < 0}
  <div class="poll-popup" in:fly={{ y: 30, duration: 250 }} out:fade={{ duration: 150 }}>
    <div class="poll-popup-q">{$roomPoll.question}</div>
    <div class="poll-popup-opts">
      {#each $roomPoll.options as opt, i}
        <button class="poll-popup-btn" on:click={() => votePoll(i)}>{opt.text}</button>
      {/each}
    </div>
  </div>
{/if}

<style>
  .rp { height:100%;display:flex;flex-direction:column;overflow:hidden;background:var(--bg0); }
  .rp-hdr {
    display:flex;align-items:center;gap:8px;padding:12px 14px 10px;
    border-bottom:1px solid var(--brd);flex-shrink:0;
  }
  .rp-room-name { font-family:var(--fn);font-size:14px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }
  .rp-meta { font-family:var(--fm);font-size:9.5px;color:var(--t3); }
  .rp-player { display:flex;flex-direction:column;align-items:center;gap:10px;padding:14px 16px 8px;flex-shrink:0; }
  .rp-art {
    width:min(140px,36vw);aspect-ratio:1;border-radius:50%;overflow:hidden;flex-shrink:0;
    transition:box-shadow .6s;
  }
  .rp-art img { width:100%;height:100%;object-fit:cover; }
  .rp-art-empty { width:100%;height:100%;display:flex;align-items:center;justify-content:center;background:var(--su2);color:var(--t3); }
  .rp-info { text-align:center;padding:0 12px;width:100%; }
  .rp-title { font-family:var(--fn);font-size:17px;font-weight:700;line-height:1.3; }
  .rp-artist { font-size:12.5px;color:var(--t2);margin-top:4px; }
  .rp-listener-tag { font-family:var(--fm);font-size:9.5px;color:var(--t3);margin-top:6px;letter-spacing:.08em; }
  .rp-time { font-family:var(--fm);font-size:10px;color:var(--t3); }
  .rp-controls { display:flex;align-items:center;gap:14px;width:100%; }
  .ctrl-play {
    width:46px;height:46px;border-radius:50%;background:var(--a5);border:none;
    cursor:pointer;display:flex;align-items:center;justify-content:center;color:#000;
    transition:transform .1s,box-shadow .2s;
  }
  .ctrl-play:hover:not(:disabled) { transform:scale(1.06);box-shadow:0 4px 16px var(--ga); }
  .ctrl-play:active:not(:disabled) { transform:scale(.94); }
  .ctrl-play:disabled { opacity:.4;cursor:default; }
  .ctrl-btn {
    width:36px;height:36px;border-radius:50%;background:rgba(255,255,255,.05);
    border:none;cursor:pointer;display:flex;align-items:center;justify-content:center;
    color:var(--t1);transition:background .12s;
  }
  .ctrl-btn:hover { background:rgba(255,255,255,.1); }
  .ctrl-btn:disabled { opacity:.3;cursor:default; }
  .rp-tabs { display:flex;gap:6px;padding:8px 12px;flex-shrink:0; }
  .rp-content { flex:1;overflow-y:auto;padding:4px 12px; }
  .rp-empty { padding:30px;text-align:center;color:var(--t3);font-size:13px; }
  .s-idx { width:20px;flex-shrink:0;font-family:var(--fm);font-size:11px;color:var(--t3);text-align:center; }
  .member-row { display:flex;align-items:center;gap:10px;padding:9px 8px;border-radius:var(--r-s); }
  .m-avatar {
    width:32px;height:32px;border-radius:50%;
    background:linear-gradient(135deg,var(--r2),var(--a3));
    display:flex;align-items:center;justify-content:center;
    font-family:var(--fn);font-size:12px;font-weight:800;color:#fff;flex-shrink:0;
  }
  .host-tag { font-family:var(--fm);font-size:9px;color:var(--a5);letter-spacing:.08em; }
  .live-chip {
    display:inline-flex;align-items:center;gap:5px;
    padding:4px 10px;border-radius:100px;
    background:rgba(239,68,68,.12);
    font-family:var(--fm);font-size:9px;color:#ef4444;
    letter-spacing:.1em;flex-shrink:0;
  }
  .live-dot { width:6px;height:6px;border-radius:50%;background:#ef4444;animation:blink 1.2s infinite; }
  .poll-card {
    background:var(--bg2);border:1px solid var(--br2);border-radius:var(--r-l);
    padding:16px;margin-bottom:12px;
  }
  .poll-q { font-family:var(--fn);font-size:15px;font-weight:700;margin-bottom:12px; }
  .poll-opt {
    position:relative;display:flex;align-items:center;justify-content:space-between;
    width:100%;padding:12px 14px;margin-bottom:6px;
    background:var(--sur);border:1px solid var(--brd);border-radius:var(--r-m);
    cursor:pointer;color:var(--t1);font-size:13px;font-weight:500;
    transition:border-color .15s;overflow:hidden;
  }
  .poll-opt:hover:not(.disabled) { border-color:var(--a5); }
  .poll-opt.voted { border-color:var(--a5);background:rgba(245,158,11,.06); }
  .poll-opt.disabled { cursor:default; }
  .poll-opt-text { position:relative;z-index:1; }
  .poll-opt-count { position:relative;z-index:1;font-family:var(--fm);font-size:11px;color:var(--t3); }
  .poll-bar {
    position:absolute;left:0;top:0;bottom:0;
    background:rgba(245,158,11,.08);border-radius:var(--r-m);
    transition:width .4s cubic-bezier(.16,1,.3,1);
  }
  .poll-create { display:flex;flex-direction:column;gap:10px;padding:12px 0; }
  .poll-popup {
    position:fixed;bottom:80px;left:12px;right:12px;
    background:var(--bg3);border:1px solid var(--a4);border-radius:var(--r-l);
    padding:16px;z-index:60;
    box-shadow:0 12px 40px rgba(0,0,0,.6);
  }
  .poll-popup-q { font-family:var(--fn);font-size:14px;font-weight:700;margin-bottom:10px; }
  .poll-popup-opts { display:flex;flex-direction:column;gap:6px; }
  .poll-popup-btn {
    padding:11px 14px;background:var(--sur);border:1px solid var(--brd);
    border-radius:var(--r-m);cursor:pointer;color:var(--t1);font-size:13px;
    transition:all .15s;
  }
  .poll-popup-btn:hover { border-color:var(--a5);background:rgba(245,158,11,.06); }
  @keyframes blink { 0%,100% { opacity:1; } 50% { opacity:.3; } }

  @media (max-width: 560px) {
    .rp-content { padding: 4px 6px; }
    .s-idx { display: none; }
  }
</style>
