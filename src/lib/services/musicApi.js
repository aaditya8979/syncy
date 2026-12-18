/**
 * musicApi.js — Syncy Middleman API Client
 *
 * Talks exclusively to our own Syncy API server (/api/*), which handles:
 *   - Multi-mirror JioSaavn failover + Jamendo fallback
 *   - Persistent catalog database cache (survives upstream outages)
 *   - Cloudflare R2 / Disk LRU audio cache & Range streaming
 *   - Client-side IndexedDB response cache for true offline browsing
 */
import { get as idbGet, set as idbSet } from 'idb-keyval';

const RAW_BASE = (import.meta.env.VITE_SYNCY_API_URL || '').trim().replace(/\/+$/, '');

// In Vite web dev/same-origin proxy, RAW_BASE can be empty so `/api/...` routes cleanly.
// In Capacitor native builds, VITE_SYNCY_API_URL should point to the deployed Syncy API server.
export const API_BASE = RAW_BASE;

function apiUrl(path) {
  return `${API_BASE}${path}`;
}

function resolveSongStream(song) {
  if (!song) return song;
  let url = song.url || '';
  if (!url && song.proxyUrl) url = apiUrl(song.proxyUrl);
  else if (url.startsWith('/api/')) url = apiUrl(url);
  return {
    ...song,
    url,
    proxyUrl: song.proxyUrl ? apiUrl(song.proxyUrl) : apiUrl(`/api/stream/${encodeURIComponent(song.id)}`),
  };
}

async function fetchJsonWithOfflineCache(path, cacheKey, timeoutMs = 8000) {
  try {
    const res = await fetch(apiUrl(path), { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (cacheKey) {
      idbSet(cacheKey, { data, savedAt: Date.now() }).catch(() => {});
    }
    return data;
  } catch (err) {
    if (cacheKey) {
      try {
        const cached = await idbGet(cacheKey);
        if (cached?.data) return { ...cached.data, _offlineCached: true };
      } catch {}
    }
    throw err;
  }
}

export async function searchMusic(query) {
  if (!query?.trim()) return [];
  try {
    const q = encodeURIComponent(query.trim());
    const data = await fetchJsonWithOfflineCache(`/api/search?q=${q}`, `api:search:${q.toLowerCase()}`);
    return (data.songs || []).map(resolveSongStream);
  } catch (e) {
    console.warn('[SyncyAPI/search]', e.message);
    return [];
  }
}

// Preserved export name for backward compatibility across pages
export const searchJioSaavn = searchMusic;

export async function searchAll(query) {
  if (!query?.trim()) return { songs: [], artists: [], albums: [], playlists: [], topQuery: null };
  try {
    const q = encodeURIComponent(query.trim());
    const data = await fetchJsonWithOfflineCache(`/api/search?q=${q}`, `api:search:${q.toLowerCase()}`);
    return {
      songs: (data.songs || []).map(resolveSongStream),
      artists: data.artists || [],
      albums: data.albums || [],
      playlists: data.playlists || [],
      topQuery: null,
    };
  } catch (e) {
    console.warn('[SyncyAPI/searchAll]', e.message);
    return { songs: [], artists: [], albums: [], playlists: [], topQuery: null };
  }
}

export async function fetchHomeModules(mood = 'all') {
  const m = encodeURIComponent(mood || 'all');
  try {
    const data = await fetchJsonWithOfflineCache(`/api/home?mood=${m}`, `api:home:${m}`, 9000);
    return {
      moods: data.moods || [],
      activeMood: data.activeMood || mood,
      editorialBanner: data.editorialBanner?.url
        ? resolveSongStream(data.editorialBanner)
        : data.editorialBanner || null,
      charts: data.charts || [],
      featuredPlaylists: data.featuredPlaylists || [],
      newReleases: data.newReleases || [],
      trendingAlbums: data.trendingAlbums || [],
      trending: (data.trending || []).map(resolveSongStream),
      artists: data.artists || [],
      trendingStations: [],
      cacheMeta: data.cacheMeta || null,
      offlineCached: !!data._offlineCached,
    };
  } catch (e) {
    console.warn('[SyncyAPI/home]', e.message);
    return {
      moods: [],
      activeMood: mood,
      editorialBanner: null,
      charts: [],
      featuredPlaylists: [],
      newReleases: [],
      trendingAlbums: [],
      trending: [],
      artists: [],
      trendingStations: [],
      cacheMeta: null,
      offlineCached: true,
    };
  }
}

export async function getArtistDetails(artistId) {
  if (!artistId) return null;
  try {
    const data = await fetchJsonWithOfflineCache(
      `/api/artists/${encodeURIComponent(artistId)}`,
      `api:artist:${artistId}`,
      9000
    );
    return {
      ...data,
      songs: (data.songs || []).map(resolveSongStream),
    };
  } catch (e) {
    console.warn('[SyncyAPI/artist]', e.message);
    return null;
  }
}

export async function getCollection(type, id) {
  if (!type || !id) return null;
  const collType = type === 'albums' || type === 'album' ? 'albums' : 'playlists';
  try {
    const data = await fetchJsonWithOfflineCache(
      `/api/collections/${collType}/${encodeURIComponent(id)}`,
      `api:coll:${collType}:${id}`,
      9000
    );
    return {
      ...data,
      songs: (data.songs || []).map(resolveSongStream),
    };
  } catch (e) {
    console.warn(`[SyncyAPI/${collType}]`, e.message);
    return null;
  }
}

export async function getLyrics(songId, title = '', artist = '') {
  try {
    const p = new URLSearchParams({
      id: String(songId || ''),
      title: String(title || ''),
      artist: String(artist || ''),
    });
    return await fetchJsonWithOfflineCache(`/api/lyrics?${p}`, `api:lyrics:${songId}`, 7000);
  } catch (e) {
    console.warn('[SyncyAPI/lyrics]', e.message);
    return { lines: [], synced: false };
  }
}

export async function getSongDetails(songId) {
  if (!songId) return null;
  try {
    const data = await fetchJsonWithOfflineCache(
      `/api/songs/${encodeURIComponent(songId)}`,
      `api:song:${songId}`,
      7000
    );
    return resolveSongStream(data);
  } catch (e) {
    console.warn('[SyncyAPI/song]', e.message);
    return null;
  }
}

export async function triggerCatalogSync(adminKey = '') {
  const res = await fetch(apiUrl('/api/sync/trigger'), {
    method: 'POST',
    headers: adminKey ? { 'x-syncy-admin-key': adminKey } : {},
  });
  return res.json();
}

export async function getApiHealth() {
  const res = await fetch(apiUrl('/api/health'), { signal: AbortSignal.timeout(4000) });
  return res.json();
}

export async function getSongRadio(song, limit = 20) {
  if (!song) return [];
  try {
    const p = new URLSearchParams({
      id: String(song.id || ''),
      artist: String(song.artist || ''),
      limit: String(limit),
    });
    const data = await fetchJsonWithOfflineCache(
      `/api/radio?${p}`,
      `api:radio:${song.id}`,
      7000
    );
    return (data.songs || []).map(resolveSongStream);
  } catch {
    return [];
  }
}
