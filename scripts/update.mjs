// Daily update: fetch new Chess.com games, analyze them with Stockfish,
// and rebuild the stretch summary and report.
//
//   node scripts/update.mjs [--user mrgiller] [--minutes 50] [--depth 12] [--threads 4]
//
// Parallel runs (GitHub Actions matrix):
//   --fetch 0 --shard 2/4 --out shard-2.json   analyze only every 4th game (shard 2), write results to a file, stop
//   --merge shard-0.json,shard-1.json,...     fold shard results into data/ before the normal run

import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { analyzeGame, VERSION } from '../lib/review.js';
import { compactGame, isStandard } from '../lib/games.js';
import { findStretches, stretchStats, compare } from '../lib/stats.js';
import { openingStats } from '../lib/openings.js';
import { computeFlags } from '../lib/flags.js';
import { startEngine } from './engine-node.mjs';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith('--') ? [...acc, [a.slice(2), arr[i + 1]]] : acc), []),
);
const USER = (args.user || process.env.CHESS_USER || 'mrgiller').toLowerCase();
const MINUTES = +(args.minutes || 50);
const DEPTH = +(args.depth || 12);
const THREADS = +(args.threads || 4);
const UA = 'chess-teacher (github.com/hayden1234g/chess-teacher)';
const DATA = new URL('../data/', import.meta.url).pathname;
const deadline = Date.now() + MINUTES * 60_000;

mkdirSync(DATA + 'games', { recursive: true });
mkdirSync(DATA + 'analysis', { recursive: true });
const readJson = (p, d) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : d);
const writeJson = (p, v) => writeFileSync(p, JSON.stringify(v));

async function get(url) {
  for (let t = 0; ; t++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA } });
      if (r.ok) return r.json();
      if (r.status === 404) return null;
      throw new Error('HTTP ' + r.status);
    } catch (e) {
      if (t >= 3) throw e;
      await new Promise((res) => setTimeout(res, 2000 * (t + 1)));
    }
  }
}

// ---- 1. Fetch games ----------------------------------------------------------
const compact = (g) => compactGame(g, USER);
const FETCH = args.fetch !== '0';
const SHARD = args.shard ? args.shard.split('/').map(Number) : null;
const OUT = args.out || null;
const hash = (s) => { let h = 0; for (const ch of String(s)) h = (h * 31 + ch.charCodeAt(0)) | 0; return Math.abs(h); };

const archives = FETCH ? (await get(`https://api.chess.com/pub/player/${USER}/games/archives`)).archives : [];
const stored = readdirSync(DATA + 'games').filter((f) => f.endsWith('.json')).sort();
const lastStored = stored.length ? stored[stored.length - 1].replace('.json', '') : '';
let fetched = 0;
for (const url of archives) {
  const [y, m] = url.split('/').slice(-2);
  const key = `${y}-${m}`;
  if (key < lastStored && existsSync(`${DATA}games/${key}.json`)) continue;
  const data = await get(url);
  const games = (data?.games || []).filter(isStandard).map(compact);
  writeJson(`${DATA}games/${key}.json`, games);
  fetched++;
}
console.log(`Fetched ${fetched} month(s) from Chess.com`);

// ---- 2. Load everything --------------------------------------------------------
const months = readdirSync(DATA + 'games').filter((f) => f.endsWith('.json')).map((f) => f.replace('.json', '')).sort();
const all = [];
const analysis = {};
const byMonth = {};
for (const key of months) {
  const games = readJson(`${DATA}games/${key}.json`, []);
  for (const g of games) { g.month = key; all.push(g); }
  byMonth[key] = readJson(`${DATA}analysis/${key}.json`, {});
  Object.assign(analysis, byMonth[key]);
}
all.sort((a, b) => a.t - b.t);
if (args.merge) {
  const monthOf = Object.fromEntries(all.map((g) => [g.id, g.month]));
  let merged = 0;
  for (const f of args.merge.split(',').filter((x) => x && existsSync(x))) {
    for (const [id, res] of Object.entries(readJson(f, {}))) {
      const mo = monthOf[id];
      if (!mo) continue;
      byMonth[mo][id] = res;
      analysis[id] = res;
      writeJson(`${DATA}analysis/${mo}.json`, byMonth[mo]);
      merged++;
    }
  }
  console.log(`Merged ${merged} analyzed game(s) from shards`);
}
const main = all.filter((g) => g.tcl === 'rapid' && g.tc === '600' && g.rated);
const stretches = findStretches(main);

// ---- 3. Analyze, most useful games first ----------------------------------------
const now = Date.now() / 1000;
const inStretch = new Set();
for (const s of [...stretches].reverse()) for (let i = s.from; i <= s.to; i++) inStretch.add(main[i].id);
const mainIds = new Set(main.map((g) => g.id));
const prio = (g) => (now - g.t < 30 * 86400 ? 1 : inStretch.has(g.id) ? 2 : mainIds.has(g.id) ? 3 : 4);
// First: a sample from the featured climb and fall, alternating between them
// and mixing wins and losses, so the comparison is usable after a few minutes.
// an ongoing stretch counts once it is long enough to mean something
const featuredOf = (type) => [...stretches].reverse().find((s) => s.type === type && (!s.ongoing || s.to - s.from >= 99));
const SAMPLE = +(args.sample || 150);
const sampleFrom = (s) => {
  if (!s) return [];
  const gs = main.slice(s.from, s.to + 1).filter((g) => !analysis[g.id]);
  const wins = gs.filter((g) => g.res === 'W');
  const rest = gs.filter((g) => g.res !== 'W');
  const step = (arr, n) => arr.filter((_, i) => i % Math.max(1, Math.floor(arr.length / n)) === 0).slice(0, n);
  const a = step(wins, SAMPLE / 2);
  const b = step(rest, SAMPLE / 2);
  return a.flatMap((g, i) => [g, b[i]]).concat(b.slice(a.length)).filter(Boolean);
};
const sc = sampleFrom(featuredOf('climb'));
const sf = sampleFrom(featuredOf('fall'));
const first = [];
for (let i = 0; i < Math.max(sc.length, sf.length); i++) { if (sc[i]) first.push(sc[i]); if (sf[i]) first.push(sf[i]); }
const firstIds = new Set(first.map((g) => g.id));
const queue = first.concat(
  all.filter((g) => !analysis[g.id] && g.m && !firstIds.has(g.id)).sort((a, b) => prio(a) - prio(b) || b.t - a.t),
  // then games analyzed with older explanation logic, newest first
  all.filter((g) => analysis[g.id] && (analysis[g.id].v || 1) < VERSION && g.m).sort((a, b) => b.t - a.t),
).filter((g) => !SHARD || hash(g.id) % SHARD[1] === SHARD[0]);
console.log(`${queue.length} games waiting for analysis; budget ${MINUTES} min at depth ${DEPTH}`);

let done = 0;
const doneIds = new Set();
const dirty = new Set();
const flush = () => {
  for (const key of dirty) writeJson(`${DATA}analysis/${key}.json`, byMonth[key]);
  dirty.clear();
};
if (queue.length && Date.now() < deadline) {
  const engine = await startEngine({ threads: THREADS });
  for (const g of queue) {
    if (Date.now() > deadline) break;
    try {
      const res = await analyzeGame({ sans: g.m.split(' '), clocks: g.k, engine, depth: DEPTH, me: g.c });
      byMonth[g.month][g.id] = res;
      analysis[g.id] = res;
      dirty.add(g.month);
      doneIds.add(g.id);
      done++;
      if (done % 25 === 0) { flush(); console.log(`  analyzed ${done}`); }
    } catch (e) {
      console.warn(`  skipped ${g.url}: ${e.message}`);
    }
  }
  flush();
  engine.quit();
}
console.log(`Analyzed ${done} game(s); ${queue.length - done} left for later runs`);
if (OUT) {
  // shard mode: hand the results to the merge step and stop
  const out = {};
  for (const id of doneIds) out[id] = analysis[id];
  writeJson(OUT, out);
  console.log(`Wrote ${Object.keys(out).length} result(s) to ${OUT}`);
  process.exit(0);
}

// ---- 4. Index, summary and report --------------------------------------------
writeJson(DATA + 'index.json', {
  user: USER,
  updated: new Date().toISOString(),
  games: all.map(({ m, k, ...rest }) => ({ ...rest, a: analysis[rest.id] ? 1 : 0 })),
});

const statsFor = (s) => stretchStats(main.slice(s.from, s.to + 1), analysis);
const withStats = stretches.map((s) => ({ ...s, stats: statsFor(s) }));
const lastOf = (type) => [...withStats].reverse().find((s) => s.type === type && (!s.ongoing || s.games >= 100)) || [...withStats].reverse().find((s) => s.type === type);
const climb = lastOf('climb');
const fall = lastOf('fall');
const summary = {
  updated: new Date().toISOString(),
  totalGames: all.length,
  rapidGames: main.length,
  analyzedGames: Object.keys(analysis).length,
  pending: queue.length - done,
  stretches: withStats,
  overall: stretchStats(main, analysis),
  last30: stretchStats(main.filter((g) => now - g.t < 30 * 86400), analysis),
  featured: climb && fall ? { climb: withStats.indexOf(climb), fall: withStats.indexOf(fall), diffs: compare(climb.stats, fall.stats) } : null,
  flags: computeFlags(main, analysis, stretches, { now: main.length ? main[main.length - 1].t : now }),
  openings: openingStats(
    all.filter((g) => g.tcl === 'rapid' && g.tc === '600'),
    analysis,
    {
      climb: new Set(climb ? main.slice(climb.from, climb.to + 1).map((g) => g.id) : []),
      fall: new Set(fall ? main.slice(fall.from, fall.to + 1).map((g) => g.id) : []),
    },
  ),
};
writeJson(DATA + 'summary.json', summary);
writeFileSync(DATA + 'report.md', report(summary));
console.log('Wrote summary and report');

function report(s) {
  const d = (t) => new Date(t * 1000).toISOString().slice(0, 10);
  const pct = (x) => (x == null ? '–' : Math.round(x * 100) + '%');
  const f = (x) => (x == null ? '–' : x.toFixed(2));
  const L = [];
  L.push(`# Chess Teacher report for ${USER}`, '', `Updated ${s.updated.slice(0, 16).replace('T', ' ')} UTC. ${s.analyzedGames} of ${s.totalGames} games analyzed${s.pending ? ` (${s.pending} still queued)` : ''}.`, '');
  if (s.featured) {
    const c = s.stretches[s.featured.climb];
    const fl = s.stretches[s.featured.fall];
    L.push('## Best recent stretch vs worst recent stretch', '');
    L.push(`- **Climb:** ${d(c.start)} to ${d(c.end)}, ${c.r0} → ${c.r1} (${c.games} games, ${c.stats.analyzed} analyzed)`);
    L.push(`- **Fall:** ${d(fl.start)} to ${d(fl.end)}, ${fl.r0} → ${fl.r1} (${fl.games} games, ${fl.stats.analyzed} analyzed)`, '');
    if (s.featured.diffs.length) {
      L.push('| | Climb | Fall |', '|---|---|---|');
      for (const x of s.featured.diffs) L.push(`| ${x.label} | ${x.good} | ${x.bad} |`);
    } else L.push('No large differences yet. More games may need analysis.');
    L.push('');
  }
  const fl = s.flags;
  if (fl && (fl.repeats.length || fl.trends.length)) {
    L.push('## Patterns to watch', '');
    for (const t of fl.trends) L.push(`- **${t.direction === 'worse' ? 'More often lately' : 'Improving'}:** ${t.label}: ${t.before.toFixed(2)} → ${t.now.toFixed(2)} per game (latest ${t.recentGames} games vs the ${t.olderGames} before)`);
    for (const r of fl.repeats.slice(0, 6)) L.push(`- **Repeated mistake:** ${r.opening}, ${r.label} (${r.count} games${r.recent ? `, ${r.recent} recently` : ''})${r.better ? `; Stockfish preferred ${r.better}` : ''}`);
    L.push('');
  }
  if (s.openings?.length) {
    L.push('## Openings', '', '| Opening | Games | Score | Climb → fall | First mistake (median move) | Fine before it |', '|---|---|---|---|---|---|');
    for (const x of s.openings.slice(0, 12)) L.push(`| ${x.color}: ${x.name} | ${x.games} | ${pct(x.score)} | ${x.climb ? pct(x.climb.score) : '–'} → ${x.fall ? pct(x.fall.score) : '–'} | ${x.firstMistakeMove ?? '–'} (${x.analyzed} analyzed) | ${pct(x.fineBefore)} |`);
    L.push('');
  }
  const o = s.overall;
  L.push('## All rapid games', '');
  L.push(`- Blunders per game: ${f(o.blundersPerGame)}, mistakes per game: ${f(o.mistakesPerGame)}`);
  L.push(`- Pieces left hanging or lost per game: ${f(o.hangingPerGame)}; forks allowed: ${f(o.allowedForkPerGame)}`);
  L.push(`- Opponent blunders you punished: ${pct(o.punishRate)}; winning positions converted: ${pct(o.conversionRate)}`);
  L.push(`- Bad moves made in 3 seconds or less: ${pct(o.rushedShare)}; with under a minute left: ${pct(o.lowTimeShare)}`, '');
  L.push('## Every stretch', '', '| Type | Dates | Rating | Games |', '|---|---|---|---|');
  for (const x of s.stretches) L.push(`| ${x.type}${x.ongoing ? ' (ongoing)' : ''} | ${d(x.start)} – ${d(x.end)} | ${x.r0} → ${x.r1} | ${x.games} |`);
  return L.join('\n') + '\n';
}
