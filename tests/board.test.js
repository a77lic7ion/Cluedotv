'use strict';

const assert = require('assert');
const {
  WIDTH,
  HEIGHT,
  BOARD_ROWS,
  DOORS,
  DOORS_BY_ROOM,
  SECRET_PASSAGES,
  verifyBoardIntegrity,
  computeLegalMoves,
  getTile,
} = require('../server/board');

console.log('Running board & pathfinding tests...');

// 1. Dimensions & integrity
assert.strictEqual(WIDTH, 24);
assert.strictEqual(HEIGHT, 25);
assert.strictEqual(BOARD_ROWS.length, 25);
for (let y = 0; y < HEIGHT; y++) {
  assert.strictEqual(BOARD_ROWS[y].length, 24, `Row ${y} must have length 24`);
}

const errors = verifyBoardIntegrity();
assert.deepStrictEqual(errors, [], `Board integrity errors: ${errors.join('; ')}`);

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

// 3. Secret passages
assert.strictEqual(SECRET_PASSAGES.kitchen, 'study');
assert.strictEqual(SECRET_PASSAGES.study, 'kitchen');
assert.strictEqual(SECRET_PASSAGES.conservatory, 'lounge');
assert.strictEqual(SECRET_PASSAGES.lounge, 'conservatory');

// 4. Cellar non-walkable
assert.strictEqual(getTile(12, 13), 'X');

// 5. Exact roll movement (corridor destinations must have steps === roll)
{
  const { destinations, isFallback } = computeLegalMoves(
    { type: 'corridor', x: 1, y: 7 },
    4,
    new Set()
  );
  assert.strictEqual(isFallback, false);
  const corridors = destinations.filter((d) => d.type === 'corridor');
  const rooms = destinations.filter((d) => d.type === 'room');
  assert(corridors.length > 0, 'Should have corridor destinations');
  for (const c of corridors) {
    assert.strictEqual(c.steps, 4, `Corridor dest ${c.id} must use exact roll 4, got ${c.steps}`);
    // No repeated square in path
    const seen = new Set();
    for (const step of c.path) {
      const k = step.type === 'corridor' ? `${step.x},${step.y}` : `r:${step.roomId}`;
      assert(!seen.has(k), `Repeated square ${k} in path`);
      seen.add(k);
    }
  }
  // Kitchen door is at (4,7)->(4,6): distance 3 from (1,7) + 1 step in = 4!
  assert(rooms.some((r) => r.roomId === 'kitchen' && r.steps <= 4), 'Kitchen should be reachable with roll 4 from (1,7)');
}

// 6. No same-room re-entry on same turn
{
  const { destinations } = computeLegalMoves(
    { type: 'room', roomId: 'kitchen' },
    6,
    new Set()
  );
  const rooms = destinations.filter((d) => d.type === 'room');
  assert(!rooms.some((r) => r.roomId === 'kitchen'), 'Must NOT be able to re-enter Kitchen on same turn');
}

// 7. Blocked door prevents exit from 1-door room
{
  const { destinations } = computeLegalMoves(
    { type: 'room', roomId: 'kitchen' },
    6,
    new Set(['4,7']) // Block Kitchen's only door
  );
  assert.strictEqual(destinations.length, 0, 'Kitchen should have no exits when (4,7) is blocked');
}

// 8. Blocked corridor pawn cannot be passed through
{
  // Kitchen exit (4,7) is open, surround it on left/right/down with pawns
  const { destinations, isFallback } = computeLegalMoves(
    { type: 'room', roomId: 'kitchen' },
    5,
    new Set(['3,7', '5,7', '4,8'])
  );
  assert.strictEqual(isFallback, true, 'Should fall back to longest legal distance (1 step to 4,7)');
  assert.strictEqual(destinations.length, 1);
  assert.strictEqual(destinations[0].x, 4);
  assert.strictEqual(destinations[0].y, 7);
  assert.strictEqual(destinations[0].steps, 1);
}

// 9. Performance sanity test for max roll 12 in open hallway
{
  const t0 = Date.now();
  const { destinations } = computeLegalMoves(
    { type: 'corridor', x: 9, y: 17 },
    12,
    new Set()
  );
  const elapsed = Date.now() - t0;
  assert(destinations.length > 0, 'Roll 12 should find destinations');
  console.log(`  Roll 12 DFS from (9,17): ${destinations.length} destinations in ${elapsed}ms`);
  assert(elapsed < 5000, `DFS took too long: ${elapsed}ms`);
}

console.log('✅ All board & pathfinding tests passed!');
