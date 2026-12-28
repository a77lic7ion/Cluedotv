'use strict';

const assert = require('assert');
const {
  WIDTH,
  HEIGHT,
  BOARD_ROWS,
  DOORS,
  DOORS_BY_ROOM,
  SECRET_PASSAGES,
  ROOM_CELLS,
  CHAR_TO_ROOM_ID,
  verifyBoardIntegrity,
  computeLegalMoves,
  getTile,
} = require('../server/board');
const { ROOMS, SUSPECTS, ROOMS_BY_ID } = require('../server/constants');

console.log('Running board & pathfinding tests...');

const MANHATTAN = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const corridorKey = (p) => `${p.x},${p.y}`;

// 1. Dimensions & integrity
assert.strictEqual(WIDTH, 24);
assert.strictEqual(HEIGHT, 25);
assert.strictEqual(BOARD_ROWS.length, 25);
for (let y = 0; y < HEIGHT; y++) {
  assert.strictEqual(BOARD_ROWS[y].length, 24, `Row ${y} must have length 24`);
}

const errors = verifyBoardIntegrity();
assert.deepStrictEqual(errors, [], `Board integrity errors: ${errors.join('; ')}`);

// 1b. Exact transcription of the text-only classic UK board (24 x 25), verified against the
// reference board image/SVG. Every row and every room/corridor/cellar cell must match.
assert.deepStrictEqual(BOARD_ROWS, [
  '#########.####.#########', // 00
  'KKKKKK#...BBBB...#CCCCCC', // 01
  'KKKKKK..BBBBBBBB..CCCCCC', // 02
  'KKKKKK..BBBBBBBB..CCCCCC', // 03
  'KKKKKK..BBBBBBBB..CCCCCC', // 04
  'KKKKKK..BBBBBBBB...CCCC#', // 05
  '#KKKKK..BBBBBBBB........', // 06
  '........BBBBBBBB.......#', // 07
  '#.................IIIIII', // 08
  'DDDDD.............IIIIII', // 09
  'DDDDDDDD..XXXXX...IIIIII', // 10
  'DDDDDDDD..XXXXX...IIIIII', // 11
  'DDDDDDDD..XXXXX...IIIIII', // 12
  'DDDDDDDD..XXXXX........#', // 13
  'DDDDDDDD..XXXXX...RRRRR#', // 14
  'DDDDDDDD..XXXXX..RRRRRRR', // 15
  '#.........XXXXX..RRRRRRR', // 16
  '.................RRRRRRR', // 17
  '#........HHHHHH...RRRRR#', // 18
  'LLLLLLL..HHHHHH.........', // 19
  'LLLLLLL..HHHHHH........#', // 20
  'LLLLLLL..HHHHHH..SSSSSSS', // 21
  'LLLLLLL..HHHHHH..SSSSSSS', // 22
  'LLLLLLL..HHHHHH..SSSSSSS', // 23
  'LLLLLL#.##HHHH##.#SSSSSS', // 24
], 'BOARD_ROWS must match the transcribed classic text-only board exactly');

// Room square totals on the classic board (excluding the non-walkable centre cellar).
const expectedRoomCells = {
  kitchen: 35,
  ballroom: 52,
  conservatory: 28,
  dining_room: 53,
  billiard_room: 30,
  library: 31,
  lounge: 41,
  hall: 40,
  study: 27,
};
for (const [roomId, count] of Object.entries(expectedRoomCells)) {
  assert.strictEqual(ROOM_CELLS[roomId].length, count, `${roomId} must have ${count} squares`);
}
assert.strictEqual(Object.values(expectedRoomCells).reduce((a, b) => a + b, 0), 337);

// 1c. All six fixed starting squares are corridor squares, and the cellar is non-walkable.
const expectedStarts = {
  scarlett: { x: 7, y: 24 },
  mustard: { x: 0, y: 17 },
  white: { x: 9, y: 0 },
  green: { x: 14, y: 0 },
  peacock: { x: 23, y: 6 },
  plum: { x: 23, y: 19 },
};
assert.strictEqual(SUSPECTS.length, 6);
for (const suspect of SUSPECTS) {
  assert.deepStrictEqual(suspect.start, expectedStarts[suspect.id], `${suspect.id} start square`);
  assert.strictEqual(getTile(suspect.start.x, suspect.start.y), '.', `Start square for ${suspect.id} must be corridor`);
}
for (let y = 10; y <= 16; y++) {
  for (let x = 10; x <= 14; x++) {
    assert.strictEqual(getTile(x, y), 'X', `Cellar (${x},${y}) must not be walkable`);
  }
}

// 2. Exact 17 door counts per PRD v2 §2.2
assert.strictEqual(DOORS.length, 17, 'Total doors must be 17');
assert.strictEqual(DOORS_BY_ROOM.kitchen.length, 1);
assert.strictEqual(DOORS_BY_ROOM.ballroom.length, 4);
assert.strictEqual(DOORS_BY_ROOM.conservatory.length, 1);
assert.strictEqual(DOORS_BY_ROOM.dining_room.length, 2);
assert.strictEqual(DOORS_BY_ROOM.billiard_room.length, 2);
assert.strictEqual(DOORS_BY_ROOM.library.length, 2);
assert.strictEqual(DOORS_BY_ROOM.lounge.length, 1);
assert.strictEqual(DOORS_BY_ROOM.hall.length, 3);
assert.strictEqual(DOORS_BY_ROOM.study.length, 1);

for (const door of DOORS) {
  assert.strictEqual(DOORS_BY_ROOM[door.roomId].includes(door), true);
  assert.strictEqual(getTile(door.cx, door.cy), '.', `Door corridor (${door.cx},${door.cy})`);
  assert.strictEqual(CHAR_TO_ROOM_ID[getTile(door.rx, door.ry)], door.roomId, `Door room square (${door.rx},${door.ry})`);
  assert.strictEqual(MANHATTAN({ x: door.rx, y: door.ry }, { x: door.cx, y: door.cy }), 1, 'Door must join a room edge to a corridor edge');
}
// Every door owns a unique corridor square, so "the square outside a door" is unambiguous.
assert.strictEqual(new Set(DOORS.map((d) => `${d.cx},${d.cy}`)).size, DOORS.length);

// 3. Secret passages
assert.deepStrictEqual(SECRET_PASSAGES, {
  kitchen: 'study',
  study: 'kitchen',
  conservatory: 'lounge',
  lounge: 'conservatory',
});
for (const [from, to] of Object.entries(SECRET_PASSAGES)) {
  assert.strictEqual(SECRET_PASSAGES[to], from, 'Secret passages must be reciprocal');
}

// Helper: independently validate every destination/path returned by computeLegalMoves.
function validateMoves(start, roll, occupied, result) {
  const { destinations, isFallback } = result;
  const occupiedSet = occupied instanceof Set ? occupied : new Set(occupied);
  const leftRoomId = start.type === 'room' ? start.roomId : null;
  const seenIds = new Set();

  for (const dest of destinations) {
    assert(!seenIds.has(dest.id), `Duplicate destination ${dest.id}`);
    seenIds.add(dest.id);
    assert(Array.isArray(dest.path) && dest.path.length >= 2, 'Destination must carry its path');
    assert.strictEqual(dest.steps, dest.path.length - 1, 'steps must match path length - 1');
    assert(dest.steps >= 1 && dest.steps <= roll, `steps ${dest.steps} outside 1..${roll}`);

    const first = dest.path[0];
    if (start.type === 'corridor') {
      assert.deepStrictEqual(first, { type: 'corridor', x: start.x, y: start.y });
    } else {
      assert.deepStrictEqual(first, { type: 'room', roomId: start.roomId });
    }

    if (dest.type === 'corridor') {
      assert.strictEqual(dest.id, `c:${dest.x},${dest.y}`);
      if (isFallback) {
        assert(dest.steps < roll, 'Fallback corridor destinations must be shorter than the roll');
      } else {
        assert.strictEqual(dest.steps, roll, 'Corridor destinations must use the exact roll');
      }
      assert.deepStrictEqual(dest.path[dest.path.length - 1], { type: 'corridor', x: dest.x, y: dest.y });
    } else {
      assert.strictEqual(dest.type, 'room');
      assert.strictEqual(dest.id, `r:${dest.roomId}`);
      assert(ROOMS_BY_ID[dest.roomId], 'Room must exist on board');
      assert(ROOM_CELLS[dest.roomId].length > 0, 'Room must have board squares');
      assert.deepStrictEqual(dest.path[dest.path.length - 1], { type: 'room', roomId: dest.roomId });
    }

    let prev = first;
    const visitedCorridors = new Set();
    if (start.type === 'corridor') visitedCorridors.add(corridorKey(start));

    for (let i = 1; i < dest.path.length; i++) {
      const step = dest.path[i];
      if (step.type === 'corridor') {
        assert(getTile(step.x, step.y) === '.', `Path uses non-corridor (${step.x},${step.y})`);
        if (prev.type === 'corridor') {
          assert.strictEqual(MANHATTAN(prev, step), 1, 'Corridor steps must be orthogonally adjacent');
        } else {
          assert.strictEqual(i, 1, 'Only the start room may be followed directly by a corridor');
          assert.strictEqual(prev.roomId, start.roomId);
          const usesDoor = DOORS.some((d) => d.roomId === prev.roomId && d.cx === step.x && d.cy === step.y);
          assert(usesDoor, 'Leaving a room must use one of its doors');
        }
        const key = corridorKey(step);
        assert(!visitedCorridors.has(key), `Corridor square ${key} was revisited`);
        visitedCorridors.add(key);
        assert(!occupiedSet.has(key), `Path uses occupied corridor square ${key}`);
      } else {
        assert(step.type === 'room');
        assert(prev.type === 'corridor', 'A room can only be entered from a corridor door square');
        const usesDoor = DOORS.some((d) => d.roomId === step.roomId && d.cx === prev.x && d.cy === prev.y);
        assert(usesDoor, 'Entering a room must use a door');
        assert.notStrictEqual(step.roomId, leftRoomId, 'Must not re-enter the room left this turn');
        assert.strictEqual(i, dest.path.length - 1, 'Entering a room must end movement');
      }
      prev = step;
    }

    if (dest.type === 'corridor') {
      assert.strictEqual(prev.type, 'corridor');
      assert.strictEqual(prev.x, dest.x);
      assert.strictEqual(prev.y, dest.y);
    }
  }

  if (isFallback) {
    assert(destinations.length > 0, 'Fallback must have destinations');
    assert(destinations.every((d) => d.type === 'corridor'), 'Fallback is only used when no room is reachable');
    assert(destinations.every((d) => d.steps < roll), 'Fallback only when no exact-roll corridor exists');
    const maxSteps = Math.max(...destinations.map((d) => d.steps));
    assert(destinations.every((d) => d.steps === maxSteps), 'Fallback must offer longest legal distance only');
  }
}

// 4. Exact-amount movement, room entry ends movement, no revisits, no re-entry.
{
  const start = { type: 'corridor', x: 1, y: 7 };
  const result = computeLegalMoves(start, 4, new Set());
  validateMoves(start, 4, new Set(), result);
  assert.strictEqual(result.isFallback, false);
  const rooms = result.destinations.filter((d) => d.type === 'room');
  const corridors = result.destinations.filter((d) => d.type === 'corridor');
  assert(corridors.length > 0, 'Should have corridor destinations');
  assert(rooms.some((r) => r.roomId === 'kitchen' && r.steps === 4), 'Kitchen should be reachable in exactly 4 from (1,7)');

  const kitchenStart = { type: 'room', roomId: 'kitchen' };
  const kitchenRoll2 = computeLegalMoves(kitchenStart, 2, new Set());
  validateMoves(kitchenStart, 2, new Set(), kitchenRoll2);
  const dkeys = kitchenRoll2.destinations.map((d) => (d.type === 'room' ? `r:${d.roomId}` : `${d.x},${d.y}`)).sort();
  assert.deepStrictEqual(dkeys, ['3,7', '4,8', '5,7'], 'Leaving Kitchen costs 1, then 1 more corridor step; cannot re-enter Kitchen');
  assert.strictEqual(kitchenRoll2.destinations.some((d) => d.type === 'room'), false);
}

// 5. No same-room re-entry on a long roll, and no square may be used twice.
{
  const start = { type: 'room', roomId: 'kitchen' };
  const result = computeLegalMoves(start, 6, new Set());
  validateMoves(start, 6, new Set(), result);
  assert(!result.destinations.some((d) => d.roomId === 'kitchen'), 'Must NOT be able to re-enter Kitchen on same turn');

  const ballroomStart = { type: 'room', roomId: 'ballroom' };
  const br = computeLegalMoves(ballroomStart, 6, new Set());
  validateMoves(ballroomStart, 6, new Set(), br);
  assert(!br.destinations.some((d) => d.roomId === 'ballroom'), 'Must NOT re-enter Ballroom via one of its other 3 doors');
  assert(br.destinations.some((d) => d.type === 'room' && d.roomId !== 'ballroom'), 'Should be able to reach other rooms');

  const corridorStart = { type: 'corridor', x: 9, y: 17 };
  const cr = computeLegalMoves(corridorStart, 2, new Set());
  validateMoves(corridorStart, 2, new Set(), cr);
  assert(!cr.destinations.some((d) => d.type === 'corridor' && d.x === 9 && d.y === 17), 'Must not return to the starting corridor square');
}

// 6. Blocked doors / occupied corridor squares: cannot pass through, stop on, or enter a door they guard.
{
  // Kitchen's only outside-door square (4,7) is blocked.
  const kitchenStart = { type: 'room', roomId: 'kitchen' };
  const blocked = computeLegalMoves(kitchenStart, 6, new Set(['4,7']));
  validateMoves(kitchenStart, 6, new Set(['4,7']), blocked);
  assert.strictEqual(blocked.destinations.length, 0, 'Kitchen should have no exits when (4,7) is blocked');
  assert.strictEqual(blocked.isFallback, false);

  // From (3,7), the Kitchen doorway square (4,7) is occupied: entering Kitchen is blocked.
  const outside = { type: 'corridor', x: 3, y: 7 };
  const blockedEntry = computeLegalMoves(outside, 2, new Set(['4,7']));
  validateMoves(outside, 2, new Set(['4,7']), blockedEntry);
  assert(!blockedEntry.destinations.some((d) => d.roomId === 'kitchen'), 'Occupied doorway square must block entering Kitchen');

  // A blocked corridor square cannot be passed through even when the roll would continue.
  const longStart = { type: 'corridor', x: 9, y: 17 };
  const occupied = new Set(['12,8', '11,9', '8,10', '7,9']);
  const through = computeLegalMoves(longStart, 12, occupied);
  validateMoves(longStart, 12, occupied, through);
  for (const key of occupied) {
    assert(!through.destinations.some((d) => d.type === 'corridor' && `${d.x},${d.y}` === key));
  }

  // All four Ballroom doors blocked -> trapped.
  const ballroomStart = { type: 'room', roomId: 'ballroom' };
  const allFour = new Set(['7,5', '9,8', '14,8', '16,5']);
  const trapped = computeLegalMoves(ballroomStart, 3, allFour);
  validateMoves(ballroomStart, 3, allFour, trapped);
  assert.strictEqual(trapped.destinations.length, 0, 'Ballroom has no legal exit when all 4 doorway squares are occupied');
}

// 7. Longest-distance fallback (§2.5 app ruling)
{
  // Kitchen's only door is open at (4,7), but the squares beyond it are occupied.
  // No exact-roll move and no room is reachable; the longest legal move is the 1-step exit.
  const start = { type: 'room', roomId: 'kitchen' };
  const occupied = new Set(['3,7', '5,7', '4,8']);
  const { destinations, isFallback } = computeLegalMoves(start, 5, occupied);
  validateMoves(start, 5, occupied, { destinations, isFallback });
  assert.strictEqual(isFallback, true, 'Should fall back to longest legal distance (1 step to 4,7)');
  assert.strictEqual(destinations.length, 1);
  assert.strictEqual(destinations[0].type, 'corridor');
  assert.strictEqual(destinations[0].x, 4);
  assert.strictEqual(destinations[0].y, 7);
  assert.strictEqual(destinations[0].steps, 1);
}

// 8. Full-board pathfinding sweep from every starting square and every room, validating all paths.
for (const suspect of SUSPECTS) {
  const start = { type: 'corridor', x: suspect.start.x, y: suspect.start.y };
  for (let roll = 2; roll <= 12; roll++) {
    const result = computeLegalMoves(start, roll, new Set());
    validateMoves(start, roll, new Set(), result);
    assert(result.destinations.length > 0, `${suspect.id} start should have legal moves for roll ${roll}`);
    assert.strictEqual(result.isFallback, false, `${suspect.id} start should not need fallback with an open board for roll ${roll}`);
  }
}
for (const room of ROOMS) {
  const start = { type: 'room', roomId: room.id };
  for (const roll of [2, 3, 4, 5, 6, 7, 8, 10, 12]) {
    const result = computeLegalMoves(start, roll, new Set());
    validateMoves(start, roll, new Set(), result);
    assert(result.destinations.length > 0, `${room.id} should have legal moves for roll ${roll} on an open board`);
  }
}
{
  const start = { type: 'room', roomId: 'conservatory' };
  const result = computeLegalMoves(start, 6, new Set());
  validateMoves(start, 6, new Set(), result);
  assert(result.destinations.some((d) => d.type === 'room' && d.roomId === 'ballroom'), 'Conservatory should reach Ballroom by walking');
  assert(!result.destinations.some((d) => d.roomId === 'conservatory'), 'Conservatory cannot be re-entered this turn');
}

// 9. Performance sanity test for max roll 12 in a busy hallway.
{
  const start = { type: 'corridor', x: 9, y: 17 };
  const t0 = Date.now();
  const { destinations } = computeLegalMoves(start, 12, new Set());
  const elapsed = Date.now() - t0;
  validateMoves(start, 12, new Set(), { destinations, isFallback: false });
  console.log(`  Roll 12 DFS from (9,17): ${destinations.length} destinations in ${elapsed}ms`);
  assert(destinations.length >= 50, 'Roll 12 should find many destinations');
  assert(elapsed < 2000, `DFS took too long: ${elapsed}ms`);
}

console.log('✅ All board & pathfinding tests passed!');
