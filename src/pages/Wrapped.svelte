<script>
  import { onMount } from 'svelte';
  import { fly, fade } from 'svelte/transition';
  import { API_BASE } from '$lib/services/musicApi.js';
  import { user, getApiAuthToken, navigateBack, showToast, liked, recentPlayed } from '$lib/stores/app.js';
  import { playNow, startRadio } from '$lib/stores/player.js';
  import Icon from '../components/Icon.svelte';

  let period = 'all'; // 'week' | 'month' | 'all'
  let loading = true;
  let slideIdx = 0;
  let summary = null;
  let exporting = false;
  $: profileName = $user?.user_metadata?.username || $user?.email?.split('@')[0] || 'Listener';

  const SLIDE_COUNT = 5;

  function buildLocalSummary() {
    const uid = $user?.id;
    let localPlays = [];
    try {
      if (uid) localPlays = JSON.parse(localStorage.getItem(`syncy:${uid}:recent`) || '[]');
    } catch {}
    const rec = localPlays.length ? localPlays : ($recentPlayed || []);
    const lik = $liked || [];
    const seen = new Set();
    const combined = [];
    for (const s of [...rec, ...lik]) {
      if (!s?.id || seen.has(String(s.id))) continue;
      seen.add(String(s.id));
      combined.push(s);
    }
    return {
      period,
      totalMinutes: Math.max(combined.length ? 1 : 0, Math.round(combined.reduce((a, s) => a + (s.duration || 210), 0) / 60)),
      totalPlays: combined.length,
      completedPlays: combined.length,
      uniqueTracks: combined.length,
      uniqueArtists: new Set(combined.map(s => (s.artist || '').split(',')[0].trim()).filter(Boolean)).size,
      topSongs: combined.slice(0, 5).map(s => ({
        songId: s.id,
        title: s.title,
        artist: s.artist,
        coverUrl: s.coverUrl || s.art || '',
        plays: 1,
        minutes: Math.max(1, Math.round((s.duration || 210) / 60)),
      })),
      topArtists: [...new Set(combined.map(s => (s.artist || '').split(',')[0].trim()).filter(Boolean))]
        .slice(0, 5)
        .map(artist => ({ artist, plays: 1, minutes: 3 })),
      peakHour: new Date().getHours(),
      peakDay: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][new Date().getDay()],
      streakDays: combined.length ? 1 : 0,
      aura: {
        title: combined.length ? 'Amber Explorer' : 'First Spark',
        tagline: combined.length
          ? 'Your Obsidian soundprint grows with every play.'
          : 'Play a few tracks across Syncy to unlock your full soundprint.',
        icon: 'sparkles',
      },
    };
  }

  async function loadWrapped() {
    loading = true;
    try {
      const token = await getApiAuthToken();
      if (token) {
        const res = await fetch(`${API_BASE}/api/wrapped?period=${encodeURIComponent(period)}`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(6000),
        });
        if (res.ok) {
          const data = await res.json();
          if (data?.summary && data.summary.totalPlays > 0) {
            summary = data.summary;
            loading = false;
            return;
          }
        }
      }
    } catch {}

    summary = buildLocalSummary();
    loading = false;
  }

  onMount(loadWrapped);

  function setPeriod(p) {
    if (period === p) return;
    period = p;
    slideIdx = 0;
    loadWrapped();
  }

  function nextSlide() {
    slideIdx = slideIdx + 1 < SLIDE_COUNT ? slideIdx + 1 : 0;
  }

  function prevSlide() {
    slideIdx = slideIdx > 0 ? slideIdx - 1 : SLIDE_COUNT - 1;
  }

  function fmtHour(h) {
    const hr = Number(h) || 0;
    if (hr === 0) return '12 AM';
    if (hr === 12) return '12 PM';
    return hr > 12 ? `${hr - 12} PM` : `${hr} AM`;
  }

  async function sharePoster() {
    if (!summary || exporting) return;
    exporting = true;
    try {
      const c = document.createElement('canvas');
      c.width = 900;
      c.height = 1280;
      const ctx = c.getContext('2d');

      ctx.fillStyle = '#06060e';
      ctx.fillRect(0, 0, c.width, c.height);

      const bg = ctx.createLinearGradient(0, 0, 900, 1280);
      bg.addColorStop(0, 'rgba(245, 158, 11, 0.36)');
      bg.addColorStop(0.55, 'rgba(13, 13, 28, 0.94)');
      bg.addColorStop(1, 'rgba(220, 38, 38, 0.34)');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, c.width, c.height);

      ctx.strokeStyle = 'rgba(245, 158, 11, 0.32)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.roundRect(42, 42, 816, 1196, 36);
      ctx.stroke();

      ctx.fillStyle = '#fbbf24';
      ctx.font = '700 22px monospace';
      ctx.fillText(`SYNCY WRAPPED · ${profileName.toUpperCase()} · ${period.toUpperCase()}`, 82, 108);

      ctx.fillStyle = '#ffffff';
      ctx.font = '800 58px system-ui, -apple-system, sans-serif';
      ctx.fillText(`${summary.totalMinutes} min`, 82, 194);
      ctx.fillStyle = 'rgba(255,255,255,0.68)';
      ctx.font = '500 24px system-ui, -apple-system, sans-serif';
      ctx.fillText(`${summary.totalPlays} plays · ${summary.uniqueArtists} artists · Peak ${fmtHour(summary.peakHour)}`, 82, 238);

      ctx.fillStyle = '#f59e0b';
      ctx.font = '700 24px monospace';
      ctx.fillText('TOP ARTISTS', 82, 336);

      ctx.fillStyle = '#f8fafc';
      ctx.font = '700 34px system-ui, -apple-system, sans-serif';
      (summary.topArtists || []).slice(0, 5).forEach((a, i) => {
        ctx.fillText(`${i + 1}. ${a.artist.slice(0, 34)}`, 82, 392 + i * 54);
      });

      ctx.fillStyle = '#ef4444';
      ctx.font = '700 24px monospace';
      ctx.fillText('TOP TRACKS', 82, 712);

      ctx.fillStyle = '#f8fafc';
      ctx.font = '600 30px system-ui, -apple-system, sans-serif';
      (summary.topSongs || []).slice(0, 5).forEach((s, i) => {
        ctx.fillText(`${i + 1}. ${s.title.slice(0, 32)} — ${s.artist.slice(0, 18)}`, 82, 768 + i * 52);
      });

      ctx.fillStyle = 'rgba(245, 158, 11, 0.14)';
      ctx.beginPath();
      ctx.roundRect(82, 1054, 736, 110, 22);
      ctx.fill();
      ctx.fillStyle = '#fde68a';
      ctx.font = '700 30px system-ui, -apple-system, sans-serif';
      ctx.fillText(`${summary.aura?.title || 'Obsidian Listener'}`, 112, 1118);

      const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
      const file = new File([blob], `syncy-wrapped-${period}.png`, { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: 'My Syncy Wrapped' });
      } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = file.name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        showToast('Wrapped poster saved!');
      }
    } catch {
      showToast('Could not generate Wrapped poster');
    } finally {
      exporting = false;
    }
  }
</script>

<div class="wrapped-page">
  <header class="hdr">
    <button class="ctrl-btn" on:click={navigateBack} aria-label="Back">
      <Icon name="arrowLeft" size={18} />
    </button>
    <div style="flex:1;min-width:0">
      <div style="font-family:var(--fd);font-size:16px;font-weight:800;line-height:1.15">Syncy Wrapped</div>
      <div style="font-family:var(--fm);font-size:10px;color:var(--a6);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">@{profileName}</div>
    </div>
    <button class="chip on" style="font-size:11.5px;padding:5px 12px" on:click={sharePoster} disabled={loading || exporting}>
      <Icon name="share" size={12} />
      <span>{exporting ? 'Saving…' : 'Share Card'}</span>
    </button>
  </header>

  <div style="display:flex;gap:6px;padding:10px 16px 4px;justify-content:center">
    <button class="pill" class:on={period === 'week'} on:click={() => setPeriod('week')}>7 Days</button>
    <button class="pill" class:on={period === 'month'} on:click={() => setPeriod('month')}>30 Days</button>
    <button class="pill" class:on={period === 'all'} on:click={() => setPeriod('all')}>All Time</button>
  </div>

  {#if loading}
    <div style="flex:1;display:flex;align-items:center;justify-content:center">
      <span class="spinner" style="width:30px;height:30px"></span>
    </div>
  {:else if summary}
    <!-- Story Progress Segments -->
    <div style="display:flex;gap:6px;padding:10px 20px">
      {#each Array(SLIDE_COUNT) as _, i}
        <button
          aria-label="Slide {i + 1}"
          style="flex:1;height:4px;border:none;border-radius:999px;cursor:pointer;background:{i <= slideIdx ? 'linear-gradient(90deg,var(--a5),var(--r4))' : 'rgba(255,255,255,0.14)'}"
          on:click={() => (slideIdx = i)}
        ></button>
      {/each}
    </div>

    <div class="story-stage">
      {#key slideIdx}
        <div class="story-card" in:fly={{ y: 24, duration: 280 }} out:fade={{ duration: 120 }}>
          {#if slideIdx === 0}
            <div class="sc-kicker">LISTENING TIME</div>
            <div class="sc-big">{summary.totalMinutes}</div>
            <div class="sc-sub">minutes tuned in across {summary.totalPlays} plays</div>
            <div class="sc-grid">
              <div class="sc-stat">
                <div class="sc-stat-val">{summary.uniqueTracks}</div>
                <div class="sc-stat-lbl">Unique Songs</div>
              </div>
              <div class="sc-stat">
                <div class="sc-stat-val">{summary.uniqueArtists}</div>
                <div class="sc-stat-lbl">Artists</div>
              </div>
              <div class="sc-stat">
                <div class="sc-stat-val">{summary.streakDays}d</div>
                <div class="sc-stat-lbl">Best Streak</div>
              </div>
            </div>
          {:else if slideIdx === 1}
            <div class="sc-kicker">TOP ARTISTS</div>
            <div class="sc-heading">Voices on heavy rotation</div>
            {#if summary.topArtists.length === 0}
              <div class="sc-empty">Stream a few songs to rank your top artists.</div>
            {:else}
              <div class="sc-list">
                {#each summary.topArtists as item, i}
                  <div class="sc-row">
                    <span class="sc-rank">0{i + 1}</span>
                    <div style="flex:1;min-width:0">
                      <div style="font-size:15px;font-weight:700;color:var(--t1);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{item.artist}</div>
                      <div style="font-size:11.5px;color:var(--t3)">{item.plays} plays · {item.minutes}m</div>
                    </div>
                  </div>
                {/each}
              </div>
            {/if}
          {:else if slideIdx === 2}
            <div class="sc-kicker">TOP TRACKS</div>
            <div class="sc-heading">Your defining anthems</div>
            {#if summary.topSongs.length === 0}
              <div class="sc-empty">No plays recorded in this window yet.</div>
            {:else}
              <div class="sc-list">
                {#each summary.topSongs as song, i}
                  <div class="sc-row" style="cursor:pointer" role="button" tabindex="0"
                    on:click={() => playNow({ id: song.songId, title: song.title, artist: song.artist, coverUrl: song.coverUrl })}
                    on:keydown={e => e.key === 'Enter' && playNow({ id: song.songId, title: song.title, artist: song.artist, coverUrl: song.coverUrl })}>
                    <span class="sc-rank">0{i + 1}</span>
                    {#if song.coverUrl}
                      <img src={song.coverUrl} alt="" style="width:42px;height:42px;border-radius:8px;object-fit:cover" />
                    {/if}
                    <div style="flex:1;min-width:0">
                      <div style="font-size:14px;font-weight:700;color:var(--t1);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{song.title}</div>
                      <div style="font-size:11px;color:var(--t3)">{song.artist} · {song.plays} plays</div>
                    </div>
                    <button class="ibtn" title="Start Radio" on:click|stopPropagation={() => startRadio({ id: song.songId, title: song.title, artist: song.artist, coverUrl: song.coverUrl })}>
                      <Icon name="sparkles" size={15} />
                    </button>
                  </div>
                {/each}
              </div>
            {/if}
          {:else if slideIdx === 3}
            <div class="sc-kicker">RHYTHM & PEAK HOURS</div>
            <div class="sc-heading">When music hits best</div>
            <div class="sc-grid" style="grid-template-columns:1fr 1fr">
              <div class="sc-stat">
                <div class="sc-stat-val">{fmtHour(summary.peakHour)}</div>
                <div class="sc-stat-lbl">Peak Hour</div>
              </div>
              <div class="sc-stat">
                <div class="sc-stat-val">{summary.peakDay}</div>
                <div class="sc-stat-lbl">Peak Day</div>
              </div>
            </div>
            <div class="sc-sub" style="margin-top:16px">
              Completed tracks: <strong style="color:var(--a3)">{summary.completedPlays}</strong> of {summary.totalPlays}
            </div>
          {:else}
            <div class="sc-kicker">YOUR AUDIO AURA</div>
            <div style="width:68px;height:68px;border-radius:50%;margin:14px auto;background:rgba(245,158,11,0.16);border:1px solid rgba(245,158,11,0.4);color:var(--a6);display:flex;align-items:center;justify-content:center">
              <Icon name={summary.aura?.icon || 'sparkles'} size={32} />
            </div>
            <div class="sc-heading" style="font-size:26px;background:linear-gradient(135deg,var(--a3),var(--r4));-webkit-background-clip:text;-webkit-text-fill-color:transparent">
              {summary.aura?.title || 'Obsidian Listener'}
            </div>
            <p style="font-size:14px;color:var(--t2);line-height:1.6;max-width:340px;margin:10px auto 0">
              {summary.aura?.tagline}
            </p>
            <button class="btn-primary" style="margin-top:24px;padding:12px 24px" on:click={sharePoster} disabled={exporting}>
              {exporting ? 'Exporting…' : 'Export Shareable Poster'}
            </button>
          {/if}
        </div>
      {/key}

      <div style="display:flex;justify-content:space-between;gap:12px;margin-top:14px">
        <button class="chip" style="flex:1;padding:11px;font-size:13px" on:click={prevSlide}>
          <Icon name="arrowLeft" size={14} />
          <span>Prev</span>
        </button>
        <button class="btn-primary" style="flex:1;padding:11px;font-size:13px" on:click={nextSlide}>
          <span>{slideIdx + 1 === SLIDE_COUNT ? 'Replay' : 'Next'}</span>
          <Icon name={slideIdx + 1 === SLIDE_COUNT ? 'refresh' : 'arrowRight'} size={14} />
        </button>
      </div>
    </div>
  {/if}
</div>

<style>
  .wrapped-page {
    height: 100%;
    display: flex;
    flex-direction: column;
    overflow-y: auto;
    background: radial-gradient(circle at 50% 0%, rgba(245, 158, 11, 0.16), rgba(6, 6, 14, 0.98) 58%);
  }
  .story-stage {
    flex: 1;
    display: flex;
    flex-direction: column;
    justify-content: center;
    padding: 12px 18px 28px;
    max-width: 520px;
    width: 100%;
    margin: 0 auto;
  }
  .story-card {
    background: rgba(14, 14, 28, 0.85);
    border: 1px solid rgba(245, 158, 11, 0.25);
    border-radius: 22px;
    padding: 28px 22px;
    text-align: center;
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55);
  }
  .sc-kicker {
    font-family: var(--fm);
    font-size: 11px;
    letter-spacing: 0.14em;
    color: var(--a4);
    font-weight: 700;
    margin-bottom: 10px;
  }
  .sc-big {
    font-family: var(--fd);
    font-size: 64px;
    font-weight: 900;
    line-height: 1;
    background: linear-gradient(135deg, #fde68a, var(--a5), var(--r4));
    -webkit-background-clip: text;
    -webkit-text-fill-color: transparent;
  }
  .sc-heading {
    font-family: var(--fd);
    font-size: 22px;
    font-weight: 800;
    color: var(--t1);
    margin-bottom: 16px;
  }
  .sc-sub {
    font-size: 13.5px;
    color: var(--t2);
    margin-top: 8px;
  }
  .sc-grid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 10px;
    margin-top: 22px;
  }
  .sc-stat {
    padding: 12px 8px;
    border-radius: 14px;
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid rgba(255, 255, 255, 0.07);
  }
  .sc-stat-val {
    font-family: var(--fd);
    font-size: 20px;
    font-weight: 800;
    color: var(--a3);
  }
  .sc-stat-lbl {
    font-size: 10.5px;
    color: var(--t3);
    margin-top: 3px;
  }
  .sc-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
    text-align: left;
  }
  .sc-row {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px;
    border-radius: 12px;
    background: rgba(255, 255, 255, 0.04);
  }
  .sc-rank {
    font-family: var(--fm);
    font-size: 13px;
    font-weight: 800;
    color: var(--a4);
    width: 24px;
  }
  .sc-empty {
    padding: 28px 12px;
    color: var(--t3);
    font-size: 13px;
  }
</style>

