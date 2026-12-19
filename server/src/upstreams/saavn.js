import { config } from '../config.js';

const mirrorHealth = new Map(); // mirrorUrl -> { degradedUntil: number, lastError: string, okCount: number }

export function cleanText(s) {
  return String(s || '')
    .replace(/â€œ|â€/g, '"')
    .replace(/â€™|â€˜/g, "'")
    .replace(/â€“|â€”/g, '—')
    .replace(/â€¦/g, '...')
    .replace(/Â/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#039;|&#x27;/g, "'")
    .replace(/&ndash;/g, '–')
    .replace(/&mdash;/g, '—')
    .replace(/<[^>]*>/g, '')
    .trim();
}

export function bestUrl(urls) {
  if (!Array.isArray(urls) || !urls.length) return '';
  for (const q of ['320kbps', '160kbps', '96kbps', '48kbps']) {
    const m = urls.find(u => u.quality === q);
    if (m?.link) return m.link;
    if (m?.url) return m.url;
  }
  const last = urls[urls.length - 1];
  return last?.link ?? last?.url ?? '';
}

export function bestImg(imgs) {
  if (!Array.isArray(imgs) || !imgs.length) return '';
  const hq = imgs.find(i => i.quality === '500x500' || i.quality === 'high');
  return hq?.link ?? hq?.url ?? imgs[imgs.length - 1]?.link ?? imgs[imgs.length - 1]?.url ?? '';
}

export function bitrateMap(urls) {
  if (!Array.isArray(urls) || !urls.length) return {};
  const map = {};
  for (const [tier, q] of [['low', '96kbps'], ['medium', '160kbps'], ['high', '320kbps']]) {
    const m = urls.find(u => u.quality === q);
    const link = m?.link ?? m?.url ?? '';
    if (link) map[tier] = link;
  }
  return map;
}

export function isCompilationAlbumTitle(album = '') {
  const a = cleanText(album || '');
  if (!a) return true;
  return /\b(best of|all time|collection|top\s+\d+|hits|essentials|superhits|jukebox|evergreen|non[\s-]?stop|anthology|chartbusters|mashup|lofi|unplugged|playlist|pocket cinema|revisited|originals|specials?|tribute|spotlight|radio mix|slowed|reverb|karaoke|instrumental|soulful|golden era|heartbreak|classics|party mix|chill mix|romance mix|sad mix|late night|happy vibes|next on repeat|couple dance|through the years|winter coffee|endless love|dil se dance|sad songs|love songs|bollywood)\b/i.test(
    a
  );
}

export function extractMovieName(title = '', album = '') {
  const mTitle = String(title || '').match(/\(From\s+["'“]([^"'”]+)["'”]\)/i);
  if (mTitle?.[1]) return cleanText(mTitle[1]);
  const a = cleanText(album || '');
  if (!a || isCompilationAlbumTitle(a)) return '';
  return a;
}

export function normalizeSaavnSong(s) {
  if (!s?.id) return null;
  const rawUrls = s.downloadUrl ?? s.download_url;
  const url = bestUrl(rawUrls);
  const title = cleanText(s.name ?? s.title ?? '');
  if (!title) return null;
  const rawAlbumName = cleanText(s.album?.name ?? (typeof s.album === 'string' ? s.album : '') ?? '');
  const rawAlbumId = String(s.album?.id ?? s.album_id ?? '');
  return {
    id: `jio-${s.id}`,
    title,
    artist: cleanText(
      s.primaryArtists ??
        s.primary_artists ??
        s.artists?.primary?.map(a => a.name).join(', ') ??
        s.subtitle ??
        'Unknown'
    ),
    album: rawAlbumName,
    albumId: rawAlbumId,
    url,
    urls: bitrateMap(rawUrls),
    coverUrl: bestImg(s.image),
    duration: parseInt(String(s.duration ?? '0'), 10) || 0,
    source: 'jiosaavn',
    type: 'song',
  };
}

function getOrderedMirrors() {
  const now = Date.now();
  const healthy = [];
  const degraded = [];
  for (const m of config.saavnMirrors) {
    const h = mirrorHealth.get(m);
    if (h && h.degradedUntil > now) degraded.push(m);
    else healthy.push(m);
  }
  return [...healthy, ...degraded];
}

export function getMirrorStatus() {
  const now = Date.now();
  return config.saavnMirrors.map(m => {
    const h = mirrorHealth.get(m) || {};
    return {
      url: m,
      healthy: !(h.degradedUntil && h.degradedUntil > now),
      degradedUntil: h.degradedUntil || 0,
      lastError: h.lastError || null,
      okCount: h.okCount || 0,
    };
  });
}

/**
 * Queries Saavn mirrors sequentially with fast timeout + automatic failover.
 * Handles subtle route differences between saavn.sumit.co and older saavn.dev mirrors.
 */
export async function fetchSaavnJson(routePaths, timeoutMs = 4800) {
  const paths = Array.isArray(routePaths) ? routePaths : [routePaths];
  const mirrors = getOrderedMirrors();
  const now = Date.now();

  for (const base of mirrors) {
    const h = mirrorHealth.get(base);
    const isDegraded = !!(h && h.degradedUntil > now);
    const attemptMs = isDegraded ? Math.min(timeoutMs, 2200) : timeoutMs;
    for (const p of paths) {
      try {
        const res = await fetch(`${base}${p}`, {
          signal: AbortSignal.timeout(attemptMs),
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        if (json?.success === false || json?.status === 'FAILED' || !json?.data) {
          throw new Error(json?.message || 'Upstream returned failure');
        }
        const prev = mirrorHealth.get(base) || {};
        mirrorHealth.set(base, {
          degradedUntil: 0,
          lastError: null,
          okCount: (prev.okCount || 0) + 1,
        });
        return { data: json, mirror: base };
      } catch (err) {
        const prev = mirrorHealth.get(base) || {};
        const msg = String(err.message || '');
        const isClientErr = /HTTP 40[04]/.test(msg);
        if (!isClientErr) {
          mirrorHealth.set(base, {
            degradedUntil: Date.now() + 120_000,
            lastError: msg,
            okCount: prev.okCount || 0,
          });
        }
      }
    }
  }
  return null;
}

export async function saavnSearchSongs(query, limit = 30, page = 1) {
  const q = encodeURIComponent(query);
  const res = await fetchSaavnJson(`/search/songs?query=${q}&page=${page}&limit=${limit}`);
  if (!res) return { songs: [], mirror: null };
  const raw = res.data?.data?.results ?? res.data?.results ?? res.data?.songs?.results ?? [];
  const songs = raw.map(normalizeSaavnSong).filter(s => s && s.url);
  return { songs, mirror: res.mirror };
}

export async function saavnSearchAll(query) {
  const q = encodeURIComponent(query);
  const res = await fetchSaavnJson(`/search?query=${q}`);
  if (!res) return null;
  const d = res.data?.data ?? {};
  const songs = (d.songs?.results ?? []).map(s => ({
    id: `jio-${s.id}`,
    title: cleanText(s.title ?? s.name ?? ''),
    artist: cleanText(s.description ?? s.primaryArtists ?? ''),
    coverUrl: bestImg(s.image),
    url: bestUrl(s.downloadUrl ?? s.download_url),
    duration: parseInt(String(s.duration ?? '0'), 10) || 0,
    source: 'jiosaavn',
    type: 'song',
  }));
  const artists = (d.artists?.results ?? []).map(a => ({
    id: String(a.id ?? ''),
    name: cleanText(a.title ?? a.name ?? ''),
    coverUrl: bestImg(a.image),
    description: cleanText(a.description ?? ''),
    type: 'artist',
  }));
  const albums = (d.albums?.results ?? []).map(a => ({
    id: String(a.id ?? ''),
    title: cleanText(a.title ?? a.name ?? ''),
    artist: cleanText(a.description ?? ''),
    coverUrl: bestImg(a.image),
    type: 'album',
    collectionType: 'albums',
  }));
  const playlists = (d.playlists?.results ?? []).map(p => ({
    id: String(p.id ?? ''),
    title: cleanText(p.title ?? p.name ?? ''),
    subtitle: cleanText(p.description ?? ''),
    coverUrl: bestImg(p.image),
    type: 'playlist',
    collectionType: 'playlists',
  }));
  return { songs, artists, albums, playlists, mirror: res.mirror };
}

export async function saavnSearchAlbums(query, limit = 15) {
  const q = encodeURIComponent(query);
  const res = await fetchSaavnJson(`/search/albums?query=${q}&limit=${limit}`);
  if (!res) return [];
  return (res.data?.data?.results ?? [])
    .map(a => ({
      id: String(a.id ?? ''),
      title: cleanText(a.name ?? a.title ?? ''),
      artist: cleanText(a.artists?.primary?.map(x => x.name).join(', ') ?? a.description ?? ''),
      coverUrl: bestImg(a.image),
      year: String(a.year ?? ''),
      type: 'album',
      collectionType: 'albums',
    }))
    .filter(a => a.id && a.title);
}

export async function saavnSearchPlaylists(query, limit = 15) {
  const q = encodeURIComponent(query);
  const res = await fetchSaavnJson(`/search/playlists?query=${q}&limit=${limit}`);
  if (!res) return [];
  return (res.data?.data?.results ?? [])
    .map(p => ({
      id: String(p.id ?? ''),
      title: cleanText(p.name ?? p.title ?? ''),
      subtitle: cleanText(p.description ?? p.language ?? ''),
      coverUrl: bestImg(p.image),
      songCount: parseInt(String(p.songCount ?? '0'), 10) || 0,
      type: 'playlist',
      collectionType: 'playlists',
    }))
    .filter(p => p.id && p.title);
}

export async function saavnSearchArtists(query, limit = 8) {
  const q = encodeURIComponent(query);
  const res = await fetchSaavnJson(`/search/artists?query=${q}&limit=${limit}`);
  if (!res) return [];
  return (res.data?.data?.results ?? [])
    .map(a => ({
      id: String(a.id ?? ''),
      name: cleanText(a.name ?? a.title ?? ''),
      coverUrl: bestImg(a.image),
      type: 'artist',
    }))
    .filter(a => a.id && a.name);
}

export async function saavnGetSongDetails(songId) {
  const rawId = String(songId).startsWith('jio-') ? String(songId).slice(4) : String(songId);
  const res = await fetchSaavnJson([`/songs/${rawId}`, `/songs?ids=${rawId}`]);
  if (!res) return null;
  const s = res.data?.data?.[0] ?? res.data?.data ?? {};
  return normalizeSaavnSong(s);
}

export async function saavnGetCollection(type, id) {
  const collType = type === 'albums' || type === 'album' ? 'albums' : 'playlists';
  const res = await fetchSaavnJson(`/${collType}?id=${encodeURIComponent(id)}`, 8000);
  if (!res) return null;
  const d = res.data?.data ?? {};
  const songs = (d.songs ?? []).map(normalizeSaavnSong).filter(s => s && s.url);
  return {
    id: String(d.id ?? id),
    title: cleanText(d.name ?? d.title ?? ''),
    subtitle: cleanText(d.description ?? d.primaryArtists ?? ''),
    coverUrl: bestImg(d.image),
    songCount: songs.length || Number(d.songCount ?? 0) || 0,
    songs,
    year: String(d.year ?? d.releaseDate ?? '').slice(0, 4),
    artist: cleanText(
      d.artists?.primary?.map(a => a.name).join(', ') ?? d.primaryArtists ?? d.firstname ?? ''
    ),
    type: collType === 'albums' ? 'album' : 'playlist',
    collectionType: collType,
  };
}

export async function saavnGetArtistDetails(artistId) {
  const res = await fetchSaavnJson(`/artists?id=${encodeURIComponent(artistId)}`);
  if (!res) return null;
  const info = res.data?.data ?? {};
  if (!info?.name && !info?.id) return null;

  const artistName = cleanText(info.name ?? '');
  let songs = (info.topSongs ?? []).map(normalizeSaavnSong).filter(s => s && s.url);
  let albums = (info.topAlbums ?? [])
    .map(a => ({
      id: String(a.id ?? ''),
      title: cleanText(a.name ?? a.title ?? ''),
      artist: cleanText(a.artists?.primary?.map(x => x.name).join(', ') ?? artistName),
      coverUrl: bestImg(a.image),
      year: String(a.year ?? ''),
      type: 'album',
      collectionType: 'albums',
    }))
    .filter(a => a.id && a.title);

  // Saavn unofficial API often returns empty topSongs/topAlbums on /artists?id= — populate from search
  if (songs.length < 15 && artistName) {
    const { songs: searched } = await saavnSearchSongs(artistName, 40, 1);
    const nameLow = artistName.toLowerCase();
    const matched = searched.filter(s => (s.artist || '').toLowerCase().includes(nameLow));
    const rest = searched.filter(s => !(s.artist || '').toLowerCase().includes(nameLow));
    const seen = new Set(songs.map(s => s.id));
    for (const s of [...matched, ...rest]) {
      if (!seen.has(s.id) && s.url) {
        seen.add(s.id);
        songs.push(s);
      }
    }
  }

  if (albums.length === 0 && artistName) {
    const foundAlbs = await saavnSearchAlbums(artistName, 16);
    if (foundAlbs.length) albums = foundAlbs;
  }

  const cleanBio = Array.isArray(info.bio)
    ? info.bio.map(b => ({ ...b, title: cleanText(b?.title ?? ''), text: cleanText(b?.text ?? '') }))
    : [];

  return {
    id: String(info.id ?? artistId),
    name: artistName,
    coverUrl: bestImg(info.image),
    bio: cleanBio,
    followerCount: String(info.followerCount ?? info.fanCount ?? '0'),
    fanCount: String(info.fanCount ?? '0'),
    isVerified: !!info.isVerified,
    dominantType: info.dominantType ?? '',
    songs,
    albums,
  };
}

