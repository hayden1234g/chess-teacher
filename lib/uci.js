// A small UCI engine wrapper that works over any transport.
// Give it a `send(line)` function, and call `engine.feed(line)` for every line
// the engine prints. Used with native Stockfish in Node and with the WASM
// Stockfish worker in the browser.

export class UciEngine {
  constructor(send) {
    this.send = send;
    this.listener = null;
    this.queue = Promise.resolve();
  }

  feed(text) {
    for (const line of String(text).split('\n')) {
      const l = line.trim();
      if (l && this.listener) this.listener(l);
    }
  }

  _run(fn) {
    const p = this.queue.then(fn);
    this.queue = p.catch(() => {});
    return p;
  }

  _until(pred, command) {
    return new Promise((resolve) => {
      this.listener = (l) => {
        if (pred(l)) {
          this.listener = null;
          resolve(l);
        }
      };
      this.send(command);
    });
  }

  init(options = {}) {
    return this._run(async () => {
      await this._until((l) => l === 'uciok', 'uci');
      for (const [k, v] of Object.entries(options)) this.send(`setoption name ${k} value ${v}`);
      await this._until((l) => l === 'readyok', 'isready');
    });
  }

  newGame() {
    return this._run(async () => {
      this.send('ucinewgame');
      await this._until((l) => l === 'readyok', 'isready');
    });
  }

  // Returns { cp | mate, pv: [uci...], depth } with the score from WHITE's point of view.
  analyse(fen, { depth = 12, movetime } = {}) {
    return this._run(
      () =>
        new Promise((resolve) => {
          const turn = fen.split(' ')[1];
          let last = null;
          this.listener = (l) => {
            if (l.startsWith('info') && l.includes(' score ') && l.includes(' pv ') && !/ multipv [2-9]/.test(l)) {
              last = l;
            } else if (l.startsWith('bestmove')) {
              this.listener = null;
              resolve(parseInfo(last, l, turn));
            }
          };
          this.send('position fen ' + fen);
          this.send(movetime ? `go movetime ${movetime}` : `go depth ${depth}`);
        }),
    );
  }

  // Top `multipv` lines: [{ cp | mate, pv, depth }] best first, scores from WHITE's view.
  analyseMulti(fen, { depth = 12, multipv = 3 } = {}) {
    return this._run(
      () =>
        new Promise((resolve) => {
          const turn = fen.split(' ')[1];
          const lines = [];
          this.listener = (l) => {
            if (l.startsWith('info') && l.includes(' score ') && l.includes(' pv ')) {
              const k = +((l.match(/ multipv (\d+)/) || [])[1] || 1);
              lines[k - 1] = l;
            } else if (l.startsWith('bestmove')) {
              this.listener = null;
              this.send('setoption name MultiPV value 1');
              resolve(lines.filter(Boolean).map((x) => parseInfo(x, l, turn)));
            }
          };
          this.send(`setoption name MultiPV value ${multipv}`);
          this.send('position fen ' + fen);
          this.send(`go depth ${depth}`);
        }),
    );
  }

  stop() {
    this.send('stop');
  }
}

function parseInfo(info, bestLine, turn) {
  const sign = turn === 'b' ? -1 : 1;
  const out = { pv: [], depth: 0 };
  if (info) {
    const d = info.match(/ depth (\d+)/);
    if (d) out.depth = +d[1];
    const cp = info.match(/ score cp (-?\d+)/);
    const mate = info.match(/ score mate (-?\d+)/);
    if (cp) out.cp = sign * +cp[1];
    else if (mate) out.mate = sign * +mate[1];
    const pv = info.match(/ pv (.+)$/);
    if (pv) out.pv = pv[1].trim().split(/\s+/);
  }
  const bm = bestLine.match(/bestmove (\S+)/);
  if (!out.pv.length && bm && bm[1] !== '(none)') out.pv = [bm[1]];
  if (out.cp == null && out.mate == null) out.cp = 0;
  return out;
}
