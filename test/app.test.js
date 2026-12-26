import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { makeVault } from '../src/secrets.js';
import { SCHEMA, openDb } from '../src/db.js';
import { makeYouTube, parseDuration, parseVideoId } from '../src/youtube.js';
import { makeApp, prepare } from '../src/app.js';

const FAMILY = 'shared-word';
const realFetch = globalThis.fetch;
let server;
let base;
let db;
let vault;
let settings;

// A pretend YouTube. Tests change `yt` to change what's on Dad's channel.
const yt = { videos: [], fail: null };
const ytVideo = (id, title, privacyStatus = 'unlisted', embeddable = true) => ({
  id,
  snippet: { title, description: `About ${title}`, publishedAt: '2026-01-02T03:04:05Z', thumbnails: {} },
  contentDetails: { duration: 'PT1M5S' },
  status: { privacyStatus, embeddable },
});
const json = (data, status = 200) => new Response(JSON.stringify(data), { status });
globalThis.fetch = async (input, options) => {
  const url = new URL(input);
  if (url.hostname === 'localhost') return realFetch(input, options);
  if (url.pathname === '/token') {
    if (yt.fail) return json({ error: yt.fail }, 400);
    return json({ access_token: 'a', refresh_token: 'r', scope: 'https://www.googleapis.com/auth/youtube.readonly' });
  }
  if (url.pathname === '/revoke') return json({});
  if (url.pathname === '/oembed') return json({ title: 'From oembed' });
  if (url.pathname.endsWith('/channels')) {
    if (yt.apiFail) return json({ error: { message: 'no', errors: [{ reason: yt.apiFail }] } }, 403);
    return json({ items: [{ id: 'UCdad', snippet: { title: 'Dad TV' }, contentDetails: { relatedPlaylists: { uploads: 'UUdad' } } }] });
  }
  if (url.pathname.endsWith('/playlistItems')) {
    const start = Number(url.searchParams.get('pageToken') || 0);
    const page = yt.videos.slice(start, start + 50);
    return json({
      items: page.map((v) => ({ contentDetails: { videoId: v.id } })),
      nextPageToken: start + 50 < yt.videos.length ? String(start + 50) : undefined,
    });
  }
  if (url.pathname.endsWith('/videos')) {
    const ids = url.searchParams.get('id').split(',');
    return json({ items: yt.videos.filter((v) => ids.includes(v.id)) });
  }
  throw new Error(`Unexpected request to ${url}`);
};

function client() {
  const jar = new Map();
  const call = async (path, { method = 'GET', body, headers = {} } = {}) => {
    const res = await fetch(base + path, {
      method,
      redirect: 'manual',
      headers: {
        cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
        ...(method === 'GET' ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
    for (const line of res.headers.getSetCookie()) {
      const [, key, value] = /^([^=]+)=([^;]*)/.exec(line);
      jar.set(key, value);
    }
    const type = res.headers.get('content-type') ?? '';
    return { status: res.status, headers: res.headers, data: type.includes('json') ? await res.json() : await res.text() };
  };
  return Object.assign(call, {
    cookie: () => [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
    post: (path, body) => call(path, { method: 'POST', body }),
    put: (path, body) => call(path, { method: 'PUT', body }),
    del: (path, body) => call(path, { method: 'DELETE', body }),
  });
}

async function join(name) {
  const c = client();
  const res = await c.post('/api/signup', {
    name, email: `${name}@example.com`, password: `${name}-password`, family: FAMILY,
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  c.id = res.data.id;
  return c;
}
async function admin() {
  const c = client();
  const res = await c.post('/api/login', { email: 'Boss@Example.com', password: 'boss-password', family: FAMILY });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.admin, true);
  return c;
}
async function linkYouTube(c) {
  const start = await c('/auth/youtube');
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  return (await c(`/auth/youtube/callback?code=x&state=${state}`)).headers.get('location');
}

before(async () => {
  db = await openDb(process.env.TEST_DATABASE_URL);
  vault = makeVault('test');
  settings = { db, vault, adminEmail: 'boss@example.com', adminPassword: 'boss-password', familyPassword: FAMILY };
  await prepare(settings);
  const youtube = makeYouTube({ db, vault, clientId: 'id', clientSecret: 'secret', redirectUri: 'http://x/cb' });
  const app = makeApp({ db, vault, youtube, adminEmail: 'boss@example.com', secure: false });
  await new Promise((done) => { server = app.listen(0, done); });
  base = `http://localhost:${server.address().port}`;
});
after(() => server.close());

test('reads every kind of YouTube link', () => {
  const id = 'dQw4w9WgXcQ';
  for (const link of [id, `https://youtu.be/${id}?si=abc`, `youtube.com/watch?v=${id}&t=3`, `https://m.youtube.com/watch?v=${id}`,
    `https://www.youtube.com/shorts/${id}`, `https://www.youtube.com/live/${id}`, `https://www.youtube.com/embed/${id}`]) {
    assert.equal(parseVideoId(link), id, link);
  }
  for (const link of ['', 'hello', `https://evil.com/watch?v=${id}`, 'https://youtu.be/short', 'javascript:alert(1)']) {
    assert.equal(parseVideoId(link), null, link);
  }
  assert.equal(parseDuration('PT1H2M3S'), 3723);
  assert.equal(parseDuration('P0D'), null);
});

test('nothing is visible without signing in', async () => {
  const c = client();
  for (const path of ['/api/videos', '/api/people', '/api/me', '/api/admin', '/api/search?q=a']) {
    assert.equal((await c(path)).status, 401, path);
  }
});

test('the privacy page is open to everybody', async () => {
  const res = await fetch(`${base}/privacy`);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Limited Use/);
});

test('signing in needs all three things', async () => {
  await join('triple');
  const good = { email: 'triple@example.com', password: 'triple-password', family: FAMILY };
  const c = client();
  assert.equal((await c.post('/api/login', { ...good, password: 'nope' })).status, 401);
  assert.equal((await c.post('/api/login', { ...good, family: 'nope' })).status, 401);
  assert.equal((await c.post('/api/login', { ...good, email: 'other@example.com' })).status, 401);
  assert.equal((await c.post('/api/login', good)).status, 200);
  assert.equal((await c.post('/api/logout')).status, 200);
  assert.equal((await c('/api/me')).status, 401);
});

test('joining needs the family password, and nobody can take the admin email', async () => {
  const c = client();
  const form = { name: 'X', email: 'boss@example.com', password: 'long-enough', family: 'wrong' };
  assert.equal((await c.post('/api/signup', form)).status, 401);
  assert.equal((await c.post('/api/signup', { ...form, family: FAMILY })).status, 409);
});

test('wrong guesses get locked out', async () => {
  const c = client();
  let last;
  for (let i = 0; i < 11; i++) last = await c.post('/api/login', { email: 'guess@example.com', password: 'x', family: 'x' });
  assert.equal(last.status, 429);
});

test('other websites can\'t make changes', async () => {
  const c = await join('origin');
  const res = await c('/api/logout', { method: 'POST', headers: { origin: 'https://evil.example' } });
  assert.equal(res.status, 403);
});

test('linked account shares unlisted videos and keeps up with YouTube', async () => {
  const dad = await join('dad');
  yt.videos = [
    ytVideo('unlisted001', 'Fishing trip'), ytVideo('private0001', 'Secret', 'private'), ytVideo('public00001', 'Open', 'public'),
    ...Array.from({ length: 60 }, (_, i) => ytVideo(`filler${String(i).padStart(5, '0')}`, `Filler ${i}`)),
  ];
  const landed = await linkYouTube(dad);
  assert.match(landed, /^\/channel\/\d+\?linked=1$/);
  // Nothing is shared until Dad says so.
  const count = async () => (await dad(`/api/people/${dad.id}`)).data.person.videos;
  assert.equal(await count(), 0);
  const route = `/api/channels/${/\d+/.exec(landed)[0]}`;
  const all = (await dad(route)).data;
  assert.equal(all.channel.autoShare, 'none');
  assert.equal(all.videos.length, 62);
  assert.ok(all.videos.every((v) => !v.shared));
  await dad.put(`${route}/videos`, { ids: all.videos.filter((v) => v.privacy === 'unlisted').map((v) => v.id), shared: true });
  await dad.put(`${route}/auto`, { mode: 'unlisted' });
  assert.equal(await count(), 61);
  const find = async (q) => (await dad(`/api/search?q=${q}`)).data.videos;
  assert.equal((await find('secret')).length, 0);
  assert.equal((await find('open')).length, 0);
  const [trip] = await find('fishing%20dad');
  assert.equal(trip.description, 'About Fishing trip');
  assert.equal(trip.duration, 65);

  const [channel] = (await dad('/api/me')).data.channels;
  const sync = () => dad.post(`/api/channels/${channel.id}/sync`);

  yt.videos[0] = ytVideo('unlisted001', 'Big fishing trip');
  yt.videos.push(ytVideo('later000001', 'Posted later'));
  assert.equal((await sync()).status, 200);
  assert.equal((await find('big'))[0].id, trip.id);
  assert.equal((await find('later')).length, 1);

  yt.videos[0] = ytVideo('unlisted001', 'Big fishing trip', 'private');
  yt.videos.pop();
  await sync();
  assert.equal((await find('fishing')).length, 0);
  assert.equal((await find('later')).length, 0);

  // Taken off the site by Dad: a sync must not bring it back.
  yt.videos[0] = ytVideo('unlisted001', 'Big fishing trip');
  await sync();
  assert.equal((await dad.del(`/api/videos/${trip.id}`)).status, 200);
  await sync();
  assert.equal((await find('fishing')).length, 0);
  const kid = await join('kid');
  assert.equal((await kid.post('/api/videos', { url: 'unlisted001', title: 'x' })).status, 400);
  assert.equal((await dad.post('/api/videos', { url: 'unlisted001', title: 'x' })).data.id, trip.id);

  // Losing access is reported and doesn't wipe anything.
  yt.fail = 'invalid_grant';
  assert.equal((await sync()).status, 502);
  yt.fail = null;
  assert.match((await dad('/api/me')).data.channels[0].last_error, /Link the account again/);
  assert.equal((await find('fishing')).length, 1);

  // Somebody else can't touch Dad's link.
  assert.equal((await kid.del(`/api/channels/${channel.id}`)).status, 404);
  assert.match(decodeURIComponent(await linkYouTube(kid)), /already linked to someone else/);
  assert.equal((await dad.del(`/api/channels/${channel.id}`)).status, 200);
  assert.equal((await find('fishing')).length, 1);
});

test('picking which videos to share', async () => {
  const mom = await join('mom');
  yt.videos = [ytVideo('pick0000001', 'Birthday'), ytVideo('pick0000002', 'Surprise plans')];
  const route = `/api/channels/${/\d+/.exec(await linkYouTube(mom))[0]}`;
  const list = async () => Object.fromEntries((await mom(route)).data.videos.map((v) => [v.title, v]));
  const start = await list();
  await mom.put(`${route}/videos`, { ids: [start.Birthday.id], shared: true });

  const kid = await join('peeker');
  const boss = await admin();
  const titles = async (c) => (await c('/api/search?q=mom')).data.videos.map((v) => v.title);
  assert.deepEqual(await titles(kid), ['Birthday']);
  assert.equal((await kid(`/api/videos/${start['Surprise plans'].id}`)).status, 404);
  // Only Mom can see or change her list.
  for (const c of [kid, boss]) {
    assert.equal((await c(route)).status, 404);
    assert.equal((await c.put(`${route}/auto`, { mode: 'unlisted' })).status, 404);
    assert.equal((await c.put(`${route}/videos`, { ids: [start['Surprise plans'].id], shared: true })).status, 404);
  }

  // With automatic sharing off new videos wait, and her picks survive a sync.
  yt.videos.push(ytVideo('pick0000003', 'Waits'));
  await mom.post(`${route}/sync`);
  assert.deepEqual(await titles(kid), ['Birthday']);
  await mom.put(`${route}/auto`, { mode: 'unlisted' });
  yt.videos.push(ytVideo('pick0000004', 'Right away'));
  await mom.post(`${route}/sync`);
  assert.deepEqual((await titles(kid)).sort(), ['Birthday', 'Right away']);
  const [mine] = (await mom('/api/me')).data.channels;
  assert.deepEqual([mine.shared, mine.total, mine.auto_share], [2, 4, 'unlisted']);

  // Public videos can be picked too, and only share themselves on 'all'.
  yt.videos.push(ytVideo('pick0000005', 'Public one', 'public'), ytVideo('pick0000006', 'No embeds', 'public', false));
  await mom.post(`${route}/sync`);
  assert.equal((await titles(kid)).length, 2);
  const now = await list();
  assert.equal(now['Public one'].privacy, 'public');
  assert.equal(now['No embeds'], undefined);
  await mom.put(`${route}/videos`, { ids: [now['Public one'].id], shared: true });
  assert.ok((await titles(kid)).includes('Public one'));
  await mom.put(`${route}/auto`, { mode: 'all' });
  yt.videos.push(ytVideo('pick0000007', 'Public later', 'public'));
  await mom.post(`${route}/sync`);
  assert.ok((await titles(kid)).includes('Public later'));
  assert.equal((await mom.put(`${route}/auto`, { mode: 'junk' })).status, 400);

  // Ids from somebody else's channel are ignored.
  yt.videos.push(ytVideo('kidsvideo01', 'Kid clip'));
  const other = await kid.post('/api/videos', { url: 'kidsvideo01', title: 'Kid clip' });
  yt.videos.pop();
  await mom.put(`${route}/videos`, { ids: [other.data.id], shared: false });
  assert.equal((await kid(`/api/videos/${other.data.id}`)).status, 200);

  // Unlinking forgets what was never shared.
  await mom.del(route);
  assert.equal((await db.all("SELECT 1 FROM videos WHERE youtube_id LIKE 'pick%'")).length, 4);
});

test('linking checks that the same person started it', async () => {
  const c = await join('state');
  await c('/auth/youtube');
  const res = await c('/auth/youtube/callback?code=x&state=forged');
  assert.match(res.headers.get('location'), /ran%20out/);
});

test('posting, liking, saving and commenting', async () => {
  const a = await join('ann');
  const b = await join('bob');
  const url = 'https://youtu.be/postedvid01';
  assert.equal((await a.post('/api/videos/lookup', { url })).data.title, 'From oembed');
  const { id } = (await a.post('/api/videos', { url, title: 'My 100% clip', description: '' })).data;
  const again = await b.post('/api/videos', { url, title: 'dup' });
  assert.equal(again.status, 409);
  assert.equal(again.data.videoId, id);

  assert.equal((await b('/api/search?q=100%25')).data.videos.length, 1);
  assert.equal((await b('/api/search?q=%25')).data.videos.length, 1);

  await b.put(`/api/videos/${id}/like`, { on: true });
  await b.put(`/api/videos/${id}/like`, { on: true });
  await b.put(`/api/videos/${id}/save`, { on: true });
  await b.post(`/api/videos/${id}/comments`, { body: 'Nice' });
  const page = (await b(`/api/videos/${id}`)).data;
  assert.deepEqual(page.video.likedBy.map((u) => u.name), ['bob']);
  assert.equal(page.video.saved, true);
  assert.equal(page.comments[0].body, 'Nice');
  assert.equal((await b('/api/videos?saved=1')).data.videos.length, 1);
  assert.equal((await a('/api/videos?saved=1')).data.videos.length, 0);

  assert.equal((await a.del(`/api/comments/${page.comments[0].id}`)).status, 403);
  assert.equal((await b.del(`/api/videos/${id}`)).status, 403);
  assert.equal((await b(`/api/videos/${id}`, { method: 'PATCH', body: { title: 'x' } })).status, 403);
  assert.equal((await a(`/api/videos/${id}`, { method: 'PATCH', body: { title: 'Better' } })).status, 200);
  assert.equal((await a.del(`/api/videos/${id}`)).status, 200);
  assert.equal((await b(`/api/videos/${id}`)).status, 404);
});

test('profile photos', async () => {
  const c = await join('pic');
  const send = (kind, body, type = 'image/jpeg', cookie = c.cookie()) => fetch(`${base}/api/me/photo/${kind}`, {
    method: 'PUT', headers: { cookie, 'content-type': type }, body });
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200000, 7)]);
  const saved = await (await send('avatar', jpeg)).json();
  assert.match(saved.avatar, /^[0-9a-f]{16}$/);

  const get = (cookie = c.cookie()) => fetch(`${base}/api/photos/${c.id}/avatar`, { headers: { cookie } });
  const res = await get();
  assert.equal(res.headers.get('content-type'), 'image/jpeg');
  assert.match(res.headers.get('cache-control'), /private/);
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(jpeg));
  assert.equal((await get('')).status, 401);

  assert.equal((await send('avatar', '<svg onload="x"/>', 'image/svg+xml')).status, 400);
  assert.equal((await send('password_hash', jpeg)).status, 404);
  assert.equal((await send('avatar', Buffer.alloc(3e6, 1))).status, 413);
  assert.equal((await send('avatar', jpeg, 'text/plain')).status, 415);

  assert.equal((await c(`/api/people/${c.id}`)).data.person.avatar, saved.avatar);
  assert.equal((await c.del('/api/me/photo/avatar')).data.avatar, null);
  assert.equal((await get()).status, 404);
});

test('playlists', async () => {
  const a = await join('pam');
  const b = await join('ben');
  const add = async (n) => (await a.post('/api/videos', { url: `listvideo0${n}`, title: `Clip ${n}` })).data.id;
  const [one, two, three] = [await add(1), await add(2), await add(3)];
  const { id } = (await a.post('/api/playlists', { name: 'Trips', video: one })).data;
  const path = `/api/playlists/${id}`;
  const order = async (c = a) => (await c(path)).data.videos.map((v) => v.id);
  for (const video of [two, three, two]) await a.put(`${path}/videos`, { video, on: true });
  assert.deepEqual(await order(b), [one, two, three]);
  await a.put(`${path}/order`, { ids: [three, one, two] });
  assert.deepEqual(await order(), [three, one, two]);

  // Ben can look, but not touch until Pam opens it up.
  const bens = (await b.post('/api/videos', { url: 'bensvideo01', title: 'Ben clip' })).data.id;
  assert.equal((await b.put(`${path}/videos`, { video: bens, on: true })).status, 403);
  assert.equal((await b.put(`${path}/order`, { ids: [] })).status, 403);
  assert.equal((await b.del(path)).status, 403);
  await a(path, { method: 'PATCH', body: { name: 'Trips', open: '1' } });
  assert.equal((await b.put(`${path}/videos`, { video: bens, on: true })).status, 200);
  assert.equal((await b.put(`${path}/videos`, { video: one, on: false })).status, 403);
  assert.deepEqual(await order(), [three, one, two, bens]);
  assert.equal((await b.put(`${path}/videos`, { video: bens, on: false })).status, 200);
  assert.equal((await b(`/api/playlists?video=${one}`)).data.playlists.find((p) => p.id === id).has, true);
  assert.equal((await b('/api/search?q=trips')).data.playlists.length, 1);

  // Private ones are invisible to everybody else, the admin included.
  await a(path, { method: 'PATCH', body: { name: 'Trips', hidden: '1' } });
  const boss = await admin();
  for (const c of [b, boss]) {
    assert.equal((await c(path)).status, 404);
    assert.equal((await c('/api/search?q=trips')).data.playlists.length, 0);
    assert.equal((await c(`/api/playlists?user=${a.id}`)).data.playlists.length, 0);
  }
  assert.equal((await a.del(path)).status, 200);
  assert.equal((await a(`/api/videos/${one}`)).status, 200);
});

test('replies, comment hearts, progress and what\'s new', async () => {
  const a = await join('gus');
  const b = await join('liz');
  const { id } = (await a.post('/api/videos', { url: 'talkvideo01', title: 'Talk' })).data;
  const count = async (c) => (await c('/api/notices/count')).data.count;
  const kinds = async (c) => (await c('/api/notices')).data.notices.filter((n) => n.title === 'Talk').map((n) => n.kind).sort();
  const start = await count(a);

  await b.post(`/api/videos/${id}/comments`, { body: 'Look at 0:10' });
  const comments = async () => (await a(`/api/videos/${id}`)).data.comments;
  const [first] = await comments();
  await a.post(`/api/videos/${id}/comments`, { body: 'Thanks', parent: first.id });
  await b.post(`/api/videos/${id}/comments`, { body: 'Sure', parent: (await comments())[1].id });
  assert.deepEqual((await comments()).map((c) => c.parent_id), [null, first.id, first.id]);
  await a.put(`/api/comments/${first.id}/like`, { on: true });
  await b.put(`/api/videos/${id}/like`, { on: true });
  assert.deepEqual([(await comments())[0].hearts, (await comments())[0].hearted], [1, true]);
  assert.equal((await b.post(`/api/videos/${id}/comments`, { body: 'x', parent: 999999 })).status, 404);

  assert.equal(await count(a), start + 3);
  assert.deepEqual(await kinds(a), ['comment', 'comment', 'love']);
  assert.deepEqual(await kinds(b), ['heart', 'reply', 'video']);
  await a.post('/api/notices/seen');
  assert.equal(await count(a), 0);

  const page = async () => (await b(`/api/videos/${id}`)).data.video;
  assert.deepEqual((await page()).watchedBy.map((u) => u.name).sort(), ['gus', 'liz']);
  const progress = (at) => b.put(`/api/videos/${id}/progress`, { at, length: 100 });
  await progress(42.7);
  assert.equal((await page()).position, 42);
  assert.equal((await page()).duration, 100);
  assert.deepEqual((await b('/api/videos?show=continue')).data.videos.map((v) => v.id), [id]);
  await progress(99);
  assert.equal((await b('/api/videos?show=continue')).data.videos.length, 0);
  assert.equal((await b.put(`/api/videos/${id}/progress`, { at: 'x', length: 0 })).status, 400);
  assert.equal((await b('/api/videos?show=history')).data.videos[0].id, id);
  assert.equal((await b('/api/videos?show=loved')).data.videos[0].id, id);
  assert.ok((await b('/api/videos?show=new')).data.videos.every((v) => v.id !== id));
});

test('a failed YouTube link says what is wrong', async () => {
  const c = await join('linker');
  const why = async () => decodeURIComponent(await linkYouTube(c));
  try {
    yt.fail = 'invalid_client';
    assert.match(await why(), /client ID and secret/);
    yt.fail = 'something_else';
    assert.match(await why(), /Something went wrong[^:]*$/);
    const boss = await admin();
    assert.match(decodeURIComponent(await linkYouTube(boss)), /Error: Google token error 400: something_else/);
    yt.fail = null;
    yt.apiFail = 'accessNotConfigured';
    assert.match(await why(), /isn't turned on/);
  } finally {
    yt.fail = null;
    yt.apiFail = null;
  }
});

test('a database from when automatic sharing was yes or no gets updated', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const lite = new PGlite();
  await lite.exec(SCHEMA);
  await lite.exec(`ALTER TABLE channels DROP COLUMN auto_share;
    ALTER TABLE channels ADD COLUMN auto_share boolean NOT NULL DEFAULT true;
    INSERT INTO users (name, email, password_hash, password_sealed, color) VALUES ('d', 'd@example.com', 'x', 'x', 'red');
    INSERT INTO channels (user_id, youtube_channel_id, title, uploads_playlist, token_sealed, auto_share)
      VALUES (1, 'a', 'a', 'a', 'x', true), (1, 'b', 'b', 'b', 'x', false);`);
  await lite.exec(SCHEMA);
  await lite.exec(SCHEMA);
  await lite.exec(`INSERT INTO channels (user_id, youtube_channel_id, title, uploads_playlist, token_sealed)
    VALUES (1, 'c', 'c', 'c', 'x')`);
  const { rows } = await lite.query('SELECT auto_share FROM channels ORDER BY id');
  assert.deepEqual(rows.map((r) => r.auto_share), ['unlisted', 'none', 'unlisted']);
  await lite.close();
});

test('only the admin gets the admin side', async () => {
  const c = await join('nosy');
  for (const [path, method] of [['', 'GET'], [`/users/${c.id}/password`, 'GET'], ['/family', 'PUT'], ['/banned', 'PUT'], [`/users/${c.id}`, 'DELETE']]) {
    assert.equal((await c(`/api/admin${path}`, { method })).status, 404, path);
  }
  assert.equal((await c('/api/me')).data.admin, false);
});

test('admin can see and set passwords, ban and delete', async () => {
  const boss = await admin();
  const kid = await join('mallory');
  const list = (await boss('/api/admin')).data;
  assert.equal(list.family, FAMILY);
  assert.ok(!JSON.stringify(list).includes('mallory-password'));
  assert.equal((await boss(`/api/admin/users/${kid.id}/password`)).data.password, 'mallory-password');

  await boss.put(`/api/admin/users/${kid.id}/password`, { password: 'brand-new-one' });
  assert.equal((await kid('/api/me')).status, 401);
  const login = { email: 'mallory@example.com', password: 'brand-new-one', family: FAMILY };
  assert.equal((await kid.post('/api/login', login)).status, 200);

  await boss.put('/api/admin/banned', { email: login.email, on: true });
  assert.equal((await kid('/api/me')).status, 401);
  assert.equal((await kid.post('/api/login', login)).status, 403);
  await boss.put('/api/admin/banned', { email: login.email, on: false });
  assert.equal((await kid.post('/api/login', login)).status, 200);

  await boss.del(`/api/admin/users/${kid.id}`, { ban: true });
  assert.equal((await kid('/api/me')).status, 401);
  assert.equal((await kid.post('/api/signup', { ...login, name: 'M' })).status, 403);

  const me = (await boss('/api/me')).data;
  assert.equal((await boss.del(`/api/admin/users/${me.id}`)).status, 400);
  assert.equal((await boss.put('/api/admin/banned', { email: me.email, on: true })).status, 400);
});

test('changing the family password', async () => {
  const boss = await admin();
  const c = await join('fay');
  await boss.put('/api/admin/family', { password: 'something-else', signOut: true });
  assert.equal((await c('/api/me')).status, 401);
  assert.equal((await boss('/api/me')).status, 200);
  const login = { email: 'fay@example.com', password: 'fay-password' };
  assert.equal((await c.post('/api/login', { ...login, family: FAMILY })).status, 401);
  assert.equal((await c.post('/api/login', { ...login, family: 'something-else' })).status, 200);

  // A restart keeps the new one. Changing the environment value resets it.
  await prepare(settings);
  assert.equal((await boss('/api/admin')).data.family, 'something-else');
  await prepare({ ...settings, familyPassword: 'from-render' });
  assert.equal((await boss('/api/admin')).data.family, 'from-render');
  await prepare(settings);
});

test('passwords and tokens are never stored as plain text', async () => {
  await join('plain');
  const rows = JSON.stringify([await db.all('SELECT * FROM users'), await db.all('SELECT * FROM settings')]);
  assert.ok(!rows.includes('plain-password'));
  assert.ok(!rows.includes(FAMILY));
});

test('the installable app has everything it needs', async () => {
  const worker = await fetch(`${base}/sw.js`);
  assert.equal(worker.headers.get('cache-control'), 'no-cache');
  const code = await worker.text();
  assert.match(code, /`chest-\$\{"[0-9a-f]{12}"\}`/);
  const files = JSON.parse(/const FILES = (\[.*?\]);/.exec(code)[1]);
  assert.ok(files.includes('/') && files.includes('/app.js') && files.includes('/style.css'));
  for (const file of files) assert.equal((await fetch(base + file)).status, 200, file);

  const manifest = await (await fetch(`${base}/manifest.webmanifest`)).json();
  for (const { src } of manifest.icons) assert.equal((await fetch(base + src)).headers.get('content-type'), 'image/png');
});
