<script>
  import { createEventDispatcher } from 'svelte';
  import { fly, fade, scale } from 'svelte/transition';
  import { backOut, cubicOut } from 'svelte/easing';
  import WaveCanvas from '../components/WaveCanvas.svelte';
  import FaceScanner from '../components/FaceScanner.svelte';
  import { user, showToast } from '$lib/stores/app.js';
  import { faceLogin, pinLogin } from '$lib/services/faceAuth.js';

  const D = createEventDispatcher();
  let mode = 'face'; // 'face' | 'pin'
  let username = '';
  let pin = '';
  let err = '';
  let loading = false;
  let scannerRef;

  async function onFaceVerified(e) {
    if (loading) return;
    loading = true;
    err = '';
    try {
      const u = await faceLogin(e.detail);
      try { localStorage.setItem('syncy:last_user', JSON.stringify(u)); } catch {}
      showToast(`Welcome back, ${u.user_metadata?.username || 'Listener'}!`);
      user.set(u);
    } catch (ex) {
      err = ex.message || 'Face not recognized';
      scannerRef?.retry();
    } finally {
      loading = false;
    }
  }

  async function submitPin() {
    if (!username.trim() || !/^\d{6}$/.test(pin.trim())) {
      err = 'Enter your username and 6-digit recovery PIN';
      return;
    }
    loading = true;
    err = '';
    try {
      const u = await pinLogin({ username: username.trim(), pin: pin.trim() });
      try { localStorage.setItem('syncy:last_user', JSON.stringify(u)); } catch {}
      user.set(u);
    } catch (ex) {
      err = ex.message || 'PIN login failed';
    } finally {
      loading = false;
    }
  }
</script>

<div class="auth-shell" in:fade={{ duration:500 }}>
  <WaveCanvas intensity={1.5} />
  <div class="orbs" aria-hidden="true">
    <div class="orb orb-1"></div>
    <div class="orb orb-2"></div>
    <div class="orb orb-3"></div>
  </div>

  <div class="auth-center">
    <div class="logo-wrap" in:fly={{ y:-40, duration:600, easing:backOut, delay:80 }}>
      <div class="logo-icon">
        <svg viewBox="0 0 56 56" fill="none">
          <rect width="56" height="56" rx="16" fill="#0a0a16"/>
          <circle cx="18" cy="36" r="8" fill="none" stroke="url(#lg-logo)" stroke-width="2"/>
          <circle cx="40" cy="32" r="8" fill="none" stroke="url(#lg-logo)" stroke-width="2"/>
          <path d="M26 36V13L48 10V32" fill="none" stroke="url(#lg-logo)" stroke-width="2" stroke-linecap="round"/>
          <defs>
            <linearGradient id="lg-logo" x1="0" y1="0" x2="56" y2="56" gradientUnits="userSpaceOnUse">
              <stop stop-color="#f59e0b"/><stop offset="1" stop-color="#dc2626"/>
            </linearGradient>
          </defs>
        </svg>
      </div>
    </div>

    <div class="brand" in:fly={{ y:20, duration:450, easing:cubicOut, delay:220 }}>
      {#each 'SYNCY'.split('') as ch, i}
        <span class="brand-ch" style="animation-delay:{140 + i*60}ms">{ch}</span>
      {/each}
    </div>
    <div class="brand-sub" in:fade={{ duration:350, delay:450 }}>face-id · cross-device music sync</div>

    <div class="auth-card" in:scale={{ start:0.9, opacity:0, duration:400, easing:backOut, delay:300 }}>
      <div class="mode-tabs">
        <button class="mtab" class:on={mode==='face'} on:click={() => { mode='face'; err=''; }}>Face ID</button>
        <button class="mtab" class:on={mode==='pin'} on:click={() => { mode='pin'; err=''; }}>Recovery PIN</button>
      </div>

      {#if err}
        <div class="auth-err" style="margin-bottom:14px" in:fly={{ y:-6, duration:180 }}>{err}</div>
      {/if}

      {#if mode === 'face'}
        <FaceScanner bind:this={scannerRef} active={mode==='face'} busy={loading} actionLabel="Sign In" on:verified={onFaceVerified} />
      {:else}
        <div class="field">
          <label class="auth-label" for="pin-user">Username</label>
          <input id="pin-user" class="inp" type="text" bind:value={username} placeholder="your handle" autocomplete="username" />
        </div>
        <div class="field">
          <label class="auth-label" for="pin-code">6-Digit Recovery PIN</label>
          <input id="pin-code" class="inp" type="password" inputmode="numeric" maxlength="6" bind:value={pin} placeholder="••••••" on:keydown={e => e.key==='Enter' && submitPin()} />
        </div>
        <button class="auth-submit" on:click={submitPin} disabled={loading}>
          {#if loading}<span class="spinner" style="width:16px;height:16px;margin:0 auto"></span>
          {:else}Unlock Library{/if}
        </button>
      {/if}

      <div class="auth-switch">
        New to Syncy?
        <button on:click={() => D('switch')}>Enroll with Face</button>
      </div>
    </div>
  </div>
</div>

<style>
  .orbs { position:absolute;inset:0;pointer-events:none;overflow:hidden; }
  .orb { position:absolute;border-radius:50%;filter:blur(80px); }
  .orb-1 { width:300px;height:300px;top:-80px;right:-60px;background:radial-gradient(circle,rgba(245,158,11,.12),transparent 70%); }
  .orb-2 { width:250px;height:250px;bottom:-40px;left:-40px;background:radial-gradient(circle,rgba(220,38,38,.1),transparent 70%); }
  .orb-3 { width:180px;height:180px;bottom:30%;right:10%;background:radial-gradient(circle,rgba(124,58,237,.08),transparent 70%); }
  .logo-wrap { animation:floatY 3s ease-in-out infinite; }
  .logo-icon { width:62px;height:62px; }
  .logo-icon svg { width:100%;height:100%; }
  .brand { font-family:var(--fn);font-size:32px;font-weight:800;letter-spacing:.36em;display:flex;gap:2px;background:linear-gradient(135deg,var(--t1) 40%,var(--a6));-webkit-background-clip:text;-webkit-text-fill-color:transparent;background-clip:text; }
  .brand-ch { display:inline-block;animation:letterIn .5s cubic-bezier(.16,1,.3,1) both; }
  .brand-sub { font-size:12px;color:var(--t3);letter-spacing:.06em;font-style:italic; }
  .mode-tabs { display:flex;gap:6px;background:var(--bg1);padding:4px;border-radius:12px;margin-bottom:16px;border:1px solid var(--brd); }
  .mtab { flex:1;padding:8px 10px;border-radius:9px;font-size:12.5px;font-weight:600;color:var(--t3);transition:all .15s; }
  .mtab.on { background:var(--su2);color:var(--t1);box-shadow:0 2px 8px rgba(0,0,0,.35); }
  .field { display:flex;flex-direction:column;gap:6px;margin-bottom:14px; }
  .auth-switch { text-align:center;margin-top:16px;font-size:13px;color:var(--t3); }
  .auth-switch button { background:none;border:none;cursor:pointer;color:var(--a5);font-weight:600;margin-left:4px; }
</style>
