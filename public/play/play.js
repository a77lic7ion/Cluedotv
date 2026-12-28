const DEFAULT_SUSPECTS = [
  { id: 'scarlett', name: 'Miss Scarlett', color: '#dc2626' },
  { id: 'mustard',  name: 'Colonel Mustard', color: '#eab308' },
  { id: 'white',    name: 'Mrs. White', color: '#f3f4f6' },
  { id: 'green',    name: 'Reverend Green', color: '#16a34a' },
  { id: 'peacock',  name: 'Mrs. Peacock', color: '#2563eb' },
  { id: 'plum',     name: 'Professor Plum', color: '#9333ea' },
];

const MARK_CYCLE = ['', '✗', '✓', '?'];
const MARK_CLASSES = { '': '', '✗': 'mark-x', '✓': 'mark-check', '?': 'mark-q' };

const socket = io();
let publicState = null;
let privateState = null;
let selectedSuspectId = 'scarlett';
let cardsRevealed = false;
let elimModalDismissed = false;
let showAccuseForm = false;
let toastTimer = null;

// Join-screen suspect locking (PRD v2 §3.2)
let suspectsTaken = new Set();
let roomInfoTimer = null;

// Private modal synchronization state. The envelope is never in state:player;
// a wrong accuser only learns it from the `accusation:result` event.
let eliminationSolution = null;
let shownDisproveKey = null;
let shownRevealKey = null;
let dismissedRevealKey = null;
let lastGameKey = null;

// Elements
const joinScreen = document.getElementById('join-screen');
const appScreen = document.getElementById('app-screen');
const joinForm = document.getElementById('join-form');
const roomInput = document.getElementById('room-input');
const nameInput = document.getElementById('name-input');
const suspectPicker = document.getElementById('suspect-picker');
const joinError = document.getElementById('join-error');

const myDot = document.getElementById('my-dot');
const mySuspectLabel = document.getElementById('my-suspect-label');
const myLocationLabel = document.getElementById('my-location-label');
const turnPill = document.getElementById('turn-pill');
const turnBody = document.getElementById('turn-body');
const peekToggle = document.getElementById('peek-toggle');
const peekCover = document.getElementById('peek-cover');
const handList = document.getElementById('hand-list');
const clueSheetTable = document.getElementById('clue-sheet-table');

const modalDisprove = document.getElementById('modal-disprove');
const disproveDesc = document.getElementById('disprove-desc');
const disproveChoices = document.getElementById('disprove-choices');
const modalReveal = document.getElementById('modal-reveal');
const revealTitle = document.getElementById('reveal-title');
const revealCardCat = document.getElementById('reveal-card-cat');
const revealCardName = document.getElementById('reveal-card-name');
const revealAckBtn = document.getElementById('reveal-ack-btn');
const modalEliminated = document.getElementById('modal-eliminated');
const elimSolution = document.getElementById('elim-solution');
const elimCloseBtn = document.getElementById('elim-close-btn');
const toastEl = document.getElementById('toast');

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 3200);
}

// Prefill room from QR query param
const params = new URLSearchParams(window.location.search);
const queryRoom = (params.get('room') || '').toUpperCase().slice(0, 4);
if (queryRoom) roomInput.value = queryRoom;

// Render suspect picker on Join screen; taken suspects are locked out.
function ensureFreeSelection() {
  if (suspectsTaken.has(selectedSuspectId)) {
    const free = DEFAULT_SUSPECTS.find((s) => !suspectsTaken.has(s.id));
    if (free) selectedSuspectId = free.id;
  }
}

function renderSuspectPicker() {
  ensureFreeSelection();
  suspectPicker.innerHTML = '';
  for (const s of DEFAULT_SUSPECTS) {
    const taken = suspectsTaken.has(s.id);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.disabled = taken;
    btn.setAttribute('aria-pressed', selectedSuspectId === s.id ? 'true' : 'false');
    btn.className = 'suspect-option'
      + (selectedSuspectId === s.id && !taken ? ' selected' : '')
      + (taken ? ' taken' : '');
    btn.innerHTML = `<span class="badge-dot" style="background:${s.color}"></span><span>${s.name}${taken ? ' <em class="taken-tag">Taken</em>' : ''}</span>`;
    btn.addEventListener('click', () => {
      if (taken) return;
      selectedSuspectId = s.id;
      renderSuspectPicker();
    });
    suspectPicker.appendChild(btn);
  }
}
renderSuspectPicker();

function refreshRoomInfo() {
  const code = roomInput.value.toUpperCase().trim();
  if (!/^[A-Z]{4}$/.test(code)) {
    if (suspectsTaken.size > 0) {
      suspectsTaken = new Set();
      renderSuspectPicker();
    }
    return;
  }
  socket.emit('room:info', { roomCode: code }, (res) => {
    if (roomInput.value.toUpperCase().trim() !== code) return;
    suspectsTaken = new Set(res && res.ok ? res.takenSuspects || [] : []);
    renderSuspectPicker();
  });
}

roomInput.addEventListener('input', () => {
  clearTimeout(roomInfoTimer);
  roomInfoTimer = setTimeout(refreshRoomInfo, 180);
});
roomInput.addEventListener('blur', () => {
  clearTimeout(roomInfoTimer);
  refreshRoomInfo();
});

// Auto-reconnect if saved session exists for this room
const savedRoom = localStorage.getItem('cluedo_player_room');
const savedToken = localStorage.getItem('cluedo_player_token');
const savedName = localStorage.getItem('cluedo_player_name');
const savedSuspect = localStorage.getItem('cluedo_player_suspect');
if (savedName) nameInput.value = savedName;
if (!queryRoom && savedRoom) roomInput.value = savedRoom;
if (savedSuspect) {
  selectedSuspectId = savedSuspect;
  renderSuspectPicker();
}
refreshRoomInfo();

if (savedRoom && savedToken && (!queryRoom || queryRoom === savedRoom)) {
  socket.emit('player:join', {
    roomCode: savedRoom,
    name: savedName || '',
    suspectId: savedSuspect || selectedSuspectId,
    sessionToken: savedToken,
  }, (res) => {
    if (res && res.ok) {
      enterApp();
    }
  });
}

joinForm.addEventListener('submit', (e) => {
  e.preventDefault();
  joinError.classList.add('hidden');
  const roomCode = roomInput.value.toUpperCase().trim();
  const name = nameInput.value.trim();

  socket.emit('player:join', {
    roomCode,
    name,
    suspectId: selectedSuspectId,
  }, (res) => {
    if (!res || !res.ok) {
      joinError.textContent = res?.error || 'Could not join room.';
      joinError.classList.remove('hidden');
      refreshRoomInfo(); // e.g. someone else just took that suspect
      return;
    }
    joinError.classList.add('hidden');
    localStorage.setItem('cluedo_player_room', res.roomCode);
    localStorage.setItem('cluedo_player_token', res.sessionToken);
    localStorage.setItem('cluedo_player_name', res.name);
    localStorage.setItem('cluedo_player_suspect', res.suspectId);
    enterApp();
  });
});

function enterApp() {
  joinScreen.classList.add('hidden');
  appScreen.classList.remove('hidden');
}

// Bottom tab navigation
document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    const tab = btn.dataset.tab;
    document.querySelectorAll('.tab-pane').forEach((p) => p.classList.add('hidden'));
    document.getElementById(`tab-${tab}`).classList.remove('hidden');
  });
});

// Tap-to-peek own hand
peekToggle.addEventListener('click', () => {
  cardsRevealed = !cardsRevealed;
  renderCards();
});

revealAckBtn.addEventListener('click', () => {
  if (shownRevealKey) dismissedRevealKey = shownRevealKey;
  modalReveal.classList.add('hidden');
  socket.emit('disprove:ack');
});

elimCloseBtn.addEventListener('click', () => {
  elimModalDismissed = true;
  modalEliminated.classList.add('hidden');
});

const rulesBtn = document.getElementById('rules-btn');
const rulesModal = document.getElementById('rules-modal');
const rulesCloseBtn = document.getElementById('rules-close-btn');

rulesBtn.addEventListener('click', () => rulesModal.classList.remove('hidden'));
rulesCloseBtn.addEventListener('click', () => rulesModal.classList.add('hidden'));
rulesModal.addEventListener('click', (event) => {
  if (event.target === rulesModal) rulesModal.classList.add('hidden');
});

// Socket listeners
socket.on('state:public', (state) => {
  publicState = state;
  render();
});

socket.on('state:player', (state) => {
  privateState = state;
  if (state.isActiveTurn === false) showAccuseForm = false;
  render();
});

function resetPrivateUi() {
  cardsRevealed = false;
  elimModalDismissed = false;
  eliminationSolution = null;
  showAccuseForm = false;
  shownDisproveKey = null;
  shownRevealKey = null;
  dismissedRevealKey = null;
  modalDisprove.classList.add('hidden');
  modalReveal.classList.add('hidden');
  modalEliminated.classList.add('hidden');
  renderCards();
}

function revealKeyFromPayload(payload) {
  return `${payload?.disproverId || ''}|${payload?.card?.id || ''}`;
}

function disproveKey(payload) {
  const sg = payload?.suggestion || {};
  const cards = (payload?.matchingCards || []).map((c) => c.id).sort().join(',');
  return `${payload?.suggesterId || ''}|${sg.suspectId || ''}|${sg.weaponId || ''}|${sg.roomId || ''}|${cards}`;
}

function handleDisproveRequest(payload) {
  const key = disproveKey(payload);
  if (shownDisproveKey === key && !modalDisprove.classList.contains('hidden')) return;
  shownDisproveKey = key;
  showDisproveModal(payload);
}

function handleReveal(payload) {
  const key = revealKeyFromPayload(payload);
  dismissedRevealKey = null;
  if (shownRevealKey === key && !modalReveal.classList.contains('hidden')) return;
  shownRevealKey = key;
  showRevealModal(payload);
}

socket.on('disprove:request', (payload) => {
  handleDisproveRequest(payload);
});

socket.on('disprove:revealed', (payload) => {
  handleReveal(payload);
});

socket.on('accusation:result', (payload) => {
  if (payload && !payload.correct && payload.solution) {
    eliminationSolution = payload.solution;
    elimModalDismissed = false;
    if (publicState) showEliminatedModal(eliminationSolution);
  }
});

socket.on('error', (err) => {
  showToast(err.message || 'Action failed.');
});

// --- Rendering ---

function render() {
  if (!publicState || !privateState) return;
  const pub = publicState;
  const priv = privateState;

  // A new game (or return to lobby) clears all per-game private UI state.
  const gameKey = pub.gameId || 'LOBBY';
  if (gameKey !== lastGameKey) {
    lastGameKey = gameKey;
    resetPrivateUi();
  }

  const mySus = pub.suspects.find((s) => s.id === priv.suspectId);
  myDot.style.background = mySus?.color || '#fff';
  mySuspectLabel.textContent = `${priv.name} · ${mySus?.name || ''}`;

  if (pub.phase === 'LOBBY') {
    myLocationLabel.textContent = `Room ${pub.roomCode} · Lobby`;
    turnPill.textContent = 'Lobby';
    turnPill.classList.remove('mine');
  } else {
    const loc = priv.location;
    if (loc?.type === 'room') {
      const rm = pub.rooms.find((r) => r.id === loc.roomId);
      myLocationLabel.textContent = rm ? rm.name : loc.roomId;
    } else if (loc?.type === 'corridor') {
      myLocationLabel.textContent = `Corridor (${loc.x}, ${loc.y})`;
    }
    if (pub.phase === 'GAME_OVER') {
      turnPill.textContent = 'Game Over';
      turnPill.classList.remove('mine');
    } else if (priv.eliminated) {
      turnPill.textContent = 'Eliminated';
      turnPill.classList.remove('mine');
    } else if (priv.isActiveTurn) {
      turnPill.textContent = 'Your Turn';
      turnPill.classList.add('mine');
    } else {
      const active = pub.players.find((p) => p.id === pub.currentPlayerId);
      turnPill.textContent = active ? `${active.name}'s turn` : 'Waiting';
      turnPill.classList.remove('mine');
    }
  }

  renderTurnTab(pub, priv);
  renderCards();
  renderClueSheet(pub, priv);

  // Sync private modals from the reconnect snapshot without re-opening a prompt
  // the player has already answered/dismissed (prevents flicker on state pushes).
  const pendingDisprove = priv.pendingDisprove;
  if (pendingDisprove) {
    const key = disproveKey(pendingDisprove);
    if (shownDisproveKey !== key) handleDisproveRequest(pendingDisprove);
  } else if (shownDisproveKey !== null) {
    shownDisproveKey = null;
    modalDisprove.classList.add('hidden');
  }

  const pendingReveal = priv.pendingReveal;
  if (pendingReveal) {
    const key = revealKeyFromPayload(pendingReveal);
    if (key !== dismissedRevealKey && key !== shownRevealKey) handleReveal(pendingReveal);
  } else {
    shownRevealKey = null;
    dismissedRevealKey = null;
    modalReveal.classList.add('hidden');
  }

  if (eliminationSolution && !elimModalDismissed && modalEliminated.classList.contains('hidden')) {
    showEliminatedModal(eliminationSolution);
  }
}

function renderTurnTab(pub, priv) {
  if (pub.phase === 'LOBBY') {
    turnBody.innerHTML = `
      <div class="panel-box">
        <h3>Waiting for Host</h3>
        <p class="muted">You joined room <strong>${escapeHtml(pub.roomCode)}</strong>. The game starts when the host presses Start (3–6 players).</p>
        <p class="muted" style="margin-top:0.6rem;">Players joined: ${pub.players.length}/6</p>
      </div>
    `;
    return;
  }

  if (pub.phase === 'GAME_OVER') {
    const winner = pub.players.find((p) => p.id === pub.winnerId);
    turnBody.innerHTML = `
      <div class="panel-box">
        <h3>${winner ? `${escapeHtml(winner.name)} Wins!` : 'No Winner'}</h3>
        <p class="muted">Check the host screen for the full case file reveal.</p>
      </div>
    `;
    return;
  }

  if (priv.eliminated) {
    turnBody.innerHTML = `
      <div class="panel-box">
        <h3>You Are Eliminated</h3>
        <p class="muted">You can no longer take turns, but stay ready to disprove other players' suggestions.</p>
      </div>
    `;
    return;
  }

  if (!priv.isActiveTurn) {
    const active = pub.players.find((p) => p.id === pub.currentPlayerId);
    turnBody.innerHTML = `
      <div class="panel-box">
        <h3>Waiting on ${escapeHtml(active?.name || 'next player')}</h3>
        <p class="muted">${escapeHtml(pub.currentAction?.text || 'Watch the board for their move.')}</p>
      </div>
    `;
    return;
  }

  // Active turn controls
  const a = priv.legalActions;
  turnBody.innerHTML = '';

  const box = document.createElement('div');
  box.className = 'panel-box';

  if (pub.phase === 'AWAIT_ACTION') {
    box.innerHTML = `<h3>Your Turn</h3><p class="muted">Choose your action.</p>`;
    const stack = document.createElement('div');
    stack.className = 'action-stack';

    if (a.canRoll) {
      stack.appendChild(makeBtn('🎲 Roll 2d6', 'btn btn-primary btn-block', () => socket.emit('turn:roll')));
    }
    if (a.canUsePassage) {
      const targetId = pub.board.secretPassages[priv.location.roomId];
      const targetName = pub.rooms.find((r) => r.id === targetId)?.name || targetId;
      stack.appendChild(makeBtn(`⇄ Secret Passage to ${targetName}`, 'btn btn-secondary btn-block', () => socket.emit('turn:use_passage')));
    }
    if (a.canStay) {
      stack.appendChild(makeBtn('🏠 Stay & Make Suggestion', 'btn btn-secondary btn-block', () => socket.emit('turn:stay')));
    }
    if (a.canAccuse) {
      stack.appendChild(makeBtn('⚠️ Make Accusation', 'btn btn-danger btn-block', () => {
        showAccuseForm = !showAccuseForm;
        renderTurnTab(pub, priv);
      }));
    }
    box.appendChild(stack);
  }

  if (pub.phase === 'MOVING') {
    const rooms = priv.validMoves.filter((m) => m.type === 'room');
    const corridors = priv.validMoves.filter((m) => m.type === 'corridor');
    box.innerHTML = `<h3>You rolled ${pub.dice[0]} + ${pub.dice[1]} = ${pub.rollTotal}</h3>
      <p class="muted">${pub.isFallbackMove ? 'No full-roll move possible — showing longest legal distance.' : 'Tap a room or square to move.'}</p>`;

    if (rooms.length > 0) {
      const lbl = document.createElement('div');
      lbl.className = 'dest-group-label';
      lbl.textContent = 'Enter Room';
      box.appendChild(lbl);

      const grid = document.createElement('div');
      grid.className = 'dest-grid';
      for (const m of rooms) {
        const b = makeBtn(`🚪 ${m.roomName}`, 'dest-btn room', () => socket.emit('turn:move', { destinationId: m.id }));
        grid.appendChild(b);
      }
      box.appendChild(grid);
    }

    if (corridors.length > 0) {
      const lbl = document.createElement('div');
      lbl.className = 'dest-group-label';
      lbl.textContent = `Corridor Squares (${corridors.length})`;
      box.appendChild(lbl);

      // Compact mini-grid tapper
      box.appendChild(buildMiniGrid(pub, corridors));

      const grid = document.createElement('div');
      grid.className = 'dest-grid';
      grid.style.marginTop = '0.5rem';
      for (const m of corridors) {
        const b = makeBtn(`(${m.x}, ${m.y})`, 'dest-btn', () => socket.emit('turn:move', { destinationId: m.id }));
        grid.appendChild(b);
      }
      box.appendChild(grid);
    }
  }

  if (pub.phase === 'MAY_SUGGEST') {
    const roomName = priv.location?.type === 'room'
      ? pub.rooms.find((r) => r.id === priv.location.roomId)?.name
      : 'Room';
    box.innerHTML = `<h3>In the ${escapeHtml(roomName)}</h3>`;

    if (a.canSuggest) {
      box.appendChild(buildSuggestionForm(pub, roomName));
    } else {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = 'You already made a suggestion in this room. Leave and return later to suggest again.';
      box.appendChild(p);
    }

    const stack = document.createElement('div');
    stack.className = 'action-stack';
    if (a.canAccuse) {
      stack.appendChild(makeBtn('⚠️ Make Accusation', 'btn btn-danger btn-block', () => {
        showAccuseForm = !showAccuseForm;
        renderTurnTab(pub, priv);
      }));
    }
    if (a.canEndTurn) {
      stack.appendChild(makeBtn('End Turn', 'btn btn-secondary btn-block', () => socket.emit('turn:end')));
    }
    box.appendChild(stack);
  }

  if (pub.phase === 'DISPROVING') {
    const disp = pub.players.find((p) => p.id === pub.disproveStatus?.disproverId);
    box.innerHTML = `<h3>Waiting for Disprove</h3>
      <p class="muted">Waiting on <strong>${escapeHtml(disp?.name || 'player')}</strong> to secretly show a card${pub.disproveStatus?.disproverDisconnected ? ' (currently disconnected — waiting)' : ''}.</p>`;
  }

  if (pub.phase === 'POST_SUGGEST') {
    box.innerHTML = `<h3>Finish Your Turn</h3><p class="muted">Make a final accusation or end your turn.</p>`;
    const stack = document.createElement('div');
    stack.className = 'action-stack';
    if (a.canAccuse) {
      stack.appendChild(makeBtn('⚠️ Make Accusation', 'btn btn-danger btn-block', () => {
        showAccuseForm = !showAccuseForm;
        renderTurnTab(pub, priv);
      }));
    }
    if (a.canEndTurn) {
      stack.appendChild(makeBtn('End Turn', 'btn btn-primary btn-block', () => socket.emit('turn:end')));
    }
    box.appendChild(stack);
  }

  if (showAccuseForm && a.canAccuse) {
    const div = document.createElement('div');
    div.className = 'form-divider';
    box.appendChild(div);
    box.appendChild(buildAccusationForm(pub));
  }

  turnBody.appendChild(box);
}

function buildMiniGrid(pub, corridors) {
  const wrap = document.createElement('div');
  wrap.className = 'mini-grid-wrap';
  const cell = 14;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${pub.board.width * cell} ${pub.board.height * cell}`);
  svg.classList.add('mini-grid-svg');

  const legalMap = new Map(corridors.map((m) => [`${m.x},${m.y}`, m]));
  for (let y = 0; y < pub.board.height; y++) {
    for (let x = 0; x < pub.board.width; x++) {
      const ch = pub.board.rows[y][x];
      const rect = document.createElementNS(ns, 'rect');
      rect.setAttribute('x', x * cell);
      rect.setAttribute('y', y * cell);
      rect.setAttribute('width', cell);
      rect.setAttribute('height', cell);
      const legal = legalMap.get(`${x},${y}`);
      if (legal) {
        rect.setAttribute('fill', '#22c55e');
        rect.setAttribute('stroke', '#14532d');
        rect.setAttribute('stroke-width', '0.8');
        rect.style.cursor = 'pointer';
        rect.addEventListener('click', () => socket.emit('turn:move', { destinationId: legal.id }));
      } else if (ch === '.') {
        rect.setAttribute('fill', '#4b4358');
      } else if (ch === '#' || ch === 'X') {
        rect.setAttribute('fill', '#181421');
      } else {
        rect.setAttribute('fill', '#2c253a');
      }
      svg.appendChild(rect);
    }
  }
  wrap.appendChild(svg);
  return wrap;
}

function buildSuggestionForm(pub, roomName) {
  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <div class="field">
      <label>Suspect</label>
      <select id="sug-suspect">${pub.suspects.map((s) => `<option value="${s.id}">${s.name}</option>`).join('')}</select>
    </div>
    <div class="field">
      <label>Weapon</label>
      <select id="sug-weapon">${pub.weapons.map((w) => `<option value="${w.id}">${w.icon} ${w.name}</option>`).join('')}</select>
    </div>
    <p class="muted" style="margin-bottom:0.6rem;">Room: <strong>${escapeHtml(roomName)}</strong></p>
  `;
  const btn = makeBtn('Make Suggestion', 'btn btn-primary btn-block', () => {
    const suspectId = wrap.querySelector('#sug-suspect').value;
    const weaponId = wrap.querySelector('#sug-weapon').value;
    socket.emit('turn:suggest', { suspectId, weaponId });
  });
  wrap.appendChild(btn);
  return wrap;
}

function buildAccusationForm(pub) {
  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <h3 style="color:#fb7185;">Final Accusation (1 Chance!)</h3>
    <div class="field">
      <label>Suspect</label>
      <select id="acc-suspect">${pub.suspects.map((s) => `<option value="${s.id}">${s.name}</option>`).join('')}</select>
    </div>
    <div class="field">
      <label>Weapon</label>
      <select id="acc-weapon">${pub.weapons.map((w) => `<option value="${w.id}">${w.icon} ${w.name}</option>`).join('')}</select>
    </div>
    <div class="field">
      <label>Room</label>
      <select id="acc-room">${pub.rooms.map((r) => `<option value="${r.id}">${r.name}</option>`).join('')}</select>
    </div>
  `;
  const btn = makeBtn('Submit Accusation', 'btn btn-danger btn-block', () => {
    const suspectId = wrap.querySelector('#acc-suspect').value;
    const weaponId = wrap.querySelector('#acc-weapon').value;
    const roomId = wrap.querySelector('#acc-room').value;
    showAccuseForm = false;
    socket.emit('turn:accuse', { suspectId, weaponId, roomId });
  });
  wrap.appendChild(btn);
  return wrap;
}

function renderCards() {
  if (!privateState) return;
  if (!cardsRevealed) {
    peekCover.classList.remove('hidden');
    handList.classList.add('hidden');
    return;
  }
  peekCover.classList.add('hidden');
  handList.classList.remove('hidden');
  handList.innerHTML = '';

  for (const card of privateState.hand) {
    const div = document.createElement('div');
    div.className = 'hand-card-item';
    div.innerHTML = `
      <div>
        <div class="hand-cat">${card.category}</div>
        <div class="hand-name">${escapeHtml(card.name)}</div>
      </div>
    `;
    handList.appendChild(div);
  }
  const hint = document.createElement('div');
  hint.className = 'peek-hint-bottom';
  hint.textContent = 'Tap anywhere here to hide your cards again';
  handList.appendChild(hint);
}

// --- Strictly Manual Clue Sheet (keyed by gameId + playerId) ---
function getSheetKey(pub, priv) {
  return `cluedo_sheet_${pub.gameId || pub.roomCode}_${priv.playerId}`;
}

function loadSheetMarks(pub, priv) {
  try {
    return JSON.parse(localStorage.getItem(getSheetKey(pub, priv)) || '{}');
  } catch {
    return {};
  }
}

function saveSheetMarks(pub, priv, marks) {
  localStorage.setItem(getSheetKey(pub, priv), JSON.stringify(marks));
}

function renderClueSheet(pub, priv) {
  const marks = loadSheetMarks(pub, priv);
  const players = pub.players;
  const suspectsById = Object.fromEntries(pub.suspects.map((s) => [s.id, s]));

  let html = '<thead><tr><th class="row-label">Card</th>';
  for (const p of players) {
    const sus = suspectsById[p.suspectId];
    html += `<th title="${escapeHtml(p.name)}"><span style="color:${sus.color}">●</span> ${sus.short}</th>`;
  }
  html += '</tr></thead><tbody>';

  const sections = [
    { label: 'SUSPECTS', items: pub.suspects },
    { label: 'WEAPONS', items: pub.weapons },
    { label: 'ROOMS', items: pub.rooms },
  ];

  for (const sec of sections) {
    html += `<tr class="cat-row"><td colspan="${players.length + 1}">${sec.label}</td></tr>`;
    for (const item of sec.items) {
      html += `<tr><td class="row-label">${escapeHtml(item.name)}</td>`;
      for (const p of players) {
        const key = `${item.id}:${p.id}`;
        const mark = marks[key] || '';
        const cls = MARK_CLASSES[mark] || '';
        html += `<td class="sheet-cell ${cls}" data-key="${key}">${mark}</td>`;
      }
      html += '</tr>';
    }
  }
  html += '</tbody>';
  clueSheetTable.innerHTML = html;

  clueSheetTable.querySelectorAll('.sheet-cell').forEach((td) => {
    td.addEventListener('click', () => {
      const key = td.dataset.key;
      const cur = marks[key] || '';
      const next = MARK_CYCLE[(MARK_CYCLE.indexOf(cur) + 1) % MARK_CYCLE.length];
      marks[key] = next;
      saveSheetMarks(pub, priv, marks);
      td.textContent = next;
      td.className = `sheet-cell ${MARK_CLASSES[next] || ''}`;
    });
  });
}

// --- Private Modals ---
function showDisproveModal({ suggesterId, suggestion, matchingCards }) {
  const sugPlayer = publicState?.players.find((p) => p.id === suggesterId);
  const susName = publicState?.suspects.find((s) => s.id === suggestion.suspectId)?.name || suggestion.suspectId;
  const wpnName = publicState?.weapons.find((w) => w.id === suggestion.weaponId)?.name || suggestion.weaponId;
  const rmName = publicState?.rooms.find((r) => r.id === suggestion.roomId)?.name || suggestion.roomId;

  disproveDesc.textContent = `${sugPlayer?.name || 'A player'} suggested ${susName} with the ${wpnName} in the ${rmName}. Pick 1 card to show privately:`;
  disproveChoices.innerHTML = '';
  for (const card of matchingCards) {
    const btn = makeBtn(`${card.name} (${card.category})`, 'btn btn-primary btn-block', () => {
      modalDisprove.classList.add('hidden');
      socket.emit('disprove:choose', { cardId: card.id });
    });
    disproveChoices.appendChild(btn);
  }
  modalDisprove.classList.remove('hidden');
}

function showRevealModal({ disproverId, card }) {
  const dispPlayer = publicState?.players.find((p) => p.id === disproverId);
  revealTitle.textContent = `${dispPlayer?.name || 'A player'} showed you:`;
  revealCardCat.textContent = card.category.toUpperCase();
  revealCardName.textContent = card.name;
  modalReveal.classList.remove('hidden');
}

function showEliminatedModal(solution) {
  if (!publicState || !solution) return;
  const sus = publicState.suspects.find((s) => s.id === solution.suspectId)?.name || solution.suspectId;
  const wpn = publicState.weapons.find((w) => w.id === solution.weaponId)?.name || solution.weaponId;
  const rm = publicState.rooms.find((r) => r.id === solution.roomId)?.name || solution.roomId;
  elimSolution.innerHTML = `
    <div class="hand-card-item"><span class="hand-cat">SUSPECT</span><span class="hand-name">${escapeHtml(sus)}</span></div>
    <div class="hand-card-item"><span class="hand-cat">WEAPON</span><span class="hand-name">${escapeHtml(wpn)}</span></div>
    <div class="hand-card-item"><span class="hand-cat">ROOM</span><span class="hand-name">${escapeHtml(rm)}</span></div>
  `;
  modalEliminated.classList.remove('hidden');
}

function makeBtn(label, className, onClick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = className;
  b.textContent = label;
  b.addEventListener('click', onClick);
  return b;
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}
