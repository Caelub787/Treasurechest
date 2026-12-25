import { html } from './html.js';
import { chest } from './art.js';

let offer = null;
const waiting = new Set();
addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  offer = event;
  waiting.forEach((paint) => paint());
});
addEventListener('appinstalled', () => {
  offer = null;
  waiting.forEach((paint) => paint());
});
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch((err) => console.warn('App mode is off:', err.message));
}

const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
// iPads say they're Macs, but Macs don't have touch screens.
const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

function howTo() {
  if (apple) return 'Open this site in Safari, tap the Share button, then tap Add to Home Screen.';
  if (/Android/.test(navigator.userAgent)) return 'Open your browser\'s menu and tap Install app or Add to Home screen.';
  if (/Mac/.test(navigator.userAgent) && !/Chrome/.test(navigator.userAgent)) return 'In Safari, open the File menu and pick Add to Dock.';
  return 'In Chrome or Edge, click the install icon at the right side of the address bar.';
}

async function install() {
  const asking = offer;
  offer = null; // The browser only lets each offer be used once.
  await asking.prompt();
  await asking.userChoice;
  waiting.forEach((paint) => paint());
}

function watchOffer(box, paint) {
  // Forget boxes from pages that have been left.
  for (const old of waiting) if (!old.box.isConnected) waiting.delete(old);
  paint.box = box;
  waiting.add(paint);
  paint();
}

export function installBox(box) {
  watchOffer(box, () => {
    box.innerHTML = html`<h2>Get the app</h2>
      ${installed() ? html`<p class="good">You're using it right now.</p>`
        : html`<p>Put Treasure Chest on your phone or computer so it opens like any other app.</p>
          ${offer ? html`<button class="btn gold">Install Treasure Chest</button>` : html`<p>${howTo()}</p>`}`}`;
    const button = box.querySelector('button');
    if (button) button.onclick = install;
  });
}

// A one time nudge on the front page, until it's installed or closed.
export function appTip(page) {
  let closed = true;
  try { closed = localStorage.getItem('app-tip') === 'closed'; } catch { /* storage is blocked */ }
  if (closed || installed()) return;
  const box = document.createElement('div');
  page.prepend(box);
  watchOffer(box, () => {
    if (installed()) {
      box.remove();
      return;
    }
    box.className = 'tip';
    box.innerHTML = html`${chest()}<p><b>Treasure Chest is an app too.</b> ${offer ? 'Keep it on your home screen or desktop.' : howTo()}</p>
      ${offer && html`<button class="btn gold small" data-yes>Install</button>`}
      <button class="btn plain small" data-no>${offer ? 'No thanks' : 'Got it'}</button>`;
    const yes = box.querySelector('[data-yes]');
    if (yes) yes.onclick = install;
    box.querySelector('[data-no]').onclick = () => {
      localStorage.setItem('app-tip', 'closed');
      box.remove();
    };
  });
}
