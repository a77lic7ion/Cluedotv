'use strict';

// Classic Waddingtons UK Cluedo definitions (21 cards total)

const SUSPECTS = [
  { id: 'scarlett', name: 'Miss Scarlett', short: 'SC', color: '#dc2626', textColor: '#ffffff', start: { x: 7, y: 24 } },
  { id: 'mustard',  name: 'Colonel Mustard', short: 'MU', color: '#eab308', textColor: '#1f2937', start: { x: 0, y: 17 } },
  { id: 'white',    name: 'Mrs. White', short: 'WH', color: '#f3f4f6', textColor: '#111827', start: { x: 9, y: 0 } },
  { id: 'green',    name: 'Reverend Green', short: 'GR', color: '#16a34a', textColor: '#ffffff', start: { x: 14, y: 0 } },
  { id: 'peacock',  name: 'Mrs. Peacock', short: 'PE', color: '#2563eb', textColor: '#ffffff', start: { x: 23, y: 6 } },
  { id: 'plum',     name: 'Professor Plum', short: 'PL', color: '#9333ea', textColor: '#ffffff', start: { x: 23, y: 19 } },
];

const WEAPONS = [
  { id: 'candlestick', name: 'Candlestick', icon: '🕯️' },
  { id: 'dagger',      name: 'Dagger',      icon: '🗡️' },
  { id: 'lead_piping', name: 'Lead Piping', icon: '🔧' },
  { id: 'revolver',    name: 'Revolver',    icon: '🔫' },
  { id: 'rope',        name: 'Rope',        icon: '🪢' },
  { id: 'spanner',     name: 'Spanner',     icon: '🛠️' },
];

const ROOMS = [
  { id: 'kitchen',      name: 'Kitchen',       code: 'K', passageTo: 'study' },
  { id: 'ballroom',     name: 'Ballroom',      code: 'B', passageTo: null },
  { id: 'conservatory', name: 'Conservatory',  code: 'C', passageTo: 'lounge' },
  { id: 'dining_room',  name: 'Dining Room',   code: 'D', passageTo: null },
  { id: 'billiard_room',name: 'Billiard Room', code: 'I', passageTo: null },
  { id: 'library',      name: 'Library',       code: 'R', passageTo: null },
  { id: 'lounge',       name: 'Lounge',        code: 'L', passageTo: 'conservatory' },
  { id: 'hall',         name: 'Hall',          code: 'H', passageTo: null },
  { id: 'study',        name: 'Study',         code: 'S', passageTo: 'kitchen' },
];

const ALL_CARDS = [
  ...SUSPECTS.map((s) => ({ id: s.id, name: s.name, category: 'suspect' })),
  ...WEAPONS.map((w) => ({ id: w.id, name: w.name, category: 'weapon' })),
  ...ROOMS.map((r) => ({ id: r.id, name: r.name, category: 'room' })),
];

const CARDS_BY_ID = Object.fromEntries(ALL_CARDS.map((c) => [c.id, c]));
const SUSPECTS_BY_ID = Object.fromEntries(SUSPECTS.map((s) => [s.id, s]));
const WEAPONS_BY_ID = Object.fromEntries(WEAPONS.map((w) => [w.id, w]));
const ROOMS_BY_ID = Object.fromEntries(ROOMS.map((r) => [r.id, r]));

const PHASES = {
  LOBBY: 'LOBBY',
  AWAIT_ACTION: 'AWAIT_ACTION',
  MOVING: 'MOVING',
  MAY_SUGGEST: 'MAY_SUGGEST',
  DISPROVING: 'DISPROVING',
  POST_SUGGEST: 'POST_SUGGEST',
  GAME_OVER: 'GAME_OVER',
};

const MIN_PLAYERS = 3;
const MAX_PLAYERS = 6;

module.exports = {
  SUSPECTS,
  WEAPONS,
  ROOMS,
  ALL_CARDS,
  CARDS_BY_ID,
  SUSPECTS_BY_ID,
  WEAPONS_BY_ID,
  ROOMS_BY_ID,
  PHASES,
  MIN_PLAYERS,
  MAX_PLAYERS,
};
