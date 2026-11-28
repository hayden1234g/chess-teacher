// Builds coach-data/book.json for the claude.ai coach's Opening practice:
//  - book: for each early position (first 14 moves), what you played and what your opponents replied, with scores
//  - punish: how often your opponents actually punished each kind of mistake you made
//
//   node scripts/build-book.mjs [extra-analysis.json ...]
import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync } from 'node:fs';
import { Chess } from '../vendor/chess.js';
import { family } from '../lib/openings.js';

const root = new URL('../', import.meta.url).pathname;
const D = root + 'data/';
const all = [];
for (const f of readdirSync(D + 'games')) all.push(...JSON.parse(readFileSync(D + 'games/' + f, 'utf8')));
const an = {};
for (const f of readdirSync(D + 'analysis')) Object.assign(an, JSON.parse(readFileSync(D + 'analysis/' + f, 'utf8')));
for (const extra of process.argv.slice(2)) if (existsSync(extra)) Object.assign(an, JSON.parse(readFileSync(extra, 'utf8')));

const games = all.filter((g) => g.tcl === 'rapid' && g.tc === '600' && g.m);
const key = (fen) => fen.split(' ').slice(0, 4).join(' ');
const raw = {}; // key -> { w|b -> { san -> [count, points] } }   (w/b = the colour YOU played)
const openings = {}; // family -> { color, n }
for (const g of games) {
  const pts = g.res === 'W' ? 1 : g.res === 'D' ? 0.5 : 0;
  const f = family(g);
  const ok = `${g.c === 'w' ? 'White' : 'Black'}: ${f}`;
  (openings[ok] ||= { name: f, color: g.c, n: 0 }).n++;
  const c = new Chess();
  const s = g.m.split(' ');
  for (let i = 0; i < Math.min(s.length, 28); i++) {
    const k = key(c.fen());
    const slot = ((raw[k] ||= {})[g.c] ||= {});
    const e = (slot[s[i]] ||= [0, 0]);
    e[0]++;
    e[1] += pts;
    c.move(s[i]);
  }
}
// keep positions seen at least twice
const book = {};
let kept = 0;
for (const [k, v] of Object.entries(raw)) {
  for (const [col, moves] of Object.entries(v)) {
    const total = Object.values(moves).reduce((a, m) => a + m[0], 0);
    if (total < 2) continue;
    (book[k] ||= {})[col] = Object.fromEntries(Object.entries(moves).filter(([, m]) => m[0] >= 1).map(([san, m]) => [san, [m[0], Math.round((100 * m[1]) / m[0])]]));
    kept++;
  }
}
// how often opponents punished each kind of mistake you made (their next move kept the advantage)
const punish = {};
for (const g of games) {
  const a = an[g.id];
  if (!a) continue;
  const mine = g.c === 'w' ? 0 : 1;
  for (let i = mine; i + 1 < a.c.length; i += 2) {
    if (a.c[i] < 2 || !a.ex[i]) continue;
    const t = a.ex[i].tags.find((x) => x !== 'rushed' && x !== 'low_time') || 'other';
    if (t.startsWith('missed_')) continue; // nothing for the opponent to punish
    const p = (punish[t] ||= [0, 0]);
    p[0]++;
    if (a.l[i + 1] < 50) p[1]++;
  }
}
// your real mistakes in each exact early position, so the coach can say "you've played this N times"
const mist = {};
for (const g of games) {
  const a = an[g.id];
  if (!a) continue;
  const s = g.m.split(' ');
  const c = new Chess();
  for (let i = 0; i < Math.min(s.length, 28); i++) {
    if (i % 2 === (g.c === 'w' ? 0 : 1) && a.c[i] >= 2) {
      const k = key(c.fen());
      ((mist[k] ||= {})[s[i]] ||= 0);
      mist[k][s[i]]++;
    }
    try { c.move(s[i]); } catch { break; }
  }
}
const out = {
  built: new Date().toISOString(),
  games: games.length,
  analyzed: games.filter((g) => an[g.id]).length,
  openings: Object.values(openings).filter((o) => o.n >= 40).sort((a, b) => b.n - a.n),
  punish: Object.fromEntries(Object.entries(punish).filter(([, v]) => v[0] >= 10).map(([k, v]) => [k, { n: v[0], rate: Math.round((100 * v[1]) / v[0]) }])),
  book,
  mist,
};
mkdirSync(root + 'coach-data', { recursive: true });
writeFileSync(root + 'coach-data/book.json', JSON.stringify(out));
console.log(`positions kept ${kept}, size ${JSON.stringify(out).length} bytes`);
console.log('openings', out.openings.map((o) => `${o.color} ${o.name} ${o.n}`).join(' | '));
console.log('punish', JSON.stringify(out.punish));
