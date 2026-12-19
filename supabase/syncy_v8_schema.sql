-- ═══════════════════════════════════════════════════════════════════════════════
-- Syncy v8 — Production Schema (Catalog Mirror, Face Auth, Cloud Library, Rooms)
-- Run in Supabase Dashboard → SQL Editor
-- ═══════════════════════════════════════════════════════════════════════════════

create extension if not exists "pgcrypto";

-- ── 1. Persistent Music Catalog Mirror (immune to JioSaavn upstream outages) ───
create table if not exists public.catalog_songs (
  id             text primary key,
  title          text not null,
  artist         text not null default '',
  album          text not null default '',
  cover_url      text not null default '',
  duration       int not null default 0,
  stream_url     text not null default '',
  r2_audio_url   text not null default '',
  source         text not null default 'jiosaavn',
  lyrics         text default null,
  lyrics_synced  boolean not null default false,
  play_count     bigint not null default 0,
  last_played_at timestamptz default null,
  last_synced_at timestamptz not null default now()
);

create index if not exists idx_catalog_songs_synced on public.catalog_songs(last_synced_at desc);

create table if not exists public.catalog_collections (
  id             text primary key,
  type           text not null, -- 'playlists' | 'albums' | 'charts'
  title          text not null,
  subtitle       text not null default '',
  artist         text not null default '',
  cover_url      text not null default '',
  year           text not null default '',
  song_count     int not null default 0,
  mood_tag       text not null default 'all',
  featured       boolean not null default false,
  songs_json     jsonb not null default '[]'::jsonb,
  last_synced_at timestamptz not null default now()
);

create index if not exists idx_catalog_colls_type_mood on public.catalog_collections(type, mood_tag);

create table if not exists public.catalog_artists (
  id             text primary key,
  name           text not null,
  cover_url      text not null default '',
  follower_count text not null default '0',
  is_verified    boolean not null default false,
  dominant_type  text not null default '',
  bio_json       jsonb not null default '[]'::jsonb,
  songs_json     jsonb not null default '[]'::jsonb,
  albums_json    jsonb not null default '[]'::jsonb,
  last_synced_at timestamptz not null default now()
);

create table if not exists public.sync_runs (
  id                 bigint generated always as identity primary key,
  status             text not null,
  synced_songs       int not null default 0,
  synced_collections int not null default 0,
  synced_artists     int not null default 0,
  upstream_used      text not null default '',
  error              text default null,
  created_at         timestamptz not null default now()
);

alter table public.catalog_songs enable row level security;
alter table public.catalog_collections enable row level security;
alter table public.catalog_artists enable row level security;
alter table public.sync_runs enable row level security;

drop policy if exists "catalog_songs_read" on public.catalog_songs;
create policy "catalog_songs_read" on public.catalog_songs for select using (true);
drop policy if exists "catalog_colls_read" on public.catalog_collections;
create policy "catalog_colls_read" on public.catalog_collections for select using (true);
drop policy if exists "catalog_artists_read" on public.catalog_artists;
create policy "catalog_artists_read" on public.catalog_artists for select using (true);
drop policy if exists "sync_runs_read" on public.sync_runs;
create policy "sync_runs_read" on public.sync_runs for select using (true);

-- ── 2. Cross-Device Face Auth & Profiles ───────────────────────────────────────
create table if not exists public.user_profiles (
  user_id          uuid primary key references auth.users(id) on delete cascade,
  username         text not null,
  recovery_pin_hash text default null,
  created_at       timestamptz not null default now()
);

create table if not exists public.face_profiles (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users(id) on delete cascade,
  username   text not null,
  descriptor double precision[] not null, -- 128-d face-api descriptor
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_face_profiles_user on public.face_profiles(user_id);

alter table public.user_profiles enable row level security;
alter table public.face_profiles enable row level security;

drop policy if exists "profiles_own_read" on public.user_profiles;
create policy "profiles_own_read" on public.user_profiles for select using (auth.uid() = user_id);
drop policy if exists "profiles_own_upsert" on public.user_profiles;
create policy "profiles_own_upsert" on public.user_profiles for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- face_profiles stays locked down to service_role (Edge / Syncy API); owners can view metadata
drop policy if exists "face_own_read" on public.face_profiles;
create policy "face_own_read" on public.face_profiles for select using (auth.uid() = user_id);

-- ── 3. Cloud Library (Liked Songs + Playlists synced across any device) ────────
create table if not exists public.liked_songs (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  song_id    text not null,
  song_data  jsonb not null,
  created_at timestamptz not null default now(),
  unique(user_id, song_id)
);

create table if not exists public.playlists (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users(id) on delete cascade,
  name       text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.playlist_tracks (
  id          bigint generated always as identity primary key,
  playlist_id uuid not null references public.playlists(id) on delete cascade,
  song_id     text not null,
  song_data   jsonb not null,
  position    int not null default 0,
  created_at  timestamptz not null default now(),
  unique(playlist_id, song_id)
);

alter table public.liked_songs enable row level security;
alter table public.playlists enable row level security;
alter table public.playlist_tracks enable row level security;

drop policy if exists "liked_own" on public.liked_songs;
create policy "liked_own" on public.liked_songs for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "playlists_own" on public.playlists;
create policy "playlists_own" on public.playlists for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "playlist_tracks_own" on public.playlist_tracks;
create policy "playlist_tracks_own" on public.playlist_tracks for all
  using (auth.uid() = (select user_id from public.playlists where id = playlist_id))
  with check (auth.uid() = (select user_id from public.playlists where id = playlist_id));

-- ── 4. User Activity (cleaned — zero password hints stored) ────────────────────
create table if not exists public.user_activity (
  id         bigint generated always as identity primary key,
  user_id    uuid references auth.users(id) on delete set null,
  email      text,
  username   text,
  action     text,
  created_at timestamptz not null default now()
);

alter table public.user_activity enable row level security;
drop policy if exists "activity_insert" on public.user_activity;
create policy "activity_insert" on public.user_activity for insert with check (auth.uid() = user_id or user_id is null);
drop policy if exists "activity_select" on public.user_activity;
create policy "activity_select" on public.user_activity for select using (auth.uid() = user_id);

-- ── 5. Listening Telemetry (Syncy Wrapped & Replay Analytics) ─────────────────
create table if not exists public.play_events (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  song_id    text not null,
  song_title text not null default '',
  artist     text not null default '',
  cover_url  text not null default '',
  ms_played  integer not null default 0,
  completed  boolean not null default false,
  source     text not null default 'jiosaavn',
  played_at  timestamptz not null default now()
);

create index if not exists idx_play_events_user on public.play_events(user_id, played_at desc);
alter table public.play_events enable row level security;
drop policy if exists "play_events_own" on public.play_events;
create policy "play_events_own" on public.play_events for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- ── 6. Rooms + Server-Side Passcode Verification RPC ───────────────────────────
create or replace function public.verify_room_passcode(p_room_id uuid, p_passcode text)
returns boolean
language sql
security definer
as $$
  select coalesce(
    (select passcode is null or passcode = '' or passcode = p_passcode
     from public.rooms where id = p_room_id),
    false
  );
$$;

