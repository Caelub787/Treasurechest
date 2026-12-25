import { html } from './html.js';

// Sizes photos are saved at. Shrinking them here keeps uploads quick on phones,
// and redrawing them drops hidden info like where the picture was taken.
const SIZES = { avatar: [480, 480], banner: [1600, 500] };

function choose() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.onchange = () => resolve(input.files[0] ?? null);
    input.oncancel = () => resolve(null);
    input.click();
  });
}

// Lets somebody pick a picture, then drag and zoom it to fit. Resolves with the
// finished picture, or null if they back out.
export async function pickPhoto(kind) {
  const file = await choose();
  if (!file) return null;
  let picture;
  try {
    picture = await createImageBitmap(file);
  } catch {
    throw new Error('That picture can\'t be opened here. Try a JPG or PNG.');
  }
  return crop(kind, picture);
}

function crop(kind, picture) {
  const [width, height] = SIZES[kind];
  const dialog = document.querySelector('#dialog');
  dialog.innerHTML = html`<form method="dialog" class="crop">
    <h2>${kind === 'avatar' ? 'Fit your photo' : 'Fit your banner'}</h2>
    <canvas class="${kind}" width="${width}" height="${height}" tabindex="0" aria-label="Drag to move the picture, or use the arrow keys"></canvas>
    <label>Zoom<input type="range" min="1" max="4" step="0.01" value="1"></label>
    <div class="row end"><button type="button" class="btn plain">Cancel</button><button class="btn gold" value="yes">Use this</button></div>
  </form>`;
  const canvas = dialog.querySelector('canvas');
  const slider = dialog.querySelector('input');
  const draw2d = canvas.getContext('2d');
  const smallest = Math.max(width / picture.width, height / picture.height);
  let zoom = 1;
  let x = width / 2; // where the middle of the picture sits
  let y = height / 2;

  const draw = () => {
    const w = picture.width * smallest * zoom;
    const h = picture.height * smallest * zoom;
    // Never let an edge of the picture come inside the frame.
    x = Math.min(w / 2, Math.max(width - w / 2, x));
    y = Math.min(h / 2, Math.max(height - h / 2, y));
    draw2d.fillStyle = '#fff';
    draw2d.fillRect(0, 0, width, height);
    draw2d.drawImage(picture, x - w / 2, y - h / 2, w, h);
  };
  const zoomTo = (next) => {
    next = Math.min(4, Math.max(1, next));
    x = width / 2 + (x - width / 2) * (next / zoom);
    y = height / 2 + (y - height / 2) * (next / zoom);
    zoom = next;
    slider.value = zoom;
    draw();
  };
  slider.oninput = () => zoomTo(Number(slider.value));
  canvas.addEventListener('wheel', (event) => {
    event.preventDefault();
    zoomTo(zoom * (event.deltaY < 0 ? 1.08 : 0.93));
  }, { passive: false });
  canvas.onkeydown = (event) => {
    const step = { ArrowLeft: [-20, 0], ArrowRight: [20, 0], ArrowUp: [0, -20], ArrowDown: [0, 20] }[event.key];
    if (!step) return;
    event.preventDefault();
    x += step[0];
    y += step[1];
    draw();
  };

  const fingers = new Map();
  const spread = () => {
    const [a, b] = [...fingers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  canvas.onpointerdown = (event) => {
    canvas.setPointerCapture(event.pointerId);
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  };
  canvas.onpointermove = (event) => {
    const last = fingers.get(event.pointerId);
    if (!last) return;
    const before = fingers.size === 2 ? spread() : 0;
    const scale = width / canvas.clientWidth / fingers.size;
    x += (event.clientX - last.x) * scale;
    y += (event.clientY - last.y) * scale;
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (before) zoomTo(zoom * (spread() / before));
    else draw();
  };
  canvas.onpointerup = canvas.onpointercancel = (event) => fingers.delete(event.pointerId);

  draw();
  dialog.returnValue = '';
  dialog.showModal();
  dialog.querySelector('button[type=button]').onclick = () => dialog.close();
  return new Promise((resolve, reject) => {
    dialog.onclose = () => {
      if (dialog.open) return;
      picture.close();
      if (dialog.returnValue !== 'yes') {
        resolve(null);
        return;
      }
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('That picture didn\'t work. Try another one.'))), 'image/jpeg', 0.86);
    };
  });
}
