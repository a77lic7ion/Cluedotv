/* Interactive on-board Cluedo tutorial: drives the real host board as a scripted demo. */
const ANA = 'ana', BEN = 'ben', CARA = 'cara';

const PLAYERS = [
  { id: ANA, name: 'Ana', suspectId: 'scarlett', isBot: true, connected: true, isCurrentTurn: true, eliminated: false },
  { id: BEN, name: 'Ben', suspectId: 'mustard', isBot: true, connected: true, isCurrentTurn: false, eliminated: false },
  { id: CARA, name: 'Cara', suspectId: 'white', isBot: true, connected: true, isCurrentTurn: false, eliminated: false },
];

const INITIAL_WEAPONS = {
  candlestick: 'ballroom',
  dagger: 'kitchen',
  lead_piping: 'conservatory',
  revolver: 'hall',
  rope: 'study',
  spanner: 'dining_room',
};

export function createTutorial(data, api) {
  const { board, suspects, weapons, rooms, tutorialPaths } = data;
  const sus = (id) => suspects.find((x) => x.id === id)?.name || id;
  const wep = (id) => weapons.find((x) => x.id === id)?.name || id;
  const rm = (id) => rooms.find((x) => x.id === id)?.name || id;

  let stepIndex = 0;
  let state = null;
  let solved = false;
  let picked = null; // per-step interactive selection
  let autoTimer = null;

  const chip = (label, cls = '', tag = '') =>
    `<span class="tut-card-chip ${cls}">${tag ? `<span class="tag">${tag}</span>` : ''}${label}</span>`;
  const cardChip = (id, cat, extra = '') => {
    const name = cat === 'suspect' ? sus(id) : cat === 'weapon' ? wep(id) : rm(id);
    return chip(name, `${cat}${extra ? ' ' + extra : ''}`, cat);
  };

  function baseState(overrides = {}) {
    const suspectPositions = {};
    for (const s of suspects) suspectPositions[s.id] = { type: 'corridor', x: s.start.x, y: s.start.y };
    return {
      gameId: 'tutorial',
      speed: 2, // snappier pawn hops; speech never expires in tutorial mode
      phase: 'AWAIT_ACTION',
      board, suspects, weapons, rooms,
      players: PLAYERS,
      suspectPositions,
      weaponLocations: { ...INITIAL_WEAPONS },
      validMoves: [],
      dice: null,
      rollTotal: null,
      currentPlayerId: ANA,
      currentAction: { text: 'Interactive tutorial — the live game is paused while you learn.' },
      speech: [],
      disproveStatus: null,
      lastEvent: null,
      ...overrides,
    };
  }

  function speech(playerId, text, kind = 'thought', id = 1) {
    return [{ playerId, id, text, kind }];
  }

  function highlight(path) {
    return path.slice(1).map((p) => p.type === 'corridor'
      ? { type: 'corridor', x: p.x, y: p.y }
      : { type: 'room', roomId: p.roomId });
  }

  let seq = 0;
  const sp = (playerId, text, kind = 'thought') => speech(playerId, text, kind, ++seq);

  // --- Scripted steps: each one changes the real board as if a turn was played ---
  const STEPS = [
    {
      title: 'The secret envelope',
      desc: 'Before play, 3 of the 21 cards go unseen into the envelope — one suspect, one weapon, one room. Everyone else gets a private hand. Solve it with one correct accusation.',
      cards: () => `<span class="tut-row-label">Teaching peek (hidden in a real game)</span>` +
        cardChip('peacock', 'suspect', 'envelope') + cardChip('rope', 'weapon', 'envelope') + cardChip('library', 'room', 'envelope'),
      state: () => baseState(),
      interact: { type: 'button', label: 'Begin the example →' },
    },
    {
      title: 'Your private hand & clue sheet',
      desc: 'You are Ana, playing Miss Scarlett. With 3 players each gets 6 cards. On your phone’s Clue Sheet, put a ✓ beside every card in your own hand: a card you hold can never be in the envelope.',
      cards: () => `<span class="tut-row-label">Ana's 6 private cards</span>` +
        ['scarlett:suspect', 'revolver:weapon', 'kitchen:room', 'study:room', 'dagger:weapon', 'ballroom:room']
          .map((x) => { const [id, cat] = x.split(':'); return cardChip(id, cat, 'shown'); }).join(''),
      state: () => baseState(),
      interact: {
        type: 'choice',
        question: 'Which mark goes next to a card in your own hand?',
        options: [
          { label: '✓ check', correct: true, feedback: 'Right! You hold it, so it cannot be in the envelope.' },
          { label: '✗ cross', feedback: '✗ means you have seen or ruled the card out — not one you hold.' },
          { label: '? question', feedback: '? means still possible for the envelope.' },
        ],
      },
    },
    {
      title: 'Turn 1 · Ana rolls & moves',
      desc: 'Roll 2d6 and move your pawn the exact total along corridors and through doorways into a room. You may not revisit a room or cross the same corridor square twice.',
      cards: () => chip('Roll 2d6', '', 'action'),
      state: () => baseState(),
      interact: { type: 'button', label: '🎲 Roll 2d6 for Ana', do: s => {
        s.dice = [4, 4]; s.rollTotal = 8;
        s.validMoves = highlight(tutorialPaths.anaToLounge);
        s.suspectPositions.scarlett = { type: 'room', roomId: 'lounge' };
        s.speech = sp(ANA, "8 steps... into the Lounge I go!");
        s.currentAction = { text: 'Ana (Miss Scarlett) rolls 4 + 4 = 8 and moves into the Lounge.' };
        return { moveEv: { type: 'move', suspectId: 'scarlett', path: tutorialPaths.anaToLounge }, s };
      } },
    },
    {
      title: 'Turn 1 · Ana makes a suggestion',
      desc: 'In a room you may suggest a suspect, a weapon and that room. The named suspect’s pawn and the weapon token move into the room, then players clockwise are checked for a matching card.',
      cards: () => cardChip('lounge', 'room', 'shown') + chip('Current room', '', 'fixed'),
      state: () => {
        const s = baseState({
          dice: [4, 4], rollTotal: 8,
          suspectPositions: { ...baseState().suspectPositions, scarlett: { type: 'room', roomId: 'lounge' } },
          currentAction: { text: 'Ana is in the Lounge. Choose a suspect and a weapon to suggest.' },
        });
        return s;
      },
      interact: {
        type: 'picker',
        question: 'Pick who Ana suggests (in the Lounge):',
        groups: [
          { key: 'suspect', label: 'Suspect', options: ['mustard', 'white', 'plum'], chip: (id) => cardChip(id, 'suspect') },
          { key: 'weapon', label: 'Weapon', options: ['rope', 'revolver', 'dagger'], chip: (id) => cardChip(id, 'weapon') },
        ],
        expected: { suspect: 'mustard', weapon: 'rope' },
        submitLabel: 'Make the suggestion',
        hint: 'Try Colonel Mustard with the Rope — a classic double-bluff test.',
        do: (s) => {
          s.suspectPositions.mustard = { type: 'room', roomId: 'lounge' };
          s.weaponLocations.rope = 'lounge';
          s.phase = 'DISPROVING';
          s.disproveStatus = { disproverId: BEN };
          s.speech = sp(ANA, 'I suggest Colonel Mustard with the Rope in the Lounge!', 'suggestion');
          s.currentAction = { text: 'Ana suggests Colonel Mustard with the Rope in the Lounge. Waiting on Ben to show a card.' };
          return s;
        },
      },
    },
    {
      title: 'Turn 1 · Ben disproves privately',
      desc: 'Starting clockwise from Ana, the first player holding a matching card must show exactly ONE matching card — privately, to Ana only. Checking stops there, so Cara is not asked.',
      cards: () => chip('Ben holds:', '', 'ben') + cardChip('mustard', 'suspect') + cardChip('dining_room', 'room'),
      state: () => baseState({
        phase: 'DISPROVING',
        disproveStatus: { disproverId: BEN },
        suspectPositions: { ...baseState().suspectPositions, scarlett: { type: 'room', roomId: 'lounge' } },
        speech: sp(BEN, 'I can show you one of those!', 'disprove'),
        currentAction: { text: 'Ben shows 1 card privately to Ana. Checking stops — Cara is not asked.' },
      }),
      interact: {
        type: 'choice',
        question: 'Which card can Ben show to disprove the suggestion?',
        options: [
          { label: sus('mustard'), correct: true, feedback: 'Correct — Mustard matches! Ana marks ✗ next to Colonel Mustard: it is in Ben’s hand, not the envelope.' },
          { label: sus('white'), feedback: 'Ben does not hold Mrs. White.' },
          { label: rm('kitchen'), feedback: 'The suggested room is the Lounge, and Ben does not hold Kitchen.' },
        ],
      },
      afterCorrectCards: () => chip('Privately shown to Ana', '', 'private') + cardChip('mustard', 'suspect', 'shown') + chip('Ana marks ✗', '', 'clue'),
    },
    {
      title: 'Turn 2 · Ben rolls & moves',
      desc: 'Ana’s turn ends and play passes clockwise to Ben (Colonel Mustard). He rolls 3 + 5 = 8 and moves into the Dining Room.',
      cards: () => chip('Ben · Colonel Mustard', '', 'action'),
      state: () => baseState({
        dice: [4, 4], rollTotal: 8,
        currentPlayerId: BEN,
        players: PLAYERS.map((p) => ({ ...p, isCurrentTurn: p.id === BEN })),
        suspectPositions: { ...baseState().suspectPositions, scarlett: { type: 'room', roomId: 'lounge' } },
        currentAction: { text: 'Ben (Colonel Mustard) is up next.' },
      }),
      interact: { type: 'button', label: '🎲 Roll 2d6 for Ben', do: (s) => {
        s.dice = [3, 5]; s.rollTotal = 8;
        s.validMoves = highlight(tutorialPaths.benToDiningRoom);
        s.suspectPositions.mustard = { type: 'room', roomId: 'dining_room' };
        s.speech = sp(BEN, '8 steps... into the Dining Room I go!');
        s.currentAction = { text: 'Ben (Colonel Mustard) rolls 3 + 5 = 8 and enters the Dining Room.' };
        return { moveEv: { type: 'move', suspectId: 'mustard', path: tutorialPaths.benToDiningRoom }, s };
      } },
    },
    {
      title: 'Turn 2 · Ben suggests',
      desc: 'Now in the Dining Room, Ben suggests Miss Scarlett with the Rope in the Dining Room. Checking starts clockwise with Cara.',
      cards: () => cardChip('dining_room', 'room', 'shown'),
      state: () => {
        const pos = baseState().suspectPositions;
        pos.scarlett = { type: 'room', roomId: 'lounge' };
        pos.mustard = { type: 'room', roomId: 'dining_room' };
        return baseState({
          dice: [3, 5], rollTotal: 8,
          currentPlayerId: BEN,
          players: PLAYERS.map((p) => ({ ...p, isCurrentTurn: p.id === BEN })),
          suspectPositions: pos,
          currentAction: { text: 'Ben is in the Dining Room.' },
        });
      },
      interact: { type: 'button', label: 'Make Ben’s suggestion', do: (s) => {
        s.suspectPositions.scarlett = { type: 'room', roomId: 'dining_room' };
        s.weaponLocations.rope = 'dining_room';
        s.phase = 'DISPROVING';
        s.disproveStatus = { disproverId: CARA };
        s.speech = sp(BEN, 'I suggest Miss Scarlett with the Rope in the Dining Room!', 'suggestion');
        s.currentAction = { text: 'Ben suggests Miss Scarlett with the Rope in the Dining Room. Waiting on Cara.' };
        return s;
      } },
    },
    {
      title: 'Turn 2 · Pass, then disprove',
      desc: 'Cara holds none of those three cards, so she passes and checking moves on to Ana. Ana holds Miss Scarlett and shows it privately to Ben. Eliminated players still disprove; a disconnected player makes the game wait.',
      cards: () => chip('Cara holds:', '', 'cara') +
        ['white:suspect', 'lead_piping:weapon', 'lounge:room', 'billiard_room:room', 'green:suspect', 'plum:suspect']
          .map((x) => { const [id, cat] = x.split(':'); return cardChip(id, cat); }).join(''),
      state: () => {
        const pos = baseState().suspectPositions;
        pos.scarlett = { type: 'room', roomId: 'dining_room' };
        pos.mustard = { type: 'room', roomId: 'dining_room' };
        return baseState({
          phase: 'DISPROVING',
          disproveStatus: { disproverId: CARA },
          currentPlayerId: BEN,
          players: PLAYERS.map((p) => ({ ...p, isCurrentTurn: p.id === BEN })),
          suspectPositions: pos,
          weaponLocations: { ...INITIAL_WEAPONS, rope: 'dining_room' },
          speech: sp(CARA, 'Nothing for me...', 'thought'),
          currentAction: { text: 'Cara has no matching card — she passes. Checking moves on to Ana.' },
        });
      },
      interact: {
        type: 'choice',
        question: 'Cara has no matching card. What happens?',
        options: [
          { label: 'Cara passes; Ana shows 1 card', correct: true, feedback: 'Exactly — Ana shows Miss Scarlett privately to Ben, and checking stops.' },
          { label: 'Cara must show a card anyway', feedback: 'No — only a player holding one of the suggested cards must show one.' },
        ],
      },
      afterCorrectState: (s) => {
        s.phase = 'POST_SUGGEST';
        s.disproveStatus = null;
        s.speech = [
          { playerId: CARA, id: ++seq, text: 'Nothing for me...', kind: 'thought' },
          { playerId: ANA, id: ++seq, text: 'I can show you one of those!', kind: 'disprove' },
        ];
        s.currentAction = { text: 'Cara passes. Ana shows Miss Scarlett privately to Ben. Ben’s turn ends.' };
        return s;
      },
      afterCorrectCards: () => chip('Privately shown to Ben', '', 'private') + cardChip('scarlett', 'suspect', 'shown'),
    },
    {
      title: 'Turn 3+ · Narrow it down',
      desc: 'Every turn adds evidence: cards in your hand (✓), cards shown to you (✗), and suggestions nobody could disprove (?). After several more turns like these, Cara has crossed off every card except three.',
      cards: () => `<span class="tut-row-label">The three cards left uncrossed on Cara's sheet</span>` +
        cardChip('peacock', 'suspect', 'envelope') + cardChip('rope', 'weapon', 'envelope') + cardChip('library', 'room', 'envelope'),
      state: () => {
        const pos = baseState().suspectPositions;
        pos.scarlett = { type: 'room', roomId: 'dining_room' };
        pos.mustard = { type: 'room', roomId: 'dining_room' };
        pos.white = { type: 'room', roomId: 'ballroom' };
        return baseState({
          phase: 'MAY_SUGGEST',
          currentPlayerId: CARA,
          players: PLAYERS.map((p) => ({ ...p, isCurrentTurn: p.id === CARA })),
          suspectPositions: pos,
          weaponLocations: { ...INITIAL_WEAPONS, rope: 'dining_room' },
          currentAction: { text: 'Cara (Mrs. White) has narrowed the case down to three cards.' },
        });
      },
      interact: { type: 'button', label: '🎯 Make the accusation →' },
    },
    {
      title: 'Accuse & close the case',
      desc: 'Pick all three cards for your accusation. Correct wins the game immediately; wrong eliminates you, privately shows you the envelope, and leaves you disproving for the rest of the match.',
      cards: () => `<span class="tut-row-label">Cara's deduction</span>` +
        cardChip('peacock', 'suspect', 'envelope') + cardChip('rope', 'weapon', 'envelope') + cardChip('library', 'room', 'envelope'),
      state: () => {
        const pos = baseState().suspectPositions;
        pos.scarlett = { type: 'room', roomId: 'dining_room' };
        pos.mustard = { type: 'room', roomId: 'dining_room' };
        pos.white = { type: 'room', roomId: 'ballroom' };
        return baseState({
          phase: 'MAY_SUGGEST',
          currentPlayerId: CARA,
          players: PLAYERS.map((p) => ({ ...p, isCurrentTurn: p.id === CARA })),
          suspectPositions: pos,
          weaponLocations: { ...INITIAL_WEAPONS, rope: 'dining_room' },
          currentAction: { text: 'Cara is ready to accuse.' },
        });
      },
      interact: {
        type: 'picker',
        question: 'What is the answer?',
        groups: [
          { key: 'suspect', label: 'Suspect', options: ['white', 'peacock', 'plum'], chip: (id) => cardChip(id, 'suspect') },
          { key: 'weapon', label: 'Weapon', options: ['rope', 'revolver', 'dagger'], chip: (id) => cardChip(id, 'weapon') },
          { key: 'room', label: 'Room', options: ['library', 'lounge', 'kitchen'], chip: (id) => cardChip(id, 'room') },
        ],
        expected: { suspect: 'peacock', weapon: 'rope', room: 'library' },
        submitLabel: 'Accuse!',
        hint: 'Look at the three gold envelope cards above.',
        do: (s) => {
          s.phase = 'GAME_OVER';
          s.speech = sp(CARA, 'I accuse Mrs. Peacock, with the Rope, in the Library!', 'accusation');
          s.currentAction = { text: 'CORRECT — Cara wins! The case is closed.' };
          return { s, spotlight: { playerId: CARA, suspectId: 'peacock', weaponId: 'rope', roomId: 'library', correct: true } };
        },
      },
      finish: true,
    },
  ];

  // --- Dock UI ---
  function ensureDock() {
    let dock = document.getElementById('tutorial-dock');
    if (dock) return dock;
    const stage = document.querySelector('.board-stage');
    dock = document.createElement('div');
    dock.id = 'tutorial-dock';
    dock.className = 'tut-dock hidden';
    dock.innerHTML = `
      <div class="tut-dock-head">
        <span class="tut-kicker">INTERACTIVE WALKTHROUGH · LIVE BOARD DEMO</span>
        <span id="tut-step-count" class="tut-count"></span>
        <button type="button" id="tut-exit" class="btn btn-secondary">✕ Exit tutorial</button>
      </div>
      <div id="tut-dock-progress" class="tut-progress"></div>
      <div class="tut-dock-body">
        <div class="tut-dock-copy">
          <h3 id="tut-dock-title"></h3>
          <p id="tut-dock-desc"></p>
          <div id="tut-dock-cards" class="tut-row"></div>
          <div id="tut-dock-interact" class="tut-interact"></div>
          <div id="tut-dock-feedback" class="tut-feedback hidden"></div>
        </div>
        <div class="tut-dock-controls">
          <button type="button" id="tut-back" class="btn btn-secondary">← Back</button>
          <button type="button" id="tut-next" class="btn btn-primary">Next →</button>
        </div>
      </div>`;
    stage.appendChild(dock);
    document.getElementById('tut-exit').addEventListener('click', exit);
    document.getElementById('tut-back').addEventListener('click', () => go(stepIndex - 1));
    document.getElementById('tut-next').addEventListener('click', () => {
      if (STEPS[stepIndex].finish) exit();
      else go(stepIndex + 1);
    });
    document.getElementById('tut-dock-progress').addEventListener('click', (e) => {
      const dot = e.target.closest('[data-step]');
      if (dot) go(Number(dot.dataset.step));
    });
    document.addEventListener('keydown', (e) => {
      if (!document.getElementById('tutorial-dock') || document.getElementById('tutorial-dock').classList.contains('hidden')) return;
      if (e.key === 'Escape') exit();
    });
    return dock;
  }

  function drawState() {
    if (!state) return;
    api.syncSpeech(state);
    api.renderSidebar(state);
    api.renderBoard(state);
  }

  function currentStepState(idx) {
    const raw = STEPS[idx].state();
    return raw && raw.gameId ? raw : baseState(raw || {});
  }

  function go(idx) {
    clearTimeout(autoTimer);
    autoTimer = null;
    stepIndex = Math.max(0, Math.min(STEPS.length - 1, idx));
    solved = false;
    picked = null;
    api.resetPresentation();
    state = currentStepState(stepIndex);
    drawState();
    renderDock();
  }

  function complete(delay = 1600) {
    const atStep = stepIndex;
    solved = true;
    const next = document.getElementById('tut-next');
    next.disabled = false;
    next.focus();
    clearTimeout(autoTimer);
    if (!STEPS[atStep].finish) {
      autoTimer = setTimeout(() => {
        if (stepIndex === atStep && solved) go(atStep + 1);
      }, delay);
    }
  }

  function renderDock() {
    const step = STEPS[stepIndex];
    const dock = ensureDock();
    dock.classList.remove('hidden');
    document.getElementById('lobby-view').classList.add('hidden');
    document.getElementById('game-view').classList.remove('hidden');
    document.getElementById('game-view').classList.add('tutorial-mode');
    document.getElementById('gameover-overlay').classList.add('hidden');
    document.getElementById('endgame-overlay').classList.add('hidden');
    document.getElementById('rules-overlay').classList.add('hidden');

    document.getElementById('tut-step-count').textContent = `Step ${stepIndex + 1} of ${STEPS.length}`;
    document.getElementById('tut-dock-progress').innerHTML = STEPS.map((_, i) =>
      `<button type="button" class="tut-dot${i === stepIndex ? ' current' : i < stepIndex ? ' done' : ''}"
        data-step="${i}" aria-label="Step ${i + 1} of ${STEPS.length}"></button>`).join('');
    document.getElementById('tut-dock-title').textContent = step.title;
    document.getElementById('tut-dock-desc').textContent = step.desc;
    document.getElementById('tut-dock-cards').innerHTML = step.cards ? step.cards() : '';
    const feedback = document.getElementById('tut-dock-feedback');
    feedback.classList.add('hidden');
    feedback.textContent = '';

    const next = document.getElementById('tut-next');
    next.disabled = !solved;
    next.textContent = step.finish ? 'Finish →' : step.interact.type === 'button' && !step.interact.do ? 'Next →' : 'Next →';
    document.getElementById('tut-back').disabled = stepIndex === 0;

    const area = document.getElementById('tut-dock-interact');
    area.innerHTML = '';
    if (step.interact.type === 'button') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-primary tut-action-btn';
      btn.textContent = step.interact.label;
      btn.addEventListener('click', () => {
        if (solved) return;
        api.playTone(520, 0.08);
        let moveEv = null;
        if (step.interact.do) {
          const res = step.interact.do(state);
          if (res && res.moveEv) { moveEv = res.moveEv; state = res.s; }
          else state = res;
          drawState();
          if (moveEv) api.startMoveAnimation(moveEv, state, state);
        }
        complete(moveEv ? 2700 : 1600);
      });
      area.appendChild(btn);
    } else if (step.interact.type === 'choice') {
      const q = document.createElement('div');
      q.className = 'tut-question';
      q.textContent = step.interact.question;
      area.appendChild(q);
      const row = document.createElement('div');
      row.className = 'tut-choices';
      for (const opt of step.interact.options) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-secondary tut-choice';
        btn.textContent = opt.label;
        btn.addEventListener('click', () => {
          if (solved) return;
          if (!opt.correct) {
            feedback.classList.remove('hidden');
            feedback.textContent = opt.feedback;
            feedback.classList.remove('correct');
            api.playTone(300, 0.1);
            return;
          }
          api.playTone(620, 0.1);
          if (step.afterCorrectState) state = step.afterCorrectState(state);
          drawState();
          if (step.afterCorrectCards) {
            document.getElementById('tut-dock-cards').innerHTML = step.afterCorrectCards();
          }
          feedback.classList.remove('hidden');
          feedback.classList.add('correct');
          feedback.textContent = opt.feedback;
          complete(2200);
        });
        row.appendChild(btn);
      }
      area.appendChild(row);
    } else if (step.interact.type === 'picker') {
      const q = document.createElement('div');
      q.className = 'tut-question';
      q.textContent = step.interact.question;
      area.appendChild(q);
      picked = {};
      const groups = document.createElement('div');
      groups.className = 'tut-pickers';
      for (const grp of step.interact.groups) {
        const wrap = document.createElement('div');
        wrap.className = 'tut-picker-group';
        const lbl = document.createElement('div');
        lbl.className = 'tut-row-label';
        lbl.textContent = grp.label;
        wrap.appendChild(lbl);
        const row = document.createElement('div');
        row.className = 'tut-choices';
        for (const id of grp.options) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'btn btn-secondary tut-choice';
          btn.innerHTML = grp.chip(id);
          btn.addEventListener('click', () => {
            picked[grp.key] = id;
            row.querySelectorAll('.tut-choice').forEach((b) => b.classList.remove('selected'));
            btn.classList.add('selected');
            submit.disabled = !Object.keys(step.interact.expected).every((k) => picked[k]);
          });
          row.appendChild(btn);
        }
        wrap.appendChild(row);
        groups.appendChild(wrap);
      }
      area.appendChild(groups);
      const submit = document.createElement('button');
      submit.type = 'button';
      submit.className = 'btn btn-primary tut-action-btn';
      submit.textContent = step.interact.submitLabel;
      submit.disabled = true;
      submit.addEventListener('click', () => {
        if (solved) return;
        const ok = Object.entries(step.interact.expected).every(([k, v]) => picked[k] === v);
        if (!ok) {
          feedback.classList.remove('hidden', 'correct');
          feedback.textContent = step.interact.hint || 'Not quite — try another combination.';
          api.playTone(300, 0.1);
          return;
        }
        api.playTone(660, 0.12);
        const res = step.interact.do(state);
        if (res && res.s) { state = res.s; if (res.spotlight) api.showAccusationSpotlight(res.spotlight, state); }
        else state = res;
        drawState();
        feedback.classList.remove('hidden');
        feedback.classList.add('correct');
        feedback.textContent = step.finish
          ? 'CORRECT — the case is closed! Press Finish to return to your real game (or set up players in the lobby).'
          : 'Correct! Watch the board as the demo advances.';
        complete(2200);
      });
      area.appendChild(submit);
    }
  }

  function enter() {
    api.setMode(true, drawState);
    go(0);
  }

  function exit() {
    clearTimeout(autoTimer);
    autoTimer = null;
    api.hideAccusationSpotlight();
    api.resetPresentation();
    api.setMode(false, null);
    document.getElementById('tutorial-dock').classList.add('hidden');
    document.getElementById('game-view').classList.remove('tutorial-mode');
    window.dispatchEvent(new CustomEvent('cluedo:tutorial-exit'));
  }

  return { enter, exit };
}
