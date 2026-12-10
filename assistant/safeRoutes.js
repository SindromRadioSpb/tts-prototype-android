'use strict';
// Express 4 does not catch a rejected async handler, and server.js has no unhandledRejection handler: one
// SQLITE_BUSY would end the process. Every assistant route is mounted through this wrapper, which answers 500.
function safeRoutes(app, body = () => ({ ok: false, error: 'SERVER_ERROR' })) {
  const wrap = fn => (req, res, next) => Promise.resolve().then(() => fn(req, res, next)).catch((e) => {
    try { console.warn('[assistant]', req.method, req.path, e && (e.code || e.message)); } catch (_) {}
    if (!res.headersSent) res.status(500).set('Cache-Control', 'no-store').json(body(e));
    else try { res.end(); } catch (_) {}
  });
  const mount = method => (path, ...handlers) => app[method](path, ...handlers.slice(0, -1), wrap(handlers[handlers.length - 1]));
  return { get: mount('get'), post: mount('post'), patch: mount('patch'), delete: mount('delete'), all: mount('all') };
}
module.exports = { safeRoutes };
