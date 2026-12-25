import { makeVault } from './src/secrets.js';
import { openDb } from './src/db.js';
import { makeYouTube } from './src/youtube.js';
import { makeApp, prepare } from './src/app.js';

const env = process.env;
const production = env.NODE_ENV === 'production';
const port = Number(env.PORT || 3000);

const needed = ['ADMIN_EMAIL', 'ADMIN_PASSWORD', 'FAMILY_PASSWORD'];
if (production) needed.push('DATABASE_URL', 'SECRET_KEY');
const missing = needed.filter((name) => !env[name]?.trim());
if (missing.length) {
  console.error(`Missing settings: ${missing.join(', ')}. See the README for what goes in each one.`);
  process.exit(1);
}

const vault = makeVault(env.SECRET_KEY || 'only for running on your own computer');
const adminEmail = env.ADMIN_EMAIL.trim().toLowerCase();
const baseUrl = (env.BASE_URL || env.RENDER_EXTERNAL_URL || `http://localhost:${port}`).replace(/\/+$/, '');

const db = await openDb(env.DATABASE_URL?.trim(), './data');
await prepare({
  db, vault, adminEmail, adminPassword: env.ADMIN_PASSWORD, familyPassword: env.FAMILY_PASSWORD.trim(),
});
const youtube = makeYouTube({
  db,
  vault,
  clientId: env.GOOGLE_CLIENT_ID?.trim(),
  clientSecret: env.GOOGLE_CLIENT_SECRET?.trim(),
  redirectUri: `${baseUrl}/auth/youtube/callback`,
});

const check = () => youtube.syncStale(9).catch((err) => console.error('Sync check failed:', err.message));
setInterval(check, 10 * 60e3).unref();

makeApp({ db, vault, youtube, adminEmail, secure: production }).listen(port, '0.0.0.0', () => {
  console.log(`Treasure Chest is running at ${baseUrl}`);
  if (!youtube.ready) console.log('YouTube linking is off until GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set.');
  check();
});
