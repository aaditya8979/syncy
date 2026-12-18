/**
 * room.js — Enterprise-Grade Rooms Engine
 *
 * Architecture:
 *   BROADCAST → High-frequency state sync (play/pause/seek/queue/poll). Zero DB writes.
 *   PRESENCE  → User list only. Lightweight heartbeat.
 *   POSTGRES  → Room metadata & late-joiner state.
 */
import { writable, derived, get } from 'svelte/store';
import { sb } from '$lib/services/supabase.js';
import { showToast } from '$lib/stores/app.js';
import { getAudio as getGlobalAudio } from '$lib/stores/player.js';

export const roomState = writable('idle'); // 'idle'|'playing'|'paused'|'ended'
export const roomName = writable('Room');
export const roomMembers = writable([]);
export const roomQueue = writable([]);
export const roomSong = writable(null);
export const roomPlaying = writable(false);
export const roomPos = writable(0);
export const roomDur = writable(0);
export const roomPoll = writable(null);
export const isRoomHost = writable(false);
export const coHostMode = writable(false);
export const canControlRoom = derived([isRoomHost, coHostMode], ([$h, $c]) => $h || $c);
export const syncLatencyMs = writable(0);
export const roomReactions = writable([]);
export const roomId = writable(null);

let _channel = null;
let _roomId = null;
let _userId = null;
let _username = 'Guest';
let _isHost = false;
let _audio = null;
let _rafId = null;
let _onTerminate = null;
let _syncInterval = null;
let _pingInterval = null;
let _clockOffsetMs = 0; // guestClock - hostClock ≈ offset

const DRIFT_THRESHOLD = 0.85;
const SYNC_INTERVAL = 3500;

function _trackPos() {
  if (_audio && !_audio.paused) roomPos.set(_audio.currentTime);
  _rafId = requestAnimationFrame(_trackPos);
}
function _startRAF() {
  if (!_rafId) _rafId = requestAnimationFrame(_trackPos);
}
function _stopRAF() {
  if (_rafId) {
    cancelAnimationFrame(_rafId);
    _rafId = null;
  }
}

function _getAudio() {
  if (_audio) return _audio;
  _audio = new Audio();
  _audio.crossOrigin = 'anonymous';
  _audio.preload = 'auto';

  _audio.addEventListener('timeupdate', () => roomPos.set(_audio.currentTime));
  _audio.addEventListener('durationchange', () =>
    roomDur.set(isFinite(_audio.duration) ? _audio.duration : 0)
  );
  _audio.addEventListener('play', () => {
    roomPlaying.set(true);
    _startRAF();
  });
  _audio.addEventListener('pause', () => {
    roomPlaying.set(false);
    _stopRAF();
  });
  _audio.addEventListener('ended', () => {
    if (_isHost) _hostAutoNext();
  });

  return _audio;
}

function _hostAutoNext() {
  const q = get(roomQueue);
  const cur = get(roomSong);
  if (!q.length) return;
  const idx = q.findIndex(s => String(s.id) === String(cur?.id));
  const next = idx + 1 < q.length ? q[idx + 1] : null;
  if (next) broadcastPlaySong(next);
}

export async function joinRoom(id, userId, username, host, onTerminate) {
  if (_channel) await leaveRoom();

  // Pause solo player so room audio never collides
  try {
    const solo = getGlobalAudio();
    if (solo && !solo.paused) solo.pause();
  } catch {}

  _roomId = id;
  _userId = userId;
  _username = username || 'Guest';
  _isHost = host;
  _clockOffsetMs = 0;
  _onTerminate = onTerminate || null;
  roomId.set(id);
  isRoomHost.set(host);
  coHostMode.set(false);
  syncLatencyMs.set(0);
  roomReactions.set([]);
  roomState.set('idle');
  roomName.set('Room');

  const audio = _getAudio();

  _channel = sb.channel(`room:${id}`, {
    config: { broadcast: { self: false }, presence: { key: userId } },
  });

  // RTT + Clock-offset calibration
  _channel.on('broadcast', { event: 'ping' }, ({ payload }) => {
    if (_isHost && payload?.from && _channel) {
      _channel.send({
        type: 'broadcast',
        event: 'pong',
        payload: { to: payload.from, clientSentAt: payload.clientSentAt, hostNow: Date.now() },
      });
    }
  });

  _channel.on('broadcast', { event: 'pong' }, ({ payload }) => {
    if (_isHost || !payload || payload.to !== _userId) return;
    const rtt = Math.max(0, Date.now() - (payload.clientSentAt || Date.now()));
    const oneWay = rtt / 2;
    syncLatencyMs.set(Math.round(oneWay));
    if (payload.hostNow) {
      _clockOffsetMs = Date.now() - (payload.hostNow + oneWay);
    }
  });

  _channel.on('broadcast', { event: 'cohost' }, ({ payload }) => {
    if (typeof payload?.enabled === 'boolean') coHostMode.set(payload.enabled);
  });

  _channel.on('broadcast', { event: 'cohost_ctrl' }, ({ payload }) => {
    if (!_isHost || !get(coHostMode) || !payload) return;
    if (payload.cmd === 'play' && payload.song) broadcastPlaySong(payload.song);
    else if (payload.cmd === 'toggle') roomTogglePlay();
    else if (payload.cmd === 'seek' && typeof payload.pos === 'number') broadcastSeek(payload.pos);
    else if (payload.cmd === 'next') broadcastSkipNext();
    else if (payload.cmd === 'prev') broadcastSkipPrev();
  });

  _channel.on('broadcast', { event: 'reaction' }, ({ payload }) => {
    if (payload?.emoji) _pushLocalReaction(payload.emoji, payload.username || 'Friend');
  });

  _channel.on('broadcast', { event: 'state' }, ({ payload }) => {
    if (_isHost) return;

    const { action, song, pos: p, queue: q, sentAt, coHost } = payload;
    if (typeof coHost === 'boolean') coHostMode.set(coHost);
    const estHostNow = Date.now() - _clockOffsetMs;
    const latency = sentAt ? Math.max(0, Math.min(5, (estHostNow - sentAt) / 1000)) : 0;

    if (q) roomQueue.set(q);

    switch (action) {
      case 'play':
        if (song?.url) {
          roomSong.set(song);
          if (audio.src !== song.url) audio.src = song.url;
          audio.currentTime = Math.max(0, (p || 0) + latency);
          audio.play().catch(() => {});
          roomState.set('playing');
        }
        break;

      case 'pause':
        audio.pause();
        if (p != null) audio.currentTime = p;
        roomState.set('paused');
        break;

      case 'seek':
        audio.currentTime = Math.max(0, (p || 0) + latency);
        roomPos.set(audio.currentTime);
        break;

      case 'skip':
        if (song?.url) {
          roomSong.set(song);
          audio.src = song.url;
          audio.currentTime = 0;
          audio.play().catch(() => {});
          roomState.set('playing');
        }
        break;

      case 'queue_update':
        break;

      case 'sync_playhead': {
        if (song?.url && (!get(roomSong) || String(get(roomSong).id) !== String(song.id))) {
          roomSong.set(song);
          audio.src = song.url;
          audio.currentTime = Math.max(0, (p || 0) + latency);
          audio.play().catch(() => {});
          roomState.set('playing');
          break;
        }
        if (audio.paused || p == null) break;
        const truePos = p + latency;
        const drift = Math.abs(audio.currentTime - truePos);
        if (drift > DRIFT_THRESHOLD) {
          audio.currentTime = truePos;
        }
        break;
      }
    }
  });

  _channel.on('broadcast', { event: 'queue_request' }, ({ payload }) => {
    if (!_isHost) return;
    const { song } = payload;
    if (!song) return;
    const q = get(roomQueue);
    if (q.find(s => String(s.id) === String(song.id))) return;
    const next = _sortRoomQueue([...q, { ...song, votes: 0, voters: [] }]);
    roomQueue.set(next);
    _channel.send({
      type: 'broadcast',
      event: 'state',
      payload: { action: 'queue_update', queue: next, sentAt: Date.now() },
    });
    _persistQueue(next);
  });

  _channel.on('broadcast', { event: 'queue_vote' }, ({ payload }) => {
    if (!_isHost || !payload?.songId || !payload?.userId) return;
    _applyQueueVote(payload.songId, payload.userId);
  });

  _channel.on('broadcast', { event: 'poll' }, ({ payload }) => {
    roomPoll.set(payload);
  });

  _channel.on('broadcast', { event: 'terminated' }, () => {
    showToast('Room has been closed by the host');
    leaveRoom();
    if (_onTerminate) _onTerminate();
  });

  _channel.on('presence', { event: 'sync' }, () => {
    const state = _channel.presenceState();
    const members = Object.entries(state).map(([uid, [meta]]) => ({
      id: uid,
      username: meta?.username || 'Guest',
      isHost: !!meta?.isHost,
      joinedAt: meta?.online_at,
    }));
    roomMembers.set(members);
  });

  await _channel.subscribe(async status => {
    if (status === 'SUBSCRIBED') {
      await _channel.track({ username, isHost: host, online_at: new Date().toISOString() });
      if (!host) {
        _sendPing();
        clearInterval(_pingInterval);
        _pingInterval = setInterval(_sendPing, 10000);
      }

      // Hydrate room name, queue, and current song for BOTH host and late-joining listeners
      try {
        const { data: room } = await sb
          .from('rooms')
          .select('name, current_song, queue, status')
          .eq('id', id)
          .single();
        if (room?.name) roomName.set(room.name);
        if (room?.queue) roomQueue.set(room.queue);
        if (room?.current_song?.url) {
          roomSong.set(room.current_song);
          audio.src = room.current_song.url;
          if (!_isHost && room.status === 'playing') {
            audio.play().catch(() => {});
            roomState.set('playing');
          }
        }
      } catch { /* fresh room */ }
    }
  });
}

export async function leaveRoom() {
  _stopRAF();
  _stopSync();
  if (_pingInterval) {
    clearInterval(_pingInterval);
    _pingInterval = null;
  }
  if (_channel) {
    try {
      await _channel.untrack();
    } catch {}
    try {
      await _channel.unsubscribe();
    } catch {}
    sb.removeChannel(_channel);
    _channel = null;
  }
  if (_audio) {
    _audio.pause();
    _audio.src = '';
  }
  _audio = null;
  _roomId = null;
  _userId = null;
  _isHost = false;
  _clockOffsetMs = 0;
  roomState.set('idle');
  roomName.set('Room');
  roomMembers.set([]);
  roomQueue.set([]);
  roomSong.set(null);
  roomPlaying.set(false);
  roomPos.set(0);
  roomDur.set(0);
  roomPoll.set(null);
  isRoomHost.set(false);
  coHostMode.set(false);
  syncLatencyMs.set(0);
  roomReactions.set([]);
  roomId.set(null);
}

function _sendPing() {
  if (!_channel || _isHost) return;
  _channel.send({
    type: 'broadcast',
    event: 'ping',
    payload: { from: _userId, clientSentAt: Date.now() },
  });
}

function _pushLocalReaction(emoji, username) {
  const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const x = 14 + Math.random() * 72; // % horizontal
  roomReactions.update(list => [...list.slice(-14), { id, emoji, username, x }]);
  setTimeout(() => {
    roomReactions.update(list => list.filter(r => r.id !== id));
  }, 2300);
}

export function sendRoomReaction(emoji) {
  if (!emoji) return;
  _pushLocalReaction(emoji, _username);
  if (_channel) {
    _channel.send({
      type: 'broadcast',
      event: 'reaction',
      payload: { emoji, username: _username, sentAt: Date.now() },
    });
  }
}

export function toggleCoHostMode() {
  if (!_isHost) return;
  coHostMode.update(v => {
    const next = !v;
    if (_channel) {
      _channel.send({ type: 'broadcast', event: 'cohost', payload: { enabled: next } });
    }
    return next;
  });
}

function _sortRoomQueue(list) {
  const curId = String(get(roomSong)?.id || '');
  const curIdx = list.findIndex(s => String(s.id) === curId);
  if (curIdx >= 0) {
    const playedOrCur = list.slice(0, curIdx + 1);
    const upcoming = list.slice(curIdx + 1).sort((a, b) => (b.votes || 0) - (a.votes || 0));
    return [...playedOrCur, ...upcoming];
  }
  return [...list].sort((a, b) => (b.votes || 0) - (a.votes || 0));
}

function _applyQueueVote(songId, voterUid) {
  roomQueue.update(q => {
    const updated = q.map(item => {
      if (String(item.id) !== String(songId)) return item;
      const voters = Array.isArray(item.voters) ? item.voters : [];
      const hasVoted = voters.includes(voterUid);
      const nextVoters = hasVoted ? voters.filter(v => v !== voterUid) : [...voters, voterUid];
      return { ...item, voters: nextVoters, votes: nextVoters.length };
    });
    const sorted = _sortRoomQueue(updated);
    if (_isHost && _channel) {
      _channel.send({
        type: 'broadcast',
        event: 'state',
        payload: { action: 'queue_update', queue: sorted, sentAt: Date.now() },
      });
      _persistQueue(sorted);
    }
    return sorted;
  });
}

export function upvoteRoomQueue(songId) {
  if (!_userId || !songId) return;
  if (_isHost) {
    _applyQueueVote(songId, _userId);
  } else if (_channel) {
    _applyQueueVote(songId, _userId); // optimistic
    _channel.send({
      type: 'broadcast',
      event: 'queue_vote',
      payload: { songId, userId: _userId },
    });
  }
}

function _startSync() {
  _stopSync();
  if (!_isHost) return;
  _syncInterval = setInterval(() => {
    if (!_channel || !_audio || _audio.paused) return;
    _channel.send({
      type: 'broadcast',
      event: 'state',
      payload: {
        action: 'sync_playhead',
        song: get(roomSong),
        pos: _audio.currentTime,
        coHost: get(coHostMode),
        sentAt: Date.now(),
      },
    });
  }, SYNC_INTERVAL);
}
function _stopSync() {
  if (_syncInterval) {
    clearInterval(_syncInterval);
    _syncInterval = null;
  }
}

export function broadcastPlaySong(song) {
  if (!_isHost || !_channel || !song?.url) return;
  const audio = _getAudio();
  roomSong.set(song);
  audio.src = song.url;
  audio.currentTime = 0;
  audio.play().catch(() => {});
  roomState.set('playing');

  _channel.send({
    type: 'broadcast',
    event: 'state',
    payload: { action: 'play', song, pos: 0, queue: get(roomQueue), coHost: get(coHostMode), sentAt: Date.now() },
  });

  _startSync();
  _persistState(song);
}

export function broadcastPause() {
  if (!_isHost || !_channel) return;
  const audio = _getAudio();
  audio.pause();
  roomState.set('paused');
  _stopSync();

  _channel.send({
    type: 'broadcast',
    event: 'state',
    payload: { action: 'pause', pos: audio.currentTime, sentAt: Date.now() },
  });
}

export function broadcastResume() {
  if (!_isHost || !_channel) return;
  const audio = _getAudio();
  audio.play().catch(() => {});
  roomState.set('playing');
  _startSync();

  _channel.send({
    type: 'broadcast',
    event: 'state',
    payload: { action: 'play', song: get(roomSong), pos: audio.currentTime, sentAt: Date.now() },
  });
}

export function broadcastSeek(t) {
  if (!_isHost || !_channel) return;
  const audio = _getAudio();
  audio.currentTime = t;
  roomPos.set(t);

  _channel.send({
    type: 'broadcast',
    event: 'state',
    payload: { action: 'seek', pos: t, sentAt: Date.now() },
  });
}

export function broadcastSkipNext() {
  const q = get(roomQueue);
  const cur = get(roomSong);
  if (!q.length) return;
  const idx = q.findIndex(s => String(s.id) === String(cur?.id));
  const next = idx + 1 < q.length ? q[idx + 1] : q[0];
  broadcastPlaySong(next);
}

export function broadcastSkipPrev() {
  const q = get(roomQueue);
  const cur = get(roomSong);
  if (!q.length) return;
  const idx = q.findIndex(s => String(s.id) === String(cur?.id));
  const prev = idx > 0 ? q[idx - 1] : q[q.length - 1];
  broadcastPlaySong(prev);
}

export function addToRoomQueue(song) {
  if (_isHost) {
    roomQueue.update(q => {
      if (q.find(s => String(s.id) === String(song.id))) return q;
      const next = [...q, song];
      if (_channel) {
        _channel.send({
          type: 'broadcast',
          event: 'state',
          payload: { action: 'queue_update', queue: next, sentAt: Date.now() },
        });
        _persistQueue(next);
      }
      return next;
    });
  } else if (_channel) {
    _channel.send({
      type: 'broadcast',
      event: 'queue_request',
      payload: { song, userId: _userId, sentAt: Date.now() },
    });
    showToast(`Requested "${song.title}" to be added`);
  }
}

export function removeFromRoomQueue(songId) {
  roomQueue.update(q => {
    const next = q.filter(s => String(s.id) !== String(songId));
    if (_isHost && _channel) {
      _channel.send({
        type: 'broadcast',
        event: 'state',
        payload: { action: 'queue_update', queue: next, sentAt: Date.now() },
      });
      _persistQueue(next);
    }
    return next;
  });
}

// ── Polling (normalized option objects matching RoomPlayer.svelte) ─────────────
export function broadcastPoll(question, options) {
  if (!_isHost || !_channel) return;
  const poll = {
    question,
    options: options.map(text => ({ text, votes: 0, voters: [] })),
    active: true,
    createdAt: Date.now(),
  };
  roomPoll.set(poll);
  _channel.send({ type: 'broadcast', event: 'poll', payload: poll });
}

export function votePoll(optionIdx) {
  if (!_channel || !_userId) return;
  const poll = get(roomPoll);
  if (!poll?.active || !poll.options?.[optionIdx]) return;
  const updatedOptions = poll.options.map((opt, idx) => {
    const filtered = (opt.voters || []).filter(v => v !== _userId);
    const voters = idx === optionIdx ? [...filtered, _userId] : filtered;
    return { ...opt, voters, votes: voters.length };
  });
  const nextPoll = { ...poll, options: updatedOptions };
  roomPoll.set(nextPoll);
  _channel.send({ type: 'broadcast', event: 'poll', payload: nextPoll });
}

export function roomTogglePlay() {
  if (!_isHost) {
    if (get(coHostMode) && _channel) {
      _channel.send({ type: 'broadcast', event: 'cohost_ctrl', payload: { cmd: 'toggle' } });
    }
    return;
  }
  const audio = _getAudio();
  if (audio.paused) broadcastResume();
  else broadcastPause();
}

export function roomSeek(t) {
  if (!_isHost) {
    if (get(coHostMode) && _channel) {
      _channel.send({ type: 'broadcast', event: 'cohost_ctrl', payload: { cmd: 'seek', pos: t } });
    }
    return;
  }
  broadcastSeek(t);
}

export function roomSetVolume(v) {
  const audio = _getAudio();
  audio.volume = Math.max(0, Math.min(1, v));
}

export function nextTrack() {
  if (!_isHost) {
    if (get(coHostMode) && _channel) {
      _channel.send({ type: 'broadcast', event: 'cohost_ctrl', payload: { cmd: 'next' } });
    }
    return;
  }
  broadcastSkipNext();
}

export function prevTrack() {
  if (!_isHost) {
    if (get(coHostMode) && _channel) {
      _channel.send({ type: 'broadcast', event: 'cohost_ctrl', payload: { cmd: 'prev' } });
    }
    return;
  }
  broadcastSkipPrev();
}

export function playTrack(song) {
  if (!_isHost) {
    if (get(coHostMode) && _channel && song) {
      _channel.send({ type: 'broadcast', event: 'cohost_ctrl', payload: { cmd: 'play', song } });
    }
    return;
  }
  broadcastPlaySong(song);
}

export function startPoll(question, options) {
  broadcastPoll(question, options);
}

export function endPoll() {
  roomPoll.set(null);
  if (_channel) {
    _channel.send({ type: 'broadcast', event: 'poll', payload: null });
  }
}

export function getInviteLink() {
  const id = _roomId || get(roomId);
  return `${window.location.origin}?room=${id}`;
}

export async function deleteRoom(id) {
  if (_channel) {
    _channel.send({ type: 'broadcast', event: 'terminated', payload: {} });
  }
  await new Promise(r => setTimeout(r, 300));
  try {
    await sb.from('rooms').delete().eq('id', id);
  } catch (e) {
    console.error('[Room] Delete failed:', e.message);
  }
  await leaveRoom();
}

export async function verifyRoomPassword(id, inputPass) {
  try {
    const { data, error } = await sb.rpc('verify_room_passcode', {
      p_room_id: id,
      p_passcode: inputPass || '',
    });
    if (!error) return !!data;
  } catch {}
  // Fallback if RPC wasn't run yet
  try {
    const { data, error } = await sb.from('rooms').select('passcode').eq('id', id).single();
    if (error) throw error;
    if (!data.passcode) return true;
    return data.passcode === inputPass;
  } catch {
    return false;
  }
}

let _persistTimer = null;
function _persistState(song) {
  clearTimeout(_persistTimer);
  _persistTimer = setTimeout(async () => {
    if (!_roomId) return;
    try {
      await sb
        .from('rooms')
        .update({
          current_song: song,
          queue: get(roomQueue),
          status: 'playing',
        })
        .eq('id', _roomId);
    } catch { /* non-critical */ }
  }, 1500);
}

function _persistQueue(q) {
  clearTimeout(_persistTimer);
  _persistTimer = setTimeout(async () => {
    if (!_roomId) return;
    try {
      await sb.from('rooms').update({ queue: q }).eq('id', _roomId);
    } catch { /* non-critical */ }
  }, 2000);
}
