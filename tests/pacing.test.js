'use strict';

const assert = require('assert');
const { PHASES } = require('../server/constants');
const {
  getBotDelayMs,
  HOP_BASE_MS,
  ACCUSATION_HOLD_BASE_MS,
  BOT_BASE_DELAYS,
} = require('../server/index');

console.log('Running presentation pacing tests...');

function fakeGame(overrides = {}) {
  return {
    speed: 1,
    phase: PHASES.AWAIT_ACTION,
    lastEvent: null,
    ...overrides,
  };
}

// Speed contract: 1x is the new slower, readable base (1.5x the old bot
// delays); 3x is half those base delays, i.e. twice the app's old pace.
{
  assert.strictEqual(BOT_BASE_DELAYS.MOVING, 1425, 'old 950ms * 1.5');
  assert.strictEqual(BOT_BASE_DELAYS.DISPROVING, 1350, 'old 900ms * 1.5');
  assert.strictEqual(BOT_BASE_DELAYS.DEFAULT, 1125, 'old 750ms * 1.5');

  assert.strictEqual(getBotDelayMs(fakeGame()), 1125);
  assert.strictEqual(getBotDelayMs(fakeGame({ phase: PHASES.MOVING })), 1425);
  assert.strictEqual(getBotDelayMs(fakeGame({ phase: PHASES.DISPROVING })), 1350);

  // 3x must be exactly twice the previous app's pace.
  assert.strictEqual(BOT_BASE_DELAYS.MOVING / 3, 950 / 2);
  assert.strictEqual(BOT_BASE_DELAYS.DISPROVING / 3, 900 / 2);
  assert.strictEqual(BOT_BASE_DELAYS.DEFAULT / 3, 750 / 2);
  assert.strictEqual(getBotDelayMs(fakeGame({ speed: 3 })), 375);
  assert.strictEqual(getBotDelayMs(fakeGame({ speed: 3, phase: PHASES.MOVING })), 475);
  assert.strictEqual(getBotDelayMs(fakeGame({ speed: 3, phase: PHASES.DISPROVING })), 450);

  // 2x sits between the two.
  assert.strictEqual(getBotDelayMs(fakeGame({ speed: 2 })), 563);
  assert.strictEqual(getBotDelayMs(fakeGame({ speed: 2, phase: PHASES.MOVING })), 713);
  assert.strictEqual(getBotDelayMs(fakeGame({ speed: 2, phase: PHASES.DISPROVING })), 675);
}

// Pawn hop waits: a move event adds one hop per path segment plus a landing
// pause, regardless of whether a bot or a human made the move.
{
  assert.strictEqual(HOP_BASE_MS, 420);
  const moveEvent = {
    type: 'move',
    playerId: 'human-1',
    path: [
      { type: 'corridor', x: 0, y: 0 },
      { type: 'corridor', x: 0, y: 1 },
      { type: 'corridor', x: 0, y: 2 },
      { type: 'corridor', x: 0, y: 3 },
      { type: 'corridor', x: 0, y: 4 },
      { type: 'corridor', x: 0, y: 5 },
      { type: 'room', roomId: 'study' },
    ],
  };
  const g1 = fakeGame({ phase: PHASES.MAY_SUGGEST, lastEvent: moveEvent });
  assert.strictEqual(getBotDelayMs(g1), 1125 + 6 * 420 + 650);
  assert.strictEqual(getBotDelayMs({ ...g1, speed: 2 }), Math.round((1125 + 6 * 420 + 650) / 2));
  assert.strictEqual(getBotDelayMs({ ...g1, speed: 3 }), Math.round((1125 + 6 * 420 + 650) / 3));

  // Same wait when the move belongs to a bot (actingBotId is no longer needed).
  const botMove = { ...moveEvent, playerId: 'bot-1' };
  assert.strictEqual(getBotDelayMs({ ...g1, lastEvent: botMove }), 1125 + 6 * 420 + 650);

  // A malformed/empty path still gets the landing pause, never NaN.
  assert.strictEqual(getBotDelayMs({ ...g1, lastEvent: { type: 'move', path: [] } }), 1125 + 650);
  assert.strictEqual(getBotDelayMs({ ...g1, lastEvent: { type: 'move' } }), 1125 + 650);
}

// Secret passages, suggestions, disproves, accusations and ordinary turns.
{
  const passage = fakeGame({
    phase: PHASES.MAY_SUGGEST,
    lastEvent: { type: 'secret_passage', playerId: 'anyone', fromRoomId: 'kitchen', toRoomId: 'study' },
  });
  assert.strictEqual(getBotDelayMs(passage), 1125 + 900);
  assert.strictEqual(getBotDelayMs({ ...passage, speed: 3 }), Math.round((1125 + 900) / 3));

  const waitingToDisprove = fakeGame({
    phase: PHASES.DISPROVING,
    lastEvent: { type: 'suggestion', playerId: 'p1', disproverId: 'p2' },
  });
  assert.strictEqual(getBotDelayMs(waitingToDisprove), 1350 + 1000);
  assert.strictEqual(getBotDelayMs({ ...waitingToDisprove, speed: 3 }), 783);

  const nobodyDisproved = fakeGame({
    phase: PHASES.POST_SUGGEST,
    lastEvent: { type: 'suggestion', playerId: 'p1', disproverId: null },
  });
  assert.strictEqual(getBotDelayMs(nobodyDisproved), 1125 + 1000 + 1200);
  assert.strictEqual(getBotDelayMs({ ...nobodyDisproved, speed: 2 }), 1663);
  assert.strictEqual(getBotDelayMs({ ...nobodyDisproved, speed: 3 }), 1108);

  const disproved = fakeGame({
    phase: PHASES.POST_SUGGEST,
    lastEvent: { type: 'disprove', playerId: 'p2', suggesterId: 'p1' },
  });
  assert.strictEqual(getBotDelayMs(disproved), 1125 + 1800);
  assert.strictEqual(getBotDelayMs({ ...disproved, speed: 3 }), 975);

  const accusation = fakeGame({
    phase: PHASES.AWAIT_ACTION,
    lastEvent: { type: 'accusation', playerId: 'p1', correct: false, gameOver: false },
  });
  assert.strictEqual(ACCUSATION_HOLD_BASE_MS, 4500);
  assert.strictEqual(getBotDelayMs(accusation), 1125 + 4500);
  assert.strictEqual(getBotDelayMs({ ...accusation, speed: 2 }), 2813);
  assert.strictEqual(getBotDelayMs({ ...accusation, speed: 3 }), 1875);

  // Roll/end events do not add extra waits beyond the phase base.
  assert.strictEqual(getBotDelayMs(fakeGame({ phase: PHASES.MOVING, lastEvent: { type: 'roll' } })), 1425);
  assert.strictEqual(getBotDelayMs(fakeGame({ phase: PHASES.AWAIT_ACTION, lastEvent: { type: 'turn_end' } })), 1125);
}

console.log('✅ All presentation pacing tests passed!');
