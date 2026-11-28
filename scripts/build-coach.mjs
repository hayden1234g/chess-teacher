// Builds the claude.ai artifact page: coach.html with the board CSS inlined.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const root = new URL('../', import.meta.url).pathname;
const css = ['base', 'brown', 'cburnett'].map((n) => readFileSync(`${root}vendor/chessground/chessground.${n}.css`, 'utf8')).join('\n');
const html = readFileSync(root + 'coach.html', 'utf8').replace('<style>', '<style>\n' + css + '\n');
const out = process.argv[2] || root + 'dist/coach.html';
mkdirSync(out.replace(/\/[^/]+$/, ''), { recursive: true });
writeFileSync(out, html);
console.log('wrote', out, html.length, 'bytes');
