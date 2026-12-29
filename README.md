# Game Hub TV / Phone

One shared screen, private phones, optional computer players. Game Hub TV / Phone is a local-network platform for host-screen games: a PC or TV runs the host view, each player's phone holds their own private view, and the host can add server-side AI bots. Everything runs on your LAN or Tailscale; there are no accounts, databases, paid APIs or build steps, and the rules are enforced on the server.

This repository contains **Cluedo Local** and **Mastermind TV** (in `mastermind/`, port 8797). The ScrabbleTV title runs from a separate service and repo (`a77lic7ion/ScrabbleTV`, port 8796). The Alfred OS game hub at `http://192.168.1.8:8795/` lists all three games and is the place to start.

## Games

| Game | Status | Players | How it works |
| --- | --- | --- | --- |
| **Cluedo Local** | Live | 3-6 | Classic Tudor Mansion deduction. Host the board on `/host/`; phones hold their own private cards and join by QR code or a 4-letter room code. |
| **ScrabbleTV** | Live | 2-4 | A 15x15 word board. Host on the screen, private racks on phones, optional PC bots. Host: `http://192.168.1.8:8796/host`; phones join the room code. |
| **Mastermind TV** | Live | 2 (+ spectators) | Original 1972 code-breaking game: 4 pegs, 6 colours, duplicates allowed, black/white key pegs, traditional scoring, roles swap every game. Host: `http://192.168.1.8:8797/host`; phones join by QR or 4-letter code. |

The live hub is `http://192.168.1.8:8795/` (or `/games/` on the same host). Cluedo and Mastermind TV are served by this repo; ScrabbleTV is served by the separate repo and service above.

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

By default this serves the hub at `http://localhost:3000/` and Cluedo at `/host/`; phones join at `/play?room=XXXX`. Set `PORT` to change the port (the deployed stack uses 8795 for the hub/Cluedo and 8796 for ScrabbleTV). The QR code and join URL use the selected LAN IP and the port.

No build step. Rooms, sessions and games are in memory; restarting clears them.

## Cluedo Local

Cluedo Local is a classic deduction game for 3-6 players on a hand-transcribed 24x25 Tudor Mansion board with 17 doorways and 2 secret passages. See the [Cluedo PRD](PRD.md) for the design specification.

- **Host display** - shared board, turn order, 2d6 movement, legal-move highlights, suggestion/disprove status, rules overlay, game-over reveal, lobby bots, and End Game/New Game controls. The host session resumes after a reload.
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
public/
  host/         Shared TV board UI
  play/         Phone controller UI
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