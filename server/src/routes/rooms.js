import { resolveAuthUser } from '../utils/authResolve.js';
import { sbAdmin } from '../db/store.js';
import { config } from '../config.js';

// Hybrid room state store: survives serverless cold starts & broken legacy `rooms_touch_updated_at` DB triggers
const _roomRuntime = new Map(); // roomId -> { status, currentSong, queue, pos, updatedAt }

async function loadRoomRuntime(roomId) {
  const mem = _roomRuntime.get(roomId);
  if (mem) return mem;
  if (!sbAdmin) return null;
  try {
    const { data, error } = await sbAdmin.storage
      .from(config.supabaseStorageBucket)
      .download(`_runtime/rooms/${roomId}.json`);
    if (error || !data) return null;
    const parsed = JSON.parse(await data.text());
    _roomRuntime.set(roomId, parsed);
    return parsed;
  } catch {
    return null;
  }
}

async function saveRoomRuntime(roomId, state) {
  const merged = { ...state, updatedAt: Date.now() };
  _roomRuntime.set(roomId, merged);
  if (!sbAdmin) return;
  try {
    await sbAdmin.storage
      .from(config.supabaseStorageBucket)
      .upload(`_runtime/rooms/${roomId}.json`, JSON.stringify(merged), {
        contentType: 'application/json',
        upsert: true,
      });
  } catch {}
}

export async function registerRoomRoutes(app) {
  app.post('/api/rooms', async (req, reply) => {
    const authUser = await resolveAuthUser(req);
    if (!authUser) return reply.code(401).send({ error: 'Authentication required' });
    if (!sbAdmin) return reply.code(503).send({ error: 'Database unavailable' });

    const name = String(req.body?.name || '').trim().slice(0, 100);
    const passcode = req.body?.passcode ? String(req.body.passcode).trim().slice(0, 64) : null;
    if (!name) return reply.code(400).send({ error: 'Room name required' });

    const { data, error } = await sbAdmin
      .from('rooms')
      .insert({
        name,
        host_id: authUser.sub,
        passcode: passcode || null,
        queue: [],
        status: 'idle',
      })
      .select('id, name, host_id, status, created_at, passcode')
      .single();

    if (error) return reply.code(500).send({ error: error.message });

    await saveRoomRuntime(data.id, { status: 'idle', currentSong: null, queue: [], pos: 0 });

    return {
      ok: true,
      room: {
        id: data.id,
        name: data.name,
        hostId: data.host_id,
        status: data.status,
        hasPasscode: !!data.passcode,
        createdAt: data.created_at,
      },
    };
  });

  app.post('/api/rooms/:id/join', async (req, reply) => {
    const authUser = await resolveAuthUser(req);
    if (!authUser) return reply.code(401).send({ error: 'Authentication required' });
    if (!sbAdmin) return reply.code(503).send({ error: 'Database unavailable' });

    const roomId = String(req.params.id || '').trim();
    if (!roomId) return reply.code(400).send({ error: 'Invalid room ID' });

    const { data: room, error } = await sbAdmin
      .from('rooms')
      .select('id, name, host_id, passcode, status, current_song, queue, created_at')
      .eq('id', roomId)
      .maybeSingle();

    if (error || !room) {
      return reply.code(404).send({ error: 'Room not found or has ended' });
    }

    const isHost = String(room.host_id) === String(authUser.sub);
    const hasPasscode = !!room.passcode;
    const provided = String(req.body?.passcode || '');

    if (hasPasscode && !isHost && provided !== room.passcode) {
      return reply.code(403).send({
        error: provided ? 'Incorrect room passcode' : 'Passcode required to enter this room',
        requiresPasscode: true,
        name: room.name,
      });
    }

    try {
      await sbAdmin
        .from('room_members')
        .upsert(
          { room_id: room.id, user_id: authUser.sub, username: authUser.username || 'Listener' },
          { onConflict: 'room_id,user_id' }
        );
    } catch {}

    const rt = await loadRoomRuntime(room.id);
    const status = rt?.status || room.status || 'idle';
    const currentSong = rt?.currentSong !== undefined ? rt.currentSong : room.current_song || null;
    const queue = Array.isArray(rt?.queue) ? rt.queue : (Array.isArray(room.queue) ? room.queue : []);

    return {
      ok: true,
      room: {
        id: room.id,
        name: room.name,
        hostId: room.host_id,
        isHost,
        hasPasscode,
        status,
        currentSong,
        queue,
        pos: rt?.pos || 0,
        createdAt: room.created_at,
      },
    };
  });

  app.get('/api/rooms/:id/state', async (req, reply) => {
    const authUser = await resolveAuthUser(req);
    if (!authUser) return reply.code(401).send({ error: 'Authentication required' });
    if (!sbAdmin) return reply.code(503).send({ error: 'Database unavailable' });

    const roomId = String(req.params.id || '').trim();
    const { data: room } = await sbAdmin
      .from('rooms')
      .select('id, name, host_id, status, current_song, queue, created_at')
      .eq('id', roomId)
      .maybeSingle();

    if (!room) return reply.code(404).send({ error: 'Room ended' });

    const rt = await loadRoomRuntime(roomId);
    return {
      ok: true,
      status: rt?.status || room.status || 'idle',
      currentSong: rt?.currentSong !== undefined ? rt.currentSong : room.current_song || null,
      queue: Array.isArray(rt?.queue) ? rt.queue : (Array.isArray(room.queue) ? room.queue : []),
      pos: rt?.pos || 0,
      updatedAt: rt?.updatedAt || null,
      createdAt: room.created_at,
    };
  });

  app.put('/api/rooms/:id/state', async (req, reply) => {
    const authUser = await resolveAuthUser(req);
    if (!authUser) return reply.code(401).send({ error: 'Authentication required' });
    if (!sbAdmin) return reply.code(503).send({ error: 'Database unavailable' });

    const roomId = String(req.params.id || '').trim();
    const { data: room } = await sbAdmin
      .from('rooms')
      .select('host_id, status, current_song, queue')
      .eq('id', roomId)
      .maybeSingle();

    if (!room) return reply.code(404).send({ error: 'Room not found' });
    if (String(room.host_id) !== String(authUser.sub) && !req.body?.allowCoHost) {
      return reply.code(403).send({ error: 'Only host can persist state' });
    }

    const prevRt = (await loadRoomRuntime(roomId)) || {
      status: room.status || 'idle',
      currentSong: room.current_song || null,
      queue: Array.isArray(room.queue) ? room.queue : [],
      pos: 0,
    };
    const nextRt = {
      status: ['idle', 'playing', 'paused', 'ended'].includes(req.body?.status) ? req.body.status : prevRt.status,
      currentSong: req.body?.currentSong !== undefined ? req.body.currentSong : prevRt.currentSong,
      queue: Array.isArray(req.body?.queue) ? req.body.queue : prevRt.queue,
      pos: typeof req.body?.pos === 'number' ? req.body.pos : prevRt.pos || 0,
    };

    await saveRoomRuntime(roomId, nextRt);

    // Best-effort DB column update (ignored gracefully if DB lacks updated_at trigger column)
    const patch = {};
    if (req.body?.currentSong !== undefined) patch.current_song = req.body.currentSong;
    if (Array.isArray(req.body?.queue)) patch.queue = req.body.queue;
    if (['idle', 'playing', 'paused', 'ended'].includes(req.body?.status)) patch.status = req.body.status;
    if (Object.keys(patch).length > 0) {
      try {
        await sbAdmin.from('rooms').update(patch).eq('id', roomId);
      } catch {}
    }

    return { ok: true, state: nextRt };
  });

  app.delete('/api/rooms/:id', async (req, reply) => {
    const authUser = await resolveAuthUser(req);
    if (!authUser) return reply.code(401).send({ error: 'Authentication required' });
    if (!sbAdmin) return reply.code(503).send({ error: 'Database unavailable' });

    const roomId = String(req.params.id || '').trim();
    const { data: room } = await sbAdmin
      .from('rooms')
      .select('host_id')
      .eq('id', roomId)
      .maybeSingle();

    if (!room) return { ok: true };
    if (String(room.host_id) !== String(authUser.sub)) {
      return reply.code(403).send({ error: 'Only room host can close this room' });
    }

    _roomRuntime.delete(roomId);
    try {
      await sbAdmin.storage.from(config.supabaseStorageBucket).remove([`_runtime/rooms/${roomId}.json`]);
    } catch {}
    await sbAdmin.from('rooms').delete().eq('id', roomId);
    return { ok: true };
  });
}
