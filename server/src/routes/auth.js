import crypto from 'crypto';
import {
  sbAdmin,
  upsertFaceProfile,
  addExtraFaceDescriptor,
  updateUserRecoveryPin,
  listAllFaceProfiles,
  getUserProfileByUsername,
  getUserProfileById,
  saveServerLibrary,
  getServerLibrary,
  cloudToggleLike,
  cloudUpsertPlaylistWithSongs,
  cloudRenamePlaylistAdmin,
  cloudDeletePlaylistAdmin,
  cloudAddPlaylistTrackAdmin,
  cloudRemovePlaylistTrackAdmin,
  getAdminActivityOverview,
} from '../db/store.js';
import {
  hashPin,
  verifyPin,
  signSessionToken,
  resolveAuthUser,
  isAdminUser,
} from '../utils/authResolve.js';

const FACE_MATCH_THRESHOLD = 0.48; // strict Euclidean distance threshold for 128-d descriptors

function euclideanDistance(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return Infinity;
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Number(a[i]) - Number(b[i]);
    sum += d * d;
  }
  return Math.sqrt(sum);
}

async function issueSessionPayload(userId, username, email) {
  if (sbAdmin && email) {
    try {
      const { data, error } = await sbAdmin.auth.admin.generateLink({
        type: 'magiclink',
        email,
      });
      if (!error && data?.properties?.hashed_token) {
        return {
          mode: 'supabase',
          hashedToken: data.properties.hashed_token,
          user: { id: userId, email, user_metadata: { username, auth_method: 'face' } },
        };
      }
    } catch {}
  }

  const token = signSessionToken({
    sub: userId,
    username,
    email: email || `${username.toLowerCase()}@face.syncy.local`,
    exp: Date.now() + 30 * 24 * 60 * 60 * 1000,
  });
  return {
    mode: 'syncy_token',
    token,
    user: {
      id: userId,
      email: email || `${username.toLowerCase()}@face.syncy.local`,
      user_metadata: { username, auth_method: 'face' },
    },
  };
}

export async function registerAuthRoutes(app) {
  // ── Face Sign Up (no email/password required) ──────────────────────────────
  app.post('/api/auth/face/signup', async (req, reply) => {
    const { username, descriptor, pin, livenessPassed } = req.body || {};
    const cleanName = String(username || '').trim();
    if (!cleanName || cleanName.length < 2 || cleanName.length > 32) {
      return reply.code(400).send({ error: 'Username must be 2–32 characters' });
    }
    if (!Array.isArray(descriptor) || descriptor.length !== 128) {
      return reply.code(400).send({ error: 'Invalid 128-d face descriptor' });
    }
    if (!livenessPassed) {
      return reply.code(400).send({ error: 'Please complete the live blink/turn check' });
    }
    if (pin && !/^\d{6}$/.test(String(pin))) {
      return reply.code(400).send({ error: 'Recovery PIN must be 6 digits' });
    }

    const existingName = await getUserProfileByUsername(cleanName);
    if (existingName) {
      return reply.code(409).send({ error: 'Username already taken — try Face Sign In instead' });
    }

    // Prevent duplicate face enrollment under a new username
    const profiles = await listAllFaceProfiles();
    for (const p of profiles) {
      const dist = euclideanDistance(descriptor, p.descriptor);
      if (dist < FACE_MATCH_THRESHOLD) {
        return reply.code(409).send({
          error: `Face already enrolled as "${p.username}". Sign in with your face instead.`,
        });
      }
    }

    let userId = crypto.randomUUID();
    const internalEmail = `face_${userId.slice(0, 8)}_${Date.now()}@face.syncy.local`;

    if (sbAdmin) {
      const { data, error } = await sbAdmin.auth.admin.createUser({
        email: internalEmail,
        email_confirm: true,
        user_metadata: { username: cleanName, auth_method: 'face' },
      });
      if (error) {
        return reply.code(500).send({ error: error.message });
      }
      userId = data.user.id;
    }

    const pinHash = pin ? hashPin(pin) : null;
    await upsertFaceProfile({
      userId,
      username: cleanName,
      email: internalEmail,
      descriptor: descriptor.map(Number),
      pinHash,
    });

    const session = await issueSessionPayload(userId, cleanName, internalEmail);
    return { ok: true, ...session };
  });

  // ── Face Sign In (works across any device) ─────────────────────────────────
  app.post('/api/auth/face/login', async (req, reply) => {
    const { descriptor, livenessPassed } = req.body || {};
    if (!Array.isArray(descriptor) || descriptor.length !== 128) {
      return reply.code(400).send({ error: 'Invalid 128-d face descriptor' });
    }
    if (!livenessPassed) {
      return reply.code(400).send({ error: 'Live verification required — blink or turn slightly' });
    }

    const profiles = await listAllFaceProfiles();
    if (!profiles.length) {
      return reply.code(404).send({ error: 'No face profiles enrolled yet. Sign up first.' });
    }

    let best = null;
    let bestDist = Infinity;
    for (const p of profiles) {
      const d = euclideanDistance(descriptor, p.descriptor);
      if (d < bestDist) {
        bestDist = d;
        best = p;
      }
    }

    if (!best || bestDist > FACE_MATCH_THRESHOLD) {
      return reply.code(401).send({
        error: 'Face not recognized. Adjust lighting or use your Recovery PIN.',
        distance: Number(bestDist.toFixed(3)),
      });
    }

    const profile = await getUserProfileById(best.userId);
    const session = await issueSessionPayload(
      best.userId,
      best.username,
      profile?.email || best.email || ''
    );
    return {
      ok: true,
      confidence: Math.max(0, Math.round((1 - bestDist) * 100)),
      ...session,
    };
  });

  // ── Recovery PIN Login (fallback when dark/no camera) ──────────────────────
  app.post('/api/auth/pin/login', async (req, reply) => {
    const { username, pin } = req.body || {};
    const cleanName = String(username || '').trim();
    if (!cleanName || !/^\d{6}$/.test(String(pin || ''))) {
      return reply.code(400).send({ error: 'Enter your username and 6-digit recovery PIN' });
    }

    const profile = await getUserProfileByUsername(cleanName);
    if (!profile || !profile.pinHash || !verifyPin(pin, profile.pinHash)) {
      return reply.code(401).send({ error: 'Invalid username or recovery PIN' });
    }

    const session = await issueSessionPayload(profile.userId, profile.username, profile.email);
    return { ok: true, ...session };
  });

  // ── Multi-angle Face Enrollment & Recovery PIN Management ────────────────
  app.post('/api/auth/face/enroll-angle', async (req, reply) => {
    const authUser = await resolveAuthUser(req);
    if (!authUser) return reply.code(401).send({ error: 'Authentication required' });

    const { descriptor } = req.body || {};
    if (!Array.isArray(descriptor) || descriptor.length !== 128) {
      return reply.code(400).send({ error: 'Valid 128-dimension face descriptor required' });
    }
    const cleanVec = descriptor.map(Number);
    if (cleanVec.some(n => !Number.isFinite(n))) {
      return reply.code(400).send({ error: 'Malformed face descriptor values' });
    }

    const faceId = await addExtraFaceDescriptor(authUser.sub, authUser.username, cleanVec);
    return { ok: true, faceId };
  });

  app.post('/api/auth/pin', async (req, reply) => {
    const authUser = await resolveAuthUser(req);
    if (!authUser) return reply.code(401).send({ error: 'Authentication required' });

    const { pin } = req.body || {};
    if (!/^\d{6}$/.test(String(pin || ''))) {
      return reply.code(400).send({ error: 'Recovery PIN must be exactly 6 digits' });
    }

    await updateUserRecoveryPin(authUser.sub, hashPin(pin));
    return { ok: true };
  });

  // ── Session Check & Fallback Server-Synced Library ─────────────────────────
  app.get('/api/auth/me', async (req, reply) => {
    const authUser = await resolveAuthUser(req);
    if (!authUser) return reply.code(401).send({ error: 'Invalid or expired session' });
    return {
      isAdmin: isAdminUser(authUser),
      user: {
        id: authUser.sub,
        email: authUser.email,
        user_metadata: { username: authUser.username, auth_method: authUser.method },
      },
    };
  });

  app.get('/api/library', async (req, reply) => {
    const authUser = await resolveAuthUser(req);
    if (!authUser) return reply.code(401).send({ error: 'Unauthorized' });
    return await getServerLibrary(authUser.sub);
  });

  app.put('/api/library', async (req, reply) => {
    const authUser = await resolveAuthUser(req);
    if (!authUser) return reply.code(401).send({ error: 'Unauthorized' });
    const { liked = [], playlists = [] } = req.body || {};
    const res = await saveServerLibrary(authUser.sub, { liked, playlists });
    return res;
  });

  // Atomic cross-device account sync mutations (backed directly by Supabase via service role)
  app.post('/api/library/like', async (req, reply) => {
    const authUser = await resolveAuthUser(req);
    if (!authUser) return reply.code(401).send({ error: 'Unauthorized' });
    const { song } = req.body || {};
    const ok = await cloudToggleLike(authUser.sub, song, true);
    return { ok };
  });

  app.delete('/api/library/like/:songId', async (req, reply) => {
    const authUser = await resolveAuthUser(req);
    if (!authUser) return reply.code(401).send({ error: 'Unauthorized' });
    const ok = await cloudToggleLike(authUser.sub, req.params.songId, false);
    return { ok };
  });

  app.post('/api/library/playlists', async (req, reply) => {
    const authUser = await resolveAuthUser(req);
    if (!authUser) return reply.code(401).send({ error: 'Unauthorized' });
    const { playlist } = req.body || {};
    const ok = await cloudUpsertPlaylistWithSongs(authUser.sub, playlist);
    return { ok };
  });

  app.patch('/api/library/playlists/:id', async (req, reply) => {
    const authUser = await resolveAuthUser(req);
    if (!authUser) return reply.code(401).send({ error: 'Unauthorized' });
    const { name } = req.body || {};
    const ok = await cloudRenamePlaylistAdmin(authUser.sub, req.params.id, name);
    return { ok };
  });

  app.delete('/api/library/playlists/:id', async (req, reply) => {
    const authUser = await resolveAuthUser(req);
    if (!authUser) return reply.code(401).send({ error: 'Unauthorized' });
    const ok = await cloudDeletePlaylistAdmin(authUser.sub, req.params.id);
    return { ok };
  });

  app.post('/api/library/playlists/:id/tracks', async (req, reply) => {
    const authUser = await resolveAuthUser(req);
    if (!authUser) return reply.code(401).send({ error: 'Unauthorized' });
    const { song, position = 0 } = req.body || {};
    const ok = await cloudAddPlaylistTrackAdmin(authUser.sub, req.params.id, song, position);
    return { ok };
  });

  app.delete('/api/library/playlists/:id/tracks/:songId', async (req, reply) => {
    const authUser = await resolveAuthUser(req);
    if (!authUser) return reply.code(401).send({ error: 'Unauthorized' });
    const ok = await cloudRemovePlaylistTrackAdmin(authUser.sub, req.params.id, req.params.songId);
    return { ok };
  });
}

