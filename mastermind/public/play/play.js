/* Mastermind TV — Phone controller (1972 Invicta wooden board) */
(() => {
  'use strict';

  const COLOURS = [
    { id: 'red', name: 'Red', initial: 'R' },
    { id: 'blue', name: 'Blue', initial: 'B' },
    { id: 'green', name: 'Green', initial: 'G' },
    { id: 'yellow', name: 'Yellow', initial: 'Y' },
    { id: 'black', name: 'Black', initial: 'K' },
    { id: 'white', name: 'White', initial: 'W' },
  ];
  const BY_ID = Object.fromEntries(COLOURS.map((c) => [c.id, c]));
  const STORE = { room: 'mastermind_player_room', token: 'mastermind_player_token', name: 'mastermind_player_name' };
  const PHASES = { LOBBY: 'LOBBY', CODE_SETTING: 'CODE_SETTING', GUESSING: 'GUESSING', ROUND_OVER: 'ROUND_OVER', MATCH_OVER: 'MATCH_OVER' };

  const $ = (id) => document.getElementById(id);
  const socket = io();
  let publicState = null;
  let privateState = null;
  let joinInfo = null;
  let builder = [null, null, null, null];
  let builderMode = null; // 'code' | 'guess'
  let toastTimer = null;

  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function pegHtml(id) {
    const c = BY_ID[id];
    return c ? `<div class="peg ${c.id}" title="${c.name}">${c.initial}</div>` : '';
  }
  function holeHtml(pegId, clickableIndex = null) {
    const attr = clickableIndex === null ? '' : ` data-slot="${clickableIndex}"`;
    const cls = 'hole' + (clickableIndex !== null ? ' clickable' : '');
    const label = pegId ? BY_ID[pegId].name + ' peg' : 'Empty peg hole';
    return `<button type="button" class="${cls}"${attr} aria-label="${label}">${pegId ? pegHtml(pegId) : ''}</button>`;
  }
  function keyHolesHtml(exact, colourOnly) {
    const total = exact + colourOnly;
    return Array.from({ length: 4 }, (_, i) => {
      let cls = 'khole';
      if (i < exact) cls += ' keypeg exact';
      else if (i < total) cls += ' keypeg colour';
      return `<div class="${cls}"></div>`;
    }).join('');
  }
  function seatName(seat) {
    const p = (publicState && publicState.seats || []).find((x) => x.seat === seat);
    return p ? p.name : 'Seat ' + seat;
  }
  function mySeat() { return joinInfo && joinInfo.seat; }
  function myRole() {
    if (!joinInfo || !joinInfo.seat || !publicState) return 'spectator';
    if (publicState.phase === PHASES.LOBBY) return 'player';
    if (!publicState.game) return 'spectator';
    const cm = publicState.game.codemakerSeat;
    const br = publicState.game.breakerSeat;
    if (joinInfo.seat === cm) return 'codemaker';
    if (joinInfo.seat === br) return 'codebreaker';
    return 'spectator';
  }
  function rulesHtml() {
    const turns = publicState ? publicState.settings.turnsPerGame : 10;
    const games = publicState ? publicState.settings.gamesPerMatch : 4;
    return `
      <ul>
        <li>The <strong>codemaker</strong> hides a code of <strong>4 pegs</strong> from 6 colours (R, B, G, Y, K, W — red, blue, green, yellow, black, white). Colours may repeat. There are no blanks.</li>
        <li>The <strong>codebreaker</strong> has <strong>${turns} guesses</strong> to break the code. The server computes feedback automatically.</li>
        <li><strong>Black pin</strong> = right colour, right place. <strong>White pin</strong> = right colour, wrong place. Duplicates only count as many times as they appear in the code.</li>
        <li>Break the code to win the game. Fail and the codemaker wins it and the shield lifts to reveal the code.</li>
        <li><strong>Scoring:</strong> the codemaker gets 1 point per guess, plus 1 extra if the code is not broken. Roles swap each game. Most points after <strong>${games} games</strong> wins the match; equal points is a draw.</li>
      </ul>
      <div class="example"><strong>Worked duplicate example:</strong> code <strong>red-red-blue-blue</strong>, guess <strong>red-red-red-blue</strong> earns <strong>3 black pins and 0 white</strong> — the third red earns nothing because the code has only two reds.</div>`;
  }

  function render() {
    if (!publicState) return;
    const s = publicState;
    const p = privateState || {};
    const g = s.game || {};
    const m = s.match || {};
    const role = myRole();
    const turns = g.turnsPerGame || s.settings.turnsPerGame || 10;
    const guesses = g.guesses || [];
    const revealed = s.phase === PHASES.ROUND_OVER || s.phase === PHASES.MATCH_OVER;
    const isCodeSetter = s.phase === PHASES.CODE_SETTING && role === 'codemaker' && mySeat() === g.codemakerSeat;
    const isGuesser = s.phase === PHASES.GUESSING && role === 'codebreaker' && mySeat() === g.breakerSeat;
    const canEdit = isCodeSetter || isGuesser;
    const mode = isCodeSetter ? 'code' : isGuesser ? 'guess' : null;

    if (mode !== builderMode) {
      builder = [null, null, null, null];
      builderMode = mode;
    }

    $('room-badge').textContent = s.roomCode;
    $('rules-body').innerHTML = rulesHtml();
    const myName = joinInfo && joinInfo.name;
    $('foot-role').textContent = myName ? `${myName} · ${role.toUpperCase()}${mySeat() ? ' · Seat ' + mySeat() : ''}` : '';
    $('foot-scores').textContent = ['A', 'B'].map((seat) =>
      `${seatName(seat)} ${m.scores && m.scores[seat] || 0}`).join('  ·  ');

    // Status banner
    let banner = '';
    if (s.phase === PHASES.LOBBY) {
      banner = `Lobby · Room ${s.roomCode}<span class="small">Waiting for the host to start the match</span>`;
    } else if (s.phase === PHASES.CODE_SETTING) {
      banner = isCodeSetter
        ? 'Set your secret code<span class="small">Tap 4 pegs from the tray · duplicates allowed</span>'
        : `Waiting for ${esc(seatName(g.codemakerSeat))} to set the code<span class="small">Game ${g.number} of ${g.gamesPerMatch}</span>`;
    } else if (s.phase === PHASES.GUESSING) {
      banner = isGuesser
        ? `Guess ${Math.min(g.guessesUsed + 1, turns)} of ${turns}<span class="small">Break ${esc(seatName(g.codemakerSeat))}'s code</span>`
        : `${esc(seatName(g.breakerSeat))} is guessing…<span class="small">Guess ${Math.min(g.guessesUsed + 1, turns)} of ${turns} · feedback is automatic</span>`;
    } else if (s.phase === PHASES.ROUND_OVER) {
      const lr = s.lastRound || {};
      banner = `Game ${g.number} of ${g.gamesPerMatch} · ${lr.breakerWon ? 'Code broken!' : 'Code not broken'}<span class="small">${esc(seatName(g.codemakerSeat))} scores +${lr.pointsAwarded ?? '?'} · roles swap next game</span>`;
    } else if (s.phase === PHASES.MATCH_OVER) {
      const winner = m.winnerSeat ? seatName(m.winnerSeat) : null;
      banner = `${winner ? esc(winner) + ' wins the match!' : "It's a draw!"}<span class="small">The host controls the rematch</span>`;
    }
    $('status-banner').innerHTML = banner;

    // Shield
    const secret = revealed ? ((s.lastRound && s.lastRound.secretCode) || g.revealedCode || []) : [];
    $('shield').classList.toggle('revealed', revealed);
    $('shield-lid').textContent = revealed ? 'Code revealed' : 'Code hidden';
    $('secret-row').innerHTML = Array.from({ length: 4 }, (_, i) => holeHtml(secret[i] || null)).join('');
    const mySecret = role === 'codemaker' && p.secretCode && !revealed ? p.secretCode : null;
    const caption = $('secret-caption');
    caption.classList.toggle('hidden', !mySecret);
    if (mySecret) caption.textContent = 'Your hidden code: ' + mySecret.map((id) => BY_ID[id] ? BY_ID[id].initial : '?').join(' · ');

    // Board rows
    const activeRow = canEdit ? (isCodeSetter ? 1 : g.guessesUsed + 1) : -1;
    const rowsHtml = [];
    for (let n = turns; n >= 1; n--) {
      const played = guesses[n - 1];
      const isActive = n === activeRow;
      const slots = Array.from({ length: 4 }, (_, i) => {
        const pegId = played ? played.pegs[i] : (isActive ? builder[i] : null);
        return holeHtml(pegId, isActive && pegId ? i : null);
      }).join('');
      rowsHtml.push(`<div class="mrow${played ? ' done' : ''}${isActive ? ' active' : ''}">
        <div class="rnum">${n}</div>
        <div class="slots">${slots}</div>
        <div class="keys">${keyHolesHtml(played ? played.exact : 0, played ? played.colourOnly : 0)}</div>
      </div>`);
    }
    $('rows').innerHTML = rowsHtml.join('');

    // Tray and controls
    $('tray-label').textContent = isCodeSetter ? 'Peg tray · tap to set your code'
      : isGuesser ? 'Peg tray · tap to build your guess'
      : revealed ? 'Peg tray · code revealed'
      : 'Peg tray · read-only';
    $('tray-pegs').innerHTML = COLOURS.map((c) =>
      `<button type="button" class="pegbtn peg ${c.id}" data-colour="${c.id}" ${canEdit ? '' : 'disabled'} title="${c.name}">${c.initial}</button>`).join('');
    const check = $('check-btn');
    check.textContent = isCodeSetter ? 'Set code' : 'Check guess';
    check.disabled = !canEdit || !builder.every(Boolean);
    $('clear-btn').disabled = !canEdit || builder.every((x) => x === null);
    $('random-btn').classList.toggle('hidden', !isCodeSetter);

    // Result box
    const result = $('result-box');
    if (s.phase === PHASES.MATCH_OVER) {
      const winner = m.winnerSeat ? seatName(m.winnerSeat) : null;
      result.classList.remove('hidden');
      result.innerHTML = `<h3>${winner ? esc(winner) + ' wins!' : "It's a draw!"}</h3>
        <p>${['A', 'B'].map((seat) => `${esc(seatName(seat))}: <strong>${m.scores && m.scores[seat] || 0}</strong>`).join(' · ')}</p>
        <table class="breakdown"><thead><tr><th>Game</th><th>Codemaker</th><th>Result</th><th>Pts</th></tr></thead>
        <tbody>${(m.history || []).map((h) => `<tr><td>${h.game}</td><td>${esc(seatName(h.codemakerSeat))}</td>
          <td>${h.breakerWon ? 'Broken' : 'Failed'}</td><td>+${h.pointsAwarded}</td></tr>`).join('')}</tbody></table>`;
    } else if (s.phase === PHASES.ROUND_OVER) {
      const lr = s.lastRound || {};
      result.classList.remove('hidden');
      result.innerHTML = `<h3>${lr.breakerWon ? 'Code cracked!' : 'The code held'}</h3>
        <p>${esc(seatName(g.codemakerSeat))} scored <strong>+${lr.pointsAwarded ?? '?'}</strong> point${lr.pointsAwarded === 1 ? '' : 's'}</p>`;
    } else {
      result.classList.add('hidden');
      result.innerHTML = '';
    }
  }

  function join(roomCode, name, token) {
    const payload = { roomCode: roomCode.toUpperCase().trim(), name };
    if (token) payload.sessionToken = token;
    socket.emit('player:join', payload);
  }

  socket.on('connect', () => {
    const room = localStorage.getItem(STORE.room);
    const token = localStorage.getItem(STORE.token);
    const name = localStorage.getItem(STORE.name);
    if (room && token) join(room, name || 'Player', token);
  });
  socket.on('player:joined', (info) => {
    joinInfo = info;
    localStorage.setItem(STORE.room, info.roomCode);
    localStorage.setItem(STORE.token, info.sessionToken);
    localStorage.setItem(STORE.name, info.name);
    $('join-screen').classList.add('hidden');
    $('app-screen').classList.remove('hidden');
    render();
    if (info.reconnected) toast('Reconnected to ' + info.roomCode);
  });
  socket.on('state:public', (s) => { publicState = s; render(); });
  socket.on('state:player', (s) => { privateState = s; render(); });
  socket.on('error', (err) => toast((err && err.message) || 'Action rejected'));

  $('join-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = $('code-input').value.trim().toUpperCase();
    const name = $('name-input').value.trim();
    if (!code || !name) return;
    localStorage.removeItem(STORE.token);
    join(code, name);
  });
  $('rules-btn').addEventListener('click', () => $('rules-overlay').classList.remove('hidden'));
  $('rules-close').addEventListener('click', () => $('rules-overlay').classList.add('hidden'));

  $('tray-pegs').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-colour]');
    if (!btn || btn.disabled || !builderMode) return;
    const idx = builder.indexOf(null);
    if (idx !== -1) builder[idx] = btn.dataset.colour;
    render();
  });
  $('rows').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-slot]');
    if (!btn || !builderMode) return;
    const idx = Number(btn.dataset.slot);
    if (builder[idx]) builder.fill(null, idx); // clears this slot and everything after it
    render();
  });
  $('clear-btn').addEventListener('click', () => {
    builder = [null, null, null, null];
    render();
  });
  $('random-btn').addEventListener('click', () => {
    builder = Array.from({ length: 4 }, () => COLOURS[Math.floor(Math.random() * COLOURS.length)].id);
    render();
  });
  $('check-btn').addEventListener('click', () => {
    if (!builderMode || !builder.every(Boolean)) return;
    const pegs = builder.slice();
    if (builderMode === 'code') socket.emit('code:set', pegs);
    else if (builderMode === 'guess') socket.emit('guess:submit', pegs);
    builder = [null, null, null, null];
  });
})();
