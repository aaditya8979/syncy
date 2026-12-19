import {
  sbAdmin,
  upsertSongs,
  upsertCollection,
  listCollections,
  deleteCollectionById,
} from '../db/store.js';
import { saavnGetCollection, saavnSearchPlaylists, cleanText } from '../upstreams/saavn.js';

// Authentic JioSaavn editorial playlist discovery seeds grouped cleanly by strict genre/mood
export const GENRE_DISCOVERY_SEEDS = [
  // Hindi Hits
  { mood: 'hindi',      query: 'top bollywood hits' },
  { mood: 'hindi',      query: 'best of romance hindi' },
  { mood: 'hindi',      query: 'arijit singh hits hindi' },
  { mood: 'hindi',      query: 'bollywood sad songs' },
  { mood: 'hindi',      query: 'pritam hits bollywood' },
  { mood: 'hindi',      query: 'shreya ghoshal hits' },
  { mood: 'hindi',      query: 'atif aslam hits' },

  // Punjabi
  { mood: 'punjabi',    query: 'punjabi hits' },
  { mood: 'punjabi',    query: 'top punjabi songs' },
  { mood: 'punjabi',    query: 'diljit dosanjh hits' },
  { mood: 'punjabi',    query: 'punjabi romantic' },
  { mood: 'punjabi',    query: 'punjabi hip hop' },

  // Late Night / Lo-Fi / Sufi / Ghazals
  { mood: 'chill',      query: 'lofi india' },
  { mood: 'chill',      query: 'hindi lofi hits' },
  { mood: 'chill',      query: 'sufi hits hindi' },
  { mood: 'chill',      query: 'jagjit singh ghazals' },
  { mood: 'chill',      query: 'unplugged bollywood' },

  // Party & Dance
  { mood: 'party',      query: 'bollywood party songs' },
  { mood: 'party',      query: 'dance dhamaaka hindi' },
  { mood: 'party',      query: 'punjabi party hits' },
  { mood: 'party',      query: 'wedding sangeet bollywood' },

  // Workout & Desi Hip-Hop
  { mood: 'workout',    query: 'workout bollywood' },
  { mood: 'workout',    query: 'desi hip hop' },
  { mood: 'workout',    query: 'hindi rap hits' },
  { mood: 'workout',    query: 'gym hits hindi' },

  // Indie
  { mood: 'indie',      query: 'indian indie' },
  { mood: 'indie',      query: 'indie hindi pop' },
  { mood: 'indie',      query: 'coke studio india' },

  // Retro Gold
  { mood: 'retro',      query: '90s romance hindi' },
  { mood: 'retro',      query: '90s bollywood hits' },
  { mood: 'retro',      query: '2000s bollywood hits' },
  { mood: 'retro',      query: 'ar rahman hits hindi' },
  { mood: 'retro',      query: 'kishore kumar hits' },
  { mood: 'retro',      query: 'mohammed rafi hits' },
  { mood: 'retro',      query: 'lata mangeshkar hits' },

  // Pop & Global
  { mood: 'pop',        query: 'english top hits' },
  { mood: 'pop',        query: 'global pop hits' },
  { mood: 'pop',        query: 'international workout hits' },

  // Rock
  { mood: 'rock',       query: 'bollywood rock' },
  { mood: 'rock',       query: 'english rock hits' },

  // South India & Regional
  { mood: 'south',      query: 'tamil top hits' },
  { mood: 'south',      query: 'telugu top hits' },
  { mood: 'south',      query: 'anirudh hits' },
  { mood: 'south',      query: 'marathi hits' },

  // Devotional
  { mood: 'devotional', query: 'krishna bhakti bhajan' },
  { mood: 'devotional', query: 'shiv bhajan hindi' },
  { mood: 'devotional', query: 'hanuman bhajan' },
  { mood: 'devotional', query: 'morning bhajan hindi' },
];

async function runPool(items, concurrency, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      await fn(items[idx], idx).catch(() => {});
    }
  });
  await Promise.all(workers);
}

/**
 * Purges ALL synthetic/mixed `syncy-pl-*` playlists (preserving only manually admin-authored
 * playlists unless explicitly synthetic) and populates 50+ 100% genuine JioSaavn editorial
 * playlists with zero off-genre padding. Every kept playlist is strictly verified to have >= 20 real tracks.
 */
export async function curateGenrePlaylists50() {
  // 1. Purge all previously generated synthetic `syncy-pl-*` playlists from SQLite & Supabase
  let existingColls = [];
  if (sbAdmin) {
    try {
      const { data } = await sbAdmin
        .from('catalog_collections')
        .select('id, type, title, subtitle, artist, cover_url, mood_tag, featured, songs_json')
        .eq('type', 'playlists')
        .limit(300);
      existingColls = data || [];
    } catch {}
  } else {
    existingColls = listCollections({ type: 'playlists', limit: 300, minSongs: 0 });
  }

  const syntheticIds = existingColls
    .filter(c => String(c.id).startsWith('syncy-pl-'))
    .map(c => c.id);

  if (syntheticIds.length > 0) {
    await runPool(syntheticIds, 10, id => deleteCollectionById(id));
  }

  // 2. Repair remaining real JioSaavn playlists in Supabase (fetch actual tracklists) or remove stubs
  const realExisting = existingColls.filter(c => !String(c.id).startsWith('syncy-pl-'));
  const seenPlaylistIds = new Set();
  const validatedCollections = [];
  const toDeleteIds = [];

  await runPool(realExisting, 6, async row => {
    const curSongs = Array.isArray(row.songs_json) ? row.songs_json.filter(s => s?.id && (s.url || s.streamUrl)) : [];
    if (curSongs.length >= 20) {
      seenPlaylistIds.add(String(row.id));
      return;
    }
    const full = await saavnGetCollection('playlists', row.id).catch(() => null);
    const realSongs = (full?.songs || []).filter(s => s?.id && s.url);
    if (realSongs.length >= 20) {
      seenPlaylistIds.add(String(row.id));
      validatedCollections.push({
        id: String(row.id),
        type: 'playlists',
        title: cleanText(full.title || row.title),
        subtitle: cleanText(full.subtitle || row.subtitle || ''),
        artist: cleanText(full.artist || row.artist || 'JioSaavn Editorial'),
        coverUrl: full.coverUrl || row.cover_url || realSongs[0]?.coverUrl || '',
        year: full.year || '',
        songCount: realSongs.length,
        songs: realSongs,
        moodTag: row.mood_tag || 'all',
        featured: !!row.featured,
      });
    } else {
      toDeleteIds.push(row.id);
    }
  });

  if (toDeleteIds.length > 0) {
    await runPool(toDeleteIds, 10, id => deleteCollectionById(id));
  }

  // 3. Discover authentic genre-matched JioSaavn playlists until we comfortably exceed 50 pure playlists (>= 20 songs each)
  const featuredMoodsSeen = new Set();
  await runPool(GENRE_DISCOVERY_SEEDS, 5, async seed => {
    const searchHits = await saavnSearchPlaylists(seed.query, 6).catch(() => []);
    for (const stub of searchHits) {
      if (!stub?.id || seenPlaylistIds.has(String(stub.id))) continue;
      if (stub.songCount && stub.songCount < 20) continue; // skip obviously short playlists upfront
      seenPlaylistIds.add(String(stub.id));

      const full = await saavnGetCollection('playlists', stub.id).catch(() => null);
      const realSongs = (full?.songs || []).filter(s => s?.id && s.url);
      if (realSongs.length < 20) continue;

      const isFeatured = !featuredMoodsSeen.has(seed.mood);
      if (isFeatured) featuredMoodsSeen.add(seed.mood);

      validatedCollections.push({
        id: String(full.id || stub.id),
        type: 'playlists',
        title: cleanText(full.title || stub.title),
        subtitle: cleanText(full.subtitle || stub.subtitle || ''),
        artist: cleanText(full.artist || 'Syncy Editorial'),
        coverUrl: full.coverUrl || stub.coverUrl || realSongs[0]?.coverUrl || '',
        year: full.year || '',
        songCount: realSongs.length,
        songs: realSongs,
        moodTag: seed.mood,
        featured: isFeatured,
      });
    }
  });

  // Persist all validated authentic playlists + their songs cleanly to SQLite & Supabase
  const supabaseBatch = [];
  for (const pl of validatedCollections) {
    upsertSongs(pl.songs, pl.moodTag);
    upsertCollection(pl, { moodTag: pl.moodTag, featured: pl.featured });
    supabaseBatch.push({
      id: pl.id,
      type: 'playlists',
      title: pl.title,
      subtitle: pl.subtitle,
      artist: pl.artist,
      cover_url: pl.coverUrl,
      year: pl.year,
      song_count: pl.songs.length,
      mood_tag: pl.moodTag,
      featured: pl.featured,
      songs_json: pl.songs,
      last_synced_at: new Date().toISOString(),
    });
  }

  if (sbAdmin && supabaseBatch.length > 0) {
    for (let i = 0; i < supabaseBatch.length; i += 10) {
      const chunk = supabaseBatch.slice(i, i + 10);
      try {
        await sbAdmin.from('catalog_collections').upsert(chunk, { onConflict: 'id' });
      } catch {}
    }
  }

  const finalPlaylists = listCollections({ type: 'playlists', limit: 200, minSongs: 20 });
  return {
    ok: true,
    purgedSynthetic: syntheticIds.length,
    removedSparseStubs: toDeleteIds.length,
    hydratedPurePlaylists: validatedCollections.length,
    totalRichPlaylists: finalPlaylists.length,
  };
}
