// Stockfish (WASM, lite single-threaded) running in a Web Worker.
import { UciEngine } from '../lib/uci.js';

export async function startWebEngine(options = {}) {
  const worker = new Worker(new URL('../vendor/stockfish/stockfish-19-lite-single.js', import.meta.url));
  const engine = new UciEngine((l) => worker.postMessage(l));
  worker.onmessage = (e) => engine.feed(e.data);
  await engine.init({ Hash: 32, ...options });
  engine.terminate = () => worker.terminate();
  engine.setOption = (name, value) => engine.send(`setoption name ${name} value ${value}`);
  return engine;
}
