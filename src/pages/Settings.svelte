<script>
  import { onMount } from 'svelte';
  import {
    crossfadeSec,
    audioQuality,
    normalization,
    autoplay,
    eqEnabled,
    eqPreset,
    eqGains,
    EQ_FREQS,
    EQ_PRESETS,
    applyEqPreset,
    setEqBand,
  } from '$lib/stores/player.js';
  import {
    user,
    downloads,
    navigateBack,
    navigateTo,
    showToast,
    flushOfflineOutbox,
  } from '$lib/stores/app.js';
  import { getApiAuthToken } from '$lib/stores/app.js';
  import { API_BASE } from '$lib/services/musicApi.js';
  import { logoutEverywhere } from '$lib/services/faceAuth.js';
  import { stopSyncyConnect } from '$lib/services/connect.js';
  import FaceScanner from '../components/FaceScanner.svelte';
  import Icon from '../components/Icon.svelte';

  let storageText = 'Calculating…';
  let showFaceModal = false;
  let faceBusy = false;
  let newPin = '';
  let pinBusy = false;

  onMount(async () => {
    try {
      if (navigator.storage?.estimate) {
        const { usage, quota } = await navigator.storage.estimate();
        const mb = ((usage || 0) / (1024 * 1024)).toFixed(1);
        const capMb = quota ? Math.round(quota / (1024 * 1024)) : null;
        storageText = capMb ? `${mb} MB used (${capMb} MB quota)` : `${mb} MB used`;
      } else {
        storageText = `${Object.keys($downloads || {}).length} tracks cached`;
      }
    } catch {
      storageText = `${Object.keys($downloads || {}).length} tracks cached`;
    }
  });

  async function handleEnrollFace(e) {
    const descriptor = e.detail?.descriptor;
    if (!descriptor || faceBusy) return;
    faceBusy = true;
    try {
      const token = await getApiAuthToken();
      if (!token) throw new Error('Active session token required');
      const res = await fetch(`${API_BASE}/api/auth/face/enroll-angle`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ descriptor }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not save face angle');
      showToast('Backup Face ID angle saved!');
      showFaceModal = false;
    } catch (err) {
      showToast(err.message || 'Face enrollment failed');
    } finally {
      faceBusy = false;
    }
  }

  async function handleUpdatePin() {
    if (!/^\d{6}$/.test(newPin)) {
      showToast('Recovery PIN must be 6 digits');
      return;
    }
    pinBusy = true;
    try {
      const token = await getApiAuthToken();
      if (!token) throw new Error('Active session token required');
      const res = await fetch(`${API_BASE}/api/auth/pin`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ pin: newPin }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update PIN');
      newPin = '';
      showToast('6-digit Recovery PIN updated');
    } catch (err) {
      showToast(err.message || 'PIN update failed');
    } finally {
      pinBusy = false;
    }
  }

  async function handleLogout() {
    stopSyncyConnect();
    await logoutEverywhere();
    user.set(null);
  }
</script>

<div class="settings-page">
  <header class="hdr">
    <button class="ctrl-btn" on:click={navigateBack} aria-label="Back">
      <Icon name="arrowLeft" size={18} />
    </button>
    <div style="flex:1;font-family:var(--fd);font-size:16px;font-weight:800">Audio & Profile Settings</div>
    <button class="chip on" style="font-size:11px;padding:4px 10px" on:click={() => navigateTo('wrapped')}>
      <Icon name="sparkles" size={12} />
      <span>Wrapped</span>
    </button>
  </header>

  <div class="settings-body">
    <!-- Playback & Quality -->
    <section class="set-card">
      <div class="set-title">Playback Engine</div>

      <div class="set-row">
        <div>
          <div class="set-lbl">Crossfade Between Tracks</div>
          <div class="set-sub">Equal-power dual-deck transition ({$crossfadeSec}s)</div>
        </div>
        <span style="font-family:var(--fm);font-size:12px;color:var(--a3)">{$crossfadeSec}s</span>
      </div>
      <input type="range" min="0" max="12" step="1" bind:value={$crossfadeSec} style="--pct:{($crossfadeSec/12)*100}%;margin-bottom:14px" />

      <div class="set-row">
        <div>
          <div class="set-lbl">Streaming Quality</div>
          <div class="set-sub">Select bitrate tier (falls back offline automatically)</div>
        </div>
        <select class="inp" bind:value={$audioQuality} style="width:auto;padding:6px 10px;font-size:12px">
          <option value="high">Very High (320k)</option>
          <option value="medium">Standard (160k)</option>
          <option value="low">Data Saver (96k)</option>
          <option value="auto">Auto</option>
        </select>
      </div>

      <div class="set-row">
        <div>
          <div class="set-lbl">Loudness Normalization</div>
          <div class="set-sub">Gentle DynamicsCompressor to balance track volume</div>
        </div>
        <button class="chip" class:on={$normalization} on:click={() => normalization.update(v => !v)}>
          {$normalization ? 'ON' : 'OFF'}
        </button>
      </div>

      <div class="set-row" style="margin-bottom:0">
        <div>
          <div class="set-lbl">Autoplay Similar Tracks</div>
          <div class="set-sub">Continue with Song Radio when queue finishes</div>
        </div>
        <button class="chip" class:on={$autoplay} on:click={() => autoplay.update(v => !v)}>
          {$autoplay ? 'ON' : 'OFF'}
        </button>
      </div>
    </section>

    <!-- 10-Band Equalizer -->
    <section class="set-card">
      <div class="set-row">
        <div>
          <div class="set-title" style="margin-bottom:2px">10-Band Graphic Equalizer</div>
          <div class="set-sub">Real-time Web Audio Biquad filter bank</div>
        </div>
        <button class="chip" class:on={$eqEnabled} on:click={() => eqEnabled.update(v => !v)}>
          {$eqEnabled ? 'Enabled' : 'Bypassed'}
        </button>
      </div>

      <div style="display:flex;flex-wrap:wrap;gap:6px;margin:10px 0 14px">
        {#each Object.keys(EQ_PRESETS) as preset}
          <button class="chip" class:on={$eqPreset === preset} style="text-transform:capitalize;font-size:11.5px;padding:4px 10px"
            on:click={() => applyEqPreset(preset)}>
            {preset}
          </button>
        {/each}
      </div>

      <div class="eq-bands">
        {#each EQ_FREQS as freq, idx}
          <div class="eq-band">
            <span class="eq-db">{$eqGains[idx] > 0 ? `+${$eqGains[idx]}` : $eqGains[idx]}</span>
            <input
              type="range"
              min="-12"
              max="12"
              step="1"
              value={$eqGains[idx]}
              on:input={e => setEqBand(idx, Number(e.target.value))}
              style="width:100%;accent-color:var(--a5)"
            />
            <span class="eq-hz">{freq >= 1000 ? `${freq/1000}k` : freq}</span>
          </div>
        {/each}
      </div>
    </section>

    <!-- Biometrics & Account Security -->
    <section class="set-card">
      <div class="set-title">Biometric Identity & Security</div>
      <div class="set-sub" style="margin-bottom:12px">
        Signed in as <strong style="color:var(--t1)">{$user?.user_metadata?.username || $user?.email || 'Listener'}</strong>
      </div>

      <button class="btn-primary" style="width:100%;padding:11px;margin-bottom:14px" on:click={() => (showFaceModal = true)}>
        + Add Backup Face Angle
      </button>

      <div style="font-size:12px;color:var(--t2);margin-bottom:6px">Update 6-Digit Recovery PIN</div>
      <div style="display:flex;gap:8px;margin-bottom:14px">
        <input class="inp" type="password" inputmode="numeric" maxlength="6" bind:value={newPin} placeholder="••••••" style="flex:1;letter-spacing:0.25em" />
        <button class="chip on" style="padding:0 14px" disabled={pinBusy} on:click={handleUpdatePin}>
          {pinBusy ? 'Saving…' : 'Save PIN'}
        </button>
      </div>

      <div class="set-row" style="padding-top:10px;border-top:1px solid rgba(255,255,255,0.06)">
        <div>
          <div class="set-lbl">Offline Cache</div>
          <div class="set-sub">{storageText}</div>
        </div>
        <button class="chip" on:click={async () => { await flushOfflineOutbox(); showToast('Offline changes synced'); }}>
          Sync Now
        </button>
      </div>

      <button class="btn-ghost" style="width:100%;padding:11px;margin-top:8px;color:#f87171;border-color:rgba(239,68,68,0.28)" on:click={handleLogout}>
        Sign Out
      </button>
    </section>
  </div>
</div>

{#if showFaceModal}
  <div class="sheet-backdrop" on:click|self={() => (showFaceModal = false)} on:keydown={e => e.key === 'Escape' && (showFaceModal = false)} role="presentation" tabindex="-1">
    <div class="sheet-panel" role="dialog" aria-modal="true" aria-label="Enroll Additional Face Angle">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
        <div>
          <div style="font-family:var(--fd);font-size:16px;font-weight:800">Enroll Additional Face Angle</div>
          <div style="font-size:11.5px;color:var(--t3)">Improves Face ID accuracy in dim lighting or side angles</div>
        </div>
        <button class="ibtn" on:click={() => (showFaceModal = false)} aria-label="Close">
          <Icon name="close" size={16} />
        </button>
      </div>
      <FaceScanner active={true} busy={faceBusy} actionLabel="Capture Extra Angle" on:verified={handleEnrollFace} />
    </div>
  </div>
{/if}

<style>
  .settings-page {
    height: 100%;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .settings-body {
    flex: 1;
    overflow-y: auto;
    padding: 12px 14px 36px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    max-width: 680px;
    width: 100%;
    margin: 0 auto;
  }
  .set-card {
    background: rgba(14, 14, 28, 0.72);
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 16px;
    padding: 16px;
  }
  .set-title {
    font-family: var(--fd);
    font-size: 14.5px;
    font-weight: 800;
    color: var(--t1);
    margin-bottom: 12px;
  }
  .set-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 12px;
  }
  .set-lbl {
    font-size: 13px;
    font-weight: 600;
    color: var(--t1);
  }
  .set-sub {
    font-size: 11px;
    color: var(--t3);
    margin-top: 2px;
  }
  .eq-bands {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 10px 14px;
  }
  .eq-band {
    display: grid;
    grid-template-columns: 32px 1fr 34px;
    align-items: center;
    gap: 6px;
  }
  .eq-db {
    font-family: var(--fm);
    font-size: 10.5px;
    color: var(--a3);
    text-align: right;
  }
  .eq-hz {
    font-family: var(--fm);
    font-size: 10px;
    color: var(--t3);
  }
</style>
