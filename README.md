# CinePlus

A movie reference site: **ratings, reviews, full cast, and where to watch** — which services
are streaming, renting or selling a film in your country right now. Hollywood and Bollywood.

No build step, no dependencies. Just Node.

```bash
node server.js      # → http://localhost:5173
```

It runs immediately with a bundled 38-film demo catalog. Add a free TMDB key to unlock the
full database (about a million titles), community reviews, and live streaming availability.

---

## Getting the full database

1. Make a free account at [themoviedb.org](https://www.themoviedb.org/signup).
2. Go to **Settings → API** and request a key (choose "Developer"; personal/hobby use is
   accepted and approval is instant).
3. Copy the example env file and paste your key in:

   ```bash
   cp .env.example .env
   ```

   ```ini
   TMDB_API_KEY=your_key_here
   TMDB_REGION=US        # or GB, IN, AU, DE …
   ```

4. Restart the server. The demo banner disappears and everything goes live.

Either credential works — the short **API Key (v3)** as `TMDB_API_KEY`, or the long
**API Read Access Token (v4)** as `TMDB_TOKEN`.

---

## Signing in

The server creates one account on first run so the login page is usable straight away, and
prints the credentials to the console:

```
Seeded a starter account so you can sign in immediately:
  email:    atharv@cineplus.app
  password: CinePlus@2026
```

**Change that password**, or pick your own before the first run by setting `SEED_EMAIL` and
`SEED_PASSWORD` in `.env`. Anyone can also create their own account at `#/signup`.

How accounts are handled:

- Passwords are stored as **scrypt** verifiers with a random per-user salt, compared with a
  constant-time equality check. The plaintext is never written anywhere.
- Session tokens are 32 random bytes; only their **SHA-256 digest** is stored, so a leaked
  copy of `data/users.json` cannot be replayed as a login.
- The session cookie is `HttpOnly` and `SameSite=Lax`. Set `COOKIE_SECURE=1` behind HTTPS to
  add the `Secure` flag.
- The auth endpoints require a JSON content type, which is what stops a cross-site form post
  from reaching them.
- Failed logins are rate-limited per IP + email, and the error message is identical whether
  the account exists or the password was wrong — the form can't be used to find out who has
  signed up.

`data/users.json` is gitignored. It is the account database; don't commit it.

---

## What's on the site

| Page | What you get |
| --- | --- |
| **Home** | Trending hero, plus rails for trending / in theatres / Bollywood / popular / top rated, and genre chips |
| **Bollywood** | Hindi cinema on its own shelf: popular, highest rated, recent releases, and the classics |
| **Search** | Titles, actors and directors — press `/` anywhere to jump to the box |
| **Genre** | Browse any of the 19 genres, sorted by popularity |
| **Film** | Rating dial, certification, runtime, overview, trailer, director & writers, box office |
| ↳ *Where to watch* | Grouped by **Stream / Free / Rent / Buy**, with service logos, per region |
| ↳ *Cast* | Top 24 billed, with character names; select anyone for their profile |
| ↳ *Reviews* | Community reviews with author scores, long ones collapsed behind "Read full review" |
| **Person** | Biography, birthplace, and their full acting and crew filmography |
| **Sign in / Sign up** | Account creation and login |

The **region selector** in the header drives the whole where-to-watch panel — streaming rights
are territorial, so a film on Netflix in the UK may be a $3.99 rental in the US. Set it to
**IN** for Indian availability. Your choice is remembered in `localStorage`.

TMDB has no "Bollywood" flag, so the Bollywood shelf uses Hindi as the original language,
which is the usable proxy for it.

---

## Themes

Four palettes plus a system-following option, in the header:

| Theme | Look |
| --- | --- |
| **Bombay Night** *(default)* | Deep petrol teal, coral highlights |
| **Daylight** | Warm paper, burnt orange |
| **Noir** | Monochrome |
| **Neon** | Magenta and cyan on near-black violet |
| **Match system** | Follows `prefers-color-scheme` |

Every colour on the site resolves through CSS custom properties on `:root`, so a theme is
just one more block that redefines them — adding a fifth is a dozen lines in `styles.css`
and one entry in the `THEMES` list in `app.js`. The choice is saved to `localStorage` and
applied by a small inline script in `<head>`, so a non-default theme never flashes the
default palette on load.

---

## How it's put together

```
server.js          Node http server: static files + TMDB proxy + auth + 5-minute cache
data/catalog.js    The 38-film offline demo catalog (20 Hollywood, 18 Bollywood)
data/users.js      Account store: scrypt hashing, session tokens (gitignored JSON file)
public/
  index.html       App shell
  styles.css       Token-driven themes, responsive down to phones
  app.js           Hash-routed SPA — no framework, no bundler
```

Three decisions worth knowing about:

**The API key stays on the server.** The browser only ever talks to `/api/*`; `server.js`
attaches the credential and calls TMDB. Nothing sensitive reaches the client, so you can put
this on a real host without leaking your key.

**The demo catalog carries facts, not opinions or availability.** Bundled films include real
runtimes, cast and scores, but no reviews (those are other people's writing) and no streaming
providers — availability rotates monthly and is region-specific, so a stale copy would actively
mislead someone deciding what to watch tonight. Those two panels tell you they need a key
instead of showing something plausible and wrong.

**Accounts live in a JSON file, not a database.** This app has no other dependencies and a
single-process server, so a file guarded by a write queue is honest for the scale involved.
`data/users.js` is the whole storage layer; swap it for a real database and nothing else
changes.

---

## Deploying

Any host that runs Node works — set the environment variables rather than shipping `.env`
(it's gitignored for that reason).

```bash
TMDB_API_KEY=xxx SEED_PASSWORD=something-strong COOKIE_SECURE=1 PORT=8080 node server.js
```

### Vercel

The repo deploys as-is. `public/` is served from the CDN, and a rewrite in `vercel.json` sends
every `/api/*` request to `api/index.js`, which hands it to the same `handleRequest` the local
server uses, so there is one request
path to reason about. `server.js` only binds a port when run directly (`require.main`), which
is what lets the same file work in both places.

**One environment variable to set**, in **Project → Settings → Environment Variables**:

| Name | Value |
| --- | --- |
| `TMDB_API_KEY` | your key — without it the site serves the 38-film demo catalog |

Everything else is inferred. `TMDB_REGION` already defaults to `US`, and accounts switch
themselves off when `VERCEL` is set in the environment.

**Accounts are off in production, deliberately.** `data/users.js` persists to a JSON file, and
serverless filesystems are read-only with no shared state between instances — a signup would
appear to succeed and then vanish. So on Vercel `/api/auth/*` returns 503 and the client hides
the Sign in / Sign up UI, and nothing on the page is a dead end. Locally, accounts behave
exactly as documented above. Override the inference with `DISABLE_ACCOUNTS=1` to force them off
or `DISABLE_ACCOUNTS=0` to force them on. To make them genuinely work in production, swap the
internals of `data/users.js` for a hosted store; no other file changes.

Region is detected per visitor from the edge's `x-vercel-ip-country` header, so an Indian
visitor gets Indian streaming services without touching the selector. An explicit choice in the
header dropdown always wins and is remembered in `localStorage`.

Pushes to `main` deploy to production; pushes to any other branch get a preview URL.

---

## Attribution

This product uses the TMDB API but is not endorsed or certified by TMDB. Streaming availability
is provided by JustWatch through TMDB. Both are free for this kind of use; if you make the site
public, keep the attribution in the footer.
