'use strict';

const statusEl = document.getElementById('launcher-state');
const activeTitleEl = document.getElementById('active-title');
const activeStateEl = document.getElementById('active-state');
const activePortEl = document.getElementById('active-port');
const activePathEl = document.getElementById('active-path');
const otherCountEl = document.getElementById('other-count');
const activeCountEl = document.getElementById('active-count');
const stoppedCountEl = document.getElementById('stopped-count');
const openBtn = document.getElementById('open-btn');
const stopBtn = document.getElementById('stop-btn');
const confirmEl = document.getElementById('confirm');
const confirmTitleEl = document.getElementById('confirm-title');
const confirmBodyEl = document.getElementById('confirm-body');
const confirmOkBtn = document.getElementById('confirm-ok');
const confirmCancelBtn = document.getElementById('confirm-cancel');
const toastEl = document.getElementById('toast');

let status = null;
let pendingGameId = null;
let toastTimer = null;

function pad2(value) {
  return String(value).padStart(2, '0');
}

function showToast(message, isError = false) {
  window.clearTimeout(toastTimer);
  toastEl.textContent = message;
  toastEl.classList.toggle('is-error', isError);
  toastEl.hidden = false;
  toastTimer = window.setTimeout(() => {
    toastEl.hidden = true;
  }, 6000);
}

function hideToast() {
  window.clearTimeout(toastTimer);
  toastEl.hidden = true;
}

function setBusy(button, busy, label) {
  if (!button) return;
  if (busy) {
    button.dataset.originalText = button.textContent;
    button.textContent = label || 'Working…';
    button.disabled = true;
  } else if (button.dataset.originalText) {
    button.textContent = button.dataset.originalText;
    delete button.dataset.originalText;
  }
}

function render(data) {
  status = data;
  document.getElementById('menu-launcher-port').textContent = `:${data.launcherPort}`;
  document.getElementById('fact-launcher-port').textContent = `:${data.launcherPort}`;
  document.getElementById('fact-game-port').textContent = `:${data.gamePort}`;
  document.getElementById('footer-launcher-port').textContent = `:${data.launcherPort}`;
  document.getElementById('footer-game-port').textContent = `:${data.gamePort}`;

  const active = data.active;
  const running = Boolean(active && active.status === 'running');
  const starting = Boolean(active && active.status === 'starting');

  document.querySelectorAll('.tile').forEach((tile) => {
    const id = tile.dataset.game;
    const game = data.games.find((entry) => entry.id === id);
    if (!game) return;

    const isActive = game.active;
    const isRunning = isActive && game.running;
    tile.classList.toggle('active', isRunning);

    const tag = tile.querySelector('[data-status]');
    const button = tile.querySelector('.tile-btn');
    const path = tile.querySelector('.path');

    if (path) {
      path.innerHTML = `:${data.gamePort} <b>${game.hostPath}</b>`;
    }

    if (isRunning) {
      tag.textContent = 'On air';
      tag.className = 'tag on-air';
      button.textContent = 'Running';
      button.disabled = true;
    } else if (isActive) {
      tag.textContent = 'Stopped';
      tag.className = 'tag stopped';
      button.textContent = 'Host game';
      button.disabled = false;
    } else {
      tag.textContent = 'Ready';
      tag.className = 'tag';
      button.textContent = 'Host game';
      button.disabled = false;
    }
  });

  if (active && active.status === 'running') {
    activeTitleEl.textContent = active.title;
    activeStateEl.textContent = 'Running';
    activePortEl.textContent = `:${data.gamePort}`;
    activePathEl.textContent = active.hostPath;
    openBtn.disabled = false;
    openBtn.textContent = 'Open host screen';
    stopBtn.disabled = false;
    activeCountEl.textContent = '01';
    stoppedCountEl.textContent = pad2(data.games.length - 1);
    otherCountEl.textContent = `${data.stoppedCount} stopped`;
  } else if (active && active.status === 'starting') {
    activeTitleEl.textContent = active.title;
    activeStateEl.textContent = 'Starting';
    activePortEl.textContent = `:${data.gamePort}`;
    activePathEl.textContent = active.hostPath;
    openBtn.disabled = true;
    openBtn.textContent = 'Starting…';
    stopBtn.disabled = false;
    activeCountEl.textContent = '01';
    stoppedCountEl.textContent = pad2(data.games.length - 1);
    otherCountEl.textContent = `${data.stoppedCount} stopped`;
  } else if (active) {
    activeTitleEl.textContent = active.title;
    activeStateEl.textContent = 'Stopped';
    activePortEl.textContent = `:${data.gamePort}`;
    activePathEl.textContent = active.hostPath;
    openBtn.disabled = true;
    openBtn.textContent = 'Open host screen';
    stopBtn.disabled = true;
    activeCountEl.textContent = '00';
    stoppedCountEl.textContent = pad2(data.games.length);
    otherCountEl.textContent = `${data.stoppedCount} stopped`;
  } else {
    activeTitleEl.textContent = 'No game running';
    activeStateEl.textContent = 'Idle';
    activePortEl.textContent = `:${data.gamePort}`;
    activePathEl.textContent = '—';
    openBtn.disabled = true;
    openBtn.textContent = 'Open host screen';
    stopBtn.disabled = true;
    activeCountEl.textContent = '00';
    stoppedCountEl.textContent = pad2(data.games.length);
    otherCountEl.textContent = `${data.stoppedCount} stopped`;
  }

  if (running) {
    statusEl.textContent = 'One game running';
    statusEl.parentElement.classList.remove('is-idle');
  } else {
    statusEl.textContent = starting ? 'Starting game' : 'Launcher ready';
    statusEl.parentElement.classList.add('is-idle');
  }
}

async function fetchStatus() {
  const res = await fetch('/api/status', { cache: 'no-store' });
  if (!res.ok) throw new Error(`Status request failed: ${res.status}`);
  return res.json();
}

async function refresh() {
  try {
    render(await fetchStatus());
  } catch (err) {
    if (!status) showToast(`Launcher unreachable: ${err.message}`, true);
  }
}

function openConfirm(game) {
  pendingGameId = game.id;
  const current = status && status.active ? status.active.title : 'the current match';
  confirmTitleEl.textContent = `Switch to ${game.title}?`;
  confirmBodyEl.textContent = `${current} will be stopped, and ${game.title} will start on port ${status.gamePort}. The current match, rooms and timers are lost; phones will need a fresh room.`;
  confirmOkBtn.textContent = 'Switch game';
  confirmOkBtn.disabled = false;
  confirmEl.hidden = false;
  confirmCancelBtn.focus();
}

function closeConfirm() {
  confirmEl.hidden = true;
  pendingGameId = null;
}

async function launchGame(id) {
  confirmOkBtn.disabled = true;
  confirmOkBtn.textContent = 'Starting…';
  try {
    const res = await fetch(`/api/launch/${encodeURIComponent(id)}`, { method: 'POST' });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      const detail = data.logTail && data.logTail.length
        ? ` ${data.logTail.slice(-3).join(' ')}`
        : '';
      showToast(`Could not start ${id}: ${data.error || res.status}${detail}`, true);
      confirmOkBtn.disabled = false;
      confirmOkBtn.textContent = 'Switch game';
      return;
    }
    closeConfirm();
    showToast('Game starting…');
    window.setTimeout(refresh, 800);
  } catch (err) {
    showToast(`Could not start ${id}: ${err.message}`, true);
    confirmOkBtn.disabled = false;
    confirmOkBtn.textContent = 'Switch game';
  }
}

document.querySelectorAll('.tile-btn').forEach((button) => {
  button.addEventListener('click', () => {
    if (!status) return;
    const tile = button.closest('.tile');
    const game = status.games.find((entry) => entry.id === tile.dataset.game);
    if (!game) return;
    if (game.active && game.running) {
      if (status.active) window.location.href = status.active.hostUrl;
      return;
    }
    openConfirm(game);
  });
});

openBtn.addEventListener('click', () => {
  if (!status || !status.active || status.active.status !== 'running') return;
  window.location.href = status.active.hostUrl;
});

stopBtn.addEventListener('click', async () => {
  stopBtn.disabled = true;
  try {
    const res = await fetch('/api/stop', { method: 'POST' });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || `Stop failed: ${res.status}`);
    showToast('Game stopped.');
    await refresh();
  } catch (err) {
    showToast(`Could not stop game: ${err.message}`, true);
    stopBtn.disabled = false;
  }
});

confirmCancelBtn.addEventListener('click', closeConfirm);
confirmOkBtn.addEventListener('click', () => {
  if (!pendingGameId) return;
  launchGame(pendingGameId);
});
confirmEl.addEventListener('click', (event) => {
  if (event.target === confirmEl) closeConfirm();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !confirmEl.hidden) closeConfirm();
});

refresh();
window.setInterval(refresh, 3000);