import dns from 'node:dns';
try { dns.setDefaultResultOrder('ipv4first'); } catch {}
import Fastify from 'fastify';
import cors from '@fastify/cors';
import { config } from './config.js';
import { registerMusicRoutes } from './routes/music.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerAnalyticsRoutes } from './routes/analytics.js';
import { hydrateFromSupabase } from './db/store.js';

let _appPromise = null;

export async function getFastifyApp() {
  if (_appPromise) return _appPromise;

  _appPromise = (async () => {
    await hydrateFromSupabase();
    const app = Fastify({ logger: false });
    await app.register(cors, {
      origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(',').map(s => s.trim()),
      methods: ['GET', 'POST', 'PUT', 'OPTIONS'],
    });
    await registerMusicRoutes(app);
    await registerAuthRoutes(app);
    await registerAnalyticsRoutes(app);
    await app.ready();
    return app;
  })();

  return _appPromise;
}

