<script>
  import { createEventDispatcher } from 'svelte';
  import {
    connectDeviceId,
    connectDevices,
    activeConnectTarget,
    connectConnected,
    connectStatus,
    reconnectSyncyConnect,
    selectConnectTarget,
    handoffPlaybackToDevice,
    takeOverPlaybackHere,
    sendRemoteCommand,
  } from '../lib/services/connect.js';
  import { currentSong, playing } from '../lib/stores/player.js';
  import { showToast } from '../lib/stores/app.js';
  import Icon from './Icon.svelte';

  const dispatch = createEventDispatcher();
  $: peers = $connectDevices.filter((d) => d.deviceId !== connectDeviceId);
  $: isLocalActive = $activeConnectTarget === connectDeviceId;

  function iconNameForKind(kind) {
    if (kind === 'phone') return 'phone';
    if (kind === 'tablet') return 'tablet';
    return 'laptop';
  }
</script>

<div class="sheet-backdrop" on:click|self={() => dispatch('close')} on:keydown={e => e.key === 'Escape' && dispatch('close')} role="presentation" tabindex="-1">
  <div class="sheet-panel" role="dialog" aria-modal="true" aria-label="Syncy Connect">
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px">
      <div>
        <div style="display:flex;align-items:center;gap:8px">
          <div style="font-family:var(--fd);font-size:17px;font-weight:800;color:var(--t1)">Syncy Connect</div>
          <span style="display:inline-flex;align-items:center;gap:5px;font-family:var(--fm);font-size:10px;padding:2px 8px;border-radius:999px;background:{$connectConnected ? 'rgba(16,185,129,0.16)' : 'rgba(245,158,11,0.16)'};color:{$connectConnected ? 'var(--g)' : 'var(--a6)'}">
            <span style="width:6px;height:6px;border-radius:50%;background:{$connectConnected ? 'var(--g)' : 'var(--a5)'}"></span>
            <span>{$connectConnected ? 'LIVE' : $connectStatus === 'reconnecting' ? 'SYNCING' : 'STANDBY'}</span>
          </span>
        </div>
        <div style="font-size:11.5px;color:var(--t3);margin-top:2px">
          {$connectConnected ? 'Dual-mesh Companion sync stays active across devices' : 'Connecting device mesh...'}
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:6px">
        <button class="chip" style="padding:5px 8px" on:click={reconnectSyncyConnect} title="Refresh device link" aria-label="Refresh device link">
          <Icon name="refresh" size={13} />
        </button>
        <button class="ibtn" on:click={() => dispatch('close')} aria-label="Close">
          <Icon name="close" size={15} />
        </button>
      </div>
    </div>

    <div style="display:flex;flex-direction:column;gap:10px">
      <!-- This Device selector -->
      <div
        role="button"
        tabindex="0"
        on:click={() => { selectConnectTarget(connectDeviceId); dispatch('close'); }}
        on:keydown={e => e.key === 'Enter' && (selectConnectTarget(connectDeviceId), dispatch('close'))}
        style="cursor:pointer;padding:12px;border-radius:12px;background:{isLocalActive ? 'rgba(245,158,11,0.14)' : 'rgba(255,255,255,0.04)'};border:1px solid {isLocalActive ? 'rgba(245,158,11,0.4)' : 'rgba(255,255,255,0.08)'}"
      >
        <div style="display:flex;align-items:center;gap:10px">
          <div style="width:36px;height:36px;border-radius:10px;background:rgba(245,158,11,0.14);color:{isLocalActive ? 'var(--a6)' : 'var(--t2)'};display:flex;align-items:center;justify-content:center;flex-shrink:0">
            <Icon name={iconNameForKind($connectDevices.find((d) => d.deviceId === connectDeviceId)?.kind || 'desktop')} size={18} />
          </div>
          <div style="flex:1;min-width:0">
            <div style="font-size:13px;font-weight:700;color:{isLocalActive ? 'var(--a6)' : 'var(--t1)'};display:flex;align-items:center;gap:6px;flex-wrap:wrap">
              <span>This Device</span>
              {#if isLocalActive}
                <span style="font-size:10px;padding:1px 7px;border-radius:999px;background:rgba(245,158,11,0.22);color:var(--a6)">Active Speaker</span>
              {/if}
            </div>
            <div style="font-size:11.5px;color:var(--t2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:2px">
              {isLocalActive && $currentSong ? `${$playing ? 'Playing: ' : ''}${$currentSong.title} · ${$currentSong.artist}` : 'Tap to play directly on this device'}
            </div>
          </div>
        </div>
      </div>

      {#if peers.length === 0}
        <div style="padding:20px 14px;text-align:center;border-radius:12px;background:rgba(255,255,255,0.03);border:1px dashed rgba(255,255,255,0.12)">
          <div style="font-size:13px;font-weight:600;color:var(--t2)">No other devices online right now</div>
          <div style="font-size:11.5px;color:var(--t3);margin-top:4px;line-height:1.45">
            Open Syncy on another phone, tab, or computer using the same profile to link Companion Mode.
          </div>
        </div>
      {:else}
        {#each peers as dev (dev.deviceId)}
          {@const selected = $activeConnectTarget === dev.deviceId}
          <div style="padding:12px;border-radius:12px;background:{selected ? 'rgba(245,158,11,0.14)' : 'rgba(255,255,255,0.04)'};border:1px solid {selected ? 'rgba(245,158,11,0.4)' : 'rgba(255,255,255,0.08)'}">
            <div style="display:flex;align-items:center;gap:10px">
              <div style="width:36px;height:36px;border-radius:10px;background:rgba(255,255,255,0.06);color:{selected ? 'var(--a6)' : 'var(--t2)'};display:flex;align-items:center;justify-content:center;flex-shrink:0">
                <Icon name={iconNameForKind(dev.kind)} size={18} />
              </div>
              <div style="flex:1;min-width:0">
                <div style="font-size:13px;font-weight:700;color:{selected ? 'var(--a6)' : 'var(--t1)'};display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                  <span>{dev.name}</span>
                  {#if selected}
                    <span style="font-size:10px;padding:1px 7px;border-radius:999px;background:rgba(245,158,11,0.22);color:var(--a6)">Remote Output</span>
                  {/if}
                </div>
                <div style="font-size:11px;color:var(--t3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:2px">
                  {dev.songTitle ? `${dev.playing ? 'Playing: ' : 'Paused: '}${dev.songTitle}` : 'Connected · Ready'}
                </div>
              </div>
              <div style="display:flex;gap:5px;flex-shrink:0">
                {#if selected}
                  <button
                    class="chip on"
                    style="padding:5px 9px;font-size:11px"
                    on:click={async () => {
                      await takeOverPlaybackHere(dev.deviceId);
                      dispatch('close');
                    }}
                  >
                    Take Over
                  </button>
                {:else}
                  <button
                    class="chip"
                    style="padding:5px 9px;font-size:11px"
                    on:click={() => {
                      selectConnectTarget(dev.deviceId);
                      dispatch('close');
                    }}
                  >
                    Control
                  </button>
                  {#if $currentSong}
                    <button
                      class="btn-primary"
                      style="padding:5px 10px;border-radius:999px;font-size:11px"
                      on:click={async () => {
                        await handoffPlaybackToDevice(dev.deviceId);
                        dispatch('close');
                      }}
                    >
                      Hand Off
                    </button>
                  {/if}
                {/if}
              </div>
            </div>

            <div style="display:flex;gap:6px;margin-top:10px">
              <button
                class="chip"
                style="flex:1;font-size:11px;padding:6px"
                on:click={() => {
                  sendRemoteCommand(dev.deviceId, 'prev');
                  showToast(`Previous on ${dev.name}`);
                }}>
                <Icon name="skipPrev" size={12} />
                <span>Prev</span>
              </button>
              <button
                class="chip"
                style="flex:1;font-size:11px;padding:6px"
                on:click={() => {
                  sendRemoteCommand(dev.deviceId, 'toggle_play');
                  showToast(`Toggled playback on ${dev.name}`);
                }}>
                <Icon name={dev.playing ? 'pause' : 'play'} size={12} />
                <span>{dev.playing ? 'Pause' : 'Play'}</span>
              </button>
              <button
                class="chip"
                style="flex:1;font-size:11px;padding:6px"
                on:click={() => {
                  sendRemoteCommand(dev.deviceId, 'next');
                  showToast(`Next on ${dev.name}`);
                }}>
                <Icon name="skipNext" size={12} />
                <span>Next</span>
              </button>
            </div>
          </div>
        {/each}
      {/if}
    </div>
  </div>
</div>
