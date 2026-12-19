/**
 * player.js — Dual-Deck Web Audio DSP Engine (Gapless, Crossfade, 10-Band EQ, Normalization)
 *
 * Features:
 *   - Dual alternating decks (deckA / deckB) for zero-gap lookahead preload & equal-power crossfade
 *   - Web Audio API graph: MediaElementSource -> Deck Gain -> 10-Band BiquadFilter EQ -> DynamicsCompressor -> AnalyserNode
 *   - Quality selection (auto / high 320 / balanced 160 / low 96) + offline Capacitor/IDB priority
 *   - Smart Shuffle ('off' | 'on' | 'smart') + Infinite Song Radio Autoplay
 *   - Play Next, Queue Reordering, Playback Speed (0.8x-2.0x), and Sleep Timer
 *   - Non-blocking Play Telemetry hook for Syncy Wrapped
 */
import { writable, derived, get } from 'svelte/store';
import { recordRecentPlay, downloads, isOnline } from '$lib/stores/app.js';
import { resolveOfflinePlaybackUrl } from '$lib/services/offlineStorage.js';
import { getSongRadio } from '$lib/services/musicApi.js';

const PREF_KEY = 'syncy:audio_prefs';
function loadPrefs() {
  try {
    return JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
  } catch {
    return {};
  }
}
function savePrefs(patch) {
  try {
    const next = { ...loadPrefs(), ...patch };
    localStorage.setItem(PREF_KEY, JSON.stringify(next));
  } catch {}
}

export const EQ_FREQS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
export const EQ_PRESETS = {
  flat:      [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  bass:      [6, 5, 4, 2, 0, 0, 0, 1, 2, 2],
  vocal:     [-2, -1, 0, 2, 4, 5, 4, 2, 0, -1],
  club:      [5, 4, 2, 0, -1, 1, 3, 4, 4, 3],
  latenight: [3, 2, 1, 0, -1, -1, 0, -2, -3, -4],
};

const prefs = typeof window !== 'undefined' ? loadPrefs() : {};

// ─── Reactive Playback & DSP Stores ───────────────────────────────────────────
export const queue        = writable([]);
export const qIdx         = writable(0);
export const playing      = writable(false);
export const pos          = writable(0);
export const dur          = writable(0);
export const vol          = writable(typeof prefs.vol === 'number' ? prefs.vol : 0.85);
export const muted        = writable(false);
export const shuffleMode  = writable(prefs.shuffleMode || 'off'); // 'off' | 'on' | 'smart'
export const shuffle      = {
  subscribe: derived(shuffleMode, m => m !== 'off').subscribe,
  set: v => shuffleMode.set(v ? 'on' : 'off'),
  update: fn => shuffleMode.update(m => (fn(m !== 'off') ? 'on' : 'off')),
};
export const repeat       = writable(prefs.repeat || 'off'); // 'off'|'all'|'one'
export const buffering    = writable(false);
export const autoplay     = writable(prefs.autoplay !== false);
export const crossfadeSec = writable(typeof prefs.crossfadeSec === 'number' ? prefs.crossfadeSec : 4);
export const audioQuality = writable(prefs.audioQuality || 'auto'); // 'auto'|'high'|'balanced'|'low'
export const normalization = writable(prefs.normalization !== false);
export const eqEnabled    = writable(!!prefs.eqEnabled);
export const eqPreset     = writable(prefs.eqPreset || 'flat');
export const eqGains      = writable(Array.isArray(prefs.eqGains) && prefs.eqGains.length === 10 ? prefs.eqGains : [...EQ_PRESETS.flat]);
export const playbackRate = writable(1);
export const audioEnergy  = writable(0); // 0..1 bass/mid FFT energy for WaveCanvas

export const sleepMode         = writable('off'); // 'off' | 'track' | number (epoch ms)
export const sleepRemainingSec = writable(0);

export const currentSong = derived([queue, qIdx], ([$q, $i]) => $q[$i] ?? null);
export const pct         = derived([pos, dur], ([$p, $d]) => ($d > 0 ? ($p / $d) * 100 : 0));

// Persist preferences safely
if (typeof window !== 'undefined') {
  vol.subscribe(v => savePrefs({ vol: v }));
  shuffleMode.subscribe(m => savePrefs({ shuffleMode: m }));
  repeat.subscribe(r => savePrefs({ repeat: r }));
  autoplay.subscribe(a => savePrefs({ autoplay: a }));
  crossfadeSec.subscribe(c => savePrefs({ crossfadeSec: c }));
  audioQuality.subscribe(q => savePrefs({ audioQuality: q }));
  normalization.subscribe(n => savePrefs({ normalization: n }));
  eqEnabled.subscribe(e => savePrefs({ eqEnabled: e }));
  eqPreset.subscribe(p => savePrefs({ eqPreset: p }));
  eqGains.subscribe(g => savePrefs({ eqGains: g }));
}

// ─── Telemetry & Remote Connect Hooks ─────────────────────────────────────────
let _telemetryHook = null;
export function registerTelemetryHook(fn) {
  _telemetryHook = fn;
}

let _remoteTransport = null; // { isActive: () => bool, send: (action, payload) => bool }
export function registerRemoteTransport(handler) {
  _remoteTransport = handler;
}
function _dispatchRemote(action, payload = {}) {
  if (_remoteTransport?.isActive?.()) {
    return !!_remoteTransport.send(action, payload);
  }
  return false;
}

/**
 * Restores persisted playback queue, index, and seek offset cleanly after reload
 * without auto-playing unprompted, while priming deckA so pressing Play resumes instantly.
 */
export async function restorePlaybackSnapshot({ queueList, idx = 0, seekPos = 0 } = {}) {
  if (!Array.isArray(queueList) || queueList.length === 0) return;
  const safeIdx = Math.max(0, Math.min(Number(idx) || 0, queueList.length - 1));
  queue.set(queueList);
  qIdx.set(safeIdx);
  const song = queueList[safeIdx];
  if (!song) return;

  playing.set(false);
  pos.set(Math.max(0, Number(seekPos) || 0));
  dur.set(Number(song.duration) || 0);
  _updateMediaMetadata(song);

  try {
    const srcUrl = await _resolveSongSrc(song);
    if (!srcUrl) return;
    const a = getAudio();
    if (!a) return;
    a.src = srcUrl;
    const targetPos = Math.max(0, Number(seekPos) || 0);
    if (targetPos > 0) {
      const onMeta = () => {
        try {
          if (isFinite(a.duration) && targetPos < a.duration) {
            a.currentTime = targetPos;
            pos.set(targetPos);
          }
        } catch {}
        a.removeEventListener('loadedmetadata', onMeta);
      };
      a.addEventListener('loadedmetadata', onMeta);
    }
  } catch {}
}

/**
 * Applies remote Syncy Connect device's live playback state cleanly onto this UI
 * while Pause/Play/Seek commands continue routing to the active remote target.
 */
export function applyRemoteMirrorState({ song, queueList, idx, playingState, curPos, durationVal } = {}) {
  if (Array.isArray(queueList) && queueList.length > 0) {
    queue.set(queueList);
    qIdx.set(Math.max(0, Math.min(Number(idx) || 0, queueList.length - 1)));
  } else if (song) {
    const curQ = get(queue);
    const found = curQ.findIndex(s => String(s.id) === String(song.id));
    if (found >= 0) {
      qIdx.set(found);
    } else {
      queue.set([song, ...curQ]);
      qIdx.set(0);
    }
  }
  if (typeof playingState === 'boolean') playing.set(playingState);
  if (typeof curPos === 'number') pos.set(curPos);
  if (typeof durationVal === 'number' && durationVal > 0) dur.set(durationVal);
}

// ─── Dual-Deck Web Audio Graph ────────────────────────────────────────────────
let _decks = null; // [{ el, gainNode }, { el, gainNode }]
let _activeIdx = 0;
let _ctx = null;
let _masterGain = null;
let _eqFilters = [];
let _compressor = null;
let _analyser = null;
let _freqData = null;
let _rafId = null;

let _preloadedIndex = -1;
let _preloadedUrl = '';
let _isCrossfading = false;
let _crossfadeStartedForSongId = null;
let _playedCountForTrack = 0;
let _lastSongIdForTelemetry = null;
let _telemetrySongRef = null;
let _telemetryReportedForSong = false;
let _sleepInterval = null;
let _smartShuffleCounter = 0;

function _emitTelemetry(song, msPlayed, completed) {
  if (!_telemetryHook || !song?.id) return;
  try {
    _telemetryHook({
      songId: String(song.id),
      title: String(song.title || 'Unknown'),
      artist: String(song.artist || 'Unknown Artist'),
      coverUrl: String(song.coverUrl || song.art || ''),
      msPlayed: Math.max(1000, Math.round(Number(msPlayed) || 0)),
      completed: !!completed,
      source: String(song.source || 'jiosaavn'),
      playedAt: Date.now(),
    });
  } catch {}
}

function _flushPendingTelemetry() {
  if (_telemetrySongRef?.id && !_telemetryReportedForSong && _decks?.[_activeIdx]?.el) {
    const secs = _decks[_activeIdx].el.currentTime || 0;
    if (secs >= 5) {
      _telemetryReportedForSong = true;
      _emitTelemetry(_telemetrySongRef, secs * 1000, false);
    }
  }
}

function _ensureAudioContext() {
  if (typeof window === 'undefined' || _ctx) return;
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return;

  try {
    _ctx = new AudioCtx();
    _masterGain = _ctx.createGain();
    _masterGain.gain.value = get(muted) ? 0 : get(vol);

    // 10-band EQ filters
    _eqFilters = EQ_FREQS.map((freq, idx) => {
      const f = _ctx.createBiquadFilter();
      f.type = idx === 0 ? 'lowshelf' : idx === EQ_FREQS.length - 1 ? 'highshelf' : 'peaking';
      f.frequency.value = freq;
      f.Q.value = 1.4;
      f.gain.value = get(eqEnabled) ? (get(eqGains)[idx] || 0) : 0;
      return f;
    });

    // Loudness Normalization + Headroom Limiter
    _compressor = _ctx.createDynamicsCompressor();
    _applyNormalization(get(normalization));

    _analyser = _ctx.createAnalyser();
    _analyser.fftSize = 64;
    _analyser.smoothingTimeConstant = 0.8;
    _freqData = new Uint8Array(_analyser.frequencyBinCount);

    // Connect graph: masterGain -> eq[0..9] -> compressor -> analyser -> destination
    let prev = _masterGain;
    for (const f of _eqFilters) {
      prev.connect(f);
      prev = f;
    }
    prev.connect(_compressor);
    _compressor.connect(_analyser);
    _analyser.connect(_ctx.destination);

    // Wire both decks into masterGain
    for (const d of _decks) {
      d.srcNode = _ctx.createMediaElementSource(d.el);
      d.gainNode = _ctx.createGain();
      d.gainNode.gain.value = d === _decks[_activeIdx] ? 1 : 0;
      d.srcNode.connect(d.gainNode);
      d.gainNode.connect(_masterGain);
      d.el.volume = 1; // volume controlled via _masterGain + deck gainNodes
    }
  } catch (err) {
    console.warn('[Syncy/DSP] Falling back to direct element audio:', err.message);
    _ctx = null;
  }
}

function _applyNormalization(enabled) {
  if (!_compressor || !_ctx) return;
  const now = _ctx.currentTime;
  if (enabled) {
    _compressor.threshold.setValueAtTime(-16, now);
    _compressor.knee.setValueAtTime(14, now);
    _compressor.ratio.setValueAtTime(4, now);
    _compressor.attack.setValueAtTime(0.005, now);
    _compressor.release.setValueAtTime(0.25, now);
  } else {
    _compressor.threshold.setValueAtTime(0, now);
    _compressor.ratio.setValueAtTime(1, now);
  }
}

function _syncEqToNodes() {
  if (!_eqFilters.length || !_ctx) return;
  const enabled = get(eqEnabled);
  const gains = get(eqGains);
  const now = _ctx.currentTime;
  _eqFilters.forEach((f, i) => {
    f.gain.setTargetAtTime(enabled ? (gains[i] || 0) : 0, now, 0.03);
  });
}

function _syncVolume() {
  const target = get(muted) ? 0 : get(vol);
  if (_masterGain && _ctx) {
    _masterGain.gain.setTargetAtTime(target, _ctx.currentTime, 0.02);
  } else if (_decks) {
    for (const d of _decks) {
      if (d === _decks[_activeIdx] && !_isCrossfading) d.el.volume = target;
    }
  }
}

function _makeDeck(idx) {
  const el = new Audio();
  el.crossOrigin = 'anonymous';
  el.preload = 'auto';

  el.addEventListener('timeupdate', () => {
    if (_activeIdx !== idx) return;
    pos.set(el.currentTime);
    _handleProgressTick(el);
  });
  el.addEventListener('durationchange', () => {
    if (_activeIdx === idx) dur.set(isFinite(el.duration) ? el.duration : 0);
  });
  el.addEventListener('play', () => {
    if (_activeIdx === idx) {
      playing.set(true);
      buffering.set(false);
      _startRAF();
    }
  });
  el.addEventListener('pause', () => {
    if (_activeIdx === idx && !_isCrossfading) {
      playing.set(false);
      _stopRAF();
    }
  });
  el.addEventListener('waiting', () => {
    if (_activeIdx === idx) buffering.set(true);
  });
  el.addEventListener('canplay', () => {
    if (_activeIdx === idx) buffering.set(false);
  });
  el.addEventListener('error', () => {
    if (_activeIdx !== idx) return;
    const cur = get(currentSong);
    if (cur?.proxyUrl && el.src !== new URL(cur.proxyUrl, window.location.origin).href) {
      el.src = cur.proxyUrl;
      el.play().catch(() => {
        playing.set(false);
        buffering.set(false);
      });
      return;
    }
    playing.set(false);
    buffering.set(false);
  });
  el.addEventListener('ended', () => {
    if (_activeIdx !== idx) return;
    if (curSongCheck()) {
      const cur = get(currentSong);
      if (cur?.id && !_telemetryReportedForSong) {
        _telemetryReportedForSong = true;
        _emitTelemetry(cur, (el.duration || el.currentTime || 30) * 1000, true);
      }
    }
    if (get(sleepMode) === 'track') {
      sleepMode.set('off');
      playing.set(false);
      return;
    }
    _advanceToNext(true);
  });

  function curSongCheck() {
    const c = get(currentSong);
    return !!(c?.id && c.id === _lastSongIdForTelemetry);
  }

  return { el, srcNode: null, gainNode: null };
}

export function getAudio() {
  if (typeof window === 'undefined') return null;
  if (!_decks) {
    _decks = [_makeDeck(0), _makeDeck(1)];
    _decks[0].el.volume = get(muted) ? 0 : get(vol);
    _decks[1].el.volume = 0;

    vol.subscribe(_syncVolume);
    muted.subscribe(_syncVolume);
    normalization.subscribe(_applyNormalization);
    eqEnabled.subscribe(_syncEqToNodes);
    eqGains.subscribe(_syncEqToNodes);
    playbackRate.subscribe(r => {
      if (_decks) _decks.forEach(d => (d.el.playbackRate = r));
    });

    _initMediaSession();
  }
  return _decks[_activeIdx].el;
}

function _trackPosition() {
  const el = _decks?.[_activeIdx]?.el;
  if (el && !el.paused) {
    pos.set(el.currentTime);
    _handleProgressTick(el);
  }
  if (_analyser && _freqData && get(playing)) {
    _analyser.getByteFrequencyData(_freqData);
    // Focus on sub-bass + kick bins (0..5)
    let sum = 0;
    for (let i = 0; i < 6; i++) sum += _freqData[i] || 0;
    audioEnergy.set(Math.min(1, sum / (6 * 220)));
  } else {
    audioEnergy.set(0);
  }
  _rafId = requestAnimationFrame(_trackPosition);
}

function _startRAF() {
  if (!_rafId) _rafId = requestAnimationFrame(_trackPosition);
}
function _stopRAF() {
  if (_rafId) {
    cancelAnimationFrame(_rafId);
    _rafId = null;
  }
  audioEnergy.set(0);
}

// ─── Bitrate & Offline URL Resolver ───────────────────────────────────────────
async function _resolveSongSrc(song) {
  if (!song) return '';
  try {
    const dlRecord = get(downloads)?.[song.id] || song;
    const offlineUrl = await resolveOfflinePlaybackUrl(song, dlRecord);
    if (offlineUrl) return offlineUrl;
  } catch {}

  const qPref = get(audioQuality);
  const urls = song.urls || {};
  let tier = qPref;
  if (tier === 'auto') {
    const conn = typeof navigator !== 'undefined' ? navigator.connection : null;
    if (conn?.saveData || conn?.effectiveType === '2g' || conn?.effectiveType === 'slow-2g') tier = 'low';
    else if (conn?.effectiveType === '3g') tier = 'balanced';
    else tier = 'high';
  }
  let chosen = '';
  if (tier === 'low' && urls.low) chosen = urls.low;
  else if (tier === 'balanced' && (urls.medium || urls.low)) chosen = urls.medium || urls.low;
  else chosen = urls.high || song.url || song.proxyUrl || '';

  // Route CORS-restricted Jamendo CDN URLs cleanly through Syncy proxy stream endpoint
  if (chosen.includes('jamendo.com') && song.proxyUrl) return song.proxyUrl;
  return chosen;
}

function _peekNextIndex() {
  const r = get(repeat);
  const q = get(queue);
  const i = get(qIdx);
  if (!q.length) return -1;
  if (r === 'one') return i;
  if (get(shuffleMode) !== 'off' && q.length > 1) {
    let nxt = Math.floor(Math.random() * q.length);
    if (nxt === i) nxt = (i + 1) % q.length;
    return nxt;
  }
  if (i + 1 < q.length) return i + 1;
  return r === 'all' ? 0 : -1;
}

// ─── Lookahead Preload + Equal-Power Crossfade + Telemetry ────────────────────
function _handleProgressTick(el) {
  const d = el.duration;
  if (!isFinite(d) || d <= 0) return;
  const remaining = d - el.currentTime;
  const cur = get(currentSong);

  // Trigger telemetry once user listens >= 8s (or >= 40% of short track)
  if (cur?.id && cur.id === _lastSongIdForTelemetry && !_telemetryReportedForSong) {
    if (el.currentTime >= Math.min(8, d * 0.4)) {
      _telemetryReportedForSong = true;
      _emitTelemetry(cur, Math.max(Math.round(d * 1000) * 0.5, Math.round(el.currentTime * 1000)), el.currentTime >= d * 0.8);
    }
  }

  // 1. Preload next track 15s before end
  const nextIdx = _peekNextIndex();
  if (remaining <= 15 && nextIdx >= 0 && nextIdx !== _preloadedIndex) {
    const nxtSong = get(queue)[nextIdx];
    if (nxtSong) {
      _preloadedIndex = nextIdx;
      _resolveSongSrc(nxtSong).then(url => {
        if (!url || !_decks) return;
        const standby = _decks[1 - _activeIdx].el;
        if (_preloadedUrl !== url) {
          _preloadedUrl = url;
          standby.src = url;
          standby.preload = 'auto';
        }
      });
    }
  }

  // 2. Equal-power crossfade when <= crossfadeSec left
  const cf = get(crossfadeSec);
  if (
    cf > 0 &&
    get(repeat) !== 'one' &&
    remaining <= cf &&
    remaining > 0.25 &&
    nextIdx >= 0 &&
    cur?.id &&
    _crossfadeStartedForSongId !== cur.id &&
    !_isCrossfading
  ) {
    const nxtSong = get(queue)[nextIdx];
    if (nxtSong) {
      _crossfadeStartedForSongId = cur.id;
      _executeCrossfade(nextIdx, nxtSong, Math.min(cf, remaining));
    }
  }
}

async function _executeCrossfade(nextIdx, nextSong, durationSec) {
  if (!_decks || _isCrossfading) return;
  const outIdx = _activeIdx;
  const inIdx = 1 - outIdx;
  const outDeck = _decks[outIdx];
  const inDeck = _decks[inIdx];

  const srcUrl = _preloadedIndex === nextIdx && _preloadedUrl
    ? _preloadedUrl
    : await _resolveSongSrc(nextSong);
  if (!srcUrl) return;

  _isCrossfading = true;
  if (inDeck.el.src !== new URL(srcUrl, window.location.origin).href) {
    inDeck.el.src = srcUrl;
  }
  inDeck.el.currentTime = 0;
  inDeck.el.playbackRate = get(playbackRate);

  _activeIdx = inIdx;
  qIdx.set(nextIdx);
  pos.set(0);
  dur.set(isFinite(inDeck.el.duration) ? inDeck.el.duration : 0);
  _lastSongIdForTelemetry = nextSong.id;
  _telemetrySongRef = nextSong;
  _telemetryReportedForSong = false;
  _updateMediaMetadata(nextSong);
  recordRecentPlay(nextSong);

  try {
    await _resumeContext();
    await inDeck.el.play();
  } catch {
    _isCrossfading = false;
    return;
  }

  if (_ctx && outDeck.gainNode && inDeck.gainNode) {
    const now = _ctx.currentTime;
    const steps = 16;
    const outCurve = new Float32Array(steps);
    const inCurve = new Float32Array(steps);
    for (let i = 0; i < steps; i++) {
      const t = i / (steps - 1);
      outCurve[i] = Math.cos(t * Math.PI * 0.5);
      inCurve[i] = Math.sin(t * Math.PI * 0.5);
    }
    outDeck.gainNode.gain.setValueCurveAtTime(outCurve, now, durationSec);
    inDeck.gainNode.gain.setValueCurveAtTime(inCurve, now, durationSec);
  }

  setTimeout(() => {
    outDeck.el.pause();
    outDeck.el.currentTime = 0;
    if (outDeck.gainNode && _ctx) outDeck.gainNode.gain.setValueAtTime(0, _ctx.currentTime);
    if (inDeck.gainNode && _ctx) inDeck.gainNode.gain.setValueAtTime(1, _ctx.currentTime);
    _isCrossfading = false;
    _preloadedIndex = -1;
    _preloadedUrl = '';
  }, durationSec * 1000 + 80);
}

async function _resumeContext() {
  _ensureAudioContext();
  if (_ctx?.state === 'suspended') {
    try {
      await _ctx.resume();
    } catch {}
  }
}

// ─── Media Session API ────────────────────────────────────────────────────────
function _initMediaSession() {
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.setActionHandler('play', () => togglePlay());
  navigator.mediaSession.setActionHandler('pause', () => togglePlay());
  navigator.mediaSession.setActionHandler('previoustrack', () => skipPrev());
  navigator.mediaSession.setActionHandler('nexttrack', () => skipNext());
  navigator.mediaSession.setActionHandler('seekto', d => {
    if (d.seekTime != null) seekTo(d.seekTime);
  });
  navigator.mediaSession.setActionHandler('seekbackward', () => {
    const a = getAudio();
    if (a) seekTo(Math.max(0, a.currentTime - 10));
  });
  navigator.mediaSession.setActionHandler('seekforward', () => {
    const a = getAudio();
    if (a) seekTo(a.currentTime + 10);
  });
}

function _updateMediaMetadata(song) {
  if (!song || !('mediaSession' in navigator)) return;
  const artworks = song.coverUrl
    ? [
        { src: song.coverUrl, sizes: '96x96', type: 'image/jpeg' },
        { src: song.coverUrl, sizes: '128x128', type: 'image/jpeg' },
        { src: song.coverUrl, sizes: '256x256', type: 'image/jpeg' },
        { src: song.coverUrl, sizes: '512x512', type: 'image/jpeg' },
      ]
    : [];
  navigator.mediaSession.metadata = new MediaMetadata({
    title: song.title || 'Unknown',
    artist: song.artist || 'Unknown Artist',
    album: song.album || 'Syncy',
    artwork: artworks,
  });
}

// ─── Playback & Queue Public API ──────────────────────────────────────────────
export async function playSong(song) {
  if (!song) return;
  if (_dispatchRemote('play_song', { song, queueList: get(queue), idx: get(qIdx) })) {
    _updateMediaMetadata(song);
    recordRecentPlay(song);
    return;
  }
  const srcUrl = await _resolveSongSrc(song);
  if (!srcUrl) return;

  getAudio();
  await _resumeContext();

  // Stop any standby deck immediately on hard switch
  const other = _decks[1 - _activeIdx];
  other.el.pause();
  if (other.gainNode && _ctx) other.gainNode.gain.setValueAtTime(0, _ctx.currentTime);

  const active = _decks[_activeIdx];
  if (active.gainNode && _ctx) active.gainNode.gain.setValueAtTime(1, _ctx.currentTime);

  _flushPendingTelemetry();
  _isCrossfading = false;
  _crossfadeStartedForSongId = null;
  _preloadedIndex = -1;
  _preloadedUrl = '';
  _lastSongIdForTelemetry = song.id;
  _telemetrySongRef = song;
  _telemetryReportedForSong = false;

  buffering.set(true);
  active.el.src = srcUrl;
  active.el.currentTime = 0;
  active.el.playbackRate = get(playbackRate);
  pos.set(0);
  dur.set(0);
  _updateMediaMetadata(song);
  recordRecentPlay(song);

  active.el.play().catch(e => {
    console.warn('[Syncy/play]', e.message);
    playing.set(false);
    buffering.set(false);
  });
}

export async function togglePlay() {
  if (_dispatchRemote('toggle_play')) return;
  const a = getAudio();
  const s = get(currentSong);
  if (!s || !a) return;
  await _resumeContext();
  if (!a.src || a.networkState === 0) {
    playSong(s);
    return;
  }
  if (get(playing)) a.pause();
  else a.play().catch(() => {});
}

export function seekTo(t) {
  const target = Math.max(0, t);
  if (_dispatchRemote('seek', { seekPos: target })) {
    pos.set(target);
    return;
  }
  const a = getAudio();
  if (a) {
    a.currentTime = target;
    pos.set(a.currentTime);
  }
}

async function _advanceToNext(fromEnded = false) {
  const r = get(repeat);
  const q = get(queue);
  const i = get(qIdx);
  if (!q.length) return;

  if (fromEnded && r === 'one') {
    const a = getAudio();
    if (a) {
      a.currentTime = 0;
      a.play().catch(() => {});
    }
    return;
  }

  // Smart Shuffle: inject a fresh Radio discovery track every 3rd advance
  if (get(shuffleMode) === 'smart' && get(isOnline)) {
    _smartShuffleCounter++;
    if (_smartShuffleCounter % 3 === 0) {
      const seed = get(currentSong) || q[i];
      const rec = await getSongRadio(seed, 8);
      const qIds = new Set(q.map(s => String(s.id)));
      const pick = rec.find(s => !qIds.has(String(s.id)));
      if (pick) {
        const smartTrack = { ...pick, _smartAdded: true };
        const insertAt = i + 1;
        queue.update(list => [...list.slice(0, insertAt), smartTrack, ...list.slice(insertAt)]);
        qIdx.set(insertAt);
        playSong(smartTrack);
        return;
      }
    }
  }

  let next = _peekNextIndex();
  if (next < 0) {
    if (get(autoplay) && get(isOnline)) {
      const seed = q[q.length - 1];
      const radioSongs = await getSongRadio(seed, 15);
      const existing = new Set(q.map(s => String(s.id)));
      const fresh = radioSongs.filter(s => !existing.has(String(s.id)));
      if (fresh.length > 0) {
        const startAt = q.length;
        queue.update(list => [...list, ...fresh]);
        qIdx.set(startAt);
        playSong(fresh[0]);
        return;
      }
    }
    playing.set(false);
    return;
  }

  qIdx.set(next);
  playSong(q[next]);
}

export function skipNext() {
  if (_dispatchRemote('next')) return;
  _advanceToNext(false);
}

export function skipPrev() {
  if (_dispatchRemote('prev')) return;
  const a = getAudio();
  if (a && a.currentTime > 3) {
    a.currentTime = 0;
    pos.set(0);
    return;
  }
  const q = get(queue);
  if (!q.length) return;
  const curr = get(qIdx);
  const next = curr > 0 ? curr - 1 : get(repeat) === 'all' ? q.length - 1 : 0;
  qIdx.set(next);
  playSong(q[next]);
}

export function playNow(song) {
  if (!song) return;
  if (_dispatchRemote('play_now', { song })) {
    applyRemoteMirrorState({ song, playingState: true, curPos: 0, durationVal: song.duration || 0 });
    _updateMediaMetadata(song);
    recordRecentPlay(song);
    return;
  }
  const q = get(queue);
  const idx = q.findIndex(s => String(s.id) === String(song.id));
  if (idx >= 0) {
    qIdx.set(idx);
    playSong(song);
    return;
  }
  queue.update(q2 => {
    const nq = [...q2, song];
    qIdx.set(nq.length - 1);
    return nq;
  });
  playSong(song);
}

export function playPlaylist(tracks = [], startIdx = 0) {
  if (!Array.isArray(tracks) || tracks.length === 0) return;
  const safeIdx = Math.max(0, Math.min(startIdx, tracks.length - 1));
  if (_dispatchRemote('play_queue', { queueList: tracks.slice(0, 80), idx: safeIdx })) {
    applyRemoteMirrorState({
      song: tracks[safeIdx],
      queueList: tracks.slice(0, 80),
      idx: safeIdx,
      playingState: true,
      curPos: 0,
      durationVal: tracks[safeIdx]?.duration || 0,
    });
    _updateMediaMetadata(tracks[safeIdx]);
    recordRecentPlay(tracks[safeIdx]);
    return;
  }
  queue.set(tracks);
  qIdx.set(safeIdx);
  playSong(tracks[safeIdx]);
}

export function playNext(song) {
  if (!song) return;
  if (_dispatchRemote('play_next', { song })) return;
  const q = get(queue);
  const cur = get(qIdx);
  if (!q.length) {
    playNow(song);
    return;
  }
  const filtered = q.filter(s => String(s.id) !== String(song.id));
  const curSong = q[cur];
  const newCurIdx = curSong ? filtered.findIndex(s => String(s.id) === String(curSong.id)) : 0;
  const insertAt = Math.max(0, newCurIdx + 1);
  const nextQueue = [...filtered.slice(0, insertAt), song, ...filtered.slice(insertAt)];
  queue.set(nextQueue);
  if (newCurIdx >= 0) qIdx.set(newCurIdx);
}

export function addToQueue(song) {
  if (!song) return;
  queue.update(q => (q.find(s => String(s.id) === String(song.id)) ? q : [...q, song]));
  _dispatchRemote('enqueue', { song });
}

export function reorderQueue(fromIdx, toIdx) {
  const q = [...get(queue)];
  if (fromIdx < 0 || toIdx < 0 || fromIdx >= q.length || toIdx >= q.length || fromIdx === toIdx) return;
  const curSong = q[get(qIdx)];
  const [moved] = q.splice(fromIdx, 1);
  q.splice(toIdx, 0, moved);
  queue.set(q);
  if (curSong) {
    const nextIdx = q.findIndex(s => String(s.id) === String(curSong.id));
    if (nextIdx >= 0) qIdx.set(nextIdx);
  }
  _dispatchRemote('reorder_queue', { fromIdx, toIdx });
}

export function removeFromQueue(i) {
  const cur = get(qIdx);
  queue.update(q => q.filter((_, j) => j !== i));
  if (i < cur) qIdx.update(j => j - 1);
  else if (i === cur) qIdx.update(j => Math.min(j, Math.max(0, get(queue).length - 1)));
  _dispatchRemote('remove_queue', { removeIdx: i });
}

export function clearQueue() {
  if (_dispatchRemote('clear_queue')) {
    queue.set([]);
    qIdx.set(0);
    playing.set(false);
    pos.set(0);
    dur.set(0);
    return;
  }
  if (_decks) {
    for (const d of _decks) {
      d.el.pause();
      d.el.src = '';
    }
  }
  queue.set([]);
  qIdx.set(0);
  playing.set(false);
  pos.set(0);
  dur.set(0);
  _stopRAF();
}

export function setPlayerVolume(v) {
  const clamped = Math.max(0, Math.min(1, Number(v) || 0));
  vol.set(clamped);
  _dispatchRemote('set_vol', { volVal: clamped });
}

export function togglePlayerMute() {
  muted.update(m => {
    const nxt = !m;
    _dispatchRemote('set_muted', { muteVal: nxt });
    return nxt;
  });
}

export async function startRadio(seedSong) {
  if (!seedSong) return false;
  const radio = await getSongRadio(seedSong, 20);
  const tracks = [seedSong, ...radio.filter(s => String(s.id) !== String(seedSong.id))];
  if (_dispatchRemote('play_queue', { queueList: tracks.slice(0, 60), idx: 0 })) {
    applyRemoteMirrorState({
      song: tracks[0],
      queueList: tracks.slice(0, 60),
      idx: 0,
      playingState: true,
      curPos: 0,
      durationVal: tracks[0]?.duration || 0,
    });
    return true;
  }
  queue.set(tracks);
  qIdx.set(0);
  await playSong(tracks[0]);
  return true;
}

export function applyEqPreset(name) {
  if (name === 'custom') {
    eqPreset.set('custom');
    eqEnabled.set(true);
    return;
  }
  const curve = EQ_PRESETS[name];
  if (!curve) return;
  eqPreset.set(name);
  eqGains.set([...curve]);
  eqEnabled.set(name !== 'flat');
}

export function setEqBand(bandIdx, dbValue) {
  eqPreset.set('custom');
  eqEnabled.set(true);
  eqGains.update(arr => {
    const next = [...arr];
    next[bandIdx] = Math.max(-12, Math.min(12, dbValue));
    return next;
  });
}

export function cycleShuffleMode() {
  shuffleMode.update(m => (m === 'off' ? 'on' : m === 'on' ? 'smart' : 'off'));
}

export function setSleepTimer(option) {
  if (_sleepInterval) {
    clearInterval(_sleepInterval);
    _sleepInterval = null;
  }
  if (!option || option === 'off') {
    sleepMode.set('off');
    sleepRemainingSec.set(0);
    return;
  }
  if (option === 'track' || option === 'end') {
    sleepMode.set('track');
    sleepRemainingSec.set(0);
    return;
  }
  const endAt = Date.now() + Number(option) * 60_000;
  sleepMode.set(endAt);
  sleepRemainingSec.set(Math.round((endAt - Date.now()) / 1000));
  _sleepInterval = setInterval(() => {
    const left = Math.max(0, Math.round((endAt - Date.now()) / 1000));
    sleepRemainingSec.set(left);
    if (left <= 0) {
      clearInterval(_sleepInterval);
      _sleepInterval = null;
      sleepMode.set('off');
      const a = getAudio();
      if (a && !a.paused) a.pause();
    }
  }, 1000);
}
