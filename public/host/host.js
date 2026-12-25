const CELL = 30;
const SVG_NS = 'http://www.w3.org/2000/svg';

const ROOM_COLORS = {
  K: { fill: '#3d2d22', label: 'KITCHEN' },
  B: { fill: '#2c334a', label: 'BALLROOM' },
  C: { fill: '#233b30', label: 'CONSERVATORY' },
  D: { fill: '#3e2932', label: 'DINING ROOM' },
  I: { fill: '#213a3c', label: 'BILLIARD ROOM' },
  R: { fill: '#392842', label: 'LIBRARY' },
  L: { fill: '#432726', label: 'LOUNGE' },
  H: { fill: '#3c3424', label: 'HALL' },
  S: { fill: '#2a303f', label: 'STUDY' },
};

const PHASE_LABELS = {
  LOBBY: 'LOBBY',
  AWAIT_ACTION: 'CHOOSE ACTION',
  MOVING: 'MOVING',
  MAY_SUGGEST: 'SUGGEST OR END',
  DISPROVING: 'WAITING TO DISPROVE',
  POST_SUGGEST: 'ACCUSE OR END',
  GAME_OVER: 'GAME OVER',
};

const socket = io();
let currentState = null;
let lastPhase = null;
let soundEnabled = true;
let audioCtx = null;

// Elements
const lobbyView = document.getElementById('lobby-view');
const gameView = document.getElementById('game-view');
const gameoverOverlay = document.getElementById('gameover-overlay');
const qrImg = document.getElementById('qr-img');
const roomCodeEl = document.getElementById('room-code');
const sidebarRoomCodeEl = document.getElementById('sidebar-room-code');
const joinUrlEl = document.getElementById('join-url');
const playerCountEl = document.getElementById('player-count');
const rosterListEl = document.getElementById('roster-list');
const startBtn = document.getElementById('start-btn');
const addBotBtn = document.getElementById('add-bot-btn');
const playAgainBtn = document.getElementById('play-again-btn');
const boardSvg = document.getElementById('board-svg');
const phasePill = document.getElementById('phase-pill');
const activeDot = document.getElementById('active-dot');
const activePlayerName = document.getElementById('active-player-name');
const activeSuspectName = document.getElementById('active-suspect-name');
const die1El = document.getElementById('die-1');
const die2El = document.getElementById('die-2');
const diceTotalEl = document.getElementById('dice-total');
const actionBanner = document.getElementById('action-banner');
const turnOrderList = document.getElementById('turn-order-list');
const soundToggleLobby = document.getElementById('sound-toggle-lobby');
const soundToggleGame = document.getElementById('sound-toggle-game');

function playTone(freq, duration = 0.12, type = 'sine') {
  if (!soundEnabled) return;
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.08, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + duration);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + duration);
  } catch {
    // Ignore autoplay restrictions
  }
}

function toggleSound() {
  soundEnabled = !soundEnabled;
  soundToggleLobby.textContent = soundEnabled ? '🔊 Sound: ON' : '🔇 Sound: OFF';
  soundToggleGame.textContent = soundEnabled ? '🔊' : '🔇';
}
soundToggleLobby.addEventListener('click', toggleSound);
soundToggleGame.addEventListener('click', toggleSound);

addBotBtn.addEventListener('click', () => {
  playTone(480, 0.08);
  socket.emit('host:add_bot');
});

startBtn.addEventListener('click', () => {
  playTone(523, 0.15);
  socket.emit('game:start');
});

playAgainBtn.addEventListener('click', () => {
  socket.emit('game:reset');
});

// Resume or create host room
const savedRoom = localStorage.getItem('cluedo_host_room');
const savedToken = localStorage.getItem('cluedo_host_token');

function createRoom() {
  socket.emit('host:create_room', (res) => {
    if (res && res.roomCode) {
      localStorage.setItem('cluedo_host_room', res.roomCode);
      localStorage.setItem('cluedo_host_token', res.hostToken);
      applyJoinInfo(res);
    }
  });
}

function applyJoinInfo({ roomCode, joinUrl, qrDataUrl }) {
  roomCodeEl.textContent = roomCode;
  sidebarRoomCodeEl.textContent = roomCode;
  joinUrlEl.textContent = joinUrl;
  qrImg.src = qrDataUrl;
}

if (savedRoom && savedToken) {
  socket.emit('host:resume', { roomCode: savedRoom, hostToken: savedToken }, (res) => {
    if (res && res.ok) {
      applyJoinInfo(res);
    } else {
      createRoom();
    }
  });
} else {
  createRoom();
}

socket.on('host:room_created', applyJoinInfo);

socket.on('state:public', (state) => {
  if (lastPhase && lastPhase !== state.phase) {
    if (state.phase === 'MOVING') playTone(440, 0.1, 'triangle');
    if (state.phase === 'DISPROVING') playTone(350, 0.18, 'sine');
    if (state.phase === 'GAME_OVER') {
      playTone(523, 0.15);
      setTimeout(() => playTone(659, 0.15), 140);
      setTimeout(() => playTone(784, 0.3), 280);
    }
  }
  lastPhase = state.phase;
  currentState = state;
  render();
});

socket.on('error', (err) => {
  console.warn('Server error:', err);
});

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function render() {
  if (!currentState) return;
  const s = currentState;

  if (s.phase === 'LOBBY') {
    lobbyView.classList.remove('hidden');
    gameView.classList.add('hidden');
    gameoverOverlay.classList.add('hidden');
    renderLobby(s);
    return;
  }

  lobbyView.classList.add('hidden');
  gameView.classList.remove('hidden');
  renderSidebar(s);
  renderBoard(s);

  if (s.phase === 'GAME_OVER') {
    renderGameOver(s);
    gameoverOverlay.classList.remove('hidden');
  } else {
    gameoverOverlay.classList.add('hidden');
  }
}

function renderLobby(s) {
  playerCountEl.textContent = String(s.players.length);
  startBtn.disabled = s.players.length < 3 || s.players.length > 6;
  addBotBtn.disabled = s.players.length >= 6;

  rosterListEl.innerHTML = '';
  const suspectsById = Object.fromEntries(s.suspects.map((x) => [x.id, x]));

  for (const p of s.players) {
    const sus = suspectsById[p.suspectId];
    const li = document.createElement('li');
    li.className = 'roster-item';
    li.innerHTML = `
      <span class="badge-dot" style="width:18px;height:18px;background:${sus.color}"></span>
      <div style="flex:1;">
        <div class="name">${escapeHtml(p.name)} ${p.isBot ? '<span class="tag tag-bot">BOT</span>' : ''}</div>
        <div class="suspect">${escapeHtml(sus.name)}${p.connected ? '' : ' (disconnected)'}</div>
      </div>
      ${p.isBot ? `<button class="bot-remove-btn" data-id="${p.id}" title="Remove bot">✕</button>` : ''}
    `;
    const removeBtn = li.querySelector('.bot-remove-btn');
    if (removeBtn) {
      removeBtn.addEventListener('click', () => socket.emit('host:remove_bot', { playerId: p.id }));
    }
    rosterListEl.appendChild(li);
  }
}

function renderSidebar(s) {
  const suspectsById = Object.fromEntries(s.suspects.map((x) => [x.id, x]));
  const active = s.players.find((p) => p.id === s.currentPlayerId);

  phasePill.textContent = PHASE_LABELS[s.phase] || s.phase;

  if (active) {
    const sus = suspectsById[active.suspectId];
    activeDot.style.background = sus.color;
    activePlayerName.textContent = active.name;
    activeSuspectName.textContent = sus.name;
  } else {
    activePlayerName.textContent = '—';
    activeSuspectName.textContent = '—';
  }

  if (s.dice) {
    die1El.textContent = String(s.dice[0]);
    die2El.textContent = String(s.dice[1]);
    diceTotalEl.textContent = `= ${s.rollTotal}`;
  } else {
    die1El.textContent = '–';
    die2El.textContent = '–';
    diceTotalEl.textContent = '';
  }

  actionBanner.textContent = s.currentAction ? s.currentAction.text : 'Waiting for action...';

  turnOrderList.innerHTML = '';
  const waitingDisproverId = s.disproveStatus ? s.disproveStatus.disproverId : null;
  for (const p of s.players) {
    const sus = suspectsById[p.suspectId];
    const li = document.createElement('li');
    li.className = 'turn-item';
    if (p.isCurrentTurn) li.classList.add('current');
    if (p.eliminated) li.classList.add('eliminated');

    const tags = [];
    if (p.isBot) tags.push('<span class="tag tag-bot">BOT</span>');
    if (!p.connected) tags.push('<span class="tag tag-dc">DC</span>');
    if (p.eliminated) tags.push('<span class="tag tag-out">OUT</span>');
    if (waitingDisproverId === p.id) tags.push('<span class="tag tag-wait">SHOW</span>');

    li.innerHTML = `
      <span class="turn-left">
        <span class="badge-dot" style="background:${sus.color}"></span>
        <span>${escapeHtml(p.name)}</span>
      </span>
      <span class="turn-tags">${tags.join('')}</span>
    `;
    turnOrderList.appendChild(li);
  }
}

function renderBoard(s) {
  const { width, height, rows, doors, roomCenters } = s.board;
  boardSvg.innerHTML = '';

  const moveRoomSet = new Set(s.validMoves.filter((m) => m.type === 'room').map((m) => m.roomId));
  const moveCorridorSet = new Set(s.validMoves.filter((m) => m.type === 'corridor').map((m) => `${m.x},${m.y}`));

  // 1. Base tiles
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const ch = rows[y][x];
      const px = x * CELL;
      const py = y * CELL;
      if (ch === '#') {
        boardSvg.appendChild(svgEl('rect', { x: px, y: py, width: CELL, height: CELL, fill: '#15121d' }));
      } else if (ch === '.') {
        const isLegal = moveCorridorSet.has(`${x},${y}`);
        boardSvg.appendChild(svgEl('rect', {
          x: px, y: py, width: CELL, height: CELL,
          fill: isLegal ? '#166534' : '#e5d5b5',
          stroke: '#b6a382',
          'stroke-width': 0.8,
          class: isLegal ? 'legal-move-highlight' : '',
        }));
      } else if (ch === 'X') {
        boardSvg.appendChild(svgEl('rect', { x: px, y: py, width: CELL, height: CELL, fill: '#2a1f36' }));
      } else if (ROOM_COLORS[ch]) {
        const roomId = s.rooms.find((r) => r.code === ch)?.id;
        const isLegalRoom = roomId && moveRoomSet.has(roomId);
        boardSvg.appendChild(svgEl('rect', {
          x: px, y: py, width: CELL, height: CELL,
          fill: isLegalRoom ? '#14532d' : ROOM_COLORS[ch].fill,
          stroke: isLegalRoom ? '#22c55e' : 'rgba(228,191,106,0.08)',
          'stroke-width': isLegalRoom ? 1.5 : 0.4,
        }));
      }
    }
  }

  // 2. Doors (highlighted amber bars between room tile & corridor tile)
  for (const d of doors) {
    let x1, y1, x2, y2;
    if (d.dir === 'S') { x1 = d.rx * CELL + 3; x2 = (d.rx + 1) * CELL - 3; y1 = y2 = (d.ry + 1) * CELL; }
    if (d.dir === 'N') { x1 = d.rx * CELL + 3; x2 = (d.rx + 1) * CELL - 3; y1 = y2 = d.ry * CELL; }
    if (d.dir === 'E') { y1 = d.ry * CELL + 3; y2 = (d.ry + 1) * CELL - 3; x1 = x2 = (d.rx + 1) * CELL; }
    if (d.dir === 'W') { y1 = d.ry * CELL + 3; y2 = (d.ry + 1) * CELL - 3; x1 = x2 = d.rx * CELL; }
    boardSvg.appendChild(svgEl('line', {
      x1, y1, x2, y2,
      stroke: '#f59e0b',
      'stroke-width': 5,
      'stroke-linecap': 'round',
    }));
  }

  // 3. Starting square labels
  for (const sus of s.suspects) {
    const cx = sus.start.x * CELL + CELL / 2;
    const cy = sus.start.y * CELL + CELL / 2;
    boardSvg.appendChild(svgEl('circle', {
      cx, cy, r: CELL * 0.36,
      fill: 'none',
      stroke: sus.color,
      'stroke-width': 2.5,
      'stroke-dasharray': '3 2',
      opacity: 0.75,
    }));
  }

  // 4. Center Cellar envelope graphic
  const cellarLabel = svgEl('text', {
    x: 12.5 * CELL, y: 13.4 * CELL,
    fill: '#e4bf6a',
    'font-size': 15,
    'font-weight': 700,
    'font-family': 'Georgia, serif',
    'text-anchor': 'middle',
    'letter-spacing': 2,
  });
  cellarLabel.textContent = 'CLUEDO';
  boardSvg.appendChild(cellarLabel);

  const subCellar = svgEl('text', {
    x: 12.5 * CELL, y: 14.3 * CELL,
    fill: '#a69eb8',
    'font-size': 9,
    'text-anchor': 'middle',
    'letter-spacing': 1.5,
  });
  subCellar.textContent = 'CASE FILE';
  boardSvg.appendChild(subCellar);

  // 5. Room labels & Secret passage badges
  for (const room of s.rooms) {
    const c = roomCenters[room.id];
    const tx = (c.x + 0.5) * CELL;
    const ty = (c.y + 0.25) * CELL;
    const label = svgEl('text', {
      x: tx, y: ty,
      fill: '#f3f0e8',
      'font-size': 11,
      'font-weight': 700,
      'font-family': 'Georgia, serif',
      'text-anchor': 'middle',
      'letter-spacing': 0.8,
      opacity: 0.9,
    });
    label.textContent = room.name.toUpperCase();
    boardSvg.appendChild(label);

    if (room.passageTo) {
      const targetName = s.rooms.find((r) => r.id === room.passageTo)?.name || '';
      const pText = svgEl('text', {
        x: tx, y: ty + 13,
        fill: '#c4b5fd',
        'font-size': 8.5,
        'font-weight': 700,
        'text-anchor': 'middle',
      });
      pText.textContent = `⇄ ${targetName}`;
      boardSvg.appendChild(pText);
    }
  }

  // 6. Weapons inside rooms (clustered neatly below label)
  const weaponsByRoom = {};
  for (const w of s.weapons) {
    const rid = s.weaponLocations[w.id];
    if (!rid) continue;
    if (!weaponsByRoom[rid]) weaponsByRoom[rid] = [];
    weaponsByRoom[rid].push(w);
  }
  for (const [rid, list] of Object.entries(weaponsByRoom)) {
    const c = roomCenters[rid];
    const baseX = (c.x + 0.5) * CELL;
    const baseY = (c.y + 1.25) * CELL;
    list.forEach((w, idx) => {
      const ox = (idx - (list.length - 1) / 2) * 20;
      const t = svgEl('text', {
        x: baseX + ox, y: baseY,
        'font-size': 15,
        'text-anchor': 'middle',
      });
      t.textContent = w.icon;
      const title = svgEl('title');
      title.textContent = w.name;
      t.appendChild(title);
      boardSvg.appendChild(t);
    });
  }

  // 7. Suspect pawns (in corridors or clustered inside rooms)
  const suspectsInRooms = {};
  for (const sus of s.suspects) {
    const pos = s.suspectPositions[sus.id];
    if (!pos) continue;
    if (pos.type === 'corridor') {
      drawPawn(sus, pos.x * CELL + CELL / 2, pos.y * CELL + CELL / 2, s);
    } else {
      if (!suspectsInRooms[pos.roomId]) suspectsInRooms[pos.roomId] = [];
      suspectsInRooms[pos.roomId].push(sus);
    }
  }
  for (const [rid, list] of Object.entries(suspectsInRooms)) {
    const c = roomCenters[rid];
    const baseX = (c.x + 0.5) * CELL;
    const baseY = (c.y + 2.05) * CELL;
    list.forEach((sus, idx) => {
      const ox = (idx - (list.length - 1) / 2) * 22;
      drawPawn(sus, baseX + ox, baseY, s);
    });
  }
}

function drawPawn(sus, cx, cy, s) {
  const player = s.players.find((p) => p.suspectId === sus.id);
  const isTurn = player && player.id === s.currentPlayerId && s.phase !== 'GAME_OVER';
  const g = svgEl('g');

  if (isTurn) {
    g.appendChild(svgEl('circle', {
      cx, cy, r: 13.5,
      fill: 'none',
      stroke: '#e4bf6a',
      'stroke-width': 2.5,
      class: 'legal-move-highlight',
    }));
  }

  g.appendChild(svgEl('circle', {
    cx, cy, r: 10.5,
    fill: sus.color,
    stroke: '#111827',
    'stroke-width': 2,
  }));

  const text = svgEl('text', {
    x: cx, y: cy + 3.5,
    fill: sus.textColor,
    'font-size': 8.5,
    'font-weight': 800,
    'text-anchor': 'middle',
  });
  text.textContent = sus.short;
  g.appendChild(text);

  boardSvg.appendChild(g);
}

function renderGameOver(s) {
  const titleEl = document.getElementById('gameover-title');
  const subEl = document.getElementById('gameover-subtitle');
  const winner = s.players.find((p) => p.id === s.winnerId);

  if (winner) {
    const sus = s.suspects.find((x) => x.id === winner.suspectId);
    titleEl.textContent = `${winner.name} Wins!`;
    subEl.textContent = `Played as ${sus.name} and correctly solved the murder.`;
  } else {
    titleEl.textContent = 'No Winner!';
    subEl.textContent = 'All detectives made incorrect accusations.';
  }

  if (s.solution) {
    document.getElementById('sol-suspect').textContent = s.suspects.find((x) => x.id === s.solution.suspectId)?.name || '—';
    document.getElementById('sol-weapon').textContent = s.weapons.find((x) => x.id === s.solution.weaponId)?.name || '—';
    document.getElementById('sol-room').textContent = s.rooms.find((x) => x.id === s.solution.roomId)?.name || '—';
  }
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}
