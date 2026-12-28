'use strict';

const { SUSPECTS, WEAPONS, ROOMS, PHASES } = require('./constants');
const { ROOM_CENTERS, SECRET_PASSAGES } = require('./board');

// Public-safe table talk. These lines never mention the bot's hand, other
// players' cards or the envelope; they only describe the action the bot is
// about to take, which the table is about to see anyway.
const FLAVOR_LINES = {
  roll: [
    "Let's see what the dice say...",
    'Come on, lucky dice...',
    'Where will these dice take me?',
  ],
  corridor: [
    'Just a quick stroll...',
    'Taking the scenic route...',
    'Let me check this hallway...',
  ],
  end: [
    "That's all from me for now.",
    "Nothing more to add - next player!",
    "I'll end my turn here.",
  ],
};

function pickLine(lines) {
  return lines[Math.floor(Math.random() * lines.length)];
}

/**
 * Fair, non-cheating Cluedo AI controller.
 * Each bot maintains its own private deduction notebook based ONLY on:
 * - Its own dealt hand
 * - Cards privately shown to it when others disprove its suggestions
 * - Rooms/suspects/weapons seen during play
 *
 * It NEVER reads `game.solution` or other players' hands.
 */
class BotBrain {
  constructor(playerId) {
    this.playerId = playerId;
    this.seenCards = new Set(); // cardIds known NOT to be in the envelope
    this.shownToPlayer = new Map(); // "targetPlayerId:cardId" -> count
  }

  seedHand(handCardIds) {
    for (const cid of handCardIds) {
      this.seenCards.add(cid);
    }
  }

  recordRevealedCard(cardId) {
    this.seenCards.add(cardId);
  }

  recordShownTo(targetPlayerId, cardId) {
    const k = `${targetPlayerId}:${cardId}`;
    this.shownToPlayer.set(k, (this.shownToPlayer.get(k) || 0) + 1);
  }

  getUnknown(items) {
    return items.filter((item) => !this.seenCards.has(item.id));
  }

  /**
   * Returns a single accusation object when the bot has logically solved all 3 categories.
   */
  getCertainAccusation() {
    const unkSuspects = this.getUnknown(SUSPECTS);
    const unkWeapons = this.getUnknown(WEAPONS);
    const unkRooms = this.getUnknown(ROOMS);
    if (unkSuspects.length === 1 && unkWeapons.length === 1 && unkRooms.length === 1) {
      return {
        suspectId: unkSuspects[0].id,
        weaponId: unkWeapons[0].id,
        roomId: unkRooms[0].id,
      };
    }
    return null;
  }

  /**
   * Choose the best action for a bot during its turn or disprove check.
   * Returns { type, payload? } or null if nothing to do.
   */
  decide(game) {
    const player = game.players.get(this.playerId);
    if (!player) return null;

    // 1. Disprove prompt (works even if eliminated!)
    if (
      game.phase === PHASES.DISPROVING &&
      game.pendingDisprove &&
      game.pendingDisprove.disproverId === this.playerId
    ) {
      const { matchingCardIds, suggesterId } = game.pendingDisprove;
      // Prefer a card already shown to this suggester to leak minimal new info
      const sorted = matchingCardIds.slice().sort((a, b) => {
        const ca = this.shownToPlayer.get(`${suggesterId}:${a}`) || 0;
        const cb = this.shownToPlayer.get(`${suggesterId}:${b}`) || 0;
        return cb - ca;
      });
      const cardId = sorted[0];
      this.recordShownTo(suggesterId, cardId);
      return { type: 'disprove', payload: { cardId }, thought: 'I can show you one of those!' };
    }

    if (player.eliminated) return null;

    // Must be active player for turn actions
    const active = game.getCurrentPlayer();
    if (!active || active.id !== this.playerId) return null;

    // 2. If solved logically and accusation is legal right now -> accuse!
    if (game.canAccuseNow(player)) {
      const certain = this.getCertainAccusation();
      if (certain) {
        return { type: 'accuse', payload: certain, thought: "I've worked it out - time to accuse!" };
      }
    }

    // 3. AWAIT_ACTION
    if (game.phase === PHASES.AWAIT_ACTION) {
      if (game.canStayAndSuggest(player)) {
        return { type: 'stay', thought: "I'm already in the right room - time to suggest." };
      }
      if (game.canUsePassage(player)) {
        const curRoomId = game.suspectPositions[player.suspectId].roomId;
        const targetRoomId = SECRET_PASSAGES[curRoomId];
        const targetRoom = ROOMS.find((r) => r.id === targetRoomId);
        // Prefer secret passage if target room is still unknown
        if (!this.seenCards.has(targetRoomId)) {
          return {
            type: 'use_passage',
            thought: `Secret passage to the ${targetRoom ? targetRoom.name : 'next room'}? Don't mind if I do!`,
          };
        }
      }
      return { type: 'roll', thought: pickLine(FLAVOR_LINES.roll) };
    }

    // 4. MOVING
    if (game.phase === PHASES.MOVING) {
      const moves = game.validMoves;
      if (moves.length === 0) return null;

      // Prefer an unknown room first, then any room
      const roomMoves = moves.filter((m) => m.type === 'room');
      if (roomMoves.length > 0) {
        const unknownRoomMoves = roomMoves.filter((m) => !this.seenCards.has(m.roomId));
        const pool = unknownRoomMoves.length > 0 ? unknownRoomMoves : roomMoves;
        const pick = pool[Math.floor(Math.random() * pool.length)];
        const roomName = ROOMS.find((r) => r.id === pick.roomId)?.name || 'room';
        return {
          type: 'move',
          payload: { destinationId: pick.id },
          thought: `Next stop: the ${roomName}!`,
        };
      }

      // Otherwise pick corridor square closest to nearest unknown room (or any room)
      const targetRooms = this.getUnknown(ROOMS);
      const roomPool = targetRooms.length > 0 ? targetRooms : ROOMS;

      let bestMove = moves[0];
      let bestDist = Infinity;
      for (const m of moves) {
        for (const r of roomPool) {
          const c = ROOM_CENTERS[r.id];
          const d = Math.abs(m.x - c.x) + Math.abs(m.y - c.y);
          if (d < bestDist) {
            bestDist = d;
            bestMove = m;
          }
        }
      }
      return {
        type: 'move',
        payload: { destinationId: bestMove.id },
        thought: pickLine(FLAVOR_LINES.corridor),
      };
    }

    // 5. MAY_SUGGEST
    if (game.phase === PHASES.MAY_SUGGEST) {
      if (game.canSuggestNow(player)) {
        const unkSuspects = this.getUnknown(SUSPECTS);
        const unkWeapons = this.getUnknown(WEAPONS);

        const suspectPool = unkSuspects.length > 0 ? unkSuspects : SUSPECTS;
        const weaponPool = unkWeapons.length > 0 ? unkWeapons : WEAPONS;

        const suspectPick = suspectPool[Math.floor(Math.random() * suspectPool.length)];
        const weaponPick = weaponPool[Math.floor(Math.random() * weaponPool.length)];
        const roomId = game.suspectPositions[player.suspectId]?.roomId;
        const roomName = ROOMS.find((r) => r.id === roomId)?.name || 'this room';

        return {
          type: 'suggest',
          payload: { suspectId: suspectPick.id, weaponId: weaponPick.id },
          thought: `What about ${suspectPick.name} with the ${weaponPick.name} in the ${roomName}?`,
        };
      }
      return { type: 'end', thought: pickLine(FLAVOR_LINES.end) };
    }

    // 6. POST_SUGGEST
    if (game.phase === PHASES.POST_SUGGEST) {
      return { type: 'end', thought: pickLine(FLAVOR_LINES.end) };
    }

    return null;
  }
}

module.exports = { BotBrain };
