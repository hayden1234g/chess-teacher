import { Chess } from '../vendor/chess.js';
import { analyzeGame, CLASS, fmtEval, describe } from '../lib/review.js';
import { compare } from '../lib/stats.js';
import { compactGame, isStandard } from '../lib/games.js';
import { makeBoard, arrow, setEvalBar, cgColor } from './board.js';
import { startWebEngine } from './engine-web.js';
import { renderPlay } from './play.js';
import { coachButton } from './coach-link.js';

export const USER = new URLSearchParams(location.search).get('user') || 'mrgiller';
export const REPO = 'hayden1234g/chess-teacher';
const view = document.getElementById('view');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const date = (t) => new Date(t * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const shortDate = (t) => new Date(t * 1000).toLocaleDateString(undefined, { month: 'short', year: '2-digit' });
const monthOf = (t) => new Date(t * 1000).toISOString().slice(0, 7);

// ---- Local storage (best effort) ----------------------------------------------
export const store = {
  get(k, d = null) { try { const v = localStorage.getItem('ct:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('ct:' + k, JSON.stringify(v)); } catch {} },
};

// ---- Data -----------------------------------------------------------------------
const cache = {};
async function json(path) {
  if (!(path in cache)) {
    cache[path] = fetch(path, { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  }
  return cache[path];
}
const getIndex = () => json('data/index.json');
const getSummary = () => json('data/summary.json');
async function getGame(id, t) {
  const local = store.get('game:' + id);
  if (local) return local;
  const month = await json(`data/games/${monthOf(t)}.json`);
  return month?.find((g) => g.id === id) || null;
}
async function getAnalysis(id, t) {
  const local = store.get('an:' + id);
  if (local) return local;
  const month = await json(`data/analysis/${monthOf(t)}.json`);
  return month?.[id] || null;
}
async function allGames() {
  const idx = await getIndex();
  const base = idx?.games || [];
  const extra = store.get('newgames', []);
  const ids = new Set(base.map((g) => g.id));
  const merged = base.concat(extra.filter((g) => !ids.has(g.id)));
  for (const g of merged) if (store.get('an:' + g.id)) g.a = 1;
  return merged.sort((a, b) => b.t - a.t);
}

// Pulls this month's and last month's games straight from Chess.com.
async function checkNewGames() {
  const idx = await getIndex();
  const known = new Set((idx?.games || []).map((g) => g.id));
  const d = new Date();
  const months = [0, 1].map((back) => {
    const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - back, 1));
    return `${x.getUTCFullYear()}/${String(x.getUTCMonth() + 1).padStart(2, '0')}`;
  });
  const found = [];
  for (const m of months) {
    const r = await fetch(`https://api.chess.com/pub/player/${USER}/games/${m}`);
    if (!r.ok) continue;
    const data = await r.json();
    for (const g of data.games || []) {
      if (!isStandard(g)) continue;
      const c = compactGame(g, USER);
      if (!known.has(c.id)) found.push(c);
    }
  }
  const extra = store.get('newgames', []);
  const have = new Set(extra.map((g) => g.id));
  for (const g of found) {
    if (!have.has(g.id)) extra.push({ ...g, m: undefined, k: undefined, a: 0, fresh: 1 });
    store.set('game:' + g.id, g);
  }
  store.set('newgames', extra.slice(-200));
  return found.length;
}

// ---- Router ---------------------------------------------------------------------
let cleanup = null;
async function route() {
  if (cleanup) { cleanup(); cleanup = null; }
  const [tab, arg, arg2] = (location.hash.slice(1) || 'play').split('/');
  document.querySelectorAll('nav.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === (tab === 'review' ? 'games' : tab)));
  window.scrollTo(0, 0);
  if (tab === 'stretches') return renderStretches(arg);
  if (tab === 'openings') return renderOpenings();
  if (tab === 'games') return renderGames(arg && decodeURIComponent(arg));
  if (tab === 'review') return renderReview(arg, +arg2 || 0);
  cleanup = await renderPlay(view, { store, onReview: (id) => (location.hash = `review/${id}/0`) });
}
document.querySelectorAll('nav.tabs button').forEach((b) => b.addEventListener('click', () => (location.hash = b.dataset.tab)));
addEventListener('hashchange', route);
route();

// ---- Stretches ------------------------------------------------------------------
async function renderStretches(sel) {
  view.innerHTML = `<h1>Your stretches</h1><p class="muted">Loading…</p>`;
  const [s, idx] = await Promise.all([getSummary(), getIndex()]);
  if (!s || !idx) { view.innerHTML = `<h1>Your stretches</h1><div class="card">No analysis data yet. The daily job hasn't run.</div>`; return; }
  const main = idx.games.filter((g) => g.tcl === 'rapid' && g.tc === '600' && g.rated).sort((a, b) => a.t - b.t);
  const climbs = s.stretches.map((x, i) => ({ ...x, i })).filter((x) => x.type === 'climb');
  const falls = s.stretches.map((x, i) => ({ ...x, i })).filter((x) => x.type === 'fall');
  let [ci, fi] = (sel || '').split(',').map(Number);
  if (!(ci >= 0 && s.stretches[ci]?.type === 'climb')) ci = s.featured?.climb ?? climbs.at(-1)?.i;
  if (!(fi >= 0 && s.stretches[fi]?.type === 'fall')) fi = s.featured?.fall ?? falls.at(-1)?.i;
  const A = s.stretches[ci];
  const B = s.stretches[fi];
  const label = (x) => `${shortDate(x.start)} – ${shortDate(x.end)}: ${x.r0} → ${x.r1}${x.ongoing ? ' (ongoing)' : ''}`;
  const diffs = A && B ? compare(A.stats, B.stats) : [];
  const thin = A && B && (A.stats.analyzed < 40 || B.stats.analyzed < 40);
  const f2 = (x) => (x == null ? '–' : x.toFixed(2));
  const pc = (x) => (x == null ? '–' : Math.round(x * 100) + '%');
  const metric = (name, key, fmt, lower) => {
    const a = A.stats[key], b = B.stats[key];
    const cls = a == null || b == null || a === b ? ['', ''] : (lower ? a < b : a > b) ? ['better', 'worse'] : ['worse', 'better'];
    return `<tr><td>${name}</td><td class="${cls[0]}">${fmt(a)}</td><td class="${cls[1]}">${fmt(b)}</td></tr>`;
  };
  view.innerHTML = `
    <h1>Your stretches</h1>
    <div class="card"><svg class="chart" id="chart"></svg>
      <p class="small muted">Rapid rating over ${main.length} games. Green = climbs, red = falls.</p></div>
    <div class="card">
      <div class="row"><span class="grow">Good stretch</span><select id="selA">${climbs.map((x) => `<option value="${x.i}" ${x.i === ci ? 'selected' : ''}>${label(x)}</option>`).join('')}</select></div>
      <div class="row" style="margin-top:8px"><span class="grow">Bad stretch</span><select id="selB">${falls.map((x) => `<option value="${x.i}" ${x.i === fi ? 'selected' : ''}>${label(x)}</option>`).join('')}</select></div>
    </div>
    ${patterns(s.flags)}
    ${leaks(s.overall)}
    ${A && B ? `
    <p class="small muted">Analyzed so far: ${A.stats.analyzed} of ${A.games} games in the climb, ${B.stats.analyzed} of ${B.games} in the fall.
      ${thin ? '<b>That is a small sample, so treat differences as rough until more games are analyzed.</b>' : ''}</p>
    <h2>What changed</h2>
    <div class="card">${diffs.length ? `
      <table><tr><th></th><th>Climb</th><th>Fall</th></tr>
      ${diffs.map((d) => `<tr><td>${esc(d.label)}</td><td class="${d.goodWasBetter ? 'better' : 'worse'}">${d.good}</td><td class="${d.goodWasBetter ? 'worse' : 'better'}">${d.bad}</td></tr>`).join('')}
      </table><p class="small muted">Sorted by how big the difference is. Green marks the better number.</p>`
      : ''}${diffs.filter((d) => d.size >= 0.25).length === 0 ? '<p class="small">Your play looked fairly similar in both stretches. None of these differences is large. That often means the rating swing came more from who you were paired against and from luck than from a change in how you played, but this data can\'t prove that.</p>' : ''}</div>
    <h2>All the numbers</h2>
    <div class="card"><table><tr><th></th><th>Climb</th><th>Fall</th></tr>
      ${metric('Score (wins + half draws)', 'winRate', pc, false)}
      ${metric('Chess.com accuracy', 'chesscomAccuracy', (x) => (x == null ? '–' : x.toFixed(1)), false)}
      ${metric('Blunders per game', 'blundersPerGame', f2, true)}
      ${metric('Mistakes per game', 'mistakesPerGame', f2, true)}
      ${metric('Inaccuracies per game', 'inaccuraciesPerGame', f2, true)}
      ${metric('Pieces hung or lost per game', 'hangingPerGame', f2, true)}
      ${metric('Forks allowed per game', 'allowedForkPerGame', f2, true)}
      ${metric('Missed wins per game', 'missedWinsPerGame', f2, true)}
      ${metric('Opponent blunders punished', 'punishRate', pc, false)}
      ${metric('Winning positions converted', 'conversionRate', pc, false)}
      ${metric('Lost positions saved', 'saveRate', pc, false)}
      ${metric('Bad moves made in ≤3 seconds', 'rushedShare', pc, true)}
      ${metric('Bad moves with under 1 min left', 'lowTimeShare', pc, true)}
      ${metric('Games lost on time', 'lostOnTime', pc, true)}
      ${metric('Move of first blunder (median)', 'firstBlunderMove', (x) => (x == null ? '–' : x), false)}
    </table></div>
    <h2>Openings</h2>
    <div class="card"><div class="row" style="align-items:flex-start">
      ${[A, B].map((x, k) => `<div class="grow"><b>${k ? 'Fall' : 'Climb'}</b>${x.stats.openings.slice(0, 5).map((o) => `<div class="small">${esc(o.name)} <span class="muted">· ${o.n} games · ${Math.round(o.score * 100)}%</span></div>`).join('')}</div>`).join('')}
    </div></div>
    <h2>Look at the games</h2>
    <div class="row">
      <button class="btn" data-go="${ci}:W">Wins from the climb</button>
      <button class="btn" data-go="${fi}:L">Losses from the fall</button>
      <button class="btn" data-go="${ci}:all">All climb games</button>
      <button class="btn" data-go="${fi}:all">All fall games</button>
    </div>` : '<div class="card">Not enough rating history to find stretches yet.</div>'}
    <p class="small muted" style="margin-top:16px">Updated ${new Date(s.updated).toLocaleString()} · ${s.analyzedGames} of ${s.totalGames} games analyzed</p>`;
  drawChart(document.getElementById('chart'), main, s.stretches, [ci, fi]);
  const go = () => (location.hash = `stretches/${document.getElementById('selA').value},${document.getElementById('selB').value}`);
  document.getElementById('selA')?.addEventListener('change', go);
  document.getElementById('selB')?.addEventListener('change', go);
  view.querySelectorAll('button[data-go]').forEach((b) => b.addEventListener('click', () => (location.hash = 'games/' + encodeURIComponent('s' + b.dataset.go))));
  view.querySelectorAll('li[data-go]').forEach((li) => li.addEventListener('click', () => (location.hash = li.dataset.go)));
}

// Repeated mistakes and kinds of mistakes that are rising or falling.
function patterns(f) {
  if (!f || (!f.repeats?.length && !f.trends?.length)) return '';
  const t2 = (x) => x.toFixed(2);
  return `<h2>Patterns to watch</h2><div class="card">
    ${f.trends.map((t) => `<p><b class="${t.direction === 'worse' ? 'worse' : 'better'}">${t.direction === 'worse' ? 'More often lately' : 'Improving'}:</b> ${esc(t.label)}, ${t2(t.before)} → ${t2(t.now)} per game <span class="small muted">(your latest ${t.recentGames} analyzed games vs the ${t.olderGames} before)</span></p>`).join('')}
    ${f.repeats.length ? `<p class="small muted" style="margin-top:8px">Moves that went wrong in 3 or more of your games:</p>
      <ul class="glist">${f.repeats.slice(0, 8).map((r) => `<li data-go="review/${r.games[0].id}/${r.games[0].ply + 1}">
        <span class="pill">${r.count}×</span>
        <span style="flex:1;min-width:0"><div>${esc(r.label)} <span class="small muted">${esc(r.opening)}</span></div>
        <div class="small muted">${r.better ? `Stockfish usually preferred ${esc(r.better)}` : ''}${r.recent ? ` · ${r.recent} in your last 60 days of games` : ''}</div></span></li>`).join('')}</ul>` : ''}
    ${!f.trends.length ? '<p class="small muted">Trends of rising or falling mistakes appear once enough games are analyzed with the current labels.</p>' : ''}
  </div>`;
}

// The biggest, most consistent leaks across all analyzed rapid games.
function leaks(o) {
  if (!o || !o.analyzed) return '';
  const f = (x) => (x == null ? '–' : x.toFixed(1));
  const pc = (x) => (x == null ? '–' : Math.round(x * 100) + '%');
  const ph = o.badByPhase;
  const worst = Object.entries(ph).sort((a, b) => b[1] - a[1])[0];
  return `<h2>Where your games are lost</h2>
    <div class="card"><p class="small muted">Across ${o.analyzed} analyzed rapid games</p>
    <table>
      <tr><td>Blunders per game</td><td>${f(o.blundersPerGame)}</td></tr>
      <tr><td>Pieces hung or lost per game</td><td>${f(o.hangingPerGame)}</td></tr>
      <tr><td>Mistakes and blunders by phase</td><td>opening ${f(ph.opening)} · middle ${f(ph.middlegame)} · end ${f(ph.endgame)}</td></tr>
      <tr><td>Bad moves played in 3 seconds or less</td><td>${pc(o.rushedShare)}</td></tr>
      <tr><td>Opponent blunders you punished</td><td>${pc(o.punishRate)}</td></tr>
      <tr><td>Winning positions you converted</td><td>${pc(o.conversionRate)}</td></tr>
    </table>
    <p class="small" style="margin-top:8px">Most of your damage happens in the ${worst[0]}. The fastest gain is usually a blunder check before every move: what does their last move attack, and is everything of mine protected?</p></div>`;
}

function drawChart(svg, main, stretches, highlight) {
  const W = svg.clientWidth || 600;
  const H = 170;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  if (!main.length) return;
  const rs = main.map((g) => g.r);
  const lo = Math.min(...rs) - 20;
  const hi = Math.max(...rs) + 20;
  const x = (i) => (i / (main.length - 1)) * W;
  const y = (r) => H - 18 - ((r - lo) / (hi - lo)) * (H - 28);
  let bands = '';
  stretches.forEach((s, k) => {
    const on = highlight.includes(k);
    const col = s.type === 'climb' ? 'var(--good)' : 'var(--bad)';
    bands += `<rect x="${x(s.from)}" y="0" width="${Math.max(1, x(s.to) - x(s.from))}" height="${H - 16}" fill="${col}" opacity="${on ? 0.22 : 0.07}"/>`;
  });
  const step = Math.max(1, Math.floor(main.length / W));
  let d = '';
  for (let i = 0; i < main.length; i += step) d += (d ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(rs[i]).toFixed(1);
  const years = [];
  let last = '';
  main.forEach((g, i) => { const yr = new Date(g.t * 1000).getFullYear(); if (yr + '' !== last) { last = yr + ''; years.push([i, yr]); } });
  svg.innerHTML = `${bands}<path d="${d}" fill="none" stroke="var(--ink)" stroke-width="1.4"/>
    ${years.map(([i, yr]) => `<text x="${x(i) + 2}" y="${H - 3}" font-size="11" fill="var(--muted)">${yr}</text>`).join('')}
    <text x="${W - 2}" y="12" font-size="11" text-anchor="end" fill="var(--muted)">${Math.max(...rs)} peak</text>`;
}

// ---- Openings -------------------------------------------------------------------
async function renderOpenings() {
  view.innerHTML = `<h1>Your openings</h1><p class="muted">Loading…</p>`;
  const s = await getSummary();
  const ops = s?.openings;
  if (!ops?.length) {
    view.innerHTML = `<h1>Your openings</h1><div class="card">The opening breakdown appears after the next daily update.</div>`;
    return;
  }
  const pc = (x) => (x == null ? '–' : Math.round(x * 100) + '%');
  const card = (o, i) => {
    const drop = o.climb && o.fall && o.climb.games >= 20 && o.fall.games >= 20 ? o.fall.score - o.climb.score : null;
    const thin = o.analyzed < 25;
    return `<details class="card op" ${i === 0 ? 'open' : ''}>
      <summary>
        <span class="pill">${o.color}</span>
        <span class="grow" style="flex:1"><span class="name">${esc(o.name)}</span>
          <div class="small muted">${o.games} games · score ${pc(o.score)}${o.firstMistakeMove ? ` · first mistake ~move ${o.firstMistakeMove}` : ''}</div></span>
        ${drop != null && drop <= -0.1 ? `<span class="small drop">${pc(o.climb.score)} → ${pc(o.fall.score)}</span>` : ''}
      </summary>
      <div style="margin-top:10px">
        ${o.climb && o.fall ? `<p class="small">Recent climb: ${pc(o.climb.score)} in ${o.climb.games} games · recent fall: <span class="${drop != null && drop <= -0.1 ? 'drop' : ''}">${pc(o.fall.score)}</span> in ${o.fall.games} games</p>` : ''}
        <p class="small muted">${o.analyzed} games analyzed${thin ? ' (a small sample, so treat these numbers as rough)' : ''}. ${o.noMistake} had no mistake at all.</p>
        ${o.firstMistakeMove ? `
        <div class="row" style="gap:18px;margin:8px 0">
          <div><div class="big">${o.firstMistakeMove}</div><div class="small muted">typical move of your<br>first mistake</div></div>
          <div><div class="big">${pc(o.byMove12)}</div><div class="small muted">happen by<br>move 12</div></div>
          <div><div class="big">${pc(o.fineBefore)}</div><div class="small muted">you were fine<br>until then</div></div>
        </div>
        <h2 style="margin-top:12px">What the first mistake was</h2>
        ${o.kinds.map((k) => `<div class="bar"><span>${esc(k.label)}</span><span style="text-align:right">${pc(k.share)}</span><div class="track"><div style="width:${Math.round(k.share * 100)}%"></div></div></div>`).join('')}
        ${o.repeats.length ? `<h2>Mistakes you repeat</h2>
          ${o.repeats.map((r) => `<div class="row small" style="margin:4px 0"><span class="grow">${esc(r.label)} <span class="muted">· ${r.count} games</span></span>
            ${r.games.slice(0, 3).map((x, k) => `<a class="btn" style="padding:4px 8px;text-decoration:none" href="#review/${x.id}/${x.ply + 1}">Game ${k + 1}</a>`).join('')}</div>`).join('')}` : ''}
        <h2>Your games, at the first mistake</h2>
        <ul class="glist">${o.examples.slice(0, 12).map((e) => `
          <li data-go="review/${e.id}/${e.ply + 1}"><span class="res ${e.res}">${e.res}</span>
            <span style="flex:1;min-width:0"><div>${esc(e.label)} <span class="muted small">${esc(e.kind)}</span></div>
            <div class="small muted">vs ${esc(e.opp)} · ${date(e.t)}</div></span></li>`).join('')}</ul>` : '<p class="small muted">No analyzed games yet.</p>'}
      </div>
    </details>`;
  };
  view.innerHTML = `<h1>Your openings</h1>
    <p class="small muted">Grouped by your own first moves, rapid games only. "First mistake" is your first move the engine rates a mistake or blunder. Tap an opening for details, and a game to jump to that moment.</p>
    ${ops.map(card).join('')}
    <p class="small muted">Updated ${new Date(s.updated).toLocaleString()}</p>`;
  view.querySelectorAll('[data-go]').forEach((li) => li.addEventListener('click', () => (location.hash = li.dataset.go)));
}

// ---- Games ----------------------------------------------------------------------
async function renderGames(filter) {
  view.innerHTML = `<h1>Games</h1><p class="muted">Loading…</p>`;
  let games = await allGames();
  let title = 'Recent games';
  if (filter && filter.startsWith('s')) {
    const [si, which] = filter.slice(1).split(':');
    const s = (await getSummary())?.stretches[+si];
    if (s) {
      const main = games.filter((g) => g.tcl === 'rapid' && g.tc === '600' && g.rated).sort((a, b) => a.t - b.t);
      games = main.slice(s.from, s.to + 1).reverse();
      if (which === 'W' || which === 'L') games = games.filter((g) => g.res === which);
      title = `${which === 'W' ? 'Wins' : which === 'L' ? 'Losses' : 'Games'} from the ${s.type}, ${shortDate(s.start)} – ${shortDate(s.end)}`;
      games.sort((a, b) => b.a - a.a || b.t - a.t);
    }
  }
  let shown = 60;
  const draw = () => {
    view.innerHTML = `
      <h1>${esc(title)}</h1>
      <div class="card">
        <div class="row"><button class="btn primary" id="check">Check for new games</button>
        <a class="btn" style="text-decoration:none" href="https://github.com/${REPO}/actions/workflows/update.yml" target="_blank" rel="noopener">Run full update</a></div>
        <p class="small muted" id="checkmsg">"Check" pulls your latest games from Chess.com so you can analyze one right here. "Run full update" opens GitHub, where you can start the daily job early.</p>
      </div>
      ${filter ? '<p><a href="#games">← All games</a></p>' : ''}
      <ul class="glist">${games.slice(0, shown).map((g) => `
        <li data-id="${g.id}" data-t="${g.t}">
          <span class="res ${g.res}">${g.res}</span>
          <span class="grow" style="flex:1;min-width:0">
            <div style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">vs ${esc(g.opp)} <span class="muted">(${g.or})</span></div>
            <div class="small muted">${date(g.t)} · ${g.c === 'w' ? 'White' : 'Black'} · ${esc(g.eco || g.tcl)}</div>
          </span>
          ${g.fresh ? '<span class="pill">new</span>' : ''}
          <span class="pill">${g.a ? 'analyzed' : 'not yet'}</span>
        </li>`).join('')}</ul>
      ${games.length > shown ? '<p><button class="btn" id="more">Show more</button></p>' : ''}`;
    view.querySelectorAll('.glist li').forEach((li) => li.addEventListener('click', () => (location.hash = `review/${li.dataset.id}/0`)));
    document.getElementById('more')?.addEventListener('click', () => { shown += 60; draw(); });
    document.getElementById('check').addEventListener('click', async (e) => {
      e.target.disabled = true;
      const msg = document.getElementById('checkmsg');
      msg.textContent = 'Checking Chess.com…';
      try {
        const n = await checkNewGames();
        msg.textContent = n ? `Found ${n} game(s) that aren't analyzed on the server yet. Tap one to analyze it here.` : 'No new games since the last daily update.';
        if (n) { games = await allGames(); title = 'Recent games'; filter = null; draw(); document.getElementById('checkmsg').textContent = `Found ${n} new game(s). Tap one to analyze it here.`; }
      } catch (err) {
        msg.textContent = 'Could not reach Chess.com: ' + err.message;
      }
      e.target.disabled = false;
    });
  };
  draw();
}

// ---- Review ---------------------------------------------------------------------
async function renderReview(id, startPly) {
  view.innerHTML = `<p class="muted">Loading game…</p>`;
  const meta = (await allGames()).find((g) => g.id === id);
  const g = meta && (await getGame(id, meta.t));
  if (!g) { view.innerHTML = `<div class="card">Couldn't find that game.</div>`; return; }
  let an = await getAnalysis(id, g.t);
  const sans = g.m ? g.m.split(' ') : [];
  const c = new Chess();
  const fens = [c.fen()];
  const moves = [];
  for (const s of sans) { moves.push(c.move(s)); fens.push(c.fen()); }
  const orient = cgColor(g.c);
  let ply = Math.min(startPly, sans.length);
  view.innerHTML = `
    <p><a href="#games">← Games</a></p>
    <h1 style="margin-bottom:2px">${g.res === 'W' ? 'Win' : g.res === 'L' ? 'Loss' : 'Draw'} vs ${esc(g.opp)} <span class="muted small">(${g.or})</span></h1>
    <p class="small muted">${date(g.t)} · you were ${g.c === 'w' ? 'White' : 'Black'} (${g.r}) · ${esc(g.eco)} · <a href="${g.url}" target="_blank" rel="noopener">Chess.com</a></p>
    <div class="boardwrap"><div class="evalbar" id="evalbar"><div></div></div><div class="board"><div id="board"></div></div></div>
    <div class="row" style="margin-top:8px">
      <button class="btn" id="first">⏮</button><button class="btn" id="prev">◀</button><button class="btn" id="next">▶</button><button class="btn" id="last">⏭</button>
      <button class="btn primary grow" id="nextbad">Next mistake ›</button>
    </div>
    <div id="coach"></div>
    <div class="row" id="coachlink" style="margin:6px 0"></div>
    <div class="card"><div class="moves" id="moves"></div></div>
    <div id="summary"></div>`;
  coachButton(document.getElementById('coachlink'), () => ({ sans, me: g.c, ply }));
  const board = makeBoard(document.getElementById('board'), { orientation: orient, viewOnly: true });
  cleanup = () => board.destroy();
  const coachEl = document.getElementById('coach');
  const movesEl = document.getElementById('moves');
  const mine = g.c === 'w' ? 0 : 1;

  const drawMoves = () => {
    let h = '';
    sans.forEach((s, i) => {
      if (i % 2 === 0) h += `<span class="no">${i / 2 + 1}.</span>`;
      const k = an ? an.c[i] : 0;
      h += `<span data-p="${i + 1}" class="${ply === i + 1 ? 'cur ' : ''}${k ? 'c' + k : ''}">${esc(s)}${k === 3 ? '??' : k === 2 ? '?' : k === 1 ? '?!' : ''}</span>`;
    });
    movesEl.innerHTML = h;
    movesEl.querySelectorAll('[data-p]').forEach((el) => el.addEventListener('click', () => go(+el.dataset.p)));
    movesEl.querySelector('.cur')?.scrollIntoView({ block: 'nearest' });
  };

  const go = (p) => {
    ply = Math.max(0, Math.min(sans.length, p));
    history.replaceState(null, '', `#review/${id}/${ply}`);
    const m = moves[ply - 1];
    board.set({ fen: fens[ply], lastMove: m ? [m.from, m.to] : undefined, check: new Chess(fens[ply]).inCheck() });
    const shapes = [];
    let html = '';
    if (an) {
      setEvalBar(document.getElementById('evalbar'), an.ev[ply], orient);
      const i = ply - 1;
      const e = an.ex[i];
      if (i >= 0 && an.c[i] >= 1 && i % 2 === mine) {
        shapes.push(arrow(an.bm[i], 'green'));
        if (e?.refute?.[0]) {
          const pos = new Chess(fens[ply]);
          try { const r = pos.move(e.refute[0]); shapes.push(arrow(r.from + r.to, 'red')); } catch {}
        }
        const name = CLASS[an.c[i]];
        html = `<div class="card coach ${name}"><div class="title">${esc(sans[i])} was ${name === 'inaccuracy' ? 'an' : 'a'} ${name}</div>
          <p>${esc(e?.text || '')}</p>
          <p class="small muted">${e?.phase ? e.phase : ''}${e?.tags?.includes('rushed') ? ' · played in 3 seconds or less' : ''}${e?.tags?.includes('low_time') ? ' · under a minute on your clock' : ''} · green arrow = better move, red = their reply</p></div>`;
      } else if (i >= 0 && an.c[i] >= 2 && i % 2 !== mine) {
        const next = an.c[i + 1];
        shapes.push(arrow(an.bm[i + 1], 'blue'));
        html = `<div class="card coach"><div class="title">Your opponent's ${esc(sans[i])} was a ${CLASS[an.c[i]]}</div>
          <p>${i + 1 < sans.length ? (an.l[i + 1] < 50 ? 'You found a good reply. Nice.' : `There was a chance to punish it: ${esc(new Chess(fens[ply]).move({ from: an.bm[i + 1].slice(0, 2), to: an.bm[i + 1].slice(2, 4), promotion: an.bm[i + 1][4] || undefined })?.san || '')} (blue arrow).`) : ''}</p></div>`;
      } else if (ply > 0) {
        html = `<div class="card small muted">Position: ${fmtEval(an.ev[ply])} (${describe(an.ev[ply], g.c)} for you)</div>`;
      }
    }
    board.setAutoShapes(shapes.filter(Boolean));
    coachEl.innerHTML = html;
    drawMoves();
  };

  const drawSummary = () => {
    const el = document.getElementById('summary');
    if (!an) {
      el.innerHTML = `<div class="card"><b>Not analyzed yet.</b> <p class="small muted">You can analyze it on this device now. It takes about a minute.</p>
        <button class="btn primary" id="analyze">Analyze this game</button><div class="progress" style="margin-top:8px"><div id="bar"></div></div></div>`;
      document.getElementById('analyze').addEventListener('click', runAnalysis);
      return;
    }
    const counts = [0, 0, 0, 0];
    an.c.forEach((k, i) => { if (i % 2 === mine) counts[k]++; });
    el.innerHTML = `<div class="card small">Your moves: <span class="c3">${counts[3]} blunders</span>, <span class="c2">${counts[2]} mistakes</span>, <span class="c1">${counts[1]} inaccuracies</span>.</div>`;
  };

  async function runAnalysis(e) {
    e.target.disabled = true;
    e.target.textContent = 'Starting engine…';
    const engine = await startWebEngine();
    e.target.textContent = 'Analyzing…';
    const bar = document.getElementById('bar');
    try {
      an = await analyzeGame({ sans, clocks: g.k || [], engine, depth: 11, me: g.c, onProgress: (a, b) => (bar.style.width = (100 * a) / b + '%') });
      store.set('an:' + id, an);
    } finally {
      engine.terminate();
    }
    drawSummary();
    go(ply);
  }

  document.getElementById('first').onclick = () => go(0);
  document.getElementById('prev').onclick = () => go(ply - 1);
  document.getElementById('next').onclick = () => go(ply + 1);
  document.getElementById('last').onclick = () => go(sans.length);
  document.getElementById('nextbad').onclick = () => {
    if (!an) return;
    for (let i = ply; i < sans.length; i++) if (i % 2 === mine && an.c[i] >= 2) return go(i + 1);
    for (let i = 0; i < sans.length; i++) if (i % 2 === mine && an.c[i] >= 2) return go(i + 1);
  };
  const onKey = (e) => { if (e.key === 'ArrowLeft') go(ply - 1); if (e.key === 'ArrowRight') go(ply + 1); };
  addEventListener('keydown', onKey);
  const prevCleanup = cleanup;
  cleanup = () => { prevCleanup(); removeEventListener('keydown', onKey); };
  drawSummary();
  go(ply);
}
