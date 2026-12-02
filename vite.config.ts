import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  // Relative base so the built app works from file:// (Electron) and any web path.
  base: './',
  plugins: [vue()],
  server: {
    // Pinned to IPv4 loopback, like the dev backend: `localhost` may resolve to ::1 or 127.0.0.1 depending on the machine.
    host: '127.0.0.1',
    port: Number(process.env.FUTURE_IDE_WEB_PORT ?? 5173),
    strictPort: true,
    // Dev backend (server/dev-server.ts) that runs agents when using a normal browser.
    proxy: { '/api': `http://127.0.0.1:${process.env.FUTURE_IDE_SERVER_PORT ?? 8787}` },
  },
})
