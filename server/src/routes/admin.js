import crypto from 'crypto';
import { resolveAuthUser, isAdminUser } from '../utils/authResolve.js';
import { config } from '../config.js';
import {
  sbAdmin,
  upsertSongs,
  upsertCollection,
  getCollectionById,
  fetchCollectionFromSupabase,
  deleteCollectionById,
  getAdminActivityOverview,
  listCollections,
  searchCachedSongs,
  searchSupabaseCatalog,
} from '../db/store.js';
import { curateGenrePlaylists50 } from '../services/playlistCurator.js';

export async function registerAdminRoutes(app) {
  async function requireAdmin(req, reply) {
    const authUser = await resolveAuthUser(req);
    if (!isAdminUser(authUser)) {
      reply.code(403).send({ error: 'Admin access required' });
      return null;
    }
    return authUser;
  }

  app.get('/api/admin/overview', async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    return await getAdminActivityOverview();
  });

  // Upload cover banner image or audio track to public Supabase Storage bucket `syncy-audio`
  app.post('/api/admin/upload', async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    if (!sbAdmin) return reply.code(503).send({ error: 'Supabase Storage not configured' });

    const { filename = 'upload.bin', contentType = 'application/octet-stream', base64 = '', folder = 'covers' } = req.body || {};
    if (!base64 || typeof base64 !== 'string') {
      return reply.code(400).send({ error: 'File payload missing' });
    }

    const cleanB64 = base64.includes('base64,') ? base64.split('base64,')[1] : base64;
    const buffer = Buffer.from(cleanB64, 'base64');
    if (buffer.length === 0) return reply.code(400).send({ error: 'Empty file' });
    if (buffer.length > 22 * 1024 * 1024) return reply.code(413).send({ error: 'File exceeds 22MB limit' });

    const safeFolder = folder === 'tracks' ? 'public-admin/tracks' : 'public-admin/covers';
    const ext = String(filename).split('.').pop()?.replace(/[^a-zA-Z0-9]/g, '') || 'bin';
    const key = `${safeFolder}/${Date.now()}_${crypto.randomBytes(4).toString('hex')}.${ext}`;

    const { error } = await sbAdmin.storage
      .from(config.supabaseStorageBucket)
      .upload(key, buffer, { contentType, upsert: true });

    if (error) return reply.code(500).send({ error: error.message });

    const { data: pub } = sbAdmin.storage.from(config.supabaseStorageBucket).getPublicUrl(key);
    return { ok: true, url: pub?.publicUrl || '' };
  });

  // Publish a public song (with banner/cover image, artist, album, stream URL) visible to ALL users
  app.post('/api/admin/songs', async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    const body = req.body || {};
    const title = String(body.title || '').trim();
    const artist = String(body.artist || '').trim() || 'Syncy Artist';
    const album = String(body.album || '').trim() || 'Syncy Exclusives';
    const coverUrl = String(body.coverUrl || '').trim();
    const streamUrl = String(body.streamUrl || '').trim();
    const moodTag = String(body.moodTag || 'all').trim().toLowerCase() || 'all';
    const duration = Math.max(0, parseInt(String(body.duration || 210), 10) || 210);
    const playlistId = String(body.playlistId || '').trim();

    if (!title || !streamUrl) {
      return reply.code(400).send({ error: 'Song title and audio URL/file are required' });
    }

    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 28).replace(/(^-|-$)/g, '') || 'track';
    const songId = `syncy-song-${slug}-${crypto.randomBytes(3).toString('hex')}`;
    const song = {
      id: songId,
      title,
      artist,
      album,
      coverUrl,
      duration,
      url: streamUrl,
      streamUrl,
      r2AudioUrl: streamUrl,
      source: 'syncy',
      moodTags: moodTag === 'all' ? [] : [moodTag],
      type: 'song',
    };

    upsertSongs([song], moodTag === 'all' ? '' : moodTag);

    if (sbAdmin) {
      await sbAdmin.from('catalog_songs').upsert(
        {
          id: song.id,
          title: song.title,
          artist: song.artist,
          album: song.album,
          cover_url: song.coverUrl,
          duration: song.duration,
          stream_url: song.streamUrl,
          r2_audio_url: song.r2AudioUrl,
          source: 'syncy',
          last_synced_at: new Date().toISOString(),
        },
        { onConflict: 'id' }
      );
    }

    if (playlistId) {
      const targetPl = getCollectionById(playlistId) || (await fetchCollectionFromSupabase(playlistId));
      if (targetPl) {
        const nextSongs = [song, ...(targetPl.songs || []).filter(s => String(s.id) !== song.id)];
        await upsertCollection(
          {
            ...targetPl,
            type: 'playlists',
            coverUrl: targetPl.coverUrl || coverUrl,
            songs: nextSongs,
          },
          { moodTag: targetPl.moodTag || 'all', featured: !!targetPl.featured, awaitSupabase: true }
        );
      }
    }

    return { ok: true, song };
  });

  app.get('/api/admin/songs/search', async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    const q = String(req.query?.q || '').trim();
    let songs = searchCachedSongs(q, 40);
    if (songs.length < 10) {
      const extra = await searchSupabaseCatalog(q || 'a', 40);
      const seen = new Set(songs.map(s => String(s.id)));
      for (const s of extra) {
        if (!seen.has(String(s.id))) {
          seen.add(String(s.id));
          songs.push(s);
        }
      }
    }
    return { songs: songs.slice(0, 40) };
  });

  app.get('/api/admin/playlists', async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    const playlists = listCollections({ type: 'playlists', limit: 200, minSongs: 0 });
    return { playlists };
  });

  // Create or Update a Public Playlist visible to ALL users on Home & Search
  app.post('/api/admin/playlists', async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    const body = req.body || {};
    const title = String(body.title || '').trim();
    const subtitle = String(body.subtitle || '').trim() || 'Curated for everyone on Syncy';
    const artist = String(body.artist || '').trim() || 'Syncy Editorial';
    const coverUrl = String(body.coverUrl || '').trim();
    const moodTag = String(body.moodTag || 'all').trim().toLowerCase() || 'all';
    const featured = body.featured !== false;
    const songs = Array.isArray(body.songs) ? body.songs.filter(s => s?.id && s?.title) : [];

    if (!title) return reply.code(400).send({ error: 'Playlist title is required' });
    if (songs.length === 0) return reply.code(400).send({ error: 'Add at least 1 song to publish a playlist' });

    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32).replace(/(^-|-$)/g, '') || 'playlist';
    const plId = body.id ? String(body.id) : `syncy-custom-pl-${slug}-${crypto.randomBytes(3).toString('hex')}`;
    const finalCover = coverUrl || songs.find(s => s.coverUrl)?.coverUrl || '';

    const coll = {
      id: plId,
      type: 'playlists',
      collectionType: 'playlists',
      title,
      subtitle,
      artist,
      coverUrl: finalCover,
      songs,
      songCount: songs.length,
    };

    await upsertCollection(coll, { moodTag, featured, awaitSupabase: true });
    return { ok: true, playlist: coll };
  });

  app.delete('/api/admin/playlists/:id', async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    await deleteCollectionById(req.params.id);
    return { ok: true };
  });

  app.post('/api/admin/curate-playlists', async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    const result = await curateGenrePlaylists50({ targetPerPlaylist: 25, fetchMissingFromSaavn: true });
    return result;
  });

  app.delete('/api/admin/rooms/:id', async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    if (sbAdmin) {
      await sbAdmin.from('rooms').delete().eq('id', String(req.params.id));
    }
    return { ok: true };
  });
}

