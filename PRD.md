---
status: active
project: cluedotv
type: plan
version: 1.0
updated: 2026-12-28
---

# Cluedotv PRD: Local-Network Cluedo Clone

## Document control

- **Status:** Implemented and committed with the current push; active. This commit is on top of `4e6be88` and includes the working tree and this PRD.
- **Project:** Cluedotv, a Jackbox-style local-network Cluedo clone.
- **Repository:** `/home/shaun/Hermes Projects/Cluedotv`; public mirror `https://github.com/a77lic7ion/Cluedotv`.
- **Base commit:** `4e6be88` "Add fair PC AI bot players and host lobby controls".
- **Working tree at time of writing:** 15 modified files and 3 untracked files (`tests/pacing.test.js`, `tests/server.test.js`, `PRD.md`); the tracked diff is about 2,483 insertions and 264 deletions, and `PRD.md` is about 817 lines / 62 KB. The additions include the host End Game/Rules controls, phone Rules button, presentation pacing, privacy/session hardening, bot fairness changes, and new integration/pacing tests.
- **Last updated:** 2026-12-28.
- **Audience:** Master Wayne, or a future developer/AI asked to rebuild or extend the project.
- **Rule in force:** The official Cluedo rule is that eliminated players still disprove suggestions. This was confirmed by Master Wayne on 2026-12-25. The earlier idea of skipping eliminated players was not implemented.

This PRD is written as a backward specification: if you receive it cold, you should be able to rebuild the described product, test it, and end up with the current behaviour. It separates requirements (what must be true) from the current implementation (what is true now). Where they differ, the requirement wins and the implementation note explains why.

---

## 1. Purpose and problem

Cluedo is a deduction game. A group needs:

1. One shared board and turn display.
2. Private hands, so no player can see another player's cards.
3. A way for players to act from their own devices without passing a laptop around.
4. A host who can start the game, add computer players, change the pace, and end the game.

Cluedotv solves this on a local network. One PC or TV runs the host screen. Other devices, normally phones, join by scanning a QR code or entering a 4-letter room code. The host can add server-side AI bots, so the game can be tested without human players.

The product is deliberately local-first:

- No cloud account, login, database, or paid API.
- No build step.
- Rooms and state live in memory.
- The game is designed for a home LAN or Tailscale, not the public internet.

### Non-goals

- Online multiplayer over the public internet.
- User accounts, profiles, statistics, or persistent history.
- Chat, voice, video, images, or audio clips.
- Custom boards, custom card sets, or variant rule packs.
- Cloud deployment or a paid hosting service.
- Replacing the physical Cluedo components for table play.

---

## 2. Goals and success criteria

### Goals

- Support 3 to 6 players, including optional PC AI bots.
- Run one shared host screen and private player screens.
- Enforce all rules on the server; clients must not be trusted for legality, deals, or outcomes.
- Protect private hands and the solution: public state must never contain either.
- Let the host add and remove bots only before the game starts.
- Provide an End Game and New Deal action with confirmation.
- Provide a Rules panel on both host and phone.
- Support host reload/resume and player reconnect without losing the session.
- Keep the app runnable with `npm install` and `npm start`, with no build step.
- Pass a test suite covering board logic, the game state machine, bots, pacing, and Socket.IO integration.
- Work on a home LAN and over Tailscale, with the port restricted to the local subnet.

### Success criteria

- `npm test` passes all five suites: board/pathfinding, game state machine, bot AI, presentation pacing, and socket/server integration.
- A real browser host can create a room, add bots, start a 3-6 player game, and show the board and turn controls.
- A real phone can join by QR or room code, choose an open suspect, act, peek at its hand, and use the manual clue sheet.
- A wrong accusation eliminates the player and privately reveals the envelope; the game advances or ends with no winner if no active players remain.
- An eliminated player can still disprove a suggestion, and the game advances after the card is shown.
- End Game and New Deal returns everyone to the lobby with the same players and room, clears bots and the current game, and preserves the host-chosen speed.
- The Rules panel opens on host and phone and states the eliminated-players-still-disprove rule.
- The service is enabled at boot, listens on the configured port, and the LAN firewall restricts access to the local subnet.
- The remaining manual gap is a real-phone playtest on the Wi-Fi. The browser and socket tests already prove the flow.

---

## 3. Users and scenarios

### Users

- **Host:** a person at the PC or TV. Creates the room, reads the QR, adds bots, starts, changes speed/sound, watches the board, and ends the game.
- **Phone player:** joins with a name and suspect, receives a private hand, takes turns, chooses disprove/reveal/accusation cards, and keeps a manual clue sheet.
- **Bot:** a server-side player controlled by `BotBrain`; visible as `Bot <Suspect>` with a `BOT` tag; cannot be resumed as a phone and is removed only in the lobby.
- **Tester:** uses socket scripts or a headless browser to verify privacy, flows, bots, reconnection, and UI.

### Key scenarios

1. Host creates a room; a phone scans the QR, chooses a suspect, and sees the lobby.
2. Host adds two bots and starts a 4-human/2-bot game. Bots act automatically with pacing.
3. A phone player reconnects after a reload while a disprove prompt, reveal, elimination, or game over is pending.
4. A player makes a wrong accusation, sees the envelope privately, is eliminated, and remains able to disprove.
5. The last remaining player makes a wrong accusation; the game ends with no winner.
6. The host clicks End Game and New Deal; everyone returns to the lobby with the same players/room.
7. The host reloads the host page and resumes the same room with the stored host token.
8. A phone reloads and resumes its player session with the stored token.

---

## 3.1 Product requirements

### FR-1 Lobby, joining, and sessions

**Room creation**

- The host can create a room. The server generates a 4-letter code from the ambiguous-free alphabet `ABCDEFGHJKLMNPQRSTUVWXYZ` (no I or O) and avoids duplicates among existing rooms.
- The host receives a random host token. The browser stores the room code and host token in `localStorage` under `cluedo_host_room` and `cluedo_host_token`.
- The server builds a join URL from the best local IPv4 and the listening port, and generates a QR data URL for that URL.
- The host screen shows the QR, room code, join URL, player count, and a Start Game button disabled until there are at least 3 players.

**Joining**

- A phone player enters a room code, a name (max 20 characters), and a suspect. The room is looked up; the join request returns taken suspects and whether joining is allowed.
- The join screen refreshes room information and locks suspects that are already taken. A duplicate suspect, full room, invalid suspect, or join after the game has started returns a clear error.
- The server creates a player with a random UUID, a random session token, the chosen suspect, an empty hand, `eliminated: false`, and no elimination result.
- Only 3 to 6 players total can exist in a room. A bot counts toward the total. The host cannot start below 3 or above 6.

**Host resume**

- On load, if a host room and token exist in `localStorage`, the client sends `host:resume`. If the token is valid, the same room is restored and the QR/join URL are refreshed. If not, the client creates a new room.
- Resuming as host disconnects the previous host socket for that room, so only one host controls the room.
- The host is not a player in the turn order; the host only controls the room.

**Player reconnect**

- A player stores room code, session token, name, and suspect in `localStorage` under `cluedo_player_room`, `cluedo_player_token`, `cluedo_player_name`, and `cluedo_player_suspect`.
- On load, the client sends `player:join` with the session token. If the token matches a non-bot player, the server reconnects that player and marks them connected.
- Replacing a player socket disconnects the old socket and invalidates the old session for action authorization. The client receives the current public and private state, plus any pending disprove prompt, reveal, elimination result, or game over.
- Bots have no session token and cannot be reconnected as phones.

**Room lifecycle**

- Rooms live in a server-side `Map` keyed by room code. There is no eviction/TTL code in the current implementation; a restart clears all rooms.
- The host can add/remove bots only in the lobby. Bots cannot be removed once the game has started.
- The host can start only from the lobby with 3-6 players. A reset returns to the lobby and clears the current game, hands, eliminations, solution, pending prompts, speech, and events; the host-chosen speed is preserved.

### FR-2 Setup and dealing

- The card deck is classic Cluedo: 6 suspects, 6 weapons, 9 rooms, 21 cards total.
- Three cards go unseen in the envelope: one suspect, one weapon, one room. The other 18 are dealt.
- The solution is one random suspect, one random weapon, and one random room. The envelope cards are excluded from the deal.
- The remaining 18 cards are shuffled and dealt clockwise in turn order. Counts are:
  - 3 players: 6 each.
  - 4 players: 5, 5, 4, 4 in turn order.
  - 5 players: 4, 4, 4, 3, 3 in turn order.
  - 6 players: 3 each.
- The six weapon cards are placed in six different rooms, chosen randomly from the nine rooms. The other three rooms have no weapon.
- All six suspect pawns start on their fixed squares, including unplayed suspects. The canonical turn order is Scarlett, Mustard, White, Green, Peacock, Plum. If Scarlett is present, she starts; otherwise the first player in that canonical order starts.
- The board is a hand-transcribed 24 x 25 Tudor Mansion grid with 17 doors and four secret passages: Kitchen to Study, Study to Kitchen, Conservatory to Lounge, and Lounge to Conservatory.

### FR-3 Turn sequence

A turn has these phases:

1. **LOBBY:** players join, bots are added/removed, and the host starts.
2. **AWAIT_ACTION:** the current active player rolls 2d6, may use a secret passage, or may stay and suggest if moved there by another player's suggestion.
3. **MOVING:** the player chooses a legal destination. Moving into a room ends movement and enters **MAY_SUGGEST**; moving to a corridor ends movement and enters **POST_SUGGEST**.
4. **MAY_SUGGEST:** the player may suggest, accuse, use a secret passage (only at the start of the turn), or end turn.
5. **DISPROVING:** a suggestion is pending; the first matching player must show one matching card. The player may not move or accuse during this phase.
6. **POST_SUGGEST:** the suggestion has been resolved or nobody could disprove it. The player may end the turn; if they are still in a room and may suggest, they may also suggest/accuse.
7. **GAME_OVER:** a correct accusation ends the game with a winner; a wrong accusation by the last active player ends the game with no winner.

Turn rules:

- Roll 2d6 and move the exact total when ending on a corridor square. Entering a room ends the move immediately, even if the roll is not exhausted.
- Do not revisit a room or use a corridor square twice in one move. Do not pass through or stop on a corridor occupied by another pawn.
- Do not re-enter the room the player just left on the same turn.
- Stepping out of a room through a door and into its outside corridor square costs one step; stepping back into that room costs one step.
- If no exact-roll corridor or room destination exists, fall back to the longest legal distance. If the player is completely trapped, they stay put.
- If trapped and the player was moved into the current room by another player's suggestion, they may still suggest. If trapped and not moved by suggestion, the turn goes to **POST_SUGGEST** and the player must end the turn.
- Secret passages may be used only from a room that has a passage, during **AWAIT_ACTION**, instead of rolling. They move the pawn to the paired room and enter **MAY_SUGGEST**.
- A player may stay and suggest only if their pawn was moved into the current room by another player's suggestion (`movedBySuggestion` for that suspect). Otherwise they must roll or move.
- A player may not suggest in the same room as their previous suggestion unless they moved to that room by another player's suggestion. This is the no-camping rule.
- End turn is available in **MAY_SUGGEST** and **POST_SUGGEST**. Advancing skips eliminated players and enters **AWAIT_ACTION** for the next active player.

### FR-4 Movement and pathfinding

- The board is a 24-column by 25-row grid. `#` is wall/border/inaccessible, `.` is corridor, `X` is the central cellar (non-walkable), and letters are room codes.
- There are exactly 17 doors. Each door links one room square to one adjacent corridor square. The door itself is not a walkable square.
- Legal destinations are computed by depth-first search from the current position, with a per-path visited set, up to the roll total (maximum 12). The search prefers exact full-roll corridor destinations and reachable rooms.
- A move into a room can happen at any step from 1 to the roll and ends movement there. A corridor destination must use the full roll, except in the fallback case.
- The fallback, per the app ruling, allows the longest legal distance when no exact-roll corridor or room is reachable. This prevents a dead turn.
- If the player is trapped and the fallback is unavailable, the destination list is empty and the game applies the blocked-turn rule.
- The server exposes the board, doors, room centers, secret passages, current positions, valid moves, and the fallback flag in public state. The phone renders a mini-map and a destination list; the host renders the full board with pawn and weapon markers.

### FR-5 Suggestions

- A suggestion is made only in **MAY_SUGGEST**, from a room, by an active non-eliminated player.
- The player names one suspect and one weapon. The room is the player's current room.
- The suggestion moves the named suspect pawn into the room and moves the named weapon to that room. If the suspect pawn changed room, the `movedBySuggestion` flag for that suspect is set. The suggester's own `movedBySuggestion` flag is cleared, and `lastSuggestedRoomId` is set to the room.
- The server checks players clockwise from the suggester's left, starting with the next player in turn order. The check includes eliminated players. The first player holding one or more of the three suggested cards is the disprover; the check stops there.
- Players with no match are added to `passedIds`. If a disprover is found, the phase becomes **DISPROVING**, `pendingDisprove` records the suggester, disprover, all matching card IDs, passed players, and the suggestion, and the disprover receives the matching cards privately.
- If nobody holds a matching card, the suggestion stands, the phase becomes **POST_SUGGEST**, and `nobodyCouldDisprove` is true.
- The public announcement includes the suggestion, the disprover or "nobody", the passed players, and the fact that a card is being awaited. It never includes which card the disprover will show.
- The disprover must choose exactly one of their matching cards. Choosing a non-matching card or acting when not the disprover is rejected.

### FR-6 Disproving and reveals

- When the disprover chooses a card, the server records a pending reveal for the suggester, sets the suggester's unread-reveal flag, clears the pending disprove, and moves to **POST_SUGGEST**.
- The chosen card is sent only to the suggester, via `disprove:revealed` or into the suggester's private state on reconnect. The public event says who showed a card, but never which card.
- The suggester must acknowledge the reveal (tap "Got It" / "Dismiss") to clear the pending reveal. If they do not, the pending reveal is resent on reconnect.
- If the disprover is a bot, the bot brain records the revealed card in its own notebook and acknowledges it automatically.
- If the disprover has disconnected, the server does not silently skip them; public state exposes `disproverDisconnected`, and the game waits. The rules state that the game waits for the player.
- Eliminated players remain in the clockwise check and can still disprove. This is the official rule confirmed by Master Wayne.
- A wrong accuser also remains in the disproving line after elimination. They take no more turns but can still answer a suggestion.

### FR-7 Accusations and elimination

- A player may accuse in **AWAIT_ACTION**, **MAY_SUGGEST**, or **POST_SUGGEST**, if active and not eliminated.
- The accusation names one suspect, one weapon, and one room.
- Correct: the player wins, the phase becomes **GAME_OVER**, the winner is set, and the envelope is revealed to all on the host and sent in `game:over`.
- Wrong: the player is immediately eliminated. They privately receive the three envelope cards via `accusation:result` (and again on reconnect while eliminated). They take no more turns, cannot roll, move, suggest, or accuse, and remain in the disproving line.
- If the wrong accuser was standing in a corridor next to a room door, their pawn is moved into that room. This is a presentation/placement rule, not a hint.
- If any active players remain, the game advances to the next active player and the turn begins. If the wrong accuser was the last active player, the game ends with no winner.
- The host sees the name marked Eliminated in the turn order and the public action text. The phone shows an "You Are Eliminated" modal with the private envelope and a Close button; the turn tab then says the player can no longer take turns but must still be ready to disprove.

### FR-8 Game over and End Game/New Deal

- On a correct accusation, the host shows a game-over overlay with the case closed, the winner, and the three envelope cards. The host can press "Play Again (New Deal)", which calls `game:reset`.
- On a wrong accusation by the last active player, the host shows "No Winner" and the envelope; the same New Deal action is available.
- The host sidebar has "End Game & New Deal". Clicking it opens a confirmation: "End the current game? Everyone returns to the lobby for a new deal. The current game and its progress will be lost." Keep Playing cancels; End Game and New Deal confirms.
- Confirming calls `game:reset`: clears bots, hands, eliminations, solution, current action, speech, events, pending prompts, and game id. It returns all players to the lobby with the same players and room code. The host-chosen speed persists.
- The phone shows a lobby state and waits for the host to start a new game. It does not need a separate new-game button.

### FR-9 PC AI bots

- The host can add a bot in the lobby. The server picks the first available suspect and names the player `Bot <Suspect>` (for example, `Bot White`). The bot counts toward the 3-6 total and has a `BOT` tag.
- The host can remove a bot only in the lobby. Removing a bot deletes it and its speech entry and broadcasts the updated state.
- At game start, the server creates a `BotBrain` for every bot and seeds it with only that bot's hand. The brain is stored in the room and used by the scheduler.
- `BotBrain` is non-cheating:
  - It never reads `game.solution` or another player's hand.
  - It maintains a notebook of cards it knows are not in the envelope: its own hand plus cards revealed to it when others disprove its suggestions.
  - It tracks which cards it has already shown to which player, so it can prefer re-showing a known card when disproving.
  - It may accuse only when it has exactly one unknown suspect, one unknown weapon, and one unknown room; that deduction is guaranteed correct by the notebook.
- Decision order in `BotBrain.decide`:
  1. If the bot is the disprover for a pending suggestion, choose a matching card, preferring one already shown to the suggester. This works even if the bot is eliminated.
  2. If the bot is active and can accuse and has a certain accusation, accuse.
  3. In **AWAIT_ACTION**: stay and suggest if allowed; otherwise use a secret passage if the target room is still unknown; otherwise roll.
  4. In **MOVING**: prefer a room move into an unknown room; otherwise move along a corridor toward the nearest unknown room (or any room if all are known).
  5. In **MAY_SUGGEST**: if it can suggest, choose a random unknown suspect and random unknown weapon, with the current room; otherwise end turn.
  6. In **POST_SUGGEST**: end turn.
- If the brain returns null or the action is rejected, the server applies a deterministic safety fallback using only public state: disprove with the first matching card if it is the disprover; otherwise roll/stay/passage/move/end/suggest in phase order. This prevents a bot from stalling the table.
- The scheduler runs the current bot (or the pending bot disprover) after a delay. Base delays at 1x are 1,425 ms for MOVING, 1,350 ms for DISPROVING, and 1,125 ms otherwise. Path/hop/land, passage, suggestion, disprove, and accusation events add extra waits. The host speed divides the total by 1, 2, or 3.
- Bots can occasionally repeat a suggestion if nobody disproved it or if the combination is still unknown; the current tests do not treat occasional duplicates as a failure. This is a known behaviour, not a hard rule.

### FR-10 Host screen

The host screen has two views: lobby and active game, plus overlays for game over, end-game confirmation, and rules.

**Lobby**

- Title, subtitle, QR image, room code, join URL, player count / 6, "Need 3-6 players to start", roster list, "+ Add PC Bot", 1x/2x/3x speed buttons, sound toggle, and a disabled Start Game button until 3 players are present.
- The roster shows player names, suspect colors/short codes, connected status, bot tags, eliminated status, and remove buttons for bots.
- The host can add bots and change speed before starting. The Start Game button is enabled only when the lobby has 3-6 players.

**Active game**

- Board stage: a 720 x 750 SVG board with the 24 x 25 grid, rooms, doors, passages, pawn tokens, weapon markers, legal-move highlights, the last movement path, and speech/thought bubbles.
- Sidebar: room code, speed controls, sound toggle, active player card (phase pill, name, suspect, dice), current action banner, turn order, End Game and Rules buttons, and a legend for doorway, secret passage, and legal move.
- Accusation overlay: a spotlight card with the accuser, the accusation details, the result (correct/wrong), and a timed progress bar. The overlay holds for 4,500 ms at 1x, scaled by speed.
- Game-over overlay: "CASE CLOSED" or "NO WINNER", the winner/loser text, the three envelope cards, and a "Play Again (New Deal)" button.
- End-game confirmation: a modal with the warning, Keep Playing, and End Game & New Deal.
- Rules modal: full how-to-play text, including setup, turns, suggestions, disproving, accusing, and eliminated players. It states that eliminated players still disprove and that a disconnected checked player causes the game to wait.
- The host page auto-resumes from `localStorage` on load. If the host token is invalid, it creates a new room.
- Sound uses small Web Audio tones for phase changes, moves, speech, and game over; the host can toggle it. The phone does not have a sound control in the current build.

### FR-11 Phone player screen

The phone screen has a join view and an app view with three bottom tabs: Turn, My Cards, and Clue Sheet.

**Join view**

- Room code, name, and a suspect picker. The picker shows all six suspects with colors/short codes; taken suspects are locked/disabled. The screen refreshes room information so a taken suspect is locked before the player submits.
- Errors are shown inline (room not found, suspect taken, room full, game already started, etc.).
- Successful join saves the session and switches to the app.

**App view**

- Top bar: player dot, player name and suspect, current location (room or corridor coordinates), turn pill ("Your Turn", "<name>'s turn", "Waiting", "Eliminated", "Game Over", "Lobby"), and a Rules button.
- Turn tab:
  - Lobby: waiting for the host, player count.
  - Game over: winner or "No Winner", with a prompt to check the host screen for the full case file.
  - Eliminated: "You Are Eliminated", with the note that the player can no longer take turns but must still be ready to disprove.
  - Waiting: the current action text and the active player's name.
  - Active turn: contextual controls. In **AWAIT_ACTION**, a Roll 2d6 button and a Secret Passage button when available. In **MOVING**, a list of legal destinations (room buttons with room names, corridor buttons with coordinates) and a mini-map. In **MAY_SUGGEST**, a suggestion form (suspect and weapon pickers), an accusation form (suspect, weapon, room pickers), and End Turn. In **POST_SUGGEST**, End Turn; if the player is in a room and may suggest, the suggestion/accusation controls may also be available.
- My Cards tab: a locked cover that taps to peek at the private hand. The hand is never public; the tab is a convenience for the player.
- Clue Sheet tab: a manual 21 x N Clue Sheet. Each cell cycles blank -> cross -> check -> question mark -> blank when tapped. The sheet is stored in `localStorage` keyed by game id and player id, so it survives a reload but is not sent to the server. It is intentionally manual; the server does not track the player's deductions.
- Private modals:
  - Disprove: "Show 1 Card", the suggestion text, and the player's matching cards as choices. Only the disprover sees this prompt.
  - Reveal: "A Card Was Shown", the card name/category, a note to mark the clue sheet manually, and a Got It button that acknowledges the reveal.
  - Wrong accusation: "You Are Eliminated", the private envelope cards, a note that the player must still disprove, and Close.
  - Rules: the same how-to-play content as the host, including the eliminated-players-still-disprove rule.
- The app restores the session from `localStorage` on load. It reconnects with the session token and receives any pending disprove/reveal/elimination/game-over state. The old socket is invalidated when a new player socket replaces it.
- The phone layout uses a max-width of about 420 px for the app, 560 px for wide panels, and 380 px for the clue sheet; the board and host use SVG scaling rather than a phone layout. There are no CSS media-query breakpoints in the current stylesheets; the design relies on max-widths and flexible layout.

### FR-12 Rules content

The Rules panel must cover:

- The object: solve the murder by naming the correct suspect, weapon, and room with one correct accusation; a wrong accusation eliminates you.
- Setup: 3-6 players, each takes a suspect; 21 cards; three envelope cards; 18 dealt with the stated counts; hands are secret.
- Your turn: roll 2d6, move the exact number along corridors and into rooms, no revisiting a room or reusing a corridor; secret passages; suggest or accuse once in a room.
- Making a suggestion: name a suspect and weapon in the current room; the next player clockwise is checked first; the first holder of a matching card shows exactly one matching card privately; players with no match are passed; if nobody can disprove, the suggestion stands.
- Disproving: the first matching player shows one card privately to the suggester; checking stops; eliminated players are still checked and must still disprove; if the checked player has disconnected, the game waits.
- Accusing: correct wins; wrong eliminates, privately reveals the envelope, and removes future turns; the eliminated player still disproves.
- Eliminated players: they stay where they are (or move into a room if blocking a door), take no more turns, cannot roll/move/suggest/accuse, and still disprove when asked.
- The host sees eliminated names in the turn order.

The current host and phone rules text uses this content. The rule is deliberately consistent with `server/game.js` and the tests.

---

## 4. Non-functional requirements

### 4.1 Server authority and privacy

- The server is the single source of truth for deals, positions, moves, suggestions, disproving, accusations, elimination, and winners.
- Clients send only intents (roll, move destination, suggest, accuse, end, choose card) and the server validates them against the current state.
- Public state must not include any player's hand or the solution. The public snapshot includes card counts and public positions/actions, but no private cards.
- Private state is sent only to the owning player socket and includes that player's hand, location, legal actions, valid moves, pending disprove/reveal, and elimination metadata. It must not include other players' hands or the solution.
- The solution is sent:
  - In `game:over` to the host and all players when the game ends.
  - In `accusation:result` to the wrong accuser only, and again on reconnect if that player is eliminated.
  - Never in `state:public` or in a generic private snapshot.
- Matching cards for a disprover are sent only to that disprover's socket; the public event reveals only who is waiting/showed, not the card.
- The host token and player session tokens are random UUIDs. A player can join without an account; possession of the room code and a free suspect is enough. The host token protects host controls.
- There is no password, email verification, rate limiting, HTTPS, or account recovery in the current build. The app is intended for a trusted LAN/Tailscale network. Do not expose it to the public internet without adding authentication, transport security, and rate limits.

### 4.2 Deployment and network

- The app binds `0.0.0.0` on the configured port. The default local `npm start` port is 3000; the hosted service uses 8795.
- The current service runs under the user systemd manager, is enabled at boot, restarts on failure, and uses a space-free symlink for the working directory.
- The LAN firewall opens TCP 8795 only for `192.168.1.0/24`; Tailscale is already allowed on its interface. The QR/join URL uses the best non-internal IPv4, preferring `en/wl/eth/wlan` names, `192.168.x`, `10.x`, and `172.16-31.x`, and penalizing Tailscale/docker/veth/link-local addresses.
- The host is reachable on the LAN and over Tailscale. The phone join URL is `http://<host-lan-ip>:8795/play?room=XXXX` or the Tailscale equivalent.
- The app is not a public service. If the firewall is disabled or the machine is on a shared network, anyone who can reach the port can join a room if a suspect is free.

### 4.3 Usability and presentation

- The host screen is designed for a TV/PC at a comfortable viewing distance; the phone screen is designed for one-handed portrait use.
- The board is legible at desktop size; the phone uses a mini-map and destination list rather than a full board.
- The current action banner and speech bubbles explain what happened without exposing private cards.
- The host can choose 1x/2x/3x speed. 1x is the slower, readable base; 3x is twice the old app's pace. Speed changes affect bot delays and host animation timing; the current speed persists across a new deal.
- The host can toggle sound. The phone has no sound toggle in the current build.
- Modals trap attention with a dim overlay and a close button; the rules and end-game modals can be dismissed by clicking the backdrop.
- The phone clue sheet is manual and persisted locally; the player must mark deductions themselves.

### 4.4 Reliability and operations

- The server should not crash when a bot action is rejected; it logs and applies a safety fallback.
- Disconnections mark players/hosts disconnected but do not end the room. Reconnect restores the session where the token is valid.
- A restart clears all rooms and games because state is in memory. The operator should treat a restart as a full reset.
- The host and player clients are static files served by Express; no build step, no bundler, no transpilation.
- Dependencies are Express, Socket.IO, and qrcode at runtime; socket.io-client is a dev dependency for tests.
- Node.js 20 or newer is required. The current service uses a mise-installed Node 26 binary.

### 4.5 Maintainability and testing

- Game rules live in `server/game.js`; board data/pathfinding in `server/board.js`; bot logic in `server/bot.js`; network/session/room management in `server/index.js`.
- UI logic is separate per surface: `public/host/host.js` and `public/play/play.js`.
- Tests are plain Node scripts run sequentially with `&&`; no test framework is required.
- The test suite must cover board transcription/doors/pathfinding, dealing/turn/disprove/accusation, bot decisions and full games, pacing/speed contracts, and Socket.IO privacy/reconnection/flow scenarios.
- Manual browser checks should cover the host lobby/game, phone app/modals, end-game reset, rules, and the eliminated-player text at desktop and phone sizes.

---

## 5. Architecture

### 5.1 Components

```text
Browser: /host (host.js + host.css + shared/styles.css)
Browser: /play (play.js + play.css + shared/styles.css)
        |
        |  Socket.IO (namespace default)
        v
server/index.js          Express static routes, rooms/sessions, socket handlers,
                        bot scheduler, pacing, join URL/QR, broadcast
        |
        +--> server/game.js        authoritative CluedoGame state machine
        +--> server/board.js       24x25 board, doors, passages, DFS pathfinding
        +--> server/bot.js         BotBrain (non-cheating)
        +--> server/constants.js   suspects/weapons/rooms/phases/counts
        |
        +--> tests/                board, game, bot, pacing, server integration
```

### 5.2 Data model

- **Room:** code, game, host token, host socket id, map of player id to socket id, map of bot id to BotBrain, pending bot timer.
- **Player:** id, session token, name, suspect id, connected flag, isBot, hand card IDs, eliminated flag, lastSuggestedRoomId, hasUnreadReveal, eliminationResult (the accusation triple for a wrong accuser; not the solution), turn order position.
- **Game:** room code, RNG, game id, phase, players map, turn order, current turn index, suspect positions (all six suspects, including unplayed), weapon locations, movedBySuggestion flags, solution/envelope, dice/roll total, valid moves, fallback flag, current action, speed, speech map, last event, pending disprove, pending revealed card, last disprove public, winner id.
- **Suggestion:** suspect id, weapon id, room id.
- **Pending disprove:** suggester id, disprover id, matching card IDs, passed player IDs, suggestion.
- **Pending reveal:** suggester id, disprover id, card id.
- **Public state:** room code, game id, phase, board, suspect/weapon/room/card definitions, players with public fields, current player id, positions, weapon locations, dice/roll total, valid moves, fallback flag, current action, speed, last event, speech, disprove status, winner id. No hands, no solution.
- **Private state:** player id, name, suspect id, eliminated, location, hand, isActiveTurn, legalActions, validMoves, pendingDisprove (for the disprover), pendingReveal (for the suggester), eliminationResult (accusation triple only). No other hands, no solution.

### 5.3 Socket events

**Host/client**

- `host:create_room` (callback): creates a room, returns room code, host token, join URL, QR data URL; emits `host:room_created`.
- `host:resume` (roomCode, hostToken, callback): resumes if the token matches; disconnects the previous host; returns join info or an error.
- `host:add_bot`: adds a bot in the lobby; broadcasts state.
- `host:remove_bot` (playerId): removes a bot in the lobby; broadcasts state.
- `host:set_speed` (speed): sets 1/2/3; broadcasts state and reschedules bots.
- `game:start`: starts the game, creates/loads bot brains, broadcasts state.
- `game:reset`: resets to the lobby, clears bots/state, broadcasts state.

**Player/client**

- `room:info` (roomCode, callback): returns taken suspects, player count, phase, and canJoin.
- `player:join` (roomCode, name, suspectId, sessionToken, callback): creates or reconnects a player, returns player id/session token/suspect/name, emits `player:joined`, broadcasts state, and sends pending private events.
- `turn:roll`, `turn:move` (destinationId), `turn:use_passage`, `turn:stay`, `turn:suggest` (suspectId, weaponId), `turn:accuse` (suspectId, weaponId, roomId), `turn:end`: server-validated actions; broadcast state.
- `disprove:choose` (cardId): chooses one matching card; sends the reveal privately to the suggester; emits public disprove; broadcasts state.
- `disprove:ack`: acknowledges a pending reveal for the suggester; broadcasts state.

**Server-to-client**

- `state:public`: public snapshot to the host and every player socket.
- `state:player`: private snapshot to the owning player socket.
- `host:room_created`: join info/QR to the host.
- `player:joined`: join confirmation to the player.
- `suggestion:made`: public suggestion details.
- `disprove:public`: suggester, passed players, waiting-on/showed-by, nobody-could-disprove; never the card.
- `disprove:request`: matching cards and suggestion to the disprover only.
- `disprove:revealed`: the shown card to the suggester only.
- `accusation:result`: correct false plus the envelope to the wrong accuser only.
- `game:over`: winner id and solution to the host and all players (host overlay; phone shows the result text).
- `error`: code/message for rejected actions.

### 5.4 Turn and suggestion flow

**Turn flow**

```text
LOBBY --host:start--> AWAIT_ACTION (current player)
  --roll--> MOVING --choose destination-->
        | room -> MAY_SUGGEST
        | corridor -> POST_SUGGEST
  --secret passage--> MAY_SUGGEST
  --stay (moved by suggestion)--> MAY_SUGGEST
MAY_SUGGEST --suggest--> DISPROVING or POST_SUGGEST
MAY_SUGGEST/POST_SUGGEST --accuse correct--> GAME_OVER (winner)
MAY_SUGGEST/POST_SUGGEST --accuse wrong--> eliminate/advance or GAME_OVER (no winner)
MAY_SUGGEST/POST_SUGGEST --end turn--> next active player -> AWAIT_ACTION
DISPROVING --disprove card--> POST_SUGGEST
```

**Suggestion/disprove flow**

```text
MAY_SUGGEST --suggest(suspect, weapon)-->
  move suspect pawn + weapon to room
  scan players clockwise from suggester (including eliminated)
    first with a matching card -> DISPROVING, send matching cards to that player
    none -> POST_SUGGEST, suggestion stands
DISPROVING --choose one matching card-->
  send card privately to suggester; public shows who showed
  -> POST_SUGGEST
POST_SUGGEST --end turn--> next active player
```

**Accusation flow**

```text
AWAIT_ACTION/MAY_SUGGEST/POST_SUGGEST --accuse(a,b,c)-->
  correct -> GAME_OVER (winner, envelope revealed)
  wrong -> eliminate accuser, private envelope, move into adjacent room if in a corridor doorway,
           if no active players -> GAME_OVER (no winner)
           else advance to next active -> AWAIT_ACTION
```

---

## 6. Detailed implementation notes

### 6.1 Dealing and setup

- `startGame` validates the lobby and player count, builds the canonical turn order from the players, places all six suspect pawns at their fixed starts, chooses six distinct rooms for the weapons, draws the solution, excludes the three solution cards, shuffles the remaining 18, and deals clockwise.
- Weapon placement: shuffle the nine room IDs, assign the first six to the six weapons. This guarantees no two weapons share a room.
- The solution is drawn by three independent shuffles of suspects/weapons/rooms, so the three envelope cards can be any combination.
- `resetToLobby` clears the game id, phase, turn order, solution, dice, moves, pending disprove/reveal, last disprove public, winner, current action, last event, speech, and every player's hand/elimination/last-suggested-room/unread flags. It intentionally preserves `speed`.

### 6.2 Pathfinding

- `computeLegalMoves(startPos, roll, occupiedCorridors)` uses DFS with a per-path `visited` set. It records exact full-roll corridor destinations and reachable rooms; it also tracks the longest distance for fallback.
- From a corridor, it can enter any adjacent room door except the room it just came from, costing one step. It can then continue through corridors. From a room, it starts by stepping out through each door (if not occupied) with cost one, then searches corridors.
- The result prefers exact full-roll corridors and rooms; if none, it returns the longest-distance destinations; if still none, it returns an empty list (trapped).
- The board has 17 doors and four secret passages. Door squares are corridor squares adjacent to a room; the door itself is not a separate walkable cell.
- The host's animation uses the returned `path` to animate pawn hops; the phone uses the destination list and a mini-map.

### 6.3 Suggestion and disproving

- `makeSuggestion` validates the active player, phase, room, and suspect/weapon IDs. It moves the named pawn/weapon, updates camping/moved flags, then scans `turnOrder` clockwise from `currentTurnIndex`, including eliminated players.
- It stops at the first candidate with any matching card. It records all matching card IDs (not just one) so the disprover can choose one.
- `chooseDisproveCard` validates the phase, the disprover, and the card membership. It creates the pending reveal, clears the pending disprove, and moves to POST_SUGGEST. It never puts the chosen card in the public event or speech.
- The suggester's private state exposes the pending reveal; the client shows the reveal modal and calls `disprove:ack` when dismissed. The server clears the pending reveal on ack and on the next private snapshot if the suggester acknowledged.
- If the disprover is a bot, the server calls `sugBrain.recordRevealedCard` and `acknowledgeReveal` instead of sending a socket event. If the suggester is a human, it emits `disprove:revealed` to that socket.

### 6.4 Accusation and elimination

- `makeAccusation` validates the active player and phase, checks the triple against the solution, and handles correct/wrong outcomes.
- Wrong elimination sets `player.eliminated = true` and `eliminationResult` to the accusation triple (not the solution). It clears dice/moves, moves the pawn into an adjacent room if it was in a corridor doorway, and advances to the next active player if any remain. If none remain, it sets GAME_OVER with no winner.
- The private envelope is not stored on the player; it is returned in the action result and sent only via `accusation:result` to that socket, and resent on reconnect if the player is eliminated and the game has a solution.
- The host's public state shows `eliminated` and the current action text, but not the envelope.

### 6.5 Bots

- `BotBrain` is initialized with a player id and empty notebook. `seedHand` adds the bot's own cards; `recordRevealedCard` adds cards shown to the bot; `recordShownTo` tracks how many times a card has been shown to a target.
- `getUnknown` filters a list by the notebook. `getCertainAccusation` returns a triple only when each category has exactly one unknown.
- `decide` is a pure-ish function of the current game and the bot's notebook; it returns an action or null. It does not mutate game state except via the explicit return and the server's apply step.
- The scheduler picks the bot disprover or active bot, waits the computed delay, calls `decide`, applies the action, and falls back if needed. It clears any previous timer before scheduling.
- The safety fallback is intentionally dumb but legal: it uses the first matching card for a disproof, or the phase-appropriate roll/stay/passage/move/suggest/end. It never inspects hands or the solution.

### 6.6 Pacing and speed

- Server base delays: MOVING 1,425 ms; DISPROVING 1,350 ms; default 1,125 ms. These are 1.5x the old 950/900/750 ms values, so 3x is twice the old pace.
- Extra waits: move path `segments * 420 + 650`; secret passage 900; suggestion read 1,000 plus 1,200 if the result is POST_SUGGEST (nobody disproved); disprove 1,800; accusation 4,500.
- The server divides the total by `speed` (1/2/3). The host's client animation uses a 420 ms hop base, a 650 ms land pause, and the 4,500 ms accusation hold, also divided by speed.
- `tests/pacing.test.js` asserts the base delays, the speed math, path/hop waits, passage/suggestion/disprove/accusation extras, and malformed path handling. It is part of `npm test`.

---

## 7. UI specification

### 7.1 Host screen

```text
Lobby:
  CLUEDO / Classic Tudor Mansion Edition - Host Display
  +----------------+   +------------------------------+
  | QR image       |   | Players (n/6)                |
  | room code      |   | - Scarlett / You             |
  | join URL       |   | - Bot White / BOT            |
  +----------------+   | [🤖 + Add PC Bot] [1x][2x][3x] |
                       | [🔊 Sound: ON] [Start Game]  |
                       +------------------------------+

Game:
  +--------------------------------+ +---------------------------+
  | SVG board 24x25, tokens,       | | Room HSHP  [1x][2x][3x] 🔊|
  | legal moves, last path, bubbles| | Active: You / Scarlett    |
  |                                | | Dice: 3 4 = 7             |
  |                                | | Current action: ...       |
  |                                | | Turn order: ...           |
  |                                | | [End Game & New Deal]     |
  |                                | | [Rules]                   |
  |                                | | Legend: door/passage/move |
  +--------------------------------+ +---------------------------+
```

- The host board is an SVG with a viewBox of 720 x 750; the board scales to the stage. Tokens and markers are DOM/SVG elements driven by public state.
- The accusation overlay is a card centered over the board with a timer bar; it uses the last accusation event and the 4,500 ms hold.
- The game-over overlay shows the envelope and a New Deal button.
- The end-game confirmation and rules modal are full-screen overlays with a card; clicking the backdrop closes them.
- The host sidebar order is: top controls, active player card, current action, turn order, End Game/Rules, legend. The sidebar scrolls if needed; the action buttons stay reachable.
- The host lobby's Start Game is disabled until there are at least 3 players; adding bots can satisfy the minimum.

### 7.2 Phone screen

```text
+--------------------------------+
| (dot) You · Miss Scarlett  [📖]|
| Kitchen            Your Turn   |
+--------------------------------+
| Turn tab content: controls /   |
| waiting / eliminated / game    |
| over / lobby                   |
|                                |
| [🎲 Turn] [🃏 My Cards] [📝 Sheet]
+--------------------------------+
```

- The app is capped at about 420 px wide; panels can widen to 560 px, and the clue sheet to 380 px.
- The bottom nav switches between Turn, My Cards, and Clue Sheet. Only one pane is visible.
- The hand is private; the My Cards tab uses a tap-to-peek cover.
- The clue sheet is a table with 21 rows/columns (depending on the current cards) and a cycle of marks. It is local-only.
- Modals are full-screen cards with a tag, title, description, choices/actions, and a close/Got It button.

### 7.3 Rules and end-game copy

The rules text must not contradict the server. In particular:

- "Eliminated players still disprove" is the official rule.
- "If the player being checked has disconnected, the game waits for them."
- A wrong accusation eliminates the player, privately shows the envelope, and removes future turns; the player still disproves.
- The end-game confirmation warns that the current game and progress will be lost, and that everyone returns to the lobby for a new deal.

---

## 8. Testing and acceptance

### 8.1 Commands

```bash
cd "/home/shaun/Hermes Projects/Cluedotv"
npm install
npm test
npm start          # local default port 3000
PORT=8795 npm start # hosted-style port
```

`npm test` runs, in order:

1. `tests/board.test.js` - board transcription, door integrity, pathfinding, exact-roll/fallback.
2. `tests/game.test.js` - dealing, turn flow, suggestions, disproving, accusations, elimination.
3. `tests/bot.test.js` - bot add/remove and a full bot-driven game to GAME_OVER.
4. `tests/pacing.test.js` - server delays, speed math, event extras, malformed paths.
5. `tests/server.test.js` - real Socket.IO integration on an ephemeral port: privacy scans, unauthorized actions, lobby suspect locking, 3-6 player deals/turn order, host bot controls, bot fairness, eliminated bot disproving, human roll/move broadcasts, reconnects, old-socket invalidation, game over.

The latest full run passed all five. The bot suite simulated 279 bot actions (59 suggestions, 57 disproves) to GAME_OVER; counts vary with the random seed. The server integration exercises scenarios A-F: privacy/unfair-play/disproof; correct accusation/winner; 3-6 deals/turn order; host bot controls/fairness; eliminated bot still disproving; human roll/move broadcast.

### 8.2 Manual/browser acceptance

- Host at 1440x900 and phone at 390x844: both host action buttons (`End Game & New Deal`, `Rules`) are visible; the turn order list is visible; the rules overlay opens with the object and eliminated-player text.
- End Game confirmation appears; confirming returns to the lobby with the same players and room code, hides the game view, and clears the current game.
- Phone Rules modal opens with the disproving/eliminated text.
- A real socket run creates a room, adds bots, starts, and watches bots roll/move/suggest/disprove to game over.
- A real phone on the Wi-Fi joins by QR, chooses a suspect, starts/takes a turn, and uses the clue sheet. This remains the main manual gap.
- Service: `systemctl --user is-enabled cluedotv.service` = enabled; `is-active` = active; `ss -ltnp` shows `0.0.0.0:8795`; `/host` and `/play` return 200 on localhost, Tailscale IP, and LAN IP; UFW chain has the `192.168.1.0/24` rule.

### 8.3 Known gaps / caveats

- Real-phone playtest on the Wi-Fi has not been completed by Master Wayne.
- The stashed older local edits (board doorway/board fixes; IP scoring, host/player session hardening in `server/index.js`) are not applied to the running service. They are backed up in `~/backups/cluedotv/` and in a git stash. Merging them requires an explicit decision.
- `README.md` still mentions `tests/elimination.test.js`, which does not exist in the current tree, and does not mention `tests/pacing.test.js`. The PRD's test matrix is authoritative; correcting the README is a separate small doc change.
- The game state is in memory; restarting the service clears rooms/games.
- There are no accounts, passwords, HTTPS, rate limits, or public-internet protections. Keep it on a trusted LAN/Tailscale.
- Bots can repeat suggestions in some cases; the current tests do not require eliminating that. If Master Wayne wants a stricter no-repeat policy, that is a bot/notebook change with new tests.
- The host and phone rules text uses the official "eliminated players still disprove" rule; do not change it to skip without updating `server/game.js` and the rule tests.

---

## 9. Build, deploy, and operate

### 9.1 Prerequisites

- Linux (the current host is Omarchy/Arch), Node.js 20+ (current service uses Node 26 via mise), and a local network or Tailscale.
- No database, Redis, build tool, or paid service.

### 9.2 Run locally

```bash
cd "/home/shaun/Hermes Projects/Cluedotv"
npm install
npm start
```

Open `http://localhost:3000/host` on the PC/TV. The terminal prints the LAN join URL. Players on the same Wi-Fi open the URL or scan the QR.

To use port 8795:

```bash
PORT=8795 npm start
```

### 9.3 Hosted service (current setup)

- Space-free symlink: `/home/shaun/cluedotv-app` -> `/home/shaun/Hermes Projects/Cluedotv`.
- systemd user unit: `~/.config/systemd/user/cluedotv.service`.
- Working directory: `/home/shaun/cluedotv-app`.
- Environment: `PORT=8795`.
- ExecStart: the mise Node 26 binary running `/home/shaun/cluedotv-app/server/index.js`.
- Restart: on failure, 3 seconds.
- Enabled at boot via the user default target.
- Server Kill stack: `~/.config/omarchy/plugins/shaun.server-kill/stacks.json`, id `cluedotv`, so the bar can stop/start the service.
- Firewall: `sudo -n ufw allow from 192.168.1.0/24 to any port 8795 proto tcp comment 'Cluedotv LAN'`.
- Tailscale is already allowed on `tailscale0`; the phone can use `http://100.74.139.124:8795/play`.

### 9.4 Current service facts

- Active on `0.0.0.0:8795`, user systemd, restart-on-failure.
- `/host` and `/play` return 200 on localhost, the Tailscale IP, and the LAN IP.
- The QR/join URL uses the best local IPv4; on the current machine it is the LAN address.
- The host page auto-resumes from `localStorage`; the player page auto-resumes from its saved token.
- At the time of writing the working tree was uncommitted; it is now committed and pushed. The running service loads the working tree on start/restart, so after pulling/editing files, restart the service to pick up server changes. Static UI changes are served fresh on page load.

### 9.5 Backup, rollback, and recovery

- Before an approved server change, note the current commit/working tree and back up any files you plan to change. The older local edits are in `/home/shaun/backups/cluedotv/` and a git stash.
- To stop/start the service: `systemctl --user stop cluedotv.service` / `start cluedotv.service`; check `is-active` and `curl` the routes.
- If the port is already in use, find the listener with `ss -ltnp | grep ':8795'`, stop the stray process, and restart the service. A stale manual `node server/index.js` can hold the port and cause `EADDRINUSE`.
- To remove the service: disable/stop it, delete the UFW rule, remove the Server Kill stack entry and symlink, and delete or archive the clone as appropriate.
- To roll back the app code: use git history/commit, not a destructive reset, unless Master Wayne explicitly approves. The pre-AI build is commit `f597b4c`; the upstream AI build is `4e6be88`.
- The host/player clients are static; a hard refresh clears stale JS. The server restart is enough for server logic changes.

### 9.6 Git and change rules

- Do not commit or push without Master Wayne's explicit instruction.
- Keep development and production/live independent. Do not move dev-only or uncommitted features into production.
- Check `git status` before committing; if a build breaks on an untracked component, report it and ask rather than auto-committing.
- The result was uncommitted when this document was written; it has now been committed and pushed to the public repo with explicit approval.
- The older stash contains edits that are not in the current result. Re-applying, discarding, or merging them is a separate decision.

---

## 10. Hand-back instructions

If you receive this PRD and the repository cold, work in this order:

1. **Read the context first:** `VAULT-INDEX.md`, `Active Priorities.md`, the Cluedotv project note, and the current `git status`/`git log`. Confirm which product/repo you are looking at (there are similarly named ElderWatch projects).
2. **Confirm scope and rules:** 3-6 players, local network, official eliminated-players-still-disprove rule, no paid APIs, no database, no public-internet exposure. Ask before changing any of these.
3. **Inventory the current tree:** note the base commit, modified/untracked files, the stash, the running service, and the test results. Do not overwrite user edits blindly.
4. **Propose a plan and, for UI changes, a mock-up/preview.** Get approval before building or changing anything outside Obsidian logging.
5. **Implement in small steps:** one feature or fix at a time; run the relevant test after each; keep the suite green. Use the server as the source of truth; do not add client-side rule bypasses.
6. **Test with real sockets and a real browser:** privacy scans, unauthorized actions, reconnection, bots, wrong accusation/elimination, end game reset, rules text, host/phone layouts at desktop and phone sizes.
7. **Verify deployment:** service active/enabled, port, LAN/Tailscale reachability, UFW chain, QR/join URL, and a real-phone playtest.
8. **Update the vault and documentation:** project note, daily note, folder index, and this PRD if behaviour changes. Record decisions, approvals, outstanding items, and test counts.
9. **Commit/push only on explicit approval.** Prefer a branch and a clear commit message; do not push to live/production without instruction.

Standing constraints for this project:

- Linux is not Master Wayne's forte: explain one step at a time in plain English, with Windows analogies, and confirm each step before moving on.
- Cost over speed: prefer free/local solutions; flag paid-API risks; never suggest paid when local works.
- Keep credentials in the dedicated secrets note; do not put them in project notes or logs.
- Do not archive, rename, or delete notes/files without explicit confirmation; renames inside Obsidian, not shell `mv`.
- Do not use em-dashes in marketing or published copy.
- Do not change the eliminated-players rule, the bot fairness model, or the server-authoritative design without an explicit decision and test updates.
- If something is ambiguous or the repo contradicts the PRD, stop and ask; do not guess or silently change a tested rule.

---

## 11. Open questions / decisions

- **Real-phone test:** the main remaining manual acceptance item. The host, phone UI, modals, and socket flow have been verified in headless Chromium and socket tests, but a physical phone on the Wi-Fi has not played a full game.
- **Stashed older edits:** `server/board.js` doorway/board fixes and `server/index.js` IP scoring/host-player session hardening are preserved but not applied. Re-apply, discard, or merge is undecided.
- **README correction:** the README still references a nonexistent `tests/elimination.test.js` and omits `tests/pacing.test.js`. A small docs fix would align it with the PRD.
- **Bot suggestion repeats:** occasional duplicate suggestions are allowed by the current tests. If Master Wayne wants a strict no-repeat or a smarter bot, that is a separate bot/notebook feature with tests.
- **Eliminated-player rule:** confirmed as the official rule (still disprove). Do not switch to skipping without updating `server/game.js`, the rules text, and the rule tests.
- **Persistence/accounts:** intentionally out of scope. If the product later needs cross-device persistence or public access, that is a new requirements cycle, not a config tweak.

---

## Appendix A: file map

```text
server/index.js        Express + Socket.IO, rooms/sessions, handlers, scheduler, pacing
server/game.js         CluedoGame state machine and rule enforcement
server/board.js        24x25 board, 17 doors, 4 passages, DFS pathfinding
server/constants.js    suspects, weapons, rooms, cards, phases, 3-6 limits
server/bot.js          BotBrain (non-cheating) and flavor lines
public/host/index.html host lobby/game/over/rules/end-game markup
public/host/host.js    host rendering, animation, pacing, resume, bot/speed/sound controls
public/host/host.css   host layout and overlays
public/play/index.html join screen, app shell, tabs, private modals, rules
public/play/play.js    join/reconnect, rendering, turn controls, modals, clue sheet, persistence
public/play/play.css   phone layout and components
public/shared/styles.css  shared base styles
tests/board.test.js    board/doors/pathfinding
tests/game.test.js     dealing/turn/suggestion/disprove/accusation/elimination
tests/bot.test.js      bot add/remove and full bot game
tests/pacing.test.js   speed/delay/event pacing contract
tests/server.test.js   Socket.IO privacy, flows, reconnects, bots, game over
```

## Appendix B: test matrix

| Suite | Covers | Last result |
|---|---|---|
| board | 24x25 grid, 17 doors, 4 passages, exact-roll/fallback movement | Passed |
| game | dealing counts, turn order, suggestions, disproving, accusations, elimination | Passed |
| bot | bot add/remove, full bot game to GAME_OVER | 279 actions, 59 suggestions, 57 disproves, GAME_OVER (latest run; varies by seed) |
| pacing | base delays, speed 1/2/3, path/hop, passage, suggestion, disprove, accusation, malformed path | Passed |
| server | Socket.IO privacy, unauthorized actions, lobby locks, 3-6 games, bot controls/fairness, eliminated bot disprove, human roll/move, reconnects, old-socket invalidation, game over | Passed |

## Appendix C: constants

- 6 suspects: Scarlett, Mustard, White, Green, Peacock, Plum.
- 6 weapons: Candlestick, Dagger, Lead Piping, Revolver, Rope, Spanner.
- 9 rooms: Kitchen, Ballroom, Conservatory, Dining Room, Billiard Room, Library, Lounge, Hall, Study.
- 21 cards; 3 in the envelope; 18 dealt.
- 3-6 players; minimum 3 to start.
- Board 24 x 25; 17 doors; 4 secret passages.
- Turn order: Scarlett, Mustard, White, Green, Peacock, Plum.
- Weapon placement: 6 weapons in 6 distinct rooms.
- Hand counts: 3 players 6 each; 4 players 5-5-4-4; 5 players 4-4-4-3-3; 6 players 3 each.
- Start squares: Scarlett (7,24), Mustard (0,17), White (9,0), Green (14,0), Peacock (23,6), Plum (23,19).

## Appendix D: files in this commit (working tree at the time of writing)

Modified:

- `README.md`
- `package-lock.json`
- `package.json`
- `public/host/host.css`
- `public/host/host.js`
- `public/host/index.html`
- `public/play/index.html`
- `public/play/play.css`
- `public/play/play.js`
- `server/board.js`
- `server/bot.js`
- `server/game.js`
- `server/index.js`
- `tests/board.test.js`
- `tests/game.test.js`

Untracked:

- `tests/pacing.test.js`
- `tests/server.test.js`
- `PRD.md` (this document, about 817 lines / 62 KB)

Tracked diff size at the time of writing: about 2,483 insertions, 264 deletions. The running service is on the working tree. The stash contains older local edits from before the upstream AI pull and is not applied.

---

*End of PRD.*
