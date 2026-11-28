// A computer opponent with a strength level and a playing style.
// Stockfish lists candidate moves; the level decides how far from the best move it may stray
// (and how often it slips), the style decides which of the acceptable moves it likes.
import { Chess } from '../vendor/chess.js';
import { encode, winProb } from './review.js';

// Strength levels. depth: search depth; multipv: candidates considered;
// margin: how much win chance it will give up for a move it likes;
// noise: randomness; slip: chance per move of picking from a wider, worse set.
export const BOT_LEVELS = [
  // care: how much it minds giving up win chance on normal moves (low = sloppy); slip: chance of a real blunder
  { depth: 1, multipv: 10, margin: 0.3, care: 1.5, noise: 0.1, slip: 0.12 },
  { depth: 2, multipv: 10, margin: 0.25, care: 2, noise: 0.1, slip: 0.1 },
  { depth: 3, multipv: 8, margin: 0.2, care: 2.5, noise: 0.1, slip: 0.085 },
  { depth: 4, multipv: 8, margin: 0.16, care: 3, noise: 0.1, slip: 0.07 },
  { depth: 5, multipv: 8, margin: 0.12, care: 4, noise: 0.1, slip: 0.06 },
  { depth: 6, multipv: 6, margin: 0.09, care: 5, noise: 0.08, slip: 0.05 },
  { depth: 7, multipv: 6, margin: 0.07, care: 7, noise: 0.06, slip: 0.035 },
  { depth: 9, multipv: 5, margin: 0.04, care: 12, noise: 0.04, slip: 0.015 },
  { depth: 12, multipv: 4, margin: 0.015, care: 25, noise: 0.01, slip: 0 },
];

export const STYLE_PRESETS = {
  Balanced: { aggression: 0, tactics: 0 },
  Attacker: { aggression: 0.8, tactics: 0.5 },
  'Brick wall': { aggression: -0.8, tactics: -0.3 },
  Trickster: { aggression: 0.3, tactics: 0.9 },
  Grinder: { aggression: -0.3, tactics: -0.8 },
};

const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const dist = (a, b) => Math.max(Math.abs(a.charCodeAt(0) - b.charCodeAt(0)), Math.abs(+a[1] - +b[1]));
const kingSq = (c, color) => { for (const row of c.board()) for (const p of row) if (p && p.type === 'k' && p.color === color) return p.square; return null; };
const CENTER = new Set(['d4', 'e4', 'd5', 'e5', 'c4', 'f4', 'c5', 'f5', 'c3', 'd3', 'e3', 'f3', 'c6', 'd6', 'e6', 'f6']);

// Style features of a move, each roughly in [-1, 1].
export function features(fen, uci) {
  const c = new Chess(fen);
  const me = c.turn();
  const opp = me === 'w' ? 'b' : 'w';
  const theirK = kingSq(c, opp);
  const myK = kingSq(c, me);
  let m;
  try { m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }); } catch { return null; }
  const f = { attack: 0, solid: 0, forcing: 0, quiet: 0 };
  // aggression: towards their king, checks, pawn storms on their king's side, attacking squares near their king
  if (theirK) {
    f.attack += Math.max(-1, Math.min(1, (dist(m.from, theirK) - dist(m.to, theirK)) / 3));
    if (m.piece === 'p' && Math.abs(m.to.charCodeAt(0) - theirK.charCodeAt(0)) <= 1 && m.piece !== 'k') f.attack += 0.5;
    let near = 0;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const sq = String.fromCharCode(theirK.charCodeAt(0) + dx) + (+theirK[1] + dy);
      if (/^[a-h][1-8]$/.test(sq) && c.attackers(sq, me).length) near++;
    }
    f.attack += near / 6;
  }
  if (m.san.includes('+')) f.attack += 0.5;
  // solidity: castling, trades (especially queens), staying near own king, defending loose pieces
  if (m.san.startsWith('O-O')) f.solid += 1;
  if (m.captured && VAL[m.captured] >= VAL[m.piece] - 0.5 && m.piece !== 'p') f.solid += m.captured === 'q' ? 1 : 0.4;
  if (myK && m.piece !== 'k') f.solid += Math.max(-0.5, Math.min(0.5, (dist(m.from, myK) - dist(m.to, myK)) / 4));
  if (m.piece === 'p' && myK && Math.abs(m.from.charCodeAt(0) - myK.charCodeAt(0)) <= 1) f.solid -= 0.6; // pushing pawns in front of own king
  // tactics: forcing moves and threats
  if (m.captured) f.forcing += 0.6;
  if (m.san.includes('+')) f.forcing += 0.6;
  for (const row of c.board()) for (const p of row) {
    if (!p || p.color !== opp || p.type === 'k') continue;
    if (c.attackers(p.square, me).includes(m.to) && (VAL[p.type] > VAL[m.piece] || !c.attackers(p.square, opp).length)) f.forcing += 0.4;
  }
  // positional: quiet development and central squares
  if (!m.captured && !m.san.includes('+')) f.quiet += 0.4;
  if (CENTER.has(m.to)) f.quiet += 0.3;
  if ((m.piece === 'n' || m.piece === 'b') && (m.from[1] === '1' || m.from[1] === '8')) f.quiet += 0.4;
  for (const k of Object.keys(f)) f[k] = Math.max(-1, Math.min(1, f[k]));
  return f;
}

// Picks a move. engine: UciEngine with analyseMulti. style: { aggression, tactics } in [-1, 1].
// Returns { uci, san, lossEstimate }.
export async function botMove(engine, fen, level, style = STYLE_PRESETS.Balanced, rnd = Math.random) {
  const L = BOT_LEVELS[Math.max(0, Math.min(BOT_LEVELS.length - 1, level))];
  const side = fen.split(' ')[1];
  const lines = (await engine.analyseMulti(fen, { depth: L.depth, multipv: L.multipv })).filter((l) => l.pv?.length);
  if (!lines.length) return null;
  const wp = (l) => { const v = winProb(encode(l)); return side === 'w' ? v : 1 - v; };
  const best = wp(lines[0]);
  if (rnd() < L.slip) {
    // A human-style lapse: a quick, shallow look at every legal move and any one of them, however bad.
    const all = (await engine.analyseMulti(fen, { depth: 1, multipv: 60 })).filter((l) => l.pv?.length);
    const b1 = all.length ? wp(all[0]) : 0;
    // prefer a real blunder (costs 15-60% win chance), the way humans hang pieces; else any move
    const bad = all.filter((l) => { const x = b1 - wp(l); return x >= 0.15 && x <= 0.6; });
    const pool = bad.length ? bad : all;
    const pickL = pool[Math.floor(rnd() * pool.length)] || lines[0];
    const c0 = new Chess(fen);
    const m0 = c0.move({ from: pickL.pv[0].slice(0, 2), to: pickL.pv[0].slice(2, 4), promotion: pickL.pv[0][4] });
    return { uci: pickL.pv[0], san: m0.san, lossEstimate: null, slip: true };
  }
  const slipping = false;
  const margin = L.margin;
  let pick = null;
  let top = -Infinity;
  for (const l of lines) {
    const loss = Math.max(0, best - wp(l));
    if (loss > margin && l !== lines[0]) continue;
    const f = features(fen, l.pv[0]);
    if (!f) continue;
    const a = style.aggression || 0;
    const t = style.tactics || 0;
    const taste = (a > 0 ? a * f.attack : -a * f.solid) + (t > 0 ? t * f.forcing : -t * f.quiet);
    // gumbel noise for natural variety
    const g = -Math.log(-Math.log(Math.max(1e-9, rnd())));
    const u = -loss * L.care + 0.12 * taste + L.noise * g; // stronger style weights shift strength by hundreds of points (measured), so keep it mild
    if (u > top) { top = u; pick = { line: l, loss }; }
  }
  const c = new Chess(fen);
  const u = pick.line.pv[0];
  const m = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
  return { uci: u, san: m.san, lossEstimate: pick.loss };
}
