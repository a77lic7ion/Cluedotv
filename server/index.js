'use strict';

const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const { CluedoGame } = require('./game');
const { BotBrain } = require('./bot');
const { CARDS_BY_ID, PHASES, SUSPECTS, WEAPONS } = require('./constants');

const PORT = Number(process.env.PORT) || 3000;

// --- Host presentation pacing -------------------------------------------------
// `speed` is 1 (slow/readable), 2 (faster) or 3 (fastest). New base delays are
// 1.5x the previous bot delays, so speed 3 = half those delays = twice as fast
// as the app was before hop/thought pacing was added. Host animation constants
// in public/host/host.js mirror HOP_BASE_MS and ACCUSATION_HOLD_MS.
const HOP_BASE_MS = 420;               // per-square pawn hop at 1x
const MOVE_LAND_PAUSE_BASE_MS = 650;   // beat after a hop before the next bot action
const SUGGESTION_READ_BASE_MS = 1000;  // read a suggestion before a bot disproves/ends
const SUGGESTION_HOLD_BASE_MS = 1200;  // extra hold when nobody could disprove
const DISPROVE_HOLD_BASE_MS = 1800;    // let the table see who showed a card
const ACCUSATION_HOLD_BASE_MS = 4500;  // accusation spotlight duration at 1x
const SECRET_PASSAGE_PAUSE_BASE_MS = 900;
const BOT_BASE_DELAYS = {
  MOVING: 1425,     // previous 950ms * 1.5
  DISPROVING: 1350, // previous 900ms * 1.5
  DEFAULT: 1125,    // previous 750ms * 1.5
};

function getBotDelayMs(game) {
  const speed = game.speed || 1;
  let base = BOT_BASE_DELAYS.DEFAULT;
  if (game.phase === PHASES.MOVING) base = BOT_BASE_DELAYS.MOVING;
  else if (game.phase === PHASES.DISPROVING) base = BOT_BASE_DELAYS.DISPROVING;

  let extra = 0;
  const ev = game.lastEvent;
  if (ev) {
    // Wait for the pawn to finish hopping before anyone (bot or human) acts
    // again, even if the hop belongs to a human player.
    if (ev.type === 'move') {
      const segments = Math.max(0, (ev.path?.length || 1) - 1);
      extra += segments * HOP_BASE_MS + MOVE_LAND_PAUSE_BASE_MS;
    } else if (ev.type === 'secret_passage') {
      extra += SECRET_PASSAGE_PAUSE_BASE_MS;
    } else if (ev.type === 'suggestion') {
      extra += SUGGESTION_READ_BASE_MS;
      if (game.phase === PHASES.POST_SUGGEST) extra += SUGGESTION_HOLD_BASE_MS;
    } else if (ev.type === 'disprove') {
      extra += DISPROVE_HOLD_BASE_MS;
    } else if (ev.type === 'accusation') {
      extra += ACCUSATION_HOLD_BASE_MS;
    }
  }
  return Math.round((base + extra) / speed);
}

function getLocalIPv4() {
  const ifaces = os.networkInterfaces();
  const candidates = [];
  for (const [name, list] of Object.entries(ifaces)) {
    for (const iface of list || []) {
      if (iface.family !== 'IPv4' || iface.internal) continue;
      let score = 0;
      if (/^(en|wl|eth|wlan)/i.test(name)) score += 20;
      if (/tailscale|docker|br-|veth|virbr|tun|tap|zt|wg/i.test(name)) score -= 20;
      if (/^192\.168\./.test(iface.address)) score += 10;
      else if (/^10\./.test(iface.address)) score += 6;
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(iface.address)) score += 4;
      if (/^169\.254\./.test(iface.address)) score -= 50;
      candidates.push({ score, address: iface.address });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.address || 'localhost';
}

function generateRoomCode(existing) {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // Skip ambiguous I/O
  let code = '';
  do {
    code = '';
    for (let i = 0; i < 4; i++) {
      code += letters[Math.floor(Math.random() * letters.length)];
    }
  } while (existing.has(code));
  return code;
}

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: false },
});

// Static assets
const publicDir = path.join(__dirname, '..', 'public');
app.get('/', (_req, res) => res.sendFile(path.join(publicDir, 'games', 'index.html')));
app.get('/games', (_req, res) => res.sendFile(path.join(publicDir, 'games', 'index.html')));
app.get('/games/', (_req, res) => res.sendFile(path.join(publicDir, 'games', 'index.html')));
app.get('/host', (_req, res) => res.sendFile(path.join(publicDir, 'host', 'index.html')));
app.get('/play', (_req, res) => res.sendFile(path.join(publicDir, 'play', 'index.html')));
app.use('/shared', express.static(path.join(publicDir, 'shared')));
app.use('/games', express.static(path.join(publicDir, 'games')));
app.use('/host', express.static(path.join(publicDir, 'host')));
app.use('/play', express.static(path.join(publicDir, 'play')));

// In-memory rooms: roomCode -> { game, hostToken, hostSocketId, playerSockets: Map<playerId, socketId> }
const rooms = new Map();

function clearBotTimer(room) {
  if (room && room.botTimer) {
    clearTimeout(room.botTimer);
    room.botTimer = null;
  }
}

/**
 * Deterministic legal fallback used if a bot brain ever returns null or an action
 * is rejected. Uses only public game state and never inspects hands or the envelope.
 */
function getBotSafetyAction(game, botId) {
  if (
    game.phase === PHASES.DISPROVING &&
    game.pendingDisprove &&
    game.pendingDisprove.disproverId === botId
  ) {
    const cardId = game.pendingDisprove.matchingCardIds[0];
    return cardId ? { type: 'disprove', payload: { cardId } } : null;
  }
  const active = game.getCurrentPlayer();
  if (!active || active.id !== botId || active.eliminated) return null;

  if (game.phase === PHASES.AWAIT_ACTION) {
    if (game.canStayAndSuggest(active)) return { type: 'stay' };
    if (game.canUsePassage(active)) return { type: 'use_passage' };
    return { type: 'roll' };
  }
  if (game.phase === PHASES.MOVING) {
    const move = game.validMoves[0];
    return move ? { type: 'move', payload: { destinationId: move.id } } : null;
  }
  if (game.phase === PHASES.MAY_SUGGEST) {
    if (!game.canSuggestNow(active)) return { type: 'end' };
    return {
      type: 'suggest',
      payload: { suspectId: SUSPECTS[0].id, weaponId: WEAPONS[0].id },
    };
  }
  if (game.phase === PHASES.POST_SUGGEST) return { type: 'end' };
  return null;
}

/** Apply one bot action and broadcast on success; returns the game-rule result. */
function applyBotAction(roomCode, room, botId, action) {
  const g = room.game;

  function finish(res) {
    if (res.ok) {
      if (action.thought) g.setSpeech(botId, action.thought, 'thought');
      broadcastState(roomCode);
    }
    return res;
  }

  if (action.type === 'roll') {
    return finish(g.rollDice(botId));
  }
  if (action.type === 'move') {
    return finish(g.move(botId, action.payload?.destinationId));
  }
  if (action.type === 'use_passage') {
    return finish(g.useSecretPassage(botId));
  }
  if (action.type === 'stay') {
    return finish(g.stayAndSuggest(botId));
  }
  if (action.type === 'suggest') {
    const res = g.makeSuggestion(botId, action.payload || {});
    if (res.ok) {
      io.to(roomCode).emit('suggestion:made', {
        suggesterId: botId,
        suspectId: res.suggestion.suspectId,
        weaponId: res.suggestion.weaponId,
        roomId: res.suggestion.roomId,
      });
      if (res.disproverId) {
        const dispSocketId = room.playerSockets.get(res.disproverId);
        const dispSocket = dispSocketId ? io.sockets.sockets.get(dispSocketId) : null;
        if (dispSocket) {
          dispSocket.emit('disprove:request', {
            suggesterId: botId,
            suggestion: res.suggestion,
            matchingCards: res.matchingCardIds.map((cid) => CARDS_BY_ID[cid]),
          });
        }
        io.to(roomCode).emit('disprove:public', {
          suggesterId: botId,
          passedIds: res.passedIds,
          waitingOnId: res.disproverId,
          shownBy: null,
          nobodyCouldDisprove: false,
        });
      } else {
        io.to(roomCode).emit('disprove:public', {
          suggesterId: botId,
          passedIds: res.passedIds,
          waitingOnId: null,
          shownBy: null,
          nobodyCouldDisprove: true,
        });
      }
      finish(res);
    }
    return res;
  }
  if (action.type === 'disprove') {
    const res = g.chooseDisproveCard(botId, action.payload?.cardId);
    if (res.ok) {
      // Feed revealed card privately to suggester (human socket OR bot brain)
      const sugBrain = room.bots.get(res.suggesterId);
      if (sugBrain) {
        sugBrain.recordRevealedCard(res.cardId);
        g.acknowledgeReveal(res.suggesterId);
      } else {
        const sugSocketId = room.playerSockets.get(res.suggesterId);
        const sugSocket = sugSocketId ? io.sockets.sockets.get(sugSocketId) : null;
        if (sugSocket) {
          sugSocket.emit('disprove:revealed', {
            disproverId: res.disproverId,
            card: CARDS_BY_ID[res.cardId],
          });
        }
      }
      io.to(roomCode).emit('disprove:public', {
        suggesterId: res.suggesterId,
        passedIds: res.passedIds,
        waitingOnId: null,
        shownBy: res.disproverId,
        nobodyCouldDisprove: false,
      });
      finish(res);
    }
    return res;
  }
  if (action.type === 'accuse') {
    const res = g.makeAccusation(botId, action.payload || {});
    if (res.ok) {
      if (res.correct || res.gameOver) {
        io.to(roomCode).emit('game:over', {
          winnerId: res.correct ? res.winnerId : null,
          solution: res.solution,
        });
      }
      finish(res);
    }
    return res;
  }
  if (action.type === 'end') {
    return finish(g.endTurn(botId));
  }
  return { error: { code: 'UNKNOWN_BOT_ACTION', message: `Unknown bot action "${action.type}".` } };
}

function scheduleBotStep(roomCode) {
  const room = rooms.get(roomCode);
  if (!room) return;
  clearBotTimer(room);

  const g = room.game;
  if (g.phase === PHASES.LOBBY || g.phase === PHASES.GAME_OVER) return;

  // Determine which bot (if any) needs to act right now
  let actingBotId = null;
  if (g.phase === PHASES.DISPROVING && g.pendingDisprove) {
    if (room.bots.has(g.pendingDisprove.disproverId)) {
      actingBotId = g.pendingDisprove.disproverId;
    }
  } else {
    const active = g.getCurrentPlayer();
    if (active && !active.eliminated && room.bots.has(active.id)) {
      actingBotId = active.id;
    }
  }

  if (!actingBotId) return;

  const delay = getBotDelayMs(g);
  room.botTimer = setTimeout(() => {
    room.botTimer = null;
    const liveRoom = rooms.get(roomCode);
    if (!liveRoom || liveRoom !== room) return;
    const brain = room.bots.get(actingBotId);
    if (!brain) return;

    let action = null;
    try {
      action = brain.decide(g);
    } catch (err) {
      console.error(`[bot] ${actingBotId} failed to decide in ${g.phase}:`, err);
    }

    let res = action
      ? applyBotAction(roomCode, room, actingBotId, action)
      : { error: { code: 'NO_BOT_ACTION', message: 'Bot decided no action.' } };

    if (!res || res.error) {
      if (action) {
        console.warn(
          `[bot] ${actingBotId} action ${action.type} rejected in ${g.phase}: ` +
          `${res?.error?.code || 'UNKNOWN'} (${res?.error?.message || 'no message'})`
        );
      }
      // Defensive fallback: never let a bot's turn stall the whole table.
      const fallback = getBotSafetyAction(g, actingBotId);
      if (fallback) {
        res = applyBotAction(roomCode, room, actingBotId, fallback);
      }
      if (!res || res.error) {
        console.error(
          `[bot] ${actingBotId} could not act in ${g.phase}: ` +
          `${res?.error?.code || 'UNKNOWN'} (${res?.error?.message || 'no message'})`
        );
      }
    }
  }, delay);
}

function broadcastState(roomCode) {
  const room = rooms.get(roomCode);
  if (!room) return;

  const publicState = room.game.getPublicState();

  // Send strictly public state to host
  if (room.hostSocketId) {
    const hs = io.sockets.sockets.get(room.hostSocketId);
    if (hs) hs.emit('state:public', publicState);
  }

  // Send public state + per-player private state to each connected phone
  for (const [playerId, socketId] of room.playerSockets.entries()) {
    const ps = io.sockets.sockets.get(socketId);
    if (ps) {
      ps.emit('state:public', publicState);
      ps.emit('state:player', room.game.getPrivateStateForPlayer(playerId));
    }
  }

  scheduleBotStep(roomCode);
}

function getListeningPort() {
  const address = server.address();
  if (address && typeof address === 'object' && address.port) return address.port;
  return PORT;
}

function emitGameOver(socket, game) {
  if (game.phase !== PHASES.GAME_OVER || !game.solution) return;
  socket.emit('game:over', {
    winnerId: game.winnerId,
    solution: { ...game.solution },
  });
}

async function buildJoinInfo(roomCode) {
  const ip = getLocalIPv4();
  const joinUrl = `http://${ip}:${getListeningPort()}/play?room=${roomCode}`;
  const qrDataUrl = await QRCode.toDataURL(joinUrl, {
    width: 240,
    margin: 1,
    color: { dark: '#1a1625', light: '#f8fafc' },
  });
  return { joinUrl, qrDataUrl };
}

io.on('connection', (socket) => {
  // Track which room/role this socket holds
  let joinedRoomCode = null;
  let role = null; // 'host' | 'player'
  let playerId = null;

  function sendError(code, message) {
    socket.emit('error', { code, message });
  }

  function detachCurrentSession() {
    if (!joinedRoomCode) {
      role = null;
      playerId = null;
      return null;
    }
    const oldCode = joinedRoomCode;
    const oldRole = role;
    const oldPlayerId = playerId;
    const oldRoom = rooms.get(oldCode);
    if (oldRoom) {
      if (oldRole === 'host' && oldRoom.hostSocketId === socket.id) {
        oldRoom.hostSocketId = null;
      } else if (
        oldRole === 'player' &&
        oldPlayerId &&
        oldRoom.playerSockets.get(oldPlayerId) === socket.id
      ) {
        oldRoom.playerSockets.delete(oldPlayerId);
        oldRoom.game.setPlayerConnected(oldPlayerId, false);
      }
    }
    socket.leave(oldCode);
    joinedRoomCode = null;
    role = null;
    playerId = null;
    return oldRoom ? oldCode : null;
  }

  function requirePlayerRoom() {
    if (role !== 'player' || !joinedRoomCode || !playerId) {
      sendError('UNAUTHORIZED', 'Not joined as a player.');
      return null;
    }
    const room = rooms.get(joinedRoomCode);
    if (!room) {
      sendError('ROOM_NOT_FOUND', 'Room no longer exists.');
      return null;
    }
    if (room.playerSockets.get(playerId) !== socket.id) {
      sendError('SESSION_REPLACED', 'This player session was resumed elsewhere.');
      return null;
    }
    return room;
  }

  function requireHostRoom() {
    if (role !== 'host' || !joinedRoomCode) {
      sendError('UNAUTHORIZED', 'Only the host can do that.');
      return null;
    }
    const room = rooms.get(joinedRoomCode);
    if (!room) {
      sendError('ROOM_NOT_FOUND', 'Room not found.');
      return null;
    }
    if (room.hostSocketId !== socket.id) {
      sendError('SESSION_REPLACED', 'This host session was resumed elsewhere.');
      return null;
    }
    return room;
  }

  // --- Host Events ---

  socket.on('host:create_room', async (cb) => {
    const previousCode = detachCurrentSession();
    const code = generateRoomCode(rooms);
    const hostToken = crypto.randomUUID();
    const game = new CluedoGame(code);
    const room = {
      game,
      hostToken,
      hostSocketId: socket.id,
      playerSockets: new Map(),
      bots: new Map(),
      botTimer: null,
    };
    rooms.set(code, room);
    joinedRoomCode = code;
    role = 'host';
    socket.join(code);

    const joinInfo = await buildJoinInfo(code);
    const response = { roomCode: code, hostToken, ...joinInfo };
    if (typeof cb === 'function') cb(response);
    socket.emit('host:room_created', response);
    broadcastState(code);
    if (previousCode && previousCode !== code) broadcastState(previousCode);
  });

  socket.on('host:resume', async ({ roomCode, hostToken } = {}, cb) => {
    const code = String(roomCode || '').toUpperCase().trim();
    const room = rooms.get(code);
    if (!room || room.hostToken !== hostToken) {
      sendError('INVALID_HOST_SESSION', 'Could not resume host session.');
      if (typeof cb === 'function') cb({ ok: false });
      return;
    }

    const previousCode =
      joinedRoomCode && !(role === 'host' && joinedRoomCode === code)
        ? detachCurrentSession()
        : null;

    joinedRoomCode = code;
    role = 'host';
    playerId = null;
    const previousHostSocketId = room.hostSocketId;
    room.hostSocketId = socket.id;
    socket.join(code);
    if (previousHostSocketId && previousHostSocketId !== socket.id) {
      const previous = io.sockets.sockets.get(previousHostSocketId);
      if (previous) previous.disconnect(true);
    }

    const joinInfo = await buildJoinInfo(code);
    if (typeof cb === 'function') cb({ ok: true, roomCode: code, hostToken, ...joinInfo });
    socket.emit('host:room_created', { roomCode: code, hostToken, ...joinInfo });
    broadcastState(code);
    emitGameOver(socket, room.game);
    if (previousCode && previousCode !== code) broadcastState(previousCode);
  });

  socket.on('host:add_bot', () => {
    const room = requireHostRoom();
    if (!room) return;
    const res = room.game.addBot();
    if (res.error) return sendError(res.error.code, res.error.message);
    broadcastState(joinedRoomCode);
  });

  socket.on('host:remove_bot', ({ playerId: botId } = {}) => {
    const room = requireHostRoom();
    if (!room) return;
    const res = room.game.removeBot(botId);
    if (res.error) return sendError(res.error.code, res.error.message);
    room.bots.delete(botId);
    broadcastState(joinedRoomCode);
  });

  socket.on('host:set_speed', ({ speed } = {}) => {
    const room = requireHostRoom();
    if (!room) return;
    const res = room.game.setSpeed(speed);
    if (res.error) return sendError(res.error.code, res.error.message);
    // broadcastState also reschedules any pending bot timer using the new speed.
    broadcastState(joinedRoomCode);
  });

  socket.on('game:start', () => {
    const room = requireHostRoom();
    if (!room) return;
    const res = room.game.startGame();
    if (res.error) return sendError(res.error.code, res.error.message);
    // Initialize non-cheating AI brains for all bots with only their own hand
    clearBotTimer(room);
    room.bots.clear();
    for (const p of room.game.players.values()) {
      if (p.isBot) {
        const brain = new BotBrain(p.id);
        brain.seedHand(p.hand);
        room.bots.set(p.id, brain);
      }
    }
    broadcastState(joinedRoomCode);
  });

  socket.on('game:reset', () => {
    const room = requireHostRoom();
    if (!room) return;
    clearBotTimer(room);
    room.bots.clear();
    room.game.resetToLobby();
    broadcastState(joinedRoomCode);
  });

  // --- Player Events ---

  socket.on('room:info', ({ roomCode } = {}, cb) => {
    const code = String(roomCode || '').toUpperCase().trim();
    const room = rooms.get(code);
    if (!room) {
      if (typeof cb === 'function') cb({ ok: false, error: 'Room not found.' });
      return;
    }
    const takenSuspects = [...room.game.players.values()].map((p) => p.suspectId);
    if (typeof cb === 'function') {
      cb({
        ok: true,
        roomCode: code,
        takenSuspects,
        playerCount: room.game.players.size,
        phase: room.game.phase,
        canJoin: room.game.phase === PHASES.LOBBY && room.game.players.size < 6,
      });
    }
  });

  socket.on('player:join', ({ roomCode, name, suspectId, sessionToken } = {}, cb) => {
    const code = String(roomCode || '').toUpperCase().trim();
    const room = rooms.get(code);
    if (!room) {
      sendError('ROOM_NOT_FOUND', `Room "${code}" not found.`);
      if (typeof cb === 'function') cb({ ok: false, error: 'Room not found.' });
      return;
    }

    const res = room.game.addOrReconnectPlayer({ name, suspectId, sessionToken });
    if (res.error) {
      sendError(res.error.code, res.error.message);
      if (typeof cb === 'function') cb({ ok: false, error: res.error.message });
      return;
    }

    const { player, reconnected } = res;
    const previousCode =
      joinedRoomCode &&
      !(role === 'player' && joinedRoomCode === code && playerId === player.id)
        ? detachCurrentSession()
        : null;

    joinedRoomCode = code;
    role = 'player';
    playerId = player.id;
    const previousSocketId = room.playerSockets.get(player.id);
    room.playerSockets.set(player.id, socket.id);
    room.game.setPlayerConnected(player.id, true);
    socket.join(code);
    if (previousSocketId && previousSocketId !== socket.id) {
      const previous = io.sockets.sockets.get(previousSocketId);
      if (previous) previous.disconnect(true);
    }

    const payload = {
      ok: true,
      reconnected,
      roomCode: code,
      playerId: player.id,
      sessionToken: player.sessionToken,
      suspectId: player.suspectId,
      name: player.name,
    };
    if (typeof cb === 'function') cb(payload);
    socket.emit('player:joined', payload);
    broadcastState(code);

    // If reconnecting while a disprove prompt, reveal, elimination or game over is pending,
    // send the explicit private event as well as the full state snapshot above.
    const priv = room.game.getPrivateStateForPlayer(player.id);
    if (priv.pendingDisprove) {
      socket.emit('disprove:request', priv.pendingDisprove);
    }
    if (priv.pendingReveal) {
      socket.emit('disprove:revealed', priv.pendingReveal);
    }
    if (room.game.phase === PHASES.GAME_OVER) {
      emitGameOver(socket, room.game);
    }
    if (player.eliminated && room.game.solution) {
      socket.emit('accusation:result', { correct: false, solution: { ...room.game.solution } });
    }
    if (previousCode && previousCode !== code) broadcastState(previousCode);
  });

  socket.on('turn:roll', () => {
    const room = requirePlayerRoom();
    if (!room) return;
    const res = room.game.rollDice(playerId);
    if (res.error) return sendError(res.error.code, res.error.message);
    broadcastState(joinedRoomCode);
  });

  socket.on('turn:move', ({ destinationId } = {}) => {
    const room = requirePlayerRoom();
    if (!room) return;
    const res = room.game.move(playerId, destinationId);
    if (res.error) return sendError(res.error.code, res.error.message);
    broadcastState(joinedRoomCode);
  });

  socket.on('turn:use_passage', () => {
    const room = requirePlayerRoom();
    if (!room) return;
    const res = room.game.useSecretPassage(playerId);
    if (res.error) return sendError(res.error.code, res.error.message);
    broadcastState(joinedRoomCode);
  });

  socket.on('turn:stay', () => {
    const room = requirePlayerRoom();
    if (!room) return;
    const res = room.game.stayAndSuggest(playerId);
    if (res.error) return sendError(res.error.code, res.error.message);
    broadcastState(joinedRoomCode);
  });

  socket.on('turn:suggest', ({ suspectId, weaponId } = {}) => {
    const room = requirePlayerRoom();
    if (!room) return;
    const res = room.game.makeSuggestion(playerId, { suspectId, weaponId });
    if (res.error) return sendError(res.error.code, res.error.message);

    // Public announcement of the suggestion
    io.to(joinedRoomCode).emit('suggestion:made', {
      suggesterId: playerId,
      suspectId: res.suggestion.suspectId,
      weaponId: res.suggestion.weaponId,
      roomId: res.suggestion.roomId,
    });

    if (res.disproverId) {
      // Strictly send matching cards ONLY to disprover socket
      const dispSocketId = room.playerSockets.get(res.disproverId);
      const dispSocket = dispSocketId ? io.sockets.sockets.get(dispSocketId) : null;
      if (dispSocket) {
        dispSocket.emit('disprove:request', {
          suggesterId: playerId,
          suggestion: res.suggestion,
          matchingCards: res.matchingCardIds.map((cid) => CARDS_BY_ID[cid]),
        });
      }
      io.to(joinedRoomCode).emit('disprove:public', {
        suggesterId: playerId,
        passedIds: res.passedIds,
        waitingOnId: res.disproverId,
        shownBy: null,
        nobodyCouldDisprove: false,
      });
    } else {
      io.to(joinedRoomCode).emit('disprove:public', {
        suggesterId: playerId,
        passedIds: res.passedIds,
        waitingOnId: null,
        shownBy: null,
        nobodyCouldDisprove: true,
      });
    }

    broadcastState(joinedRoomCode);
  });

  socket.on('disprove:choose', ({ cardId } = {}) => {
    const room = requirePlayerRoom();
    if (!room) return;
    const res = room.game.chooseDisproveCard(playerId, cardId);
    if (res.error) return sendError(res.error.code, res.error.message);

    // Send revealed card ONLY to suggester (human socket OR bot brain)
    const sugBrain = room.bots.get(res.suggesterId);
    if (sugBrain) {
      sugBrain.recordRevealedCard(res.cardId);
      room.game.acknowledgeReveal(res.suggesterId);
    } else {
      const sugSocketId = room.playerSockets.get(res.suggesterId);
      const sugSocket = sugSocketId ? io.sockets.sockets.get(sugSocketId) : null;
      if (sugSocket) {
        sugSocket.emit('disprove:revealed', {
          disproverId: res.disproverId,
          card: CARDS_BY_ID[res.cardId],
        });
      }
    }

    // Tell everyone else only WHO showed a card (never which card)
    io.to(joinedRoomCode).emit('disprove:public', {
      suggesterId: res.suggesterId,
      passedIds: res.passedIds,
      waitingOnId: null,
      shownBy: res.disproverId,
      nobodyCouldDisprove: false,
    });

    broadcastState(joinedRoomCode);
  });

  socket.on('disprove:ack', () => {
    const room = requirePlayerRoom();
    if (!room) return;
    room.game.acknowledgeReveal(playerId);
    broadcastState(joinedRoomCode);
  });

  socket.on('turn:accuse', ({ suspectId, weaponId, roomId } = {}) => {
    const room = requirePlayerRoom();
    if (!room) return;
    const res = room.game.makeAccusation(playerId, { suspectId, weaponId, roomId });
    if (res.error) return sendError(res.error.code, res.error.message);

    if (res.correct) {
      io.to(joinedRoomCode).emit('game:over', {
        winnerId: res.winnerId,
        solution: res.solution,
      });
    } else {
      // Wrong accuser privately sees the 3 envelope cards
      socket.emit('accusation:result', {
        correct: false,
        solution: res.solution,
      });
      if (res.gameOver) {
        io.to(joinedRoomCode).emit('game:over', {
          winnerId: null,
          solution: res.solution,
        });
      }
    }

    broadcastState(joinedRoomCode);
  });

  socket.on('turn:end', () => {
    const room = requirePlayerRoom();
    if (!room) return;
    const res = room.game.endTurn(playerId);
    if (res.error) return sendError(res.error.code, res.error.message);
    broadcastState(joinedRoomCode);
  });

  socket.on('disconnect', () => {
    if (!joinedRoomCode) return;
    const room = rooms.get(joinedRoomCode);
    if (!room) return;
    if (role === 'host' && room.hostSocketId === socket.id) {
      room.hostSocketId = null;
    } else if (role === 'player' && playerId && room.playerSockets.get(playerId) === socket.id) {
      room.playerSockets.delete(playerId);
      room.game.setPlayerConnected(playerId, false);
      broadcastState(joinedRoomCode);
    }
  });
});

if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => {
    const ip = getLocalIPv4();
    console.log('');
    console.log('  🔍 Cluedo Local Server Running!');
    console.log(`  Host screen (PC/TV):  http://localhost:${PORT}/host`);
    console.log(`  Phone join URL:       http://${ip}:${PORT}/play`);
    console.log('');
  });
}

module.exports = { app, server, io, rooms, getBotDelayMs, HOP_BASE_MS, ACCUSATION_HOLD_BASE_MS, BOT_BASE_DELAYS };
