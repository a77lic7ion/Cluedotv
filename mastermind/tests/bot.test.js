'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  ALL_CODES,
  BOT_OPENING,
  pickCodemakerCode,
  consistentCodes,
  pickBreakerGuess,
  BotBrain,
} = require('../server/bot');
const { scoreGuess, MastermindGame } = require('../server/game');
const { COLOUR_IDS, PHASES } = require('../server/constants');

console.log('Running bot fairness tests...');

const R = 'red', B = 'blue', G = 'green', Y = 'yellow', K = 'black', W = 'white';

// Deterministic seeded RNG for repeatable empirical checks.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function rng() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 1. Codemaker: uniform pick shape from all 1296 codes (no socket, no secret input)
assert.strictEqual(ALL_CODES.length, 1296);
assert.strictEqual(new Set(ALL_CODES.map((c) => c.join(','))).size, 1296);
const codeSet = new Set(ALL_CODES.map((c) => c.join(',')));
const rng = mulberry32(1972);
const firstColourCounts = Object.fromEntries(COLOUR_IDS.map((id) => [id, 0]));
for (let i = 0; i < 600; i++) {
  const code = pickCodemakerCode(rng);
  assert.strictEqual(code.length, 4);
  assert.strictEqual(codeSet.has(code.join(',')), true);
  firstColourCounts[code[0]] += 1;
}
for (const id of COLOUR_IDS) {
  assert.ok(firstColourCounts[id] > 60 && firstColourCounts[id] < 140,
    `uniform distribution check for ${id}: ${firstColourCounts[id]}`);
}
assert.ok(BotBrain.length <= 2, 'BotBrain takes only playerId and optional rng — no secret');
console.log('  ✓ codemaker picks uniformly from all 1296 codes');

// 2. Static fairness guard: bot.js has no path to the secret code field.
const botSource = fs.readFileSync(path.join(__dirname, '..', 'server', 'bot.js'), 'utf8');
assert.strictEqual(botSource.includes('secretCode'), false, 'bot.js must never reference secretCode');
assert.strictEqual(botSource.includes('.game.secret'), false);
console.log('  ✓ bot.js contains no reference to the secret code');

// 3. Breaker opening is always 1122 = red, red, blue, blue.
assert.deepStrictEqual(BOT_OPENING, [R, R, B, B]);
for (let i = 0; i < 10; i++) {
  assert.deepStrictEqual(pickBreakerGuess([], mulberry32(i + 1)), [R, R, B, B]);
}

// Helper: simulate a breaker against a secret using ONLY public feedback history.
function simulateBreaker(secret, seed, maxGuesses = 10) {
  const guessRng = mulberry32(seed);
  const history = [];
  for (let turn = 1; turn <= maxGuesses; turn++) {
    const guess = pickBreakerGuess(history, guessRng);
    assert.strictEqual(guess.length, 4);
    const consistent = consistentCodes(history);
    assert.ok(consistent.length > 0, 'consistent set must never be empty for real feedback');
    assert.strictEqual(consistent.some((c) => c.join(',') === guess.join(',')), true,
      `guess ${guess.join(',')} must be a consistent candidate on turn ${turn}`);
    const fb = scoreGuess(secret, guess);
    history.push({ pegs: guess, exact: fb.exact, colourOnly: fb.colourOnly });
    if (fb.exact === 4) return { broken: true, guesses: turn, history };
  }
  return { broken: false, guesses: maxGuesses, history };
}

// 4. Consistency across 20 sampled secrets (random + duplicate-heavy).
const extraRng = mulberry32(4242);
const samples = [];
for (let i = 0; i < 20; i++) {
  samples.push(Array.from({ length: 4 }, () => COLOUR_IDS[Math.floor(extraRng() * 6)]));
}
for (let i = 0; i < samples.length; i++) {
  const result = simulateBreaker(samples[i], 900 + i);
  assert.strictEqual(result.broken, true, `consistent candidate strategy failed for sample ${i}`);
}
console.log('  ✓ every breaker guess is in the consistent set (20 sampled secrets)');

// 5. Empirical acceptance: at least 9 of 10 sampled secrets broken within 10 guesses.
const fixedSecrets = [
  [R, R, B, B], [B, B, B, B], [R, B, G, Y], [Y, K, W, R],
  [W, W, W, W], [G, G, Y, Y], [K, R, W, B], [R, R, R, B],
  [B, G, Y, K], [W, Y, G, R],
];
let brokenCount = 0;
const turnsUsed = [];
fixedSecrets.forEach((secret, idx) => {
  const result = simulateBreaker(secret, 3000 + idx, 10);
  if (result.broken) brokenCount += 1;
  turnsUsed.push(result.broken ? result.guesses : 'FAIL');
});
assert.ok(brokenCount >= 9, `expected >= 9/10 breaks, got ${brokenCount}/10`);
console.log(`  ✓ empirical break rate: ${brokenCount}/10 within 10 guesses (turns: ${turnsUsed.join(', ')})`);

// 6. BotBrain.decide uses public state only, acts only in its phase and seat.
{
  const g = new MastermindGame('BOTTEST');
  const human = g.addOrReconnectPlayer({ name: 'Human' });
  const bot = g.addBot();
  assert.strictEqual(g.startGame().ok, true);
  const pub = g.getPublicState();
  assert.strictEqual(JSON.stringify(pub).includes('secretCode'), false);

  const cmSeat = g.game.codemakerSeat;
  const brSeat = g.game.breakerSeat;
  const botSeat = bot.player.seat;
  const humanSeat = human.player.seat;
  const brain = new BotBrain(bot.player.id, mulberry32(77));

  if (botSeat === cmSeat) {
    const action = brain.decide(pub);
    assert.strictEqual(action?.type, 'code:set');
    assert.strictEqual(codeSet.has(action.pegs.join(',')), true);
    assert.strictEqual(g.setCode(bot.player.id, action.pegs).ok, true);
    const guessingPub = g.getPublicState();
    assert.strictEqual(brain.decide(guessingPub), null, 'codemaker bot must not guess');
    const humanBrain = new BotBrain(human.player.id, mulberry32(78));
    const guess = humanBrain.decide(guessingPub);
    assert.strictEqual(guess?.type, 'guess:submit');
    assert.deepStrictEqual(guess.pegs, [R, R, B, B]);
  } else {
    assert.strictEqual(botSeat, brSeat);
    assert.strictEqual(brain.decide(pub), null, 'breaker bot must not set code');
    assert.strictEqual(g.setCode(human.player.id, [R, R, B, B]).ok, true);
    const action = brain.decide(g.getPublicState());
    assert.strictEqual(action?.type, 'guess:submit');
    assert.deepStrictEqual(action.pegs, [R, R, B, B]);
  }
  assert.strictEqual(brain.decide({ ...pub, phase: PHASES.ROUND_OVER }), null);
  assert.strictEqual(brain.decide(null), null);
}
console.log('  ✓ BotBrain decides from public state only, in the correct phase/seat');

console.log('bot.test.js: ALL PASS');
