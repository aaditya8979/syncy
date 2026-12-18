import { config } from './config.js';
import { getFastifyApp } from './app.js';
import { startSyncScheduler, stopSyncScheduler } from './services/catalogSync.js';

const app = await getFastifyApp();

const shutdown = async () => {
  stopSyncScheduler();
  await app.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await app.listen({ port: config.port, host: '0.0.0.0' });
console.log(`\n  🎵 Syncy Middleman API running on http://localhost:${config.port}\n`);
startSyncScheduler();
