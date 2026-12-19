import { resolveAuthUser } from '../utils/authResolve.js';
import { recordPlayEvent, computeWrappedSummary } from '../db/store.js';

export async function registerAnalyticsRoutes(app) {
  app.post('/api/analytics/play', async (req, reply) => {
    const authUser = await resolveAuthUser(req);
    if (!authUser) return reply.code(401).send({ error: 'Authentication required' });

    const body = req.body || {};
    if (!body.songId) return reply.code(400).send({ error: 'songId required' });

    const saved = await recordPlayEvent(authUser.sub, body);
    return { ok: true, event: saved };
  });

  app.get('/api/wrapped', async (req, reply) => {
    const authUser = await resolveAuthUser(req);
    if (!authUser) return reply.code(401).send({ error: 'Authentication required' });

    const period = String(req.query?.period || 'all');
    const summary = await computeWrappedSummary(authUser.sub, period);
    return { ok: true, username: authUser.username, summary };
  });
}

