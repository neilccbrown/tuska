# Running Tuska for other machines (LAN mode)

Tuska can run on one machine (say a Raspberry Pi) and be used from a browser on another computer on the same network.
It works with all three ways of starting it:

| How it is started | What serves the page | Notes |
| --- | --- | --- |
| `npm run dev` | Vite, plus the backend behind it | For developing Tuska. |
| `npm run dogfood` | The same, and the app can update and restart itself | Sessions survive its restarts. |
| The Electron app (installed or `npm start`) | The app itself, on one port | It still opens its own window, which needs no password. |

Whoever signs in can run agents and commands, and read and change files, as the user who started Tuska. So LAN mode is **off
unless asked for**, it **will not start without a password**, and the traffic should be encrypted (see "TLS" below).

## Environment variables

| Variable | Needed? | Meaning |
| --- | --- | --- |
| `TUSKA_PASSWORD` or `TUSKA_PASSWORD_FILE` | **Yes** | The password. At least 12 characters. The file's contents are used, without the final newline; prefer the file, since an environment variable shows up in process listings. Tuska exits with an error if neither is set. |
| `TUSKA_HOST` | One of these two | Where to listen. `all` (or `*`, or `0.0.0.0`) means every network interface; or give one address, such as `192.168.1.20`. Setting it turns LAN mode on. |
| `TUSKA_REMOTE=1` | One of these two | Turns LAN mode on but keeps listening on `127.0.0.1` only, which is what you want behind a reverse proxy on the same machine. |
| `TUSKA_WEB_PORT` | No | The port browsers use. Default `5173`. |
| `TUSKA_SERVER_PORT` | No | `npm run dev` and `npm run dogfood` only: the backend's own port (default `8787`). It stays on `127.0.0.1`, whatever `TUSKA_HOST` says. |
| `TUSKA_DATA` | No | `npm run dev` and `npm run dogfood` only: where the data is kept. The Electron app uses its usual user-data folder. |

Examples:

```sh
# Development server, reachable from the LAN at http://<pi-address>:5173
echo 'a long passphrase that you keep private' > ~/.tuska-password && chmod 600 ~/.tuska-password
TUSKA_HOST=all TUSKA_PASSWORD_FILE=~/.tuska-password npm run dogfood

# The same, with a reverse proxy in front (recommended): only the proxy listens on the network
TUSKA_REMOTE=1 TUSKA_PASSWORD_FILE=~/.tuska-password npm run dogfood

# The Electron app (from a checkout)
npm run build && npm run build:electron
TUSKA_HOST=all TUSKA_PASSWORD_FILE=~/.tuska-password npx electron .
```

Then browse to `http://<the machine's address>:5173` (or whatever `TUSKA_WEB_PORT` is). The page asks for the password.
The agents (Claude Code and the others) must be installed and signed in on the machine that runs Tuska, not on the one with the browser.

## What protects it

- **A password is required to start**, and the page shows a sign-in form before anything else.
- **Signing in** swaps the password for a random session token in an `HttpOnly`, `SameSite=Strict` cookie (also `Secure` when the
  request came through an HTTPS proxy that sends `X-Forwarded-Proto: https`). Every `/api` call, including the event stream, needs it;
  anything without it gets `401`, even for routes that do not exist.
- **Only a hash of each token is stored** (`remote-auth.json` in the data folder, readable by you only), so sessions survive restarts, including
  dogfood's. They last 14 days. Signing out ends that session on the server. Changing the password signs everybody out.
- **Guessing is throttled.** After 10 wrong passwords in a row, signing in is refused (`429`) for up to 15 minutes. There is one counter for
  everyone, because behind a proxy all requests come from one address; people already signed in are not affected. A correct sign-in resets it.
- **Other sites cannot use your session.** A request's `Origin` must be the page's own address, and the custom `x-tuska` header is required.
- With `npm run dev` / `dogfood` the backend stays on `127.0.0.1`; only Vite listens on the network, and it forwards `/api` to the backend.

## TLS

Tuska speaks plain HTTP. On a network where anyone could listen in, the password and the session cookie would be visible. Put a reverse
proxy that supplies HTTPS in front, on the same machine, and use `TUSKA_REMOTE=1` so that only the proxy is reachable. With Caddy:

```
tuska.lan {
    tls internal            # or a certificate from your own CA, mkcert, or Tailscale
    reverse_proxy 127.0.0.1:5173
}
```

The proxy must pass the `Host` header on unchanged (Caddy does; in nginx use `proxy_set_header Host $host`) and support websockets
(Vite's hot reload; Caddy does by default). Then browse to `https://tuska.lan`.

## Several browsers at once

Any number of browsers (and, with the Electron app, its own window) can be signed in at the same time. What one does, the others show
without reloading: new projects and tasks, prompts, the agent's progress and replies, its questions (any of them can answer), and queued
prompts. A client that joins while agents are working just picks up where things are.

- One client, the **leader**, does the app's background work (reading what agents report, finishing tasks, sending queued prompts).
  It is the Electron window if it is open, else whichever browser connected first. When it leaves, another takes over. Nothing needs setting up.
- Each client keeps its **own selected task**, and its own settings (theme, language, default prompts, model), which are stored in that
  browser. A queued prompt is sent with the leader's settings.
- **Two people typing into the same task** will overwrite each other's draft: the last change wins. So will two edits to any one field.
- Work that a client started itself, such as cloning a new task's copy, is carried through by that client. Closing it in the middle leaves
  that task stuck; make a new one.
- A reply that arrives in the second or two while the lead is changing hands can be lost from the transcript. The work is still in the checkout.

## Things to know

- `npm run dev` and `dogfood` serve Vite's development server, which hands out the page's source files without a password. They are not
  secrets (this is open source), but it is one more reason to put the proxy in front. The Electron app serves only the built page.
- Over plain HTTP, browsers switch off some features for pages that are not on `localhost`, such as copying to the clipboard
  ("Copy path"). HTTPS through a proxy brings them back.
- Browsers open links, terminals and folders on **the machine running Tuska**, not on yours. "Open terminal" opens one on the Pi.
- Run Tuska as an ordinary user, not root, and use a long passphrase: it is what stands between the network and a shell as that user.

## Tests

`npm run test:lan` starts `npm run dev` and `npm run dogfood` in remote mode in turn and checks the sign-in gate (no session, wrong passwords
of every kind, forged and replayed cookies, foreign origins, throttling), a successful session in a real browser (adding a project and
getting an agent's answer), several browsers sharing one server at once, the listening address, and that a dogfood restart keeps the session. For the Electron app, build it
(`npm run build && npm run build:electron`) and run `npx playwright test -c playwright.electron.config.ts tests/electron/lan.spec.ts`.
