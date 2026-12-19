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
    sendRemoteCommand,
  } from '../lib/services/connect.js';
  import { currentSong, playing } from '../lib/stores/player.js';
  import { showToast } from '../lib/stores/app.js';

  const dispatch = createEventDispatcher();
  $: peers = $connectDevices.filter((d) => d.deviceId !== connectDeviceId);
  $: isLocalActive = $activeConnectTarget === connectDeviceId;

  function iconForKind(kind) {
    if (kind === 'phone') return '📱';
    if (kind === 'tablet') return '📲';
    return '💻';
  }
</script>

<div class="sheet-backdrop" on:click|self={() => dispatch('close')} on:keydown={e => e.key === 'Escape' && dispatch('close')} role="presentation" tabindex="-1">
  <div class="sheet-panel" role="dialog" aria-modal="true" aria-label="Syncy Connect">
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px">
      <div>
        <div style="display:flex;align-items:center;gap:8px">
          <div style="font-family:var(--fd);font-size:17px;font-weight:800;color:var(--t1)">Syncy Connect</div>
          <span style="font-family:var(--fm);font-size:10px;padding:2px 8px;border-radius:999px;background:{$connectConnected ? 'rgba(34,197,94,0.16)' : 'rgba(245,158,11,0.16)'};color:{$connectConnected ? '#4ade80' : 'var(--a3)'}">
            {$connectConnected ? '● LIVE' : $connectStatus === 'reconnecting' ? '↻ RECONNECTING' : '○ OFFLINE'}
          </span>
        </div>
        <div style="font-size:11.5px;color:var(--t3);margin-top:2px">
          {$connectConnected ? 'Companion Mode stays synced across devices' : 'Connecting device mesh...'}
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:6px">
        <button class="chip" style="font-size:10.5px;padding:4px 8px" on:click={reconnectSyncyConnect} title="Refresh device link">↻</button>
        <button class="ibtn" on:click={() => dispatch('close')} aria-label="Close">✕</button>
      </div>
    </div>

    <div style="display:flex;flex-direction:column;gap:8px">
      <!-- This Device selector -->
      <div
        role="button"
        tabindex="0"
        on:click={() => { selectConnectTarget(connectDeviceId); dispatch('close'); }}
        on:keydown={e => e.key === 'Enter' && (selectConnectTarget(connectDeviceId), dispatch('close'))}
        style="cursor:pointer;padding:12px;border-radius:12px;background:{isLocalActive ? 'rgba(245,158,11,0.14)' : 'rgba(255,255,255,0.04)'};border:1px solid {isLocalActive ? 'rgba(245,158,11,0.4)' : 'rgba(255,255,255,0.08)'}"
      >
        <div style="display:flex;align-items:center;gap:10px">
          <span style="font-size:20px">{iconForKind($connectDevices.find((d) => d.deviceId === connectDeviceId)?.kind || 'desktop')}</span>
          <div style="flex:1;min-width:0">
            <div style="font-size:13px;font-weight:700;color:{isLocalActive ? 'var(--a3)' : 'var(--t1)'}">
              This Device
              {#if isLocalActive}
                <span style="font-size:10px;margin-left:6px;padding:1px 7px;border-radius:999px;background:rgba(245,158,11,0.22)">Active Output</span>
              {/if}
            </div>
            <div style="font-size:11.5px;color:var(--t2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
              {isLocalActive && $currentSong ? `${$playing ? '▶ ' : ''}${$currentSong.title} · ${$currentSong.artist}` : 'Tap to play locally here'}
            </div>
          </div>
        </div>
      </div>

      {#if peers.length === 0}
        <div style="padding:20px 14px;text-align:center;border-radius:12px;background:rgba(255,255,255,0.03);border:1px dashed rgba(255,255,255,0.1)">
          <div style="font-size:13px;font-weight:600;color:var(--t2)">No other devices online right now</div>
          <div style="font-size:11.5px;color:var(--t3);margin-top:4px;line-height:1.4">
            Open Syncy in another tab, phone, or computer signed into the same profile to link Companion Mode.
          </div>
        </div>
      {:else}
        {#each peers as dev (dev.deviceId)}
          {@const selected = $activeConnectTarget === dev.deviceId}
          <div style="padding:12px;border-radius:12px;background:{selected ? 'rgba(245,158,11,0.14)' : 'rgba(255,255,255,0.04)'};border:1px solid {selected ? 'rgba(245,158,11,0.4)' : 'rgba(255,255,255,0.08)'}">
            <div style="display:flex;align-items:center;gap:10px">
              <span style="font-size:20px">{iconForKind(dev.kind)}</span>
              <div style="flex:1;min-width:0">
                <div style="font-size:13px;font-weight:700;color:{selected ? 'var(--a3)' : 'var(--t1)'}">
                  {dev.name}
                  {#if selected}
                    <span style="font-size:10px;margin-left:6px;padding:1px 7px;border-radius:999px;background:rgba(245,158,11,0.22)">Companion Active</span>
                  {/if}
                </div>
                <div style="font-size:11px;color:var(--t3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
                  {dev.songTitle ? `${dev.playing ? '▶ ' : '⏸ '}${dev.songTitle}` : 'Connected · Ready'}
                </div>
              </div>
              <div style="display:flex;gap:5px">
                {#if !selected}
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
                      class="btn-sm"
                      style="background:linear-gradient(135deg,var(--a5),var(--r4));color:#05050d;font-weight:800;border:none;padding:6px 9px;border-radius:8px;font-size:11px;cursor:pointer"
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
            <div style="display:flex;gap:6px;margin-top:9px">
              <button
                class="chip"
                style="flex:1;font-size:11px;padding:5px"
                on:click={() => {
                  sendRemoteCommand(dev.deviceId, 'prev');
                  showToast(`Previous on ${dev.name}`);
                }}>⏮ Prev</button>
              <button
                class="chip"
                style="flex:1;font-size:11px;padding:5px"
                on:click={() => {
                  sendRemoteCommand(dev.deviceId, 'toggle_play');
                  showToast(`Toggled play on ${dev.name}`);
                }}>⏯ Play/Pause</button>
              <button
                class="chip"
                style="flex:1;font-size:11px;padding:5px"
                on:click={() => {
                  sendRemoteCommand(dev.deviceId, 'next');
                  showToast(`Next on ${dev.name}`);
                }}>⏭ Next</button>
            </div>
          </div>
        {/each}
      {/if}
    </div>
  </div>
</div>
