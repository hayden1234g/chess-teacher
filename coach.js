// Chess Coach: an analysis board plus a chat with Claude, who can query Stockfish itself.
import { Chess } from './vendor/chess.js';
import { encode, winProb, classify, explain, CLASS, fmtEval, describe, pvToSan, lineText, phaseOf, parsePgnMoves, MATE } from './lib/review.js';
import { makeBoard, legalDests, arrow, setEvalBar, cgColor } from './app/board.js';
import { startWebEngine } from './app/engine-web.js';

const $ = (id) => document.getElementById(id);
const store = {
  get(k, d = null) { try { const v = localStorage.getItem('coach:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('coach:' + k, JSON.stringify(v)); } catch {} },
};

// ---- Game state: a start position and one line of moves ----------------------
let g = store.get('game', { start: new Chess().fen(), sans: [], cur: 0, me: 'w' });
let turns = store.get('turns', []); // chat turns {role, content, shown, depth}
const fenAt = (ply) => { const c = new Chess(g.start); for (const s of g.sans.slice(0, ply)) c.move(s); return c; };
const save = () => { store.set('game', g); store.set('turns', turns.slice(-30)); };
// Opening practice state (see the Practice section below)
const practice = { on: false, color: 'w', name: '', steer: {}, busy: false, attempts: 0, slip: null, cache: new Map() };

// ---- Engine --------------------------------------------------------------------
let engine = null;
let engineState = 'loading';
const engineReady = (async () => {
  try {
    engine = await Promise.race([startWebEngine(), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 20000))]);
    engineState = 'ready';
  } catch {
    engineState = 'failed';
  }
  drawStatus();
  refreshEval();
})();

function scoreWords(v, me) {
  return `${fmtEval(v)} from White's side; ${describe(v, me)} for ${me === 'w' ? 'White' : 'Black'}`;
}
async function lines(fen, n = 3, depth = 13) {
  const c = new Chess(fen);
  if (c.isCheckmate()) return [{ v: c.turn() === 'w' ? -MATE : MATE, pv: [] }];
  if (c.isGameOver()) return [{ v: 0, pv: [] }];
  const r = await engine.analyseMulti(fen, { depth, multipv: n });
  return r.map((x) => ({ v: encode(x), pv: x.pv }));
}

// ---- Board ---------------------------------------------------------------------
const board = makeBoard($('board'), {
  orientation: cgColor(g.me),
  movable: { free: false, color: 'both', showDests: true, events: { after: onMove } },
  premovable: { enabled: false },
});
let shapes = [];
function onMove(from, to) {
  const c = fenAt(g.cur);
  const p = c.get(from);
  const promo = p?.type === 'p' && (to[1] === '8' || to[1] === '1') ? 'q' : undefined;
  let m;
  const fenBefore = c.fen();
  try { m = c.move({ from, to, promotion: promo }); } catch { draw(); return; }
  if (practice.on) { practiceMove(m, fenBefore); return; }
  if (g.sans[g.cur] === m.san) g.cur++;
  else { g.sans = g.sans.slice(0, g.cur).concat(m.san); g.cur++; }
  shapes = [];
  draw();
}
function go(p) { if (practice.on) return; g.cur = Math.max(0, Math.min(g.sans.length, p)); shapes = []; draw(); }

let evalTimer;
function draw() {
  const c = fenAt(g.cur);
  const h = c.history({ verbose: true });
  const last = g.cur > 0 ? fenAt(g.cur - 1).move(g.sans[g.cur - 1]) : null;
  board.set({
    fen: c.fen(), turnColor: cgColor(c.turn()), check: c.inCheck(), orientation: cgColor(g.me),
    lastMove: last ? [last.from, last.to] : undefined,
    movable: { color: practice.on ? (c.turn() === practice.color && !practice.busy && !c.isGameOver() ? cgColor(practice.color) : undefined) : 'both', dests: legalDests(c), free: false },
  });
  board.setAutoShapes(shapes);
  const start = new Chess(g.start);
  let n = +start.fen().split(' ')[5];
  let white = start.turn() === 'w';
  let html = '';
  g.sans.forEach((s, i) => {
    if (white) html += `<span class="no">${n}.</span>`;
    else if (i === 0) html += `<span class="no">${n}...</span>`;
    html += `<button class="mv${i + 1 === g.cur ? ' cur' : ''}" data-p="${i + 1}">${esc(s)}</button>`;
    if (!white) n++;
    white = !white;
  });
  $('moves').innerHTML = html || '<span class="muted">Make moves on the board, or paste a game below.</span>';
  $('moves').querySelector('.cur')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  $('pos').textContent = c.isCheckmate() ? 'Checkmate' : c.isGameOver() ? 'Game over' : `${c.turn() === 'w' ? 'White' : 'Black'} to move`;
  save();
  clearTimeout(evalTimer);
  evalTimer = setTimeout(refreshEval, 250);
}
// Panels above the board opening or closing move it; keep the board's cached position fresh.
$('loader').addEventListener('toggle', () => requestAnimationFrame(() => board.redrawAll()));
$('moves').addEventListener('click', (e) => { const p = e.target.closest('[data-p]'); if (p) go(+p.dataset.p); });
$('first').onclick = () => go(0);
$('prev').onclick = () => go(g.cur - 1);
$('next').onclick = () => go(g.cur + 1);
$('last').onclick = () => go(g.sans.length);
$('flip').onclick = () => { g.me = g.me === 'w' ? 'b' : 'w'; draw(); };
addEventListener('keydown', (e) => { if (e.target.tagName === 'TEXTAREA') return; if (e.key === 'ArrowLeft') go(g.cur - 1); if (e.key === 'ArrowRight') go(g.cur + 1); });

let evalSeq = 0;
async function refreshEval() {
  if (engineState !== 'ready') return;
  const seq = ++evalSeq;
  const fen = fenAt(g.cur).fen();
  const [best] = await lines(fen, 1, 11);
  if (seq !== evalSeq) return;
  setEvalBar($('evalbar'), best.v, cgColor(g.me));
  $('evaltxt').textContent = fmtEval(best.v);
}
function drawStatus() {
  $('engine').textContent = engineState === 'ready' ? '' : engineState === 'loading' ? 'Loading Stockfish…' : 'Stockfish could not start here, so the coach will answer without checking lines.';
}

// ---- Loading a game ------------------------------------------------------------
$('loadbtn').onclick = () => {
  const t = $('paste').value.trim();
  if (!t) return;
  try {
    let start = new Chess().fen();
    const fenTag = t.match(/\[FEN "([^"]+)"\]/);
    if (fenTag) start = fenTag[1];
    else if (/^[rnbqkpRNBQKP1-8]+(\/[rnbqkpRNBQKP1-8]+){7} [wb] /.test(t)) { g = { start: new Chess(t).fen(), sans: [], cur: 0, me: t.split(' ')[1] }; }
    if (!/^[rnbqkpRNBQKP1-8]+\//.test(t) || fenTag) {
      const { sans } = parsePgnMoves(t);
      const c = new Chess(start);
      for (const s of sans) c.move(s);
      const meTag = t.match(/\[Me "([wb])"\]/);
      const user = (store.get('user', 'MrGiller') || '').toLowerCase();
      const black = t.match(/\[Black "([^"]+)"\]/);
      const me = meTag ? meTag[1] : black && black[1].toLowerCase() === user ? 'b' : 'w';
      const plyTag = t.match(/\[Ply "(\d+)"\]/);
      g = { start, sans, cur: plyTag ? Math.min(+plyTag[1], sans.length) : sans.length, me };
    }
    $('paste').value = '';
    $('loadmsg').textContent = `Loaded ${g.sans.length} moves.`;
    $('loader').open = false;
    shapes = [];
    draw();
  } catch (e) {
    $('loadmsg').textContent = "Couldn't read that. Paste a PGN, a list of moves like 1. e4 e5 2. Nf3, or a FEN.";
  }
};
$('newbtn').onclick = () => { g = { start: new Chess().fen(), sans: [], cur: 0, me: g.me }; shapes = []; $('loader').open = false; draw(); };

// ---- Tools Claude can call -------------------------------------------------------
function resolveFen(input) {
  if (input.fen) return new Chess(String(input.fen)).fen();
  const c = fenAt(g.cur);
  for (const s of Array.isArray(input.moves) ? input.moves : []) c.move(String(s));
  return c.fen();
}
const toolLog = [];
let thinkingEl = null;
function logTool(t) { toolLog.push(t); if (thinkingEl) thinkingEl.textContent = t; }
const tools = [
  {
    name: 'analyze_position',
    description: "Runs Stockfish on a position and returns its best lines in SAN with scores. Defaults to the position on the student's board; pass `moves` (SAN, played from the board position) to look at a position further along, or a full `fen`. Use it before claiming anything about which moves are good.",
    inputSchema: { type: 'object', properties: { moves: { type: 'array', items: { type: 'string' } }, fen: { type: 'string' }, lines: { type: 'integer', minimum: 1, maximum: 5 }, depth: { type: 'integer', minimum: 8, maximum: 18 } } },
    async execute(input) {
      if (engineState !== 'ready') throw new Error('Stockfish is not available on this device.');
      const fen = resolveFen(input);
      const n = Math.max(1, Math.min(5, +input.lines || 3));
      const depth = Math.max(8, Math.min(18, +input.depth || 13));
      logTool(`Checking ${n} line${n > 1 ? 's' : ''} at depth ${depth}…`);
      const side = fen.split(' ')[1];
      const ls = await lines(fen, n, depth);
      return { fen, sideToMove: side === 'w' ? 'White' : 'Black', lines: ls.map((l) => ({ score: fmtEval(l.v), meaning: describe(l.v, side) + ' for the side to move', line: lineText(fen, pvToSan(fen, l.pv, 8)) })) };
    },
  },
  {
    name: 'evaluate_move',
    description: "Judges one move (SAN) from the board position or a given `fen`/`moves`: how much it changes the evaluation, a verdict (best/ok/inaccuracy/mistake/blunder), the opponent's best reply line, and a rule-based reason (hung piece, fork, missed win...). Use it whenever the student asks about a specific move, including 'what if I play X'.",
    inputSchema: { type: 'object', properties: { move: { type: 'string' }, moves: { type: 'array', items: { type: 'string' } }, fen: { type: 'string' }, depth: { type: 'integer', minimum: 8, maximum: 18 } }, required: ['move'] },
    async execute(input) {
      if (engineState !== 'ready') throw new Error('Stockfish is not available on this device.');
      const fenBefore = resolveFen(input);
      const depth = Math.max(8, Math.min(18, +input.depth || 13));
      const c = new Chess(fenBefore);
      let m;
      try { m = c.move(String(input.move)); } catch { throw new Error(`${input.move} is not legal here. Legal moves: ${new Chess(fenBefore).moves().join(' ')}`); }
      logTool(`Checking ${m.san}…`);
      const [b] = await lines(fenBefore, 1, depth);
      const [a] = await lines(c.fen(), 1, depth);
      const before = winProb(b.v), after = winProb(a.v);
      let loss = m.color === 'w' ? before - after : after - before;
      if (b.pv[0] === m.from + m.to + (m.promotion || '')) loss = 0;
      const k = classify(Math.max(0, loss));
      const out = {
        move: m.san,
        verdict: loss <= 0.005 ? 'best or equal to best' : k ? CLASS[k] : 'fine',
        scoreBefore: fmtEval(b.v), scoreAfter: fmtEval(a.v),
        engineBest: pvToSan(fenBefore, b.pv, 1)[0] || null,
        bestLine: lineText(fenBefore, pvToSan(fenBefore, b.pv, 6)),
        replyLine: lineText(c.fen(), pvToSan(c.fen(), a.pv, 6)),
      };
      if (k) out.reason = explain({ fenBefore, fenAfter: c.fen(), move: m, evBefore: b.v, evAfter: a.v, bestPv: b.pv, refutePv: a.pv }).text;
      return out;
    },
  },
  {
    name: 'show_on_board',
    description: 'Draws arrows and circles on the board the student is looking at, to point at what you are explaining. Squares like "e4". Colors: green (good idea), red (threat/danger), blue (other), yellow (note). Replaces the previous drawing.',
    inputSchema: { type: 'object', properties: { arrows: { type: 'array', items: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, color: { type: 'string' } }, required: ['from', 'to'] } }, circles: { type: 'array', items: { type: 'object', properties: { square: { type: 'string' }, color: { type: 'string' } }, required: ['square'] } } } },
    execute(input) {
      const ok = (s) => /^[a-h][1-8]$/.test(String(s));
      const br = (c) => (['green', 'red', 'blue', 'yellow'].includes(c) ? c : 'green');
      shapes = [
        ...(input.arrows || []).filter((a) => ok(a.from) && ok(a.to)).map((a) => ({ orig: a.from, dest: a.to, brush: br(a.color) })),
        ...(input.circles || []).filter((x) => ok(x.square)).map((x) => ({ orig: x.square, brush: br(x.color) })),
      ];
      board.setAutoShapes(shapes);
      return 'Shown.';
    },
  },
];

// ---- What the coach knows each time ----------------------------------------------
const RULES = `You are a friendly, direct chess coach for one student: a self-taught adult rated about 1050-1370 in 10-minute rapid on Chess.com, with no formal instruction. Their biggest leaks (from analysis of their games): about 2 blunders per game, mostly in the middlegame, often leaving pieces unprotected, and about 1 in 6 bad moves played in 3 seconds or less.

How to coach:
- Every message from the student starts with a [Board] block: the position they are looking at, the moves, and Stockfish's view. Use it.
- Stockfish is the judge of what is good. Never claim a move wins, loses, or is best without engine support from the [Board] block or your tools (analyze_position, evaluate_move). Your own calculation is unreliable; when you're unsure, check with a tool. If the engine and your intuition disagree, trust the engine and explain why it's right.
- Spend effort in proportion to the question: a simple "why is this bad?" with an obvious hung piece needs one sentence; a subtle positional question deserves checking candidate moves.
- Explain the IDEA in plain words a 1200 player understands (loose pieces, checks/captures/threats, king safety, piece activity, pawn structure), then the concrete line in SAN. End with one short, practical habit or rule of thumb when it fits.
- Use show_on_board to point at key squares or moves when it helps.
- Keep it short: usually under 150 words. No headers. Use "you" for the student's side${''}.
- If Stockfish is unavailable, say your answer is unchecked.`;

async function boardBlock() {
  const c = fenAt(g.cur);
  const fen = c.fen();
  const parts = [];
  const me = g.me === 'w' ? 'White' : 'Black';
  parts.push(`[Board] The student plays ${me}. ${c.turn() === 'w' ? 'White' : 'Black'} to move. FEN: ${fen}`);
  const startC = new Chess(g.start);
  const moveList = g.sans.slice(0, g.cur);
  parts.push(`Moves so far${g.start !== new Chess().fen() ? ` (from FEN ${g.start})` : ''}: ${moveList.length ? lineText(g.start, moveList) : '(none)'}`);
  if (g.cur < g.sans.length) parts.push(`(The loaded game continued: ${lineText(fen, g.sans.slice(g.cur, g.cur + 8))}${g.sans.length > g.cur + 8 ? ' ...' : ''})`);
  parts.push(`Phase: ${phaseOf(fen)}.${c.inCheck() ? ' Side to move is in check.' : ''}`);
  const feat = { phase: phaseOf(fen), swing: 0, lastClass: null, tags: [], closeLines: 0 };
  if (engineState === 'ready') {
    const ls = await lines(fen, 3, 13);
    const side = c.turn();
    parts.push('Stockfish (depth 13), best lines for the side to move:');
    ls.forEach((l, i) => parts.push(`  ${i + 1}. ${fmtEval(l.v)} (${describe(l.v, side)} for ${side === 'w' ? 'White' : 'Black'}): ${lineText(fen, pvToSan(fen, l.pv, 6))}`));
    if (ls.length > 1) feat.closeLines = ls.filter((l) => Math.abs(l.v - ls[0].v) <= 40).length;
    if (g.cur > 0) {
      const fb = fenAt(g.cur - 1).fen();
      const pc = new Chess(fb);
      const m = pc.move(g.sans[g.cur - 1]);
      const [b] = await lines(fb, 1, 13);
      let loss = m.color === 'w' ? winProb(b.v) - winProb(ls[0].v) : winProb(ls[0].v) - winProb(b.v);
      if (b.pv[0] === m.from + m.to + (m.promotion || '')) loss = 0;
      const k = classify(Math.max(0, loss));
      feat.swing = Math.round(Math.max(0, loss) * 100);
      feat.lastClass = k ? CLASS[k] : 'fine';
      let txt = `Last move ${m.san} (by ${m.color === 'w' ? 'White' : 'Black'}${m.color === g.me ? ', the student' : ', the opponent'}): ${k ? CLASS[k] : 'fine'}; score before ${fmtEval(b.v)}, after ${fmtEval(ls[0].v)}. Engine preferred ${pvToSan(fb, b.pv, 1)[0] || '?'}.`;
      if (k) {
        const e = explain({ fenBefore: fb, fenAfter: fen, move: m, evBefore: b.v, evAfter: ls[0].v, bestPv: b.pv, refutePv: ls[0].pv });
        feat.tags = e.tags;
        txt += ` Rule-based note: ${e.text}`;
      }
      parts.push(txt);
    }
  } else parts.push('Stockfish is unavailable on this device; nothing here is engine-checked.');
  return { text: parts.join('\n'), feat };
}

// ---- Deciding how hard to think ------------------------------------------------------
const DEPTHS = {
  quick: { label: 'Quick look', opts: { modelTier: 'quick' } },
  normal: { label: 'Normal', opts: { modelTier: 'default', effort: 'medium' } },
  deep: { label: 'Deep think', opts: { modelTier: 'complex', effort: 'high' } },
};
let forced = null; // 'deep' when the student taps Think harder
async function chooseDepth(sample, question, feat, followUp) {
  if (forced) return { depth: forced, why: 'you asked for a deeper look' };
  try {
    const r = await sample.json(
      `Decide how much effort a chess coach should spend answering a student's question. Reply with only JSON like {"depth":"normal","why":"short reason"}.
depth = "quick" for chit-chat, definitions, or an obvious one-line answer (e.g. a piece was simply left hanging and the student asks why the move was bad);
"normal" for most concrete questions about a move or plan;
"deep" for subtle positions: several moves close in value, quiet positional choices, long tactics, or "what's the plan here" in a complex middlegame.
Position facts: ${JSON.stringify(feat)}. Follow-up in an ongoing chat: ${followUp}.
Question: ${question.slice(0, 500)}`,
      { modelTier: 'quick', cache: false },
    );
    if (r && DEPTHS[r.depth]) return { depth: r.depth, why: String(r.why || '').slice(0, 120) };
  } catch (e) {
    if (e?.code === 'not_granted' || e?.code === 'sampling_disabled') throw e;
  }
  return { depth: 'normal', why: 'default' };
}

// ---- Chat -------------------------------------------------------------------------
const chat = $('chat');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (s) => esc(s).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/\n/g, '<br>');
function bubble(role, html, meta = '') {
  const d = document.createElement('div');
  d.className = 'msg ' + role;
  d.innerHTML = `<div class="body">${html}</div>${meta ? `<div class="meta">${meta}</div>` : ''}`;
  chat.append(d);
  chat.scrollTop = chat.scrollHeight;
  return d;
}
function renderChat() {
  chat.innerHTML = '';
  if (!turns.length) bubble('coach', 'Ask me anything about the position on the board: <i>why was my last move bad?</i>, <i>what should I play here?</i>, <i>what is the plan?</i> I check lines with Stockfish before I answer.');
  for (const t of turns) bubble(t.role === 'user' ? 'me' : 'coach', t.role === 'user' ? esc(t.shown) : fmt(t.content), t.depth ? esc(t.depth) : '');
}

let sample = null;
let ctl = null;
(async () => {
  sample = window.claude?.use ? await window.claude.use('sample') : null;
  if (!sample) {
    $('ask').disabled = true;
    $('q').placeholder = 'Open this page on claude.ai to chat with the coach.';
    $('note').textContent = "Chat works when this page is opened on claude.ai. The board and Stockfish work anywhere.";
  }
})();

async function send(question) {
  if (!sample || !question.trim()) return;
  if (ctl) return;
  ctl = new AbortController();
  const my = ctl;
  $('ask').disabled = true;
  $('stop').hidden = false;
  $('deeper').hidden = true;
  $('note').textContent = '';
  bubble('me', esc(question));
  const out = bubble('coach', '<span class="thinking">Looking at the board…</span>');
  thinkingEl = out.querySelector('.thinking');
  try {
    await engineReady;
    const { text: block, feat } = await boardBlock();
    const followUp = turns.length > 0;
    thinkingEl.textContent = 'Deciding how hard to think…';
    const d = await chooseDepth(sample, question, feat, followUp);
    const D = DEPTHS[d.depth];
    thinkingEl.textContent = `${D.label}: ${d.why}…`;
    const history = turns.slice(-12).map((t) => ({ role: t.role, content: t.content }));
    const content = `${block}\n\nStudent: ${question}`;
    const input = [{ role: 'user', content: RULES }, ...history, { role: 'user', content }];
    while (input.length > 1 && input[1].role === 'assistant') input.splice(1, 1);
    const useTools = engineState === 'ready';
    const res = await sample(input, {
      ...D.opts, cache: false, signal: my.signal,
      ...(useTools ? { tools } : {}),
      onText: ({ text }) => { out.querySelector('.body').innerHTML = fmt(text); chat.scrollTop = chat.scrollHeight; },
    });
    const label = `${D.label}${res.modelTierApplied && res.modelTierApplied !== D.opts.modelTier ? ` (answered on ${res.modelTierApplied})` : ''}`;
    out.insertAdjacentHTML('beforeend', `<div class="meta">${esc(label)}${d.why && !forced ? ' · ' + esc(d.why) : ''}${res.truncated ? ' · cut short' : ''}</div>`);
    turns.push({ role: 'user', content, shown: question }, { role: 'assistant', content: res.text, depth: label });
    save();
    if (d.depth !== 'deep') $('deeper').hidden = false;
  } catch (e) {
    const keep = e?.text;
    out.querySelector('.body').innerHTML = keep ? fmt(keep) : '';
    const msg = {
      cancelled: 'Stopped.', not_granted: 'The coach needs your permission to use Claude. Reload the page to be asked again.',
      sampling_disabled: "Claude isn't available on this account here.", rate_limited: e?.reason === 'usage_limit' ? "You've hit your Claude usage limit for now. Try again later." : 'Too many questions at once. Wait a moment, then ask again.',
      refused: "The coach couldn't answer that one. Try rephrasing.", tools_unavailable: 'This view can not run the engine tools.',
    }[e?.code] || 'Something went wrong reaching Claude. Try again.';
    out.insertAdjacentHTML('beforeend', `<div class="meta">${esc(msg)}</div>`);
  } finally {
    forced = null;
    ctl = null;
    $('ask').disabled = !sample;
    $('stop').hidden = true;
  }
}
$('form').addEventListener('submit', (e) => { e.preventDefault(); const q = $('q').value; $('q').value = ''; send(q); });
$('q').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('form').requestSubmit(); } });
$('stop').onclick = () => ctl?.abort();
$('deeper').onclick = () => {
  const lastQ = [...turns].reverse().find((t) => t.role === 'user');
  if (!lastQ) return;
  forced = 'deep';
  send('Look deeper at that, please: ' + lastQ.shown);
};
document.querySelectorAll('[data-q]').forEach((b) => (b.onclick = () => send(b.dataset.q)));
$('clear').onclick = () => { turns = []; save(); renderChat(); };

// ---- Opening practice ----------------------------------------------------------------
// You play an opening against an opponent who replies like your real Chess.com opponents.
// When your move causes a problem, the coach stops you BEFORE they reply, explains the idea
// and asks what you'd play instead. Now and then the opponent slips on purpose, the way
// players at your level do, and the coach asks you to punish it.
let BOOK = null;
fetch('coach-data/book.json').then((r) => (r.ok ? r.json() : null)).then((b) => { BOOK = b; fillOpenings(); }).catch(() => {});
const STEER = { // the opponent's moves that lead into each opening, by ply
  'Scandinavian': { 0: 'e4' }, 'Caro-Kann': { 0: 'e4' }, '1...e5': { 0: 'e4' }, 'vs 1.e4 (other)': { 0: 'e4' },
  'Dutch': { 0: 'd4' }, '1...d5 vs 1.d4': { 0: 'd4' }, 'vs 1.d4 (other)': { 0: 'd4' },
  'vs Scandinavian': { 1: 'd5' }, 'vs Caro-Kann': { 1: 'c6' },
};
const HINT = { // what you play to get into your own openings
  'London': 'Start with d4 and Bf4.', 'Scotch': 'Start with e4, Nf3 and d4.', 'Vienna': 'Start with e4 and Nc3.',
  'Scandinavian': 'Answer e4 with d5.', 'Caro-Kann': 'Answer e4 with c6.', '1...e5': 'Answer e4 with e5.', 'Dutch': 'Answer d4 with f5.', '1...d5 vs 1.d4': 'Answer d4 with d5.',
};
function fillOpenings() {
  const sel = $('popening');
  if (!BOOK || !sel) return;
  sel.innerHTML = BOOK.openings.filter((o) => !/other/.test(o.name)).map((o, i) => `<option value="${i}">${o.color === 'w' ? 'White' : 'Black'}: ${esc(o.name)} (${o.n} games)</option>`).join('');
}
const bkey = (fen) => fen.split(' ').slice(0, 4).join(' ');
const bookMoves = (fen) => BOOK?.book?.[bkey(fen)]?.[practice.color] || null;
async function evalOf(fen, depth = 12) {
  const k = fen + '|' + depth;
  if (!practice.cache.has(k)) practice.cache.set(k, lines(fen, 1, depth).then((r) => r[0]));
  return practice.cache.get(k);
}
const lossFor = (color, before, after) => Math.max(0, color === 'w' ? winProb(before) - winProb(after) : winProb(after) - winProb(before));
const uci = (m) => m.from + m.to + (m.promotion || '');
// How deep a search needs to be to find the punishing reply: shallow = easy to spot.
async function spotDepth(fen, reply) {
  for (const d of [1, 2, 3, 5, 8]) { const r = await engine.analyse(fen, { depth: d }); if (r.pv[0] === reply) return d; }
  return 99;
}
// The move to recommend: your own most-played move here if the engine thinks it's sound, else the engine's.
async function recommend(fen, best) {
  const mine = bookMoves(fen);
  if (mine) {
    for (const [mv] of Object.entries(mine).sort((x, y) => y[1][0] - x[1][0]).slice(0, 3)) {
      const t = new Chess(fen);
      let m;
      try { m = t.move(mv); } catch { continue; }
      if (lossFor(practice.color, best.v, (await evalOf(t.fen())).v) < 0.04) return { san: m.san, uci: uci(m), yours: true };
    }
  }
  const san = pvToSan(fen, best.pv, 1)[0];
  return { san, uci: best.pv[0], yours: false };
}
const spotWords = (d) => d <= 2 ? 'easy to spot: the punishing move is a simple one-move idea' : d <= 3 ? 'fairly visible to an alert opponent' : d <= 5 ? 'takes a few moves of calculation, so many players at your level would miss it' : 'hard to see; most players at your level would miss it';

function startPractice() {
  const o = BOOK?.openings?.[+$('popening').value];
  if (!o || engineState !== 'ready') return;
  Object.assign(practice, { on: true, color: o.color, name: o.name, steer: STEER[o.name] || {}, busy: false, attempts: 0, slip: null });
  g = { start: new Chess().fen(), sans: [], cur: 0, me: o.color };
  shapes = [];
  turns = [];
  renderChat();
  chat.innerHTML = '';
  bubble('coach', `Let's practice your <b>${esc(o.name)}</b> as ${o.color === 'w' ? 'White' : 'Black'}. Play the way that feels natural. ${esc(HINT[o.name] || '')} If a move causes a problem, I'll stop you before your opponent replies and ask you to find something better. Your opponent plays the replies your real Chess.com opponents chose most often.`);
  setMode('practice');
  draw();
  if (practice.color === 'b') opponentMove();
}
function stopPractice() { practice.on = false; practice.busy = false; setMode('analyze'); draw(); }

async function opponentMove() {
  practice.busy = true; draw();
  const c = fenAt(g.cur);
  if (c.isGameOver()) { practice.busy = false; draw(); return; }
  const fen = c.fen();
  const opp = c.turn();
  let san = practice.steer[g.sans.length] || null;
  let slip = false;
  const before = await evalOf(fen);
  const ent = !san ? bookMoves(fen) : null;
  const total = ent ? Object.values(ent).reduce((a, m) => a + m[0], 0) : 0;
  if (ent && total >= 3) {
    const opts = Object.entries(ent);
    for (let tries = 0; tries < 3 && !san; tries++) {
      let r = Math.random() * total, pick = opts[0][0];
      for (const [mv, [n]] of opts) { r -= n; if (r <= 0) { pick = mv; break; } }
      const t = new Chess(fen); try { t.move(pick); } catch { continue; }
      const loss = lossFor(opp, before.v, (await evalOf(t.fen())).v);
      if (loss < 0.1) san = pick;
      else if (Math.random() < 0.35) { san = pick; slip = true; } // a mistake your real opponents made here
    }
  }
  if (!san) {
    const ls = await lines(fen, 5, 10);
    const best = ls[0].v;
    const moveNo = Math.floor(g.sans.length / 2) + 1;
    const slips = ls.filter((l) => { const x = lossFor(opp, best, l.v); return x >= 0.08 && x <= 0.3; });
    let chosen;
    if (moveNo >= 6 && slips.length && Math.random() < 0.08) { chosen = slips[0]; slip = true; } // an instructional slip
    else {
      const good = ls.filter((l) => lossFor(opp, best, l.v) < 0.04);
      const weights = good.map((_, i) => (i === 0 ? 3 : 1));
      let r = Math.random() * weights.reduce((a, b) => a + b, 0);
      chosen = good.find((_, i) => (r -= weights[i]) <= 0) || ls[0];
    }
    san = pvToSan(fen, chosen.pv, 1)[0];
  }
  await new Promise((r) => setTimeout(r, 350));
  g.sans = g.sans.slice(0, g.cur).concat(san); g.cur++;
  practice.slip = slip ? { fen: fenAt(g.cur).fen() } : null;
  practice.busy = false;
  shapes = [];
  draw();
  if (slip) bubble('coach', `Your opponent just played <b>${esc(san)}</b>. That's a mistake, the kind players at your level make. Can you find a way to take advantage of it?`);
  evalOf(fenAt(g.cur).fen()); // warm the cache for your move
}

async function practiceMove(m, fenBefore) {
  if (practice.busy) { draw(); return; }
  practice.busy = true;
  g.sans = g.sans.slice(0, g.cur).concat(m.san); g.cur++;
  draw();
  const fenAfter = fenAt(g.cur).fen();
  const [b, a] = [await evalOf(fenBefore), await evalOf(fenAfter)];
  let loss = lossFor(practice.color, b.v, a.v);
  if (b.pv[0] === uci(m)) loss = 0;
  const k = classify(loss);
  const moveNo = Math.floor((g.cur - 1) / 2) + 1;
  const stop = k >= 2 || (k >= 1 && moveNo <= 12);
  if (!stop) {
    if (practice.slip) bubble('coach', loss < 0.03 ? `You found it: <b>${esc(m.san)}</b> takes advantage of their mistake.` : `<b>${esc(m.san)}</b> is fine, but there was more: their last move was a mistake you could punish.`);
    else if (practice.attempts > 0) bubble('coach', `That's it: <b>${esc(m.san)}</b> works. Stockfish agrees.`);
    practice.attempts = 0; practice.slip = null;
    practice.busy = false;
    return opponentMove();
  }
  // Stop before the opponent replies.
  g.sans.pop(); g.cur--;
  practice.attempts++;
  shapes = [];
  draw();
  const e = explain({ fenBefore, fenAfter, move: m, evBefore: b.v, evAfter: a.v, bestPv: b.pv, refutePv: a.pv });
  const rec = await recommend(fenBefore, b);
  const bestSan = rec.san;
  const reveal = () => {
    shapes = [arrow(rec.uci, 'green')].filter(Boolean);
    draw();
    bubble('coach', `Here's the move: <b>${esc(bestSan)}</b> (green arrow)${rec.yours ? ', your usual move here, and a sound one' : ''}. Play it to continue.`);
  };
  if (practice.attempts >= 3) {
    reveal();
    practice.busy = false;
    return;
  }
  const mine = bookMoves(fenBefore);
  const habits = mine ? Object.entries(mine).sort((x, y) => y[1][0] - x[1][0]).slice(0, 3).map(([mv, [n, sc]]) => `${mv} (${n} games, scored ${sc}%)`).join(', ') : 'no data for this exact position';
  const realTimes = BOOK?.mist?.[bkey(fenBefore)]?.[m.san] || 0;
  const tag = e.tags.find((t) => t !== 'rushed' && t !== 'low_time');
  const rate = BOOK?.punish?.[tag]?.rate;
  const replyUci = a.pv[0];
  const depth = replyUci ? await spotDepth(fenAfter, replyUci) : 99;
  const replySan = a.pv.length ? pvToSan(fenAfter, a.pv, 1)[0] : '';
  const facts = [
    `Opening: ${practice.name}. The student plays ${practice.color === 'w' ? 'White' : 'Black'}. Moves so far: ${lineText(g.start, g.sans.slice(0, g.cur)) || '(start)'}.`,
    `The student just tried ${m.san} (move ${moveNo}); it's ${CLASS[k] === 'inaccuracy' ? 'an' : 'a'} ${CLASS[k]}. Position goes from ${describe(b.v, practice.color)} to ${describe(a.v, practice.color)} for them.`,
    `Recommended move: ${bestSan}${rec.yours ? " (the student's usual move in their own " + practice.name + ', and engine-approved)' : ' (engine)'}. Engine's top line: ${lineText(fenBefore, pvToSan(fenBefore, b.pv, 6))}.`,
    `The opponent's best reply to ${m.san}: ${lineText(fenAfter, pvToSan(fenAfter, a.pv, 6))}.`,
    `Rule-based reason: ${e.text}`,
    `In the student's own games from this exact position they played: ${habits}.`,
    realTimes ? `IMPORTANT: the student has made this exact mistake (${m.san} here) in ${realTimes} real games. Mention that it's a repeat habit.` : '',
    `How likely an opponent at their level is to notice: the punishing reply ${replySan} is ${spotWords(depth)}.${rate != null ? ` In the student's real games, opponents punished this kind of mistake ${rate}% of the time.` : ''}`,
    `This is attempt ${practice.attempts} of 2 before the answer is shown.`,
  ].filter(Boolean).join('\n');
  const repeatNote = realTimes ? ` <span class="pill-warn">You've played this in ${realTimes} real games</span>` : '';
  const out = bubble('coach', `<b>Wait: ${esc(m.san)} causes a problem.</b>${repeatNote} <span class="thinking">Coach is writing…</span>`);
  const fallback = `<b>Wait: ${esc(m.san)} causes a problem.</b> ${esc(e.text.replace(/ Better was [^.]+\./, ''))} ${depth <= 3 ? 'Even players at your level would likely see the punishment.' : 'Many players at your level would miss it, but a stronger player would not.'} What would you play instead?`;
  practice.busy = false;
  draw();
  const prompt = `You are a chess coach running opening practice with a student rated about 1100-1300 (10-minute games). The student just tried a move that causes a problem; the board has been reset so they can try again. Write 3-5 short sentences, plain words, in this order:
1. What you'd normally aim for here in this opening: the IDEA or plan behind the recommended move (e.g. "finish developing before attacking", "keep your bishop protected"). Do NOT name the recommended move or its square${practice.attempts >= 2 ? ', but on this second attempt you may name which piece to look at' : ''}.
2. The concrete problem their move causes (use the opponent's reply line).
3. How serious it is: in theory, and how likely an opponent at their level is to notice (use the facts given).
4. End with a question asking what they'd play instead.
If their usual move from their own games is good, you may mention it. Never contradict the engine facts.

Facts:
${facts}`;
  let text = null;
  if (sample) {
    try {
      const r = await sample(prompt, { modelTier: 'default', effort: 'low', cache: false, onText: ({ text: t }) => { out.querySelector('.body').innerHTML = fmt(t); chat.scrollTop = chat.scrollHeight; } });
      text = r.text;
    } catch {}
  }
  if (!text) out.querySelector('.body').innerHTML = fallback + repeatNote;
  else if (repeatNote) out.querySelector('.body').insertAdjacentHTML('afterbegin', repeatNote.trim() + '<br>');
  const tools = document.createElement('div');
  tools.className = 'meta';
  tools.innerHTML = `<button class="chip" data-a="see">Show me what happens</button> <button class="chip" data-a="anyway">Play it anyway</button> <button class="chip" data-a="answer">Show the answer</button>`;
  out.append(tools);
  tools.onclick = (ev) => {
    const act = ev.target.dataset?.a;
    if (!act || practice.busy) return;
    if (act === 'see') {
      const r1 = new Chess(fenAfter); const mv = a.pv[0] ? r1.move({ from: a.pv[0].slice(0, 2), to: a.pv[0].slice(2, 4), promotion: a.pv[0][4] }) : null;
      shapes = [{ orig: m.from, dest: m.to, brush: 'blue' }, mv ? { orig: mv.from, dest: mv.to, brush: 'red' } : null].filter(Boolean);
      board.setAutoShapes(shapes);
      bubble('coach', `If you play ${esc(m.san)} (blue), they answer ${esc(replySan)} (red): ${esc(lineText(fenAfter, pvToSan(fenAfter, a.pv, 6)))}.`);
    } else if (act === 'anyway') {
      tools.remove();
      g.sans = g.sans.slice(0, g.cur).concat(m.san); g.cur++;
      practice.attempts = 0; practice.slip = null;
      draw();
      opponentMove();
    } else if (act === 'answer') {
      tools.remove();
      practice.attempts = 3;
      reveal();
    }
  };
}

function setMode(mode) {
  $('mAnalyze').classList.toggle('on', mode === 'analyze');
  $('mPractice').classList.toggle('on', mode !== 'analyze');
  $('psetup').hidden = mode === 'analyze' || practice.on;
  $('prun').hidden = !practice.on;
  $('navbtns').hidden = practice.on;
  $('loader').hidden = mode !== 'analyze';
  document.querySelector('.chips').hidden = practice.on;
  requestAnimationFrame(() => board.redrawAll()); // the board moved: re-measure it so taps land on the right squares
}
$('mAnalyze').onclick = () => { if (practice.on) stopPractice(); else setMode('analyze'); };
$('mPractice').onclick = () => setMode('practice');
$('pstart').onclick = startPractice;
$('pend').onclick = stopPractice;
$('prestart').onclick = startPractice;

renderChat();
draw();
drawStatus();
