import { html } from './html.js';
import { beach, chest, icons, loader, logo } from './art.js';
import { burst, still, swapPage } from './motion.js';
import { pickPhoto } from './photo.js';
import { connect, playerUrl } from './player.js';
import { appTip, installBox } from './install.js';

const $ = (selector, root = document) => root.querySelector(selector);
const root = $('#app');
let me = null;

// Talking to the server

async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: method === 'GET' ? {} : { 'Content-Type': body instanceof Blob ? body.type : 'application/json' },
      body: method === 'GET' || body instanceof Blob ? body : JSON.stringify(body ?? {}),
    });
  } catch {
    const err = new Error('Can\'t reach the site. Check your internet and try again.');
    err.offline = true;
    throw err;
  }
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  const err = new Error(data.error ?? 'Something went wrong. Try again.');
  err.videoId = data.videoId;
  err.status = res.status;
  if (res.status === 401 && me) {
    me = null;
    go('/login');
  }
  throw err;
}

let toastTimer;
function toast(message) {
  const box = $('#toast');
  box.textContent = message;
  box.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove('on'), 3500);
}

// Small helpers

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function ago(date) {
  const secs = (Date.now() - new Date(date)) / 1000;
  if (secs < 60) return 'just now';
  for (const [size, word] of [[31536000, 'year'], [2592000, 'month'], [604800, 'week'], [86400, 'day'], [3600, 'hour'], [60, 'minute']]) {
    if (secs >= size) return `${plural(Math.floor(secs / size), word)} ago`;
  }
}
const day = (date) => new Date(date).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' });
const month = (date) => new Date(date).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

function clock(secs) {
  const h = Math.floor(secs / 3600);
  const m = Math.floor(secs / 60) % 60;
  const s = String(secs % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

const photoUrl = (id, kind, version) => `/api/photos/${id}/${kind}?v=${version}`;
const face = ({ id, name, color, avatar }, size = '') => html`<span class="face ${size}" style="background:${color}" aria-hidden="true">${
  [...name.trim()][0]?.toUpperCase()}${avatar && html`<img src="${photoUrl(id, 'avatar', avatar)}" alt="">`}</span>`;
// Videos and comments carry the details of whoever posted them.
const poster = (v) => ({ id: v.user_id, name: v.user_name, color: v.user_color, avatar: v.user_avatar });
const banner = (p) => html`<div class="banner" style="--tint:${p.color}">${p.banner
  ? html`<img src="${photoUrl(p.id, 'banner', p.banner)}" alt="">`
  : html`<svg viewBox="0 0 800 250" preserveAspectRatio="xMidYMax slice" aria-hidden="true"><path d="M0 150q50-34 100 0t100 0 100 0 100 0 100 0 100 0 100 0 100 0v100H0z" fill="#fff" opacity=".16"/><path d="M-50 192q50-34 100 0t100 0 100 0 100 0 100 0 100 0 100 0 100 0 100 0v100H-50z" fill="#fff" opacity=".2"/></svg>`}</div>`;

// Pop up box. Resolves with the form's values, or null if they back out.
function ask({ title, note, fields = '', yes, danger }) {
  const dialog = $('#dialog');
  dialog.innerHTML = html`<form method="dialog">
    <h2>${title}</h2>
    ${note && html`<p>${note}</p>`}
    ${fields}
    <div class="row end">
      <button type="button" class="btn plain" data-close>Cancel</button>
      <button class="btn ${danger ? 'red' : 'gold'}" value="yes">${yes}</button>
    </div>
  </form>`;
  dialog.returnValue = '';
  dialog.showModal();
  $('[data-close]', dialog).onclick = () => dialog.close();
  return new Promise((resolve) => {
    dialog.onclose = () => {
      // Closing one box to open another reports late, when this one is already up.
      if (dialog.open) return;
      resolve(dialog.returnValue === 'yes' ? Object.fromEntries(new FormData($('form', dialog))) : null);
    };
  });
}

// Runs an action from a button, showing any problem to the person.
async function attempt(button, action) {
  if (button?.disabled) return;
  if (button) button.disabled = true;
  try {
    await action();
  } catch (err) {
    toast(err.message);
  } finally {
    if (button) button.disabled = false;
  }
}

function onForm(form, action) {
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = $('button:not([type=button])', form);
    const problem = $('.problem', form);
    if (problem) problem.textContent = '';
    button.disabled = true;
    try {
      await action(Object.fromEntries(new FormData(form)));
    } catch (err) {
      if (problem) {
        problem.textContent = err.message;
        if (err.videoId) problem.insertAdjacentHTML('beforeend', html` <a href="/watch/${err.videoId}">Go watch it</a>`);
      } else toast(err.message);
    } finally {
      button.disabled = false;
    }
  });
}

// The admin account is made before its owner gets to say who they are.
const unnamed = () => me.admin && me.name === 'Admin';

// Pieces of the page

function shell() {
  if ($('.top')) return $('main');
  root.innerHTML = html`
    <a class="skip" href="#main">Skip to videos</a>
    <header class="top">
      <div class="top-in">
        <a class="logo" href="/" aria-label="Treasure Chest home">${logo()}</a>
        <form class="search" role="search" action="/search">
          <input type="search" name="q" placeholder="Search videos and family" aria-label="Search videos and family" maxlength="100">
          <button aria-label="Search">${icons.search}</button>
        </form>
        <nav aria-label="Main">
          <a href="/">${icons.videos}<span>Videos</span></a>
          <a href="/people">${icons.family}<span>Family</span></a>
          <a class="tab-post" href="/post">${icons.add}<span>Post</span></a>
          <a href="/library">${icons.library}<span>Library</span></a>
          ${me.admin && html`<a href="/admin">${icons.key}<span>Admin</span></a>`}
        </nav>
        <a class="btn gold post" href="/post">Post a video</a>
        <a class="bell" href="/notices" aria-label="What's new">${icons.bell}<b hidden></b></a>
        <button class="me" popovertarget="mine" aria-label="Your menu"></button>
        <div id="mine" class="menu" popover></div>
      </div>
      <svg class="wave" viewBox="0 0 1300 20" preserveAspectRatio="none" aria-hidden="true"><path d="M0 0h1300v8q-25 14-50 0t-50 0t-50 0t-50 0t-50 0t-50 0t-50 0t-50 0t-50 0t-50 0t-50 0t-50 0t-50 0t-50 0t-50 0t-50 0t-50 0t-50 0t-50 0t-50 0t-50 0t-50 0t-50 0t-50 0t-50 0t-50 0z"/></svg>
    </header>
    <main id="main" tabindex="-1"></main>`;
  paintMe();
  $('#mine').addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (button) attempt(button, signOut);
    else if (event.target.closest('a')) $('#mine').hidePopover();
  });
  $('.search').addEventListener('submit', (event) => {
    event.preventDefault();
    const q = event.target.q.value.trim();
    if (q) go(`/search?q=${encodeURIComponent(q)}`);
  });
  return $('main');
}
const paintMe = () => {
  if (!$('.me')) return;
  $('.me').innerHTML = face(me);
  $('#mine').innerHTML = html`<a class="who" href="/person/${me.id}">${face(me)}<span><b>${me.name}</b><small>See your page</small></span></a>
    <a href="/profile">${icons.pencil}Edit profile</a>
    <a href="/settings">${icons.gear}Settings</a>
    ${me.admin && html`<a href="/admin">${icons.key}Admin</a>`}
    <button>${icons.leave}Sign out</button>`;
};

const thumb = (v, src = `https://i.ytimg.com/vi/${v.youtube_id}/hqdefault.jpg`) => html`
  <span class="thumb">
    <img src="${src}" alt="" loading="lazy">
    ${v.fresh && html`<b class="new">New</b>`}
    ${v.duration && html`<span class="time">${clock(v.duration)}</span>`}
    ${v.progress > 0 && html`<span class="sofar" style="width:${Math.min(100, v.progress * 100)}%"></span>`}
  </span>`;

const byline = (v) => html`<p class="by"><a href="/person/${v.user_id}">${v.user_name}</a>
  <span title="${day(v.posted_at)}">${ago(v.posted_at)}</span>
  ${v.likes > 0 && html`<span class="loves" title="${plural(v.likes, 'love')}">${icons.heart}${v.likes}</span>`}
  ${v.comments > 0 && html`<span>${plural(v.comments, 'comment')}</span>`}</p>`;

const card = (v, i = 0) => html`<article class="card pop" style="--i:${i % 12}">
  <a class="cover" href="/watch/${v.id}">${thumb(v)}<h3>${v.title}</h3></a>
  ${byline(v)}
</article>`;

const hero = (v) => html`<article class="hero">
  <a href="/watch/${v.id}" aria-label="Watch ${v.title}">${thumb(v, v.thumb)}<span class="play" aria-hidden="true"></span></a>
  <div>
    <p class="kicker">Latest from ${v.user_name}</p>
    <h1><a href="/watch/${v.id}">${v.title}</a></h1>
    ${v.description && html`<p class="blurb">${v.description}</p>`}
    ${byline(v)}
  </div>
</article>`;

const empty = (title, note, link) => html`<div class="empty">${chest()}<h2>${title}</h2><p>${note}</p>${link}</div>`;

// Hands a link to the phone's share menu, or copies it on a computer.
async function shareLink(path, title) {
  const url = location.origin + path;
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    await navigator.share({ title, url }).catch((err) => { if (err.name !== 'AbortError') throw new Error('Couldn\'t open sharing.'); });
    return;
  }
  try {
    await navigator.clipboard.writeText(url);
  } catch {
    throw new Error(`Couldn't copy it. Here's the link: ${url}`);
  }
  toast('Link copied. Only family can open it.');
}

const playlistCard = (p, i = 0) => html`<article class="card pop stack" style="--i:${i % 12}">
  <a class="cover" href="/playlist/${p.id}"><span class="thumb">${p.cover
    ? html`<img src="https://i.ytimg.com/vi/${p.cover}/hqdefault.jpg" alt="" loading="lazy">` : chest()}
    <span class="time">${plural(p.videos, 'video')}</span></span><h3>${p.name}</h3></a>
  <p class="by"><a href="/person/${p.user_id}">${p.user_name}</a>${!p.shared && html`<span>Only you can see this</span>`}
  ${p.open && html`<span>Anybody can add</span>`}</p></article>`;

const playlistFields = (p = {}) => html`<label>Name<input name="name" required maxlength="80" value="${p.name}" placeholder="Fishing trips"></label>
  <label>Description<textarea name="description" rows="2" maxlength="500" placeholder="Optional">${p.description}</textarea></label>
  <label class="check"><input type="checkbox" name="open" value="1" ${p.open ? 'checked' : ''}> Let anybody in the family add videos</label>
  <label class="check"><input type="checkbox" name="hidden" value="1" ${p.shared === false ? 'checked' : ''}> Only I can see it</label>`;

async function newPlaylist(video) {
  const values = await ask({ title: 'New playlist', yes: 'Make it', fields: playlistFields() });
  return values && api('/playlists', { method: 'POST', body: { ...values, video } });
}

// Ticking which playlists a video belongs in.
async function addToPlaylist(video) {
  const { playlists } = await api(`/playlists?video=${video}`);
  const dialog = $('#dialog');
  dialog.innerHTML = html`<form method="dialog"><h2>Add to playlist</h2>
    <div class="ticks">${playlists.map((p) => html`<label class="check"><input type="checkbox" value="${p.id}" ${p.has ? 'checked' : ''}>
      <span>${p.name} <small>${p.user_id === me.id ? (p.shared ? '' : 'Only you') : `By ${p.user_name}`}</small></span></label>`)}
      ${!playlists.length && html`<p>You don't have any playlists yet. Make your first one!</p>`}</div>
    <div class="row spread"><button type="button" class="btn plain">New playlist</button><button class="btn gold">Done</button></div></form>`;
  dialog.onclose = null;
  dialog.showModal();
  $('.ticks', dialog).onchange = async ({ target }) => {
    try {
      await api(`/playlists/${target.value}/videos`, { method: 'PUT', body: { video, on: target.checked } });
      toast(target.checked ? 'Added' : 'Taken out');
    } catch (err) {
      target.checked = !target.checked;
      toast(err.message);
    }
  };
  $('button[type=button]', dialog).onclick = (event) => attempt(event.target, async () => {
    dialog.close();
    if (await newPlaylist(video)) toast('Playlist made, and the video is in it');
  });
}

// A list of videos split up by month, with a button for older ones.
async function videoList(box, query, whenEmpty, { top = false, months = true } = {}) {
  let offset = 0;
  let lastMonth = '';
  let first = await api(`/videos?${query}`);
  if (!first.videos.length) {
    box.innerHTML = whenEmpty;
    return;
  }
  box.innerHTML = '';
  if (top) {
    box.insertAdjacentHTML('beforeend', hero(first.videos[0]));
    offset = 1;
    first = { ...first, videos: first.videos.slice(1) };
  }
  const add = ({ videos, more }) => {
    for (const [i, v] of videos.entries()) {
      const heading = months ? month(v.posted_at) : 'all';
      if (heading !== lastMonth) {
        lastMonth = heading;
        box.insertAdjacentHTML('beforeend', html`${months && html`<h2 class="month">${heading}</h2>`}<div class="grid"></div>`);
      }
      box.lastElementChild.insertAdjacentHTML('beforeend', card(v, i));
    }
    offset += videos.length;
    if (!more) return;
    box.insertAdjacentHTML('beforeend', html`<p class="more"><button class="btn plain">${months ? 'Show older videos' : 'Show more'}</button></p>`);
    const button = $('.more button', box);
    button.onclick = () => attempt(button, async () => {
      const next = await api(`/videos?${query}&offset=${offset}`);
      button.parentElement.remove();
      add(next);
    });
  };
  add(first);
}

// Pages

function door(joining) {
  document.title = joining ? 'Join Treasure Chest' : 'Treasure Chest';
  root.innerHTML = html`<div class="door">
    <div class="scene">${beach()}<h1 class="logo big">${logo()}</h1></div>
    <form class="panel" id="door">
      <h2>${joining ? 'Make your account' : 'Welcome back'}</h2>
      ${joining && html`<label>Your name<input name="name" required maxlength="40" autocomplete="name"></label>`}
      <label>Email<input name="email" type="email" required autocomplete="email"></label>
      <label>Password<input name="password" type="password" required ${joining ? html`minlength="8"` : ''}
        autocomplete="${joining ? 'new-password' : 'current-password'}">
        ${joining && html`<small>At least 8 characters. The site admin can see this password, so don't use one you use anywhere else.</small>`}</label>
      <label>Family password<input name="family" type="password" required autocomplete="off">
        <small>The one everybody in the family shares.</small></label>
      <p class="problem" role="alert"></p>
      <button class="btn gold wide">${joining ? 'Join the family' : 'Open the chest'}</button>
      <p class="swap">${joining
        ? html`Already have an account? <a href="/login">Sign in</a>`
        : html`First time here? <a href="/join">Make an account</a><br>Forgot your password? Ask the site admin, they can look it up.`}<br><a href="/privacy" data-real>Privacy and rules</a></p>
    </form>
  </div>`;
  const form = $('#door');
  // The lid opens a bit more with every box that gets filled in.
  const boxes = [...form.querySelectorAll('input')];
  const lift = () => $('.door').style.setProperty('--open', boxes.filter((b) => b.value).length / boxes.length);
  form.addEventListener('input', lift);
  lift();
  onForm(form, async (values) => {
    const scene = $('.door');
    scene.classList.remove('nope');
    try {
      await api(joining ? '/signup' : '/login', { method: 'POST', body: values });
    } catch (err) {
      void scene.offsetWidth;
      scene.classList.add('nope');
      throw err;
    }
    me = await api('/me');
    scene.classList.add('won');
    burst($('.scene .chest'), 'coins', 26);
    if (!still()) await new Promise((done) => { setTimeout(done, 800); });
    // Somebody who followed a link to a video still gets there after signing in.
    const asked = /^\/(login|join)?$/.test(location.pathname) ? '/' : location.pathname + location.search;
    go(joining || unnamed() ? '/welcome' : asked, true);
  });
}

async function home(main, _, params) {
  const show = params.get('show') ?? '';
  main.innerHTML = html`<div class="row kinds filters">${[['', 'Latest'], ['new', 'Not watched yet'], ['loved', 'Most loved']].map(([key, name]) => html`
    <a class="btn plain small toggle" href="${key ? `/?show=${key}` : '/'}" ${key === show ? html`aria-current="page"` : ''}>${name}</a>`)}</div><div class="list"></div>`;
  const list = $('.list', main);
  if (show === 'new') {
    await videoList(list, 'show=new', empty('You\'re all caught up', 'You\'ve watched everything the family has posted.'));
    return;
  }
  if (show === 'loved') {
    await videoList(list, 'show=loved', empty('Nothing loved yet', 'Hit Love it on a video and it\'ll show up here.'), { months: false });
    return;
  }
  const [{ videos: started }] = await Promise.all([
    api('/videos?show=continue'),
    videoList(list, '', empty('The chest is empty', 'Videos show up here once somebody links their YouTube or posts one.',
      html`<div class="row"><a class="btn gold" href="/post">Post a video</a><a class="btn plain" href="/settings">Link YouTube</a></div>`), { top: true }),
  ]);
  if (!$('.card, .hero', list)) $('.filters', main).remove();
  if (started.length) {
    $('.hero', list)?.insertAdjacentHTML('afterend', html`<h2 class="month">Keep watching</h2>
      <div class="shelf">${started.slice(0, 10).map((v, i) => card(v, i))}</div>`);
  }
  appTip(main);
}

async function library(main) {
  document.title = 'Library';
  const { playlists } = await api('/playlists');
  main.innerHTML = html`<h1 class="title">Library</h1>
    <div class="row"><a class="btn plain" href="/saved">${icons.save}Saved videos</a><a class="btn plain" href="/history">${icons.clock}Watch history</a></div>
    <div class="row spread month-row"><h2 class="month">Playlists</h2><button class="btn gold" id="new">New playlist</button></div>
    ${playlists.length ? html`<div class="grid">${playlists.map(playlistCard)}</div>`
      : html`<p class="quiet">No playlists yet. Make one to group videos together, like fishing trips or birthdays, and the whole family can watch it.</p>`}`;
  $('#new', main).onclick = (event) => attempt(event.target, async () => {
    const made = await newPlaylist();
    if (made) go(`/playlist/${made.id}`);
  });
}

async function watched(main) {
  document.title = 'Watch history';
  main.innerHTML = html`<h1 class="title">Watch history</h1><div class="list"></div>`;
  await videoList($('.list', main), 'show=history', empty('Nothing here yet', 'Videos you watch show up here, newest first.'), { months: false });
}

async function playlist(main, id) {
  const { playlist: p, videos } = await api(`/playlists/${id}`);
  document.title = p.name;
  main.innerHTML = html`<div class="narrow wide-ish">
    <h1 class="title">${p.name}</h1>
    <div class="row spread"><a class="who" href="/person/${p.user_id}">${face(poster(p))}<span><b>${p.user_name}</b>
      <small>${plural(videos.length, 'video')}${!p.shared && ', only you can see this'}${p.open && ', anybody can add'}</small></span></a>
      <div class="row">${videos.length > 0 && html`<a class="btn gold" href="/watch/${videos[0].id}?list=${id}">Play all</a>`}
        ${p.shared && html`<button class="btn plain" data-do="share">Share</button>`}
        ${p.canEdit && html`<button class="btn plain" data-do="edit">Edit</button><button class="btn plain" data-do="remove">Delete</button>`}</div></div>
    ${p.description && html`<p class="description">${p.description}</p>`}
    <ol class="tracks">${videos.map((v, i) => html`<li data-id="${v.id}">
      <a href="/watch/${v.id}?list=${id}">${thumb(v)}</a>
      <div><h3><a href="/watch/${v.id}?list=${id}">${v.title}</a></h3>${byline(v)}</div>
      <span class="tools">${p.canEdit && html`<button class="tool" data-move="-1" aria-label="Move ${v.title} up" ${i ? '' : 'disabled'}>${icons.up}</button>
        <button class="tool" data-move="1" aria-label="Move ${v.title} down" ${i < videos.length - 1 ? '' : 'disabled'}>${icons.down}</button>`}
        ${v.canTake && html`<button class="tool" data-take aria-label="Take ${v.title} out">${icons.close}</button>`}</span></li>`)}</ol>
    ${!videos.length && empty('Nothing in here yet', 'Open any video and hit Add to playlist.', html`<a class="btn gold" href="/">Find videos</a>`)}</div>`;
  const actions = {
    share: () => shareLink(`/playlist/${id}`, p.name),
    async edit() {
      const values = await ask({ title: 'Edit playlist', yes: 'Save changes', fields: playlistFields(p) });
      if (!values) return;
      await api(`/playlists/${id}`, { method: 'PATCH', body: values });
      refresh();
    },
    async remove() {
      if (!await ask({ title: `Delete ${p.name}?`, yes: 'Delete it', danger: true, note: 'The videos in it stay on the site.' })) return;
      await api(`/playlists/${id}`, { method: 'DELETE' });
      toast('Playlist deleted');
      go('/library', true);
    },
  };
  main.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-do], button[data-move], button[data-take]');
    if (!button) return;
    attempt(button, async () => {
      if (button.dataset.do) {
        await actions[button.dataset.do]();
        return;
      }
      const row = button.closest('li');
      if (button.dataset.move) {
        const ids = videos.map((v) => v.id);
        const at = ids.indexOf(Number(row.dataset.id));
        const to = at + Number(button.dataset.move);
        [ids[at], ids[to]] = [ids[to], ids[at]];
        await api(`/playlists/${id}/order`, { method: 'PUT', body: { ids } });
      } else {
        await api(`/playlists/${id}/videos`, { method: 'PUT', body: { video: Number(row.dataset.id), on: false } });
      }
      await refresh();
    });
  });
}

async function notices(main) {
  document.title = 'What\'s new';
  const { notices: list } = await api('/notices');
  const say = {
    comment: () => 'commented on your video',
    reply: () => 'replied to you on',
    love: () => 'loved your video',
    heart: () => 'loved your comment on',
    video: (n) => (n.n > 1 ? `shared ${n.n} videos, including` : 'shared a video'),
    playlist: () => 'made a playlist',
  };
  main.innerHTML = html`<div class="narrow"><h1 class="title">What's new</h1>
    <ul class="notices">${list.map((n) => html`<li class="${n.fresh ? 'fresh' : ''}"><a href="${n.playlist_id ? `/playlist/${n.playlist_id}`
      : n.n > 1 ? `/person/${n.user_id}` : `/watch/${n.video_id}`}">${face(poster(n))}
      <span><span><b>${n.user_name}</b> ${say[n.kind](n)} <b>${n.title}</b></span>${n.body && html`<q>${n.body}</q>`}<small>${ago(n.at)}</small></span></a></li>`)}</ul>
    ${!list.length && empty('Nothing new', 'When family posts, comments or loves something of yours, you\'ll see it here.')}</div>`;
  await api('/notices/seen', { method: 'POST' });
}

// The number on the bell. Asked for as people move around, but not on every single click.
let asked = 0;
async function countNotices(now) {
  if (!now && Date.now() - asked < 30000) return;
  asked = Date.now();
  const { count } = await api('/notices/count').catch(() => ({}));
  const badge = $('.bell b');
  if (count === undefined || !badge) return;
  badge.hidden = !count;
  badge.textContent = count > 9 ? '9+' : count;
  $('.bell').setAttribute('aria-label', count ? `What's new, ${count} unread` : 'What\'s new');
}

async function saved(main) {
  document.title = 'Saved videos';
  main.innerHTML = html`<h1 class="title">Saved videos</h1><div class="list"></div>`;
  await videoList($('.list', main), 'saved=1', empty('Nothing saved yet', 'Hit Save on a video and it\'ll be waiting for you here.'));
}

const personCard = (p, i) => html`<a class="person pop" style="--i:${i % 12}" href="/person/${p.id}">
  ${face(p, 'large')}<b>${p.name}</b><span>${plural(p.videos, 'video')}</span></a>`;

async function people(main) {
  document.title = 'Family';
  const data = await api('/people');
  main.innerHTML = html`<h1 class="title">Family</h1><div class="people">${data.people.map(personCard)}</div>`;
}

async function person(main, id) {
  const [{ person: p }, { playlists }] = await Promise.all([api(`/people/${id}`), api(`/playlists?user=${id}`)]);
  document.title = p.name;
  const own = p.id === me.id;
  main.innerHTML = html`${banner(p)}<header class="profile">
      ${face(p, 'huge')}
      <div><h1>${p.name}</h1>${p.bio && html`<p class="bio">${p.bio}</p>`}
      <p class="by"><span>${plural(p.videos, 'video')}</span><span>Joined ${month(p.created_at)}</span></p></div>
      ${own && html`<div class="row mine"><a class="btn plain" href="/profile">Edit profile</a>
        <a class="btn plain" href="/settings" aria-label="Settings">${icons.gear}<span>Settings</span></a>
        <button class="btn plain" id="out" aria-label="Sign out">${icons.leave}<span>Sign out</span></button></div>`}
    </header>${playlists.length > 0 && html`<h2 class="month">Playlists</h2><div class="shelf">${playlists.map(playlistCard)}</div>`}<div class="list"></div>`;
  if (own) $('#out', main).onclick = (event) => attempt(event.currentTarget, signOut);
  await videoList($('.list', main), `user=${p.id}`, own
    ? empty('No videos yet', 'Videos you share show up here.', html`<div class="row"><a class="btn gold" href="/post">Post a video</a><a class="btn plain" href="/settings">Link YouTube</a></div>`)
    : empty('No videos yet', `${p.name} hasn't posted anything.`));
}

async function search(main, _, params) {
  const q = params.get('q') ?? '';
  document.title = `Search: ${q}`;
  const data = await api(`/search?q=${encodeURIComponent(q)}`);
  main.innerHTML = html`<h1 class="title">Results for “${q}”</h1>
    ${data.people.length > 0 && html`<h2 class="month">Family</h2><div class="people">${data.people.map(personCard)}</div>`}
    ${data.playlists.length > 0 && html`<h2 class="month">Playlists</h2><div class="grid">${data.playlists.map(playlistCard)}</div>`}
    ${data.videos.length > 0 && html`<h2 class="month">Videos</h2><div class="grid">${data.videos.map((v, i) => card(v, i))}</div>`}
    ${!data.people.length && !data.videos.length && !data.playlists.length && empty('Nothing found', 'Try fewer words, or part of a name.')}`;
}

async function watch(main, id, params) {
  const listId = Number(params.get('list')) || null;
  const [{ video: v, comments, next }, list] = await Promise.all([
    api(`/videos/${id}`), listId && api(`/playlists/${listId}`).catch(() => null)]);
  const queue = list?.videos ?? [];
  const place = queue.findIndex((q) => q.id === v.id);
  const link = (n) => `/watch/${n.id}${place >= 0 ? `?list=${listId}` : ''}`;
  const upNext = place >= 0 ? queue[place + 1] : next[0];
  const mini = (n) => html`<article class="mini ${n.id === v.id ? 'now' : ''}">
    <a href="${link(n)}">${thumb(n)}</a><div><h3><a href="${link(n)}">${n.title}</a></h3>${n.id === v.id ? html`<p class="by"><b>Playing now</b></p>` : byline(n)}</div></article>`;
  // Times like 2:10 in comments and descriptions jump to that spot.
  const withTimes = (words) => words.split(/\b((?:\d{1,2}:)?\d{1,2}:\d{2})\b/).map((part, i) => {
    if (i % 2 === 0) return part;
    const secs = part.split(':').reduce((sum, n) => sum * 60 + Number(n), 0);
    return secs < (v.duration ?? Infinity) ? html`<button type="button" class="link" data-seek="${secs}">${part}</button>` : part;
  });
  document.title = v.title;
  // The sandbox lets the player run and go fullscreen, but keeps its links from
  // opening YouTube, so nobody gets pulled off the site.
  main.innerHTML = html`<div class="watch">
    <div class="stage">
      <iframe src="${playerUrl(v.youtube_id, v.position)}"
        title="${v.title}" sandbox="allow-scripts allow-same-origin allow-presentation"
        allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen
        referrerpolicy="strict-origin-when-cross-origin"></iframe>
    </div>
    <section class="about">
      <h1>${v.title}</h1>
      <div class="row spread">
        <a class="who" href="/person/${v.user_id}">${face(poster(v))}<span><b>${v.user_name}</b><small>${day(v.posted_at)}</small></span></a>
        <div class="row">
          <button class="btn plain toggle" data-do="like" aria-pressed="${v.likedBy.some((u) => u.id === me.id)}">${icons.heart}<span></span></button>
          <button class="btn plain toggle" data-do="save" aria-pressed="${v.saved}">${icons.save}<span></span></button>
          <button class="btn plain" data-do="playlist">${icons.add}Playlist</button>
          <button class="btn plain" data-do="share">Share</button>
          ${v.canEdit && v.source === 'link' && html`<button class="btn plain" data-do="edit">Edit</button>`}
          ${v.canEdit && html`<button class="btn plain" data-do="remove">Remove</button>`}
        </div>
      </div>
      <button class="seen" data-do="who"></button>
      ${v.description && html`<p class="description">${withTimes(v.description)}</p>`}
    </section>
    <section class="talk">
      <h2>Comments</h2>
      <form class="say">
        ${face(me)}
        <textarea name="body" required maxlength="2000" rows="2" placeholder="Say something nice" aria-label="Your comment"></textarea>
        <button class="btn gold">Post</button>
      </form>
      <ul class="comments"></ul>
    </section>
    <aside>${place >= 0 && html`<h2><a href="/playlist/${listId}">${list.playlist.name}</a></h2><p class="quiet spot">${place + 1} of ${queue.length}</p>
      <div class="queue">${queue.map(mini)}</div>`}
      ${place < 0 && html`<h2>More videos</h2>${next.map(mini)}${!next.length && html`<p class="quiet">This is the only one so far.</p>`}`}</aside>
  </div>`;

  // Keeping track of where they are, and what happens at the end
  let savedAt = v.position;
  const player = connect($('iframe', main), {
    onTime(at, length, stopped) {
      if (Math.abs(at - savedAt) < (stopped ? 1 : 10)) return;
      savedAt = at;
      api(`/videos/${id}/progress`, { method: 'PUT', body: { at, length } }).catch(() => {});
    },
    onEnd() {
      const stage = $('.stage', main);
      $('.after', stage)?.remove();
      stage.insertAdjacentHTML('beforeend', html`<div class="after">
        ${upNext && html`<p>Up next</p><h2>${upNext.title}</h2>`}
        <div class="row">${upNext && html`<a class="btn gold" href="${link(upNext)}">Play it</a>`}
        <button class="btn plain" data-seek="0">Watch again</button></div></div>`);
      if (place < 0 || !upNext) return;
      // Playlists keep rolling on their own unless somebody steps in.
      const label = $('.after p', stage);
      let left = 5;
      const tick = () => {
        if (!label.isConnected) return;
        if (!left) {
          go(link(upNext));
          return;
        }
        label.textContent = `Up next in ${left}`;
        left -= 1;
        setTimeout(tick, 1000);
      };
      tick();
    },
  });
  if (v.position) toast(`Picking up at ${clock(v.position)}`);

  const comment = (c, replies = []) => html`<li>
      <a href="/person/${c.user_id}" tabindex="-1" aria-hidden="true">${face(poster(c))}</a>
      <div><p class="by"><a href="/person/${c.user_id}">${c.user_name}</a><span>${ago(c.created_at)}</span></p>
      <p class="body">${withTimes(c.body)}</p>
      <p class="under"><button class="mini-love" data-heart="${c.id}" aria-pressed="${c.hearted}" aria-label="Love this comment">${icons.heart}${c.hearts > 0 && c.hearts}</button>
        <button class="link" data-reply="${c.id}">Reply</button>
        ${c.canDelete && html`<button class="link" data-comment="${c.id}">Delete</button>`}</p>
      ${replies.length > 0 && html`<ul class="comments">${replies.map((r) => comment(r))}</ul>`}</div></li>`;
  const paintComments = (all) => {
    $('.talk h2', main).textContent = all.length ? `Comments (${all.length})` : 'Comments';
    $('.comments', main).innerHTML = html`${all.filter((c) => !c.parent_id).map((c) => comment(c, all.filter((r) => r.parent_id === c.id)))}
      ${!all.length && html`<li class="quiet">No comments yet. Be the first.</li>`}`;
  };
  const paintButtons = () => {
    const people = v.watchedBy.length;
    const liked = v.likedBy.some((u) => u.id === me.id);
    const like = $('[data-do=like]', main);
    like.setAttribute('aria-pressed', liked);
    $('span', like).textContent = v.likedBy.length ? `Love it (${v.likedBy.length})` : 'Love it';
    const save = $('[data-do=save]', main);
    save.setAttribute('aria-pressed', v.saved);
    $('span', save).textContent = v.saved ? 'Saved' : 'Save';
    $('.seen', main).innerHTML = html`<span class="faces">${v.watchedBy.slice(0, 5).map((u) => face(u, 'tiny'))}</span>
      <span>Watched by ${people}${v.likedBy.length > 0 && `, loved by ${v.likedBy.length}`}. <u>See who</u></span>`;
  };
  const reload = async () => {
    const fresh = await api(`/videos/${id}`);
    paintComments(fresh.comments);
  };
  paintComments(comments);
  paintButtons();

  onForm($('.say', main), async (values) => {
    await api(`/videos/${id}/comments`, { method: 'POST', body: values });
    $('.say', main).reset();
    await reload();
  });
  const actions = {
    async like() {
      const on = !v.likedBy.some((u) => u.id === me.id);
      await api(`/videos/${id}/like`, { method: 'PUT', body: { on } });
      v.likedBy = v.likedBy.filter((u) => u.id !== me.id);
      if (on) v.likedBy.unshift({ ...me, at: new Date() });
      paintButtons();
      if (on) burst($('[data-do=like]', main), 'hearts', 10);
    },
    async save() {
      await api(`/videos/${id}/save`, { method: 'PUT', body: { on: !v.saved } });
      v.saved = !v.saved;
      paintButtons();
      if (v.saved) burst($('[data-do=save]', main), 'coins', 8);
    },
    playlist: () => addToPlaylist(v.id),
    share: () => shareLink(`/watch/${id}`, v.title),
    async who() {
      const dialog = $('#dialog');
      const loved = new Set(v.likedBy.map((u) => u.id));
      // Everybody who loved it has watched it too, so one list covers both.
      dialog.innerHTML = html`<form method="dialog"><h2>Who's watched it</h2><ul class="who-list">${v.watchedBy.map((u) => html`<li>
        ${face(u)}<span><b>${u.id === me.id ? 'You' : u.name}</b><small>Last watched ${ago(u.at)}</small></span>
        ${loved.has(u.id) && html`<span class="loved">${icons.heart}Loved it</span>`}</li>`)}</ul>
        <div class="row end"><button class="btn gold">Close</button></div></form>`;
      dialog.onclose = null;
      dialog.showModal();
    },
    async edit() {
      const values = await ask({
        title: 'Edit video', yes: 'Save changes',
        fields: html`<label>Title<input name="title" required maxlength="150" value="${v.title}"></label>
          <label>Description<textarea name="description" rows="6" maxlength="5000">${v.description}</textarea></label>`,
      });
      if (!values) return;
      await api(`/videos/${id}`, { method: 'PATCH', body: values });
      refresh();
    },
    async remove() {
      const sure = await ask({
        title: 'Remove this video?', yes: 'Remove it', danger: true,
        note: v.source === 'sync'
          ? 'It comes off this site for everybody but stays on YouTube. Its owner can share it again from their settings.'
          : 'It comes off this site for everybody. It stays on YouTube.',
      });
      if (!sure) return;
      await api(`/videos/${id}`, { method: 'DELETE' });
      toast('Video removed');
      go('/', true);
    },
  };
  const onComment = {
    async comment(button) {
      await api(`/comments/${button.dataset.comment}`, { method: 'DELETE' });
      await reload();
    },
    async heart(button) {
      const on = button.getAttribute('aria-pressed') !== 'true';
      await api(`/comments/${button.dataset.heart}/like`, { method: 'PUT', body: { on } });
      if (on) burst(button, 'hearts', 5);
      await reload();
    },
    async reply(button) {
      const spot = button.closest('div');
      $('.reply', main)?.remove();
      spot.insertAdjacentHTML('beforeend', html`<form class="say reply"><textarea name="body" required maxlength="2000" rows="1" placeholder="Write a reply" aria-label="Your reply"></textarea><button class="btn gold small">Reply</button></form>`);
      const form = $('.reply', spot);
      $('textarea', form).focus();
      onForm(form, async (values) => {
        await api(`/videos/${id}/comments`, { method: 'POST', body: { ...values, parent: button.dataset.reply } });
        await reload();
      });
    },
    async seek(button) {
      $('.after', main)?.remove();
      player.seek(Number(button.dataset.seek));
      $('.stage', main).scrollIntoView({ block: 'nearest', behavior: still() ? 'auto' : 'smooth' });
    },
  };
  $('.watch', main).addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button || button.closest('.say')) return;
    const [kind] = Object.keys(button.dataset);
    attempt(button, () => (kind === 'do' ? actions[button.dataset.do]() : onComment[kind]?.(button)));
  });
}

async function post(main, _, params) {
  document.title = 'Post a video';
  const { channels, youtubeReady } = await api('/me');
  const mine = await Promise.all(channels.map((c) => api(`/channels/${c.id}`)));
  main.innerHTML = html`<div class="narrow"><h1 class="title">Post a video</h1>
    <form class="sheet" id="find">
      <h2>Paste a YouTube link</h2>
      <div class="paste"><input name="url" required inputmode="url" autocomplete="off" placeholder="https://youtu.be/..." aria-label="YouTube link">
        <button class="btn gold">Find it</button></div>
      <small>Any public or unlisted video works, even somebody else's.</small>
      <p class="problem" role="alert"></p>
    </form><div id="found"></div>
    ${mine.map(() => html`<section class="sheet mine-too"></section>`)}
    ${!mine.length && youtubeReady && html`<section class="sheet"><h2>Pick from your own videos</h2>
      <p>Link your YouTube and your videos get listed right here, so you can share them with one tap.</p>
      <a class="btn gold" href="/auth/youtube" data-real>Link my YouTube</a></section>`}
    ${mine.length > 0 && html`<div class="finish"><b id="count"></b><a class="btn gold" href="/">Done</a></div>`}</div>`;
  const sharing = [];
  main.querySelectorAll('.mine-too').forEach((box, i) => {
    const { channel: c, videos } = mine[i];
    picker(box, { channel: c, videos, heading: mine.length > 1 ? `Pick from ${c.title}` : 'Pick from your videos' }, (on) => {
      sharing[i] = on;
      const total = mine.reduce((sum, m) => sum + m.videos.length, 0);
      $('#count', main).textContent = total ? `Sharing ${sharing.reduce((sum, n) => sum + n, 0)} of ${total}` : '';
    });
    box.insertAdjacentHTML('beforeend', html`<p class="quiet note">${AUTO[c.autoShare]}. <a href="/channel/${c.id}">Change that</a></p>`);
  });
  channelButtons(main);
  // Links shared from the YouTube app land here already filled in.
  const shared = /https?:\/\/\S+/.exec(['url', 'text', 'title'].map((key) => params.get(key) ?? '').join(' '))?.[0];
  onForm($('#find', main), async ({ url }) => {
    $('#found', main).innerHTML = '';
    const info = await api('/videos/lookup', { method: 'POST', body: { url } });
    $('#found', main).innerHTML = html`<form class="sheet pop" id="share">
      <img class="preview" src="${info.thumb}" alt="">
      <label>Title<input name="title" required maxlength="150" value="${info.title}"></label>
      <label>Description<textarea name="description" rows="5" maxlength="5000" placeholder="Optional">${info.description}</textarea></label>
      <p class="problem" role="alert"></p>
      <button class="btn gold">Share with the family</button></form>`;
    onForm($('#share', main), async (values) => {
      const { id } = await api('/videos', { method: 'POST', body: { ...values, url } });
      toast('Posted!');
      burst($('#share .btn', main), 'coins', 22);
      go(`/watch/${id}`);
    });
  });
  if (shared) {
    $('#find', main).url.value = shared;
    $('#find', main).dispatchEvent(new Event('submit', { cancelable: true }));
  }
}

// Editing your own profile, with a live look at how it'll appear to everybody.
function profileForm(form, { save, done }) {
  form.innerHTML = html`<div class="look"></div>
    <label>Name<input name="name" required maxlength="40" autocomplete="name" placeholder="What the family calls you" value="${unnamed() ? '' : me.name}"></label>
    <label>About you<textarea name="bio" rows="2" maxlength="300" placeholder="Optional">${me.bio}</textarea></label>
    <fieldset><legend>Color</legend><div class="row">${me.colors.map((c, i) => html`
      <label class="swatch" style="background:${c}"><input type="radio" name="color" value="${c}" aria-label="Color ${i + 1}" ${c === me.color ? 'checked' : ''}></label>`)}</div></fieldset>
    <p class="problem" role="alert"></p>
    <button class="btn gold">${save}</button>`;
  const look = $('.look', form);
  const paint = () => {
    const now = { ...me, name: form.elements.name.value.trim() || '?', color: form.elements.color.value || me.color };
    look.innerHTML = html`${banner(now)}${face(now, 'huge')}
      <div class="row">
        <button type="button" class="btn plain small" data-pick="avatar">${me.avatar ? 'Change photo' : 'Add a photo'}</button>
        ${me.avatar && html`<button type="button" class="link" data-drop="avatar">Remove photo</button>`}
        <button type="button" class="btn plain small" data-pick="banner">${me.banner ? 'Change banner' : 'Add a banner'}</button>
        ${me.banner && html`<button type="button" class="link" data-drop="banner">Remove banner</button>`}
      </div>`;
  };
  paint();
  form.addEventListener('input', (event) => {
    // Only the letter and color show in the preview. No need to redraw for the rest.
    if (['name', 'color'].includes(event.target.name)) paint();
  });
  look.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    const { pick, drop } = button.dataset;
    attempt(button, async () => {
      if (pick) {
        const photo = await pickPhoto(pick);
        if (!photo) return;
        button.textContent = 'Saving...';
        try {
          me = { ...me, ...await api(`/me/photo/${pick}`, { method: 'PUT', body: photo }) };
        } finally {
          paint();
        }
      } else {
        me = { ...me, ...await api(`/me/photo/${drop}`, { method: 'DELETE' }) };
        paint();
      }
      paintMe();
      if (pick) burst($(pick === 'avatar' ? '.face' : '.banner', look), 'coins', 12);
    });
  });
  onForm(form, async (values) => {
    me = { ...me, ...await api('/me', { method: 'PATCH', body: values }) };
    paintMe();
    done();
  });
}

function welcome(main) {
  document.title = 'Make it yours';
  main.innerHTML = html`<div class="narrow"><h1 class="title">Make it yours</h1>
    <p class="intro">This is how the family will see you. You can change it any time by tapping your circle in the top corner.</p>
    <form class="sheet" id="profile"></form>
    ${!unnamed() && html`<p><a href="/">Skip for now</a></p>`}</div>`;
  profileForm($('#profile', main), { save: 'Looks good', done: () => go('/', true) });
}

async function signOut() {
  await api('/logout', { method: 'POST' });
  me = null;
  go('/login');
}

function editProfile(main) {
  document.title = 'Edit profile';
  main.innerHTML = html`<div class="narrow"><h1 class="title">Edit profile</h1><form class="sheet" id="profile"></form></div>`;
  profileForm($('#profile', main), {
    save: 'Save profile',
    done() {
      toast('Profile saved');
      go(`/person/${me.id}`, true);
    },
  });
}

async function settings(main, _, params) {
  document.title = 'Settings';
  me = await api('/me');
  paintMe();
  const result = params.get('youtube');
  main.innerHTML = html`<div class="narrow"><div class="row spread"><h1 class="title">Settings</h1>
      <button class="btn plain" id="out">Sign out</button></div>
    <section class="sheet" id="youtube">
      <h2>YouTube</h2>
      ${result && result !== 'off' && html`<p class="problem">${result}</p>`}
      <p>Link your YouTube to share your videos here. You pick which ones, and whether new ones get shared on their own. This site can only look, it can't change anything on your YouTube.</p>
      ${me.channels.map((c) => channelRow(c))}
      ${me.youtubeReady
        ? html`<p><a class="btn ${me.channels.length ? 'plain' : 'gold'}" href="/auth/youtube" data-real>${me.channels.length ? 'Link another or link again' : 'Link my YouTube'}</a></p>`
        : html`<p class="quiet">Linking isn't switched on yet. The site admin has to add the Google keys first.</p>`}
    </section>
    <section class="sheet" id="install"></section>
    <form class="sheet" id="password">
      <h2>Change password</h2>
      <input type="hidden" autocomplete="username" value="${me.email}">
      <label>Current password<input name="current" type="password" required autocomplete="current-password"></label>
      <label>New password<input name="next" type="password" required minlength="8" autocomplete="new-password">
        <small>The site admin can see this one, so don't use it anywhere else.</small></label>
      <p class="problem" role="alert"></p>
      <button class="btn gold">Change password</button>
    </form></div>`;
  installBox($('#install', main));
  channelButtons(main);
  onForm($('#password', main), async (values) => {
    await api('/me/password', { method: 'POST', body: values });
    $('#password', main).reset();
    toast('Password changed');
  });
  $('#out', main).onclick = (event) => attempt(event.currentTarget, signOut);
}

const channelRow = (c) => html`<div class="line"><div><b>${c.title}</b>${c.user_name && html` <span class="quiet">(${c.user_name})</span>`}<br>
  <small class="${c.last_error ? 'bad' : ''}">${c.last_error ?? (c.last_sync ? `Checked ${ago(c.last_sync)}` : 'Not checked yet')}</small>
  ${'total' in c && html`<br><small>Sharing ${c.shared} of ${plural(c.total, 'video')}. ${AUTO[c.auto_share]}.</small>`}</div>
  <div class="row">${'total' in c && html`<a class="btn gold small" href="/channel/${c.id}">Pick videos</a>`}<button type="button" class="btn plain small" data-sync="${c.id}">Check now</button>
  <button type="button" class="btn plain small" data-unlink="${c.id}">Unlink</button></div></div>`;

function channelButtons(main) {
  main.querySelectorAll('[data-sync]').forEach((b) => {
    b.onclick = () => attempt(b, async () => {
      await api(`/channels/${b.dataset.sync}/sync`, { method: 'POST' });
      toast('All caught up');
      refresh();
    });
  });
  main.querySelectorAll('[data-unlink]').forEach((b) => {
    b.onclick = () => attempt(b, async () => {
      const sure = await ask({
        title: 'Unlink this YouTube?', yes: 'Unlink it', danger: true,
        note: 'Videos already here stay, but new ones won\'t show up on their own anymore.',
      });
      if (!sure) return;
      await api(`/channels/${b.dataset.unlink}`, { method: 'DELETE' });
      history.replaceState(null, '', location.pathname);
      refresh();
    });
  });
}

const AUTO = {
  none: 'New ones wait for you to pick them',
  unlisted: 'New unlisted ones get shared on their own',
  all: 'New ones get shared on their own',
};

// A YouTube account's videos, each with a switch for sharing it.
function picker(box, { channel: c, videos, heading }, onCount) {
  const both = new Set(videos.map((v) => v.privacy)).size > 1;
  box.innerHTML = html`<div class="row spread"><h2>${heading}</h2><button type="button" class="btn plain small" data-sync="${c.id}">Check for new ones</button></div>
    ${videos.length ? html`<p>The family can only see the ones you turn on. Changes save right away.</p>
      ${both && html`<div class="row kinds">${[['', 'All'], ['unlisted', 'Unlisted'], ['public', 'Public']].map(([kind, name]) => html`
        <button class="btn plain small toggle" data-kind="${kind}" aria-pressed="${!kind}">${name}</button>`)}</div>`}
      ${videos.length > 8 && html`<input type="search" class="narrow-down" placeholder="Find one of your videos" aria-label="Find one of your videos">`}
      <div class="row bulk"><button class="btn plain small" data-all="on">Share all</button><button class="btn plain small" data-all="off">Share none</button></div>
      <div class="choices">${videos.map((v) => html`<label class="choice" data-video="${v.id}" data-privacy="${v.privacy}">${thumb(v)}
        <span><b>${v.title}</b><small>${v.privacy === 'public' ? 'Public' : 'Unlisted'}, ${day(v.posted_at)}</small></span>
        <input class="switch" type="checkbox" role="switch" ${v.shared ? 'checked' : ''} aria-label="Share ${v.title}"></label>`)}</div>`
    : html`<p class="quiet">No videos to share on this YouTube yet. When you upload one, it'll be listed here.</p>`}
    <p class="quiet note">Missing one? Private videos can't play for anybody else, so they're left out. Change it to Unlisted on YouTube and it'll show up here.</p>`;
  if (!videos.length) {
    onCount(0);
    return;
  }

  const rows = [...box.querySelectorAll('[data-video]')];
  const flip = (row) => $('input', row);
  const count = () => onCount(rows.filter((r) => flip(r).checked).length);
  const save = async (changed, on) => {
    changed.forEach((r) => { flip(r).checked = on; flip(r).disabled = true; });
    count();
    try {
      await api(`/channels/${c.id}/videos`, { method: 'PUT', body: { ids: changed.map((r) => Number(r.dataset.video)), shared: on } });
    } catch (err) {
      changed.forEach((r) => { flip(r).checked = !on; });
      toast(err.message);
    }
    changed.forEach((r) => { flip(r).disabled = false; });
    count();
  };
  count();
  $('.choices', box).addEventListener('change', ({ target }) => save([target.closest('[data-video]')], target.checked));
  box.querySelectorAll('[data-all]').forEach((b) => {
    const on = b.dataset.all === 'on';
    // With the list narrowed down, this only touches the ones showing.
    b.onclick = () => attempt(b, async () => {
      const changed = rows.filter((r) => !r.hidden && flip(r).checked !== on);
      if (changed.length) await save(changed, on);
    });
  });
  let kind = '';
  const narrow = () => {
    const typed = $('.narrow-down', box)?.value.trim().toLowerCase() ?? '';
    rows.forEach((r) => {
      const title = $('b', r).textContent.toLowerCase();
      r.hidden = Boolean(kind && r.dataset.privacy !== kind) || !typed.split(/\s+/).every((w) => title.includes(w));
    });
    const some = typed || kind;
    $('[data-all=on]', box).textContent = some ? 'Share these' : 'Share all';
    $('[data-all=off]', box).textContent = some ? 'Don\'t share these' : 'Share none';
  };
  $('.narrow-down', box)?.addEventListener('input', narrow);
  const kinds = [...box.querySelectorAll('[data-kind]')];
  kinds.forEach((b) => {
    b.onclick = () => {
      kind = b.dataset.kind;
      kinds.forEach((k) => k.setAttribute('aria-pressed', k === b));
      narrow();
    };
  });
}

// Choosing which of your own YouTube videos the family gets to see.
async function channel(main, id, params) {
  document.title = 'Pick videos';
  const { channel: c, videos } = await api(`/channels/${id}`);
  const auto = (mode, title, note) => html`<label class="choice"><input type="radio" name="auto" value="${mode}" ${c.autoShare === mode ? 'checked' : ''}>
    <span><b>${title}</b><small>${note}</small></span></label>`;
  main.innerHTML = html`<div class="narrow"><h1 class="title">Pick what to share</h1>
    <section class="sheet">
      ${params.get('linked') && html`<p class="good">${c.title} is linked!</p>`}
      ${c.lastError && html`<p class="problem">${c.lastError}</p>`}
      <h2>When you upload something new</h2>
      <div id="auto" role="radiogroup" aria-label="When you upload something new">
        ${auto('none', 'Let me pick', 'It waits on this page until you turn it on.')}
        ${auto('unlisted', 'Share unlisted videos automatically', 'Public ones still wait for you to pick.')}
        ${auto('all', 'Share everything automatically', 'Both unlisted and public videos.')}
      </div>
    </section>
    <section class="sheet" id="picker"></section>
    <div class="finish"><b id="count"></b><a class="btn gold" href="/">Done</a></div></div>`;
  picker($('#picker', main), { channel: c, videos, heading: 'Your videos' }, (on) => {
    $('#count', main).textContent = videos.length ? `Sharing ${on} of ${videos.length}` : '';
  });
  channelButtons(main);

  let mode = c.autoShare;
  $('#auto', main).onchange = async ({ target }) => {
    try {
      await api(`/channels/${id}/auto`, { method: 'PUT', body: { mode: target.value } });
      mode = target.value;
      toast(AUTO[mode]);
    } catch (err) {
      $(`#auto [value=${mode}]`, main).checked = true;
      toast(err.message);
    }
  };
}

async function admin(main) {
  document.title = 'Admin';
  const data = await api('/admin');
  main.innerHTML = html`<h1 class="title">Admin</h1>
    <form class="sheet" id="family">
      <h2>Family password</h2>
      <p>Everybody needs this to sign in or make an account.</p>
      <label>Family password<input name="password" required minlength="6" maxlength="200" autocomplete="off" spellcheck="false" value="${data.family}"></label>
      <label class="check"><input type="checkbox" name="signOut" value="1"> Sign everybody else out so they have to use the new one</label>
      <p class="problem" role="alert"></p>
      <button class="btn gold">Save family password</button>
    </form>
    <section class="sheet"><h2>Accounts</h2>
      <div class="scroll"><table><thead><tr><th>Name</th><th>Email</th><th>Password</th><th>Videos</th><th>Last here</th><th></th></tr></thead>
      <tbody>${data.users.map((u) => html`<tr class="${u.banned ? 'banned' : ''}">
        <td data-label="Name"><a href="/person/${u.id}">${u.name}</a>${u.banned && html` <b class="tag">Banned</b>`}</td>
        <td data-label="Email">${u.email}</td>
        <td data-label="Password"><button class="link" data-act="show" data-id="${u.id}">Show</button></td>
        <td data-label="Videos">${u.videos}</td>
        <td data-label="Last here">${u.last_seen ? ago(u.last_seen) : 'Never'}</td>
        <td>${u.admin ? html`<span class="quiet">That's you</span>` : html`<div class="row">
          <button class="btn plain small" data-act="reset" data-id="${u.id}">New password</button>
          <button class="btn plain small" data-act="ban" data-id="${u.id}">${u.banned ? 'Unban' : 'Ban'}</button>
          <button class="btn plain small" data-act="delete" data-id="${u.id}">Delete</button></div>`}</td></tr>`)}</tbody></table></div>
    </section>
    <section class="sheet"><h2>Banned emails</h2>
      <p>These can't sign in or make an account.</p>
      ${data.blocked.map((b) => html`<div class="line"><span>${b.email}</span><button class="btn plain small" data-act="allow" data-email="${b.email}">Unban</button></div>`)}
      <form id="block"><label>Ban an email<input name="email" type="email" required autocomplete="off"></label>
        <p class="problem" role="alert"></p><button class="btn plain">Ban it</button></form>
    </section>
    <section class="sheet"><h2>Linked YouTube accounts</h2>
      ${data.channels.map(channelRow)}
      ${!data.channels.length && html`<p class="quiet">Nobody has linked one yet. Each person links their own in their settings.</p>`}
    </section>`;
  channelButtons(main);
  onForm($('#family', main), async (values) => {
    await api('/admin/family', { method: 'PUT', body: values });
    toast('Family password saved');
  });
  onForm($('#block', main), async ({ email }) => {
    await api('/admin/banned', { method: 'PUT', body: { email, on: true } });
    refresh();
  });
  const actions = {
    async show(user, button) {
      const { password } = await api(`/admin/users/${user.id}/password`);
      const cell = button.parentElement;
      cell.innerHTML = html`<code>${password}</code> <button class="link">Hide</button>`;
      $('button', cell).onclick = () => cell.replaceChildren(button);
    },
    async reset(user) {
      const values = await ask({
        title: `New password for ${user.name}`, yes: 'Set password',
        note: 'They get signed out and use this one next time.',
        fields: html`<label>New password<input name="password" required minlength="8" autocomplete="off"></label>`,
      });
      if (!values) return;
      await api(`/admin/users/${user.id}/password`, { method: 'PUT', body: values });
      toast('Password set');
      refresh();
    },
    async ban(user) {
      if (!user.banned && !await ask({
        title: `Ban ${user.name}?`, yes: 'Ban them', danger: true,
        note: 'They get signed out right away and can\'t come back. Their videos and comments stay.',
      })) return;
      await api('/admin/banned', { method: 'PUT', body: { email: user.email, on: !user.banned } });
      refresh();
    },
    async delete(user) {
      const values = await ask({
        title: `Delete ${user.name}?`, yes: 'Delete account', danger: true,
        note: 'Their account, posted videos and comments are gone for good. Nothing on YouTube is touched.',
        fields: html`<label class="check"><input type="checkbox" name="ban" value="1"> Also ban ${user.email} from joining again</label>`,
      });
      if (!values) return;
      await api(`/admin/users/${user.id}`, { method: 'DELETE', body: values });
      toast('Account deleted');
      refresh();
    },
    async allow(_, button) {
      await api('/admin/banned', { method: 'PUT', body: { email: button.dataset.email, on: false } });
      refresh();
    },
  };
  main.querySelectorAll('[data-act]').forEach((b) => {
    const user = data.users.find((u) => u.id === Number(b.dataset.id));
    b.onclick = () => attempt(b, () => actions[b.dataset.act](user, b));
  });
}

// Moving between pages without reloading

const routes = [
  [/^\/$/, home], [/^\/watch\/(\d+)$/, watch], [/^\/people$/, people], [/^\/person\/(\d+)$/, person],
  [/^\/search$/, search], [/^\/saved$/, saved], [/^\/library$/, library],
  [/^\/history$/, watched], [/^\/playlist\/(\d+)$/, playlist], [/^\/notices$/, notices], [/^\/post$/, post], [/^\/settings$/, settings], [/^\/profile$/, editProfile], [/^\/welcome$/, welcome], [/^\/channel\/(\d+)$/, channel], [/^\/admin$/, admin],
];

let turn = 0;
let shown = null; // the address of the page on screen
let first = true;

// how: 'go' for a new page, 'back' for the back button, 'refresh' to redraw in place.
async function route(how = 'go', y = 0) {
  const { pathname, search: query } = location;
  const mine = ++turn;
  if (!me) {
    shown = null;
    door(pathname === '/join');
    return;
  }
  if (pathname === '/login' || pathname === '/join' || (first && pathname === '/' && unnamed())) {
    first = false;
    go(unnamed() ? '/welcome' : '/', true);
    return;
  }
  first = false;
  const from = shown;
  // Coming in from the sign in page, the header arrives along with the first page.
  const entering = !$('.top');
  if (!entering) markTab(pathname);

  const page = document.createElement('div');
  page.className = `page ${how === 'go' ? '' : 'calm'}`;
  // The old page stays up while the new one loads. The chest only shows if it's slow.
  const slow = how !== 'refresh' && setTimeout(() => {
    if (mine !== turn) return;
    if (!entering) $('main').innerHTML = loader();
    else if (!$('.loading')) root.innerHTML = loader();
    scrollTo(0, 0);
  }, 250);

  document.title = 'Treasure Chest';
  const found = routes.map(([pattern, view]) => [pattern.exec(pathname), view]).find(([m]) => m);
  const search = $('.search input');
  if (search && how !== 'refresh') search.value = '';
  try {
    if (!found || (found[1] === admin && !me.admin)) throw new Error('There\'s nothing at this address.');
    await found[1](page, found[0][1], new URLSearchParams(query));
  } catch (err) {
    if (mine !== turn || !me) return;
    if (how === 'refresh') {
      toast(err.message);
      return;
    }
    page.innerHTML = empty('Hmm', err.message, html`<a class="btn gold" href="${err.offline ? pathname + query : '/'}">${
      err.offline ? 'Try again' : 'Back to the videos'}</a>`);
  } finally {
    clearTimeout(slow);
  }
  if (mine !== turn) return;
  shown = pathname;
  const put = () => {
    const main = shell();
    markTab(pathname);
    if (pathname === '/search') $('.search input').value = new URLSearchParams(query).get('q');
    main.replaceChildren(page);
    if (how !== 'refresh') scrollTo(0, y);
  };
  countNotices(pathname === '/notices' || from === null);
  if (how === 'refresh') put();
  else await swapPage(put, { from, to: pathname, page, how });
}
const refresh = () => route('refresh');

const TABS = { saved: '/library', history: '/library', playlist: '/library', person: '/people' };
function markTab(pathname) {
  const own = ['/settings', '/profile', `/person/${me.id}`].includes(pathname);
  const tab = own ? '' : TABS[pathname.split('/')[1]] ?? pathname;
  $('.me')?.classList.toggle('here', own);
  document.querySelectorAll('.top nav a').forEach((a) => {
    if (a.getAttribute('href') === tab) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
}

function go(path, replace = false) {
  // Remember how far down we were, so going back lands in the same spot.
  if (!replace) history.replaceState({ y: scrollY }, '');
  history[replace ? 'replaceState' : 'pushState'](null, '', path);
  route('go');
}

history.scrollRestoration = 'manual';
document.addEventListener('click', (event) => {
  const a = event.target.closest('a[href^="/"]');
  if (!a || 'real' in a.dataset || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey) return;
  event.preventDefault();
  const path = a.getAttribute('href');
  $('main')?.focus({ preventScroll: true });
  if (path === location.pathname + location.search && !$('.empty', root)) {
    scrollTo({ top: 0, behavior: still() ? 'auto' : 'smooth' });
    refresh();
    return;
  }
  go(path);
});
addEventListener('popstate', (event) => route('back', event.state?.y ?? 0));

// Pull down to check for new videos. The further you pull, the more the lid opens.
{
  const pull = $('#pull');
  pull.innerHTML = chest();
  let startY = null;
  let open = 0;
  const place = (amount) => {
    open = amount;
    pull.style.setProperty('--open', amount);
    pull.style.transform = `translate(-50%, ${amount * 110 - 100}px)`;
  };
  addEventListener('touchstart', (event) => {
    const busy = !me || !$('.page :is(.card, .person, .empty)') || $('#dialog').open || pull.classList.contains('on');
    startY = busy || scrollY > 0 || event.touches.length > 1 || event.target.closest('input, textarea') ? null : event.touches[0].clientY;
  }, { passive: true });
  addEventListener('touchmove', (event) => {
    if (startY === null) return;
    if (scrollY > 0) startY = null;
    const far = startY === null ? 0 : event.touches[0].clientY - startY - 12;
    pull.classList.toggle('held', far > 0);
    place(Math.max(0, Math.min(1, far / 150)));
  }, { passive: true });
  const letGo = async (event) => {
    if (startY === null) return;
    startY = null;
    pull.classList.remove('held');
    if (open === 1 && event.type === 'touchend') {
      pull.classList.add('on');
      await refresh();
      pull.classList.remove('on');
    }
    place(0);
  };
  addEventListener('touchend', letGo);
  addEventListener('touchcancel', letGo);
}

async function start() {
  root.innerHTML = loader('Opening the chest');
  // On a free server the first visit in a while has to wait for it to start up.
  const waking = setTimeout(() => {
    const note = $('.loading p');
    if (note) note.textContent = 'Waking up the site. This can take a minute.';
  }, 5000);
  try {
    me = await api('/me');
  } catch (err) {
    if (err.status !== 401) {
      root.innerHTML = empty('Can\'t get to the chest', 'You might be offline, or the site is still waking up.',
        html`<button class="btn gold">Try again</button>`);
      $('.empty button').onclick = start;
      return;
    }
  } finally {
    clearTimeout(waking);
  }
  route();
}
start();
