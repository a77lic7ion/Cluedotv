'use strict';

const assert = require('assert');
const { MastermindGame } = require('../server/game');
const { PHASES, COLOUR_IDS } = require('../server/constants');

console.log('Running game state machine tests...');

const R = 'red', B = 'blue', G = 'green', Y = 'yellow', K = 'black';

function makeRoom(settings = {}) {
  const g = new MastermindGame('TEST');
  const a = g.addOrReconnectPlayer({ name: 'Ana' });
  const b = g.addOrReconnectPlayer({ name: 'Ben' });
  assert.strictEqual(a.kind, 'player');
  assert.strictEqual(a.player.seat, 'A');
  assert.strictEqual(b.player.seat, 'B');
  const res = g.setSettings(settings);
  assert.strictEqual(res.ok, true, res.error?.message);
  return { g, a: a.player, b: b.player };
}

// 1. Lobby: seats, spectators, bots, name length, token reconnect, settings validation
{
  const g = new MastermindGame('TEST');
  assert.strictEqual(g.phase, PHASES.LOBBY);
  assert.strictEqual(g.startGame().error.code, 'INVALID_PLAYER_COUNT');

  const a = g.addOrReconnectPlayer({ name: '  Ana  ' });
  assert.strictEqual(a.player.name, 'Ana');
  assert.strictEqual(a.player.seat, 'A');
  assert.strictEqual(a.player.sessionToken.length > 0, true);
  assert.strictEqual(g.startGame().error.code, 'INVALID_PLAYER_COUNT');

  const bot = g.addBot();
  assert.strictEqual(bot.ok, true);
  assert.strictEqual(bot.player.seat, 'B');
  assert.strictEqual(bot.player.isBot, true);
  assert.strictEqual(bot.player.sessionToken, null);
  assert.strictEqual(g.addBot().error.code, 'ROOM_FULL');
  assert.strictEqual(g.removeBot(bot.player.id).ok, true);

  const b = g.addOrReconnectPlayer({ name: 'B'.repeat(40) });
  assert.strictEqual(b.player.seat, 'B');
  assert.strictEqual(b.player.name.length, 20);

  const spec = g.addOrReconnectPlayer({ name: 'Cara' });
  assert.strictEqual(spec.kind, 'spectator');
  assert.strictEqual(spec.player.seat, undefined);
  assert.strictEqual(spec.player.name, 'Cara');

  // Reconnect by session token keeps exact seat/spectator identity.
  const again = g.addOrReconnectPlayer({ name: 'Ignored', sessionToken: a.player.sessionToken });
  assert.strictEqual(again.reconnected, true);
  assert.strictEqual(again.kind, 'player');
  assert.strictEqual(again.player.id, a.player.id);
  assert.strictEqual(again.player.seat, 'A');
  assert.strictEqual(again.player.name, 'Ana');
  const specAgain = g.addOrReconnectPlayer({ name: 'Ignored', sessionToken: spec.player.sessionToken });
  assert.strictEqual(specAgain.reconnected, true);
  assert.strictEqual(specAgain.kind, 'spectator');
  assert.strictEqual(specAgain.player.id, spec.player.id);

  // Settings validation: even games only, allowed turns, seat A/B
  assert.strictEqual(g.setSettings({ gamesPerMatch: 3 }).error.code, 'INVALID_SETTINGS');
  assert.strictEqual(g.setSettings({ gamesPerMatch: 8 }).error.code, 'INVALID_SETTINGS');
  assert.strictEqual(g.setSettings({ turnsPerGame: 9 }).error.code, 'INVALID_SETTINGS');
  assert.strictEqual(g.setSettings({ firstCodemakerSeat: 'C' }).error.code, 'INVALID_SETTINGS');
  assert.strictEqual(g.setSpeed(4).error.code, 'INVALID_SPEED');
  assert.strictEqual(g.setSpeed(3).ok, true);
  assert.strictEqual(g.settings.speed, 3);
  console.log('  ✓ lobby seats, spectators, bots, tokens, settings validation');
}

// 2. CODE_SETTING: only codemaker can set a valid 4-peg code; privacy before set
{
  const { g, a, b } = makeRoom();
  assert.strictEqual(g.startGame().ok, true);
  assert.strictEqual(g.phase, PHASES.CODE_SETTING);
  assert.strictEqual(g.game.number, 1);
  assert.strictEqual(g.game.codemakerSeat, 'A');
  assert.strictEqual(g.game.breakerSeat, 'B');
  assert.strictEqual(g.getPublicState().game.activeSeat, 'A');

  assert.strictEqual(g.submitGuess(b.id, [R, R, B, B]).error.code, 'INVALID_PHASE');
  assert.strictEqual(g.setCode(b.id, [R, R, B, B]).error.code, 'NOT_CODEMAKER');
  assert.strictEqual(g.setCode(a.id, [R, R, B]).error.code, 'INVALID_PEGS');
  assert.strictEqual(g.setCode(a.id, [R, R, B, 'orange']).error.code, 'INVALID_PEGS');
  assert.strictEqual(g.setCode(a.id, null).error.code, 'INVALID_PEGS');

  const pub = JSON.stringify(g.getPublicState());
  const priv = JSON.stringify(g.getPrivateStateForPlayer(a.id));
  assert.strictEqual(pub.includes('secretCode'), false);
  assert.strictEqual(priv.includes('secretCode'), false);

  assert.strictEqual(g.setCode(a.id, [R, R, B, B]).ok, true);
  assert.strictEqual(g.phase, PHASES.GUESSING);
  assert.strictEqual(g.setCode(a.id, [B, B, R, R]).error.code, 'INVALID_PHASE');
  assert.strictEqual(g.submitGuess(a.id, [R, R, B, B]).error.code, 'NOT_CODEBREAKER');
  assert.strictEqual(g.submitGuess(b.id, [R, R, B]).error.code, 'INVALID_PEGS');

  // Only the codemaker's private state holds secretCode.
  assert.strictEqual(JSON.stringify(g.getPublicState()).includes('secretCode'), false);
  assert.deepStrictEqual(g.getPrivateStateForPlayer(a.id).secretCode, [R, R, B, B]);
  assert.strictEqual(JSON.stringify(g.getPrivateStateForPlayer(b.id)).includes('secretCode'), false);
  assert.deepStrictEqual(g.getPrivateStateForPlayer(b.id), g.getPublicState());
  console.log('  ✓ code setting validation and private secret isolation');
}

// 3. Guess feedback, exact win, points, reveal, role swap, match end
{
  const { g, a, b } = makeRoom({ gamesPerMatch: 2, turnsPerGame: 10 });
  g.startGame();
  g.setCode(a.id, [R, R, B, B]); // Ana codemakes game 1

  const g1 = g.submitGuess(b.id, [R, R, R, B]);
  assert.strictEqual(g1.roundOver, null);
  assert.deepStrictEqual(g.getPublicState().game.guesses[0], {
    pegs: [R, R, R, B], exact: 3, colourOnly: 0,
  });
  assert.strictEqual(g.getPublicState().game.guessesUsed, 1);
  assert.strictEqual(g.getPublicState().game.guessesRemaining, 9);

  const win = g.submitGuess(b.id, [R, R, B, B]);
  assert.strictEqual(win.ok, true);
  assert.strictEqual(win.roundOver.breakerWon, true);
  assert.strictEqual(win.roundOver.guessesUsed, 2);
  assert.strictEqual(win.roundOver.pointsAwarded, 2);
  assert.strictEqual(g.phase, PHASES.ROUND_OVER);
  assert.deepStrictEqual(g.getPublicState().game.revealedCode, [R, R, B, B]);
  assert.deepStrictEqual(g.match.scores, { A: 2, B: 0 });
  assert.strictEqual(g.match.history.length, 1);

  // No actions during ROUND_OVER
  assert.strictEqual(g.submitGuess(b.id, [R, R, B, B]).error.code, 'INVALID_PHASE');
  assert.strictEqual(g.advanceRound().ok, true);
  assert.strictEqual(g.phase, PHASES.CODE_SETTING);
  assert.strictEqual(g.game.number, 2);
  assert.strictEqual(g.game.codemakerSeat, 'B'); // roles swapped
  assert.strictEqual(g.game.breakerSeat, 'A');
  assert.strictEqual(g.game.secretCode, null);
  assert.strictEqual(g.game.guesses.length, 0);

  // Game 2: Ben codemakes, Ana fails after 10 guesses -> Ben += 11
  g.setCode(b.id, [B, B, B, B]);
  assert.deepStrictEqual(g.getPrivateStateForPlayer(b.id).secretCode, [B, B, B, B]);
  assert.strictEqual(JSON.stringify(g.getPrivateStateForPlayer(a.id)).includes('secretCode'), false);
  for (let i = 0; i < 10; i++) {
    const res = g.submitGuess(a.id, [R, G, Y, B]); // always 1 exact, never 4
    if (i < 9) assert.strictEqual(res.roundOver, null);
    else {
      assert.strictEqual(res.roundOver.breakerWon, false);
      assert.strictEqual(res.roundOver.pointsAwarded, 11);
    }
  }
  assert.strictEqual(g.phase, PHASES.ROUND_OVER);
  assert.deepStrictEqual(g.match.scores, { A: 2, B: 11 });
  assert.strictEqual(g.advanceRound().matchOver, true);
  assert.strictEqual(g.phase, PHASES.MATCH_OVER);
  assert.strictEqual(g.match.winnerSeat, 'B');
  const pub = g.getPublicState();
  assert.strictEqual(pub.match.winnerSeat, 'B');
  assert.strictEqual(pub.match.history.length, 2);
  assert.deepStrictEqual(pub.game.revealedCode, [B, B, B, B]);
  console.log('  ✓ exact win, 10-guess failure +11, reveal, role swap, match end');
}

// 4. §6.2 worked fixture replicated through the state machine (4 games, 10 turns)
{
  const { g, a, b } = makeRoom({ gamesPerMatch: 4, turnsPerGame: 10 });
  g.startGame();
  const codes = [[R, R, B, B], [G, G, G, G], [Y, B, R, G], [B, R, Y, K]];
  const guessesPerGame = [6, 10, 4, 9];
  const breaks = [true, false, true, true];

  for (let n = 0; n < 4; n++) {
    assert.strictEqual(g.game.number, n + 1);
    const cm = g.game.codemakerSeat === 'A' ? a : b;
    const br = g.game.breakerSeat === 'A' ? a : b;
    g.setCode(cm.id, codes[n]);
    const limit = guessesPerGame[n];
    for (let i = 0; i < limit; i++) {
      const pegs = breaks[n] && i === limit - 1 ? codes[n] : [R, B, G, Y];
      const res = g.submitGuess(br.id, pegs);
      if (i === limit - 1) {
        assert.ok(res.roundOver, `game ${n + 1} should end`);
        assert.strictEqual(res.roundOver.breakerWon, breaks[n]);
      }
    }
    assert.strictEqual(g.phase, PHASES.ROUND_OVER);
    if (n < 3) assert.strictEqual(g.advanceRound().matchOver, false);
    else assert.strictEqual(g.advanceRound().matchOver, true);
  }
  // Ana (A) codemakes games 1 & 3: 6 + 4 = 10; Ben (B) codemakes 2 & 4: 11 + 9 = 20
  assert.deepStrictEqual(g.match.scores, { A: 10, B: 20 });
  assert.strictEqual(g.match.winnerSeat, 'B');
  console.log('  ✓ §6.2 worked example reproduced (Ana 10, Ben 20)');
}

// 5. Draw case, lobby flip of first codemaker, reset clears bots but keeps humans/settings
{
  const { g, a, b } = makeRoom({ gamesPerMatch: 2, turnsPerGame: 8, firstCodemakerSeat: 'B' });
  g.startGame();
  assert.strictEqual(g.game.codemakerSeat, 'B');
  assert.strictEqual(g.game.breakerSeat, 'A');
  g.setCode(b.id, [R, R, R, R]);
  assert.strictEqual(g.submitGuess(a.id, [R, R, R, R]).roundOver.pointsAwarded, 1);
  assert.strictEqual(g.advanceRound().matchOver, false);
  assert.strictEqual(g.game.codemakerSeat, 'A');
  g.setCode(a.id, [B, B, B, B]);
  assert.strictEqual(g.submitGuess(b.id, [B, B, B, B]).roundOver.pointsAwarded, 1);
  assert.strictEqual(g.advanceRound().matchOver, true);
  assert.deepStrictEqual(g.match.scores, { A: 1, B: 1 });
  assert.strictEqual(g.match.winnerSeat, null);

  g.addBot(); // rejected mid-match
  assert.strictEqual(g.addBot().error.code, 'GAME_IN_PROGRESS');
  const res = g.resetToLobby();
  assert.deepStrictEqual(res.removedBotIds, []);
  assert.strictEqual(g.phase, PHASES.LOBBY);
  assert.strictEqual(g.game, null);
  assert.deepStrictEqual(g.match.scores, { A: 0, B: 0 });
  assert.strictEqual(g.settings.gamesPerMatch, 2);
  assert.strictEqual(g.settings.turnsPerGame, 8);
  assert.strictEqual(g.settings.firstCodemakerSeat, 'B');
  assert.strictEqual(g.players.size, 2);
  assert.ok(g.players.has(a.id) && g.players.has(b.id));

  // Bot cleared on reset (FR-9 note): separate room with 1 human + 1 bot
  const solo = new MastermindGame('SOLO');
  const soloHuman = solo.addOrReconnectPlayer({ name: 'Solo' });
  const soloBot = solo.addBot();
  assert.strictEqual(soloBot.ok, true);
  assert.strictEqual(solo.startGame().ok, true);
  const soloCleared = solo.resetToLobby();
  assert.deepStrictEqual(soloCleared.removedBotIds, [soloBot.player.id]);
  assert.strictEqual(solo.players.size, 1);
  assert.strictEqual(solo.getPlayerInSeat('B'), null);
  console.log('  ✓ draw, lobby first-codemaker flip, reset behaviour');
}

console.log('game.test.js: ALL PASS');
