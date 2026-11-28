// Opening families (by the player's own first moves) and the first mistake in each game.
import { winProb } from './review.js';

export function family(g) {
  const s = g.m ? g.m.split(' ') : [];
  const mine = s.filter((_, i) => i % 2 === (g.c === 'w' ? 0 : 1));
  const theirs = s.filter((_, i) => i % 2 === (g.c === 'w' ? 1 : 0));
  if (g.c === 'w') {
    if (mine[0] === 'd4') return mine.slice(0, 5).includes('Bf4') ? 'London' : '1.d4 (other)';
    if (mine[0] === 'e4') {
      if (theirs[0] === 'd5') return 'vs Scandinavian';
      if (theirs[0] === 'c6') return 'vs Caro-Kann';
      if (mine[1] === 'Nc3') return 'Vienna';
      if (mine[1] === 'Nf3' && mine[2] === 'd4') return 'Scotch';
      return '1.e4 (other)';
    }
    return 'Other first moves';
  }
  if (theirs[0] === 'e4') {
    if (mine[0] === 'd5') return 'Scandinavian';
    if (mine[0] === 'c6') return 'Caro-Kann';
    if (mine[0] === 'e5') return '1...e5';
    return 'vs 1.e4 (other)';
  }
  if (theirs[0] === 'd4') {
    if (mine[0] === 'f5') return 'Dutch';
    if (mine[0] === 'd5') return '1...d5 vs 1.d4';
    return 'vs 1.d4 (other)';
  }
  return 'vs other first moves';
}

// First of the player's moves rated mistake or worse: { ply, move, tags, phase, fineBefore } or null.
export function firstMistake(g, a) {
  const mine = g.c === 'w' ? 0 : 1;
  for (let i = mine; i < a.c.length; i += 2) {
    if (a.c[i] >= 2) {
      const wp = g.c === 'w' ? winProb(a.ev[i]) : 1 - winProb(a.ev[i]);
      return { ply: i, move: Math.floor(i / 2) + 1, san: g.m.split(' ')[i], tags: a.ex[i]?.tags || [], fineBefore: wp >= 0.45 };
    }
  }
  return null;
}

const KIND = {
  positional: 'Quiet move, position got worse',
  drops_pawn: 'Dropped a pawn',
  hung_piece: 'Put a piece where it could be taken',
  left_hanging: 'Left a piece unprotected',
  removed_defender: 'Moved a defender away',
  loses_material: 'Lost material a few moves later',
  allowed_fork: 'Allowed a fork',
  allowed_mate: 'Allowed a mating attack',
  missed_win: 'Missed winning material',
  missed_fork: 'Missed a fork',
  missed_mate: 'Missed a mate',
  missed_pawn: 'Missed winning a pawn',
  rushed: 'Played in 3 seconds or less',
  low_time: 'Under 1 minute on the clock',
};

// games: rapid games (compact records with m), an: id -> analysis, sets: { climb: Set(ids), fall: Set(ids) }
export function openingStats(games, an, sets = {}) {
  const fams = {};
  for (const g of games) {
    if (!g.m) continue;
    const f = family(g);
    const color = g.c === 'w' ? 'White' : 'Black';
    const key = `${color}: ${f}`;
    const o = (fams[key] ||= { name: f, color, games: 0, pts: 0, climb: [0, 0], fall: [0, 0], analyzed: 0, clean: 0, firstMoves: [], byMove12: 0, fineBefore: 0, kinds: {}, repeats: {}, examples: [] });
    const pts = g.res === 'W' ? 1 : g.res === 'D' ? 0.5 : 0;
    o.games++;
    o.pts += pts;
    if (sets.climb?.has(g.id)) { o.climb[0]++; o.climb[1] += pts; }
    if (sets.fall?.has(g.id)) { o.fall[0]++; o.fall[1] += pts; }
    const a = an[g.id];
    if (!a) continue;
    o.analyzed++;
    const fm = firstMistake(g, a);
    if (!fm) { o.clean++; continue; }
    o.firstMoves.push(fm.move);
    if (fm.move <= 12) o.byMove12++;
    if (fm.fineBefore) o.fineBefore++;
    for (const t of fm.tags) o.kinds[t] = (o.kinds[t] || 0) + 1;
    const rk = `${fm.move}${g.c === 'w' ? '.' : '...'} ${fm.san}`;
    (o.repeats[rk] ||= []).push({ id: g.id, t: g.t, ply: fm.ply });
    o.examples.push({ id: g.id, t: g.t, res: g.res, opp: g.opp, ply: fm.ply, label: rk, tags: fm.tags });
  }
  const pct = (x, n) => (n ? x / n : null);
  return Object.values(fams)
    .filter((o) => o.games >= 30)
    .sort((a, b) => b.games - a.games)
    .map((o) => {
      const n = o.firstMoves.length;
      const sorted = [...o.firstMoves].sort((x, y) => x - y);
      return {
        name: o.name,
        color: o.color,
        games: o.games,
        score: o.pts / o.games,
        climb: o.climb[0] ? { games: o.climb[0], score: o.climb[1] / o.climb[0] } : null,
        fall: o.fall[0] ? { games: o.fall[0], score: o.fall[1] / o.fall[0] } : null,
        analyzed: o.analyzed,
        noMistake: o.clean,
        firstMistakeMove: n ? sorted[n >> 1] : null,
        byMove12: pct(o.byMove12, n),
        fineBefore: pct(o.fineBefore, n),
        kinds: Object.entries(o.kinds).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => ({ label: KIND[k] || k, share: v / n })),
        repeats: Object.entries(o.repeats).filter(([, v]) => v.length >= 2).sort((a, b) => b[1].length - a[1].length).slice(0, 5)
          .map(([label, v]) => ({ label, count: v.length, games: v.sort((x, y) => y.t - x.t).slice(0, 6).map(({ id, ply }) => ({ id, ply })) })),
        examples: o.examples.sort((x, y) => y.t - x.t).slice(0, 40).map(({ tags, ...e }) => ({ ...e, kind: KIND[tags[0]] || '' })),
      };
    });
}

// The opponent's moves that lead into each opening (by ply), for practice games.
export const STEER = {
  'Scandinavian': { 0: 'e4' }, 'Caro-Kann': { 0: 'e4' }, '1...e5': { 0: 'e4' }, 'vs 1.e4 (other)': { 0: 'e4' },
  'Dutch': { 0: 'd4' }, '1...d5 vs 1.d4': { 0: 'd4' }, 'vs 1.d4 (other)': { 0: 'd4' },
  'vs Scandinavian': { 1: 'd5' }, 'vs Caro-Kann': { 1: 'c6' },
};
export const bookKey = (fen) => fen.split(' ').slice(0, 4).join(' ');
