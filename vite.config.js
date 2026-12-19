import { svelte } from '@sveltejs/vite-plugin-svelte';
import { VitePWA } from 'vite-plugin-pwa';
import { defineConfig } from 'vite';
import path from 'path';

export default defineConfig({
  plugins: [
    svelte(),
    VitePWA({
      registerType: 'autoUpdate',
      manifest: false, // use public/manifest.json
      workbox: {
        maximumFileSizeToCacheInBytes: 10 * 1024 * 1024, // allow offline caching of 6.4MB face model
        globPatterns: ['**/*.{js,css,html,svg,png,json,bin}'],
        navigateFallback: '/index.html',
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/fonts\.(googleapis|gstatic)\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'syncy-fonts',
              expiration: { maxEntries: 20, maxAgeSeconds: 60 * 60 * 24 * 365 },
            },
          },
          {
            urlPattern: /^https:\/\/c\.saavncdn\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'syncy-artwork',
              expiration: { maxEntries: 200, maxAgeSeconds: 60 * 60 * 24 * 30 },
            },
          },
          {
            urlPattern: /\/api\/(home|collections|artists|lyrics)/i,
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'syncy-api-cache',
              expiration: { maxEntries: 80, maxAgeSeconds: 60 * 60 * 24 * 7 },
            },
          },
        ],
      },
    }),
  ],
  resolve: { alias: { $lib: path.resolve('./src/lib') } },
  build: {
    outDir: 'dist',
    target: 'esnext',
    chunkSizeWarningLimit: 1400,
    rollupOptions: {
      output: {
        manualChunks: {
          supabase: ['@supabase/supabase-js'],
          faceapi: ['@vladmandic/face-api'],
        },
      },
    },
  },
  server: {
    port: 5173,
    hmr: { port: 5174 },
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
    },
  },
});
