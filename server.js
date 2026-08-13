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
  };
}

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
  async config() {
    return {
      live: LIVE,
      defaultRegion: DEFAULT_REGION,
      imageBase: 'https://image.tmdb.org/t/p',
      genres: genreMap,
    };
  },

  async home({ region }) {
    if (!LIVE) {
      const all = catalog.map(offlineCard);
      const byRating = [...all].sort((a, b) => b.rating - a.rating);
      return {
        hero: byRating[0],
        rails: [
          { title: 'Trending this week', items: all.slice(0, 10) },
          { title: 'Top rated', items: byRating.slice(0, 12) },
          { title: 'Modern classics', items: all.slice(10) },
        ],
      };
    }

    const [trending, popular, topRated, nowPlaying] = await Promise.all([
      tmdb('/trending/movie/week'),
      tmdb('/movie/popular', { region }),
      tmdb('/movie/top_rated'),
      tmdb('/movie/now_playing', { region }),
    ]);

    const trendingCards = (trending.results || []).map(toCard);
    return {
      hero: trendingCards.find((m) => m.backdrop) || trendingCards[0] || null,
      rails: [
        { title: 'Trending this week', items: trendingCards },
        { title: 'In theatres now', items: (nowPlaying.results || []).map(toCard) },
        { title: 'Popular right now', items: (popular.results || []).map(toCard) },
        { title: 'Top rated of all time', items: (topRated.results || []).map(toCard) },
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

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const { pathname } = url;

  if (!pathname.startsWith('/api/')) {
    await serveStatic(res, pathname);
    return;
  }

  const name = pathname.slice('/api/'.length).split('/')[0];
  const handler = Object.prototype.hasOwnProperty.call(routes, name) ? routes[name] : null;
  if (!handler) {
    sendJson(res, 404, { error: `Unknown endpoint: ${name}` });
    return;
  }

  const params = Object.fromEntries(url.searchParams);
  params.region = (params.region || DEFAULT_REGION).toUpperCase();

  try {
    sendJson(res, 200, await handler(params));
  } catch (err) {
    const status = err.status >= 400 && err.status < 600 ? err.status : 502;
    console.error(`[api/${name}]`, err.message);
    sendJson(res, status, { error: err.message || 'Upstream request failed' });
  }
});

server.listen(PORT, () => {
  console.log(`\n  CineScope  ->  http://localhost:${PORT}\n`);
  if (LIVE) {
    console.log(
      `  TMDB: live (${API_TOKEN ? 'v4 read token' : 'v3 api key'}), region ${DEFAULT_REGION}\n`
    );
  } else {
    console.log('  TMDB: no key found - serving the bundled demo catalog.');
    console.log('  Add TMDB_API_KEY=... to .env for live ratings, reviews and streaming.\n');
  }
});
