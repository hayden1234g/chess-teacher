// Rating stretches and the stats used to compare them.
// Shared by the daily job and the app.

import { winProb } from './review.js';

// Finds climbs and falls in a rating series with a zigzag filter:
// a new stretch starts once the rating moves `threshold` points against the current one.
export function findStretches(series, { skip = 60, threshold = 150 } = {}) {
  const r = series.map((x) => x.r);
  if (r.length <= skip + 1) return [];
  const piv = [];
  let dir = 0;
  let hi = skip;
  let lo = skip;
  for (let i = skip; i < r.length; i++) {
    if (dir === 0) {
      if (r[i] > r[hi]) hi = i;
      if (r[i] < r[lo]) lo = i;
      if (r[hi] - r[lo] >= threshold) {
        if (lo < hi) { piv.push(lo); dir = 1; lo = i; }
        else { piv.push(hi); dir = -1; hi = i; }
      }
    } else if (dir === 1) {
      if (r[i] > r[hi]) hi = i;
      if (r[hi] - r[i] >= threshold) { piv.push(hi); dir = -1; lo = i; }
    } else {
      if (r[i] < r[lo]) lo = i;
      if (r[i] - r[lo] >= threshold) { piv.push(lo); dir = 1; hi = i; }
    }
  }
  if (dir !== 0) piv.push(dir === 1 ? hi : lo);
  const out = [];
  for (let k = 0; k + 1 < piv.length; k++) {
    const a = piv[k];
    const b = piv[k + 1];
    out.push({
      type: r[b] > r[a] ? 'climb' : 'fall',
      from: a,
      to: b,
      start: series[a].t,
      end: series[b].t,
      r0: r[a],
      r1: r[b],
      change: r[b] - r[a],
      games: b - a,
      ongoing: k + 2 === piv.length && b === r.length - 1,
    });
  }
  return out;
}

const HANG = ['hung_piece', 'left_hanging', 'removed_defender', 'loses_material'];
const per = (x, n) => (n ? x / n : null);

// games: compact game records (see scripts/update.mjs); an: id -> analysis
export function stretchStats(games, an) {
  const s = {
    games: games.length, analyzed: 0, W: 0, D: 0, L: 0,
    acc: [], timeouts: 0,
    my: { blunder: 0, mistake: 0, inaccuracy: 0, moves: 0, loss: 0 },
    phase: { opening: 0, middlegame: 0, endgame: 0 },
    tags: {}, bad: 0, rushed: 0, lowTime: 0,
    oppBlunders: 0, punished: 0,
    winning: 0, converted: 0, losing: 0, saved: 0,
    firstBlunder: [], openings: {},
  };
  for (const g of games) {
    s[g.res]++;
    if (g.res === 'L' && g.how === 'timeout') s.timeouts++;
    if (g.acc) s.acc.push(g.acc[0]);
    const key = (g.c === 'w' ? 'White: ' : 'Black: ') + (g.eco || 'Unknown');
    const o = (s.openings[key] ||= { n: 0, score: 0 });
    o.n++;
    o.score += g.res === 'W' ? 1 : g.res === 'D' ? 0.5 : 0;
    const a = an[g.id];
    if (!a) continue;
    s.analyzed++;
    const mine = g.c === 'w' ? 0 : 1;
    let first = null;
    let maxWp = 0;
    let minWp = 1;
    for (let i = 0; i < a.c.length; i++) {
      const wp = g.c === 'w' ? winProb(a.ev[i + 1]) : 1 - winProb(a.ev[i + 1]);
      if (i > 4) { maxWp = Math.max(maxWp, wp); minWp = Math.min(minWp, wp); }
      if (i % 2 === mine) {
        s.my.moves++;
        s.my.loss += a.l[i];
        const k = a.c[i];
        if (k === 3) { s.my.blunder++; if (first == null) first = Math.floor(i / 2) + 1; }
        else if (k === 2) s.my.mistake++;
        else if (k === 1) s.my.inaccuracy++;
        const e = a.ex[i];
        if (e && k >= 2) {
          s.bad++;
          if (e.phase) s.phase[e.phase]++;
          for (const t of e.tags) s.tags[t] = (s.tags[t] || 0) + 1;
          if (e.tags.includes('rushed')) s.rushed++;
          if (e.tags.includes('low_time')) s.lowTime++;
        }
      } else if (a.c[i] === 3 && i + 1 < a.c.length) {
        s.oppBlunders++;
        if (a.l[i + 1] < 50) s.punished++;
      }
    }
    if (first != null) s.firstBlunder.push(first);
    if (maxWp >= 0.9) { s.winning++; if (g.res === 'W') s.converted++; }
    if (minWp <= 0.1) { s.losing++; if (g.res !== 'L') s.saved++; }
  }
  const n = s.analyzed;
  const median = (arr) => (arr.length ? [...arr].sort((x, y) => x - y)[Math.floor(arr.length / 2)] : null);
  return {
    games: s.games,
    analyzed: n,
    record: { W: s.W, D: s.D, L: s.L },
    winRate: per(s.W + 0.5 * s.D, s.games),
    chesscomAccuracy: s.acc.length ? s.acc.reduce((x, y) => x + y, 0) / s.acc.length : null,
    lostOnTime: per(s.timeouts, s.games),
    blundersPerGame: per(s.my.blunder, n),
    mistakesPerGame: per(s.my.mistake, n),
    inaccuraciesPerGame: per(s.my.inaccuracy, n),
    avgLossPerMove: per(s.my.loss / 1000, s.my.moves),
    badByPhase: { opening: per(s.phase.opening, n), middlegame: per(s.phase.middlegame, n), endgame: per(s.phase.endgame, n) },
    hangingPerGame: per(HANG.reduce((x, t) => x + (s.tags[t] || 0), 0), n),
    allowedForkPerGame: per(s.tags.allowed_fork || 0, n),
    allowedMatePerGame: per(s.tags.allowed_mate || 0, n),
    missedWinsPerGame: per((s.tags.missed_win || 0) + (s.tags.missed_fork || 0) + (s.tags.missed_mate || 0), n),
    positionalPerGame: per(s.tags.positional || 0, n),
    rushedShare: per(s.rushed, s.bad),
    lowTimeShare: per(s.lowTime, s.bad),
    punishRate: per(s.punished, s.oppBlunders),
    conversionRate: per(s.converted, s.winning),
    saveRate: per(s.saved, s.losing),
    firstBlunderMove: median(s.firstBlunder),
    openings: Object.entries(s.openings)
      .map(([name, o]) => ({ name, n: o.n, score: o.score / o.n }))
      .sort((x, y) => y.n - x.n)
      .slice(0, 8),
  };
}

// Plain-English comparison of a good stretch (a) and a bad stretch (b).
// Only differences big enough to matter are reported.
export function compare(a, b) {
  const out = [];
  const pct = (x) => Math.round(x * 100) + '%';
  const f1 = (x) => x.toFixed(2);
  const rel = (x, y) => Math.abs(x - y) / Math.max(Math.abs(x), Math.abs(y), 1e-9);
  const add = (key, label, fmt, lowerIsBetter, minRel = 0.15) => {
    const x = a[key];
    const y = b[key];
    if (x == null || y == null || rel(x, y) < minRel) return;
    const goodWasBetter = lowerIsBetter ? x < y : x > y;
    out.push({ key, label, good: fmt(x), bad: fmt(y), goodWasBetter, size: rel(x, y) });
  };
  add('blundersPerGame', 'Blunders per game', f1, true);
  add('mistakesPerGame', 'Mistakes per game', f1, true);
  add('hangingPerGame', 'Pieces left hanging or lost per game', f1, true);
  add('allowedForkPerGame', 'Forks allowed per game', f1, true);
  add('allowedMatePerGame', 'Checkmates allowed per game', f1, true);
  add('missedWinsPerGame', 'Missed wins of material or mate per game', f1, true);
  add('punishRate', "Opponent blunders you punished", pct, false, 0.08);
  add('conversionRate', 'Winning positions you converted', pct, false, 0.08);
  add('saveRate', 'Lost positions you saved', pct, false, 0.15);
  add('rushedShare', 'Bad moves made in 3 seconds or less', pct, true);
  add('lowTimeShare', 'Bad moves made under 1 minute left', pct, true);
  add('lostOnTime', 'Games lost on time', pct, true);
  const ph = ['opening', 'middlegame', 'endgame'];
  for (const p of ph) {
    const x = a.badByPhase[p];
    const y = b.badByPhase[p];
    if (x != null && y != null && rel(x, y) >= 0.2 && Math.abs(x - y) >= 0.1)
      out.push({ key: 'phase_' + p, label: `Mistakes and blunders in the ${p}, per game`, good: f1(x), bad: f1(y), goodWasBetter: x < y, size: rel(x, y) });
  }
  return out.sort((x, y) => y.size - x.size);
}
