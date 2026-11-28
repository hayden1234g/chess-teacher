// Turns a Chess.com API game into the compact record the app and the daily job store.
import { parsePgnMoves } from './review.js';

const DRAWS = new Set(['agreed', 'repetition', 'stalemate', 'insufficient', '50move', 'timevsinsufficient']);

export function compactGame(g, user) {
  user = user.toLowerCase();
  const c = g.white.username.toLowerCase() === user ? 'w' : 'b';
  const mine = c === 'w' ? g.white : g.black;
  const opp = c === 'w' ? g.black : g.white;
  const res = mine.result === 'win' ? 'W' : DRAWS.has(mine.result) ? 'D' : 'L';
  const { sans, clocks } = parsePgnMoves(g.pgn || '');
  return {
    id: g.url.split('/').pop(),
    url: g.url,
    t: g.end_time,
    tc: g.time_control,
    tcl: g.time_class,
    rated: g.rated,
    rules: g.rules,
    c,
    r: mine.rating,
    or: opp.rating,
    opp: opp.username,
    res,
    how: res === 'W' ? opp.result : mine.result,
    eco: g.eco ? decodeURIComponent(g.eco.split('/').pop()).replace(/-/g, ' ').replace(/\s+\d.*$/, '') : '',
    acc: g.accuracies ? [g.accuracies[c === 'w' ? 'white' : 'black'], g.accuracies[c === 'w' ? 'black' : 'white']] : null,
    m: sans.join(' '),
    k: clocks.map((x) => (x == null ? null : Math.round(x))),
  };
}

export const isStandard = (g) => g.rules === 'chess' && !!g.pgn && (!g.initial_setup || g.initial_setup.startsWith('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w'));
