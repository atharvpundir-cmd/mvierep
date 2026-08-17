/**
 * CinePlus frontend.
 *
 * Hash-routed SPA, no build step. Routes:
 *   #/                 home
 *   #/search?q=...     search results
 *   #/genre/:id        browse by genre
 *   #/movie/:id        ratings, cast, reviews, where to watch
 *   #/person/:id       cast member profile
 */

const main = document.getElementById('main');
const progress = document.getElementById('progress');
const searchForm = document.getElementById('search-form');
const searchInput = document.getElementById('search-input');
const regionSelect = document.getElementById('region-select');
const themeSelect = document.getElementById('theme-select');
const demoBanner = document.getElementById('demo-banner');

const state = {
  config: { live: false, imageBase: 'https://image.tmdb.org/t/p', genres: {}, defaultRegion: 'US' },
  region: 'US',
  theme: 'bombay',
  user: null,
  token: 0, // guards against a slow response overwriting a newer view
};

// 'auto' is represented by removing data-theme entirely, which lets the
// prefers-color-scheme block in the stylesheet take over.
const THEMES = [
  ['bombay', 'Bombay Night'],
  ['daylight', 'Daylight'],
  ['noir', 'Noir'],
  ['neon', 'Neon'],
  ['auto', 'Match system'],
];

const REGIONS = [
  ['US', 'United States'], ['GB', 'United Kingdom'], ['CA', 'Canada'], ['AU', 'Australia'],
  ['IN', 'India'], ['IE', 'Ireland'], ['NZ', 'New Zealand'], ['DE', 'Germany'],
  ['FR', 'France'], ['ES', 'Spain'], ['IT', 'Italy'], ['NL', 'Netherlands'],
  ['SE', 'Sweden'], ['NO', 'Norway'], ['DK', 'Denmark'], ['PL', 'Poland'],
  ['PT', 'Portugal'], ['BR', 'Brazil'], ['MX', 'Mexico'], ['AR', 'Argentina'],
  ['JP', 'Japan'], ['KR', 'South Korea'], ['SG', 'Singapore'], ['ZA', 'South Africa'],
  ['AE', 'United Arab Emirates'],
];

/* ================================================================== helpers */

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
  );

const img = (path, size) => (path ? `${state.config.imageBase}/${size}${path}` : null);

const initials = (name) =>
  String(name || '?')
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0] || '')
    .join('')
    .toUpperCase();

function runtimeText(mins) {
  if (!mins) return null;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h ? `${h}h ${m}m` : `${m}m`;
}

function dateText(str) {
  if (!str) return '';
  const d = new Date(str);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
}

function moneyText(n) {
  if (!n) return null;
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${Math.round(n / 1e6)}M`;
  return `$${n.toLocaleString('en-US')}`;
}

function votesText(n) {
  if (!n) return '';
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k ratings`;
  return `${n} ratings`;
}

// Resolved through tokens rather than literals so the score ring recolours
// with the theme like everything else.
function ratingColor(r) {
  if (r >= 7.5) return 'var(--green)';
  if (r >= 6) return 'var(--brand)';
  if (r > 0) return 'var(--red)';
  return 'var(--track)';
}

// Deterministic placeholder art so demo-mode cards look intentional, not
// broken. Only the hue is derived here; saturation and lightness come from the
// active theme, so the tiles stay legible on a light background too.
function placeholderHues(seed) {
  let h = 0;
  for (let i = 0; i < String(seed).length; i++) h = (h * 31 + String(seed).charCodeAt(i)) >>> 0;
  const hue = h % 360;
  return { h: hue, h2: (hue + 40) % 360 };
}

const starSvg = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="m12 17.3-6.2 3.7 1.6-7L2 9.2l7.1-.6L12 2l2.9 6.6 7.1.6-5.4 4.8 1.6 7z"/></svg>`;
const playSvg = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M8 5.1v13.8c0 .8.9 1.3 1.5.8l10.4-6.9c.6-.4.6-1.2 0-1.6L9.5 4.3C8.9 3.8 8 4.3 8 5.1z"/></svg>`;
const tvSvg = `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.5" y="5" width="19" height="13" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8 21h8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`;

function setLoading(on) {
  progress.hidden = !on;
}

/* =================================================================== themes */

function applyTheme(name) {
  const known = THEMES.some(([id]) => id === name) ? name : 'bombay';
  state.theme = known;
  if (known === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = known;
  try {
    localStorage.setItem('cineplus:theme', known);
  } catch {}
}

/* ===================================================================== data */

async function api(endpoint, params = {}) {
  const url = new URL(`/api/${endpoint}`, location.origin);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  }
  url.searchParams.set('region', state.region);
  const res = await fetch(url);
  const data = await res.json().catch(() => ({ error: 'Malformed response from server' }));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

/* ============================================================== components */

// Monogram cover art for when there is no poster. The title sits in the caption
// below, so repeating it here would just read as a rendering bug.
function posterFallbackHtml(title) {
  const { h, h2 } = placeholderHues(title || 'x');
  const letter =
    (title || '?')
      .replace(/^(the|a|an)\s+/i, '')
      .trim()
      .charAt(0)
      .toUpperCase() || '?';
  return `<div class="poster-fallback" style="--ph-h:${h};--ph-h2:${h2}">
      <span class="ph-letter" aria-hidden="true">${esc(letter)}</span>
    </div>`;
}

function posterHtml(m, size = 'w342') {
  const src = img(m.poster, size);
  if (!src) return posterFallbackHtml(m.title);
  return `<img src="${esc(src)}" alt="" loading="lazy" decoding="async"
      data-fb="poster" data-fb-title="${esc(m.title)}" />`;
}

function cardHtml(m) {
  const rating = m.rating ? m.rating.toFixed(1) : null;
  const sub = [m.year, m.character || m.job].filter(Boolean).join(' · ');
  return `<a class="card" href="#/movie/${m.id}">
      <div class="poster">
        ${posterHtml(m)}
        ${rating ? `<span class="card-badge">${starSvg}${rating}</span>` : ''}
      </div>
      <div class="card-title">${esc(m.title)}</div>
      ${sub ? `<div class="card-meta">${esc(sub)}</div>` : ''}
    </a>`;
}

function railHtml(title, items, href) {
  if (!items?.length) return '';
  return `<section class="section">
      <div class="section-head">
        <h2>${esc(title)}</h2>
        ${href ? `<a class="faint" href="${esc(href)}">See all →</a>` : ''}
      </div>
      <div class="rail-wrap"><div class="rail">${items.map(cardHtml).join('')}</div></div>
    </section>`;
}

// Shared by the home and Bollywood views, which differ only in their copy.
function heroHtml(hero, eyebrow) {
  if (!hero) return '';
  const backdrop = img(hero.backdrop, 'w1280');
  const { h, h2 } = placeholderHues(hero.title);
  const bg = backdrop
    ? `background-image:url('${esc(backdrop)}')`
    : `background:linear-gradient(140deg, hsl(${h} var(--ph-s) var(--ph-l1)), hsl(${h2} var(--ph-s) var(--ph-l2)))`;

  return `<section class="hero">
      <div class="hero-bg" style="${bg}"></div>
      <div class="hero-body"><div class="inner">
        <div class="hero-eyebrow">${esc(eyebrow)}</div>
        <h1>${esc(hero.title)}</h1>
        <div class="factline">
          ${hero.rating ? `<span class="card-badge" style="position:static">${starSvg}${hero.rating.toFixed(1)}</span>` : ''}
          ${hero.year ? `<span>${esc(hero.year)}</span>` : ''}
        </div>
        <p class="hero-overview">${esc(hero.overview)}</p>
        <div class="btn-row">
          <a class="btn btn-primary" href="#/movie/${hero.id}">${tvSvg} Details &amp; where to watch</a>
        </div>
      </div></div>
    </section>`;
}

function ringHtml(rating) {
  const pct = Math.max(0, Math.min(10, rating || 0)) / 10;
  const r = 27;
  const circ = 2 * Math.PI * r;
  return `<div class="ring" style="--ring-color:${ratingColor(rating)}">
      <svg viewBox="0 0 62 62" aria-hidden="true">
        <circle class="track" cx="31" cy="31" r="${r}" />
        <circle class="bar" cx="31" cy="31" r="${r}"
          stroke-dasharray="${circ.toFixed(1)}"
          stroke-dashoffset="${(circ * (1 - pct)).toFixed(1)}" />
      </svg>
      <div class="value">${rating ? rating.toFixed(1) : '—'}<sup>/10</sup></div>
    </div>`;
}

function genreChipsHtml(activeId) {
  const entries = Object.entries(state.config.genres);
  if (!entries.length) return '';
  return `<div class="chip-row">
      ${entries
        .map(
          ([id, name]) =>
            `<a class="chip" href="#/genre/${id}" ${
              String(activeId) === id ? 'aria-current="true"' : ''
            }>${esc(name)}</a>`
        )
        .join('')}
    </div>`;
}

function stateHtml({ title, body, action }) {
  return `<div class="page"><div class="state">
      <h2>${esc(title)}</h2>
      ${body ? `<p>${body}</p>` : ''}
      ${action || ''}
    </div></div>`;
}

function skeletonGrid(n = 12) {
  return `<div class="page"><div class="section"><div class="grid">
      ${Array.from({ length: n }, () => `<div><div class="skeleton skeleton-poster"></div></div>`).join('')}
    </div></div></div>`;
}

/* =================================================================== views */

async function viewHome() {
  main.innerHTML = skeletonGrid(10);
  const data = await api('home');

  const eyebrow = state.config.live ? 'Trending now' : 'Highest rated in the demo catalog';

  main.innerHTML = `${heroHtml(data.hero, eyebrow)}<div class="page">
      <section class="section">
        <div class="section-head"><h2>Browse by genre</h2></div>
        ${genreChipsHtml(null)}
      </section>
      ${data.rails.map((r) => railHtml(r.title, r.items, r.href)).join('')}
    </div>`;
}

async function viewBollywood() {
  main.innerHTML = skeletonGrid(10);
  const data = await api('bollywood');

  main.innerHTML = `${heroHtml(data.hero, 'Bollywood')}<div class="page">
      <section class="section">
        <div class="section-head"><h2>Hindi cinema</h2></div>
        <p class="muted" style="max-width:62ch">
          Ratings, reviews, full cast and streaming availability for Bollywood, the same as
          everywhere else on the site. Set your region to <strong>IN</strong> in the header for
          accurate Indian streaming options.
        </p>
      </section>
      ${data.rails.map((r) => railHtml(r.title, r.items)).join('')}
    </div>`;

  document.title = 'Bollywood — CinePlus';
}

async function viewSearch(query) {
  searchInput.value = query;
  if (!query) {
    main.innerHTML = stateHtml({ title: 'Search for a film', body: 'Type a title, an actor or a director.' });
    return;
  }
  main.innerHTML = skeletonGrid();
  const data = await api('search', { q: query });

  if (!data.results.length) {
    main.innerHTML = stateHtml({
      title: `No results for “${esc(query)}”`,
      body: state.config.live
        ? 'Check the spelling, or try a shorter query.'
        : 'The demo catalog only has 20 films. Add a TMDB key to search the full database.',
      action: '<a class="btn" href="#/">Back to home</a>',
    });
    return;
  }

  main.innerHTML = `<div class="page"><section class="section">
      <div class="section-head">
        <h2>Results for “${esc(query)}”</h2>
        <span class="faint">${data.totalResults.toLocaleString('en-US')} found</span>
      </div>
      <div class="grid">${data.results.map(cardHtml).join('')}</div>
    </section></div>`;
}

async function viewGenre(genreId) {
  main.innerHTML = skeletonGrid();
  const data = await api('discover', { genre: genreId, sort: 'popularity.desc' });
  const name = state.config.genres[genreId] || 'Genre';

  main.innerHTML = `<div class="page">
      <section class="section">
        <div class="section-head"><h2>${esc(name)}</h2></div>
        ${genreChipsHtml(genreId)}
      </section>
      <section class="section">
        ${
          data.results.length
            ? `<div class="grid">${data.results.map(cardHtml).join('')}</div>`
            : '<p class="muted">Nothing to show for this genre.</p>'
        }
      </section>
    </div>`;
}

function watchSectionHtml(movie) {
  const groups = [
    ['stream', 'Stream', 'tag-stream', 'Included with subscription'],
    ['free', 'Free', 'tag-free', 'Free to watch'],
    ['ads', 'Free with ads', 'tag-free', 'Free, ad-supported'],
    ['rent', 'Rent', 'tag-rent', 'Available to rent'],
    ['buy', 'Buy', 'tag-buy', 'Available to purchase'],
  ];

  const regionName = REGIONS.find(([c]) => c === state.region)?.[1] || state.region;

  let inner;
  if (!state.config.live) {
    inner = `<p class="watch-empty">
        Streaming availability is live data — it changes every month and differs by country, so it
        isn’t bundled with the demo. Add a TMDB API key and this panel fills in with every service
        carrying the film in your region.
      </p>`;
  } else if (!movie.providers) {
    inner = `<p class="watch-empty">
        No streaming, rental or purchase options listed in <strong>${esc(regionName)}</strong> right
        now. Try another region from the selector in the header.
      </p>`;
  } else {
    const body = groups
      .filter(([key]) => movie.providers[key]?.length)
      .map(([key, label, tagClass, desc]) => {
        const chips = movie.providers[key]
          .map((p) => {
            const logo = img(p.logo, 'w92');
            const art = logo
              ? `<img src="${esc(logo)}" alt="" loading="lazy"
                   data-fb="fallback-logo" data-fb-text="${esc(initials(p.name))}" />`
              : `<span class="fallback-logo">${esc(initials(p.name))}</span>`;
            const href = movie.providers.link;
            return href
              ? `<a class="provider" href="${esc(href)}" target="_blank" rel="noopener noreferrer"
                   title="${esc(`${label} on ${p.name}`)}">${art}<span>${esc(p.name)}</span></a>`
              : `<span class="provider">${art}<span>${esc(p.name)}</span></span>`;
          })
          .join('');
        return `<div class="watch-group">
            <div class="watch-group-label"><span class="tag ${tagClass}">${esc(label)}</span> ${esc(desc)}</div>
            <div class="providers">${chips}</div>
          </div>`;
      })
      .join('');
    inner = body || `<p class="watch-empty">No options listed in ${esc(regionName)}.</p>`;
  }

  return `<section class="section"><div class="watch">
      <div class="watch-head">
        <h2>${tvSvg} Where to watch</h2>
        <span class="faint">${esc(regionName)} · via JustWatch</span>
      </div>
      ${inner}
    </div></section>`;
}

function castSectionHtml(movie) {
  if (!movie.cast.length) return '';
  const cards = movie.cast
    .map((c) => {
      const photo = img(c.profile, 'w185');
      // alt is empty on purpose: the name is rendered directly beneath.
      const art = photo
        ? `<img src="${esc(photo)}" alt="" loading="lazy" decoding="async"
             data-fb="cast-initials" data-fb-text="${esc(initials(c.name))}" />`
        : `<div class="cast-initials">${esc(initials(c.name))}</div>`;
      const inner = `<div class="cast-photo">${art}</div>
          <div class="cast-name">${esc(c.name)}</div>
          ${c.character ? `<div class="cast-role">${esc(c.character)}</div>` : ''}`;
      return c.id
        ? `<a class="cast-card" href="#/person/${c.id}">${inner}</a>`
        : `<div class="cast-card">${inner}</div>`;
    })
    .join('');

  return `<section class="section">
      <div class="section-head">
        <h2>Cast</h2>
        ${state.config.live ? '<span class="faint">Select anyone for their full filmography</span>' : ''}
      </div>
      <div class="cast-rail">${cards}</div>
    </section>`;
}

function reviewsSectionHtml(movie) {
  let inner;
  if (!state.config.live) {
    inner = `<p class="muted">Reviews come from TMDB’s community and aren’t bundled with the demo
      catalog. Add an API key to read them here.</p>`;
  } else if (!movie.reviews.length) {
    inner = `<p class="muted">No written reviews yet for this title — the ${movie.rating ? movie.rating.toFixed(1) : ''}
      score above still reflects ${esc(votesText(movie.votes) || 'community votes')}.</p>`;
  } else {
    inner = `<div class="reviews">${movie.reviews
      .map((r) => {
        const avatarSrc = r.avatar?.startsWith('/http')
          ? r.avatar.slice(1)
          : img(r.avatar, 'w185');
        const avatar = avatarSrc
          ? `<img class="review-avatar" src="${esc(avatarSrc)}" alt="" loading="lazy"
               data-fb="review-avatar-initials" data-fb-text="${esc(initials(r.name || r.author))}" />`
          : `<div class="review-avatar-initials">${esc(initials(r.name || r.author))}</div>`;
        const long = r.content.length > 620;
        return `<article class="review">
            <div class="review-head">
              ${avatar}
              <div class="review-who">
                <div class="review-author">${esc(r.name || r.author)}</div>
                <div class="review-date">${esc(dateText(r.createdAt))}</div>
              </div>
              ${
                r.rating != null
                  ? `<span class="review-score">${starSvg}${esc(r.rating)}/10</span>`
                  : ''
              }
            </div>
            <div class="review-body${long ? ' clamped' : ''}">${esc(r.content)}</div>
            ${long ? '<button class="review-more" type="button">Read full review</button>' : ''}
          </article>`;
      })
      .join('')}</div>`;
  }

  return `<section class="section">
      <div class="section-head">
        <h2>Reviews</h2>
        ${movie.reviews.length ? `<span class="faint">${movie.reviews.length} shown</span>` : ''}
      </div>
      ${inner}
    </section>`;
}

async function viewMovie(id) {
  main.innerHTML = `<div class="page"><div class="state"><div class="spinner"></div>Loading…</div></div>`;
  const m = await api('movie', { id });

  const backdrop = img(m.backdrop, 'w1280');
  const facts = [
    m.year,
    runtimeText(m.runtime),
    m.genres.map((g) => g.name).join(', '),
  ].filter(Boolean);

  const crew = [];
  if (m.directors?.length) {
    crew.push({ label: m.directors.length > 1 ? 'Directors' : 'Director', people: m.directors });
  }
  if (m.writers?.length) {
    const unique = [...new Map(m.writers.map((w) => [w.name, w])).values()].slice(0, 3);
    crew.push({ label: 'Writing', people: unique });
  }

  const money = [
    m.revenue ? `Box office ${moneyText(m.revenue)}` : null,
    m.budget ? `Budget ${moneyText(m.budget)}` : null,
  ].filter(Boolean);

  main.innerHTML = `
    <div class="detail-hero">
      ${backdrop ? `<div class="detail-backdrop" style="background-image:url('${esc(backdrop)}')"></div>` : ''}
      <div class="page"><div class="detail-grid">
        <div class="detail-poster">${posterHtml(m, 'w500')}</div>
        <div>
          <h1 class="detail-title">${esc(m.title)} ${m.year ? `<span class="year">(${esc(m.year)})</span>` : ''}</h1>
          ${m.tagline ? `<p class="detail-tagline">${esc(m.tagline)}</p>` : ''}

          <div class="factline">
            ${m.certification ? `<span class="cert">${esc(m.certification)}</span>` : ''}
            ${facts.map((f) => `<span>${esc(f)}</span>`).join('<span class="dot">·</span>')}
          </div>

          <div class="score-row">
            <div class="score">
              ${ringHtml(m.rating)}
              <div class="score-label">
                <strong>${m.rating ? 'Audience score' : 'Not yet rated'}</strong>
                <span class="faint">${esc(votesText(m.votes) || 'No ratings yet')}</span>
              </div>
            </div>
            ${
              m.trailer
                ? `<button class="btn" type="button" id="trailer-btn"
                     data-key="${esc(m.trailer.key)}">${playSvg} Watch trailer</button>`
                : ''
            }
            ${
              m.imdbId
                ? `<a class="btn" href="https://www.imdb.com/title/${esc(m.imdbId)}/"
                     target="_blank" rel="noopener noreferrer">IMDb</a>`
                : ''
            }
          </div>

          ${m.overview ? `<p class="overview-text">${esc(m.overview)}</p>` : ''}

          ${
            crew.length
              ? `<div class="crew-line">${crew
                  .map(
                    (c) => `<div><span>${esc(c.label)}</span><strong>${c.people
                      .map((p) =>
                        p.id
                          ? `<a href="#/person/${p.id}">${esc(p.name)}</a>`
                          : esc(p.name)
                      )
                      .join(', ')}</strong></div>`
                  )
                  .join('')}</div>`
              : ''
          }
          ${money.length ? `<p class="faint" style="font-size:.86rem">${esc(money.join('  ·  '))}</p>` : ''}
        </div>
      </div></div>
    </div>

    <div class="page">
      ${watchSectionHtml(m)}
      ${castSectionHtml(m)}
      ${reviewsSectionHtml(m)}
      ${railHtml('More like this', m.similar)}
    </div>`;

  document.title = `${m.title}${m.year ? ` (${m.year})` : ''} — CinePlus`;
}

async function viewPerson(id) {
  main.innerHTML = `<div class="page"><div class="state"><div class="spinner"></div>Loading…</div></div>`;
  const p = await api('person', { id });

  const photo = img(p.profile, 'w342');
  const facts = [
    p.knownFor ? ['Known for', p.knownFor] : null,
    p.birthday ? ['Born', dateText(p.birthday) + (p.placeOfBirth ? ` · ${p.placeOfBirth}` : '')] : null,
    p.deathday ? ['Died', dateText(p.deathday)] : null,
  ].filter(Boolean);

  const longBio = p.biography.length > 900;

  main.innerHTML = `<div class="page"><div class="section person-grid">
      <div>
        <div class="person-photo">
          ${
            photo
              ? `<img src="${esc(photo)}" alt="" data-fb="cast-initials"
                   data-fb-text="${esc(initials(p.name))}" />`
              : `<div class="cast-initials">${esc(initials(p.name))}</div>`
          }
        </div>
        <div class="person-facts">
          ${facts.map(([k, v]) => `<div><span>${esc(k)}</span>${esc(v)}</div>`).join('')}
        </div>
      </div>
      <div>
        <h1 class="detail-title" style="font-size:clamp(1.7rem,3.4vw,2.4rem)">${esc(p.name)}</h1>
        ${
          p.biography
            ? `<div class="section" style="margin-top:1.2rem">
                 <h2 style="margin-bottom:.7rem">Biography</h2>
                 <div class="bio${longBio ? ' clamped' : ''}" id="bio">${esc(p.biography)}</div>
                 ${longBio ? '<button class="review-more" type="button" id="bio-more">Read more</button>' : ''}
               </div>`
            : ''
        }
      </div>
    </div>
    ${railHtml('Acting credits', p.acting)}
    ${railHtml('Also worked on', p.crew)}
    </div>`;

  document.title = `${p.name} — CinePlus`;
}

/* ===================================================================== auth */

// Always JSON, never a form post: the server rejects other content types,
// which is what stops a cross-site form from reaching these endpoints.
async function authApi(action, body) {
  const res = await fetch(`/api/auth/${action}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({ error: 'Malformed response from server' }));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function renderAccount() {
  const el = document.getElementById('account');
  if (!el) return;

  // Deployments without a writable account store report accounts: false. Leave
  // the slot empty rather than offering a sign-in that cannot work.
  if (state.config.accounts === false) {
    el.innerHTML = '';
    return;
  }

  if (state.user) {
    el.innerHTML = `<div class="account-in">
        <span class="avatar" aria-hidden="true">${esc(initials(state.user.name))}</span>
        <span class="account-name" title="${esc(state.user.email)}">${esc(state.user.name)}</span>
        <button class="btn btn-sm" type="button" id="logout-btn">Sign out</button>
      </div>`;
  } else {
    el.innerHTML = `<a class="btn btn-sm" href="#/login">Sign in</a>
      <a class="btn btn-sm btn-primary" href="#/signup">Sign up</a>`;
  }
}

function authFormHtml({ title, subtitle, fields, submit, alt, note }) {
  return `<div class="auth-wrap"><div class="auth-card">
      <h1>${esc(title)}</h1>
      <p class="auth-sub">${esc(subtitle)}</p>
      <div id="auth-error" hidden></div>
      <form id="auth-form" novalidate>
        ${fields}
        <button class="btn btn-primary auth-submit" type="submit" id="auth-submit">${esc(submit)}</button>
      </form>
      <p class="auth-alt">${alt}</p>
      ${note ? `<p class="auth-note">${note}</p>` : ''}
    </div></div>`;
}

function showAuthError(message) {
  const box = document.getElementById('auth-error');
  if (!box) return;
  box.className = 'auth-error';
  box.textContent = message;
  box.hidden = false;
}

// Both auth views share a submit path: disable, POST, then either land the user
// back where they came from or surface the server's message verbatim.
function wireAuthForm(action, collect) {
  const form = document.getElementById('auth-form');
  const submit = document.getElementById('auth-submit');
  const original = submit.textContent;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    document.getElementById('auth-error').hidden = true;
    submit.disabled = true;
    submit.textContent = 'Working…';

    try {
      const { user } = await authApi(action, collect(form));
      state.user = user;
      renderAccount();
      const back = sessionStorage.getItem('cineplus:after-auth');
      sessionStorage.removeItem('cineplus:after-auth');
      location.hash = back && !back.startsWith('#/login') && !back.startsWith('#/signup') ? back : '#/';
    } catch (err) {
      showAuthError(err.message);
      submit.disabled = false;
      submit.textContent = original;
    }
  });
}

function viewLogin() {
  if (state.user) {
    location.hash = '#/';
    return;
  }

  main.innerHTML = authFormHtml({
    title: 'Welcome back',
    subtitle: 'Sign in to your CinePlus account.',
    fields: `
      <label class="field">
        <span>Email</span>
        <input type="email" name="email" autocomplete="email" required autofocus />
      </label>
      <label class="field">
        <span>Password</span>
        <input type="password" name="password" autocomplete="current-password" required />
      </label>`,
    submit: 'Sign in',
    alt: 'New here? <a href="#/signup">Create an account</a>',
    // Deliberately not naming the seeded account here - the credentials are
    // printed to the server console on first run and listed in the README,
    // which keeps the login form from advertising who has an account.
    note: '',
  });

  wireAuthForm('login', (form) => ({
    email: form.email.value,
    password: form.password.value,
  }));

  document.title = 'Sign in — CinePlus';
}

function viewSignup() {
  if (state.user) {
    location.hash = '#/';
    return;
  }

  main.innerHTML = authFormHtml({
    title: 'Create your account',
    subtitle: 'Free, and it stays on this server — no third party involved.',
    fields: `
      <label class="field">
        <span>Name</span>
        <input type="text" name="name" autocomplete="name" required autofocus />
      </label>
      <label class="field">
        <span>Email</span>
        <input type="email" name="email" autocomplete="email" required />
      </label>
      <label class="field">
        <span>Password</span>
        <input type="password" name="password" autocomplete="new-password" required minlength="8" />
        <span class="field-hint">At least 8 characters.</span>
      </label>`,
    submit: 'Create account',
    alt: 'Already have an account? <a href="#/login">Sign in</a>',
  });

  wireAuthForm('signup', (form) => ({
    name: form.name.value,
    email: form.email.value,
    password: form.password.value,
  }));

  document.title = 'Sign up — CinePlus';
}

/* =================================================================== router */

function parseHash() {
  const raw = location.hash.replace(/^#/, '') || '/';
  const [pathPart, queryPart] = raw.split('?');
  const segments = pathPart.split('/').filter(Boolean);
  return { segments, query: new URLSearchParams(queryPart || '') };
}

function markActiveNav(segments) {
  const current = segments.length === 0 ? 'home' : segments[0];
  for (const link of document.querySelectorAll('.nav-link')) {
    if (link.dataset.nav === current) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}

async function route() {
  const { segments, query } = parseHash();
  const myToken = ++state.token;
  document.title = 'CinePlus — ratings, reviews, cast & where to watch';
  setLoading(true);
  markActiveNav(segments);

  try {
    if (segments.length === 0) {
      await viewHome();
    } else if (segments[0] === 'bollywood') {
      await viewBollywood();
    } else if (segments[0] === 'login' || segments[0] === 'signup') {
      // A bookmarked or hand-typed auth link must not land on a dead form when
      // the deployment has accounts switched off.
      if (state.config.accounts === false) {
        location.replace('#/');
        return;
      }
      if (segments[0] === 'login') viewLogin();
      else viewSignup();
    } else if (segments[0] === 'search') {
      await viewSearch(query.get('q') || '');
    } else if (segments[0] === 'genre' && segments[1]) {
      await viewGenre(segments[1]);
    } else if (segments[0] === 'movie' && segments[1]) {
      await viewMovie(segments[1]);
    } else if (segments[0] === 'person' && segments[1]) {
      await viewPerson(segments[1]);
    } else {
      main.innerHTML = stateHtml({
        title: 'Page not found',
        body: 'That link doesn’t point anywhere.',
        action: '<a class="btn" href="#/">Back to home</a>',
      });
    }
  } catch (err) {
    if (myToken !== state.token) return; // a newer navigation already won
    main.innerHTML = stateHtml({
      title: 'Something went wrong',
      body: esc(err.message),
      action: '<a class="btn" href="#/">Back to home</a>',
    });
  } finally {
    if (myToken === state.token) setLoading(false);
  }

  if (segments[0] !== 'search') searchInput.value = '';
  window.scrollTo({ top: 0, behavior: 'instant' });
}

/* ================================================================== events */

searchForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const q = searchInput.value.trim();
  if (q) location.hash = `#/search?q=${encodeURIComponent(q)}`;
});

regionSelect.addEventListener('change', () => {
  state.region = regionSelect.value;
  try {
    localStorage.setItem('cineplus:region', state.region);
  } catch {}
  route();
});

themeSelect.addEventListener('change', () => applyTheme(themeSelect.value));

// TMDB occasionally serves an artwork path that 404s. Swap in the same fallback
// the no-artwork case uses rather than leaving a broken-image icon on the page.
// Capture phase: error events from <img> do not bubble.
document.addEventListener(
  'error',
  (e) => {
    const el = e.target;
    if (!(el instanceof HTMLImageElement) || !el.dataset.fb) return;
    const kind = el.dataset.fb;

    let replacement;
    if (kind === 'poster') {
      const holder = document.createElement('div');
      holder.innerHTML = posterFallbackHtml(el.dataset.fbTitle || '');
      replacement = holder.firstElementChild;
    } else {
      replacement = document.createElement('div');
      replacement.className = kind;
      replacement.textContent = el.dataset.fbText || '';
    }
    if (replacement) el.replaceWith(replacement);
  },
  true
);

// "/" focuses search, Escape closes the trailer.
document.addEventListener('keydown', (e) => {
  if (e.key === '/' && document.activeElement !== searchInput) {
    e.preventDefault();
    searchInput.focus();
  }
  if (e.key === 'Escape') document.querySelector('.modal')?.remove();
});

// Delegated: trailer modal, "read more" toggles.
document.addEventListener('click', (e) => {
  const trailerBtn = e.target.closest('#trailer-btn');
  if (trailerBtn) {
    openTrailer(trailerBtn.dataset.key);
    return;
  }

  const moreBtn = e.target.closest('.review-more');
  if (moreBtn) {
    const body =
      moreBtn.id === 'bio-more'
        ? document.getElementById('bio')
        : moreBtn.previousElementSibling;
    if (body) {
      const collapsed = body.classList.toggle('clamped');
      moreBtn.textContent = collapsed
        ? moreBtn.id === 'bio-more'
          ? 'Read more'
          : 'Read full review'
        : 'Show less';
    }
    return;
  }

  const logoutBtn = e.target.closest('#logout-btn');
  if (logoutBtn) {
    logoutBtn.disabled = true;
    authApi('logout', {})
      .catch(() => {})
      .finally(() => {
        state.user = null;
        renderAccount();
        route();
      });
    return;
  }

  // Remember where the visitor was so the auth form can return them to it.
  const authLink = e.target.closest('a[href="#/login"], a[href="#/signup"]');
  if (authLink) {
    const here = location.hash || '#/';
    if (!here.startsWith('#/login') && !here.startsWith('#/signup')) {
      try {
        sessionStorage.setItem('cineplus:after-auth', here);
      } catch {}
    }
    return;
  }

  const modal = e.target.closest('.modal');
  if (modal && !e.target.closest('.modal-inner')) modal.remove();
});

function openTrailer(key) {
  document.querySelector('.modal')?.remove();
  const modal = document.createElement('div');
  modal.className = 'modal';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-label', 'Trailer');
  modal.innerHTML = `<button class="modal-close" type="button" aria-label="Close trailer">&times;</button>
    <div class="modal-inner">
      <iframe src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(key)}?autoplay=1&rel=0"
        title="Trailer" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe>
    </div>`;
  document.body.append(modal);
  modal.querySelector('.modal-close').addEventListener('click', () => modal.remove());
  modal.querySelector('.modal-close').focus();
}

/* ===================================================================== boot */

async function boot() {
  try {
    state.config = await api('config');
  } catch {
    main.innerHTML = stateHtml({
      title: 'Cannot reach the server',
      body: 'Start it with <code>node server.js</code> and reload this page.',
    });
    return;
  }

  let savedRegion = null;
  let savedTheme = null;
  try {
    savedRegion = localStorage.getItem('cineplus:region');
    savedTheme = localStorage.getItem('cineplus:theme');
  } catch {}

  // The server may report a region detected from the visitor's own location. It
  // is only usable if the selector can represent it, otherwise the dropdown
  // would read "US" while the where-to-watch panel showed another country.
  const known = (code) => Boolean(code) && REGIONS.some(([c]) => c === code);
  state.region = known(savedRegion)
    ? savedRegion
    : known(state.config.defaultRegion)
      ? state.config.defaultRegion
      : 'US';

  regionSelect.innerHTML = REGIONS.map(
    ([code, name]) =>
      `<option value="${code}" ${code === state.region ? 'selected' : ''}>${esc(code)} — ${esc(name)}</option>`
  ).join('');

  applyTheme(savedTheme || 'bombay');
  themeSelect.innerHTML = THEMES.map(
    ([id, label]) =>
      `<option value="${id}" ${id === state.theme ? 'selected' : ''}>${esc(label)}</option>`
  ).join('');

  // A failed /me is not fatal - it just means nobody is signed in. Where
  // accounts are switched off the endpoint is gone, so skip the round trip.
  state.user = null;
  if (state.config.accounts !== false) {
    try {
      state.user = (await authApi('me')).user;
    } catch {
      state.user = null;
    }
  }
  renderAccount();

  demoBanner.hidden = state.config.live;

  window.addEventListener('hashchange', route);
  await route();
}

boot();
