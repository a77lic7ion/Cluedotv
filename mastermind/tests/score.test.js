'use strict';

const assert = require('assert');
const { COLOUR_IDS } = require('../server/constants');
const {
  scoreGuess,
  computeCodemakerPoints,
  deriveMatchWinner,
  isValidPegs,
} = require('../server/game');

console.log('Running scoreGuess (§6.1) and scoring (§6.2) tests...');

const R = 'red', B = 'blue', G = 'green', Y = 'yellow', K = 'black', W = 'white';

// All 8 test vectors verbatim from PRD §6.1.
const vectors = [
  { secret: [R, R, B, B], guess: [R, R, R, B], exact: 3, colourOnly: 0, note: 'Rules example: third red earns nothing' },
  { secret: [R, B, G, Y], guess: [B, R, Y, G], exact: 0, colourOnly: 4, note: 'All colours right, all places wrong' },
  { secret: [R, R, G, Y], guess: [R, Y, R, R], exact: 1, colourOnly: 2, note: 'One exact; leftover matches 2' },
  { secret: [B, B, B, B], guess: [B, R, R, R], exact: 1, colourOnly: 0, note: 'Extra guessed colours earn nothing' },
  { secret: [R, G, B, Y], guess: [R, G, B, Y], exact: 4, colourOnly: 0, note: 'Exact hit — game won' },
  { secret: [R, G, B, Y], guess: [W, W, W, W], exact: 0, colourOnly: 0, note: 'No matches at all' },
  { secret: [R, R, R, R], guess: [R, R, B, B], exact: 2, colourOnly: 0, note: 'Duplicates in guess beyond code earn nothing' },
  { secret: [Y, K, W, R], guess: [R, Y, K, W], exact: 0, colourOnly: 4, note: 'Rotation of whole code' },
];

for (const v of vectors) {
  assert.deepStrictEqual(scoreGuess(v.secret, v.guess), { exact: v.exact, colourOnly: v.colourOnly }, v.note);
  console.log(`  ✓ ${v.secret.join(',')} vs ${v.guess.join(',')} -> ${v.exact} red, ${v.colourOnly} white (${v.note})`);
}

// Symmetry spot-checks: exact count is symmetric; colour-only may differ with duplicates.
for (const v of vectors) {
  assert.strictEqual(scoreGuess(v.guess, v.secret).exact, v.exact, `exact symmetry for ${v.note}`);
}
assert.deepStrictEqual(scoreGuess([R, R, B, B], [R, B, R, B]), { exact: 2, colourOnly: 2 });
assert.deepStrictEqual(scoreGuess([R, B, R, B], [R, R, B, B]), { exact: 2, colourOnly: 2 });

// All-same-colour codes: 6^4 = 1296 possible codes, 6 uniform codes.
for (const c of COLOUR_IDS) {
  const code = [c, c, c, c];
  assert.deepStrictEqual(scoreGuess(code, code), { exact: 4, colourOnly: 0 });
  assert.deepStrictEqual(scoreGuess(code, [R, B, G, Y]), {
    exact: [R, B, G, Y].includes(c) ? 1 : 0,
    colourOnly: 0,
  });
  assert.deepStrictEqual(scoreGuess(code, [W, W, W, W]), { exact: c === W ? 4 : 0, colourOnly: 0 });
}
assert.strictEqual(COLOUR_IDS.length ** 4, 1296);

// Peg validation
assert.strictEqual(isValidPegs([R, R, B, B]), true);
assert.strictEqual(isValidPegs([R, R, B]), false);
assert.strictEqual(isValidPegs([R, R, B, B, B]), false);
assert.strictEqual(isValidPegs([R, R, 'orange', B]), false);
assert.strictEqual(isValidPegs(null), false);

// §6.2 worked example: Ana 10, Ben 20, Ben wins.
const fixture = [
  { codemaker: 'Ana', breakerWon: true, guessesUsed: 6, pointsAwarded: 6 },
  { codemaker: 'Ben', breakerWon: false, guessesUsed: 10, pointsAwarded: 11 },
  { codemaker: 'Ana', breakerWon: true, guessesUsed: 4, pointsAwarded: 4 },
  { codemaker: 'Ben', breakerWon: true, guessesUsed: 9, pointsAwarded: 9 },
];
const totals = { Ana: 0, Ben: 0 };
for (const row of fixture) {
  assert.strictEqual(computeCodemakerPoints(row.guessesUsed, row.breakerWon), row.pointsAwarded);
  totals[row.codemaker] += row.pointsAwarded;
}
assert.deepStrictEqual(totals, { Ana: 10, Ben: 20 });
assert.strictEqual(deriveMatchWinner({ A: 10, B: 20 }), 'B');
assert.strictEqual(deriveMatchWinner({ A: 7, B: 7 }), null);
assert.strictEqual(computeCodemakerPoints(8, false), 9);

console.log('score.test.js: ALL PASS');