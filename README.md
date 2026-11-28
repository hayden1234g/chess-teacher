# Chess Teacher

A personal chess coach built on your Chess.com games.

- **Play:** play the computer at a level you pick. A coach stops you when you make a mistake, says why in plain words, and lets you take it back.
- **Stretches:** finds your rating climbs and falls and compares them: blunders per game, pieces hung, forks allowed, opponent mistakes you punished, time trouble, openings.
- **Games:** every game reviewed move by move, with the mistakes explained. "Check for new games" pulls your latest games from Chess.com and can analyze one right on your phone.

Live: https://hayden1234g.github.io/chess-teacher/ once GitHub Pages is on (Settings → Pages → Deploy from branch `main`, folder `/`). Add `?user=name` for another Chess.com account in the browser views.

## How it works

- `lib/review.js` judges each move by how much it lowers your chance of winning (from Stockfish's evaluation) and explains mistakes with simple rules: hung pieces, removed defenders, forks, missed wins, mates, dropped pawns, pieces chased with tempo. The same file runs on the server and in the browser, so both always agree.
- `scripts/update.mjs` runs daily on GitHub Actions (`.github/workflows/update.yml`): downloads new games from the Chess.com public API, analyzes them with native Stockfish (depth 12), and writes `data/`. The old backlog is worked through a few hours per day, starting with samples from your most recent climb and fall.
- The app is plain static files (no build step). In the browser it uses the lite single-threaded Stockfish 19 WASM build.

Run the update yourself:

```bash
npm run update -- --minutes 30
```

(needs Node 22+ and a `stockfish` binary on the PATH or at `/usr/games/stockfish`).

## Credits and license

GPL-3.0-or-later, because it bundles [Stockfish.js](https://github.com/nmrugg/stockfish.js) (GPL-3), [chessground](https://github.com/lichess-org/chessground) (GPL-3) and [chess.js](https://github.com/jhlywa/chess.js) (BSD-2). Mistake thresholds follow Lichess's win-chance approach.
