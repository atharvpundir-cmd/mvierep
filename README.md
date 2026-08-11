# CineScope

A movie reference site: **ratings, reviews, full cast, and where to watch** — which services
are streaming, renting or selling a film in your country right now.

No build step, no dependencies. Just Node.

```bash
node server.js      # → http://localhost:5173
```

It runs immediately with a bundled 20-film demo catalog. Add a free TMDB key to unlock the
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

4. Restart the server. The yellow demo banner disappears and everything goes live.

Either credential works — the short **API Key (v3)** as `TMDB_API_KEY`, or the long
**API Read Access Token (v4)** as `TMDB_TOKEN`.

---

## What's on the site

| Page | What you get |
| --- | --- |
| **Home** | Trending hero, plus rails for trending / in theatres / popular / top rated, and genre chips |
| **Search** | Titles, actors and directors — press `/` anywhere to jump to the box |
| **Genre** | Browse any of the 19 genres, sorted by popularity |
| **Film** | Rating dial, certification, runtime, overview, trailer, director & writers, box office |
| ↳ *Where to watch* | Grouped by **Stream / Free / Rent / Buy**, with service logos, per region |
| ↳ *Cast* | Top 24 billed, with character names; select anyone for their profile |
| ↳ *Reviews* | Community reviews with author scores, long ones collapsed behind "Read full review" |
| **Person** | Biography, birthplace, and their full acting and crew filmography |

The **region selector** in the header drives the whole where-to-watch panel — streaming rights
are territorial, so a film on Netflix in the UK may be a $3.99 rental in the US. Your choice is
remembered in `localStorage`.

---

## How it's put together

```
server.js          Node http server: static files + TMDB proxy + 5-minute cache
data/catalog.js    The 20-film offline demo catalog
public/
  index.html       App shell
  styles.css       Dark cinematic theme, responsive down to phones
  app.js           Hash-routed SPA — no framework, no bundler
```

Two decisions worth knowing about:

**The API key stays on the server.** The browser only ever talks to `/api/*` on localhost;
`server.js` attaches the credential and calls TMDB. Nothing sensitive reaches the client, so you
can put this on a real host without leaking your key.

**The demo catalog carries facts, not opinions or availability.** Bundled films include real
runtimes, cast and scores, but no reviews (those are other people's writing) and no streaming
providers — availability rotates monthly and is region-specific, so a stale copy would actively
mislead someone deciding what to watch tonight. Those two panels tell you they need a key
instead of showing something plausible and wrong.

---

## Deploying

Any host that runs Node works — set `TMDB_API_KEY` and `PORT` as environment variables rather
than shipping `.env` (it's gitignored for that reason).

```bash
TMDB_API_KEY=xxx PORT=8080 node server.js
```

---

## Attribution

This product uses the TMDB API but is not endorsed or certified by TMDB. Streaming availability
is provided by JustWatch through TMDB. Both are free for this kind of use; if you make the site
public, keep the attribution in the footer.
