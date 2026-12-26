import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { hashPassword, checkPassword, sha256, randomToken, sameText } from './secrets.js';
import { Friendly, parseVideoId } from './youtube.js';
import { addSocial } from './social.js';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
const COLORS = ['#c8432f', '#c77700', '#4d7c2b', '#0d7a72', '#2b64a8', '#7a4a9e', '#a63d6b', '#6b4a35'];
const SESSION_DAYS = 90;
const PAGE = 24;

const CSP = [
  "default-src 'self'",
  "img-src 'self' data: https://*.ytimg.com",
  'frame-src https://www.youtube-nocookie.com',
  "style-src 'self' 'unsafe-inline'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const cleanEmail = (value) => String(value ?? '').trim().toLowerCase();

function text(value, label, max, { required = true } = {}) {
  const out = String(value ?? '').trim();
  if (required && !out) throw new Friendly(`${label} can't be empty.`);
  if (out.length > max) throw new Friendly(`${label} is too long. Keep it under ${max} characters.`);
  return out;
}

function newPassword(value) {
  if (typeof value !== 'string' || value.length < 8) {
    throw new Friendly('Passwords need at least 8 characters.');
  }
  if (value.length > 200) throw new Friendly('That password is too long.');
  return value;
}

function emailOk(value) {
  const email = cleanEmail(value);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) {
    throw new Friendly('That email doesn\'t look right.');
  }
  return email;
}

// Counts wrong guesses in memory so passwords can't be guessed over and over.
function makeLimiter(max, windowMs) {
  const hits = new Map();
  const current = (key) => {
    const entry = hits.get(key);
    if (entry && entry.until > Date.now()) return entry;
    hits.delete(key);
    return null;
  };
  return {
    check(key) {
      if ((current(key)?.count ?? 0) >= max) {
        throw new Friendly('Too many wrong tries. Wait 15 minutes and try again.', 429);
      }
    },
    miss(key) {
      if (hits.size > 5000) for (const k of [...hits.keys()]) current(k);
      const entry = current(key) ?? { count: 0, until: Date.now() + windowMs };
      entry.count += 1;
      hits.set(key, entry);
    },
    clear: (key) => hits.delete(key),
  };
}

// Fills in the list of files the installed app keeps, and a version that changes
// whenever any of them do, so people get updates without doing anything.
function serviceWorker() {
  const files = fs.readdirSync(PUBLIC, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && f.name !== 'sw.js' && !f.name.endsWith('.txt'))
    .map((f) => path.join(f.parentPath, f.name)).sort();
  const hash = crypto.createHash('sha256');
  for (const file of files) hash.update(file.slice(PUBLIC.length)).update(fs.readFileSync(file));
  const urls = files.map((f) => f.slice(PUBLIC.length).replaceAll(path.sep, '/')).filter((f) => f !== '/index.html');
  return fs.readFileSync(path.join(PUBLIC, 'sw.js'), 'utf8')
    .replace("'VERSION'", JSON.stringify(hash.digest('hex').slice(0, 12)))
    .replace("['FILES']", JSON.stringify(['/', ...urls]));
}

// Sets up the admin account and family password from the environment. Changing one of
// those values later resets it, which is the way back in if it's ever forgotten.
export async function prepare({ db, vault, adminEmail, adminPassword, familyPassword }) {
  const setting = async (key) => (await db.one('SELECT value FROM settings WHERE key = $1', [key]))?.value;
  const save = (key, value) => db.one(
    'INSERT INTO settings VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [key, value]);

  const familyMark = vault.fingerprint(familyPassword);
  if (await setting('family_env') !== familyMark) {
    await save('family_password', vault.seal(familyPassword));
    await save('family_env', familyMark);
  }

  const adminMark = vault.fingerprint(`${adminEmail}\n${adminPassword}`);
  if (await setting('admin_env') !== adminMark) {
    await db.one(
      `INSERT INTO users (email, name, color, password_hash, password_sealed) VALUES ($1, 'Admin', $2, $3, $4)
       ON CONFLICT (email) DO UPDATE SET password_hash = excluded.password_hash, password_sealed = excluded.password_sealed`,
      [adminEmail, COLORS[3], await hashPassword(adminPassword), vault.seal(adminPassword)],
    );
    await db.one('DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = $1)', [adminEmail]);
    await save('admin_env', adminMark);
  }
  await db.one('DELETE FROM banned_emails WHERE email = $1', [adminEmail]);
  await db.one('DELETE FROM sessions WHERE expires_at < now()');
}

export function makeApp({ db, vault, youtube, adminEmail, secure }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', secure ? 1 : false);

  app.get('/healthz', (req, res) => res.send('ok'));

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': CSP,
      // YouTube refuses to play embeds unless it can see which site they're on.
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex, nofollow',
    });
    if (secure) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
  const worker = serviceWorker();
  app.get('/sw.js', (req, res) => res.set('Cache-Control', 'no-cache').type('js').send(worker));
  // Google wants a privacy page anybody can read before it allows linking YouTube.
  app.get('/privacy', (req, res) => res.sendFile(path.join(PUBLIC, 'privacy.html')));
  app.use(express.static(PUBLIC, { index: false, maxAge: 0 }));

  const isAdmin = (user) => user.email === adminEmail;
  const cookies = (req) => Object.fromEntries((req.headers.cookie ?? '').split(/; */).map((c) => {
    const at = c.indexOf('=');
    return [c.slice(0, at), c.slice(at + 1)];
  }));
  const cookieOptions = { httpOnly: true, sameSite: 'lax', secure, path: '/' };

  app.use(['/api', '/auth'], async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    // Only pages from this site can change things.
    if (req.method !== 'GET') {
      const origin = req.headers.origin;
      if (origin && URL.parse(origin)?.host !== req.headers.host) throw new Friendly('Not allowed.', 403);
      // Neither kind can be sent by a plain form on another website.
      if (!req.is(['application/json', 'image/*'])) throw new Friendly('Not allowed.', 415);
    }
    const token = cookies(req).tc_session;
    if (token) {
      req.user = await db.one(
        `UPDATE users u SET last_seen = now() FROM sessions s
         WHERE s.token_hash = $1 AND s.expires_at > now() AND u.id = s.user_id
           AND NOT EXISTS (SELECT 1 FROM banned_emails b WHERE b.email = u.email)
         RETURNING u.*`,
        [sha256(token)],
      );
      req.tokenHash = sha256(token);
    }
    next();
  });
  app.use('/api', express.json({ limit: '100kb' }), (req, res, next) => {
    req.body ??= {};
    next();
  });

  // Signing in and joining

  const byEmail = makeLimiter(10, 15 * 60e3);
  const byIp = makeLimiter(40, 15 * 60e3);

  const familyPassword = async () =>
    vault.open((await db.one("SELECT value FROM settings WHERE key = 'family_password'")).value);
  const familyOk = async (guess) => {
    const real = await familyPassword();
    if (!real) throw new Error('Family password can\'t be read. Was SECRET_KEY changed?');
    return sameText(String(guess ?? '').trim(), real);
  };
  const isBanned = async (email) => Boolean(await db.one('SELECT 1 FROM banned_emails WHERE email = $1', [email]));

  async function startSession(res, user) {
    const token = randomToken();
    await db.one(
      'INSERT INTO sessions VALUES ($1, $2, now() + make_interval(days => $3::int))',
      [sha256(token), user.id, SESSION_DAYS],
    );
    res.cookie('tc_session', token, { ...cookieOptions, maxAge: SESSION_DAYS * 864e5 });
  }

  const me = (user) => ({
    id: user.id, name: user.name, email: user.email, bio: user.bio, color: user.color,
    avatar: user.avatar, banner: user.banner,
    admin: isAdmin(user), colors: COLORS,
  });

  app.post('/api/login', async (req, res) => {
    const email = cleanEmail(req.body.email);
    byIp.check(req.ip);
    byEmail.check(email);
    const miss = (message) => {
      byIp.miss(req.ip);
      byEmail.miss(email);
      throw new Friendly(message, 401);
    };
    const user = await db.one('SELECT * FROM users WHERE email = $1', [email]);
    if (!user || !(await checkPassword(String(req.body.password ?? ''), user.password_hash))) {
      miss('That email or password isn\'t right.');
    }
    if (await isBanned(email)) throw new Friendly('This account has been blocked.', 403);
    if (!(await familyOk(req.body.family))) miss('Your account is right but the family password isn\'t.');
    byEmail.clear(email);
    await startSession(res, user);
    res.json(me(user));
  });

  app.post('/api/signup', async (req, res) => {
    byIp.check(req.ip);
    // The family password comes first so strangers can't learn who has an account.
    if (!(await familyOk(req.body.family))) {
      byIp.miss(req.ip);
      throw new Friendly('That family password isn\'t right.', 401);
    }
    const email = emailOk(req.body.email);
    const name = text(req.body.name, 'Your name', 40);
    const password = newPassword(req.body.password);
    if (await isBanned(email)) throw new Friendly('That email has been blocked.', 403);
    const { n } = await db.one('SELECT count(*)::int AS n FROM users');
    const user = await db.one(
      `INSERT INTO users (email, name, color, password_hash, password_sealed) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (email) DO NOTHING RETURNING *`,
      [email, name, COLORS[n % COLORS.length], await hashPassword(password), vault.seal(password)],
    );
    if (!user) throw new Friendly('There\'s already an account with that email. Sign in instead.', 409);
    await startSession(res, user);
    res.json(me(user));
  });

  app.use(['/api', '/auth'], (req, res, next) => {
    if (req.user) return next();
    if (req.baseUrl === '/auth') return res.redirect('/login');
    throw new Friendly('Please sign in.', 401);
  });

  app.post('/api/logout', async (req, res) => {
    await db.one('DELETE FROM sessions WHERE token_hash = $1', [req.tokenHash]);
    res.clearCookie('tc_session', cookieOptions).json({});
  });

  // Your own account

  app.get('/api/me', async (req, res) => {
    const channels = await db.all(
      `SELECT c.id, c.title, c.last_sync, c.last_error, c.auto_share, count(v.id)::int AS total,
         (count(v.id) FILTER (WHERE NOT v.removed))::int AS shared
       FROM channels c LEFT JOIN videos v ON v.channel_id = c.id AND NOT v.hidden
       WHERE c.user_id = $1 GROUP BY c.id ORDER BY c.id`, [req.user.id]);
    res.json({ ...me(req.user), channels, youtubeReady: youtube.ready });
  });

  app.patch('/api/me', async (req, res) => {
    const color = COLORS.includes(req.body.color) ? req.body.color : req.user.color;
    const user = await db.one(
      'UPDATE users SET name = $2, bio = $3, color = $4 WHERE id = $1 RETURNING *',
      [req.user.id, text(req.body.name, 'Your name', 40), text(req.body.bio, 'About you', 300, { required: false }), color],
    );
    res.json(me(user));
  });

  const PHOTOS = ['avatar', 'banner'];
  const photoKind = (req) => {
    if (!PHOTOS.includes(req.params.kind)) throw new Friendly('Couldn\'t find that.', 404);
    return req.params.kind;
  };
  // Goes by what's in the file, not by what the browser says it is.
  const photoType = (data) => {
    if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
    if (data.subarray(0, 8).toString('latin1') === '\x89PNG\r\n\x1a\n') return 'image/png';
    if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
    throw new Friendly('That file isn\'t a picture this site can use. Try a JPG or PNG.');
  };

  app.put('/api/me/photo/:kind', express.raw({ type: 'image/*', limit: '2mb' }), async (req, res) => {
    const kind = photoKind(req);
    if (!Buffer.isBuffer(req.body)) throw new Friendly('That picture didn\'t come through. Try again.');
    const type = photoType(req.body);
    const user = await db.one(
      `WITH saved AS (
         INSERT INTO photos (user_id, kind, type, data) VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id, kind) DO UPDATE SET type = excluded.type, data = excluded.data)
       UPDATE users SET ${kind} = $5 WHERE id = $1 RETURNING *`,
      [req.user.id, kind, type, req.body, sha256(req.body).slice(0, 16)],
    );
    res.json(me(user));
  });

  app.delete('/api/me/photo/:kind', async (req, res) => {
    const kind = photoKind(req);
    await db.one('DELETE FROM photos WHERE user_id = $1 AND kind = $2', [req.user.id, kind]);
    res.json(me(await db.one(`UPDATE users SET ${kind} = NULL WHERE id = $1 RETURNING *`, [req.user.id])));
  });

  app.get('/api/photos/:id/:kind', async (req, res) => {
    const photo = await db.one('SELECT type, data FROM photos WHERE user_id = $1 AND kind = $2',
      [intParam(req.params.id), photoKind(req)]);
    if (!photo) throw new Friendly('Couldn\'t find that.', 404);
    res.set('Cache-Control', 'private, max-age=31536000, immutable').type(photo.type).send(Buffer.from(photo.data));
  });

  const setPassword = async (id, password) => db.one(
    'UPDATE users SET password_hash = $2, password_sealed = $3 WHERE id = $1',
    [id, await hashPassword(password), vault.seal(password)],
  );

  app.post('/api/me/password', async (req, res) => {
    const key = `change:${req.user.id}`;
    byEmail.check(key);
    if (!(await checkPassword(String(req.body.current ?? ''), req.user.password_hash))) {
      byEmail.miss(key);
      throw new Friendly('Your current password isn\'t right.');
    }
    await setPassword(req.user.id, newPassword(req.body.next));
    await db.one('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [req.user.id, req.tokenHash]);
    res.json({});
  });

  // Videos

  const listVideos = (viewer, {
    where = 'true', params = [], order = 'v.posted_at DESC, v.id DESC', limit = PAGE, offset = 0,
  } = {}) => db.all(
    `SELECT v.id, v.youtube_id, v.title, v.description, v.duration, v.thumb, v.posted_at, v.source, v.user_id,
       u.name AS user_name, u.color AS user_color, u.avatar AS user_avatar,
       (SELECT count(*)::int FROM likes WHERE video_id = v.id) AS likes,
       (SELECT count(*)::int FROM comments WHERE video_id = v.id) AS comments,
       (SELECT position::real / nullif(v.duration, 0) FROM views WHERE video_id = v.id AND user_id = $1) AS progress,
       (v.shared_at > now() - interval '14 days' AND v.user_id <> $1
         AND NOT EXISTS (SELECT 1 FROM views WHERE video_id = v.id AND user_id = $1)) AS fresh
     FROM videos v JOIN users u ON u.id = v.user_id
     WHERE NOT v.hidden AND NOT v.removed AND ${where}
     ORDER BY ${order} LIMIT ${Number(limit)} OFFSET ${Number(offset)}`,
    [viewer.id, ...params],
  );

  const intParam = (value) => {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 0 || n > 2147483647) throw new Friendly('Couldn\'t find that.', 404);
    return n;
  };
  const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref(); });

  app.get('/api/videos', async (req, res) => {
    const offset = intParam(req.query.offset ?? 0);
    // On Render's free plan the site naps when nobody's on it, so opening the feed
    // is what kicks off a check for new videos. Don't hold the page up for long.
    const { user, saved, show } = req.query;
    if (!offset && !user && !saved && !show) {
      const check = youtube.syncStale(5).catch((err) => console.error('Sync check failed:', err.message));
      await Promise.race([check, wait(2500)]);
    }
    let where;
    let params;
    let order;
    if (user) {
      where = 'v.user_id = $2';
      params = [intParam(user)];
    } else if (saved) {
      where = 'EXISTS (SELECT 1 FROM saves WHERE video_id = v.id AND user_id = $1)';
    } else if (show === 'new') {
      where = 'v.user_id <> $1 AND NOT EXISTS (SELECT 1 FROM views WHERE video_id = v.id AND user_id = $1)';
    } else if (show === 'loved') {
      where = 'EXISTS (SELECT 1 FROM likes WHERE video_id = v.id)';
      order = 'likes DESC, v.posted_at DESC, v.id DESC';
    } else if (show === 'history' || show === 'continue') {
      where = `EXISTS (SELECT 1 FROM views WHERE video_id = v.id AND user_id = $1${show === 'continue' ? ' AND position > 0' : ''})`;
      order = '(SELECT viewed_at FROM views WHERE video_id = v.id AND user_id = $1) DESC, v.id DESC';
    }
    const rows = await listVideos(req.user, { where, params, order, limit: PAGE + 1, offset });
    res.json({ videos: rows.slice(0, PAGE), more: rows.length > PAGE });
  });

  async function findVideo(req) {
    const [video] = await listVideos(req.user, { where: 'v.id = $2', params: [intParam(req.params.id)], limit: 1 });
    if (!video) throw new Friendly('That video isn\'t here anymore.', 404);
    return video;
  }
  const mine = (req, row) => row.user_id === req.user.id || isAdmin(req.user);

  app.get('/api/videos/:id', async (req, res) => {
    const video = await findVideo(req);
    const { position } = await db.one(
      `INSERT INTO views (video_id, user_id) VALUES ($1, $2)
       ON CONFLICT (video_id, user_id) DO UPDATE SET viewed_at = now() RETURNING position`, [video.id, req.user.id]);
    const people = (table, time) => db.all(
      `SELECT u.id, u.name, u.color, u.avatar, t.${time} AS at FROM ${table} t JOIN users u ON u.id = t.user_id
       WHERE t.video_id = $1 ORDER BY t.${time} DESC`,
      [video.id]);
    const [likedBy, watchedBy, saved, comments, next] = await Promise.all([
      people('likes', 'created_at'),
      people('views', 'viewed_at'),
      db.one('SELECT 1 FROM saves WHERE video_id = $1 AND user_id = $2', [video.id, req.user.id]),
      db.all(
        `SELECT c.id, c.parent_id, c.body, c.created_at, c.user_id,
           (SELECT count(*)::int FROM comment_likes WHERE comment_id = c.id) AS hearts,
           EXISTS (SELECT 1 FROM comment_likes WHERE comment_id = c.id AND user_id = $2) AS hearted,
           u.name AS user_name, u.color AS user_color, u.avatar AS user_avatar
         FROM comments c JOIN users u ON u.id = c.user_id WHERE c.video_id = $1 ORDER BY c.id`, [video.id, req.user.id]),
      listVideos(req.user, { where: 'v.id <> $2', params: [video.id], limit: 8 }),
    ]);
    res.json({
      video: { ...video, likedBy, watchedBy, position, saved: Boolean(saved), canEdit: mine(req, video) },
      comments: comments.map((c) => ({ ...c, canDelete: mine(req, c) })),
      next,
    });
  });

  async function checkLink(req) {
    const id = parseVideoId(req.body.url);
    if (!id) throw new Friendly('That doesn\'t look like a YouTube video link.');
    const old = await db.one('SELECT * FROM videos WHERE youtube_id = $1', [id]);
    if (old && !old.hidden && !old.removed) {
      const err = new Friendly('That video is already in the chest.', 409);
      err.videoId = old.id;
      throw err;
    }
    if (old?.removed && !mine(req, old)) throw new Friendly('The owner of that video isn\'t sharing it here.');
    return { old, info: await youtube.lookup(id) };
  }

  app.post('/api/videos/lookup', async (req, res) => {
    const { info } = await checkLink(req);
    res.json({ title: info.title, description: info.description.slice(0, 5000), thumb: info.thumb });
  });

  app.post('/api/videos', async (req, res) => {
    const title = text(req.body.title, 'The title', 150);
    const description = text(req.body.description, 'The description', 5000, { required: false });
    const { old, info } = await checkLink(req);
    if (old?.removed) {
      await db.one('UPDATE videos SET removed = false, hidden = false, shared_at = now() WHERE id = $1', [old.id]);
      return res.json({ id: old.id });
    }
    const row = await db.one(
      `INSERT INTO videos (youtube_id, user_id, source, title, description, duration, thumb)
       VALUES ($1, $2, 'link', $3, $4, $5, $6)
       ON CONFLICT (youtube_id) DO UPDATE SET user_id = excluded.user_id, source = 'link', channel_id = NULL,
         title = excluded.title, description = excluded.description, duration = excluded.duration,
         thumb = excluded.thumb, posted_at = now(), shared_at = now(), hidden = false
         WHERE videos.hidden
       RETURNING id`,
      [info.youtubeId, req.user.id, title, description, info.duration, info.thumb],
    );
    if (!row) throw new Friendly('That video is already in the chest.', 409);
    res.json({ id: row.id });
  });

  app.patch('/api/videos/:id', async (req, res) => {
    const video = await findVideo(req);
    if (!mine(req, video)) throw new Friendly('Only the person who posted it can change it.', 403);
    if (video.source === 'sync') throw new Friendly('This one comes from YouTube. Change it there and it updates here.');
    await db.one('UPDATE videos SET title = $2, description = $3 WHERE id = $1', [
      video.id, text(req.body.title, 'The title', 150),
      text(req.body.description, 'The description', 5000, { required: false }),
    ]);
    res.json({});
  });

  app.delete('/api/videos/:id', async (req, res) => {
    const video = await findVideo(req);
    if (!mine(req, video)) throw new Friendly('Only the person who posted it can remove it.', 403);
    // Synced videos are marked instead of deleted, or the next sync would bring them back.
    await db.one(video.source === 'sync'
      ? 'UPDATE videos SET removed = true WHERE id = $1' : 'DELETE FROM videos WHERE id = $1', [video.id]);
    res.json({});
  });

  for (const [route, table] of [['like', 'likes'], ['save', 'saves']]) {
    app.put(`/api/videos/:id/${route}`, async (req, res) => {
      const video = await findVideo(req);
      await db.one(req.body.on
        ? `INSERT INTO ${table} VALUES ($1, $2) ON CONFLICT DO NOTHING`
        : `DELETE FROM ${table} WHERE video_id = $1 AND user_id = $2`, [video.id, req.user.id]);
      res.json({});
    });
  }

  app.post('/api/videos/:id/comments', async (req, res) => {
    const video = await findVideo(req);
    const body = text(req.body.body, 'Your comment', 2000);
    let parent = null;
    if (req.body.parent) {
      const found = await db.one('SELECT id, parent_id FROM comments WHERE id = $1 AND video_id = $2',
        [intParam(req.body.parent), video.id]);
      if (!found) throw new Friendly('The comment you\'re replying to is gone.', 404);
      parent = found.parent_id ?? found.id; // Replies only go one level deep.
    }
    await db.one('INSERT INTO comments (video_id, user_id, body, parent_id) VALUES ($1, $2, $3, $4)',
      [video.id, req.user.id, body, parent]);
    res.json({});
  });

  app.put('/api/comments/:id/like', async (req, res) => {
    const comment = await db.one('SELECT * FROM comments WHERE id = $1', [intParam(req.params.id)]);
    if (!comment) throw new Friendly('That comment is gone.', 404);
    await findVideo({ user: req.user, params: { id: comment.video_id } });
    await db.one(req.body.on
      ? 'INSERT INTO comment_likes (comment_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING'
      : 'DELETE FROM comment_likes WHERE comment_id = $1 AND user_id = $2', [comment.id, req.user.id]);
    res.json({});
  });

  // Remembers how far in somebody is. Barely started or basically done both count as zero.
  app.put('/api/videos/:id/progress', async (req, res) => {
    const video = await findVideo(req);
    const at = Math.floor(Number(req.body.at));
    const length = Math.floor(Number(req.body.length));
    if (!(at >= 0 && length > 0 && length < 1e6)) throw new Friendly('That doesn\'t look right.');
    await db.one('UPDATE views SET position = $3 WHERE video_id = $1 AND user_id = $2',
      [video.id, req.user.id, at < 15 || at > length * 0.95 ? 0 : at]);
    // Videos posted by link don't always come with a length.
    if (!video.duration) await db.one('UPDATE videos SET duration = $2 WHERE id = $1 AND duration IS NULL', [video.id, length]);
    res.json({});
  });

  app.delete('/api/comments/:id', async (req, res) => {
    const comment = await db.one('SELECT * FROM comments WHERE id = $1', [intParam(req.params.id)]);
    if (!comment) throw new Friendly('That comment is already gone.', 404);
    if (!mine(req, comment)) throw new Friendly('You can only delete your own comments.', 403);
    await db.one('DELETE FROM comments WHERE id = $1', [comment.id]);
    res.json({});
  });

  const { listPlaylists } = addSocial(app, { db, listVideos, findVideo, mine, intParam, text });

  // People and search

  const listPeople = (where = 'true', params = []) => db.all(
    `SELECT u.id, u.name, u.bio, u.color, u.avatar, u.banner, u.created_at,
       (SELECT count(*)::int FROM videos v WHERE v.user_id = u.id AND NOT v.hidden AND NOT v.removed) AS videos
     FROM users u WHERE NOT EXISTS (SELECT 1 FROM banned_emails b WHERE b.email = u.email) AND ${where}
     ORDER BY videos DESC, u.name`, params);

  app.get('/api/people', async (req, res) => res.json({ people: await listPeople() }));

  app.get('/api/people/:id', async (req, res) => {
    const [person] = await listPeople('u.id = $1', [intParam(req.params.id)]);
    if (!person) throw new Friendly('That person isn\'t here anymore.', 404);
    res.json({ person });
  });

  app.get('/api/search', async (req, res) => {
    const words = String(req.query.q ?? '').trim().slice(0, 100).split(/\s+/).filter(Boolean).slice(0, 8)
      .map((w) => `%${w.replace(/[\\%_]/g, '\\$&')}%`);
    if (!words.length) return res.json({ videos: [], people: [], playlists: [] });
    const every = (sql, start) => words.map((_, i) => `(${sql.replaceAll('?', `$${i + start}`)})`).join(' AND ');
    const [videos, people, playlists] = await Promise.all([
      listVideos(req.user, {
        where: every('v.title ILIKE ? OR v.description ILIKE ? OR u.name ILIKE ?', 2), params: words, limit: 60 }),
      listPeople(every('u.name ILIKE ?', 1), words),
      listPlaylists(req.user, every('p.name ILIKE ? OR p.description ILIKE ?', 2), words),
    ]);
    res.json({ videos, people, playlists });
  });

  // Linking YouTube

  app.get('/auth/youtube', (req, res) => {
    if (!youtube.ready) return res.redirect('/settings?youtube=off');
    const state = randomToken();
    res.cookie('tc_oauth', `${req.user.id}.${state}`, { ...cookieOptions, maxAge: 15 * 60e3 });
    res.redirect(youtube.authUrl(state));
  });

  app.get('/auth/youtube/callback', async (req, res) => {
    const expected = cookies(req).tc_oauth;
    res.clearCookie('tc_oauth', cookieOptions);
    const done = (result) => res.redirect(`/settings?youtube=${encodeURIComponent(result)}`);
    if (req.query.error) return done('Linking was cancelled.');
    if (!expected || expected !== `${req.user.id}.${req.query.state}`) return done('That link ran out. Try again.');
    try {
      const { id, problem } = await youtube.link(req.user.id, String(req.query.code));
      if (problem) done(problem);
      else res.redirect(`/channel/${id}?linked=1`);
    } catch (err) {
      if (err instanceof Friendly) return done(err.message);
      console.error('Linking failed:', err);
      // The admin gets the real reason, since they're the one who can do something about it.
      const reason = [err.message, err.cause?.code ?? err.code].filter(Boolean).join(' ').slice(0, 300);
      done(`Something went wrong talking to YouTube. Try again.${isAdmin(req.user) ? ` Error: ${reason}` : ''}`);
    }
  });

  async function findChannel(req) {
    const channel = await db.one('SELECT * FROM channels WHERE id = $1', [intParam(req.params.id)]);
    if (!channel || !mine(req, channel)) throw new Friendly('Couldn\'t find that YouTube account.', 404);
    return channel;
  }

  // Picking what to share is only for the person whose YouTube it is, not even the
  // admin, since the list shows videos they've chosen to keep to themselves.
  async function ownChannel(req) {
    const channel = await findChannel(req);
    if (channel.user_id !== req.user.id) throw new Friendly('Couldn\'t find that YouTube account.', 404);
    return channel;
  }

  app.get('/api/channels/:id', async (req, res) => {
    const { id, title, auto_share: autoShare, last_sync: lastSync, last_error: lastError } = await ownChannel(req);
    const videos = await db.all(
      `SELECT id, youtube_id, title, duration, posted_at, privacy, NOT removed AS shared FROM videos
       WHERE channel_id = $1 AND NOT hidden ORDER BY posted_at DESC, id DESC`, [id]);
    res.json({ channel: { id, title, autoShare, lastSync, lastError }, videos });
  });

  app.put('/api/channels/:id/auto', async (req, res) => {
    const channel = await ownChannel(req);
    if (!['none', 'unlisted', 'all'].includes(req.body.mode)) throw new Friendly('Pick one of the choices.');
    await db.one('UPDATE channels SET auto_share = $2 WHERE id = $1', [channel.id, req.body.mode]);
    res.json({});
  });

  app.put('/api/channels/:id/videos', async (req, res) => {
    const channel = await ownChannel(req);
    const ids = Array.isArray(req.body.ids) ? req.body.ids.map(intParam) : [];
    await db.one(`UPDATE videos SET removed = $3, shared_at = CASE WHEN removed AND NOT $3 THEN now() ELSE shared_at END
       WHERE channel_id = $1 AND id = ANY($2::int[])`,
      [channel.id, ids, req.body.shared !== true]);
    res.json({});
  });

  app.post('/api/channels/:id/sync', async (req, res) => {
    const problem = await youtube.sync(await findChannel(req));
    if (problem) throw new Friendly(problem, 502);
    res.json({});
  });

  app.delete('/api/channels/:id', async (req, res) => {
    await youtube.unlink(await findChannel(req));
    res.json({});
  });

  // Admin. Everyone else gets the same answer as for a page that doesn't exist.

  const admin = express.Router();
  app.use('/api/admin', (req, res, next) => {
    if (!isAdmin(req.user)) throw new Friendly('Couldn\'t find that.', 404);
    next();
  }, admin);

  admin.get('/', async (req, res) => {
    const [users, blocked, channels, family] = await Promise.all([
      db.all(
        `SELECT u.id, u.name, u.email, u.color, u.created_at, u.last_seen,
           (SELECT count(*)::int FROM videos v WHERE v.user_id = u.id AND NOT v.hidden AND NOT v.removed) AS videos,
           EXISTS (SELECT 1 FROM banned_emails b WHERE b.email = u.email) AS banned
         FROM users u ORDER BY u.id`),
      db.all('SELECT email FROM banned_emails ORDER BY created_at DESC'),
      db.all(
        `SELECT c.id, c.title, c.last_sync, c.last_error, u.name AS user_name
         FROM channels c JOIN users u ON u.id = c.user_id ORDER BY c.id`),
      familyPassword(),
    ]);
    res.json({ users: users.map((u) => ({ ...u, admin: isAdmin(u) })), blocked, channels, family });
  });

  async function findUser(req, { allowAdmin = false } = {}) {
    const user = await db.one('SELECT * FROM users WHERE id = $1', [intParam(req.params.id)]);
    if (!user) throw new Friendly('That account is already gone.', 404);
    if (!allowAdmin && isAdmin(user)) throw new Friendly('You can\'t do that to the admin account.');
    return user;
  }

  admin.get('/users/:id/password', async (req, res) => {
    const password = vault.open((await findUser(req, { allowAdmin: true })).password_sealed);
    if (password === null) throw new Friendly('Can\'t read it because SECRET_KEY changed. Set a new one for them.');
    res.json({ password });
  });

  admin.put('/users/:id/password', async (req, res) => {
    const user = await findUser(req);
    await setPassword(user.id, newPassword(req.body.password));
    await db.one('DELETE FROM sessions WHERE user_id = $1', [user.id]);
    byEmail.clear(user.email);
    res.json({});
  });

  admin.delete('/users/:id', async (req, res) => {
    const user = await findUser(req);
    if (req.body.ban) await db.one('INSERT INTO banned_emails (email) VALUES ($1) ON CONFLICT DO NOTHING', [user.email]);
    for (const channel of await db.all('SELECT * FROM channels WHERE user_id = $1', [user.id])) {
      await youtube.unlink(channel);
    }
    await db.one('DELETE FROM users WHERE id = $1', [user.id]);
    res.json({});
  });

  admin.put('/banned', async (req, res) => {
    const email = emailOk(req.body.email);
    if (email === adminEmail) throw new Friendly('You can\'t block yourself.');
    if (req.body.on) {
      await db.one('INSERT INTO banned_emails (email) VALUES ($1) ON CONFLICT DO NOTHING', [email]);
      await db.one('DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = $1)', [email]);
    } else {
      await db.one('DELETE FROM banned_emails WHERE email = $1', [email]);
    }
    res.json({});
  });

  admin.put('/family', async (req, res) => {
    const next = text(req.body.password, 'The family password', 200);
    if (next.length < 6) throw new Friendly('Make the family password at least 6 characters.');
    await db.one("UPDATE settings SET value = $1 WHERE key = 'family_password'", [vault.seal(next)]);
    if (req.body.signOut) await db.one('DELETE FROM sessions WHERE user_id <> $1', [req.user.id]);
    res.json({});
  });

  app.use('/api', () => { throw new Friendly('Couldn\'t find that.', 404); });

  // Every other address is the app itself, but a missing file is just missing.
  app.get('/{*page}', (req, res) => {
    if (path.extname(req.path)) return res.status(404).send('Not found');
    res.set('Cache-Control', 'no-cache').sendFile(path.join(PUBLIC, 'index.html'));
  });

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const known = err instanceof Friendly || (err.status >= 400 && err.status < 500);
    if (!known) console.error(err);
    const message = err instanceof Friendly ? err.message : 'Something went wrong. Try again.';
    res.status(known ? err.status : 500).json({ error: message, videoId: err.videoId });
  });

  return app;
}
