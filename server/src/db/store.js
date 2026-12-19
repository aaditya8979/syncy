import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { DatabaseSync } from 'node:sqlite';
import { createClient } from '@supabase/supabase-js';
import { config } from '../config.js';

fs.mkdirSync(config.dataDir, { recursive: true });
const dbPath = path.join(config.dataDir, 'syncy-catalog.db');
const db = new DatabaseSync(dbPath);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;

  CREATE TABLE IF NOT EXISTS catalog_songs (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    artist TEXT NOT NULL DEFAULT '',
    album TEXT NOT NULL DEFAULT '',
    cover_url TEXT NOT NULL DEFAULT '',
    duration INTEGER NOT NULL DEFAULT 0,
    stream_url TEXT NOT NULL DEFAULT '',
    r2_audio_url TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'jiosaavn',
    mood_tags TEXT NOT NULL DEFAULT '[]',
    lyrics_json TEXT,
    play_count INTEGER NOT NULL DEFAULT 0,
    last_played_at INTEGER NOT NULL DEFAULT 0,
    last_synced_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_songs_title ON catalog_songs(title);
  CREATE INDEX IF NOT EXISTS idx_songs_artist ON catalog_songs(artist);
  CREATE INDEX IF NOT EXISTS idx_songs_synced ON catalog_songs(last_synced_at DESC);

  CREATE TABLE IF NOT EXISTS catalog_collections (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL, -- 'playlists' | 'albums' | 'charts'
    title TEXT NOT NULL,
    subtitle TEXT NOT NULL DEFAULT '',
    artist TEXT NOT NULL DEFAULT '',
    cover_url TEXT NOT NULL DEFAULT '',
    year TEXT NOT NULL DEFAULT '',
    song_count INTEGER NOT NULL DEFAULT 0,
    mood_tag TEXT NOT NULL DEFAULT 'all',
    featured INTEGER NOT NULL DEFAULT 0,
    songs_json TEXT NOT NULL DEFAULT '[]',
    last_synced_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_colls_type ON catalog_collections(type, last_synced_at DESC);
  CREATE INDEX IF NOT EXISTS idx_colls_mood ON catalog_collections(mood_tag);

  CREATE TABLE IF NOT EXISTS catalog_artists (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    cover_url TEXT NOT NULL DEFAULT '',
    follower_count TEXT NOT NULL DEFAULT '0',
    is_verified INTEGER NOT NULL DEFAULT 0,
    dominant_type TEXT NOT NULL DEFAULT '',
    bio_json TEXT NOT NULL DEFAULT '[]',
    songs_json TEXT NOT NULL DEFAULT '[]',
    albums_json TEXT NOT NULL DEFAULT '[]',
    last_synced_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS audio_cache_ledger (
    song_id TEXT PRIMARY KEY,
    storage_kind TEXT NOT NULL, -- 'r2' | 'disk'
    object_key TEXT NOT NULL,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    content_type TEXT NOT NULL DEFAULT 'audio/mp4',
    pinned INTEGER NOT NULL DEFAULT 0,
    last_accessed_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sync_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    status TEXT NOT NULL,
    synced_songs INTEGER NOT NULL DEFAULT 0,
    synced_collections INTEGER NOT NULL DEFAULT 0,
    synced_artists INTEGER NOT NULL DEFAULT 0,
    upstream_used TEXT NOT NULL DEFAULT '',
    error TEXT DEFAULT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS server_secrets (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS user_profiles (
    user_id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    email TEXT NOT NULL DEFAULT '',
    pin_hash TEXT DEFAULT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS face_profiles (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    username TEXT NOT NULL,
    descriptor_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS play_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    song_id TEXT NOT NULL,
    song_title TEXT NOT NULL DEFAULT '',
    artist TEXT NOT NULL DEFAULT '',
    cover_url TEXT NOT NULL DEFAULT '',
    ms_played INTEGER NOT NULL DEFAULT 0,
    completed INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'jiosaavn',
    played_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_play_events_user ON play_events(user_id, played_at DESC);

  CREATE TABLE IF NOT EXISTS user_library (
    user_id TEXT PRIMARY KEY,
    liked_json TEXT NOT NULL DEFAULT '[]',
    playlists_json TEXT NOT NULL DEFAULT '[]',
    updated_at INTEGER NOT NULL
  );
`);

export const sbAdmin =
  config.supabaseUrl && config.supabaseServiceKey
    ? createClient(config.supabaseUrl, config.supabaseServiceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: {
          fetch: (url, opts = {}) =>
            fetch(url, {
              ...opts,
              signal: opts.signal || AbortSignal.timeout(25000),
            }),
        },
      })
    : null;

// Serialize fire-and-forget Supabase catalog mirror writes (concurrency = 1)
// so background catalog syncs never saturate the outbound HTTP pool for auth/stream traffic.
let _sbWriteChain = Promise.resolve();
let _sbWriteQueued = 0;
function enqueueSupabaseCatalogWrite(fn) {
  if (!sbAdmin || _sbWriteQueued > 60) return;
  _sbWriteQueued++;
  _sbWriteChain = _sbWriteChain
    .then(() => fn().catch(() => {}))
    .catch(() => {})
    .finally(() => {
      _sbWriteQueued = Math.max(0, _sbWriteQueued - 1);
    });
}

const nowMs = () => Date.now();

function safeJsonParse(str, fb) {
  try {
    return str ? JSON.parse(str) : fb;
  } catch {
    return fb;
  }
}

export function normalizeSongRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    artist: row.artist || 'Unknown Artist',
    album: row.album || '',
    coverUrl: row.cover_url || '',
    duration: Number(row.duration) || 0,
    url: row.r2_audio_url || row.stream_url || '',
    streamUrl: row.stream_url || '',
    r2AudioUrl: row.r2_audio_url || '',
    source: row.source || 'jiosaavn',
    moodTags: safeJsonParse(row.mood_tags, []),
    type: 'song',
  };
}

const stmtUpsertSong = db.prepare(`
  INSERT INTO catalog_songs (
    id, title, artist, album, cover_url, duration, stream_url,
    source, mood_tags, last_synced_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    title = CASE WHEN excluded.title != '' THEN excluded.title ELSE catalog_songs.title END,
    artist = CASE WHEN excluded.artist != '' THEN excluded.artist ELSE catalog_songs.artist END,
    album = CASE WHEN excluded.album != '' THEN excluded.album ELSE catalog_songs.album END,
    cover_url = CASE WHEN excluded.cover_url != '' THEN excluded.cover_url ELSE catalog_songs.cover_url END,
    duration = CASE WHEN excluded.duration > 0 THEN excluded.duration ELSE catalog_songs.duration END,
    stream_url = CASE WHEN excluded.stream_url != '' THEN excluded.stream_url ELSE catalog_songs.stream_url END,
    source = excluded.source,
    mood_tags = CASE WHEN excluded.mood_tags != '[]' THEN excluded.mood_tags ELSE catalog_songs.mood_tags END,
    last_synced_at = excluded.last_synced_at
`);

export function upsertSongs(songs, moodTag = '') {
  if (!Array.isArray(songs) || songs.length === 0) return;
  const ts = nowMs();
  const supabaseRows = [];

  db.exec('BEGIN');
  try {
    for (const s of songs) {
      if (!s?.id || !s?.title) continue;
      const tags = moodTag ? [moodTag] : Array.isArray(s.moodTags) ? s.moodTags : [];
      stmtUpsertSong.run(
        String(s.id),
        String(s.title),
        String(s.artist || ''),
        String(s.album || ''),
        String(s.coverUrl || ''),
        parseInt(String(s.duration || 0), 10) || 0,
        String(s.url || s.streamUrl || ''),
        String(s.source || 'jiosaavn'),
        JSON.stringify(tags),
        ts
      );
      if (sbAdmin) {
        supabaseRows.push({
          id: String(s.id),
          title: String(s.title),
          artist: String(s.artist || ''),
          album: String(s.album || ''),
          cover_url: String(s.coverUrl || ''),
          duration: parseInt(String(s.duration || 0), 10) || 0,
          stream_url: String(s.url || s.streamUrl || ''),
          source: String(s.source || 'jiosaavn'),
          last_synced_at: new Date(ts).toISOString(),
        });
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  if (sbAdmin && supabaseRows.length > 0) {
    enqueueSupabaseCatalogWrite(async () => {
      for (let i = 0; i < supabaseRows.length; i += 40) {
        const chunk = supabaseRows.slice(i, i + 40);
        const { error } = await sbAdmin.from('catalog_songs').upsert(chunk, { onConflict: 'id' });
        if (error) console.warn('[SyncyDB/songs]', error.message);
      }
    });
  }
}

export async function fetchSongFromSupabase(id) {
  if (!sbAdmin) return null;
  const raw = String(id);
  const prefixed = raw.startsWith('jio-') || raw.startsWith('jmdo-') ? raw : `jio-${raw}`;
  try {
    const { data } = await sbAdmin
      .from('catalog_songs')
      .select('*')
      .in('id', [raw, prefixed])
      .limit(1)
      .maybeSingle();
    if (!data) return null;
    const song = {
      id: data.id,
      title: data.title,
      artist: data.artist || 'Unknown Artist',
      album: data.album || '',
      coverUrl: data.cover_url || '',
      duration: Number(data.duration) || 0,
      url: data.r2_audio_url || data.stream_url || '',
      streamUrl: data.stream_url || '',
      r2AudioUrl: data.r2_audio_url || '',
      source: data.source || 'jiosaavn',
      type: 'song',
    };
    upsertSongs([song]);
    return song;
  } catch {
    return null;
  }
}

export async function searchSupabaseCatalog(query, limit = 30) {
  if (!sbAdmin || !query?.trim()) return [];
  const pat = `%${query.trim()}%`;
  try {
    const { data } = await sbAdmin
      .from('catalog_songs')
      .select('*')
      .or(`title.ilike.${pat},artist.ilike.${pat},album.ilike.${pat}`)
      .order('play_count', { ascending: false })
      .limit(limit);
    const songs = (data || []).map(row => ({
      id: row.id,
      title: row.title,
      artist: row.artist || 'Unknown Artist',
      album: row.album || '',
      coverUrl: row.cover_url || '',
      duration: Number(row.duration) || 0,
      url: row.r2_audio_url || row.stream_url || '',
      streamUrl: row.stream_url || '',
      r2AudioUrl: row.r2_audio_url || '',
      source: row.source || 'jiosaavn',
      type: 'song',
    }));
    if (songs.length) upsertSongs(songs);
    return songs;
  } catch {
    return [];
  }
}

export function getSongById(id) {
  const cleanId = String(id).startsWith('jio-') || String(id).startsWith('jmdo-')
    ? String(id)
    : `jio-${id}`;
  const row =
    db.prepare('SELECT * FROM catalog_songs WHERE id = ?').get(String(id)) ||
    db.prepare('SELECT * FROM catalog_songs WHERE id = ?').get(cleanId);
  return normalizeSongRow(row);
}

export function searchCachedSongs(query, limit = 30) {
  const terms = String(query || '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (!terms.length) {
    return db
      .prepare("SELECT * FROM catalog_songs WHERE stream_url != '' ORDER BY play_count DESC, last_synced_at DESC LIMIT ?")
      .all(limit)
      .map(normalizeSongRow);
  }
  const where = terms
    .map(() => '(LOWER(title) LIKE ? OR LOWER(artist) LIKE ? OR LOWER(album) LIKE ?)')
    .join(' AND ');
  const params = [];
  for (const t of terms) {
    const pat = `%${t}%`;
    params.push(pat, pat, pat);
  }
  params.push(limit);
  return db
    .prepare(`SELECT * FROM catalog_songs WHERE ${where} ORDER BY play_count DESC, last_synced_at DESC LIMIT ?`)
    .all(...params)
    .map(normalizeSongRow);
}

export function getSongsByMood(mood = 'all', limit = 36) {
  if (!mood || mood === 'all') {
    return db
      .prepare("SELECT * FROM catalog_songs WHERE stream_url != '' ORDER BY last_synced_at DESC, play_count DESC LIMIT ?")
      .all(limit)
      .map(normalizeSongRow);
  }
  const rows = db
    .prepare("SELECT * FROM catalog_songs WHERE stream_url != '' AND mood_tags LIKE ? ORDER BY last_synced_at DESC LIMIT ?")
    .all(`%"${mood}"%`, limit)
    .map(normalizeSongRow);
  if (rows.length >= 8) return rows;
  return db
    .prepare("SELECT * FROM catalog_songs WHERE stream_url != '' ORDER BY play_count DESC, last_synced_at DESC LIMIT ?")
    .all(limit)
    .map(normalizeSongRow);
}

export function getRadioSeedSongs({ songId = '', artist = '', mood = '', limit = 25 } = {}) {
  const seen = new Set([String(songId)]);
  const out = [];
  const pushUnique = rows => {
    for (const r of rows) {
      if (!r?.id || seen.has(String(r.id)) || !r.url) continue;
      seen.add(String(r.id));
      out.push(r);
      if (out.length >= limit) break;
    }
  };

  // 1. Primary artist match
  const firstArtist = String(artist || '').split(',')[0].trim().toLowerCase();
  if (firstArtist && firstArtist !== 'unknown' && firstArtist !== 'unknown artist') {
    const artistRows = db
      .prepare("SELECT * FROM catalog_songs WHERE stream_url != '' AND LOWER(artist) LIKE ? ORDER BY play_count DESC, last_synced_at DESC LIMIT ?")
      .all(`%${firstArtist}%`, limit)
      .map(normalizeSongRow);
    pushUnique(artistRows);
  }

  // 2. Mood match
  if (out.length < limit && mood && mood !== 'all') {
    const moodRows = db
      .prepare("SELECT * FROM catalog_songs WHERE stream_url != '' AND mood_tags LIKE ? ORDER BY RANDOM() LIMIT ?")
      .all(`%"${mood}"%`, limit)
      .map(normalizeSongRow);
    pushUnique(moodRows);
  }

  // 3. Popular & fresh fill
  if (out.length < limit) {
    const fillRows = db
      .prepare("SELECT * FROM catalog_songs WHERE stream_url != '' ORDER BY play_count DESC, RANDOM() LIMIT ?")
      .all(limit * 2)
      .map(normalizeSongRow);
    pushUnique(fillRows);
  }

  return out.slice(0, limit);
}

export async function getRadioFromSupabase({ songId = '', artist = '', limit = 25 } = {}) {
  if (!sbAdmin) return [];
  const seen = new Set([String(songId)]);
  const out = [];
  const firstArtist = String(artist || '').split(',')[0].trim();
  try {
    if (firstArtist) {
      const { data } = await sbAdmin
        .from('catalog_songs')
        .select('*')
        .ilike('artist', `%${firstArtist}%`)
        .limit(limit);
      for (const r of data || []) {
        if (seen.has(r.id) || !(r.r2_audio_url || r.stream_url)) continue;
        seen.add(r.id);
        out.push({
          id: r.id,
          title: r.title,
          artist: r.artist || 'Unknown Artist',
          album: r.album || '',
          coverUrl: r.cover_url || '',
          duration: Number(r.duration) || 0,
          url: r.r2_audio_url || r.stream_url || '',
          streamUrl: r.stream_url || '',
          r2AudioUrl: r.r2_audio_url || '',
          source: r.source || 'jiosaavn',
          type: 'song',
        });
      }
    }
    if (out.length < limit) {
      const { data } = await sbAdmin
        .from('catalog_songs')
        .select('*')
        .order('last_synced_at', { ascending: false })
        .limit(limit * 2);
      for (const r of data || []) {
        if (seen.has(r.id) || !(r.r2_audio_url || r.stream_url)) continue;
        seen.add(r.id);
        out.push({
          id: r.id,
          title: r.title,
          artist: r.artist || 'Unknown Artist',
          album: r.album || '',
          coverUrl: r.cover_url || '',
          duration: Number(r.duration) || 0,
          url: r.r2_audio_url || r.stream_url || '',
          streamUrl: r.stream_url || '',
          r2AudioUrl: r.r2_audio_url || '',
          source: r.source || 'jiosaavn',
          type: 'song',
        });
        if (out.length >= limit) break;
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function markSongPlayed(songId, r2Url = '') {
  const ts = nowMs();
  if (r2Url) {
    db.prepare(
      'UPDATE catalog_songs SET play_count = play_count + 1, last_played_at = ?, r2_audio_url = ? WHERE id = ?'
    ).run(ts, r2Url, String(songId));
  } else {
    db.prepare(
      'UPDATE catalog_songs SET play_count = play_count + 1, last_played_at = ? WHERE id = ?'
    ).run(ts, String(songId));
  }
  if (sbAdmin) {
    const patch = { last_played_at: new Date(ts).toISOString() };
    if (r2Url) patch.r2_audio_url = r2Url;
    sbAdmin.from('catalog_songs').update(patch).eq('id', String(songId)).then(() => {}).catch(() => {});
  }
}

export async function getCachedLyricsAsync(songId) {
  const local = getCachedLyrics(songId);
  if (local?.lines?.length > 0) return local;
  if (!sbAdmin || !songId) return null;
  try {
    const { data } = await sbAdmin
      .from('catalog_songs')
      .select('lyrics, lyrics_synced')
      .eq('id', String(songId))
      .maybeSingle();
    if (!data?.lyrics) return null;
    const lines = String(data.lyrics)
      .split('\n')
      .map((text, i) => ({ time: i * 4, text: text.trim() }))
      .filter(l => l.text);
    return lines.length ? { synced: !!data.lyrics_synced, lines } : null;
  } catch {
    return null;
  }
}

export function getCachedLyrics(songId) {
  const row = db
    .prepare('SELECT lyrics_json FROM catalog_songs WHERE id = ?')
    .get(String(songId));
  return row?.lyrics_json ? safeJsonParse(row.lyrics_json, null) : null;
}

export function saveCachedLyrics(songId, lyricsObj) {
  if (!songId || !lyricsObj) return;
  db.prepare('UPDATE catalog_songs SET lyrics_json = ? WHERE id = ?').run(
    JSON.stringify(lyricsObj),
    String(songId)
  );
  if (sbAdmin) {
    sbAdmin
      .from('catalog_songs')
      .update({
        lyrics: lyricsObj.lines?.map(l => l.text).join('\n') || '',
        lyrics_synced: !!lyricsObj.synced,
      })
      .eq('id', String(songId))
      .then(({ error }) => {
        if (error) console.warn('[SyncyDB/lyrics]', error.message);
      })
      .catch(() => {});
  }
}

// ── Collections (playlists / albums / charts) ────────────────────────────────
const stmtUpsertCollection = db.prepare(`
  INSERT INTO catalog_collections (
    id, type, title, subtitle, artist, cover_url, year, song_count,
    mood_tag, featured, songs_json, last_synced_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    type = excluded.type,
    title = CASE WHEN excluded.title != '' THEN excluded.title ELSE catalog_collections.title END,
    subtitle = CASE WHEN excluded.subtitle != '' THEN excluded.subtitle ELSE catalog_collections.subtitle END,
    artist = CASE WHEN excluded.artist != '' THEN excluded.artist ELSE catalog_collections.artist END,
    cover_url = CASE WHEN excluded.cover_url != '' THEN excluded.cover_url ELSE catalog_collections.cover_url END,
    year = CASE WHEN excluded.year != '' THEN excluded.year ELSE catalog_collections.year END,
    song_count = CASE WHEN excluded.song_count > 0 THEN excluded.song_count ELSE catalog_collections.song_count END,
    mood_tag = CASE WHEN excluded.mood_tag != 'all' THEN excluded.mood_tag ELSE catalog_collections.mood_tag END,
    featured = MAX(catalog_collections.featured, excluded.featured),
    songs_json = CASE WHEN excluded.songs_json != '[]' THEN excluded.songs_json ELSE catalog_collections.songs_json END,
    last_synced_at = excluded.last_synced_at
`);

function cleanHtmlEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&#x27;|&apos;/g, "'")
    .replace(/&ndash;/g, '–')
    .replace(/&mdash;/g, '—')
    .replace(/<[^>]*>/g, '')
    .trim();
}

export function upsertCollection(coll, { moodTag = 'all', featured = false, awaitSupabase = false } = {}) {
  if (!coll?.id || !coll?.title) return;
  const ts = nowMs();
  const songs = Array.isArray(coll.songs) ? coll.songs : [];
  if (songs.length > 0) upsertSongs(songs, moodTag !== 'all' ? moodTag : '');

  const existing = db.prepare('SELECT songs_json, song_count FROM catalog_collections WHERE id = ?').get(String(coll.id));
  const existingSongs = existing ? safeJsonParse(existing.songs_json, []) : [];
  const finalSongs = songs.length > 0 ? songs : existingSongs;
  const cleanTitle = cleanHtmlEntities(coll.title);
  const cleanSubtitle = cleanHtmlEntities(coll.subtitle || '');
  const cleanArtist = cleanHtmlEntities(coll.artist || '');
  const finalCount = finalSongs.length > 0 ? finalSongs.length : Number(coll.songCount || existing?.song_count || 0);

  const rawType = coll.type === 'charts' ? 'charts' : (coll.collectionType || coll.type || 'playlists');
  const dbType = rawType === 'album' ? 'albums' : rawType === 'playlist' ? 'playlists' : rawType;

  stmtUpsertCollection.run(
    String(coll.id),
    String(dbType),
    String(cleanTitle),
    String(cleanSubtitle),
    String(cleanArtist),
    String(coll.coverUrl || ''),
    String(coll.year || ''),
    finalCount,
    String(moodTag || 'all'),
    featured ? 1 : 0,
    JSON.stringify(finalSongs),
    ts
  );

  if (sbAdmin) {
    const writeFn = async () => {
      const { error } = await sbAdmin.from('catalog_collections').upsert(
        {
          id: String(coll.id),
          type: String(dbType),
          title: String(cleanTitle),
          subtitle: String(cleanSubtitle),
          artist: String(cleanArtist),
          cover_url: String(coll.coverUrl || ''),
          year: String(coll.year || ''),
          song_count: finalCount,
          mood_tag: String(moodTag || 'all'),
          featured: !!featured,
          songs_json: finalSongs,
          last_synced_at: new Date(ts).toISOString(),
        },
        { onConflict: 'id' }
      );
      if (error) console.warn('[SyncyDB/collection]', error.message);
    };
    if (awaitSupabase) return writeFn();
    enqueueSupabaseCatalogWrite(writeFn);
  }
}

export async function fetchCollectionFromSupabase(id) {
  if (!sbAdmin) return null;
  try {
    const { data } = await sbAdmin
      .from('catalog_collections')
      .select('*')
      .eq('id', String(id))
      .maybeSingle();
    if (!data) return null;
    const coll = {
      id: data.id,
      type: data.type === 'albums' ? 'album' : 'playlist',
      collectionType: data.type === 'albums' ? 'albums' : 'playlists',
      title: data.title,
      subtitle: data.subtitle || '',
      artist: data.artist || '',
      coverUrl: data.cover_url || '',
      year: data.year || '',
      songCount: data.song_count || (data.songs_json || []).length,
      songs: data.songs_json || [],
      moodTag: data.mood_tag || 'all',
    };
    upsertCollection({ ...coll, type: data.type }, { moodTag: coll.moodTag, featured: !!data.featured });
    return coll;
  } catch {
    return null;
  }
}

export function normalizeCollectionRow(row, includeSongs = false) {
  if (!row) return null;
  const songs = safeJsonParse(row.songs_json, []);
  const base = {
    id: row.id,
    type: row.type === 'albums' ? 'album' : row.type === 'charts' ? 'playlist' : row.type === 'playlists' ? 'playlist' : row.type,
    collectionType: row.type === 'albums' ? 'albums' : 'playlists',
    title: row.title,
    subtitle: row.subtitle || '',
    artist: row.artist || '',
    coverUrl: row.cover_url || '',
    year: row.year || '',
    songCount: row.song_count || songs.length,
    moodTag: row.mood_tag || 'all',
    featured: !!row.featured,
  };
  return includeSongs ? { ...base, songs } : base;
}

export function getCollectionById(id) {
  const row = db.prepare('SELECT * FROM catalog_collections WHERE id = ?').get(String(id));
  return normalizeCollectionRow(row, true);
}

export function listCollections({ type, mood = 'all', limit = 20, minSongs = 1, includeSongs = false } = {}) {
  const clauses = [];
  const params = [];
  if (type) {
    clauses.push('type = ?');
    params.push(type);
  }
  if (mood && mood !== 'all') {
    clauses.push('mood_tag = ?');
    params.push(mood);
  }
  if (minSongs > 0) {
    clauses.push("songs_json != '[]'");
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(`SELECT * FROM catalog_collections ${where} ORDER BY featured DESC, last_synced_at DESC LIMIT ?`)
    .all(...params, Math.max(limit * 3, 60));

  const out = [];
  for (const r of rows) {
    const songs = safeJsonParse(r.songs_json, []);
    if (songs.length < minSongs) continue;
    out.push(normalizeCollectionRow(r, includeSongs));
    if (out.length >= limit) break;
  }
  return out;
}

export async function deleteCollectionById(id) {
  db.prepare('DELETE FROM catalog_collections WHERE id = ?').run(String(id));
  if (sbAdmin) {
    try {
      await sbAdmin.from('catalog_collections').delete().eq('id', String(id));
    } catch {}
  }
}

export function searchCachedCollections(query, limit = 15) {
  const pat = `%${String(query || '').trim().toLowerCase()}%`;
  if (pat === '%%') return [];
  return db
    .prepare(
      'SELECT * FROM catalog_collections WHERE LOWER(title) LIKE ? OR LOWER(artist) LIKE ? OR LOWER(subtitle) LIKE ? ORDER BY last_synced_at DESC LIMIT ?'
    )
    .all(pat, pat, pat, limit)
    .map(r => normalizeCollectionRow(r, false));
}

// ── Artists ──────────────────────────────────────────────────────────────────
const stmtUpsertArtist = db.prepare(`
  INSERT INTO catalog_artists (
    id, name, cover_url, follower_count, is_verified, dominant_type,
    bio_json, songs_json, albums_json, last_synced_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    name = CASE WHEN excluded.name != '' THEN excluded.name ELSE catalog_artists.name END,
    cover_url = CASE WHEN excluded.cover_url != '' THEN excluded.cover_url ELSE catalog_artists.cover_url END,
    follower_count = excluded.follower_count,
    is_verified = excluded.is_verified,
    dominant_type = excluded.dominant_type,
    bio_json = CASE WHEN excluded.bio_json != '[]' THEN excluded.bio_json ELSE catalog_artists.bio_json END,
    songs_json = CASE WHEN excluded.songs_json != '[]' THEN excluded.songs_json ELSE catalog_artists.songs_json END,
    albums_json = CASE WHEN excluded.albums_json != '[]' THEN excluded.albums_json ELSE catalog_artists.albums_json END,
    last_synced_at = excluded.last_synced_at
`);

export function upsertArtist(artist) {
  if (!artist?.id || !artist?.name) return;
  const ts = nowMs();
  if (Array.isArray(artist.songs) && artist.songs.length) {
    upsertSongs(artist.songs);
  }
  stmtUpsertArtist.run(
    String(artist.id),
    String(artist.name),
    String(artist.coverUrl || ''),
    String(artist.followerCount || '0'),
    artist.isVerified ? 1 : 0,
    String(artist.dominantType || ''),
    JSON.stringify(artist.bio || []),
    JSON.stringify(artist.songs || []),
    JSON.stringify(artist.albums || []),
    ts
  );
  if (sbAdmin) {
    enqueueSupabaseCatalogWrite(async () => {
      const { error } = await sbAdmin.from('catalog_artists').upsert(
        {
          id: String(artist.id),
          name: String(artist.name),
          cover_url: String(artist.coverUrl || ''),
          follower_count: String(artist.followerCount || '0'),
          is_verified: !!artist.isVerified,
          dominant_type: String(artist.dominantType || ''),
          bio_json: artist.bio || [],
          songs_json: artist.songs || [],
          albums_json: artist.albums || [],
          last_synced_at: new Date(ts).toISOString(),
        },
        { onConflict: 'id' }
      );
      if (error) console.warn('[SyncyDB/artist]', error.message);
    });
  }
}

export async function fetchArtistFromSupabase(id) {
  if (!sbAdmin) return null;
  try {
    const { data } = await sbAdmin
      .from('catalog_artists')
      .select('*')
      .eq('id', String(id))
      .maybeSingle();
    if (!data) return null;
    const artist = {
      id: data.id,
      name: data.name,
      coverUrl: data.cover_url || '',
      followerCount: data.follower_count || '0',
      isVerified: !!data.is_verified,
      dominantType: data.dominant_type || '',
      bio: data.bio_json || [],
      songs: data.songs_json || [],
      albums: data.albums_json || [],
      type: 'artist',
    };
    upsertArtist(artist);
    return artist;
  } catch {
    return null;
  }
}

let _hydratePromise = null;

export function ensureHydrated() {
  if (!_hydratePromise) {
    _hydratePromise = hydrateFromSupabase();
  }
  return _hydratePromise;
}

export async function hydrateFromSupabase() {
  if (!sbAdmin) return { hydrated: false };
  let songsCount = 0;
  let collsCount = 0;
  let artistsCount = 0;
  try {
    const [sRes, cRes, aRes] = await Promise.all([
      sbAdmin.from('catalog_songs').select('*').order('last_synced_at', { ascending: false }).limit(1500),
      sbAdmin.from('catalog_collections').select('*').order('last_synced_at', { ascending: false }).limit(500),
      sbAdmin.from('catalog_artists').select('*').order('last_synced_at', { ascending: false }).limit(120),
    ]);

    if (Array.isArray(sRes.data) && sRes.data.length > 0) {
      db.exec('BEGIN');
      try {
        for (const r of sRes.data) {
          stmtUpsertSong.run(
            String(r.id), String(r.title || ''), String(r.artist || ''), String(r.album || ''),
            String(r.cover_url || ''), Number(r.duration) || 0, String(r.r2_audio_url || r.stream_url || ''),
            String(r.source || 'jiosaavn'), '[]', new Date(r.last_synced_at || Date.now()).getTime()
          );
          songsCount++;
        }
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
      }
    }

    if (Array.isArray(cRes.data) && cRes.data.length > 0) {
      db.exec('BEGIN');
      try {
        for (const c of cRes.data) {
          stmtUpsertCollection.run(
            String(c.id), String(c.type || 'playlists'), String(c.title || ''),
            String(c.subtitle || ''), String(c.artist || ''), String(c.cover_url || ''),
            String(c.year || ''), Number(c.song_count) || 0, String(c.mood_tag || 'all'),
            c.featured ? 1 : 0, JSON.stringify(c.songs_json || []),
            new Date(c.last_synced_at || Date.now()).getTime()
          );
          collsCount++;
        }
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
      }
    }

    if (Array.isArray(aRes.data) && aRes.data.length > 0) {
      db.exec('BEGIN');
      try {
        for (const a of aRes.data) {
          stmtUpsertArtist.run(
            String(a.id), String(a.name || ''), String(a.cover_url || ''),
            String(a.follower_count || '0'), a.is_verified ? 1 : 0, String(a.dominant_type || ''),
            JSON.stringify(a.bio_json || []), JSON.stringify(a.songs_json || []),
            JSON.stringify(a.albums_json || []), new Date(a.last_synced_at || Date.now()).getTime()
          );
          artistsCount++;
        }
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
      }
    }
    return { hydrated: true, songsCount, collsCount, artistsCount };
  } catch (err) {
    console.warn('[SyncyDB/hydrate]', err.message);
    return { hydrated: false, error: err.message };
  }
}

export function normalizeArtistRow(row, full = true) {
  if (!row) return null;
  const base = {
    id: row.id,
    name: row.name,
    coverUrl: row.cover_url || '',
    followerCount: row.follower_count || '0',
    isVerified: !!row.is_verified,
    dominantType: row.dominant_type || '',
    type: 'artist',
  };
  if (!full) return base;
  return {
    ...base,
    bio: safeJsonParse(row.bio_json, []),
    songs: safeJsonParse(row.songs_json, []),
    albums: safeJsonParse(row.albums_json, []),
  };
}

export function getArtistById(id) {
  const row = db.prepare('SELECT * FROM catalog_artists WHERE id = ?').get(String(id));
  return normalizeArtistRow(row, true);
}

export function listArtists(limit = 16) {
  return db
    .prepare('SELECT * FROM catalog_artists ORDER BY last_synced_at DESC LIMIT ?')
    .all(limit)
    .map(r => normalizeArtistRow(r, false));
}

export function searchCachedArtists(query, limit = 12) {
  const pat = `%${String(query || '').trim().toLowerCase()}%`;
  if (pat === '%%') return [];
  return db
    .prepare('SELECT * FROM catalog_artists WHERE LOWER(name) LIKE ? ORDER BY last_synced_at DESC LIMIT ?')
    .all(pat, limit)
    .map(r => normalizeArtistRow(r, false));
}

// ── Audio LRU Ledger & Stats ─────────────────────────────────────────────────
export function getAudioCacheEntry(songId) {
  return db.prepare('SELECT * FROM audio_cache_ledger WHERE song_id = ?').get(String(songId));
}

export function touchAudioCacheEntry(songId) {
  db.prepare('UPDATE audio_cache_ledger SET last_accessed_at = ? WHERE song_id = ?').run(
    nowMs(),
    String(songId)
  );
}

export function recordAudioCacheEntry({ songId, storageKind, objectKey, sizeBytes, contentType, pinned = 0 }) {
  const ts = nowMs();
  db.prepare(`
    INSERT INTO audio_cache_ledger (song_id, storage_kind, object_key, size_bytes, content_type, pinned, last_accessed_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(song_id) DO UPDATE SET
      storage_kind = excluded.storage_kind,
      object_key = excluded.object_key,
      size_bytes = excluded.size_bytes,
      content_type = excluded.content_type,
      pinned = MAX(audio_cache_ledger.pinned, excluded.pinned),
      last_accessed_at = excluded.last_accessed_at
  `).run(String(songId), storageKind, objectKey, sizeBytes, contentType, pinned, ts, ts);
}

export function getTotalAudioCacheBytes() {
  const row = db.prepare('SELECT COALESCE(SUM(size_bytes), 0) AS total FROM audio_cache_ledger').get();
  return row?.total || 0;
}

export function listLruEvictionCandidates(limit = 20) {
  return db
    .prepare('SELECT * FROM audio_cache_ledger WHERE pinned = 0 ORDER BY last_accessed_at ASC LIMIT ?')
    .all(limit);
}

export function deleteAudioCacheEntry(songId) {
  db.prepare('DELETE FROM audio_cache_ledger WHERE song_id = ?').run(String(songId));
}

// ── Sync Run Logs & Health Stats ─────────────────────────────────────────────
export function recordSyncRun({ status, syncedSongs = 0, syncedCollections = 0, syncedArtists = 0, upstreamUsed = '', error = null }) {
  const ts = nowMs();
  db.prepare(
    'INSERT INTO sync_runs (status, synced_songs, synced_collections, synced_artists, upstream_used, error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(status, syncedSongs, syncedCollections, syncedArtists, upstreamUsed, error, ts);

  if (sbAdmin) {
    sbAdmin
      .from('sync_runs')
      .insert({
        status,
        synced_songs: syncedSongs,
        synced_collections: syncedCollections,
        synced_artists: syncedArtists,
        upstream_used: upstreamUsed,
        error,
      })
      .then(({ error }) => {
        if (error) console.warn('[SyncyDB/sync_runs]', error.message);
      })
      .catch(() => {});
  }
}

export async function getCatalogStatsAsync() {
  const local = getCatalogStats();
  if (!sbAdmin) return local;
  try {
    const [s, c, a, r] = await Promise.all([
      sbAdmin.from('catalog_songs').select('*', { count: 'exact', head: true }),
      sbAdmin.from('catalog_collections').select('*', { count: 'exact', head: true }),
      sbAdmin.from('catalog_artists').select('*', { count: 'exact', head: true }),
      sbAdmin.from('sync_runs').select('*').order('id', { ascending: false }).limit(1).maybeSingle(),
    ]);
    return {
      ...local,
      songs: Math.max(local.songs, s.count || 0),
      collections: Math.max(local.collections, c.count || 0),
      artists: Math.max(local.artists, a.count || 0),
      lastSync: r.data
        ? {
            ...r.data,
            created_at: new Date(r.data.created_at).getTime(),
          }
        : local.lastSync,
    };
  } catch {
    return local;
  }
}

export async function searchSupabaseCollections(query, limit = 12) {
  if (!sbAdmin || !query?.trim()) return [];
  const pat = `%${query.trim()}%`;
  try {
    const { data } = await sbAdmin
      .from('catalog_collections')
      .select('id, type, title, subtitle, artist, cover_url, year, song_count, mood_tag')
      .or(`title.ilike.${pat},artist.ilike.${pat},subtitle.ilike.${pat}`)
      .limit(limit);
    return (data || []).map(row => ({
      id: row.id,
      type: row.type === 'albums' ? 'album' : 'playlist',
      collectionType: row.type === 'albums' ? 'albums' : 'playlists',
      title: row.title,
      subtitle: row.subtitle || '',
      artist: row.artist || '',
      coverUrl: row.cover_url || '',
      year: row.year || '',
      songCount: row.song_count || 0,
      moodTag: row.mood_tag || 'all',
    }));
  } catch {
    return [];
  }
}

export async function searchSupabaseArtists(query, limit = 10) {
  if (!sbAdmin || !query?.trim()) return [];
  const pat = `%${query.trim()}%`;
  try {
    const { data } = await sbAdmin
      .from('catalog_artists')
      .select('id, name, cover_url, follower_count, is_verified, dominant_type')
      .ilike('name', pat)
      .limit(limit);
    return (data || []).map(row => ({
      id: row.id,
      name: row.name,
      coverUrl: row.cover_url || '',
      followerCount: row.follower_count || '0',
      isVerified: !!row.is_verified,
      dominantType: row.dominant_type || '',
      type: 'artist',
    }));
  } catch {
    return [];
  }
}

export function getCatalogStats() {
  const songs = db.prepare('SELECT COUNT(*) AS c FROM catalog_songs').get()?.c || 0;
  const collections = db.prepare('SELECT COUNT(*) AS c FROM catalog_collections').get()?.c || 0;
  const artists = db.prepare('SELECT COUNT(*) AS c FROM catalog_artists').get()?.c || 0;
  const cachedAudioCount = db.prepare('SELECT COUNT(*) AS c FROM audio_cache_ledger').get()?.c || 0;
  const cachedAudioBytes = getTotalAudioCacheBytes();
  const lastSync = db.prepare('SELECT * FROM sync_runs ORDER BY id DESC LIMIT 1').get() || null;
  return {
    songs,
    collections,
    artists,
    cachedAudioCount,
    cachedAudioBytes,
    supabaseConnected: !!sbAdmin,
    lastSync,
  };
}

// ── Face Auth & Cross-Device Profile / Library Helpers ────────────────────────
export function getServerSecret(keyName) {
  if (process.env.SYNCY_AUTH_SECRET) return process.env.SYNCY_AUTH_SECRET;
  const row = db.prepare('SELECT value FROM server_secrets WHERE key = ?').get(keyName);
  if (row?.value) return row.value;
  const generated = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO server_secrets (key, value) VALUES (?, ?)').run(keyName, generated);
  return generated;
}

export async function upsertFaceProfile({ userId, username, email, descriptor, pinHash }) {
  const ts = nowMs();
  db.prepare(`
    INSERT INTO user_profiles (user_id, username, email, pin_hash, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      username = excluded.username,
      email = CASE WHEN excluded.email != '' THEN excluded.email ELSE user_profiles.email END,
      pin_hash = COALESCE(excluded.pin_hash, user_profiles.pin_hash)
  `).run(userId, username, email || '', pinHash || null, ts);

  const faceId = crypto.randomUUID();
  db.prepare(
    'INSERT INTO face_profiles (id, user_id, username, descriptor_json, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(faceId, userId, username, JSON.stringify(descriptor), ts);

  if (sbAdmin) {
    try {
      await sbAdmin.from('user_profiles').upsert(
        {
          user_id: userId,
          username,
          recovery_pin_hash: pinHash || null,
        },
        { onConflict: 'user_id' }
      );
      await sbAdmin.from('face_profiles').insert({
        id: faceId,
        user_id: userId,
        username,
        descriptor,
      });
    } catch {}
  }
}

export async function listAllFaceProfiles() {
  if (sbAdmin) {
    try {
      const { data, error } = await sbAdmin
        .from('face_profiles')
        .select('user_id, username, descriptor')
        .abortSignal(AbortSignal.timeout(5000));
      if (!error && Array.isArray(data) && data.length > 0) {
        return data.map(r => ({
          userId: r.user_id,
          username: r.username,
          descriptor: r.descriptor,
        }));
      }
    } catch {}
  }
  return db
    .prepare('SELECT fp.user_id, fp.username, fp.descriptor_json, up.email FROM face_profiles fp LEFT JOIN user_profiles up ON fp.user_id = up.user_id')
    .all()
    .map(r => ({
      userId: r.user_id,
      username: r.username,
      email: r.email || '',
      descriptor: safeJsonParse(r.descriptor_json, []),
    }));
}

export async function getUserProfileByUsername(username) {
  const clean = String(username || '').trim();
  if (sbAdmin) {
    try {
      const { data, error } = await sbAdmin
        .from('user_profiles')
        .select('user_id, username, recovery_pin_hash')
        .ilike('username', clean)
        .maybeSingle();
      if (!error && data) {
        const { data: authUser } = await sbAdmin.auth.admin.getUserById(data.user_id);
        return {
          userId: data.user_id,
          username: data.username,
          email: authUser?.user?.email || '',
          pinHash: data.recovery_pin_hash,
        };
      }
    } catch {}
  }
  const row = db
    .prepare('SELECT * FROM user_profiles WHERE LOWER(username) = LOWER(?)')
    .get(clean);
  if (!row) return null;
  return {
    userId: row.user_id,
    username: row.username,
    email: row.email || '',
    pinHash: row.pin_hash || null,
  };
}

export async function getUserProfileById(userId) {
  if (sbAdmin) {
    try {
      const { data: authUser } = await sbAdmin.auth.admin.getUserById(userId);
      if (authUser?.user) {
        return {
          userId,
          username: authUser.user.user_metadata?.username || 'Listener',
          email: authUser.user.email || '',
        };
      }
    } catch {}
  }
  const row = db.prepare('SELECT * FROM user_profiles WHERE user_id = ?').get(userId);
  if (!row) return null;
  return { userId: row.user_id, username: row.username, email: row.email || '', pinHash: row.pin_hash || null };
}

function cleanUserSongPayload(song) {
  if (!song?.id) return null;
  return {
    id: String(song.id),
    title: String(song.title || 'Unknown'),
    artist: String(song.artist || 'Unknown Artist'),
    album: String(song.album || ''),
    albumId: song.albumId ? String(song.albumId) : '',
    coverUrl: String(song.coverUrl || song.art || ''),
    duration: Number(song.duration) || 0,
    url: String(song.url || ''),
    source: String(song.source || 'jiosaavn'),
  };
}

export async function getServerLibrary(userId) {
  const uid = String(userId || '').trim();
  if (!uid) return { liked: [], playlists: [], synced: false };

  // Primary source of truth: Supabase cloud account tables (works identically across ALL devices)
  if (sbAdmin) {
    try {
      const [likedRes, plRes] = await Promise.all([
        sbAdmin
          .from('liked_songs')
          .select('song_data, created_at')
          .eq('user_id', uid)
          .order('created_at', { ascending: false }),
        sbAdmin
          .from('playlists')
          .select('id, name, created_at')
          .eq('user_id', uid)
          .order('created_at', { ascending: false }),
      ]);

      if (!likedRes.error && !plRes.error) {
        const liked = (likedRes.data || []).map(r => r.song_data).filter(Boolean);
        const pls = plRes.data || [];
        let tracks = [];
        if (pls.length > 0) {
          const plIds = pls.map(p => p.id);
          const trRes = await sbAdmin
            .from('playlist_tracks')
            .select('playlist_id, song_data, position, created_at')
            .in('playlist_id', plIds)
            .order('position', { ascending: true })
            .order('created_at', { ascending: true });
          if (!trRes.error && Array.isArray(trRes.data)) tracks = trRes.data;
        }
        const byPl = new Map();
        for (const tr of tracks) {
          if (!byPl.has(tr.playlist_id)) byPl.set(tr.playlist_id, []);
          if (tr.song_data) byPl.get(tr.playlist_id).push(tr.song_data);
        }
        const playlists = pls.map(p => ({
          id: p.id,
          name: p.name,
          createdAt: new Date(p.created_at).getTime(),
          songs: byPl.get(p.id) || [],
        }));

        // Mirror locally in SQLite cache
        db.prepare(`
          INSERT INTO user_library (user_id, liked_json, playlists_json, updated_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET
            liked_json = excluded.liked_json,
            playlists_json = excluded.playlists_json,
            updated_at = excluded.updated_at
        `).run(uid, JSON.stringify(liked), JSON.stringify(playlists), nowMs());

        return { liked, playlists, synced: true };
      }
    } catch (err) {
      console.warn('[SyncyDB/getServerLibrary]', err.message);
    }
  }

  const row = db.prepare('SELECT * FROM user_library WHERE user_id = ?').get(uid);
  if (!row) return { liked: [], playlists: [], synced: false };
  return {
    liked: safeJsonParse(row.liked_json, []),
    playlists: safeJsonParse(row.playlists_json, []),
    synced: false,
  };
}

export async function saveServerLibrary(userId, { liked = [], playlists = [] }) {
  const uid = String(userId || '').trim();
  if (!uid) return { ok: false };

  const cleanLiked = (Array.isArray(liked) ? liked : []).map(cleanUserSongPayload).filter(Boolean);
  const cleanPls = (Array.isArray(playlists) ? playlists : []).filter(p => p?.id && p?.name);

  db.prepare(`
    INSERT INTO user_library (user_id, liked_json, playlists_json, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      liked_json = excluded.liked_json,
      playlists_json = excluded.playlists_json,
      updated_at = excluded.updated_at
  `).run(uid, JSON.stringify(cleanLiked), JSON.stringify(cleanPls), nowMs());

  if (!sbAdmin) return { ok: true, cloud: false };

  try {
    // Sync liked_songs to Supabase (upsert incoming, remove dropped)
    const { data: existingLikes } = await sbAdmin
      .from('liked_songs')
      .select('song_id')
      .eq('user_id', uid);
    const desiredLikeIds = new Set(cleanLiked.map(s => s.id));
    for (const r of existingLikes || []) {
      if (!desiredLikeIds.has(String(r.song_id))) {
        await sbAdmin.from('liked_songs').delete().eq('user_id', uid).eq('song_id', String(r.song_id));
      }
    }
    if (cleanLiked.length > 0) {
      await sbAdmin.from('liked_songs').upsert(
        cleanLiked.map(s => ({ user_id: uid, song_id: s.id, song_data: s })),
        { onConflict: 'user_id,song_id' }
      );
    }

    // Sync playlists + tracks to Supabase
    const { data: existingPls } = await sbAdmin.from('playlists').select('id').eq('user_id', uid);
    const desiredPlIds = new Set(cleanPls.map(p => String(p.id)));
    for (const r of existingPls || []) {
      if (!desiredPlIds.has(String(r.id))) {
        await sbAdmin.from('playlists').delete().eq('id', r.id).eq('user_id', uid);
      }
    }
    for (const pl of cleanPls) {
      const pid = String(pl.id);
      await sbAdmin.from('playlists').upsert(
        { id: pid, user_id: uid, name: String(pl.name).trim(), updated_at: new Date().toISOString() },
        { onConflict: 'id' }
      );
      const plSongs = (Array.isArray(pl.songs) ? pl.songs : []).map(cleanUserSongPayload).filter(Boolean);
      const { data: existingTr } = await sbAdmin
        .from('playlist_tracks')
        .select('song_id')
        .eq('playlist_id', pid);
      const desiredTrIds = new Set(plSongs.map(s => s.id));
      for (const tr of existingTr || []) {
        if (!desiredTrIds.has(String(tr.song_id))) {
          await sbAdmin.from('playlist_tracks').delete().eq('playlist_id', pid).eq('song_id', String(tr.song_id));
        }
      }
      if (plSongs.length > 0) {
        await sbAdmin.from('playlist_tracks').upsert(
          plSongs.map((s, idx) => ({
            playlist_id: pid,
            song_id: s.id,
            song_data: s,
            position: idx,
          })),
          { onConflict: 'playlist_id,song_id' }
        );
      }
    }
    return { ok: true, cloud: true };
  } catch (err) {
    console.warn('[SyncyDB/saveServerLibrary]', err.message);
    return { ok: false, cloud: false, error: err.message };
  }
}

export async function cloudToggleLike(userId, song, likedFlag) {
  const uid = String(userId || '').trim();
  if (!uid || !sbAdmin) return false;
  try {
    if (likedFlag) {
      const clean = cleanUserSongPayload(song);
      if (!clean) return false;
      const { error } = await sbAdmin
        .from('liked_songs')
        .upsert({ user_id: uid, song_id: clean.id, song_data: clean }, { onConflict: 'user_id,song_id' });
      return !error;
    }
    const sid = String(typeof song === 'string' ? song : song?.id || '');
    if (!sid) return false;
    const { error } = await sbAdmin.from('liked_songs').delete().eq('user_id', uid).eq('song_id', sid);
    return !error;
  } catch {
    return false;
  }
}

export async function cloudUpsertPlaylistWithSongs(userId, pl) {
  const uid = String(userId || '').trim();
  if (!uid || !pl?.id || !pl?.name || !sbAdmin) return false;
  try {
    const pid = String(pl.id);
    const { error } = await sbAdmin.from('playlists').upsert(
      { id: pid, user_id: uid, name: String(pl.name).trim(), updated_at: new Date().toISOString() },
      { onConflict: 'id' }
    );
    if (error) return false;
    const songs = (Array.isArray(pl.songs) ? pl.songs : []).map(cleanUserSongPayload).filter(Boolean);
    if (songs.length > 0) {
      const { error: tErr } = await sbAdmin.from('playlist_tracks').upsert(
        songs.map((s, idx) => ({ playlist_id: pid, song_id: s.id, song_data: s, position: idx })),
        { onConflict: 'playlist_id,song_id' }
      );
      if (tErr) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function cloudRenamePlaylistAdmin(userId, pid, name) {
  if (!userId || !pid || !name || !sbAdmin) return false;
  try {
    const { error } = await sbAdmin
      .from('playlists')
      .update({ name: String(name).trim(), updated_at: new Date().toISOString() })
      .eq('id', String(pid))
      .eq('user_id', String(userId));
    return !error;
  } catch {
    return false;
  }
}

export async function cloudDeletePlaylistAdmin(userId, pid) {
  if (!userId || !pid || !sbAdmin) return false;
  try {
    const { error } = await sbAdmin
      .from('playlists')
      .delete()
      .eq('id', String(pid))
      .eq('user_id', String(userId));
    return !error;
  } catch {
    return false;
  }
}

export async function cloudAddPlaylistTrackAdmin(userId, pid, song, position = 0) {
  if (!userId || !pid || !sbAdmin) return false;
  try {
    const { data: owner } = await sbAdmin
      .from('playlists')
      .select('id')
      .eq('id', String(pid))
      .eq('user_id', String(userId))
      .maybeSingle();
    if (!owner) return false;
    const clean = cleanUserSongPayload(song);
    if (!clean) return false;
    const { error } = await sbAdmin.from('playlist_tracks').upsert(
      { playlist_id: String(pid), song_id: clean.id, song_data: clean, position: Number(position) || 0 },
      { onConflict: 'playlist_id,song_id' }
    );
    return !error;
  } catch {
    return false;
  }
}

export async function cloudRemovePlaylistTrackAdmin(userId, pid, songId) {
  if (!userId || !pid || !songId || !sbAdmin) return false;
  try {
    const { data: owner } = await sbAdmin
      .from('playlists')
      .select('id')
      .eq('id', String(pid))
      .eq('user_id', String(userId))
      .maybeSingle();
    if (!owner) return false;
    const { error } = await sbAdmin
      .from('playlist_tracks')
      .delete()
      .eq('playlist_id', String(pid))
      .eq('song_id', String(songId));
    return !error;
  } catch {
    return false;
  }
}

export async function addExtraFaceDescriptor(userId, username, descriptor) {
  const faceId = crypto.randomUUID();
  const ts = nowMs();
  db.prepare(
    'INSERT INTO face_profiles (id, user_id, username, descriptor_json, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(faceId, String(userId), String(username || 'Listener'), JSON.stringify(descriptor), ts);

  if (sbAdmin) {
    try {
      await sbAdmin.from('face_profiles').insert({
        id: faceId,
        user_id: String(userId),
        username: String(username || 'Listener'),
        descriptor,
      });
    } catch {}
  }
  return faceId;
}

export async function updateUserRecoveryPin(userId, pinHash) {
  db.prepare('UPDATE user_profiles SET pin_hash = ? WHERE user_id = ?').run(pinHash, String(userId));
  if (sbAdmin) {
    try {
      await sbAdmin
        .from('user_profiles')
        .update({ recovery_pin_hash: pinHash })
        .eq('user_id', String(userId));
    } catch {}
  }
}

export async function recordPlayEvent(userId, evt) {
  const ts = Number(evt.playedAt) || nowMs();
  const msPlayed = Math.max(0, Math.min(3600_000, Math.round(Number(evt.msPlayed) || 0)));
  const completed = evt.completed ? 1 : 0;
  const uid = String(userId);
  const songId = String(evt.songId || '');
  const songTitle = String(evt.title || '');
  const artist = String(evt.artist || '');
  const coverUrl = String(evt.coverUrl || '');
  const source = String(evt.source || 'jiosaavn');

  if (!songId) return null;

  db.prepare(`
    INSERT INTO play_events (user_id, song_id, song_title, artist, cover_url, ms_played, completed, source, played_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(uid, songId, songTitle, artist, coverUrl, msPlayed, completed, source, ts);

  if (sbAdmin) {
    try {
      await sbAdmin.from('play_events').insert({
        user_id: uid,
        song_id: songId,
        song_title: songTitle,
        artist,
        cover_url: coverUrl,
        ms_played: msPlayed,
        completed: !!completed,
        source,
        played_at: new Date(ts).toISOString(),
      });
    } catch {}
  }

  return { songId, msPlayed, completed: !!completed, playedAt: ts };
}

function periodCutoffMs(period) {
  const now = nowMs();
  if (period === 'week' || period === '7d') return now - 7 * 86400_000;
  if (period === 'month' || period === '30d') return now - 30 * 86400_000;
  return 0;
}

function computeAura(rows, uniqueArtists, peakHour) {
  if (!rows.length) {
    return {
      title: 'First Spark',
      tagline: 'Your Obsidian soundprint is just taking shape.',
      icon: 'sparkles',
    };
  }
  const lateNightCount = rows.filter(r => {
    const h = new Date(Number(r.played_at)).getHours();
    return h >= 22 || h <= 4;
  }).length;
  const replayRatio = rows.length / Math.max(1, new Set(rows.map(r => r.song_id)).size);

  if (lateNightCount / rows.length >= 0.45 || peakHour >= 22 || peakHour <= 3) {
    return {
      title: 'Midnight Obsidian',
      tagline: 'You come alive after dark with late-night loops and deep cuts.',
      icon: 'moon',
    };
  }
  if (replayRatio >= 2.2) {
    return {
      title: 'Loop Architect',
      tagline: 'When a chorus hits right, you lock it on repeat until it is yours.',
      icon: 'infinity',
    };
  }
  if (uniqueArtists >= 12) {
    return {
      title: 'Amber Explorer',
      tagline: 'Wide taste across voices, moods, and eras with relentless curiosity.',
      icon: 'flame',
    };
  }
  return {
    title: 'Crimson Loyalist',
    tagline: 'Fiercely devoted to your favorite voices and signature anthems.',
    icon: 'crown',
  };
}

export async function computeWrappedSummary(userId, period = 'all') {
  const uid = String(userId);
  const cutoff = periodCutoffMs(period);
  let rows = db
    .prepare('SELECT * FROM play_events WHERE user_id = ? AND played_at >= ? ORDER BY played_at DESC')
    .all(uid, cutoff);

  // Hydrate from Supabase if local SQLite has fewer events (e.g., cold serverless container)
  if (sbAdmin && rows.length === 0) {
    try {
      let query = sbAdmin
        .from('play_events')
        .select('*')
        .eq('user_id', uid)
        .order('played_at', { ascending: false })
        .limit(1000);
      if (cutoff > 0) {
        query = query.gte('played_at', new Date(cutoff).toISOString());
      }
      const { data, error } = await query;
      if (!error && Array.isArray(data) && data.length > 0) {
        rows = data.map(r => ({
          song_id: r.song_id,
          song_title: r.song_title || '',
          artist: r.artist || '',
          cover_url: r.cover_url || '',
          ms_played: Number(r.ms_played) || 0,
          completed: r.completed ? 1 : 0,
          source: r.source || 'jiosaavn',
          played_at: new Date(r.played_at).getTime(),
        }));
      }
    } catch {}
  }

  let totalMs = 0;
  let completedPlays = 0;
  const songMap = new Map();
  const artistMap = new Map();
  const hourBuckets = new Array(24).fill(0);
  const dayBuckets = new Array(7).fill(0);
  const dateDays = new Set();

  for (const r of rows) {
    const ms = Number(r.ms_played) || 0;
    totalMs += ms;
    if (r.completed) completedPlays += 1;

    const dt = new Date(Number(r.played_at));
    hourBuckets[dt.getHours()] += 1;
    dayBuckets[dt.getDay()] += 1;
    dateDays.add(dt.toISOString().slice(0, 10));

    const sid = String(r.song_id);
    const prevS = songMap.get(sid) || {
      songId: sid,
      title: r.song_title || 'Unknown Track',
      artist: r.artist || 'Unknown Artist',
      coverUrl: r.cover_url || '',
      plays: 0,
      ms: 0,
    };
    prevS.plays += 1;
    prevS.ms += ms;
    if (!prevS.coverUrl && r.cover_url) prevS.coverUrl = r.cover_url;
    songMap.set(sid, prevS);

    const primaryArtist = String(r.artist || 'Unknown Artist').split(',')[0].trim() || 'Unknown Artist';
    const prevA = artistMap.get(primaryArtist) || { artist: primaryArtist, plays: 0, ms: 0, coverUrl: '' };
    prevA.plays += 1;
    prevA.ms += ms;
    if (!prevA.coverUrl && r.cover_url) prevA.coverUrl = r.cover_url;
    artistMap.set(primaryArtist, prevA);
  }

  const topSongs = [...songMap.values()]
    .sort((a, b) => b.plays - a.plays || b.ms - a.ms)
    .slice(0, 5)
    .map(s => ({ ...s, minutes: Math.round(s.ms / 60000) }));

  const topArtists = [...artistMap.values()]
    .sort((a, b) => b.plays - a.plays || b.ms - a.ms)
    .slice(0, 5)
    .map(a => ({ ...a, minutes: Math.round(a.ms / 60000) }));

  const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  let peakHour = 0;
  for (let i = 1; i < 24; i++) {
    if (hourBuckets[i] > hourBuckets[peakHour]) peakHour = i;
  }
  let peakDayIdx = 0;
  for (let i = 1; i < 7; i++) {
    if (dayBuckets[i] > dayBuckets[peakDayIdx]) peakDayIdx = i;
  }

  // Consecutive listening day streak
  const sortedDates = [...dateDays].sort();
  let bestStreak = sortedDates.length ? 1 : 0;
  let curStreak = bestStreak;
  for (let i = 1; i < sortedDates.length; i++) {
    const prevT = Date.parse(sortedDates[i - 1]);
    const curT = Date.parse(sortedDates[i]);
    if (curT - prevT === 86400_000) {
      curStreak += 1;
      if (curStreak > bestStreak) bestStreak = curStreak;
    } else {
      curStreak = 1;
    }
  }

  return {
    period,
    totalMinutes: Math.max(rows.length ? 1 : 0, Math.round(totalMs / 60000)),
    totalPlays: rows.length,
    completedPlays,
    uniqueTracks: songMap.size,
    uniqueArtists: artistMap.size,
    topSongs,
    topArtists,
    peakHour,
    peakDay: DAY_NAMES[peakDayIdx],
    streakDays: bestStreak,
    aura: computeAura(rows, artistMap.size, peakHour),
  };
}

export async function getAdminActivityOverview() {
  const stats = await getCatalogStatsAsync();
  const localPlays = db.prepare('SELECT COUNT(*) AS c FROM play_events').get()?.c || 0;
  const localProfiles = db.prepare('SELECT COUNT(*) AS c FROM user_profiles').get()?.c || 0;
  const allPlaylists = listCollections({ type: 'playlists', limit: 200, minSongs: 1 });
  const richPlaylists = allPlaylists.filter(p => (p.songCount || 0) >= 20).length;

  let activity = [];
  let rooms = [];
  let supaPlays = localPlays;

  if (sbAdmin) {
    try {
      const [actRes, rmRes, peRes] = await Promise.all([
        sbAdmin.from('user_activity').select('*').order('created_at', { ascending: false }).limit(200),
        sbAdmin.from('rooms').select('id, name, host_id, status, created_at, passcode').order('created_at', { ascending: false }).limit(60),
        sbAdmin.from('play_events').select('*', { count: 'exact', head: true }),
      ]);
      activity = actRes.data || [];
      rooms = (rmRes.data || []).map(r => ({
        id: r.id,
        name: r.name,
        host_id: r.host_id,
        status: r.status,
        created_at: r.created_at,
        has_passcode: !!r.passcode,
      }));
      if (typeof peRes.count === 'number') supaPlays = Math.max(localPlays, peRes.count);
    } catch {}
  }

  return {
    catalog: { ...stats, totalPlaylists: allPlaylists.length, richPlaylists },
    catalogSongs: stats.songs,
    localProfiles,
    totalPlayEvents: supaPlays,
    activity,
    rooms,
    playlists: allPlaylists,
  };
}
