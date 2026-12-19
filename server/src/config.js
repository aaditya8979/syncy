import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Load server/.env first, then fallback to root .env for local dev convenience
dotenv.config({ path: path.resolve(__dirname, '../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const isServerless = !!(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);

export const config = {
  isServerless,
  port: parseInt(process.env.PORT || '3001', 10),
  corsOrigin: process.env.CORS_ORIGIN || '*',

  supabaseUrl: process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '',
  supabaseServiceKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',

  saavnMirrors: (
    process.env.SAAVN_MIRRORS ||
    'https://saavn.sumit.co/api,https://jiosaavn-api-privatecvc2.vercel.app'
  )
    .split(',')
    .map(s => s.trim().replace(/\/+$/, ''))
    .filter(Boolean),

  jamendoClientId:
    process.env.JAMENDO_CLIENT_ID ||
    process.env.VITE_JAMENDO_CLIENT_ID ||
    'e7b9e56a',

  r2: {
    endpoint: process.env.R2_ENDPOINT || '',
    accessKeyId: process.env.R2_ACCESS_KEY_ID || '',
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || '',
    bucket: process.env.R2_BUCKET || 'syncy-audio',
    publicUrl: (process.env.R2_PUBLIC_URL || '').replace(/\/+$/, ''),
  },

  supabaseStorageBucket: process.env.SUPABASE_AUDIO_BUCKET || 'syncy-audio',
  audioCacheMaxBytes:
    Math.max(64, parseInt(process.env.AUDIO_CACHE_MAX_MB || '512', 10)) * 1024 * 1024,
  syncIntervalMs: Math.max(60_000, parseInt(process.env.SYNC_INTERVAL_MS || '1800000', 10)),
  prewarmTrackLimit: Math.max(0, parseInt(process.env.PREWARM_TRACK_LIMIT || (isServerless ? '4' : '15'), 10)),
  adminKey: process.env.SYNCY_ADMIN_KEY || '',

  dataDir: isServerless ? '/tmp/syncy-data' : path.resolve(__dirname, '../data'),
};

export const EDITORIAL_MOODS = [
  { id: 'all',        label: 'All',         queries: ['trending bollywood hits 2026', 'top hindi songs', 'viral hits india', 'global top 50', 'english pop hits', 'hindi romantic superhits'] },
  { id: 'hindi',      label: 'Hindi Hits',  queries: ['bollywood hits 2026', 'romantic hindi songs', 'arijit singh latest', 'pritam hits', 'atif aslam hits', 'kk hits'] },
  { id: 'punjabi',    label: 'Punjabi',     queries: ['punjabi hits trending', 'diljit dosanjh hits', 'ap dhillon hits', 'karan aujla', 'sidhu moose wala hits'] },
  { id: 'chill',      label: 'Late Night',  queries: ['lofi hindi chill', 'acoustic unplugged hindi', 'sufi chill hindi', 'midnight romantic', 'jagjit singh ghazals'] },
  { id: 'party',      label: 'Party',       queries: ['bollywood party anthems', 'punjabi party hits', 'club mix hindi', 'badshah hits', 'honey singh hits'] },
  { id: 'workout',    label: 'Workout',     queries: ['hindi hip hop rap', 'desi hip hop divine', 'workout energy music', 'punjabi gym hits', 'edm workout'] },
  { id: 'indie',      label: 'Indie Gems',  queries: ['indian indie music', 'anuv jain prateek kuhad', 'coke studio india', 'indie pop hindi', 'lucky ali'] },
  { id: 'retro',      label: 'Retro Gold',  queries: ['90s bollywood classics', 'kishore kumar hits', 'ar rahman classics', 'lata mangeshkar hits', 'mohammed rafi hits', 'rd burman classics'] },
  { id: 'devotional', label: 'Devotional',  queries: ['bhakti songs hindi', 'hanuman chalisa', 'krishna bhajan', 'morning mantras', 'shiv bhajan'] },
  { id: 'pop',        label: 'Pop & Global',queries: ['english top hits', 'weeknd taylor swift dua lipa', 'billboard pop hits', 'global viral top 50', 'r&b soul chill'] },
  { id: 'rock',       label: 'Rock & Alt',  queries: ['indian rock bands', 'rock bollywood', 'amit trivedi rock', 'linkin park imagine dragons', 'alternatively indie rock'] },
  { id: 'south',      label: 'South Vibes', queries: ['anirudh ravichander hits', 'telugu trending hits', 'tamil hits 2025', 'malayalam hits', 'kannada top songs'] },
];

export const CURATED_PLAYLIST_QUERIES = [
  { mood: 'hindi',      query: 'top bollywood',        editorialTitle: 'Syncy Top 50 India' },
  { mood: 'hindi',      query: 'romantic hits',        editorialTitle: 'Late Night Romance' },
  { mood: 'hindi',      query: 'arijit singh best',    editorialTitle: 'Arijit Singh Essentials' },
  { mood: 'hindi',      query: 'bollywood sad songs',  editorialTitle: 'Heartbreak & Rain' },
  { mood: 'punjabi',    query: 'punjabi hits',         editorialTitle: 'Punjab Pulse' },
  { mood: 'punjabi',    query: 'diljit karan aujla',   editorialTitle: 'Proper Punjabi Drip' },
  { mood: 'chill',      query: 'lofi hindi',           editorialTitle: 'Midnight Amber & Lo-Fi' },
  { mood: 'chill',      query: 'sufi hits',            editorialTitle: 'Sufi Sanctuary' },
  { mood: 'chill',      query: 'jagjit singh ghazal',  editorialTitle: 'Velvet Ghazals' },
  { mood: 'party',      query: 'party songs',          editorialTitle: 'Afterhours Club Mix' },
  { mood: 'party',      query: 'dance hits bollywood', editorialTitle: 'Dancefloor Anthems' },
  { mood: 'workout',    query: 'workout mix',          editorialTitle: 'Adrenaline & Bass' },
  { mood: 'workout',    query: 'desi hip hop',         editorialTitle: 'Desi Bars & Beats' },
  { mood: 'indie',      query: 'indian indie',         editorialTitle: 'Velvet Indie Sessions' },
  { mood: 'indie',      query: 'coke studio india',    editorialTitle: 'Acoustic Unplugged India' },
  { mood: 'retro',      query: '90s bollywood',        editorialTitle: 'Golden Era Classics' },
  { mood: 'retro',      query: 'ar rahman hits',       editorialTitle: 'Rahman Timeless' },
  { mood: 'retro',      query: 'kishore kumar rafi',   editorialTitle: '70s & 80s Evergreen Gold' },
  { mood: 'devotional', query: 'bhakti',               editorialTitle: 'Sacred Morning Peace' },
  { mood: 'pop',        query: 'english top hits',     editorialTitle: 'Global Pop Crossover' },
  { mood: 'rock',       query: 'indian rock',          editorialTitle: 'Rock & Stadium Anthems' },
  { mood: 'south',      query: 'anirudh hits',         editorialTitle: 'South Blockbusters' },
];

export const CURATED_ALBUM_QUERIES = [
  'latest bollywood',
  'latest punjabi',
  'aashiqui 2',
  'rockstar',
  'yeh jawaani hai deewani',
  'animal hindi',
  'stree 2',
  'kabir singh',
  'tamasha',
  'dilwale dulhania le jayenge',
  'rock on',
  'barfi',
];

export const CURATED_CHART_QUERIES = [
  'top charts',
  'india top 50',
  'trending today',
  'weekly top songs',
];

export const SPOTLIGHT_ARTIST_QUERIES = [
  'Arijit Singh',
  'A.R. Rahman',
  'Pritam',
  'Shreya Ghoshal',
  'Diljit Dosanjh',
  'Anuv Jain',
  'Atif Aslam',
  'AP Dhillon',
  'Karan Aujla',
  'Sonu Nigam',
  'Kishore Kumar',
  'Sunidhi Chauhan',
  'Badshah',
  'Divine',
  'Prateek Kuhad',
  'Vishal-Shekhar',
  'Amit Trivedi',
  'Jubin Nautiyal',
  'Lata Mangeshkar',
  'Mohammed Rafi',
  'Asha Bhosle',
  'KK',
  'Mohit Chauhan',
  'Sidhu Moose Wala',
  'Armaan Malik',
  'Darshan Raval',
  'Lucky Ali',
  'Jagjit Singh',
  'Udit Narayan',
  'Alka Yagnik',
  'Kumar Sanu',
  'Shankar-Ehsaan-Loy',
  'Neha Kakkar',
  'Yo Yo Honey Singh',
  'Anirudh Ravichander',
  'S.P. Balasubrahmanyam',
];
