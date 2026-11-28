// Hands a game to the claude.ai coach page: copies a small PGN the coach knows how to load.
export const COACH_URL = 'https://claude.ai/artifact/Am6zSRqyD7u7Lsph1wfFnq';

export function coachPgn(sans, me, ply) {
  const parts = [];
  sans.forEach((s, i) => parts.push(i % 2 === 0 ? `${i / 2 + 1}. ${s}` : s));
  return `[Me "${me}"]\n[Ply "${ply}"]\n\n${parts.join(' ')}`;
}

// Renders the button + note into `el`; getGame() returns { sans, me, ply }.
export function coachButton(el, getGame) {
  el.innerHTML = `<button class="btn" type="button">Copy for coach</button>
    <span class="small muted"></span>`;
  const btn = el.querySelector('button');
  const note = el.querySelector('span');
  btn.onclick = async () => {
    const { sans, me, ply } = getGame();
    const text = coachPgn(sans, me, ply);
    try {
      await navigator.clipboard.writeText(text);
      note.innerHTML = `Copied. Open the <a href="${COACH_URL}" target="_blank" rel="noopener">coach</a>, tap "Load a game or position" and paste.`;
    } catch {
      note.textContent = "Couldn't copy automatically. Long-press to copy this, then paste it in the coach: " + text;
    }
  };
}
