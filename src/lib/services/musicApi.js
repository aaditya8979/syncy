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

// In-memory LRU cache (up to 60 entries) so Back/Forward navigation renders at 0ms
const _memCache = new Map();
const MEM_FRESH_MS = 120_000;
const MEM_STALE_MS = 600_000;

function readMemCache(key) {
  if (!key) return null;
  const hit = _memCache.get(key);
  if (!hit) return null;
  const age = Date.now() - hit.savedAt;
  if (age > MEM_STALE_MS) {
    _memCache.delete(key);
    return null;
  }
  return { data: hit.data, isFresh: age < MEM_FRESH_MS };
}

function writeMemCache(key, data) {
  if (!key || !data) return;
  if (_memCache.size > 60) {
    const oldestKey = _memCache.keys().next().value;
    _memCache.delete(oldestKey);
  }
  _memCache.set(key, { data, savedAt: Date.now() });
}

export function invalidateCatalogCache() {
  _memCache.clear();
}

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

async function fetchJsonWithOfflineCache(path, cacheKey, timeoutMs = 8000, { force = false } = {}) {
  const mem = !force ? readMemCache(cacheKey) : null;
  if (mem?.isFresh) {
    return mem.data;
  }

  const netPromise = (async () => {
    const res = await fetch(apiUrl(path), { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (cacheKey) {
      writeMemCache(cacheKey, data);
      idbSet(cacheKey, { data, savedAt: Date.now() }).catch(() => {});
    }
    return data;
  })();

  if (mem?.data) {
    netPromise.catch(() => {});
    return mem.data;
  }

  try {
    return await netPromise;
  } catch (err) {
    if (cacheKey) {
      try {
        const cached = await idbGet(cacheKey);
        if (cached?.data) {
          writeMemCache(cacheKey, cached.data);
          return { ...cached.data, _offlineCached: true };
        }
      } catch {}
    }
    throw err;
  }
}

export function peekHomeModules(mood = 'all') {
  const m = encodeURIComponent(mood || 'all');
  const hit = readMemCache(`api:home:${m}`)?.data;
  if (!hit) return null;
  return {
    moods: hit.moods || [],
    activeMood: hit.activeMood || mood,
    editorialBanner: hit.editorialBanner?.url ? resolveSongStream(hit.editorialBanner) : hit.editorialBanner || null,
    charts: hit.charts || [],
    featuredPlaylists: hit.featuredPlaylists || [],
    allPlaylists: hit.allPlaylists || [],
    newReleases: hit.newReleases || [],
    trendingAlbums: hit.trendingAlbums || [],
    trending: (hit.trending || []).map(resolveSongStream),
    artists: hit.artists || [],
    cacheMeta: hit.cacheMeta || null,
    offlineCached: false,
  };
}

export function peekArtistDetails(artistId) {
  const hit = readMemCache(`api:artist:${artistId}`)?.data;
  if (!hit) return null;
  return { ...hit, songs: (hit.songs || []).map(resolveSongStream) };
}

export function peekCollection(type, id) {
  const collType = type === 'albums' || type === 'album' ? 'albums' : 'playlists';
  const hit = readMemCache(`api:coll:${collType}:${id}`)?.data;
  if (!hit) return null;
  return { ...hit, songs: (hit.songs || []).map(resolveSongStream) };
}

export async function searchMusic(query) {
  if (!query?.trim()) return [];
  try {
    const q = encodeURIComponent(query.trim());
    const data = await fetchJsonWithOfflineCache(`/api/search?q=${q}`, `api:search:${q.toLowerCase()}`, 15000);
    return (data.songs || []).map(resolveSongStream);
  } catch (e) {
    console.warn('[SyncyAPI/search]', e.message);
    return [];
  }
}

// Preserved export name for backward compatibility across pages
export const searchJioSaavn = searchMusic;

export async function searchAll(query) {
  if (!query?.trim()) {
    return { songs: [], artists: [], albums: [], playlists: [], movieSoundtrack: null, topQuery: null };
  }
  try {
    const q = encodeURIComponent(query.trim());
    const data = await fetchJsonWithOfflineCache(`/api/search?q=${q}`, `api:search:${q.toLowerCase()}`, 15000);
    return {
      songs: (data.songs || []).map(resolveSongStream),
      artists: data.artists || [],
      albums: data.albums || [],
      playlists: data.playlists || [],
      movieSoundtrack: data.movieSoundtrack
        ? {
            ...data.movieSoundtrack,
            songs: (data.movieSoundtrack.songs || []).map(resolveSongStream),
          }
        : null,
      topQuery: null,
    };
  } catch (e) {
    console.warn('[SyncyAPI/searchAll]', e.message);
    return { songs: [], artists: [], albums: [], playlists: [], movieSoundtrack: null, topQuery: null };
  }
}

export async function fetchHomeModules(mood = 'all', { force = false } = {}) {
  const m = encodeURIComponent(mood || 'all');
  try {
    const data = await fetchJsonWithOfflineCache(`/api/home?mood=${m}`, `api:home:${m}`, 9000, { force });
    return {
      moods: data.moods || [],
      activeMood: data.activeMood || mood,
      editorialBanner: data.editorialBanner?.url
        ? resolveSongStream(data.editorialBanner)
        : data.editorialBanner || null,
      charts: data.charts || [],
      featuredPlaylists: data.featuredPlaylists || [],
      allPlaylists: data.allPlaylists || [],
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
      allPlaylists: [],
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

export async function fetchAllPlaylists(mood = 'all', limit = 60) {
  try {
    const p = new URLSearchParams({ mood: mood || 'all', limit: String(limit) });
    const data = await fetchJsonWithOfflineCache(`/api/playlists?${p}`, `api:playlists:${mood}:${limit}`, 8000);
    return data.playlists || [];
  } catch {
    return [];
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

export async function getMovieSoundtrack(song) {
  if (!song?.id && !song?.album && !song?.albumId) return null;
  try {
    const p = new URLSearchParams({
      songId: String(song.id || ''),
      albumId: String(song.albumId || ''),
      album: String(song.album || ''),
      title: String(song.title || ''),
    });
    const cacheKey = `api:movie:${song.albumId || song.id}`;
    const data = await fetchJsonWithOfflineCache(`/api/movie?${p}`, cacheKey, 9000);
    if (!data?.movie) return null;
    return {
      ...data.movie,
      songs: (data.movie.songs || []).map(resolveSongStream),
    };
  } catch {
    return null;
  }
}
