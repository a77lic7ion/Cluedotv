const CELL = 30;
const SVG_NS = 'http://www.w3.org/2000/svg';

// Presentation pacing at 1x. Speed buttons divide these durations by 1, 2 or 3;
// HOP_BASE_MS / ACCUSATION_HOLD_BASE_MS mirror server/index.js so bot delays and
// host animations stay in sync. Speed 3 is twice the original app's pace.
const HOP_BASE_MS = 420;
const SPEECH_BASE_MS = 5000;
const ACCUSATION_HOLD_BASE_MS = 4500;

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

const WEAPON_SHORT = {
  candlestick: 'CANDLE',
  dagger: 'DAGGER',
  lead_piping: 'PIPING',
  revolver: 'REVOLVER',
  rope: 'ROPE',
  spanner: 'SPANNER',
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
let lastGameId = null;
let gameOverInfo = null; // { winnerId, solution } delivered only by `game:over`
let soundEnabled = true;
let audioCtx = null;

// --- Host presentation state ---
let prevState = null;
let moveAnim = null; // { suspectId, coords, startAt, hopMs, baseX, baseY, pawnEl, bubbleEl }
let animFrame = null;
let lastSeenEventId = null;
let activeSpeech = new Map(); // playerId -> { id, text, kind, expiresAt }
let lastSpeechIds = new Map(); // playerId -> speech id
let speechTimer = null;
let spotlightActive = false;
let spotlightTimer = null;
let pendingGameOverReveal = false;
let tutorialMode = false;
let tutorialRefresh = null;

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
const speedButtons = [...document.querySelectorAll('.speed-btn')];
const accusationOverlay = document.getElementById('accusation-overlay');
const accusationCard = document.getElementById('accusation-card');
const accusationAccuser = document.getElementById('accusation-accuser');
const accusationDetails = document.getElementById('accusation-details');
const accusationResult = document.getElementById('accusation-result');
const accusationTimerFill = document.getElementById('accusation-timer-fill');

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

function updateSpeedButtons(speed) {
  const current = [1, 2, 3].includes(Number(speed)) ? Number(speed) : 1;
  for (const btn of speedButtons) {
    const active = Number(btn.dataset.speed) === current;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
}

for (const btn of speedButtons) {
  btn.addEventListener('click', () => {
    if (tutorialMode) return;
    const speed = Number(btn.dataset.speed);
    if (![1, 2, 3].includes(speed)) return;
    playTone(430 + speed * 70, 0.06, 'triangle');
    socket.emit('host:set_speed', { speed });
  });
}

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

const endGameBtn = document.getElementById('end-game-btn');
const rulesBtn = document.getElementById('rules-btn');
const endgameOverlay = document.getElementById('endgame-overlay');
const endgameCancelBtn = document.getElementById('endgame-cancel-btn');
const endgameConfirmBtn = document.getElementById('endgame-confirm-btn');
const rulesOverlay = document.getElementById('rules-overlay');
const rulesCloseBtn = document.getElementById('rules-close-btn');

function openOverlay(overlay) {
  overlay.classList.remove('hidden');
}

function closeOverlay(overlay) {
  overlay.classList.add('hidden');
}

endGameBtn.addEventListener('click', () => {
  if (tutorialMode) return;
  playTone(392, 0.1);
  openOverlay(endgameOverlay);
});

endgameCancelBtn.addEventListener('click', () => closeOverlay(endgameOverlay));

endgameConfirmBtn.addEventListener('click', () => {
  playTone(330, 0.12);
  closeOverlay(endgameOverlay);
  socket.emit('game:reset');
});

rulesBtn.addEventListener('click', () => {
  playTone(520, 0.06);
  openOverlay(rulesOverlay);
});

rulesCloseBtn.addEventListener('click', () => closeOverlay(rulesOverlay));

[endgameOverlay, rulesOverlay].forEach((overlay) => {
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) closeOverlay(overlay);
  });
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
  const gameChanged = state.gameId !== lastGameId || state.phase === 'LOBBY';
  if (gameChanged) {
    lastGameId = state.gameId;
    gameOverInfo = null;
    resetPresentation();
  }
  lastPhase = state.phase;
  prevState = currentState;
  currentState = state;
  if (tutorialMode) return; // Live game keeps running in the background, untouched.
  processPresentation(state, prevState);
  render();
});

// The envelope is deliberately absent from state:public. The server sends it
// exactly once to the host (and all phones) via `game:over`, including on resume.
socket.on('game:over', (payload) => {
  gameOverInfo = payload;
  if (currentState && currentState.phase === 'GAME_OVER') {
    renderGameOver(currentState);
    if (!spotlightActive) gameoverOverlay.classList.remove('hidden');
  }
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

// --- Presentation, animation, speech & accusation spotlight ---

function resetPresentation() {
  if (animFrame) cancelAnimationFrame(animFrame);
  animFrame = null;
  moveAnim = null;
  lastSeenEventId = null;
  activeSpeech = new Map();
  lastSpeechIds = new Map();
  clearTimeout(speechTimer);
  speechTimer = null;
  clearTimeout(spotlightTimer);
  spotlightTimer = null;
  spotlightActive = false;
  pendingGameOverReveal = false;
  hideAccusationSpotlight();
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

/** The on-screen center of a suspect's pawn within a given state snapshot. */
function getPawnCoordInState(state, suspectId, pos) {
  if (!pos) return null;
  if (pos.type === 'corridor') {
    return { x: (pos.x + 0.5) * CELL, y: (pos.y + 0.5) * CELL };
  }
  const center = state.board.roomCenters[pos.roomId];
  if (!center) return null;
  // Match renderBoard(): occupants of a room cluster in canonical suspect order.
  let occupants = state.suspects.filter((sus) => {
    if (sus.id === suspectId) return true;
    const p = state.suspectPositions[sus.id];
    return p && p.type === 'room' && p.roomId === pos.roomId;
  });
  if (!occupants.some((sus) => sus.id === suspectId)) {
    const self = state.suspects.find((sus) => sus.id === suspectId);
    if (self) occupants = [...occupants, self];
  }
  const idx = occupants.findIndex((sus) => sus.id === suspectId);
  const ox = (idx - (occupants.length - 1) / 2) * 22;
  return {
    x: (center.x + 0.5) * CELL + ox,
    y: (center.y + 2.05) * CELL,
  };
}

function buildHopCoords(ev, state, prior) {
  return ev.path.map((step, idx) => {
    if (step.type === 'corridor') {
      return { x: (step.x + 0.5) * CELL, y: (step.y + 0.5) * CELL };
    }
    if (step.type === 'room') {
      // The first path entry is where the pawn left from (use the previous
      // snapshot); the last is where it lands (use the new snapshot).
      const useState = idx === 0 && prior && prior.gameId === state.gameId ? prior : state;
      const pos = { type: 'room', roomId: step.roomId };
      return getPawnCoordInState(useState, ev.suspectId, pos);
    }
    return null;
  }).filter(Boolean);
}

function getAnimCoord(now = performance.now()) {
  const a = moveAnim;
  if (!a) return null;
  const total = (a.coords.length - 1) * a.hopMs;
  const elapsed = Math.max(0, now - a.startAt);
  if (elapsed >= total) return { ...a.coords[a.coords.length - 1], done: true };
  const hopIndex = Math.min(a.coords.length - 2, Math.floor(elapsed / a.hopMs));
  const t = clamp((elapsed - hopIndex * a.hopMs) / a.hopMs, 0, 1);
  const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  const from = a.coords[hopIndex];
  const to = a.coords[hopIndex + 1];
  const lift = Math.sin(Math.PI * t) * 15;
  return {
    x: from.x + (to.x - from.x) * eased,
    y: from.y + (to.y - from.y) * eased - lift,
  };
}

function applyAnimTransform(pos) {
  const a = moveAnim;
  if (!a || a.baseX == null || a.baseY == null) return;
  const dx = (pos.x - a.baseX).toFixed(2);
  const dy = (pos.y - a.baseY).toFixed(2);
  if (a.pawnEl) a.pawnEl.setAttribute('transform', `translate(${dx} ${dy})`);
  if (a.bubbleEl) a.bubbleEl.setAttribute('transform', `translate(${dx} ${dy})`);
}

function ensureAnimLoop() {
  if (animFrame) return;
  const tick = (now) => {
    animFrame = null;
    if (!moveAnim) return;
    const pos = getAnimCoord(now);
    if (!pos || pos.done) {
      moveAnim = null;
      if (tutorialMode) { if (tutorialRefresh) tutorialRefresh(); }
      else if (currentState) render();
      return;
    }
    applyAnimTransform(pos);
    animFrame = requestAnimationFrame(tick);
  };
  animFrame = requestAnimationFrame(tick);
}

function startMoveAnimation(ev, state, prior) {
  const speed = state.speed || 1;
  const coords = buildHopCoords(ev, state, prior);
  if (!coords || coords.length < 2) return;
  const now = performance.now();
  const hopMs = HOP_BASE_MS / speed;
  moveAnim = {
    suspectId: ev.suspectId,
    coords,
    startAt: now,
    hopMs,
    baseX: null,
    baseY: null,
    pawnEl: null,
    bubbleEl: null,
  };
  ensureAnimLoop();
}

function wrapSpeech(text, maxChars = 25, maxLines = 4) {
  const words = String(text || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    if (!line) line = word;
    else if (line.length + 1 + word.length <= maxChars) line += ` ${word}`;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    const rest = lines.slice(maxLines - 1).join(' ');
    lines.length = maxLines - 1;
    lines.push(`${rest.slice(0, maxChars - 1).trimEnd()}…`);
  }
  return lines;
}

const BUBBLE_BOARD_W = 720;
const BUBBLE_BOARD_H = 750;
const BUBBLE_GAP = 5;

function measureSpeechBubble(speech) {
  const lines = wrapSpeech(speech.text);
  if (!lines.length) return null;
  const fontSize = 10.2;
  const lineH = 12.4;
  const padX = 8;
  const padY = 6;
  const maxLen = Math.max(...lines.map((l) => l.length));
  const w = Math.max(48, Math.min(176, Math.ceil(maxLen * 5.65) + padX * 2));
  const h = padY * 2 + lines.length * lineH - 2;
  return { lines, w, h, fontSize, lineH, padX, padY };
}

function rectOverlapArea(a, b, pad = 0) {
  const x1 = Math.max(a.x - pad, b.x - pad);
  const y1 = Math.max(a.y - pad, b.y - pad);
  const x2 = Math.min(a.x + a.w + pad, b.x + b.w + pad);
  const y2 = Math.min(a.y + a.h + pad, b.y + b.h + pad);
  return Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
}

function bubbleCandidates(cx, cy, w, h) {
  const gap = 26;
  const clampX = (x) => clamp(x, 4, BUBBLE_BOARD_W - w - 4);
  const clampY = (y) => clamp(y, 4, BUBBLE_BOARD_H - h - 4);
  const out = [];
  const add = (x, y, penalty) => out.push({ x: clampX(x), y: clampY(y), penalty });
  // Preferred slots: above, below, right, left of the speaker's pawn.
  add(cx - w / 2, cy - gap - h, 0);
  add(cx - w / 2, cy + gap, 1);
  add(cx + gap, cy - h / 2, 2);
  add(cx - gap - w, cy - h / 2, 3);
  // Stacked further out vertically (bubbles in the same room/corridor).
  for (let level = 1; level <= 5; level++) {
    const extra = level * (h + 8);
    add(cx - w / 2, cy - gap - h - extra, 4 + level * 2);
    add(cx - w / 2, cy + gap + extra, 5 + level * 2);
  }
  // Stacked further out horizontally.
  for (let level = 1; level <= 3; level++) {
    const extra = level * (w + 8);
    add(cx + gap + extra, cy - h / 2, 20 + level * 2);
    add(cx - gap - w - extra, cy - h / 2, 21 + level * 2);
  }
  // Diagonal fallbacks for crowded corners.
  const diagonals = [
    [cx - w - 8, cy - gap - h], [cx + 8, cy - gap - h],
    [cx - w - 8, cy + gap], [cx + 8, cy + gap],
    [cx - w - 8, cy - gap - 2 * h - 8], [cx + 8, cy - gap - 2 * h - 8],
    [cx - w - 8, cy + gap + h + 8], [cx + 8, cy + gap + h + 8],
  ];
  diagonals.forEach(([x, y], i) => add(x, y, 30 + i));
  return out;
}

/** Place every active bubble so they never overlap each other or other pawns. */
function layoutSpeechBubbles(items, pawnObstacles) {
  const placed = [];
  const sorted = [...items].sort((a, b) =>
    (b.priority || 0) - (a.priority || 0) || a.coord.y - b.coord.y || a.coord.x - b.coord.x);
  for (const item of sorted) {
    const candidates = bubbleCandidates(item.coord.x, item.coord.y, item.w, item.h);
    let best = null;
    let bestScore = Infinity;
    for (const c of candidates) {
      const rect = { x: c.x, y: c.y, w: item.w, h: item.h };
      let bubbleOverlap = 0;
      for (const p of placed) bubbleOverlap += rectOverlapArea(rect, p, BUBBLE_GAP);
      let pawnOverlap = 0;
      let labelOverlap = 0;
      for (const p of pawnObstacles) {
        if (p.suspectId === item.sus.id) continue;
        const area = rectOverlapArea(rect, p, 2);
        if (p.soft) labelOverlap += area;
        else pawnOverlap += area;
      }
      if (bubbleOverlap === 0 && pawnOverlap === 0 && labelOverlap === 0) {
        best = rect;
        break;
      }
      const score = bubbleOverlap * 100 + pawnOverlap * 20 + labelOverlap * 2 + c.penalty;
      if (score < bestScore) {
        bestScore = score;
        best = rect;
      }
    }
    placed.push(best);
    item.rect = best;
  }
  return sorted;
}

function drawSpeechBubble(sus, cx, cy, speech, rect) {
  const m = measureSpeechBubble(speech);
  if (!m) return null;
  const { lines, w, h, fontSize, lineH, padX, padY } = m;
  const x = rect ? rect.x : clamp(cx - w / 2, 4, BUBBLE_BOARD_W - w - 4);
  const y = rect ? rect.y : clamp(cy - 26 - h, 4, BUBBLE_BOARD_H - h - 4);

  const outer = svgEl('g');
  const inner = svgEl('g', { class: 'speech-bubble' });
  outer.appendChild(inner);
  const dark = '#1b1726';
  const paper = '#fdf6e3';

  inner.appendChild(svgEl('rect', {
    x: x + 1.5, y: y + 2, width: w, height: h, rx: 9, ry: 9,
    fill: 'rgba(0, 0, 0, 0.35)',
  }));

  // Point the tail toward the pawn from whichever bubble edge is nearest.
  const bx = clamp(cx, x + 10, x + w - 10);
  const by = clamp(cy, y + 10, y + h - 10);
  const edges = [
    { d: Math.abs(y - cy), side: 'top' },
    { d: Math.abs(y + h - cy), side: 'bottom' },
    { d: Math.abs(x - cx), side: 'left' },
    { d: Math.abs(x + w - cx), side: 'right' },
  ].sort((a, b) => a.d - b.d);
  const side = edges[0].side;
  let p1, p2, tip;
  if (side === 'bottom') {
    p1 = `${bx - 5},${y + h - 2}`;
    p2 = `${bx + 5},${y + h - 2}`;
    tip = `${clamp(cx, x + 8, x + w - 8)},${cy - 16}`;
  } else if (side === 'top') {
    p1 = `${bx - 5},${y + 2}`;
    p2 = `${bx + 5},${y + 2}`;
    tip = `${clamp(cx, x + 8, x + w - 8)},${cy + 16}`;
  } else if (side === 'left') {
    p1 = `${x + 2},${by - 5}`;
    p2 = `${x + 2},${by + 5}`;
    tip = `${cx + 16},${clamp(cy, y + 8, y + h - 8)}`;
  } else {
    p1 = `${x + w - 2},${by - 5}`;
    p2 = `${x + w - 2},${by + 5}`;
    tip = `${cx - 16},${clamp(cy, y + 8, y + h - 8)}`;
  }
  inner.appendChild(svgEl('polygon', {
    points: `${p1} ${p2} ${tip}`,
    fill: paper,
    stroke: dark,
    'stroke-width': 1.5,
    'stroke-linejoin': 'round',
  }));
  inner.appendChild(svgEl('rect', {
    x, y, width: w, height: h, rx: 9, ry: 9,
    fill: paper,
    stroke: dark,
    'stroke-width': 1.5,
  }));
  // Small colour pin tying the bubble to its suspect pawn.
  inner.appendChild(svgEl('circle', {
    cx: x + 11, cy: y + 9.5, r: 3.2,
    fill: sus.color,
    stroke: dark,
    'stroke-width': 0.8,
  }));

  const text = svgEl('text', {
    x: x + w / 2,
    y: y + padY + fontSize - 1,
    fill: dark,
    'font-size': fontSize,
    'font-weight': 700,
    'font-family': '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    'text-anchor': 'middle',
  });
  lines.forEach((line, i) => {
    const ts = svgEl('tspan', {
      x: x + w / 2,
      dy: i === 0 ? 0 : lineH,
    });
    ts.textContent = line;
    text.appendChild(ts);
  });
  inner.appendChild(text);
  boardSvg.appendChild(outer);
  return outer;
}

function syncSpeech(state) {
  const speed = state.speed || 1;
  const now = performance.now();
  const speechList = Array.isArray(state.speech) ? state.speech : [];
  const present = new Set();

  for (const sp of speechList) {
    if (!sp || !sp.playerId) continue;
    present.add(sp.playerId);
    if (lastSpeechIds.get(sp.playerId) !== sp.id) {
      lastSpeechIds.set(sp.playerId, sp.id);
      activeSpeech.set(sp.playerId, {
        id: sp.id,
        text: sp.text,
        kind: sp.kind || 'thought',
        expiresAt: tutorialMode ? Infinity : now + SPEECH_BASE_MS / speed,
      });
    }
  }

  for (const playerId of [...lastSpeechIds.keys()]) {
    if (!present.has(playerId)) {
      lastSpeechIds.delete(playerId);
      activeSpeech.delete(playerId);
    }
  }
  for (const [playerId, sp] of [...activeSpeech.entries()]) {
    if (sp.expiresAt <= now) activeSpeech.delete(playerId);
  }
  scheduleSpeechExpiry();
}

function scheduleSpeechExpiry() {
  clearTimeout(speechTimer);
  speechTimer = null;
  if (!activeSpeech.size) return;
  let next = Infinity;
  for (const sp of activeSpeech.values()) next = Math.min(next, sp.expiresAt);
  const delay = Math.max(20, next - performance.now() + 10);
  speechTimer = setTimeout(() => {
    speechTimer = null;
    if (tutorialMode) return;
    if (!currentState) return;
    // syncSpeech keeps unexpired bubbles and removes expired ones.
    syncSpeech(currentState);
    if (currentState.phase !== 'LOBBY') renderBoard(currentState);
  }, delay);
}

function hideAccusationSpotlight() {
  if (accusationOverlay) accusationOverlay.classList.add('hidden');
  if (accusationTimerFill) accusationTimerFill.classList.remove('running');
}

function showAccusationSpotlight(ev, state) {
  if (!accusationOverlay) return;
  const accuser = state.players.find((p) => p.id === ev.playerId);
  const accuserSus = accuser ? state.suspects.find((x) => x.id === accuser.suspectId) : null;
  const suspect = state.suspects.find((x) => x.id === ev.suspectId);
  const weapon = state.weapons.find((x) => x.id === ev.weaponId);
  const room = state.rooms.find((x) => x.id === ev.roomId);

  accusationAccuser.textContent = accuser
    ? `${accuser.name}${accuserSus ? ` (${accuserSus.name})` : ''}`
    : 'A detective';
  accusationDetails.textContent =
    `${suspect?.name || ev.suspectId} with the ${weapon?.name || ev.weaponId} in the ${room?.name || ev.roomId}`;

  let resultText;
  if (ev.correct) {
    resultText = `CORRECT — ${accuser?.name || 'The detective'} wins and the case is closed!`;
  } else if (ev.gameOver || ev.noWinner) {
    resultText = 'WRONG — no detectives remain. The case goes cold.';
  } else {
    resultText = `WRONG — ${accuser?.name || 'The detective'} is eliminated!`;
  }
  accusationResult.textContent = resultText;
  accusationCard.classList.toggle('correct', Boolean(ev.correct));
  accusationCard.classList.toggle('wrong', !ev.correct);

  const holdMs = Math.round(ACCUSATION_HOLD_BASE_MS / (state.speed || 1));
  spotlightActive = true;
  clearTimeout(spotlightTimer);
  accusationTimerFill.classList.remove('running');
  accusationTimerFill.style.setProperty('--hold', `${holdMs}ms`);
  void accusationTimerFill.offsetWidth; // restart the CSS timer bar
  accusationTimerFill.classList.add('running');
  accusationOverlay.classList.remove('hidden');
  // Restart the card pop animation.
  accusationCard.style.animation = 'none';
  void accusationCard.offsetWidth;
  accusationCard.style.animation = '';

  spotlightTimer = setTimeout(() => {
    spotlightTimer = null;
    spotlightActive = false;
    hideAccusationSpotlight();
    if (pendingGameOverReveal) {
      pendingGameOverReveal = false;
      if (currentState && currentState.phase === 'GAME_OVER') {
        renderGameOver(currentState);
        gameoverOverlay.classList.remove('hidden');
      }
    }
  }, holdMs);
}

function handleNewHostEvent(ev, state, prior) {
  if (ev.type === 'move' && ev.suspectId && Array.isArray(ev.path) && ev.path.length > 1) {
    startMoveAnimation(ev, state, prior);
  }
  if (ev.type === 'accusation') {
    showAccusationSpotlight(ev, state);
  }
}

function processPresentation(state, prior) {
  const ev = state.lastEvent;
  if (ev && ev.id != null) {
    if (lastSeenEventId === null) {
      // First state after load/new game: draw the current snapshot without
      // replaying an old hop or old accusation card.
      lastSeenEventId = ev.id;
    } else if (ev.id !== lastSeenEventId) {
      lastSeenEventId = ev.id;
      handleNewHostEvent(ev, state, prior);
    }
  }
  if (state.phase !== 'LOBBY') syncSpeech(state);
}

function render() {
  if (tutorialMode || !currentState) return;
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
    if (spotlightActive) {
      // Let the accusation spotlight finish before covering the board with
      // the case-file reveal.
      pendingGameOverReveal = true;
      gameoverOverlay.classList.add('hidden');
    } else {
      pendingGameOverReveal = false;
      gameoverOverlay.classList.remove('hidden');
    }
  } else {
    pendingGameOverReveal = false;
    gameoverOverlay.classList.add('hidden');
  }
}

function renderLobby(s) {
  updateSpeedButtons(s.speed || 1);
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

  updateSpeedButtons(s.speed || 1);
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
  const roomLabelObstacles = [];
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
    roomLabelObstacles.push({ x: tx - room.name.length * 4, y: ty - 11, w: room.name.length * 8, h: 14, soft: true });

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

  // 6. Text-only weapon tokens inside rooms (no images or emoji glyphs).
  const weaponsByRoom = {};
  for (const w of s.weapons) {
    const rid = s.weaponLocations[w.id];
    if (!rid) continue;
    if (!weaponsByRoom[rid]) weaponsByRoom[rid] = [];
    weaponsByRoom[rid].push(w);
  }
  const roomCellsByCode = {};
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const ch = rows[y][x];
      if (!ROOM_COLORS[ch]) continue;
      if (!roomCellsByCode[ch]) roomCellsByCode[ch] = { minX: x, maxX: x };
      roomCellsByCode[ch].minX = Math.min(roomCellsByCode[ch].minX, x);
      roomCellsByCode[ch].maxX = Math.max(roomCellsByCode[ch].maxX, x);
    }
  }
  for (const [rid, list] of Object.entries(weaponsByRoom)) {
    const c = roomCenters[rid];
    const room = s.rooms.find((r) => r.id === rid);
    const span = room && roomCellsByCode[room.code]
      ? roomCellsByCode[room.code]
      : { minX: Math.floor(c.x) - 1, maxX: Math.ceil(c.x) + 1 };
    const maxRowWidth = (span.maxX - span.minX + 1) * CELL - 10;
    const baseX = (c.x + 0.5) * CELL;
    const baseY = (c.y + 1.28) * CELL;

    const tokens = list.map((w) => {
      const label = WEAPON_SHORT[w.id] || w.name.toUpperCase().slice(0, 9);
      return { w, label, width: Math.max(26, label.length * 5.1 + 9) };
    });

    // Greedy wrap into rows that fit the room's width.
    const rowList = [];
    let row = [];
    let rowWidth = 0;
    for (const tok of tokens) {
      if (row.length > 0 && rowWidth + tok.width + 3 > maxRowWidth) {
        rowList.push(row);
        row = [];
        rowWidth = 0;
      }
      row.push(tok);
      rowWidth += tok.width + 3;
    }
    if (row.length > 0) rowList.push(row);

    rowList.forEach((rowTokens, rowIndex) => {
      const total = rowTokens.reduce((sum, t) => sum + t.width, 0) + (rowTokens.length - 1) * 3;
      let cx = baseX - total / 2;
      const cy = baseY + rowIndex * 14.5;
      for (const tok of rowTokens) {
        const x = cx + tok.width / 2;
        const g = svgEl('g');
        g.appendChild(svgEl('rect', {
          x: x - tok.width / 2, y: cy - 6.5, width: tok.width, height: 13,
          rx: 3.5, ry: 3.5,
          fill: 'rgba(12, 10, 18, 0.74)',
          stroke: '#e4bf6a',
          'stroke-width': 0.7,
          'stroke-opacity': 0.85,
        }));
        roomLabelObstacles.push({ x: x - tok.width / 2, y: cy - 6.5, w: tok.width, h: 13, soft: true });
        const t = svgEl('text', {
          x, y: cy + 2.6,
          fill: '#f3e7c6',
          'font-size': 7.4,
          'font-weight': 700,
          'font-family': 'Georgia, serif',
          'text-anchor': 'middle',
          'letter-spacing': 0.4,
        });
        t.textContent = tok.label;
        g.appendChild(t);
        const title = svgEl('title');
        title.textContent = tok.w.name;
        g.appendChild(title);
        boardSvg.appendChild(g);
        cx += tok.width + 3;
      }
    });
  }

  // 7. Suspect pawns (in corridors or clustered inside rooms)
  const now = performance.now();
  let animPos = null;
  let animatingSuspectId = null;
  if (moveAnim) {
    const pos = getAnimCoord(now);
    if (pos && !pos.done) {
      animPos = pos;
      animatingSuspectId = moveAnim.suspectId;
    } else {
      moveAnim = null;
    }
  }

  const pawnCoords = new Map();
  const suspectsInRooms = {};
  for (const sus of s.suspects) {
    const pos = s.suspectPositions[sus.id];
    if (!pos) continue;
    if (pos.type === 'corridor') {
      pawnCoords.set(sus.id, { x: pos.x * CELL + CELL / 2, y: pos.y * CELL + CELL / 2 });
    } else {
      if (!suspectsInRooms[pos.roomId]) suspectsInRooms[pos.roomId] = [];
      suspectsInRooms[pos.roomId].push(sus);
    }
  }
  for (const [rid, list] of Object.entries(suspectsInRooms)) {
    const c = roomCenters[rid];
    if (!c) continue;
    const baseX = (c.x + 0.5) * CELL;
    const baseY = (c.y + 2.05) * CELL;
    list.forEach((sus, idx) => {
      const ox = (idx - (list.length - 1) / 2) * 22;
      pawnCoords.set(sus.id, { x: baseX + ox, y: baseY });
    });
  }
  if (animPos && animatingSuspectId) {
    pawnCoords.set(animatingSuspectId, { x: animPos.x, y: animPos.y });
  }

  for (const sus of s.suspects) {
    const coord = pawnCoords.get(sus.id);
    if (!coord) continue;
    const g = drawPawn(sus, coord.x, coord.y, s);
    if (animatingSuspectId === sus.id && moveAnim) {
      moveAnim.pawnEl = g;
      moveAnim.bubbleEl = null;
      moveAnim.baseX = coord.x;
      moveAnim.baseY = coord.y;
    }
  }

  // 8. Cartoon speech / thought bubbles by the player tokens, laid out without overlap
  if (activeSpeech.size > 0) {
    const bubbleItems = [];
    for (const sus of s.suspects) {
      const coord = pawnCoords.get(sus.id);
      if (!coord) continue;
      const player = s.players.find((p) => p.suspectId === sus.id);
      if (!player) continue;
      const sp = activeSpeech.get(player.id);
      if (!sp || sp.expiresAt <= now) continue;
      const m = measureSpeechBubble(sp);
      if (!m) continue;
      bubbleItems.push({
        sus, coord, sp, ...m,
        priority: (animatingSuspectId === sus.id ? 2 : 0) + (s.currentPlayerId === player.id ? 1 : 0),
      });
    }
    const pawnObstacles = [
      ...[...pawnCoords.entries()].map(([suspectId, c]) => ({
        suspectId, x: c.x - 14, y: c.y - 14, w: 28, h: 28,
      })),
      ...roomLabelObstacles,
    ];
    layoutSpeechBubbles(bubbleItems, pawnObstacles);
    for (const item of bubbleItems) {
      const bubble = drawSpeechBubble(item.sus, item.coord.x, item.coord.y, item.sp, item.rect);
      if (bubble && animatingSuspectId === item.sus.id && moveAnim) {
        moveAnim.bubbleEl = bubble;
      }
    }
  }
}

function drawPawn(sus, cx, cy, s) {
  const player = s.players.find((p) => p.suspectId === sus.id);
  const isTurn = player && player.id === s.currentPlayerId && s.phase !== 'GAME_OVER';
  const g = svgEl('g', { 'data-pawn': sus.id });
  if (player) g.setAttribute('data-player-id', player.id);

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
  return g;
}

function renderGameOver(s) {
  const titleEl = document.getElementById('gameover-title');
  const subEl = document.getElementById('gameover-subtitle');
  const winnerId = gameOverInfo ? gameOverInfo.winnerId : s.winnerId;
  const winner = s.players.find((p) => p.id === winnerId);

  if (winner) {
    const sus = s.suspects.find((x) => x.id === winner.suspectId);
    titleEl.textContent = `${winner.name} Wins!`;
    subEl.textContent = `Played as ${sus.name} and correctly solved the murder.`;
  } else {
    titleEl.textContent = 'No Winner!';
    subEl.textContent = 'All detectives made incorrect accusations.';
  }

  const solution = gameOverInfo?.solution;
  document.getElementById('sol-suspect').textContent = solution
    ? (s.suspects.find((x) => x.id === solution.suspectId)?.name || '—')
    : '…';
  document.getElementById('sol-weapon').textContent = solution
    ? (s.weapons.find((x) => x.id === solution.weaponId)?.name || '—')
    : '…';
  document.getElementById('sol-room').textContent = solution
    ? (s.rooms.find((x) => x.id === solution.roomId)?.name || '—')
    : '…';
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

// --- Interactive on-board tutorial ---
const tutorialApi = {
  renderSidebar,
  renderBoard,
  syncSpeech,
  resetPresentation,
  startMoveAnimation,
  showAccusationSpotlight,
  hideAccusationSpotlight,
  playTone,
  setMode(active, refresh) {
    tutorialMode = active;
    tutorialRefresh = active ? refresh : null;
  },
  isLiveGameRunning() {
    return Boolean(currentState && currentState.phase !== 'LOBBY');
  },
};

async function enterTutorial() {
  if (tutorialMode) return;
  try {
    if (!window.CluedoTutorialBoard) {
      const res = await fetch('/shared/cluedo-data.json');
      if (!res.ok) throw new Error('Tutorial data unavailable');
      const data = await res.json();
      const script = await import('/host/tutorial-board.js');
      window.CluedoTutorialBoard = script.createTutorial(data, tutorialApi);
    }
    window.CluedoTutorialBoard.enter();
  } catch (err) {
    console.warn('Could not start tutorial:', err);
  }
}

document.querySelectorAll('[data-tutorial-board]').forEach((btn) => {
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    const rules = btn.closest('.overlay');
    if (rules) rules.classList.add('hidden');
    enterTutorial();
  });
});

window.addEventListener('cluedo:tutorial-exit', () => render());
