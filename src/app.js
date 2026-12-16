'use strict';
/** HTTP server: serves the front end and forwards /api/* to the shared core. */
const path = require('node:path');
const express = require('express');
const { createApi } = require('./core/api');
const { createSqliteStore } = require('./core/sqlite-store');
const nodeCrypto = require('./core/crypto-node');

/** Fixed-window limiter for login/register brute-force protection. */
function rateLimit({ windowMs = 60000, max = 30 } = {}) {
  const hits = new Map();
  return (req, res, next) => {
    const now = Date.now();
    const entry = hits.get(req.ip);
    if (!entry || now - entry.start > windowMs) {
      hits.set(req.ip, { start: now, count: 1 });
      return next();
    }
    if (++entry.count > max) return res.status(429).json({ error: 'Too many attempts, try again in a minute' });
    next();
  };
}

function createApp(db, { now } = {}) {
  const api = createApi({ store: createSqliteStore(db), crypto: nodeCrypto, now });
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'no-referrer');
    next();
  });
  app.use('/api', express.json({ limit: '256kb' }));
  app.use(['/api/auth/login', '/api/auth/register'], rateLimit());

  app.all('/api/*', async (req, res) => {
    const header = req.get('authorization') || '';
    const { status, body } = await api.handle({
      method: req.method,
      path: req.path.slice('/api'.length),
      query: req.query,
      body: req.body,
      token: header.startsWith('Bearer ') ? header.slice(7).trim() : null,
    });
    if (status === 204 || body === null) res.status(status).end();
    else res.status(status).json(body);
  });

  app.use(express.static(path.join(__dirname, '..', 'public')));
  app.get('*', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request body too large' });
    console.error(err);
    res.status(500).json({ error: 'Internal error' });
  });

  return app;
}

module.exports = { createApp };
