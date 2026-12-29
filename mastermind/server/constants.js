'use strict';

// Original 1972 Invicta Mastermind: 4 code pegs, 6 colours, duplicates allowed, no blanks.
// Black and white are code colours in the 1972 set; key pins are black (exact) and white (colour only).
const COLOURS = [
  { id: 'red',    name: 'Red',    initial: 'R', hex: '#e02a1c', textColor: '#ffffff' },
  { id: 'blue',   name: 'Blue',   initial: 'B', hex: '#1c64e0', textColor: '#ffffff' },
  { id: 'green',  name: 'Green',  initial: 'G', hex: '#22a83c', textColor: '#ffffff' },
  { id: 'yellow', name: 'Yellow', initial: 'Y', hex: '#f2c418', textColor: '#5c4700' },
  { id: 'black',  name: 'Black',  initial: 'K', hex: '#262626', textColor: '#eeeeee' },
  { id: 'white',  name: 'White',  initial: 'W', hex: '#efe9dc', textColor: '#5a5142' },
];

const COLOUR_IDS = COLOURS.map((c) => c.id);
const COLOURS_BY_ID = Object.fromEntries(COLOURS.map((c) => [c.id, c]));
const CODE_LENGTH = 4;

const PHASES = {
  LOBBY: 'LOBBY',
  CODE_SETTING: 'CODE_SETTING',
  GUESSING: 'GUESSING',
  ROUND_OVER: 'ROUND_OVER',
  MATCH_OVER: 'MATCH_OVER',
};

const SEATS = ['A', 'B'];
const ALLOWED_GAMES_PER_MATCH = [2, 4, 6];
const ALLOWED_TURNS_PER_GAME = [8, 10, 12];
const ALLOWED_SPEEDS = [1, 2, 3];

const DEFAULT_GAMES_PER_MATCH = 4;
const DEFAULT_TURNS_PER_GAME = 10;
const DEFAULT_FIRST_CODEMAKER_SEAT = 'A';
const DEFAULT_SPEED = 2;

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // Ambiguous-free (no I or O)
const MAX_NAME_LENGTH = 20;

// Presentation pacing base durations at speed 1; divided by speed (1, 2 or 3).
const BOT_STEP_BASE_MS = 600;
const ROUND_PAUSE_BASE_MS = 2400;

module.exports = {
  COLOURS,
  COLOUR_IDS,
  COLOURS_BY_ID,
  CODE_LENGTH,
  PHASES,
  SEATS,
  ALLOWED_GAMES_PER_MATCH,
  ALLOWED_TURNS_PER_GAME,
  ALLOWED_SPEEDS,
  DEFAULT_GAMES_PER_MATCH,
  DEFAULT_TURNS_PER_GAME,
  DEFAULT_FIRST_CODEMAKER_SEAT,
  DEFAULT_SPEED,
  ROOM_CODE_ALPHABET,
  MAX_NAME_LENGTH,
  BOT_STEP_BASE_MS,
  ROUND_PAUSE_BASE_MS,
};
