<script>
  import { onMount } from 'svelte';
  import { fly, fade } from 'svelte/transition';
  import { quintOut } from 'svelte/easing';
  import { user, authLoading, page, currentView, toast, initLibrary, initNavigation, canNavigateBack, navigateTo, navigateBack, reportPlayTelemetry, getApiAuthToken } from '$lib/stores/app.js';
  import { queue, qIdx, playing, pos, currentSong, playSong, playNow, restorePlaybackSnapshot, registerTelemetryHook } from '$lib/stores/player.js';
  import { getSession, ADMIN_EMAIL } from '$lib/services/supabase.js';
  import { restoreSyncySession } from '$lib/services/faceAuth.js';
  import { getSongDetails, API_BASE } from '$lib/services/musicApi.js';
  import { startSyncyConnect, pushConnectPresence } from '$lib/services/connect.js';
  import { App as CapApp } from '@capacitor/app';

  import Login       from './pages/Login.svelte';
  import Signup      from './pages/Signup.svelte';
  import Home        from './pages/Home.svelte';
  import Search      from './pages/Search.svelte';
  import Player      from './pages/Player.svelte';
  import Library     from './pages/Library.svelte';
  import Rooms       from './pages/Rooms.svelte';
  import RoomPlayer  from './pages/RoomPlayer.svelte';
  import Admin       from './pages/Admin.svelte';
  import Artist      from './pages/Artist.svelte';
  import Collection  from './pages/Collection.svelte';
  import Wrapped     from './pages/Wrapped.svelte';
  import Settings    from './pages/Settings.svelte';
  import MiniPlayer  from './components/MiniPlayer.svelte';
  import BottomNav   from './components/BottomNav.svelte';
  import DesktopRail from './components/DesktopRail.svelte';
  import DesktopContextPanel from './components/DesktopContextPanel.svelte';
  import ConnectModal from './components/ConnectModal.svelte';

  let authPage = 'login';
  let roomId   = null;
  let showConnectModal = false;
  let serverIsAdmin = false;
  let _checkedAdminUid = null;

  async function refreshAdminRole(u) {
    if (!u?.id) { serverIsAdmin = false; _checkedAdminUid = null; return; }
    if (_checkedAdminUid === u.id) return;
    _checkedAdminUid = u.id;
    try {
      const token = await getApiAuthToken();
      if (!token) return;
      const res = await fetch(`${API_BASE}/api/auth/me`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(4000),
      });
      if (res.ok) {
        const d = await res.json();
        serverIsAdmin = !!d.isAdmin;
      }
    } catch {}
  }

  $: if ($user?.id) refreshAdminRole($user);
  $: isAdmin = !!($user && (serverIsAdmin || (ADMIN_EMAIL && $user.email === ADMIN_EMAIL)));

  // ── Persist page/queue/position safely ONLY after initial hydration ──────
  const LS_VIEW   = 'syncy:view_state';
  const LS_PLAYER = 'syncy:player_state';
  let stateHydrated = false;
  let lastPosSave = 0;

  function savePlayerSnapshot() {
    if (!stateHydrated) return;
    try {
      const q = $queue;
      if (Array.isArray(q) && q.length > 0) {
        localStorage.setItem(LS_PLAYER, JSON.stringify({
          queue: q.slice(0, 80),
          qIdx: $qIdx,
          pos: Math.floor($pos || 0),
          savedAt: Date.now(),
        }));
      } else {
        localStorage.removeItem(LS_PLAYER);
      }
    } catch {}
  }

  $: if (stateHydrated && $currentView) {
    try {
      if ($currentView.page !== 'room') {
        localStorage.setItem(LS_VIEW, JSON.stringify($currentView));
      }
    } catch {}
  }
  $: if (stateHydrated && ($queue || $qIdx !== undefined)) {
    savePlayerSnapshot();
  }
  $: if (stateHydrated && $pos !== undefined) {
    const now = Date.now();
    if (now - lastPosSave > 1500) {
      lastPosSave = now;
      savePlayerSnapshot();
    }
  }
  $: if ($user?.id) { startSyncyConnect($user.id); }
  $: if ($currentSong || $playing !== undefined) { pushConnectPresence(); }

  onMount(async () => {
    registerTelemetryHook(evt => reportPlayTelemetry(evt));
    window.addEventListener('beforeunload', savePlayerSnapshot);
    let backHandle = null;
    try {
      backHandle = await CapApp.addListener('backButton', () => {
        if (canNavigateBack()) {
          navigateBack();
        } else {
          CapApp.exitApp().catch(() => {});
        }
      });
      await CapApp.addListener('appUrlOpen', ({ url }) => {
        if (!url || !$user) return;
        try {
          const parsed = new URL(url);
          const p = parsed.searchParams;
          if (p.get('room')) { roomId = p.get('room'); navigateTo('room', roomId, 'room'); }
          else if (p.get('album')) { navigateTo('collection', p.get('album'), 'albums'); }
          else if (p.get('playlist')) { navigateTo('collection', p.get('playlist'), 'playlists'); }
          else if (p.get('track')) {
            getSongDetails(p.get('track')).then(s => {
              if (s?.url) { playNow(s); page.set('player'); }
            }).catch(() => {});
          }
        } catch {}
      });
    } catch {}

    let u = await getSession();
    if (!u) u = await restoreSyncySession();
    if (u) {
      try { localStorage.setItem('syncy:last_user', JSON.stringify(u)); } catch {}
      user.set(u);
      initLibrary(u.id);

      // Deep links (?room=, ?track=, ?album=, ?playlist=)
      const params = new URLSearchParams(window.location.search);
      const qRoom = params.get('room');
      const qTrack = params.get('track');
      const qAlbum = params.get('album');
      const qPlaylist = params.get('playlist');

      if (qRoom) {
        roomId = qRoom;
        initNavigation({ page: 'room', id: qRoom, type: 'room' });
      } else if (qAlbum) {
        initNavigation({ page: 'collection', id: qAlbum, type: 'albums' });
      } else if (qPlaylist) {
        initNavigation({ page: 'collection', id: qPlaylist, type: 'playlists' });
      } else if (qTrack) {
        initNavigation({ page: 'home', id: null, type: null });
        getSongDetails(qTrack).then(s => {
          if (s?.url) { playNow(s); page.set('player'); }
        }).catch(() => {});
      } else {
        let initialView = { page: 'home', id: null, type: null };
        try {
          const savedView = localStorage.getItem(LS_VIEW) || sessionStorage.getItem('syncy:view');
          if (savedView) {
            const v = JSON.parse(savedView);
            if (v && v.page && v.page !== 'room') {
              initialView = v;
            }
          }
        } catch {}
        initNavigation(initialView);
      }

      try {
        const rawPlayer = localStorage.getItem(LS_PLAYER);
        if (rawPlayer) {
          const snap = JSON.parse(rawPlayer);
          if (Array.isArray(snap?.queue) && snap.queue.length > 0) {
            await restorePlaybackSnapshot({
              queueList: snap.queue,
              idx: snap.qIdx || 0,
              seekPos: snap.pos || 0,
            });
          }
        } else {
          const savedQueue = sessionStorage.getItem('syncy:queue');
          const savedIdx   = sessionStorage.getItem('syncy:qIdx');
          if (savedQueue) {
            const q = JSON.parse(savedQueue);
            if (Array.isArray(q) && q.length > 0) {
              await restorePlaybackSnapshot({ queueList: q, idx: parseInt(savedIdx || '0', 10), seekPos: 0 });
            }
          }
        }
      } catch {}
    } else {
      initNavigation({ page: 'home', id: null, type: null });
    }
    stateHydrated = true;
    authLoading.set(false);
  });
</script>

{#if $authLoading}
  <div class="splash">
    <div class="splash-icon">
      <svg viewBox="0 0 56 56" fill="none">
        <rect width="56" height="56" rx="16" fill="#0a0a16"/>
        <circle cx="18" cy="36" r="8" fill="none" stroke="url(#spa)" stroke-width="2.2"/>
        <circle cx="40" cy="32" r="8" fill="none" stroke="url(#spa)" stroke-width="2.2"/>
        <path d="M26 36V13L48 10V32" fill="none" stroke="url(#spa)" stroke-width="2.2" stroke-linecap="round"/>
        <defs>
          <linearGradient id="spa" x1="0" y1="0" x2="56" y2="56" gradientUnits="userSpaceOnUse">
            <stop stop-color="#f59e0b"/>
            <stop offset="1" stop-color="#dc2626"/>
          </linearGradient>
        </defs>
      </svg>
    </div>
    <div class="splash-name">SYNCY</div>
  </div>

{:else if !$user}
  {#if authPage === 'login'}
    <Login on:switch={() => authPage = 'signup'} />
  {:else}
    <Signup on:switch={() => authPage = 'login'} />
  {/if}

{:else}
  <div class="shell" class:no-context={$currentView.page === 'room'}>
    {#if $currentView.page !== 'room'}
      <DesktopRail {isAdmin} />
    {/if}

    <div class="page-area">
      {#key $currentView.page + '|' + ($currentView.id || '') + '|' + ($currentView.page === 'collection' ? ($currentView.type || '') : '')}
        <div class="page-wrap"
          in:fly={{ y: 15, duration: 250, easing: quintOut }}
          out:fade={{ duration: 120 }}>
          {#if $currentView.page === 'home'}
            <Home />
          {:else if $currentView.page === 'search'}
            <Search />
          {:else if $currentView.page === 'player'}
            <Player />
          {:else if $currentView.page === 'library'}
            <Library />
          {:else if $currentView.page === 'rooms'}
            <Rooms on:enter={e => { roomId=e.detail; navigateTo('room', e.detail, 'room'); }} />
          {:else if $currentView.page === 'room'}
            <RoomPlayer roomId={$currentView.id || roomId} on:leave={() => { roomId=null; navigateBack(); }} />
          {:else if $currentView.page === 'wrapped'}
            <Wrapped />
          {:else if $currentView.page === 'settings'}
            <Settings />
          {:else if $currentView.page === 'admin' && isAdmin}
            <Admin />
          {:else if $currentView.page === 'artist' && $currentView.id}
            <Artist artistId={$currentView.id} />
          {:else if $currentView.page === 'collection' && $currentView.id}
            <Collection collectionId={$currentView.id} collectionType={$currentView.type || 'playlists'} />
          {/if}
        </div>
      {/key}
    </div>

    {#if $currentView.page !== 'room'}
      <DesktopContextPanel on:openConnect={() => (showConnectModal = true)} />
    {/if}

    {#if $currentView.page !== 'player' && $currentView.page !== 'room' && $currentSong}
      <MiniPlayer on:openConnect={() => (showConnectModal = true)} />
    {/if}

    {#if $currentView.page !== 'room'}
      <BottomNav {isAdmin} />
    {/if}
  </div>
{/if}

{#if showConnectModal}
  <ConnectModal on:close={() => (showConnectModal = false)} />
{/if}

<!-- Toast -->
{#if $toast}
  <div class="toast" in:fly={{ y:20, duration:200 }} out:fly={{ y:20, duration:160 }}>
    {$toast}
  </div>
{/if}

<style>
  .splash {
    position:fixed; inset:0; background:var(--bg0);
    display:flex; flex-direction:column; align-items:center;
    justify-content:center; gap:22px;
  }
  .splash-icon { width:76px; height:76px; animation:floatY 3s ease-in-out infinite; }
  .splash-icon svg { width:100%; height:100%; }
  .splash-name {
    font-family:var(--fn); font-size:24px; font-weight:800; letter-spacing:.36em;
    background:linear-gradient(135deg, var(--t1) 40%, var(--a6));
    -webkit-background-clip:text; -webkit-text-fill-color:transparent; background-clip:text;
    animation:fadeUp .7s cubic-bezier(.16,1,.3,1) both .3s;
  }
  .shell    { flex:1; display:flex; flex-direction:column; overflow:hidden; min-height:0; }
  .page-area { flex:1; overflow:hidden; min-height:0; position:relative; }
  .page-wrap { position:absolute; inset:0; overflow:hidden; }
</style>