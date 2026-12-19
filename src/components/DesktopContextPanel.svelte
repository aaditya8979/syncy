<script>
  import { createEventDispatcher } from 'svelte';
  import {
    queue,
    qIdx,
    currentSong,
    playSong,
    removeFromQueue,
    reorderQueue,
    startRadio,
    eqEnabled,
    eqPreset,
    EQ_PRESETS,
    applyEqPreset,
    crossfadeSec,
  } from '../lib/stores/player.js';
  import {
    connectDevices,
    connectDeviceId,
    connectConnected,
    activeTargetDevice,
    selectConnectTarget,
  } from '../lib/services/connect.js';
  import Lyrics from './Lyrics.svelte';
  import MovieSoundtrackCard from './MovieSoundtrackCard.svelte';
  import Icon from './Icon.svelte';

  const dispatch = createEventDispatcher();
  let tab = 'queue'; // 'queue' | 'lyrics' | 'dsp'
  $: peerCount = $connectDevices.filter(d => d.deviceId !== connectDeviceId).length;
</script>

<aside class="desktop-context" aria-label="Context Panel">
  <div class="dc-tabs">
    <button class="dc-tab" class:active={tab === 'queue'} on:click={() => (tab = 'queue')}>Queue ({$queue.length})</button>
    <button class="dc-tab" class:active={tab === 'lyrics'} on:click={() => (tab = 'lyrics')}>Lyrics</button>
    <button class="dc-tab" class:active={tab === 'dsp'} on:click={() => (tab = 'dsp')}>DSP</button>
  </div>

  <div class="dc-body">
    {#if tab === 'queue'}
      {#if $currentSong}
        <div style="padding:10px;border-radius:12px;background:rgba(245,158,11,0.10);border:1px solid rgba(245,158,11,0.22);margin-bottom:10px">
          <div style="font-size:10px;font-family:var(--fm);color:var(--a3);text-transform:uppercase;letter-spacing:0.08em">Now Playing</div>
          <div style="display:flex;align-items:center;gap:9px;margin-top:6px">
            {#if $currentSong.art}
              <img src={$currentSong.art} alt="" style="width:40px;height:40px;border-radius:8px;object-fit:cover" />
            {/if}
            <div style="flex:1;min-width:0">
              <div style="font-size:13px;font-weight:700;color:var(--t1);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{$currentSong.title}</div>
              <div style="font-size:11px;color:var(--t3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{$currentSong.artist}</div>
            </div>
          </div>
          <button
            class="chip"
            style="width:100%;margin-top:8px;font-size:11px;padding:6px"
            on:click={() => startRadio($currentSong)}
          >
            <Icon name="sparkles" size={12} />
            <span>Start Song Radio</span>
          </button>
        </div>
      {/if}

      {#if $queue.length === 0}
        <div style="padding:36px 12px;text-align:center;color:var(--t3);font-size:12px">
          Queue is empty. Tap or swipe right on any song to queue it.
        </div>
      {:else}
        <div style="display:flex;flex-direction:column;gap:4px">
          {#each $queue as song, i (`${song.id}_${i}`)}
            <div
              style="display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:9px;background:{i === $qIdx ? 'rgba(245,158,11,0.12)' : 'rgba(255,255,255,0.02)'};border:1px solid {i === $qIdx ? 'rgba(245,158,11,0.28)' : 'transparent'}"
            >
              <button
                style="flex:1;min-width:0;display:flex;align-items:center;gap:8px;background:none;border:none;color:inherit;text-align:left;cursor:pointer;padding:0"
                on:click={() => { qIdx.set(i); playSong(song); }}
              >
                <span style="font-family:var(--fm);font-size:10px;color:{i === $qIdx ? 'var(--a3)' : 'var(--t3)'};width:16px">{i + 1}</span>
                <div style="flex:1;min-width:0">
                  <div style="font-size:12px;font-weight:600;color:var(--t1);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{song.title}</div>
                  <div style="font-size:10.5px;color:var(--t3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{song.artist}</div>
                </div>
              </button>
              {#if i > 0}
                <button class="ibtn" style="width:24px;height:24px;min-width:24px;min-height:24px" title="Move Up" on:click={() => reorderQueue(i, i - 1)}>
                  <Icon name="arrowUp" size={11} />
                </button>
              {/if}
              <button class="ibtn" style="width:24px;height:24px;min-width:24px;min-height:24px" title="Remove" on:click={() => removeFromQueue(i)}>
                <Icon name="close" size={11} />
              </button>
            </div>
          {/each}
        </div>
      {/if}
    {:else if tab === 'lyrics'}
      {#if $currentSong}
        <Lyrics songId={$currentSong.id} onClose={() => {}} />
        <MovieSoundtrackCard song={$currentSong} compact={true} />
      {:else}
        <div style="padding:36px 12px;text-align:center;color:var(--t3);font-size:12px">Play a track to see synced lyrics.</div>
      {/if}
    {:else}
      <div style="display:flex;flex-direction:column;gap:12px">
        <div style="padding:10px;border-radius:12px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.07)">
          <div style="display:flex;align-items:center;justify-content:space-between">
            <span style="font-size:12.5px;font-weight:700;color:var(--t1)">10-Band EQ</span>
            <button
              class="chip"
              class:on={$eqEnabled}
              style="font-size:10.5px;padding:3px 9px"
              on:click={() => eqEnabled.update((v) => !v)}
            >
              {$eqEnabled ? 'ON' : 'OFF'}
            </button>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:5px;margin-top:9px">
            {#each Object.keys(EQ_PRESETS) as preset}
              <button
                class="chip"
                class:on={$eqPreset === preset}
                style="font-size:10.5px;padding:4px 8px;text-transform:capitalize"
                on:click={() => applyEqPreset(preset)}
              >
                {preset}
              </button>
            {/each}
          </div>
        </div>

        <div style="padding:10px;border-radius:12px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.07)">
          <div style="display:flex;justify-content:space-between;font-size:12px;color:var(--t2);margin-bottom:6px">
            <span>Crossfade</span>
            <span style="font-family:var(--fm);color:var(--a3)">{$crossfadeSec}s</span>
          </div>
          <input type="range" min="0" max="12" step="1" bind:value={$crossfadeSec} style="--pct:{($crossfadeSec / 12) * 100}%" />
        </div>

        <button
          class="chip"
          style="width:100%;padding:9px;font-size:12px;display:flex;align-items:center;justify-content:space-between"
          on:click={() => dispatch('openConnect')}
        >
          <span style="display:inline-flex;align-items:center;gap:6px">
            <Icon name="cast" size={13} />
            <span>Syncy Connect</span>
          </span>
          <span style="font-family:var(--fm);font-size:10.5px;color:var(--a6)">{peerCount} peer{peerCount === 1 ? '' : 's'}</span>
        </button>
      </div>
    {/if}
  </div>

  <div style="padding:10px 12px;border-top:1px solid rgba(255,255,255,0.06);background:rgba(6,6,14,0.85)">
    {#if $activeTargetDevice}
      <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:6px">
        <span style="font-size:11px;font-weight:700;color:var(--a6);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:inline-flex;align-items:center;gap:5px">
          <Icon name="cast" size={12} />
          <span>Controlling {$activeTargetDevice.name}</span>
        </span>
        <button class="chip on" style="font-size:10px;padding:2px 8px" on:click={() => selectConnectTarget(connectDeviceId)}>Switch Here</button>
      </div>
    {/if}
    <button
      class="chip"
      style="width:100%;padding:8px 10px;font-size:11.5px;display:flex;align-items:center;justify-content:space-between"
      on:click={() => dispatch('openConnect')}
    >
      <span style="display:inline-flex;align-items:center;gap:7px">
        <span style="width:7px;height:7px;border-radius:50%;background:{$connectConnected ? 'var(--g)' : 'var(--a5)'};box-shadow:0 0 8px {$connectConnected ? 'var(--g)' : 'var(--a5)'}"></span>
        <span>Companion Mode</span>
      </span>
      <span style="font-family:var(--fm);font-size:10.5px;color:var(--a6)">{peerCount} device{peerCount === 1 ? '' : 's'}</span>
    </button>
  </div>
</aside>

