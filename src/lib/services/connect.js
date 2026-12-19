/**
 * Syncy Connect — Enterprise-Grade Cross-Device Companion & Remote Playback Engine.
 *
 * Key architecture upgrades:
 *   1. Tab/Instance Isolation: Combines persistent hardware ID with per-tab session ID so
 *      multi-tab, PWA, Desktop, Android & iOS instances never collide on Presence keys.
 *   2. Self-Healing WebSocket Mesh: Exponential-backoff auto-reconnect + visibilitychange +
 *      network online listeners ensure mobile sleep or Wi-Fi blips recover automatically.
 *   3. 15s Presence Grace Period + Ping/Pong Verify: Brief presence sync blips never kick
 *      you out of Companion Mode; peers are pinged before declaring disconnect.
 *   4. Full State Mirroring: Syncs track, full queue, index, position (with 1s smooth ticker),
 *      play/pause, volume, mute, reorder, remove, and instant state handshake (`request_state`).
 */
import { writable, derived, get } from 'svelte/store';
import { sb } from './supabase.js';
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
  reorderQueue,
  removeFromQueue,
  clearQueue,
  registerRemoteTransport,
  applyRemoteMirrorState,
} from '../stores/player.js';
import { showToast } from '../stores/app.js';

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
export const connectDevices = writable([]); // [{ deviceId, name, kind, songId, songTitle, playing, pos, dur, updatedAt }]
export const activeConnectTarget = writable(connectDeviceId);
export const connectConnected = writable(false);
export const connectStatus = writable('disconnected'); // 'connected' | 'reconnecting' | 'disconnected'

export const activeTargetDevice = derived(
  [connectDevices, activeConnectTarget],
  ([$devs, $target]) => {
    if (!$target || $target === connectDeviceId) return null;
    return $devs.find((d) => d.deviceId === $target) || { deviceId: $target, name: 'Remote Device', kind: 'desktop' };
  }
);

let channel = null;
let currentUid = null;
let heartbeatTimer = null;
let reconnectTimer = null;
let remoteTicker = null;
let graceTimer = null;
let peerMissingSince = 0;
let reconnectAttempts = 0;
let listenersBound = false;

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

function scheduleReconnect() {
  if (!currentUid) return;
  if (reconnectTimer) return;
  const delay = Math.min(15000, 1500 * Math.pow(2, Math.min(reconnectAttempts, 4)));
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
  if (channel) {
    try {
      channel.unsubscribe();
    } catch {}
    try {
      sb?.removeChannel?.(channel);
    } catch {}
    channel = null;
  }
  connectConnected.set(false);
}

function _bindLifecycleListeners() {
  if (listenersBound || typeof window === 'undefined') return;
  listenersBound = true;
  window.addEventListener('online', () => {
    if (currentUid && !get(connectConnected)) reconnectSyncyConnect();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && currentUid) {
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
    if (peer.songTitle && !get(currentSong)) {
      applyRemoteMirrorState({
        playingState: !!peer.playing,
        curPos: typeof peer.pos === 'number' ? peer.pos : undefined,
        durationVal: typeof peer.dur === 'number' ? peer.dur : undefined,
      });
    }
    return;
  }

  // Never disconnect immediately on a brief WebSocket sync hiccup: ping peer & wait 15s
  sendRemoteCommand(targetId, 'ping_peer').catch(() => {});
  if (!peerMissingSince) {
    peerMissingSince = Date.now();
    graceTimer = setTimeout(() => {
      const stillTarget = get(activeConnectTarget) === targetId;
      const presentNow = get(connectDevices).some((d) => d.deviceId === targetId);
      if (stillTarget && !presentNow && peerMissingSince && Date.now() - peerMissingSince >= 14500) {
        activeConnectTarget.set(connectDeviceId);
        stopRemoteTicker();
        showToast('Remote device went offline — switched back here');
      }
      clearGraceTimer();
    }, 15000);
  }
}

function _openChannel(userId) {
  if (!sb || !userId) return;
  _teardownChannelOnly();

  channel = sb.channel(`user:${userId}:connect`, {
    config: { presence: { key: connectDeviceId }, broadcast: { self: false } },
  });

  channel.on('presence', { event: 'sync' }, () => {
    try {
      const state = channel.presenceState() || {};
      const byId = new Map();
      for (const entries of Object.values(state)) {
        for (const item of entries) {
          if (!item?.deviceId) continue;
          const prev = byId.get(item.deviceId);
          if (!prev || (item.updatedAt || 0) >= (prev.updatedAt || 0)) {
            byId.set(item.deviceId, item);
          }
        }
      }
      const list = [...byId.values()].sort((a, b) => {
        if (a.deviceId === connectDeviceId) return -1;
        if (b.deviceId === connectDeviceId) return 1;
        return (b.updatedAt || 0) - (a.updatedAt || 0);
      });
      connectDevices.set(list);
      checkTargetedPeerPresence(list);
    } catch {}
  });

  channel.on('broadcast', { event: 'connect_cmd' }, ({ payload }) => {
    if (!payload || (payload.targetId && payload.targetId !== connectDeviceId)) return;
    handleIncomingCommand(payload);
  });

  channel.on('broadcast', { event: 'remote_state' }, ({ payload }) => {
    if (!payload?.deviceId) return;
    const target = get(activeConnectTarget);
    if (payload.deviceId === target && target !== connectDeviceId) {
      clearGraceTimer();
      applyRemoteMirrorState({
        song: payload.song,
        queueList: payload.queueList,
        idx: payload.idx,
        playingState: payload.playing,
        curPos: payload.pos,
        durationVal: payload.dur,
      });
      if (typeof payload.vol === 'number') vol.set(payload.vol);
      if (typeof payload.muted === 'boolean') muted.set(payload.muted);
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

  heartbeatTimer = setInterval(() => {
    if (!channel || !get(connectConnected)) return;
    channel.track(buildPresencePayload()).catch(() => {});
    if (get(activeConnectTarget) === connectDeviceId && get(playing)) {
      channel
        .send({
          type: 'broadcast',
          event: 'remote_state',
          payload: buildFullStatePayload(),
        })
        .catch(() => {});
    }
  }, 5000);
}

export async function startSyncyConnect(userId) {
  if (!userId) return;
  if (channel && currentUid === userId && get(connectConnected)) return;
  currentUid = userId;
  _bindLifecycleListeners();

  registerRemoteTransport({
    isActive: () => {
      const target = get(activeConnectTarget);
      return !!(target && target !== connectDeviceId);
    },
    send: (action, payload = {}) => {
      const target = get(activeConnectTarget);
      if (!target || target === connectDeviceId) return false;
      if (!channel || !get(connectConnected)) {
        reconnectSyncyConnect();
        showToast('Reconnecting Companion Link…');
        return true;
      }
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
}

export function pushConnectPresence() {
  if (!channel || !get(connectConnected)) return;
  if (get(activeConnectTarget) !== connectDeviceId) return;
  channel.track(buildPresencePayload()).catch(() => {});
  channel
    .send({
      type: 'broadcast',
      event: 'remote_state',
      payload: buildFullStatePayload(),
    })
    .catch(() => {});
}

export function selectConnectTarget(targetDeviceId) {
  const next = targetDeviceId || connectDeviceId;
  clearGraceTimer();
  activeConnectTarget.set(next);

  if (next === connectDeviceId) {
    stopRemoteTicker();
    showToast('Playback switched back to This Device');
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
  sendRemoteCommand(next, 'request_state').catch(() => {});
  const peer = get(connectDevices).find((d) => d.deviceId === next);
  showToast(`Companion linked to ${peer?.name || 'remote device'}`);
}

async function handleIncomingCommand(payload) {
  const { action, song, queueList, idx, seekPos, fromId, fromName, fromIdx, toIdx, removeIdx, volVal, muteVal } = payload;

  if (action === 'ping_peer') {
    if (fromId && channel) {
      channel.track(buildPresencePayload()).catch(() => {});
      channel
        .send({
          type: 'broadcast',
          event: 'remote_state',
          payload: buildFullStatePayload(),
        })
        .catch(() => {});
    }
    return;
  }

  if (action === 'request_state') {
    if (channel) {
      channel
        .send({
          type: 'broadcast',
          event: 'remote_state',
          payload: buildFullStatePayload(),
        })
        .catch(() => {});
    }
    return;
  }

  // Receiving active transport command automatically claims this device as speaker
  if (get(activeConnectTarget) !== connectDeviceId) {
    stopRemoteTicker();
    activeConnectTarget.set(connectDeviceId);
  }

  if (action === 'handoff' && song) {
    if (Array.isArray(queueList) && queueList.length > 0) {
      queue.set(queueList);
      const targetIdx = Math.max(0, Math.min(idx || 0, queueList.length - 1));
      qIdx.set(targetIdx);
      await playSong(queueList[targetIdx]);
    } else {
      await playNow(song);
    }
    if (typeof seekPos === 'number' && seekPos > 1) {
      setTimeout(() => seekTo(seekPos), 400);
    }
    showToast(`Playing from ${fromName || 'companion device'}`);
  } else if (action === 'play_song' && song) {
    if (Array.isArray(queueList) && queueList.length > 0) {
      queue.set(queueList);
      const found = typeof idx === 'number' ? idx : queueList.findIndex((s) => String(s.id) === String(song.id));
      qIdx.set(Math.max(0, found >= 0 ? found : 0));
      await playSong(song);
    } else {
      await playNow(song);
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
  }

  setTimeout(pushConnectPresence, 200);
}

export async function handoffPlaybackToDevice(targetDeviceId) {
  if (!targetDeviceId || targetDeviceId === connectDeviceId) return false;
  if (!channel || !get(connectConnected)) {
    reconnectSyncyConnect();
    showToast('Reconnecting Companion Link...');
    return false;
  }

  const s = get(currentSong);
  if (!s) {
    selectConnectTarget(targetDeviceId);
    return true;
  }

  const dev = detectDeviceLabel();
  const curPos = Math.floor(get(pos) || 0);
  if (get(playing)) {
    try {
      document.querySelectorAll('audio').forEach((el) => el.pause());
      playing.set(false);
    } catch {}
  }

  activeConnectTarget.set(targetDeviceId);
  startRemoteTicker();

  await channel.send({
    type: 'broadcast',
    event: 'connect_cmd',
    payload: {
      action: 'handoff',
      targetId: targetDeviceId,
      fromId: connectDeviceId,
      fromName: dev.name,
      song: s,
      queueList: get(queue).slice(0, 60),
      idx: get(qIdx),
      seekPos: curPos,
    },
  });
  showToast('Handed off to remote device');
  return true;
}

export async function sendRemoteCommand(targetDeviceId, action, extra = {}) {
  if (!channel || !targetDeviceId || targetDeviceId === connectDeviceId) return false;
  const dev = detectDeviceLabel();
  await channel.send({
    type: 'broadcast',
    event: 'connect_cmd',
    payload: {
      action,
      targetId: targetDeviceId,
      fromId: connectDeviceId,
      fromName: dev.name,
      ...extra,
    },
  });
  return true;
}
