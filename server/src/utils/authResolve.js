import crypto from 'crypto';
import { getServerSecret, sbAdmin } from '../db/store.js';

export function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(pin), salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPin(pin, storedHash) {
  if (!pin || !storedHash || !storedHash.includes(':')) return false;
  const [salt, hex] = storedHash.split(':');
  const derived = crypto.scryptSync(String(pin), salt, 32);
  const expected = Buffer.from(hex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function signSessionToken(payload) {
  const secret = getServerSecret('auth_hmac_secret');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifySessionToken(token) {
  if (!token || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const secret = getServerSecret('auth_hmac_secret');
  const expected = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (data.exp && Date.now() > data.exp) return null;
    return data;
  } catch {
    return null;
  }
}

/**
 * Resolves either a Syncy HMAC session token OR a Supabase Auth JWT access token
 * so all authenticated backend endpoints work for both Face ID and email/OTP users.
 */
const _verifiedJwtCache = new Map(); // sha256(token) -> { user, expMs }

function decodeJwtExpMs(jwt) {
  try {
    const parts = jwt.split('.');
    if (parts.length !== 3) return 0;
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return payload?.exp ? Number(payload.exp) * 1000 : 0;
  } catch {
    return 0;
  }
}

export async function resolveAuthUser(req) {
  const authHdr = req.headers?.authorization || '';
  const token = authHdr.startsWith('Bearer ') ? authHdr.slice(7).trim() : '';
  if (!token) return null;

  const claims = verifySessionToken(token);
  if (claims?.sub) {
    return {
      sub: String(claims.sub),
      username: claims.username || 'Listener',
      email: claims.email || '',
      method: 'face',
    };
  }

  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const cached = _verifiedJwtCache.get(tokenHash);
  if (cached && Date.now() < cached.expMs) {
    return cached.user;
  }

  if (sbAdmin) {
    try {
      const { data, error } = await sbAdmin.auth.getUser(token);
      if (!error && data?.user) {
        const userObj = {
          sub: String(data.user.id),
          username:
            data.user.user_metadata?.username ||
            data.user.email?.split('@')[0] ||
            'Listener',
          email: data.user.email || '',
          method: 'supabase',
        };
        const jwtExp = decodeJwtExpMs(token);
        const cacheUntil = Math.min(jwtExp || Date.now() + 300_000, Date.now() + 300_000);
        if (_verifiedJwtCache.size > 500) _verifiedJwtCache.clear();
        _verifiedJwtCache.set(tokenHash, { user: userObj, expMs: cacheUntil });
        return userObj;
      }
    } catch {}
  }

  return null;
}

const OWNER_ADMIN_IDS = new Set([
  'c379e9a5-96cc-4778-9a51-b91471671471',
]);

export function isAdminUser(authUser) {
  if (!authUser) return false;
  if (OWNER_ADMIN_IDS.has(String(authUser.sub || ''))) return true;

  const adminEmails = String(
    process.env.ADMIN_EMAIL ||
      process.env.VITE_ADMIN_EMAIL ||
      process.env.VITE_SUPER_ADMIN_EMAIL ||
      ''
  )
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);
  if (authUser.email && adminEmails.includes(String(authUser.email).toLowerCase())) {
    return true;
  }

  const adminNames = String(
    process.env.ADMIN_USERNAMES ||
      process.env.VITE_ADMIN_USERNAME ||
      ''
  )
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);
  if (authUser.username && adminNames.includes(String(authUser.username).toLowerCase())) {
    return true;
  }
  return false;
}

