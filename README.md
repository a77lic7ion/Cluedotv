# Game Hub TV / Phone

One shared screen, private phones, optional computer players. Game Hub TV / Phone is a local-network platform for host-screen games: a PC or TV runs the host view, each player's phone holds their own private view, and the host can add server-side AI bots. Everything runs on your LAN or Tailscale; there are no accounts, databases, paid APIs or build steps, and the rules are enforced on the server.

This repository contains **Cluedo Local** and **Mastermind TV** (in `mastermind/`, port 8797). Broadside Battleships and ScrabbleTV run from separate services/repos (`a77lic7ion/ScrabbleTV`, port 8796). The Alfred OS launcher at `http://192.168.1.8:8799/` hosts all four games one at a time on port 8800, starting and stopping each server. The old 8795 hub and direct 8795–8798 services are retired.

## Games

| Game | Status | Players | How it works |
| --- | --- | --- | --- |
| **Cluedo Local** | Live | 3-6 | Classic Tudor Mansion deduction. Host through the launcher at `http://192.168.1.8:8800/host`; phones hold their own private cards and join by QR code or a 4-letter room code. |
| **ScrabbleTV** | Live | 2-4 | A 15x15 word board. Host on the screen, private racks on phones, optional PC bots. Host through the launcher at `http://192.168.1.8:8800/host`; phones join the room code. |
| **Mastermind TV** | Live | 2 (+ spectators) | Original 1972 code-breaking game: 4 pegs, 6 colours, duplicates allowed, black/white key pegs, traditional scoring, roles swap every game. Host through the launcher at `http://192.168.1.8:8800/host`; phones join by QR or 4-letter code. |
| **Broadside Battleships** | Live | 2 captains (+ audience) | Jackbox-style 10×10 naval duels with audience flares, optional Blitz / hit-again / power-ups. Host through the launcher at `http://192.168.1.8:8800/host`; Broadside itself is a separate service, and phones join by code. |

In the Alfred OS launcher all four games are served on port 8800; the legacy/standalone ports are retained only for running those services directly.

The live launcher is `http://192.168.1.8:8799/`; the active game’s host screen is `http://192.168.1.8:8800/host`. Cluedo and Mastermind TV are served by this repo; Broadside and ScrabbleTV by their separate services. The old 8795 hub is retired.

## How the platform works

- **Host/TV screen** - the shared board, score, controls and room QR/join code. The host starts, adds bots, changes pace, and ends or resets the game.
- **Phone controllers** - private hands/cards, tap controls, and local-only ledgers. Phones send intents; the server validates and applies them.
- **Optional bots** - fair server-side AI players for testing or for fewer human players.
- **Privacy** - public state contains only what every player may know; private hands never leave the server. No accounts or persistent profiles.
- **Local-first** - rooms and games are in memory; a restart clears them. Intended for a trusted LAN/Tailscale network, not the public internet.

## Run the platform

Requires Node.js 20 or newer.

```bash
npm install
npm start
```

By default this serves the hub at `http://localhost:3000/` and Cluedo at `/host/`; phones join at `/play?room=XXXX`. In the Alfred OS deployment the launcher uses 8799 for itself and 8800 for the active game; the old 8795 hub is retired. Set `PORT` to change the standalone port. The QR code and join URL use the selected LAN IP and the port.

No build step. Rooms, sessions and games are in memory; restarting clears them.

### Launcher mode

`npm run launcher` starts the one-game-at-a-time hub on `:8799`, with the active game on `:8800`. It runs Cluedo and Mastermind from this repository and starts Broadside/Scrabble from their separate services. `npm start` still runs the Cluedo server directly. See [launcher/README.md](launcher/README.md) for ports and overrides.

## Cluedo Local

Cluedo Local is a classic deduction game for 3-6 players on a hand-transcribed 24x25 Tudor Mansion board with 17 doorways and 2 secret passages. See the [Cluedo PRD](PRD.md) for the design specification.

- **Host display** - shared board, turn order, 2d6 movement, legal-move highlights, suggestion/disprove status, rules overlay, game-over reveal, lobby bots, and End Game/New Game controls. The host session resumes after a reload.
- **Interactive tutorial** - 🎓 Tutorial on the host lobby or during a game opens a scripted, turn-by-turn walkthrough on the real board: the envelope, private hand/clue sheet, rolling/moving, suggestions and accusations. The live game keeps running in the background while the tutorial is shown; the rules modal also links to it.
- **Phone controller** - private hand, tap-to-reveal cards, turn controls, destination list with a mini-map, paper-style Clue Sheet, and private modals for disproving cards, revealed cards and envelopes. Reconnect by session token, including pending prompts and game over.
- **Rules** - 21 cards (6 suspects, 6 weapons, 9 rooms) with a hidden envelope; deals by player count; exact-roll DFS pathfinding with no revisits, corridor blocking, door movement, secret passages, and a longest-distance fallback; no consecutive camping; suggestions disproved clockwise including eliminated players; wrong accusations eliminate and show the envelope privately; if the last player accuses wrongly, the game ends with no winner.
- **Fairness and privacy** - all rules run on the server; public state contains only shared knowledge; hands, the envelope and other players' cards are never in public state or on the host. Bots see only their own hand and public cards, with a safety fallback.

## Project layout

```text
server/
  index.js      Express + Socket.IO server, room/session management, event routing
  game.js       Authoritative game state machine and rule enforcement
  board.js      24x25 board, doorways, secret passages, DFS pathfinding
  constants.js  Suspects, weapons, rooms and phases
  bot.js        Non-cheating bot brain
launcher/
  server.js     One-game-at-a-time supervisor and launcher API
  public/       Launcher UI, styles and tile artwork
public/
  host/         Shared TV board UI (host.js plus tutorial-board.js and tutorial-dock.css)
  play/         Phone controller UI
  shared/       Shared assets, including tutorial.css and cluedo-data.json
  games/        Game hub page
tests/          Node test scripts (run with `npm test`)
```

## Tests

```bash
npm test
```

The suite covers board/pathfinding, deals/suggestions/movement/accusations, bots, elimination/no-winner endings, pacing, and real Socket.IO integration (privacy scans, unauthorized actions, reconnects, game over, bot turns).

## Trademarks and word list

"Scrabble" is a registered trademark. ScrabbleTV is listed here as a game entry and implements mechanics only; it makes no claim to the mark. ScrabbleTV is currently a private repo; before making it public or using it commercially, rename the product (for example WordBoard TV) and use a word list with a clear licence. Review the ScrabbleTV repo's `data/words.txt` licence before public release. Cluedo is a trademark of its owner; this is an independent local implementation. "Mastermind" is a trademark of its owner; Mastermind TV is an independent local implementation of the 1972 game's mechanics for home LAN use and makes no claim to the mark.