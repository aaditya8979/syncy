/**
 * app.js — Auth state, navigation, library (playlists / liked / downloads / recent), toast
 * Per-user localStorage cache + automatic Supabase Cloud Sync across devices
 */
import { writable, derived, get } from 'svelte/store';
import { Network } from '@capacitor/network';
import { playNow } from '$lib/stores/player.js';
import { getSongDetails, API_BASE } from '$lib/services/musicApi.js';
import { getSyncySessionToken } from '$lib/services/faceAuth.js';
import {
  saveOfflineTrack,
  resolveOfflinePlaybackUrl,
  deleteOfflineTrack,
} from '$lib/services/offlineStorage.js';
import {
  fetchCloudLiked,
  upsertCloudLiked,
  deleteCloudLiked,
  fetchCloudPlaylists,
  createCloudPlaylist,
  deleteCloudPlaylist,
  renameCloudPlaylist,
  insertTrackToUserPlaylist,
  removeTrackFromCloudPlaylist,
  sb,
} from '$lib/services/supabase.js';

// ─── Auth ─────────────────────────────────────────────────────────────────────
export const user = writable(null);
export const authLoading = writable(true);
export const isOnline = writable(typeof navigator !== 'undefined' ? navigator.onLine : true);

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => isOnline.set(true));
  window.addEventListener('offline', () => isOnline.set(false));
  Network.getStatus().then(s => isOnline.set(!!s.connected)).catch(() => {});
  Network.addListener('networkStatusChange', s => isOnline.set(!!s.connected)).catch(() => {});
}

// ─── Navigation / Routing (Browser History API + LIFO Stack) ───────────────────
function normalizeView(v) {
  if (!v || !v.page) return { page: 'home', id: null, type: null };
  return {
    page: String(v.page),
    id: v.id != null && v.id !== '' ? String(v.id) : null,
    type: v.type != null && v.type !== '' ? String(v.type) : null,
  };
}

function sameView(a, b) {
  const na = normalizeView(a);
  const nb = normalizeView(b);
  return na.page === nb.page && na.id === nb.id && na.type === nb.type;
}

export const currentView = writable({ page: 'home', id: null, type: null });
export const viewHistory = writable([]);

let _navStack = [{ page: 'home', id: null, type: null }];
let _navIdx = 0;
let _navInitialized = false;
let _popListenerBound = false;
let _pendingBackIdx = null;
let _backFallbackTimer = null;

function syncStoresFromStack() {
  const cur = _navStack[_navIdx] || { page: 'home', id: null, type: null };
  viewHistory.set(_navStack.slice(0, _navIdx));
  currentView.set(cur);
}

function handlePopState(e) {
  clearTimeout(_backFallbackTimer);
  _backFallbackTimer = null;
  _pendingBackIdx = null;

  const st = e?.state;
  if (st && st.syncy && st.view) {
    const view = normalizeView(st.view);
    const idx = typeof st.idx === 'number' ? st.idx : -1;
    if (idx >= 0 && idx < _navStack.length) {
      _navStack[idx] = view;
      _navIdx = idx;
    } else {
      _navStack = [view];
      _navIdx = 0;
    }
    syncStoresFromStack();
    return;
  }

  if (_navIdx > 0) {
    _navIdx -= 1;
    syncStoresFromStack();
  }
}

export function initNavigation(initialView = { page: 'home', id: null, type: null }) {
  clearTimeout(_backFallbackTimer);
  _backFallbackTimer = null;
  _pendingBackIdx = null;

  const boot = normalizeView(initialView);
  _navStack = [boot];
  _navIdx = 0;
  _navInitialized = true;
  syncStoresFromStack();

  if (typeof window !== 'undefined') {
    if (!_popListenerBound) {
      window.addEventListener('popstate', handlePopState);
      _popListenerBound = true;
    }
    try {
      window.history.replaceState({ syncy: true, idx: 0, view: boot }, '');
    } catch {}
  }
}

if (typeof window !== 'undefined' && !_popListenerBound) {
  window.addEventListener('popstate', handlePopState);
  _popListenerBound = true;
}

let _viewScrolls = new Map();
export function saveViewScroll(view, top = 0) {
  if (!view?.page) return;
  const k = `${view.page}|${view.id || ''}|${view.type || ''}`;
  _viewScrolls.set(k, Math.max(0, Number(top) || 0));
}
export function getViewScroll(view) {
  if (!view?.page) return 0;
  const k = `${view.page}|${view.id || ''}|${view.type || ''}`;
  return _viewScrolls.get(k) || 0;
}

export function canNavigateBack() {
  const cur = get(currentView);
  return (_pendingBackIdx !== null ? _pendingBackIdx : _navIdx) > 0 || cur.page !== 'home';
}

export const page = {
  subscribe: derived(currentView, $v => $v.page).subscribe,
  set: (p) => {
    navigateTo(p, null, null);
  },
  update: (fn) => {
    const cur = get(currentView);
    const nxtPage = fn(cur.page);
    navigateTo(nxtPage, null, null);
  },
};

export function navigateTo(pg, id = null, type = null, { replace = false } = {}) {
  clearTimeout(_backFallbackTimer);
  _backFallbackTimer = null;
  _pendingBackIdx = null;

  const next = normalizeView({ page: pg, id, type });
  const cur = _navStack[_navIdx] || get(currentView);
  if (sameView(cur, next)) return;

  if (!_navInitialized && typeof window !== 'undefined') {
    _navInitialized = true;
    _navStack = [normalizeView(cur)];
    _navIdx = 0;
    try {
      window.history.replaceState({ syncy: true, idx: 0, view: _navStack[0] }, '');
    } catch {}
  }

  if (replace) {
    _navStack[_navIdx] = next;
    syncStoresFromStack();
    if (typeof window !== 'undefined') {
      try {
        window.history.replaceState({ syncy: true, idx: _navIdx, view: next }, '');
      } catch {}
    }
    return;
  }

  _navStack = [..._navStack.slice(0, _navIdx + 1), next];
  _navIdx = _navStack.length - 1;
  syncStoresFromStack();

  if (typeof window !== 'undefined') {
    try {
      window.history.pushState({ syncy: true, idx: _navIdx, view: next }, '');
    } catch {}
  }
}

export function navigateBack() {
  const effectiveIdx = _pendingBackIdx !== null ? _pendingBackIdx : _navIdx;
  if (effectiveIdx > 0) {
    const targetIdx = effectiveIdx - 1;
    if (typeof window !== 'undefined' && window.history && typeof window.history.back === 'function') {
      _pendingBackIdx = targetIdx;
      clearTimeout(_backFallbackTimer);
      _backFallbackTimer = setTimeout(() => {
        if (_pendingBackIdx !== null) {
          _navIdx = Math.max(0, _pendingBackIdx);
          _pendingBackIdx = null;
          syncStoresFromStack();
        }
      }, 150);
      window.history.back();
      return;
    }
    _navIdx = targetIdx;
    syncStoresFromStack();
    return;
  }

  const cur = normalizeView(get(currentView));
  if (cur.page === 'library' && (cur.id || (cur.type && cur.type !== 'playlists'))) {
    navigateTo('library', null, null);
  } else if (cur.page === 'room') {
    navigateTo('rooms', null, null);
  } else if (cur.page !== 'home') {
    navigateTo('home', null, null);
  }
}

// ─── Toast ────────────────────────────────────────────────────────────────────
export const toast = writable('');
let _toastTimer;
export function showToast(msg) {
  toast.set(msg);
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => toast.set(''), 2600);
}

// ─── localStorage helpers ─────────────────────────────────────────────────────
const key = (uid, k) => `syncy:${uid}:${k}`;
const lget = (k, fb) => {
  try {
    return JSON.parse(localStorage.getItem(k) ?? 'null') ?? fb;
  } catch {
    return fb;
  }
};
const lset = (k, v) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch (e) {
    console.error('[Syncy/lset] localStorage write failed:', e.message);
    try {
      showToast('Storage full — some data may not persist');
    } catch {}
  }
};

// Strip API bloat, keep only what the app needs
export function sanitizeSong(song) {
  const cover = song.coverUrl || song.art || '';
  return {
    id: String(song.id ?? ''),
    title: song.title ?? 'Unknown',
    artist: song.artist ?? 'Unknown Artist',
    album: song.album ?? '',
    albumId: song.albumId ? String(song.albumId) : '',
    coverUrl: cover,
    duration: song.duration ?? 0,
    url: song.url ?? '',
    urls: song.urls || undefined,
    source: song.source ?? 'jiosaavn',
  };
}

// ─── Library stores & Offline Outbox ──────────────────────────────────────────
export const liked = writable([]);
export const playlists = writable([]);
export const downloads = writable({}); // { [songId]: Song & { cachedAt: number } }
export const recentPlayed = writable([]);

export async function getApiAuthToken() {
  const syncyTok = getSyncySessionToken();
  if (syncyTok) return syncyTok;
  try {
    if (sb) {
      const { data } = await sb.auth.getSession();
      if (data?.session?.access_token) return data.session.access_token;
    }
  } catch {}
  return null;
}

function enqueueOutbox(uid, op, payload) {
  if (!uid) return;
  const list = lget(key(uid, 'outbox'), []);
  list.push({ op, payload, ts: Date.now() });
  lset(key(uid, 'outbox'), list.slice(-150));
}

export async function flushOfflineOutbox(uid = get(user)?.id) {
  if (!uid || !get(isOnline)) return;
  const list = lget(key(uid, 'outbox'), []);
  if (!Array.isArray(list) || list.length === 0) return;

  const remaining = [];
  const token = await getApiAuthToken();
  let syncyPushed = false;

  for (const item of list) {
    try {
      if (item.op === 'play_event') {
        if (!token) continue;
        const res = await fetch(`${API_BASE}/api/analytics/play`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify(item.payload),
        });
        if (!res.ok) remaining.push(item);
      } else if (getSyncySessionToken()) {
        if (!syncyPushed) {
          await pushSyncyServerLibrary();
          syncyPushed = true;
        }
      } else {
        if (item.op === 'like_add') await upsertCloudLiked(uid, item.payload);
        else if (item.op === 'like_del') await deleteCloudLiked(uid, item.payload.id);
        else if (item.op === 'pl_create') await createCloudPlaylist(uid, item.payload);
        else if (item.op === 'pl_delete') await deleteCloudPlaylist(uid, item.payload.id);
        else if (item.op === 'pl_rename') await renameCloudPlaylist(uid, item.payload.id, item.payload.name);
        else if (item.op === 'pl_track_add') await insertTrackToUserPlaylist(item.payload.pid, item.payload.song, item.payload.pos);
        else if (item.op === 'pl_track_del') await removeTrackFromCloudPlaylist(item.payload.pid, item.payload.songId);
      }
    } catch {
      remaining.push(item);
    }
  }
  lset(key(uid, 'outbox'), remaining);
}

if (typeof window !== 'undefined') {
  isOnline.subscribe((online) => {
    if (online) flushOfflineOutbox().catch(() => {});
  });
}

export async function reportPlayTelemetry(event) {
  const uid = get(user)?.id;
  if (!uid || !event?.songId) return;
  if (!get(isOnline)) {
    enqueueOutbox(uid, 'play_event', event);
    return;
  }
  try {
    const token = await getApiAuthToken();
    if (!token) return;
    const res = await fetch(`${API_BASE}/api/analytics/play`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(event),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) enqueueOutbox(uid, 'play_event', event);
  } catch {
    enqueueOutbox(uid, 'play_event', event);
  }
}

async function pullSyncyServerLibrary() {
  const token = getSyncySessionToken();
  if (!token) return null;
  try {
    const res = await fetch(`${API_BASE}/api/library`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(4000),
    });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

function pushSyncyServerLibrary() {
  const token = getSyncySessionToken();
  if (!token) return;
  fetch(`${API_BASE}/api/library`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ liked: get(liked), playlists: get(playlists) }),
  }).catch(() => {});
}

export async function initLibrary(uid) {
  const localLiked = lget(key(uid, 'liked'), []);
  const localPlaylists = lget(key(uid, 'playlists'), []);
  const localDownloads = lget(key(uid, 'downloads'), {});
  const localRecent = lget(key(uid, 'recent'), []);

  liked.set(localLiked);
  playlists.set(localPlaylists);
  downloads.set(localDownloads);
  recentPlayed.set(localRecent);

  // Pull & merge cloud library (Supabase OR Syncy Server fallback)
  try {
    const token = getSyncySessionToken();
    const serverLib = token ? await pullSyncyServerLibrary() : null;
    const [cloudLiked, cloudPlaylists] = serverLib
      ? [serverLib.liked || [], serverLib.playlists || []]
      : await Promise.all([fetchCloudLiked(uid), fetchCloudPlaylists(uid)]);

    if (Array.isArray(cloudLiked)) {
      const seen = new Set(cloudLiked.map(s => String(s.id)));
      const missingLocal = localLiked.filter(s => !seen.has(String(s.id)));
      if (!token) {
        for (const s of missingLocal) upsertCloudLiked(uid, s);
      }
      const mergedLiked = [...cloudLiked, ...missingLocal];
      liked.set(mergedLiked);
      lset(key(uid, 'liked'), mergedLiked);
    }

    if (Array.isArray(cloudPlaylists)) {
      const byId = new Map(cloudPlaylists.map(p => [p.id, p]));
      for (const lp of localPlaylists) {
        if (!byId.has(lp.id)) {
          byId.set(lp.id, lp);
          if (!token) {
            createCloudPlaylist(uid, lp).then(ok => {
              if (ok) lp.songs?.forEach((s, idx) => insertTrackToUserPlaylist(lp.id, s, idx));
            });
          }
        }
      }
      const mergedPls = [...byId.values()].sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.createdAt || 0) - (a.createdAt || 0));
      playlists.set(mergedPls);
      lset(key(uid, 'playlists'), mergedPls);
    }

    if (token) pushSyncyServerLibrary();
    await flushOfflineOutbox(uid);
  } catch {}
}

export function recordRecentPlay(song) {
  const uid = get(user)?.id;
  if (!uid || !song?.id) return;
  const clean = sanitizeSong(song);
  recentPlayed.update(list => {
    const next = [clean, ...list.filter(s => String(s.id) !== String(clean.id))].slice(0, 12);
    lset(key(uid, 'recent'), next);
    return next;
  });
}

// ─── Liked songs ──────────────────────────────────────────────────────────────
export function toggleLike(song) {
  const uid = get(user)?.id;
  if (!uid) return;
  const clean = sanitizeSong(song);
  let isNowLiked = false;
  liked.update(l => {
    const exists = l.find(s => String(s.id) === String(clean.id));
    isNowLiked = !exists;
    const next = exists
      ? l.filter(s => String(s.id) !== String(clean.id))
      : [clean, ...l];
    lset(key(uid, 'liked'), next);
    return next;
  });
  if (!get(isOnline)) {
    enqueueOutbox(uid, isNowLiked ? 'like_add' : 'like_del', isNowLiked ? clean : { id: clean.id });
    return;
  }
  if (getSyncySessionToken()) pushSyncyServerLibrary();
  else if (isNowLiked) upsertCloudLiked(uid, clean);
  else deleteCloudLiked(uid, clean.id);
}

export const isLiked = songId => get(liked).some(s => String(s.id) === String(songId));

// ─── Playlists ────────────────────────────────────────────────────────────────
export function createPlaylist(name) {
  const uid = get(user)?.id;
  if (!uid || !name.trim()) return null;
  const pl = { id: crypto.randomUUID(), name: name.trim(), songs: [], pinned: false, createdAt: Date.now() };
  playlists.update(ps => {
    const n = [pl, ...ps].sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.createdAt || 0) - (a.createdAt || 0));
    lset(key(uid, 'playlists'), n);
    return n;
  });
  if (!get(isOnline)) enqueueOutbox(uid, 'pl_create', pl);
  else if (getSyncySessionToken()) pushSyncyServerLibrary();
  else createCloudPlaylist(uid, pl);
  return pl.id;
}

export async function saveCollectionAsPlaylist(name, songsList = []) {
  const uid = get(user)?.id;
  if (!uid || !name?.trim() || !Array.isArray(songsList) || songsList.length === 0) return null;
  const cleanSongs = [];
  const seen = new Set();
  for (const s of songsList) {
    if (!s?.id || seen.has(String(s.id))) continue;
    seen.add(String(s.id));
    cleanSongs.push(sanitizeSong(s));
  }
  const pl = {
    id: crypto.randomUUID(),
    name: name.trim(),
    songs: cleanSongs,
    pinned: false,
    createdAt: Date.now(),
  };
  playlists.update(ps => {
    const n = [pl, ...ps].sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.createdAt || 0) - (a.createdAt || 0));
    lset(key(uid, 'playlists'), n);
    return n;
  });
  if (!get(isOnline)) {
    enqueueOutbox(uid, 'pl_create', pl);
  } else if (getSyncySessionToken()) {
    pushSyncyServerLibrary();
  } else {
    const ok = await createCloudPlaylist(uid, pl);
    if (ok) {
      for (let i = 0; i < cleanSongs.length; i++) {
        await insertTrackToUserPlaylist(pl.id, cleanSongs[i], i);
      }
    }
  }
  return pl.id;
}

export function deletePlaylist(id) {
  const uid = get(user)?.id;
  if (!uid) return;
  playlists.update(ps => {
    const n = ps.filter(p => p.id !== id);
    lset(key(uid, 'playlists'), n);
    return n;
  });
  if (!get(isOnline)) enqueueOutbox(uid, 'pl_delete', { id });
  else if (getSyncySessionToken()) pushSyncyServerLibrary();
  else deleteCloudPlaylist(uid, id);
}

export function renamePlaylist(id, name) {
  const uid = get(user)?.id;
  if (!uid || !name?.trim()) return;
  const cleanName = name.trim();
  playlists.update(ps => {
    const n = ps.map(p => (p.id === id ? { ...p, name: cleanName } : p));
    lset(key(uid, 'playlists'), n);
    return n;
  });
  if (!get(isOnline)) enqueueOutbox(uid, 'pl_rename', { id, name: cleanName });
  else if (getSyncySessionToken()) pushSyncyServerLibrary();
  else renameCloudPlaylist(uid, id, cleanName);
}

export function togglePinPlaylist(id) {
  const uid = get(user)?.id;
  if (!uid) return;
  playlists.update(ps => {
    const n = ps
      .map(p => (p.id === id ? { ...p, pinned: !p.pinned } : p))
      .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.createdAt || 0) - (a.createdAt || 0));
    lset(key(uid, 'playlists'), n);
    return n;
  });
  if (getSyncySessionToken() && get(isOnline)) pushSyncyServerLibrary();
}

export async function addSongToPlaylist(pid, song) {
  const uid = get(user)?.id;
  if (!uid) return false;

  // Resolve full details if URL is missing
  let targetSong = song;
  if (!song.url && song.id) {
    const full = await getSongDetails(song.id);
    if (full) targetSong = full;
  }

  const clean = sanitizeSong(targetSong);
  let wasAdded = false;
  let nextPos = 0;

  playlists.update(ps => {
    const n = ps.map(p => {
      if (p.id !== pid) return p;
      if (p.songs.find(s => String(s.id) === String(clean.id))) return p;
      wasAdded = true;
      nextPos = p.songs.length;
      return { ...p, songs: [...p.songs, clean] };
    });
    if (wasAdded) lset(key(uid, 'playlists'), n);
    return n;
  });

  if (wasAdded) {
    if (!get(isOnline)) enqueueOutbox(uid, 'pl_track_add', { pid, song: clean, pos: nextPos });
    else if (getSyncySessionToken()) pushSyncyServerLibrary();
    else insertTrackToUserPlaylist(pid, clean, nextPos);
  }
  return wasAdded;
}

export function removeSongFromPlaylist(pid, songId) {
  const uid = get(user)?.id;
  if (!uid) return;
  playlists.update(ps => {
    const n = ps.map(p =>
      p.id !== pid ? p : { ...p, songs: p.songs.filter(s => String(s.id) !== String(songId)) }
    );
    lset(key(uid, 'playlists'), n);
    return n;
  });
  if (!get(isOnline)) enqueueOutbox(uid, 'pl_track_del', { pid, songId });
  else if (getSyncySessionToken()) pushSyncyServerLibrary();
  else removeTrackFromCloudPlaylist(pid, songId);
}

// ─── Downloads / offline ──────────────────────────────────────────────────────
export async function downloadTrack(song) {
  const uid = get(user)?.id;
  if (!uid) return;
  const clean = sanitizeSong(song);
  if (!clean.url) {
    const full = await getSongDetails(clean.id);
    if (full?.url) clean.url = full.url;
  }
  if (!clean.url) {
    showToast('No playable stream to download');
    return;
  }

  showToast(`Downloading "${clean.title}"...`);
  try {
    const res = await fetch(clean.url);
    if (!res.ok) throw new Error('Download failed');
    const blob = await res.blob();
    const meta = await saveOfflineTrack(clean, blob);

    downloads.update(d => {
      const n = {
        ...d,
        [clean.id]: {
          ...clean,
          ...meta,
          cachedAt: Date.now(),
        },
      };
      lset(key(uid, 'downloads'), n);
      return n;
    });
    showToast(`Saved "${clean.title}" offline`);
  } catch (e) {
    showToast(`Failed to download: ${e.message}`);
  }
}

export async function removeDownload(songId) {
  const uid = get(user)?.id;
  if (!uid) return;
  try {
    const existing = get(downloads)?.[songId] || null;
    await deleteOfflineTrack(songId, existing);
    downloads.update(d => {
      const n = { ...d };
      delete n[songId];
      lset(key(uid, 'downloads'), n);
      return n;
    });
    showToast('Removed from offline cache');
  } catch (e) {
    console.warn('Failed to delete offline track', e);
  }
}

export async function playDownload(song) {
  try {
    const record = get(downloads)?.[song.id] || song;
    const offlineUrl = await resolveOfflinePlaybackUrl(song, record);
    if (offlineUrl) {
      playNow({ ...song, url: offlineUrl });
    } else {
      playNow(song);
    }
  } catch {
    playNow(song);
  }
}

// ─── Share ────────────────────────────────────────────────────────────────────
export function shareItem(id, type = 'track') {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://syncy-tau.vercel.app';
  const url = `${origin}/?${type}=${encodeURIComponent(id)}`;
  if (navigator.share) {
    navigator.share({ title: 'Syncy', url }).catch(() => {});
    showToast('Shared!');
  } else {
    navigator.clipboard
      ?.writeText(url)
      .then(() => showToast('Link copied!'))
      .catch(() => showToast('Could not copy link'));
  }
}
