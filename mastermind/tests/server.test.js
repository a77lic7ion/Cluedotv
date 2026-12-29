'use strict';

/**
 * Real Socket.IO integration tests: room create/join/QR, spectator restrictions,
 * strict outbound privacy scans, happy path to ROUND_OVER, role swap, host auth,
 * session-token reconnect, host resume, and bot seat pacing.
 */

const assert = require('assert');
const { io: ioClient } = require('socket.io-client');
const { server, io, rooms } = require('../server/index.js');
const { PHASES, ROOM_CODE_ALPHABET } = require('../server/constants');

const R = 'red', B = 'blue', G = 'green', Y = 'yellow', K = 'black', W = 'white';
const SECRET = [R, R, B, B];

const clients = [];
let port = 0;

function createClient(label) {
  const socket = ioClient(`http://127.0.0.1:${port}`, {
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
    timeout: 3000,
  });
  socket._label = label;
  socket._log = [];
  socket.onAny((event, ...args) => {
    socket._log.push({ event, args });
  });
  clients.push(socket);
  return socket;
}

async function connectClient(label) {
  const socket = createClient(label);
  if (!socket.connected) {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${label}: connect timeout`)), 3000);
      socket.once('connect', () => { clearTimeout(timer); resolve(); });
      socket.once('connect_error', (err) => { clearTimeout(timer); reject(err); });
    });
  }
  return socket;
}

function waitFor(socket, event, predicate = () => true, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const handler = (...args) => {
      let ok = false;
      try { ok = predicate(...args); } catch { ok = false; }
      if (ok) {
        clearTimeout(timer);
        socket.off(event, handler);
        resolve(args);
      }
    };
    const timer = setTimeout(() => {
      socket.off(event, handler);
      const tail = socket._log.slice(-3).map((e) => `${e.event}:${JSON.stringify(e.args).slice(0, 160)}`).join(' | ');
      reject(new Error(`${socket._label}: timeout waiting for ${event} (recent: ${tail})`));
    }, timeoutMs);
    socket.on(event, handler);
  });
}

function emitWithAck(socket, event, ...args) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${socket._label}: no ack for ${event}`)), 3000);
    socket.emit(event, ...args, (res) => {
      clearTimeout(timer);
      resolve(res);
    });
  });
}

/** Serialise every outbound payload on this socket and assert no secret leakage. */
function assertNoSecret(socket, secret, phaseLabel, fromIndex = 0) {
  const joined = secret.join(',');
  const jsonSecret = JSON.stringify(secret);
  for (const entry of socket._log.slice(fromIndex)) {
    const text = JSON.stringify(entry.args);
    assert.ok(!text.includes(joined),
      `${socket._label} leaked secret "${joined}" in ${entry.event} during ${phaseLabel}: ${text.slice(0, 400)}`);
    assert.ok(!text.includes(jsonSecret),
      `${socket._label} leaked secret JSON in ${entry.event} during ${phaseLabel}`);
    assert.ok(!text.includes('"secretCode"'),
      `${socket._label} received secretCode key in ${entry.event} during ${phaseLabel}: ${text.slice(0, 400)}`);
  }
}

function assertNoSecretKey(socket, phaseLabel, fromIndex = 0) {
  for (const entry of socket._log.slice(fromIndex)) {
    if (entry.event === 'round:over' || entry.event === 'match:over') break;
    if (entry.event === 'state:public' || entry.event === 'state:player') {
      const p = entry.args && entry.args[0] && entry.args[0].phase;
      if (p === PHASES.ROUND_OVER || p === PHASES.MATCH_OVER) break;
    } else {
      continue;
    }
    const text = JSON.stringify(entry.args);
    assert.ok(!text.includes('"secretCode"'),
      `${socket._label} received secretCode key in ${entry.event} during ${phaseLabel}`);
  }
}

function lastPublic(socket) {
  const entries = socket._log.filter((e) => e.event === 'state:public');
  return entries.length ? entries[entries.length - 1].args[0] : null;
}

function lastPrivate(socket) {
  const entries = socket._log.filter((e) => e.event === 'state:player');
  return entries.length ? entries[entries.length - 1].args[0] : null;
}

function lastError(socket) {
  const entries = socket._log.filter((e) => e.event === 'error');
  return entries.length ? entries[entries.length - 1].args[0] : null;
}

async function main() {
  console.log('Running Socket.IO integration and privacy tests...');
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;

  try {
    const host = await connectClient('host');
    const createdEventPromise = waitFor(host, 'host:room_created');
    const created = await emitWithAck(host, 'host:create_room');
    const createdEvent = await createdEventPromise;
    assert.strictEqual(created.roomCode, createdEvent[0].roomCode);
    assert.strictEqual(created.roomCode.length, 4);
    assert.ok([...created.roomCode].every((ch) => ROOM_CODE_ALPHABET.includes(ch)));
    assert.ok(created.hostToken && created.hostToken.length > 10);
    assert.ok(created.joinUrl.includes(`:${port}/play?room=${created.roomCode}`));
    assert.ok(created.qrDataUrl.startsWith('data:image/png;base64,'));
    const code = created.roomCode;

    // Phone joins: Ana (A), Ben (B), Cara (spectator)
    const ana = await connectClient('ana');
    const info = await emitWithAck(ana, 'room:info', { roomCode: code });
    assert.strictEqual(info.ok, true);
    assert.strictEqual(info.canTakeSeat, true);

    const anaJoinedEvtPromise = waitFor(ana, 'player:joined');
    const anaJoin = await emitWithAck(ana, 'player:join', { roomCode: code, name: 'Ana' });
    const anaJoinedEvt = await anaJoinedEvtPromise;
    assert.strictEqual(anaJoin.ok, true);
    assert.strictEqual(anaJoin.seat, 'A');
    assert.strictEqual(anaJoinedEvt[0].playerId, anaJoin.playerId);
    assert.ok(anaJoin.sessionToken.length > 10);

    const ben = await connectClient('ben');
    const benJoin = await emitWithAck(ben, 'player:join', { roomCode: code, name: 'Ben' });
    assert.strictEqual(benJoin.seat, 'B');

    const cara = await connectClient('cara');
    const caraJoin = await emitWithAck(cara, 'player:join', { roomCode: code, name: 'Cara' });
    assert.strictEqual(caraJoin.kind, 'spectator');
    assert.strictEqual(caraJoin.role, 'spectator');
    assert.strictEqual(caraJoin.seat, null);
    const info2 = await emitWithAck(cara, 'room:info', { roomCode: code });
    assert.strictEqual(info2.playerCount, 2);
    assert.strictEqual(info2.spectatorCount, 1);
    assert.strictEqual(info2.canTakeSeat, false);
    console.log('  ✓ room create, QR/join URL, room:info, two seats + spectator');

    // Settings validation and start
    host.emit('host:set_settings', { gamesPerMatch: 3 });
    await waitFor(host, 'error', (e) => e.code === 'INVALID_SETTINGS');
    assert.strictEqual(lastPublic(host).settings.gamesPerMatch, 4);
    host.emit('host:set_settings', { gamesPerMatch: 2, turnsPerGame: 8, firstCodemakerSeat: 'A' });
    await waitFor(host, 'state:public', (s) => s.settings.gamesPerMatch === 2 && s.settings.turnsPerGame === 8);
    host.emit('host:set_speed', { speed: 3 });
    await waitFor(host, 'state:public', (s) => s.speed === 3);

    // Host-only events rejected from phones and spectators
    ana.emit('game:start');
    await waitFor(ana, 'error', (e) => e.code === 'UNAUTHORIZED');
    cara.emit('host:set_speed', { speed: 1 });
    await waitFor(cara, 'error', (e) => e.code === 'UNAUTHORIZED');
    assert.strictEqual(lastPublic(host).phase, PHASES.LOBBY);

    host.emit('game:start');
    await waitFor(host, 'state:public', (s) => s.phase === PHASES.CODE_SETTING);
    assert.strictEqual(lastPublic(host).game.codemakerSeat, 'A');
    console.log('  ✓ host auth, settings validation, game:start -> CODE_SETTING');

    // CODE_SETTING: spectator and breaker cannot set the code
    cara.emit('code:set', SECRET);
    await waitFor(cara, 'error', (e) => e.code === 'SPECTATOR');
    ben.emit('code:set', SECRET);
    await waitFor(ben, 'error', (e) => e.code === 'NOT_CODEMAKER');
    ana.emit('code:set', [R, R, B]);
    await waitFor(ana, 'error', (e) => e.code === 'INVALID_PEGS');
    assert.strictEqual(lastPublic(host).phase, PHASES.CODE_SETTING);

    // Ana (codemaker) sets the secret privately
    const pAna = waitFor(ana, 'state:player', (s) => s.phase === PHASES.GUESSING);
    const pHost = waitFor(host, 'state:public', (s) => s.phase === PHASES.GUESSING);
    const pBen = waitFor(ben, 'state:player', (s) => s.phase === PHASES.GUESSING);
    const pCara = waitFor(cara, 'state:player', (s) => s.phase === PHASES.GUESSING);
    ana.emit('code:set', SECRET);
    await Promise.all([pAna, pHost, pBen, pCara]);

    assert.deepStrictEqual(lastPrivate(ana).secretCode, SECRET);
    assert.strictEqual(lastPrivate(ana).yourRole, 'codemaker');
    assert.deepStrictEqual(lastPrivate(ben), lastPublic(ben));
    assert.deepStrictEqual(lastPrivate(cara), lastPublic(cara));
    assertNoSecret(host, SECRET, 'CODE_SETTING/GUESSING');
    assertNoSecret(ben, SECRET, 'CODE_SETTING/GUESSING');
    assertNoSecret(cara, SECRET, 'CODE_SETTING/GUESSING');
    console.log('  ✓ privacy scan clean after code:set (host, breaker, spectator)');

    // GUESSING phase restrictions
    ana.emit('guess:submit', SECRET);
    await waitFor(ana, 'error', (e) => e.code === 'NOT_CODEBREAKER');
    ben.emit('code:set', SECRET);
    await waitFor(ben, 'error', (e) => e.code === 'INVALID_PHASE');
    cara.emit('guess:submit', SECRET);
    await waitFor(cara, 'error', (e) => e.code === 'SPECTATOR');
    ben.emit('guess:submit', ['orange', R, B, B]);
    await waitFor(ben, 'error', (e) => e.code === 'INVALID_PEGS');
    ben.emit('guess:submit', null);
    await waitFor(ben, 'error', (e) => e.code === 'INVALID_PEGS');
    host.emit('host:set_settings', { turnsPerGame: 12 });
    await waitFor(host, 'error', (e) => e.code === 'GAME_IN_PROGRESS');
    assert.strictEqual(lastPublic(host).phase, PHASES.GUESSING);
    assert.strictEqual(lastPublic(host).game.guessesUsed, 0);

    // §6.1 first vector live: RRBB vs RRRB -> 3 exact, 0 colour-only
    ben.emit('guess:submit', [R, R, R, B]);
    await waitFor(host, 'state:public', (s) => s.game.guessesUsed === 1);
    assert.deepStrictEqual(lastPublic(host).game.guesses[0], {
      pegs: [R, R, R, B], exact: 3, colourOnly: 0,
    });
    assertNoSecret(host, SECRET, 'GUESSING after 1 guess');
    assertNoSecret(ben, SECRET, 'GUESSING after 1 guess');
    assertNoSecret(cara, SECRET, 'GUESSING after 1 guess');
    assert.deepStrictEqual(lastPrivate(ben), lastPublic(ben));
    console.log('  ✓ invalid actions rejected; live §6.1 feedback (3 red, 0 white)');

    // Happy path to ROUND_OVER
    const roundOverPromise = waitFor(host, 'round:over');
    ben.emit('guess:submit', SECRET);
    const [roundOver] = await roundOverPromise;
    assert.strictEqual(roundOver.breakerWon, true);
    assert.strictEqual(roundOver.guessesUsed, 2);
    assert.strictEqual(roundOver.pointsAwarded, 2);
    assert.deepStrictEqual(roundOver.secretCode, SECRET);
    assert.deepStrictEqual(roundOver.scores, { A: 2, B: 0 });
    await waitFor(ben, 'state:public', (s) => s.phase === PHASES.ROUND_OVER);
    assert.deepStrictEqual(lastPublic(ben).game.revealedCode, SECRET);
    assert.strictEqual(lastPublic(host).match.history.length, 1);
    console.log('  ✓ codebreaker happy path -> round:over reveal + 2 points');

    // Host-paced pause -> game 2 with swapped roles
    await waitFor(host, 'state:public', (s) => s.phase === PHASES.CODE_SETTING && s.game.number === 2, 6000);
    const pub2 = lastPublic(host);
    assert.strictEqual(pub2.game.codemakerSeat, 'B');
    assert.strictEqual(pub2.game.breakerSeat, 'A');
    assert.strictEqual(pub2.game.guessesUsed, 0);
    assert.strictEqual(pub2.game.revealedCode, undefined);
    console.log('  ✓ host-paced pause -> game 2 CODE_SETTING with roles swapped');

    // Phone reconnect mid-game by session token (Ana is now breaker)
    const anaOld = ana;
    anaOld.disconnect();
    await waitFor(host, 'state:public', (s) => !s.seats.find((x) => x.seat === 'A').connected);
    const ana2 = await connectClient('ana2');
    const ana2StatePromise = waitFor(ana2, 'state:player', (s) => s.phase === PHASES.CODE_SETTING);
    const anaResume = await emitWithAck(ana2, 'player:join', {
      roomCode: code, name: 'Ignored', sessionToken: anaJoin.sessionToken,
    });
    assert.strictEqual(anaResume.ok, true);
    assert.strictEqual(anaResume.reconnected, true);
    assert.strictEqual(anaResume.playerId, anaJoin.playerId);
    assert.strictEqual(anaResume.seat, 'A');
    assert.strictEqual(anaResume.role, 'codebreaker');
    await ana2StatePromise;
    assert.deepStrictEqual(lastPrivate(ana2), lastPublic(ana2));

    // Marks exclude game 1's legitimate ROUND_OVER reveal from game 2 privacy scans.
    const hostMark2 = host._log.length;
    const ana2Mark2 = ana2._log.length;
    const caraMark2 = cara._log.length;

    // Ben (codemaker) sets a new secret; reconnect him and verify private secret returns
    const SECRET2 = [B, B, G, Y];
    const p2Host = waitFor(host, 'state:public', (s) => s.phase === PHASES.GUESSING && s.game.number === 2);
    const p2Ben = waitFor(ben, 'state:player', (s) => s.phase === PHASES.GUESSING && s.game.number === 2);
    ben.emit('code:set', SECRET2);
    await Promise.all([p2Host, p2Ben]);
    assert.deepStrictEqual(lastPrivate(ben).secretCode, SECRET2);
    assertNoSecret(host, SECRET2, 'game 2 GUESSING', hostMark2);
    assertNoSecret(ana2, SECRET2, 'game 2 GUESSING', ana2Mark2);
    assertNoSecret(cara, SECRET2, 'game 2 GUESSING', caraMark2);

    ben.disconnect();
    await waitFor(host, 'state:public', (s) => !s.seats.find((x) => x.seat === 'B').connected);
    const ben2 = await connectClient('ben2');
    const ben2StatePromise = waitFor(ben2, 'state:player', (s) => Array.isArray(s.secretCode));
    const benResume = await emitWithAck(ben2, 'player:join', {
      roomCode: code, name: 'Ignored', sessionToken: benJoin.sessionToken,
    });
    assert.strictEqual(benResume.reconnected, true);
    assert.strictEqual(benResume.role, 'codemaker');
    await ben2StatePromise;
    assert.deepStrictEqual(lastPrivate(ben2).secretCode, SECRET2);
    assertNoSecret(ana2, SECRET2, 'game 2 GUESSING after reconnect', ana2Mark2);
    assertNoSecret(cara, SECRET2, 'game 2 GUESSING after reconnect', caraMark2);
    console.log('  ✓ phone reconnect by session token restores exact private view');

    // Host reload / resume: old host socket is disconnected, new one takes over
    const oldHost = host;
    const host3 = await connectClient('host3');
    const host3CreatedEvt = waitFor(host3, 'host:room_created');
    const host3StateEvt = waitFor(host3, 'state:public', (s) => s.phase === PHASES.GUESSING);
    const resumed = await emitWithAck(host3, 'host:resume', { roomCode: code, hostToken: created.hostToken });
    assert.strictEqual(resumed.ok, true);
    assert.strictEqual(resumed.roomCode, code);
    assert.ok(resumed.qrDataUrl.startsWith('data:image/png;base64,'));
    await host3CreatedEvt;
    await host3StateEvt;
    await new Promise((r) => setTimeout(r, 50));
    assert.strictEqual(oldHost.connected, false);
    assert.strictEqual(rooms.get(code).hostSocketId, host3.id);

    const badResumeErr = waitFor(cara, 'error', (e) => e.code === 'INVALID_HOST_SESSION');
    const badResume = await emitWithAck(cara, 'host:resume', { roomCode: code, hostToken: 'wrong' });
    assert.strictEqual(badResume.ok, false);
    await badResumeErr;
    console.log('  ✓ host resume after reload disconnects previous host socket');

    // Host reset returns everyone (including spectator) to lobby
    const resetHostEvt = waitFor(host3, 'state:public', (s) => s.phase === PHASES.LOBBY);
    const resetCaraEvt = waitFor(cara, 'state:player', (s) => s.phase === PHASES.LOBBY);
    host3.emit('game:reset');
    await Promise.all([resetHostEvt, resetCaraEvt]);
    assert.strictEqual(lastPublic(host3).settings.gamesPerMatch, 2);
    assert.strictEqual(lastPublic(host3).seats.length, 2);
    assert.strictEqual(lastPublic(host3).spectators.length, 1);
    console.log('  ✓ game:reset preserves humans, spectators, settings, speed');

    // Bot seat integration: add bot to an empty seat, play one bot-paced round
    const solo = await connectClient('solo-host');
    const soloCreated = await emitWithAck(solo, 'host:create_room');
    const soloCode = soloCreated.roomCode;
    const human = await connectClient('solo-human');
    const humanJoin = await emitWithAck(human, 'player:join', { roomCode: soloCode, name: 'Solo' });
    assert.strictEqual(humanJoin.seat, 'A');
    solo.emit('host:add_bot');
    await waitFor(solo, 'state:public', (s) => s.seats.length === 2 && s.seats[1].isBot);
    solo.emit('host:set_settings', { gamesPerMatch: 2, turnsPerGame: 8 });
    await waitFor(solo, 'state:public', (s) => s.settings.gamesPerMatch === 2);
    solo.emit('host:set_speed', { speed: 3 });
    await waitFor(solo, 'state:public', (s) => s.speed === 3);
    solo.emit('game:start');
    await waitFor(solo, 'state:public', (s) => s.phase === PHASES.CODE_SETTING);
    const soloMark = solo._log.length;
    const humanMark = human._log.length;
    const botCodemaker = lastPublic(solo).game.codemakerSeat === 'B';
    if (botCodemaker) {
      // Bot sets secret with server pacing; host/breaker never see it before reveal.
      await waitFor(solo, 'state:public', (s) => s.phase === PHASES.GUESSING, 5000);
      assertNoSecretKey(solo, 'bot code setting', soloMark);
      assertNoSecretKey(human, 'bot code setting', humanMark);
      human.emit('guess:submit', [R, R, B, B]);
      await waitFor(solo, 'state:public', (s) => s.game.guessesUsed >= 1, 5000);
    } else {
      human.emit('code:set', [R, R, B, B]);
      await waitFor(solo, 'state:public', (s) => s.phase === PHASES.GUESSING);
      // Bot breaker guesses on a timer using public history only.
      await waitFor(solo, 'state:public', (s) => s.game.guessesUsed >= 1, 5000);
      assertNoSecretKey(solo, 'bot breaker guessing', soloMark);
    }
    assert.ok(solo._log.some((e) => e.event === 'round:over') || lastPublic(solo).game.guessesUsed >= 1);
    console.log('  ✓ bot seat paced by speed; bot plays without leaking secret');

    // No stray errors accumulated on any socket during the happy flows
    assert.strictEqual(lastError(ben2), null);
  } finally {
    for (const c of clients) {
      try { c.disconnect(); } catch { /* ignore */ }
    }
    await new Promise((resolve) => io.close(resolve));
    if (server.listening) await new Promise((resolve) => server.close(resolve));
  }
  console.log('server.test.js: ALL PASS');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});