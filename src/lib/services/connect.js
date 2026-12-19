/**
 * Syncy Connect — Triple-Redundant Cross-Device Companion & Remote Playback Engine.
 *
 * Transports (layered automatically with cmdId deduplication):
 *   1. Local BroadcastChannel (0ms latency between same-browser / PWA windows)
 *   2. Supabase Realtime WebSocket Broadcast + Presence (~40ms cross-device)
 *   3. HTTPS Server Relay (/api/connect/heartbeat & /api/connect/command) so Companion Mode
 *      never dies when mobile tabs sleep, WebSockets blip, or Face ID sessions lack Supabase JWTs.
 */
import { writable, derived, get } from 'svelte/store';
import { sb } from './supabase.js';
import { API_BASE } from './musicApi.js';
import {
  currentSong,
  playing,
  pos,
  dur,
  vol,
  muted,
  queue,
  qIdx,
  playSong,
  playNext,
  togglePlay,
  seekTo,
  skipNext,
  skipPrev,
  addToQueue,
  playNow,
  playPlaylist,
  reorderQueue,
  removeFromQueue,
  clearQueue,
  restorePlaybackSnapshot,
  registerRemoteTransport,
  applyRemoteMirrorState,
  startRadio,
} from '../stores/player.js';
import { showToast, getApiAuthToken } from '../stores/app.js';

function getUniqueInstanceId() {
  try {
    let baseId = localStorage.getItem('syncy:device_base_id');
    if (!baseId) {
      baseId = `dev_${Math.random().toString(36).slice(2, 8)}`;
      localStorage.setItem('syncy:device_base_id', baseId);
    }
    let tabId = sessionStorage.getItem('syncy:tab_instance_id');
    if (!tabId) {
      tabId = Math.random().toString(36).slice(2, 7);
      sessionStorage.setItem('syncy:tab_instance_id', tabId);
    }
    return `${baseId}_${tabId}`;
  } catch {
    return `dev_${Math.random().toString(36).slice(2, 10)}`;
  }
}

export function detectDeviceLabel() {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const isNative = typeof window !== 'undefined' && !!window.Capacitor?.isNativePlatform?.();
  if (isNative) {
    if (/android/i.test(ua)) return { name: 'Syncy Android', kind: 'phone' };
    if (/iphone|ipad|ipod/i.test(ua)) return { name: 'Syncy iOS', kind: 'phone' };
  }
  const isStandalone =
    typeof window !== 'undefined' &&
    (window.matchMedia?.('(display-mode: standalone)')?.matches || window.navigator?.standalone);
  const suffix = isStandalone ? ' App' : '';
  if (/iphone/i.test(ua)) return { name: `iPhone${suffix || ' Browser'}`, kind: 'phone' };
  if (/android/i.test(ua)) return { name: `Android${suffix || ' Browser'}`, kind: 'phone' };
  if (/ipad|tablet/i.test(ua)) return { name: `Tablet${suffix}`, kind: 'tablet' };
  if (/macintosh/i.test(ua)) return { name: `Mac${suffix || ' Web'}`, kind: 'desktop' };
  if (/windows/i.test(ua)) return { name: `Windows${suffix || ' Web'}`, kind: 'desktop' };
  return { name: `Web Player${suffix}`, kind: 'desktop' };
}

export const connectDeviceId = getUniqueInstanceId();
export const connectDevices = writable([]);
export const activeConnectTarget = writable(connectDeviceId);
export const connectConnected = writable(false);
export const connectStatus = writable('disconnected');

export const activeTargetDevice = derived(
  [connectDevices, activeConnectTarget],
  ([$devs, $target]) => {
    if (!$target || $target === connectDeviceId) return null;
    return $devs.find((d) => d.deviceId === $target) || { deviceId: $target, name: 'Remote Device', kind: 'desktop' };
  }
);

let channel = null;
let bc = null;
let currentUid = null;
let heartbeatTimer = null;
let httpPollTimer = null;
let reconnectTimer = null;
let remoteTicker = null;
let graceTimer = null;
let peerMissingSince = 0;
let reconnectAttempts = 0;
let listenersBound = false;
let lastHttpPoll = 0;
const _seenCmdIds = new Set();

function recordSeenCmd(cmdId) {
  if (!cmdId) return false;
  if (_seenCmdIds.has(cmdId)) return true;
  _seenCmdIds.add(cmdId);
  if (_seenCmdIds.size > 200) {
    const first = _seenCmdIds.values().next().value;
    _seenCmdIds.delete(first);
  }
  return false;
}

function buildPresencePayload() {
  const dev = detectDeviceLabel();
  const s = get(currentSong);
  return {
    deviceId: connectDeviceId,
    name: dev.name,
    kind: dev.kind,
    songId: s?.id || null,
    songTitle: s?.title || '',
    songArtist: s?.artist || '',
    song: s || null,
    playing: get(playing),
    pos: Math.floor(get(pos) || 0),
    dur: Math.floor(get(dur) || 0),
    vol: get(vol),
    muted: get(muted),
    updatedAt: Date.now(),
  };
}

function buildFullStatePayload() {
  return {
    deviceId: connectDeviceId,
    name: detectDeviceLabel().name,
    kind: detectDeviceLabel().kind,
    song: get(currentSong),
    queueList: get(queue).slice(0, 60),
    idx: get(qIdx),
    playing: get(playing),
    pos: Math.floor(get(pos) || 0),
    dur: Math.floor(get(dur) || 0),
    vol: get(vol),
    muted: get(muted),
    sentAt: Date.now(),
  };
}

function stopRemoteTicker() {
  if (remoteTicker) {
    clearInterval(remoteTicker);
    remoteTicker = null;
  }
}

function startRemoteTicker() {
  stopRemoteTicker();
  remoteTicker = setInterval(() => {
    if (get(activeConnectTarget) === connectDeviceId) {
      stopRemoteTicker();
      return;
    }
    if (get(playing)) {
      pos.update((p) => {
        const d = get(dur);
        const nxt = (Number(p) || 0) + 1;
        return d > 0 ? Math.min(d, nxt) : nxt;
      });
    }
  }, 1000);
}

function clearGraceTimer() {
  peerMissingSince = 0;
  if (graceTimer) {
    clearTimeout(graceTimer);
    graceTimer = null;
  }
}

function mergeDeviceLists(rtList = [], httpList = []) {
  const byId = new Map();
  const existing = get(connectDevices);
  const now = Date.now();
  // Preserve HTTP/Realtime peers seen in last 60s smoothly
  for (const item of [...existing, ...httpList, ...rtList]) {
    if (!item?.deviceId) continue;
    if (item.deviceId !== connectDeviceId && now - (item.updatedAt || 0) > 75_000) continue;
    const prev = byId.get(item.deviceId);
    if (!prev || (item.updatedAt || 0) >= (prev.updatedAt || 0)) {
      byId.set(item.deviceId, item);
    }
  }
  const merged = [...byId.values()].sort((a, b) => {
    if (a.deviceId === connectDeviceId) return -1;
    if (b.deviceId === connectDeviceId) return 1;
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  });
  connectDevices.set(merged);
  checkTargetedPeerPresence(merged);
}

function applyMirroredPeerState(peerState) {
  if (!peerState?.deviceId) return;
  const target = get(activeConnectTarget);
  if (peerState.deviceId !== target || target === connectDeviceId) return;
  clearGraceTimer();
  applyRemoteMirrorState({
    song: peerState.song || undefined,
    queueList: peerState.queueList,
    idx: peerState.idx,
    playingState: typeof peerState.playing === 'boolean' ? peerState.playing : undefined,
    curPos: typeof peerState.pos === 'number' ? peerState.pos : undefined,
    durationVal: typeof peerState.dur === 'number' ? peerState.dur : undefined,
  });
  if (typeof peerState.vol === 'number') vol.set(peerState.vol);
  if (typeof peerState.muted === 'boolean') muted.set(peerState.muted);
}

async function syncHttpRelay(force = false) {
  if (!currentUid) return;
  const now = Date.now();
  if (!force && now - lastHttpPoll < 2200) return;
  lastHttpPoll = now;
  try {
    const token = await getApiAuthToken();
    if (!token) return;
    const isSpeaker = get(activeConnectTarget) === connectDeviceId;
    const statePayload = isSpeaker ? buildFullStatePayload() : buildPresencePayload();
    const res = await fetch(`${API_BASE}/api/connect/heartbeat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(statePayload),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return;
    const data = await res.json();
    if (Array.isArray(data.devices)) {
      mergeDeviceLists([], data.devices);
      const target = get(activeConnectTarget);
      if (target && target !== connectDeviceId) {
        const peer = data.devices.find((d) => d.deviceId === target);
        if (peer?.song) applyMirroredPeerState(peer);
      }
      if (data.devices.length > 0 && !get(connectConnected)) {
        connectConnected.set(true);
        connectStatus.set('connected');
      }
    }
    if (Array.isArray(data.commands)) {
      for (const cmd of data.commands) {
        handleIncomingCommand(cmd);
      }
    }
  } catch {}
}

function scheduleReconnect() {
  if (!currentUid) return;
  if (reconnectTimer) return;
  const delay = Math.min(12000, 1500 * Math.pow(2, Math.min(reconnectAttempts, 3)));
  reconnectAttempts += 1;
  connectStatus.set('reconnecting');
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (currentUid) {
      const uid = currentUid;
      _teardownChannelOnly();
      _openChannel(uid);
    }
  }, delay);
}

function _teardownChannelOnly() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (httpPollTimer) {
    clearInterval(httpPollTimer);
    httpPollTimer = null;
  }
  if (bc) {
    try { bc.close(); } catch {}
    bc = null;
  }
  if (channel) {
    try { channel.unsubscribe(); } catch {}
    try { sb?.removeChannel?.(channel); } catch {}
    channel = null;
  }
  connectConnected.set(false);
}

function _bindLifecycleListeners() {
  if (listenersBound || typeof window === 'undefined') return;
  listenersBound = true;
  window.addEventListener('online', () => {
    if (currentUid) {
      syncHttpRelay(true);
      if (!get(connectConnected)) reconnectSyncyConnect();
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && currentUid) {
      syncHttpRelay(true);
      if (!get(connectConnected)) {
        reconnectSyncyConnect();
      } else {
        channel?.track?.(buildPresencePayload()).catch(() => {});
        const target = get(activeConnectTarget);
        if (target && target !== connectDeviceId) {
          sendRemoteCommand(target, 'request_state').catch(() => {});
        }
      }
    }
  });
}

function checkTargetedPeerPresence(devicesList) {
  const targetId = get(activeConnectTarget);
  if (!targetId || targetId === connectDeviceId) {
    clearGraceTimer();
    return;
  }
  const peer = devicesList.find((d) => d.deviceId === targetId);
  if (peer) {
    clearGraceTimer();
    if (peer.song && !get(currentSong)) {
      applyMirroredPeerState(peer);
    }
    return;
  }

  sendRemoteCommand(targetId, 'ping_peer').catch(() => {});
  if (!peerMissingSince) {
    peerMissingSince = Date.now();
    graceTimer = setTimeout(async () => {
      await syncHttpRelay(true);
      const stillTarget = get(activeConnectTarget) === targetId;
      const presentNow = get(connectDevices).some((d) => d.deviceId === targetId);
      if (stillTarget && !presentNow && peerMissingSince && Date.now() - peerMissingSince >= 44000) {
        activeConnectTarget.set(connectDeviceId);
        try { sessionStorage.removeItem('syncy:connect_target'); } catch {}
        stopRemoteTicker();
        showToast('Companion device offline — playback switched here');
      }
      clearGraceTimer();
    }, 45000);
  }
}

function broadcastStatePacket(pkt) {
  if (bc) {
    try { bc.postMessage({ type: 'remote_state', payload: pkt }); } catch {}
  }
  if (channel && get(connectConnected)) {
    channel.send({ type: 'broadcast', event: 'remote_state', payload: pkt }).catch(() => {});
  }
}

function _openChannel(userId) {
  if (!userId) return;
  _teardownChannelOnly();

  try {
    if (typeof BroadcastChannel !== 'undefined') {
      bc = new BroadcastChannel(`syncy:connect:${userId}`);
      bc.onmessage = (ev) => {
        const msg = ev?.data;
        if (!msg) return;
        if (msg.type === 'connect_cmd') {
          if (msg.payload?.targetId && msg.payload.targetId !== connectDeviceId) return;
          handleIncomingCommand(msg.payload);
        } else if (msg.type === 'remote_state') {
          if (msg.payload?.deviceId && msg.payload.deviceId !== connectDeviceId) {
            mergeDeviceLists([{ ...msg.payload, updatedAt: Date.now() }], []);
            applyMirroredPeerState(msg.payload);
          }
        } else if (msg.type === 'presence_ping' && msg.payload?.deviceId && msg.payload.deviceId !== connectDeviceId) {
          mergeDeviceLists([msg.payload], []);
        }
      };
      try { bc.postMessage({ type: 'presence_ping', payload: buildPresencePayload() }); } catch {}
    }
  } catch {}

  if (sb) {
    channel = sb.channel(`user:${userId}:connect`, {
      config: { presence: { key: connectDeviceId }, broadcast: { self: false } },
    });

    channel.on('presence', { event: 'sync' }, () => {
      try {
        const state = channel.presenceState() || {};
        const list = [];
        for (const entries of Object.values(state)) {
          for (const item of entries) {
            if (item?.deviceId) list.push(item);
          }
        }
        mergeDeviceLists(list, []);
      } catch {}
    });

    channel.on('broadcast', { event: 'connect_cmd' }, ({ payload }) => {
      if (!payload || (payload.targetId && payload.targetId !== connectDeviceId)) return;
      handleIncomingCommand(payload);
    });

    channel.on('broadcast', { event: 'remote_state' }, ({ payload }) => {
      if (payload?.deviceId && payload.deviceId !== connectDeviceId) {
        mergeDeviceLists([{ ...payload, updatedAt: Date.now() }], []);
        applyMirroredPeerState(payload);
      }
    });

    channel.subscribe(async (status) => {
      if (status === 'SUBSCRIBED') {
        reconnectAttempts = 0;
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        connectConnected.set(true);
        connectStatus.set('connected');
        try {
          await channel.track(buildPresencePayload());
        } catch {}
        const target = get(activeConnectTarget);
        if (target && target !== connectDeviceId) {
          sendRemoteCommand(target, 'request_state').catch(() => {});
        }
      } else if (status === 'CLOSED' || status === 'TIMED_OUT' || status === 'CHANNEL_ERROR') {
        connectConnected.set(false);
        scheduleReconnect();
      }
    });
  }

  // Push presence + poll HTTP relay reliably
  syncHttpRelay(true);
  heartbeatTimer = setInterval(() => {
    const p = buildPresencePayload();
    if (bc) {
      try { bc.postMessage({ type: 'presence_ping', payload: p }); } catch {}
    }
    if (channel && get(connectConnected)) {
      channel.track(p).catch(() => {});
      if (get(activeConnectTarget) === connectDeviceId && get(playing)) {
        broadcastStatePacket(buildFullStatePayload());
      }
    }
  }, 4500);

  httpPollTimer = setInterval(() => {
    syncHttpRelay(false);
  }, 4000);
}

export async function startSyncyConnect(userId) {
  if (!userId) return;
  if (currentUid === userId && (channel || httpPollTimer)) return;
  currentUid = userId;
  _bindLifecycleListeners();

  try {
    const savedTarget = sessionStorage.getItem('syncy:connect_target');
    if (savedTarget && savedTarget !== connectDeviceId) {
      activeConnectTarget.set(savedTarget);
      startRemoteTicker();
    }
  } catch {}

  registerRemoteTransport({
    isActive: () => {
      const target = get(activeConnectTarget);
      return !!(target && target !== connectDeviceId);
    },
    send: (action, payload = {}) => {
      const target = get(activeConnectTarget);
      if (!target || target === connectDeviceId) return false;
      sendRemoteCommand(target, action, payload).catch(() => {});
      return true;
    },
  });

  _openChannel(userId);
}

export function reconnectSyncyConnect() {
  if (!currentUid) return;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  reconnectAttempts = 0;
  connectStatus.set('reconnecting');
  _openChannel(currentUid);
}

export function stopSyncyConnect() {
  registerRemoteTransport(null);
  clearGraceTimer();
  stopRemoteTicker();
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  currentUid = null;
  _teardownChannelOnly();
  connectStatus.set('disconnected');
  connectDevices.set([]);
  activeConnectTarget.set(connectDeviceId);
  try { sessionStorage.removeItem('syncy:connect_target'); } catch {}
}

export function pushConnectPresence() {
  if (!currentUid) return;
  const p = buildPresencePayload();
  if (bc) {
    try { bc.postMessage({ type: 'presence_ping', payload: p }); } catch {}
  }
  if (get(activeConnectTarget) !== connectDeviceId) return;
  if (channel && get(connectConnected)) {
    channel.track(p).catch(() => {});
  }
  broadcastStatePacket(buildFullStatePayload());
}

export function selectConnectTarget(targetDeviceId) {
  const next = targetDeviceId || connectDeviceId;
  clearGraceTimer();
  activeConnectTarget.set(next);

  try {
    if (next === connectDeviceId) sessionStorage.removeItem('syncy:connect_target');
    else sessionStorage.setItem('syncy:connect_target', next);
  } catch {}

  if (next === connectDeviceId) {
    stopRemoteTicker();
    showToast('Playback switched to This Device');
    return;
  }

  // Pause local <audio> cleanly without firing remote commands
  if (get(playing)) {
    try {
      document.querySelectorAll('audio').forEach((a) => a.pause());
      playing.set(false);
    } catch {}
  }

  startRemoteTicker();
  const peer = get(connectDevices).find((d) => d.deviceId === next);
  if (peer?.song) {
    applyMirroredPeerState(peer);
  }
  sendRemoteCommand(next, 'request_state').catch(() => {});
  showToast(`Controlling ${peer?.name || 'remote device'}`);
}

export async function takeOverPlaybackHere(peerDeviceId) {
  const peer = get(connectDevices).find((d) => d.deviceId === peerDeviceId);
  selectConnectTarget(connectDeviceId);
  await sendRemoteCommand(peerDeviceId, 'remote_pause').catch(() => {});

  const song = peer?.song || get(currentSong);
  const queueList = peer?.queueList?.length ? peer.queueList : get(queue);
  const idx = typeof peer?.idx === 'number' ? peer.idx : get(qIdx);
  const seekPos = typeof peer?.pos === 'number' ? peer.pos : get(pos);

  if (Array.isArray(queueList) && queueList.length > 0) {
    await restorePlaybackSnapshot({ queueList, idx, seekPos });
    await playSong(queueList[Math.max(0, Math.min(idx, queueList.length - 1))]);
    if (seekPos > 1) setTimeout(() => seekTo(seekPos), 450);
  } else if (song) {
    await playNow(song);
    if (seekPos > 1) setTimeout(() => seekTo(seekPos), 450);
  }
  setTimeout(pushConnectPresence, 300);
}

async function handleIncomingCommand(payload) {
  if (!payload) return;
  if (payload.cmdId && recordSeenCmd(payload.cmdId)) return;

  const { action, song, queueList, idx, seekPos, fromId, fromName, fromIdx, toIdx, removeIdx, volVal, muteVal } = payload;

  if (action === 'ping_peer' || action === 'request_state') {
    const pkt = buildFullStatePayload();
    broadcastStatePacket(pkt);
    if (channel && get(connectConnected)) channel.track(buildPresencePayload()).catch(() => {});
    syncHttpRelay(true).catch(() => {});
    return;
  }

  if (action === 'remote_pause') {
    if (get(playing)) {
      try {
        document.querySelectorAll('audio').forEach((el) => el.pause());
        playing.set(false);
      } catch {}
    }
    if (fromId && fromId !== connectDeviceId) {
      activeConnectTarget.set(fromId);
      startRemoteTicker();
    }
    return;
  }

  // Receiving active transport command automatically activates this device as speaker
  if (get(activeConnectTarget) !== connectDeviceId) {
    stopRemoteTicker();
    activeConnectTarget.set(connectDeviceId);
    try { sessionStorage.removeItem('syncy:connect_target'); } catch {}
  }

  if ((action === 'handoff' || action === 'play_queue') && Array.isArray(queueList) && queueList.length > 0) {
    const targetIdx = Math.max(0, Math.min(idx || 0, queueList.length - 1));
    playPlaylist(queueList, targetIdx);
    if (typeof seekPos === 'number' && seekPos > 1) {
      setTimeout(() => seekTo(seekPos), 450);
    }
    if (action === 'handoff') showToast(`Playing from ${fromName || 'companion device'}`);
  } else if (action === 'handoff' && song) {
    await playNow(song);
    if (typeof seekPos === 'number' && seekPos > 1) {
      setTimeout(() => seekTo(seekPos), 450);
    }
    showToast(`Playing from ${fromName || 'companion device'}`);
  } else if (action === 'play_now' && song) {
    playNow(song);
  } else if (action === 'play_song' && song) {
    if (Array.isArray(queueList) && queueList.length > 0) {
      const found = typeof idx === 'number' ? idx : queueList.findIndex((s) => String(s.id) === String(song.id));
      playPlaylist(queueList, Math.max(0, found >= 0 ? found : 0));
    } else {
      playNow(song);
    }
  } else if (action === 'play_next' && song) {
    playNext(song);
  } else if (action === 'toggle_play') {
    await togglePlay();
  } else if (action === 'next') {
    skipNext();
  } else if (action === 'prev') {
    skipPrev();
  } else if (action === 'seek' && typeof seekPos === 'number') {
    seekTo(seekPos);
  } else if (action === 'enqueue' && song) {
    addToQueue(song);
  } else if (action === 'reorder_queue' && typeof fromIdx === 'number' && typeof toIdx === 'number') {
    reorderQueue(fromIdx, toIdx);
  } else if (action === 'remove_queue' && typeof removeIdx === 'number') {
    removeFromQueue(removeIdx);
  } else if (action === 'clear_queue') {
    clearQueue();
  } else if (action === 'set_vol' && typeof volVal === 'number') {
    vol.set(Math.max(0, Math.min(1, volVal)));
  } else if (action === 'set_muted' && typeof muteVal === 'boolean') {
    muted.set(muteVal);
  } else if (action === 'start_radio' && song) {
    await startRadio(song);
  }

  setTimeout(() => {
    pushConnectPresence();
    syncHttpRelay(true).catch(() => {});
  }, 220);
}

export async function handoffPlaybackToDevice(targetDeviceId) {
  if (!targetDeviceId || targetDeviceId === connectDeviceId) return false;
  const s = get(currentSong);
  if (!s) {
    selectConnectTarget(targetDeviceId);
    return true;
  }

  const curPos = Math.floor(get(pos) || 0);
  if (get(playing)) {
    try {
      document.querySelectorAll('audio').forEach((el) => el.pause());
      playing.set(false);
    } catch {}
  }

  activeConnectTarget.set(targetDeviceId);
  try { sessionStorage.setItem('syncy:connect_target', targetDeviceId); } catch {}
  startRemoteTicker();

  await sendRemoteCommand(targetDeviceId, 'handoff', {
    song: s,
    queueList: get(queue).slice(0, 60),
    idx: get(qIdx),
    seekPos: curPos,
  });
  showToast('Handed off playback to remote speaker');
  return true;
}

export async function sendRemoteCommand(targetDeviceId, action, extra = {}) {
  if (!targetDeviceId || targetDeviceId === connectDeviceId) return false;
  const dev = detectDeviceLabel();
  const cmdId = `${connectDeviceId}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const packet = {
    cmdId,
    action,
    targetId: targetDeviceId,
    fromId: connectDeviceId,
    fromName: dev.name,
    ...extra,
  };

  if (bc) {
    try { bc.postMessage({ type: 'connect_cmd', payload: packet }); } catch {}
  }
  if (channel && get(connectConnected)) {
    channel.send({ type: 'broadcast', event: 'connect_cmd', payload: packet }).catch(() => {});
  }
  // Dual-send via HTTP relay so backgrounded/Face-ID devices receive commands cleanly
  try {
    const token = await getApiAuthToken();
    if (token) {
      fetch(`${API_BASE}/api/connect/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(packet),
      }).catch(() => {});
    }
  } catch {}
  return true;
}
