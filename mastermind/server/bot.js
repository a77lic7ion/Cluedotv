'use strict';

const { COLOUR_IDS, PHASES, CODE_LENGTH } = require('./constants');
const { scoreGuess } = require('./game');

// All 6^4 = 1296 codes in canonical order (duplicates included, no blanks).
const ALL_CODES = [];
for (const a of COLOUR_IDS) {
  for (const b of COLOUR_IDS) {
    for (const c of COLOUR_IDS) {
      for (const d of COLOUR_IDS) ALL_CODES.push([a, b, c, d]);
    }
  }
}

// 1122 in colour indices: red, red, blue, blue (PRD §FR-9 / §6.3).
const BOT_OPENING = [COLOUR_IDS[0], COLOUR_IDS[0], COLOUR_IDS[1], COLOUR_IDS[1]];

function randomIndex(length, rng = Math.random) {
  const i = Math.floor(rng() * length);
  return Math.max(0, Math.min(length - 1, i));
}

/** Bot codemaker: uniform random pick from all 1296 codes. Pure. */
function pickCodemakerCode(rng = Math.random) {
  return ALL_CODES[randomIndex(ALL_CODES.length, rng)].slice();
}

/**
 * Codes still consistent with all public guess/feedback history.
 * Takes ONLY public history — never the secret code.
 */
function consistentCodes(history = []) {
  const rows = Array.isArray(history) ? history : [];
  return ALL_CODES.filter((candidate) =>
    rows.every((row) => {
      const fb = scoreGuess(candidate, row.pegs);
      return fb.exact === row.exact && fb.colourOnly === row.colourOnly;
    })
  );
}

/** Bot codebreaker: 1122 opening, then uniform random from consistent candidates. */
function pickBreakerGuess(history = [], rng = Math.random) {
  const rows = Array.isArray(history) ? history : [];
  if (rows.length === 0) return BOT_OPENING.slice();
  const candidates = consistentCodes(rows);
  if (candidates.length === 0) return BOT_OPENING.slice();
  return candidates[randomIndex(candidates.length, rng)].slice();
}

/**
 * Bot brain driven solely by a public state snapshot. This module has no access
 * to the server's hidden code.
 */
class BotBrain {
  constructor(playerId, rng = Math.random) {
    this.playerId = playerId;
    this.rng = rng;
  }

  decide(publicState) {
    if (!publicState || !publicState.game) return null;
    const seatEntry = (publicState.seats || []).find((s) => s.playerId === this.playerId);
    if (!seatEntry) return null;
    const seat = seatEntry.seat;
    const g = publicState.game;

    if (publicState.phase === PHASES.CODE_SETTING && seat === g.codemakerSeat) {
      return { type: 'code:set', pegs: pickCodemakerCode(this.rng) };
    }
    if (publicState.phase === PHASES.GUESSING && seat === g.breakerSeat) {
      return { type: 'guess:submit', pegs: pickBreakerGuess(g.guesses || [], this.rng) };
    }
    return null;
  }
}

module.exports = {
  ALL_CODES,
  BOT_OPENING,
  CODE_LENGTH,
  pickCodemakerCode,
  consistentCodes,
  pickBreakerGuess,
  BotBrain,
};
