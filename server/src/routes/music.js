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
  ensureHydrated,
} from '../db/store.js';
import {
  saavnSearchSongs,
  saavnSearchArtists,
  saavnSearchAlbums,
  saavnSearchPlaylists,
  saavnGetSongDetails,
  saavnGetCollection,
  saavnGetArtistDetails,
  extractMovieName,
  isCompilationAlbumTitle,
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
    if (listCollections({ type: 'playlists', limit: 1, minSongs: 1 }).length === 0) {
      await ensureHydrated().catch(() => {});
    }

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
    if (listCollections({ type: 'playlists', limit: 1, minSongs: 1 }).length === 0) {
      await ensureHydrated().catch(() => {});
    }
    let playlists = listCollections({ type: 'playlists', mood, limit, minSongs: 15 });
    if (playlists.length === 0 && mood !== 'all') {
      playlists = listCollections({ type: 'playlists', mood: 'all', limit, minSongs: 15 });
    }
    return { playlists, total: playlists.length };
  });

  // ── Unified Search (Live Multi-Mirror -> Jamendo -> Persistent DB + Movie Soundtrack) ─
  function scoreMovieAlbum(albTitle, queryLow) {
    const cleanA = String(albTitle || '').toLowerCase().trim();
    if (!cleanA || !queryLow) return -999;
    // Never treat artist-hits / compilation albums as Movie Soundtracks
    if (isCompilationAlbumTitle(albTitle)) return -999;
    let score = 0;
    if (cleanA === queryLow) score += 120;
    else if (cleanA.startsWith(queryLow)) score += 65;
    else if (cleanA.includes(queryLow)) score += 45;
    if (
      /\b(lofi|flip|remix|slowed|reverb|karaoke|instrumental|tribute|cover|pocket cinema|unplugged|bgm)\b/i.test(cleanA) &&
      !/\b(lofi|remix|unplugged)\b/i.test(queryLow)
    ) {
      score -= 55;
    }
    if (/\s+-\s+/.test(cleanA) && !/\s+-\s+/.test(queryLow) && !cleanA.startsWith(queryLow)) {
      score -= 35;
    }
    return score;
  }

  async function loadHydratedAlbum(id) {
    if (!id) return null;
    const cached = getCollectionById(id) || (await fetchCollectionFromSupabase(id));
    if (cached?.songs?.length > 1) return cached;
    const live = await saavnGetCollection('albums', id).catch(() => null);
    if (live?.songs?.length > 0) {
      upsertCollection({ ...live, type: 'albums' }, { moodTag: 'all' });
      return live;
    }
    return cached?.songs?.length ? cached : null;
  }

  app.get('/api/search', async (req) => {
    const q = String(req.query?.q || req.query?.query || '').trim();
    if (!q) {
      return { songs: [], artists: [], albums: [], playlists: [], movieSoundtrack: null, source: 'empty' };
    }

    const [songRes, liveArtists, liveAlbums, livePlaylists] = await Promise.all([
      saavnSearchSongs(q, 35),
      saavnSearchArtists(q, 10),
      saavnSearchAlbums(q, 8),
      saavnSearchPlaylists(q, 8),
    ]);

    let songs = songRes.songs || [];
    let artists = [];
    const seenArtistIds = new Set();
    const seenArtistNames = new Set();
    for (const a of (liveArtists || [])) {
      if (!a?.id || !a?.name) continue;
      const nKey = a.name.toLowerCase();
      if (seenArtistIds.has(a.id) || seenArtistNames.has(nKey)) continue;
      seenArtistIds.add(a.id);
      seenArtistNames.add(nKey);
      artists.push(a);
    }

    let albums = [];
    const seenAlbIds = new Set();
    for (const a of (liveAlbums || [])) {
      if (!a?.id || !a?.title || seenAlbIds.has(String(a.id))) continue;
      seenAlbIds.add(String(a.id));
      albums.push(a);
    }
    let playlists = livePlaylists || [];
    let source = songRes.mirror ? 'live-saavn' : 'db-cache';

    if (songs.length > 0) {
      upsertSongs(songs);
      if (songRes.mirror) notifyUpstreamAlive();
    }

    if (songs.length === 0) {
      songs = searchCachedSongs(q, 30);
      if (songs.length === 0) {
        songs = await searchSupabaseCatalog(q, 30);
      }
      if (songs.length > 0) source = 'db-cache';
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

    // Resolve specialized Movie Soundtrack Playlist (either direct Movie search or from top matching song's movie)
    let movieSoundtrack = null;
    try {
      const qLow = q.toLowerCase();
      const topRealMovieSong = songs.find(s => s.albumId && extractMovieName('', s.album));
      const topSongTitleLow = String(topRealMovieSong?.title || '')
        .toLowerCase()
        .replace(/\s*\([^)]*\)/g, '')
        .trim();
      const queryMatchesSongTitle = Boolean(
        topSongTitleLow && (topSongTitleLow === qLow || (qLow.length >= 6 && topSongTitleLow.includes(qLow)))
      );
      const topSongAlbumLow = String(topRealMovieSong?.album || '').toLowerCase();
      const queryMatchedSongInOtherMovie = Boolean(
        queryMatchesSongTitle && topSongAlbumLow && !topSongAlbumLow.includes(qLow)
      );
      const sortedAlbs = [...albums]
        .map(a => ({ a, score: scoreMovieAlbum(a.title, qLow) }))
        .sort((x, y) => y.score - x.score);

      const topArtistNameLow = String(artists[0]?.name || '').toLowerCase();
      const queryMatchesArtist = Boolean(
        topArtistNameLow && (topArtistNameLow === qLow || (qLow.length >= 4 && topArtistNameLow.startsWith(qLow)))
      );
      const minMovieScore = queryMatchesSongTitle || queryMatchesArtist ? 105 : 40;
      if (!queryMatchedSongInOtherMovie && sortedAlbs[0]?.score >= minMovieScore) {
        const fullMov = await loadHydratedAlbum(sortedAlbs[0].a.id);
        if (fullMov?.songs?.length > 0) {
          movieSoundtrack = { ...fullMov, matchedBy: 'movie' };
        }
      }

      if (!movieSoundtrack && songs.length > 0) {
        const candidateSong =
          songs.find(s => s.albumId && extractMovieName(s.title, s.album)) ||
          songs.find(s => extractMovieName(s.title, s.album)) ||
          songs[0];

        const extractedMovie = extractMovieName(candidateSong?.title, candidateSong?.album);
        if (candidateSong?.albumId && extractMovieName('', candidateSong.album)) {
          const fullMov = await loadHydratedAlbum(candidateSong.albumId);
          if (fullMov?.songs?.length > 0) {
            movieSoundtrack = { ...fullMov, matchedBy: 'song_movie' };
          }
        }
        if (!movieSoundtrack && extractedMovie) {
          const movieAlbs = await saavnSearchAlbums(extractedMovie, 5).catch(() => []);
          const bestMovAlb = movieAlbs
            .map(a => ({ a, score: scoreMovieAlbum(a.title, extractedMovie.toLowerCase()) }))
            .sort((x, y) => y.score - x.score)[0];
          if (bestMovAlb?.a?.id && bestMovAlb.score >= 25) {
            const fullMov = await loadHydratedAlbum(bestMovAlb.a.id);
            if (fullMov?.songs?.length > 0) {
              movieSoundtrack = { ...fullMov, matchedBy: 'song_movie' };
            }
          }
        }
      }

      // Offline/DB fallback if upstream didn't provide an album bundle
      if (!movieSoundtrack && songs[0]?.album) {
        const albName = extractMovieName(songs[0].title, songs[0].album) || songs[0].album;
        const dbSiblings = searchCachedSongs(albName, 25).filter(
          s => (s.album || '').toLowerCase() === albName.toLowerCase()
        );
        if (dbSiblings.length >= 2) {
          movieSoundtrack = {
            id: songs[0].albumId || `movie-${albName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
            title: albName,
            subtitle: 'Movie Soundtrack',
            artist: songs[0].artist,
            coverUrl: songs[0].coverUrl || '',
            songCount: dbSiblings.length,
            songs: dbSiblings,
            type: 'album',
            collectionType: 'albums',
            matchedBy: 'song_movie',
          };
        }
      }
    } catch {}

    // When user searched directly for a movie (e.g. "dhurandhar", "3 idiots"), ensure all songs of that movie show at top of Search Songs
    if (movieSoundtrack?.matchedBy === 'movie' && movieSoundtrack.songs?.length > 0) {
      const seenIds = new Set();
      const merged = [];
      for (const s of [...movieSoundtrack.songs, ...songs]) {
        if (!s?.id || seenIds.has(s.id)) continue;
        seenIds.add(s.id);
        merged.push(s);
      }
      songs = merged;
    }

    if (songs.length === 0 && !movieSoundtrack) {
      const jmdo = await searchJamendo(q, 15).catch(() => []);
      if (jmdo.length > 0) {
        songs = jmdo;
        upsertSongs(songs);
        source = 'live-jamendo';
      }
    }

    return {
      songs: songs.map(attachProxyStreamUrl),
      artists,
      albums,
      playlists,
      movieSoundtrack: movieSoundtrack?.songs?.length
        ? {
            ...movieSoundtrack,
            songs: movieSoundtrack.songs.map(attachProxyStreamUrl),
          }
        : null,
      source,
    };
  });

  // ── Movie Soundtrack Context for Now Playing (shown below Lyrics) ─────────
  app.get('/api/movie', async (req) => {
    const songId = String(req.query?.songId || '').trim();
    const albumIdParam = String(req.query?.albumId || '').trim();
    const albumParam = String(req.query?.album || '').trim();
    const titleParam = String(req.query?.title || '').trim();

    let albumId = isCompilationAlbumTitle(albumParam) ? '' : albumIdParam;
    let movieName = extractMovieName(titleParam, albumParam);

    if ((!albumId || !movieName) && songId) {
      const cachedSong = getSongById(songId) || (await fetchSongFromSupabase(songId));
      if (cachedSong) {
        if (!albumId && cachedSong.albumId && !isCompilationAlbumTitle(cachedSong.album)) {
          albumId = cachedSong.albumId;
        }
        if (!movieName) movieName = extractMovieName(cachedSong.title, cachedSong.album);
      }
      if (!albumId || !movieName) {
        const liveSong = await saavnGetSongDetails(songId).catch(() => null);
        if (liveSong) {
          upsertSongs([liveSong]);
          if (!albumId && liveSong.albumId && !isCompilationAlbumTitle(liveSong.album)) {
            albumId = liveSong.albumId;
          }
          if (!movieName) movieName = extractMovieName(liveSong.title, liveSong.album);
        }
      }
    }

    // If song came from a compilation album (e.g. "Arijit Singh Bollywood Hits"), search by song title to find the original movie OST
    if (!albumId && !movieName && titleParam) {
      const cleanT = titleParam.replace(/\s*\([^)]*\)/g, '').trim();
      const { songs: altHits } = await saavnSearchSongs(cleanT, 10).catch(() => ({ songs: [] }));
      const origHit = altHits.find(
        s =>
          s.albumId &&
          !isCompilationAlbumTitle(s.album) &&
          String(s.title || '').toLowerCase().includes(cleanT.toLowerCase())
      );
      if (origHit) {
        albumId = origHit.albumId;
        movieName = extractMovieName(origHit.title, origHit.album);
      }
    }

    let fullMov = albumId ? await loadHydratedAlbum(albumId).catch(() => null) : null;
    if (fullMov && isCompilationAlbumTitle(fullMov.title)) {
      fullMov = null;
    }
    if ((!fullMov || !fullMov.songs?.length) && movieName) {
      const movieAlbs = await saavnSearchAlbums(movieName, 5).catch(() => []);
      const bestMovAlb = movieAlbs
        .map(a => ({ a, score: scoreMovieAlbum(a.title, movieName.toLowerCase()) }))
        .sort((x, y) => y.score - x.score)[0];
      if (bestMovAlb?.a?.id && bestMovAlb.score >= 25) {
        fullMov = await loadHydratedAlbum(bestMovAlb.a.id).catch(() => null);
      }
    }

    if ((!fullMov || !fullMov.songs?.length) && movieName) {
      let dbSiblings = searchCachedSongs(movieName, 25).filter(
        s => (s.album || '').toLowerCase() === movieName.toLowerCase()
      );
      if (dbSiblings.length < 2) {
        const sbHits = await searchSupabaseCatalog(movieName, 25);
        dbSiblings = sbHits.filter(s => (s.album || '').toLowerCase() === movieName.toLowerCase());
      }
      if (dbSiblings.length >= 1) {
        fullMov = {
          id: albumId || `movie-${movieName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
          title: movieName,
          subtitle: 'Movie Soundtrack',
          artist: dbSiblings[0]?.artist || '',
          coverUrl: dbSiblings[0]?.coverUrl || '',
          songCount: dbSiblings.length,
          songs: dbSiblings,
          type: 'album',
          collectionType: 'albums',
        };
      }
    }

    return {
      movie: fullMov?.songs?.length
        ? { ...fullMov, songs: fullMov.songs.map(attachProxyStreamUrl) }
        : null,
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

