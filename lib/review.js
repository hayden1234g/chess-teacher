// Game review: judges every move with an engine and explains mistakes in plain words.
// Shared by the daily job (Node + native Stockfish) and the app (browser + WASM Stockfish),
// so both always give the same verdicts.

import { Chess } from '../vendor/chess.js';

export const VERSION = 2; // bump when explanations change; older analyses get redone after the backlog
export const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
export const NAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
export const CLASS = ['ok', 'inaccuracy', 'mistake', 'blunder'];

// ---- Scores --------------------------------------------------------------
// Scores are stored as one integer from White's point of view:
// centipawns, or ±(30000 - n) for "mate in n".
export const MATE = 30000;
export const encode = (s) =>
  s.mate != null
    ? s.mate > 0
      ? MATE - s.mate
      : -MATE - s.mate
    : Math.max(-9999, Math.min(9999, Math.round(s.cp)));
export const isMate = (v) => Math.abs(v) > 20000;
export const mateIn = (v) => (v > 0 ? MATE - v : -(MATE + v)); // signed: + means White mates
export function winProb(v) {
  if (v > 20000) return 1;
  if (v < -20000) return 0;
  return 1 / (1 + Math.exp(-0.00368208 * v));
}
export function fmtEval(v) {
  if (isMate(v)) {
    const n = mateIn(v);
    return n === 0 ? (v > 0 ? '1-0' : '0-1') : (n > 0 ? '#' : '#-') + Math.abs(n);
  }
  const p = v / 100;
  return (p > 0 ? '+' : '') + p.toFixed(1);
}
// Plain-words description of a score for the side `me`.
export function describe(v, me) {
  const x = me === 'w' ? v : -v;
  if (isMate(x)) return x > 0 ? 'winning by force' : 'getting mated';
  const p = x / 100;
  if (p >= 3) return 'winning';
  if (p >= 1.5) return 'clearly better';
  if (p >= 0.6) return 'a bit better';
  if (p > -0.6) return 'about equal';
  if (p > -1.5) return 'a bit worse';
  if (p > -3) return 'clearly worse';
  return 'losing';
}
// Win-probability drop thresholds (same scale Lichess uses, halved onto 0..1).
export function classify(loss) {
  return loss >= 0.15 ? 3 : loss >= 0.1 ? 2 : loss >= 0.05 ? 1 : 0;
}

// ---- Board helpers --------------------------------------------------------
const uciOf = (m) => m.from + m.to + (m.promotion || '');
function playUci(c, uci) {
  try {
    return c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  } catch {
    return null;
  }
}
export function pvToSan(fen, pv, n = 6) {
  const c = new Chess(fen);
  const out = [];
  for (const u of pv.slice(0, n)) {
    const m = playUci(c, u);
    if (!m) break;
    out.push(m.san);
  }
  return out;
}
export function lineText(fen, sans) {
  // "12. Nf3 Nc6 13. Bb5" style numbering
  const parts = fen.split(' ');
  let move = +parts[5];
  let white = parts[1] === 'w';
  const out = [];
  sans.forEach((s, i) => {
    if (white) out.push(`${move}. ${s}`);
    else out.push(i === 0 ? `${move}... ${s}` : s);
    if (!white) move++;
    white = !white;
  });
  return out.join(' ');
}
function pieces(c, color) {
  const out = [];
  for (const row of c.board()) for (const sq of row) if (sq && sq.color === color) out.push(sq);
  return out;
}
export function phaseOf(fen) {
  const c = new Chess(fen);
  let mat = 0;
  for (const row of c.board()) for (const sq of row) if (sq && sq.type !== 'p') mat += VAL[sq.type];
  const moveNo = +fen.split(' ')[5];
  if (moveNo <= 10) return 'opening';
  if (mat <= 26) return 'endgame';
  return 'middlegame';
}

// Pieces of `victim` that the piece on `sq` attacks and that are worth hitting:
// the king, anything worth more than the attacker, or anything undefended.
function threats(c, sq, victim) {
  const attacker = c.get(sq);
  if (!attacker) return [];
  const out = [];
  for (const p of pieces(c, victim)) {
    if (!c.attackers(p.square, attacker.color).includes(sq)) continue;
    const defended = c.attackers(p.square, victim).length > 0;
    if (p.type === 'k' || VAL[p.type] > VAL[attacker.type] || (!defended && VAL[p.type] >= 3)) out.push(p);
  }
  return out;
}

// Plays an engine line and tracks material won and lost by `me`, plus any fork.
function materialLine(fen, pv, me, plies = 6) {
  const c = new Chess(fen);
  let net = 0;
  const lost = [];
  const won = [];
  let fork = null;
  let lastWasCapture = false;
  for (let i = 0; i < pv.length && (i < plies || (i < plies + 4 && lastWasCapture)); i++) {
    lastWasCapture = false;
    const m = playUci(c, pv[i]);
    if (!m) break;
    const mine = m.color === me;
    if (m.captured) {
      lastWasCapture = true;
      const v = VAL[m.captured];
      if (mine) {
        net += v;
        won.push({ piece: m.captured, square: m.to, by: m.san });
      } else {
        net -= v;
        lost.push({ piece: m.captured, square: m.to, by: m.san, ply: i });
      }
    }
    if (m.promotion) net += (mine ? 1 : -1) * (VAL[m.promotion] - 1);
    if (!fork && i < 3) {
      const victim = mine ? (me === 'w' ? 'b' : 'w') : me;
      const t = threats(c, m.to, victim);
      if (t.length >= 2) fork = { san: m.san, piece: m.piece, square: m.to, targets: t.map((p) => p.type), byMe: mine };
    }
  }
  return { net, lost, won, fork };
}

// " It also lets them attack your queen with Nf6." when the reply hits a big piece.
function tempoNote(fenAfter, pv, me) {
  if (!pv?.[0]) return '';
  const c = new Chess(fenAfter);
  const m = playUci(c, pv[0]);
  if (!m) return '';
  const hit = threats(c, m.to, me).filter((p) => p.type === 'q' || p.type === 'r' || (p.type !== 'k' && c.attackers(p.square, me).length === 0));
  if (!hit.length) return '';
  const top = hit.reduce((a, b) => (VAL[b.type] > VAL[a.type] ? b : a));
  return ` It lets them play ${m.san}, attacking your ${NAME[top.type]} on ${top.square}, so you lose time moving it.`;
}

const biggest = (arr) => arr.reduce((a, b) => (!a || VAL[b.piece] > VAL[a.piece] ? b : a), null);
const listNames = (types) => {
  const names = [...new Set(types)].map((t) => NAME[t]);
  return names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names[0];
};

// Explains why the move from position i was a mistake.
// Returns { tags: [...], text, best (SAN line), refute (SAN line) }.
export function explain({ fenBefore, fenAfter, move, evBefore, evAfter, bestPv, refutePv, clock, spent }) {
  const me = move.color;
  const myMate = (v) => isMate(v) && (me === 'w' ? v > 0 : v < 0);
  const theirMate = (v) => isMate(v) && (me === 'w' ? v < 0 : v > 0);
  const bestSan = pvToSan(fenBefore, bestPv, 6);
  const refSan = pvToSan(fenAfter, refutePv, 10);
  const bestTxt = bestSan.length ? lineText(fenBefore, bestSan.slice(0, 4)) : '';
  const refTxt = refSan.length ? lineText(fenAfter, refSan.slice(0, 4)) : '';
  const tags = [];
  let text = '';
  const better = bestSan[0] && bestSan[0] !== move.san ? ` Better was ${bestSan[0]}.` : '';

  if (theirMate(evAfter) && !theirMate(evBefore)) {
    const n = Math.abs(mateIn(evAfter));
    tags.push('allowed_mate');
    text = `This lets your opponent force checkmate${n > 1 ? ` in ${n}` : ''}: ${refTxt}.${better}`;
  } else if (myMate(evBefore) && !myMate(evAfter)) {
    const n = Math.abs(mateIn(evBefore));
    tags.push('missed_mate');
    text = `You had a forced checkmate${n > 1 ? ` in ${n}` : ''}: ${bestTxt}.`;
  } else {
    const after = materialLine(fenAfter, refutePv, me);
    const best = materialLine(fenBefore, bestPv, me);
    // Count what the move itself captured, so a plain trade (Bxe2 Qxe2) isn't called a lost piece.
    if (move.captured) {
      after.net += VAL[move.captured];
      after.won.unshift({ piece: move.captured, square: move.to, by: move.san, ply: -1 });
    }
    if (move.promotion) after.net += VAL[move.promotion] - 1;
    const L = biggest(after.lost);
    const swing = best.net - after.net;
    if (after.net <= -2 && swing >= 2 && L) {
      const pc = NAME[L.piece];
      if (after.fork && !after.fork.byMe && after.lost.length) {
        tags.push('allowed_fork');
        text = `This allows ${after.fork.san}, which attacks your ${listNames(after.fork.targets)} at the same time. You end up losing your ${pc}.${better}`;
      } else if (L.square === move.to && L.piece === move.piece) {
        tags.push('hung_piece');
        text = `This puts your ${pc} on ${move.to} where it can be taken (${refTxt}).${better}`;
      } else {
        const before = new Chess(fenBefore);
        const wasDefender = before.attackers(L.square, me).includes(move.from);
        const nowAttacks = new Chess(fenAfter).attackers(L.square, me).includes(move.to);
        if (wasDefender && !nowAttacks && after.lost[0] && after.lost[0].square === L.square) {
          tags.push('removed_defender');
          text = `Moving your ${NAME[move.piece]} off ${move.from} stops it guarding your ${pc} on ${L.square}, and ${L.by} wins it.${better}`;
        } else if (after.lost[0] === L) {
          const already = new Chess(fenBefore).attackers(L.square, me === 'w' ? 'b' : 'w').length > 0;
          tags.push('left_hanging');
          text = already
            ? `Your ${pc} on ${L.square} was already under attack, and this move doesn't save it: ${L.by} wins it.${better}`
            : `Your ${pc} on ${L.square} is left unprotected, and ${L.by} wins it.${better}`;
        } else {
          tags.push('loses_material');
          text = `After this you lose your ${pc}: ${lineText(fenAfter, refSan.slice(0, Math.max(L.ply + 1, 2)))}.${better}`;
        }
      }
    } else if (best.net >= 2 && swing >= 2) {
      const W = biggest(best.won);
      const pc = W ? NAME[W.piece] : 'material';
      if (best.fork && best.fork.byMe) {
        tags.push('missed_fork');
        text = `You missed ${best.fork.san}, a fork hitting their ${listNames(best.fork.targets)}. It would have won their ${pc}: ${bestTxt}.`;
      } else {
        tags.push('missed_win');
        text = `You could have won their ${pc} with ${bestSan[0]} (${bestTxt}).`;
      }
    } else if (swing >= 1 && after.net <= -1 && L) {
      tags.push('drops_pawn');
      text = `This drops a pawn: ${lineText(fenAfter, refSan.slice(0, Math.max(L.ply + 1, 2)))}.${tempoNote(fenAfter, refutePv, me)}${better}`;
    } else if (swing >= 1 && best.net >= 1) {
      tags.push('missed_pawn');
      text = `You could have won a pawn with ${bestSan[0]} (${bestTxt}).${tempoNote(fenAfter, refutePv, me)}`;
    } else {
      tags.push('positional');
      const a = describe(evBefore, me), b = describe(evAfter, me);
      const slip = a === b ? `your position gets worse (still ${b})` : `your position goes from ${a} to ${b}`;
      const tn = tempoNote(fenAfter, refutePv, me);
      text = `${tn ? tn.trim() + ' ' : 'No piece is lost right away, but '}${tn ? 'Overall ' + slip : slip}.${better}${bestTxt ? ` The engine's line: ${bestTxt}.` : ''}`;
    }
  }
  if (clock != null && clock < 60) tags.push('low_time');
  else if (spent != null && spent <= 3) tags.push('rushed');
  return { tags, text, best: bestSan, refute: refSan };
}

// ---- Full game ----------------------------------------------------------
// sans: SAN moves. clocks: seconds left after each ply (optional).
// engine: anything with analyse(fen, opts) -> { cp|mate, pv }.
export async function analyzeGame({ sans, clocks = [], engine, depth = 12, me = null, onProgress }) {
  const c = new Chess();
  const fens = [c.fen()];
  const moves = [];
  for (const s of sans) {
    const m = c.move(s);
    moves.push(m);
    fens.push(c.fen());
  }
  const ev = [];
  const pvs = [];
  for (let i = 0; i < fens.length; i++) {
    const p = new Chess(fens[i]);
    if (p.isCheckmate()) {
      ev.push(p.turn() === 'w' ? -MATE : MATE);
      pvs.push([]);
    } else if (p.isGameOver()) {
      ev.push(0);
      pvs.push([]);
    } else {
      const r = await engine.analyse(fens[i], { depth });
      ev.push(encode(r));
      pvs.push(r.pv || []);
    }
    if (onProgress) onProgress(i + 1, fens.length);
  }
  return judge({ sans, clocks, fens, moves, ev, pvs, me, depth });
}

export function judge({ sans, clocks, fens, moves, ev, pvs, me, depth }) {
  const loss = [];
  const cls = [];
  const ex = {};
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    const before = winProb(ev[i]);
    const after = winProb(ev[i + 1]);
    let l = m.color === 'w' ? before - after : after - before;
    if (pvs[i][0] === uciOf(m)) l = 0;
    l = Math.max(0, l);
    loss.push(Math.round(l * 1000));
    const k = classify(l);
    cls.push(k);
    if (k >= 1 && (!me || m.color === me)) {
      const prev = i >= 2 ? clocks[i - 2] : null;
      ex[i] = explain({
        fenBefore: fens[i],
        fenAfter: fens[i + 1],
        move: m,
        evBefore: ev[i],
        evAfter: ev[i + 1],
        bestPv: pvs[i],
        refutePv: pvs[i + 1],
        clock: clocks[i],
        spent: prev != null && clocks[i] != null ? prev - clocks[i] : null,
      });
      ex[i].phase = phaseOf(fens[i]);
    }
  }
  return {
    v: VERSION,
    d: depth,
    ev,
    bm: pvs.map((p) => p[0] || ''),
    l: loss,
    c: cls,
    ex,
  };
}

// ---- PGN parsing (Chess.com format) ---------------------------------------
export function parsePgnMoves(pgn) {
  const body = pgn.replace(/^\[.*\]\s*$/gm, '');
  const clocks = [];
  const sans = [];
  const re = /(\{[^}]*\})|(\d+\.(\.\.)?)|([^\s{}]+)/g;
  let m;
  while ((m = re.exec(body))) {
    if (m[1]) {
      const k = m[1].match(/%clk (\d+):(\d+):([\d.]+)/);
      if (k && sans.length) clocks[sans.length - 1] = Math.round((+k[1] * 3600 + +k[2] * 60 + +k[3]) * 10) / 10;
    } else if (m[4] && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(m[4]) && !/^\d+\.+$/.test(m[4])) {
      sans.push(m[4]);
    }
  }
  return { sans, clocks };
}
