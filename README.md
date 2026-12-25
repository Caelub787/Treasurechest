# Treasure Chest

A private video feed for the family. Link a YouTube account and pick which of its videos to share, or have new ones show up on their own. Family can also post any YouTube link, like and comment, see who's watched, make playlists together, and search for videos, playlists or people. Everything plays right on the site.

## Putting it on Render

### 1. Make a free database (Neon)

Render's own free database gets deleted after about a month, so use Neon for this part.

1. Sign up at https://neon.com and make a project.
2. Press **Connect** and copy the connection string. It starts with `postgresql://`.

### 2. Get the Google keys

1. Go to https://console.cloud.google.com and make a project.
2. Search for **YouTube Data API v3** and turn it on.
3. Open **Google Auth Platform** and fill in the app name and your email. Pick **External** for who can use it.
4. Under **Clients**, create a client. Pick **Web application**. Copy the client ID and the client secret right away, since Google may not show the secret again.

### 3. Set it up on Render

1. On https://dashboard.render.com press **New**, then **Blueprint**, and pick this repository and the `main` branch. Render reads `render.yaml` for you.
2. Fill in what it asks for:

| Name | What goes in it |
| --- | --- |
| `ADMIN_EMAIL` | The one email that gets the admin page |
| `ADMIN_PASSWORD` | The password for that account |
| `FAMILY_PASSWORD` | The shared family password to start with |
| `DATABASE_URL` | The connection string from step 1 |
| `GOOGLE_CLIENT_ID` | From step 2 |
| `GOOGLE_CLIENT_SECRET` | From step 2 |

3. Deploy it, then copy the site's address, like `https://treasure-chest.onrender.com`.

### 4. Finish up at Google

Use your own address in place of `YOUR-SITE.onrender.com`.

1. Under **Clients**, open your client and add this to **Authorized redirect URIs**: `https://YOUR-SITE.onrender.com/auth/youtube/callback`
2. Under **Branding**, put `https://YOUR-SITE.onrender.com` as the home page and `https://YOUR-SITE.onrender.com/privacy` as both the privacy policy and terms links. Add `YOUR-SITE.onrender.com` under **Authorized domains** and save.
3. Under **Audience**, press **Publish app** so it says **In production**. The button stays off until Branding is filled in. If it stays on Testing, the YouTube link breaks every 7 days.

### 5. Link YouTube

The channel's owner makes an account on the site, clicks their circle in the top corner, and presses **Link my YouTube**. Google will warn that it hasn't checked the app. Press **Advanced**, then continue. Leave the YouTube box ticked. The next page is where they pick which videos to share and whether new ones get shared automatically (none, just unlisted, or everything). Nothing is shared until they choose. Private videos can't be shared, since YouTube won't play them for anybody else.

## Good to know

* The admin account is already made from `ADMIN_EMAIL` and `ADMIN_PASSWORD`, so sign in instead of joining.
* Locked out? Change `ADMIN_PASSWORD` or `FAMILY_PASSWORD` on Render and the site resets it to the new value.
* Don't change `SECRET_KEY`. Saved passwords and YouTube links can't be read without it.
* If you use your own domain, add a `BASE_URL` setting with the full address and update the redirect address at Google.
* On Render's free plan the site naps after 15 minutes without visitors and takes about a minute to wake up. New videos are checked for when somebody opens it, and every 10 minutes while it's awake.

## Getting it as an app

* **iPhone and iPad:** open the site in Safari, tap Share, then Add to Home Screen.
* **Android:** open the site in Chrome and tap Install when it asks, or use the menu. After that you can also share videos straight from the YouTube app to Treasure Chest.
* **Computer:** in Chrome or Edge, click the install icon at the right side of the address bar.

Updates show up on their own the next time or two the app is opened.

## Running it on your own computer

Copy `.env.example` to `.env`, fill in the first three lines, then:

    npm install
    npm run dev

It runs at http://localhost:3000 with its own little database, so nothing else is needed. Run the tests with `npm test`.
