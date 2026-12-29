'use strict';

const crypto = require('crypto');
const {
  COLOUR_IDS,
  COLOURS_BY_ID,
  CODE_LENGTH,
  PHASES,
  SEATS,
  ALLOWED_GAMES_PER_MATCH,
  ALLOWED_TURNS_PER_GAME,
  ALLOWED_SPEEDS,
  DEFAULT_GAMES_PER_MATCH,
  DEFAULT_TURNS_PER_GAME,
  DEFAULT_FIRST_CODEMAKER_SEAT,
  DEFAULT_SPEED,
  MAX_NAME_LENGTH,
} = require('./constants');

/**
 * §6.1 feedback counting: exact matches are removed first; only the leftover
 * pegs can earn white (colour-only) key pegs, so duplicates are counted against
 * the code's duplicates only. Pure function; no socket or server state.
 */
function scoreGuess(secret, guess) {
  let exact = 0;
  const remainingSecret = [];
  const remainingGuess = [];

  for (let i = 0; i < CODE_LENGTH; i++) {
    if (guess[i] === secret[i]) exact += 1;
    else {
      remainingSecret.push(secret[i]);
      remainingGuess.push(guess[i]);
    }
  }

  let colourOnly = 0;
  for (const c of COLOUR_IDS) {
    const sCount = remainingSecret.filter((v) => v === c).length;
    const gCount = remainingGuess.filter((v) => v === c).length;
    colourOnly += Math.min(sCount, gCount);
  }

  return { exact, colourOnly };
}

function isValidPegs(pegs) {
  return (
    Array.isArray(pegs) &&
    pegs.length === CODE_LENGTH &&
    pegs.every((p) => typeof p === 'string' && Object.prototype.hasOwnProperty.call(COLOURS_BY_ID, p))
  );
}

/** Traditional 1972 scoring: only the codemaker scores. */
function computeCodemakerPoints(guessesUsed, breakerWon) {
  return guessesUsed + (breakerWon ? 0 : 1);
}

function deriveMatchWinner(scores) {
  if (scores.A > scores.B) return 'A';
  if (scores.B > scores.A) return 'B';
  return null;
}

function otherSeat(seat) {
  return seat === 'A' ? 'B' : 'A';
}

function error(code, message) {
  return { error: { code, message } };
}

class MastermindGame {
  constructor(roomCode, options = {}) {
    this.roomCode = roomCode;
    this.rng = options.rng || Math.random;
    this.phase = PHASES.LOBBY;

    this.settings = {
      gamesPerMatch: DEFAULT_GAMES_PER_MATCH,
      turnsPerGame: DEFAULT_TURNS_PER_GAME,
      firstCodemakerSeat: DEFAULT_FIRST_CODEMAKER_SEAT,
      speed: DEFAULT_SPEED,
    };

    // Seats only (max 2), keyed by playerId. A seat is human or bot, never both.
    this.players = new Map();
    this.spectators = new Map();

    this.match = {
      currentGame: 1,
      scores: { A: 0, B: 0 },
      history: [],
      winnerSeat: null,
    };

    this.game = null;
    this.lastRound = null;
  }

  // --- Lobby management ---

  getSeatOfPlayer(playerId) {
    const p = this.players.get(playerId);
    return p ? p.seat : null;
  }

  getParticipant(playerId) {
    if (this.players.has(playerId)) return { record: this.players.get(playerId), kind: 'player' };
    if (this.spectators.has(playerId)) return { record: this.spectators.get(playerId), kind: 'spectator' };
    return null;
  }

  getRoleForPlayer(playerId) {
    const seat = this.getSeatOfPlayer(playerId);
    if (!seat || !this.game) return null;
    return seat === this.game.codemakerSeat ? 'codemaker' : 'codebreaker';
  }

  getPlayerInSeat(seat) {
    for (const p of this.players.values()) if (p.seat === seat) return p;
    return null;
  }

  addOrReconnectPlayer({ name, sessionToken } = {}) {
    // Token reconnect takes priority, in every phase, for both seats and spectators.
    if (typeof sessionToken === 'string' && sessionToken.length > 0) {
      for (const p of this.players.values()) {
        if (!p.isBot && p.sessionToken === sessionToken) {
          p.connected = true;
          return { player: p, reconnected: true, kind: 'player' };
        }
      }
      for (const s of this.spectators.values()) {
        if (s.sessionToken === sessionToken) {
          s.connected = true;
          return { player: s, reconnected: true, kind: 'spectator' };
        }
      }
    }

    const cleanName = String(name || '').trim().slice(0, MAX_NAME_LENGTH) ||
      `Player ${this.players.size + this.spectators.size + 1}`;
    const playerId = crypto.randomUUID();
    const token = crypto.randomUUID();

    // New seat claims happen in the lobby only; an absent player keeps their seat.
    if (this.phase === PHASES.LOBBY) {
      const freeSeat = SEATS.find((seat) => !this.getPlayerInSeat(seat));
      if (freeSeat) {
        const player = {
          id: playerId,
          name: cleanName,
          seat: freeSeat,
          isBot: false,
          sessionToken: token,
          connected: true,
        };
        this.players.set(playerId, player);
        return { player, reconnected: false, kind: 'player' };
      }
    }

    const spectator = {
      id: playerId,
      name: cleanName,
      sessionToken: token,
      connected: true,
    };
    this.spectators.set(playerId, spectator);
    return { player: spectator, reconnected: false, kind: 'spectator' };
  }

  setPlayerConnected(playerId, connected) {
    const participant = this.getParticipant(playerId);
    if (participant) participant.record.connected = Boolean(connected);
  }

  addBot() {
    if (this.phase !== PHASES.LOBBY) {
      return error('GAME_IN_PROGRESS', 'Bots can only be added in the lobby.');
    }
    const freeSeat = SEATS.find((seat) => !this.getPlayerInSeat(seat));
    if (!freeSeat) {
      return error('ROOM_FULL', 'Both seats are already filled.');
    }
    const player = {
      id: crypto.randomUUID(),
      name: 'Bot',
      seat: freeSeat,
      isBot: true,
      sessionToken: null, // Bot seats can never be claimed by a phone.
      connected: true,
    };
    this.players.set(player.id, player);
    return { ok: true, player };
  }

  removeBot(playerId) {
    if (this.phase !== PHASES.LOBBY) {
      return error('GAME_IN_PROGRESS', 'Bots can only be removed in the lobby.');
    }
    const p = this.players.get(playerId);
    if (!p || !p.isBot) return error('NOT_A_BOT', 'That player is not a bot.');
    this.players.delete(playerId);
    return { ok: true };
  }

  // --- Settings ---

  setSettings(input = {}) {
    if (this.phase !== PHASES.LOBBY) {
      return error('GAME_IN_PROGRESS', 'Settings are fixed once the match starts.');
    }
    if (!input || typeof input !== 'object') {
      return error('INVALID_SETTINGS', 'Invalid settings payload.');
    }
    const next = { ...this.settings };

    if (input.gamesPerMatch !== undefined) {
      const n = Number(input.gamesPerMatch);
      if (!Number.isInteger(n) || !ALLOWED_GAMES_PER_MATCH.includes(n)) {
        return error('INVALID_SETTINGS', 'Games per match must be 2, 4 or 6.');
      }
      next.gamesPerMatch = n;
    }
    if (input.turnsPerGame !== undefined) {
      const n = Number(input.turnsPerGame);
      if (!Number.isInteger(n) || !ALLOWED_TURNS_PER_GAME.includes(n)) {
        return error('INVALID_SETTINGS', 'Turns per game must be 8, 10 or 12.');
      }
      next.turnsPerGame = n;
    }
    if (input.firstCodemakerSeat !== undefined) {
      if (!SEATS.includes(input.firstCodemakerSeat)) {
        return error('INVALID_SETTINGS', 'First codemaker must be seat A or B.');
      }
      next.firstCodemakerSeat = input.firstCodemakerSeat;
    }

    this.settings = next;
    return { ok: true, settings: { ...this.settings } };
  }

  setSpeed(speed) {
    const n = Number(speed);
    if (!Number.isInteger(n) || !ALLOWED_SPEEDS.includes(n)) {
      return error('INVALID_SPEED', 'Speed must be 1, 2 or 3.');
    }
    this.settings.speed = n;
    return { ok: true, speed: n };
  }

  // --- Match and game lifecycle ---

  startGame() {
    if (this.phase !== PHASES.LOBBY) {
      return error('ALREADY_STARTED', 'Match already started.');
    }
    const a = this.getPlayerInSeat('A');
    const b = this.getPlayerInSeat('B');
    if (!a || !b) {
      return error('INVALID_PLAYER_COUNT', 'Both seats A and B must be filled to start.');
    }
    if (!ALLOWED_GAMES_PER_MATCH.includes(this.settings.gamesPerMatch)) {
      return error('INVALID_SETTINGS', 'Games per match must be 2, 4 or 6.');
    }
    if (!ALLOWED_TURNS_PER_GAME.includes(this.settings.turnsPerGame)) {
      return error('INVALID_SETTINGS', 'Turns per game must be 8, 10 or 12.');
    }

    this.match = {
      currentGame: 1,
      scores: { A: 0, B: 0 },
      history: [],
      winnerSeat: null,
    };
    this.lastRound = null;
    this.beginGame(1);
    return { ok: true };
  }

  beginGame(number) {
    const codemakerSeat = number % 2 === 1
      ? this.settings.firstCodemakerSeat
      : otherSeat(this.settings.firstCodemakerSeat);
    this.game = {
      number,
      codemakerSeat,
      breakerSeat: otherSeat(codemakerSeat),
      secretCode: null, // SERVER ONLY until ROUND_OVER
      guesses: [],
    };
    this.match.currentGame = number;
    this.phase = PHASES.CODE_SETTING;
  }

  setCode(playerId, pegs) {
    const participant = this.getParticipant(playerId);
    if (participant && participant.kind === 'spectator') {
      return error('SPECTATOR', 'Spectators cannot take actions.');
    }
    if (this.phase !== PHASES.CODE_SETTING || !this.game) {
      return error('INVALID_PHASE', 'No code is being set right now.');
    }
    if (this.getSeatOfPlayer(playerId) !== this.game.codemakerSeat) {
      return error('NOT_CODEMAKER', 'Only the codemaker can set the secret code.');
    }
    if (!isValidPegs(pegs)) {
      return error('INVALID_PEGS', 'The code must be exactly 4 valid colour pegs.');
    }
    this.game.secretCode = pegs.slice();
    this.phase = PHASES.GUESSING;
    return { ok: true };
  }

  submitGuess(playerId, pegs) {
    const participant = this.getParticipant(playerId);
    if (participant && participant.kind === 'spectator') {
      return error('SPECTATOR', 'Spectators cannot take actions.');
    }
    if (this.phase !== PHASES.GUESSING || !this.game || !this.game.secretCode) {
      return error('INVALID_PHASE', 'No guess can be submitted right now.');
    }
    if (this.getSeatOfPlayer(playerId) !== this.game.breakerSeat) {
      return error('NOT_CODEBREAKER', 'Only the codebreaker can submit guesses.');
    }
    if (!isValidPegs(pegs)) {
      return error('INVALID_PEGS', 'A guess must be exactly 4 valid colour pegs.');
    }

    const feedback = scoreGuess(this.game.secretCode, pegs);
    this.game.guesses.push({ pegs: pegs.slice(), exact: feedback.exact, colourOnly: feedback.colourOnly });

    const guessesUsed = this.game.guesses.length;
    const breakerWon = feedback.exact === CODE_LENGTH;
    const exhausted = guessesUsed >= this.settings.turnsPerGame;
    if (!breakerWon && !exhausted) {
      return { ok: true, roundOver: null };
    }

    const pointsAwarded = computeCodemakerPoints(guessesUsed, breakerWon);
    this.match.scores[this.game.codemakerSeat] += pointsAwarded;
    this.match.history.push({
      game: this.game.number,
      codemakerSeat: this.game.codemakerSeat,
      breakerSeat: this.game.breakerSeat,
      guessesUsed,
      breakerWon,
      pointsAwarded,
    });
    this.phase = PHASES.ROUND_OVER;
    this.lastRound = {
      game: this.game.number,
      breakerWon,
      guessesUsed,
      pointsAwarded,
      secretCode: this.game.secretCode.slice(),
      scores: { ...this.match.scores },
    };
    return { ok: true, roundOver: { ...this.lastRound } };
  }

  /** Called after the host-paced presentation pause at ROUND_OVER. */
  advanceRound() {
    if (this.phase !== PHASES.ROUND_OVER) {
      return error('INVALID_PHASE', 'No round is awaiting advancement.');
    }
    this.lastRound = null;
    if (this.match.currentGame >= this.settings.gamesPerMatch) {
      this.phase = PHASES.MATCH_OVER;
      this.match.winnerSeat = deriveMatchWinner(this.match.scores);
      return { ok: true, matchOver: true };
    }
    this.beginGame(this.match.currentGame + 1);
    return { ok: true, matchOver: false };
  }

  resetToLobby() {
    const removedBotIds = [...this.players.values()].filter((p) => p.isBot).map((p) => p.id);
    for (const id of removedBotIds) this.players.delete(id);
    this.phase = PHASES.LOBBY;
    this.game = null;
    this.lastRound = null;
    this.match = {
      currentGame: 1,
      scores: { A: 0, B: 0 },
      history: [],
      winnerSeat: null,
    };
    // Settings (including speed) and human/spectator sessions intentionally persist.
    return { ok: true, removedBotIds };
  }

  // --- Filtered state snapshots ---

  getPublicState() {
    const g = this.game;
    const guesses = g ? g.guesses : [];
    const turnsPerGame = this.settings.turnsPerGame;
    const revealed = (this.phase === PHASES.ROUND_OVER || this.phase === PHASES.MATCH_OVER) &&
      g && Array.isArray(g.secretCode);

    const state = {
      roomCode: this.roomCode,
      phase: this.phase,
      settings: {
        gamesPerMatch: this.settings.gamesPerMatch,
        turnsPerGame: this.settings.turnsPerGame,
        firstCodemakerSeat: this.settings.firstCodemakerSeat,
      },
      speed: this.settings.speed,
      seats: SEATS.map((seat) => this.getPlayerInSeat(seat))
        .filter(Boolean)
        .map((p) => ({
          seat: p.seat,
          playerId: p.id,
          name: p.name,
          isBot: Boolean(p.isBot),
          connected: Boolean(p.connected),
        })),
      spectators: [...this.spectators.values()].map((s) => ({
        playerId: s.id,
        name: s.name,
        connected: Boolean(s.connected),
      })),
      game: {
        number: g ? g.number : 0,
        gamesPerMatch: this.settings.gamesPerMatch,
        turnsPerGame,
        codemakerSeat: g ? g.codemakerSeat : null,
        breakerSeat: g ? g.breakerSeat : null,
        guessesUsed: guesses.length,
        guessesRemaining: Math.max(0, turnsPerGame - guesses.length),
        guesses: guesses.map((entry) => ({
          pegs: entry.pegs.slice(),
          exact: entry.exact,
          colourOnly: entry.colourOnly,
        })),
        activeSeat: this.phase === PHASES.CODE_SETTING && g ? g.codemakerSeat
          : this.phase === PHASES.GUESSING && g ? g.breakerSeat
          : null,
        // `revealedCode` exists ONLY after ROUND_OVER. Before that, the secret
        // code never appears in any public payload.
        ...(revealed ? { revealedCode: g.secretCode.slice() } : {}),
      },
      match: {
        currentGame: this.match.currentGame,
        scores: { ...this.match.scores },
        history: this.match.history.map((h) => ({ ...h })),
        winnerSeat: this.phase === PHASES.MATCH_OVER ? deriveMatchWinner(this.match.scores) : null,
      },
      ...(this.phase === PHASES.ROUND_OVER && this.lastRound
        ? { lastRound: { ...this.lastRound, secretCode: this.lastRound.secretCode.slice(), scores: { ...this.lastRound.scores } } }
        : {}),
    };
    return state;
  }

  /**
   * Private state per socket. Codemakers get their secret code after setting it;
   * codebreakers and spectators receive exactly the public snapshot (no extras).
   */
  getPrivateStateForPlayer(playerId) {
    const publicState = this.getPublicState();
    const participant = this.getParticipant(playerId);
    if (!participant || participant.kind !== 'player') return publicState;

    const seat = participant.record.seat;
    if (!this.game || seat !== this.game.codemakerSeat) return publicState;

    const hasSecret = (this.phase === PHASES.GUESSING ||
      this.phase === PHASES.ROUND_OVER ||
      this.phase === PHASES.MATCH_OVER) && Array.isArray(this.game.secretCode);

    return {
      ...publicState,
      yourSeat: seat,
      yourRole: 'codemaker',
      ...(hasSecret ? { secretCode: this.game.secretCode.slice() } : {}),
    };
  }
}

module.exports = {
  scoreGuess,
  isValidPegs,
  computeCodemakerPoints,
  deriveMatchWinner,
  otherSeat,
  MastermindGame,
};
