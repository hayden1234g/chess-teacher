// Play against the computer with a coach that stops you when you make a mistake.
import { Chess } from '../vendor/chess.js';
import { encode, winProb, classify, explain, CLASS, fmtEval, describe, pvToSan, MATE } from '../lib/review.js';
import { makeBoard, legalDests, arrow, setEvalBar, cgColor } from './board.js';
import { startWebEngine } from './engine-web.js';
import { coachButton } from './coach-link.js';
import { botMove, BOT_LEVELS, STYLE_PRESETS } from '../lib/bot.js';
import { STEER, bookKey } from '../lib/openings.js';

// Opponent strength and style live in lib/bot.js; rating estimates come from app/bot-levels.json,
// measured against how accurately real Chess.com rapid players play (scripts: calibrate-bots).
const STRICT = [
  { name: 'Blunders only', min: 3 },
  { name: 'Mistakes and blunders', min: 2 },
  { name: 'Everything', min: 1 },
];
const COACH_DEPTH = 12;

export async function renderPlay(view, { store }) {
  const settings = { color: 'w', level: 3, strict: 1, hints: true, aggression: 0, tactics: 0, ...store.get('play:settings', {}) };
  if (settings.level >= BOT_LEVELS.length) settings.level = 3;
  let est = null;
  let BOOK = null;
  try { BOOK = await fetch('coach-data/book.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)); } catch {}
  const OPENINGS = (BOOK?.openings || []).filter((o) => !/other/.test(o.name));
  if (settings.guide === undefined) settings.guide = true;
  try { est = await fetch('app/bot-levels.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)); } catch {}
  const levelName = (i) => `Level ${i + 1}${est?.levels?.[i] ? ` · plays like ${est.levels[i].label}` : ''}`;
  const saved = store.get('play:game');
  view.innerHTML = `
    <h1>Play with a coach</h1>
    <div class="card" id="setup">
      <div class="row"><span class="grow">You play</span>
        <div class="seg" id="color"><button data-v="w">White</button><button data-v="b">Black</button><button data-v="r">Random</button></div></div>
      ${OPENINGS.length ? `<div class="row" style="margin-top:8px"><span class="grow">Opening</span>
        <select id="opening"><option value="">Any</option>${OPENINGS.map((o, i) => `<option value="${i}">${o.color === 'w' ? 'White' : 'Black'}: ${o.name}</option>`).join('')}</select></div>
      <label class="row" style="margin-top:8px"><span class="grow">Show my usual moves in the opening</span><input type="checkbox" id="guide"></label>` : ''}
      <div class="row" style="margin-top:8px"><span class="grow">Computer</span>
        <select id="level">${BOT_LEVELS.map((l, i) => `<option value="${i}">${levelName(i)}</option>`).join('')}</select></div>
      ${est?.yourRating ? `<p class="small muted" style="margin:4px 0 0">Your rapid rating is ${est.yourRating}. Each estimate compares how accurately that level plays with real Chess.com rapid players in your games (give or take about 100). Above 1400 there's little data, so those are just "1500+".</p>` : ''}
      <div class="row" style="margin-top:10px"><span class="grow">Style</span>
        <select id="preset">${Object.keys(STYLE_PRESETS).map((k) => `<option>${k}</option>`).join('')}<option>Custom</option></select></div>
      <div class="slider"><span>Solid</span><input type="range" id="aggr" min="-100" max="100" step="10" aria-label="Solid to aggressive"><span>Aggressive</span></div>
      <div class="slider"><span>Positional</span><input type="range" id="tact" min="-100" max="100" step="10" aria-label="Positional to tactical"><span>Tactical</span></div>
      <div class="row" style="margin-top:8px"><span class="grow">Stop me for</span>
        <select id="strict">${STRICT.map((s, i) => `<option value="${i}">${s.name}</option>`).join('')}</select></div>
      <label class="row" style="margin-top:8px"><span class="grow">Tell me when the computer slips up</span><input type="checkbox" id="hints"></label>
      <div class="row" style="margin-top:10px"><button class="btn primary grow" id="start">New game</button>${saved ? '<button class="btn" id="resume">Resume game</button>' : ''}</div>
      <p class="small muted">Pick a level a little above your rating for practice that pushes you. Style changes how it plays, not how strong it is.</p>
    </div>
    <div id="game" class="hidden">
      <div class="boardwrap"><div class="evalbar hidden" id="evalbar"><div></div></div><div class="board"><div id="board"></div></div></div>
      <div id="status" class="small muted" style="margin:6px 0"></div>
      <div id="guideline" class="small" style="margin:-2px 0 6px"></div>
      <div id="coach"></div>
      <div class="row">
        <button class="btn" id="undo">Take back</button>
        <button class="btn" id="hint">Hint</button>
        <button class="btn" id="evalbtn">Show eval</button>
        <button class="btn" id="resign">New game</button>
      </div>
      <div class="row" id="coachlink" style="margin-top:8px"></div>
      <div class="card"><div class="moves" id="moves"></div></div>
      <p class="small muted" id="tally"></p>
    </div>`;

  const $ = (id) => document.getElementById(id);
  const seg = $('color');
  const setSeg = () => seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === settings.color));
  setSeg();
  seg.onclick = (e) => { if (e.target.dataset.v) { settings.color = e.target.dataset.v; setSeg(); } };
  $('level').value = settings.level;
  if ($('opening')) {
    $('opening').value = settings.opening ?? '';
    $('guide').checked = settings.guide;
    $('opening').onchange = () => { const o = OPENINGS[+$('opening').value]; if ($('opening').value !== '' && o) { settings.color = o.color; setSeg(); } };
  }
  const syncPreset = () => {
    const name = Object.keys(STYLE_PRESETS).find((k) => STYLE_PRESETS[k].aggression === settings.aggression && STYLE_PRESETS[k].tactics === settings.tactics);
    $('preset').value = name || 'Custom';
    $('aggr').value = Math.round(settings.aggression * 100);
    $('tact').value = Math.round(settings.tactics * 100);
  };
  syncPreset();
  $('preset').onchange = () => { const p = STYLE_PRESETS[$('preset').value]; if (p) { settings.aggression = p.aggression; settings.tactics = p.tactics; syncPreset(); } };
  $('aggr').oninput = () => { settings.aggression = +$('aggr').value / 100; syncPreset(); };
  $('tact').oninput = () => { settings.tactics = +$('tact').value / 100; syncPreset(); };
  $('strict').value = settings.strict;
  $('hints').checked = settings.hints;

  let coachEng = null;
  let oppEng = null;
  let board = null;
  let chess = null;
  let me = 'w';
  let evals = []; // eval after each ply (White's view), evals[0] = start
  let pvs = []; // engine line from each position
  let flags = []; // class of each ply
  let busy = false;
  let paused = null; // pending coach stop
  let showEval = false;
  let tally = { blunder: 0, mistake: 0, inaccuracy: 0, takebacks: 0 };
  let alive = true;

  async function engines() {
    if (!coachEng) coachEng = await startWebEngine();
    if (!oppEng) oppEng = await startWebEngine();
  }

  const status = (t) => ($('status').textContent = t);
  const save = () => store.set('play:game', { moves: chess.history(), me, evals, pvs, flags, tally, level: settings.level, strict: settings.strict, hints: settings.hints, aggression: settings.aggression, tactics: settings.tactics });

  async function analyse(fen) {
    const c = new Chess(fen);
    if (c.isCheckmate()) return { v: c.turn() === 'w' ? -MATE : MATE, pv: [] };
    if (c.isGameOver()) return { v: 0, pv: [] };
    const r = await coachEng.analyse(fen, { depth: COACH_DEPTH });
    return { v: encode(r), pv: r.pv };
  }

  function redraw(shapes = []) {
    const turn = chess.turn();
    const over = chess.isGameOver();
    board.set({
      fen: chess.fen(),
      turnColor: cgColor(turn),
      check: chess.inCheck(),
      lastMove: (() => { const h = chess.history({ verbose: true }); const m = h[h.length - 1]; return m ? [m.from, m.to] : undefined; })(),
      movable: { color: !over && !busy && !paused && turn === me ? cgColor(me) : undefined, dests: legalDests(chess), free: false },
    });
    board.setAutoShapes(shapes.filter(Boolean));
    if (showEval && evals.length) setEvalBar($('evalbar'), evals[evals.length - 1], cgColor(me));
    $('evalbar').classList.toggle('hidden', !showEval);
    const h = chess.history();
    $('moves').innerHTML = h.map((s, i) => `${i % 2 === 0 ? `<span class="no">${i / 2 + 1}.</span>` : ''}<span class="${flags[i] ? 'c' + flags[i] : ''}">${s}</span>`).join('');
    $('moves').scrollTop = 1e6;
    guide();
    $('tally').textContent = `This game: ${tally.blunder} blunders, ${tally.mistake} mistakes, ${tally.inaccuracy} inaccuracies, ${tally.takebacks} take-backs.`;
    if (over) {
      const res = chess.isCheckmate() ? (chess.turn() === me ? 'You were checkmated.' : 'Checkmate. You win!') : 'Draw.';
      status(res);
    }
  }

  function coachCard(html, cls = '') {
    $('coach').innerHTML = html ? `<div class="card coach ${cls}">${html}</div>` : '';
  }

  async function onUserMove(from, to) {
    if (busy || paused) return;
    const fenBefore = chess.fen();
    const piece = chess.get(from);
    const promo = piece?.type === 'p' && (to[1] === '8' || to[1] === '1') ? 'q' : undefined;
    let move;
    try { move = chess.move({ from, to, promotion: promo }); } catch { redraw(); return; }
    busy = true;
    coachCard('');
    redraw();
    status('Coach is checking your move…');
    const before = { v: evals[evals.length - 1], pv: pvs[pvs.length - 1] };
    const after = await analyse(chess.fen());
    if (!alive) return;
    const wpB = winProb(before.v);
    const wpA = winProb(after.v);
    let loss = me === 'w' ? wpB - wpA : wpA - wpB;
    if (before.pv[0] === move.from + move.to + (move.promotion || '')) loss = 0;
    const k = classify(Math.max(0, loss));
    evals.push(after.v);
    pvs.push(after.pv);
    flags.push(k);
    if (k) tally[CLASS[k]]++;
    if (k >= STRICT[settings.strict].min) {
      const e = explain({ fenBefore, fenAfter: chess.fen(), move, evBefore: before.v, evAfter: after.v, bestPv: before.pv, refutePv: after.pv });
      paused = { e, k, fenBefore, before };
      busy = false;
      const name = CLASS[k];
      coachCard(`<div class="title">Wait: ${move.san} is ${name === 'inaccuracy' ? 'an' : 'a'} ${name}.</div>
        <p>${e.text}</p>
        <div class="row"><button class="btn primary" id="tb">Take it back</button><button class="btn" id="show">Show the better move</button><button class="btn" id="keep">Play on anyway</button></div>`, name);
      status('');
      const refute = e.refute[0] ? new Chess(chess.fen()).move(e.refute[0]) : null;
      redraw([refute ? arrow(refute.from + refute.to, 'red') : null]);
      $('tb').onclick = () => { takeBack(1); };
      $('show').onclick = () => { redraw([arrow(before.pv[0], 'green'), refute ? arrow(refute.from + refute.to, 'red') : null]); $('show').textContent = `Better: ${pvToSan(fenBefore, before.pv, 1)[0] || '?'}`; };
      $('keep').onclick = () => { paused = null; coachCard(''); engineMove(); };
      save();
      return;
    }
    busy = false;
    save();
    engineMove();
  }

  function takeBack(n) {
    for (let i = 0; i < n; i++) {
      if (!chess.history().length) break;
      chess.undo();
      evals.pop();
      pvs.pop();
      flags.pop();
    }
    // make sure it's my turn
    if (chess.turn() !== me && chess.history().length) { chess.undo(); evals.pop(); pvs.pop(); flags.pop(); }
    tally.takebacks++;
    paused = null;
    coachCard('');
    status('Your move.');
    redraw();
    save();
  }

  // Early on, answer like your real Chess.com opponents did (and steer into the chosen opening).
  function openingMove(fen) {
    const ply = chess.history().length;
    if (!BOOK || ply >= 20) return null;
    const o = settings.opening !== '' && settings.opening != null ? OPENINGS[+settings.opening] : null;
    let san = o && o.color === me ? STEER[o.name]?.[ply] : null;
    if (!san) {
      const ent = BOOK.book[bookKey(fen)]?.[me];
      const total = ent ? Object.values(ent).reduce((a, m) => a + m[0], 0) : 0;
      if (!ent || total < 3) return null;
      let x = Math.random() * total;
      for (const [mv, [n]] of Object.entries(ent)) { x -= n; if (x <= 0) { san = mv; break; } }
    }
    const t = new (chess.constructor)(fen);
    try { const m = t.move(san); return { uci: m.from + m.to + (m.promotion || ''), san: m.san }; } catch { return null; }
  }
  function guide() {
    const el = $('guideline');
    if (!el) return;
    el.textContent = '';
    if (!settings.guide || !BOOK || !chess || chess.turn() !== me || chess.history().length >= 20 || chess.isGameOver()) return;
    const ent = BOOK.book[bookKey(chess.fen())]?.[me];
    if (!ent) return;
    const [mv, [n, sc]] = Object.entries(ent).sort((a, b) => b[1][0] - a[1][0])[0];
    if (n < 3) return;
    el.textContent = `Your usual move here: ${mv} (${n} games, scored ${sc}%)`;
  }

  async function engineMove() {
    if (chess.isGameOver()) { redraw(); return; }
    busy = true;
    status('Computer is thinking…');
    redraw();
    const fen = chess.fen();
    const r = (await openingMove(fen)) || (await botMove(oppEng, fen, settings.level, { aggression: settings.aggression, tactics: settings.tactics }));
    if (!alive) return;
    await new Promise((res) => setTimeout(res, 250));
    const u = r.uci;
    const mv = chess.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
    redraw();
    status('Your move.');
    const after = await analyse(chess.fen());
    if (!alive) return;
    const before = evals[evals.length - 1];
    let loss = me === 'w' ? winProb(after.v) - winProb(before) : winProb(before) - winProb(after.v);
    if (pvs[pvs.length - 1][0] === u) loss = 0;
    const k = classify(Math.max(0, loss));
    evals.push(after.v);
    pvs.push(after.pv);
    flags.push(k);
    busy = false;
    if (settings.hints && k >= 2 && !chess.isGameOver()) {
      coachCard(`<div class="title">The computer just made a ${CLASS[k]} with ${mv.san}.</div><p>There's a way to take advantage of it. Look for checks, captures and threats. Tap Hint if you're stuck.</p>`);
    } else coachCard('');
    redraw();
    save();
  }

  function hint() {
    if (busy || paused || chess.turn() !== me) return;
    const pv = pvs[pvs.length - 1];
    if (!pv?.[0]) return;
    const san = pvToSan(chess.fen(), pv, 1)[0];
    const pieceName = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' }[chess.get(pv[0].slice(0, 2))?.type];
    if (!$('hint').dataset.level || $('hint').dataset.fen !== chess.fen()) {
      $('hint').dataset.level = '1';
      $('hint').dataset.fen = chess.fen();
      coachCard(`<div class="title">Hint</div><p>Look at your ${pieceName}. ${describe(evals[evals.length - 1], me) === 'about equal' ? '' : `Right now you're ${describe(evals[evals.length - 1], me)}.`}</p><p class="small muted">Tap Hint again to see the move.</p>`);
      board.setAutoShapes([{ orig: pv[0].slice(0, 2), brush: 'green' }]);
    } else {
      coachCard(`<div class="title">Hint</div><p>The engine likes ${san}.</p>`);
      board.setAutoShapes([arrow(pv[0], 'green')]);
    }
  }

  async function start(resume) {
    Object.assign(settings, { level: +$('level').value, strict: +$('strict').value, hints: $('hints').checked });
    if ($('opening')) Object.assign(settings, { opening: $('opening').value, guide: $('guide').checked });
    store.set('play:settings', settings);
    $('start').disabled = true;
    $('start').textContent = 'Loading engine…';
    await engines();
    chess = new Chess();
    tally = { blunder: 0, mistake: 0, inaccuracy: 0, takebacks: 0 };
    if (resume && saved) {
      me = saved.me;
      for (const s of saved.moves) chess.move(s);
      ({ evals, pvs, flags, tally } = saved);
      Object.assign(settings, { level: Math.min(saved.level, BOT_LEVELS.length - 1), strict: saved.strict, hints: saved.hints, aggression: saved.aggression || 0, tactics: saved.tactics || 0 });
    } else {
      me = settings.color === 'r' ? (Math.random() < 0.5 ? 'w' : 'b') : settings.color;
      const first = await analyse(chess.fen());
      evals = [first.v];
      pvs = [first.pv];
      flags = [];
    }
    $('setup').classList.add('hidden');
    $('game').classList.remove('hidden');
    if (board) board.destroy();
    board = makeBoard($('board'), {
      orientation: cgColor(me),
      movable: { free: false, showDests: true, events: { after: (from, to) => onUserMove(from, to) } },
      premovable: { enabled: false },
    });
    save();
    redraw();
    if (chess.turn() !== me && !chess.isGameOver()) engineMove();
    else status('Your move.');
  }

  coachButton($('coachlink'), () => ({ sans: chess ? chess.history() : [], me, ply: chess ? chess.history().length : 0 }));
  $('start').onclick = () => start(false);
  if ($('resume')) $('resume').onclick = () => start(true);
  $('undo').onclick = () => { if (!busy) takeBack(paused ? 1 : 2); };
  $('hint').onclick = hint;
  $('evalbtn').onclick = () => { showEval = !showEval; $('evalbtn').textContent = showEval ? 'Hide eval' : 'Show eval'; redraw(); };
  $('resign').onclick = () => { store.set('play:game', null); location.reload(); };

  return () => {
    alive = false;
    board?.destroy();
    coachEng?.terminate();
    oppEng?.terminate();
  };
}
