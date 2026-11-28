import { Chessground } from '../vendor/chessground.min.js';

export const cgColor = (c) => (c === 'w' ? 'white' : 'black');

export function legalDests(chess) {
  const m = new Map();
  for (const mv of chess.moves({ verbose: true })) {
    if (!m.has(mv.from)) m.set(mv.from, []);
    m.get(mv.from).push(mv.to);
  }
  return m;
}

export function makeBoard(el, cfg = {}) {
  return Chessground(el, {
    coordinates: true,
    animation: { enabled: true, duration: 160 },
    highlight: { lastMove: true, check: true },
    drawable: { enabled: false },
    ...cfg,
  });
}

export const arrow = (uci, brush = 'green') => (uci && uci.length >= 4 ? { orig: uci.slice(0, 2), dest: uci.slice(2, 4), brush } : null);

// Sets an eval bar's white share from a stored score (White's point of view).
export function setEvalBar(el, v, orientation) {
  let share;
  if (Math.abs(v) > 20000) share = v > 0 ? 1 : 0;
  else share = 1 / (1 + Math.exp(-0.00368208 * v));
  const inner = el.firstElementChild;
  inner.style.height = (orientation === 'white' ? share : 1 - share) * 100 + '%';
  inner.style.background = orientation === 'white' ? '#f2f2f2' : '#333';
  el.style.background = orientation === 'white' ? '#333' : '#f2f2f2';
}
