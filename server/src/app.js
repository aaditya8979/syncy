import dns from 'node:dns';
try { dns.setDefaultResultOrder('ipv4first'); } catch {}
import Fastify from 'fastify';
import cors from '@fastify/cors';
import { config } from './config.js';
import { registerMusicRoutes } from './routes/music.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerAnalyticsRoutes } from './routes/analytics.js';
import { registerConnectRoutes } from './routes/connect.js';
import { registerRoomRoutes } from './routes/rooms.js';
import { registerAdminRoutes } from './routes/admin.js';
import { ensureHydrated } from './db/store.js';

let _appPromise = null;

const ALWAYS_ALLOWED_ORIGINS = new Set([
  'https://localhost',
  'http://localhost',
  'capacitor://localhost',
  'ionic://localhost',
  'https://syncy-tau.vercel.app',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
]);

function isAllowedOrigin(origin) {
  // Non-browser / native / curl requests (no Origin header)
  if (!origin) return true;
  if (config.corsOrigin === '*') return true;
  const configured = config.corsOrigin
    .split(',')
    .map(s => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  const clean = String(origin).trim().replace(/\/+$/, '');
  if (ALWAYS_ALLOWED_ORIGINS.has(clean)) return true;
  if (configured.includes(clean)) return true;
  if (/^https?:\/\/localhost(:\d+)?$/i.test(clean)) return true;
  if (/^https?:\/\/127\.0\.0\.1(:\d+)?$/i.test(clean)) return true;
  if (/^https:\/\/[a-z0-9-]+(?:-[a-z0-9-]+)*\.vercel\.app$/i.test(clean)) return true;
  return false;
}

export async function getFastifyApp() {
  if (_appPromise) return _appPromise;

  _appPromise = (async () => {
    // Warm SQLite from Supabase in background so live search/playback routes never stall 7s on cold start
    ensureHydrated().catch(() => {});
    const app = Fastify({ logger: false, bodyLimit: 25 * 1024 * 1024 });
    await app.register(cors, {
      origin: (origin, cb) => {
        if (isAllowedOrigin(origin)) cb(null, true);
        else cb(null, false);
      },
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'x-syncy-admin-key'],
      credentials: true,
      maxAge: 86400,
    });
    await registerMusicRoutes(app);
    await registerAuthRoutes(app);
    await registerAnalyticsRoutes(app);
    await registerConnectRoutes(app);
    await registerRoomRoutes(app);
    await registerAdminRoutes(app);
    await app.ready();
    return app;
  })();

  return _appPromise;
}
