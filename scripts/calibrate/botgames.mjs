// Plays the bot (WASM lite Stockfish, same as the browser) against itself from real opening positions,
// then measures its accuracy with native Stockfish exactly like the human games.
const ROOT = new URL('../../', import.meta.url).pathname;
import { createRequire } from 'node:module';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { Chess } from '../../vendor/chess.js';
import { UciEngine } from '../../lib/uci.js';
import { botMove, STYLE_PRESETS } from '../../lib/bot.js';
import { analyzeGame } from '../../lib/review.js';
import { startEngine } from '../../scripts/engine-node.mjs';
const require = createRequire(ROOT + 'package.json');
const levels = process.argv[2].split(',').map(Number), N = +process.argv[3] || 10, style = STYLE_PRESETS[process.argv[4] || 'Balanced'];
function lite() {
  return new Promise((res) => {
    let e;
    const sf = require('stockfish')('lite-single', (line) => e && e.feed(line));
    e = new UciEngine((l) => sf.processCommand(l));
    e.init({ Hash: 16 }).then(() => res(e));
  });
}
const all = []; for (const f of readdirSync(ROOT + 'data/games')) all.push(...JSON.parse(readFileSync(ROOT + 'data/games/' + f)));
const starts = all.filter((g) => g.m && g.tcl === 'rapid').map((g) => g.m.split(' ').slice(0, 8));
let seed = +(process.argv[5] || 7); const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const seed0 = seed; const bot = await lite(); const judge = await startEngine({ threads: 1 });
const out = {};
for (const lv of levels) {
  const ms = [];
  for (let k = 0; k < N; k++) {
    const c = new Chess(); for (const s of starts[Math.floor(rnd() * starts.length)]) c.move(s);
    while (!c.isGameOver() && c.history().length < 90) { const mv = await botMove(bot, c.fen(), lv, style, rnd); c.move(mv.san); }
    const sans = c.history();
    const a = await analyzeGame({ sans, engine: judge, depth: 12 });
    for (const side of [0, 1]) { let loss = 0, n = 0, bl = 0; for (let i = 6 + side; i < Math.min(a.l.length, 80); i += 2) { loss += a.l[i] / 1000; n++; if (a.c[i] === 3) bl++; } if (n >= 10) ms.push({ loss: loss / n, blunders: bl / n * 40 }); }
  }
  out[lv] = { n: ms.length, loss: ms.reduce((x, y) => x + y.loss, 0) / ms.length, blunders: ms.reduce((x, y) => x + y.blunders, 0) / ms.length };
  console.log('level', lv, JSON.stringify(out[lv]));
}
writeFileSync(`bot-${levels.join('_')}-s${seed0}-${process.argv[4] || 'Balanced'}.json`, JSON.stringify(out));
judge.quit(); process.exit(0);
