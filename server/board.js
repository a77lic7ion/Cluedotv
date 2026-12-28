'use strict';

const { ROOMS, SUSPECTS } = require('./constants');

// Classic Waddingtons UK 24 x 25 Tudor Mansion board.
// Legend:
//   # = Wall / border / inaccessible notch
//   . = Corridor (walkable hallway square)
//   X = Cellar (central envelope stairs, non-walkable)
//   K = Kitchen        B = Ballroom       C = Conservatory
//   D = Dining Room    I = Billiard Room  R = Library
//   L = Lounge         H = Hall           S = Study
//
// Each string is exactly 24 characters; there are exactly 25 rows (y = 0..24).
const BOARD_ROWS = [
  //012345678901234567890123
  '#########.####.#########', // 00: White (9,0), Green (14,0)
  'KKKKKK#...BBBB...#CCCCCC', // 01: Kitchen, Ballroom top bay, Conservatory
  'KKKKKK..BBBBBBBB..CCCCCC', // 02
  'KKKKKK..BBBBBBBB..CCCCCC', // 03
  'KKKKKK..BBBBBBBB..CCCCCC', // 04: Conservatory door (18,4)->(18,5)
  'KKKKKK..BBBBBBBB...CCCC#', // 05: Ballroom doors (8,5)->(7,5), (15,5)->(16,5)
  '#KKKKK..BBBBBBBB........', // 06: Kitchen door (4,6)->(4,7), Peacock (23,6)
  '........BBBBBBBB.......#', // 07: Ballroom doors (9,7)->(9,8), (14,7)->(14,8)
  '#.................IIIIII', // 08: Billiard Room starts row 8
  'DDDDD.............IIIIII', // 09: Dining Room alcove, Billiard door (18,9)->(17,9)
  'DDDDDDDD..XXXXX...IIIIII', // 10: Cellar cols 10..14 rows 10..16
  'DDDDDDDD..XXXXX...IIIIII', // 11
  'DDDDDDDD..XXXXX...IIIIII', // 12: Dining door (7,12)->(8,12), Billiard door (22,12)->(22,13)
  'DDDDDDDD..XXXXX........#', // 13: Corridor between Billiard & Library
  'DDDDDDDD..XXXXX...RRRRR#', // 14: Library door (20,14)->(20,13)
  'DDDDDDDD..XXXXX..RRRRRRR', // 15: Dining door (6,15)->(6,16)
  '#.........XXXXX..RRRRRRR', // 16: Library door (17,16)->(16,16)
  '.................RRRRRRR', // 17: Mustard (0,17)
  '#........HHHHHH...RRRRR#', // 18: Hall doors (11,18)->(11,17), (12,18)->(12,17)
  'LLLLLLL..HHHHHH.........', // 19: Lounge door (6,19)->(6,18), Plum (23,19)
  'LLLLLLL..HHHHHH........#', // 20: Hall door (14,20)->(15,20)
  'LLLLLLL..HHHHHH..SSSSSSS', // 21: Study door (17,21)->(17,20)
  'LLLLLLL..HHHHHH..SSSSSSS', // 22
  'LLLLLLL..HHHHHH..SSSSSSS', // 23
  'LLLLLL#.##HHHH##.#SSSSSS', // 24: Scarlett (7,24)
];

const WIDTH = 24;
const HEIGHT = 25;

// Verify grid dimensions at module load
if (BOARD_ROWS.length !== HEIGHT) {
  throw new Error(`BOARD_ROWS must have ${HEIGHT} rows, got ${BOARD_ROWS.length}`);
}
for (let y = 0; y < HEIGHT; y++) {
  if (BOARD_ROWS[y].length !== WIDTH) {
    throw new Error(`BOARD_ROWS[${y}] must have ${WIDTH} cols, got ${BOARD_ROWS[y].length}`);
  }
}

const CHAR_TO_ROOM_ID = Object.fromEntries(ROOMS.map((r) => [r.code, r.id]));

// Exact 17 doors: each links one room square (rx, ry) to one adjacent corridor square (cx, cy).
// The door itself is NOT a square: stepping from (cx, cy) into the room costs 1, and stepping out costs 1.
const DOORS = [
  // Kitchen (1)
  { roomId: 'kitchen', rx: 4, ry: 6, cx: 4, cy: 7, dir: 'S' },
  // Ballroom (4)
  { roomId: 'ballroom', rx: 8, ry: 5, cx: 7, cy: 5, dir: 'W' },
  { roomId: 'ballroom', rx: 9, ry: 7, cx: 9, cy: 8, dir: 'S' },
  { roomId: 'ballroom', rx: 14, ry: 7, cx: 14, cy: 8, dir: 'S' },
  { roomId: 'ballroom', rx: 15, ry: 5, cx: 16, cy: 5, dir: 'E' },
  // Conservatory (1)
  { roomId: 'conservatory', rx: 18, ry: 4, cx: 18, cy: 5, dir: 'S' },
  // Dining Room (2)
  { roomId: 'dining_room', rx: 7, ry: 12, cx: 8, cy: 12, dir: 'E' },
  { roomId: 'dining_room', rx: 6, ry: 15, cx: 6, cy: 16, dir: 'S' },
  // Billiard Room (2)
  { roomId: 'billiard_room', rx: 18, ry: 9, cx: 17, cy: 9, dir: 'W' },
  { roomId: 'billiard_room', rx: 22, ry: 12, cx: 22, cy: 13, dir: 'S' },
  // Library (2)
  { roomId: 'library', rx: 20, ry: 14, cx: 20, cy: 13, dir: 'N' },
  { roomId: 'library', rx: 17, ry: 16, cx: 16, cy: 16, dir: 'W' },
  // Lounge (1)
  { roomId: 'lounge', rx: 6, ry: 19, cx: 6, cy: 18, dir: 'N' },
  // Hall (3)
  { roomId: 'hall', rx: 11, ry: 18, cx: 11, cy: 17, dir: 'N' },
  { roomId: 'hall', rx: 12, ry: 18, cx: 12, cy: 17, dir: 'N' },
  { roomId: 'hall', rx: 14, ry: 20, cx: 15, cy: 20, dir: 'E' },
  // Study (1)
  { roomId: 'study', rx: 17, ry: 21, cx: 17, cy: 20, dir: 'N' },
];

// Fast lookup maps
const DOORS_BY_ROOM = {};
const DOOR_BY_CORRIDOR = new Map(); // key "x,y" -> array of doors adjacent to this corridor square

for (const room of ROOMS) {
  DOORS_BY_ROOM[room.id] = [];
}
for (const door of DOORS) {
  DOORS_BY_ROOM[door.roomId].push(door);
  const key = `${door.cx},${door.cy}`;
  if (!DOOR_BY_CORRIDOR.has(key)) DOOR_BY_CORRIDOR.set(key, []);
  DOOR_BY_CORRIDOR.get(key).push(door);
}

// Compute room anchor coordinates (centroid of room squares) for rendering pawns/weapons
const ROOM_CELLS = {};
const ROOM_CENTERS = {};
for (const room of ROOMS) ROOM_CELLS[room.id] = [];

for (let y = 0; y < HEIGHT; y++) {
  for (let x = 0; x < WIDTH; x++) {
    const ch = BOARD_ROWS[y][x];
    const roomId = CHAR_TO_ROOM_ID[ch];
    if (roomId) {
      ROOM_CELLS[roomId].push({ x, y });
    }
  }
}

for (const room of ROOMS) {
  const cells = ROOM_CELLS[room.id];
  const avgX = cells.reduce((s, c) => s + c.x, 0) / cells.length;
  const avgY = cells.reduce((s, c) => s + c.y, 0) / cells.length;
  ROOM_CENTERS[room.id] = { x: avgX, y: avgY };
}

// Secret passages map
const SECRET_PASSAGES = {
  kitchen: 'study',
  study: 'kitchen',
  conservatory: 'lounge',
  lounge: 'conservatory',
};

function isInBounds(x, y) {
  return x >= 0 && x < WIDTH && y >= 0 && y < HEIGHT;
}

function getTile(x, y) {
  if (!isInBounds(x, y)) return '#';
  return BOARD_ROWS[y][x];
}

function isCorridor(x, y) {
  return getTile(x, y) === '.';
}

function coordKey(x, y) {
  return `${x},${y}`;
}

function getDoorsAtCorridor(x, y) {
  return DOOR_BY_CORRIDOR.get(coordKey(x, y)) || [];
}

function getDoorsForRoom(roomId) {
  return DOORS_BY_ROOM[roomId] || [];
}

/**
 * Fix suspect starting squares check in case any row was misaligned.
 * Note: Row 0 has White (9,0) and Green (14,0); Row 24 has Scarlett (7,24).
 */
function verifyBoardIntegrity() {
  const errors = [];
  const validTiles = new Set(['#', '.', 'X', ...ROOMS.map((r) => r.code)]);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      if (!validTiles.has(getTile(x, y))) {
        errors.push(`Unknown tile '${getTile(x, y)}' at (${x},${y})`);
      }
    }
  }
  for (const room of ROOMS) {
    if (!ROOM_CELLS[room.id] || ROOM_CELLS[room.id].length === 0) {
      errors.push(`Room ${room.id} has no board squares`);
    }
  }
  for (let y = 10; y <= 16; y++) {
    for (let x = 10; x <= 14; x++) {
      if (getTile(x, y) !== 'X') {
        errors.push(`Cellar square (${x},${y}) should be non-walkable 'X', got '${getTile(x, y)}'`);
      }
    }
  }
  if (DOORS.length !== 17) errors.push(`Expected 17 doors, found ${DOORS.length}`);
  for (const door of DOORS) {
    const rTile = getTile(door.rx, door.ry);
    const cTile = getTile(door.cx, door.cy);
    if (CHAR_TO_ROOM_ID[rTile] !== door.roomId) {
      errors.push(`Door room mismatch for ${door.roomId} at (${door.rx},${door.ry}): got '${rTile}'`);
    }
    if (cTile !== '.') {
      errors.push(`Door corridor not walkable for ${door.roomId} at (${door.cx},${door.cy}): got '${cTile}'`);
    }
    if (Math.abs(door.rx - door.cx) + Math.abs(door.ry - door.cy) !== 1) {
      errors.push(`Door not orthogonally adjacent for ${door.roomId}`);
    }
  }
  for (const suspect of SUSPECTS) {
    const t = getTile(suspect.start.x, suspect.start.y);
    if (t !== '.') {
      errors.push(`Suspect ${suspect.id} start (${suspect.start.x},${suspect.start.y}) is '${t}', expected '.'`);
    }
  }
  return errors;
}

const ORTHO_DIRS = [
  { dx: 0, dy: -1 },
  { dx: 1, dy: 0 },
  { dx: 0, dy: 1 },
  { dx: -1, dy: 0 },
];

/**
 * Compute all legal destinations using DFS up to `roll` steps (max 12) with per-path visited set.
 * Rules (PRD v2 §2.5 & §4.1):
 * - Must move the FULL roll when ending on a corridor square.
 * - Entering a room ends the move immediately (any step count 1..roll).
 * - Orthogonal steps only; no square may be used twice in one move.
 * - May not pass through or stop on an occupied corridor square.
 * - May not re-enter the room left on this same turn.
 * - Stepping from a room to a door's outside corridor square costs 1 step.
 * - Stepping from a door's outside corridor square into that room costs 1 step.
 * - If no legal move uses the full roll OR reaches a room, fallback to longest legal distance.
 * - If no move exists at all, return empty destinations (player stays put).
 *
 * @param {object} startPos - { type: 'corridor', x, y } or { type: 'room', roomId }
 * @param {number} roll - integer 2..12
 * @param {Set<string>} occupiedCorridors - Set of "x,y" occupied by OTHER suspect pawns
 * @returns {{ destinations: Array<{ id: string, type: 'corridor'|'room', x?: number, y?: number, roomId?: string, steps: number, path: Array }>, isFallback: boolean }}
 */
function computeLegalMoves(startPos, roll, occupiedCorridors) {
  const exactCorridors = new Map(); // id -> { id, type, x, y, steps, path }
  const rooms = new Map();          // id -> { id, type, roomId, steps, path }
  const longestByDist = new Map();  // dist -> Map(id -> dest)
  let maxDistFound = 0;

  const leftRoomId = startPos.type === 'room' ? startPos.roomId : null;

  function recordCorridor(x, y, steps, path) {
    const id = `c:${x},${y}`;
    if (steps === roll) {
      if (!exactCorridors.has(id)) {
        exactCorridors.set(id, { id, type: 'corridor', x, y, steps, path: path.slice() });
      }
    } else if (steps > 0) {
      if (steps >= maxDistFound) {
        maxDistFound = steps;
        if (!longestByDist.has(steps)) longestByDist.set(steps, new Map());
        const m = longestByDist.get(steps);
        if (!m.has(id)) {
          m.set(id, { id, type: 'corridor', x, y, steps, path: path.slice() });
        }
      }
    }
  }

  function recordRoom(roomId, steps, path) {
    const id = `r:${roomId}`;
    if (!rooms.has(id) || steps < rooms.get(id).steps) {
      rooms.set(id, { id, type: 'room', roomId, steps, path: path.slice() });
    }
  }

  // Track best step count? No, because a path can't revisit squares, and we only need ONE valid path
  // per destination! Pruning with a per-(x,y,steps) visited check after we've already visited all
  // reachable exact corridors/rooms helps keep DFS super fast even for roll = 12 in open hallways.
  function dfs(x, y, steps, visited, path) {
    if (steps === roll) {
      recordCorridor(x, y, steps, path);
      return;
    }

    // Can enter an adjacent room through a door from this corridor square
    const doors = getDoorsAtCorridor(x, y);
    for (const door of doors) {
      if (door.roomId === leftRoomId) continue; // Cannot re-enter the room left this turn
      const nextPath = path.concat([{ type: 'room', roomId: door.roomId }]);
      recordRoom(door.roomId, steps + 1, nextPath);
    }

    let movedFurther = false;
    for (const { dx, dy } of ORTHO_DIRS) {
      const nx = x + dx;
      const ny = y + dy;
      if (!isCorridor(nx, ny)) continue;
      const key = coordKey(nx, ny);
      if (visited.has(key)) continue;
      if (occupiedCorridors.has(key)) continue;

      movedFurther = true;
      visited.add(key);
      path.push({ type: 'corridor', x: nx, y: ny });
      dfs(nx, ny, steps + 1, visited, path);
      path.pop();
      visited.delete(key);
    }

    // If this corridor square had no further steps (dead-end or blocked), still track for fallback
    if (!movedFurther && steps > 0) {
      recordCorridor(x, y, steps, path);
    }
  }

  if (startPos.type === 'corridor') {
    const startKey = coordKey(startPos.x, startPos.y);
    const visited = new Set([startKey]);
    const path = [{ type: 'corridor', x: startPos.x, y: startPos.y }];
    dfs(startPos.x, startPos.y, 0, visited, path);
  } else if (startPos.type === 'room') {
    const doors = getDoorsForRoom(startPos.roomId);
    for (const door of doors) {
      const key = coordKey(door.cx, door.cy);
      if (occupiedCorridors.has(key)) continue; // Doorway blocked
      const visited = new Set([key]);
      const path = [
        { type: 'room', roomId: startPos.roomId },
        { type: 'corridor', x: door.cx, y: door.cy },
      ];
      if (roll === 1) {
        recordCorridor(door.cx, door.cy, 1, path);
      } else {
        dfs(door.cx, door.cy, 1, visited, path);
      }
    }
  }

  // Prefer exact full-roll corridors + reachable rooms
  const result = [
    ...rooms.values(),
    ...exactCorridors.values(),
  ];

  if (result.length > 0) {
    return { destinations: result, isFallback: false };
  }

  // Fallback (app ruling): if no full roll or room is reachable, allow longest legal distance
  if (maxDistFound > 0 && longestByDist.has(maxDistFound)) {
    return {
      destinations: [...longestByDist.get(maxDistFound).values()],
      isFallback: true,
    };
  }

  // Completely trapped: stay put
  return { destinations: [], isFallback: false };
}

function getPublicBoardData() {
  return {
    width: WIDTH,
    height: HEIGHT,
    rows: BOARD_ROWS,
    doors: DOORS,
    roomCenters: ROOM_CENTERS,
    secretPassages: SECRET_PASSAGES,
  };
}

module.exports = {
  WIDTH,
  HEIGHT,
  BOARD_ROWS,
  DOORS,
  DOORS_BY_ROOM,
  ROOM_CELLS,
  ROOM_CENTERS,
  SECRET_PASSAGES,
  CHAR_TO_ROOM_ID,
  isInBounds,
  getTile,
  isCorridor,
  coordKey,
  getDoorsAtCorridor,
  getDoorsForRoom,
  verifyBoardIntegrity,
  computeLegalMoves,
  getPublicBoardData,
};
