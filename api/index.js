import { getFastifyApp } from '../server/src/app.js';

export default async function handler(req, res) {
  const app = await getFastifyApp();
  app.server.emit('request', req, res);
}

