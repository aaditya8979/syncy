/**
 * Syncy Connect — True Spotify-style cross-device playback & direct remote control.
 * Selecting a peer device in Syncy Connect routes all subsequent play/pause/seek/next/queue
 * actions directly to that device WITHOUT starting playback on the controller device first.
 */
import { writable, derived, get } from 'svelte/store';
import { sb } from './supabase.js';
import {
  currentSong,
  playing,
  pos,
  dur,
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
  registerRemoteTransport,
  applyRemoteMirrorState,
} from '../stores/player.js';
import { showToast } from '../stores/app.js';

function getDeviceId() {
  try {
    let id = localStorage.getItem('syncy:device_id');
    if (!id) {
      id = `dev_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
      localStorage.setItem('syncy:device_id', id);
    }
    return id;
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
  if (/iphone/i.test(ua)) return { name: 'iPhone Browser', kind: 'phone' };
  if (/android/i.test(ua)) return { name: 'Android Browser', kind: 'phone' };
  if (/ipad|tablet/i.test(ua)) return { name: 'Tablet', kind: 'tablet' };
  if (/macintosh/i.test(ua)) return { name: 'Mac Desktop', kind: 'desktop' };
  if (/windows/i.test(ua)) return { name: 'Windows Desktop', kind: 'desktop' };
  return { name: 'Web Player', kind: 'desktop' };
}

export const connectDeviceId = getDeviceId();
export const connectDevices = writable([]); // [{ deviceId, name, kind, songId, songTitle, playing, pos, updatedAt }]
export const activeConnectTarget = writable(connectDeviceId); // connectDeviceId OR peer deviceId
export const connectConnected = writable(false);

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
let _suppressLocalAudioStop = false;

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
    updatedAt: Date.now(),
  };
}

function mirrorRemoteDeviceIfTargeted(devicesList) {
  const targetId = get(activeConnectTarget);
  if (!targetId || targetId === connectDeviceId) return;
  const peer = devicesList.find((d) => d.deviceId === targetId);
  if (!peer) {
    // Peer disconnected -> safely switch control back to this device
    activeConnectTarget.set(connectDeviceId);
    showToast('Remote device disconnected — switched back here');
    return;
  }
  if (peer.songTitle) {
    applyRemoteMirrorState({
      playingState: !!peer.playing,
      curPos: typeof peer.pos === 'number' ? peer.pos : undefined,
      durationVal: typeof peer.dur === 'number' ? peer.dur : undefined,
    });
  }
}

export async function startSyncyConnect(userId) {
  if (!userId) return;
  if (channel && currentUid === userId) return;
  stopSyncyConnect();

  if (!sb) return;
  currentUid = userId;

  // Register direct remote transport so selecting a peer device bypasses local audio playback completely
  registerRemoteTransport({
    isActive: () => {
      const target = get(activeConnectTarget);
      return !!(channel && target && target !== connectDeviceId);
    },
    send: (action, payload = {}) => {
      const target = get(activeConnectTarget);
      if (!channel || !target || target === connectDeviceId) return false;
      sendRemoteCommand(target, action, payload).catch(() => {});
      return true;
    },
  });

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
      list.sort((a, b) => {
        if (a.deviceId === connectDeviceId) return -1;
        if (b.deviceId === connectDeviceId) return 1;
        return (b.updatedAt || 0) - (a.updatedAt || 0);
      });
      connectDevices.set(list);
      mirrorRemoteDeviceIfTargeted(list);
    } catch {}
  });

  channel.on('broadcast', { event: 'connect_cmd' }, ({ payload }) => {
    if (!payload || (payload.targetId && payload.targetId !== connectDeviceId)) return;
    handleIncomingCommand(payload);
  });

  channel.on('broadcast', { event: 'remote_state' }, ({ payload }) => {
    const target = get(activeConnectTarget);
    if (!payload || payload.deviceId !== target || target === connectDeviceId) return;
    applyRemoteMirrorState({
      song: payload.song,
      queueList: payload.queueList,
      idx: payload.idx,
      playingState: payload.playing,
      curPos: payload.pos,
      durationVal: payload.dur,
    });
  });

  channel.subscribe(async (status) => {
    if (status === 'SUBSCRIBED') {
      connectConnected.set(true);
      try {
        await channel.track(buildPresencePayload());
      } catch {}
    } else if (status === 'CLOSED' || status === 'CHANNEL_ERROR') {
      connectConnected.set(false);
    }
  });

  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = setInterval(() => {
    if (channel && get(connectConnected)) {
      // Only advertise local audio state when this device isn't in pure remote-controller mode
      if (get(activeConnectTarget) === connectDeviceId) {
        channel.track(buildPresencePayload()).catch(() => {});
      }
    }
  }, 6000);
}

export function stopSyncyConnect() {
  registerRemoteTransport(null);
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (channel) {
    try {
      channel.unsubscribe();
    } catch {}
    channel = null;
  }
  currentUid = null;
  connectConnected.set(false);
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
      payload: {
        deviceId: connectDeviceId,
        song: get(currentSong),
        queueList: get(queue).slice(0, 40),
        idx: get(qIdx),
        playing: get(playing),
        pos: Math.floor(get(pos) || 0),
        dur: Math.floor(get(dur) || 0),
      },
    })
    .catch(() => {});
}

export function selectConnectTarget(targetDeviceId) {
  const next = targetDeviceId || connectDeviceId;
  activeConnectTarget.set(next);
  if (next === connectDeviceId) {
    showToast('Switched playback back to This Device');
    return;
  }
  // Pause local audio cleanly if switching to control another device
  if (get(playing)) {
    _suppressLocalAudioStop = true;
    try {
      const audios = document.querySelectorAll('audio');
      audios.forEach(a => a.pause());
      playing.set(false);
    } catch {}
    _suppressLocalAudioStop = false;
  }
  const peer = get(connectDevices).find((d) => d.deviceId === next);
  showToast(`Controlling ${peer?.name || 'remote device'} directly`);
}

async function handleIncomingCommand(payload) {
  const { action, song, queueList, idx, seekPos, fromName } = payload;

  // Switching to local speaker when receiving direct play requests
  if (get(activeConnectTarget) !== connectDeviceId) {
    activeConnectTarget.set(connectDeviceId);
  }

  if (action === 'handoff' && song) {
    if (Array.isArray(queueList) && queueList.length > 0) {
      queue.set(queueList);
      qIdx.set(Math.max(0, Math.min(idx || 0, queueList.length - 1)));
      await playSong(queueList[Math.max(0, Math.min(idx || 0, queueList.length - 1))]);
    } else {
      await playNow(song);
    }
    if (typeof seekPos === 'number' && seekPos > 1) {
      setTimeout(() => seekTo(seekPos), 350);
    }
    showToast(`Playing from ${fromName || 'another device'}`);
  } else if (action === 'play_song' && song) {
    await playNow(song);
    showToast(`Playing "${song.title}" via ${fromName || 'Syncy Connect'}`);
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
    showToast(`Queued "${song.title}" from ${fromName || 'remote'}`);
  }
  setTimeout(pushConnectPresence, 250);
}

export async function handoffPlaybackToDevice(targetDeviceId) {
  if (!channel || !targetDeviceId || targetDeviceId === connectDeviceId) return false;
  const s = get(currentSong);
  if (!s) {
    selectConnectTarget(targetDeviceId);
    return true;
  }
  const dev = detectDeviceLabel();
  const curPos = Math.floor(get(pos) || 0);
  if (get(playing)) {
    try {
      const a = document.querySelectorAll('audio');
      a.forEach(el => el.pause());
      playing.set(false);
    } catch {}
  }
  activeConnectTarget.set(targetDeviceId);
  await channel.send({
    type: 'broadcast',
    event: 'connect_cmd',
    payload: {
      action: 'handoff',
      targetId: targetDeviceId,
      fromId: connectDeviceId,
      fromName: dev.name,
      song: s,
      queueList: get(queue).slice(0, 50),
      idx: get(qIdx),
      seekPos: curPos,
    },
  });
  showToast('Playing on remote device');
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
