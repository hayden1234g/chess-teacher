// Turns measured bot accuracy into Chess.com rapid rating estimates using the human fit.
const ROOT = new URL('../../', import.meta.url).pathname;
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
const H = JSON.parse(readFileSync('humans.json'));
// merge every calibration run (weighted by samples)
const bots = {};
for (const f of readdirSync('.').filter((f) => /^(first-\d+|bot-.*-s\d+-Balanced)\.json$/.test(f))) {
  for (const [k, x] of Object.entries(JSON.parse(readFileSync(f)))) {
    const b = (bots[k] ||= { n: 0, loss: 0, blunders: 0 });
    b.loss = (b.loss * b.n + x.loss * x.n) / (b.n + x.n);
    b.blunders = (b.blunders * b.n + x.blunders * x.n) / (b.n + x.n);
    b.n += x.n;
  }
}
// levels are built to get stronger; smooth out sampling noise so estimates never go backwards
const ks = Object.keys(bots).sort((a, b) => a - b);
let blocks = ks.map((k) => ({ ks: [k], n: bots[k].n, loss: bots[k].loss }));
for (let changed = true; changed;) {
  changed = false;
  for (let i = 0; i + 1 < blocks.length; i++) if (blocks[i].loss < blocks[i + 1].loss) {
    const a = blocks[i], b = blocks[i + 1];
    blocks.splice(i, 2, { ks: [...a.ks, ...b.ks], n: a.n + b.n, loss: (a.loss * a.n + b.loss * b.n) / (a.n + b.n) });
    changed = true; break;
  }
}
for (const bl of blocks) for (const k of bl.ks) bots[k].smoothed = bl.loss;
const all = []; for (const f of readdirSync(ROOT + 'data/games')) all.push(...JSON.parse(readFileSync(ROOT + 'data/games/' + f)));
const rapid = all.filter((g) => g.tcl === 'rapid' && g.tc === '600' && g.rated).sort((a, b) => a.t - b.t);
const lo = H.rows[0].r, hi = H.rows[H.rows.length - 1].r;
const levels = Object.keys(bots).sort((a, b) => a - b).map((k) => {
  const x = bots[k];
  const raw = (x.smoothed - H.a) / H.b;
  const r = Math.round(raw / 50) * 50;
  const label = raw < lo - 50 ? `under ${lo}` : raw > hi + 150 ? `${hi + 100}+` : raw > hi + 50 ? `~${r} (rough)` : `~${r}`;
  return { level: +k, loss: +x.loss.toFixed(4), smoothedLoss: +x.smoothed.toFixed(4), blunders: +x.blunders.toFixed(2), games: x.n / 2, estimate: Math.round(raw), label };
});
const out = { built: new Date().toISOString(), method: 'Win chance lost per move (moves 4-40), compared with real Chess.com rapid players in your analyzed games', humanFit: { a: H.a, b: H.b, range: [lo, hi] }, yourRating: rapid.at(-1)?.r, levels };
writeFileSync(ROOT + 'app/bot-levels.json', JSON.stringify(out, null, 1));
for (const l of levels) console.log(`Level ${l.level + 1}: ${l.games} games, loss ${(l.loss * 100).toFixed(2)}% (smoothed ${(l.smoothedLoss * 100).toFixed(2)}%) blunders/40 ${l.blunders} -> ${l.label}`);
