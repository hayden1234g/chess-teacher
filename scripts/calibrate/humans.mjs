// How accurately do real Chess.com rapid players play, by rating? Uses both sides of analyzed games.
const ROOT = new URL('../../', import.meta.url).pathname;
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
const D = ROOT + 'data/';
const all = []; for (const f of readdirSync(D + 'games')) all.push(...JSON.parse(readFileSync(D + 'games/' + f)));
const an = {}; for (const f of readdirSync(D + 'analysis')) Object.assign(an, JSON.parse(readFileSync(D + 'analysis/' + f)));
if (existsSync('extra.json')) Object.assign(an, JSON.parse(readFileSync('extra.json')));
export function metric(a, side, from = 6, to = 80) { // side 0 = white plies, 1 = black
  let loss = 0, n = 0, bl = 0;
  for (let i = from + side; i < Math.min(a.l.length, to); i += 2) { loss += a.l[i] / 1000; n++; if (a.c[i] === 3) bl++; }
  return n >= 10 ? { loss: loss / n, blunders: (bl / n) * 40, n } : null;
}
const bins = {};
for (const g of all) {
  const a = an[g.id];
  if (!a || g.tcl !== 'rapid' || g.tc !== '600') continue;
  for (const [side, rating] of [[g.c === 'w' ? 0 : 1, g.r], [g.c === 'w' ? 1 : 0, g.or]]) {
    const m = metric(a, side); if (!m) continue;
    const b = Math.round(rating / 100) * 100;
    (bins[b] ||= []).push(m);
  }
}
const rows = Object.entries(bins).map(([r, v]) => ({ r: +r, n: v.length, loss: v.reduce((x, y) => x + y.loss, 0) / v.length, blunders: v.reduce((x, y) => x + y.blunders, 0) / v.length })).filter((x) => x.n >= 15).sort((a, b) => a.r - b.r);
for (const x of rows) console.log(`${x.r}: n=${x.n} loss/move ${(x.loss * 100).toFixed(2)}%  blunders per 40 moves ${x.blunders.toFixed(2)}`);
// weighted linear fit loss = a + b*rating
let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
for (const x of rows) { const w = x.n; sw += w; sx += w * x.r; sy += w * x.loss; sxx += w * x.r * x.r; sxy += w * x.r * x.loss; }
const b = (sw * sxy - sx * sy) / (sw * sxx - sx * sx), a = (sy - b * sx) / sw;
console.log(`fit: loss = ${a.toFixed(4)} + ${b.toExponential(3)} * rating  -> rating = (loss - a)/b`);
writeFileSync('humans.json', JSON.stringify({ rows, a, b }));
