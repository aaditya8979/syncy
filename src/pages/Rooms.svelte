<script>
  import { createEventDispatcher } from 'svelte';
  import { scale } from 'svelte/transition';
  import { backOut } from 'svelte/easing';
  import { showToast } from '$lib/stores/app.js';
  import { createRoomApi, joinRoomApi } from '$lib/services/room.js';
  import Icon from '../components/Icon.svelte';

  const D = createEventDispatcher();
  let newName = '', newPass = '', creating = false;
  let joinInput = '', joining = false;
  let needPassRoomId = '', needPassRoomName = '', joinPasscode = '';

  function extractRoomId(raw) {
    const clean = String(raw || '').trim();
    if (!clean) return '';
    if (clean.includes('room=')) {
      return clean.replace(/^.*[?&]room=/, '').split('&')[0].trim();
    }
    return clean;
  }

  async function doCreate() {
    if (!newName.trim() || creating) { showToast('Enter a session name'); return; }
    creating = true;
    try {
      const r = await createRoomApi(newName, newPass);
      const origin = typeof window !== 'undefined' && window.location.origin.startsWith('http')
        ? window.location.origin
        : 'https://syncy-tau.vercel.app';
      const invite = `${origin}?room=${r.id}`;
      try { await navigator.clipboard?.writeText(invite); } catch {}
      showToast('Session created — invite link copied');
      newName = '';
      newPass = '';
      D('enter', r.id);
    } catch (e) {
      showToast(e.message || 'Could not create session');
    } finally {
      creating = false;
    }
  }

  async function doJoin() {
    const id = extractRoomId(joinInput);
    if (!id || joining) { showToast('Paste a valid invite link or room ID'); return; }
    joining = true;
    try {
      await joinRoomApi(id, needPassRoomId === id ? joinPasscode : '');
      needPassRoomId = '';
      joinPasscode = '';
      joinInput = '';
      D('enter', id);
    } catch (e) {
      if (e.requiresPasscode) {
        needPassRoomId = id;
        needPassRoomName = e.roomName || 'Private Session';
        showToast(e.message || 'Enter passcode to join');
      } else {
        showToast(e.message || 'Could not enter session');
      }
    } finally {
      joining = false;
    }
  }
</script>

<div class="rooms-shell">
  <header class="hdr">
    <div style="display:flex;flex-direction:column;flex:1">
      <div class="wordmark" style="font-size:15px">Jam Rooms</div>
      <div style="font-family:var(--fm);font-size:9.5px;color:var(--t3)">Private invite-only · Real-time audio sync</div>
    </div>
  </header>

  <div class="rooms-body">
    <!-- Hero explanation -->
    <div class="rooms-hero">
      <div class="rh-badge">
        <Icon name="lock" size={14} />
        <span>PRIVATE INVITE SESSIONS</span>
      </div>
      <h1 class="rh-title">Listen together via invite link</h1>
      <p class="rh-sub">
        Jam Rooms stay hidden from public feeds. Paste a friend's invite link to jump straight in, or create a session to generate your shareable link.
      </p>
    </div>

    <!-- Join by Invite Link / Room ID -->
    <section class="room-card">
      <div class="rc-hdr">
        <Icon name="link" size={16} />
        <span>Join with Invite Link</span>
      </div>
      <div class="join-bar">
        <input
          class="inp"
          style="flex:1;border-radius:100px;font-size:13px"
          bind:value={joinInput}
          placeholder="Paste room invite link or room ID…"
          on:keydown={e => e.key === 'Enter' && doJoin()}
        />
        <button
          class="btn-primary"
          style="flex-shrink:0;padding:11px 20px;border-radius:100px"
          on:click={doJoin}
          disabled={joining || !joinInput.trim()}
        >
          {#if joining}
            <span class="spinner" style="width:14px;height:14px"></span>
          {:else}
            Enter
          {/if}
        </button>
      </div>

      {#if needPassRoomId}
        <div class="pass-prompt" in:scale={{ duration: 180, easing: backOut }}>
          <div style="display:flex;align-items:center;gap:6px;font-size:12px;color:var(--a6);font-weight:600">
            <Icon name="lock" size={13} />
            <span>Passcode required for {needPassRoomName}</span>
          </div>
          <div style="display:flex;gap:8px">
            <input
              class="inp"
              type="password"
              bind:value={joinPasscode}
              placeholder="Enter room passcode…"
              on:keydown={e => e.key === 'Enter' && doJoin()}
              style="flex:1"
            />
            <button class="chip on" style="padding:0 16px" on:click={doJoin} disabled={joining}>Unlock</button>
          </div>
        </div>
      {/if}
    </section>

    <!-- Create New Jam Session -->
    <section class="room-card">
      <div class="rc-hdr">
        <Icon name="radio" size={16} />
        <span>Host a New Jam Session</span>
      </div>
      <div class="cp-body">
        <div>
          <label class="auth-label" for="rn-name">Session Name</label>
          <input
            id="rn-name"
            class="inp"
            bind:value={newName}
            placeholder="Friday late-night mix, Road trip…"
            on:keydown={e => e.key === 'Enter' && doCreate()}
          />
        </div>
        <div>
          <label class="auth-label" for="rn-pass">Passcode (Optional)</label>
          <input
            id="rn-pass"
            class="inp"
            type="password"
            bind:value={newPass}
            placeholder="Leave blank to allow anyone with the link"
          />
        </div>
        <button
          class="btn-primary"
          style="width:100%;padding:12px"
          on:click={doCreate}
          disabled={creating || !newName.trim()}
        >
          {#if creating}
            <span class="spinner" style="width:15px;height:15px;margin:0 auto"></span>
          {:else}
            <Icon name="plus" size={14} />
            <span>Create Room & Copy Link</span>
          {/if}
        </button>
      </div>
    </section>
  </div>
</div>

<style>
  .rooms-shell {
    height: 100%;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background: var(--bg0);
  }
  .rooms-body {
    flex: 1;
    overflow-y: auto;
    padding: 18px 16px 36px;
    max-width: 560px;
    width: 100%;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .rooms-hero {
    padding: 6px 2px 4px;
  }
  .rh-badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 10px;
    border-radius: 999px;
    background: rgba(245, 158, 11, 0.12);
    border: 1px solid rgba(245, 158, 11, 0.3);
    color: var(--a6);
    font-family: var(--fm);
    font-size: 10px;
    letter-spacing: 0.1em;
    margin-bottom: 10px;
  }
  .rh-title {
    font-family: var(--fn);
    font-size: 22px;
    font-weight: 800;
    color: var(--t1);
    line-height: 1.25;
  }
  .rh-sub {
    font-size: 12.5px;
    color: var(--t2);
    margin-top: 6px;
    line-height: 1.55;
  }
  .room-card {
    background: var(--bg2);
    border: 1px solid var(--br2);
    border-radius: var(--r-l);
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .rc-hdr {
    display: flex;
    align-items: center;
    gap: 8px;
    font-family: var(--fn);
    font-size: 14px;
    font-weight: 800;
    color: var(--t1);
  }
  .join-bar {
    display: flex;
    gap: 8px;
    align-items: center;
  }
  .cp-body {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .pass-prompt {
    padding: 12px;
    border-radius: var(--r-m);
    background: rgba(245, 158, 11, 0.08);
    border: 1px solid rgba(245, 158, 11, 0.25);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
</style>
