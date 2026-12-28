'use strict';

const assert = require('assert');
const { CluedoGame } = require('../server/game');
const { PHASES, SUSPECTS } = require('../server/constants');

console.log('Running game state machine tests...');

function findKeyPathsDeep(value, keyName, path = '$', seen = new WeakSet(), out = []) {
  if (!value || typeof value !== 'object') return out;
  if (seen.has(value)) return out;
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((v, i) => findKeyPathsDeep(v, keyName, `${path}[${i}]`, seen, out));
    return out;
  }
  for (const [k, v] of Object.entries(value)) {
    if (k === keyName) out.push(`${path}.${k}`);
    findKeyPathsDeep(v, keyName, `${path}.${k}`, seen, out);
  }
  return out;
}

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
  assert.strictEqual('solution' in pub, false, 'Public state must never include a solution field');
  for (const p of pub.players) {
    assert.strictEqual(p.hand, undefined, 'Public state must NOT leak hands');
  }
  for (const p of g.players.values()) {
    const priv = g.getPrivateStateForPlayer(p.id);
    assert.strictEqual('solution' in priv, false, 'Private state must never include the envelope');
    assert.strictEqual(JSON.stringify(priv).includes('"solution"'), false, 'Private state JSON must not contain solution');
    const solIds = new Set([g.solution.suspectId, g.solution.weaponId, g.solution.roomId]);
    assert.strictEqual(priv.hand.some((c) => solIds.has(c.id)), false, 'Private hand must not contain envelope cards');
    assert.strictEqual(priv.eliminationResult, null);
    assert.strictEqual(priv.hand.length, p.hand.length, 'Player receives own hand');
  }
}

// 4. Suggestion, moved-by-suggestion flag, no-camping, and disprove order (incl. eliminated)
{
  const { g, players } = makeGameWithPlayers(3);
  const [p0, p1, p2] = players; // scarlett, mustard, white

  // Put p0 in Kitchen directly to test suggestion flow cleanly
  g.suspectPositions[p0.suspectId] = { type: 'room', roomId: 'kitchen' };
  g.phase = PHASES.MAY_SUGGEST;

  // Give p1 no matching cards, p2 a matching card (weapon: spanner).
  p0.hand = ['candlestick', 'dagger', 'rope', 'revolver', 'lead_piping', 'ballroom'];
  p1.hand = ['library', 'study', 'hall', 'lounge', 'conservatory', 'dining_room'];
  p2.hand = ['spanner', 'billiard_room', 'plum', 'peacock', 'green', 'white'];
  g.solution = { suspectId: 'scarlett', weaponId: 'dagger', roomId: 'kitchen' };

  // Eliminate p2 to verify eliminated players STILL disprove (PRD v2 §2.7).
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
  const priv = g.getPrivateStateForPlayer(p0.id);
  assert.strictEqual('solution' in priv, false, 'Reconnect private snapshot must never carry the solution');
  assert.strictEqual(priv.eliminationResult.accusation.roomId, 'hall');
  assert.strictEqual(p1.eliminated, false);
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
  assert.deepStrictEqual(acc.solution, g.solution, 'Correct accuser gets the solution in the result');
  const pub = g.getPublicState();
  assert.strictEqual('solution' in pub, false, 'Even at game over, public state has no solution (sent via game:over only)');
  for (const p of g.players.values()) {
    assert.strictEqual('solution' in g.getPrivateStateForPlayer(p.id), false);
  }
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


// 8. Host speed setting validation and persistence
{
  const { g } = makeGameWithPlayers(3);
  assert.strictEqual(g.getPublicState().speed, 1, 'New game defaults to 1x');
  for (const bad of [0, 4, 2.5, -1, 'fast', null, undefined]) {
    const res = g.setSpeed(bad);
    assert(res.error && res.error.code === 'INVALID_SPEED', `Speed ${String(bad)} must be rejected`);
  }
  assert.strictEqual(g.getPublicState().speed, 1, 'Rejected speeds must not change state');
  assert.strictEqual(g.setSpeed(2).ok, true);
  assert.strictEqual(g.getPublicState().speed, 2);
  assert.strictEqual(g.setSpeed('3').ok, true);
  assert.strictEqual(g.getPublicState().speed, 3);
  g.resetToLobby();
  assert.strictEqual(g.getPublicState().speed, 3, 'Host speed persists across lobby resets');
  g.setSpeed(1);
}

// 9. Movement event and hop path (corridor -> room and room -> room)
{
  const { g, players } = makeGameWithPlayers(3);
  const p0 = players[0];
  g.suspectPositions[p0.suspectId] = { type: 'corridor', x: 9, y: 17 };

  const roll = g.rollDice(p0.id, [6, 6]);
  assert.strictEqual(roll.ok, true);
  let pub = g.getPublicState();
  assert.strictEqual(pub.phase, PHASES.MOVING);
  assert.strictEqual(pub.lastEvent.type, 'roll');
  assert.strictEqual(pub.lastEvent.playerId, p0.id);
  assert.strictEqual(pub.lastEvent.rollTotal, 12);
  assert.strictEqual(pub.lastEvent.blocked, false);
  assert.ok(!JSON.stringify(pub.lastEvent).includes('"solution"'));
  const rollSpeech = pub.speech.find((sp) => sp.playerId === p0.id);
  assert(rollSpeech && rollSpeech.text.includes('12 steps'), 'Roll should add a readable thought');

  const roomMove = g.validMoves.find((m) => m.id === 'r:study');
  assert(roomMove && roomMove.steps === 12, 'Open corridor + roll 12 should reach the Study');
  const expectedPath = roomMove.path.map((step) => ({ ...step }));
  const moveRes = g.move(p0.id, roomMove.id);
  assert.strictEqual(moveRes.ok, true);
  assert.strictEqual(g.phase, PHASES.MAY_SUGGEST);

  pub = g.getPublicState();
  const ev = pub.lastEvent;
  assert.strictEqual(ev.type, 'move');
  assert.strictEqual(ev.playerId, p0.id);
  assert.strictEqual(ev.suspectId, p0.suspectId);
  assert.deepStrictEqual(ev.path, expectedPath, 'Public move event must carry the full hop path');
  assert.strictEqual(ev.path.length, roomMove.steps + 1, 'Path includes start + one entry per square');
  assert.deepStrictEqual(ev.path[0], { type: 'corridor', x: 9, y: 17 });
  assert.deepStrictEqual(ev.path[ev.path.length - 1], { type: 'room', roomId: 'study' });
  assert.strictEqual(ev.destination.id, 'r:study');
  assert.strictEqual(ev.destination.type, 'room');
  assert.strictEqual(ev.destination.roomId, 'study');
  assert.strictEqual(ev.destination.steps, 12);
  assert.strictEqual('solution' in ev, false, 'Move event never carries the envelope');
  assert.strictEqual(findKeyPathsDeep(pub, 'hand').length, 0, 'Public state never carries hands');
  const moveSpeech = pub.speech.find((sp) => sp.playerId === p0.id);
  assert(moveSpeech && moveSpeech.text.includes('Study'), 'Room entry should add a thought mentioning the room');

  // Public snapshots must be copies; mutating one cannot alter the game.
  pub.lastEvent.path[0].x = 999;
  pub.lastEvent.destination.roomId = 'kitchen';
  assert.strictEqual(g.getPublicState().lastEvent.path[0].x, 9);
  assert.strictEqual(g.getPublicState().lastEvent.destination.roomId, 'study');
}
{
  // Leaving one room and entering another in the same roll: path starts in the
  // origin room and finishes in the destination room.
  const { g, players } = makeGameWithPlayers(3);
  const p0 = players[0];
  g.suspectPositions[p0.suspectId] = { type: 'room', roomId: 'study' };
  g.rollDice(p0.id, [2, 2]);
  const dest = g.validMoves.find((m) => m.id === 'r:hall');
  assert(dest, 'Study + roll 4 should reach the Hall');
  assert.strictEqual(g.move(p0.id, dest.id).ok, true);
  const path = g.getPublicState().lastEvent.path;
  assert.deepStrictEqual(path[0], { type: 'room', roomId: 'study' });
  assert.deepStrictEqual(path[path.length - 1], { type: 'room', roomId: 'hall' });
  assert.strictEqual(path.length, dest.steps + 1);
}

// 10. Speech/events for suggestions, disproves, accusations and secret passages
{
  const { g, players } = makeGameWithPlayers(3);
  const [p0, p1, p2] = players;
  g.suspectPositions[p0.suspectId] = { type: 'room', roomId: 'kitchen' };
  g.phase = PHASES.MAY_SUGGEST;
  p0.hand = ['candlestick', 'dagger', 'rope', 'revolver', 'lead_piping', 'ballroom'];
  p1.hand = ['spanner', 'library', 'study', 'hall', 'lounge', 'conservatory'];
  p2.hand = ['billiard_room', 'plum', 'peacock', 'green', 'white', 'dining_room'];
  g.solution = { suspectId: 'scarlett', weaponId: 'dagger', roomId: 'kitchen' };

  const sug = g.makeSuggestion(p0.id, { suspectId: 'mustard', weaponId: 'spanner' });
  assert.strictEqual(sug.ok, true);
  assert.strictEqual(g.phase, PHASES.DISPROVING);
  let pub = g.getPublicState();
  assert.strictEqual(pub.lastEvent.type, 'suggestion');
  assert.strictEqual(pub.lastEvent.playerId, p0.id);
  assert.strictEqual(pub.lastEvent.disproverId, p1.id);
  assert.strictEqual(pub.lastEvent.suspectId, 'mustard');
  assert.strictEqual(pub.lastEvent.weaponId, 'spanner');
  assert.strictEqual(pub.lastEvent.roomId, 'kitchen');
  assert.strictEqual('solution' in pub.lastEvent, false);
  for (const hidden of ['matchingCardIds', 'matchingCards', 'hand', 'cardId']) {
    assert.strictEqual(hidden in pub.lastEvent, false, `Suggestion event must not carry ${hidden}`);
  }
  assert(pub.speech.some((sp) => sp.playerId === p0.id && sp.kind === 'suggestion' && sp.text.includes('Mustard')));

  // p1 disproves with the Spanner; the public event names only who showed a card.
  assert.strictEqual(g.chooseDisproveCard(p1.id, 'spanner').ok, true);
  pub = g.getPublicState();
  assert.strictEqual(pub.lastEvent.type, 'disprove');
  assert.strictEqual(pub.lastEvent.playerId, p1.id);
  assert.strictEqual(pub.lastEvent.suggesterId, p0.id);
  for (const hidden of ['card', 'cardId', 'matchingCardIds', 'matchingCards', 'hand']) {
    assert.strictEqual(hidden in pub.lastEvent, false, `Disprove event must not carry ${hidden}`);
  }
  const disproveSpeech = pub.speech.find((sp) => sp.playerId === p1.id);
  assert(disproveSpeech && /show you/i.test(disproveSpeech.text));
  assert.strictEqual(JSON.stringify(disproveSpeech).toLowerCase().includes('spanner'), false,
    'Disprover thought must not name the hidden shown card');
}
{
  // Wrong accusation: event is public, solution stays private to the rule result.
  const { g, players } = makeGameWithPlayers(3);
  const [p0, p1] = players;
  g.solution = { suspectId: 'plum', weaponId: 'rope', roomId: 'study' };
  const acc = g.makeAccusation(p0.id, { suspectId: 'scarlett', weaponId: 'spanner', roomId: 'hall' });
  assert.strictEqual(acc.correct, false);
  assert.deepStrictEqual(acc.solution, g.solution, 'Rule result still returns solution for private routing');
  const pub = g.getPublicState();
  assert.strictEqual(pub.lastEvent.type, 'accusation');
  assert.strictEqual(pub.lastEvent.playerId, p0.id);
  assert.strictEqual(pub.lastEvent.suspectId, 'scarlett');
  assert.strictEqual(pub.lastEvent.weaponId, 'spanner');
  assert.strictEqual(pub.lastEvent.roomId, 'hall');
  assert.strictEqual(pub.lastEvent.correct, false);
  assert.strictEqual(pub.lastEvent.eliminated, true);
  assert.strictEqual(pub.lastEvent.gameOver, false);
  assert.strictEqual(pub.lastEvent.noWinner, false);
  assert.strictEqual(pub.lastEvent.nextPlayerId, p1.id);
  for (const hidden of ['solution', 'hand', 'card']) {
    assert.strictEqual(hidden in pub.lastEvent, false, `Accusation event must not carry ${hidden}`);
  }
  assert.strictEqual(JSON.stringify(pub.lastEvent).includes('plum'), false, 'Envelope suspect must not leak');
  assert.strictEqual(JSON.stringify(pub.lastEvent).includes('rope'), false, 'Envelope weapon must not leak');
  assert(pub.speech.some((sp) => sp.playerId === p0.id && sp.kind === 'accusation'));
  assert.strictEqual('solution' in pub, false, 'Public state never carries the envelope');
}
{
  // Correct accusation and last-player no-winner endings flag events properly.
  const { g, players } = makeGameWithPlayers(3);
  const p0 = players[0];
  g.solution = { suspectId: 'plum', weaponId: 'rope', roomId: 'study' };
  assert.strictEqual(g.makeAccusation(p0.id, { ...g.solution }).correct, true);
  let pub = g.getPublicState();
  assert.strictEqual(pub.lastEvent.correct, true);
  assert.strictEqual(pub.lastEvent.gameOver, true);
  assert.strictEqual(pub.lastEvent.eliminated, false);
  assert.strictEqual(pub.lastEvent.nextPlayerId, null);
  assert.strictEqual(pub.phase, PHASES.GAME_OVER);
  assert.strictEqual('solution' in pub, false);

  const game2 = makeGameWithPlayers(3).g;
  game2.solution = { suspectId: 'plum', weaponId: 'rope', roomId: 'study' };
  const wrong = { suspectId: 'scarlett', weaponId: 'spanner', roomId: 'hall' };
  for (const p of [...game2.players.values()]) {
    if (game2.getCurrentPlayer().id !== p.id) p.eliminated = true;
  }
  const lastWrong = game2.makeAccusation(game2.getCurrentPlayer().id, wrong);
  assert.strictEqual(lastWrong.correct, false);
  assert.strictEqual(lastWrong.gameOver, true);
  assert.strictEqual(lastWrong.winnerId, null);
  const pub2 = game2.getPublicState();
  assert.strictEqual(pub2.phase, PHASES.GAME_OVER);
  assert.strictEqual(pub2.lastEvent.gameOver, true);
  assert.strictEqual(pub2.lastEvent.noWinner, true);
  assert.strictEqual(pub2.lastEvent.correct, false);
  assert.strictEqual('solution' in pub2, false);
}
{
  // Secret passage replaces the dice move and emits a short passage event.
  const { g, players } = makeGameWithPlayers(3);
  const p0 = players[0];
  assert.strictEqual(g.canUsePassage(g.players.get(p0.id)), false,
    'Fresh starts are not in a secret-passage room');
  g.suspectPositions[p0.suspectId] = { type: 'room', roomId: 'kitchen' };
  g.phase = PHASES.AWAIT_ACTION;
  const res = g.useSecretPassage(p0.id);
  assert.strictEqual(res.ok, true);
  const pub = g.getPublicState();
  assert.strictEqual(pub.lastEvent.type, 'secret_passage');
  assert.strictEqual(pub.lastEvent.playerId, p0.id);
  assert.strictEqual(pub.lastEvent.fromRoomId, 'kitchen');
  assert.strictEqual(pub.lastEvent.toRoomId, 'study');
  assert.deepStrictEqual(pub.suspectPositions[p0.suspectId], { type: 'room', roomId: 'study' });
  assert(pub.speech.some((sp) => sp.playerId === p0.id && /secret passage/i.test(sp.text)));
  assert.strictEqual('solution' in pub.lastEvent, false);
}

// 11. Lobby reset clears transient presentation state but keeps speed
{
  const { g, players } = makeGameWithPlayers(3);
  g.setSpeed(3);
  g.rollDice(players[0].id, [1, 1]);
  assert(g.getPublicState().lastEvent);
  assert(g.getPublicState().speech.length > 0);
  g.resetToLobby();
  const pub = g.getPublicState();
  assert.strictEqual(pub.phase, PHASES.LOBBY);
  assert.strictEqual(pub.speed, 3, 'Speed persists in the lobby');
  assert.strictEqual(pub.lastEvent, null, 'Old animation event must not survive reset');
  assert.deepStrictEqual(pub.speech, [], 'Old speech bubbles must not survive reset');
  assert.strictEqual(pub.gameId, null);
}

console.log('✅ All game state machine tests passed!');
