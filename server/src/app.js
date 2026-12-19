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

export async function getFastifyApp() {
  if (_appPromise) return _appPromise;

  _appPromise = (async () => {
    // Warm SQLite from Supabase in background so live search/playback routes never stall 7s on cold start
    ensureHydrated().catch(() => {});
    const app = Fastify({ logger: false, bodyLimit: 25 * 1024 * 1024 });
    await app.register(cors, {
      origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(',').map(s => s.trim()),
      methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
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
