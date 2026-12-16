// The web app. In development Vite serves it and passes /api and /ws to the server
// (start that with `npm run dev:server`); `vite build` makes the files the server serves.
import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

const server = process.env.BACKFIRE_SERVER ?? 'http://localhost:30000';

export default defineConfig({
  plugins: [svelte()],
  server: {
    host: '127.0.0.1',
    proxy: {
      '/api': server,
      '/ws': { target: server.replace(/^http/, 'ws'), ws: true },
    },
  },
  build: { outDir: 'dist', emptyOutDir: true },
});
