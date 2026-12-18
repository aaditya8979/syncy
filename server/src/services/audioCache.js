import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { config } from '../config.js';
import {
  sbAdmin,
  getAudioCacheEntry,
  touchAudioCacheEntry,
  recordAudioCacheEntry,
  getTotalAudioCacheBytes,
  listLruEvictionCandidates,
  deleteAudioCacheEntry,
  getSongById,
  fetchSongFromSupabase,
  markSongPlayed,
} from '../db/store.js';

const audioDir = path.join(config.dataDir, 'audio-cache');
fs.mkdirSync(audioDir, { recursive: true });

const hasR2 = !!(
  config.r2.endpoint &&
  config.r2.accessKeyId &&
  config.r2.secretAccessKey &&
  config.r2.bucket
);

let _s3ClientPromise = null;
async function getS3Client() {
  if (!hasR2) return null;
  if (!_s3ClientPromise) {
    _s3ClientPromise = import('@aws-sdk/client-s3').then(
      ({ S3Client }) =>
        new S3Client({
          region: 'auto',
          endpoint: config.r2.endpoint,
          credentials: {
            accessKeyId: config.r2.accessKeyId,
            secretAccessKey: config.r2.secretAccessKey,
          },
        })
    );
  }
  return _s3ClientPromise;
}

let _bucketEnsured = false;
async function ensureSupabaseAudioBucket() {
  if (!sbAdmin || _bucketEnsured) return !!sbAdmin;
  try {
    const { data: buckets } = await sbAdmin.storage.listBuckets();
    const exists = (buckets || []).some(b => b.name === config.supabaseStorageBucket);
    if (!exists) {
      await sbAdmin.storage.createBucket(config.supabaseStorageBucket, {
        public: true,
        fileSizeLimit: 25 * 1024 * 1024,
      });
    }
    _bucketEnsured = true;
    return true;
  } catch {
    return false;
  }
}

const inflightCacheWrites = new Map();

function sanitizeKey(songId) {
  return String(songId).replace(/[^a-zA-Z0-9_-]/g, '_');
}

async function evictIfOverQuota(incomingBytes = 0) {
  let total = getTotalAudioCacheBytes() + incomingBytes;
  if (total <= config.audioCacheMaxBytes) return;

  const candidates = listLruEvictionCandidates(30);
  for (const c of candidates) {
    if (total <= config.audioCacheMaxBytes * 0.9) break;
    try {
      if (c.storage_kind === 'r2') {
        const s3 = await getS3Client();
        if (s3) {
          const { DeleteObjectCommand } = await import('@aws-sdk/client-s3');
          await s3.send(new DeleteObjectCommand({ Bucket: config.r2.bucket, Key: c.object_key }));
        }
      } else if (c.storage_kind === 'supabase' && sbAdmin) {
        await sbAdmin.storage.from(config.supabaseStorageBucket).remove([c.object_key]);
      } else {
        const fp = path.join(audioDir, c.object_key);
        if (fs.existsSync(fp)) fs.unlinkSync(fp);
      }
      deleteAudioCacheEntry(c.song_id);
      total -= c.size_bytes;
    } catch {}
  }
}

export async function cacheAudioForSong(song, { pinned = 0 } = {}) {
  const songId = String(song?.id || '');
  const upstreamUrl = song?.streamUrl || song?.url;
  if (!songId || !upstreamUrl || upstreamUrl.startsWith('/api/')) return null;
  if (song?.r2AudioUrl) return { song_id: songId, publicUrl: song.r2AudioUrl };

  const existing = getAudioCacheEntry(songId);
  if (existing) {
    if (existing.storage_kind === 'disk') {
      const fp = path.join(audioDir, existing.object_key);
      if (fs.existsSync(fp)) {
        touchAudioCacheEntry(songId);
        return existing;
      }
    } else if (existing.storage_kind === 'r2' || existing.storage_kind === 'supabase') {
      touchAudioCacheEntry(songId);
      return existing;
    }
  }

  if (inflightCacheWrites.has(songId)) {
    return inflightCacheWrites.get(songId);
  }

  const job = (async () => {
    try {
      const res = await fetch(upstreamUrl, { signal: AbortSignal.timeout(20_000) });
      if (!res.ok) return null;
      const contentType = res.headers.get('content-type') || 'audio/mp4';
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 4096) return null;

      await evictIfOverQuota(buf.length);

      const ext = contentType.includes('mpeg') ? 'mp3' : 'm4a';
      const objectKey = `${sanitizeKey(songId)}.${ext}`;

      if (hasR2) {
        const s3 = await getS3Client();
        const { PutObjectCommand } = await import('@aws-sdk/client-s3');
        await s3.send(
          new PutObjectCommand({
            Bucket: config.r2.bucket,
            Key: `audio/${objectKey}`,
            Body: buf,
            ContentType: contentType,
          })
        );
        const publicUrl = config.r2.publicUrl
          ? `${config.r2.publicUrl}/audio/${objectKey}`
          : '';
        recordAudioCacheEntry({
          songId,
          storageKind: 'r2',
          objectKey: `audio/${objectKey}`,
          sizeBytes: buf.length,
          contentType,
          pinned,
        });
        if (publicUrl) markSongPlayed(songId, publicUrl);
        return getAudioCacheEntry(songId);
      }

      if (sbAdmin && (await ensureSupabaseAudioBucket())) {
        const sbPath = `audio/${objectKey}`;
        const { error } = await sbAdmin.storage
          .from(config.supabaseStorageBucket)
          .upload(sbPath, buf, { contentType, upsert: true });
        if (!error) {
          const { data: pub } = sbAdmin.storage
            .from(config.supabaseStorageBucket)
            .getPublicUrl(sbPath);
          const publicUrl = pub?.publicUrl || '';
          recordAudioCacheEntry({
            songId,
            storageKind: 'supabase',
            objectKey: sbPath,
            sizeBytes: buf.length,
            contentType,
            pinned,
          });
          if (publicUrl) markSongPlayed(songId, publicUrl);
          return getAudioCacheEntry(songId);
        }
      }

      if (!config.isServerless) {
        const fp = path.join(audioDir, objectKey);
        fs.writeFileSync(fp, buf);
        recordAudioCacheEntry({
          songId,
          storageKind: 'disk',
          objectKey,
          sizeBytes: buf.length,
          contentType,
          pinned,
        });
        return getAudioCacheEntry(songId);
      }
      return null;
    } catch {
      return null;
    } finally {
      inflightCacheWrites.delete(songId);
    }
  })();

  inflightCacheWrites.set(songId, job);
  return job;
}

export async function streamSongAudio(songId, req, reply) {
  const song = getSongById(songId) || (await fetchSongFromSupabase(songId));

  // On Vercel Serverless (4.5MB response payload limit), redirect directly to cached CDN or upstream URL
  if (config.isServerless) {
    const targetUrl = song?.r2AudioUrl || song?.streamUrl || song?.url;
    if (!targetUrl || targetUrl.startsWith('/api/')) {
      return reply.code(404).send({ error: 'Audio stream unavailable' });
    }
    markSongPlayed(songId);
    return reply.redirect(targetUrl, 302);
  }

  const entry = getAudioCacheEntry(songId);
  const rangeHeader = req.headers.range;

  // 1. Serve from R2
  if (entry?.storage_kind === 'r2' && hasR2) {
    try {
      const s3 = await getS3Client();
      const { GetObjectCommand } = await import('@aws-sdk/client-s3');
      touchAudioCacheEntry(songId);
      markSongPlayed(songId);
      const out = await s3.send(
        new GetObjectCommand({
          Bucket: config.r2.bucket,
          Key: entry.object_key,
          Range: rangeHeader || undefined,
        })
      );
      reply.header('Accept-Ranges', 'bytes');
      reply.header('Content-Type', entry.content_type || 'audio/mp4');
      reply.header('X-Syncy-Audio-Source', 'r2-cache');
      if (out.ContentRange) {
        reply.code(206);
        reply.header('Content-Range', out.ContentRange);
        if (out.ContentLength) reply.header('Content-Length', String(out.ContentLength));
      } else if (out.ContentLength) {
        reply.header('Content-Length', String(out.ContentLength));
      }
      return reply.send(out.Body);
    } catch {}
  }

  // 2. Redirect to Supabase Storage CDN URL if cached there
  if (song?.r2AudioUrl) {
    markSongPlayed(songId);
    return reply.redirect(song.r2AudioUrl, 302);
  }

  // 3. Serve from local disk LRU cache
  if (entry?.storage_kind === 'disk') {
    const fp = path.join(audioDir, entry.object_key);
    if (fs.existsSync(fp)) {
      touchAudioCacheEntry(songId);
      markSongPlayed(songId);
      const stat = fs.statSync(fp);
      const total = stat.size;
      reply.header('Accept-Ranges', 'bytes');
      reply.header('Content-Type', entry.content_type || 'audio/mp4');
      reply.header('X-Syncy-Audio-Source', 'disk-cache');

      if (rangeHeader) {
        const m = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader);
        if (m) {
          const start = parseInt(m[1], 10);
          const end = m[2] ? Math.min(parseInt(m[2], 10), total - 1) : total - 1;
          if (start >= total || start > end) {
            return reply.code(416).header('Content-Range', `bytes */${total}`).send();
          }
          reply.code(206);
          reply.header('Content-Range', `bytes ${start}-${end}/${total}`);
          reply.header('Content-Length', String(end - start + 1));
          return reply.send(fs.createReadStream(fp, { start, end }));
        }
      }
      reply.header('Content-Length', String(total));
      return reply.send(fs.createReadStream(fp));
    }
  }

  // 4. Proxy upstream CDN directly (supports Range) and warm cache in background
  const upstreamUrl = song?.streamUrl || song?.url;
  if (!upstreamUrl || upstreamUrl.startsWith('/api/')) {
    return reply.code(404).send({ error: 'Audio stream unavailable' });
  }

  markSongPlayed(songId);
  cacheAudioForSong(song).catch(() => {});

  try {
    const headers = {};
    if (rangeHeader) headers.Range = rangeHeader;
    const upRes = await fetch(upstreamUrl, {
      headers,
      signal: AbortSignal.timeout(15_000),
    });
    if (!upRes.ok && upRes.status !== 206) {
      return reply.code(502).send({ error: `Upstream audio HTTP ${upRes.status}` });
    }
    reply.code(upRes.status);
    reply.header('Accept-Ranges', 'bytes');
    reply.header('Content-Type', upRes.headers.get('content-type') || 'audio/mp4');
    reply.header('X-Syncy-Audio-Source', 'upstream-proxy');
    const cl = upRes.headers.get('content-length');
    const cr = upRes.headers.get('content-range');
    if (cl) reply.header('Content-Length', cl);
    if (cr) reply.header('Content-Range', cr);
    return reply.send(Readable.fromWeb(upRes.body));
  } catch (err) {
    return reply.code(502).send({ error: err.message });
  }
}

export function getAudioCacheInfo() {
  return {
    backend: hasR2 ? 'cloudflare-r2' : sbAdmin ? 'supabase-storage' : 'local-disk',
    maxBytes: config.audioCacheMaxBytes,
    usedBytes: getTotalAudioCacheBytes(),
  };
}
