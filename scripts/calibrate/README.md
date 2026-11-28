# Bot rating calibration

Estimates which Chess.com rapid rating each Play level plays like.

1. `node humans.mjs`: accuracy (win chance lost per move, moves 4-40) of real players by rating, from your analyzed games.
2. `node botgames.mjs 0,1,2 20 Balanced 7`: plays the bot levels against themselves from real opening positions and measures them the same way. Run several in parallel with different level lists and seeds.
3. `node combine.mjs`: merges every run, smooths out sampling noise, and writes `app/bot-levels.json`.

Run from a scratch directory: the scripts write their intermediate JSON to the current directory.
