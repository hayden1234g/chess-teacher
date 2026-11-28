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
  try { m = c.move({ from, to, promotion: promo }); } catch { draw(); return; }
  if (g.sans[g.cur] === m.san) g.cur++;
  else { g.sans = g.sans.slice(0, g.cur).concat(m.san); g.cur++; }
  shapes = [];
  draw();
}
function go(p) { g.cur = Math.max(0, Math.min(g.sans.length, p)); shapes = []; draw(); }

let evalTimer;
function draw() {
  const c = fenAt(g.cur);
  const h = c.history({ verbose: true });
  const last = g.cur > 0 ? fenAt(g.cur - 1).move(g.sans[g.cur - 1]) : null;
  board.set({
    fen: c.fen(), turnColor: cgColor(c.turn()), check: c.inCheck(), orientation: cgColor(g.me),
    lastMove: last ? [last.from, last.to] : undefined,
    movable: { color: 'both', dests: legalDests(c), free: false },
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

renderChat();
draw();
drawStatus();
