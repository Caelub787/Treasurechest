import { html } from './html.js';

// The chest from the logo. --open (0 to 1) on any parent swings the lid.
export const chest = (extra = '') => html`
<svg class="chest ${extra}" viewBox="0 0 200 184" aria-hidden="true">
  <g class="chest-loot">
    <g class="loot" style="--n:0"><circle cx="58" cy="88" r="15" fill="#ffc233" stroke="#3a1d12" stroke-width="5"/></g>
    <g class="loot" style="--n:1"><circle cx="146" cy="86" r="14" fill="#ffc233" stroke="#3a1d12" stroke-width="5"/></g>
    <g class="loot" style="--n:2"><path d="M84 84 98 60l20 2 10 20-22 18z" fill="#e5533d" stroke="#3a1d12" stroke-width="5" stroke-linejoin="round"/><path d="m98 60 8 20 22 2M106 80l-22 4" fill="none" stroke="#3a1d12" stroke-width="3" stroke-linejoin="round"/></g>
    <g class="loot" style="--n:3"><circle cx="80" cy="94" r="13" fill="#ffdb7a" stroke="#3a1d12" stroke-width="5"/></g>
    <g class="loot" style="--n:4"><circle cx="125" cy="95" r="13" fill="#ffdb7a" stroke="#3a1d12" stroke-width="5"/></g>
  </g>
  <g class="chest-lid">
    <path d="M20 92V66c0-30 26-44 80-44s80 14 80 44v26z" fill="#b5602f" stroke="#3a1d12" stroke-width="7" stroke-linejoin="round"/>
    <path d="M24 62c30-8 122-8 152 0" fill="none" stroke="#8f4321" stroke-width="5"/>
    <path d="M42 89V33l18-6v62zM158 89V33l-18-6v62z" fill="#ffc233" stroke="#3a1d12" stroke-width="5" stroke-linejoin="round"/>
  </g>
  <path d="M20 94h160v72q0 11-11 11H31q-11 0-11-11z" fill="#9c4c26" stroke="#3a1d12" stroke-width="7" stroke-linejoin="round"/>
  <path d="M24 134h152" stroke="#7a3819" stroke-width="5"/>
  <path d="M42 97h18v77H42zM140 97h18v77h-18z" fill="#ffc233" stroke="#3a1d12" stroke-width="5"/>
  <rect x="71" y="88" width="58" height="56" rx="13" fill="#ffc233" stroke="#3a1d12" stroke-width="7"/>
  <path d="M91 102.5v27l23-13.5z" fill="#3a1d12" stroke="#3a1d12" stroke-width="5" stroke-linejoin="round"/>
</svg>`;

export const logo = () => html`${chest()}<span class="wordmark"><span>Treasure</span> <span>Chest</span></span>`;

const icon = (d) => html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
export const icons = {
  videos: icon('M4 5h16v14H4zM10 9.2v5.6l5-2.8z'),
  family: icon('M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20c0-4 2.7-6.5 6.5-6.5s6.5 2.5 6.5 6.5M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14c2.2.8 3.5 2.9 3.5 6'),
  add: icon('M12 5v14M5 12h14'),
  library: icon('M4 5v14M9 5v14M14 5.5l5.5 13'),
  bell: icon('M6 10a6 6 0 0 1 12 0c0 5 2 6.5 2 6.5H4s2-1.5 2-6.5zM10 20h4'),
  clock: icon('M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 8v4.5l3 2'),
  up: icon('M6 15l6-6 6 6'),
  down: icon('M6 9l6 6 6-6'),
  close: icon('M6 6l12 12M18 6 6 18'),
  pencil: icon('M4 20l1-4.5L16.5 4 20 7.5 8.5 19z'),
  gear: icon('M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM9 14.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z'),
  leave: icon('M14 4H5v16h9M10 12h11M17 8l4 4-4 4'),
  key: icon('M8 7.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9zM12.5 12H21v4M17 12v3'),
  search: icon('M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.5 15.5 21 21'),
  heart: icon('M12 20.5C5 15.5 3 12 3 8.8A4.8 4.8 0 0 1 12 6.5a4.8 4.8 0 0 1 9 2.3c0 3.2-2 6.7-9 11.7z'),
  save: icon('M6 3.5h12V21l-6-4.5L6 21z'),
};

export const loader = (message = 'Digging it up') => html`<div class="loading" role="status">
  ${chest('digging')}<p>${message}</p></div>`;

// Repeats every 200 units, so sliding it by 200 loops without a jump.
const wave = (y, size, fill, extra) => html`<path class="${extra}" fill="${fill}"
  d="M-240 ${y}q50-${size} 100 0${'t100 0'.repeat(16)}v320H-240z"/>`;

export const beach = () => html`
<svg class="beach" viewBox="0 0 1200 500" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
  ${wave(210, 26, '#1d8193', 'tide back')}
  <g class="fish"><path d="M0 0c14-20 44-20 60 0-16 20-46 20-60 0zM2 0l-20-14v28z" fill="#ffc233" stroke="#3a1d12" stroke-width="5" stroke-linejoin="round"/><circle cx="44" cy="-3" r="3.5" fill="#3a1d12"/></g>
  ${wave(262, 28, '#126a7c', 'tide')}
  <path d="M0 388c180-66 380-84 600-84s420 18 600 84v112H0z" fill="#f6dfa8"/>
  <path d="M0 418c180-50 380-66 600-66s420 16 600 66v82H0z" fill="#efcf88"/>
  <g fill="none" stroke="#c99c4c" stroke-width="6" stroke-linecap="round">
    <path d="M330 432q14-8 28 0M842 420q14-8 28 0M430 470q14-8 28 0M740 476q14-8 28 0"/>
  </g>
  <g transform="translate(905 388) rotate(-14)">
    <path class="star" d="m0-26 8 17 18 2-13 13 3 18-16-9-16 9 3-18-13-13 18-2z" fill="#e5533d" stroke="#3a1d12" stroke-width="5" stroke-linejoin="round"/>
  </g>
</svg>`;
