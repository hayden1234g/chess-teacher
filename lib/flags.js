// Flags for mistakes you keep making: exact repeats, rising (or falling) kinds of mistakes,
// and what changed between rating stretches.
import { Chess } from '../vendor/chess.js';
import { family } from './openings.js';
import { VERSION } from './review.js';

export const GROUPS = {
  hanging: { label: 'Leaving pieces unprotected', tags: ['hung_piece', 'left_hanging', 'removed_defender', 'loses_material'] },
  tactics: { label: "Missing your opponent's tactic (forks, mating attacks)", tags: ['allowed_fork', 'allowed_mate'] },
  missed: { label: 'Missing a win of material or mate', tags: ['missed_win', 'missed_fork', 'missed_mate', 'missed_pawn'] },
  pawns: { label: 'Dropping pawns', tags: ['drops_pawn'] },
  quiet: { label: 'Quiet moves that make your position worse', tags: ['positional'] },
  rushed: { label: 'Bad moves played in 3 seconds or less', tags: ['rushed'] },
};
const groupOf = (tags) => Object.keys(GROUPS).filter((k) => GROUPS[k].tags.some((t) => tags.includes(t)));

// Per-game rates of each group for a list of analyzed games (your mistakes and blunders only).
function rates(games, an) {
  const r = Object.fromEntries(Object.keys(GROUPS).map((k) => [k, 0]));
  let n = 0;
  for (const g of games) {
    const a = an[g.id];
    if (!a || (a.v || 1) !== VERSION) continue; // labels changed between versions; don't mix them
    n++;
    const mine = g.c === 'w' ? 0 : 1;
    for (let i = mine; i < a.c.length; i += 2) if (a.c[i] >= 2 && a.ex[i]) for (const k of groupOf(a.ex[i].tags)) r[k]++;
  }
  return { n, counts: r };
}

// Is the per-game rate in `a` different from `b`? Poisson-style z score on counts.
function shift(a, b, k) {
  if (a.n < 40 || b.n < 40) return null;
  const ra = a.counts[k] / a.n;
  const rb = b.counts[k] / b.n;
  const se = Math.sqrt(a.counts[k] / a.n ** 2 + b.counts[k] / b.n ** 2) || 1;
  const z = (ra - rb) / se;
  return { key: k, label: GROUPS[k].label, now: ra, before: rb, ratio: rb ? ra / rb : null, z };
}

// main: your rated rapid games, oldest first. stretches: from findStretches. an: id -> analysis.
export function computeFlags(main, an, stretches, { now = Date.now() / 1000 } = {}) {
  const analyzed = main.filter((g) => an[g.id]);

  // 1. The same move in the same position going wrong again and again.
  const rep = {};
  for (const g of analyzed) {
    const a = an[g.id];
    const s = g.m.split(' ');
    const mine = g.c === 'w' ? 0 : 1;
    const c = new Chess();
    for (let i = 0; i < s.length && i < 40; i++) {
      if (i % 2 === mine && a.c[i] >= 2) {
        const k = `${g.c}|${family(g)}|${Math.floor(i / 2) + 1}|${s[i]}`;
        const e = (rep[k] ||= { fen: c.fen(), san: s[i], color: g.c, move: Math.floor(i / 2) + 1, opening: family(g), games: [] });
        let best = '';
        try { const bm = a.bm[i]; best = new Chess(c.fen()).move({ from: bm.slice(0, 2), to: bm.slice(2, 4), promotion: bm[4] }).san; } catch {}
        e.games.push({ id: g.id, t: g.t, ply: i, res: g.res, best, why: a.ex[i]?.text || '' });
      }
      try { c.move(s[i]); } catch { break; }
    }
  }
  const repeats = Object.values(rep)
    .filter((e) => e.games.length >= 3)
    .map((e) => {
      e.games.sort((x, y) => y.t - x.t);
      const bestCounts = {};
      for (const x of e.games) if (x.best) bestCounts[x.best] = (bestCounts[x.best] || 0) + 1;
      const better = Object.entries(bestCounts).sort((x, y) => y[1] - x[1])[0]?.[0] || '';
      return {
        label: `${e.move}${e.color === 'w' ? '.' : '...'} ${e.san}`,
        opening: `${e.color === 'w' ? 'White' : 'Black'}: ${e.opening}`,
        fen: e.fen,
        san: e.san,
        count: e.games.length,
        last: e.games[0].t,
        recent: e.games.filter((x) => now - x.t < 60 * 86400).length,
        better,
        why: e.games[0].why,
        games: e.games.slice(0, 6).map(({ id, ply, t, res }) => ({ id, ply, t, res })),
      };
    })
    .sort((a, b) => b.recent - a.recent || b.count - a.count)
    .slice(0, 12);

  // 2. Kinds of mistakes rising or falling: your latest 150 analyzed games vs everything before.
  const current = analyzed.filter((g) => (an[g.id].v || 1) === VERSION);
  const recentGames = current.slice(-150);
  const olderGames = current.slice(0, -150);
  const R = rates(recentGames, an);
  const O = rates(olderGames, an);
  const trends = Object.keys(GROUPS)
    .map((k) => shift(R, O, k))
    .filter((x) => x && Math.abs(x.z) >= 2 && x.ratio != null && (x.ratio >= 1.25 || x.ratio <= 0.8))
    .map((x) => ({ ...x, direction: x.now > x.before ? 'worse' : 'better', recentGames: R.n, olderGames: O.n }))
    .sort((a, b) => Math.abs(b.z) - Math.abs(a.z));

  // 3. What changed from each stretch to the next one.
  const stretchShifts = [];
  for (let i = 1; i < stretches.length; i++) {
    const a = stretches[i];
    const b = stretches[i - 1];
    const A = rates(main.slice(a.from, a.to + 1), an);
    const B = rates(main.slice(b.from, b.to + 1), an);
    const moved = Object.keys(GROUPS)
      .map((k) => shift(A, B, k))
      .filter((x) => x && Math.abs(x.z) >= 2 && x.ratio != null && (x.ratio >= 1.25 || x.ratio <= 0.8));
    if (moved.length) stretchShifts.push({ index: i, type: a.type, start: a.start, end: a.end, r0: a.r0, r1: a.r1, analyzed: A.n, vsAnalyzed: B.n, changes: moved.map((x) => ({ ...x, direction: x.now > x.before ? 'worse' : 'better' })) });
  }

  return { repeats, trends, stretchShifts, window: { recent: R.n, older: O.n } };
}
