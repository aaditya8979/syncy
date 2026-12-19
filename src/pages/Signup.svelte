<script>
  import { createEventDispatcher } from 'svelte';
  import { fly, fade, scale } from 'svelte/transition';
  import { backOut, cubicOut } from 'svelte/easing';
  import WaveCanvas from '../components/WaveCanvas.svelte';
  import FaceScanner from '../components/FaceScanner.svelte';
  import { user, showToast } from '$lib/stores/app.js';
  import { faceSignup } from '$lib/services/faceAuth.js';

  const D = createEventDispatcher();
  let username = '';
  let pin = '';
  let step = 'details'; // 'details' | 'scan'
  let err = '';
  let loading = false;
  let scannerRef;

  function goToScan() {
    const clean = username.trim();
    if (clean.length < 2) { err = 'Choose a username (min 2 chars)'; return; }
    if (pin && !/^\d{6}$/.test(pin.trim())) { err = 'Recovery PIN must be 6 digits (or leave empty)'; return; }
    err = '';
    step = 'scan';
  }

  async function onFaceVerified(e) {
    if (loading) return;
    loading = true;
    err = '';
    try {
      const u = await faceSignup({
        username: username.trim(),
        pin: pin.trim() || undefined,
        ...e.detail,
      });
      try { localStorage.setItem('syncy:last_user', JSON.stringify(u)); } catch {}
      showToast(`Face enrolled! Welcome, ${username.trim()}`);
      user.set(u);
    } catch (ex) {
      err = ex.message || 'Face signup failed';
      scannerRef?.retry();
    } finally {
      loading = false;
    }
  }
</script>

<div class="auth-shell" in:fade={{ duration:500 }}>
  <WaveCanvas intensity={1.7} />
  <div class="orbs" aria-hidden="true">
    <div class="orb orb-1"></div>
    <div class="orb orb-2"></div>
  </div>

  <div class="auth-center">
    <div class="logo-wrap" in:fly={{ y:-40, duration:600, easing:backOut, delay:80 }}>
      <div class="logo-icon">
        <svg viewBox="0 0 56 56" fill="none">
          <rect width="56" height="56" rx="16" fill="#0a0a16"/>
          <circle cx="18" cy="36" r="8" fill="none" stroke="url(#lg2)" stroke-width="2"/>
          <circle cx="40" cy="32" r="8" fill="none" stroke="url(#lg2)" stroke-width="2"/>
          <path d="M26 36V13L48 10V32" fill="none" stroke="url(#lg2)" stroke-width="2" stroke-linecap="round"/>
          <defs>
            <linearGradient id="lg2" x1="0" y1="0" x2="56" y2="56" gradientUnits="userSpaceOnUse">
              <stop stop-color="#f59e0b"/><stop offset="1" stop-color="#dc2626"/>
            </linearGradient>
          </defs>
        </svg>
      </div>
    </div>

    <div class="brand" in:fly={{ y:20, duration:450, easing:cubicOut, delay:220 }}>
      {#each 'SYNCY'.split('') as ch, i}
        <span class="brand-ch" style="animation-delay:{140+i*60}ms">{ch}</span>
      {/each}
    </div>
    <div class="brand-sub" in:fade={{ duration:350, delay:450 }}>no passwords · login with your face anywhere</div>

    <div class="auth-card" in:scale={{ start:0.9, opacity:0, duration:400, easing:backOut, delay:300 }}>
      {#if err}
        <div class="auth-err" style="margin-bottom:14px" in:fly={{ y:-6, duration:180 }}>{err}</div>
      {/if}

      {#if step === 'details'}
        <h2 class="auth-card-title">Create Face ID</h2>
        <div class="field">
          <label class="auth-label" for="s-un">Your Name / Handle</label>
          <input id="s-un" class="inp" type="text" bind:value={username} placeholder="e.g. aaditya" autocomplete="nickname" on:keydown={e => e.key==='Enter' && goToScan()} />
        </div>
        <div class="field">
          <label class="auth-label" for="s-pin">6-Digit Recovery PIN (optional, for dark rooms)</label>
          <input id="s-pin" class="inp" type="password" inputmode="numeric" maxlength="6" bind:value={pin} placeholder="e.g. 482910" on:keydown={e => e.key==='Enter' && goToScan()} />
        </div>
        <button class="auth-submit" on:click={goToScan}>
          Continue to Face Scan →
        </button>
      {:else}
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">
          <button class="back-mini" on:click={() => { step='details'; err=''; }}>← Back</button>
          <span style="font-family:var(--fm);font-size:11px;color:var(--a5)">@{username.trim()}</span>
        </div>
        <FaceScanner bind:this={scannerRef} active={step==='scan'} busy={loading} actionLabel="Enroll" on:verified={onFaceVerified} />
      {/if}

      <div class="auth-switch">Already enrolled? <button on:click={() => D('switch')}>Sign in with Face</button></div>
    </div>
  </div>
</div>

<style>
  .orbs{position:absolute;inset:0;pointer-events:none;overflow:hidden}
  .orb{position:absolute;border-radius:50%;filter:blur(80px)}
  .orb-1{width:280px;height:280px;top:-60px;left:-40px;background:radial-gradient(circle,rgba(245,158,11,.1),transparent 70%)}
  .orb-2{width:220px;height:220px;bottom:-30px;right:-30px;background:radial-gradient(circle,rgba(220,38,38,.1),transparent 70%)}
  .logo-wrap{animation:floatY 3s ease-in-out infinite}
  .logo-icon{width:62px;height:62px}.logo-icon svg{width:100%;height:100%}
  .brand{font-family:var(--fn);font-size:32px;font-weight:800;letter-spacing:.36em;display:flex;gap:2px;background:linear-gradient(135deg,var(--t1) 40%,var(--a6));-webkit-background-clip:text;-webkit-text-fill-color:transparent;background-clip:text}
  .brand-ch{display:inline-block;animation:letterIn .5s cubic-bezier(.16,1,.3,1) both}
  .brand-sub{font-size:12px;color:var(--t3);letter-spacing:.06em;font-style:italic}
  .auth-card-title{font-family:var(--fn);font-size:20px;font-weight:700;margin-bottom:18px}
  .field{display:flex;flex-direction:column;gap:6px;margin-bottom:14px}
  .back-mini{font-size:12px;color:var(--t2);font-weight:600;padding:4px 8px;border-radius:8px;background:var(--sur)}
  .auth-switch{text-align:center;margin-top:16px;font-size:13px;color:var(--t3)}
  .auth-switch button{background:none;border:none;cursor:pointer;color:var(--a5);font-weight:600;margin-left:4px}
</style>
