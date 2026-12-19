import {
  config,
  EDITORIAL_MOODS,
  CURATED_PLAYLIST_QUERIES,
  CURATED_ALBUM_QUERIES,
  CURATED_CHART_QUERIES,
  SPOTLIGHT_ARTIST_QUERIES,
} from '../config.js';
import {
  upsertSongs,
  upsertCollection,
  upsertArtist,
  recordSyncRun,
  getCatalogStats,
} from '../db/store.js';
import {
  saavnSearchSongs,
  saavnSearchAlbums,
  saavnSearchPlaylists,
  saavnSearchArtists,
  saavnGetCollection,
  saavnGetArtistDetails,
} from '../upstreams/saavn.js';
import { cacheAudioForSong } from './audioCache.js';
import { resolveLyrics } from '../upstreams/lyrics.js';
import { curateGenrePlaylists50 } from './playlistCurator.js';

let syncInProgress = false;
let syncTimer = null;
let fastRetryTimer = null;
let lastSyncDegraded = false;

export function isSyncing() {
  return syncInProgress;
}

export function notifyUpstreamAlive() {
  if (lastSyncDegraded && !syncInProgress) {
    lastSyncDegraded = false;
    runCatalogSync('upstream_recovered', config.isServerless ? 'fast' : 'full').catch(() => {});
  }
}

async function runPool(items, concurrency, worker) {
  let idx = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (idx < items.length) {
      const current = items[idx++];
      try {
        await worker(current);
      } catch {}
    }
  });
  await Promise.all(workers);
}

/**
 * mode='fast': Completes in ~3-6s (ideal for Vercel cron / stale home refresh)
 * mode='full': Deep catalog harvest (pages 1-2 songs, all playlists, charts, albums, 18 artists + top albums)
 */
export async function runCatalogSync(reason = 'scheduled', mode = null) {
  const effectiveMode = mode || (config.isServerless ? 'fast' : 'full');
  if (syncInProgress) return { skipped: true, reason: 'already_running' };
  syncInProgress = true;

  let syncedSongs = 0;
  let syncedCollections = 0;
  let syncedArtists = 0;
  let upstreamUsed = 'none';
  const prewarmCandidates = [];

  try {
    const isFull = effectiveMode === 'full';
    const concurrency = isFull ? 4 : 3;

    // 1. Sync mood-tagged trending & catalog songs
    const songTasks = [];
    for (const mood of EDITORIAL_MOODS) {
      const queries = isFull ? mood.queries : mood.queries.slice(0, 1);
      const pages = isFull ? [1, 2] : [1];
      for (const q of queries) {
        for (const page of pages) {
          songTasks.push({ moodId: mood.id, query: q, page });
        }
      }
    }

    await runPool(songTasks, concurrency, async t => {
      const { songs, mirror } = await saavnSearchSongs(t.query, isFull ? 35 : 20, t.page);
      if (mirror) upstreamUsed = mirror;
      if (songs.length) {
        upsertSongs(songs, t.moodId === 'all' ? '' : t.moodId);
        syncedSongs += songs.length;
        if (t.page === 1 && (t.moodId === 'all' || t.moodId === 'hindi')) {
          prewarmCandidates.push(...songs.slice(0, 3));
        }
      }
    });

    // 2. Sync curated editorial playlists + full tracklists
    const plSpecs = isFull ? CURATED_PLAYLIST_QUERIES : CURATED_PLAYLIST_QUERIES.slice(0, 6);
    await runPool(plSpecs, concurrency, async (spec, idx) => {
      const list = await saavnSearchPlaylists(spec.query, isFull ? 6 : 2);
      const maxPerQuery = isFull ? 3 : 1;
      for (let j = 0; j < Math.min(maxPerQuery, list.length); j++) {
        const pl = list[j];
        const full = await saavnGetCollection('playlists', pl.id);
        const merged = full && full.songs.length > 0 ? full : { ...pl, songs: [] };
        if (j === 0 && spec.editorialTitle) {
          merged.subtitle = merged.subtitle || spec.editorialTitle;
        }
        upsertCollection(merged, { moodTag: spec.mood, featured: j === 0 });
        syncedCollections++;
        syncedSongs += merged.songs.length;
      }
    });

    // 3. Sync charts
    const chartQueries = isFull ? CURATED_CHART_QUERIES : CURATED_CHART_QUERIES.slice(0, 2);
    await runPool(chartQueries, concurrency, async q => {
      const charts = await saavnSearchPlaylists(q, isFull ? 5 : 2);
      for (let i = 0; i < Math.min(isFull ? 3 : 1, charts.length); i++) {
        const full = await saavnGetCollection('playlists', charts[i].id);
        const merged = full && full.songs.length > 0 ? full : { ...charts[i], songs: [] };
        upsertCollection({ ...merged, type: 'charts' }, { moodTag: 'all', featured: i === 0 });
        syncedCollections++;
        syncedSongs += merged.songs.length;
      }
    });

    // 4. Sync albums / new releases
    const albumQueries = isFull ? CURATED_ALBUM_QUERIES : CURATED_ALBUM_QUERIES.slice(0, 4);
    await runPool(albumQueries, concurrency, async q => {
      const albums = await saavnSearchAlbums(q, isFull ? 6 : 2);
      for (let i = 0; i < Math.min(isFull ? 3 : 1, albums.length); i++) {
        const full = await saavnGetCollection('albums', albums[i].id);
        const merged = full && full.songs.length > 0 ? full : { ...albums[i], songs: [] };
        upsertCollection({ ...merged, type: 'albums' }, { moodTag: 'all', featured: i === 0 });
        syncedCollections++;
        syncedSongs += merged.songs.length;
      }
    });

    // 5. Sync spotlight artists + their top songs & top albums
    const artistQueries = isFull ? SPOTLIGHT_ARTIST_QUERIES : SPOTLIGHT_ARTIST_QUERIES.slice(0, 6);
    await runPool(artistQueries, concurrency, async artistName => {
      const found = await saavnSearchArtists(artistName, 1);
      if (found[0]?.id) {
        const details = await saavnGetArtistDetails(found[0].id);
        if (details) {
          upsertArtist(details);
          syncedArtists++;
          syncedSongs += details.songs.length;
          // Persist artist's top albums in full mode so album clicks never fail offline
          if (isFull && details.albums?.length) {
            for (const alb of details.albums.slice(0, 3)) {
              const fullAlb = await saavnGetCollection('albums', alb.id);
              if (fullAlb) {
                upsertCollection({ ...fullAlb, type: 'albums' }, { moodTag: 'all' });
                syncedCollections++;
                syncedSongs += fullAlb.songs.length;
              }
            }
          }
        }
      }
    });

    // 6. Pre-warm top trending audio tracks & synced lyrics in background
    const seenIds = new Set();
    const toPrewarm = [];
    for (const s of prewarmCandidates) {
      if (!seenIds.has(s.id) && s.url) {
        seenIds.add(s.id);
        toPrewarm.push(s);
      }
      if (toPrewarm.length >= Math.max(config.prewarmTrackLimit, isFull ? 16 : 4)) break;
    }
    await runPool(toPrewarm.slice(0, config.prewarmTrackLimit), 3, async s => {
      await cacheAudioForSong(s);
    });
    if (isFull) {
      await runPool(toPrewarm.slice(0, 16), 2, async s => {
        await resolveLyrics(s.id, s.title, s.artist);
      });
    }

    // 7. Ensure 50+ multi-genre playlists (min 20 real playable songs each)
    await curateGenrePlaylists50({ targetPerPlaylist: 25, fetchMissingFromSaavn: isFull }).catch(() => {});

    const status = syncedSongs > 0 || syncedCollections > 0 ? 'success' : 'degraded_upstream';
    lastSyncDegraded = status === 'degraded_upstream';
    if (lastSyncDegraded && !config.isServerless) {
      clearTimeout(fastRetryTimer);
      fastRetryTimer = setTimeout(() => {
        runCatalogSync('fast_retry', 'fast').catch(() => {});
      }, 120_000);
    }

    recordSyncRun({
      status,
      syncedSongs,
      syncedCollections,
      syncedArtists,
      upstreamUsed: `${reason}:${effectiveMode}:${upstreamUsed}`,
    });
    return { status, mode: effectiveMode, syncedSongs, syncedCollections, syncedArtists, upstreamUsed };
  } catch (err) {
    lastSyncDegraded = true;
    recordSyncRun({
      status: 'error',
      syncedSongs,
      syncedCollections,
      syncedArtists,
      upstreamUsed,
      error: err.message,
    });
    return { status: 'error', error: err.message };
  } finally {
    syncInProgress = false;
  }
}

export function startSyncScheduler() {
  if (config.isServerless) return;
  const stats = getCatalogStats();
  const delay = stats.songs === 0 || stats.collections === 0 ? 500 : 15_000;
  setTimeout(() => {
    runCatalogSync('startup', 'full').catch(() => {});
  }, delay);

  if (!syncTimer) {
    syncTimer = setInterval(() => {
      runCatalogSync('interval', 'full').catch(() => {});
    }, config.syncIntervalMs);
  }
}

export function stopSyncScheduler() {
  if (syncTimer) {
    clearInterval(syncTimer);
    syncTimer = null;
  }
  if (fastRetryTimer) {
    clearTimeout(fastRetryTimer);
    fastRetryTimer = null;
  }
}
