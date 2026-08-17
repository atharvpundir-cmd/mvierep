'use strict';

/**
 * Vercel entry point.
 *
 * Vercel runs serverless functions rather than a long-lived process, so it
 * imports `server.js` for its exported handler instead of executing it. The
 * catch-all filename means every `/api/...` path - including the nested
 * `/api/auth/login` - arrives here, and `server.js` does its own routing on
 * `req.url` exactly as it does locally.
 */

const { handler } = require('../server.js');

module.exports = (req, res) => {
  // The router reads `req.url` and expects the original `/api/...` path. That is
  // what the platform passes today; this rebuilds it from the captured route
  // segments if that ever stops being true, so routing cannot silently break.
  if (!String(req.url || '').startsWith('/api/')) {
    const segments = [].concat((req.query && req.query.path) || []).join('/');
    const url = String(req.url || '');
    const qs = url.includes('?') ? url.slice(url.indexOf('?')) : '';
    req.url = `/api/${segments}${qs}`;
  }
  return handler(req, res);
};
