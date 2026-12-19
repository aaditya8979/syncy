<script>
  import { tick } from 'svelte';
  import { fade, fly } from 'svelte/transition';
  import { pos, currentSong, seekTo } from '$lib/stores/player.js';
  import { getLyrics } from '$lib/services/musicApi.js';
  import { showToast } from '$lib/stores/app.js';
  import { extractCoverColor, DEFAULT_THEME } from '$lib/utils/colorExtract.js';

  export let songId = '';
  export let onClose = () => {};

  let lyrics  = { lines: [], synced: false };
  let loading = true;
  let activeIdx = -1;
  let lineEls   = [];
  let expanded  = false;
  let lastLoadedId = '';
  let scrollContainer = null;
  let userScrolling = false;
  let scrollTimeout = null;
  let selectMode = false;
  let selectedIndices = [];
  let sharingCard = false;

  $: artUrl = $currentSong?.coverUrl || $currentSong?.art || '';

  $: if (songId && $currentSong && songId !== lastLoadedId) {
    lastLoadedId = songId;
    load(songId, $currentSong.title, $currentSong.artist);
  }

  async function load(id, title, artist) {
    loading = true; activeIdx = -1; lyrics = { lines: [], synced: false }; lineEls = [];
    selectMode = false; selectedIndices = [];
    try { lyrics = await getLyrics(id, title, artist); }
    catch {}
    finally { loading = false; }
  }

  // ── Precision time-sync via findLastIndex ──────────────────────────────────
  $: if (lyrics.synced && lyrics.lines.length && !userScrolling) {
    const newIdx = findActiveIndex(lyrics.lines, $pos);
    if (newIdx !== activeIdx && newIdx >= 0) {
      activeIdx = newIdx;
      requestAnimationFrame(() => {
        const el = lineEls[activeIdx];
        if (el && scrollContainer) {
          const containerRect = scrollContainer.getBoundingClientRect();
          const elRect = el.getBoundingClientRect();
          const targetScroll = scrollContainer.scrollTop + (elRect.top - containerRect.top) - (containerRect.height / 2) + (elRect.height / 2);
          scrollContainer.scrollTo({ top: targetScroll, behavior: 'smooth' });
        }
      });
    }
  }

  // Binary-search derivative: find last line where time <= currentPos
  function findActiveIndex(lines, currentPos) {
    let lo = 0, hi = lines.length - 1, result = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (lines[mid].time <= currentPos) {
        result = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return result;
  }

  // ── Click-to-seek on synced lines (or toggle selection in Card mode) ───────
  function handleLineClick(i) {
    if (selectMode) {
      const txt = (lyrics.lines[i]?.text || '').trim();
      if (!txt) return;
      if (selectedIndices.includes(i)) {
        selectedIndices = selectedIndices.filter(idx => idx !== i);
      } else {
        if (selectedIndices.length >= 4) {
          showToast('Pick up to 4 lyric lines');
          return;
        }
        selectedIndices = [...selectedIndices, i].sort((a, b) => a - b);
      }
      return;
    }
    if (!lyrics.synced || !lyrics.lines[i]) return;
    seekTo(lyrics.lines[i].time);
  }

  function wrapLines(ctx, text, maxW) {
    const words = text.split(/\s+/);
    const out = [];
    let cur = '';
    for (const w of words) {
      const next = cur ? `${cur} ${w}` : w;
      if (ctx.measureText(next).width > maxW && cur) {
        out.push(cur);
        cur = w;
      } else {
        cur = next;
      }
    }
    if (cur) out.push(cur);
    return out;
  }

  async function exportLyricCard() {
    if (sharingCard || selectedIndices.length === 0) return;
    sharingCard = true;
    try {
      const theme = artUrl ? await extractCoverColor(artUrl) : DEFAULT_THEME;
      const canvas = document.createElement('canvas');
      canvas.width = 900;
      canvas.height = 1180;
      const ctx = canvas.getContext('2d');

      // Deep Obsidian backdrop tinted with artwork palette
      ctx.fillStyle = '#06060e';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      const grad = ctx.createLinearGradient(0, 0, 900, 1180);
      grad.addColorStop(0, `rgba(${theme.rgb}, 0.52)`);
      grad.addColorStop(0.55, 'rgba(14, 14, 28, 0.92)');
      grad.addColorStop(1, 'rgba(220, 38, 38, 0.32)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      // Card frame
      ctx.strokeStyle = 'rgba(255,255,255,0.14)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(44, 44, 812, 1092, 34);
      ctx.stroke();

      // Cover art + header metadata
      if (artUrl) {
        await new Promise((res) => {
          const img = new Image();
          img.crossOrigin = 'anonymous';
          img.onload = () => {
            try {
              ctx.save();
              ctx.beginPath();
              ctx.roundRect(84, 88, 128, 128, 22);
              ctx.clip();
              ctx.drawImage(img, 84, 88, 128, 128);
              ctx.restore();
            } catch {}
            res();
          };
          img.onerror = res;
          img.src = artUrl;
        });
      }

      ctx.fillStyle = '#f8fafc';
      ctx.font = '700 34px system-ui, -apple-system, sans-serif';
      const textX = artUrl ? 236 : 84;
      const titleLines = wrapLines(ctx, $currentSong?.title || 'Syncy Track', 590).slice(0, 2);
      titleLines.forEach((ln, idx) => ctx.fillText(ln, textX, 134 + idx * 42));

      ctx.fillStyle = 'rgba(248,250,252,0.7)';
      ctx.font = '500 24px system-ui, -apple-system, sans-serif';
      ctx.fillText(($currentSong?.artist || '').slice(0, 44), textX, 134 + titleLines.length * 42 + 6);

      // Quote mark
      ctx.fillStyle = theme.hex || '#f59e0b';
      ctx.font = '800 92px Georgia, serif';
      ctx.fillText('“', 84, 345);

      // Lyric lines
      let y = 395;
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 44px system-ui, -apple-system, sans-serif';
      for (const idx of selectedIndices) {
        const lineText = (lyrics.lines[idx]?.text || '').trim();
        const wrapped = wrapLines(ctx, lineText, 730);
        for (const wline of wrapped) {
          if (y > 990) break;
          ctx.fillText(wline, 84, y);
          y += 58;
        }
        y += 14;
      }

      // Footer branding
      ctx.fillStyle = 'rgba(255,255,255,0.45)';
      ctx.font = '600 20px monospace';
      ctx.fillText('SYNCY · OBSIDIAN AUDIO', 84, 1085);

      const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
      if (!blob) throw new Error('Canvas export failed');

      const file = new File([blob], `syncy-lyrics-${songId || 'card'}.png`, { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: $currentSong?.title || 'Syncy Lyrics',
        });
      } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = file.name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        showToast('Lyric card saved as PNG');
      }
      selectMode = false;
      selectedIndices = [];
    } catch (e) {
      showToast('Could not export lyric card');
    } finally {
      sharingCard = false;
    }
  }

  // ── Detect user scroll to pause auto-scroll ─────────────────────────────────
  function handleUserScroll() {
    userScrolling = true;
    clearTimeout(scrollTimeout);
    scrollTimeout = setTimeout(() => { userScrolling = false; }, 4000);
  }
</script>

<!-- ═══ Collapsed Preview Card ═══ -->
{#if !expanded}
  <button class="ly-preview" on:click={() => expanded = true} in:fade={{ duration: 200 }}>
    <div class="ly-preview-icon">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
        <line x1="3" y1="8" x2="21" y2="8"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="16" x2="12" y2="16"/>
      </svg>
    </div>
    <div class="ly-preview-text">
      {#if loading}
        <span class="ly-dim">Loading lyrics…</span>
      {:else if lyrics.lines.length === 0}
        <span class="ly-dim">No lyrics available</span>
      {:else if activeIdx >= 0}
        <span class="ly-active-preview">{lyrics.lines[activeIdx]?.text || 'Playing'}</span>
      {:else}
        <span class="ly-dim" style="color:var(--t2)">Lyrics available — tap to view</span>
      {/if}
    </div>
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--t3)" stroke-width="2" stroke-linecap="round">
      <polyline points="6 9 12 15 18 9"/>
    </svg>
  </button>
{/if}

<!-- ═══ Full-screen Lyrics Panel ═══ -->
{#if expanded}
  <div class="ly-full" in:fly={{ y: 40, duration: 280 }} out:fade={{ duration: 150 }}>
    <!-- Blurred background from album art -->
    {#if artUrl}
      <div class="ly-bg" style="background-image:url({artUrl})"></div>
    {/if}

    <!-- Header -->
    <div class="ly-header">
      <span class="ly-badge">LYRICS</span>
      {#if lyrics.synced}
        <span class="ly-sync-pill synced">SYNCED</span>
      {:else if lyrics.lines.length > 0}
        <span class="ly-sync-pill">UNSYNCED</span>
      {/if}
      <div style="flex:1"></div>
      {#if lyrics.lines.length > 0}
        {#if selectMode && selectedIndices.length > 0}
          <button
            class="ly-sync-pill synced"
            style="cursor:pointer;border:none;font-size:11px;padding:5px 11px;margin-right:6px"
            disabled={sharingCard}
            on:click={exportLyricCard}
          >
            {sharingCard ? 'Rendering…' : `Share Card (${selectedIndices.length})`}
          </button>
        {/if}
        <button
          class="ly-sync-pill"
          style="cursor:pointer;border:1px solid rgba(255,255,255,.15);margin-right:6px;background:{selectMode ? 'rgba(245,158,11,.22)' : 'rgba(255,255,255,.06)'};color:{selectMode ? 'var(--a3)' : 'var(--t2)'}"
          on:click={() => {
            selectMode = !selectMode;
            if (!selectMode) selectedIndices = [];
          }}
        >
          {selectMode ? 'Cancel' : 'Share Quote'}
        </button>
      {/if}
      <button class="ly-close" on:click={() => { expanded = false; onClose(); }} aria-label="Close lyrics">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <polyline points="18 15 12 9 6 15"/>
        </svg>
      </button>
    </div>

    <!-- Scrolling Lyrics Body -->
    <div class="ly-body" bind:this={scrollContainer} on:scroll={handleUserScroll}>
      {#if loading}
        <div class="ly-center"><span class="spinner" style="display:block;margin:0 auto"></span></div>
      {:else if lyrics.lines.length === 0}
        <div class="ly-center ly-empty">
          <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="rgba(255,255,255,.15)" stroke-width="1" stroke-linecap="round" style="margin:0 auto 18px;display:block">
            <path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>
          </svg>
          No lyrics available for this song
        </div>
      {:else}
        <div class="ly-spacer-top"></div>
        {#each lyrics.lines as line, i}
          <button
            bind:this={lineEls[i]}
            class="ly-line"
            class:active={!selectMode && i === activeIdx}
            class:past={!selectMode && lyrics.synced && i < activeIdx}
            class:selected={selectMode && selectedIndices.includes(i)}
            class:clickable={selectMode || lyrics.synced}
            on:click={() => handleLineClick(i)}
          >
            {line.text || '\u00A0'}
          </button>
        {/each}
        <div class="ly-spacer-bottom"></div>
      {/if}
    </div>
  </div>
{/if}

<style>
  /* ═══ Preview Card ═══ */
  .ly-preview {
    width: 100%; display: flex; align-items: center; gap: 12px;
    padding: 14px 18px; margin-top: 6px;
    background: rgba(12, 12, 24, .75);
    backdrop-filter: blur(24px); -webkit-backdrop-filter: blur(24px);
    border: 1px solid rgba(255,255,255,.05); border-radius: 14px;
    cursor: pointer; transition: background .15s, transform .1s;
    text-align: left;
  }
  .ly-preview:hover { background: rgba(20, 20, 40, .85); }
  .ly-preview:active { transform: scale(.98); }
  .ly-preview-icon {
    width: 36px; height: 36px; border-radius: 10px;
    background: rgba(245,158,11,.1); display: flex;
    align-items: center; justify-content: center; flex-shrink: 0;
    color: var(--a5);
  }
  .ly-preview-text { flex: 1; min-width: 0; font-size: 13px; }
  .ly-dim { color: var(--t3); }
  .ly-active-preview {
    color: #fff; font-weight: 600;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    display: block; font-family: var(--fn);
  }

  /* ═══ Full Lyrics Panel ═══ */
  .ly-full {
    position: relative; width: 100%; flex: 1; min-height: 320px;
    background: rgba(6, 6, 16, .94);
    backdrop-filter: blur(40px); -webkit-backdrop-filter: blur(40px);
    border-radius: 20px 20px 0 0;
    border: 1px solid rgba(255,255,255,.04); border-bottom: none;
    display: flex; flex-direction: column; overflow: hidden;
    margin-top: 6px;
  }

  /* Blurred album art background */
  .ly-bg {
    position: absolute; inset: -40px;
    background-size: cover; background-position: center;
    filter: blur(60px) brightness(0.4); transform: scale(1.2);
    z-index: 0; pointer-events: none;
  }

  .ly-header {
    display: flex; align-items: center; gap: 10px;
    padding: 16px 20px 12px;
    border-bottom: 1px solid rgba(255,255,255,.04);
    flex-shrink: 0; position: relative; z-index: 1;
  }
  .ly-badge {
    font-family: var(--fm); font-size: 10px; color: var(--a5);
    letter-spacing: .18em;
  }
  .ly-sync-pill {
    font-family: var(--fm); font-size: 8px; color: rgba(255,255,255,.3);
    letter-spacing: .1em; padding: 3px 8px; border-radius: 6px;
    background: rgba(255,255,255,.03);
  }
  .ly-sync-pill.synced {
    color: #10b981;
    background: rgba(16,185,129,.08); border: 1px solid rgba(16,185,129,.15);
  }
  .ly-close {
    width: 36px; height: 36px; border-radius: 50%;
    background: rgba(255,255,255,.05); border: none; cursor: pointer;
    color: rgba(255,255,255,.5);
    display: flex; align-items: center; justify-content: center;
    transition: color .15s, background .15s;
  }
  .ly-close:hover { color: #fff; background: rgba(255,255,255,.1); }

  .ly-body {
    flex: 1; overflow-y: auto; padding: 0 28px;
    scrollbar-width: none; position: relative; z-index: 1;
  }
  .ly-body::-webkit-scrollbar { display: none; }
  .ly-center { padding: 60px 24px; text-align: center; }
  .ly-empty { color: rgba(255,255,255,.3); font-size: 14px; }
  .ly-spacer-top { height: 140px; }
  .ly-spacer-bottom { height: 220px; }

  /* ═══ Lyric Lines — Spotify-tier styling ═══ */
  .ly-line {
    display: block; width: 100%; text-align: left;
    font-family: var(--fn); font-size: 1.35rem; font-weight: 700;
    color: rgba(255, 255, 255, .25);
    line-height: 1.55; padding: 8px 0;
    transition: color .35s ease, transform .35s ease, opacity .35s ease,
                text-shadow .35s ease, font-size .25s ease;
    cursor: default; transform-origin: left center;
    border: none; background: none;
    -webkit-tap-highlight-color: transparent;
  }
  .ly-line.clickable { cursor: pointer; }
  .ly-line.clickable:hover { color: rgba(255, 255, 255, .45); }

  /* Past lines — dimmed */
  .ly-line.past { color: rgba(255, 255, 255, .22); }

  /* Active line — bright white, glow */
  .ly-line.active {
    color: #ffffff;
    font-size: 1.45rem;
    transform: scale(1.02);
    text-shadow: 0 0 20px rgba(255,255,255,.15), 0 0 40px rgba(245,158,11,.12);
  }
  .ly-line.selected {
    color: #fde68a;
    background: rgba(245, 158, 11, 0.16);
    padding: 8px 14px;
    border-radius: 10px;
    border-left: 3px solid var(--a4);
  }
</style>
