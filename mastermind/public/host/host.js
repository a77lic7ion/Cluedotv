/* Mastermind TV — Host (1972 Invicta wooden board) */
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
  const STORE = { room: 'mastermind_host_room', token: 'mastermind_host_token' };

  const $ = (id) => document.getElementById(id);
  const socket = io();
  let publicState = null;
  let botBusy = false;
  let toastTimer = null;

  $('hub-link').href = 'http://' + location.hostname + ':8795/games/';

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
  function holeHtml(pegId) {
    return `<div class="hole" aria-label="${pegId ? BY_ID[pegId].name + ' peg' : 'Empty peg hole'}">${pegId ? pegHtml(pegId) : ''}</div>`;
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
    const s = (publicState && publicState.seats || []).find((p) => p.seat === seat);
    return s ? s.name : 'Seat ' + seat;
  }
  function rulesHtml() {
    const turns = publicState ? publicState.settings.turnsPerGame : 10;
    const games = publicState ? publicState.settings.gamesPerMatch : 4;
    return `
      <ul>
        <li>The <strong>codemaker</strong> hides a code of <strong>4 pegs</strong> from 6 colours (R, B, G, Y, K, W — red, blue, green, yellow, black, white). Colours may repeat. There are no blanks.</li>
        <li>The <strong>codebreaker</strong> has <strong>${turns} guesses</strong> to break the code. The server computes feedback automatically.</li>
        <li><strong>Black pin</strong> = right colour, right place. <strong>White pin</strong> = right colour, wrong place. Duplicates in a guess only count as many times as they appear in the code.</li>
        <li>Break the code to win the game. Fail and the codemaker wins it and the shield lifts to reveal the code.</li>
        <li><strong>Scoring:</strong> the codemaker gets 1 point per guess, plus 1 extra if the code is not broken. Roles swap each game. Most points after <strong>${games} games</strong> wins the match; equal points is a draw.</li>
        <li>Extra phones join as spectators and see the public board only.</li>
      </ul>
      <div class="example"><strong>Worked duplicate example:</strong> code <strong>red-red-blue-blue</strong>, guess <strong>red-red-red-blue</strong> earns <strong>3 black pins and 0 white</strong> — the third red earns nothing because the code has only two reds.</div>`;
  }

  function setJoinInfo(info) {
    localStorage.setItem(STORE.room, info.roomCode);
    localStorage.setItem(STORE.token, info.hostToken);
    $('room-code').textContent = info.roomCode;
    $('join-url').textContent = info.joinUrl;
    const qr = $('qr-box');
    qr.innerHTML = '';
    if (info.qrDataUrl) {
      const img = document.createElement('img');
      img.src = info.qrDataUrl;
      img.alt = 'QR code to join on your phone';
      qr.appendChild(img);
    } else qr.innerHTML = '<span class="muted">QR unavailable</span>';
  }

  function renderLobby(s) {
    $('lobby').classList.remove('hidden');
    $('game').classList.add('hidden');
    $('speed-btn').textContent = 'Speed: ' + s.speed;
    $('room-code').textContent = s.roomCode;

    document.querySelectorAll('#games-seg button').forEach((b) =>
      b.classList.toggle('active', Number(b.dataset.games) === s.settings.gamesPerMatch));
    document.querySelectorAll('#turns-seg button').forEach((b) =>
      b.classList.toggle('active', Number(b.dataset.turns) === s.settings.turnsPerGame));
    $('flip-seat').textContent = 'Seat ' + s.settings.firstCodemakerSeat;

    const seatHtml = ['A', 'B'].map((seat) => {
      const p = s.seats.find((x) => x.seat === seat);
      return `<div class="seat-card${p ? ' filled' : ''}">
        <div class="seat-head"><span class="seat-letter">SEAT ${seat}</span>
          ${p ? (p.isBot ? '<span class="badge bot">Bot</span>' : '<span class="badge">Human</span>') : ''}</div>
        <div class="${p ? 'seat-name' : 'seat-empty'}">${p ? esc(p.name) : 'Empty — join on phone'}</div>
        ${p && p.isBot
          ? `<button type="button" class="btn btn-small" data-remove-bot="${esc(p.playerId)}" ${botBusy ? 'disabled' : ''}>Remove bot</button>`
          : (!p ? `<button type="button" class="btn btn-small" id="add-bot-${seat}" ${botBusy ? 'disabled' : ''}>🤖 + Add PC Bot</button>` : '')}
      </div>`;
    }).join('');
    $('seats').innerHTML = seatHtml;
    $('spectators').textContent = s.spectators.length
      ? 'Spectators: ' + s.spectators.map((x) => x.name).join(', ')
      : '';

    const ready = s.seats.length >= 2;
    $('start-btn').disabled = !ready;
    $('start-hint').textContent = ready
      ? `Ready · ${s.settings.gamesPerMatch} games × ${s.settings.turnsPerGame} guesses · first codemaker Seat ${s.settings.firstCodemakerSeat}`
      : 'Need two players (humans or bots) to start.';
  }

  function renderBoard(s) {
    const g = s.game || {};
    const m = s.match || {};
    const turns = g.turnsPerGame || s.settings.turnsPerGame || 10;
    const guesses = g.guesses || [];
    const activeRow = s.phase === 'GUESSING' && g.guessesUsed < turns ? g.guessesUsed + 1 : -1;
    const revealed = s.phase === 'ROUND_OVER' || s.phase === 'MATCH_OVER';
    const codeName = (seat) => seat === g.codemakerSeat ? 'Codemaker' : seat === g.breakerSeat ? 'Codebreaker' : '';

    $('score-strip').innerHTML = ['A', 'B'].map((seat) => {
      const p = s.seats.find((x) => x.seat === seat);
      return `<div class="score${g.activeSeat === seat ? ' active' : ''}">
        <div class="nm">${p ? esc(p.name) + (p.isBot ? ' [BOT]' : '') : 'Seat ' + seat}</div>
        <div class="role">${codeName(seat)}</div>
        <div class="pt">${m.scores && m.scores[seat] || 0}</div>
      </div>`;
    }).join('');

    if (s.phase === 'CODE_SETTING') {
      $('turn-label').textContent = `Game ${g.number} of ${g.gamesPerMatch} · Code setting`;
      $('status-msg').textContent = `${seatName(g.codemakerSeat)} is setting the secret code on their phone. The shield stays closed.`;
      $('status-left').textContent = 'Waiting for the codemaker';
    } else if (s.phase === 'GUESSING') {
      $('turn-label').textContent = `Game ${g.number} of ${g.gamesPerMatch} · Guess ${Math.min(g.guessesUsed + 1, turns)} of ${turns}`;
      $('status-msg').textContent = `${seatName(g.breakerSeat)} is breaking ${seatName(g.codemakerSeat)}'s code on their phone.`;
      $('status-left').textContent = `${Math.max(0, turns - g.guessesUsed)} guesses remaining`;
    } else if (s.phase === 'ROUND_OVER') {
      const lr = s.lastRound || {};
      $('turn-label').textContent = `Game ${g.number} of ${g.gamesPerMatch} · ${lr.breakerWon ? 'Code broken!' : 'Code not broken'}`;
      $('status-msg').textContent = `${seatName(g.codemakerSeat)} scores +${lr.pointsAwarded ?? '?'} point${lr.pointsAwarded === 1 ? '' : 's'}. ${lr.breakerWon ? 'Cracked in ' + g.guessesUsed + ' guesses.' : 'The code held for all ' + turns + ' guesses.'}`;
      $('status-left').textContent = 'Roles swap next game';
    } else if (s.phase === 'MATCH_OVER') {
      const winner = m.winnerSeat ? seatName(m.winnerSeat) : null;
      $('turn-label').textContent = 'Match over';
      $('status-msg').textContent = winner ? `${winner} wins the match!` : "It's a draw!";
      $('status-left').textContent = ['A', 'B'].map((seat) =>
        `${seatName(seat)} ${m.scores && m.scores[seat] || 0}`).join(' · ');
    }

    const shield = $('shield');
    shield.classList.toggle('revealed', revealed);
    $('shield-lid').textContent = revealed ? 'Code revealed' : 'Code hidden';
    const secret = revealed ? ((s.lastRound && s.lastRound.secretCode) || g.revealedCode || []) : [];
    $('secret-row').innerHTML = Array.from({ length: 4 }, (_, i) => holeHtml(secret[i] || null)).join('');

    const rowsHtml = [];
    for (let n = turns; n >= 1; n--) {
      const played = guesses[n - 1];
      const isActive = n === activeRow;
      rowsHtml.push(`<div class="mrow${played ? ' done' : ''}${isActive ? ' active' : ''}">
        <div class="rnum">${n}</div>
        <div class="slots">${Array.from({ length: 4 }, (_, i) => holeHtml(played ? played.pegs[i] : (isActive ? null : null))).join('')}</div>
        <div class="keys">${keyHolesHtml(played ? played.exact : 0, played ? played.colourOnly : 0)}</div>
      </div>`);
    }
    $('rows').innerHTML = rowsHtml.join('');
    $('tray-pegs').innerHTML = COLOURS.map((c) =>
      `<button type="button" class="pegbtn peg ${c.id}" disabled title="${c.name}">${c.initial}</button>`).join('');

    if (s.phase === 'MATCH_OVER') {
      const historyHtml = `<table class="breakdown"><thead><tr><th>Game</th><th>Codemaker</th><th>Result</th><th>Guesses</th><th>Points</th></tr></thead>
        <tbody>${(m.history || []).map((h) => `<tr><td>${h.game}</td><td>${esc(seatName(h.codemakerSeat))}</td>
          <td>${h.breakerWon ? 'Broken' : 'Not broken'}</td><td>${h.guessesUsed}</td><td class="gold">+${h.pointsAwarded}</td></tr>`).join('')}</tbody></table>`;
      $('under-board').innerHTML = `Final scores — ${['A', 'B'].map((seat) => `${esc(seatName(seat))}: <strong class="gold">${m.scores && m.scores[seat] || 0}</strong>`).join(' · ')}<br>${historyHtml}<br>Host controls the rematch with “End Game / New Game”.`;
    } else {
      $('under-board').innerHTML = `Row ${turns} at the top, row 1 at the bottom — just like the real board.<br>On the TV the tray is display-only; each phone has the interactive peg tray.`;
    }
  }

  function renderGame(s) {
    $('lobby').classList.add('hidden');
    $('game').classList.remove('hidden');
    $('speed-btn').textContent = 'Speed: ' + s.speed;
    renderBoard(s);
  }

  function render() {
    if (!publicState) return;
    if (publicState.phase === 'LOBBY') renderLobby(publicState);
    else renderGame(publicState);
    $('rules-body').innerHTML = rulesHtml();
  }

  socket.on('connect', () => {
    const room = localStorage.getItem(STORE.room);
    const token = localStorage.getItem(STORE.token);
    if (room && token) socket.emit('host:resume', { roomCode: room, hostToken: token });
    else socket.emit('host:create_room');
  });
  socket.on('host:room_created', (info) => { setJoinInfo(info); toast('Room ' + info.roomCode + ' ready'); });
  socket.on('state:public', (s) => { publicState = s; render(); });
  socket.on('error', (err) => {
    toast((err && err.message) || 'Action rejected');
    botBusy = false;
    if (publicState) render();
  });

  function addBot() {
    if (botBusy) return;
    botBusy = true;
    render();
    socket.emit('host:add_bot');
    setTimeout(() => { botBusy = false; if (publicState) render(); }, 350);
  }
  $('seats').addEventListener('click', (e) => {
    const remove = e.target.closest('[data-remove-bot]');
    if (remove && !botBusy) {
      botBusy = true;
      socket.emit('host:remove_bot', { playerId: remove.dataset.removeBot });
      setTimeout(() => { botBusy = false; if (publicState) render(); }, 350);
      return;
    }
    if (e.target.closest('[id^="add-bot-"]')) addBot();
  });
  $('games-seg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-games]');
    if (b) socket.emit('host:set_settings', { gamesPerMatch: Number(b.dataset.games) });
  });
  $('turns-seg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-turns]');
    if (b) socket.emit('host:set_settings', { turnsPerGame: Number(b.dataset.turns) });
  });
  $('flip-seat').addEventListener('click', () => {
    const current = publicState ? publicState.settings.firstCodemakerSeat : 'A';
    socket.emit('host:set_settings', { firstCodemakerSeat: current === 'A' ? 'B' : 'A' });
  });
  $('speed-btn').addEventListener('click', () => {
    const current = publicState ? publicState.speed : 2;
    socket.emit('host:set_speed', { speed: current >= 3 ? 1 : current + 1 });
  });
  $('start-btn').addEventListener('click', () => socket.emit('game:start'));
  $('new-room-btn').addEventListener('click', () => {
    localStorage.removeItem(STORE.room);
    localStorage.removeItem(STORE.token);
    socket.emit('host:create_room');
  });
  $('rules-btn').addEventListener('click', () => $('rules-overlay').classList.remove('hidden'));
  $('rules-close').addEventListener('click', () => $('rules-overlay').classList.add('hidden'));
  $('reset-btn').addEventListener('click', () => $('confirm-overlay').classList.remove('hidden'));
  $('cancel-reset').addEventListener('click', () => $('confirm-overlay').classList.add('hidden'));
  $('confirm-reset').addEventListener('click', () => {
    $('confirm-overlay').classList.add('hidden');
    socket.emit('game:reset');
  });
})();
