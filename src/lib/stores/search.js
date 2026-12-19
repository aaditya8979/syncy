import { writable } from 'svelte/store';

export const searchState = writable({
  q: '',
  lastFetchedQuery: '',
  results: [],
  omniArtists: [],
  omniAlbums: [],
  omniPlaylists: [],
  trending: [],
  trendingLoaded: false,
  catImages: {},
  activeTab: 'all', // 'all' | 'songs' | 'artists' | 'albums' | 'playlists'
  scrollTop: 0,
});

export function resetSearchQuery() {
  searchState.update(s => ({
    ...s,
    q: '',
    lastFetchedQuery: '',
    results: [],
    omniArtists: [],
    omniAlbums: [],
    omniPlaylists: [],
    activeTab: 'all',
    scrollTop: 0,
  }));
}

