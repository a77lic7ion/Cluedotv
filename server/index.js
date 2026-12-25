'use strict';

const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const { CluedoGame } = require('./game');
const { CARDS_BY_ID, SUSPECTS_BY_ID } = require('./constants');

const PORT = Number(process.env.PORT) || 3000;

function getLocalIPv4() {
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const iface of ifaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return 'localhost';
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
app.get('/', (_req, res) => res.redirect('/host'));
app.get('/host', (_req, res) => res.sendFile(path.join(publicDir, 'host', 'index.html')));
app.get('/play', (_req, res) => res.sendFile(path.join(publicDir, 'play', 'index.html')));
app.use('/shared', express.static(path.join(publicDir, 'shared')));
app.use('/host', express.static(path.join(publicDir, 'host')));
app.use('/play', express.static(path.join(publicDir, 'play')));

// In-memory rooms: roomCode -> { game, hostToken, hostSocketId, playerSockets: Map<playerId, socketId> }
const rooms = new Map();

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
}

async function buildJoinInfo(roomCode) {
  const ip = getLocalIPv4();
  const joinUrl = `http://${ip}:${PORT}/play?room=${roomCode}`;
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
    return room;
  }

  // --- Host Events ---

  socket.on('host:create_room', async (cb) => {
    const code = generateRoomCode(rooms);
    const hostToken = crypto.randomUUID();
    const game = new CluedoGame(code);
    const room = {
      game,
      hostToken,
      hostSocketId: socket.id,
      playerSockets: new Map(),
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
  });

  socket.on('host:resume', async ({ roomCode, hostToken } = {}, cb) => {
    const code = String(roomCode || '').toUpperCase().trim();
    const room = rooms.get(code);
    if (!room || room.hostToken !== hostToken) {
      sendError('INVALID_HOST_SESSION', 'Could not resume host session.');
      if (typeof cb === 'function') cb({ ok: false });
      return;
    }
    room.hostSocketId = socket.id;
    joinedRoomCode = code;
    role = 'host';
    socket.join(code);

    const joinInfo = await buildJoinInfo(code);
    if (typeof cb === 'function') cb({ ok: true, roomCode: code, ...joinInfo });
    socket.emit('host:room_created', { roomCode: code, hostToken, ...joinInfo });
    broadcastState(code);
  });

  socket.on('game:start', () => {
    if (role !== 'host' || !joinedRoomCode) return sendError('UNAUTHORIZED', 'Only the host can start.');
    const room = rooms.get(joinedRoomCode);
    if (!room) return sendError('ROOM_NOT_FOUND', 'Room not found.');
    const res = room.game.startGame();
    if (res.error) return sendError(res.error.code, res.error.message);
    broadcastState(joinedRoomCode);
  });

  socket.on('game:reset', () => {
    if (role !== 'host' || !joinedRoomCode) return sendError('UNAUTHORIZED', 'Only the host can reset.');
    const room = rooms.get(joinedRoomCode);
    if (!room) return sendError('ROOM_NOT_FOUND', 'Room not found.');
    room.game.resetToLobby();
    broadcastState(joinedRoomCode);
  });

  // --- Player Events ---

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
    joinedRoomCode = code;
    role = 'player';
    playerId = player.id;
    room.playerSockets.set(player.id, socket.id);
    socket.join(code);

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

    // If reconnecting while a disprove prompt or reveal is pending, also send explicit event
    const priv = room.game.getPrivateStateForPlayer(player.id);
    if (priv.pendingDisprove) {
      socket.emit('disprove:request', priv.pendingDisprove);
    }
    if (priv.pendingReveal) {
      socket.emit('disprove:revealed', priv.pendingReveal);
    }
    if (priv.eliminationResult) {
      socket.emit('accusation:result', { correct: false, solution: priv.eliminationResult.solution });
    }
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

    // Send revealed card ONLY to suggester
    const sugSocketId = room.playerSockets.get(res.suggesterId);
    const sugSocket = sugSocketId ? io.sockets.sockets.get(sugSocketId) : null;
    if (sugSocket) {
      sugSocket.emit('disprove:revealed', {
        disproverId: res.disproverId,
        card: CARDS_BY_ID[res.cardId],
      });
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

module.exports = { app, server, io, rooms };
