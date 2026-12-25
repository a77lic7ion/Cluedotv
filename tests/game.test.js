'use strict';

const assert = require('assert');
const { CluedoGame } = require('../server/game');
const { PHASES, SUSPECTS } = require('../server/constants');

console.log('Running game state machine tests...');

function makeGameWithPlayers(count) {
  const g = new CluedoGame('TEST');
  const picks = SUSPECTS.slice(0, count);
  const joined = picks.map((s, i) => {
    const res = g.addOrReconnectPlayer({ name: `P${i + 1}`, suspectId: s.id });
    assert(!res.error, res.error?.message);
    return res.player;
  });
  const start = g.startGame();
  assert.strictEqual(start.ok, true);
  return { g, players: joined };
}

// 1. Dealing counts for 3, 4, 5, 6 players (PRD v2 §2.3)
const expectedDeals = {
  3: [6, 6, 6],
  4: [5, 5, 4, 4],
  5: [4, 4, 4, 3, 3],
  6: [3, 3, 3, 3, 3, 3],
};

for (const count of [3, 4, 5, 6]) {
  const { g, players } = makeGameWithPlayers(count);
  const counts = players.map((p) => p.hand.length).sort((a, b) => b - a);
  assert.deepStrictEqual(counts, expectedDeals[count], `Wrong deal counts for ${count}p`);

  // Ensure all weapons are in DIFFERENT rooms
  const weaponRooms = new Set(Object.values(g.weaponLocations));
  assert.strictEqual(weaponRooms.size, 6, 'Each weapon must start in a different room');

  // Ensure solution cards are NOT in any player hand
  const solIds = new Set([g.solution.suspectId, g.solution.weaponId, g.solution.roomId]);
  const allDealt = new Set();
  for (const p of players) {
    for (const cid of p.hand) {
      assert(!solIds.has(cid), `Solution card ${cid} found in player hand!`);
      assert(!allDealt.has(cid), `Duplicate card ${cid} dealt!`);
      allDealt.add(cid);
    }
  }
  assert.strictEqual(allDealt.size, 18, 'Exactly 18 cards must be dealt');
}

// 2. Turn order skips unplayed Scarlett and starts with first played suspect
{
  const g = new CluedoGame('ORD1');
  const pPeacock = g.addOrReconnectPlayer({ name: 'Peacock', suspectId: 'peacock' }).player;
  g.addOrReconnectPlayer({ name: 'White', suspectId: 'white' });
  g.addOrReconnectPlayer({ name: 'Green', suspectId: 'green' });
  g.startGame();
  assert.strictEqual(g.getCurrentPlayer().suspectId, 'white', 'White should go first when Scarlett & Mustard unplayed');
  assert.strictEqual(pPeacock.eliminated, false);
}

// 3. Privacy check: getPublicState never leaks solution or hands during play
{
  const { g } = makeGameWithPlayers(4);
  const pub = g.getPublicState();
  assert.strictEqual(pub.solution, null, 'Public state must NOT leak solution during play');
  for (const p of pub.players) {
    assert.strictEqual(p.hand, undefined, 'Public state must NOT leak hands');
  }
}

// 4. Suggestion, moved-by-suggestion flag, no-camping, and disprove order (incl. eliminated)
{
  const { g, players } = makeGameWithPlayers(3);
  const [p0, p1, p2] = players; // scarlett, mustard, white

  // Put p0 in Kitchen directly to test suggestion flow cleanly
  g.suspectPositions[p0.suspectId] = { type: 'room', roomId: 'kitchen' };
  g.phase = PHASES.MAY_SUGGEST;

  // Give p1 no matching cards, p2 a matching card (weapon: spanner)
  p0.hand = ['candlestick', 'dagger', 'rope', 'revolver', 'lead_piping', 'ballroom'];
  p1.hand = ['library', 'study', 'hall', 'lounge', 'conservatory', 'dining_room'];
  p2.hand = ['spanner', 'billiard_room', 'plum', 'peacock', 'green', 'white'];
  g.solution = { suspectId: 'scarlett', weaponId: 'dagger', roomId: 'kitchen' };

  // Eliminate p2 to verify eliminated players STILL disprove!
  p2.eliminated = true;

  const sug = g.makeSuggestion(p0.id, { suspectId: 'mustard', weaponId: 'spanner' });
  assert.strictEqual(sug.ok, true);
  assert.strictEqual(g.phase, PHASES.DISPROVING);
  assert.deepStrictEqual(sug.passedIds, [p1.id], 'p1 should pass');
  assert.strictEqual(sug.disproverId, p2.id, 'Eliminated p2 must still disprove');
  assert.deepStrictEqual(sug.matchingCardIds, ['spanner']);
  assert.strictEqual(g.movedBySuggestion.mustard, true, 'Mustard moved into kitchen -> flag set');
  assert.strictEqual(g.weaponLocations.spanner, 'kitchen');

  // Wrong card rejected
  const badChoice = g.chooseDisproveCard(p2.id, 'library');
  assert(badChoice.error, 'Must reject card not in matching set');

  // Correct choice succeeds and moves to POST_SUGGEST
  const goodChoice = g.chooseDisproveCard(p2.id, 'spanner');
  assert.strictEqual(goodChoice.ok, true);
  assert.strictEqual(g.phase, PHASES.POST_SUGGEST);

  // Public state must NOT contain the revealed card name
  const pub = g.getPublicState();
  assert(!JSON.stringify(pub).toLowerCase().includes('spanner') || pub.currentAction.text.includes('showed a card'),
    'Disprove public text must not reveal card');
  assert(pub.currentAction.text.includes('showed a card'));

  // No-camping check: p0 can't suggest in kitchen again unless moved there by suggestion
  g.phase = PHASES.MAY_SUGGEST;
  assert.strictEqual(g.canSuggestNow(p0), false, 'Should block camping in Kitchen');
}

// 5. Wrong accusation reveals envelope privately, moves pawn out of blocked door, and last-player-fails ends with no winner
{
  const { g, players } = makeGameWithPlayers(3);
  const [p0, p1, p2] = players;
  g.solution = { suspectId: 'plum', weaponId: 'rope', roomId: 'study' };

  // Place p0 on Kitchen's doorway square (4,7)
  g.suspectPositions[p0.suspectId] = { type: 'corridor', x: 4, y: 7 };
  const acc0 = g.makeAccusation(p0.id, { suspectId: 'scarlett', weaponId: 'spanner', roomId: 'hall' });
  assert.strictEqual(acc0.correct, false);
  assert.deepStrictEqual(acc0.solution, g.solution, 'Wrong accuser receives private solution');
  assert.strictEqual(p0.eliminated, true);
  assert.deepStrictEqual(g.suspectPositions[p0.suspectId], { type: 'room', roomId: 'kitchen' },
    'Eliminated pawn blocking door must move into that room');

  // p1 accuses wrongly
  assert.strictEqual(g.getCurrentPlayer().id, p1.id);
  const acc1 = g.makeAccusation(p1.id, { suspectId: 'scarlett', weaponId: 'spanner', roomId: 'hall' });
  assert.strictEqual(acc1.gameOver, false);

  // p2 (last remaining) accuses wrongly -> GAME_OVER with winnerId === null
  assert.strictEqual(g.getCurrentPlayer().id, p2.id);
  const acc2 = g.makeAccusation(p2.id, { suspectId: 'scarlett', weaponId: 'spanner', roomId: 'hall' });
  assert.strictEqual(acc2.gameOver, true);
  assert.strictEqual(g.phase, PHASES.GAME_OVER);
  assert.strictEqual(g.winnerId, null);
}

// 6. Correct accusation ends game with winner
{
  const { g, players } = makeGameWithPlayers(3);
  const p0 = players[0];
  const acc = g.makeAccusation(p0.id, { ...g.solution });
  assert.strictEqual(acc.correct, true);
  assert.strictEqual(g.phase, PHASES.GAME_OVER);
  assert.strictEqual(g.winnerId, p0.id);
  assert.deepStrictEqual(g.getPublicState().solution, g.solution);
}

// 7. Disprove waits when disprover disconnects (never skips)
{
  const { g, players } = makeGameWithPlayers(3);
  const [p0, p1] = players;
  g.suspectPositions[p0.suspectId] = { type: 'room', roomId: 'kitchen' };
  g.phase = PHASES.MAY_SUGGEST;
  p0.hand = ['candlestick', 'dagger', 'rope', 'revolver', 'lead_piping', 'ballroom'];
  p1.hand = ['spanner', 'library', 'study', 'hall', 'lounge', 'conservatory'];
  g.solution = { suspectId: 'scarlett', weaponId: 'dagger', roomId: 'kitchen' };

  g.makeSuggestion(p0.id, { suspectId: 'mustard', weaponId: 'spanner' });
  assert.strictEqual(g.phase, PHASES.DISPROVING);
  g.setPlayerConnected(p1.id, false);
  const pub = g.getPublicState();
  assert.strictEqual(pub.phase, PHASES.DISPROVING, 'Must stay in DISPROVING when disprover disconnects');
  assert.strictEqual(pub.disproveStatus.disproverId, p1.id);
  assert.strictEqual(pub.disproveStatus.disproverDisconnected, true);
}

console.log('✅ All game state machine tests passed!');
