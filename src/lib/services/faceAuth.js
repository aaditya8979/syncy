/**
 * faceAuth.js — Client-side Face Embedding + Active Liveness Detection
 *
 * Uses @vladmandic/face-api with local offline models (/models/*):
 *   - tiny_face_detector (fast mobile-friendly detection)
 *   - face_landmark_68_tiny (EAR blink + head yaw liveness check)
 *   - face_recognition (128-d face descriptor vector)
 *
 * Raw camera images never leave the device — only the 128-d embedding vector
 * is sent to the Syncy API for cross-device matching and session issuance.
 */
import { API_BASE } from '$lib/services/musicApi.js';
import { sb } from '$lib/services/supabase.js';

const TOKEN_KEY = 'syncy:session_token';
let faceapi = null;
let modelsLoaded = false;
let modelLoadPromise = null;

function apiUrl(path) {
  return `${API_BASE}${path}`;
}

export async function loadFaceModels() {
  if (modelsLoaded) return;
  if (modelLoadPromise) return modelLoadPromise;

  modelLoadPromise = (async () => {
    faceapi = await import('@vladmandic/face-api');
    const modelUrl = '/models';
    await Promise.all([
      faceapi.nets.tinyFaceDetector.loadFromUri(modelUrl),
      faceapi.nets.faceLandmark68TinyNet.loadFromUri(modelUrl),
      faceapi.nets.faceRecognitionNet.loadFromUri(modelUrl),
    ]);
    modelsLoaded = true;
  })();

  return modelLoadPromise;
}

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function computeEAR(eye) {
  // 6 points around an eye
  const A = dist(eye[1], eye[5]);
  const B = dist(eye[2], eye[4]);
  const C = dist(eye[0], eye[3]);
  return C > 0 ? (A + B) / (2 * C) : 0.3;
}

function computeYawRatio(positions) {
  const nose = positions[30];
  const leftJaw = positions[0];
  const rightJaw = positions[16];
  const total = dist(leftJaw, rightJaw);
  if (total <= 0) return 0.5;
  return dist(leftJaw, nose) / total;
}

/**
 * Extracts a single frame's detection + landmarks, and optionally computes the 128-d descriptor.
 * Skipping withFaceDescriptor() during initial alignment keeps UI rendering silky smooth (~15ms/frame).
 */
export async function detectFaceFrame(videoEl, { needDescriptor = true } = {}) {
  await loadFaceModels();
  if (!videoEl || videoEl.readyState < 2) return null;

  const opts = new faceapi.TinyFaceDetectorOptions({ inputSize: 160, scoreThreshold: 0.45 });
  const baseTask = faceapi.detectSingleFace(videoEl, opts).withFaceLandmarks(true);
  const result = needDescriptor ? await baseTask.withFaceDescriptor() : await baseTask;

  if (!result) return null;

  const pts = result.landmarks.positions;
  const leftEAR = computeEAR(result.landmarks.getLeftEye());
  const rightEAR = computeEAR(result.landmarks.getRightEye());
  const ear = (leftEAR + rightEAR) / 2;
  const yaw = computeYawRatio(pts);

  return {
    score: result.detection.score,
    ear,
    yaw,
    descriptor: result.descriptor ? Array.from(result.descriptor) : null,
  };
}

/**
 * Stateful active liveness tracker across live camera frames.
 * Passes when user exhibits a natural blink (EAR dip) OR a gentle head turn (yaw shift)
 * across ≥ 3 valid face frames, then averages the descriptors for stability.
 */
export function createLivenessTracker() {
  let baselineEar = null;
  let baselineYaw = null;
  let sawBlink = false;
  let sawTurn = false;
  let stableFrames = [];

  return {
    push(frame) {
      if (!frame) {
        return { detected: false, livenessPassed: false, hint: 'Center your face inside the ring' };
      }

      if (baselineEar === null) baselineEar = frame.ear;
      else baselineEar = baselineEar * 0.8 + frame.ear * 0.2;

      if (baselineYaw === null) baselineYaw = frame.yaw;

      // Blink detected: sharp EAR drop relative to running baseline or absolute < 0.22
      if (frame.ear < Math.min(0.22, baselineEar * 0.82)) {
        sawBlink = true;
      }

      // Head turn / live depth shift detected
      if (Math.abs(frame.yaw - baselineYaw) > 0.06) {
        sawTurn = true;
      }

      // Collect well-centered frontal frames when descriptor was extracted
      if (frame.score >= 0.52 && Array.isArray(frame.descriptor)) {
        stableFrames.push(frame.descriptor);
        if (stableFrames.length > 3) stableFrames.shift();
      }

      const livenessPassed = (sawBlink || sawTurn) && stableFrames.length >= 2;

      let hint = 'Blink once or turn head slightly';
      if (livenessPassed) hint = 'Live face verified!';
      else if (stableFrames.length < 2) hint = 'Hold steady inside the ring...';

      return {
        detected: true,
        livenessPassed,
        sawBlink,
        sawTurn,
        framesCount: stableFrames.length,
        hint,
        averagedDescriptor: livenessPassed ? averageDescriptors(stableFrames) : null,
      };
    },
    reset() {
      baselineEar = null;
      baselineYaw = null;
      sawBlink = false;
      sawTurn = false;
      stableFrames = [];
    },
  };
}

function averageDescriptors(list) {
  const len = list[0]?.length || 128;
  const out = new Array(len).fill(0);
  for (const d of list) {
    for (let i = 0; i < len; i++) out[i] += d[i];
  }
  for (let i = 0; i < len; i++) out[i] /= list.length;
  // L2-normalize
  const norm = Math.sqrt(out.reduce((acc, v) => acc + v * v, 0)) || 1;
  return out.map(v => v / norm);
}

async function activateAuthResponse(data) {
  if (data.mode === 'supabase' && data.hashedToken) {
    const { data: verified, error } = await sb.auth.verifyOtp({
      token_hash: data.hashedToken,
      type: 'magiclink',
    });
    if (error) throw error;
    localStorage.removeItem(TOKEN_KEY);
    return verified.user || data.user;
  }
  if (data.token) {
    localStorage.setItem(TOKEN_KEY, data.token);
  }
  return data.user;
}

export async function faceSignup({ username, descriptor, pin, livenessPassed }) {
  const res = await fetch(apiUrl('/api/auth/face/signup'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, descriptor, pin: pin || undefined, livenessPassed }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Face enrollment failed');
  return activateAuthResponse(data);
}

export async function faceLogin({ descriptor, livenessPassed }) {
  const res = await fetch(apiUrl('/api/auth/face/login'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ descriptor, livenessPassed }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Face login failed');
  return activateAuthResponse(data);
}

export async function pinLogin({ username, pin }) {
  const res = await fetch(apiUrl('/api/auth/pin/login'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, pin }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'PIN login failed');
  return activateAuthResponse(data);
}

export function getSyncySessionToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

export async function restoreSyncySession() {
  const token = getSyncySessionToken();
  if (!token) return null;
  try {
    const res = await fetch(apiUrl('/api/auth/me'), {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      if (res.status === 401) localStorage.removeItem(TOKEN_KEY);
      return null;
    }
    const data = await res.json();
    if (data?.user) {
      try {
        localStorage.setItem('syncy:last_user', JSON.stringify(data.user));
      } catch {}
      return data.user;
    }
    return null;
  } catch {
    // True offline fallback: restore last authenticated local profile so offline downloads still open!
    try {
      const cached = localStorage.getItem('syncy:last_user');
      return cached ? JSON.parse(cached) : null;
    } catch {
      return null;
    }
  }
}

export async function logoutEverywhere() {
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem('syncy:last_user');
  } catch {}
  try {
    await sb.auth.signOut();
  } catch {}
}
