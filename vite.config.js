import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The app is served from https://<user>.github.io/farm-ledger/ once published,
// and from http://localhost:5173/ while testing on this PC.
export default defineConfig(({ command }) => ({
  base: command === 'build' ? '/farm-ledger/' : '/',
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true, // Google sign-in only allows the exact address http://localhost:5173
  },
}));
