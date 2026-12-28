'use strict';

/**
 * End-to-end socket tests against the real Socket.IO server.
 * Covers privacy (no hands/solution leaks), unauthorized actions, lobby suspect
 * locking, suggestions/disproves, eliminations, game over, reconnects in every
 * phase, old-socket invalidation, 3-6 player deals and bots.
 */

const assert = require('assert');
const { io: ioClient } = require('socket.io-client');
const { server, io, rooms } = require('../server/index.js');
const { PHASES } = require('../server/constants');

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
  socket._allowSolution = new Set();
  socket.onAny((event, ...args) => {
    socket._log.push({ event, args, at: Date.now() });
  });
  clients.push(socket);
  return socket;
}

async function connectClient(label) {
  const socket = createClient(label);
  if (!socket.connected) {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${label}: connect timeout`)), 3000);
      socket.once('connect', () => {
        clearTimeout(timer);
        resolve();
      });
      socket.once('connect_error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }
  return socket;
}

function waitFor(socket, event, predicate = () => true, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const handler = (...args) => {
      let ok = false;
      try {
        ok = predicate(...args);
      } catch {
        ok = false;
      }
      if (!ok) return;
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(args.length <= 1 ? args[0] : args);
    };
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`${socket._label}: timeout waiting for ${event}`));
    }, timeout);
    socket.on(event, handler);
  });
}

function emitAck(socket, event, payload, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${socket._label}: ack timeout for ${event}`)), timeout);
    const cb = (res) => {
      clearTimeout(timer);
      resolve(res);
    };
    if (payload === undefined) socket.emit(event, cb);
    else socket.emit(event, payload, cb);
  });
}

function logEvents(socket, event) {
  return socket._log.filter((rec) => rec.event === event);
}

function findKeyPaths(value, keyName, path = '$', seen = new WeakSet(), out = []) {
  if (value === null || typeof value !== 'object') return out;
  if (seen.has(value)) return out;
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((v, i) => findKeyPaths(v, keyName, `${path}[${i}]`, seen, out));
    return out;
  }
  for (const [k, v] of Object.entries(value)) {
    const p = `${path}.${k}`;
    if (k === keyName) out.push(p);
    findKeyPaths(v, keyName, p, seen, out);
  }
  return out;
}

/** Scan every captured event on every client; `solution` may only appear in whitelisted events. */
function assertNoUnexpectedSolution(context) {
  for (const c of clients) {
    for (const rec of c._log) {
      const paths = findKeyPaths(rec.args, 'solution');
      if (paths.length > 0 && !c._allowSolution.has(rec.event)) {
        throw new Error(
          `[${context}] Leak: ${c._label} received 'solution' in event '${rec.event}' at ${paths[0]}`
        );
      }
    }
  }
}

function clearBotTimers() {
  for (const room of rooms.values()) {
    if (room.botTimer) {
      clearTimeout(room.botTimer);
      room.botTimer = null;
    }
  }
}

async function disconnectAll() {
  clearBotTimers();
  for (const c of clients) {
    if (c.connected) c.disconnect();
  }
}

async function createHost(label) {
  const host = await connectClient(label);
  host._allowSolution.add('game:over');
  const lobbyP = waitFor(host, 'state:public', (s) => s.phase === PHASES.LOBBY);
  const created = await emitAck(host, 'host:create_room');
  assert(created && created.roomCode, 'host:create_room must return a room code');
  assert.strictEqual(created.roomCode.length, 4);
  assert(created.hostToken, 'host token required');
  assert(created.joinUrl.includes(`:${port}/play?room=${created.roomCode}`), `join URL must use actual port, got ${created.joinUrl}`);
  assert(created.qrDataUrl.startsWith('data:image/png;base64,'), 'QR code data URL expected');
  await lobbyP;
  return { host, roomCode: created.roomCode, hostToken: created.hostToken, created };
}

async function joinPlayer(roomCode, name, suspectId, label, existingSocket = null) {
  const socket = existingSocket || (await connectClient(label || name));
  socket._label = label || name;
  socket._allowSolution.add('game:over');
  const pubP = waitFor(socket, 'state:public', (s) => s.roomCode === roomCode);
  const privP = waitFor(socket, 'state:player', (s) => s.name === name);
  const joinedP = waitFor(socket, 'player:joined', (p) => p.name === name);
  const res = await emitAck(socket, 'player:join', { roomCode, name, suspectId });
  assert(res && res.ok, `join failed for ${name}: ${res && res.error}`);
  await Promise.all([pubP, privP, joinedP]);
  return {
    socket,
    playerId: res.playerId,
    sessionToken: res.sessionToken,
    name,
    suspectId: res.suspectId,
  };
}

async function startAndWait(host, playerObjs) {
  const all = [host, ...playerObjs.map((p) => p.socket)];
  const pubs = all.map((c) => waitFor(c, 'state:public', (s) => s.phase === PHASES.AWAIT_ACTION));
  const privs = playerObjs.map((p) =>
    waitFor(p.socket, 'state:player', (s) => s.name === p.name && s.hand.length > 0)
  );
  host.emit('game:start');
  await Promise.all([...pubs, ...privs]);
}

function latestState(socket, event) {
  const evs = logEvents(socket, event);
  return evs.length ? evs[evs.length - 1].args[0] : null;
}

function sortedDesc(nums) {
  return nums.slice().sort((a, b) => b - a);
}

async function main() {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
  console.log(`Running socket/server integration tests on 127.0.0.1:${port}...`);

  // =========================================================================
  // Scenario A: 3-player full game — privacy, unfair-play blocking, disproof,
  // elimination, reconnects in every phase, old-socket invalidation, game over
  // =========================================================================
  const { host, roomCode, hostToken } = await createHost('host');
  const p1 = await joinPlayer(roomCode, 'Alice', 'scarlett', 'P1');
  const p2 = await joinPlayer(roomCode, 'Bob', 'mustard', 'P2');
  const p3 = await joinPlayer(roomCode, 'Cara', 'white', 'P3');

  // Taken-suspect lock info (Join screen)
  const infoSock = await connectClient('info-probe');
  const info = await emitAck(infoSock, 'room:info', { roomCode });
  assert.strictEqual(info.ok, true);
  assert.deepStrictEqual([...info.takenSuspects].sort(), ['mustard', 'scarlett', 'white']);
  assert.strictEqual(info.canJoin, true);
  assert.strictEqual(info.playerCount, 3);

  // A 4th player cannot take a locked suspect
  const extra = await connectClient('P-extra');
  const takenErrP = waitFor(extra, 'error', (e) => e.code === 'SUSPECT_TAKEN');
  const takenRes = await emitAck(extra, 'player:join', { roomCode, name: 'Dave', suspectId: 'scarlett' });
  assert.strictEqual(takenRes.ok, false);
  assert(takenRes.error);
  await takenErrP;
  extra.disconnect();

  // Unauthorized actions: players cannot host, host cannot act as a player
  {
    const playerErr = waitFor(p1.socket, 'error', (e) => e.code === 'UNAUTHORIZED');
    p1.socket.emit('game:start');
    await playerErr;
    const playerBotErr = waitFor(p1.socket, 'error', (e) => e.code === 'UNAUTHORIZED');
    p1.socket.emit('host:add_bot');
    await playerBotErr;
    const hostErr = waitFor(host, 'error', (e) => e.code === 'UNAUTHORIZED');
    host.emit('turn:roll');
    await hostErr;
    const hostAccuseErr = waitFor(host, 'error', (e) => e.code === 'UNAUTHORIZED');
    host.emit('turn:accuse', { suspectId: 'scarlett', weaponId: 'rope', roomId: 'kitchen' });
    await hostAccuseErr;
  }

  await startAndWait(host, [p1, p2, p3]);
  const room = rooms.get(roomCode);
  const g = room.game;
  assert(g.solution, 'game should have a private solution');
  const solution = { ...g.solution };

  // Deal/privacy checks via socket state
  {
    const hostPub = latestState(host, 'state:public');
    assert.strictEqual(hostPub.phase, PHASES.AWAIT_ACTION);
    assert.strictEqual(hostPub.players.find((p) => p.id === p1.playerId).isCurrentTurn, true);
    assert.strictEqual(findKeyPaths(hostPub, 'solution').length, 0, 'public state has no solution');
    for (const pl of hostPub.players) {
      assert.strictEqual(pl.hand, undefined, 'public players list must not include hands');
    }
    const hands = [p1, p2, p3].map((p) => latestState(p.socket, 'state:player').hand.map((c) => c.id));
    assert.deepStrictEqual(hands.map((h) => h.length), [6, 6, 6]);
    const all = new Set(hands.flat());
    assert.strictEqual(all.size, 18, 'all 18 non-envelope cards dealt exactly once');
    const solIds = [solution.suspectId, solution.weaponId, solution.roomId];
    for (const id of solIds) assert(!all.has(id), `solution card ${id} leaked into a hand`);
    for (const p of [p1, p2, p3]) {
      const priv = latestState(p.socket, 'state:player');
      assert.strictEqual(priv.playerId, p.playerId, 'each phone only receives its own private state');
      assert.strictEqual(findKeyPaths(priv, 'solution').length, 0, 'private state never includes solution');
    }
    assert.strictEqual(logEvents(host, 'state:player').length, 0, 'host never receives private state');
    assert.strictEqual(logEvents(host, 'disprove:request').length, 0);
    assert.strictEqual(logEvents(host, 'disprove:revealed').length, 0);
    assert.strictEqual(logEvents(host, 'accusation:result').length, 0);
  }
  assertNoUnexpectedSolution('after start');

  // ---- Suggestion + disproof flow (rigged hands via server state for determinism)
  g.suspectPositions.scarlett = { type: 'room', roomId: 'kitchen' };
  g.movedBySuggestion.scarlett = true;
  g.players.get(p1.playerId).hand = ['candlestick', 'dagger', 'rope', 'revolver', 'lead_piping', 'ballroom'];
  g.players.get(p2.playerId).hand = ['spanner', 'library', 'study', 'hall', 'lounge', 'conservatory'];
  g.players.get(p3.playerId).hand = ['billiard_room', 'plum', 'peacock', 'green', 'white', 'dining_room'];

  {
    const stayP = waitFor(host, 'state:public', (s) => s.phase === PHASES.MAY_SUGGEST && s.currentPlayerId === p1.playerId);
    p1.socket.emit('turn:stay');
    await stayP;

    const hostDisprovingP = waitFor(host, 'state:public',
      (s) => s.phase === PHASES.DISPROVING && s.disproveStatus && s.disproveStatus.disproverId === p2.playerId);
    const p2ReqP = waitFor(p2.socket, 'disprove:request',
      (d) => d.suggesterId === p1.playerId && d.matchingCards.some((c) => c.id === 'spanner'));
    const p2PrivP = waitFor(p2.socket, 'state:player',
      (s) => s.pendingDisprove && s.pendingDisprove.matchingCards.some((c) => c.id === 'spanner'));
    const p1PrivP = waitFor(p1.socket, 'state:player', (s) => s.pendingDisprove === null);

    p1.socket.emit('turn:suggest', { suspectId: 'mustard', weaponId: 'spanner' });
    await Promise.all([hostDisprovingP, p2ReqP, p2PrivP, p1PrivP]);

    const pub = latestState(host, 'state:public');
    assert.strictEqual(pub.phase, PHASES.DISPROVING);
    assert.strictEqual(pub.disproveStatus.disproverId, p2.playerId);
    assert.strictEqual(pub.disproveStatus.suggesterId, p1.playerId);
    assert.strictEqual(g.suspectPositions.mustard.roomId, 'kitchen');
    assert.strictEqual(g.weaponLocations.spanner, 'kitchen');

    // Card matching info goes ONLY to the disprover, and only as their private prompt.
    assert.strictEqual(logEvents(p3.socket, 'disprove:request').length, 0, 'non-disprover must not get disprove:request');
    assert.strictEqual(logEvents(p1.socket, 'disprove:request').length, 0, 'suggester must not get disprove:request');
    assert.strictEqual(logEvents(host, 'disprove:request').length, 0);
    const reqP2 = logEvents(p2.socket, 'disprove:request').at(-1).args[0];
    assert.deepStrictEqual(reqP2.matchingCards.map((c) => c.id), ['spanner']);
    assert.strictEqual(reqP2.matchingCards[0].name, 'Spanner');
    // Public suggestion announcement mentions only the suggestion itself.
    const suggHost = logEvents(host, 'suggestion:made').at(-1).args[0];
    assert.deepStrictEqual(suggHost, {
      suggesterId: p1.playerId,
      suspectId: 'mustard',
      weaponId: 'spanner',
      roomId: 'kitchen',
    });
    assert.strictEqual(findKeyPaths(logEvents(host, 'disprove:public'), 'card').length, 0);

    // Disprover shows Spanner; only suggester gets disprove:revealed
    const p1RevealP = waitFor(p1.socket, 'disprove:revealed', (d) => d.card.id === 'spanner' && d.disproverId === p2.playerId);
    const p1PendingRevealP = waitFor(p1.socket, 'state:player',
      (s) => s.pendingReveal && s.pendingReveal.card.id === 'spanner' && s.pendingReveal.disproverId === p2.playerId);
    const hostPostP = waitFor(host, 'state:public', (s) => s.phase === PHASES.POST_SUGGEST);
    p2.socket.emit('disprove:choose', { cardId: 'spanner' });
    await Promise.all([p1RevealP, p1PendingRevealP, hostPostP]);

    assert.strictEqual(logEvents(p3.socket, 'disprove:revealed').length, 0, 'non-suggester must not see revealed card');
    assert.strictEqual(logEvents(p2.socket, 'disprove:revealed').length, 0, 'disprover must not get revealed card');
    assert.strictEqual(logEvents(host, 'disprove:revealed').length, 0, 'host must not see revealed card');
    const pubReveal = logEvents(host, 'disprove:public').at(-1).args[0];
    assert.strictEqual(pubReveal.shownBy, p2.playerId);
    assert.strictEqual(pubReveal.suggesterId, p1.playerId);
    // Everything sent publicly only says WHO showed a card.
    assert.strictEqual(JSON.stringify(pubReveal).includes('spanner'), false);
    assert.strictEqual(findKeyPaths(pubReveal, 'card').length, 0);
    // Suggester private state carries only pendingReveal, never a solution.
    const p1Priv = latestState(p1.socket, 'state:player');
    assert.strictEqual(p1Priv.pendingReveal.card.id, 'spanner');
    assert.strictEqual(findKeyPaths(p1Priv, 'solution').length, 0);

    // Acknowledge reveal -> pendingReveal cleared
    const p1AckP = waitFor(p1.socket, 'state:player', (s) => s.pendingReveal === null);
    p1.socket.emit('disprove:ack');
    await p1AckP;

    const p2TurnP = waitFor(host, 'state:public', (s) => s.phase === PHASES.AWAIT_ACTION && s.currentPlayerId === p2.playerId);
    p1.socket.emit('turn:end');
    await p2TurnP;
    assert.strictEqual(latestState(host, 'state:public').currentPlayerId, p2.playerId);
  }
  assertNoUnexpectedSolution('after suggestion/disprove');

  // ---- Wrong accusation by P2: private envelope only to P2, pawn moves out of door,
  //      game continues with P3, elimination is visible publicly.
  p2.socket._allowSolution.add('accusation:result');
  // Build a valid accusation guaranteed to be wrong (all three cards differ from the envelope).
  const wrongAccP2 = {
    suspectId: solution.suspectId === 'scarlett' ? 'plum' : 'scarlett',
    weaponId: solution.weaponId === 'rope' ? 'dagger' : 'rope',
    roomId: solution.roomId === 'hall' ? 'study' : 'hall',
  };
  g.suspectPositions.mustard = { type: 'corridor', x: 4, y: 7 }; // Kitchen's doorway corridor square

  {
    const p2ResultP = waitFor(p2.socket, 'accusation:result',
      (r) => r.correct === false && r.solution && r.solution.roomId === solution.roomId);
    const p2ElimPrivP = waitFor(p2.socket, 'state:player', (s) => s.eliminated === true);
    const hostNextP = waitFor(host, 'state:public',
      (s) => s.phase === PHASES.AWAIT_ACTION && s.currentPlayerId === p3.playerId && s.players.find((p) => p.id === p2.playerId).eliminated === true);
    const p3NextP = waitFor(p3.socket, 'state:public',
      (s) => s.phase === PHASES.AWAIT_ACTION && s.currentPlayerId === p3.playerId);

    p2.socket.emit('turn:accuse', wrongAccP2);
    await Promise.all([p2ResultP, p2ElimPrivP, hostNextP, p3NextP]);

    assert.deepStrictEqual(g.suspectPositions.mustard, { type: 'room', roomId: 'kitchen' },
      'eliminated pawn blocking a door must move into that room');
    const p2Priv = latestState(p2.socket, 'state:player');
    assert.strictEqual(p2Priv.eliminated, true);
    assert.strictEqual(p2Priv.eliminationResult.accusation.suspectId, wrongAccP2.suspectId);
    assert.strictEqual(p2Priv.eliminationResult.accusation.weaponId, wrongAccP2.weaponId);
    assert.strictEqual(p2Priv.eliminationResult.accusation.roomId, wrongAccP2.roomId);
    assert.strictEqual(findKeyPaths(p2Priv, 'solution').length, 0, 'private state must not carry solution');
    assert.strictEqual('solution' in p2Priv.eliminationResult, false, 'eliminationResult in state must not carry solution');
    // Other players did NOT receive accusation:result (and scan would catch any solution)
    assert.strictEqual(logEvents(p3.socket, 'accusation:result').length, 0);
    assert.strictEqual(logEvents(p1.socket, 'accusation:result').length, 0);
    assert.strictEqual(logEvents(host, 'accusation:result').length, 0);
    assert.strictEqual(logEvents(p3.socket, 'game:over').length, 0);
    assert.strictEqual(latestState(host, 'state:public').phase, PHASES.AWAIT_ACTION);
  }
  assertNoUnexpectedSolution('after P2 wrong accusation');

  // ---- Reconnect P2 mid-game with token: old socket invalidated, full snapshot +
  //      private accusation:result re-emitted only to P2.
  let p2c;
  {
    const p2old = p2.socket;
    const p2new = await connectClient('P2-reconnected');
    p2new._allowSolution.add('accusation:result');
    p2new._allowSolution.add('game:over');
    const joinedP = waitFor(p2new, 'player:joined', (p) => p.playerId === p2.playerId && p.reconnected === true);
    const pubP = waitFor(p2new, 'state:public', (s) => s.phase === PHASES.AWAIT_ACTION && s.roomCode === roomCode);
    const privP = waitFor(p2new, 'state:player',
      (s) => s.playerId === p2.playerId && s.eliminated === true && s.eliminationResult && s.eliminationResult.accusation.roomId === wrongAccP2.roomId);
    const resultP = waitFor(p2new, 'accusation:result', (r) => r.correct === false && r.solution && r.solution.roomId === solution.roomId);
    const oldGoneP = waitFor(p2old, 'disconnect');

    const res = await emitAck(p2new, 'player:join', {
      roomCode, name: 'Bob', suspectId: 'mustard', sessionToken: p2.sessionToken,
    });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.reconnected, true);
    assert.strictEqual(res.playerId, p2.playerId);
    await Promise.all([joinedP, pubP, privP, resultP, oldGoneP]);
    assert.strictEqual(p2old.connected, false, 'old player socket must be disconnected after reconnect');
    assert.strictEqual(room.playerSockets.get(p2.playerId), p2new.id, 'player socket ownership moved to new socket');
    assert.strictEqual(findKeyPaths(latestState(p2new, 'state:player'), 'solution').length, 0);
    assert.strictEqual(g.phase, PHASES.AWAIT_ACTION, 'game must continue normally after reconnect');
    p2c = p2new;
  }
  assertNoUnexpectedSolution('after P2 reconnect');

  // ---- Eliminated players still disprove; pending-disprove waits on disconnect and
  //      is fully restored to a reconnecting disprover (snapshot + explicit event).
  g.suspectPositions.white = { type: 'room', roomId: 'kitchen' };
  g.movedBySuggestion.white = true;
  g.players.get(p1.playerId).hand = ['candlestick', 'dagger', 'rope', 'revolver', 'lead_piping', 'ballroom'];
  g.players.get(p2.playerId).hand = ['spanner', 'library', 'study', 'hall', 'lounge', 'conservatory'];
  g.players.get(p3.playerId).hand = ['rope', 'revolver', 'candlestick', 'dagger', 'lead_piping', 'billiard_room'];

  let p2d;
  {
    const stayP = waitFor(host, 'state:public', (s) => s.phase === PHASES.MAY_SUGGEST && s.currentPlayerId === p3.playerId);
    p3.socket.emit('turn:stay');
    await stayP;

    const hostDispP = waitFor(host, 'state:public',
      (s) => s.phase === PHASES.DISPROVING && s.disproveStatus
        && s.disproveStatus.disproverId === p2.playerId
        && s.disproveStatus.passedIds.includes(p1.playerId));
    const p2ReqP = waitFor(p2c, 'disprove:request', (d) => d.suggesterId === p3.playerId && d.matchingCards.some((c) => c.id === 'spanner'));
    const p2PrivP = waitFor(p2c, 'state:player', (s) => s.pendingDisprove && s.pendingDisprove.suggesterId === p3.playerId);

    p3.socket.emit('turn:suggest', { suspectId: 'mustard', weaponId: 'spanner' });
    await Promise.all([hostDispP, p2ReqP, p2PrivP]);
    assert.strictEqual(g.phase, PHASES.DISPROVING);
    assert.strictEqual(logEvents(p1.socket, 'disprove:request').length, 0, 'players who passed do not get the prompt');
    assert.deepStrictEqual(
      latestState(host, 'state:public').disproveStatus.passedIds,
      [p1.playerId],
      'clockwise order passes P1 and lands on eliminated P2'
    );

    // Disconnect the pending disprover: phase waits, nobody is skipped.
    const hostWaitP = waitFor(host, 'state:public',
      (s) => s.phase === PHASES.DISPROVING && s.disproveStatus && s.disproveStatus.disproverDisconnected === true);
    p2c.disconnect();
    await hostWaitP;
    assert.strictEqual(g.phase, PHASES.DISPROVING, 'disprove must wait for the disconnected player');
    assert.strictEqual(g.pendingDisprove.disproverId, p2.playerId);

    // Reconnect in DISPROVING: new socket gets snapshot AND explicit disprove:request,
    // plus (as a previously eliminated wrong accuser) its private accusation:result.
    const p2dSock = await connectClient('P2-reconnected-disprove');
    p2dSock._allowSolution.add('accusation:result');
    p2dSock._allowSolution.add('game:over');
    const joinedP = waitFor(p2dSock, 'player:joined', (p) => p.playerId === p2.playerId && p.reconnected === true);
    const pubP = waitFor(p2dSock, 'state:public', (s) => s.phase === PHASES.DISPROVING);
    const privP = waitFor(p2dSock, 'state:player',
      (s) => s.pendingDisprove && s.pendingDisprove.matchingCards.some((c) => c.id === 'spanner'));
    const reqP = waitFor(p2dSock, 'disprove:request', (d) => d.suggesterId === p3.playerId);
    const resultP = waitFor(p2dSock, 'accusation:result', (r) => r.correct === false && r.solution && r.solution.roomId === solution.roomId);

    const res = await emitAck(p2dSock, 'player:join', {
      roomCode, name: 'Bob', suspectId: 'mustard', sessionToken: p2.sessionToken,
    });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.reconnected, true);
    await Promise.all([joinedP, pubP, privP, reqP, resultP]);
    assert.strictEqual(room.playerSockets.get(p2.playerId), p2dSock.id);
    assert.strictEqual(findKeyPaths(latestState(p2dSock, 'state:player'), 'solution').length, 0);
    p2d = p2dSock;
  }
  assertNoUnexpectedSolution('after disprover reconnect');

  // P2 (reconnected disprover) shows spanner; ONLY the suggester P3 receives the reveal.
  {
    const p1RevealBefore = logEvents(p1.socket, 'disprove:revealed').length;
    const p3RevealP = waitFor(p3.socket, 'disprove:revealed', (d) => d.disproverId === p2.playerId && d.card.id === 'spanner');
    const hostPostP = waitFor(host, 'state:public', (s) => s.phase === PHASES.POST_SUGGEST);
    p2d.emit('disprove:choose', { cardId: 'spanner' });
    await Promise.all([p3RevealP, hostPostP]);
    assert.strictEqual(logEvents(p1.socket, 'disprove:revealed').length, p1RevealBefore, 'only the current suggester sees the reveal');
    assert.strictEqual(logEvents(p2d, 'disprove:revealed').length, 0);
    assert.strictEqual(logEvents(host, 'disprove:revealed').length, 0);
    // Suggester's private snapshot carries the pending reveal, but never a solution.
    const p3priv = latestState(p3.socket, 'state:player');
    assert.strictEqual(p3priv.pendingReveal.card.id, 'spanner');
    assert.strictEqual(findKeyPaths(p3priv, 'solution').length, 0);
  }

  // Reconnecting the suggester while the reveal is still pending must restore
  // pendingReveal in the snapshot AND emit the explicit disprove:revealed event.
  let p3b;
  {
    const p3old = p3.socket;
    const p3new = await connectClient('P3-reconnected-reveal');
    p3new._allowSolution.add('game:over');
    const joinedP = waitFor(p3new, 'player:joined', (p) => p.playerId === p3.playerId && p.reconnected === true);
    const pubP = waitFor(p3new, 'state:public', (s) => s.phase === PHASES.POST_SUGGEST);
    const privP = waitFor(p3new, 'state:player', (s) => s.pendingReveal && s.pendingReveal.card.id === 'spanner');
    const revealP = waitFor(p3new, 'disprove:revealed', (d) => d.disproverId === p2.playerId && d.card.id === 'spanner');
    const oldGoneP = waitFor(p3old, 'disconnect');
    const res = await emitAck(p3new, 'player:join', {
      roomCode, name: 'Cara', suspectId: 'white', sessionToken: p3.sessionToken,
    });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.reconnected, true);
    await Promise.all([joinedP, pubP, privP, revealP, oldGoneP]);
    assert.strictEqual(p3old.connected, false);
    assert.strictEqual(room.playerSockets.get(p3.playerId), p3new.id);
    assert.strictEqual(findKeyPaths(latestState(p3new, 'state:player'), 'solution').length, 0);
    p3b = p3new;
  }
  assertNoUnexpectedSolution('after suggester reconnect with pending reveal');

  // P3b acknowledges the reveal, then ends the turn.
  {
    const ackPrivP = waitFor(p3b, 'state:player', (s) => s.pendingReveal === null);
    p3b.emit('disprove:ack');
    await ackPrivP;

    const p1TurnP = waitFor(host, 'state:public', (s) => s.phase === PHASES.AWAIT_ACTION && s.currentPlayerId === p1.playerId);
    p3b.emit('turn:end');
    await p1TurnP;
    assert.strictEqual(g.getCurrentPlayer().id, p1.playerId);
  }

  // ---- Wrong accusation by P1 -> eliminated, then P3 (last active) wrong -> GAME_OVER no winner.
  p1.socket._allowSolution.add('accusation:result');
  {
    const wrongP1 = {
      suspectId: solution.suspectId === 'white' ? 'green' : 'white',
      weaponId: solution.weaponId === 'rope' ? 'spanner' : 'rope',
      roomId: solution.roomId === 'study' ? 'lounge' : 'study',
    };
    const p1ResP = waitFor(p1.socket, 'accusation:result', (r) => r.correct === false && r.solution.roomId === solution.roomId);
    const p1ElimP = waitFor(p1.socket, 'state:player', (s) => s.eliminated === true && s.eliminationResult != null);
    const hostNextP = waitFor(host, 'state:public',
      (s) => s.phase === PHASES.AWAIT_ACTION && s.currentPlayerId === p3.playerId);
    p1.socket.emit('turn:accuse', wrongP1);
    await Promise.all([p1ResP, p1ElimP, hostNextP]);
    assert.strictEqual(g.phase, PHASES.AWAIT_ACTION);
    assert.strictEqual(logEvents(p3b, 'accusation:result').length, 0);
    assert.strictEqual(logEvents(host, 'accusation:result').length, 0);
  }
  assertNoUnexpectedSolution('after P1 wrong accusation');

  p3b._allowSolution.add('accusation:result');
  {
    const wrongP3 = {
      suspectId: solution.suspectId === 'scarlett' ? 'plum' : 'scarlett',
      weaponId: solution.weaponId === 'rope' ? 'spanner' : 'rope',
      roomId: solution.roomId === 'lounge' ? 'study' : 'lounge',
    };
    const hostOverP = waitFor(host, 'game:over', (o) => o.winnerId === null && o.solution && o.solution.roomId === solution.roomId);
    const p3OverP = waitFor(p3b, 'game:over', (o) => o.winnerId === null && o.solution && o.solution.roomId === solution.roomId);
    const p1OverP = waitFor(p1.socket, 'game:over', (o) => o.winnerId === null && o.solution && o.solution.roomId === solution.roomId);
    const p2OverP = waitFor(p2d, 'game:over', (o) => o.winnerId === null && o.solution && o.solution.roomId === solution.roomId);
    const p3ResP = waitFor(p3b, 'accusation:result', (r) => r.correct === false && r.solution.roomId === solution.roomId);
    const hostGameOverP = waitFor(host, 'state:public', (s) => s.phase === PHASES.GAME_OVER && s.winnerId === null);
    const p3GameOverP = waitFor(p3b, 'state:public', (s) => s.phase === PHASES.GAME_OVER && s.winnerId === null);

    p3b.emit('turn:accuse', wrongP3);
    const [hostOver] = await Promise.all([hostOverP, p3OverP, p1OverP, p2OverP, p3ResP, hostGameOverP, p3GameOverP]);

    assert.strictEqual(g.phase, PHASES.GAME_OVER);
    assert.strictEqual(g.winnerId, null, 'last player wrong accusation = no winner');
    assert.deepStrictEqual(hostOver.solution, solution, 'game:over carries the envelope');
    const finalHostPub = latestState(host, 'state:public');
    assert.strictEqual(finalHostPub.phase, PHASES.GAME_OVER);
    assert.strictEqual(findKeyPaths(finalHostPub, 'solution').length, 0, 'even at game over public state has no envelope');
    for (const c of [p3b, p2d, p1.socket]) {
      const privNow = latestState(c, 'state:player');
      assert.strictEqual(findKeyPaths(privNow, 'solution').length, 0, 'game-over private snapshot has no envelope');
      assert.strictEqual(privNow.eliminated, true);
    }
    assert.strictEqual(logEvents(host, 'accusation:result').length, 0, 'host never receives private accusation results');
  }
  assertNoUnexpectedSolution('after no-winner game over');

  // ---- Reconnects at GAME_OVER: full snapshot + game:over; wrong accusers also get accusation:result.
  let p3c;
  {
    const p3old = p3b;
    const p3new = await connectClient('P3-reconnected-gameover');
    p3new._allowSolution.add('game:over');
    p3new._allowSolution.add('accusation:result');
    const joinedP = waitFor(p3new, 'player:joined', (p) => p.playerId === p3.playerId && p.reconnected === true);
    const pubP = waitFor(p3new, 'state:public', (s) => s.phase === PHASES.GAME_OVER);
    const privP = waitFor(p3new, 'state:player', (s) => s.eliminated === true && s.eliminationResult != null);
    const overP = waitFor(p3new, 'game:over', (o) => o.winnerId === null && o.solution.roomId === solution.roomId);
    const resP = waitFor(p3new, 'accusation:result', (r) => r.correct === false && r.solution.roomId === solution.roomId);
    const oldGoneP = waitFor(p3old, 'disconnect');
    const res = await emitAck(p3new, 'player:join', {
      roomCode, name: 'Cara', suspectId: 'white', sessionToken: p3.sessionToken,
    });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.reconnected, true);
    await Promise.all([joinedP, pubP, privP, overP, resP, oldGoneP]);
    assert.strictEqual(p3old.connected, false);
    assert.strictEqual(room.playerSockets.get(p3.playerId), p3new.id);
    assert.strictEqual(findKeyPaths(latestState(p3new, 'state:player'), 'solution').length, 0);
    p3c = p3new;
  }

  let p1b;
  {
    const p1new = await connectClient('P1-reconnected-gameover');
    p1new._allowSolution.add('game:over');
    p1new._allowSolution.add('accusation:result');
    const joinedP = waitFor(p1new, 'player:joined', (p) => p.playerId === p1.playerId && p.reconnected === true);
    const pubP = waitFor(p1new, 'state:public', (s) => s.phase === PHASES.GAME_OVER);
    const privP = waitFor(p1new, 'state:player', (s) => s.eliminated === true);
    const overP = waitFor(p1new, 'game:over', (o) => o.solution.roomId === solution.roomId);
    const resP = waitFor(p1new, 'accusation:result', (r) => r.correct === false && r.solution.roomId === solution.roomId);
    const oldGoneP = waitFor(p1.socket, 'disconnect');
    const res = await emitAck(p1new, 'player:join', {
      roomCode, name: 'Alice', suspectId: 'scarlett', sessionToken: p1.sessionToken,
    });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.reconnected, true);
    await Promise.all([joinedP, pubP, privP, overP, resP, oldGoneP]);
    assert.strictEqual(p1.socket.connected, false);
    assert.strictEqual(room.playerSockets.get(p1.playerId), p1new.id);
    p1b = p1new;
  }
  assertNoUnexpectedSolution('after player reconnects at game over');

  // Another wrong accuser (P2) reconnecting at GAME_OVER gets both game:over and its
  // private accusation:result again (wrong accusers may always re-see the envelope).
  let p2e;
  {
    const p2new = await connectClient('P2-reconnected-gameover');
    p2new._allowSolution.add('game:over');
    p2new._allowSolution.add('accusation:result'); // it IS a wrong accuser from earlier, allow event name
    const joinedP = waitFor(p2new, 'player:joined', (p) => p.playerId === p2.playerId && p.reconnected === true);
    const overP = waitFor(p2new, 'game:over', (o) => o.solution.roomId === solution.roomId);
    const privP = waitFor(p2new, 'state:player', (s) => s.eliminated === true && s.eliminationResult != null);
    const oldGoneP = waitFor(p2d, 'disconnect');
    const res = await emitAck(p2new, 'player:join', {
      roomCode, name: 'Bob', suspectId: 'mustard', sessionToken: p2.sessionToken,
    });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.reconnected, true);
    await Promise.all([joinedP, overP, privP, oldGoneP]);
    // Give any late event a chance to arrive, then verify wrong-accuser envelope was re-sent.
    await new Promise((r) => setTimeout(r, 100));
    assert.strictEqual(logEvents(p2new, 'accusation:result').length, 1);
    p2e = p2new;
  }

  // Host reconnect at GAME_OVER: old host invalidated, new host gets snapshot + game:over.
  let hostB;
  {
    const hostOld = host;
    const hostNew = await connectClient('host-reconnected');
    hostNew._allowSolution.add('game:over');
    const createdP = waitFor(hostNew, 'host:room_created', (r) => r.roomCode === roomCode && r.hostToken === hostToken);
    const pubP = waitFor(hostNew, 'state:public', (s) => s.phase === PHASES.GAME_OVER && s.roomCode === roomCode);
    const overP = waitFor(hostNew, 'game:over', (o) => o.winnerId === null && o.solution.roomId === solution.roomId);
    const oldGoneP = waitFor(hostOld, 'disconnect');
    const res = await emitAck(hostNew, 'host:resume', { roomCode, hostToken });
    assert.strictEqual(res.ok, true);
    await Promise.all([createdP, pubP, overP, oldGoneP]);
    assert.strictEqual(hostOld.connected, false, 'old host socket must be invalidated');
    assert.strictEqual(room.hostSocketId, hostNew.id);
    assert.strictEqual(logEvents(hostNew, 'state:player').length, 0);
    hostB = hostNew;
  }
  assertNoUnexpectedSolution('after host reconnect at game over');

  // Host reset -> lobby clears game over state (no envelope in lobby snapshots)
  {
    const lobbyP = waitFor(hostB, 'state:public', (s) => s.phase === PHASES.LOBBY && s.gameId === null);
    const p3LobbyP = waitFor(p3c, 'state:public', (s) => s.phase === PHASES.LOBBY);
    const p1LobbyP = waitFor(p1b, 'state:public', (s) => s.phase === PHASES.LOBBY);
    hostB.emit('game:reset');
    await Promise.all([lobbyP, p3LobbyP, p1LobbyP]);
    const lobby = latestState(hostB, 'state:public');
    assert.strictEqual(lobby.phase, PHASES.LOBBY);
    assert.strictEqual(findKeyPaths(lobby, 'solution').length, 0);
  }

  // =========================================================================
  // Scenario B: Correct accusation ends game with winner; all get game:over
  // =========================================================================
  let roomB;
  let hostB2;
  {
    const h = await createHost('hostB');
    hostB2 = h.host;
    roomB = rooms.get(h.roomCode);
    const pb1 = await joinPlayer(h.roomCode, 'W1', 'scarlett', 'W1');
    const pb2 = await joinPlayer(h.roomCode, 'W2', 'mustard', 'W2');
    const pb3 = await joinPlayer(h.roomCode, 'W3', 'white', 'W3');
    await startAndWait(hostB2, [pb1, pb2, pb3]);
    const sol = { ...roomB.game.solution };
    const overHostP = waitFor(hostB2, 'game:over', (o) => o.winnerId === pb1.playerId && o.solution.roomId === sol.roomId);
    const over1P = waitFor(pb1.socket, 'game:over', (o) => o.winnerId === pb1.playerId);
    const over2P = waitFor(pb2.socket, 'game:over', (o) => o.winnerId === pb1.playerId);
    const over3P = waitFor(pb3.socket, 'game:over', (o) => o.winnerId === pb1.playerId);
    const pubP = waitFor(hostB2, 'state:public', (s) => s.phase === PHASES.GAME_OVER && s.winnerId === pb1.playerId);
    pb1.socket.emit('turn:accuse', { suspectId: sol.suspectId, weaponId: sol.weaponId, roomId: sol.roomId });
    const [hostOver] = await Promise.all([overHostP, over1P, over2P, over3P, pubP]);
    assert.deepStrictEqual(hostOver.solution, sol);
    assert.strictEqual(roomB.game.phase, PHASES.GAME_OVER);
    assert.strictEqual(roomB.game.winnerId, pb1.playerId);
    // Losers never receive the envelope as a private accusation result
    assert.strictEqual(logEvents(pb2.socket, 'accusation:result').length, 0);
    assert.strictEqual(logEvents(pb3.socket, 'accusation:result').length, 0);
    assert.strictEqual(logEvents(hostB2, 'accusation:result').length, 0);
    // New attack path rejected after game over
    const postOverErr = waitFor(pb2.socket, 'error', (e) => e.code === 'INVALID_PHASE' || e.code === 'NOT_YOUR_TURN');
    pb2.socket.emit('turn:roll');
    await postOverErr;
  }
  assertNoUnexpectedSolution('after winner game over');

  // =========================================================================
  // Scenario C: 3-6 player rooms deal correct hands and start with expected turn order
  // =========================================================================
  const expectedDeals = {
    3: [6, 6, 6],
    4: [5, 5, 4, 4],
    5: [4, 4, 4, 3, 3],
    6: [3, 3, 3, 3, 3, 3],
  };
  const suspectsOrder = ['scarlett', 'mustard', 'white', 'green', 'peacock', 'plum'];
  for (const n of [3, 4, 5, 6]) {
    const h = await createHost(`host-${n}p`);
    const players = [];
    for (let i = 0; i < n; i++) {
      players.push(await joinPlayer(h.roomCode, `N${n}-${i + 1}`, suspectsOrder[i], `N${n}-P${i + 1}`));
    }
    const infoN = await emitAck(infoSock, 'room:info', { roomCode: h.roomCode });
    assert.strictEqual(infoN.takenSuspects.length, n);
    await startAndWait(h.host, players);
    const rr = rooms.get(h.roomCode);
    const pub = latestState(h.host, 'state:public');
    assert.strictEqual(pub.players.length, n);
    assert.strictEqual(pub.currentPlayerId, players[0].playerId, `n=${n}: first played suspect starts`);
    const hands = players.map((p) => latestState(p.socket, 'state:player').hand.map((c) => c.id));
    assert.deepStrictEqual(sortedDesc(hands.map((x) => x.length)), expectedDeals[n], `n=${n}: deal sizes`);
    const all = new Set(hands.flat());
    assert.strictEqual(all.size, 18, `n=${n}: 18 non-envelope cards dealt`);
    const sol = rr.game.solution;
    for (const sid of [sol.suspectId, sol.weaponId, sol.roomId]) {
      assert(!all.has(sid), `n=${n}: envelope card ${sid} was dealt`);
    }
    // Trying to join after start is blocked even with a free suspect
    if (n < 6) {
      const late = await connectClient(`late-${n}p`);
      const lateErrP = waitFor(late, 'error', (e) => e.code === 'GAME_IN_PROGRESS');
      const lateRes = await emitAck(late, 'player:join', {
        roomCode: h.roomCode, name: 'Late', suspectId: suspectsOrder[n],
      });
      assert.strictEqual(lateRes.ok, false);
      await lateErrP;
      late.disconnect();
    }
    for (const c of [h.host, ...players.map((p) => p.socket)]) c.disconnect();
  }
  assertNoUnexpectedSolution('after 3-6 player rooms');

  // =========================================================================
  // Scenario D: Host bot controls (add/remove/lobby locking) and bots act fairly
  // =========================================================================
  {
    const h = await createHost('host-bots');
    const add1P = waitFor(h.host, 'state:public', (s) => s.players.length === 1 && s.players[0].isBot === true);
    h.host.emit('host:add_bot');
    await add1P;
    const add2P = waitFor(h.host, 'state:public', (s) => s.players.length === 2 && s.players.every((p) => p.isBot));
    h.host.emit('host:add_bot');
    await add2P;
    const botInfo = await emitAck(infoSock, 'room:info', { roomCode: h.roomCode });
    assert.deepStrictEqual([...botInfo.takenSuspects].sort(), ['mustard', 'scarlett']);
    const bot2Id = latestState(h.host, 'state:public').players[1].id;
    const removedP = waitFor(h.host, 'state:public', (s) => s.players.length === 1);
    h.host.emit('host:remove_bot', { playerId: bot2Id });
    await removedP;
    const readdP = waitFor(h.host, 'state:public', (s) => s.players.length === 2);
    h.host.emit('host:add_bot');
    await readdP;
    // Non-bot ids cannot be removed
    const botPlayers = latestState(h.host, 'state:public').players;
    const human = await joinPlayer(h.roomCode, 'Human', 'white', 'bot-human');
    const notBotErr = waitFor(h.host, 'error', (e) => e.code === 'NOT_A_BOT');
    h.host.emit('host:remove_bot', { playerId: human.playerId });
    await notBotErr;
    // Player cannot add/remove bots or change game speed
    const unauthErr = waitFor(human.socket, 'error', (e) => e.code === 'UNAUTHORIZED');
    human.socket.emit('host:add_bot');
    await unauthErr;
    const speedAuthErr = waitFor(human.socket, 'error', (e) => e.code === 'UNAUTHORIZED');
    human.socket.emit('host:set_speed', { speed: 3 });
    await speedAuthErr;
    // Host speed changes are validated and included in public state
    const badSpeedErr = waitFor(h.host, 'error', (e) => e.code === 'INVALID_SPEED');
    h.host.emit('host:set_speed', { speed: 9 });
    await badSpeedErr;
    assert.strictEqual(latestState(h.host, 'state:public').speed, 1, 'invalid speed must not change state');
    const speed3P = waitFor(h.host, 'state:public', (s) => s.speed === 3);
    h.host.emit('host:set_speed', { speed: 3 });
    await speed3P;
    assert.strictEqual(latestState(h.host, 'state:public').speed, 3);
    // Start: bot should take its turn (roll) without any human action
    assert.strictEqual(botPlayers[0].suspectId, 'scarlett');
    const botMoveP = waitFor(h.host, 'state:public', (s) => s.phase === PHASES.MOVING, 3500);
    const startPubP = waitFor(h.host, 'state:public', (s) => s.phase === PHASES.AWAIT_ACTION);
    h.host.emit('game:start');
    await startPubP;
    const moving = await botMoveP;
    assert.strictEqual(moving.phase, PHASES.MOVING);
    assert.strictEqual(moving.speed, 3, 'host speed persists into the started game');
    assert(Array.isArray(moving.dice) && moving.dice.length === 2, 'bot must actually roll dice');
    assert(moving.validMoves.length > 0, 'open board roll must offer legal moves');

    // Bot seats cannot be hijacked: bots have no phone token, even if the old
    // predictable "bot-<playerId>" guess is supplied.
    const hijack = await connectClient('bot-hijack');
    const hijackRes = await emitAck(hijack, 'player:join', {
      roomCode: h.roomCode,
      name: 'Hijack',
      suspectId: 'peacock',
      sessionToken: `bot-${botPlayers[0].id}`,
    });
    assert.strictEqual(hijackRes.ok, false, 'bot seats must not be hijackable by a guessed token');
    hijack.disconnect();

    // Let both bots finish their turns and pass control to the human. If a bot
    // suggestion asks the human to disprove, answer it like a phone would.
    let reachedHuman = false;
    let humanDisproves = 0;
    const deadline = Date.now() + 16000;
    while (Date.now() < deadline) {
      const pub = latestState(h.host, 'state:public');
      const priv = latestState(human.socket, 'state:player');
      if (pub.phase === PHASES.GAME_OVER) break;
      if (pub.phase === PHASES.DISPROVING && priv && priv.pendingDisprove) {
        const cardId = priv.pendingDisprove.matchingCards[0].id;
        human.socket.emit('disprove:choose', { cardId });
        humanDisproves++;
        await new Promise((r) => setTimeout(r, 1200));
        continue;
      }
      if (pub.currentPlayerId === human.playerId && pub.phase === PHASES.AWAIT_ACTION) {
        reachedHuman = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.strictEqual(
      reachedHuman,
      true,
      `bots must finish their turns and pass control to the human; last phase ${latestState(h.host, 'state:public')?.phase}`
    );
    const pubAtHuman = latestState(h.host, 'state:public');
    assert.strictEqual(pubAtHuman.currentPlayerId, human.playerId);
    console.log(`  Bots completed their turns; human now active (human disproves answered: ${humanDisproves})`);
    clearBotTimers();
  }
  assertNoUnexpectedSolution('after bot scenario');

  // =========================================================================
  // Scenario E: Eliminated bot still disproves; server drives it automatically
  // =========================================================================
  {
    const h = await createHost('host-bot-disprove');
    const add1 = waitFor(h.host, 'state:public', (s) => s.players.length === 1 && s.players[0].isBot);
    h.host.emit('host:add_bot');
    await add1;
    const add2 = waitFor(h.host, 'state:public', (s) => s.players.length === 2 && s.players.every((p) => p.isBot));
    h.host.emit('host:add_bot');
    await add2;
    const humanE = await joinPlayer(h.roomCode, 'Dana', 'white', 'E-human');
    await startAndWait(h.host, [humanE]);
    clearBotTimers();

    const roomE = rooms.get(h.roomCode);
    const gE = roomE.game;
    const botsE = latestState(h.host, 'state:public').players.filter((p) => p.isBot);
    const botScarlett = botsE.find((p) => p.suspectId === 'scarlett');
    const botMustard = botsE.find((p) => p.suspectId === 'mustard');
    assert(botScarlett && botMustard, 'Scarlett and Mustard bots must be present');
    assert.strictEqual(gE.getCurrentPlayer().id, botScarlett.id);

    // Deterministic setup: human White is in the Kitchen; eliminated bot
    // Scarlett holds the Spanner; living bot Mustard holds no matching card.
    gE.currentTurnIndex = gE.turnOrder.indexOf(humanE.playerId);
    gE.phase = PHASES.MAY_SUGGEST;
    gE.pendingDisprove = null;
    gE.pendingRevealedCard = null;
    gE.suspectPositions.white = { type: 'room', roomId: 'kitchen' };
    const pScar = gE.players.get(botScarlett.id);
    pScar.eliminated = true;
    pScar.hand = ['spanner', 'library', 'study'];
    gE.players.get(botMustard.id).hand = ['rope', 'revolver', 'ballroom'];
    gE.players.get(humanE.playerId).hand = ['dagger', 'candlestick', 'hall'];

    const dispP = waitFor(h.host, 'state:public',
      (s) => s.phase === PHASES.DISPROVING && s.disproveStatus?.disproverId === botScarlett.id);
    const revealP = waitFor(humanE.socket, 'disprove:revealed',
      (d) => d.disproverId === botScarlett.id && d.card.id === 'spanner');
    const postP = waitFor(h.host, 'state:public', (s) => s.phase === PHASES.POST_SUGGEST);

    humanE.socket.emit('turn:suggest', { suspectId: 'mustard', weaponId: 'spanner' });
    const [dispState, reveal] = await Promise.all([dispP, revealP, postP]);

    assert.strictEqual(dispState.disproveStatus.disproverId, botScarlett.id);
    assert.deepStrictEqual(dispState.disproveStatus.passedIds, [], 'eliminated bot is checked first');
    assert.strictEqual(reveal.card.id, 'spanner', 'suggester privately sees the card shown by the bot');
    assert.strictEqual(logEvents(h.host, 'disprove:revealed').length, 0, 'host never sees the privately shown card');
    assert.strictEqual(
      logEvents(h.host, 'disprove:public').at(-1).args[0].shownBy,
      botScarlett.id,
      'public announcement names only who showed a card'
    );
    assert.strictEqual(gE.phase, PHASES.POST_SUGGEST);
    assert.strictEqual(gE.pendingRevealedCard.suggesterId, humanE.playerId);
    const humanPriv = latestState(humanE.socket, 'state:player');
    assert.strictEqual(humanPriv.pendingReveal.card.id, 'spanner');
    assert.strictEqual(findKeyPaths(humanPriv, 'solution').length, 0);
    clearBotTimers();
  }
  assertNoUnexpectedSolution('after eliminated bot disprove scenario');

  // =========================================================================
  // Scenario F: Human roll/move broadcasts public hop-path metadata & speech
  // =========================================================================
  {
    const h = await createHost('host-motion');
    const f1 = await joinPlayer(h.roomCode, 'Mia', 'scarlett', 'F-P1');
    const f2 = await joinPlayer(h.roomCode, 'Ned', 'mustard', 'F-P2');
    const f3 = await joinPlayer(h.roomCode, 'Oli', 'white', 'F-P3');
    await startAndWait(h.host, [f1, f2, f3]);
    const roomF = rooms.get(h.roomCode);
    const gF = roomF.game;
    clearBotTimers();

    // Put Scarlett in the open corridor so any 2d6 roll has legal moves.
    gF.suspectPositions.scarlett = { type: 'corridor', x: 9, y: 17 };
    const rollP = waitFor(h.host, 'state:public',
      (s) => s.phase === PHASES.MOVING && s.lastEvent?.type === 'roll' && s.lastEvent.playerId === f1.playerId);
    f1.socket.emit('turn:roll');
    const rolled = await rollP;
    assert.strictEqual(rolled.speed, 1, 'new rooms default to 1x');
    assert.strictEqual(rolled.lastEvent.suspectId, 'scarlett');
    assert.strictEqual(rolled.lastEvent.rollTotal, rolled.dice[0] + rolled.dice[1]);
    assert(rolled.validMoves.length > 0, 'roll from open corridor must offer moves');
    assert(rolled.speech.some((sp) => sp.playerId === f1.playerId && /steps/.test(sp.text)),
      'roll must add a public thought bubble');
    assert.strictEqual(findKeyPaths(rolled, 'solution').length, 0);
    assert.strictEqual(findKeyPaths(rolled, 'hand').length, 0);

    // Prefer a room-entering move so the final hop targets a room; otherwise
    // take the longest path.
    const dest = rolled.validMoves.find((m) => m.type === 'room') || rolled.validMoves[0];
    const fullDest = gF.validMoves.find((m) => m.id === dest.id);
    assert(fullDest && fullDest.path.length === fullDest.steps + 1 && fullDest.path.length > 1);

    const moveP = waitFor(h.host, 'state:public',
      (s) => s.lastEvent?.type === 'move' && s.lastEvent.playerId === f1.playerId);
    const f2MoveP = waitFor(f2.socket, 'state:public',
      (s) => s.lastEvent?.type === 'move' && s.lastEvent.playerId === f1.playerId);
    const f3MoveP = waitFor(f3.socket, 'state:public',
      (s) => s.lastEvent?.type === 'move' && s.lastEvent.playerId === f1.playerId);
    f1.socket.emit('turn:move', { destinationId: dest.id });
    const [moved, moved2, moved3] = await Promise.all([moveP, f2MoveP, f3MoveP]);
    assert.strictEqual(moved.phase, dest.type === 'room' ? PHASES.MAY_SUGGEST : PHASES.POST_SUGGEST);
    const ev = moved.lastEvent;
    assert.strictEqual(ev.id, rolled.lastEvent.id + 1, 'move is the next public event after roll');
    assert.strictEqual(ev.suspectId, 'scarlett');
    assert.deepStrictEqual(ev.path, fullDest.path, 'public move event carries the hop path');
    assert.strictEqual(ev.path.length, fullDest.steps + 1);
    assert.deepStrictEqual(ev.path[0], { type: 'corridor', x: 9, y: 17 });
    assert.deepStrictEqual(ev.path[ev.path.length - 1],
      dest.type === 'room'
        ? { type: 'room', roomId: dest.roomId }
        : { type: 'corridor', x: dest.x, y: dest.y });
    assert.strictEqual(ev.destination.id, dest.id);
    assert.strictEqual(ev.destination.type, dest.type);
    assert.strictEqual(ev.destination.steps, fullDest.steps);
    assert.strictEqual(ev.correct, undefined, 'move event must not look like an accusation');
    for (const hidden of ['solution', 'hand', 'cardId', 'card', 'pendingDisprove']) {
      assert.strictEqual(hidden in moved, false, `public state must never include ${hidden}`);
      assert.strictEqual(hidden in ev, false, `move event must never include ${hidden}`);
    }
    const bubble = moved.speech.find((sp) => sp.playerId === f1.playerId);
    assert(bubble && bubble.text.length > 0, 'move must add a public thought bubble');
    assert.deepStrictEqual(Object.keys(bubble).sort(), ['id', 'kind', 'playerId', 'text'],
      'speech bubbles expose only public presentation fields');
    assert.deepStrictEqual(moved2.lastEvent, moved.lastEvent, 'all phones receive the same public move event');
    assert.deepStrictEqual(moved3.lastEvent, moved.lastEvent);
    assert.strictEqual(findKeyPaths(moved, 'solution').length, 0);
    assert.strictEqual(findKeyPaths(moved, 'hand').length, 0);
  }
  assertNoUnexpectedSolution('after human motion metadata scenario');

  // Invalid room info
  const badInfo = await emitAck(infoSock, 'room:info', { roomCode: 'ZZZZ' });
  assert.strictEqual(badInfo.ok, false);

  await disconnectAll();
  console.log('✅ All socket/server privacy, reconnect and flow tests passed!');
}

main()
  .catch((err) => {
    console.error('\n❌ Server integration test failed:');
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => {
    clearBotTimers();
    for (const c of clients) {
      try {
        c.disconnect();
      } catch {}
    }
    io.close(() => {
      if (server.listening) server.close();
      setTimeout(() => process.exit(process.exitCode || 0), 30).unref();
    });
  });
