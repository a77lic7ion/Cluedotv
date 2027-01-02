# Launcher mode

`npm run launcher` starts the Alfred OS game launcher on `:8799`, with the active game on `:8800`. It is the same UI and supervisor behaviour as the hosted launcher at `http://192.168.1.8:8799/`: four tiles, one game at a time, start/switch/stop, and an open-host-screen link.

`npm start` still runs the Cluedo server directly on its default port. Use `npm run launcher` when you want the one-game-at-a-time hub.

## What it runs

- **Cluedo Local** — this repository's `server/index.js`.
- **Mastermind TV** — `mastermind/server/index.js` in this repository.
- **Broadside Battleships** — external service at `/home/shaun/broadside-app` by default.
- **ScrabbleTV** — external service at `/home/shaun/Hermes Projects/ScrabbleTV/app` by default.

Broadside and Scrabble are separate services/repos; the launcher starts and stops them as child processes. Set `BROADSIDE_CWD` or `SCRABBLE_CWD` to point at different checkouts.

## Ports

The launcher and game ports are fixed:

```text
launcher :8799
game     :8800
```

For a local preview without disturbing the hosted launcher, use:

```bash
LAUNCHER_PORT=8801 GAME_PORT=8802 npm run launcher
```

Then open `http://127.0.0.1:8801/`.

## Files

- `server.js` — zero-dependency HTTP server and process supervisor.
- `public/` — launcher UI, styles and tile artwork.
- `launcher.log` — runtime log (git-ignored).

The launcher does not contain game rules. It only starts one child on `:8800`, waits for that child's `/host` route, and stops the previous child before starting the next.