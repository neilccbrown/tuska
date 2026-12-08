import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  // Relative base so the built app works from file:// (Electron) and any web path.
  base: './',
  plugins: [
    vue(),
    {
      // Hot reload talks over a websocket to the dev server; the production page may not.
      // When that socket drops (a dogfood restart), Vite waits for the server in a blob: SharedWorker before reloading
      // the page. If the worker is blocked the wait never ends, so the page is never reloaded.
      name: 'tuska-dev-csp',
      apply: 'serve',
      transformIndexHtml: (html) => html.replace("connect-src 'self'", "worker-src 'self' blob:; connect-src 'self' ws://127.0.0.1:* ws://localhost:*"),
    },
  ],
  server: {
    // Pinned to IPv4 loopback, like the dev backend: `localhost` may resolve to ::1 or 127.0.0.1 depending on the machine.
    host: '127.0.0.1',
    port: Number(process.env.TUSKA_WEB_PORT ?? process.env.TUSKA_PORT ?? 5173),
    strictPort: true,
    // Dev backend (server/dev-server.ts) that runs agents when using a normal browser.
    proxy: { '/api': `http://127.0.0.1:${process.env.TUSKA_SERVER_PORT ?? 8787}` },
  },
})
