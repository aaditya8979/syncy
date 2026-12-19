import { createClient } from '@supabase/supabase-js';

const SURL = import.meta.env.VITE_SUPABASE_URL || 'https://placeholder.supabase.co';
const SKEY =
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  import.meta.env.VITE_SUPABASE_ANON_KEY ||
  'placeholder';
export const ADMIN_EMAIL =
  import.meta.env.VITE_ADMIN_EMAIL || import.meta.env.VITE_SUPER_ADMIN_EMAIL || '';

export const sb = createClient(SURL, SKEY);

export async function getSession() {
  const { data } = await sb.auth.getSession();
  return data.session?.user ?? null;
}

export async function signIn(email, password) {
  const { data, error } = await sb.auth.signInWithPassword({ email, password });
  if (error) throw error;
  logActivity(data.user.id, email, 'login', { username: data.user?.user_metadata?.username });
  return data.user;
}

export async function signUp(email, password, username) {
  const { data, error } = await sb.auth.signUp({ email, password, options: { data: { username } } });
  if (error) throw error;
  logActivity(data.user?.id, email, 'signup', { username });
  return data.user;
}

export async function signOut() {
  await sb.auth.signOut();
}

export async function logActivity(userId, email, action, extra = {}) {
  if (!userId) return;
  try {
    await sb.from('user_activity').insert({
      user_id: userId,
      email: email || null,
      username: extra.username || null,
      action,
    });
  } catch { /* silent */ }
}

// ── Admin queries ─────────────────────────────────────────────────────────────
export async function adminGetActivity(limit = 200) {
  try {
    const { data, error } = await sb
      .from('user_activity')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) throw error;
    return data || [];
  } catch {
    return [];
  }
}

export async function adminGetRooms() {
  try {
    const { data } = await sb
      .from('rooms')
      .select('id, name, host_id, status, created_at, passcode')
      .order('created_at', { ascending: false });
    return (data || []).map(r => ({ ...r, has_passcode: !!r.passcode, passcode: undefined }));
  } catch {
    return [];
  }
}

// ── Rooms ─────────────────────────────────────────────────────────────────────
export async function listRooms() {
  try {
    const { data } = await sb
      .from('rooms')
      .select('id, name, host_id, status, created_at, passcode')
      .order('created_at', { ascending: false })
      .limit(24);
    return (data || []).map(r => ({
      ...r,
      has_passcode: !!r.passcode,
      passcode: !!r.passcode, // boolean indicator only — never expose plaintext passcode
    }));
  } catch {
    return [];
  }
}

export async function getRoom(id) {
  try {
    const { data } = await sb
      .from('rooms')
      .select('id, name, host_id, status, current_song, queue, created_at, passcode')
      .eq('id', id)
      .single();
    if (!data) return null;
    return { ...data, has_passcode: !!data.passcode, passcode: !!data.passcode };
  } catch {
    return null;
  }
}

export async function createRoom(name, hostId, passcode) {
  const { data, error } = await sb
    .from('rooms')
    .insert({ name, host_id: hostId, passcode: passcode || null, queue: [], status: 'idle' })
    .select('id, name, host_id, status, created_at')
    .single();
  if (error) throw error;
  return data;
}

export async function updateRoom(id, updates) {
  try {
    await sb.from('rooms').update(updates).eq('id', id);
  } catch { /* silent */ }
}

export async function joinRoomDB(roomId, userId, username) {
  try {
    await sb.from('room_members').upsert({ room_id: roomId, user_id: userId, username });
  } catch { /* silent */ }
}

export async function leaveRoomDB(roomId, userId) {
  try {
    await sb.from('room_members').delete().eq('room_id', roomId).eq('user_id', userId);
  } catch { /* silent */ }
}

// ── Cloud Library Sync (Liked Songs + Playlists) ──────────────────────────────
function cleanCloudSong(song) {
  return {
    id: String(song.id ?? ''),
    title: song.title ?? 'Unknown',
    artist: song.artist ?? 'Unknown Artist',
    album: song.album ?? '',
    albumId: song.albumId ? String(song.albumId) : '',
    coverUrl: song.coverUrl || song.art || '',
    duration: song.duration ?? 0,
    url: song.url ?? '',
    source: song.source ?? 'jiosaavn',
  };
}

export async function fetchCloudLiked(userId) {
  if (!userId) return null;
  try {
    const { data, error } = await sb
      .from('liked_songs')
      .select('song_data, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false });
    if (error) throw error;
    return (data || []).map(r => r.song_data);
  } catch {
    return null;
  }
}

export async function upsertCloudLiked(userId, song) {
  if (!userId || !song?.id) return false;
  try {
    const clean = cleanCloudSong(song);
    const { error } = await sb.from('liked_songs').upsert(
      { user_id: userId, song_id: clean.id, song_data: clean },
      { onConflict: 'user_id,song_id' }
    );
    return !error;
  } catch {
    return false;
  }
}

export async function deleteCloudLiked(userId, songId) {
  if (!userId || !songId) return false;
  try {
    const { error } = await sb
      .from('liked_songs')
      .delete()
      .eq('user_id', userId)
      .eq('song_id', String(songId));
    return !error;
  } catch {
    return false;
  }
}

export async function fetchCloudPlaylists(userId) {
  if (!userId) return null;
  try {
    const { data: pls, error } = await sb
      .from('playlists')
      .select('id, name, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false });
    if (error) throw error;
    if (!pls?.length) return [];

    const plIds = pls.map(p => p.id);
    const { data: tracks, error: tErr } = await sb
      .from('playlist_tracks')
      .select('playlist_id, song_data, position, created_at')
      .in('playlist_id', plIds)
      .order('position', { ascending: true })
      .order('created_at', { ascending: true });
    if (tErr) throw tErr;

    const byPl = new Map();
    for (const tr of tracks || []) {
      if (!byPl.has(tr.playlist_id)) byPl.set(tr.playlist_id, []);
      byPl.get(tr.playlist_id).push(tr.song_data);
    }

    return pls.map(p => ({
      id: p.id,
      name: p.name,
      createdAt: new Date(p.created_at).getTime(),
      songs: byPl.get(p.id) || [],
    }));
  } catch {
    return null;
  }
}

export async function createCloudPlaylist(userId, pl) {
  if (!userId || !pl?.id) return false;
  try {
    const { error } = await sb.from('playlists').insert({
      id: pl.id,
      user_id: userId,
      name: pl.name,
    });
    return !error;
  } catch {
    return false;
  }
}

export async function deleteCloudPlaylist(userId, playlistId) {
  if (!userId || !playlistId) return false;
  try {
    const { error } = await sb
      .from('playlists')
      .delete()
      .eq('id', playlistId)
      .eq('user_id', userId);
    return !error;
  } catch {
    return false;
  }
}

export async function renameCloudPlaylist(userId, playlistId, name) {
  if (!userId || !playlistId) return false;
  try {
    const { error } = await sb
      .from('playlists')
      .update({ name, updated_at: new Date().toISOString() })
      .eq('id', playlistId)
      .eq('user_id', userId);
    return !error;
  } catch {
    return false;
  }
}

export async function insertTrackToUserPlaylist(playlistId, song, position = 0) {
  try {
    const cleanSong = cleanCloudSong(song);
    const { error } = await sb.from('playlist_tracks').upsert(
      {
        playlist_id: playlistId,
        song_id: cleanSong.id,
        song_data: cleanSong,
        position,
      },
      { onConflict: 'playlist_id,song_id' }
    );
    if (error) throw error;
    return true;
  } catch (e) {
    console.error('[Playlist Insert]', e.message);
    return false;
  }
}

export async function removeTrackFromCloudPlaylist(playlistId, songId) {
  if (!playlistId || !songId) return false;
  try {
    const { error } = await sb
      .from('playlist_tracks')
      .delete()
      .eq('playlist_id', playlistId)
      .eq('song_id', String(songId));
    return !error;
  } catch {
    return false;
  }
}
