const calm = matchMedia('(prefers-reduced-motion: reduce)');
export const still = () => calm.matches;

const SHAPES = {
  coins: ['<circle cx="12" cy="12" r="9" fill="#ffc233" stroke="#3a1d12" stroke-width="3"/><path d="M12 8v8" stroke="#3a1d12" stroke-width="3" stroke-linecap="round"/>',
    '<path d="M4 10 8 4h8l4 6-8 10z" fill="#e5533d" stroke="#3a1d12" stroke-width="3" stroke-linejoin="round"/>'],
  hearts: ['<path d="M12 20C5 15 3 12 3 8.8A4.8 4.8 0 0 1 12 6.5a4.8 4.8 0 0 1 9 2.3C21 12 19 15 12 20z" fill="#e5533d" stroke="#3a1d12" stroke-width="2.5"/>'],
};

// Throws a handful of coins or hearts up out of an element. They fall and fade.
export function burst(from, kind, count) {
  if (still() || !from) return;
  const box = from.getBoundingClientRect();
  const power = Math.min(1, innerWidth / 900) * (count > 15 ? 1.5 : .7);
  const layer = document.createElement('div');
  layer.className = 'burst';
  layer.style.left = `${box.left + box.width / 2}px`;
  layer.style.top = `${box.top + box.height * .4}px`;
  document.body.append(layer);
  const flights = Array.from({ length: count }, (_, i) => {
    const bit = document.createElement('i');
    const size = 18 + Math.random() * 18;
    bit.style.width = `${size}px`;
    bit.innerHTML = `<svg viewBox="0 0 24 24">${SHAPES[kind][i % 4 === 3 ? SHAPES[kind].length - 1 : 0]}</svg>`;
    layer.append(bit);
    const x = (Math.random() - .5) * 460 * power;
    const up = (140 + Math.random() * 190) * power;
    const spin = (Math.random() - .5) * 700;
    const at = (dx, dy, r, s = 1) => `translate(-50%, -50%) translate(${dx}px, ${dy}px) rotate(${r}deg) scale(${s})`;
    return bit.animate([
      { transform: at(0, 0, 0, .3), opacity: 1, easing: 'cubic-bezier(.15, .7, .4, 1)' },
      { transform: at(x * .6, -up, spin * .5), opacity: 1, offset: .4, easing: 'cubic-bezier(.5, 0, .9, .6)' },
      { transform: at(x, up * .9, spin), opacity: 0 },
    ], { duration: 900 + Math.random() * 500, delay: Math.random() * 120, fill: 'both' }).finished;
  });
  Promise.allSettled(flights).then(() => layer.remove());
}

const videoId = (path) => /^\/watch\/(\d+)$/.exec(path ?? '')?.[1];
const onScreen = (el) => {
  const box = el.getBoundingClientRect();
  return box.bottom > 0 && box.top < innerHeight;
};
let clicked = null;
document.addEventListener('click', (event) => {
  clicked = event.target.closest('a')?.querySelector('.thumb') ?? null;
}, true);

// Changes page. A video's picture grows into the player when it's opened, and
// shrinks back into its spot in the list on the way out.
export async function swapPage(put, { from, to, page, how }) {
  if (still() || !document.startViewTransition) {
    put();
    return;
  }
  const find = (id, root) => (clicked && how === 'go' && root.contains(clicked) && clicked.closest('a').pathname === `/watch/${id}`
    ? clicked : root.querySelector(`a[href="/watch/${id}"] .thumb, a[href^="/watch/${id}?"] .thumb`));
  const opening = videoId(to);
  const closing = videoId(from);
  let before = opening ? find(opening, document) : closing && document.querySelector('.stage');
  if (before && !onScreen(before)) before = null;
  let after = null;
  if (before) before.style.viewTransitionName = 'video';
  document.documentElement.dataset.way = how;

  const scrolled = scrollY;
  const change = document.startViewTransition(() => {
    put();
    // Keeps the old page where it was on screen while it leaves.
    document.documentElement.style.setProperty('--jump', `${scrollY - scrolled}px`);
    if (!before) return;
    before.style.viewTransitionName = '';
    after = opening ? page.querySelector('.stage') : find(closing, page);
    if (after && onScreen(after)) after.style.viewTransitionName = 'video';
  });
  change.ready.catch(() => {}); // Skipped because another one started. That's fine.
  change.finished.finally(() => { if (after) after.style.viewTransitionName = ''; }).catch(() => {});
  await change.updateCallbackDone;
}
