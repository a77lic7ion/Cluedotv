'use strict';

const crypto = require('crypto');
const {
  SUSPECTS,
  WEAPONS,
  ROOMS,
  ALL_CARDS,
  CARDS_BY_ID,
  SUSPECTS_BY_ID,
  WEAPONS_BY_ID,
  ROOMS_BY_ID,
  PHASES,
  MIN_PLAYERS,
  MAX_PLAYERS,
} = require('./constants');
const {
  SECRET_PASSAGES,
  computeLegalMoves,
  getDoorsAtCorridor,
  coordKey,
  getPublicBoardData,
} = require('./board');

function shuffle(arr, rng = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

class CluedoGame {
  constructor(roomCode, options = {}) {
    this.roomCode = roomCode;
    this.rng = options.rng || Math.random;
    this.gameId = null;
    this.phase = PHASES.LOBBY;

    // Lobby / connected players keyed by playerId
    this.players = new Map(); // playerId -> player object
    this.turnOrder = [];      // array of playerIds in canonical suspect order
    this.currentTurnIndex = 0;

    // Board state (all 6 suspects + 6 weapons)
    this.suspectPositions = {}; // suspectId -> { type: 'corridor', x, y } | { type: 'room', roomId }
    this.weaponLocations = {};  // weaponId -> roomId

    // Per-suspect "moved by suggestion since last turn" flag (tracks all 6 suspects)
    this.movedBySuggestion = {}; // suspectId -> boolean

    // Private envelope (NEVER leaked except in wrong-accuser private payload or GAME_OVER)
    this.solution = null;

    // Current turn transient state
    this.dice = null;           // [d1, d2] or null
    this.rollTotal = null;
    this.validMoves = [];       // array of { id, type, x?, y?, roomId?, steps, path }
    this.isFallbackMove = false;
    this.currentAction = null;  // single latest public action banner (NO history feed!)

    // Suggestion / disprove state
    this.pendingDisprove = null;     // { suggesterId, disproverId, matchingCardIds, passedIds, suggestion }
    this.pendingRevealedCard = null; // { suggesterId, disproverId, cardId } (cleared when ack'd)
    this.lastDisprovePublic = null;  // { suggesterId, disproverId|null, passedIds, suggestion }

    // Game over state
    this.winnerId = null; // string playerId, or null when last player accused wrongly
  }

  // --- Lobby Management ---

  getPlayerListInOrder() {
    if (this.turnOrder.length > 0) {
      return this.turnOrder.map((id) => this.players.get(id)).filter(Boolean);
    }
    return [...this.players.values()].sort(
      (a, b) => SUSPECTS.findIndex((s) => s.id === a.suspectId) - SUSPECTS.findIndex((s) => s.id === b.suspectId)
    );
  }

  addOrReconnectPlayer({ name, suspectId, sessionToken }) {
    // Attempt reconnect first
    if (sessionToken) {
      for (const player of this.players.values()) {
        if (player.sessionToken === sessionToken) {
          player.connected = true;
          return { player, reconnected: true };
        }
      }
    }

    if (this.phase !== PHASES.LOBBY) {
      return { error: { code: 'GAME_IN_PROGRESS', message: 'Game has already started.' } };
    }
    if (this.players.size >= MAX_PLAYERS) {
      return { error: { code: 'ROOM_FULL', message: 'Room is full (max 6 players).' } };
    }
    if (!SUSPECTS_BY_ID[suspectId]) {
      return { error: { code: 'INVALID_SUSPECT', message: 'Invalid suspect chosen.' } };
    }
    for (const p of this.players.values()) {
      if (p.suspectId === suspectId) {
        return { error: { code: 'SUSPECT_TAKEN', message: 'That suspect is already taken.' } };
      }
    }
    const cleanName = String(name || '').trim().slice(0, 20) || SUSPECTS_BY_ID[suspectId].name;
    const playerId = crypto.randomUUID();
    const token = crypto.randomUUID();
    const player = {
      id: playerId,
      sessionToken: token,
      name: cleanName,
      suspectId,
      connected: true,
      isBot: false,
      hand: [],
      eliminated: false,
      lastSuggestedRoomId: null,
      hasUnreadReveal: false,
      eliminationResult: null, // { suspectId, weaponId, roomId, solution } for wrong accuser
    };
    this.players.set(playerId, player);
    return { player, reconnected: false };
  }

  setPlayerConnected(playerId, connected) {
    const p = this.players.get(playerId);
    if (p) p.connected = connected;
  }

  addBot() {
    if (this.phase !== PHASES.LOBBY) {
      return { error: { code: 'GAME_IN_PROGRESS', message: 'Cannot add bots after game starts.' } };
    }
    if (this.players.size >= MAX_PLAYERS) {
      return { error: { code: 'ROOM_FULL', message: 'Room is full (max 6 players).' } };
    }
    const taken = new Set([...this.players.values()].map((p) => p.suspectId));
    const available = SUSPECTS.find((s) => !taken.has(s.id));
    if (!available) {
      return { error: { code: 'ROOM_FULL', message: 'No suspects available.' } };
    }
    const shortLabel = available.name.split(' ').slice(-1)[0];
    const playerId = crypto.randomUUID();
    const player = {
      id: playerId,
      sessionToken: `bot-${playerId}`,
      name: `Bot ${shortLabel}`,
      suspectId: available.id,
      connected: true,
      isBot: true,
      hand: [],
      eliminated: false,
      lastSuggestedRoomId: null,
      hasUnreadReveal: false,
      eliminationResult: null,
    };
    this.players.set(playerId, player);
    return { ok: true, player };
  }

  removeBot(playerId) {
    if (this.phase !== PHASES.LOBBY) {
      return { error: { code: 'GAME_IN_PROGRESS', message: 'Cannot remove bots after game starts.' } };
    }
    const p = this.players.get(playerId);
    if (!p || !p.isBot) {
      return { error: { code: 'NOT_A_BOT', message: 'Player is not a bot.' } };
    }
    this.players.delete(playerId);
    return { ok: true };
  }

  // --- Game Setup & Start ---

  startGame() {
    if (this.phase !== PHASES.LOBBY) {
      return { error: { code: 'ALREADY_STARTED', message: 'Game already started.' } };
    }
    if (this.players.size < MIN_PLAYERS || this.players.size > MAX_PLAYERS) {
      return { error: { code: 'INVALID_PLAYER_COUNT', message: `Need ${MIN_PLAYERS}–${MAX_PLAYERS} players to start.` } };
    }

    this.gameId = crypto.randomUUID();
    this.winnerId = null;
    this.dice = null;
    this.rollTotal = null;
    this.validMoves = [];
    this.isFallbackMove = false;
    this.pendingDisprove = null;
    this.pendingRevealedCard = null;
    this.lastDisprovePublic = null;

    // Canonical turn order: Scarlett -> Mustard -> White -> Green -> Peacock -> Plum
    this.turnOrder = SUSPECTS
      .map((s) => [...this.players.values()].find((p) => p.suspectId === s.id))
      .filter(Boolean)
      .map((p) => p.id);
    this.currentTurnIndex = 0;

    // Place all 6 suspect pawns on their starting squares (including unplayed)
    for (const s of SUSPECTS) {
      this.suspectPositions[s.id] = { type: 'corridor', x: s.start.x, y: s.start.y };
      this.movedBySuggestion[s.id] = false;
    }

    // Place each weapon in a different randomly chosen room
    const shuffledRooms = shuffle(ROOMS, this.rng);
    WEAPONS.forEach((w, idx) => {
      this.weaponLocations[w.id] = shuffledRooms[idx].id;
    });

    // Draw solution (1 suspect, 1 weapon, 1 room)
    const suspectPick = shuffle(SUSPECTS, this.rng)[0];
    const weaponPick = shuffle(WEAPONS, this.rng)[0];
    const roomPick = shuffle(ROOMS, this.rng)[0];
    this.solution = {
      suspectId: suspectPick.id,
      weaponId: weaponPick.id,
      roomId: roomPick.id,
    };

    // Remaining 18 cards shuffled and dealt clockwise
    const excluded = new Set([this.solution.suspectId, this.solution.weaponId, this.solution.roomId]);
    const deck = shuffle(ALL_CARDS.filter((c) => !excluded.has(c.id)), this.rng);

    for (const id of this.turnOrder) {
      const p = this.players.get(id);
      p.hand = [];
      p.eliminated = false;
      p.lastSuggestedRoomId = null;
      p.hasUnreadReveal = false;
      p.eliminationResult = null;
    }

    deck.forEach((card, idx) => {
      const targetId = this.turnOrder[idx % this.turnOrder.length];
      this.players.get(targetId).hand.push(card.id);
    });

    this.phase = PHASES.AWAIT_ACTION;
    const active = this.getCurrentPlayer();
    this.setCurrentAction(`${active.name} (${SUSPECTS_BY_ID[active.suspectId].name}) starts the game.`);
    return { ok: true };
  }

  resetToLobby() {
    this.gameId = null;
    this.phase = PHASES.LOBBY;
    this.turnOrder = [];
    this.currentTurnIndex = 0;
    this.solution = null;
    this.dice = null;
    this.rollTotal = null;
    this.validMoves = [];
    this.isFallbackMove = false;
    this.pendingDisprove = null;
    this.pendingRevealedCard = null;
    this.lastDisprovePublic = null;
    this.winnerId = null;
    this.currentAction = null;
    for (const p of this.players.values()) {
      p.hand = [];
      p.eliminated = false;
      p.lastSuggestedRoomId = null;
      p.hasUnreadReveal = false;
      p.eliminationResult = null;
    }
  }

  // --- Helpers ---

  getCurrentPlayer() {
    if (this.turnOrder.length === 0) return null;
    return this.players.get(this.turnOrder[this.currentTurnIndex]) || null;
  }

  setCurrentAction(text, meta = {}) {
    this.currentAction = { text, timestamp: Date.now(), ...meta };
  }

  assertActivePlayer(playerId) {
    if (this.phase === PHASES.LOBBY || this.phase === PHASES.GAME_OVER) {
      return { error: { code: 'INVALID_PHASE', message: 'No active turn right now.' } };
    }
    const active = this.getCurrentPlayer();
    if (!active || active.id !== playerId) {
      return { error: { code: 'NOT_YOUR_TURN', message: 'It is not your turn.' } };
    }
    if (active.eliminated) {
      return { error: { code: 'ELIMINATED', message: 'You have been eliminated.' } };
    }
    return { player: active };
  }

  getOccupiedCorridors(excludeSuspectId) {
    const occupied = new Set();
    for (const [sid, pos] of Object.entries(this.suspectPositions)) {
      if (sid === excludeSuspectId) continue;
      if (pos.type === 'corridor') {
        occupied.add(coordKey(pos.x, pos.y));
      }
    }
    return occupied;
  }

  canUsePassage(player) {
    if (!player || this.phase !== PHASES.AWAIT_ACTION || player.eliminated) return false;
    const pos = this.suspectPositions[player.suspectId];
    return pos && pos.type === 'room' && Boolean(SECRET_PASSAGES[pos.roomId]);
  }

  canStayAndSuggest(player) {
    if (!player || this.phase !== PHASES.AWAIT_ACTION || player.eliminated) return false;
    const pos = this.suspectPositions[player.suspectId];
    return pos && pos.type === 'room' && Boolean(this.movedBySuggestion[player.suspectId]);
  }

  canSuggestNow(player) {
    if (!player || this.phase !== PHASES.MAY_SUGGEST || player.eliminated) return false;
    const pos = this.suspectPositions[player.suspectId];
    if (!pos || pos.type !== 'room') return false;
    // No camping (ruling): cannot suggest in the same room again until leaving & returning,
    // unless moved there by another player's suggestion.
    if (player.lastSuggestedRoomId === pos.roomId && !this.movedBySuggestion[player.suspectId]) {
      return false;
    }
    return true;
  }

  canAccuseNow(player) {
    if (!player || player.eliminated) return false;
    return [PHASES.AWAIT_ACTION, PHASES.MAY_SUGGEST, PHASES.POST_SUGGEST].includes(this.phase);
  }

  canEndTurnNow(player) {
    if (!player || player.eliminated) return false;
    return [PHASES.MAY_SUGGEST, PHASES.POST_SUGGEST].includes(this.phase);
  }

  // --- Turn Actions ---

  rollDice(playerId, forcedDice = null) {
    const check = this.assertActivePlayer(playerId);
    if (check.error) return check;
    if (this.phase !== PHASES.AWAIT_ACTION) {
      return { error: { code: 'INVALID_PHASE', message: 'You cannot roll right now.' } };
    }
    const { player } = check;

    const d1 = forcedDice ? forcedDice[0] : Math.floor(this.rng() * 6) + 1;
    const d2 = forcedDice ? forcedDice[1] : Math.floor(this.rng() * 6) + 1;
    this.dice = [d1, d2];
    this.rollTotal = d1 + d2;

    const startPos = this.suspectPositions[player.suspectId];
    const occupied = this.getOccupiedCorridors(player.suspectId);
    const { destinations, isFallback } = computeLegalMoves(startPos, this.rollTotal, occupied);
    this.validMoves = destinations;
    this.isFallbackMove = isFallback;

    if (destinations.length === 0) {
      // Completely trapped: stay put. Only suggest if moved there by suggestion.
      if (this.movedBySuggestion[player.suspectId] && startPos.type === 'room') {
        this.phase = PHASES.MAY_SUGGEST;
        this.setCurrentAction(`${player.name} rolled ${this.rollTotal} but is blocked — may suggest.`);
      } else {
        this.phase = PHASES.POST_SUGGEST;
        this.setCurrentAction(`${player.name} rolled ${this.rollTotal} but all exits are blocked.`);
      }
      return { ok: true, dice: this.dice, destinations: [], isFallback: false };
    }

    this.phase = PHASES.MOVING;
    this.setCurrentAction(`${player.name} rolled ${d1} + ${d2} = ${this.rollTotal}.`);
    return { ok: true, dice: this.dice, destinations, isFallback };
  }

  move(playerId, destinationId) {
    const check = this.assertActivePlayer(playerId);
    if (check.error) return check;
    if (this.phase !== PHASES.MOVING) {
      return { error: { code: 'INVALID_PHASE', message: 'You are not in the moving phase.' } };
    }
    const { player } = check;
    const dest = this.validMoves.find((d) => d.id === destinationId);
    if (!dest) {
      return { error: { code: 'INVALID_DESTINATION', message: 'That destination is not legal.' } };
    }

    if (dest.type === 'room') {
      this.suspectPositions[player.suspectId] = { type: 'room', roomId: dest.roomId };
      // Entering a room by walking lets you suggest if not camping (we just left another room or corridor)
      player.lastSuggestedRoomId = null;
      this.movedBySuggestion[player.suspectId] = false;
      this.phase = PHASES.MAY_SUGGEST;
      this.setCurrentAction(`${player.name} entered the ${ROOMS_BY_ID[dest.roomId].name}.`);
    } else {
      this.suspectPositions[player.suspectId] = { type: 'corridor', x: dest.x, y: dest.y };
      // Stepping out into corridor clears room camping lock
      player.lastSuggestedRoomId = null;
      this.movedBySuggestion[player.suspectId] = false;
      this.phase = PHASES.POST_SUGGEST;
      this.setCurrentAction(`${player.name} moved to a corridor square.`);
    }

    this.validMoves = [];
    this.isFallbackMove = false;
    return { ok: true, destination: dest };
  }

  useSecretPassage(playerId) {
    const check = this.assertActivePlayer(playerId);
    if (check.error) return check;
    const { player } = check;
    if (!this.canUsePassage(player)) {
      return { error: { code: 'NO_PASSAGE', message: 'You cannot use a secret passage here.' } };
    }
    const fromRoomId = this.suspectPositions[player.suspectId].roomId;
    const toRoomId = SECRET_PASSAGES[fromRoomId];
    this.suspectPositions[player.suspectId] = { type: 'room', roomId: toRoomId };
    this.dice = null;
    this.rollTotal = null;
    this.validMoves = [];
    player.lastSuggestedRoomId = null;
    this.movedBySuggestion[player.suspectId] = false;
    this.phase = PHASES.MAY_SUGGEST;
    this.setCurrentAction(`${player.name} took the secret passage to the ${ROOMS_BY_ID[toRoomId].name}.`);
    return { ok: true, fromRoomId, toRoomId };
  }

  stayAndSuggest(playerId) {
    const check = this.assertActivePlayer(playerId);
    if (check.error) return check;
    const { player } = check;
    if (!this.canStayAndSuggest(player)) {
      return { error: { code: 'CANNOT_STAY', message: 'You may only stay if moved here by a suggestion.' } };
    }
    this.dice = null;
    this.rollTotal = null;
    this.validMoves = [];
    this.phase = PHASES.MAY_SUGGEST;
    const roomId = this.suspectPositions[player.suspectId].roomId;
    this.setCurrentAction(`${player.name} stays in the ${ROOMS_BY_ID[roomId].name} to make a suggestion.`);
    return { ok: true, roomId };
  }

  makeSuggestion(playerId, { suspectId, weaponId }) {
    const check = this.assertActivePlayer(playerId);
    if (check.error) return check;
    const { player } = check;
    if (!this.canSuggestNow(player)) {
      return { error: { code: 'CANNOT_SUGGEST', message: 'You cannot make a suggestion right now.' } };
    }
    if (!SUSPECTS_BY_ID[suspectId] || !WEAPONS_BY_ID[weaponId]) {
      return { error: { code: 'INVALID_SUGGESTION', message: 'Invalid suspect or weapon.' } };
    }

    const pos = this.suspectPositions[player.suspectId];
    const roomId = pos.roomId;

    // Move named suspect pawn into room.
    // Set "moved by suggestion" flag ONLY if the pawn actually changed room.
    const prevSuspectPos = this.suspectPositions[suspectId];
    const changedRoom = !(prevSuspectPos && prevSuspectPos.type === 'room' && prevSuspectPos.roomId === roomId);
    this.suspectPositions[suspectId] = { type: 'room', roomId };
    if (changedRoom) {
      this.movedBySuggestion[suspectId] = true;
    }

    // Move named weapon into room
    this.weaponLocations[weaponId] = roomId;

    // Mark room as suggested to enforce no-camping rule
    player.lastSuggestedRoomId = roomId;
    this.movedBySuggestion[player.suspectId] = false;

    const suggestion = { suspectId, weaponId, roomId };
    const suspectName = SUSPECTS_BY_ID[suspectId].name;
    const weaponName = WEAPONS_BY_ID[weaponId].name;
    const roomName = ROOMS_BY_ID[roomId].name;

    // Check players clockwise starting on suggester's left (including eliminated players)
    const suggestedCardIds = [suspectId, weaponId, roomId];
    const passedIds = [];
    let disprover = null;
    let matchingCardIds = [];

    for (let offset = 1; offset < this.turnOrder.length; offset++) {
      const idx = (this.currentTurnIndex + offset) % this.turnOrder.length;
      const candidate = this.players.get(this.turnOrder[idx]);
      const matches = candidate.hand.filter((cid) => suggestedCardIds.includes(cid));
      if (matches.length > 0) {
        disprover = candidate;
        matchingCardIds = matches;
        break;
      } else {
        passedIds.push(candidate.id);
      }
    }

    if (disprover) {
      this.phase = PHASES.DISPROVING;
      this.pendingDisprove = {
        suggesterId: player.id,
        disproverId: disprover.id,
        matchingCardIds,
        passedIds,
        suggestion,
      };
      this.lastDisprovePublic = null;
      this.setCurrentAction(
        `${player.name} suggests ${suspectName} with the ${weaponName} in the ${roomName}. Waiting on ${disprover.name} to show a card.`,
        { type: 'suggestion', suggestion, suggesterId: player.id, passedIds, waitingOnId: disprover.id }
      );
      return {
        ok: true,
        suggestion,
        disproverId: disprover.id,
        matchingCardIds,
        passedIds,
      };
    }

    // Nobody could disprove
    this.phase = PHASES.POST_SUGGEST;
    this.pendingDisprove = null;
    this.lastDisprovePublic = {
      suggesterId: player.id,
      disproverId: null,
      passedIds,
      suggestion,
    };
    this.setCurrentAction(
      `${player.name} suggested ${suspectName} with the ${weaponName} in the ${roomName}. Nobody could disprove it!`,
      { type: 'disprove_none', suggestion, suggesterId: player.id, passedIds }
    );
    return {
      ok: true,
      suggestion,
      disproverId: null,
      matchingCardIds: [],
      passedIds,
    };
  }

  chooseDisproveCard(playerId, cardId) {
    if (this.phase !== PHASES.DISPROVING || !this.pendingDisprove) {
      return { error: { code: 'INVALID_PHASE', message: 'No disproval is pending.' } };
    }
    if (this.pendingDisprove.disproverId !== playerId) {
      return { error: { code: 'NOT_DISPROVER', message: 'It is not your turn to disprove.' } };
    }
    if (!this.pendingDisprove.matchingCardIds.includes(cardId)) {
      return { error: { code: 'INVALID_CARD', message: 'You must pick one of your matching cards.' } };
    }

    const { suggesterId, disproverId, passedIds, suggestion } = this.pendingDisprove;
    const suggester = this.players.get(suggesterId);
    const disprover = this.players.get(disproverId);

    this.pendingRevealedCard = { suggesterId, disproverId, cardId };
    suggester.hasUnreadReveal = true;
    this.lastDisprovePublic = { suggesterId, disproverId, passedIds, suggestion };
    this.pendingDisprove = null;
    this.phase = PHASES.POST_SUGGEST;

    this.setCurrentAction(
      `${disprover.name} showed a card to ${suggester.name}.`,
      { type: 'disprove_shown', suggesterId, disproverId, passedIds, suggestion }
    );

    return {
      ok: true,
      suggesterId,
      disproverId,
      cardId,
      passedIds,
      suggestion,
    };
  }

  acknowledgeReveal(playerId) {
    const p = this.players.get(playerId);
    if (!p) return;
    p.hasUnreadReveal = false;
    if (this.pendingRevealedCard && this.pendingRevealedCard.suggesterId === playerId) {
      this.pendingRevealedCard = null;
    }
  }

  makeAccusation(playerId, { suspectId, weaponId, roomId }) {
    const check = this.assertActivePlayer(playerId);
    if (check.error) return check;
    const { player } = check;
    if (!this.canAccuseNow(player)) {
      return { error: { code: 'CANNOT_ACCUSE', message: 'You cannot make an accusation right now.' } };
    }
    if (!SUSPECTS_BY_ID[suspectId] || !WEAPONS_BY_ID[weaponId] || !ROOMS_BY_ID[roomId]) {
      return { error: { code: 'INVALID_ACCUSATION', message: 'Invalid suspect, weapon, or room.' } };
    }

    const correct =
      this.solution.suspectId === suspectId &&
      this.solution.weaponId === weaponId &&
      this.solution.roomId === roomId;

    if (correct) {
      this.phase = PHASES.GAME_OVER;
      this.winnerId = player.id;
      this.validMoves = [];
      this.dice = null;
      this.setCurrentAction(
        `${player.name} solved the murder! ${SUSPECTS_BY_ID[suspectId].name} with the ${WEAPONS_BY_ID[weaponId].name} in the ${ROOMS_BY_ID[roomId].name}.`,
        { type: 'game_over', winnerId: player.id }
      );
      return { ok: true, correct: true, winnerId: player.id, solution: { ...this.solution } };
    }

    // Wrong accusation: player privately sees the 3 envelope cards, takes no more turns,
    // still disproves, and if blocking a door is moved into THAT room.
    player.eliminated = true;
    player.eliminationResult = {
      accusation: { suspectId, weaponId, roomId },
      solution: { ...this.solution },
    };

    const pos = this.suspectPositions[player.suspectId];
    if (pos && pos.type === 'corridor') {
      const adjacentDoors = getDoorsAtCorridor(pos.x, pos.y);
      if (adjacentDoors.length > 0) {
        this.suspectPositions[player.suspectId] = { type: 'room', roomId: adjacentDoors[0].roomId };
      }
    }

    this.movedBySuggestion[player.suspectId] = false;
    this.validMoves = [];
    this.dice = null;
    this.rollTotal = null;

    // Check if any non-eliminated players remain
    const activeRemaining = this.turnOrder
      .map((id) => this.players.get(id))
      .filter((p) => !p.eliminated);

    if (activeRemaining.length === 0) {
      this.phase = PHASES.GAME_OVER;
      this.winnerId = null;
      this.setCurrentAction(
        `${player.name}'s accusation was wrong. No players remain — game over with no winner.`,
        { type: 'game_over', winnerId: null }
      );
      return { ok: true, correct: false, gameOver: true, winnerId: null, solution: { ...this.solution } };
    }

    this.advanceToNextActivePlayer();
    const next = this.getCurrentPlayer();
    this.setCurrentAction(
      `${player.name}'s accusation was wrong and they are eliminated. It is now ${next.name}'s turn.`,
      { type: 'accusation_wrong', playerId: player.id }
    );
    return { ok: true, correct: false, gameOver: false, solution: { ...this.solution } };
  }

  endTurn(playerId) {
    const check = this.assertActivePlayer(playerId);
    if (check.error) return check;
    const { player } = check;
    if (!this.canEndTurnNow(player)) {
      return { error: { code: 'INVALID_PHASE', message: 'You cannot end your turn yet.' } };
    }

    this.movedBySuggestion[player.suspectId] = false;
    this.validMoves = [];
    this.dice = null;
    this.rollTotal = null;
    this.isFallbackMove = false;
    this.advanceToNextActivePlayer();

    const next = this.getCurrentPlayer();
    this.setCurrentAction(`It is now ${next.name} (${SUSPECTS_BY_ID[next.suspectId].name})'s turn.`);
    return { ok: true, nextPlayerId: next.id };
  }

  advanceToNextActivePlayer() {
    for (let i = 1; i <= this.turnOrder.length; i++) {
      const idx = (this.currentTurnIndex + i) % this.turnOrder.length;
      const candidate = this.players.get(this.turnOrder[idx]);
      if (candidate && !candidate.eliminated) {
        this.currentTurnIndex = idx;
        this.phase = PHASES.AWAIT_ACTION;
        return;
      }
    }
  }

  // --- Filtered State Snapshots ---

  getPublicState() {
    const active = this.getCurrentPlayer();
    return {
      roomCode: this.roomCode,
      gameId: this.gameId,
      phase: this.phase,
      board: getPublicBoardData(),
      suspects: SUSPECTS,
      weapons: WEAPONS,
      rooms: ROOMS,
      cards: ALL_CARDS,
      players: this.getPlayerListInOrder().map((p) => ({
        id: p.id,
        name: p.name,
        suspectId: p.suspectId,
        connected: p.connected,
        isBot: Boolean(p.isBot),
        eliminated: p.eliminated,
        cardCount: p.hand.length,
        isCurrentTurn: Boolean(active && active.id === p.id && this.phase !== PHASES.LOBBY && this.phase !== PHASES.GAME_OVER),
      })),
      currentPlayerId: active ? active.id : null,
      suspectPositions: this.suspectPositions,
      weaponLocations: this.weaponLocations,
      dice: this.dice,
      rollTotal: this.rollTotal,
      // Highlighted destinations on board during MOVING phase
      validMoves: this.phase === PHASES.MOVING
        ? this.validMoves.map((m) => ({ id: m.id, type: m.type, x: m.x, y: m.y, roomId: m.roomId, steps: m.steps }))
        : [],
      isFallbackMove: this.isFallbackMove,
      currentAction: this.currentAction,
      disproveStatus: this.phase === PHASES.DISPROVING && this.pendingDisprove
        ? {
            suggesterId: this.pendingDisprove.suggesterId,
            disproverId: this.pendingDisprove.disproverId,
            passedIds: this.pendingDisprove.passedIds,
            disproverDisconnected: !this.players.get(this.pendingDisprove.disproverId)?.connected,
          }
        : null,
      winnerId: this.winnerId,
      // Envelope ONLY included when GAME_OVER
      solution: this.phase === PHASES.GAME_OVER ? this.solution : null,
    };
  }

  getPrivateStateForPlayer(playerId) {
    const p = this.players.get(playerId);
    if (!p) return null;
    const isActive = this.getCurrentPlayer()?.id === p.id && !p.eliminated;
    const pos = this.suspectPositions[p.suspectId] || null;

    const pendingDisproveForMe =
      this.phase === PHASES.DISPROVING &&
      this.pendingDisprove &&
      this.pendingDisprove.disproverId === p.id
        ? {
            suggesterId: this.pendingDisprove.suggesterId,
            suggestion: this.pendingDisprove.suggestion,
            matchingCards: this.pendingDisprove.matchingCardIds.map((cid) => CARDS_BY_ID[cid]),
          }
        : null;

    const pendingRevealForMe =
      this.pendingRevealedCard && this.pendingRevealedCard.suggesterId === p.id
        ? {
            disproverId: this.pendingRevealedCard.disproverId,
            card: CARDS_BY_ID[this.pendingRevealedCard.cardId],
          }
        : null;

    return {
      playerId: p.id,
      name: p.name,
      suspectId: p.suspectId,
      eliminated: p.eliminated,
      location: pos,
      hand: p.hand.map((cid) => CARDS_BY_ID[cid]),
      isActiveTurn: isActive && this.phase !== PHASES.LOBBY && this.phase !== PHASES.GAME_OVER,
      legalActions: {
        canRoll: isActive && this.phase === PHASES.AWAIT_ACTION,
        canUsePassage: isActive && this.canUsePassage(p),
        canStay: isActive && this.canStayAndSuggest(p),
        canSuggest: isActive && this.canSuggestNow(p),
        canAccuse: isActive && this.canAccuseNow(p),
        canEndTurn: isActive && this.canEndTurnNow(p),
      },
      validMoves: isActive && this.phase === PHASES.MOVING
        ? this.validMoves.map((m) => ({
            id: m.id,
            type: m.type,
            x: m.x,
            y: m.y,
            roomId: m.roomId,
            roomName: m.type === 'room' ? ROOMS_BY_ID[m.roomId].name : null,
            steps: m.steps,
          }))
        : [],
      pendingDisprove: pendingDisproveForMe,
      pendingReveal: pendingRevealForMe,
      eliminationResult: p.eliminationResult, // Includes solution ONLY for wrong accuser
    };
  }
}

module.exports = { CluedoGame };
