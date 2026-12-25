'use strict';

const assert = require('assert');
const { CluedoGame } = require('../server/game');
const { BotBrain } = require('../server/bot');
const { PHASES } = require('../server/constants');

console.log('Running bot AI tests...');

const g = new CluedoGame('BOTS');
for (let i = 0; i < 4; i++) {
  const res = g.addBot();
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.player.isBot, true);
}

// Verify removeBot works in lobby
const extra = g.addBot();
assert.strictEqual(extra.ok, true);
assert.strictEqual(g.players.size, 5);
const rem = g.removeBot(extra.player.id);
assert.strictEqual(rem.ok, true);
assert.strictEqual(g.players.size, 4);

const start = g.startGame();
assert.strictEqual(start.ok, true);

const brains = new Map();
for (const p of g.players.values()) {
  const b = new BotBrain(p.id);
  b.seedHand(p.hand);
  brains.set(p.id, b);
}

let steps = 0;
let suggestionsMade = 0;
let disprovesMade = 0;

while (g.phase !== PHASES.GAME_OVER && steps < 1000) {
  steps++;
  let actingId = null;
  if (g.phase === PHASES.DISPROVING && g.pendingDisprove) {
    actingId = g.pendingDisprove.disproverId;
  } else {
    actingId = g.getCurrentPlayer().id;
  }
  const brain = brains.get(actingId);
  const action = brain.decide(g);
  assert(action, `Bot ${actingId} returned null action in phase ${g.phase}`);

  if (action.type === 'roll') assert(g.rollDice(actingId).ok);
  else if (action.type === 'move') assert(g.move(actingId, action.payload.destinationId).ok);
  else if (action.type === 'use_passage') assert(g.useSecretPassage(actingId).ok);
  else if (action.type === 'stay') assert(g.stayAndSuggest(actingId).ok);
  else if (action.type === 'suggest') {
    const r = g.makeSuggestion(actingId, action.payload);
    assert(r.ok, r.error?.message);
    suggestionsMade++;
  } else if (action.type === 'disprove') {
    const r = g.chooseDisproveCard(actingId, action.payload.cardId);
    assert(r.ok, r.error?.message);
    brains.get(r.suggesterId).recordRevealedCard(r.cardId);
    g.acknowledgeReveal(r.suggesterId);
    disprovesMade++;
  } else if (action.type === 'accuse') {
    const r = g.makeAccusation(actingId, action.payload);
    assert(r.ok, r.error?.message);
    assert.strictEqual(r.correct, true, 'Logical deduction accusation must be correct!');
  } else if (action.type === 'end') {
    assert(g.endTurn(actingId).ok);
  }
}

console.log(`  Simulated ${steps} bot actions (${suggestionsMade} suggestions, ${disprovesMade} disproves), phase=${g.phase}`);
assert(suggestionsMade > 0, 'Bots should make suggestions');
assert(disprovesMade > 0, 'Bots should disprove suggestions');

console.log('✅ All bot AI tests passed!');
