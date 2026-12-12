import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// Remote mode (docs/LAN_RUNNING.md): reachable under other names than localhost. The backend (server/dev-server.ts, started with
// this) insists on a password and exits without one, which stops the whole stack. Kept to plain code here so this file imports nothing
// from electron/ (see electron/remoteAuth.ts for the full rules; `all` there means every interface).
const remote = process.env.TUSKA_REMOTE === '1' || process.env.TUSKA_HOST
  ? { host: process.env.TUSKA_HOST === 'all' || process.env.TUSKA_HOST === '*' ? '0.0.0.0' : process.env.TUSKA_HOST || '127.0.0.1' }
  : null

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
      transformIndexHtml: (html) => html.replace("connect-src 'self'", "worker-src 'self' blob:; connect-src 'self' ws://127.0.0.1:* ws://localhost:*" + (remote ? ' ws: wss:' : '')),
    },
  ],
  server: {
    // Pinned to IPv4 loopback, like the dev backend: `localhost` may resolve to ::1 or 127.0.0.1 depending on the machine.
    host: remote?.host ?? '127.0.0.1',
    // Vite only answers the names it knows by default. In remote mode any name may reach it, and the backend's password guards the API.
    ...(remote ? { allowedHosts: true } : {}),
    port: Number(process.env.TUSKA_WEB_PORT ?? process.env.TUSKA_PORT ?? 5173),
    strictPort: true,
    // Dev backend (server/dev-server.ts) that runs agents when using a normal browser.
    // The Host header goes through unchanged (Vite's shorthand form would replace it with the backend's own address): in remote
    // mode the backend checks that a request's Origin is the page's own, which is the name the browser used.
    proxy: { '/api': { target: `http://127.0.0.1:${process.env.TUSKA_SERVER_PORT ?? 8787}`, changeOrigin: false } },
  },
})
