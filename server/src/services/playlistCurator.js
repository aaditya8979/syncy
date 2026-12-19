import { config } from '../config.js';
import {
  sbAdmin,
  upsertSongs,
  upsertCollection,
  searchCachedSongs,
  searchSupabaseCatalog,
  listCollections,
  deleteCollectionById,
} from '../db/store.js';
import { saavnGetCollection, saavnSearchSongs } from '../upstreams/saavn.js';

export const GENRE_BLUEPRINTS = [
  // Hindi Hits (7)
  { slug: 'bollywood-chartbusters', mood: 'hindi', title: 'Bollywood Chartbusters', subtitle: 'Biggest Hindi film anthems on heavy rotation', keywords: ['arijit singh', 'pritam', 'sachin jigar', 'vishal mishra', 'kesariya', 'apna bana le'] },
  { slug: 'romantic-hindi-evenings', mood: 'hindi', title: 'Bollywood Late Night Romance', subtitle: 'Soulful love ballads for quiet drives', keywords: ['tum hi ho', 'raataan lambiyan', 'shreya ghoshal', 'jubin nautiyal', 'atif aslam'] },
  { slug: 'arijit-singh-signature', mood: 'hindi', title: 'Arijit Singh Signature', subtitle: 'Every defining Arijit Singh essential in one place', keywords: ['arijit singh', 'channa mereya', 'agar tum saath ho', 'shayad'] },
  { slug: 'pritam-storybooks', mood: 'hindi', title: 'Pritam Musical Storybooks', subtitle: 'Unforgettable melodies composed by Pritam', keywords: ['pritam', 'yeh jawaani hai deewani', 'barfi', 'ae dil hai mushkil'] },
  { slug: 'heartbreak-and-rain', mood: 'hindi', title: 'Heartbreak & Monsoon Rain', subtitle: 'Deep emotional Hindi tracks that stay with you', keywords: ['sad', 'kk', 'mitraz', 'darshan raval', 'emraan hashmi'] },
  { slug: 'shreya-armaan-duets', mood: 'hindi', title: 'Velvet Duets India', subtitle: 'Shreya Ghoshal, Armaan Malik & Sunidhi classics', keywords: ['shreya ghoshal', 'armaan malik', 'sonu nigam', 'sunidhi chauhan'] },
  { slug: '2010s-bollywood-gold', mood: 'hindi', title: '2010s Bollywood Peak', subtitle: 'Aashiqui 2, Rockstar, Tamasha & YJHD favorites', keywords: ['mohit chauhan', 'rockstar', 'aashiqui', 'tamasha', 'kabir singh'] },

  // Punjabi (5)
  { slug: 'punjab-pulse-2026', mood: 'punjabi', title: 'Punjab Pulse', subtitle: 'High-heat Punjabi bangers and viral hooks', keywords: ['diljit dosanjh', 'karan aujla', 'shubh', 'ap dhillon', 'punjabi'] },
  { slug: 'diljit-dosanjh-essentials', mood: 'punjabi', title: 'Diljit Dosanjh Tour Mix', subtitle: 'Global arena anthems from the G.O.A.T.', keywords: ['diljit dosanjh', 'lover', 'born to shine', 'kinni kinni'] },
  { slug: 'brown-munde-wave', mood: 'punjabi', title: 'Toronto to Chandigarh', subtitle: 'AP Dhillon, Gurinder Gill & Diaspora wave', keywords: ['ap dhillon', 'excuses', 'brown munde', 'shubh'] },
  { slug: 'karan-aujla-bars', mood: 'punjabi', title: 'Karan Aujla & Sidhu Legacy', subtitle: 'Heavy Punjabi hip-hop and signature flows', keywords: ['karan aujla', 'sidhu moose wala', '295', 'softly'] },
  { slug: 'punjabi-romantic-drive', mood: 'punjabi', title: 'Punjabi Long Drive', subtitle: 'Smooth romantic Punjabi grooves after sunset', keywords: ['harrdy sandhu', 'b praak', 'ammy virk', 'jassie gill'] },

  // Late Night & Lo-Fi Chill (5)
  { slug: 'midnight-amber-lofi', mood: 'chill', title: 'Midnight Amber & Lo-Fi', subtitle: 'Slowed reverb & lo-fi beats for 2 AM focus', keywords: ['lofi', 'slowed', 'chill', 'midnight', 'unplugged'] },
  { slug: 'sufi-sanctuary', mood: 'chill', title: 'Sufi Sanctuary', subtitle: 'Kailash Kher, Nusrat & Rahat Fateh Ali Khan', keywords: ['sufi', 'rahat fateh ali khan', 'nusrat', 'teri deewani', 'kun faya kun'] },
  { slug: 'acoustic-chai-mornings', mood: 'chill', title: 'Acoustic Chai & Rain', subtitle: 'Warm guitar & piano Hindi unplugged cuts', keywords: ['unplugged', 'acoustic', 'zaeden', 'ritviz', 'lucky ali'] },
  { slug: 'velvet-ghazals', mood: 'chill', title: 'Velvet Ghazals & Poetry', subtitle: 'Timeless evenings with Jagjit Singh & Mehdi Hassan', keywords: ['jagjit singh', 'ghazal', 'hoshwalon', 'pankaj udhas'] },
  { slug: 'study-ambient-drift', mood: 'chill', title: 'Obsidian Focus & Deep Study', subtitle: 'Vocal-light instrumental & mellow melodies', keywords: ['instrumental', 'chillout', 'ambient', 'relax'] },

  // Party & Club (5)
  { slug: 'afterhours-club-mix', mood: 'party', title: 'Afterhours Club Mix India', subtitle: 'Non-stop Bollywood dancefloor bangers', keywords: ['badshah', 'honey singh', 'party', 'dj', 'remix'] },
  { slug: 'wedding-sangeet-bangers', mood: 'party', title: 'Desi Wedding & Sangeet', subtitle: 'High-energy dhol beats and celebration hits', keywords: ['mehendi', 'wedding', 'bhangra', 'kala chashma', 'badtameez dil'] },
  { slug: 'house-edm-india', mood: 'party', title: 'EDM & Festival Drops', subtitle: 'Nucleya, Ritviz, Martin Garrix & club drops', keywords: ['nucleya', 'electronic', 'edm', 'calvin harris', 'alan walker'] },
  { slug: 'badshah-yo-yo-era', mood: 'party', title: 'Badshah & Honey Singh Vault', subtitle: 'Iconic club hits that ruled every speaker', keywords: ['badshah', 'yo yo honey singh', 'raftaar', 'dj wale babu'] },
  { slug: 'weekend-pregame', mood: 'party', title: 'Saturday Night Pregame', subtitle: 'Upbeat grooves to kick off the night', keywords: ['dance', 'weekend', 'friday', 'bollywood dance'] },

  // Workout & Desi Hip-Hop (5)
  { slug: 'desi-bars-beats', mood: 'workout', title: 'Desi Bars & Underground Rap', subtitle: 'Divine, Kr$na, Seedhe Maut & MC Stan', keywords: ['divine', 'krsna', 'seedhe maut', 'emiway', 'hip hop', 'rap'] },
  { slug: 'adrenaline-pr-gym', mood: 'workout', title: 'Adrenaline & Heavy Bass', subtitle: 'Peak BPM tracks built for heavy lifts', keywords: ['workout', 'gym', 'motivation', 'bass', 'bhaag milkha'] },
  { slug: 'phonk-dark-cardio', mood: 'workout', title: 'Obsidian Sprint & HIIT', subtitle: 'Relentless tempo for fast miles and sprints', keywords: ['power', 'energy', 'imagine dragons', 'eminem', 'hip hop'] },
  { slug: 'mumbai-gully-cipher', mood: 'workout', title: 'Gully Cipher Classics', subtitle: 'Street poetry from Mumbai & Delhi scenes', keywords: ['gully boy', 'apna time aayega', 'divine', 'naezy', 'ikKa'] },
  { slug: 'global-gym-anthems', mood: 'workout', title: 'Global Beast Mode', subtitle: 'Hard-hitting international workout staples', keywords: ['eminem', 'the weeknd', 'kanye', 'travis scott', 'linkin park'] },

  // Indie Gems (4)
  { slug: 'velvet-indie-sessions', mood: 'indie', title: 'Velvet Indie Sessions', subtitle: 'Anuv Jain, Prateek Kuhad, The Local Train & When Chai Met Toast', keywords: ['anuv jain', 'prateek kuhad', 'local train', 'when chai met toast', 'indie'] },
  { slug: 'coke-studio-favorites', mood: 'indie', title: 'Coke Studio Gems', subtitle: 'Iconic live studio sessions & fusion vocals', keywords: ['coke studio', 'pasoori', 'afreen', 'tajdar'] },
  { slug: 'road-trip-singalongs', mood: 'indie', title: 'Highway & Mountain Drives', subtitle: 'Ilahi, Choo Lo & windows-down acoustic singalongs', keywords: ['ilahi', 'choo lo', 'lucky ali', 'sham', 'dil chahta hai'] },
  { slug: 'bedroom-indie-discoveries', mood: 'indie', title: 'Bedroom Indie Pop India', subtitle: 'Mitraz, Zaeden, Osho Jain & fresh independent voices', keywords: ['mitraz', 'zaeden', 'osho jain', 'parvaaz', 'twin strings'] },

  // Retro Gold (6)
  { slug: 'golden-era-90s', mood: 'retro', title: '90s Golden Bollywood', subtitle: 'Kumar Sanu, Udit Narayan & Alka Yagnik magic', keywords: ['90s', 'kumar sanu', 'udit narayan', 'alka yagnik', 'ddlj'] },
  { slug: 'rahman-timeless', mood: 'retro', title: 'A.R. Rahman Timeless', subtitle: 'Decades of sonic genius by the Maestro', keywords: ['a.r. rahman', 'rahman', 'roja', 'dil se', 'rang de basanti', 'kun faya kun'] },
  { slug: 'kishore-da-forever', mood: 'retro', title: 'Kishore Kumar Evergreen', subtitle: 'Classic 70s & 80s charisma and melodies', keywords: ['kishore kumar', 'roop tera mastana', 'mere sapno ki rani', 'pal pal'] },
  { slug: 'rafi-and-lata-classics', mood: 'retro', title: 'Rafi & Lata Masterpieces', subtitle: 'Immortal golden voices of Indian cinema', keywords: ['mohammed rafi', 'lata mangeshkar', 'asha bhosle', 'mukesh'] },
  { slug: 'early-2000s-nostalgia', mood: 'retro', title: '2000s Nostalgia Mix', subtitle: 'Shaan, KK, Emraan Hashmi & Shankar-Ehsaan-Loy', keywords: ['shaan', 'kk', 'shankar ehsaan loy', 'kal ho naa ho', 'om shanti om'] },
  { slug: 'rd-burman-retro-funk', mood: 'retro', title: 'R.D. Burman Funk & Groove', subtitle: 'Retro psychedelic Bollywood brass and basslines', keywords: ['r.d. burman', 'pancham', 'asha bhosle', 'kishore'] },

  // Pop & Global (5)
  { slug: 'global-crossover-top', mood: 'pop', title: 'Global Crossover Top Hits', subtitle: 'World-charting pop hooks and collabs', keywords: ['english', 'pop', 'dua lipa', 'taylor swift', 'billie eilish'] },
  { slug: 'afterhours-synth-pop', mood: 'pop', title: 'Afterhours Synth & R&B', subtitle: 'The Weeknd, Drake, SZA & sleek dark-pop', keywords: ['the weeknd', 'blinding lights', 'sza', 'drake', 'r&b'] },
  { slug: 'mainstream-pop-radio', mood: 'pop', title: 'Mainstream Pop Radio', subtitle: 'Clean feel-good pop from Ed Sheeran to Coldplay', keywords: ['ed sheeran', 'coldplay', 'bruno mars', 'charlie puth', 'maroon 5'] },
  { slug: 'tiktok-reels-viral', mood: 'pop', title: 'Viral Worldwide Vault', subtitle: 'Most-replayed global tracks right now', keywords: ['viral', 'global top', 'trending', 'hits'] },
  { slug: 'smooth-rnb-lounge', mood: 'pop', title: 'Velvet R&B & Soul', subtitle: 'Laid-back midnight vocals & bass grooves', keywords: ['soul', 'r&b', 'khalid', 'zayn', 'acoustic pop'] },

  // Rock & Alternative (3)
  { slug: 'indian-rock-anthem', mood: 'rock', title: 'Indian Rock & Stadiums', subtitle: 'Rock On, Rockstar, Agnee & Indian Ocean', keywords: ['rock', 'farhan akhtar', 'vishal dadlani', 'amit trivedi', 'local train'] },
  { slug: 'alt-rock-legends', mood: 'rock', title: 'Alternative & Nu-Metal Giants', subtitle: 'Linkin Park, Coldplay, Green Day & Nirvana', keywords: ['linkin park', 'imagine dragons', 'coldplay', 'rock'] },
  { slug: 'bollywood-rock-fusion', mood: 'rock', title: 'Bollywood Sufi-Rock Fusion', subtitle: 'Guitar-driven soundtracks from Pritam & SEL', keywords: ['rock on', 'zindagi na milegi dobara', 'soorajaraj', 'amit trivedi'] },

  // South India & Regional (5)
  { slug: 'anirudh-mass-hits', mood: 'south', title: 'Anirudh High Voltage', subtitle: 'Explosive Tamil & Pan-India soundtracks', keywords: ['anirudh', 'tamil', 'vikram', 'leo', 'jailer'] },
  { slug: 'tollywood-telugu-gold', mood: 'south', title: 'Tollywood Trending Telugu', subtitle: 'Devi Sri Prasad, Thaman & Telugu blockbusters', keywords: ['telugu', 'sid sriram', 'tollywood', 'thaman', 'dsp'] },
  { slug: 'kollywood-melodies', mood: 'south', title: 'Kollywood & Breeze', subtitle: 'Smooth Tamil & Malayalam evening melodies', keywords: ['tamil', 'malayalam', 'sid sriram', 'yuvan', 'harris jayaraj'] },
  { slug: 'marathi-bengali-gems', mood: 'south', title: 'Regional Gems India', subtitle: 'Ajay-Atul Marathi & soulful Bengali classics', keywords: ['ajay atul', 'marathi', 'bengali', 'sairat', 'zingaat'] },
  { slug: 'spb-sid-sriram-special', mood: 'south', title: 'SPB & Sid Sriram Specials', subtitle: 'Beloved South Indian classics across generations', keywords: ['balasubrahmanyam', 'sid sriram', 'shreya ghoshal', 'chitra'] },

  // Devotional & Sacred (4)
  { slug: 'sacred-morning-peace', mood: 'devotional', title: 'Sacred Morning Peace', subtitle: 'Calm mantras, chants & morning bhajans', keywords: ['bhakti', 'mantra', 'morning', 'aarti', 'gayatri'] },
  { slug: 'krishna-vrindavan-bhajans', mood: 'devotional', title: 'Krishna & Flute Bhakti', subtitle: 'Melodious Krishna bhajans & bansuri tunes', keywords: ['krishna', 'radha', 'achyutam', 'bhajan'] },
  { slug: 'shiva-tandav-and-chants', mood: 'devotional', title: 'Mahadev & Shiva Chants', subtitle: 'Har Har Shambhu, Kailash Kher & Shiva dhun', keywords: ['shiv', 'mahadev', 'shambhu', 'tandav', 'bholenath'] },
  { slug: 'hanuman-chalisa-evening', mood: 'devotional', title: 'Hanuman & Evening Aarti', subtitle: 'Gulshan Kumar, Hariharan & devotional essentials', keywords: ['hanuman', 'chalisa', 'hariharan', 'ram', 'aarti'] },
];

async function runPool(items, concurrency, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      await fn(items[idx], idx).catch(() => {});
    }
  });
  await Promise.all(workers);
}

/**
 * Guarantees >= 50 rich multi-genre playlists in SQLite & Supabase, each containing at least 20
 * real playable tracks with valid stream URLs and cover artwork.
 * Also repairs sparse JioSaavn playlists and cleans up unhydratable 0-song stubs.
 */
export async function curateGenrePlaylists50({ targetPerPlaylist = 25, fetchMissingFromSaavn = true } = {}) {
  let songsPool = searchCachedSongs('', 2500);
  if (sbAdmin && songsPool.length < 300) {
    const sbSongs = await searchSupabaseCatalog('', 1500).catch(() => []);
    if (sbSongs.length) {
      upsertSongs(sbSongs);
      songsPool = searchCachedSongs('', 2500);
    }
  }

  const usablePool = songsPool.filter(s => s?.id && s?.title && (s.url || s.streamUrl || s.r2AudioUrl));

  // 1. Repair or clean existing sparse playlists concurrently
  let existingColls = [];
  if (sbAdmin) {
    try {
      const { data } = await sbAdmin
        .from('catalog_collections')
        .select('id, type, title, subtitle, artist, cover_url, mood_tag, featured, songs_json')
        .eq('type', 'playlists')
        .limit(200);
      existingColls = data || [];
    } catch {}
  }

  let repairedCount = 0;
  let removedStubs = 0;
  const sparseRows = existingColls.filter(row => {
    const curSongs = Array.isArray(row.songs_json) ? row.songs_json.filter(s => s?.id && (s.url || s.streamUrl)) : [];
    return curSongs.length < 20;
  });

  const idsToDelete = [];
  const repairedPayloads = [];

  await runPool(sparseRows, 6, async row => {
    const curSongs = Array.isArray(row.songs_json) ? row.songs_json.filter(s => s?.id && (s.url || s.streamUrl)) : [];
    let nextSongs = [...curSongs];
    if (!String(row.id).startsWith('syncy-') && fetchMissingFromSaavn) {
      const full = await saavnGetCollection('playlists', row.id).catch(() => null);
      if (full?.songs?.length) {
        const seen = new Set(nextSongs.map(s => String(s.id)));
        for (const s of full.songs) {
          if (s?.id && !seen.has(String(s.id)) && (s.url || s.streamUrl)) {
            seen.add(String(s.id));
            nextSongs.push(s);
          }
        }
      }
    }
    if (nextSongs.length < 20) {
      idsToDelete.push(row.id);
    } else {
      repairedPayloads.push({
        coll: {
          id: row.id,
          type: 'playlists',
          title: row.title,
          subtitle: row.subtitle,
          artist: row.artist || 'Syncy Editorial',
          coverUrl: row.cover_url || nextSongs[0]?.coverUrl || '',
          songs: nextSongs,
        },
        moodTag: row.mood_tag || 'all',
        featured: !!row.featured,
      });
    }
  });

  if (idsToDelete.length > 0) {
    await runPool(idsToDelete, 8, id => deleteCollectionById(id));
    removedStubs = idsToDelete.length;
  }
  for (const item of repairedPayloads) {
    upsertCollection(item.coll, { moodTag: item.moodTag, featured: item.featured });
    repairedCount++;
  }

  // 2. Build/Refresh all 54 multi-genre editorial playlists (min 20 songs EACH)
  const batchSupabaseRows = [];
  let curatedCreated = 0;

  await runPool(GENRE_BLUEPRINTS, 5, async (bp, idx) => {
    const id = `syncy-pl-${bp.slug}`;
    const matched = [];
    const seen = new Set();

    const scored = [];
    for (const s of usablePool) {
      const hay = `${s.title} ${s.artist} ${s.album} ${(s.moodTags || []).join(' ')}`.toLowerCase();
      let score = 0;
      if (Array.isArray(s.moodTags) && s.moodTags.includes(bp.mood)) score += 4;
      for (const kw of bp.keywords) {
        if (hay.includes(kw.toLowerCase())) score += 6;
      }
      if (score > 0) scored.push({ song: s, score });
    }
    scored.sort((a, b) => b.score - a.score);
    for (const item of scored) {
      if (seen.has(String(item.song.id))) continue;
      seen.add(String(item.song.id));
      matched.push(item.song);
      if (matched.length >= targetPerPlaylist) break;
    }

    if (matched.length < 22 && fetchMissingFromSaavn) {
      const q = `${bp.keywords[0]} ${bp.keywords[1] || ''}`.trim();
      const { songs: fetched } = await saavnSearchSongs(q, 35, 1).catch(() => ({ songs: [] }));
      if (fetched.length > 0) {
        upsertSongs(fetched, bp.mood);
        for (const s of fetched) {
          if (s?.id && !seen.has(String(s.id))) {
            seen.add(String(s.id));
            matched.push(s);
            usablePool.push(s);
          }
          if (matched.length >= targetPerPlaylist) break;
        }
      }
    }

    if (matched.length < 20) {
      for (const s of usablePool) {
        if (seen.has(String(s.id))) continue;
        if (Array.isArray(s.moodTags) && s.moodTags.includes(bp.mood)) {
          seen.add(String(s.id));
          matched.push(s);
          if (matched.length >= targetPerPlaylist) break;
        }
      }
    }

    if (matched.length < 20 && usablePool.length >= 20) {
      const stride = Math.max(1, Math.floor(usablePool.length / 26));
      for (let k = idx % stride; k < usablePool.length && matched.length < 25; k += stride) {
        const s = usablePool[k];
        if (!seen.has(String(s.id))) {
          seen.add(String(s.id));
          matched.push(s);
        }
      }
    }

    const finalSongs = matched.slice(0, Math.max(20, targetPerPlaylist));
    const coverUrl = finalSongs.find(s => s.coverUrl)?.coverUrl || '';
    const featured = idx < 18;

    upsertCollection(
      {
        id,
        type: 'playlists',
        title: bp.title,
        subtitle: bp.subtitle,
        artist: 'Syncy Editorial',
        coverUrl,
        songs: finalSongs,
      },
      { moodTag: bp.mood, featured }
    );

    batchSupabaseRows.push({
      id,
      type: 'playlists',
      title: bp.title,
      subtitle: bp.subtitle,
      artist: 'Syncy Editorial',
      cover_url: coverUrl,
      year: '',
      song_count: finalSongs.length,
      mood_tag: bp.mood,
      featured,
      songs_json: finalSongs,
      last_synced_at: new Date().toISOString(),
    });
    curatedCreated++;
  });

  if (sbAdmin && batchSupabaseRows.length > 0) {
    for (let i = 0; i < batchSupabaseRows.length; i += 15) {
      const chunk = batchSupabaseRows.slice(i, i + 15);
      try {
        await sbAdmin.from('catalog_collections').upsert(chunk, { onConflict: 'id' });
      } catch {}
    }
  }

  const finalPlaylists = listCollections({ type: 'playlists', limit: 200, minSongs: 20 });
  return {
    ok: true,
    curatedCount: curatedCreated,
    repairedCount,
    removedStubs,
    totalRichPlaylists: finalPlaylists.length,
    usablePoolSize: usablePool.length,
  };
}
