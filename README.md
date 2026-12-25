# Cluedotv

A Jackbox-style local-network **Cluedo** clone (classic Waddingtons UK rules, 2d6). Run it on one PC/TV as the shared board while players join on their phones over Wi-Fi using a QR code or 4-letter room code.

## Features
- **Host Display (`/host`):** Full 24 × 25 Tudor Mansion SVG board, 17 verified doorways, secret passages, pawn/weapon tokens, 2d6 dice, legal-move highlights, turn order, and a single current-action banner (no history feed).
- **Phone Controller (`/play`):** Private hand (tap-to-peek), turn controls with destination list + zoomable mini-grid, strictly manual paper-style 21 × N Clue Sheet, and private modals for disproving, revealed cards, and wrong accusations.
- **Classic UK Cluedo Rules:**
  - 3–6 players, Miss Scarlett first (or next played suspect clockwise).
  - 21 cards: Miss Scarlett, Colonel Mustard, Mrs. White, Reverend Green, Mrs. Peacock, Professor Plum; Candlestick, Dagger, Lead Piping, Revolver, Rope, Spanner; 9 rooms.
  - Exact-roll DFS pathfinding with no revisits, no same-room re-entry, blocked-door rules, and longest-distance fallback.
  - Strict server-side privacy (solution and other players' hands never leave the server).

## Quick Start
```bash
npm install
npm start
```
1. Open `http://localhost:3000/host` on your PC or TV.
2. Have players on the same Wi-Fi scan the QR code (or visit `http://<your-PC-IP>:3000/play` and enter the 4-letter room code).
3. Press **Start Game** with 3–6 players.

## Tests
```bash
npm test
```
