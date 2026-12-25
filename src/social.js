// Playlists and the "What's new" list.
import { Friendly } from './youtube.js';

export function addSocial(app, { db, listVideos, findVideo, mine, intParam, text }) {
  const SEEN = 'NOT v.hidden AND NOT v.removed';

  // $1 is always whoever is looking. Private playlists only ever show for their owner.
  const listPlaylists = (viewer, where = 'true', params = []) => db.all(
    `SELECT p.id, p.name, p.description, p.shared, p.open, p.user_id, p.updated_at,
       u.name AS user_name, u.color AS user_color, u.avatar AS user_avatar,
       (SELECT count(*)::int FROM playlist_videos i JOIN videos v ON v.id = i.video_id
         WHERE i.playlist_id = p.id AND ${SEEN}) AS videos,
       (SELECT v.youtube_id FROM playlist_videos i JOIN videos v ON v.id = i.video_id
         WHERE i.playlist_id = p.id AND ${SEEN} ORDER BY i.position, i.video_id LIMIT 1) AS cover
     FROM playlists p JOIN users u ON u.id = p.user_id
     WHERE (p.shared OR p.user_id = $1) AND ${where} ORDER BY p.updated_at DESC, p.id DESC`,
    [viewer.id, ...params]);

  async function findPlaylist(req, edit) {
    const [list] = await listPlaylists(req.user, 'p.id = $2', [intParam(req.params.id)]);
    if (!list) throw new Friendly('That playlist isn\'t here anymore.', 404);
    if (edit && !mine(req, list)) throw new Friendly('Only the person who made it can change it.', 403);
    return list;
  }
  const details = (body) => [
    text(body.name, 'The name', 80), text(body.description, 'The description', 500, { required: false }),
    !body.hidden, Boolean(body.open),
  ];
  const touch = (id) => db.one('UPDATE playlists SET updated_at = now() WHERE id = $1', [id]);
  const put = (list, video, user) => db.one(
    `INSERT INTO playlist_videos (playlist_id, video_id, added_by, position)
     SELECT $1, $2, $3, coalesce(max(position), 0) + 1 FROM playlist_videos WHERE playlist_id = $1
     ON CONFLICT DO NOTHING`, [list, video, user]);

  app.get('/api/playlists', async (req, res) => {
    const lists = req.query.user
      ? await listPlaylists(req.user, 'p.user_id = $2', [intParam(req.query.user)])
      : await listPlaylists(req.user);
    // When picking where a video goes, say which ones already have it.
    if (req.query.video) {
      const has = new Set((await db.all('SELECT playlist_id FROM playlist_videos WHERE video_id = $1',
        [intParam(req.query.video)])).map((r) => r.playlist_id));
      res.json({ playlists: lists.filter((p) => p.open || mine(req, p)).map((p) => ({ ...p, has: has.has(p.id) })) });
      return;
    }
    res.json({ playlists: lists });
  });

  app.post('/api/playlists', async (req, res) => {
    const values = details(req.body);
    const video = req.body.video && await findVideo({ user: req.user, params: { id: req.body.video } });
    const { id } = await db.one(
      'INSERT INTO playlists (user_id, name, description, shared, open) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [req.user.id, ...values]);
    if (video) await put(id, video.id, req.user.id);
    res.json({ id });
  });

  app.get('/api/playlists/:id', async (req, res) => {
    const list = await findPlaylist(req);
    const videos = await listVideos(req.user, {
      where: 'EXISTS (SELECT 1 FROM playlist_videos WHERE playlist_id = $2 AND video_id = v.id)',
      order: '(SELECT position FROM playlist_videos WHERE playlist_id = $2 AND video_id = v.id), v.id',
      params: [list.id],
      limit: 500,
    });
    const added = new Map((await db.all('SELECT video_id, added_by FROM playlist_videos WHERE playlist_id = $1', [list.id]))
      .map((r) => [r.video_id, r.added_by]));
    const canEdit = mine(req, list);
    res.json({
      playlist: { ...list, canEdit },
      videos: videos.map((v) => ({ ...v, canTake: canEdit || added.get(v.id) === req.user.id })),
    });
  });

  app.patch('/api/playlists/:id', async (req, res) => {
    const list = await findPlaylist(req, true);
    await db.one(
      'UPDATE playlists SET name = $2, description = $3, shared = $4, open = $5, updated_at = now() WHERE id = $1',
      [list.id, ...details(req.body)]);
    res.json({});
  });

  app.delete('/api/playlists/:id', async (req, res) => {
    await db.one('DELETE FROM playlists WHERE id = $1', [(await findPlaylist(req, true)).id]);
    res.json({});
  });

  app.put('/api/playlists/:id/videos', async (req, res) => {
    const list = await findPlaylist(req);
    if (req.body.on) {
      if (!list.open && !mine(req, list)) throw new Friendly('Only the person who made it can add to it.', 403);
      const video = await findVideo({ user: req.user, params: { id: req.body.video } });
      await put(list.id, video.id, req.user.id);
    } else {
      const gone = await db.one(
        `DELETE FROM playlist_videos WHERE playlist_id = $1 AND video_id = $2 AND ($3 OR added_by = $4) RETURNING 1`,
        [list.id, intParam(req.body.video), mine(req, list), req.user.id]);
      if (!gone) throw new Friendly('You can only take out videos you added.', 403);
    }
    await touch(list.id);
    res.json({});
  });

  app.put('/api/playlists/:id/order', async (req, res) => {
    const list = await findPlaylist(req, true);
    const ids = Array.isArray(req.body.ids) ? req.body.ids.slice(0, 500).map(intParam) : [];
    await db.one(
      `UPDATE playlist_videos i SET position = o.place FROM unnest($2::int[]) WITH ORDINALITY AS o(id, place)
       WHERE i.playlist_id = $1 AND i.video_id = o.id`, [list.id, ids]);
    res.json({});
  });

  // Built from what's already saved, so there's no separate list to keep in step.
  const notices = (user) => db.all(
    `SELECT n.*, u.name AS user_name, u.color AS user_color, u.avatar AS user_avatar, n.at > $2 AS fresh
     FROM (
       SELECT 'comment' AS kind, c.created_at AS at, c.user_id, v.id AS video_id, NULL::int AS playlist_id,
         v.title, c.body, 1 AS n
       FROM comments c JOIN videos v ON v.id = c.video_id LEFT JOIN comments p ON p.id = c.parent_id
       WHERE v.user_id = $1 AND c.user_id <> $1 AND p.user_id IS DISTINCT FROM $1 AND ${SEEN}
       UNION ALL
       SELECT 'reply', c.created_at, c.user_id, v.id, NULL, v.title, c.body, 1
       FROM comments c JOIN comments p ON p.id = c.parent_id JOIN videos v ON v.id = c.video_id
       WHERE p.user_id = $1 AND c.user_id <> $1 AND ${SEEN}
       UNION ALL
       SELECT 'love', l.created_at, l.user_id, v.id, NULL, v.title, NULL, 1
       FROM likes l JOIN videos v ON v.id = l.video_id WHERE v.user_id = $1 AND l.user_id <> $1 AND ${SEEN}
       UNION ALL
       SELECT 'heart', h.created_at, h.user_id, v.id, NULL, v.title, c.body, 1
       FROM comment_likes h JOIN comments c ON c.id = h.comment_id JOIN videos v ON v.id = c.video_id
       WHERE c.user_id = $1 AND h.user_id <> $1 AND ${SEEN}
       UNION ALL
       SELECT 'video', max(v.shared_at), v.user_id, max(v.id), NULL,
         (array_agg(v.title ORDER BY v.id DESC))[1], NULL, count(*)::int
       FROM videos v WHERE v.user_id <> $1 AND ${SEEN} GROUP BY v.user_id, date_trunc('day', v.shared_at)
       UNION ALL
       SELECT 'playlist', p.created_at, p.user_id, NULL, p.id, p.name, NULL, 1
       FROM playlists p WHERE p.shared AND p.user_id <> $1
     ) n JOIN users u ON u.id = n.user_id
     WHERE n.at > now() - interval '60 days' ORDER BY n.at DESC LIMIT 50`,
    [user.id, user.notified_at]);

  app.get('/api/notices', async (req, res) => {
    const list = await notices(req.user);
    res.json({ notices: list });
  });
  app.get('/api/notices/count', async (req, res) => {
    res.json({ count: (await notices(req.user)).filter((n) => n.fresh).length });
  });
  app.post('/api/notices/seen', async (req, res) => {
    await db.one('UPDATE users SET notified_at = now() WHERE id = $1', [req.user.id]);
    res.json({});
  });

  return { listPlaylists };
}
