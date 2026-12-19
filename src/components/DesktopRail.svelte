<script>
  import { currentView, navigateTo, playlists, liked, downloads, user } from '../lib/stores/app.js';
  import Icon from './Icon.svelte';

  export let isAdmin = false;

  const navItems = [
    { id: 'home', label: 'Home', icon: 'home' },
    { id: 'search', label: 'Search', icon: 'search' },
    { id: 'player', label: 'Now Playing', icon: 'music' },
    { id: 'library', label: 'Your Library', icon: 'library' },
    { id: 'rooms', label: 'Jam Rooms', icon: 'radio' },
    { id: 'wrapped', label: 'Syncy Wrapped', icon: 'sparkles' },
    { id: 'settings', label: 'Audio & Profile', icon: 'settings' },
  ];
</script>

<aside class="desktop-rail" aria-label="Primary Sidebar Navigation">
  <div class="dr-brand">
    <div class="dr-logo">S</div>
    <div>
      <div style="font-family:var(--fd);font-size:15px;font-weight:800;letter-spacing:-0.02em;color:var(--t1)">Syncy</div>
      <div style="font-size:10px;color:var(--t3);font-family:var(--fm)">
        {$user?.user_metadata?.username || 'Obsidian Audio'}
      </div>
    </div>
  </div>

  <nav class="dr-nav">
    {#each navItems as item}
      <button
        class="dr-btn"
        class:active={$currentView.page === item.id}
        on:click={() => navigateTo(item.id)}
      >
        <Icon name={item.icon} size={16} />
        <span>{item.label}</span>
      </button>
    {/each}
    {#if isAdmin}
      <button
        class="dr-btn"
        class:active={$currentView.page === 'admin'}
        on:click={() => navigateTo('admin')}
      >
        <Icon name="shield" size={16} />
        <span>Admin</span>
      </button>
    {/if}
  </nav>

  <div class="dr-sec">
    <div class="dr-sec-title">Quick Collections</div>
    <button class="dr-pl" on:click={() => navigateTo('library', null, 'liked')}>
      <span class="dr-pl-name" style="display:flex;align-items:center;gap:8px">
        <Icon name="heart" size={13} />
        <span>Liked Songs</span>
      </span>
      <span style="font-family:var(--fm);font-size:10px;color:var(--t3)">{$liked.length}</span>
    </button>
    <button class="dr-pl" on:click={() => navigateTo('library', null, 'offline')}>
      <span class="dr-pl-name" style="display:flex;align-items:center;gap:8px">
        <Icon name="download" size={13} />
        <span>Offline Downloads</span>
      </span>
      <span style="font-family:var(--fm);font-size:10px;color:var(--t3)">{Object.keys($downloads || {}).length}</span>
    </button>
  </div>

  {#if $playlists.length > 0}
    <div class="dr-sec" style="flex:1;min-height:0;overflow-y:auto">
      <div class="dr-sec-title">Playlists</div>
      {#each $playlists as pl (pl.id)}
        <button class="dr-pl" on:click={() => navigateTo('library', pl.id, 'playlist')}>
          <span class="dr-pl-name" style="display:flex;align-items:center;gap:6px">
            {#if pl.pinned}<Icon name="pin" size={11} filled={true} />{/if}
            <span>{pl.name}</span>
          </span>
          <span style="font-family:var(--fm);font-size:10px;color:var(--t3)">{pl.songs.length}</span>
        </button>
      {/each}
    </div>
  {/if}
</aside>

