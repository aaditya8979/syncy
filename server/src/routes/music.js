import { config, EDITORIAL_MOODS } from '../config.js';
import {
  getCatalogStatsAsync,
  getSongsByMood,
  getSongById,
  getCollectionById,
  getArtistById,
  listCollections,
  listArtists,
  searchCachedSongs,
  searchCachedCollections,
  searchCachedArtists,
  upsertSongs,
  upsertCollection,
  upsertArtist,
  fetchSongFromSupabase,
  fetchCollectionFromSupabase,
  fetchArtistFromSupabase,
  searchSupabaseCatalog,
  searchSupabaseCollections,
  searchSupabaseArtists,
  getRadioSeedSongs,
  getRadioFromSupabase,
} from '../db/store.js';
import {
  saavnSearchSongs,
  saavnSearchAll,
  saavnSearchArtists,
  saavnSearchAlbums,
  saavnGetSongDetails,
  saavnGetCollection,
  saavnGetArtistDetails,
  cleanText,
  getMirrorStatus,
} from '../upstreams/saavn.js';
import { searchJamendo } from '../upstreams/jamendo.js';
import { resolveLyrics } from '../upstreams/lyrics.js';
import { streamSongAudio, getAudioCacheInfo } from '../services/audioCache.js';
import { runCatalogSync, isSyncing, notifyUpstreamAlive } from '../services/catalogSync.js';

function attachProxyStreamUrl(song) {
  if (!song) return song;
  // Keep direct URL in streamUrl, and provide proxy URL fallback via /api/stream/:id
  const direct = song.r2AudioUrl || song.url || song.streamUrl || '';
  return {
    ...song,
    url: direct || `/api/stream/${encodeURIComponent(song.id)}`,
    proxyUrl: `/api/stream/${encodeURIComponent(song.id)}`,
  };
}

export async function registerMusicRoutes(app) {
  // ── Health & Diagnostics ───────────────────────────────────────────────────
  app.get('/api/health', async () => {
    return {
      ok: true,
      service: 'syncy-api',
      version: '8.0.0',
      syncing: isSyncing(),
      mirrors: getMirrorStatus(),
      catalog: await getCatalogStatsAsync(),
      audioCache: getAudioCacheInfo(),
    };
  });

  // ── Curated Home Modules (served from DB cache, auto-synced in background) ──
  app.get('/api/home', async (req) => {
    const mood = String(req.query?.mood || 'all').toLowerCase();

    let charts = listCollections({ type: 'charts', limit: 12, minSongs: 5 });
    let featuredPlaylists = listCollections({ type: 'playlists', mood, limit: 24, minSongs: 20 });
    if (featuredPlaylists.length === 0) {
      featuredPlaylists = listCollections({ type: 'playlists', mood, limit: 24, minSongs: 1 });
    }
    if (featuredPlaylists.length === 0 && mood !== 'all') {
      featuredPlaylists = listCollections({ type: 'playlists', mood: 'all', limit: 24, minSongs: 1 });
    }
    const allPlaylists = listCollections({ type: 'playlists', mood: mood === 'all' ? 'all' : mood, limit: 80, minSongs: 15 });
    let newReleases = listCollections({ type: 'albums', limit: 20, minSongs: 1 });
    let trending = getSongsByMood(mood, 36).map(attachProxyStreamUrl);
    let artists = listArtists(16);

    // Cold-start edge case: if catalog DB is completely empty on very first hit, fetch quick batch live
    if (trending.length === 0 && featuredPlaylists.length === 0) {
      const { songs } = await saavnSearchSongs('trending bollywood hits 2026', 25);
      if (songs.length > 0) {
        upsertSongs(songs);
        trending = songs.map(attachProxyStreamUrl);
      } else {
        const jmdo = await searchJamendo('chill electronic', 15);
        upsertSongs(jmdo);
        trending = jmdo.map(attachProxyStreamUrl);
      }
      runCatalogSync('cold_start').catch(() => {});
    }

    const stats = await getCatalogStatsAsync();
    // Auto-refresh in background if last sync is stale (> 30 min) or previously degraded
    const lastTs = stats.lastSync?.created_at || 0;
    if (!isSyncing() && (Date.now() - lastTs > config.syncIntervalMs || stats.lastSync?.status === 'degraded_upstream')) {
      runCatalogSync('stale_home_refresh', 'fast').catch(() => {});
    }
    const editorialBanner =
      featuredPlaylists[0] ||
      charts[0] ||
      (trending[0]
        ? {
            id: trending[0].id,
            title: 'Syncy Daily Mix',
            subtitle: 'Freshly curated & cached for instant playback',
            coverUrl: trending[0].coverUrl,
            type: 'song',
            url: trending[0].url,
          }
        : null);

    return {
      moods: EDITORIAL_MOODS.map(({ id, label }) => ({ id, label })),
      activeMood: mood,
      editorialBanner,
      charts,
      featuredPlaylists,
      allPlaylists,
      newReleases: newReleases.slice(0, 12),
      trendingAlbums: newReleases.slice(12, 24),
      trending,
      artists,
      cacheMeta: {
        cachedSongs: stats.songs,
        cachedCollections: stats.collections,
        lastSyncAt: stats.lastSync?.created_at || null,
      },
    };
  });

  // ── Full Public Playlists Explorer (50+ multi-genre playlists) ──────────────
  app.get('/api/playlists', async (req) => {
    const mood = String(req.query?.mood || 'all').toLowerCase();
    const limit = Math.min(120, Math.max(10, parseInt(String(req.query?.limit || '65'), 10) || 65));
    let playlists = listCollections({ type: 'playlists', mood, limit, minSongs: 15 });
    if (playlists.length === 0 && mood !== 'all') {
      playlists = listCollections({ type: 'playlists', mood: 'all', limit, minSongs: 15 });
    }
    return { playlists, total: playlists.length };
  });

  // ── Unified Search (Live Multi-Mirror -> Jamendo -> Persistent DB Fallback) ─
  app.get('/api/search', async (req) => {
    const q = String(req.query?.q || req.query?.query || '').trim();
    if (!q) {
      return { songs: [], artists: [], albums: [], playlists: [], source: 'empty' };
    }

    const [songRes, allRes, liveArtists] = await Promise.all([
      saavnSearchSongs(q, 35),
      saavnSearchAll(q),
      saavnSearchArtists(q, 10),
    ]);

    let songs = songRes.songs || [];
    let artists = [];
    const seenArtistIds = new Set();
    const seenArtistNames = new Set();
    for (const a of [...(liveArtists || []), ...(allRes?.artists || [])]) {
      if (!a?.id || !a?.name) continue;
      const nKey = a.name.toLowerCase();
      if (seenArtistIds.has(a.id) || seenArtistNames.has(nKey)) continue;
      seenArtistIds.add(a.id);
      seenArtistNames.add(nKey);
      artists.push(a);
    }
    let albums = allRes?.albums || [];
    let playlists = allRes?.playlists || [];
    let source = songRes.mirror ? 'live-saavn' : 'db-cache';

    // Persist any live songs found and notify sync engine that upstream is alive
    if (songs.length > 0) {
      upsertSongs(songs);
      if (songRes.mirror) notifyUpstreamAlive();
    }

    // Merge extra song stubs from searchAll if primary songs list is sparse
    if (songs.length === 0 && allRes?.songs?.length > 0) {
      const resolved = allRes.songs.filter(s => s.url);
      if (resolved.length > 0) {
        songs = resolved;
        upsertSongs(songs);
      }
    }

    // Fallback to Jamendo if Saavn mirrors are down or empty
    if (songs.length === 0) {
      const jmdo = await searchJamendo(q, 15);
      if (jmdo.length > 0) {
        songs = jmdo;
        upsertSongs(songs);
        source = 'live-jamendo';
      }
    }

    // Fallback to Syncy SQLite DB -> Supabase Postgres Cache if all upstreams are dead/offline
    if (songs.length === 0) {
      songs = searchCachedSongs(q, 30);
      if (songs.length === 0) {
        songs = await searchSupabaseCatalog(q, 30);
      }
      source = 'db-cache';
    }
    if (artists.length < 4) {
      const dbArtists = [...searchCachedArtists(q, 10), ...(await searchSupabaseArtists(q, 10))];
      for (const a of dbArtists) {
        if (!a?.id || !a?.name) continue;
        const nKey = a.name.toLowerCase();
        if (seenArtistIds.has(a.id) || seenArtistNames.has(nKey)) continue;
        seenArtistIds.add(a.id);
        seenArtistNames.add(nKey);
        artists.push(a);
      }
    }
    if (albums.length === 0) {
      albums = searchCachedCollections(q, 12).filter(c => c.collectionType === 'albums');
      if (albums.length === 0) {
        albums = (await searchSupabaseCollections(q, 12)).filter(c => c.collectionType === 'albums');
      }
    }
    if (playlists.length === 0) {
      playlists = searchCachedCollections(q, 12).filter(c => c.collectionType === 'playlists');
      if (playlists.length === 0) {
        playlists = (await searchSupabaseCollections(q, 12)).filter(c => c.collectionType === 'playlists');
      }
    }

    return {
      songs: songs.map(attachProxyStreamUrl),
      artists,
      albums,
      playlists,
      source,
    };
  });

  // ── Song Detail Resolution ─────────────────────────────────────────────────
  app.get('/api/songs/:id', async (req, reply) => {
    const { id } = req.params;
    const cached = getSongById(id) || (await fetchSongFromSupabase(id));
    if (cached?.streamUrl) return attachProxyStreamUrl(cached);

    const live = await saavnGetSongDetails(id);
    if (live) {
      upsertSongs([live]);
      notifyUpstreamAlive();
      return attachProxyStreamUrl(getSongById(live.id) || live);
    }
    if (cached) return attachProxyStreamUrl(cached);
    return reply.code(404).send({ error: 'Song not found' });
  });

  // ── Collection (Album / Playlist) Detail ───────────────────────────────────
  app.get('/api/collections/:type/:id', async (req, reply) => {
    const { type, id } = req.params;
    const cached = getCollectionById(id) || (await fetchCollectionFromSupabase(id));

    if (cached && (String(id).startsWith('syncy-') || (cached.songs && cached.songs.length >= 20))) {
      return {
        ...cached,
        songs: (cached.songs || []).map(attachProxyStreamUrl),
      };
    }

    const live = await saavnGetCollection(type, id);
    if (live && live.songs.length > 0 && (!cached || live.songs.length >= (cached.songs?.length || 0))) {
      upsertCollection(live, { moodTag: cached?.moodTag || 'all' });
      notifyUpstreamAlive();
      return {
        ...live,
        songs: live.songs.map(attachProxyStreamUrl),
      };
    }
    if (cached) {
      return {
        ...cached,
        songs: (cached.songs || []).map(attachProxyStreamUrl),
      };
    }
    return reply.code(404).send({ error: 'Collection not found' });
  });

  // ── Artist Detail (guaranteed track enrichment from DB + live Saavn search) ─
  app.get('/api/artists/:id', async (req, reply) => {
    const { id } = req.params;
    const cached = getArtistById(id) || (await fetchArtistFromSupabase(id));
    const live = await saavnGetArtistDetails(id);

    const base = live || cached;
    if (!base) return reply.code(404).send({ error: 'Artist not found' });

    const seenSongIds = new Set();
    const mergedSongs = [];
    for (const s of [...(live?.songs || []), ...(cached?.songs || [])]) {
      if (s?.id && !seenSongIds.has(s.id) && (s.url || s.streamUrl || s.r2AudioUrl)) {
        seenSongIds.add(s.id);
        mergedSongs.push(s);
      }
    }

    // Always pull matching catalog songs for this artist so legends/older artists never look empty
    if (base.name && mergedSongs.length < 25) {
      const nameLow = base.name.toLowerCase();
      const dbHits = [...searchCachedSongs(base.name, 40), ...(await searchSupabaseCatalog(base.name, 40))];
      const matched = dbHits.filter(s => (s.artist || '').toLowerCase().includes(nameLow));
      for (const s of matched) {
        if (s?.id && !seenSongIds.has(s.id)) {
          seenSongIds.add(s.id);
          mergedSongs.push(s);
        }
      }
    }

    if (base.name && mergedSongs.length < 15) {
      const { songs: extra } = await saavnSearchSongs(base.name, 30, 1);
      if (extra.length) {
        upsertSongs(extra);
        for (const s of extra) {
          if (s?.id && !seenSongIds.has(s.id)) {
            seenSongIds.add(s.id);
            mergedSongs.push(s);
          }
        }
      }
    }

    let mergedAlbums = [...(live?.albums || []), ...(cached?.albums || [])];
    if (mergedAlbums.length === 0 && base.name) {
      mergedAlbums = await saavnSearchAlbums(base.name, 12);
    }
    const seenAlb = new Set();
    mergedAlbums = mergedAlbums.filter(a => a?.id && !seenAlb.has(a.id) && seenAlb.add(a.id));

    const cleanBio = Array.isArray(base.bio)
      ? base.bio.map(b => ({ ...b, title: cleanText(b?.title ?? ''), text: cleanText(b?.text ?? '') }))
      : [];

    const enriched = {
      ...base,
      bio: cleanBio,
      songs: mergedSongs,
      albums: mergedAlbums,
    };

    if (mergedSongs.length > 0) upsertSongs(mergedSongs);
    upsertArtist(enriched);
    if (live) notifyUpstreamAlive();

    return {
      ...enriched,
      songs: enriched.songs.map(attachProxyStreamUrl),
    };
  });

  // ── Song Radio / Infinite Autoplay / Smart Shuffle Seed ───────────────────
  app.get('/api/radio', async (req) => {
    const { id = '', artist = '', mood = '', limit = '20' } = req.query || {};
    const max = Math.min(40, Math.max(5, parseInt(String(limit), 10) || 20));
    let seedArtist = String(artist || '').trim();
    if (!seedArtist && id) {
      const s = getSongById(id) || (await fetchSongFromSupabase(id));
      if (s?.artist) seedArtist = s.artist;
    }

    let songs = getRadioSeedSongs({ songId: id, artist: seedArtist, mood, limit: max });
    if (songs.length < 6) {
      const sbSongs = await getRadioFromSupabase({ songId: id, artist: seedArtist, limit: max });
      const seen = new Set(songs.map(s => s.id));
      for (const s of sbSongs) {
        if (!seen.has(s.id)) { seen.add(s.id); songs.push(s); }
      }
    }
    if (songs.length < 6 && seedArtist) {
      const firstArtist = seedArtist.split(',')[0].trim();
      const { songs: live } = await saavnSearchSongs(firstArtist, 15);
      if (live.length) {
        upsertSongs(live);
        const seen = new Set([String(id), ...songs.map(s => s.id)]);
        for (const s of live) {
          if (!seen.has(s.id)) { seen.add(s.id); songs.push(s); }
        }
      }
    }
    return { songs: songs.slice(0, max).map(attachProxyStreamUrl) };
  });

  // ── Lyrics (DB Cache -> LRCLIB exact/search) ───────────────────────────────
  app.get('/api/lyrics', async (req) => {
    const { id = '', title = '', artist = '' } = req.query || {};
    return resolveLyrics(id, title, artist);
  });

  // ── Range-Capable Audio Stream & Hot-Track Cache ───────────────────────────
  app.get('/api/stream/:id', async (req, reply) => {
    return streamSongAudio(req.params.id, req, reply);
  });

  // ── Sync Status & Manual/Cron Trigger ──────────────────────────────────────
  app.get('/api/sync/status', async () => {
    return {
      syncing: isSyncing(),
      catalog: await getCatalogStatsAsync(),
      audioCache: getAudioCacheInfo(),
      mirrors: getMirrorStatus(),
    };
  });

  const handleSyncTrigger = async (req, reply) => {
    if (config.adminKey) {
      const provided = req.headers['x-syncy-admin-key'] || '';
      const isVercelCron = req.headers['x-vercel-cron'] === '1';
      if (!isVercelCron && provided !== config.adminKey) {
        return reply.code(401).send({ error: 'Unauthorized' });
      }
    }
    const mode = req.query?.mode === 'fast' ? 'fast' : req.query?.mode === 'full' ? 'full' : null;
    return runCatalogSync(req.method === 'GET' ? 'cron' : 'manual', mode);
  };

  app.post('/api/sync/trigger', handleSyncTrigger);
  app.get('/api/sync/trigger', handleSyncTrigger);
}

