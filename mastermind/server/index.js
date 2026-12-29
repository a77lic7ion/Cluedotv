'use strict';

const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const { MastermindGame, deriveMatchWinner } = require('./game');
const { BotBrain } = require('./bot');
const {
  PHASES,
  ROOM_CODE_ALPHABET,
  BOT_STEP_BASE_MS,
  ROUND_PAUSE_BASE_MS,
} = require('./constants');

const PORT = Number(process.env.PORT) || 8797;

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
  let code = '';
  do {
    code = '';
    for (let i = 0; i < 4; i++) {
      code += ROOM_CODE_ALPHABET[Math.floor(Math.random() * ROOM_CODE_ALPHABET.length)];
    }
  } while (existing.has(code));
  return code;
}

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: false } });

const publicDir = path.join(__dirname, '..', 'public');
app.get('/', (_req, res) => res.sendFile(path.join(publicDir, 'host', 'index.html')));
app.get('/host', (_req, res) => res.sendFile(path.join(publicDir, 'host', 'index.html')));
app.get('/play', (_req, res) => res.sendFile(path.join(publicDir, 'play', 'index.html')));
app.use('/shared', express.static(path.join(publicDir, 'shared')));
app.use('/host', express.static(path.join(publicDir, 'host')));
app.use('/play', express.static(path.join(publicDir, 'play')));

// In-memory rooms: roomCode -> { game, hostToken, hostSocketId, playerSockets, bots, botTimer, roundTimer }
const rooms = new Map();

function clearTimers(room) {
  if (!room) return;
  if (room.botTimer) clearTimeout(room.botTimer);
  if (room.roundTimer) clearTimeout(room.roundTimer);
  room.botTimer = null;
  room.roundTimer = null;
}

function getListeningPort() {
  const address = server.address();
  if (address && typeof address === 'object' && address.port) return address.port;
  return PORT;
}

async function buildJoinInfo(roomCode) {
  const ip = getLocalIPv4();
  const joinUrl = `http://${ip}:${getListeningPort()}/play?room=${roomCode}`;
  const qrDataUrl = await QRCode.toDataURL(joinUrl, {
    width: 240,
    margin: 1,
    color: { dark: '#121018', light: '#f8fafc' },
  });
  return { joinUrl, qrDataUrl };
}

function emitRoundOver(roomCode, roundOver) {
  if (roundOver) io.to(roomCode).emit('round:over', roundOver);
}

function emitMatchOver(roomCode) {
  const room = rooms.get(roomCode);
  if (!room || room.game.phase !== PHASES.MATCH_OVER) return;
  const m = room.game.match;
  io.to(roomCode).emit('match:over', {
    winnerSeat: deriveMatchWinner(m.scores),
    scores: { ...m.scores },
    history: m.history.map((h) => ({ ...h })),
  });
}

function emitPendingReveals(socket, room) {
  if (!socket || !room) return;
  if (room.game.phase === PHASES.ROUND_OVER && room.game.lastRound) {
    socket.emit('round:over', { ...room.game.lastRound });
  } else if (room.game.phase === PHASES.MATCH_OVER) {
    const m = room.game.match;
    socket.emit('match:over', {
      winnerSeat: deriveMatchWinner(m.scores),
      scores: { ...m.scores },
      history: m.history.map((h) => ({ ...h })),
    });
  }
}

function scheduleBotStep(roomCode) {
  const room = rooms.get(roomCode);
  if (!room) return;
  if (room.botTimer) {
    clearTimeout(room.botTimer);
    room.botTimer = null;
  }
  const g = room.game;
  if (g.phase !== PHASES.CODE_SETTING && g.phase !== PHASES.GUESSING) return;

  const activeSeat = g.phase === PHASES.CODE_SETTING ? g.game?.codemakerSeat : g.game?.breakerSeat;
  const activePlayer = activeSeat ? g.getPlayerInSeat(activeSeat) : null;
  if (!activePlayer || !activePlayer.isBot || !room.bots.has(activePlayer.id)) return;

  const botId = activePlayer.id;
  const delay = Math.round(BOT_STEP_BASE_MS / (g.settings.speed || 1));
  const timer = setTimeout(() => {
    // Guard by room identity and timer identity so an old timer cannot double-fire.
    if (rooms.get(roomCode) !== room || room.botTimer !== timer) return;
    room.botTimer = null;
    const brain = room.bots.get(botId);
    if (!brain) return;
    const action = brain.decide(g.getPublicState()); // Public state only; never sees the secret.
    if (!action) return;

    const res = action.type === 'code:set'
      ? g.setCode(botId, action.pegs)
      : action.type === 'guess:submit'
        ? g.submitGuess(botId, action.pegs)
        : null;
    if (!res || res.error) {
      console.warn(`[bot] ${botId} action rejected:`, res?.error?.code || 'UNKNOWN');
      return;
    }
    broadcastState(roomCode);
    if (res.roundOver) emitRoundOver(roomCode, res.roundOver);
  }, delay);
  room.botTimer = timer;
}

function scheduleRoundPause(roomCode) {
  const room = rooms.get(roomCode);
  if (!room) return;
  if (room.roundTimer) {
    clearTimeout(room.roundTimer);
    room.roundTimer = null;
  }
  if (room.game.phase !== PHASES.ROUND_OVER) return;

  const delay = Math.round(ROUND_PAUSE_BASE_MS / (room.game.settings.speed || 1));
  const timer = setTimeout(() => {
    if (rooms.get(roomCode) !== room || room.roundTimer !== timer) return;
    room.roundTimer = null;
    if (room.game.phase !== PHASES.ROUND_OVER) return;
    const res = room.game.advanceRound();
    if (res.error) return;
    broadcastState(roomCode);
    if (res.matchOver) emitMatchOver(roomCode);
  }, delay);
  room.roundTimer = timer;
}

function broadcastState(roomCode) {
  const room = rooms.get(roomCode);
  if (!room) return;

  const publicState = room.game.getPublicState();
  if (room.hostSocketId) {
    const hs = io.sockets.sockets.get(room.hostSocketId);
    if (hs) hs.emit('state:public', publicState);
  }
  for (const [playerId, socketId] of room.playerSockets.entries()) {
    const ps = io.sockets.sockets.get(socketId);
    if (ps) {
      ps.emit('state:public', publicState);
      ps.emit('state:player', room.game.getPrivateStateForPlayer(playerId));
    }
  }
  scheduleBotStep(roomCode);
  scheduleRoundPause(roomCode);
}

io.on('connection', (socket) => {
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
      } else if (oldRole === 'player' && oldPlayerId && oldRoom.playerSockets.get(oldPlayerId) === socket.id) {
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

  function requireHostRoom() {
    if (role !== 'host' || !joinedRoomCode) {
      sendError('UNAUTHORIZED', 'Only the host can do that.');
      return null;
    }
    const room = rooms.get(joinedRoomCode);
    if (!room) {
      sendError('ROOM_NOT_FOUND', 'Room no longer exists.');
      return null;
    }
    if (room.hostSocketId !== socket.id) {
      sendError('SESSION_REPLACED', 'This host session was resumed elsewhere.');
      return null;
    }
    return room;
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
      sendError('SESSION_REPLACED', 'This session was resumed elsewhere.');
      return null;
    }
    return room;
  }

  // --- Host events ---

  socket.on('host:create_room', async (cb) => {
    if (typeof cb !== 'function') cb = null;
    const previousCode = detachCurrentSession();
    const code = generateRoomCode(rooms);
    const hostToken = crypto.randomUUID();
    const game = new MastermindGame(code);
    const room = {
      game,
      hostToken,
      hostSocketId: socket.id,
      playerSockets: new Map(),
      bots: new Map(),
      botTimer: null,
      roundTimer: null,
    };
    rooms.set(code, room);
    joinedRoomCode = code;
    role = 'host';
    socket.join(code);

    const joinInfo = await buildJoinInfo(code);
    const response = { roomCode: code, hostToken, ...joinInfo };
    if (cb) cb(response);
    socket.emit('host:room_created', response);
    broadcastState(code);
    if (previousCode && previousCode !== code) broadcastState(previousCode);
  });

  socket.on('host:resume', async (arg, cb) => {
    if (typeof arg === 'function') { cb = arg; arg = {}; }
    if (typeof cb !== 'function') cb = null;
    const data = arg && typeof arg === 'object' ? arg : {};
    const code = typeof data.roomCode === 'string' ? data.roomCode.toUpperCase().trim() : '';
    const hostToken = data.hostToken;
    const room = rooms.get(code);
    if (!room || typeof hostToken !== 'string' || room.hostToken !== hostToken) {
      sendError('INVALID_HOST_SESSION', 'Could not resume host session.');
      if (cb) cb({ ok: false });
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
    const response = { ok: true, roomCode: code, hostToken, ...joinInfo };
    if (cb) cb(response);
    socket.emit('host:room_created', response);
    broadcastState(code);
    emitPendingReveals(socket, room);
    if (previousCode && previousCode !== code) broadcastState(previousCode);
  });

  socket.on('host:add_bot', () => {
    const room = requireHostRoom();
    if (!room) return;
    const res = room.game.addBot();
    if (res.error) return sendError(res.error.code, res.error.message);
    broadcastState(joinedRoomCode);
  });

  socket.on('host:remove_bot', (arg) => {
    const room = requireHostRoom();
    if (!room) return;
    const botId = typeof arg === 'string' ? arg : (arg && typeof arg === 'object' ? arg.playerId : null);
    if (typeof botId !== 'string') {
      return sendError('INVALID_PLAYER_ID', 'A bot playerId is required.');
    }
    const res = room.game.removeBot(botId);
    if (res.error) return sendError(res.error.code, res.error.message);
    room.bots.delete(botId);
    broadcastState(joinedRoomCode);
  });

  socket.on('host:set_settings', (settings) => {
    const room = requireHostRoom();
    if (!room) return;
    const res = room.game.setSettings(settings);
    if (res.error) return sendError(res.error.code, res.error.message);
    broadcastState(joinedRoomCode);
  });

  socket.on('host:set_speed', (arg) => {
    const room = requireHostRoom();
    if (!room) return;
    const speed = arg && typeof arg === 'object' ? arg.speed : arg;
    const res = room.game.setSpeed(speed);
    if (res.error) return sendError(res.error.code, res.error.message);
    // broadcastState reschedules any pending bot/round timers using the new speed.
    broadcastState(joinedRoomCode);
  });

  socket.on('game:start', () => {
    const room = requireHostRoom();
    if (!room) return;
    const res = room.game.startGame();
    if (res.error) return sendError(res.error.code, res.error.message);
    clearTimers(room);
    room.bots.clear();
    for (const p of room.game.players.values()) {
      if (p.isBot) room.bots.set(p.id, new BotBrain(p.id));
    }
    broadcastState(joinedRoomCode);
  });

  socket.on('game:reset', () => {
    const room = requireHostRoom();
    if (!room) return;
    clearTimers(room);
    room.bots.clear();
    room.game.resetToLobby();
    broadcastState(joinedRoomCode);
  });

  // --- Phone events ---

  socket.on('room:info', (arg, cb) => {
    if (typeof arg === 'function') { cb = arg; arg = {}; }
    if (typeof cb !== 'function') cb = null;
    const data = arg && typeof arg === 'object' ? arg : {};
    const code = typeof data.roomCode === 'string' ? data.roomCode.toUpperCase().trim() : '';
    const room = rooms.get(code);
    if (!room) {
      if (cb) cb({ ok: false, error: 'Room not found.' });
      return;
    }
    const g = room.game;
    if (cb) cb({
      ok: true,
      roomCode: code,
      phase: g.phase,
      playerCount: g.players.size,
      spectatorCount: g.spectators.size,
      seatsFilled: g.players.size,
      canJoin: true, // Spectators may always join an existing room.
      canTakeSeat: g.phase === PHASES.LOBBY && g.players.size < 2,
    });
  });

  socket.on('player:join', (arg, cb) => {
    if (typeof arg === 'function') { cb = arg; arg = {}; }
    if (typeof cb !== 'function') cb = null;
    const data = arg && typeof arg === 'object' ? arg : {};
    const code = typeof data.roomCode === 'string' ? data.roomCode.toUpperCase().trim() : '';
    const room = rooms.get(code);
    if (!room) {
      sendError('ROOM_NOT_FOUND', `Room "${code}" not found.`);
      if (cb) cb({ ok: false, error: 'Room not found.' });
      return;
    }
    if (data.sessionToken !== undefined && typeof data.sessionToken !== 'string') {
      sendError('INVALID_TOKEN', 'Invalid session token.');
      if (cb) cb({ ok: false, error: 'Invalid session token.' });
      return;
    }

    const res = room.game.addOrReconnectPlayer({ name: data.name, sessionToken: data.sessionToken });
    if (res.error) {
      sendError(res.error.code, res.error.message);
      if (cb) cb({ ok: false, error: res.error.message });
      return;
    }

    const { player, reconnected, kind } = res;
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
      name: player.name,
      kind,
      seat: kind === 'player' ? player.seat : null,
      role: kind === 'player' ? room.game.getRoleForPlayer(player.id) : 'spectator',
    };
    if (cb) cb(payload);
    socket.emit('player:joined', payload);
    broadcastState(code);
    emitPendingReveals(socket, room);
    if (previousCode && previousCode !== code) broadcastState(previousCode);
  });

  socket.on('code:set', (pegs) => {
    const room = requirePlayerRoom();
    if (!room) return;
    const res = room.game.setCode(playerId, pegs);
    if (res.error) return sendError(res.error.code, res.error.message);
    broadcastState(joinedRoomCode);
  });

  socket.on('guess:submit', (pegs) => {
    const room = requirePlayerRoom();
    if (!room) return;
    const res = room.game.submitGuess(playerId, pegs);
    if (res.error) return sendError(res.error.code, res.error.message);
    broadcastState(joinedRoomCode);
    if (res.roundOver) emitRoundOver(joinedRoomCode, res.roundOver);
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
    console.log('  🎯 Mastermind TV Server Running!');
    console.log(`  Host screen (PC/TV):  http://localhost:${PORT}/host`);
    console.log(`  Phone join URL:       http://${ip}:${PORT}/play`);
    console.log('');
  });
}

module.exports = { app, server, io, rooms, getLocalIPv4, generateRoomCode };
