import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// The app is served from https://<user>.github.io/farm-ledger/ once published,
// and from http://localhost:5173/ while testing on this PC.
export default defineConfig(({ command, isPreview }) => ({
  base: command === 'build' || isPreview ? '/farm-ledger/' : '/',
  plugins: [
    react(),
    // Makes the app installable and lets it open with no internet: the app's own
    // files are stored on the device by a service worker.
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'favicon.ico', 'apple-touch-icon-180x180.png'],
      manifest: {
        name: 'RUVO · Every rupee has a record',
        short_name: 'RUVO',
        description: 'Every rupee has a record. Farm expenses, income and bills, straight into your Google Sheet.',
        lang: 'en-IN',
        start_url: './',
        scope: './',
        display: 'standalone',
        orientation: 'portrait',
        theme_color: '#032b2f',
        background_color: '#032b2f',
        icons: [
          { src: 'pwa-64x64.png', sizes: '64x64', type: 'image/png' },
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          { src: 'maskable-icon-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico}'],
        navigateFallback: 'index.html',
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  server: {
    port: 5173,
    strictPort: true, // Google sign-in only allows the exact address http://localhost:5173
  },
  preview: {
    port: 5173,
    strictPort: true,
  },
}));
