export const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  key text PRIMARY KEY,
  value text NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id serial PRIMARY KEY,
  email text NOT NULL UNIQUE,
  name text NOT NULL,
  bio text NOT NULL DEFAULT '',
  color text NOT NULL,
  password_hash text NOT NULL,
  password_sealed text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen timestamptz
);
-- Each holds a code that changes with every new photo, so browsers know to fetch it again.
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS banner text;
CREATE TABLE IF NOT EXISTS photos (
  user_id int REFERENCES users(id) ON DELETE CASCADE,
  kind text,
  type text NOT NULL,
  data bytea NOT NULL,
  PRIMARY KEY (user_id, kind)
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS banned_emails (
  email text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS channels (
  id serial PRIMARY KEY,
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  youtube_channel_id text NOT NULL UNIQUE,
  title text NOT NULL,
  uploads_playlist text NOT NULL,
  token_sealed text NOT NULL,
  last_sync timestamptz,
  last_error text
);
-- Which new videos get shared on their own: none, unlisted or all. The rest wait for their
-- owner to pick them. Accounts linked before this was a choice keep sharing unlisted ones.
ALTER TABLE channels ADD COLUMN IF NOT EXISTS auto_share text NOT NULL DEFAULT 'unlisted';
-- It was a plain yes or no at first, and a database from back then still has it that way.
DO $$ BEGIN
  IF (SELECT atttypid = 'boolean'::regtype FROM pg_attribute
      WHERE attrelid = 'channels'::regclass AND attname = 'auto_share') THEN
    ALTER TABLE channels ALTER COLUMN auto_share DROP DEFAULT;
    ALTER TABLE channels ALTER COLUMN auto_share TYPE text USING CASE WHEN auto_share THEN 'unlisted' ELSE 'none' END;
    ALTER TABLE channels ALTER COLUMN auto_share SET DEFAULT 'unlisted';
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS videos (
  id serial PRIMARY KEY,
  youtube_id text NOT NULL UNIQUE,
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id int REFERENCES channels(id) ON DELETE SET NULL,
  source text NOT NULL,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  duration int,
  thumb text NOT NULL,
  posted_at timestamptz NOT NULL DEFAULT now(),
  hidden boolean NOT NULL DEFAULT false,
  removed boolean NOT NULL DEFAULT false -- on YouTube, but not shared here
);
ALTER TABLE videos ADD COLUMN IF NOT EXISTS privacy text NOT NULL DEFAULT 'unlisted';
CREATE INDEX IF NOT EXISTS videos_posted ON videos (posted_at DESC, id DESC);
CREATE TABLE IF NOT EXISTS comments (
  id serial PRIMARY KEY,
  video_id int NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS comments_video ON comments (video_id);
CREATE TABLE IF NOT EXISTS likes (
  video_id int REFERENCES videos(id) ON DELETE CASCADE,
  user_id int REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (video_id, user_id)
);
CREATE TABLE IF NOT EXISTS saves (
  video_id int REFERENCES videos(id) ON DELETE CASCADE,
  user_id int REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (video_id, user_id)
);
CREATE TABLE IF NOT EXISTS views (
  video_id int REFERENCES videos(id) ON DELETE CASCADE,
  user_id int REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (video_id, user_id)
);
ALTER TABLE likes ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE views ADD COLUMN IF NOT EXISTS viewed_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE views ADD COLUMN IF NOT EXISTS position int NOT NULL DEFAULT 0;
-- When the family first got to see it, which can be long after it went on YouTube.
ALTER TABLE videos ADD COLUMN IF NOT EXISTS shared_at timestamptz;
UPDATE videos SET shared_at = posted_at WHERE shared_at IS NULL;
ALTER TABLE videos ALTER COLUMN shared_at SET DEFAULT now();
ALTER TABLE comments ADD COLUMN IF NOT EXISTS parent_id int REFERENCES comments(id) ON DELETE CASCADE;
CREATE TABLE IF NOT EXISTS comment_likes (
  comment_id int REFERENCES comments(id) ON DELETE CASCADE,
  user_id int REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (comment_id, user_id)
);
CREATE TABLE IF NOT EXISTS playlists (
  id serial PRIMARY KEY,
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  shared boolean NOT NULL DEFAULT true,
  open boolean NOT NULL DEFAULT false, -- anybody in the family can add to it
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS playlist_videos (
  playlist_id int REFERENCES playlists(id) ON DELETE CASCADE,
  video_id int REFERENCES videos(id) ON DELETE CASCADE,
  added_by int REFERENCES users(id) ON DELETE SET NULL,
  position int NOT NULL,
  PRIMARY KEY (playlist_id, video_id)
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS notified_at timestamptz NOT NULL DEFAULT now();
`;

// Real Postgres when there's a DATABASE_URL. Otherwise an embedded one, so the
// site runs on a laptop with nothing to install.
export async function openDb(url, localPath) {
  let query;
  let exec;
  if (url) {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: url, max: 5 });
    // Hosted databases close idle connections. Without a listener that would crash the site.
    pool.on('error', (err) => console.error('Database connection dropped:', err.message));
    query = (sql, params) => pool.query(sql, params);
    exec = query;
  } else {
    const { PGlite } = await import('@electric-sql/pglite');
    const lite = new PGlite(localPath);
    query = (sql, params) => lite.query(sql, params);
    exec = (sql) => lite.exec(sql);
  }
  await exec(SCHEMA);
  return {
    all: async (sql, params) => (await query(sql, params)).rows,
    one: async (sql, params) => (await query(sql, params)).rows[0] ?? null,
  };
}
