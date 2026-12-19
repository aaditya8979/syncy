<script>
  import { onMount } from 'svelte';
  import { fly, fade } from 'svelte/transition';
  import { user, navigateBack, showToast, getApiAuthToken } from '$lib/stores/app.js';
  import { API_BASE, invalidateCatalogCache } from '$lib/services/musicApi.js';
  import Icon from '../components/Icon.svelte';

  let tab = 'publish'; // 'publish' | 'playlists' | 'catalog' | 'activity' | 'rooms'
  let activity = [], rooms = [], adminPlaylists = [], loading = true;
  let catalogStats = { songs: 0, totalPlaylists: 0, richPlaylists: 0, artists: 0 };
  let totalPlayEvents = 0;
  let filterAction = 'all';

  // Publish Song state
  let sTitle = '', sArtist = '', sAlbum = 'Syncy Exclusives', sCoverUrl = '', sStreamUrl = '', sMood = 'hindi', sDuration = 210, sPlaylistId = '';
  let uploadingCover = false, uploadingAudio = false, publishingSong = false;

  // Create Public Playlist state
  let plTitle = '', plSubtitle = '', plArtist = 'Syncy Editorial', plCoverUrl = '', plMood = 'hindi', plFeatured = true;
  let plSearchQ = '', plSearchResults = [], plSearching = false, plSongs = [];
  let publishingPl = false, uploadingPlCover = false, curating50 = false;
  let searchTimer;

  const MOODS = [
    { id: 'hindi', label: 'Hindi Hits' },
    { id: 'punjabi', label: 'Punjabi' },
    { id: 'chill', label: 'Late Night / Lo-Fi' },
    { id: 'party', label: 'Party & Club' },
    { id: 'workout', label: 'Workout & Hip-Hop' },
    { id: 'indie', label: 'Indie Gems' },
    { id: 'retro', label: 'Retro Gold' },
    { id: 'pop', label: 'Pop & Global' },
    { id: 'rock', label: 'Rock & Alt' },
    { id: 'south', label: 'South & Regional' },
    { id: 'devotional', label: 'Devotional' },
    { id: 'all', label: 'All / Mixed' },
  ];

  async function apiHeaders() {
    const token = await getApiAuthToken();
    return {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
  }

  async function loadOverview() {
    loading = true;
    try {
      const headers = await apiHeaders();
      const [ovRes, plRes] = await Promise.all([
        fetch(`${API_BASE}/api/admin/overview`, { headers }),
        fetch(`${API_BASE}/api/admin/playlists`, { headers }),
      ]);
      if (ovRes.ok) {
        const d = await ovRes.json();
        activity = d.activity || [];
        rooms = d.rooms || [];
        catalogStats = d.catalog || { songs: d.catalogSongs || 0, totalPlaylists: 0, richPlaylists: 0, artists: 0 };
        totalPlayEvents = d.totalPlayEvents || 0;
      }
      if (plRes.ok) {
        const p = await plRes.json();
        adminPlaylists = p.playlists || [];
      }
    } catch {}
    loading = false;
  }

  onMount(loadOverview);

  async function uploadAsset(file, folder) {
    if (!file) return '';
    const base64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    const headers = await apiHeaders();
    const res = await fetch(`${API_BASE}/api/admin/upload`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        filename: file.name,
        contentType: file.type || (folder === 'tracks' ? 'audio/mpeg' : 'image/jpeg'),
        base64,
        folder,
      }),
    });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'Upload failed');
    return d.url;
  }

  async function onPickCover(e, target = 'song') {
    const file = e.target.files?.[0];
    if (!file) return;
    if (target === 'song') uploadingCover = true;
    else uploadingPlCover = true;
    try {
      const url = await uploadAsset(file, 'covers');
      if (target === 'song') sCoverUrl = url;
      else plCoverUrl = url;
      showToast('Banner artwork uploaded');
    } catch (err) {
      showToast(err.message || 'Cover upload failed');
    } finally {
      uploadingCover = false;
      uploadingPlCover = false;
    }
  }

  async function onPickAudio(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    uploadingAudio = true;
    try {
      const url = await uploadAsset(file, 'tracks');
      sStreamUrl = url;
      showToast('Audio uploaded to cloud storage');
    } catch (err) {
      showToast(err.message || 'Audio upload failed');
    } finally {
      uploadingAudio = false;
    }
  }

  async function publishPublicSong() {
    if (!sTitle.trim() || !sStreamUrl.trim() || publishingSong) {
      showToast('Enter song title and upload or paste audio URL');
      return;
    }
    publishingSong = true;
    try {
      const res = await fetch(`${API_BASE}/api/admin/songs`, {
        method: 'POST',
        headers: await apiHeaders(),
        body: JSON.stringify({
          title: sTitle,
          artist: sArtist,
          album: sAlbum,
          coverUrl: sCoverUrl,
          streamUrl: sStreamUrl,
          moodTag: sMood,
          duration: sDuration,
          playlistId: sPlaylistId,
        }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Failed to publish song');
      invalidateCatalogCache();
      showToast(`"${d.song.title}" published publicly for all users`);
      sTitle = ''; sArtist = ''; sCoverUrl = ''; sStreamUrl = ''; sPlaylistId = '';
      await loadOverview();
    } catch (err) {
      showToast(err.message || 'Publish failed');
    } finally {
      publishingSong = false;
    }
  }

  function handleCatalogSearchInput() {
    clearTimeout(searchTimer);
    plSearching = true;
    searchTimer = setTimeout(async () => {
      try {
        const res = await fetch(`${API_BASE}/api/admin/songs/search?q=${encodeURIComponent(plSearchQ.trim())}`, {
          headers: await apiHeaders(),
        });
        const d = await res.json();
        plSearchResults = d.songs || [];
      } catch {
        plSearchResults = [];
      } finally {
        plSearching = false;
      }
    }, 280);
  }

  function addSongToDraft(song) {
    if (plSongs.find(s => String(s.id) === String(song.id))) return;
    plSongs = [...plSongs, song];
    if (!plCoverUrl && song.coverUrl) plCoverUrl = song.coverUrl;
  }

  function removeSongFromDraft(id) {
    plSongs = plSongs.filter(s => String(s.id) !== String(id));
  }

  async function publishPublicPlaylist() {
    if (!plTitle.trim() || plSongs.length === 0 || publishingPl) {
      showToast('Enter playlist title and add tracks');
      return;
    }
    publishingPl = true;
    try {
      const res = await fetch(`${API_BASE}/api/admin/playlists`, {
        method: 'POST',
        headers: await apiHeaders(),
        body: JSON.stringify({
          title: plTitle,
          subtitle: plSubtitle,
          artist: plArtist,
          coverUrl: plCoverUrl,
          moodTag: plMood,
          featured: plFeatured,
          songs: plSongs,
        }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Failed to publish playlist');
      invalidateCatalogCache();
      showToast(`Public playlist "${d.playlist.title}" is live for everyone`);
      plTitle = ''; plSubtitle = ''; plCoverUrl = ''; plSongs = [];
      await loadOverview();
    } catch (err) {
      showToast(err.message || 'Playlist publish failed');
    } finally {
      publishingPl = false;
    }
  }

  async function deletePublicPlaylist(id, title) {
    try {
      const res = await fetch(`${API_BASE}/api/admin/playlists/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: await apiHeaders(),
      });
      if (!res.ok) throw new Error('Delete failed');
      invalidateCatalogCache();
      showToast(`Removed "${title}"`);
      await loadOverview();
    } catch (err) {
      showToast(err.message || 'Could not remove playlist');
    }
  }

  async function run50GenreCurator() {
    if (curating50) return;
    curating50 = true;
    showToast('Building 50+ multi-genre playlists (20+ songs each)...');
    try {
      const res = await fetch(`${API_BASE}/api/admin/curate-playlists`, {
        method: 'POST',
        headers: await apiHeaders(),
        signal: AbortSignal.timeout(45000),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Curate failed');
      invalidateCatalogCache();
      showToast(`Curated ${d.totalRichPlaylists} playlists with 20+ songs each`);
      await loadOverview();
    } catch (err) {
      showToast(err.message || 'Curation failed');
    } finally {
      curating50 = false;
    }
  }

  async function closeRoomAdmin(id) {
    try {
      await fetch(`${API_BASE}/api/admin/rooms/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: await apiHeaders(),
      });
      rooms = rooms.filter(r => r.id !== id);
      showToast('Room closed');
    } catch {}
  }

  $: filteredActivity = filterAction === 'all' ? activity : activity.filter(a => a.action === filterAction);
  const fmt = d => new Date(d).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' });
  $: totalSignups = activity.filter(a => a.action === 'signup').length;
  $: uniqueUsers = new Set(activity.map(a => a.email || a.user_id).filter(Boolean)).size;
</script>

<div class="admin" in:fly={{ y: 12, duration: 280 }}>
  <header class="hdr">
    <button class="ctrl-btn" on:click={navigateBack} aria-label="Back">
      <Icon name="arrowLeft" size={18} />
    </button>
    <div style="display:flex;flex-direction:column;flex:1;min-width:0">
      <div class="wordmark" style="font-size:14px">Admin Control</div>
      <div style="font-family:var(--fm);font-size:9.5px;color:var(--t3)">{$user?.user_metadata?.username || $user?.email}</div>
    </div>
    <div class="live-chip"><div class="live-dot"></div>ADMIN</div>
  </header>

  {#if !loading}
    <div class="admin-stats" in:fade={{ duration: 250 }}>
      <div class="ast">
        <div class="ast-n">{catalogStats.songs}</div>
        <div class="ast-l">SONGS</div>
      </div>
      <div class="ast-sep"></div>
      <div class="ast">
        <div class="ast-n">{catalogStats.richPlaylists}</div>
        <div class="ast-l">20+ PL</div>
      </div>
      <div class="ast-sep"></div>
      <div class="ast">
        <div class="ast-n">{totalPlayEvents}</div>
        <div class="ast-l">PLAYS</div>
      </div>
      <div class="ast-sep"></div>
      <div class="ast">
        <div class="ast-n">{rooms.length}</div>
        <div class="ast-l">ROOMS</div>
      </div>
    </div>
  {/if}

  <div style="padding:4px 12px 8px;flex-shrink:0;overflow-x:auto">
    <div class="pills" style="min-width:max-content">
      <button class="pill" class:on={tab === 'publish'} on:click={() => tab = 'publish'}>Share Song</button>
      <button class="pill" class:on={tab === 'playlists'} on:click={() => { tab = 'playlists'; if (!plSearchResults.length) handleCatalogSearchInput(); }}>Public Playlists</button>
      <button class="pill" class:on={tab === 'catalog'} on:click={() => tab = 'catalog'}>Catalog 50+</button>
      <button class="pill" class:on={tab === 'activity'} on:click={() => tab = 'activity'}>Activity</button>
      <button class="pill" class:on={tab === 'rooms'} on:click={() => tab = 'rooms'}>Rooms</button>
    </div>
  </div>

  <div class="adm-scroll">
    {#if tab === 'publish'}
      <div class="adm-card">
        <div class="adm-h">Share Public Song (Visible to All Listeners)</div>
        <div class="adm-sub">Publish any track with custom banner artwork, artist name, and audio directly to Syncy's global catalog.</div>

        <div class="adm-form">
          <div class="adm-row2">
            <div>
              <label class="auth-label" for="s-title">Song Title *</label>
              <input id="s-title" class="inp" bind:value={sTitle} placeholder="Track title" />
            </div>
            <div>
              <label class="auth-label" for="s-artist">Artist(s) *</label>
              <input id="s-artist" class="inp" bind:value={sArtist} placeholder="Artist name" />
            </div>
          </div>

          <div class="adm-row2">
            <div>
              <label class="auth-label" for="s-album">Album / Label</label>
              <input id="s-album" class="inp" bind:value={sAlbum} placeholder="Album or EP" />
            </div>
            <div>
              <label class="auth-label" for="s-mood">Genre / Mood</label>
              <select id="s-mood" class="inp" bind:value={sMood}>
                {#each MOODS as m}<option value={m.id}>{m.label}</option>{/each}
              </select>
            </div>
          </div>

          <div>
            <label class="auth-label" for="s-cover">Banner / Cover Artwork URL or Upload</label>
            <div style="display:flex;gap:8px;align-items:center">
              <input id="s-cover" class="inp" bind:value={sCoverUrl} placeholder="https://... or upload image" style="flex:1" />
              <label class="chip on" style="padding:10px 12px;cursor:pointer">
                <Icon name="upload" size={13} />
                <span>{uploadingCover ? 'Uploading…' : 'Image'}</span>
                <input type="file" accept="image/*" hidden on:change={e => onPickCover(e, 'song')} />
              </label>
            </div>
            {#if sCoverUrl}
              <img src={sCoverUrl} alt="Banner preview" style="width:72px;height:72px;object-fit:cover;border-radius:10px;margin-top:8px;border:1px solid var(--br2)" />
            {/if}
          </div>

          <div>
            <label class="auth-label" for="s-audio">Audio Stream URL or Upload MP3/M4A *</label>
            <div style="display:flex;gap:8px;align-items:center">
              <input id="s-audio" class="inp" bind:value={sStreamUrl} placeholder="https://... or upload audio file" style="flex:1" />
              <label class="chip on" style="padding:10px 12px;cursor:pointer">
                <Icon name="music" size={13} />
                <span>{uploadingAudio ? 'Uploading…' : 'Audio'}</span>
                <input type="file" accept="audio/*" hidden on:change={onPickAudio} />
              </label>
            </div>
          </div>

          <div class="adm-row2">
            <div>
              <label class="auth-label" for="s-dur">Duration (seconds)</label>
              <input id="s-dur" class="inp" type="number" min="10" max="1800" bind:value={sDuration} />
            </div>
            <div>
              <label class="auth-label" for="s-pl">Also Add to Public Playlist</label>
              <select id="s-pl" class="inp" bind:value={sPlaylistId}>
                <option value="">Catalog only</option>
                {#each adminPlaylists as apl (apl.id)}
                  <option value={apl.id}>{apl.title} ({apl.songCount})</option>
                {/each}
              </select>
            </div>
          </div>

          <button class="btn-primary" style="width:100%;padding:12px" disabled={publishingSong || uploadingCover || uploadingAudio} on:click={publishPublicSong}>
            <Icon name="upload" size={14} />
            <span>{publishingSong ? 'Publishing…' : 'Publish Song to Everyone'}</span>
          </button>
        </div>
      </div>

    {:else if tab === 'playlists'}
      <div class="adm-card">
        <div class="adm-h">Create Public Editorial Playlist (Visible to All)</div>
        <div class="adm-sub">Build playlists curated for all Syncy listeners. Pick 20+ songs across genres for rich mixes.</div>

        <div class="adm-form">
          <div class="adm-row2">
            <div>
              <label class="auth-label" for="pl-title">Playlist Title *</label>
              <input id="pl-title" class="inp" bind:value={plTitle} placeholder="Midnight Obsidian Hits" />
            </div>
            <div>
              <label class="auth-label" for="pl-artist">Curator / Artist Credit</label>
              <input id="pl-artist" class="inp" bind:value={plArtist} placeholder="Syncy Editorial" />
            </div>
          </div>

          <div class="adm-row2">
            <div>
              <label class="auth-label" for="pl-sub">Description</label>
              <input id="pl-sub" class="inp" bind:value={plSubtitle} placeholder="Hand-picked essentials" />
            </div>
            <div>
              <label class="auth-label" for="pl-mood">Genre / Mood</label>
              <select id="pl-mood" class="inp" bind:value={plMood}>
                {#each MOODS as m}<option value={m.id}>{m.label}</option>{/each}
              </select>
            </div>
          </div>

          <div>
            <label class="auth-label" for="pl-cover">Playlist Banner Cover</label>
            <div style="display:flex;gap:8px;align-items:center">
              <input id="pl-cover" class="inp" bind:value={plCoverUrl} placeholder="Auto-uses first track cover or upload banner" style="flex:1" />
              <label class="chip on" style="padding:10px 12px;cursor:pointer">
                <Icon name="upload" size={13} />
                <span>{uploadingPlCover ? 'Uploading…' : 'Banner'}</span>
                <input type="file" accept="image/*" hidden on:change={e => onPickCover(e, 'playlist')} />
              </label>
            </div>
          </div>

          <label style="display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--t2);cursor:pointer">
            <input type="checkbox" bind:checked={plFeatured} />
            <span>Feature prominently on Home & Genre Highlights</span>
          </label>

          <!-- Selected Songs Draft -->
          <div style="background:rgba(255,255,255,0.03);border:1px solid var(--brd);border-radius:12px;padding:12px">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
              <span style="font-size:12.5px;font-weight:700">Selected Tracks ({plSongs.length})</span>
              <span class="chip" class:on={plSongs.length >= 20} style="font-size:10px;padding:2px 8px">
                {plSongs.length >= 20 ? '20+ Rich Mix' : `${Math.max(0, 20 - plSongs.length)} more for 20+`}
              </span>
            </div>
            {#if plSongs.length > 0}
              <div style="max-height:160px;overflow-y:auto;display:flex;flex-direction:column;gap:5px;margin-bottom:10px">
                {#each plSongs as ps (ps.id)}
                  <div style="display:flex;align-items:center;gap:8px;padding:5px 8px;background:var(--bg2);border-radius:8px">
                    <span style="flex:1;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{ps.title} — <span style="color:var(--t3)">{ps.artist}</span></span>
                    <button class="ibtn" style="width:24px;height:24px;min-width:24px;min-height:24px" on:click={() => removeSongFromDraft(ps.id)}>
                      <Icon name="close" size={11} />
                    </button>
                  </div>
                {/each}
              </div>
            {/if}

            <input class="inp" bind:value={plSearchQ} on:input={handleCatalogSearchInput} placeholder="Search catalog songs to add…" style="font-size:12.5px;padding:8px 12px" />
            {#if plSearching}
              <div style="padding:10px;font-size:12px;color:var(--t3)">Searching catalog…</div>
            {:else if plSearchResults.length > 0}
              <div style="max-height:180px;overflow-y:auto;display:flex;flex-direction:column;gap:4px;margin-top:8px">
                {#each plSearchResults as sr (sr.id)}
                  <button
                    style="display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:8px;background:rgba(255,255,255,0.02);text-align:left;width:100%"
                    on:click={() => addSongToDraft(sr)}
                  >
                    <Icon name="plus" size={13} />
                    <span style="flex:1;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{sr.title} — <span style="color:var(--t3)">{sr.artist}</span></span>
                  </button>
                {/each}
              </div>
            {/if}
          </div>

          <button class="btn-primary" style="width:100%;padding:12px" disabled={publishingPl || !plTitle.trim() || !plSongs.length} on:click={publishPublicPlaylist}>
            <Icon name="check" size={14} />
            <span>{publishingPl ? 'Publishing…' : `Publish Public Playlist (${plSongs.length} tracks)`}</span>
          </button>
        </div>
      </div>

      <!-- Existing Public Playlists -->
      <div class="adm-card" style="margin-top:14px">
        <div class="adm-h">Live Public Playlists ({adminPlaylists.length})</div>
        <div style="display:flex;flex-direction:column;gap:6px;margin-top:10px">
          {#each adminPlaylists as apl (apl.id)}
            <div style="display:flex;align-items:center;gap:10px;padding:8px;border-radius:10px;background:rgba(255,255,255,0.03)">
              {#if apl.coverUrl}
                <img src={apl.coverUrl} alt="" style="width:40px;height:40px;border-radius:8px;object-fit:cover" />
              {/if}
              <div style="flex:1;min-width:0">
                <div style="font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{apl.title}</div>
                <div style="font-size:11px;color:var(--t3)">{apl.songCount} songs · {apl.moodTag}</div>
              </div>
              <button class="ibtn" title="Delete public playlist" on:click={() => deletePublicPlaylist(apl.id, apl.title)}>
                <Icon name="trash" size={13} />
              </button>
            </div>
          {/each}
        </div>
      </div>

    {:else if tab === 'catalog'}
      <div class="adm-card">
        <div class="adm-h">50+ Multi-Genre Catalog Curation</div>
        <div class="adm-sub">
          Automatically harvests JioSaavn + Syncy database songs to ensure at least 50 genre playlists exist with 20+ real playable songs each, removing empty stubs.
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:14px 0">
          <div style="padding:12px;border-radius:12px;background:rgba(255,255,255,0.03);border:1px solid var(--brd)">
            <div style="font-size:20px;font-weight:800;color:var(--a6);font-family:var(--fn)">{catalogStats.totalPlaylists}</div>
            <div style="font-size:11px;color:var(--t3)">Total Public Playlists</div>
          </div>
          <div style="padding:12px;border-radius:12px;background:rgba(255,255,255,0.03);border:1px solid var(--brd)">
            <div style="font-size:20px;font-weight:800;color:var(--g);font-family:var(--fn)">{catalogStats.richPlaylists}</div>
            <div style="font-size:11px;color:var(--t3)">Playlists with 20+ Songs</div>
          </div>
        </div>
        <button class="btn-primary" style="width:100%;padding:12px" disabled={curating50} on:click={run50GenreCurator}>
          <Icon name="refresh" size={14} />
          <span>{curating50 ? 'Curating 50+ Playlists…' : 'Sync & Curate 50+ Genre Playlists'}</span>
        </button>
      </div>

    {:else if tab === 'activity'}
      <div style="padding:0 2px 8px;display:flex;gap:6px;flex-shrink:0">
        {#each ['all', 'signup', 'login'] as f}
          <button class="filter-btn" class:on={filterAction === f} on:click={() => filterAction = f}>
            {f === 'all' ? 'All' : f.charAt(0).toUpperCase() + f.slice(1)}
          </button>
        {/each}
      </div>
      {#if filteredActivity.length === 0}
        <div style="padding:40px;text-align:center;color:var(--t3);font-size:13px">No activity yet ({uniqueUsers} unique listeners · {totalSignups} signups)</div>
      {:else}
        {#each filteredActivity as act}
          <div class="act-row">
            <div class="act-badge" class:signup={act.action === 'signup'} class:login={act.action === 'login'}>
              {act.action === 'signup' ? 'S' : 'L'}
            </div>
            <div style="flex:1;min-width:0">
              <div class="act-email">{act.username ? `@${act.username}` : act.user_id?.slice(0, 12)}</div>
              <div class="act-time">{fmt(act.created_at)}</div>
            </div>
            <div class="act-tag" class:signup={act.action === 'signup'} class:login={act.action === 'login'}>
              {act.action}
            </div>
          </div>
        {/each}
      {/if}

    {:else if tab === 'rooms'}
      {#if rooms.length === 0}
        <div style="padding:40px;text-align:center;color:var(--t3);font-size:13px">No active Jam Rooms</div>
      {:else}
        {#each rooms as r}
          <div class="room-row">
            <div class="room-icon-sm">
              <Icon name="users" size={14} />
            </div>
            <div style="flex:1;min-width:0">
              <div style="font-size:13px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{r.name}</div>
              <div style="font-size:10.5px;color:var(--t3);margin-top:2px;font-family:var(--fm)">{fmt(r.created_at)}</div>
            </div>
            <div class="room-status" class:playing={r.status === 'playing'}>{r.status}</div>
            {#if r.has_passcode}<Icon name="lock" size={13} />{/if}
            <button class="ibtn" title="Force close room" on:click={() => closeRoomAdmin(r.id)}>
              <Icon name="trash" size={13} />
            </button>
          </div>
        {/each}
      {/if}
    {/if}
  </div>
</div>

<style>
  .admin { height:100%;display:flex;flex-direction:column;overflow:hidden;background:var(--bg0); }
  .admin-stats {
    display:flex;align-items:center;
    background:rgba(12,12,24,.96);border:1px solid var(--brd);
    margin:10px 12px 6px;border-radius:var(--r-m);padding:12px 0;
    flex-shrink:0;
  }
  .ast { flex:1;text-align:center; }
  .ast-n { font-family:var(--fn);font-size:20px;font-weight:800;color:var(--a5); }
  .ast-l { font-family:var(--fm);font-size:8.5px;color:var(--t3);letter-spacing:.1em;margin-top:3px; }
  .ast-sep { width:1px;height:30px;background:var(--brd); }
  .adm-scroll { flex:1;overflow-y:auto;padding:4px 12px 36px;max-width:760px;width:100%;margin:0 auto; }
  .adm-card { background:var(--bg2);border:1px solid var(--br2);border-radius:var(--r-l);padding:16px; }
  .adm-h { font-family:var(--fn);font-size:15px;font-weight:800;color:var(--t1); }
  .adm-sub { font-size:12px;color:var(--t2);margin-top:4px;line-height:1.5; }
  .adm-form { display:flex;flex-direction:column;gap:12px;margin-top:14px; }
  .adm-row2 { display:grid;grid-template-columns:1fr 1fr;gap:10px; }
  @media (max-width: 560px) { .adm-row2 { grid-template-columns:1fr; } }
  .filter-btn {
    padding:5px 12px;border-radius:100px;font-size:11.5px;font-weight:500;
    border:1px solid var(--brd);background:transparent;color:var(--t2);cursor:pointer;transition:all .12s;
  }
  .filter-btn.on { background:var(--sur);border-color:var(--br2);color:var(--t1); }
  .act-row { display:flex;align-items:center;gap:10px;padding:9px 6px;border-radius:var(--r-s); }
  .act-row:hover { background:var(--sur); }
  .act-badge {
    width:34px;height:34px;border-radius:10px;flex-shrink:0;
    display:flex;align-items:center;justify-content:center;font-family:var(--fn);font-size:13px;font-weight:800;
  }
  .act-badge.signup { background:rgba(245,158,11,.12);color:var(--a5); }
  .act-badge.login  { background:rgba(99,102,241,.12);color:var(--v5); }
  .act-email { font-size:12.5px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }
  .act-time  { font-family:var(--fm);font-size:10px;color:var(--t3);margin-top:2px; }
  .act-tag { font-family:var(--fm);font-size:9px;font-weight:700;letter-spacing:.08em;padding:3px 7px;border-radius:100px;text-transform:uppercase;flex-shrink:0; }
  .act-tag.signup { background:rgba(245,158,11,.1);color:var(--a5); }
  .act-tag.login  { background:rgba(99,102,241,.1);color:var(--v5); }
  .room-row { display:flex;align-items:center;gap:10px;padding:10px 6px;border-radius:var(--r-s); }
  .room-row:hover { background:var(--sur); }
  .room-icon-sm {
    width:32px;height:32px;border-radius:9px;background:linear-gradient(135deg,var(--r2),var(--a3));
    display:flex;align-items:center;justify-content:center;color:#fff;flex-shrink:0;
  }
  .room-status { font-family:var(--fm);font-size:9px;text-transform:uppercase;padding:3px 7px;border-radius:100px;letter-spacing:.08em;background:var(--sur);color:var(--t3); }
  .room-status.playing { background:rgba(16,185,129,.1);color:var(--g); }
</style>
