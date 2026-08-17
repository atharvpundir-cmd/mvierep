'use strict';

/**
 * CineScope - zero-dependency Node server.
 *
 * Serves the static frontend and proxies TMDB from the server side so the API
 * key is never shipped to the browser. With no key configured it falls back to
 * a small bundled catalog so the site is usable immediately.
 */

const http = require('http');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { catalog, genreMap } = require('./data/catalog');
const users = require('./data/users');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT) || 5173;

/* ------------------------------------------------------------------ config */

// Load .env into process.env without pulling in a dependency.
function loadEnvFile() {
  const file = path.join(ROOT, '.env');
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return;
  }
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}
loadEnvFile();

// TMDB accepts either a v3 API key (query param) or a v4 read token (bearer).
const API_KEY = (process.env.TMDB_API_KEY || '').trim();
const API_TOKEN = (process.env.TMDB_TOKEN || '').trim();
const LIVE = Boolean(API_KEY || API_TOKEN);
// Overridable so the live code path can be exercised against a local mock.
const TMDB_BASE = (process.env.TMDB_BASE || 'https://api.themoviedb.org/3').replace(/\/$/, '');
const DEFAULT_REGION = (process.env.TMDB_REGION || 'US').trim().toUpperCase();

// Accounts are backed by a JSON file on disk (see data/users.js). Read-only
// hosts cannot support that, and a signup that silently evaporates is worse
// than none, so the whole feature switches off there. The API refuses the
// endpoints and the client hides the UI.
//
// Vercel sets VERCEL=1 on every deployment, so the right default is inferred
// rather than configured - one less thing to get wrong in a dashboard. Set
// DISABLE_ACCOUNTS explicitly to force it either way: 1 off, 0 on.
const ACCOUNTS_ENABLED =
  process.env.DISABLE_ACCOUNTS === '1'
    ? false
    : process.env.DISABLE_ACCOUNTS === '0'
      ? true
      : !process.env.VERCEL;

/* -------------------------------------------------------------- tmdb fetch */

// Small TTL cache: TMDB rate-limits, and the rails re-request the same lists.
const cache = new Map();
const CACHE_TTL_MS = 5 * 60 * 1000;

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  return hit.value;
}

function cacheSet(key, value) {
  if (cache.size > 400) cache.clear();
  cache.set(key, { at: Date.now(), value });
}

async function tmdb(endpoint, params = {}) {
  const url = new URL(TMDB_BASE + endpoint);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  }
  if (!url.searchParams.has('language')) url.searchParams.set('language', 'en-US');
  if (API_KEY && !API_TOKEN) url.searchParams.set('api_key', API_KEY);

  const cacheKey = url.toString();
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  const headers = { accept: 'application/json' };
  if (API_TOKEN) headers.authorization = `Bearer ${API_TOKEN}`;

  const res = await fetch(url, { headers });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    const err = new Error(`TMDB ${res.status}: ${body.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  const json = await res.json();
  cacheSet(cacheKey, json);
  return json;
}

/* ------------------------------------------------------------- normalising */

// The frontend renders one movie shape; both TMDB and the bundled catalog map
// onto it so no view has to care where its data came from.
function toCard(m) {
  return {
    id: m.id,
    title: m.title || m.name || 'Untitled',
    year: (m.release_date || '').slice(0, 4) || null,
    poster: m.poster_path || null,
    backdrop: m.backdrop_path || null,
    rating: typeof m.vote_average === 'number' ? Math.round(m.vote_average * 10) / 10 : null,
    votes: m.vote_count || 0,
    overview: m.overview || '',
    genreIds: m.genre_ids || (m.genres || []).map((g) => g.id),
    industry: m.original_language === 'hi' ? 'Bollywood' : null,
  };
}

function offlineCard(m) {
  return {
    id: m.id,
    title: m.title,
    year: String(m.year),
    poster: null,
    backdrop: null,
    rating: m.rating,
    votes: m.votes,
    overview: m.overview,
    genreIds: m.genreIds,
    industry: m.industry || null,
  };
}

// TMDB has no "Bollywood" flag, so Hindi as the original language is the usable
// proxy. The vote floor keeps one-vote uploads out of the rated lists.
const HINDI_QUERY = (extra = {}) => ({
  with_original_language: 'hi',
  include_adult: 'false',
  'vote_count.gte': 50,
  ...extra,
});

function pickCertification(releaseDates, region) {
  const results = releaseDates?.results || [];
  const forRegion =
    results.find((r) => r.iso_3166_1 === region) || results.find((r) => r.iso_3166_1 === 'US');
  if (!forRegion) return null;
  const rated = (forRegion.release_dates || []).find((d) => d.certification);
  return rated ? rated.certification : null;
}

function pickTrailer(videos) {
  const list = (videos?.results || []).filter((v) => v.site === 'YouTube');
  const trailer =
    list.find((v) => v.type === 'Trailer' && v.official) ||
    list.find((v) => v.type === 'Trailer') ||
    list.find((v) => v.type === 'Teaser');
  return trailer ? { key: trailer.key, name: trailer.name } : null;
}

function normaliseProviders(block, region) {
  const forRegion = block?.results?.[region];
  if (!forRegion) return null;
  const map = (arr) =>
    (arr || []).map((p) => ({ id: p.provider_id, name: p.provider_name, logo: p.logo_path }));
  const out = {
    link: forRegion.link || null,
    stream: map(forRegion.flatrate),
    free: map(forRegion.free),
    ads: map(forRegion.ads),
    rent: map(forRegion.rent),
    buy: map(forRegion.buy),
  };
  const total =
    out.stream.length + out.free.length + out.ads.length + out.rent.length + out.buy.length;
  return total > 0 ? out : null;
}

/* ---------------------------------------------------------------- handlers */

const routes = {
  async config({ region }) {
    return {
      live: LIVE,
      // The region the dispatcher resolved for this request, which may have come
      // from the visitor's own geography rather than the server default.
      defaultRegion: region || DEFAULT_REGION,
      accounts: ACCOUNTS_ENABLED,
      imageBase: 'https://image.tmdb.org/t/p',
      genres: genreMap,
    };
  },

  async home({ region }) {
    if (!LIVE) {
      const all = catalog.map(offlineCard);
      const hollywood = all.filter((m) => m.industry !== 'Bollywood');
      const bollywood = all.filter((m) => m.industry === 'Bollywood');
      const byRating = [...all].sort((a, b) => b.rating - a.rating);
      return {
        hero: byRating[0],
        rails: [
          { title: 'Trending this week', items: hollywood.slice(0, 10) },
          { title: 'Bollywood favourites', items: bollywood, href: '#/bollywood' },
          { title: 'Top rated', items: byRating.slice(0, 12) },
          { title: 'Modern classics', items: hollywood.slice(10) },
        ],
      };
    }

    const [trending, popular, topRated, nowPlaying, bollywood] = await Promise.all([
      tmdb('/trending/movie/week'),
      tmdb('/movie/popular', { region }),
      tmdb('/movie/top_rated'),
      tmdb('/movie/now_playing', { region }),
      tmdb('/discover/movie', HINDI_QUERY({ sort_by: 'popularity.desc' })),
    ]);

    const trendingCards = (trending.results || []).map(toCard);
    return {
      hero: trendingCards.find((m) => m.backdrop) || trendingCards[0] || null,
      rails: [
        { title: 'Trending this week', items: trendingCards },
        { title: 'In theatres now', items: (nowPlaying.results || []).map(toCard) },
        {
          title: 'Bollywood right now',
          items: (bollywood.results || []).map(toCard),
          href: '#/bollywood',
        },
        { title: 'Popular right now', items: (popular.results || []).map(toCard) },
        { title: 'Top rated of all time', items: (topRated.results || []).map(toCard) },
      ],
    };
  },

  // Hindi-language cinema gets its own shelf rather than being buried in the
  // global popularity lists, which are overwhelmingly English-language.
  async bollywood() {
    if (!LIVE) {
      const all = catalog.filter((m) => m.industry === 'Bollywood').map(offlineCard);
      const byRating = [...all].sort((a, b) => b.rating - a.rating);
      const byYear = [...all].sort((a, b) => Number(b.year) - Number(a.year));
      return {
        hero: byRating[0] || null,
        rails: [
          { title: 'Essential Bollywood', items: all },
          { title: 'Highest rated', items: byRating.slice(0, 12) },
          { title: 'Newest first', items: byYear.slice(0, 12) },
          { title: 'The classics', items: byYear.filter((m) => Number(m.year) < 2005) },
        ],
      };
    }

    const thisYear = new Date().getUTCFullYear();
    const [popular, topRated, recent, classics] = await Promise.all([
      tmdb('/discover/movie', HINDI_QUERY({ sort_by: 'popularity.desc' })),
      tmdb(
        '/discover/movie',
        HINDI_QUERY({ sort_by: 'vote_average.desc', 'vote_count.gte': 200 })
      ),
      tmdb(
        '/discover/movie',
        HINDI_QUERY({
          sort_by: 'primary_release_date.desc',
          'primary_release_date.lte': new Date().toISOString().slice(0, 10),
          'vote_count.gte': 20,
        })
      ),
      tmdb(
        '/discover/movie',
        HINDI_QUERY({
          sort_by: 'vote_average.desc',
          'primary_release_date.lte': '2005-12-31',
          'vote_count.gte': 80,
        })
      ),
    ]);

    const cards = (d) => (d.results || []).map(toCard);
    const popularCards = cards(popular);
    return {
      hero: popularCards.find((m) => m.backdrop) || popularCards[0] || null,
      rails: [
        { title: 'Popular in Hindi cinema', items: popularCards },
        { title: 'Highest rated of all time', items: cards(topRated) },
        { title: `Released recently (${thisYear})`, items: cards(recent) },
        { title: 'The classics', items: cards(classics) },
      ],
    };
  },

  async search({ q, page }) {
    const query = (q || '').trim();
    if (!query) return { results: [], page: 1, totalPages: 0, totalResults: 0 };

    if (!LIVE) {
      const needle = query.toLowerCase();
      const results = catalog
        .filter(
          (m) =>
            m.title.toLowerCase().includes(needle) ||
            m.director.toLowerCase().includes(needle) ||
            m.cast.some((c) => c.name.toLowerCase().includes(needle))
        )
        .map(offlineCard);
      return { results, page: 1, totalPages: 1, totalResults: results.length };
    }

    const data = await tmdb('/search/movie', {
      query,
      page: page || 1,
      include_adult: 'false',
    });
    return {
      results: (data.results || []).map(toCard),
      page: data.page || 1,
      totalPages: data.total_pages || 0,
      totalResults: data.total_results || 0,
    };
  },

  async discover({ genre, sort, page, year }) {
    if (!LIVE) {
      const wanted = Number(genre);
      const results = catalog
        .filter((m) => !wanted || m.genreIds.includes(wanted))
        .map(offlineCard)
        .sort((a, b) => b.rating - a.rating);
      return { results, page: 1, totalPages: 1, totalResults: results.length };
    }

    const data = await tmdb('/discover/movie', {
      with_genres: genre || '',
      sort_by: sort || 'popularity.desc',
      page: page || 1,
      primary_release_year: year || '',
      include_adult: 'false',
      // Without a vote floor the "highest rated" sort returns obscure titles
      // with a single 10/10 vote.
      'vote_count.gte': sort === 'vote_average.desc' ? 300 : undefined,
    });
    return {
      results: (data.results || []).map(toCard),
      page: data.page || 1,
      totalPages: data.total_pages || 0,
      totalResults: data.total_results || 0,
    };
  },

  async movie({ id, region }) {
    const movieId = Number(id);
    if (!Number.isFinite(movieId)) {
      const err = new Error('Invalid movie id');
      err.status = 400;
      throw err;
    }

    if (!LIVE) {
      const m = catalog.find((x) => x.id === movieId);
      if (!m) {
        const err = new Error('That title is not in the demo catalog. Add a TMDB key for the full database.');
        err.status = 404;
        throw err;
      }
      return {
        ...offlineCard(m),
        tagline: m.tagline,
        runtime: m.runtime,
        certification: m.certification,
        status: 'Released',
        releaseDate: null,
        genres: m.genreIds.map((gid) => ({ id: gid, name: genreMap[gid] })).filter((g) => g.name),
        directors: m.director.split(' & ').map((name) => ({ id: null, name })),
        writers: [],
        cast: m.cast.map((c, i) => ({
          id: null,
          order: i,
          name: c.name,
          character: c.character,
          profile: null,
        })),
        trailer: null,
        providers: null,
        reviews: [],
        similar: catalog
          .filter((x) => x.id !== movieId && x.genreIds.some((g) => m.genreIds.includes(g)))
          .slice(0, 8)
          .map(offlineCard),
      };
    }

    const data = await tmdb(`/movie/${movieId}`, {
      append_to_response:
        'credits,reviews,videos,similar,recommendations,release_dates,watch/providers',
    });

    const credits = data.credits || {};
    const cast = (credits.cast || []).slice(0, 24).map((c) => ({
      id: c.id,
      order: c.order,
      name: c.name,
      character: c.character || '',
      profile: c.profile_path || null,
    }));
    const directors = (credits.crew || [])
      .filter((c) => c.job === 'Director')
      .map((c) => ({ id: c.id, name: c.name }));
    const writers = (credits.crew || [])
      .filter((c) => c.department === 'Writing')
      .slice(0, 4)
      .map((c) => ({ id: c.id, name: c.name, job: c.job }));

    const reviews = (data.reviews?.results || []).slice(0, 12).map((r) => ({
      id: r.id,
      author: r.author_details?.username || r.author || 'Anonymous',
      name: r.author_details?.name || '',
      avatar: r.author_details?.avatar_path || null,
      rating: r.author_details?.rating ?? null,
      content: r.content || '',
      createdAt: r.created_at || null,
      url: r.url || null,
    }));

    // Recommendations are better curated than /similar, so lead with them and
    // top up from /similar, de-duplicating.
    const similarPool = [...(data.recommendations?.results || []), ...(data.similar?.results || [])];
    const seen = new Set([movieId]);
    const similar = [];
    for (const m of similarPool) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      similar.push(toCard(m));
      if (similar.length >= 12) break;
    }

    return {
      ...toCard(data),
      tagline: data.tagline || '',
      runtime: data.runtime || null,
      status: data.status || null,
      releaseDate: data.release_date || null,
      budget: data.budget || 0,
      revenue: data.revenue || 0,
      homepage: data.homepage || null,
      imdbId: data.imdb_id || null,
      certification: pickCertification(data.release_dates, region),
      genres: (data.genres || []).map((g) => ({ id: g.id, name: g.name })),
      directors,
      writers,
      cast,
      trailer: pickTrailer(data.videos),
      providers: normaliseProviders(data['watch/providers'], region),
      reviews,
      similar,
    };
  },

  async person({ id }) {
    if (!LIVE) {
      const err = new Error('Cast profiles need a TMDB API key.');
      err.status = 501;
      throw err;
    }
    const personId = Number(id);
    if (!Number.isFinite(personId)) {
      const err = new Error('Invalid person id');
      err.status = 400;
      throw err;
    }

    const data = await tmdb(`/person/${personId}`, { append_to_response: 'movie_credits' });

    const acting = (data.movie_credits?.cast || [])
      .filter((m) => m.poster_path || (m.vote_count || 0) > 50)
      .sort((a, b) => (b.vote_count || 0) - (a.vote_count || 0))
      .slice(0, 20)
      .map((m) => ({ ...toCard(m), character: m.character || '' }));

    const crew = (data.movie_credits?.crew || [])
      .filter((m) => ['Director', 'Writer', 'Screenplay', 'Producer'].includes(m.job))
      .sort((a, b) => (b.vote_count || 0) - (a.vote_count || 0))
      .slice(0, 12)
      .map((m) => ({ ...toCard(m), job: m.job }));

    return {
      id: data.id,
      name: data.name,
      biography: data.biography || '',
      birthday: data.birthday || null,
      deathday: data.deathday || null,
      placeOfBirth: data.place_of_birth || null,
      knownFor: data.known_for_department || null,
      profile: data.profile_path || null,
      homepage: data.homepage || null,
      acting,
      crew,
    };
  },
};

/* ----------------------------------------------------------- http plumbing */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/* ----------------------------------------------------------------- auth i/o */

const SESSION_COOKIE = 'cineplus_session';
const MAX_BODY_BYTES = 8 * 1024;

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    out[part.slice(0, eq).trim()] = decodeURIComponent(part.slice(eq + 1).trim());
  }
  return out;
}

function setSessionCookie(res, token, maxAge) {
  // HttpOnly so a scripted XSS cannot read it; SameSite=Lax so it is not
  // attached to cross-site form posts. Secure is set only behind HTTPS,
  // otherwise the cookie would be dropped on http://localhost during dev.
  const secure = process.env.COOKIE_SECURE === '1' ? '; Secure' : '';
  res.setHeader(
    'set-cookie',
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`
  );
}

function clearSessionCookie(res) {
  res.setHeader('set-cookie', `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        const err = new Error('Request body too large');
        err.status = 413;
        // Stop accumulating but leave the socket up long enough to answer;
        // tearing it down here would surface as a connection reset instead.
        err.dropSocket = true;
        req.removeAllListeners('data');
        req.removeAllListeners('end');
        req.pause();
        reject(err);
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        const err = new Error('Body must be valid JSON');
        err.status = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

// Throttles password guessing per email+IP. In-memory, so it resets on restart
// - proportionate for a single-process app, and it costs an attacker far more
// than it costs a person who mistyped their password twice.
const loginAttempts = new Map();
const ATTEMPT_LIMIT = 8;
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;

function attemptKey(req, email) {
  const ip = req.socket.remoteAddress || '?';
  return `${ip}|${String(email || '').toLowerCase()}`;
}

function tooManyAttempts(key) {
  const rec = loginAttempts.get(key);
  if (!rec) return false;
  if (Date.now() - rec.first > ATTEMPT_WINDOW_MS) {
    loginAttempts.delete(key);
    return false;
  }
  return rec.count >= ATTEMPT_LIMIT;
}

function noteFailure(key) {
  const rec = loginAttempts.get(key);
  if (!rec || Date.now() - rec.first > ATTEMPT_WINDOW_MS) {
    loginAttempts.set(key, { count: 1, first: Date.now() });
  } else {
    rec.count++;
  }
  if (loginAttempts.size > 5000) loginAttempts.clear();
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function validateSignup({ name, email, password }) {
  const clean = { name: String(name || '').trim(), email: String(email || '').trim(), password: String(password || '') };
  if (clean.name.length < 2 || clean.name.length > 60) return 'Name must be 2-60 characters.';
  if (!EMAIL_RE.test(clean.email)) return 'Enter a valid email address.';
  if (clean.password.length < 8) return 'Password must be at least 8 characters.';
  if (clean.password.length > 200) return 'Password is too long.';
  return null;
}

async function handleAuth(req, res, url) {
  const action = url.pathname.slice('/api/auth/'.length);
  const cookies = parseCookies(req);

  if (action === 'me') {
    const user = users.userForToken(cookies[SESSION_COOKIE]);
    sendJson(res, 200, { user: users.publicUser(user) });
    return;
  }

  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Use POST for this endpoint.' });
    return;
  }

  // Requiring a JSON content type means a cross-site <form> post cannot reach
  // these handlers: forms can only send urlencoded/multipart, and anything
  // else triggers a CORS preflight this server never approves.
  if (!String(req.headers['content-type'] || '').includes('application/json')) {
    sendJson(res, 415, { error: 'Content-Type must be application/json.' });
    return;
  }

  if (action === 'logout') {
    users.destroySession(cookies[SESSION_COOKIE]);
    clearSessionCookie(res);
    sendJson(res, 200, { user: null });
    return;
  }

  const body = await readJsonBody(req);

  if (action === 'signup') {
    const problem = validateSignup(body);
    if (problem) {
      sendJson(res, 400, { error: problem });
      return;
    }
    if (users.findByEmail(body.email)) {
      sendJson(res, 409, { error: 'An account with that email already exists.' });
      return;
    }
    const user = users.createUser(body);
    const { token, maxAge } = users.createSession(user.id);
    setSessionCookie(res, token, maxAge);
    sendJson(res, 201, { user: users.publicUser(user) });
    return;
  }

  if (action === 'login') {
    const key = attemptKey(req, body.email);
    if (tooManyAttempts(key)) {
      sendJson(res, 429, { error: 'Too many attempts. Try again in 15 minutes.' });
      return;
    }

    const user = users.findByEmail(body.email);
    const ok = user && users.verifyPassword(String(body.password || ''), user.password);
    if (!ok) {
      noteFailure(key);
      // Deliberately identical for "no such account" and "wrong password", so
      // the form cannot be used to enumerate who has signed up.
      sendJson(res, 401, { error: 'Email or password is incorrect.' });
      return;
    }

    loginAttempts.delete(key);
    const { token, maxAge } = users.createSession(user.id);
    setSessionCookie(res, token, maxAge);
    sendJson(res, 200, { user: users.publicUser(user) });
    return;
  }

  sendJson(res, 404, { error: `Unknown auth endpoint: ${action}` });
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

async function serveStatic(res, pathname) {
  const rel = pathname === '/' ? '/index.html' : decodeURIComponent(pathname);
  // Resolve first, then verify containment, so `..` segments cannot escape.
  const target = path.resolve(PUBLIC_DIR, '.' + rel);
  if (target !== PUBLIC_DIR && !target.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403, { 'content-type': 'text/plain' });
    res.end('Forbidden');
    return;
  }

  let file = target;
  try {
    const stat = await fsp.stat(file);
    if (stat.isDirectory()) file = path.join(file, 'index.html');
  } catch {
    if (path.extname(rel)) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Not found');
      return;
    }
    // Extensionless unknown path: hand it to the SPA router.
    file = path.join(PUBLIC_DIR, 'index.html');
  }

  try {
    const data = await fsp.readFile(file);
    res.writeHead(200, {
      'content-type': MIME[path.extname(file)] || 'application/octet-stream',
      'content-length': data.length,
      'cache-control': 'no-cache',
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('Not found');
  }
}

// Exported so a serverless host can drive it directly. It is the same function
// the local http server runs, so there is one request path to reason about.
async function handleRequest(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const { pathname } = url;

  if (!pathname.startsWith('/api/')) {
    await serveStatic(res, pathname);
    return;
  }

  // Auth is path-segment routed and needs the raw req/res for cookies and the
  // request body, so it is handled before the query-param route table.
  if (pathname.startsWith('/api/auth/')) {
    if (!ACCOUNTS_ENABLED) {
      sendJson(res, 503, { error: 'Accounts are disabled on this deployment.' });
      return;
    }
    try {
      await handleAuth(req, res, url);
    } catch (err) {
      const status = err.status >= 400 && err.status < 600 ? err.status : 500;
      console.error('[api/auth]', err.message);
      if (err.dropSocket) {
        res.setHeader('connection', 'close');
        res.on('finish', () => req.destroy());
      }
      if (!res.headersSent) sendJson(res, status, { error: err.message || 'Request failed' });
    }
    return;
  }

  const name = pathname.slice('/api/'.length).split('/')[0];
  const handler = Object.prototype.hasOwnProperty.call(routes, name) ? routes[name] : null;
  if (!handler) {
    sendJson(res, 404, { error: `Unknown endpoint: ${name}` });
    return;
  }

  const params = Object.fromEntries(url.searchParams);
  // Streaming rights are territorial, so the region drives every where-to-watch
  // answer. A visitor's explicit choice wins; failing that we use the country the
  // edge resolved for them, so someone in India sees Indian services without
  // touching the selector. TMDB_REGION is the last resort.
  params.region = (params.region || geoRegion(req) || DEFAULT_REGION).toUpperCase();

  try {
    sendJson(res, 200, await handler(params));
  } catch (err) {
    const status = err.status >= 400 && err.status < 600 ? err.status : 502;
    console.error(`[api/${name}]`, err.message);
    sendJson(res, status, { error: err.message || 'Upstream request failed' });
  }
}

// Vercel and most CDNs attach the visitor's ISO country code to the request.
// Anything that is not two letters (including the "XX" some edges send for
// unknown) is discarded so it cannot poison the TMDB query.
function geoRegion(req) {
  const raw = req.headers['x-vercel-ip-country'] || req.headers['cf-ipcountry'] || '';
  const code = String(raw).trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) && code !== 'XX' ? code : null;
}

const server = http.createServer(handleRequest);

/* --------------------------------------------------------------- bootstrap */

// Only when run as a program. A serverless host imports this file for its
// exported handler, and must not bind a port - nor touch the account store,
// whose first write would fail on a read-only filesystem.
if (require.main === module) {
  const SEED = {
    name: process.env.SEED_NAME || 'Atharv Pundir',
    email: (process.env.SEED_EMAIL || 'atharv@cineplus.app').toLowerCase(),
    password: process.env.SEED_PASSWORD || 'CinePlus@2026',
  };
  const seeded = ACCOUNTS_ENABLED ? users.ensureAccount(SEED) : null;
  if (ACCOUNTS_ENABLED) users.pruneSessions();

  server.listen(PORT, () => {
    console.log(`\n  CinePlus  ->  http://localhost:${PORT}\n`);
    if (!ACCOUNTS_ENABLED) {
      console.log('  Accounts: disabled (DISABLE_ACCOUNTS=1)\n');
    } else if (seeded) {
      console.log('  Seeded a starter account so you can sign in immediately:');
      console.log(`    email:    ${seeded.email}`);
      console.log(`    password: ${seeded.password}`);
      console.log('  Change it, or set SEED_EMAIL / SEED_PASSWORD in .env before first run.\n');
    } else {
      console.log(`  Accounts: ${users.count()} registered (sign in at /#/login)\n`);
    }
    if (LIVE) {
      console.log(
        `  TMDB: live (${API_TOKEN ? 'v4 read token' : 'v3 api key'}), region ${DEFAULT_REGION}\n`
      );
    } else {
      console.log('  TMDB: no key found - serving the bundled demo catalog.');
      console.log('  Add TMDB_API_KEY=... to .env for live ratings, reviews and streaming.\n');
    }
  });
}

module.exports = { handler: handleRequest };
