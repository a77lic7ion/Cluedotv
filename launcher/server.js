'use strict';

/**
 * Alfred OS game launcher.
 *
 * The launcher stays up on LAUNCHER_PORT (default 8799). It runs at most one
 * game at a time on GAME_PORT (default 8800), starting and stopping the game
 * child processes itself. The games are ordinary Node servers and all read
 * PORT, so they share the single game port.
 */

const http = require('http');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const LAUNCHER_PORT = Number(process.env.LAUNCHER_PORT) || 8799;
const GAME_PORT = Number(process.env.GAME_PORT) || 8800;
const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(__dirname, 'public');
const LOG_FILE = process.env.LAUNCHER_LOG || path.join(__dirname, 'launcher.log');
const LOG_TAIL_LIMIT = 200;

const GAMES = [
  {
    id: 'broadside',
    title: 'Broadside Battleships',
    icon: 'broadside.jpg',
    tagline: 'A naval party duel. Two captains, fleets, and a lot of forgiving explosions.',
    chips: ['2 captains', 'AI optional', 'Phones join'],
    cwd: process.env.BROADSIDE_CWD || '/home/shaun/broadside-app',
    start: [process.execPath, 'server/index.js'],
    hostPath: '/host',
  },
  {
    id: 'cluedo',
    title: 'Cluedo Local',
    icon: 'cluedo.jpg',
    tagline: 'A classic detective board. Make accusations, find the culprit, keep it to one room.',
    chips: ['Host screen', 'Phones join', 'One room'],
    cwd: ROOT,
    start: [process.execPath, 'server/index.js'],
    hostPath: '/host',
  },
  {
    id: 'mastermind',
    title: 'Mastermind TV',
    icon: 'mastermind.jpg',
    tagline: 'The 1972 code-breaking duel. Four pegs, six colours, and a very confident codemaker.',
    chips: ['2 players', 'Bot optional', 'TV + phones'],
    cwd: path.join(ROOT, 'mastermind'),
    start: [process.execPath, 'server/index.js'],
    hostPath: '/host',
  },
  {
    id: 'scrabble',
    title: 'ScrabbleTV',
    icon: 'scrabble.jpg',
    tagline: 'A word board for the table. Build words, score points, and argue about vowels.',
    chips: ['2+ players', 'Phones join', 'Local words'],
    cwd: process.env.SCRABBLE_CWD || '/home/shaun/Hermes Projects/ScrabbleTV/app',
    start: [process.execPath, 'server/index.js'],
    hostPath: '/host',
  },
];

const byId = new Map(GAMES.map((game) => [game.id, game]));

let active = {
  id: null,
  child: null,
  status: 'stopped',
  startedAt: null,
  logTail: [],
};

function appendLog(message) {
  const line = `${new Date().toISOString()}  ${message}\n`;
  console.log(line.trim());
  try {
    fs.appendFileSync(LOG_FILE, line);
  } catch (err) {
    console.error(`Could not write launcher log: ${err.message}`);
  }
}

function pushLog(line) {
  if (!line) return;
  active.logTail.push(line);
  if (active.logTail.length > LOG_TAIL_LIMIT) active.logTail.shift();
}

function gamePublic(game) {
  return {
    id: game.id,
    title: game.title,
    icon: `/assets/${game.icon}`,
    tagline: game.tagline,
    chips: game.chips,
    hostPath: game.hostPath,
  };
}

function statusForRequest(req) {
  const host = (req.headers.host || '127.0.0.1').split(':')[0] || '127.0.0.1';
  const activeGame = active.id ? byId.get(active.id) : null;
  return {
    launcherPort: LAUNCHER_PORT,
    gamePort: GAME_PORT,
    active: activeGame
      ? {
          id: activeGame.id,
          title: activeGame.title,
          icon: `/assets/${activeGame.icon}`,
          hostPath: activeGame.hostPath,
          hostUrl: `http://${host}:${GAME_PORT}${activeGame.hostPath}`,
          status: active.status,
          startedAt: active.startedAt,
        }
      : null,
    games: GAMES.map((game) => ({
      ...gamePublic(game),
      active: game.id === active.id,
      running: game.id === active.id && active.status === 'running',
    })),
    stoppedCount: GAMES.filter((game) => game.id !== active.id).length,
  };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) {
        reject(new Error('Request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function waitForExit(child, timeoutMs) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve(true);
      return;
    }
    let done = false;
    const finish = (exited) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(exited);
    };
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch (_) {
        // Already gone.
      }
      finish(false);
    }, timeoutMs);
    child.once('exit', () => finish(true));
  });
}

async function stopGame() {
  const child = active.child;
  if (!child) {
    active.status = 'stopped';
    appendLog('Stop requested; no running game child.');
    return;
  }
  active.status = 'stopping';
  appendLog(`Stopping game ${active.id} (pid ${child.pid}).`);
  const exited = await waitForExit(child, 3000);
  if (!exited) {
    appendLog(`Game ${active.id} did not exit after SIGTERM; sent SIGKILL.`);
  }
  active.child = null;
  active.status = 'stopped';
  appendLog(`Game ${active.id} stopped.`);
}

function checkGame(hostPath) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      {
        host: '127.0.0.1',
        port: GAME_PORT,
        path: hostPath,
        timeout: 900,
      },
      (res) => {
        res.resume();
        if (res.statusCode >= 200 && res.statusCode < 400) resolve(true);
        else reject(new Error(`HTTP ${res.statusCode} for ${hostPath}`));
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('Health check timed out'));
    });
    req.on('error', reject);
  });
}

async function launchGame(id) {
  const game = byId.get(id);
  if (!game) return { ok: false, error: `Unknown game: ${id}` };

  if (active.status === 'starting' || active.status === 'stopping') {
    return { ok: false, error: 'The launcher is already switching games.' };
  }

  if (active.id === id && active.status === 'running') {
    return { ok: true, alreadyRunning: true, status: statusForRequest({ headers: { host: '127.0.0.1' } }) };
  }

  if (active.child) {
    await stopGame();
  }

  active = {
    id: game.id,
    child: null,
    status: 'starting',
    startedAt: new Date().toISOString(),
    logTail: [],
  };
  appendLog(`Starting ${game.title} on port ${GAME_PORT}.`);

  const child = spawn(game.start[0], game.start.slice(1), {
    cwd: game.cwd,
    env: { ...process.env, PORT: String(GAME_PORT), NODE_ENV: 'production' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  active.child = child;

  child.stdout.on('data', (chunk) => {
    const text = chunk.toString().trim();
    if (text) {
      pushLog(text);
      appendLog(`[${game.id}] ${text.split('\n').join(`\n[${game.id}] `)}`);
    }
  });
  child.stderr.on('data', (chunk) => {
    const text = chunk.toString().trim();
    if (text) {
      pushLog(text);
      appendLog(`[${game.id}:error] ${text.split('\n').join(`\n[${game.id}:error] `)}`);
    }
  });
  child.on('error', (err) => {
    appendLog(`Game ${game.id} spawn error: ${err.message}`);
    pushLog(`spawn error: ${err.message}`);
    active.status = 'stopped';
    active.child = null;
  });
  child.on('exit', (code, signal) => {
    if (active.child === child) {
      appendLog(`Game ${game.id} exited (code ${code}, signal ${signal}).`);
      active.status = 'stopped';
      active.child = null;
    }
  });

  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (active.child !== child) {
      return { ok: false, error: `${game.title} exited during startup.`, logTail: active.logTail };
    }
    try {
      await checkGame(game.hostPath);
      active.status = 'running';
      appendLog(`${game.title} is running on port ${GAME_PORT}.`);
      return { ok: true, status: statusForRequest({ headers: { host: '127.0.0.1' } }) };
    } catch (err) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  appendLog(`Timed out waiting for ${game.title} to listen on port ${GAME_PORT}.`);
  try {
    child.kill('SIGTERM');
  } catch (_) {
    // Already gone.
  }
  active.status = 'stopped';
  active.child = null;
  return {
    ok: false,
    error: `${game.title} did not respond on port ${GAME_PORT}.`,
    logTail: active.logTail,
  };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

function serveStatic(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  const filePath = path.resolve(PUBLIC_DIR, '.' + pathname);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== path.join(PUBLIC_DIR, 'index.html')) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname === '/api/status' && req.method === 'GET') {
      sendJson(res, 200, statusForRequest(req));
      return;
    }
    if (url.pathname === '/api/stop' && req.method === 'POST') {
      await stopGame();
      sendJson(res, 200, { ok: true, status: statusForRequest(req) });
      return;
    }
    const launchMatch = url.pathname.match(/^\/api\/launch\/([a-z0-9_-]+)$/);
    if (launchMatch && req.method === 'POST') {
      const result = await launchGame(launchMatch[1]);
      if (result.ok) {
        sendJson(res, 200, { ok: true, status: result.status || statusForRequest(req) });
      } else {
        sendJson(res, 500, {
          ok: false,
          error: result.error,
          logTail: result.logTail || [],
        });
      }
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      sendJson(res, 404, { ok: false, error: 'Not found' });
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { ok: false, error: 'Method not allowed' });
      return;
    }
    serveStatic(req, res);
  } catch (err) {
    appendLog(`Request error: ${err.message}`);
    sendJson(res, 500, { ok: false, error: err.message });
  }
});

server.listen(LAUNCHER_PORT, '0.0.0.0', () => {
  appendLog(`Game launcher listening on http://0.0.0.0:${LAUNCHER_PORT}/`);
  appendLog(`Single game port: ${GAME_PORT}`);
});

function shutdown() {
  appendLog('Launcher shutting down; stopping active game.');
  if (active.child) {
    try {
      active.child.kill('SIGTERM');
    } catch (_) {
      // Already gone.
    }
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2500).unref();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);