import crypto from 'crypto';
import { resolveAuthUser } from '../utils/authResolve.js';
import { sbAdmin } from '../db/store.js';
import { config } from '../config.js';

/**
 * Dual-store Syncy Connect Relay (in-memory hot map + Supabase Storage runtime snapshot)
 * so cross-device Companion Mode survives serverless cold starts and throttled browser WebSockets.
 */
const _userConnectState = new Map(); // uid -> { devices: Map<deviceId, devObj>, commands: [] }
const DEVICE_TTL_MS = 90_000;
const CMD_TTL_MS = 45_000;

async function loadStateFromStorage(uid) {
  if (!sbAdmin) return null;
  try {
    const key = `_runtime/connect/${uid}.json`;
    const { data, error } = await sbAdmin.storage.from(config.supabaseStorageBucket).download(key);
    if (error || !data) return null;
    const text = await data.text();
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function saveStateToStorage(uid, bucket) {
  if (!sbAdmin) return;
  try {
    const key = `_runtime/connect/${uid}.json`;
    const payload = JSON.stringify({
      devices: [...bucket.devices.values()],
      commands: bucket.commands,
      updatedAt: Date.now(),
    });
    await sbAdmin.storage.from(config.supabaseStorageBucket).upload(key, payload, {
      contentType: 'application/json',
      upsert: true,
    });
  } catch {}
}

async function getUserBucket(uid, hydrateRemote = false) {
  let bucket = _userConnectState.get(uid);
  if (!bucket) {
    bucket = { devices: new Map(), commands: [] };
    if (hydrateRemote) {
      const snap = await loadStateFromStorage(uid);
      if (snap) {
        const now = Date.now();
        for (const d of snap.devices || []) {
          if (d?.deviceId && now - (d.updatedAt || 0) < DEVICE_TTL_MS) {
            bucket.devices.set(d.deviceId, d);
          }
        }
        bucket.commands = (snap.commands || []).filter(c => now - (c.createdAt || 0) < CMD_TTL_MS);
      }
    }
    _userConnectState.set(uid, bucket);
  }
  const now = Date.now();
  for (const [did, dev] of bucket.devices.entries()) {
    if (now - (dev.updatedAt || 0) > DEVICE_TTL_MS) {
      bucket.devices.delete(did);
    }
  }
  bucket.commands = bucket.commands.filter(c => now - (c.createdAt || 0) < CMD_TTL_MS);
  return bucket;
}

export async function registerConnectRoutes(app) {
  app.post('/api/connect/heartbeat', async (req, reply) => {
    const authUser = await resolveAuthUser(req);
    if (!authUser) return reply.code(401).send({ error: 'Authentication required' });

    const body = req.body || {};
    const deviceId = String(body.deviceId || '').trim();
    if (!deviceId) return reply.code(400).send({ error: 'deviceId required' });

    const bucket = await getUserBucket(authUser.sub, true);
    const now = Date.now();
    const record = {
      deviceId,
      name: String(body.name || 'Syncy Device').slice(0, 60),
      kind: String(body.kind || 'desktop'),
      songId: body.song?.id || body.songId || null,
      songTitle: String(body.song?.title || body.songTitle || ''),
      songArtist: String(body.song?.artist || body.songArtist || ''),
      song: body.song || null,
      queueList: Array.isArray(body.queueList) ? body.queueList.slice(0, 40) : undefined,
      idx: typeof body.idx === 'number' ? body.idx : 0,
      playing: !!body.playing,
      pos: Number(body.pos) || 0,
      dur: Number(body.dur) || 0,
      vol: typeof body.vol === 'number' ? body.vol : 0.85,
      muted: !!body.muted,
      updatedAt: now,
    };
    bucket.devices.set(deviceId, record);

    const pendingCommands = [];
    const remaining = [];
    for (const cmd of bucket.commands) {
      if (cmd.targetId === deviceId) pendingCommands.push(cmd);
      else remaining.push(cmd);
    }
    bucket.commands = remaining;

    saveStateToStorage(authUser.sub, bucket).catch(() => {});
    return {
      ok: true,
      devices: [...bucket.devices.values()].sort((a, b) => b.updatedAt - a.updatedAt),
      commands: pendingCommands,
    };
  });

  app.get('/api/connect/devices', async (req, reply) => {
    const authUser = await resolveAuthUser(req);
    if (!authUser) return reply.code(401).send({ error: 'Authentication required' });

    const bucket = await getUserBucket(authUser.sub, true);
    return {
      ok: true,
      devices: [...bucket.devices.values()].sort((a, b) => b.updatedAt - a.updatedAt),
    };
  });

  app.post('/api/connect/command', async (req, reply) => {
    const authUser = await resolveAuthUser(req);
    if (!authUser) return reply.code(401).send({ error: 'Authentication required' });

    const body = req.body || {};
    const targetId = String(body.targetId || '').trim();
    const action = String(body.action || '').trim();
    if (!targetId || !action) return reply.code(400).send({ error: 'targetId and action required' });

    const bucket = await getUserBucket(authUser.sub, true);
    const cmd = {
      cmdId: String(body.cmdId || crypto.randomUUID()),
      targetId,
      fromId: String(body.fromId || ''),
      fromName: String(body.fromName || 'Companion'),
      action,
      song: body.song || null,
      queueList: Array.isArray(body.queueList) ? body.queueList.slice(0, 60) : undefined,
      idx: typeof body.idx === 'number' ? body.idx : undefined,
      seekPos: typeof body.seekPos === 'number' ? body.seekPos : undefined,
      fromIdx: typeof body.fromIdx === 'number' ? body.fromIdx : undefined,
      toIdx: typeof body.toIdx === 'number' ? body.toIdx : undefined,
      removeIdx: typeof body.removeIdx === 'number' ? body.removeIdx : undefined,
      volVal: typeof body.volVal === 'number' ? body.volVal : undefined,
      muteVal: typeof body.muteVal === 'boolean' ? body.muteVal : undefined,
      createdAt: Date.now(),
    };

    bucket.commands.push(cmd);
    if (bucket.commands.length > 80) {
      bucket.commands = bucket.commands.slice(-60);
    }
    await saveStateToStorage(authUser.sub, bucket);
    return { ok: true, cmdId: cmd.cmdId };
  });
}

