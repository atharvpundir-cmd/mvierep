'use strict';

/**
 * Vercel entry point.
 *
 * Vercel runs serverless functions rather than a long-lived process, so it
 * imports `server.js` for its exported handler instead of executing it.
 *
 * Every `/api/*` path is routed here by an explicit rewrite in `vercel.json`
 * rather than by a `[...path]` catch-all filename. The filename convention was
 * measurably wrong: single-segment paths reached the function but nested ones
 * like `/api/auth/me` got a platform 404 before it ever ran.
 *
 * The rewrite preserves the original request URL, which is what `server.js`
 * routes on - the same code path it uses locally.
 */

const { handler } = require('../server.js');

module.exports = (req, res) => {
  // `server.js` dispatches on req.url and expects the original `/api/...`. If a
  // future platform change ever rewrote it to this file's own path instead, the
  // router would see "index" and 404 every endpoint, so fail loudly rather than
  // silently serving nothing.
  if (!String(req.url || '').startsWith('/api/')) {
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: `Unroutable request URL: ${req.url}` }));
    return;
  }
  return handler(req, res);
};
