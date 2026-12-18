<script>
  import { onMount, onDestroy, createEventDispatcher } from 'svelte';
  import { loadFaceModels, detectFaceFrame, createLivenessTracker } from '$lib/services/faceAuth.js';

  export let active = true;
  export let busy = false;
  export let actionLabel = 'Scan Face';

  const D = createEventDispatcher();
  const tracker = createLivenessTracker();

  let videoEl;
  let stream = null;
  let timer = null;
  let camStatus = 'loading'; // 'loading' | 'ready' | 'error'
  let camError = '';
  let detected = false;
  let livenessPassed = false;
  let hint = 'Initializing camera & AI models…';
  let progressPct = 0;
  let emitted = false;

  async function startCamera() {
    camStatus = 'loading';
    camError = '';
    emitted = false;
    tracker.reset();
    progressPct = 0;

    try {
      await loadFaceModels();
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Camera API unavailable on this device');
      }
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 480 }, height: { ideal: 480 } },
        audio: false,
      });
      if (videoEl) {
        videoEl.srcObject = stream;
        await videoEl.play();
      }
      camStatus = 'ready';
      hint = 'Center your face inside the ring';
      startLoop();
    } catch (e) {
      camStatus = 'error';
      camError = e.message || 'Camera permission denied';
      hint = 'Camera unavailable — use Recovery PIN below';
    }
  }

  function stopCamera() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (stream) {
      stream.getTracks().forEach(t => t.stop());
      stream = null;
    }
  }

  function startLoop() {
    if (timer) clearTimeout(timer);
    let tickCount = 0;

    async function step() {
      if (!active || busy || emitted || camStatus !== 'ready' || !stream) return;
      tickCount++;
      try {
        // Compute lightweight landmarks most frames; extract heavy 128-d descriptor every 2nd aligned frame
        const needDescriptor = detected && (tickCount % 2 === 0 || livenessPassed);
        const frame = await detectFaceFrame(videoEl, { needDescriptor });
        const state = tracker.push(frame);
        detected = state.detected;
        livenessPassed = state.livenessPassed;
        hint = state.hint;

        const framePct = Math.min(60, (state.framesCount || 0) * 30);
        const liveBonus = state.sawBlink || state.sawTurn ? 40 : 0;
        progressPct = state.detected ? Math.min(100, framePct + liveBonus) : 0;

        if (state.livenessPassed && state.averagedDescriptor && !emitted) {
          emitted = true;
          D('verified', {
            descriptor: state.averagedDescriptor,
            livenessPassed: true,
          });
          return;
        }
      } catch {}

      if (active && !busy && !emitted && camStatus === 'ready' && stream) {
        timer = setTimeout(() => {
          requestAnimationFrame(step);
        }, 380);
      }
    }

    timer = setTimeout(() => requestAnimationFrame(step), 250);
  }

  export function retry() {
    emitted = false;
    detected = false;
    livenessPassed = false;
    progressPct = 0;
    tracker.reset();
    if (camStatus !== 'ready') startCamera();
    else hint = 'Center your face inside the ring';
  }

  onMount(() => {
    if (active) {
      // Let page & input transitions finish smoothly before booting camera/models
      setTimeout(() => {
        if (active) startCamera();
      }, 120);
    }
  });

  onDestroy(() => {
    stopCamera();
  });
</script>

<div class="fs-wrap">
  <div class="fs-ring" class:detected class:verified={livenessPassed || busy}>
    <svg class="fs-arc" viewBox="0 0 120 120">
      <circle cx="60" cy="60" r="56" class="fs-track" />
      <circle
        cx="60"
        cy="60"
        r="56"
        class="fs-prog"
        style="stroke-dashoffset:{352 - (352 * progressPct) / 100}"
      />
    </svg>

    <div class="fs-cam">
      {#if camStatus === 'error'}
        <div class="fs-err">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
            <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/>
            <line x1="1" y1="1" x2="23" y2="23"/>
          </svg>
          <span>{camError}</span>
        </div>
      {:else}
        <video bind:this={videoEl} muted playsinline autoplay class="fs-video"></video>
        {#if camStatus === 'loading'}
          <div class="fs-overlay"><span class="spinner"></span></div>
        {/if}
        {#if busy}
          <div class="fs-overlay">
            <span class="spinner"></span>
          </div>
        {/if}
      {/if}
    </div>
  </div>

  <div class="fs-hint" class:ok={livenessPassed}>
    {busy ? 'Authenticating…' : hint}
  </div>

  {#if camStatus === 'error' || (emitted && !busy)}
    <button type="button" class="fs-retry" on:click={retry}>
      {camStatus === 'error' ? 'Retry Camera' : `Rescan (${actionLabel})`}
    </button>
  {/if}
</div>

<style>
  .fs-wrap { display:flex; flex-direction:column; align-items:center; gap:12px; }
  .fs-ring { position:relative; width:210px; height:210px; display:flex; align-items:center; justify-content:center; }
  .fs-arc { position:absolute; inset:0; width:100%; height:100%; transform:rotate(-90deg); pointer-events:none; }
  .fs-track { fill:none; stroke:rgba(255,255,255,.08); stroke-width:3; }
  .fs-prog {
    fill:none; stroke:var(--a5); stroke-width:3.5; stroke-linecap:round;
    stroke-dasharray:352; transition:stroke-dashoffset .25s ease, stroke .25s ease;
  }
  .fs-ring.verified .fs-prog { stroke:var(--g); }
  .fs-cam {
    width:188px; height:188px; border-radius:50%; overflow:hidden;
    background:#090913; border:1.5px solid var(--br2);
    position:relative; display:flex; align-items:center; justify-content:center;
    box-shadow:0 10px 36px rgba(0,0,0,.6);
  }
  .fs-ring.detected .fs-cam { border-color:rgba(245,158,11,.55); box-shadow:0 0 28px rgba(245,158,11,.22); }
  .fs-ring.verified .fs-cam { border-color:rgba(16,185,129,.7); box-shadow:0 0 32px rgba(16,185,129,.28); }
  .fs-video { width:100%; height:100%; object-fit:cover; transform:scaleX(-1); }
  .fs-overlay {
    position:absolute; inset:0; background:rgba(6,6,14,.55);
    display:flex; align-items:center; justify-content:center;
  }
  .fs-err {
    display:flex; flex-direction:column; align-items:center; gap:8px;
    padding:16px; text-align:center; color:var(--t3); font-size:11.5px;
  }
  .fs-hint { font-size:12.5px; color:var(--t2); text-align:center; font-weight:500; min-height:18px; }
  .fs-hint.ok { color:var(--g); }
  .fs-retry {
    padding:6px 14px; border-radius:100px; font-size:11.5px; font-weight:600;
    color:var(--a5); background:rgba(245,158,11,.1); border:1px solid rgba(245,158,11,.25);
  }
</style>

