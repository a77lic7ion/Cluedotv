# Cluedotv

A Jackbox-style local-network **Cluedo** game for 3–6 players. One PC or TV displays the shared board at `/host`; everyone else joins from their phone at `/play` by scanning the QR code or entering the 4-letter room code.

## Features

- **Host display (`/host`)**
  - Hand-transcribed 24 × 25 Tudor Mansion board with verified room layouts, 17 doorways and 2 secret passages.
  - Real pawn and weapon tokens on the board, with text-only weapon markers and no room images or emoji.
  - Turn order, 2d6 dice, legal-move highlights, suggestion/disprove status, rules overlay and game-over envelope reveal.
  - Host lobby controls to add or remove fair server-side AI bot players before starting.
  - Host session resumes automatically after a reload; the previous host connection is signed out.
  - **End Game** control (with confirmation) and **New Game** reset back to the lobby.
- **Phone controller (`/play`)**
  - Taken suspects are locked on the Join screen, refreshed from the server.
  - Private hand, tap-to-reveal cards, turn controls, destination list with a mini-map, and manual paper-style Clue Sheet.
  - Private modals for choosing a disproving card, viewing a revealed card, and seeing the envelope after a wrong accusation.
  - Automatic reconnect by session token after a reload — including pending disprove/reveal prompts, elimination results and game over. The old socket is invalidated.
- **Game rules**
  - 3–6 players; Miss Scarlett starts when present, otherwise the first suspect clockwise from her.
  - 21 cards: 6 suspects, 6 weapons, 9 rooms. The 3 envelope cards are hidden; the remaining deal is 6 each (3 players), 5-5-4-4 (4), 4-4-4-3-3 (5) or 3 each (6).
  - Exact-roll DFS pathfinding with no revisiting squares, no re-entering the room left that turn, occupied corridor-blocking rules, door entry ending movement, secret passages, and a longest-legal-distance fallback when no exact/room move exists.
  - No camping in the same room for consecutive suggestions; the moved-by-suggestion flag blocks that suspect from being suggested again.
  - Suggestions are disproved in clockwise order — **including eliminated players** — and only the first matching player shows one card privately to the suggester.
  - A wrong accusation eliminates the player, privately shows them the three envelope cards, and removes their future turns; they still disprove suggestions. If the last remaining player accuses wrongly, the game ends with no winner.
- **Fairness and privacy**
  - All rules are enforced on the server; clients never decide legal moves, deals or outcomes.
  - Public state contains only what every player may know. Hands exist only in each player's private state, never in public state or on the host screen.
  - The envelope (`solution`) is never in public or private snapshots. It is delivered only in `game:over` and, for a wrong accusation, in `accusation:result` to that accuser alone (including again on reconnect).
  - AI bots see only their own hand and public revealed cards — they do not inspect the envelope or other hands. A rules-only safety fallback prevents a bot from stalling the table.

## Quick Start

Requires **Node.js 20 or newer**.

```bash
npm install
npm start
```

1. Open `http://localhost:3000/host` on the PC/TV (or use the LAN URL printed in the terminal).
2. Players on the same Wi-Fi scan the QR code, or open `http://<your-PC-IP>:3000/play` and enter the room code.
3. Have 3–6 players join (the host can add bots in the lobby), then press **Start Game**.

Set `PORT` to change the port, for example `PORT=8080 npm start` (the QR code and join URL use that port and the selected LAN IP).

No build step is required. Rooms, sessions and games are kept in memory; restarting the server clears all rooms.

## Tests

```bash
npm test
```

The suite covers:

- Board transcription, doorways, pathfinding and exact-roll/fallback movement (`tests/board.test.js`).
- Deals, suggestion/disprove order (including eliminated players), movement and accusation outcomes (`tests/game.test.js`).
- Bot decisions and safety rules (`tests/bot.test.js`).
- Elimination, disprove order and no-winner endings (`tests/elimination.test.js`).
- Real Socket.IO integration: privacy scans for every emitted event, unauthorized action rejection, lobby suspect locking, 3–6 player games, reconnects in pending phases, old-socket invalidation, game over and bot turns/disproves (`tests/server.test.js`).

## Project Layout

```text
server/
  index.js      Express + Socket.IO server, room/session management, event routing
  game.js       Authoritative game state machine and rule enforcement
  board.js      24 × 25 board, doorways, secret passages, DFS pathfinding
  constants.js  Suspects, weapons, rooms and phases
  bot.js        Non-cheating bot brain
public/
  host/         Shared TV board UI
  play/         Phone controller UI
tests/          Node test scripts (run with `npm test`)
```
