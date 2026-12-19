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
      } else if (item.op === 'like_add') {
        const ok =
          (await apiLibraryMutate('/api/library/like', 'POST', { song: item.payload })) ||
          (await upsertCloudLiked(uid, item.payload));
        if (!ok) remaining.push(item);
      } else if (item.op === 'like_del') {
        const ok =
          (await apiLibraryMutate(`/api/library/like/${encodeURIComponent(item.payload.id)}`, 'DELETE')) ||
          (await deleteCloudLiked(uid, item.payload.id));
        if (!ok) remaining.push(item);
      } else if (item.op === 'pl_create') {
        let ok = await apiLibraryMutate('/api/library/playlists', 'POST', { playlist: item.payload });
        if (!ok) {
          ok = await createCloudPlaylist(uid, item.payload);
          if (ok && Array.isArray(item.payload.songs)) {
            for (let i = 0; i < item.payload.songs.length; i++) {
              await insertTrackToUserPlaylist(item.payload.id, item.payload.songs[i], i);
            }
          }
        }
        if (!ok) remaining.push(item);
      } else if (item.op === 'pl_delete') {
        const ok =
          (await apiLibraryMutate(`/api/library/playlists/${encodeURIComponent(item.payload.id)}`, 'DELETE')) ||
          (await deleteCloudPlaylist(uid, item.payload.id));
        if (!ok) remaining.push(item);
      } else if (item.op === 'pl_rename') {
        const ok =
          (await apiLibraryMutate(`/api/library/playlists/${encodeURIComponent(item.payload.id)}`, 'PATCH', {
            name: item.payload.name,
          })) || (await renameCloudPlaylist(uid, item.payload.id, item.payload.name));
        if (!ok) remaining.push(item);
      } else if (item.op === 'pl_track_add') {
        const ok =
          (await apiLibraryMutate(
            `/api/library/playlists/${encodeURIComponent(item.payload.pid)}/tracks`,
            'POST',
            { song: item.payload.song, position: item.payload.pos }
          )) || (await insertTrackToUserPlaylist(item.payload.pid, item.payload.song, item.payload.pos));
        if (!ok) remaining.push(item);
      } else if (item.op === 'pl_track_del') {
        const ok =
          (await apiLibraryMutate(
            `/api/library/playlists/${encodeURIComponent(item.payload.pid)}/tracks/${encodeURIComponent(item.payload.songId)}`,
            'DELETE'
          )) || (await removeTrackFromCloudPlaylist(item.payload.pid, item.payload.songId));
        if (!ok) remaining.push(item);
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

async function pullAccountLibrary(uid) {
  // Always prefer authenticated server API (/api/library backed by Supabase sbAdmin)
  try {
    const token = await getApiAuthToken();
    if (token) {
      const res = await fetch(`${API_BASE}/api/library`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(6000),
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.synced || Array.isArray(data?.playlists)) return data;
      }
    }
  } catch {}

  // Fallback directly to browser Supabase client
  const [cloudLiked, cloudPlaylists] = await Promise.all([
    fetchCloudLiked(uid),
    fetchCloudPlaylists(uid),
  ]);
  if (Array.isArray(cloudLiked) || Array.isArray(cloudPlaylists)) {
    return {
      liked: Array.isArray(cloudLiked) ? cloudLiked : [],
      playlists: Array.isArray(cloudPlaylists) ? cloudPlaylists : [],
      synced: true,
    };
  }
  return null;
}

async function apiLibraryMutate(path, method, body) {
  try {
    const token = await getApiAuthToken();
    if (!token) return false;
    const res = await fetch(`${API_BASE}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return false;
    const d = await res.json().catch(() => ({ ok: true }));
    return d?.ok !== false;
  } catch {
    return false;
  }
}

async function runCloudMutation(uid, op, payload) {
  if (!get(isOnline)) {
    enqueueOutbox(uid, op, payload);
    return false;
  }
  let ok = false;
  if (op === 'like_add') {
    ok =
      (await apiLibraryMutate('/api/library/like', 'POST', { song: payload })) ||
      (await upsertCloudLiked(uid, payload));
  } else if (op === 'like_del') {
    ok =
      (await apiLibraryMutate(`/api/library/like/${encodeURIComponent(payload.id)}`, 'DELETE')) ||
      (await deleteCloudLiked(uid, payload.id));
  } else if (op === 'pl_create') {
    ok = await apiLibraryMutate('/api/library/playlists', 'POST', { playlist: payload });
    if (!ok) {
      ok = await createCloudPlaylist(uid, payload);
      if (ok && Array.isArray(payload.songs)) {
        for (let i = 0; i < payload.songs.length; i++) {
          await insertTrackToUserPlaylist(payload.id, payload.songs[i], i);
        }
      }
    }
  } else if (op === 'pl_delete') {
    ok =
      (await apiLibraryMutate(`/api/library/playlists/${encodeURIComponent(payload.id)}`, 'DELETE')) ||
      (await deleteCloudPlaylist(uid, payload.id));
  } else if (op === 'pl_rename') {
    ok =
      (await apiLibraryMutate(`/api/library/playlists/${encodeURIComponent(payload.id)}`, 'PATCH', {
        name: payload.name,
      })) || (await renameCloudPlaylist(uid, payload.id, payload.name));
  } else if (op === 'pl_track_add') {
    ok =
      (await apiLibraryMutate(
        `/api/library/playlists/${encodeURIComponent(payload.pid)}/tracks`,
        'POST',
        { song: payload.song, position: payload.pos }
      )) || (await insertTrackToUserPlaylist(payload.pid, payload.song, payload.pos));
  } else if (op === 'pl_track_del') {
    ok =
      (await apiLibraryMutate(
        `/api/library/playlists/${encodeURIComponent(payload.pid)}/tracks/${encodeURIComponent(payload.songId)}`,
        'DELETE'
      )) || (await removeTrackFromCloudPlaylist(payload.pid, payload.songId));
  }
  if (!ok) enqueueOutbox(uid, op, payload);
  return ok;
}

let _rtChannel = null;
let _focusListenerBound = false;
let _activeLibUid = null;
let _syncingLib = false;

export async function refreshCloudLibrary(uid = get(user)?.id) {
  if (!uid || !get(isOnline) || _syncingLib) return;
  _syncingLib = true;
  try {
    // Push any queued offline mutations FIRST so cloud never overwrites fresh local edits
    await flushOfflineOutbox(uid);
    const pendingOutbox = lget(key(uid, 'outbox'), []);
    if (Array.isArray(pendingOutbox) && pendingOutbox.length > 0) return;

    const cloud = await pullAccountLibrary(uid);
    if (!cloud) return;

    const pinnedMap = new Map((get(playlists) || []).map(p => [String(p.id), !!p.pinned]));
    const nextLiked = Array.isArray(cloud.liked) ? cloud.liked : [];
    const nextPls = (Array.isArray(cloud.playlists) ? cloud.playlists : [])
      .map(p => ({ ...p, pinned: pinnedMap.get(String(p.id)) || false }))
      .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.createdAt || 0) - (a.createdAt || 0));

    liked.set(nextLiked);
    lset(key(uid, 'liked'), nextLiked);
    playlists.set(nextPls);
    lset(key(uid, 'playlists'), nextPls);
  } catch {}
  finally {
    _syncingLib = false;
  }
}

function bindLibraryRealtime(uid) {
  if (typeof window === 'undefined') return;
  if (!_focusListenerBound) {
    _focusListenerBound = true;
    window.addEventListener('focus', () => refreshCloudLibrary());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') refreshCloudLibrary();
    });
  }
  if (_activeLibUid === uid && _rtChannel) return;
  _activeLibUid = uid;
  try {
    if (_rtChannel) {
      sb.removeChannel(_rtChannel);
      _rtChannel = null;
    }
    _rtChannel = sb
      .channel(`syncy-lib-${uid}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'liked_songs', filter: `user_id=eq.${uid}` }, () => {
        refreshCloudLibrary(uid);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'playlists', filter: `user_id=eq.${uid}` }, () => {
        refreshCloudLibrary(uid);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'playlist_tracks' }, () => {
        refreshCloudLibrary(uid);
      })
      .subscribe();
  } catch {}
}

export async function initLibrary(uid) {
  if (!uid) return;
  const localLiked = lget(key(uid, 'liked'), []);
  const localPlaylists = lget(key(uid, 'playlists'), []);
  const localDownloads = lget(key(uid, 'downloads'), {});
  const localRecent = lget(key(uid, 'recent'), []);

  // Show cached library instantaneously for offline UX, then reconcile with account cloud DB
  liked.set(localLiked);
  playlists.set(localPlaylists);
  downloads.set(localDownloads);
  recentPlayed.set(localRecent);

  bindLibraryRealtime(uid);

  if (!get(isOnline)) return;

  try {
    await flushOfflineOutbox(uid);
    const cloud = await pullAccountLibrary(uid);
    if (!cloud) return;

    const cloudLiked = Array.isArray(cloud.liked) ? cloud.liked : [];
    const cloudPls = Array.isArray(cloud.playlists) ? cloud.playlists : [];

    // One-time migration if this device had local items created before cloud sync existed
    const seenLikeIds = new Set(cloudLiked.map(s => String(s.id)));
    const missingLocalLikes = localLiked.filter(s => s?.id && !seenLikeIds.has(String(s.id)));
    const migratedFlag = lget(key(uid, 'migrated_v8'), false);
    if (!migratedFlag && (missingLocalLikes.length > 0 || localPlaylists.length > 0)) {
      const cloudPlIds = new Set(cloudPls.map(p => String(p.id)));
      for (const s of missingLocalLikes) await runCloudMutation(uid, 'like_add', s);
      for (const lp of localPlaylists) {
        if (lp?.id && !cloudPlIds.has(String(lp.id))) {
          await runCloudMutation(uid, 'pl_create', lp);
        }
      }
      lset(key(uid, 'migrated_v8'), true);
      const after = await pullAccountLibrary(uid);
      if (after) {
        liked.set(after.liked || []);
        lset(key(uid, 'liked'), after.liked || []);
        const pinnedMap = new Map(localPlaylists.map(p => [String(p.id), !!p.pinned]));
        const sortedPls = (after.playlists || [])
          .map(p => ({ ...p, pinned: pinnedMap.get(String(p.id)) || false }))
          .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.createdAt || 0) - (a.createdAt || 0));
        playlists.set(sortedPls);
        lset(key(uid, 'playlists'), sortedPls);
        return;
      }
    }

    // Cloud account is strictly authoritative across all devices
    const pinnedMap = new Map(localPlaylists.map(p => [String(p.id), !!p.pinned]));
    const sortedPls = cloudPls
      .map(p => ({ ...p, pinned: pinnedMap.get(String(p.id)) || false }))
      .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.createdAt || 0) - (a.createdAt || 0));

    liked.set(cloudLiked);
    lset(key(uid, 'liked'), cloudLiked);
    playlists.set(sortedPls);
    lset(key(uid, 'playlists'), sortedPls);
    lset(key(uid, 'migrated_v8'), true);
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
  runCloudMutation(uid, isNowLiked ? 'like_add' : 'like_del', isNowLiked ? clean : { id: clean.id });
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
  runCloudMutation(uid, 'pl_create', pl);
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
  await runCloudMutation(uid, 'pl_create', pl);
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
  runCloudMutation(uid, 'pl_delete', { id });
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
  runCloudMutation(uid, 'pl_rename', { id, name: cleanName });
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
    await runCloudMutation(uid, 'pl_track_add', { pid, song: clean, pos: nextPos });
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
  runCloudMutation(uid, 'pl_track_del', { pid, songId });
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
