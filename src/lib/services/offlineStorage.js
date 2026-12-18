/**
 * offlineStorage.js — Unified Permanent Offline Audio Storage
 *
 * - On Capacitor Native (iOS / Android): writes audio binaries directly to
 *   physical device storage (`Directory.Data/syncy_tracks/<id>.m4a`) via
 *   @capacitor/filesystem and resolves native file URLs with convertFileSrc().
 *   Never evicted by browser cache clearing.
 * - On Web / PWA: stores Blobs in IndexedDB via idb-keyval and requests
 *   navigator.storage.persist() for durable offline playback.
 */
import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { set as idbSet, get as idbGet, del as idbDel } from 'idb-keyval';

const NATIVE_DIR = 'syncy_tracks';

function sanitizeId(songId) {
  return String(songId).replace(/[^a-zA-Z0-9_-]/g, '_');
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = String(reader.result || '');
      const comma = res.indexOf(',');
      resolve(comma >= 0 ? res.slice(comma + 1) : res);
    };
    reader.onerror = () => reject(reader.error || new Error('Base64 conversion failed'));
    reader.readAsDataURL(blob);
  });
}

const activeBlobRing = []; // keeps last 4 blob URLs alive so dual-deck crossfades never drop audio
const MAX_ACTIVE_BLOBS = 4;

export function isNativeMobile() {
  return Capacitor.isNativePlatform();
}

export async function saveOfflineTrack(song, blob) {
  const safeId = sanitizeId(song.id);
  const ext = blob.type?.includes('mpeg') ? 'mp3' : 'm4a';
  const relPath = `${NATIVE_DIR}/${safeId}.${ext}`;

  if (isNativeMobile()) {
    try {
      await Filesystem.mkdir({ path: NATIVE_DIR, directory: Directory.Data, recursive: true });
    } catch {}
    const data = await blobToBase64(blob);
    const written = await Filesystem.writeFile({
      path: relPath,
      data,
      directory: Directory.Data,
    });
    return {
      storageKind: 'native-fs',
      nativePath: relPath,
      nativeUri: written.uri,
      sizeBytes: blob.size,
    };
  }

  // Web / PWA: request persistent storage so OS avoids evicting offline songs
  try {
    if (navigator.storage?.persist) {
      await navigator.storage.persist();
    }
  } catch {}

  await idbSet(`audio_blob_${song.id}`, blob);
  return {
    storageKind: 'indexeddb',
    sizeBytes: blob.size,
  };
}

export async function resolveOfflinePlaybackUrl(song, downloadRecord = null) {
  if (isNativeMobile() && downloadRecord?.nativePath) {
    try {
      const stat = await Filesystem.getUri({
        path: downloadRecord.nativePath,
        directory: Directory.Data,
      });
      if (stat?.uri) return Capacitor.convertFileSrc(stat.uri);
    } catch {}
  }

  try {
    const blob = await idbGet(`audio_blob_${song.id}`);
    if (blob) {
      const url = URL.createObjectURL(blob);
      activeBlobRing.push(url);
      if (activeBlobRing.length > MAX_ACTIVE_BLOBS) {
        const oldest = activeBlobRing.shift();
        try {
          URL.revokeObjectURL(oldest);
        } catch {}
      }
      return url;
    }
  } catch {}

  return null;
}

export async function deleteOfflineTrack(songId, downloadRecord = null) {
  if (isNativeMobile() && downloadRecord?.nativePath) {
    try {
      await Filesystem.deleteFile({
        path: downloadRecord.nativePath,
        directory: Directory.Data,
      });
    } catch {}
  }
  try {
    await idbDel(`audio_blob_${songId}`);
  } catch {}
}

