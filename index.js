// ============================================================
//  MINU XMD  |  DEV BY MINU X TEAM
//  index.js : web server + request analyzer + bot bootstrap
// ============================================================
import express from 'express';
import compression from 'compression';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import dotenv from 'dotenv';
import { router as pairRouter, autoReconnect, botCount, pairedCount, getMetrics, getLogoBuffer, getNodes } from './pair.js';

dotenv.config();
EventEmitter.defaultMaxListeners = 200;

const __dir = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 8000;
const app = express();

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(compression({ threshold: 512 }));
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'SAMEORIGIN',
  });
  next();
});

// ---------- 📊 Request analyzer ----------
const stats = {
  started: Date.now(),
  total: 0,
  totalMs: 0,
  byPath: new Map(),
  byStatus: {},
  byMethod: {},
  visitors: new Set(),
  recent: [],   // last 40 requests (no IPs, no query strings)
  stamps: [],   // timestamps for requests-per-minute
};
// polling endpoints used by the page itself are not counted
const QUIET = new Set(['/analytics', '/code/status', '/code/connected', '/healthz']);

app.use((req, res, next) => {
  const t0 = process.hrtime.bigint();
  res.on('finish', () => {
    if (QUIET.has(req.path)) return;
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    const p = req.path.length > 60 ? req.path.slice(0, 60) + '…' : req.path;
    stats.total++;
    stats.totalMs += ms;
    stats.byPath.set(p, (stats.byPath.get(p) || 0) + 1);
    if (stats.byPath.size > 300) stats.byPath.delete(stats.byPath.keys().next().value);
    const sc = String(res.statusCode).charAt(0) + 'xx';
    stats.byStatus[sc] = (stats.byStatus[sc] || 0) + 1;
    stats.byMethod[req.method] = (stats.byMethod[req.method] || 0) + 1;
    const ip = req.headers['x-forwarded-for'] || req.ip || '';
    stats.visitors.add(crypto.createHash('sha1').update(ip + (req.headers['user-agent'] || '')).digest('hex').slice(0, 10));
    if (stats.visitors.size > 5000) stats.visitors.clear();
    stats.recent.unshift({ t: Date.now(), m: req.method, p, s: res.statusCode, ms: Math.round(ms) });
    if (stats.recent.length > 40) stats.recent.pop();
    stats.stamps.push(Date.now());
    if (stats.stamps.length > 600) stats.stamps.shift();
  });
  next();
});

app.get('/analytics', (req, res) => {
  const now = Date.now();
  res.set('Cache-Control', 'no-store').json({
    uptime: Math.floor(process.uptime()),
    bots: botCount(),
    total: stats.total,
    unique: stats.visitors.size,
    avgMs: stats.total ? Math.round(stats.totalMs / stats.total) : 0,
    rpm: stats.stamps.filter(t => now - t < 60000).length,
    byStatus: stats.byStatus,
    byMethod: stats.byMethod,
    top: [...stats.byPath.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([path, count]) => ({ path, count })),
    recent: stats.recent.slice(0, 15),
  });
});

app.get('/healthz', (req, res) => res.json({ ok: true }));

// 📊 REAL numbers for the web page (nothing here is mock data)
const VERSION = '1.1.0';   // shown on the web page (V1.1.0)
app.get('/api/stats', (req, res) => {
  const m = getMetrics(14);
  res.set('Cache-Control', 'no-store').json({
    ok: true, version: VERSION, uptime: Math.floor(process.uptime()),
    paired: pairedCount(), online: botCount(),
    commands: m.commands, messages: m.messages, since: m.since,
    avgMs: stats.total ? Math.round(stats.totalMs / stats.total) : 0,
    top: m.top, days: m.days, now: Date.now(),
  });
});

app.get('/api/nodes', async (req, res) => {
  try { res.set('Cache-Control', 'no-store').json({ ok: true, ...(await getNodes()) }); }
  catch (e) { res.status(500).json({ ok: false }); }
});

// ---------- Routes ----------
app.use(express.json({ limit: '100kb' }));
// 🌐 requests forwarded by the main app (gateway): trust the real visitor IP it passes on, so rate limits stay per visitor
app.use((req, res, next) => {
  const k = process.env.GATEWAY_KEY || '', ip = req.headers['x-real-ip'];
  if (k && ip && req.headers['x-gw-key'] === k) Object.defineProperty(req, 'ip', { value: String(ip).slice(0, 64), configurable: true });
  next();
});
app.use('/code', pairRouter);
// ⚡ pages are read once into RAM and served with an ETag (no disk hit per visit)
const page = name => {
  const html = fs.readFileSync(path.join(__dir, name));
  const etag = '"' + crypto.createHash('sha1').update(html).digest('hex').slice(0, 16) + '"';
  return (req, res) => {
    res.set({ ETag: etag, 'Cache-Control': 'no-cache', 'Content-Type': 'text/html; charset=utf-8' });
    if (req.headers['if-none-match'] === etag) return res.status(304).end();
    res.send(html);
  };
};
// 🌐 pair web lives on Vercel: visitors who open this Heroku app's own link are sent to it (add ?r=1 to see this page anyway)
const PAIR_SITE = (process.env.PAIR_SITE || '').trim().replace(/\/+$/, '');
if (PAIR_SITE) app.get(['/', '/bot', '/pair', '/setting', '/ai'], (req, res, next) => (req.query.r ? next() : res.redirect(302, PAIR_SITE + (req.path === '/' ? '' : req.path))));
app.get(['/', '/bot', '/pair', '/setting'], page('main.html'));
app.get('/ai', page('ai.html'));
// 🖼️ the bot's logo (cached copy) - the web pages use this so they never depend on a temporary image host
app.get('/logo.png', (req, res) => {
  const b = getLogoBuffer();
  if (!b) return res.redirect(302, 'https://files.catbox.moe/q45ci3.png');
  res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=3600' }).send(b);
});

app.use((req, res) => res.status(404).json({ error: 'Not found' }));

// ---------- Safety nets ----------
process.on('uncaughtException', e => console.error('uncaughtException:', e?.message || e));
process.on('unhandledRejection', e => console.error('unhandledRejection:', e?.message || e));

app.listen(PORT, async () => {
  console.log(`
╔══════════════════════════════════════╗
║           🌸  MINU XMD  🌸          ║
║   DEV BY MINU X TEAM        ║
╠══════════════════════════════════════╣
║  🌐 http://localhost:${String(PORT).padEnd(16)}║
╚══════════════════════════════════════╝`);
  await autoReconnect();
});
