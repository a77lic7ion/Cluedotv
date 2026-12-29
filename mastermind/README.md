# Mastermind TV

Digital version of the original 1972 Invicta Mastermind for the Alfred OS local-network game platform: one shared TV/host screen, private phone controllers, a local Node server, no accounts, no build step. Styled after the 1972 wooden board, with the lifting shield, ten rows bottom-to-top, peg tray and black/white key pins.

## Rules (1972, locked)

- 4 code pegs, 6 original Invicta colours (R/B/G/Y/K/W — red, blue, green, yellow, black, white), duplicates allowed, no blanks: 1,296 possible codes.
- 8, 10 or 12 guesses per game (default 10); 2, 4 or 6 games per match (default 4, even only); roles swap every game.
- Black key pin = right colour and place; white key pin = right colour, wrong place. The server computes feedback automatically.
- Traditional scoring: the codemaker scores 1 point per guess made, plus 1 extra if the code is not broken. Most points after all games wins; equal scores is a draw.
- Exactly 2 player seats (human or fair bot); extra phones join as spectators.
- Bot codemaker picks uniformly from all 1,296 codes; bot codebreaker opens with `1122` and then picks uniformly from codes consistent with public feedback only.

See the full PRD for requirements, architecture and test vectors.

## Run

```bash
npm install
npm start
```

Listens on `0.0.0.0`, port from `PORT` or **8797**. Host at `/host`, phones at `/play`, QR join URL built from the best local IPv4 and the listening port. Rooms live in memory only; a server restart clears them.

```bash
npm test
```

Four suites: `score.test.js` (§6.1 vectors and §6.2 scoring), `game.test.js` (state machine), `bot.test.js` (fairness), `server.test.js` (Socket.IO integration and secret privacy scans).

## Trademark

"Mastermind" is a trademark of its owner. Mastermind TV is an independent local implementation of the game's mechanics for home LAN use and makes no claim to the mark.
