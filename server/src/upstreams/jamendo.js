import { config } from '../config.js';

export async function searchJamendo(query, limit = 15) {
  if (!query?.trim()) return [];
  try {
    const p = new URLSearchParams({
      client_id: config.jamendoClientId,
      format: 'json',
      limit: String(limit),
      audioformat: 'mp31',
      namesearch: query,
    });
    const res = await fetch(`https://api.jamendo.com/v3.0/tracks/?${p}`, {
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return [];
    const data = await res.json();
    let results = data.results || [];
    if (!results.length) {
      const tp = new URLSearchParams({
        client_id: config.jamendoClientId,
        format: 'json',
        limit: String(limit),
        audioformat: 'mp31',
        tags: query.toLowerCase(),
      });
      const tr = await fetch(`https://api.jamendo.com/v3.0/tracks/?${tp}`, {
        signal: AbortSignal.timeout(7000),
      });
      if (tr.ok) results = (await tr.json()).results || [];
    }
    return results
      .map(t => ({
        id: `jmdo-${t.id}`,
        title: String(t.name || '').trim(),
        artist: String(t.artist_name || 'Jamendo Artist').trim(),
        album: String(t.album_name || '').trim(),
        url: t.audio || t.audiodownload || '',
        coverUrl: t.album_image || t.image || '',
        duration: Number(t.duration) || 0,
        source: 'jamendo',
        type: 'song',
      }))
      .filter(s => s.title && s.url);
  } catch {
    return [];
  }
}

