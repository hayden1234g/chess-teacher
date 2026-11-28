// Native Stockfish for the daily job.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { UciEngine } from '../lib/uci.js';

export async function startEngine({ threads = 2, hash = 128 } = {}) {
  const path = process.env.STOCKFISH || ['/usr/games/stockfish', '/usr/bin/stockfish', '/usr/local/bin/stockfish'].find(existsSync) || 'stockfish';
  const proc = spawn(path, [], { stdio: ['pipe', 'pipe', 'inherit'] });
  const engine = new UciEngine((l) => proc.stdin.write(l + '\n'));
  let buf = '';
  proc.stdout.on('data', (d) => {
    buf += d;
    const i = buf.lastIndexOf('\n');
    if (i >= 0) {
      engine.feed(buf.slice(0, i));
      buf = buf.slice(i + 1);
    }
  });
  await engine.init({ Threads: threads, Hash: hash });
  engine.quit = () => {
    proc.stdin.write('quit\n');
    proc.kill();
  };
  return engine;
}
