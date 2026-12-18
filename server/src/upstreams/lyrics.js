import { getCachedLyricsAsync, getSongById, saveCachedLyrics } from '../db/store.js';

export function parseLyrics(raw) {
  if (!raw) return { lines: [], synced: false };
  const cleanRaw = String(raw).replace(/<br\s*\/?>/gi, '\n').replace(/ {2,}/g, '\n');
  const lrcRe = /^\[(\d{2}):(\d{2})[.:](\d{2,3})\]\s*(.*)$/;
  const lrcLines = cleanRaw.split('\n').filter(l => lrcRe.test(l.trim()));
  if (lrcLines.length > 3) {
    return {
      synced: true,
      lines: lrcLines
        .map(l => {
          const m = l.trim().match(lrcRe);
          return { time: +m[1] * 60 + parseFloat(`${m[2]}.${m[3]}`), text: m[4] };
        })
        .filter(l => l.text.trim()),
    };
  }
  return {
    synced: false,
    lines: cleanRaw
      .split(/\n+/)
      .map((text, i) => ({ time: i * 4, text: text.trim() }))
      .filter(l => l.text && !l.text.startsWith('[')),
  };
}

export async function resolveLyrics(songId, title = '', artist = '') {
  if (songId) {
    const cached = await getCachedLyricsAsync(songId);
    if (cached?.lines?.length > 0) return cached;
  }

  let resolvedTitle = title;
  let resolvedArtist = artist;
  if ((!resolvedTitle || !resolvedArtist) && songId) {
    const stored = getSongById(songId);
    if (stored) {
      resolvedTitle = resolvedTitle || stored.title;
      resolvedArtist = resolvedArtist || stored.artist;
    }
  }

  if (!resolvedTitle) return { lines: [], synced: false };

  const cleanTitle = resolvedTitle
    .replace(/\([^)]*\)/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .trim();
  const firstArtist = (resolvedArtist || '').split(',')[0].trim();

  // 1. Try exact LRCLIB lookup first when we have title + artist
  if (cleanTitle && firstArtist) {
    try {
      const params = new URLSearchParams({ track_name: cleanTitle, artist_name: firstArtist });
      const res = await fetch(`https://lrclib.net/api/get?${params}`, {
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        const d = await res.json();
        const raw = d?.syncedLyrics || d?.plainLyrics || '';
        if (raw.trim()) {
          const parsed = parseLyrics(raw);
          if (parsed.lines.length > 0) {
            if (songId) saveCachedLyrics(songId, parsed);
            return parsed;
          }
        }
      }
    } catch {}
  }

  // 2. Fallback to LRCLIB search
  try {
    const q = encodeURIComponent(`${cleanTitle} ${firstArtist}`.trim());
    const res = await fetch(`https://lrclib.net/api/search?q=${q}`, {
      signal: AbortSignal.timeout(6000),
    });
    if (res.ok) {
      const list = await res.json();
      if (Array.isArray(list) && list.length > 0) {
        const best = list.find(item => item.syncedLyrics) || list[0];
        const raw = best?.syncedLyrics || best?.plainLyrics || '';
        if (raw.trim()) {
          const parsed = parseLyrics(raw);
          if (parsed.lines.length > 0) {
            if (songId) saveCachedLyrics(songId, parsed);
            return parsed;
          }
        }
      }
    }
  } catch {}

  return { lines: [], synced: false };
}

