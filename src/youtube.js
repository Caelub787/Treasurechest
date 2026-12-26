const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/youtube/v3';
const SCOPE = 'https://www.googleapis.com/auth/youtube.readonly';

// An error whose message is fine to show to the person using the site.
export class Friendly extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function parseVideoId(input) {
  const text = String(input ?? '').trim();
  const valid = (id) => (/^[\w-]{11}$/.test(id ?? '') ? id : null);
  if (valid(text)) return text;
  let url;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www|m|music)\./, '');
  const parts = url.pathname.split('/').filter(Boolean);
  if (host === 'youtu.be') return valid(parts[0]);
  if (host !== 'youtube.com' && host !== 'youtube-nocookie.com') return null;
  if (parts[0] === 'watch') return valid(url.searchParams.get('v'));
  if (['shorts', 'embed', 'live', 'v'].includes(parts[0])) return valid(parts[1]);
  return null;
}

export function parseDuration(iso) {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso ?? '');
  if (!m) return null;
  const [d, h, min, s] = m.slice(1).map((n) => Number(n ?? 0));
  return d * 86400 + h * 3600 + min * 60 + s || null;
}

// Setup mistakes on Google's side that trying again won't fix, so say what they are.
const SETUP = {
  invalid_client: 'Google didn\'t accept this site\'s client ID and secret. The site admin needs to copy them into Render again.',
  redirect_uri_mismatch: 'The redirect address saved at Google doesn\'t match this site. The site admin needs to fix it.',
  accessNotConfigured: 'YouTube Data API v3 isn\'t turned on in the Google project. The site admin needs to turn it on, then wait a few minutes.',
  quotaExceeded: 'This site has asked YouTube for too much today. Try again tomorrow.',
  youtubeSignupRequired: 'That Google account doesn\'t have a YouTube channel.',
};
SETUP.unauthorized_client = SETUP.invalid_client;

const basicThumb = (id) => `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;

function tidy(item) {
  const t = item.snippet.thumbnails ?? {};
  return {
    youtubeId: item.id,
    title: item.snippet.title,
    description: item.snippet.description ?? '',
    duration: parseDuration(item.contentDetails?.duration),
    thumb: (t.maxres ?? t.standard ?? t.high)?.url ?? basicThumb(item.id),
    publishedAt: item.snippet.publishedAt,
    privacy: item.status.privacyStatus,
    embeddable: item.status.embeddable !== false,
  };
}

export function makeYouTube({ db, vault, clientId, clientSecret, redirectUri }) {
  const ready = Boolean(clientId && clientSecret);
  const running = new Map();
  const send = (url, options = {}) => fetch(url, { ...options, signal: AbortSignal.timeout(15000) });

  async function tokenRequest(fields) {
    const res = await send(TOKEN_URL, {
      method: 'POST',
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...fields }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) return data;
    if (data.error === 'invalid_grant') {
      throw new Friendly('YouTube access ran out or was turned off. Link the account again to fix it.');
    }
    console.error(`Google token error ${res.status}: ${data.error}`);
    if (Object.hasOwn(SETUP, data.error)) throw new Friendly(SETUP[data.error]);
    throw new Error(`Google token error ${res.status}: ${data.error} ${data.error_description ?? ''}`);
  }

  async function api(path, params, token) {
    const res = await send(`${API}/${path}?${new URLSearchParams(params)}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) return data;
    const reason = data.error?.errors?.[0]?.reason;
    console.error(`YouTube ${path} error ${res.status} ${reason}: ${data.error?.message}`);
    const err = Object.hasOwn(SETUP, reason) ? new Friendly(SETUP[reason]) : new Error(`YouTube ${path} error ${res.status} ${reason}: ${data.error?.message}`);
    err.reason = reason;
    throw err;
  }

  async function accessToken(channel) {
    const refresh = vault.open(channel.token_sealed);
    if (!refresh) throw new Friendly('The saved YouTube access can\'t be read. Link the account again to fix it.');
    const data = await tokenRequest({ grant_type: 'refresh_token', refresh_token: refresh });
    return data.access_token;
  }

  function authUrl(state) {
    return `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: SCOPE,
      access_type: 'offline',
      prompt: 'consent select_account',
      state,
    })}`;
  }

  async function link(userId, code) {
    const tokens = await tokenRequest({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
    });
    if (!tokens.refresh_token || !tokens.scope?.includes(SCOPE)) {
      throw new Friendly('YouTube access wasn\'t allowed. Try again and make sure the YouTube box is ticked.');
    }
    const found = await api('channels', { part: 'snippet,contentDetails', mine: 'true' }, tokens.access_token);
    const channel = found.items?.[0];
    if (!channel) throw new Friendly('That Google account doesn\'t have a YouTube channel.');

    const taken = await db.one('SELECT user_id FROM channels WHERE youtube_channel_id = $1', [channel.id]);
    if (taken && taken.user_id !== userId) {
      throw new Friendly('That YouTube channel is already linked to someone else here.');
    }
    const row = await db.one(
      `INSERT INTO channels (user_id, youtube_channel_id, title, uploads_playlist, token_sealed, auto_share)
       VALUES ($1, $2, $3, $4, $5, 'none')
       ON CONFLICT (youtube_channel_id) DO UPDATE SET title = excluded.title,
         uploads_playlist = excluded.uploads_playlist, token_sealed = excluded.token_sealed, last_error = NULL
       RETURNING *`,
      [userId, channel.id, channel.snippet.title, channel.contentDetails.relatedPlaylists.uploads,
        vault.seal(tokens.refresh_token)],
    );
    return { id: row.id, problem: await sync(row) };
  }

  async function doSync(channel) {
    const token = await accessToken(channel);
    const found = new Set();
    let pageToken = '';
    do {
      let page;
      try {
        page = await api('playlistItems', {
          part: 'contentDetails', playlistId: channel.uploads_playlist, maxResults: 50, pageToken,
        }, token);
      } catch (err) {
        // YouTube answers this way for a channel that has never uploaded anything.
        if (err.reason !== 'playlistNotFound') throw err;
        page = {};
      }
      for (const item of page.items ?? []) found.add(item.contentDetails.videoId);
      pageToken = page.nextPageToken ?? '';
    } while (pageToken);

    const ids = [...found];
    const keep = [];
    for (let i = 0; i < ids.length; i += 50) {
      const batch = await api('videos', {
        part: 'snippet,contentDetails,status', id: ids.slice(i, i + 50).join(','), maxResults: 50,
      }, token);
      // Nobody else can play private videos, or ones that aren't allowed on other sites.
      const videos = (batch.items ?? []).map(tidy).filter((v) => v.privacy !== 'private' && v.embeddable);
      keep.push(...videos.map((v) => v.youtubeId));
      // The date stays put for videos already here, so one somebody posted by link doesn't jump around.
      await db.one(
        `INSERT INTO videos (youtube_id, title, description, duration, thumb, privacy, posted_at,
           user_id, channel_id, source, removed)
         SELECT v."youtubeId", v.title, v.description, v.duration, v.thumb, v.privacy, v."publishedAt",
           c.user_id, c.id, 'sync', NOT (c.auto_share = 'all' OR c.auto_share = v.privacy)
         FROM channels c, jsonb_to_recordset($2::text::jsonb) AS v("youtubeId" text, title text, description text,
           duration int, thumb text, privacy text, "publishedAt" timestamptz)
         WHERE c.id = $1
         ON CONFLICT (youtube_id) DO UPDATE SET title = excluded.title, description = excluded.description,
           duration = excluded.duration, thumb = excluded.thumb, privacy = excluded.privacy,
           user_id = excluded.user_id, channel_id = excluded.channel_id, source = 'sync', hidden = false`,
        [channel.id, JSON.stringify(videos)],
      );
    }
    // Anything deleted or made private on YouTube drops off the site too.
    await db.one('UPDATE videos SET hidden = true WHERE channel_id = $1 AND NOT (youtube_id = ANY($2::text[]))',
      [channel.id, keep]);
  }

  // Never throws. A problem is saved on the channel so it can be shown on the site.
  function sync(channel) {
    if (running.has(channel.id)) return running.get(channel.id);
    const job = (async () => {
      let problem = null;
      try {
        await doSync(channel);
      } catch (err) {
        console.error(`Sync failed for channel ${channel.id}:`, err.message);
        problem = err instanceof Friendly ? err.message : 'YouTube didn\'t answer properly. It will try again soon.';
      }
      try {
        await db.one('UPDATE channels SET last_sync = now(), last_error = $2 WHERE id = $1', [channel.id, problem]);
      } catch (err) {
        console.error('Could not save sync result:', err.message);
      }
      return problem;
    })().finally(() => running.delete(channel.id));
    running.set(channel.id, job);
    return job;
  }

  async function syncStale(minutes) {
    if (!ready) return;
    const due = await db.all(
      `SELECT * FROM channels WHERE last_sync IS NULL OR last_sync < now() - make_interval(mins => $1::int)`,
      [minutes],
    );
    await Promise.all(due.map(sync));
  }

  async function unlink(channel) {
    // Shared videos stay. The site has no reason to remember the rest.
    await db.one('DELETE FROM videos WHERE channel_id = $1 AND (removed OR hidden)', [channel.id]);
    await db.one('DELETE FROM channels WHERE id = $1', [channel.id]);
    const token = vault.open(channel.token_sealed);
    if (token) {
      await send('https://oauth2.googleapis.com/revoke', {
        method: 'POST', body: new URLSearchParams({ token }),
      }).catch(() => {});
    }
  }

  // Details for a pasted link. A linked account gives us everything. Without one,
  // YouTube's open lookup still gives the title and picture.
  async function lookup(id) {
    if (ready) {
      for (const channel of await db.all('SELECT * FROM channels WHERE last_error IS NULL ORDER BY id LIMIT 3')) {
        let found;
        try {
          found = await api('videos', { part: 'snippet,contentDetails,status', id }, await accessToken(channel));
        } catch (err) {
          console.error('Lookup through linked account failed:', err.message);
          continue;
        }
        const video = found.items?.[0] && tidy(found.items[0]);
        if (!video) throw new Friendly('YouTube can\'t find that video. It may be private or deleted.');
        if (video.privacy === 'private') {
          throw new Friendly('That video is private. Change it to Unlisted on YouTube and try again.');
        }
        if (!video.embeddable) throw new Friendly('The owner of that video doesn\'t let it play on other sites.');
        return video;
      }
    }
    const watch = `https://www.youtube.com/watch?v=${id}`;
    let res;
    try {
      res = await send(`https://www.youtube.com/oembed?${new URLSearchParams({ url: watch, format: 'json' })}`);
    } catch {
      throw new Friendly('Couldn\'t reach YouTube just now. Try again in a minute.', 502);
    }
    if (res.status === 401 || res.status === 403) {
      throw new Friendly('That video is private, or its owner doesn\'t let it play on other sites.');
    }
    if (res.status === 400 || res.status === 404) {
      throw new Friendly('YouTube can\'t find that video. Check the link and try again.');
    }
    if (!res.ok) throw new Friendly('Couldn\'t reach YouTube just now. Try again in a minute.', 502);
    const data = await res.json();
    return { youtubeId: id, title: data.title, description: '', duration: null, thumb: basicThumb(id) };
  }

  return { ready, authUrl, link, sync, syncStale, unlink, lookup };
}
