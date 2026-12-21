// ============================================================
//  MINU XMD  |  DEV BY MINU X TEAM
//  pair.js : WhatsApp bot core + web pairing router
// ============================================================
import express from 'express';
import fs from 'fs-extra';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import os from 'node:os';
import { pipeline } from 'node:stream/promises';
import axios from 'axios';
import { t as L, normLang, LANGS, DEFAULT_LANG } from './lang.js';
import { handleGroup, isGroupCommand } from './groups.js';
import pino from 'pino';
import dotenv from 'dotenv';
import { handleSocial } from './social.js';
import { handleExtras, autoReplyFor } from './extras.js';
import { createAi, mountAiRoutes, memoryKey } from './ai.js';
import { initRstc, hookRstc, handleRstc, RSTC_COMMANDS } from './rstc.js';
import { handleSaudio } from './saudio.js';
import { initMetrics, bumpMsg, bumpCmd, getMetrics } from './metrics.js';
import { createMongoAuth } from './mongoAuth.js';

dotenv.config();

// 🔑 API keys (edit here if a key changes)
//  • every Shaggy API call  (free.shaggytech.online / api.shaggytech.online)  -> SHAGGY_API_KEY
//  • every Supun API call   (supunofc.site: yt, apk, moviebox, react, books)  -> SUPUN_API_KEY
const SHAGGY_API_KEY = process.env.SHAGGY_API_KEY || 'shaggy_f35a93b9d87b4ce79e8c061a2e8805c7';
const SUPUN_API_KEY = 'supun_0344078cb9bed2555be2c5b6786d67d2';

// ------------------------------------------------------------
//  Baileys bindings: supunfernando-vip-baileys first, then @dnuzi/baileys, @hiroosy/baileys-lite as fallbacks
// ------------------------------------------------------------
let BaileysNS = null, BAILEYS_PKG = '';
for (const name of ['supunfernando-vip-baileys', '@dnuzi/baileys', '@hiroosy/baileys-lite']) {
  try { BaileysNS = await import(name); BAILEYS_PKG = name; break; }
  catch (e) { console.error(`⚠️ could not load ${name}: ${e?.message}`); }
}
if (!BaileysNS) throw new Error('No Baileys package installed. Run: npm install');
console.log(`📦 Baileys: ${BAILEYS_PKG}`);
const B = { ...(typeof BaileysNS.default === 'object' ? BaileysNS.default : {}), ...BaileysNS };
const makeWASocket = [BaileysNS.default?.default, BaileysNS.default, B.makeWASocket, B.makeWASocket?.default, B.default?.makeWASocket]
  .find(f => typeof f === 'function');
if (!makeWASocket) throw new Error(`${BAILEYS_PKG}: makeWASocket export not found`);
const DisconnectReason = B.DisconnectReason || { loggedOut: 401, restartRequired: 515 };
const { useMultiFileAuthState, Browsers, fetchLatestBaileysVersion, downloadMediaMessage, jidNormalizedUser } = B;

// 📱 WhatsApp delivers view-once media ONLY to phone-type logins (a linked "computer" login gets an empty placeholder).
//    So every normal login of this process announces itself as Android. Pairing / QR registration is NOT touched.
//    Set VV_ANDROID_LOGIN=off in .env to disable.
function loginAsAndroid() {
  if (String(process.env.VV_ANDROID_LOGIN || 'on').toLowerCase() === 'off') return;
  const payload = B.proto?.ClientPayload;
  if (!payload?.encode || payload.__androidPatched) return console.warn('[vv] Android login patch skipped (proto.ClientPayload not available)');
  const encode = payload.encode;
  payload.encode = function (message, writer) {
    if (message?.userAgent && !message.devicePairingData && payload.UserAgent?.Platform?.ANDROID !== undefined) {
      message.userAgent.platform = payload.UserAgent.Platform.ANDROID;
      message.userAgent.osVersion = '13';
      delete message.webInfo;
    }
    return encode.call(this, message, writer);
  };
  payload.__androidPatched = true;
  console.log('📱 view-once: Android login enabled');
}
loginAsAndroid();
try { initRstc(B); } catch (e) { console.error('rstc init failed:', e?.message); }

// ------------------------------------------------------------
//  Config
// ------------------------------------------------------------
const BOT_NAME = 'MINU XMD';
const DEV = 'Minu X Team';
const FOOTER_TEXT = '©️ ᴅᴇᴠ ᴍɪɴᴜ x ᴛᴇᴀᴍ </>';      // same footer as the menu
const AI_NAME = 'Minu AI';
const LOGO = process.env.LOGO_URL || 'https://files.catbox.moe/6y3b0b.png';                    // the bot's logo (menus, alive, web pages ...)
const CONNECT_LOGO = process.env.CONNECT_LOGO_URL || 'https://files.catbox.moe/c8fex2.jpg';     // picture of the "CONNECTED" message
const LOGO_FALLBACK = 'https://files.catbox.moe/q45ci3.png';
const PREFIX = process.env.PREFIX || '.';
const OWNER_ENV = String(process.env.OWNER_NUMBER || '').split(/[,\s]+/).map(s => s.replace(/\D/g, '')).filter(Boolean);

// Movie API (set MOVIE_API_KEY in .env - do not keep keys inside code)
const API_BASE = process.env.MOVIE_API_BASE || 'https://api.chamindu.site';
const API_KEY = process.env.MOVIE_API_KEY || 'chama_api_096d233022977293f2555cf47077950d';

// DubZoneLK (.dz) + channel reaction (.react) - keys live in .env
const DZ_API = process.env.DZ_API_BASE || 'https://api.laksidu.site/dubzonelk';
const DZ_KEY = process.env.DZ_API_KEY || '';
const WA_REACT_API = process.env.REACT_API_BASE || 'https://supunofc.site/api/paid/wa-react';
const REACT_KEY = SUPUN_API_KEY;

// PixelDrain fallback downloader (api.laksidu.site /pixeldrain/download?url=...) - key = PIXELDRAIN_API_KEY, else the DZ key
const PD_API = (process.env.PIXELDRAIN_API_BASE || 'https://api.laksidu.site/pixeldrain').replace(/\/+$/, '');
const PD_KEY = process.env.PIXELDRAIN_API_KEY || DZ_KEY;
const PD_RE = /pixeldrain\.com\/(?:api\/file|u)\/([\w-]+)/i;
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');

// MovieBox (.mb / .sendmovie fallback) - base + key live in .env (MOVIEBOX_API_BASE / MOVIEBOX_API_KEY)
const MB_API = (process.env.MOVIEBOX_API_BASE || 'https://supunofc.site/api/movie/moviebox').replace(/\/+$/, '');
const MB_KEY = SUPUN_API_KEY;

// YouTube (.yt) + APKMody (.apk) - supunofc API. Key lives in .env (SUPUN_API_KEY), never in code.
const SUPUN_API = (process.env.SUPUN_API_BASE || 'https://supunofc.site/api').replace(/\/+$/, '');
const SUPUN_KEY = SUPUN_API_KEY;
// APK search path + shape verified from your snippet (query + page -> result.items). The info path below is still a guess - override in .env if needed
const APK_SEARCH_PATH = process.env.APK_SEARCH_PATH || 'search/apkmody/search';
const APK_INFO_PATH = process.env.APK_INFO_PATH || 'download/apkmody/dl';

// Shaggy API (.cine / .cinesubz + Shaggy AI) - key lives in .env (SHAGGY_API_KEY)
const SHAGGY_PROXY = (process.env.SHAGGY_API_BASE || 'https://free.shaggytech.online/api/proxy').replace(/\/+$/, '');
const SHAGGY_KEY = SHAGGY_API_KEY;
const MEDIA_KEY = process.env.SHAGGY_MEDIA_KEY || 'shaggy_0982a98a67c55cd872e2be75447dfe6a';          // anime + cartoons (.anime / .sc)
const NETHMV_BASE = (process.env.NETHMV_API_BASE || 'https://stream-vault-api.lovable.app/api/public/v1').replace(/\/+$/, '');
const NETHMV_KEY = process.env.NETHMV_API_KEY || 'mvk_7995156b2b8b8e1a087cb6f5cd49182e684fc32490baa9e8';   // .nethmv

const SESS_DIR = path.resolve('./sessions');
const TMP_DIR = path.resolve('./temp');
const MIMES = { mp4: 'video/mp4', mkv: 'video/x-matroska', avi: 'video/x-msvideo', webm: 'video/webm', mp3: 'audio/mpeg', m4a: 'audio/mp4', opus: 'audio/ogg', ogg: 'audio/ogg', apk: 'application/vnd.android.package-archive', zip: 'application/zip' };
const MAX_BYTES = 1.95 * 1024 * 1024 * 1024;     // WhatsApp document limit (~2GB)
const PART_SIZE = 8 * 1024 * 1024;               // parallel download chunk
const MAX_PARTS = 16;                            // up to 16 simultaneous connections
const WAIT_TTL = 10 * 60 * 1000;
const SEASON_EP_STAGES = new Set(['cz_ep', 'dm_ep', 'mm_ep', 'tmb_ep']);   // these replies may be "season episode" (e.g. 2 5)

const logger = pino({ level: 'silent' });
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

// keep-alive pools = faster repeated API calls
const web = axios.create({
  timeout: 20000,
  headers: { 'User-Agent': UA },
  httpAgent: new http.Agent({ keepAlive: true, keepAliveMsecs: 30000, maxSockets: 128, maxFreeSockets: 32 }),
  httpsAgent: new https.Agent({ keepAlive: true, keepAliveMsecs: 30000, maxSockets: 128, maxFreeSockets: 32 }),
});

// ------------------------------------------------------------
//  Small helpers
// ------------------------------------------------------------
const sleep = ms => new Promise(r => setTimeout(r, ms));
const numOf = j => String(j || '').split('@')[0].split(':')[0];
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const pad = n => String(n).padStart(2, '0');
const colomboTime = () => new Date().toLocaleString('en-GB', { timeZone: 'Asia/Colombo' });
const fmtBytes = b => {
  if (!b) return 'N/A';
  const u = ['B', 'KB', 'MB', 'GB']; const i = Math.min(3, Math.floor(Math.log(b) / Math.log(1024)));
  return `${(b / Math.pow(1024, i)).toFixed(i ? 2 : 0)} ${u[i]}`;
};
const fmtUptime = s => { const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60); return `${d ? d + 'd ' : ''}${h}h ${m}m`; };

class Sem {
  constructor(n) { this.n = n; this.q = []; }
  async acquire() { if (this.n > 0) { this.n--; return; } await new Promise(r => this.q.push(r)); }
  release() { const r = this.q.shift(); if (r) r(); else this.n++; }
}
const dlSem = new Sem(Number(process.env.MAX_PARALLEL_DL) || 2);

// tiny TTL cache (search / info results) = instant repeat searches
const cache = new Map();
async function cached(key, ttl, fn) {
  const hit = cache.get(key);
  if (hit && hit.exp > Date.now()) return hit.val;
  const val = await fn();
  cache.set(key, { val, exp: Date.now() + ttl });
  if (cache.size > 400) cache.delete(cache.keys().next().value);
  return val;
}
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

// logo is fetched once, kept in RAM and cached on disk (temporary hosts like tmpfiles.org expire - the cached copy keeps working)
let logoBuf = null;
const logoCacheFile = path.join(process.cwd(), `.logo-${crypto.createHash('md5').update(LOGO).digest('hex').slice(0, 8)}.png`);
(async () => {
  for (let i = 0; i < 3 && !logoBuf; i++) {
    try {
      const b = Buffer.from((await web.get(LOGO, { responseType: 'arraybuffer', timeout: 15000 })).data);
      if (b.length > 2000 && !/^\s*</.test(b.subarray(0, 20).toString())) { logoBuf = b; fs.writeFile(logoCacheFile, b).catch(() => {}); }
    } catch { await sleep(1500); }
  }
  if (!logoBuf) { try { logoBuf = await fs.readFile(logoCacheFile); console.log('🖼️ logo loaded from disk cache'); } catch { /* none */ } }
  if (!logoBuf) { try { logoBuf = Buffer.from((await web.get(LOGO_FALLBACK, { responseType: 'arraybuffer', timeout: 15000 })).data); console.log('🖼️ logo: using the old fallback logo'); } catch { /* text only */ } }
})();
export const getLogoBuffer = () => logoBuf;
const logoContent = () => (logoBuf ? logoBuf : { url: LOGO });

// ------------------------------------------------------------
//  Message parsing
// ------------------------------------------------------------
function unwrap(message) {
  let m = message || {};
  for (let i = 0; i < 6; i++) {
    const inner = m.ephemeralMessage?.message || m.viewOnceMessage?.message || m.viewOnceMessageV2?.message
      || m.viewOnceMessageV2Extension?.message || m.documentWithCaptionMessage?.message || m.editedMessage?.message;
    if (!inner) break;
    m = inner;
  }
  return m;
}
function parseMsg(msg) {
  const m = unwrap(msg.message);
  let text = '', ctx;
  if (m.conversation) text = m.conversation;
  else if (m.extendedTextMessage) { text = m.extendedTextMessage.text || ''; ctx = m.extendedTextMessage.contextInfo; }
  else if (m.imageMessage) { text = m.imageMessage.caption || ''; ctx = m.imageMessage.contextInfo; }
  else if (m.videoMessage) { text = m.videoMessage.caption || ''; ctx = m.videoMessage.contextInfo; }
  else if (m.documentMessage) { text = m.documentMessage.caption || ''; ctx = m.documentMessage.contextInfo; }
  return { text: String(text).trim(), stanzaId: ctx?.stanzaId, quoted: ctx?.quotedMessage, ctx, m };
}
const textOfContent = c => {
  const m = unwrap(c || {});
  return m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption || m.videoMessage?.caption || m.documentMessage?.caption || '';
};
const MEDIA_KEYS = ['imageMessage', 'videoMessage', 'audioMessage', 'documentMessage', 'stickerMessage'];

// ------------------------------------------------------------
//  Movie sources (uses the same API paths as the original bot)
// ------------------------------------------------------------
const SOURCES = {
  cinesubz:   { label: 'CineSubz',   p: 'movie/cinesubz',    cmds: ['cinesubz', 'cs'] },
  sinhalasub: { label: 'SinhalaSub', p: 'movie/sinhalasub',  cmds: ['sinhalasub', 'ss'] },
  thenkiri:   { label: 'Thenkiri',   p: 'movie/thenkiri',    cmds: ['thenkiri', 'tk'] },
  moviesublk: { label: 'MovieSubLK', p: 'movie/moviesublk',  cmds: ['moviesublk', 'msub', 'msb', 'mbs'] },
  baiscope:   { label: 'Baiscope',   p: 'movie/baiscope',    cmds: ['baiscope', 'bs'] },
  cineru:     { label: 'CineRU',     p: 'movie/cineru',      cmds: ['cineru', 'cru'] },
  cineverse:  { label: 'CineVerse',  p: 'movies/cineverselk', cmds: ['cineverse', 'cv'] },
  lakvision:  { label: 'LakVision',  p: 'movie/lakvision',   cmds: ['lakvision', 'lv'] },
  piratelk:   { label: 'PirateLK',   p: 'movie/piratelk',    cmds: ['piratelk', 'plk'] },
};
const ALL_SOURCES = ['cinesubz', 'sinhalasub', 'thenkiri', 'moviesublk', 'baiscope', 'cineru', 'cineverse'];
const SOURCE_BY_CMD = {};
for (const [id, s] of Object.entries(SOURCES)) s.cmds.forEach(c => { SOURCE_BY_CMD[c] = id; });

async function api(p, q, timeout = 20000) {
  const r = await web.get(`${API_BASE}/api/v1/${p}`, { params: { q, api_key: API_KEY }, timeout });
  return r.data;
}
const isSeries = it => /tv|series/i.test(String(it?.type || ''));

async function searchSource(id, query) {
  const src = SOURCES[id];
  return cached(`s:${id}:${query.toLowerCase()}`, 10 * 60 * 1000, async () => {
    const d = await api(`${src.p}/search`, query, 15000);
    if (!d?.status || !Array.isArray(d.data)) return [];
    return d.data.filter(x => x?.title && x?.link).map(x => ({ ...x, site: id }));
  });
}
function interleave(lists, max) {
  const out = [], seen = new Set();
  for (let i = 0; out.length < max; i++) {
    let any = false;
    for (const l of lists) {
      if (i < l.length) {
        any = true;
        if (!seen.has(l[i].link)) { seen.add(l[i].link); out.push(l[i]); if (out.length >= max) break; }
      }
    }
    if (!any) break;
  }
  return out;
}

// ---------- link cleanup ----------
function fixUrl(u) {
  if (!u || u === '#') return '';
  let url = String(u).trim().replace(/^Https/i, 'https');
  try {
    const x = new URL(url);
    if (/pixeldrain\.com$/.test(x.hostname)) {
      const m = x.pathname.match(/\/u\/([\w-]+)/);
      if (m) return `https://pixeldrain.com/api/file/${m[1]}?download`;
    }
    if (/(drive|docs)\.google\.com$/.test(x.hostname)) {
      const m = url.match(/(?:\/d\/|[?&]id=)([\w-]+)/);
      if (m) return `https://drive.usercontent.google.com/download?id=${m[1]}&export=download&confirm=t`;
    }
    try { x.pathname = decodeURIComponent(x.pathname); } catch { /* keep */ }
    return x.toString();
  } catch { return url; }
}
function normalizeLinks(arr) {
  return (Array.isArray(arr) ? arr : [])
    .map(d => {
      const link = fixUrl(d.link || d.url || d.download);
      const tag = d.season ? `S${pad(d.season)}E${pad(d.episode || 0)} ` : '';
      return { link, quality: d.quality || d.q || 'HD', size: d.size || '', lang: d.language || '', tag };
    })
    .filter(d => d.link.startsWith('http') && !/t\.me|telegram\./i.test(d.link));
}

// first usable download URL inside an API's JSON (skips the api's own homepage + pixeldrain "page" links)
function deepUrl(o) {
  const found = [];
  (function walk(v, k) {
    if (typeof v === 'string') {
      if (/^https?:\/\//i.test(v) && !/^https?:\/\/api\.laksidu\.site\/?$/i.test(v) && !/pixeldrain\.com\/u\//i.test(v)) found.push({ k: String(k || ''), v });
    } else if (v && typeof v === 'object') for (const [kk, vv] of Object.entries(v)) walk(vv, kk);
  })(o, '');
  return (found.find(f => /(download|direct|file|dl|stream)/i.test(f.k)) || found[0])?.v || '';
}
// 🛟 PixelDrain blocked / rate-limited -> ask the laksidu pixeldrain API for another download URL
async function pixeldrainFallback(link) {
  const id = (String(link).match(PD_RE) || [])[1];
  if (!id || !PD_KEY) return '';
  try {
    const r = await web.get(`${PD_API}/download`, { params: { url: `https://pixeldrain.com/u/${id}`, api_key: PD_KEY }, timeout: 20000 });
    if (r.data?.status === false || r.data?.success === false) return '';
    const u = fixUrl(deepUrl(r.data));
    return u.startsWith('http') && u !== link ? u : '';
  } catch (e) { console.log('pixeldrain fallback failed:', e?.message); return ''; }
}

// ---------- remote file probe + parallel download ----------
async function probeUrl(url, headers = {}, range = true, timeout = 25000) {
  const r = await web.get(url, {
    headers: { ...(range ? { Range: 'bytes=0-0' } : {}), ...headers }, responseType: 'stream', timeout,
    maxRedirects: 6, validateStatus: s => s < 400,
  });
  r.data.destroy();
  const cr = r.headers['content-range'];
  const ranges = r.status === 206 && !!cr;
  const size = ranges ? Number(String(cr).split('/')[1]) : Number(r.headers['content-length']) || 0;
  const type = String(r.headers['content-type'] || '');
  const finalUrl = r.request?.res?.responseUrl || url;
  return { size, ranges, url: finalUrl, type, html: /text\/html/i.test(type), headers };
}

// tries the link several ways (with / without Range, with the site's Referer) - many CDNs reject a bare request
async function probeAny(link) {
  let u; try { u = new URL(link); } catch { return { probe: null, err: 'bad url' }; }
  const root = `https://${u.hostname.split('.').slice(-2).join('.')}/`;        // cdn.sinhalasub.net -> sinhalasub.net
  const tries = [
    [{}, true, 25000], [{}, false, 20000],
    [{ Referer: root }, true, 15000], [{ Referer: root }, false, 15000],
    [{ Referer: `${u.origin}/` }, false, 15000],
  ];
  let htmlProbe = null, err = '';
  for (const [h, range, to] of tries) {
    try {
      const p = await probeUrl(link, h, range, to);
      if (!p.html) return { probe: p };
      htmlProbe ||= p;
    } catch (e) { err = e.response?.status ? `HTTP ${e.response.status}` : (e.code || e.message); }
  }
  return htmlProbe ? { probe: htmlProbe } : { probe: null, err };
}

async function streamDownload(url, dest, headers = {}) {
  const r = await web.get(url, { headers, responseType: 'stream', timeout: 0, maxRedirects: 6 });
  await pipeline(r.data, fs.createWriteStream(dest));
}

async function fastDownload(url, dest, info) {
  const parts = info.ranges && info.size > PART_SIZE ? Math.min(MAX_PARTS, Math.ceil(info.size / PART_SIZE)) : 1;
  if (parts <= 1) return streamDownload(url, dest, info.headers);

  const fh = await fs.promises.open(dest, 'w');
  try {
    await fh.truncate(info.size);
    const chunk = Math.ceil(info.size / parts);
    await Promise.all(Array.from({ length: parts }, async (_, i) => {
      const start = i * chunk, end = Math.min(info.size - 1, start + chunk - 1);
      let pos = start;
      for (let attempt = 0; pos <= end && attempt < 4; attempt++) {
        try {
          const r = await web.get(url, {
            headers: { Range: `bytes=${pos}-${end}`, ...(info.headers || {}) }, responseType: 'stream',
            timeout: 0, maxRedirects: 6, validateStatus: s => s === 206,
          });
          for await (const buf of r.data) { await fh.write(buf, 0, buf.length, pos); pos += buf.length; }
        } catch (e) { await sleep(800 * (attempt + 1)); }
      }
      if (pos <= end) throw new Error('part download incomplete');
    }));
  } finally { await fh.close(); }
}

// ---------- 🔎 link is an HTML page (cinesubz "zt" page etc.) -> find the real mp4/mkv inside it ----------
const FILE_URL_RE = /https?:\/\/[^\s"'<>\\)]+?\.(?:mp4|mkv|webm|avi|mov)(?:\?[^\s"'<>\\)]*)?/ig;
const absUrl = (u, base) => { try { return new URL(String(u).replace(/&amp;/g, '&').trim(), base).toString(); } catch { return ''; } };
const uniqList = a => [...new Set(a.filter(u => /^https?:\/\//i.test(u)))];

async function readPage(url, headers) {
  const r = await web.get(url, {
    headers: { Accept: 'text/html,application/xhtml+xml,*/*', ...headers }, responseType: 'stream',
    timeout: 20000, maxRedirects: 6, validateStatus: s => s < 400,
  });
  const type = String(r.headers['content-type'] || '');
  const finalUrl = r.request?.res?.responseUrl || url;
  if (!/text|html|json|xml/i.test(type)) { r.data.destroy(); return { file: finalUrl, finalUrl }; }   // it IS the file
  let html = '';
  for await (const chunk of r.data) { html += chunk.toString('utf8'); if (html.length > 1.5e6) { r.data.destroy(); break; } }
  return { html, finalUrl };
}
function scanPage(raw, base) {
  const h = String(raw).replace(/\\\//g, '/').replace(/&amp;/g, '&');
  const files = [...h.matchAll(FILE_URL_RE)].map(m => m[0]);
  for (const m of h.matchAll(/(?:src|href|data-(?:src|url|href|link|file))\s*=\s*["']([^"']+\.(?:mp4|mkv|webm)(?:\?[^"']*)?)["']/ig)) files.push(absUrl(m[1], base));
  const hosts = [...h.matchAll(/https?:\/\/[^\s"'<>\\)]+/ig)].map(m => m[0]).filter(u => /pixeldrain\.com\/(?:u|api\/file)\/|drive\.google\.com|docs\.google\.com/i.test(u));
  const jumps = [];
  for (const m of h.matchAll(/<meta[^>]+http-equiv=["']refresh["'][^>]*content=["'][^"']*url=([^"']+)["']/ig)) jumps.push(absUrl(m[1], base));
  for (const m of h.matchAll(/(?:window\.|document\.)?location(?:\.href)?\s*(?:=|\.replace\(|\.assign\()\s*["']([^"']+)["']/ig)) jumps.push(absUrl(m[1], base));
  for (const m of h.matchAll(/<a\b[^>]*?href=["']([^"']+)["'][^>]*>([\s\S]{0,160}?)<\/a>/ig)) {
    const label = m[2].replace(/<[^>]+>/g, ' ');
    if (/download|get\s*link|click here|continue|generate|fast/i.test(label) || /download|\/dl\/|\/file\//i.test(m[1])) jumps.push(absUrl(m[1], base));
  }
  return { files: uniqList(files), hosts: uniqList(hosts), jumps: uniqList(jumps).filter(u => u !== base) };
}
// follows the page (max 3 hops) and returns a probe of the first real downloadable file, or null
async function pageToFile(startUrl) {
  const queue = [{ url: startUrl, depth: 0 }], seen = new Set();
  while (queue.length && seen.size < 8) {
    const { url, depth } = queue.shift();
    if (seen.has(url)) continue;
    seen.add(url);
    let page;
    try { page = await readPage(url, { Referer: `${new URL(url).origin}/` }); }
    catch (e) { console.log('pageToFile fetch failed:', url, e?.message); continue; }
    const ref = { Referer: page.finalUrl };
    if (page.file) {
      try { const p = await probeUrl(page.file, ref); if (!p.html) return p; } catch { /* next */ }
      continue;
    }
    const sc = scanPage(page.html, page.finalUrl);
    for (const f of [...sc.files, ...sc.hosts.map(fixUrl)]) {
      try { const p = await probeUrl(f, ref); if (p && !p.html) return p; } catch { /* next candidate */ }
    }
    if (depth < 3) sc.jumps.forEach(j => queue.push({ url: j, depth: depth + 1 }));
    if (!sc.files.length && !sc.jumps.length) console.log('pageToFile: nothing usable on', page.finalUrl, '|', clip(page.html, 200));
  }
  return null;
}

// ------------------------------------------------------------
//  Per-bot state
// ------------------------------------------------------------
const sessions = new Map();     // number -> ctx
// every switch the owner can flip (WhatsApp: .setting  |  Web: /setting)
const SETTING_DEFS = [
  { key: 'ANTI_DELETE', cmd: 'antidelete', group: 'Protection', label: 'Anti Delete', desc: 'Deleted messages are sent to your own chat', def: true },
  { key: 'ANTI_EDIT', cmd: 'antiedit', group: 'Protection', label: 'Anti Edit', desc: 'Shows the original text of edited messages', def: true },
  { key: 'ANTI_CALL', cmd: 'anticall', group: 'Protection', label: 'Anti Call', desc: 'Auto-reject incoming calls', def: false },
  { key: 'ANTI_LINK', cmd: 'antilink', group: 'Protection', label: 'Anti Link (groups)', desc: 'Delete links from non-admins (bot must be group admin)', def: false },
  { key: 'AUTO_VV', cmd: 'autovv', group: 'Protection', label: 'Auto View-Once (vv)', desc: 'Every view-once photo / video / voice is sent to your own number automatically', def: true },
  { key: 'STATUS_VIEW', cmd: 'autoview', group: 'Status', label: 'Auto Status View', desc: 'Automatically view contacts\' statuses', def: true },
  { key: 'STATUS_LIKE', cmd: 'autolike', group: 'Status', label: 'Auto Status Like', desc: 'React to statuses with a random emoji', def: true },
  { key: 'STATUS_REPLY', cmd: 'autostatusreply', group: 'Status', label: 'Auto Status Reply', desc: 'Send a reply message to contacts\' fresh statuses', def: false, warn: 'Replying to every status can look like spam' },
  { key: 'WELCOME', cmd: 'welcome', group: 'Groups', label: 'Welcome / Goodbye', desc: 'Greet members who join or leave a group', def: false },
  { key: 'AUTO_READ', cmd: 'autoread', group: 'Chat', label: 'Auto Read', desc: 'Mark incoming messages as read (blue ticks)', def: false },
  { key: 'AUTO_REPLY', cmd: 'autoreply', group: 'Chat', label: 'Keyword auto replies', desc: 'Answer saved keywords (.adauto)', def: true },
  { key: 'AI_SONG', cmd: 'aisong', group: 'Chat', label: 'Minu sends songs', desc: 'Minu AI sends a song when you ask her ("Minu, <song name> sindu ekak danna")', def: true },
  { key: 'SHAGGY_AI', cmd: 'minuai', group: 'Chat', label: 'Minu AI replies', desc: 'Reply in Sinhala when someone says "minu"', def: true },
  { key: 'MINU_REACT', cmd: 'minureact', group: 'Chat', label: 'Minu 🍭 react', desc: 'React 🍭 to any message that says මනු / මිනු / minu', def: true },
  { key: 'AUTO_REACT', cmd: 'autoreact', group: 'Chat', label: 'Auto React', desc: 'React to incoming messages with a random emoji', def: false },
  { key: 'AUTO_TYPING', cmd: 'autotyping', group: 'Chat', label: 'Fake Typing', desc: 'Show "typing…" while a command runs', def: false, warn: 'Makes the number look online' },
  { key: 'AUTO_RECORDING', cmd: 'autorecording', group: 'Chat', label: 'Fake Recording', desc: 'Show "recording…" while a command runs', def: false, warn: 'Makes the number look online' },
  { key: 'PRIVATE_MODE', cmd: 'privatemode', group: 'Mode', label: 'Private Mode', desc: 'Only the owner can use the bot', def: false },
  { key: 'DL_YT', cmd: 'ytdl', group: 'Downloaders', label: 'YouTube (.yt)', desc: 'Search & download YouTube video / audio', def: true },
  { key: 'DL_MB', cmd: 'mbdl', group: 'Downloaders', label: 'MovieBox (.mb)', desc: 'Search MovieBox and get the trailer', def: true },
  { key: 'DL_CZ', cmd: 'czdl', group: 'Downloaders', label: 'CineSubz (.cz)', desc: 'Search & download CineSubz movies / TV shows', def: true },
  { key: 'DL_DM', cmd: 'dmdl', group: 'Downloaders', label: 'DinkaMovies (.dm)', desc: 'Search & download DinkaMovies movies / series', def: true },
  { key: 'DL_APK', cmd: 'apkdl', group: 'Downloaders', label: 'APK (.apk)', desc: 'Search & download APKMody apps', def: true },
  { key: 'DL_LITE', cmd: 'litedl', group: 'Downloaders', label: 'LiteAPKs (.lite)', desc: 'Search & download mod APKs from LiteAPKs', def: true },
  { key: 'DL_SONG', cmd: 'songdl', group: 'Downloaders', label: 'Songs (.song)', desc: 'Search YouTube & download songs as MP3', def: true },
  { key: 'DL_SC', cmd: 'scdl', group: 'Downloaders', label: 'SinhalaCartoons (.sc)', desc: 'Search & download cartoons / movies / episodes from SinhalaCartoons', def: true },
  { key: 'DL_NETHMV', cmd: 'nethmvdl', group: 'Downloaders', label: 'NethMV (.nethmv)', desc: 'Search & download movies / files from the NethMV vault', def: true },
  { key: 'DL_TG', cmd: 'tgdl', group: 'Downloaders', label: 'Telegram (.tg)', desc: 'Download a file from a public Telegram post link', def: true },
  { key: 'DL_CINE', cmd: 'cinedl', group: 'Downloaders', label: 'CineSubz (.cine)', desc: 'Search & download CineSubz movies / TV with the CineSubz API', def: true },
  { key: 'DL_HELA', cmd: 'heladl', group: 'Downloaders', label: 'HelaSub (.hela)', desc: 'Search & download Sinhala-sub movies from HelaSub', def: true },
  { key: 'DL_ANIME', cmd: 'animedl', group: 'Downloaders', label: 'Anime (.anime)', desc: 'Search anime & download episodes', def: true },
  { key: 'DL_HF', cmd: 'hfdl', group: 'Downloaders', label: 'HelaFlix (.hf)', desc: 'Search & download HelaFlix Sinhala movies / TV', def: true },
  { key: 'DL_MM', cmd: 'mmdl', group: 'Downloaders', label: 'MovieManiaLK (.mm)', desc: 'Search & download MovieManiaLK movies / TV (Sinhala subs)', def: true },
  { key: 'DL_TMB', cmd: 'tmbdl', group: 'Downloaders', label: 'TheMovieBox (.tmb)', desc: 'Search & download TheMovieBox movies / TV', def: true },
  { key: 'DL_BOOK', cmd: 'bookdl', group: 'Downloaders', label: 'Books (.book)', desc: 'Search & download romantic books (PDF / EPUB)', def: true },
  ...Object.entries(SOURCES).map(([id, x]) => ({ key: `SRC_${id}`, cmd: `src_${id}`, group: 'Movie sources', label: x.label, desc: `Search & download from ${x.label}`, def: true })),
];
const LIKE_EMOJIS = ['❤️', '🔥', '😍', '👍', '😂', '💕', '🎉', '✨'];
// text settings (editable from WhatsApp number menu: .setting)
const DEFAULT_MOVIE_CAPTION = '🎬 *{title}* {year}\n🎞️ *Quality:* {quality}\n📊 *Size:* {size}\n🗿 *Source:* {source}';
const TEXT_DEFS = [
  { key: 'LANG', label: 'Bot language', def: DEFAULT_LANG, hint: 'Bot replies language: Singlish / සිංහල / English. (.lang en|sing|si)', options: LANGS },
  { key: 'BOT_NAME', label: 'Bot name', def: '', hint: 'Menu / alive / footer wala pennana nama.' },
  { key: 'FOOTER', label: 'Message footer', def: '', hint: 'Hama bot message ekema yata thiyena footer eka.' },
  { key: 'MOVIE_FOOTER', label: 'Movie footer', def: '', hint: 'Movie file / post caption eke yata footer eka.' },
  { key: 'MOVIE_CAPTION', label: 'Movie caption', def: '', hint: 'Placeholders: {title} {year} {quality} {size} {source} {bot} {dev}' },
  { key: 'STATUS_EMOJIS', label: 'Status react emojis', def: '', hint: 'Emoji space walin wen karala denna. Eg: ❤️ 🔥 😍' },
  { key: 'STATUS_REPLY_TEXT', label: 'Status reply text', def: '', hint: 'Status ekata yawana reply eka. Placeholders: {name} {bot}. Eg: Hi {name}, status eka lassanai 😍' },
];
const DEFAULT_SETTINGS = {
  ...Object.fromEntries(SETTING_DEFS.map(d => [d.key, d.def])),
  ...Object.fromEntries(TEXT_DEFS.map(d => [d.key, d.def])),
  MOVIE_GROUP: '', MOVIE_GROUP_NAME: '',
  AUTO_REPLIES: {},
};
const botName = ctx => ctx?.settings?.BOT_NAME || BOT_NAME;
const FOOT_BAR = '▰▱▰▱▰▱▰▱▰▱▰▱';
const foot = ctx => `\n\n${FOOT_BAR}\n> ${ctx?.settings?.FOOTER || FOOTER_TEXT}`;
const movieFoot = ctx => `\n\n${FOOT_BAR}\n> ${ctx?.settings?.MOVIE_FOOTER || ctx?.settings?.FOOTER || FOOTER_TEXT}`;
const statusEmojis = ctx => {
  const l = String(ctx?.settings?.STATUS_EMOJIS || '').split(/[\s,]+/).filter(Boolean);
  return l.length ? l : LIKE_EMOJIS;
};
const DEFAULT_STATUS_REPLY = 'Hi {name}, nice status! 🙂';
function buildStatusReply(ctx, pushName) {
  const tpl = String(ctx?.settings?.STATUS_REPLY_TEXT || '').trim() || DEFAULT_STATUS_REPLY;
  const v = { name: pushName || 'there', bot: botName(ctx) };
  return tpl.replace(/\{(\w+)\}/g, (m, k) => (k in v ? v[k] : m)).trim();
}
function movieCaption(ctx, meta, dl, size) {
  const v = {
    title: meta.title || 'Movie', year: meta.year ? `(${meta.year})` : '', quality: `${dl.tag || ''}${dl.quality || ''}`.trim(),
    size: fmtBytes(size), source: meta.site || 'N/A', bot: botName(ctx), dev: DEV,
  };
  const tpl = ctx.settings.MOVIE_CAPTION || DEFAULT_MOVIE_CAPTION;
  return tpl.replace(/\{(\w+)\}/g, (m, k) => (k in v ? v[k] : m)).replace(/[ \t]+\n/g, '\n').trim() + movieFoot(ctx);
}
const TOGGLES = { statusview: 'STATUS_VIEW', statuslike: 'STATUS_LIKE', private: 'PRIVATE_MODE' };
const TOGGLE_NAMES = {};
for (const d of SETTING_DEFS) { TOGGLES[d.cmd] = d.key; TOGGLE_NAMES[d.key] = d.cmd; }
const LINK_RE = /(https?:\/\/|chat\.whatsapp\.com\/|www\.)\S+/i;
const botCount = () => [...sessions.values()].filter(c => c.open).length;

const sessionDir = n => path.join(SESS_DIR, `session_${n}`);
// session storage helpers: MongoDB when available, local folder otherwise
async function sessionRegistered(n) {
  if (mongoAuth) return mongoAuth.isRegistered(n).catch(() => false);
  try { return !!(await fs.readJson(path.join(sessionDir(n), 'creds.json'))).registered; } catch { return false; }
}
async function sessionRemove(n) {
  if (mongoAuth) await mongoAuth.remove(n).catch(() => {});
  await fs.remove(sessionDir(n)).catch(() => {});
  await deleteSessionBackup(n);
}

// ---------- 🍃 MongoDB (optional): settings survive Heroku / Render restarts ----------
const MONGO_URI = process.env.MONGO_URI || '';
let mongoCol = null, authCol = null, mongoDb = null, mongoAuth = null;
async function initMongo() {
  if (!MONGO_URI) { console.log('⚠️ MONGO_URI not set - settings AND sessions are saved in local files only (they are lost on redeploy)'); return; }
  try {
    const { MongoClient } = await import('mongodb');
    const client = new MongoClient(MONGO_URI, { serverSelectionTimeoutMS: 8000 });
    await client.connect();
    const db = client.db(process.env.MONGO_DB || 'shaggy_bot');
    mongoDb = db;
    mongoCol = db.collection('settings');
    authCol = db.collection('auth');
    console.log('🍃 MongoDB connected - settings are saved in the database');
    if (process.env.SESSION_STORE !== 'file') {
      try { mongoAuth = createMongoAuth(authCol, B); console.log('🔐 WhatsApp sessions are stored ONLY in MongoDB (no session files on disk)'); }
      catch (e) { console.error('⚠️ MongoDB session store unavailable, using session files:', e?.message); }
    }
  } catch (e) { console.error('⚠️ MongoDB connect failed, using local files:', e?.message); }
}
await initMongo();
await initMetrics(mongoDb ? mongoDb.collection('metrics') : null, () => ({ paired: sessions.size, online: botCount() }));
const ai = createAi({ getDb: () => mongoDb, web, apiBase: SHAGGY_PROXY, apiKey: SHAGGY_KEY, dataDir: path.join(process.cwd(), 'data', 'ai') });

// ---------- 🔐 WhatsApp login (session) backup in MongoDB ----------
// Render / Heroku / Koyeb wipe the disk on every redeploy -> without this every paired number gets logged out.
const authMtimes = new Map();      // "number/file" -> mtimeMs already uploaded
async function uploadSessionDir(number) {            // disk -> MongoDB (used once to migrate old session folders)
  if (!authCol) return;
  try {
    const dir = sessionDir(number);
    const files = (await fs.readdir(dir)).filter(f => f.endsWith('.json') && f !== 'bot-settings.json');
    const present = new Set(files), ops = [], done = [];
    for (const f of files) {
      const st = await fs.stat(path.join(dir, f));
      if (authMtimes.get(`${number}/${f}`) === st.mtimeMs) continue;
      const data = await fs.readFile(path.join(dir, f), 'utf8');
      ops.push({ updateOne: { filter: { _id: `${number}:${f}` }, update: { $set: { number, name: f, data, updated: new Date() } }, upsert: true } });
      done.push([`${number}/${f}`, st.mtimeMs]);
    }
    const old = await authCol.find({ number }, { projection: { name: 1 } }).toArray();
    for (const d of old) if (!present.has(d.name)) { ops.push({ deleteOne: { filter: { _id: d._id } } }); authMtimes.delete(`${number}/${d.name}`); }
    if (ops.length) await authCol.bulkWrite(ops, { ordered: false });
    done.forEach(([k, m]) => authMtimes.set(k, m));
  } catch (e) { console.error(`[${number}] session backup failed:`, e?.message); }
}
const backupSession = n => (mongoAuth ? Promise.resolve() : uploadSessionDir(n));     // Mongo-only mode: nothing to back up, it is already in the database
async function deleteSessionBackup(number) {
  clearTimeout(pendingSave.get(number)); pendingSave.delete(number);
  if (!authCol) return;
  if (mongoAuth) await mongoAuth.remove(number).catch(() => {});
  else await authCol.deleteMany({ number }).catch(() => {});
  for (const k of [...authMtimes.keys()]) if (k.startsWith(`${number}/`)) authMtimes.delete(k);
}
const backupTimers = new Map();
function scheduleBackup(number) {          // debounced: many key files change at once
  if (!authCol || mongoAuth || backupTimers.has(number)) return;
  backupTimers.set(number, setTimeout(() => { backupTimers.delete(number); backupSession(number); }, 5000));
}
async function restoreSessionsFromDb() {
  if (!authCol || mongoAuth) return;
  try {
    for (const n of await authCol.distinct('number')) {
      const dir = path.join(SESS_DIR, `session_${n}`);
      if (await fs.pathExists(path.join(dir, 'creds.json'))) continue;      // disk copy survived
      const docs = await authCol.find({ number: n }).toArray();
      if (!docs.some(d => d.name === 'creds.json')) continue;
      await fs.ensureDir(dir);
      for (const d of docs) await fs.writeFile(path.join(dir, d.name), d.data);
      console.log(`♻️ session ${n} restored from MongoDB (${docs.length} files)`);
    }
  } catch (e) { console.error('session restore failed:', e?.message); }
}
async function backupAllSessions() {
  if (mongoAuth) return;
  await Promise.all([...sessions.values()].filter(c => c.open).map(c => backupSession(c.number)));
}
// deploy / restart: save the latest keys before the process dies
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => { await Promise.race([backupAllSessions(), sleep(6000)]); process.exit(0); });
}

async function loadSettings(n) {
  let saved = null, fromDb = false;
  if (mongoCol) {
    try { const d = await mongoCol.findOne({ _id: n }); if (d?.settings) { saved = d.settings; fromDb = true; } }
    catch (e) { console.error(`[${n}] mongo load failed:`, e?.message); }
  }
  if (!saved) { try { saved = await fs.readJson(path.join(sessionDir(n), 'bot-settings.json')); } catch { /* first run */ } }
  const settings = { ...DEFAULT_SETTINGS, ...(saved || {}) };
  for (const k of ['FOOTER', 'MOVIE_FOOTER']) if (/ᴅᴇᴠ ᴍɪɴᴜ ✕ ᴛᴇᴀᴍ/.test(settings[k] || '')) settings[k] = '';   // old default footer -> new menu footer
  if (!settings.AUTO_REPLIES || typeof settings.AUTO_REPLIES !== 'object') settings.AUTO_REPLIES = {};
  else if (settings.AUTO_REPLIES === DEFAULT_SETTINGS.AUTO_REPLIES) settings.AUTO_REPLIES = {};
  if (mongoCol && saved && !fromDb) saveSettings(n, settings);   // migrate old file settings into the database
  return settings;
}
// memory eka wahama update wenawa; DB/file write eka background eke (debounce) wenawa
const pendingSave = new Map();
function saveSettings(n, s) {
  clearTimeout(pendingSave.get(n));
  pendingSave.set(n, setTimeout(() => { pendingSave.delete(n); persistSettings(n, s).catch(e => console.error(`[${n}] save failed:`, e?.message)); }, 400));
  return Promise.resolve();
}
async function persistSettings(n, s) {
  if (mongoCol) await mongoCol.updateOne({ _id: n }, { $set: { settings: s, updated: new Date() } }, { upsert: true }).catch(e => console.error(`[${n}] mongo save failed:`, e?.message));
  await fs.pathExists(sessionDir(n)).then(ok => ok && fs.writeJson(path.join(sessionDir(n), 'bot-settings.json'), s)).catch(() => {});
}

// ------------------------------------------------------------
//  Menu
// ------------------------------------------------------------
// ---------- 🔤 fancy letters for the menu ----------
const mapChars = (s, up, lo, dg) => String(s).replace(/[A-Za-z0-9]/g, c => {
  const k = c.charCodeAt(0);
  if (k >= 65 && k <= 90) return String.fromCodePoint(up + k - 65);
  if (k >= 97 && k <= 122) return String.fromCodePoint((lo ?? up) + k - 97);
  if (dg && k >= 48 && k <= 57) return String.fromCodePoint(dg + k - 48);
  return c;
});
const bold = s => mapChars(s, 0x1D400, 0x1D41A, 0x1D7CE);                 // 𝐌𝐈𝐍𝐔
const sans = s => mapChars(String(s).toUpperCase(), 0x1D5A0);              // 𝖬𝖨𝖭𝖴
const keycap = n => String(n).split('').map(d => `${d}\uFE0F\u20E3`).join('');
const platformName = () => {
  const e = process.env;
  if (e.RAILWAY_ENVIRONMENT || e.RAILWAY_PROJECT_ID) return 'Railway';
  if (e.DYNO) return 'Heroku';
  if (e.RENDER) return 'Render';
  if (e.KOYEB_APP_NAME) return 'Koyeb';
  if (e.REPL_ID) return 'Replit';
  if (e.TERMUX_VERSION || /com\.termux/.test(e.PREFIX || '')) return 'Termux';
  return ({ linux: 'Linux', win32: 'Windows', darwin: 'macOS', android: 'Android' })[os.platform()] || os.platform();
};
const BOT_VERSION = 'V1.1.0';
const menuFoot = ctx => `\n\n> ${ctx?.settings?.FOOTER || FOOTER_TEXT}`;
const menuTitle = ctx => bold(botName(ctx)).replace('𝐗𝐌𝐃', '𝐱𝐌𝐃');
const countCmds = text => (String(text).match(/^┃ ❍ /gm) || []).length + (String(text).match(new RegExp('^┃ \\*⛓️ ' + PREFIX.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gm')) || []).length + (String(text).match(/on\/off_$/gm) || []).length;

function menuInfo(ctx, ping = 'N/A') {
  const date = new Date().toLocaleString('en-GB', { timeZone: 'Asia/Colombo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).replace(',', '');
  return `╭━━━〔 ${menuTitle(ctx)} 〕━━━╮

*╭────────────➣*
*┃Hey...I’m ᴍɪɴᴜ xᴍᴅ 🥹🎀*
*╰──────────────➣*

*╭──〔 ${bold('SYSTEM INFO')} 〕──➣*
*┃🗓 \`𝖣𝖺𝗍𝖾\` :* ${date}
*┃⚙ \`𝖵𝖾𝗋𝗌𝗂𝗈𝗇\` :* ${BOT_VERSION}
*┃💬 \`𝖯𝗋𝖾𝖿𝗂𝗑\` :* ${PREFIX}
*╰──────────────➣*

*╭──〔 ${bold('CONTACT US')} 〕──➣*
*┃👤 \`𝖮𝗐𝗇𝖾𝗋\` :* *Minu x team*
*┃📞 \`𝖭𝗎𝗆𝖻𝖾𝗋\` :* *776532488 /*
*┃📞 773716255*
*┃🌐 \`𝖶𝖾𝖻 𝗅𝗂𝗇𝗄\` :* ${PUBLIC_URL || 'N/A'}
*╰──────────────➣*`;
}
function menuText(ctx) {
  const body = MENU_CATS.slice(0, -1).map(c => c.build(ctx)).join('\n\n');
  return `${menuInfo(ctx)}\n\n${body}${menuFoot(ctx)}`;
}


// ------------------------------------------------------------
//  Category menu  (.menu -> reply a number -> that category's page)
// ------------------------------------------------------------
const mBox = (title, lines) => {
  const head = String(title).replace(/\*([^*]+)\*/, (_, x) => `*${bold(x)}*`);
  const body = lines.map(l => { l = String(l); return l === '' ? '┃' : l.startsWith('┃') ? l : l.split('\n').map(x => `┃ ${x}`).join('\n'); });
  return `╭━━〔 ${head} 〕━➢\n${body.join('\n')}\n╰━━━━━━━━━━━━━━➢`;
};
const mCmd = (c, d) => `┃ ❍ \`${PREFIX}${c}\`${d ? `\n┃    ╰ _${d}_` : ''}`;
const mState = (ctx, groups) => SETTING_DEFS.filter(d => groups.includes(d.group)).map(d => `┃ ${ctx.settings[d.key] ? '✅' : '❌'} *${d.label}*\n┃    ╰ _${PREFIX}${d.cmd} on/off_`);
const MENU_CATS = [
  { icon: '🎥', name: 'Movies & TV', sub: 'cz · tmb · hf · mm · ss · hela · mb · mbs', build: ctx => {
    const MV_CMDS = [['cz', 'cineSubz movie'], ['tmb', 'theMovieBox'], ['hf', 'HelaFix sinhala movie'], ['mm', 'MovieManiaLK'], ['ss', 'sinhala subs'], ['hela', 'HelaSub sinhala mv'], ['mb', 'MovieBox trailer'], ['mbs', 'MovieSubLK']];
    return `╭━━〔 🎥 𝐌𝐎𝐕𝐈𝐄 & 𝐓𝐕〕━━➢
┃ 📝 \`𝖢𝗆𝖽\`: *Movie / Tv*
┃ 📊 \`𝖠𝗏𝖺𝗂𝗅𝖺𝖻𝗅𝖾\` : *${MV_CMDS.length}*
╰━━━━━━━━━━━━━━➢

${MV_CMDS.map(([c, d]) => `┃ *⛓️ ${PREFIX}${c} ( ${d} )*`).join('\n')}
╰━━━━━━━━━━━━━━➢`;
  } },
  { icon: '📥', name: 'Downloaders', sub: 'youtube · apk · movies · books', build: ctx => {
    const DL_CMDS = ['apk', 'yt', 'hela', 'anime', 'sc', 'nethmv', 'tg', 'mb', 'pd', 'song', 'cs', 'lite', 'book', 'cine', 'cz', 'dm'];
    const states = mState(ctx, ['Downloaders']);
    return `╭━━〔 📥 ${bold('DOWNLOAD')} 〕━━➢
┃ 📝 \`𝖢𝗆𝖽\`: *Dounload*
┃ 📊 \`𝖠𝗏𝖺𝗂𝗅𝖺𝖻𝗅𝖾\`: *${DL_CMDS.length}*
╰━━━━━━━━━━━━━━➢

${DL_CMDS.map(c => `┃ *⛓️ ${PREFIX}${c}*`).join('\n')}
╰━━━━━━━━━━━━━━➢${states.length ? `\n\n${states.join('\n')}` : ''}`;
  } },
  { icon: '💗', name: 'Minu AI & Songs', sub: 'chat with Minu · she sends songs', build: ctx => {
    const AI_CMDS = [['minu', 'questions'], ['song', 'MP3 song name'], ['lang', 'english / sinhala']];
    return `╭━〔 🤖 *𝐌𝐈𝐍𝐔 𝐀𝐈 & 𝐒𝐎𝐍𝐆𝐒* 〕━➢

┃ *⛓️ 🎀 Say *Hey Minu …* or *මිනු* she answers like a sweet girl (Sinhala)

┃ *⛓️ 🎧 *Minu, <song name> sindu ekak danna* — Minu sends the song

┃ *⛓️ ⚡ minu yt <name>* / *minu antidelete on karanna* / *මිනු mode eka private කරන්න* — Minu runs any command for you (owner commands stay owner-only)

${AI_CMDS.map(([c, d]) => `┃ *⛓️ ${PREFIX}${c} ( ${d} )*`).join('\n')}
╰━━━━━━━━━━━━━➢`;
  } },
  { icon: '👥', name: 'Group tools', sub: 'kick · add · promote · tagall', build: ctx => {
    const GP_CMDS = [['kick', '@ / reply / number'], ['add', 'number'], ['promote', 'number'], ['demote', '@ / reply'], ['mute', ''], ['unmute', ''], ['hidetag', 'text'], ['tagall', ''], ['link', ''], ['revoke', ''], ['gname', 'text'], ['gdesc', 'text'], ['admins', ''], ['leave', 'owner']];
    return `╭━〔 👥 *𝐆𝐑𝐎𝐔𝐏 𝐓𝐎𝐎𝐋𝐒* 〕━➢
┃ 📝 \`𝖢𝗆𝖽\`: *Gruop Tools*
┃ 📊 \`𝖠𝗏𝖺𝗂𝗅𝖺𝖻𝗅𝖾\` : *${GP_CMDS.length}*
╰━━━━━━━━━━━━━━➢

${GP_CMDS.map(([c, d]) => `┃ *⛓️ ${PREFIX}${c}*${d ? ` *( ${d} )*` : ''}`).join('\n')}
╰━━━━━━━━━━━━━➢`;
  } },
  { icon: '🎭', name: 'Stickers & Reactions', sub: 'sound sticker · sticker react', build: ctx => {
    const ST_CMDS = [['saudio', 'sound stiker create'], ['sticker', 'image -> stiker'], ['rstc add', 'max 20'], ['rstc', 'count'], ['rstc auto on / random / off', ''], ['rstc list / del ( no ) / reset', ''], ['unrstc / ' + PREFIX + 'unrstc all', '']];
    return `╭━〔 🎭 𝐒𝐓𝐊𝐄𝐑𝐒 & 𝐑𝐄𝐀𝐂𝐓〕━➢
┃ 📝 \`𝖢𝗆𝖽\`: *Stkers & reaction*
┃ 📊 \`𝖠𝗏𝖺𝗂𝗅𝖺𝖻𝗅𝖾\` : *${ST_CMDS.length}*
╰━━━━━━━━━━━━━➢

${ST_CMDS.map(([c, d]) => `┃ *⛓️ ${PREFIX}${c}*${d ? ` *( ${d} )*` : ''}`).join('\n')}
╰━━━━━━━━━━━━━➢`;
  } },
  { icon: '💘', name: 'Love & Schedule', sub: 'love edits · auto react · scheduler', build: ctx => mBox('💘 *LOVE & SCHEDULE*', [
    mCmd('love [name]', 'Romantic edit card'), mCmd('lovequote', 'Random love quote'), mCmd('loveletter [name]', 'Love letter'), mCmd('lovemeter a & b', 'Love meter'), mCmd('heart', 'Heart art'), '',
    '*Owner*', mCmd('I-love-you [name]', 'Hard 15-emoji burst + auto love react in this chat'), mCmd('loveoff', 'Stop the auto love react'), '',
    mCmd('schedule <time> <text>', 'Send a message later (reply to photo / video / audio to schedule media)'), mCmd('schedules', 'Pending list'), mCmd('unschedule <id>', 'Cancel one'),
  ]) },
  { icon: '🛡️', name: 'Protection', sub: 'anti delete · edit · call · link', build: ctx => mBox('🛡️ *PROTECTION*', [...mState(ctx, ['Protection', 'Groups']), '', mCmd('vv', 'Reply to a view-once message (owner)')]) },
  { icon: '📡', name: 'Status & Chat', sub: 'auto view · like · react', build: ctx => mBox('📡 *STATUS & CHAT*', [...mState(ctx, ['Status', 'Chat']), '', `💡 _Status emojis: ${PREFIX}setting → Text & Branding_`]) },
  { icon: '🧰', name: 'Tools', sub: 'alive · ping · react · panel', build: ctx => mBox('🧰 *TOOLS*', [
    mCmd('menu', 'This menu'), mCmd('minu …', 'Say "minu" + anything: Sinhala AI reply'), mCmd('pair <number>', 'Get a pairing code (link another number)'), mCmd('alive  /  ping', 'Speed + uptime'), mCmd('react <channel url> <emojis>', 'Channel reactions (owner)'), mCmd('gsend <group link> <movie>', 'Movie (480p) straight into a group'), mCmd('panel', 'Get a web panel login key (owner)'),
    mCmd('logo / logogaming / logocartoon / logohand / logo3d <name>', 'AI logo maker'),
  ]) },
  { icon: '🧩', name: 'Extras', sub: 'ai · sticker · qr · calc · tools', build: ctx => mBox('🧩 *EXTRAS*', [
    mCmd('ai <question>', 'Ask the AI (Sinhala when you say "Hey Minu …")'), mCmd('sticker  /  toimg', 'Reply to an image / sticker'), mCmd('qr <text>  /  short <url>', 'QR code · short link'), mCmd('calc <sum>  /  weather <city>', 'Calculator · weather'),
    mCmd('ytmp3 / ytmp4 / yts', 'YouTube audio · video · search'), mCmd('tt2 / ttsearch', 'TikTok'), mCmd('gdl <drive link>', 'Google Drive download'),
    mCmd('jid / owner / groupinfo / tagall', 'Chat tools (tagall: admins)'), mCmd('adauto key|reply', 'Keyword auto replies (owner)'), mCmd('set', 'Quick settings (owner)'), mCmd('restart / reset / stop', 'Bot control (owner)'),
    `🧠 *AI manager:* ${PUBLIC_URL ? `${PUBLIC_URL}/ai` : '/ai'}`,
  ]) },
  { icon: '⚙️', name: 'Settings', sub: 'number menu · web panel', build: ctx => mBox('⚙️ *SETTINGS (owner)*', [
    mCmd('setting', 'Number-reply menu: switches + bot name, footers, caption'), '', ...mState(ctx, ['Mode']), '',
    `🌐 *Web panel:* ${PUBLIC_URL ? `${PUBLIC_URL}/setting` : '/setting'}`, `🔐 _Login key comes to your WhatsApp (${PREFIX}panel)_`,
  ]) },
  { icon: '📜', name: 'Full command list', sub: 'everything in one message', build: ctx => menuText(ctx) },
];
function menuMain(ctx, ping = 'N/A') {
  let t = `${menuInfo(ctx, ping)}\n\n╭━━〔 *${bold('MENU LIST')}* 〕━➢\n`;
  const counts = MENU_CATS.slice(0, -1).map(c => countCmds(c.build(ctx))), total = counts.reduce((a, b) => a + b, 0);
  MENU_CATS.forEach((c, i) => { t += `┃ *${keycap(i + 1)}* *➠* *${sans(c.name)} (${i === MENU_CATS.length - 1 ? total : counts[i]})*\n`; });
  t += `╰━━━━━━━━━━━━━━➢\n\n_🔢  Reply with the number to select the category._${menuFoot(ctx)}`;
  return t;
}
async function sendMenuMain(ctx, chat, quoted) {
  const { sock } = ctx;
  const ts = Number(quoted?.messageTimestamp?.low ?? quoted?.messageTimestamp ?? 0);
  const lat = ts ? Date.now() - ts * 1000 : 0;
  const text = menuMain(ctx, lat > 0 && lat < 60000 ? `${lat} ms` : 'N/A');
  const sent = await sock.sendMessage(chat, { image: logoContent(), caption: text }, { quoted }).catch(() => sock.sendMessage(chat, { text }, { quoted }));
  if (sent?.key?.id) addWait(ctx, chat, sent.key.id, 'menu', {});
  return sent;
}
async function handleMenuPick(ctx, chat, msg, w, n) {
  const { sock } = ctx;
  w.exp = Date.now() + WAIT_TTL;
  if (n === 0) return sendMenuMain(ctx, chat, msg);
  const cat = MENU_CATS[n - 1];
  if (!cat) return sock.sendMessage(chat, { text: `${L(ctx, 'pick_range', { n: MENU_CATS.length })}` }, { quoted: msg });
  await sock.sendMessage(chat, { react: { text: cat.icon, key: msg.key } }).catch(() => {});
  const sent = await sock.sendMessage(chat, { text: `${cat.build(ctx)}\n\n_↩️  Reply *0* for the main menu, or *1-${MENU_CATS.length}* for another category._${menuFoot(ctx)}` }, { quoted: msg });
  if (sent?.key?.id) addWait(ctx, chat, sent.key.id, 'menu', {});
}

// ---------- ⚡ sent-file cache: a movie uploaded once is re-sent INSTANTLY (forward, no re-upload) ----------
const SENT_FILE = path.join(SESS_DIR, '_sent-cache.json');
const sentCache = new Map();   // link -> { key, message }
const BJ = B.BufferJSON;
(async () => {
  try {
    if (!BJ) return;
    const raw = JSON.parse(await fs.readFile(SENT_FILE, 'utf8'), BJ.reviver);
    for (const [k, v] of Object.entries(raw)) sentCache.set(k, v);
  } catch { /* first run */ }
})();
let saveTimer = null;
function persistSent() {
  if (!BJ) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.ensureDir(SESS_DIR).then(() => fs.writeFile(SENT_FILE, JSON.stringify(Object.fromEntries(sentCache), BJ.replacer))).catch(() => {});
  }, 3000);
}
function rememberSent(link, sent) {
  if (!sent?.message) return;
  sentCache.set(link, { key: sent.key, message: sent.message });
  if (sentCache.size > 300) sentCache.delete(sentCache.keys().next().value);
  persistSent();
}

// ------------------------------------------------------------
//  Movie flow  (search -> [episodes] -> quality -> file)
// ------------------------------------------------------------
function addWait(ctx, chat, id, stage, data) {
  ctx.waiting.set(id, { chat, stage, data, exp: Date.now() + WAIT_TTL });
  ctx.lastWait.set(chat, id);
}

async function sendRich(ctx, chat, image, caption, quoted) {
  const { sock } = ctx;
  if (image) {
    try { return await sock.sendMessage(chat, { image: typeof image === 'string' ? { url: image } : image, caption }, { quoted }); }
    catch { /* fall through to text */ }
  }
  return sock.sendMessage(chat, { text: caption }, { quoted });
}

async function cmdMovie(ctx, chat, msg, query, sourceIds, dest = null) {
  const { sock } = ctx;
  if (!query) {
    return sock.sendMessage(chat, { text: `🎬 *Movie / TV nama denna!*\n\nEg: ${PREFIX}movie Avatar\n    ${PREFIX}m Vikings${foot(ctx)}` }, { quoted: msg });
  }
  sourceIds = sourceIds.filter(id => ctx.settings[`SRC_${id}`] !== false);
  if (!sourceIds.length) return sock.sendMessage(chat, { text: `🚫 Me source eka owner disable karala thiyenne.${foot(ctx)}` }, { quoted: msg });
  await sock.sendMessage(chat, { react: { text: '🔍', key: msg.key } }).catch(() => {});

  const settled = await Promise.allSettled(sourceIds.map(id => withTimeout(searchSource(id, query), 18000)));
  const lists = settled.map(r => (r.status === 'fulfilled' ? r.value : []));
  const results = interleave(lists, 20);

  if (!results.length) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    return sock.sendMessage(chat, { text: `❌ *No results* for _${query}_\n\n💡 Spelling balanna / English nama danna.${foot(ctx)}` }, { quoted: msg });
  }

  let t = `🎬 *SEARCH RESULTS*\n🔎 _${clip(query, 40)}_  •  ${results.length} found\n${dest ? `📤 *Send to:* ${dest.name}\n` : ''}\n`;
  results.forEach((it, i) => {
    t += `*${pad(i + 1)}* ➜ ${isSeries(it) ? '📺' : '🎥'} ${clip(it.title, 44)}${it.year ? ` (${it.year})` : ''}\n`;
    t += `      ↳ _${SOURCES[it.site].label}_${it.imdb ? ` • ⭐ ${it.imdb}` : ''}\n`;
  });
  t += `\n🔢 *Reply with a number*${foot(ctx)}`;

  const sent = await sendRich(ctx, chat, results[0].image || logoContent(), t, msg);
  addWait(ctx, chat, sent.key.id, 'search', { results, dest });
}

async function handlePick(ctx, chat, msg, w, idx) {
  const { sock } = ctx;
  const quoted = msg;
  if (w.stage === 'settings') return handleSettingsPick(ctx, chat, msg, w, idx);
  if (w.stage === 'menu') return handleMenuPick(ctx, chat, msg, w, idx + 1);
  if (w.stage.startsWith('dz_')) return handleDz(ctx, chat, msg, w, idx);
  if (w.stage.startsWith('yt_')) return handleYt(ctx, chat, msg, w, idx);
  if (w.stage.startsWith('mb_')) return handleMb(ctx, chat, msg, w, idx);
  if (w.stage.startsWith('apk_')) return handleApk(ctx, chat, msg, w, idx);
  if (w.stage.startsWith('hela_')) return handleHela(ctx, chat, msg, w, idx);
  if (w.stage.startsWith('anime_')) return handleAnime(ctx, chat, msg, w, idx);
  if (w.stage.startsWith('dm_')) return handleDm(ctx, chat, msg, w, idx);
  if (w.stage.startsWith('cz_')) return handleCz(ctx, chat, msg, w, idx);
  if (w.stage.startsWith('bk_')) return handleBook(ctx, chat, msg, w, idx);
  if (w.stage.startsWith('sc_')) return handleSC(ctx, chat, msg, w, idx);
  if (w.stage.startsWith('nethmv_')) return handleNethmv(ctx, chat, msg, w, idx);
  if (w.stage.startsWith('song_')) return handleSong(ctx, chat, msg, w, idx);
  if (w.stage.startsWith('tt_')) return handleTt(ctx, chat, msg, w, idx);
  if (w.stage.startsWith('hf_')) return handleHf(ctx, chat, msg, w, idx);
  if (w.stage.startsWith('mm_')) return handleMm(ctx, chat, msg, w, idx);
  if (w.stage.startsWith('tmb_')) return handleTmb(ctx, chat, msg, w, idx);
  const list = w.stage === 'search' ? w.data.results : w.stage === 'episodes' ? w.data.episodes : w.data.links;
  if (!(idx >= 0 && idx < list.length)) {
    return sock.sendMessage(chat, { text: `${L(ctx, 'pick_range', { n: list.length })}` }, { quoted });
  }
  await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});

  try {
    // ---------- 1) a search result was chosen ----------
    if (w.stage === 'search') {
      const item = list[idx];
      const src = SOURCES[item.site];

      if (isSeries(item) && src.p.startsWith('movie/')) {
        const d = await cached(`tv:${item.link}`, 15 * 60 * 1000, () => api(`${src.p}/tv/info`, item.link));
        const info = d?.data;
        const eps = (info?.episodes || []).map((e, i) => ({
          name: e.episode_name || e.name || `Episode ${i + 1}`,
          url: e.episode_url || e.url || e.link,
        })).filter(e => e.url);
        if (eps.length) {
          let t = `📺 *${info.title || item.title}*\n⭐ ${info.rating || info.imdb || 'N/A'}  •  📅 ${info.year || 'N/A'}\n🎭 ${(info.genres || []).join(', ') || 'N/A'}\n\n*📂 EPISODES (${eps.length})*\n`;
          eps.slice(0, 80).forEach((e, i) => { t += `*${pad(i + 1)}* ➜ ${clip(e.name, 40)}\n`; });
          if (eps.length > 80) t += `_...tawath ${eps.length - 80}k thiyenawa_\n`;
          t += `\n🔢 *Episode number ekata reply karanna*${foot(ctx)}`;
          const sent = await sendRich(ctx, chat, info.image || item.image || logoContent(), t, quoted);
          addWait(ctx, chat, sent.key.id, 'episodes', { episodes: eps, site: item.site, title: info.title || item.title, poster: info.image || item.image, dest: w.data.dest });
          return;
        }
      }

      const d = await cached(`i:${item.link}`, 15 * 60 * 1000, () => api(`${src.p}/infodl`, item.link));
      const info = d?.data;
      if (!info) throw new Error('Details hamu unee naha.');
      const links = normalizeLinks(info.downloads);
      if (!links.length) throw new Error('Download links hamu unee naha.');
      return showLinks(ctx, chat, quoted, {
        title: info.title || item.title, year: info.year || item.year,
        imdb: info.imdb || info.rating || item.imdb, poster: info.image || item.image,
        genres: (info.genres || info.tags || []).join?.(', ') || '', story: info.story, site: src.label,
        duration: info.duration, lang: info.language,
      }, links, w.data.dest);
    }

    // ---------- 2) an episode was chosen ----------
    if (w.stage === 'episodes') {
      const ep = list[idx];
      const src = SOURCES[w.data.site];
      const d = await cached(`ep:${ep.url}`, 15 * 60 * 1000, () => api(`${src.p}/tv/dl`, ep.url));
      const links = normalizeLinks(d?.data);
      if (!links.length) throw new Error('Me episode ekata links hamu unee naha.');
      return showLinks(ctx, chat, quoted, { title: `${w.data.title} - ${ep.name}`, poster: w.data.poster, site: src.label }, links, w.data.dest);
    }

    // ---------- 3) a quality was chosen -> send the file ----------
    if (w.stage === 'links') {
      return sendFile(ctx, chat, quoted, w.data.meta, list[idx], w.data.dest);
    }
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await sock.sendMessage(chat, { text: `❌ *Error:* ${clip(e.message, 200)}${foot(ctx)}` }, { quoted });
  }
}

async function showLinks(ctx, chat, quoted, meta, links, dest = null) {
  const { sock } = ctx;
  let t = `🎬 *${meta.title}*${meta.year ? ` (${meta.year})` : ''}\n`;
  if (meta.imdb) t += `⭐ *IMDb:* ${meta.imdb}\n`;
  if (meta.genres) t += `🎭 *Genres:* ${clip(meta.genres, 60)}\n`;
  if (meta.duration) t += `⏳ *Duration:* ${meta.duration}\n`;
  if (meta.lang) t += `🗣️ *Lang:* ${meta.lang}\n`;
  t += `🗿 *Source:* ${meta.site}\n`;
  if (dest) t += `📤 *Send to:* ${dest.name}\n`;
  if (meta.story) t += `\n📖 _${clip(meta.story, 220)}_\n`;
  t += `\n*📥 SELECT QUALITY (${links.length})*\n`;
  links.slice(0, 40).forEach((d, i) => {
    const ic = /1080|2160|4k/i.test(d.quality) ? '🔥' : /720/.test(d.quality) ? '💎' : '📱';
    t += `*${pad(i + 1)}* ➜ ${ic} ${d.tag}${d.quality}${d.size ? ` 💾 ${d.size}` : ''}\n`;
  });
  t += `\n🔢 *Reply with a number*${foot(ctx)}`;
  const shown = links.slice(0, 40);
  const sent = await sendRich(ctx, chat, meta.poster || logoContent(), t, quoted);
  addWait(ctx, chat, sent.key.id, 'links', { meta, links: shown, dest });
  await sock.sendMessage(chat, { react: { text: '✅', key: quoted.key } }).catch(() => {});
}

// ------------------------------------------------------------
//  .dz  DubZoneLK  (search -> [episode] -> link -> file)
// ------------------------------------------------------------
const dzGet = async (p, params) => {
  const r = await web.get(`${DZ_API}/${p}`, { params: { ...params, api_key: DZ_KEY }, timeout: 25000 });
  if (!r.data?.status) throw new Error('DubZone API failed');
  return r.data;
};

async function cmdDz(ctx, chat, msg, query) {
  const { sock } = ctx;
  if (!DZ_KEY) return sock.sendMessage(chat, { text: `❌ DZ_API_KEY .env eke set karala ne.${foot(ctx)}` }, { quoted: msg });
  if (!query) return sock.sendMessage(chat, { text: `❌ *Usage:* ${PREFIX}dz <name>\n\n📝 *Example:*\n${PREFIX}dz heirs${foot(ctx)}` }, { quoted: msg });
  await sock.sendMessage(chat, { react: { text: '🔍', key: msg.key } }).catch(() => {});
  try {
    const res = await cached(`dz:${query.toLowerCase()}`, 10 * 60 * 1000, async () => {
      const r = await web.get(`${DZ_API}/search`, { params: { q: query, query, type: 'all', api_key: DZ_KEY }, timeout: 20000 });
      return r.data;
    });
    const results = (res?.status && Array.isArray(res.results)) ? res.results.slice(0, 10) : [];
    if (!results.length) return sock.sendMessage(chat, { text: `❌ *No results for:* ${query}${foot(ctx)}` }, { quoted: msg });
    let t = `🎬 *DUBZONELK SEARCH*\n📋 « ${query} »\n\n`;
    results.forEach((it, i) => { t += `*${pad(i + 1)}* ➜ ${clip(it.title, 45)}\n      📅 ${it.year || 'N/A'} • 🎞 ${it.type || 'N/A'}\n`; });
    t += `\n🔢 *Reply with a number*${foot(ctx)}`;
    const sent = await sendRich(ctx, chat, results[0].poster, t, msg);
    addWait(ctx, chat, sent.key.id, 'dz_search', { results });
  } catch (e) {
    await sock.sendMessage(chat, { text: `❌ *API Error:* ${clip(e.message, 150)}${foot(ctx)}` }, { quoted: msg });
  }
}

function dzLinks(arr) {
  return (Array.isArray(arr) ? arr : [])
    .map(l => ({ link: fixUrl(l.url || l.link), quality: l.quality || 'HD', size: l.size || '', server: l.server || '', tag: '' }))
    .filter(l => l.link.startsWith('http'));
}

async function showDzLinks(ctx, chat, quoted, meta, links, locked = []) {
  const { sock } = ctx;
  let t = `🎬 *${meta.title}*${meta.year ? ` (${meta.year})` : ''}\n`;
  if (meta.sub) t += `${meta.sub}\n`;
  t += `🗿 *Source:* DubZoneLK\n\n*📥 SELECT QUALITY (${links.length})*\n`;
  links.slice(0, 30).forEach((d, i) => { t += `*${pad(i + 1)}* ➜ ✅ ${d.quality}${d.size ? ` 💾 ${d.size}` : ''}${d.server ? ` (${d.server})` : ''}\n`; });
  (locked || []).forEach(l => { t += `🔒 ${l.quality}${l.size ? ` 💾 ${l.size}` : ''} _(Premium)_\n`; });
  t += `\n🔢 *Reply with a number*${foot(ctx)}`;
  const sent = await sendRich(ctx, chat, meta.poster || logoContent(), t, quoted);
  addWait(ctx, chat, sent.key.id, 'dz_links', { meta, links: links.slice(0, 30) });
  await sock.sendMessage(chat, { react: { text: '✅', key: quoted.key } }).catch(() => {});
}

async function handleDz(ctx, chat, msg, w, idx) {
  const { sock } = ctx;
  const quoted = msg;
  const bad = n => sock.sendMessage(chat, { text: `${L(ctx, 'pick_range', { n: n })}` }, { quoted });
  try {
    // 1) search result chosen
    if (w.stage === 'dz_search') {
      const list = w.data.results;
      if (!(idx >= 0 && idx < list.length)) return bad(list.length);
      await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
      const item = list[idx];
      const isMovie = String(item.type).toLowerCase() === 'movie';
      const d = (await dzGet(isMovie ? 'info' : 'tvshow', { url: item.url })).data;
      if (!d) throw new Error('Details hamu unee naha.');
      if (d.type === 'movie' || isMovie) {
        const links = dzLinks(d.download_links);
        if (!links.length) throw new Error('Download links hamu unee naha.');
        return showDzLinks(ctx, chat, quoted, {
          title: d.imdb_title || item.title, year: d.year || item.year, poster: d.poster || item.poster,
          sub: `⭐ ${d.imdb_rating || 'N/A'}  •  ⏱ ${d.runtime || 'N/A'}  •  🎭 ${(d.genres || []).join(', ') || 'N/A'}`,
        }, links, d.locked_qualities);
      }
      const t = `📺 *${d.imdb_title || item.title}* (${d.year || item.year || 'N/A'})\n⭐ ${d.imdb_rating || 'N/A'}  •  🎭 ${(d.genres || []).join(', ') || 'N/A'}\n\n📖 _${clip(d.description, 250)}_\n\n🔢 *Episode number ekata reply karanna (e.g. 1)*${foot(ctx)}`;
      const sent = await sendRich(ctx, chat, d.poster || item.poster || logoContent(), t, quoted);
      return addWait(ctx, chat, sent.key.id, 'dz_ep', { show: d, item });
    }

    // 2) episode number typed
    if (w.stage === 'dz_ep') {
      const num = idx + 1;
      if (num < 1) return bad(999);
      await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
      const ep = (await dzGet('episode', { url: w.data.show.url || w.data.item.url, ep: num, episode: num })).data;
      const links = dzLinks(ep?.download_links);
      if (!links.length) throw new Error(`Episode ${num} ekata links hamu unee naha.`);
      return showDzLinks(ctx, chat, quoted, {
        title: ep.series || w.data.show.imdb_title, poster: ep.poster || w.data.show.poster,
        sub: `🎞 *Episode:* ${ep.episode || num}${ep.code ? ` (${ep.code})` : ''}`,
      }, links);
    }

    // 3) quality chosen -> mega = link only, direct = download + send as document
    if (w.stage === 'dz_links') {
      const list = w.data.links;
      if (!(idx >= 0 && idx < list.length)) return bad(list.length);
      const dl = list[idx];
      if (/mega\.nz/i.test(dl.link)) {
        return sock.sendMessage(chat, { text: `✅ *Download Link Ready!*\n\n🎬 *${w.data.meta.title}*\n🎥 *Quality:* ${dl.quality}\n💾 *Size:* ${dl.size || 'N/A'}\n\n🔗 ${dl.link}\n\n💡 _Mega links must be opened in a browser._${foot(ctx)}` }, { quoted });
      }
      await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
      return sendFile(ctx, chat, quoted, { ...w.data.meta, site: 'DubZoneLK' }, dl);
    }
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await sock.sendMessage(chat, { text: `❌ *Error:* ${clip(e.message, 200)}${foot(ctx)}` }, { quoted });
  }
}

// ============================================================
//  🎨 LOGO GENERATOR PACK (5 commands - Pollinations AI)
// ============================================================
async function _makeLogo(ctx, chat, msg, args, cfg) {
  const { sock } = ctx;
  if (!args.length) {
    return sock.sendMessage(chat, {
      text: `${cfg.icon} *${cfg.title}*\n\n*Usage:* ${PREFIX}${cfg.cmd} <brand name>\n*Extra:* ${PREFIX}${cfg.cmd} <name> | <color/style>\n\n*Example:*\n${PREFIX}${cfg.cmd} Shaggy Tech\n${PREFIX}${cfg.cmd} Shaggy | gold & black${foot(ctx)}`
    }, { quoted: msg });
  }

  // "Name | extra details" split
  const raw = args.join(' ').trim();
  let brand = raw, extra = '';
  if (raw.includes('|')) {
    const [b, ...r] = raw.split('|');
    brand = b.trim();
    extra = r.join('|').trim();
  }
  if (!brand) brand = 'Brand';

  const prompt = `${cfg.prompt(brand, extra)}, vector logo, clean background, centered, high quality, no watermark, no text errors, professional design`;
  const seed = Math.floor(Math.random() * 999999);
  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=1024&height=1024&model=flux&nologo=true&seed=${seed}`;

  await sock.sendMessage(chat, { react: { text: cfg.icon, key: msg.key } }).catch(() => {});
  await sock.sendMessage(chat, {
    text: `${cfg.icon} *Generating ${cfg.shortTitle}...*\n\n🏷️ *Brand:* ${clip(brand, 40)}${extra ? `\n🎨 *Style:* ${clip(extra, 40)}` : ''}\n⏳ _Poddak inna (5-15s)..._`
  }, { quoted: msg });

  try {
    const r = await web.get(url, { responseType: 'arraybuffer', timeout: 90000 });
    const buf = Buffer.from(r.data);
    if (!buf.length || buf.length < 2000) throw new Error('Empty image');

    await sock.sendMessage(chat, {
      image: buf,
      caption: `${cfg.icon} *${cfg.shortTitle}*\n\n🏷️ *Brand:* ${clip(brand, 60)}${extra ? `\n🎨 *Style:* ${clip(extra, 60)}` : ''}\n📐 *Size:* 1024×1024${foot(ctx)}`
    }, { quoted: msg });

    await sock.sendMessage(chat, { react: { text: '✅', key: msg.key } }).catch(() => {});
  } catch (e) {
    await sock.sendMessage(chat, {
      text: `❌ *${cfg.shortTitle} failed:* ${clip(e.message, 120)}\n\n💡 _Aye try karanna._`
    }, { quoted: msg });
  }
}

// .logo - modern minimalist business logo
async function cmdLogo(ctx, chat, msg, args) {
  return _makeLogo(ctx, chat, msg, args, {
    cmd: 'logo', icon: '🎨', title: 'LOGO GENERATOR', shortTitle: 'Minimal Logo',
    prompt: (b, e) => `minimalist modern flat logo for "${b}", simple geometric icon, clean vector, ${e || 'blue and white color palette'}`
  });
}
// .logogaming - gaming / esports emblem
async function cmdLogoGaming(ctx, chat, msg, args) {
  return _makeLogo(ctx, chat, msg, args, {
    cmd: 'logogaming', icon: '🎮', title: 'GAMING LOGO', shortTitle: 'Gaming Logo',
    prompt: (b, e) => `esports gaming emblem logo for "${b}", aggressive fierce character, bold shield badge, neon glowing edges, dark background, ${e || 'purple and cyan colors'}`
  });
}
// .logocartoon - cute cartoon mascot logo
async function cmdLogoCartoon(ctx, chat, msg, args) {
  return _makeLogo(ctx, chat, msg, args, {
    cmd: 'logocartoon', icon: '🧸', title: 'CARTOON LOGO', shortTitle: 'Cartoon Logo',
    prompt: (b, e) => `cute cartoon mascot logo for "${b}", friendly kawaii character, vibrant colors, thick outline, circular badge, ${e || 'pastel color palette'}`
  });
}
// .logohand - handwritten / signature
async function cmdLogoHand(ctx, chat, msg, args) {
  return _makeLogo(ctx, chat, msg, args, {
    cmd: 'logohand', icon: '✒️', title: 'HANDWRITTEN LOGO', shortTitle: 'Signature Logo',
    prompt: (b, e) => `elegant handwritten signature calligraphy logo text "${b}", luxury script font, minimalist, gold foil texture, white background, ${e || 'gold and black'}`
  });
}
// .logo3d - 3D glossy metallic text
async function cmdLogo3D(ctx, chat, msg, args) {
  return _makeLogo(ctx, chat, msg, args, {
    cmd: 'logo3d', icon: '💎', title: '3D LOGO', shortTitle: '3D Logo',
    prompt: (b, e) => `3D glossy metallic text logo "${b}", shiny chrome letters, studio lighting, reflections, dark gradient background, high detail render, ${e || 'silver and blue'}`
  });
}

// ------------------------------------------------------------
//  .react <channel url> <emojis>
// ------------------------------------------------------------
async function cmdReact(ctx, chat, msg, args) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  const url = args[0];
  const emojis = args.slice(1).join('') || '❤️';
  if (!url || !/whatsapp\.com\/channel\//i.test(url)) {
    return say(`❌ *Usage:* ${PREFIX}react <channel_url> <emojis>\n\n📝 *Example:*\n${PREFIX}react https://whatsapp.com/channel/0029Vb76Ri8JkK7GrUmDbp1x/574 ❤️,🔥`);
  }
  if (!REACT_KEY) return say('❌ REACT_API_KEY .env eke set karala ne.');
  await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
  try {
    const { data: res } = await web.get(WA_REACT_API, { params: { url, emojis, apikey: REACT_KEY }, timeout: 30000 });
    if (res?.success && res.result?.ok) {
      await sock.sendMessage(chat, { react: { text: '✅', key: msg.key } }).catch(() => {});
      return say(`✅ *Reactions Sent Successfully!*\n\n🔗 *URL:* ${url}\n💖 *Emojis:* ${emojis}`);
    }
    await sock.sendMessage(chat, { react: { text: '⚠️', key: msg.key } }).catch(() => {});
    return say(`⚠️ *Reaction Failed!*\n\n🔗 *URL:* ${url}\n❌ *Reason:* API returned HTTP ${res?.result?.http || 400}. (Check if the channel is public or the URL is valid)`);
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    return say(`❌ *API Error:* ${clip(e.message, 150)}`);
  }
}

async function sendFile(ctx, chat, quoted, meta, dl, dest = null) {
  const { sock } = ctx;
  const target = dest?.jid || chat;                 // movie group (.send) or the same chat (normal flow)
  const opt = dest ? {} : { quoted };               // a message from another chat can't be quoted inside the group
  const react = e => sock.sendMessage(chat, { react: { text: e, key: quoted.key } }).catch(() => {});
  const say = text => sock.sendMessage(chat, { text: text + foot(ctx) }, { quoted });

  // 🖼️ movie post (poster + details): goes to the group right before the file
  const postFirst = async () => {
    if (!dest) return;
    let t = `🎬 *${meta.title}*${meta.year ? ` (${meta.year})` : ''}\n`;
    if (meta.imdb) t += `⭐ *IMDb:* ${meta.imdb}\n`;
    if (meta.genres) t += `🎭 *Genres:* ${clip(meta.genres, 60)}\n`;
    if (meta.duration) t += `⏳ *Duration:* ${meta.duration}\n`;
    if (meta.lang) t += `🗣️ *Lang:* ${meta.lang}\n`;
    t += `🗿 *Source:* ${meta.site || 'N/A'}\n`;
    if (meta.story) t += `\n📖 _${clip(meta.story, 300)}_\n`;
    t = t.trimEnd() + movieFoot(ctx);
    await sendRich(ctx, target, meta.poster || logoContent(), t, undefined);
  };
  const finished = async () => {
    await react('✅');
    if (dest) await say(`✅ *Sent to movie group*\n\n📤 ${dest.name}\n🎬 ${clip(meta.title, 50)}\n🎞️ ${dl.tag}${dl.quality}`);
  };

  // ⚡ already uploaded before? forward it instantly (few seconds, no download/upload)
  const hitSent = sentCache.get(dl.link);
  if (hitSent) {
    try {
      await postFirst();
      await sock.sendMessage(target, { forward: hitSent }, opt);
      return finished();
    } catch { sentCache.delete(dl.link); /* expired on WhatsApp servers -> normal path */ }
  }

  let probe = null, probeErr = '';
  { const r = await probeAny(dl.link); probe = r.probe; probeErr = r.err || ''; }
  if ((!probe || probe.html) && PD_RE.test(dl.link)) {            // 🛟 PixelDrain failed -> laksidu API
    const alt = await pixeldrainFallback(dl.link);
    if (alt) { const r = await probeAny(alt); if (r.probe && !r.probe.html) probe = r.probe; }
  }
  if (!probe || probe.html) {                                      // 🔎 link is a page (cinesubz zt page...) -> open it, find the mp4, download that
    for (const u of [...new Set([dl.link, dl.raw].filter(Boolean))]) {
      const found = await pageToFile(u).catch(e => { console.log('pageToFile error:', e?.message); return null; });
      if (found) { probe = found; break; }
    }
  }
  const looksLikeFile = /\.(mkv|mp4|avi|webm|mp3|apk|zip)(\?|$)/i.test(dl.link) || /\/api\/file\//.test(dl.link);
  if ((!probe || probe.html) && looksLikeFile && !probe?.html) {   // probe blocked but it is clearly a file link -> just try the download
    probe = { size: 0, ranges: false, url: dl.link, type: '', html: false, headers: { Referer: `https://${new URL(dl.link).hostname.split('.').slice(-2).join('.')}/` }, blind: true };
  }
  if (!probe || probe.html) {
    await react('⚠️');
    return say(`⚠️ *Direct file ekak hamu unee naha*${probeErr ? `\n_Reason: ${clip(probeErr, 60)}_` : ''}\n\n_Me link eka browser ekakin download karanna:_\n🔗 ${dl.link}`);
  }
  if (probe.size && probe.size > MAX_BYTES) {
    await react('⚠️');
    return say(`⚠️ *FILE TOO LARGE*\n\n📊 *Size:* ${fmtBytes(probe.size)}\n❌ *Limit:* 2 GB\n\n_Direct link eken download karanna:_\n🔗 ${dl.link}`);
  }

  const o = meta.file || {};                          // optional overrides (YouTube / APK)
  const m = (probe.url.split('?')[0].match(/\.(mkv|mp4|avi|webm)$/i) || [])[1];
  const ext = String(o.ext || m || 'mp4').toLowerCase();
  const mime = o.mime || MIMES[ext] || 'application/octet-stream';
  const base = String(meta.title || 'Movie').replace(/[\\/:*?"<>|]/g, '').trim();
  const fileName = o.name || `${base}${meta.year ? ` (${meta.year})` : ''} [${dl.tag}${dl.quality}].${ext}`.replace(/\s+/g, ' ');
  const size = probe.size || 0;

  say(`📥 *DOWNLOADING*${dest ? ` → ${dest.name}` : ''}\n\n🎬 ${clip(base, 50)}\n🎞️ ${dl.tag}${dl.quality}\n📊 ${size ? fmtBytes(size) : 'unknown size'}\n⚡ _${probe.ranges && size > PART_SIZE ? 'Turbo mode (parallel)' : 'Normal mode'}_\n\n_Poddak inna..._`);
  react('📥');

  const tmp = path.join(TMP_DIR, `${Date.now()}_${crypto.randomBytes(3).toString('hex')}.${ext}`);
  await fs.ensureDir(TMP_DIR);
  await dlSem.acquire();
  try {
    try { await fastDownload(probe.url, tmp, probe); }
    catch (e) {                                                   // PixelDrain limit hit mid-download -> retry via the API once
      const alt = PD_RE.test(dl.link) ? await pixeldrainFallback(dl.link) : '';
      if (!alt || alt === probe.url) throw e;
      const p2 = await probeUrl(alt);
      if (p2.html) throw e;
      probe = p2;
      await fs.remove(tmp).catch(() => {});
      await fastDownload(probe.url, tmp, probe);
    }
    react('📤');
    const real = probe.size || (await fs.stat(tmp)).size;
    if (probe.blind && real < 200 * 1024) throw new Error('Link eka file ekak newei (server eken error page ekak awa)');
    await postFirst();
    let sent;
    if (o.asAudio) {                                   // playable music message (+ small info text)
      sent = await sock.sendMessage(target, { audio: { stream: fs.createReadStream(tmp) }, mimetype: mime, fileName, ptt: false }, opt);
      if (o.caption) await sock.sendMessage(target, { text: o.caption(real) + foot(ctx) }, opt).catch(() => {});
    } else if (o.asVideo && real <= 64 * 1024 * 1024) {
      sent = await sock.sendMessage(target, { video: { stream: fs.createReadStream(tmp) }, mimetype: mime, fileName, caption: o.caption ? o.caption(real) + foot(ctx) : '' }, opt);
    } else sent = await sock.sendMessage(target, {
      document: { stream: fs.createReadStream(tmp) },
      mimetype: mime,
      fileName,
      caption: o.caption ? o.caption(real) + (dest ? movieFoot(ctx) : foot(ctx)) : movieCaption(ctx, meta, dl, real),
    }, opt);
    rememberSent(dl.link, sent);
    await finished();
  } catch (e) {
    await react('❌');
    await say(`❌ *UPLOAD FAILED*\n_${clip(e.message, 150)}_\n\n🔗 *Direct link:*\n${dl.link}`);
  } finally {
    dlSem.release();
    fs.remove(tmp).catch(() => {});
  }
}

// ------------------------------------------------------------
//  Anti-delete / Anti-edit / Status / vv
// ------------------------------------------------------------
function cacheMsg(ctx, msg) {
  if (!msg.key?.id) return;
  const entry = { msg, text: parseMsg(msg).text, ts: Date.now() };
  ctx.msgs.set(`${msg.key.remoteJid}:${msg.key.id}`, entry);
  ctx.msgs.set(`*:${msg.key.id}`, entry);                // id-only index: chat jid can be @lid in one event and @s.whatsapp.net in another
  if (ctx.msgs.size > 10000) { let n = 1000; for (const k of ctx.msgs.keys()) { ctx.msgs.delete(k); if (--n <= 0) break; } }
}
const findCached = (ctx, id, ...chats) => {
  for (const c of chats) { const h = c && ctx.msgs.get(`${c}:${id}`); if (h) return h; }
  return id ? ctx.msgs.get(`*:${id}`) : undefined;
};
const whoIs = (key, fallbackJid) => numOf(key?.participantAlt || key?.participant || key?.remoteJidAlt || fallbackJid);

async function onRevoke(ctx, msg, pm) {
  if (!ctx.settings.ANTI_DELETE || msg.key.fromMe) return;
  const { sock } = ctx;
  const chat = msg.key.remoteJid;
  const id = pm.key?.id;
  const hit = findCached(ctx, id, chat, pm.key?.remoteJid);
  if (!hit || hit.msg.key.fromMe) return;

  const own = jidNormalizedUser(sock.user.id);
  const isGrp = chat.endsWith('@g.us');
  const inner = unwrap(hit.msg.message);
  const type = Object.keys(inner).find(k => k !== 'messageContextInfo') || 'text';
  let chatName = 'Private chat';
  if (isGrp) { try { chatName = (await sock.groupMetadata(chat)).subject; } catch { chatName = 'Group'; } }

  const head = `╭━━〔 🗑️ *ANTI DELETE* 〕━━╮
┃ 🚫 *Deleted by :* wa.me/${whoIs(msg.key, chat)}
┃ 📤 *Sent by    :* wa.me/${whoIs(hit.msg.key, chat)}${hit.msg.pushName ? ` (${hit.msg.pushName})` : ''}
┃ 💬 *Chat       :* ${chatName}
┃ 📎 *Type       :* ${type.replace('Message', '').replace('extendedText', 'text')}
┃ 🕒 *Time       :* ${colomboTime()}
╰━━━━━━━━━━━━━━━━━╯`;

  const mk = MEDIA_KEYS.find(k => inner[k]);
  if (mk && Number(inner[mk].fileLength || 0) < 40e6) {
    try {
      const buf = await downloadMediaMessage(hit.msg, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
      const cap = `${head}\n\n${hit.text || ''}`;
      const c = mk === 'imageMessage' ? { image: buf, caption: cap }
        : mk === 'videoMessage' ? { video: buf, caption: cap }
        : mk === 'audioMessage' ? { audio: buf, mimetype: 'audio/mp4', ptt: !!inner.audioMessage.ptt }
        : mk === 'documentMessage' ? { document: buf, mimetype: inner.documentMessage.mimetype, fileName: inner.documentMessage.fileName || 'file', caption: cap }
        : { sticker: buf };
      await sock.sendMessage(own, c);
      if (mk === 'audioMessage' || mk === 'stickerMessage') await sock.sendMessage(own, { text: head });
      return;
    } catch { /* fall back to text */ }
  }
  await sock.sendMessage(own, { text: `${head}\n\n📝 *Message:*\n${hit.text || '_(media - could not recover)_'}` });
}

async function onEdit(ctx, key, editedContent) {
  if (!ctx.settings.ANTI_EDIT || key?.fromMe || !key?.id) return;
  const { sock } = ctx;
  const newText = textOfContent(editedContent);
  if (!newText) return;
  const hit = findCached(ctx, key.id, key.remoteJid);
  if (hit?.msg.key.fromMe) return;
  const chat = hit?.msg.key.remoteJid || key.remoteJid;
  if (!chat) return;
  if (ctx.editSeen.get(key.id) === newText) return;      // duplicate event guard (upsert + update both fire)
  ctx.editSeen.set(key.id, newText);
  if (ctx.editSeen.size > 500) ctx.editSeen.delete(ctx.editSeen.keys().next().value);
  if (hit && hit.text === newText) return;               // nothing really changed

  const own = jidNormalizedUser(sock.user.id);
  const isGrp = chat.endsWith('@g.us');
  let chatName = 'Private chat';
  if (isGrp) { try { chatName = (await sock.groupMetadata(chat)).subject; } catch { chatName = 'Group'; } }
  const src = hit?.msg.key || key;
  await sock.sendMessage(own, {
    text: `╭━━〔 ✏️ *ANTI EDIT* 〕━━╮
┃ 👤 *Edited by :* wa.me/${whoIs(src, chat)}${hit?.msg.pushName ? ` (${hit.msg.pushName})` : ''}
┃ 💬 *Chat      :* ${chatName}
┃ 🕒 *Time      :* ${colomboTime()}
╰━━━━━━━━━━━━━━━━╯

🔴 *Before:*
${hit ? (hit.text || '_(empty)_') : '_(message was not seen by the bot)_'}

🟢 *After:*
${newText}${foot(ctx)}`,
  });
  if (hit) {
    hit.text = newText;
    // keep the stored message itself in sync so a later delete shows the newest text
  }
}

// ------------------------------------------------------------
//  Auto status view + like
//  - handled one by one in a queue (human-like gaps, no burst of reactions = lower ban risk)
//  - view works for anything WhatsApp still shows (24h); like only for fresh ones (backlog after a reconnect is only viewed)
//  - every step is retried with the other jid form (@lid <-> phone number) and logged, so a failure is visible in the console
// ------------------------------------------------------------
const STATUS_VIEW_MAX_AGE = 24 * 3600;   // seconds
const STATUS_LIKE_MAX_AGE = 2 * 3600;    // seconds
const STATUS_REPLY_COOLDOWN = 12 * 3600 * 1000;   // ms - one auto reply per contact per 12h

async function onStatus(ctx, msg) {
  if (msg.key.fromMe || !msg.message) return;
  if (!ctx.settings.STATUS_VIEW && !ctx.settings.STATUS_LIKE && !ctx.settings.STATUS_REPLY) return;

  // reactions / revokes / bare sender-key events are not new statuses
  const inner = unwrap(msg.message);
  if (inner.protocolMessage || inner.reactionMessage) return;
  const kinds = Object.keys(inner).filter(k => k !== 'messageContextInfo');
  if (!kinds.length || kinds.every(k => k === 'senderKeyDistributionMessage')) return;

  const id = msg.key.id;
  const poster = msg.key.participant || msg.participant;       // can be a @lid id
  if (!id || !poster) return;
  const posterAlt = msg.key.participantAlt || msg.participantAlt || '';   // phone-number jid when poster is a @lid

  // the same status can arrive twice
  if (ctx.statusSeen.has(id)) return;
  ctx.statusSeen.add(id);
  console.log(`[${ctx.number}] 📥 status received (${numOf(posterAlt || poster)})`);
  if (ctx.statusSeen.size > 1000) ctx.statusSeen.delete(ctx.statusSeen.values().next().value);

  const ts = Number(msg.messageTimestamp?.low ?? msg.messageTimestamp ?? 0);
  const age = ts ? Date.now() / 1000 - ts : 0;
  if (age > STATUS_VIEW_MAX_AGE) return;
  const fresh = age <= STATUS_LIKE_MAX_AGE;

  // one status at a time per bot number
  ctx.statusQ = (ctx.statusQ || Promise.resolve()).then(() => processStatus(ctx, { id, poster, posterAlt, fresh, msg })).catch(e => console.error(`[${ctx.number}] status error:`, e?.message));
}

async function processStatus(ctx, { id, poster, posterAlt, fresh, msg }) {
  const { sock } = ctx;
  if (!sock || !ctx.open) return;
  const who = numOf(posterAlt || poster);
  const baseKey = { remoteJid: 'status@broadcast', id, participant: poster, fromMe: false };

  // 👁️ VIEW
  if (ctx.settings.STATUS_VIEW) {
    await sleep(800 + Math.random() * 1500);
    let viewed = false, err = '';
    // 1) explicit "read" receipt. sock.readMessages() silently sends "read-self" (the poster never sees the view)
    //    when the bot number's WhatsApp "read receipts" privacy is off - this always sends a real "read".
    for (const who2 of [...new Set([poster, posterAlt].filter(Boolean))]) {
      try { await sock.sendReceipt('status@broadcast', who2, [id], 'read'); viewed = true; break; } catch (e) { err = e?.message || String(e); }
    }
    // 2) fallback: the normal path
    if (!viewed) {
      for (const k of [baseKey, ...(posterAlt && posterAlt !== poster ? [{ ...baseKey, participant: posterAlt }] : [])]) {
        try { await sock.readMessages([k]); viewed = true; break; } catch (e) { err = e?.message || String(e); }
      }
    }
    console.log(`[${ctx.number}] ${viewed ? '👁️ status viewed' : '⚠️ status view FAILED'} (${who})${viewed ? '' : ` - ${err}`}`);
  }

  // ❤️ LIKE
  if (ctx.settings.STATUS_LIKE && fresh) {
    await sleep(1000 + Math.random() * 2000);
    const pool = statusEmojis(ctx);
    const emoji = pool[Math.floor(Math.random() * pool.length)];
    const own = jidNormalizedUser(sock.user.id);
    const ownLid = sock.user?.lid ? jidNormalizedUser(sock.user.lid) : '';
    const uniq = a => [...new Set(a.filter(Boolean))];
    // phone-number jids first (what the server wants), then the raw ones, then everything
    // the poster MUST be inside statusJidList, otherwise the send "succeeds" but nobody receives the like
    const lists = [uniq([posterAlt || poster, own]), uniq([poster, own]), uniq([poster, posterAlt, own, ownLid])]
      .filter((l, i, all) => all.findIndex(x => x.join() === l.join()) === i);
    let liked = false, err = '';
    for (const statusJidList of lists) {
      try { await sock.sendMessage('status@broadcast', { react: { text: emoji, key: baseKey } }, { statusJidList }); liked = true; break; }
      catch (e) { err = e?.message || String(e); }
    }
    console.log(`[${ctx.number}] ${liked ? `${emoji} status liked` : '⚠️ status like FAILED'} (${who})${liked ? '' : ` - ${err}`}`);
  }

  // 💬 REPLY (fresh statuses only, max one reply per contact per cooldown = no spam pattern)
  if (ctx.settings.STATUS_REPLY && fresh && msg) {
    const last = ctx.statusReplied.get(who) || 0;
    if (Date.now() - last < STATUS_REPLY_COOLDOWN) return;
    const text = buildStatusReply(ctx, msg.pushName);
    if (!text) return;
    await sleep(2000 + Math.random() * 4000);
    let sent = false, err = '';
    for (const chat of [...new Set([posterAlt, poster].filter(Boolean))]) {
      try { await sock.sendMessage(chat, { text, noFoot: true }, { quoted: msg }); sent = true; break; }
      catch (e) { err = e?.message || String(e); }
    }
    if (sent) {
      ctx.statusReplied.set(who, Date.now());
      if (ctx.statusReplied.size > 1000) ctx.statusReplied.delete(ctx.statusReplied.keys().next().value);
    }
    console.log(`[${ctx.number}] ${sent ? '💬 status replied' : '⚠️ status reply FAILED'} (${who})${sent ? '' : ` - ${err}`}`);
  }
}

// 👁️ every incoming view-once photo / video / voice note is copied to the bot's own number
const MINU_RE = /(මනු|මිනු|\bminu\b)/i;
const VV_KEYS = ['imageMessage', 'videoMessage', 'ptvMessage', 'audioMessage'];
function isViewOnce(message) {
  let m = message || {};
  for (let i = 0; i < 6; i++) {
    if (m.viewOnceMessage || m.viewOnceMessageV2 || m.viewOnceMessageV2Extension) return true;
    const inner = m.ephemeralMessage?.message || m.documentWithCaptionMessage?.message || m.editedMessage?.message;
    if (!inner) break;
    m = inner;
  }
  return VV_KEYS.some(k => m[k]?.viewOnce);
}
const VV_MAX_MEDIA = 64 * 1024 * 1024;   // bytes - bigger view-once media is skipped (protects RAM)
const lenOf = n => Number(n?.toNumber ? n.toNumber() : n) || 0;
async function autoVV(ctx, msg) {
  const { sock } = ctx;
  const id = msg.key.id;
  const chat = msg.key.remoteJid;
  if (!id || !chat || chat === 'status@broadcast' || chat.endsWith('@newsletter')) return;
  if (ctx.vvSeen.has(id)) return;
  ctx.vvSeen.add(id);
  if (ctx.vvSeen.size > 500) ctx.vvSeen.delete(ctx.vvSeen.values().next().value);

  try {
    const inner = unwrap(msg.message);
    const mk = VV_KEYS.find(k => inner[k]);
    // view-once TEXT (wrapped text message, no media)
    const textVV = mk ? '' : String(inner.conversation || inner.extendedTextMessage?.text || '');
    if (!mk && !textVV) return;

    if (mk && lenOf(inner[mk].fileLength) > VV_MAX_MEDIA) {
      console.log(`[${ctx.number}] 👁️ view-once skipped (too big: ${fmtBytes(lenOf(inner[mk].fileLength))})`);
      return;
    }
    const own = jidNormalizedUser(sock.user.id);
    let buf = null;
    if (mk) {
      let dlErr = null;
      for (let a = 0; a < 3 && !buf?.length; a++) {                  // WhatsApp media servers are flaky - retry (re-upload request is built in)
        try { buf = await downloadMediaMessage({ key: msg.key, message: { [mk === 'ptvMessage' ? 'videoMessage' : mk]: inner[mk] } }, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage }); }
        catch (e) { dlErr = e; await sleep(700 * (a + 1)); }
      }
      if (!buf?.length) throw dlErr || new Error('empty media');
    }

    let chatName = 'Private chat';
    if (chat.endsWith('@g.us')) { try { chatName = (await groupMeta(ctx, chat)).subject; } catch { chatName = 'Group'; } }
    const head = `╭━━〔 👁️ *VIEW ONCE SAVED* 〕━━╮\n┃ 👤 *From :* wa.me/${whoIs(msg.key, chat)}${msg.pushName ? ` (${msg.pushName})` : ''}\n┃ 💬 *Chat :* ${chatName}\n┃ 🕒 *Time :* ${colomboTime()}\n╰━━━━━━━━━━━━━━━━━╯`;

    if (!mk) { await sock.sendMessage(own, { text: `${textVV}\n\n${head}${foot(ctx)}` }); }
    else {
      const cap = `${head}${inner[mk].caption ? `\n\n${inner[mk].caption}` : ''}${foot(ctx)}`;
      if (mk === 'imageMessage') await sock.sendMessage(own, { image: buf, caption: cap });
      else if (mk === 'videoMessage' || mk === 'ptvMessage') await sock.sendMessage(own, { video: buf, mimetype: inner[mk].mimetype || 'video/mp4', caption: cap, ...(mk === 'ptvMessage' ? { ptv: true } : {}) });
      else { await sock.sendMessage(own, { audio: buf, mimetype: inner.audioMessage.mimetype || 'audio/ogg; codecs=opus', ptt: !!inner.audioMessage.ptt }); await sock.sendMessage(own, { text: head + foot(ctx) }); }
    }
    console.log(`[${ctx.number}] 👁️ view-once saved${mk ? '' : ' (text)'} (${whoIs(msg.key, chat)})`);
  } catch (e) {
    ctx.vvSeen.delete(id);   // failed -> allow a retry if WhatsApp delivers the message again
    try { await sock.sendMessage(jidNormalizedUser(sock.user.id), { text: `⚠️ *View-once save failed*\n👤 wa.me/${whoIs(msg.key, chat)}\n_${clip(e?.message || 'unknown error', 80)}_` }); } catch { /* ignore */ }
    throw e;
  }
}

// .vv            -> normal copy in this chat      .vv me  -> bot owner's own inbox      .vv 947XXXXXXXX -> that number
async function cmdVV(ctx, chat, msg, p, args = []) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: `${t}${foot(ctx)}` }, { quoted: msg });
  if (!p.quoted && !p.stanzaId) return say(`👁️ View-once message ekakata *reply* karala ${PREFIX}vv kiyanna.\n\n*${PREFIX}vv* → methanta\n*${PREFIX}vv me* → oyage inbox ekata\n*${PREFIX}vv 947XXXXXXXX* → e number ekata`);

  const arg = String(args[0] || '').toLowerCase();
  const digits = arg.replace(/\D/g, '');
  const own = jidNormalizedUser(sock.user.id);
  const dest = arg === 'me' ? own : digits.length >= 6 ? `${digits}@s.whatsapp.net` : chat;
  const opt = dest === chat ? { quoted: msg } : {};

  // 1) the full original message the bot already saw (best: still has mediaKey + directPath)
  const hit = findCached(ctx, p.stanzaId, chat);
  const sources = [];
  if (hit?.msg?.message) sources.push(hit.msg);
  // 2) fallback: the quoted copy inside the reply
  if (p.quoted) sources.push({ key: { remoteJid: chat, id: p.stanzaId, participant: p.ctx?.participant, fromMe: false }, message: p.quoted });

  let picked = null;
  for (const src of sources) {
    const inner = unwrap(src.message);
    const mk = VV_KEYS.find(k => inner?.[k]);
    if (mk) { picked = { src, inner, mk }; break; }
    const txt = String(inner?.conversation || inner?.extendedTextMessage?.text || '');
    if (txt && isViewOnce(src.message) && !picked) picked = { src, inner, mk: '', txt };      // view-once TEXT
  }
  if (!picked) return say('❌ Meka view-once (photo / video / voice / text) ekak neme, nathnam bot ekata eka labila naha.');

  const { inner, mk } = picked;
  await sock.sendMessage(chat, { react: { text: '👀', key: msg.key } }).catch(() => {});
  try {
    if (!mk) {
      await sock.sendMessage(dest, { text: `${picked.txt}\n\n👁️ *VIEW ONCE UNLOCKED*${foot(ctx)}` }, opt);
    } else {
      const node = inner[mk];
      if (lenOf(node.fileLength) > VV_MAX_MEDIA) return say(`⚠️ File eka loku wadi (${fmtBytes(lenOf(node.fileLength))}). Max 64MB.`);
      let buf = null, lastErr = null;
      for (const src of sources) {
        const m0 = unwrap(src.message);
        if (!m0?.[mk]) continue;
        for (let a = 0; a < 2 && !buf?.length; a++) {
          try { buf = await downloadMediaMessage({ key: src.key, message: { [mk === 'ptvMessage' ? 'videoMessage' : mk]: m0[mk] } }, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage }); }
          catch (e) { lastErr = e; await sleep(600); }
        }
        if (buf?.length) break;
      }
      if (!buf?.length) {
        await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
        return say(`❌ View-once eka ganna beri una (${clip(lastErr?.message || 'media key naha / expired', 80)}).\n\n💡 Bot online inna welawe awapu view-once walata witharai wada karanne. Bot eka restart karapu gaman (Android login on wenna) aluth view-once ekak awama try karanna.`);
      }
      const cap = `👁️ *VIEW ONCE UNLOCKED*${node.caption ? `\n\n${node.caption}` : ''}${foot(ctx)}`;
      if (mk === 'imageMessage') await sock.sendMessage(dest, { image: buf, caption: cap }, opt);
      else if (mk === 'audioMessage') await sock.sendMessage(dest, { audio: buf, mimetype: node.mimetype || 'audio/ogg; codecs=opus', ptt: !!node.ptt }, opt);
      else await sock.sendMessage(dest, { video: buf, mimetype: node.mimetype || 'video/mp4', caption: cap, ...(mk === 'ptvMessage' ? { ptv: true } : {}) }, opt);
    }
    await sock.sendMessage(chat, { react: { text: '✅', key: msg.key } }).catch(() => {});
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await say(`❌ Send karanna beri una (${clip(e.message, 80)})`);
  }
}


// ------------------------------------------------------------
//  Extra features (all switchable from .setting or /setting)
// ------------------------------------------------------------
async function groupMeta(ctx, jid) {
  const c = ctx.gm.get(jid);
  if (c && c.exp > Date.now()) return c.v;
  const v = await ctx.sock.groupMetadata(jid);
  ctx.gm.set(jid, { v, exp: Date.now() + 60000 });
  return v;
}
const idsOf = p => [p.id, p.phoneNumber, p.lid, p.jid].filter(Boolean).map(numOf);

async function antiLink(ctx, chat, msg, sender, text) {
  const { sock } = ctx;
  if (!LINK_RE.test(text)) return;
  const gm = await groupMeta(ctx, chat);
  const admins = new Set(gm.participants.filter(x => x.admin).flatMap(idsOf));
  const me = [numOf(sock.user?.id), numOf(sock.user?.lid)].filter(Boolean);
  if (!me.some(i => admins.has(i))) return;                        // bot is not admin -> cannot delete
  const who = [numOf(sender), numOf(msg.key.participantAlt), numOf(msg.key.participant)].filter(Boolean);
  if (who.some(i => admins.has(i))) return;                        // admins may post links
  await sock.sendMessage(chat, { delete: msg.key }).catch(() => {});
  await sock.sendMessage(chat, { text: `🚫 @${numOf(sender)} links allowed na!`, mentions: [sender] }).catch(() => {});
}


// 💗 the "bot connected" message
const connMsgAt = new Map();
function connectedText(ctx, first) {
  const mode = ctx.settings.PRIVATE_MODE ? '🔒 Private' : '🌍 Public';
  return `╭━━━━〔 💗 *${bold(botName(ctx) + ' CONNECTED')}* 💗 〕━━━━╮
┃
┃  🥰 _Hey! මම දැන් online, ඔයාට උදව් කරන්න ready_ 🌸
┃
┣━〔 🤖 *${bold('BOT INFO')}* 〕
┃ 📱 \`𝖭𝗎𝗆𝖻𝖾𝗋\` : ${ctx.number}
┃ 🔰 \`𝖯𝗋𝖾𝖿𝗂𝗑\` : ${PREFIX}
┃ ⚙️ \`𝖬𝗈𝖽𝖾\` : ${mode}
┃ 🚀 \`𝖵𝖾𝗋𝗌𝗂𝗈𝗇\` : ${BOT_VERSION}
┃ 🕒 \`𝖳𝗂𝗆𝖾\` : ${colomboTime()}
┃
┣━〔 ✨ *${bold('QUICK START')}* 〕
┃ 📜 *${PREFIX}menu* ➜ all commands
┃ 💬 *Hey Minu …* ➜ chat with me 💕
┃ 🎬 *${PREFIX}cz · ${PREFIX}tmb · ${PREFIX}nethmv* ➜ movies
┃ 🎌 *${PREFIX}anime · ${PREFIX}sc* ➜ anime & cartoons
┃ 🎵 *${PREFIX}song* ➜ songs
${PUBLIC_URL ? `┃ 🌐 *Web panel:* ${PUBLIC_URL}/setting\n` : ''}${first ? '┃ 🔑 _Web panel: number eka dala *Send key* → login key eka methanata enawa_\n' : ''}┃
╰━━━━━━━━━━━━━━━━━━━━━━━╯
💗 _Made with love by ${DEV}_${foot(ctx)}`;
}

// after any typing / paused signal the number goes back to 'unavailable' so WhatsApp never shows it online / changes last-seen
const quietPresence = (sock, chat) => { sock.sendPresenceUpdate('paused', chat).catch(() => {}); sock.sendPresenceUpdate('unavailable').catch(() => {}); };
function fakePresence(ctx, chat) {
  const st = ctx.settings.AUTO_TYPING ? 'composing' : ctx.settings.AUTO_RECORDING ? 'recording' : null;
  if (!st) return;
  ctx.sock.sendPresenceUpdate(st, chat).catch(() => {});
  setTimeout(() => {
    ctx.sock.sendPresenceUpdate('paused', chat).catch(() => {});
    ctx.sock.sendPresenceUpdate('unavailable').catch(() => {});
  }, 4000);
}

function settingsText(ctx) {
  const on = v => (v ? '✅' : '❌');
  let t = `⚙️ *${botName(ctx)} SETTINGS*\n`, group = '';
  for (const d of SETTING_DEFS) {
    if (d.group !== group) { group = d.group; t += `\n*${group}*\n`; }
    t += `${on(ctx.settings[d.key])} ${d.label} → \`${PREFIX}${d.cmd} on/off\`${d.warn ? ' ⚠️' : ''}\n`;
  }
  return t + `\n💡 _${PREFIX}setting <name> on/off_  •  🌐 /setting${foot(ctx)}`;
}

export function setSettings(number, changes) {
  const ctx = sessions.get(number);
  if (!ctx) return null;
  for (const d of SETTING_DEFS) if (typeof changes?.[d.key] === 'boolean') ctx.settings[d.key] = changes[d.key];
  for (const d of TEXT_DEFS) if (typeof changes?.[d.key] === 'string') {
    const v = changes[d.key].trim().slice(0, 1000);
    ctx.settings[d.key] = d.key === 'LANG' ? normLang(v) : v;
  }
  if (changes?.CLEAR_MOVIE_GROUP === true) { ctx.settings.MOVIE_GROUP = ''; ctx.settings.MOVIE_GROUP_NAME = ''; }
  saveSettings(number, ctx.settings);
  return ctx.settings;
}

// ------------------------------------------------------------
//  Number-reply settings menu  (.setting)
// ------------------------------------------------------------
function settingsMenu(ctx) {
  const on = v => (v ? '✅' : '❌');
  const order = [];
  let t = `⚙️ *${botName(ctx)} SETTINGS*\n_Number ekata reply karanna: ON/OFF wenawa. ✏️ ekak nam aluth value eka denna puluwan._\n`, group = '';
  for (const d of SETTING_DEFS) {
    if (d.group !== group) { group = d.group; t += `\n*${group}*\n`; }
    order.push({ type: 'toggle', key: d.key });
    t += `*${pad(order.length)}* ${on(ctx.settings[d.key])} ${d.label}${d.warn ? ' ⚠️' : ''}\n`;
  }
  t += `\n*✏️ Text & Branding*\n`;
  for (const d of TEXT_DEFS) {
    order.push({ type: 'text', key: d.key });
    t += `*${pad(order.length)}* ✏️ ${d.label}: _${ctx.settings[d.key] ? clip(ctx.settings[d.key], 35) : 'default'}_\n`;
  }
  t += `\n🎬 *Movie group:* ${ctx.settings.MOVIE_GROUP_NAME || '_not set_'}  (web panel → Movie group)`;
  t += `\n\n🔢 *Reply with a number*${foot(ctx)}`;
  return { text: t, order };
}

async function handleSettingsPick(ctx, chat, msg, w, idx) {
  const { sock } = ctx;
  const item = w.data.order[idx];
  if (!item) return sock.sendMessage(chat, { text: `${L(ctx, 'pick_range', { n: w.data.order.length })}` }, { quoted: msg });
  w.exp = Date.now() + WAIT_TTL;

  if (item.type === 'toggle') {
    ctx.settings[item.key] = !ctx.settings[item.key];
    await saveSettings(ctx.number, ctx.settings);
    await sock.sendMessage(chat, { react: { text: ctx.settings[item.key] ? '✅' : '❌', key: msg.key } }).catch(() => {});
    const { text, order } = settingsMenu(ctx);
    w.data.order = order;
    try { await sock.sendMessage(chat, { edit: w.data.key, text }); }      // refresh the same menu message
    catch {
      const sent = await sock.sendMessage(chat, { text });
      addWait(ctx, chat, sent.key.id, 'settings', { order, key: sent.key });
    }
    return;
  }

  const d = TEXT_DEFS.find(x => x.key === item.key);
  if (d.options) d.hint = `${d.hint}\n   Values: en | sing | si`;
  const sent = await sock.sendMessage(chat, {
    text: `✏️ *${d.label}*\n\n*Now:* ${ctx.settings[d.key] || '_default_'}\n\n💡 ${d.hint}\n\n📝 *Me message ekata REPLY karala aluth value eka yawanna.*\n_reset_ = default  •  _cancel_ = nawattanna${foot(ctx)}`,
  }, { quoted: msg });
  addWait(ctx, chat, sent.key.id, 'set_text', { key: d.key });
}

async function handleSetText(ctx, chat, msg, id, w, text) {
  const { sock } = ctx;
  const d = TEXT_DEFS.find(x => x.key === w.data.key);
  ctx.waiting.delete(id);
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  if (/^cancel$/i.test(text)) return say('🚫 Cancelled.');
  ctx.settings[d.key] = /^reset$/i.test(text) ? (d.key === 'LANG' ? DEFAULT_LANG : '') : (d.key === 'LANG' ? normLang(text.trim().toLowerCase()) : text.trim());
  await saveSettings(ctx.number, ctx.settings);
  await sock.sendMessage(chat, { react: { text: '✅', key: msg.key } }).catch(() => {});
  return say(`✅ *${d.label}* updated!\n\n${ctx.settings[d.key] || '_default_'}\n\n💡 _${PREFIX}setting_ eken tawath wenas karanna puluwan.`);
}

// ------------------------------------------------------------
//  .send <movie>
// ------------------------------------------------------------
// join (or find) a group from its invite code -> { jid, name }   (used by .sendmovie and the web panel)
async function resolveMovieGroup(ctx, code) {
  const { sock } = ctx;
  let jid = '', name = '';
  try { const info = await sock.groupGetInviteInfo(code); jid = info?.id || ''; name = info?.subject || ''; } catch { /* maybe a join is needed first */ }
  const me = [numOf(sock.user?.id), numOf(sock.user?.lid)].filter(Boolean);
  let member = false;
  if (jid) {
    try {
      const gm = await sock.groupMetadata(jid);
      name = gm.subject || name;
      member = gm.participants.flatMap(idsOf).some(i => me.includes(i));
    } catch { /* not a member yet */ }
  }
  if (!member) {
    let r;
    try { r = await sock.groupAcceptInvite(code); }
    catch (e) { throw new Error(`Group ekata join wenna beri una (${clip(e.message, 100)}). Link eka expire / revoke welada, nathnam admin approval one welada balanna.`); }
    jid = typeof r === 'string' ? r : (r?.gid || r?.id || jid);
    if (!name && jid) { try { name = (await sock.groupMetadata(jid)).subject; } catch { /* ignore */ } }
  }
  if (!jid) throw new Error('Group eka hoyaganna beri una.');
  return { jid, name: name || 'Movie Group' };
}

// ------------------------------------------------------------
//  .mb  MovieBox  (search -> trailer)   +   .sendmovie <group link> <name>
// ------------------------------------------------------------
const imgOf = x => [x?.poster, x?.image, x?.thumbnail, x?.cover?.url, typeof x?.cover === 'string' ? x.cover : ''].find(v => typeof v === 'string' && v.startsWith('http')) || '';
const mbGet = async (p, params) => {
  if (!MB_KEY) throw new Error('MOVIEBOX_API_KEY .env eke set karala ne.');
  const r = await web.get(`${MB_API}/${p}`, { params: { ...params, apikey: MB_KEY }, timeout: 20000 });
  if (!r.data?.success) throw new Error('MovieBox API failed');
  return r.data.result;
};
const mbSearch = q => cached(`mb:${q.toLowerCase()}`, 10 * 60 * 1000, async () => {
  const r = await mbGet('search', { q });
  return (Array.isArray(r?.results) ? r.results : []).filter(x => x?.title && x?.detailPath);
});
async function mbTrailer(item) {                      // MovieBox only has the trailer, not the full movie
  const d = await mbGet('details', { url: item.detailPath });
  const url = fixUrl(d?.trailer?.url);
  return url.startsWith('http') ? { url, details: d } : null;
}
const mbMeta = (item, d) => ({
  title: `${item.title} (Trailer)`, site: 'MovieBox', poster: imgOf(item) || imgOf(d),
  file: { ext: 'mp4', mime: 'video/mp4', name: `${safeName(item.title)}_Trailer.mp4`, caption: () => `🎬 *${item.title} (Trailer)*\n\n📝 _Full movie not available for direct download._` },
});

async function cmdMb(ctx, chat, msg, q) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  if (!q) return say(`❌ *Usage:* ${PREFIX}mb <movie name>\n\n📝 *Example:*\n${PREFIX}mb avatar`);
  await sock.sendMessage(chat, { react: { text: '🔍', key: msg.key } }).catch(() => {});
  try {
    const results = (await mbSearch(q)).slice(0, 10);
    if (!results.length) return say(`❌ *No results found for:* ${q}`);
    let t = `🎬 *MOVIEBOX SEARCH*\n📋 « ${clip(q, 40)} »\n\n`;
    results.forEach((it, i) => { const y = String(it.year || it.releaseDate || '').slice(0, 4); t += `*${pad(i + 1)}* ➜ ${clip(it.title, 45)}${y ? `\n      📅 ${y}` : ''}\n`; });
    t += `\n_MovieBox eken trailer eka witharai._\n🔢 *Reply with a number*${foot(ctx)}`;
    const sent = await sendRich(ctx, chat, imgOf(results[0]) || logoContent(), t, msg);
    addWait(ctx, chat, sent.key.id, 'mb_search', { results });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await say(`❌ *API Error:* ${clip(e.message, 150)}`);
  }
}

async function handleMb(ctx, chat, msg, w, idx) {
  const { sock } = ctx;
  const list = w.data.results;
  if (!(idx >= 0 && idx < list.length)) return sock.sendMessage(chat, { text: `${L(ctx, 'pick_range', { n: list.length })}` }, { quoted: msg });
  await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
  try {
    const item = list[idx];
    const tr = await mbTrailer(item);
    if (!tr) {
      await sock.sendMessage(chat, { react: { text: '⚠️', key: msg.key } }).catch(() => {});
      return sock.sendMessage(chat, { text: `⚠️ *${item.title}* ekata trailer ekak naha.${foot(ctx)}` }, { quoted: msg });
    }
    return sendFile(ctx, chat, msg, mbMeta(item, tr.details), { link: tr.url, quality: 'Trailer', tag: '' });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await sock.sendMessage(chat, { text: `❌ *Error:* ${clip(e.message, 200)}${foot(ctx)}` }, { quoted: msg });
  }
}

// .sendmovie <group link> <movie name>  ->  DubZoneLK full movie, then CineSubz full movie, MovieBox trailer last
async function cmdSendMovie(ctx, chat, msg, args) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  const link = args[0] || '', name = args.slice(1).join(' ').trim();
  if (!link || !name) return say(`❌ *Usage:* ${PREFIX}sendmovie <group_link> <movie_name>\n\n📝 *Example:*\n${PREFIX}sendmovie https://chat.whatsapp.com/ABCDEFG Avatar`);
  const code = (link.match(/chat\.whatsapp\.com\/([A-Za-z0-9]{10,32})/) || [])[1];
  if (!code) return say('❌ *Invalid WhatsApp group link!*');
  await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});

  let dest;
  try { dest = await resolveMovieGroup(ctx, code); }
  catch (e) { await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {}); return say(`❌ ${e.message}\n\n💡 _Bot eka adala group ekata join wela inna oni._`); }
  await say(`🔍 *Searching "${clip(name, 40)}"...*\n_Checking DubZoneLK, CineSubz & MovieBox_\n📤 ${dest.name}`);

  // 1) DubZoneLK - full movie (direct links only)
  if (DZ_KEY) {
    try {
      const r = await web.get(`${DZ_API}/search`, { params: { q: name, query: name, type: 'all', api_key: DZ_KEY }, timeout: 15000 });
      const item = (r.data?.status && Array.isArray(r.data.results) ? r.data.results : []).find(x => String(x.type).toLowerCase() === 'movie');
      if (item) {
        const d = (await dzGet('info', { url: item.url })).data;
        const direct = (d?.download_links || []).find(l => l.link_type === 'direct');
        const dl = direct && dzLinks([direct])[0];
        if (dl) {
          await say(`📥 *Found full movie on DubZoneLK!*\n🎞️ ${dl.quality}`);
          return sendFile(ctx, chat, msg, {
            title: d.imdb_title || item.title, year: d.year || item.year, poster: d.poster || item.poster, site: 'DubZoneLK',
            imdb: d.imdb_rating, duration: d.runtime, genres: (d.genres || []).join(', '), story: d.description,
          }, dl, dest);
        }
      }
    } catch (e) { console.log(`[${ctx.number}] sendmovie DZ failed:`, e.message); }
  }

  // 2) CineSubz - full movie (best of 720p / 1080p / 480p)
  if (LK_KEY) {
    try {
      const cz = await czForSendMovie(name);
      if (cz) {
        await say(`📥 *Found full movie on CineSubz!*\n🎞️ ${cz.dl.quality}${cz.dl.size ? ` • ${cz.dl.size}` : ''}`);
        return sendFile(ctx, chat, msg, cz.meta, cz.dl, dest);
      }
    } catch (e) { console.log(`[${ctx.number}] sendmovie CineSubz failed:`, e.message); }
  }

  // 3) MovieBox - trailer fallback
  if (MB_KEY) {
    try {
      const item = (await mbSearch(name))[0];
      const tr = item && await mbTrailer(item);
      if (tr) {
        await say('📥 *DZ / CineSubz eke naha. MovieBox eke hambuna - Trailer eka yawanawa...*');
        return sendFile(ctx, chat, msg, mbMeta(item, tr.details), { link: tr.url, quality: 'Trailer', tag: '' }, dest);
      }
    } catch (e) { console.log(`[${ctx.number}] sendmovie MovieBox failed:`, e.message); }
  }
  await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
  return say(`❌ *"${clip(name, 40)}" kisima database ekakath hamu unee naha, nathnam download links naha.*`);
}

// ------------------------------------------------------------
//  Laksidu sources:  .dm DinkaMovies  +  .cz CineSubz   (same API + key as .dz)
//  Key: LAKSIDU_API_KEY in .env  (falls back to DZ_API_KEY - it is the same laksidu key)
// ------------------------------------------------------------
const LK_API = (process.env.LAKSIDU_API_BASE || 'https://api.laksidu.site').replace(/\/+$/, '');
const LK_KEY = process.env.LAKSIDU_API_KEY || DZ_KEY;
const lkGet = async (p, params, timeout = 25000) => {
  if (!LK_KEY) throw new Error('LAKSIDU_API_KEY (or DZ_API_KEY) .env eke set karala ne.');
  let r;
  try { r = await web.get(`${LK_API}/${p}`, { params: { ...params, api_key: LK_KEY }, timeout }); }
  catch (e) { throw new Error(clip(e.response?.data?.message || e.response?.data?.error || (e.code === 'ECONNABORTED' ? 'API timeout - try again' : e.message), 120)); }
  if (!r.data?.status) throw new Error(/ETIMEDOUT|ENETUNREACH|ECONNRESET/.test(r.data?.message || '') ? 'Source site eka respond karanne naha (timeout). Tikak passe try karanna.' : clip(r.data?.message || r.data?.error || 'API failed', 120));
  return r.data;
};
const GD_RE = /(?:drive|docs)\.google\.com/i;
const numsOf = text => String(text || '').split(/\s+/).map(Number).filter(n => Number.isInteger(n) && n > 0);

// Google Drive page link -> direct link (laksidu google-drive/direct2). Falls back to fixUrl()'s drive link.
async function lkResolveGdrive(dl) {
  if (!GD_RE.test(dl.raw || '')) return dl;
  try {
    const d = await lkGet('google-drive/direct2', { url: dl.raw }, 20000);
    const u = fixUrl(d.download_url || d.url || d.result?.download_url || d.result?.url || deepUrl(d));
    if (u.startsWith('http')) return { ...dl, link: u };
  } catch (e) { console.log('gdrive direct2 failed:', e?.message); }
  return dl;
}

async function showLkLinks(ctx, chat, quoted, stage, meta, links, dest = null) {
  const { sock } = ctx;
  const shown = links.slice(0, 30);
  let t = `🎬 *${meta.title}*${meta.year ? ` (${meta.year})` : ''}\n`;
  if (meta.sub) t += `${meta.sub}\n`;
  t += `🗿 *Source:* ${meta.site}\n`;
  if (dest) t += `📤 *Send to:* ${dest.name}\n`;
  t += `\n*📥 SELECT QUALITY (${shown.length})*\n`;
  shown.forEach((d, i) => {
    const ic = /1080|2160|4k/i.test(d.quality) ? '🔥' : /720/.test(d.quality) ? '💎' : '📱';
    t += `*${pad(i + 1)}* ➜ ${ic} ${d.tag}${d.quality}${d.size ? ` 💾 ${d.size}` : ''}\n`;
  });
  t += `\n🔢 *Reply with a number*${foot(ctx)}`;
  const sent = await sendRich(ctx, chat, meta.poster || logoContent(), t, quoted);
  addWait(ctx, chat, sent.key.id, stage, { meta, links: shown, dest });
  await sock.sendMessage(chat, { react: { text: '✅', key: quoted.key } }).catch(() => {});
}

// ============================================================
//  .dm  DinkaMovies  (search -> [season/episode] -> quality -> file)
// ============================================================
const dmLinks = arr => (Array.isArray(arr) ? arr : [])
  .filter(l => l?.url && !['watch_page', 'telegram_channel'].includes(l.link_type))
  .map(l => ({
    raw: String(l.url).trim(), link: fixUrl(l.url),
    quality: l.quality || String(l.label || 'HD').split('[')[0].trim() || 'HD',
    size: l.size || (String(l.label || '').match(/\[(.*?)\]/) || [])[1] || '', tag: '',
  }))
  .filter(l => l.link.startsWith('http') && !/t\.me|telegram\./i.test(l.link));

async function cmdDm(ctx, chat, msg, query) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  if (!query) return say(`❌ *Usage:* ${PREFIX}dm <movie or series name>\n\n📝 *Example:*\n${PREFIX}dm Ben 10\n${PREFIX}dm Planet Hulk`);
  await sock.sendMessage(chat, { react: { text: '🔍', key: msg.key } }).catch(() => {});
  try {
    const res = await cached(`dm:${query.toLowerCase()}`, 10 * 60 * 1000, () => lkGet('dinkamovieslk/search', { q: query, query, type: 'all', limit: 10 }, 20000));
    const results = (Array.isArray(res.results) ? res.results : []).filter(x => x?.title && x?.url).slice(0, 10);
    if (!results.length) { await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {}); return say(`❌ *No results found for:* ${query}`); }
    let t = `🎬 *DINKAMOVIES SEARCH*\n📋 « ${clip(query, 40)} »  •  ${results.length} found\n\n`;
    results.forEach((it, i) => { t += `*${pad(i + 1)}* ➜ ${clip(it.title, 45)}\n      📅 ${it.year || 'N/A'} • 🎞 ${it.type || 'N/A'}\n`; });
    t += `\n🔢 *Reply with a number*${foot(ctx)}`;
    const sent = await sendRich(ctx, chat, results[0].poster || logoContent(), t, msg);
    addWait(ctx, chat, sent.key.id, 'dm_search', { results });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await say(`❌ *API Error:* ${clip(e.message, 150)}`);
  }
}

async function handleDm(ctx, chat, msg, w, idx) {
  const { sock } = ctx;
  const quoted = msg;
  const bad = n => sock.sendMessage(chat, { text: `${L(ctx, 'pick_range', { n: n })}` }, { quoted });
  try {
    // 1) search result chosen
    if (w.stage === 'dm_search') {
      const list = w.data.results;
      if (!(idx >= 0 && idx < list.length)) return bad(list.length);
      await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
      const item = list[idx];
      const isMovie = String(item.type).toLowerCase() === 'movie';
      const d = (await lkGet(`dinkamovieslk/${isMovie ? 'info' : 'tvshow'}`, { url: item.url })).data;
      if (!d) throw new Error('Details hamu unee naha.');
      const sub = `⭐ ${d.imdb_rating || 'N/A'}  •  ⏱ ${d.runtime || 'N/A'}  •  🎭 ${(d.genres || []).join(', ') || 'N/A'}`;

      if (d.type === 'movie' || !d.episodes_page_url) {            // movie (or a show without an episode page) -> quality list
        const links = dmLinks(d.download_links);
        if (!links.length) throw new Error('Download links hamu unee naha.');
        return showLkLinks(ctx, chat, quoted, 'dm_links', {
          title: d.title || item.title, year: d.year || item.year, poster: d.poster || item.poster, site: 'DinkaMovies', sub,
        }, links);
      }
      const t = `📺 *${d.title || item.title}* (${d.year || item.year || 'N/A'})\n${sub}\n\n🔢 *Episode number ekata reply karanna*\n_Eg:_ *5* → S01E05   |   *2 5* → Season 2, Episode 5${foot(ctx)}`;
      const sent = await sendRich(ctx, chat, d.poster || item.poster || logoContent(), t, quoted);
      return addWait(ctx, chat, sent.key.id, 'dm_ep', { show: d, item });
    }

    // 2) episode typed  ("5"  or  "season episode")
    if (w.stage === 'dm_ep') {
      const n = numsOf(parseMsg(msg).text);
      if (!n.length) return bad(999);
      const [season, ep] = n.length >= 2 ? n : [1, n[0]];
      await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
      const show = w.data.show;
      const e = (await lkGet('dinkamovieslk/episode', { url: show.url || w.data.item.url, se: season, season, ep, episode: ep })).data;
      if (!e?.download_url) throw new Error(`S${pad(season)}E${pad(ep)} ekata direct link ekak naha.`);
      const dl = await lkResolveGdrive({ raw: String(e.download_url).trim(), link: fixUrl(e.download_url), quality: 'Direct', size: e.size || '', tag: `S${pad(season)}E${pad(ep)} ` });
      if (/mega\.nz/i.test(dl.link)) return sock.sendMessage(chat, { text: `✅ *Download Link Ready!*\n\n🎬 ${e.series || show.title}\n\n🔗 ${dl.link}\n\n💡 _Mega links must be opened in a browser._${foot(ctx)}` }, { quoted });
      return sendFile(ctx, chat, quoted, { title: [e.series || show.title, e.title].filter(Boolean).join(' - '), poster: e.poster || show.poster, site: 'DinkaMovies' }, dl);
    }

    // 3) quality chosen
    if (w.stage === 'dm_links') {
      const list = w.data.links;
      if (!(idx >= 0 && idx < list.length)) return bad(list.length);
      await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
      const dl = await lkResolveGdrive(list[idx]);
      if (/mega\.nz/i.test(dl.link)) {
        return sock.sendMessage(chat, { text: `✅ *Download Link Ready!*\n\n🎬 *${w.data.meta.title}*\n🎥 *Quality:* ${dl.quality}\n💾 *Size:* ${dl.size || 'N/A'}\n\n🔗 ${dl.link}\n\n💡 _Mega links must be opened in a browser._${foot(ctx)}` }, { quoted });
      }
      return sendFile(ctx, chat, quoted, w.data.meta, dl);
    }
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await sock.sendMessage(chat, { text: `❌ *Error:* ${clip(e.message, 200)}${foot(ctx)}` }, { quoted });
  }
}

// ============================================================
//  .cz  CineSubz  (search -> [season/episode] -> quality -> file)
//  laksidu: cinesubz/search | movie | tvshow | episode | dl
// ============================================================
// download_links look like { url: <zt page>, meta: "WEBRip 720p • 600 MB" }  ->  url must go through cinesubz/dl first
const czLinks = arr => (Array.isArray(arr) ? arr : [])
  .filter(l => l?.url)
  .map(l => {
    const meta = String(l.meta || l.label || l.quality || '').trim();
    const size = (meta.match(/(\d+(?:\.\d+)?\s*(?:GB|MB))/i) || [])[1] || l.size || '';
    const quality = meta.replace(/\s*[•|·-]?\s*\d+(?:\.\d+)?\s*(?:GB|MB)/i, '').replace(/[\s•|·-]+$/, '').trim() || l.quality || 'HD';
    return { raw: String(l.url).trim(), link: String(l.url).trim(), quality, size, tag: '', needResolve: true };
  });

async function czResolve(dl) {
  if (!dl.needResolve) return dl;
  try {
    const r = (await lkGet('cinesubz/dl', { url: dl.raw })).data;
    if (r?.direct_url) return { ...dl, link: r.direct_url, size: dl.size || r.size || '', needResolve: false };
  } catch (e) { console.log('cz resolve failed:', e?.message); }
  return { ...dl, link: dl.raw, needResolve: false };     // no direct_url -> sendFile opens the page itself and finds the mp4
}

// movie details + links. laksidu's movie endpoint sometimes 404s -> fall back to the older CineSubz source (same site)
async function czMovieInfo(item) {
  try {
    const d = (await lkGet('cinesubz/movie', { url: item.url })).data;
    const links = czLinks(d?.download_links);
    if (d && links.length) return { d, links };
  } catch (e) { console.log('cz movie (laksidu) failed:', e?.message); }
  try {
    const r = await cached(`i:${item.url}`, 15 * 60 * 1000, () => api('movie/cinesubz/infodl', item.url));
    const info = r?.data;
    const links = normalizeLinks(info?.downloads);
    if (info && links.length) {
      return {
        links,
        d: { title: info.title, year: info.year, imdb_rating: info.imdb || info.rating, genres: info.genres || info.tags, poster: info.image, description: info.story, runtime: info.duration },
      };
    }
  } catch (e) { console.log('cz movie (fallback) failed:', e?.message); }
  return null;
}
const joinGenres = g => (Array.isArray(g) ? g.join(', ') : String(g || ''));

async function cmdCz(ctx, chat, msg, query) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  if (!query) return say(`❌ *Usage:* ${PREFIX}cz <movie or tv show>\n\n📝 *Example:*\n${PREFIX}cz spider`);
  await sock.sendMessage(chat, { react: { text: '🔍', key: msg.key } }).catch(() => {});
  try {
    const res = await cached(`cz:${query.toLowerCase()}`, 10 * 60 * 1000, () => lkGet('cinesubz/search', { q: query, query }, 20000));
    const results = (Array.isArray(res.results) ? res.results : []).filter(x => x?.title && x?.url).slice(0, 10);
    if (!results.length) { await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {}); return say(`❌ *No results found for:* ${query}`); }
    let t = `🎬 *CINESUBZ SEARCH*\n📋 « ${clip(query, 40)} »  •  ${results.length} found\n\n`;
    results.forEach((it, i) => { t += `*${pad(i + 1)}* ➜ ${clip(it.title, 45)}\n      📅 ${it.year || 'N/A'} • ⭐ ${it.rating || 'N/A'} • ${it.type === 'movie' ? '🎬 Movie' : '📺 TV Show'}\n`; });
    t += `\n🔢 *Reply with a number*${foot(ctx)}`;
    const sent = await sendRich(ctx, chat, results[0].poster || logoContent(), t, msg);
    addWait(ctx, chat, sent.key.id, 'cz_search', { results });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await say(`❌ *API Error:* ${clip(e.message, 150)}`);
  }
}

async function handleCz(ctx, chat, msg, w, idx) {
  const { sock } = ctx;
  const quoted = msg;
  const bad = n => sock.sendMessage(chat, { text: `${L(ctx, 'pick_range', { n: n })}` }, { quoted });
  try {
    // 0) group-send: user picked the right movie from the list
    if (w.stage === 'cz_gpick') {
      const list = w.data.results;
      if (!(idx >= 0 && idx < list.length)) return bad(list.length);
      return czGroupSend(ctx, chat, msg, '', w.data.code, list[idx]);
    }
    // 1) search result chosen
    if (w.stage === 'cz_search') {
      const list = w.data.results;
      if (!(idx >= 0 && idx < list.length)) return bad(list.length);
      await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
      const item = list[idx];

      if (item.type === 'movie') {
        const info = await czMovieInfo(item);
        if (!info) {
          await sock.sendMessage(chat, { react: { text: '⚠️', key: msg.key } }).catch(() => {});
          return sock.sendMessage(chat, { text: `⚠️ *${item.title}* ekata download links hamu unee naha.\n\n🌐 _Browser ekakin open karanna:_\n${item.url}${foot(ctx)}` }, { quoted });
        }
        const d = info.d;
        return showLkLinks(ctx, chat, quoted, 'cz_links', {
          title: d.title || item.title, year: d.year || item.year, poster: d.poster || item.poster, site: 'CineSubz',
          sub: `⭐ ${d.imdb_rating || item.rating || 'N/A'}  •  🎭 ${joinGenres(d.genres) || 'N/A'}`,
        }, info.links);
      }

      const d = (await lkGet('cinesubz/tvshow', { url: item.url })).data;
      if (!d) throw new Error('TV Show details hamu unee naha.');
      const seasons = (d.seasons || []).map(s => `S${s.season}: ${(s.episodes || []).length} eps`).join(' • ');
      const t = `📺 *${d.title || item.title}* (${d.year || item.year || 'N/A'})\n⭐ ${d.imdb_rating || 'N/A'}  •  📦 ${d.total_seasons ?? '?'} seasons  •  🎞 ${d.total_episodes ?? '?'} episodes\n${seasons ? `_${seasons}_\n` : ''}\n🔢 *Season & Episode ekata reply karanna*\n_Eg:_ *1 1* → Season 1, Episode 1${foot(ctx)}`;
      const sent = await sendRich(ctx, chat, d.poster || item.poster || logoContent(), t, quoted);
      return addWait(ctx, chat, sent.key.id, 'cz_ep', { show: d, item });
    }

    // 2) "season episode" typed
    if (w.stage === 'cz_ep') {
      const show = w.data.show, seasons = show.seasons || [];
      const n = numsOf(parseMsg(msg).text);
      if (!n.length) return bad(999);
      const [season, ep] = n.length >= 2 ? n : [seasons.length === 1 ? Number(seasons[0].season) : 1, n[0]];
      const sd = seasons.find(s => Number(s.season) === season);
      if (!sd) return sock.sendMessage(chat, { text: `❌ *Season ${season} not found*${foot(ctx)}` }, { quoted });
      const ed = (sd.episodes || []).find(e => Number(e.episode) === ep);
      if (!ed) return sock.sendMessage(chat, { text: `❌ *Episode ${ep} not found in Season ${season}*${foot(ctx)}` }, { quoted });
      await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
      const er = (await lkGet('cinesubz/episode', { url: ed.url })).data;
      const tag = `S${pad(season)}E${pad(ep)} `;
      const links = czLinks(er?.download_links).map(l => ({ ...l, tag }));
      if (!links.length) throw new Error(`${tag.trim()} ekata download links hamu unee naha.`);
      const meta = { title: er?.title || `${show.title} ${tag.trim()}`, poster: show.poster, site: 'CineSubz', sub: `🎞 *Episode:* ${tag.trim()}` };
      if (links.length === 1) return sendFile(ctx, chat, quoted, meta, await czResolve(links[0]));
      return showLkLinks(ctx, chat, quoted, 'cz_links', meta, links);
    }

    // 3) quality chosen -> resolve the real link -> send
    if (w.stage === 'cz_links') {
      const list = w.data.links;
      if (!(idx >= 0 && idx < list.length)) return bad(list.length);
      await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
      return sendFile(ctx, chat, quoted, w.data.meta, await czResolve(list[idx]), w.data.dest);
    }
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await sock.sendMessage(chat, { text: `❌ *Error:* ${clip(e.message, 200)}${foot(ctx)}` }, { quoted });
  }
}

// ============================================================
//  .hf HelaFlix   |   .mm MovieManiaLK   |   .tmb TheMovieBox     (laksidu API)
//  search -> [season / episode] -> quality -> file
// ============================================================
const uniqBy = (arr, f) => { const s = new Set(); return arr.filter(x => { const k = f(x); if (s.has(k)) return false; s.add(k); return true; }); };
const driveFix = u => (/drive\.usercontent\.google\.com\/download/.test(u) && !/confirm=/.test(u) ? `${u}&confirm=t` : u);
const failPick = (ctx, chat, msg, e) => {
  ctx.sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
  return ctx.sock.sendMessage(chat, { text: `❌ *Error:* ${clip(e.message, 200)}${foot(ctx)}` }, { quoted: msg });
};
async function searchList(ctx, chat, msg, { cmdName, title, stage, path, params, example, line }, query) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  if (!query) return say(`❌ *Usage:* ${PREFIX}${cmdName} <movie or series name>\n\n📝 *Example:*\n${PREFIX}${cmdName} ${example}`);
  await sock.sendMessage(chat, { react: { text: '🔍', key: msg.key } }).catch(() => {});
  try {
    const res = await cached(`${stage}:${query.toLowerCase()}`, 10 * 60 * 1000, () => lkGet(path, params(query), 25000));
    const results = uniqBy((Array.isArray(res.results) ? res.results : []).filter(x => x?.title && x?.url), x => x.url).slice(0, 10);
    if (!results.length) { await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {}); return say(`❌ *No results found for:* ${query}`); }
    let t = `🎬 *${title} SEARCH*\n📋 « ${clip(query, 40)} »  •  ${results.length} found\n\n`;
    results.forEach((it, i) => { t += `*${pad(i + 1)}* ➜ ${clip(it.title, 45)}\n      ${line(it)}\n`; });
    t += `\n🔢 *Reply with a number*${foot(ctx)}`;
    const sent = await sendRich(ctx, chat, results[0].poster || logoContent(), t, msg);
    addWait(ctx, chat, sent.key.id, `${stage}_search`, { results });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await say(`❌ *API Error:* ${clip(e.message, 150)}`);
  }
}
const askEpisode = async (ctx, chat, quoted, stage, d, item, head) => {
  const sent = await sendRich(ctx, chat, d.poster || item.poster || logoContent(),
    `${head}\n\n🔢 *Season & Episode ekata reply karanna*\n_Eg:_ *1 1* → Season 1, Episode 1   |   *5* → Episode 5${foot(ctx)}`, quoted);
  addWait(ctx, chat, sent.key.id, stage, { show: d, item });
};

// ---------- 🌸 HelaFlix ----------
const cmdHf = (ctx, chat, msg, query) => searchList(ctx, chat, msg, {
  cmdName: 'hf', title: 'HELAFLIX', stage: 'hf', path: 'helaflix/search', example: 'hola',
  params: q => ({ q, query: q, type: 'all', limit: 10 }),
  line: it => `📅 ${it.year || 'N/A'} • 🎞 ${it.quality || 'N/A'} • 💾 ${it.size || 'N/A'}${it.language ? ` • 🗣 ${clip(it.language, 15)}` : ''}`,
}, query);
async function handleHf(ctx, chat, msg, w, idx) {
  const { sock } = ctx, quoted = msg;
  try {
    if (w.stage === 'hf_search') {
      const list = w.data.results;
      if (!(idx >= 0 && idx < list.length)) return sock.sendMessage(chat, { text: L(ctx, 'pick_range', { n: list.length }) }, { quoted });
      await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
      const item = list[idx];
      const d = (await lkGet('helaflix/info', { url: item.url })).result;
      if (!d) throw new Error('Details hamu unee naha.');
      let links = (d.downloads || []).map((x, i) => ({ n: i + 1, quality: x.quality || 'HD', size: x.size || '', link: x.download_url ? driveFix(fixUrl(x.download_url)) : '', tag: '' }));
      const wo = d.watch_online;
      if (!links.length && wo?.drive_direct_url) links = [{ n: 1, quality: wo.resolution || 'HD', size: wo.size || '', link: driveFix(fixUrl(wo.drive_direct_url)), tag: '' }];
      if (!links.length) throw new Error('Download links hamu unee naha.');
      return showLkLinks(ctx, chat, quoted, 'hf_links', {
        title: d.title || item.title, year: d.year || item.year, poster: d.poster || item.poster, site: 'HelaFlix', url: item.url,
        sub: `⭐ ${d.imdb || 'N/A'}  •  ⏱ ${d.duration || 'N/A'}  •  🗣 ${d.language || 'N/A'}`,
      }, links);
    }
    const list = w.data.links;
    if (!(idx >= 0 && idx < list.length)) return sock.sendMessage(chat, { text: L(ctx, 'pick_range', { n: list.length }) }, { quoted });
    await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
    const dl = { ...list[idx] };
    if (!dl.link) {
      const r = await lkGet('helaflix/dl', { url: w.data.meta.url, type: 'all', quality: dl.quality, index: dl.n }, 45000);
      dl.link = driveFix(fixUrl(r.download_url || r.downloads?.[0]?.download_url || deepUrl(r)));
    }
    if (!dl.link.startsWith('http')) throw new Error('Direct link eka hamu unee naha.');
    return sendFile(ctx, chat, quoted, w.data.meta, dl);
  } catch (e) { return failPick(ctx, chat, msg, e); }
}

// ---------- 🇰🇷 MovieManiaLK ----------
const cmdMm = (ctx, chat, msg, query) => searchList(ctx, chat, msg, {
  cmdName: 'mm', title: 'MOVIEMANIALK', stage: 'mm', path: 'moviemanialk/search', example: 'the substitute',
  params: q => ({ q, query: q, type: 'all', limit: 10 }),
  line: it => `📅 ${it.year || 'N/A'} • ${it.type === 'movie' ? '🎬 Movie' : '📺 TV'} • 🎞 ${it.quality || 'N/A'}${it.language ? ` • 🗣 ${it.language}` : ''}`,
}, query);
const mmLinks = (arr, tag = '') => (Array.isArray(arr) ? arr : []).filter(l => l?.url).map(l => ({ raw: String(l.url), link: fixUrl(l.url), quality: l.quality || 'HD', size: l.size || '', tag }));
async function handleMm(ctx, chat, msg, w, idx) {
  const { sock } = ctx, quoted = msg;
  const bad = n => sock.sendMessage(chat, { text: L(ctx, 'pick_range', { n }) }, { quoted });
  try {
    if (w.stage === 'mm_search') {
      const list = w.data.results;
      if (!(idx >= 0 && idx < list.length)) return bad(list.length);
      await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
      const item = list[idx];
      const d = (await lkGet('moviemanialk/info', { url: item.url, id: item.id })).result;
      if (!d) throw new Error('Details hamu unee naha.');
      const sub = `📅 ${d.year || item.year || 'N/A'}  •  🎭 ${d.genre || 'N/A'}  •  🗣 ${d.language || 'N/A'}`;
      if (Array.isArray(d.seasons) && d.seasons.length) {
        const sl = d.seasons.map(s => `S${s.season}: ${s.episode_count ?? (s.episodes || []).length} eps`).join(' • ');
        return askEpisode(ctx, chat, quoted, 'mm_ep', d, item, `📺 *${d.title || item.title}* (${d.year || item.year || 'N/A'})\n${sub}\n_${sl}_`);
      }
      const links = mmLinks(d.downloads || d.download_links || d.links);
      if (!links.length) throw new Error('Download links hamu unee naha.');
      return showLkLinks(ctx, chat, quoted, 'mm_links', { title: d.title || item.title, year: d.year || item.year, poster: d.poster || item.poster, site: 'MovieManiaLK', sub, subtitle: d.subtitle_url }, links);
    }
    if (w.stage === 'mm_ep') {
      const show = w.data.show, seasons = show.seasons || [];
      const n = numsOf(parseMsg(msg).text);
      if (!n.length) return bad(999);
      const [season, ep] = n.length >= 2 ? n : [seasons.length === 1 ? Number(seasons[0].season) : 1, n[0]];
      const sd = seasons.find(s => Number(s.season) === season);
      if (!sd) return sock.sendMessage(chat, { text: `❌ *Season ${season} not found*${foot(ctx)}` }, { quoted });
      const ed = (sd.episodes || []).find(e => Number(e.episode) === ep);
      if (!ed) return sock.sendMessage(chat, { text: `❌ *Episode ${ep} not found in Season ${season}*${foot(ctx)}` }, { quoted });
      await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
      const tag = `S${pad(season)}E${pad(ep)} `;
      let links = mmLinks(ed.downloads, tag);
      if (!links.length) links = mmLinks((await lkGet('moviemanialk/dl', { url: show.url, id: show.id, season, ep, episode: ep, quality: '720p' }, 30000)).downloads, tag);
      if (!links.length) throw new Error(`${tag.trim()} ekata download links hamu unee naha.`);
      const meta = { title: `${show.title} ${tag.trim()}`, poster: show.poster, site: 'MovieManiaLK', sub: `🎞 *Episode:* ${tag.trim()}`, subtitle: ed.subtitle_url || '' };
      return showLkLinks(ctx, chat, quoted, 'mm_links', meta, links);
    }
    const list = w.data.links;
    if (!(idx >= 0 && idx < list.length)) return bad(list.length);
    await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
    const sub = w.data.meta.subtitle;
    if (sub) sock.sendMessage(chat, { document: { url: sub }, mimetype: 'application/x-subrip', fileName: `${safeName(w.data.meta.title)}.si.srt`, caption: '💬 *Sinhala subtitle*' }, { quoted }).catch(() => {});
    return sendFile(ctx, chat, quoted, w.data.meta, list[idx]);
  } catch (e) { return failPick(ctx, chat, msg, e); }
}

// ---------- 📦 TheMovieBox ----------
const cmdTmb = (ctx, chat, msg, query) => searchList(ctx, chat, msg, {
  cmdName: 'tmb', title: 'THEMOVIEBOX', stage: 'tmb', path: 'themoviebox/search', example: 'wednesday',
  params: q => ({ query: q, page: 1, type: 'all' }),
  line: it => `📅 ${String(it.release_date || '').slice(0, 4) || 'N/A'} • ⭐ ${it.rating || 'N/A'} • ${it.type === 'movie' ? '🎬 Movie' : it.type === 'tvshow' ? '📺 TV' : '🎞 ' + (it.type || '')}`,
}, query);
// picks the real VIDEO link out of any shape of answer (skips posters, subtitles, pages); prefers the asked quality
function tmbLink(r, quality) {
  const found = [];
  (function walk(v, keys, qctx) {
    if (typeof v === 'string') { if (/^https?:\/\//i.test(v)) found.push({ v, keys, qctx }); }
    else if (Array.isArray(v)) v.forEach(x => walk(x, keys, qctx));
    else if (v && typeof v === 'object') {
      // keys = the key names on the way down (poster / subtitle / download ...)   qctx = quality words of THIS object (resolution=720 ...)
      const q = Object.entries(v).filter(([k, x]) => /^(resolution|quality|res|label|name|size|height|format)$/i.test(k) && (typeof x === 'string' || typeof x === 'number')).map(([, x]) => String(x)).join(' ');
      for (const [k, x] of Object.entries(v)) walk(x, `${keys}.${k}`, q || qctx);
    }
  })(r, '', '');
  const want = String(quality || '').match(/\d{3,4}/)?.[0];
  const score = f => {
    const u = f.v.toLowerCase(), p = f.keys.toLowerCase();
    if (/\.(jpe?g|png|webp|gif|srt|vtt|ass|sub|zip|rar)(\?|$)/.test(u) || /(poster|thumb|image|subtitle|caption|cover|backdrop|trailer)/.test(p)) return -1;
    let sc = 0;
    if (/\.(mp4|mkv|webm|m4v|mov)(\?|$)/.test(u)) sc += 6;
    if (/(download|direct|dl|file|video|stream|url|link)/.test(p)) sc += 3;
    if (/(download|direct)/.test(p)) sc += 2;
    if (want && (f.qctx.includes(want) || u.includes(want))) sc += 4;
    if (/m3u8/.test(u)) sc -= 3;
    return sc;
  };
  const best = found.map(f => ({ ...f, sc: score(f) })).filter(f => f.sc >= 0).sort((a, b) => b.sc - a.sc)[0];
  return best ? fixUrl(best.v) : '';
}
const tmbRes = (sd, tag, se, ep) => (sd?.resolutions || []).map(r => ({ quality: `${r.resolution}p`, size: '', link: '', tag, se, ep }));
async function handleTmb(ctx, chat, msg, w, idx) {
  const { sock } = ctx, quoted = msg;
  const bad = n => sock.sendMessage(chat, { text: L(ctx, 'pick_range', { n }) }, { quoted });
  try {
    if (w.stage === 'tmb_search') {
      const list = w.data.results;
      if (!(idx >= 0 && idx < list.length)) return bad(list.length);
      await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
      const item = list[idx], isTv = item.type === 'tvshow';
      const d = (await lkGet(isTv ? 'themoviebox/tvshow' : 'themoviebox/info', { url: item.url })).result;
      if (!d) throw new Error('Details hamu unee naha.');
      const sub = `⭐ ${d.rating || 'N/A'}  •  🎭 ${(d.genre || []).join(', ') || 'N/A'}  •  🌍 ${d.country || 'N/A'}`;
      if (isTv) return askEpisode(ctx, chat, quoted, 'tmb_ep', d, item, `📺 *${d.title || item.title}*\n${sub}\n📦 ${d.total_seasons ?? '?'} seasons  •  🎞 ${d.total_episodes ?? '?'} episodes`);
      const links = tmbRes(d.seasons?.[0]);
      if (!links.length) throw new Error('Quality list eka hamu unee naha.');
      return showLkLinks(ctx, chat, quoted, 'tmb_links', { title: d.title || item.title, year: String(d.release_date || '').slice(0, 4), poster: d.poster || item.poster, site: 'TheMovieBox', sub, url: item.url }, links);
    }
    if (w.stage === 'tmb_ep') {
      const show = w.data.show, seasons = show.seasons || [];
      const n = numsOf(parseMsg(msg).text);
      if (!n.length) return bad(999);
      const [season, ep] = n.length >= 2 ? n : [seasons.length === 1 ? Number(seasons[0].season) : 1, n[0]];
      const sd = seasons.find(s => Number(s.season) === season);
      if (!sd) return sock.sendMessage(chat, { text: `❌ *Season ${season} not found*${foot(ctx)}` }, { quoted });
      if (!(sd.episodes || []).some(e => Number(e.episode) === ep)) return sock.sendMessage(chat, { text: `❌ *Episode ${ep} not found in Season ${season}*${foot(ctx)}` }, { quoted });
      const tag = `S${pad(season)}E${pad(ep)} `;
      const links = tmbRes(sd, tag, season, ep);
      if (!links.length) throw new Error('Quality list eka hamu unee naha.');
      return showLkLinks(ctx, chat, quoted, 'tmb_links', { title: `${show.title} ${tag.trim()}`, poster: show.poster, site: 'TheMovieBox', sub: `🎞 *Episode:* ${tag.trim()}`, url: w.data.item.url }, links);
    }
    const list = w.data.links;
    if (!(idx >= 0 && idx < list.length)) return bad(list.length);
    await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
    const q = list[idx];
    const base = { url: w.data.meta.url, ...(q.se ? { se: q.se, ep: q.ep } : {}) };
    // the API answer differs per title: try the asked quality, then no quality, then the other qualities - and pick the real video link out of whatever comes back
    const tries = [{ quality: q.quality }, {}, ...list.filter(x => x.quality !== q.quality).map(x => ({ quality: x.quality }))];
    let link = '', lastR = null, lastErr = '';
    for (const t of tries) {
      try { lastR = await lkGet('themoviebox/dl', { ...base, ...t }, 60000); } catch (e) { lastErr = e.message; continue; }
      link = tmbLink(lastR, q.quality);
      if (link) break;
    }
    if (!link) {
      console.log('tmb dl: no link in answer:', clip(JSON.stringify(lastR || lastErr), 600));
      throw new Error(`TheMovieBox eken me quality ekata direct link ekak dunne naha${lastErr ? ` (${clip(lastErr, 60)})` : ''}. Wena quality ekak / wena movie site ekak (.cz .hf .mm) try karanna.`);
    }
    return sendFile(ctx, chat, quoted, w.data.meta, { ...q, link });
  } catch (e) { return failPick(ctx, chat, msg, e); }
}

// ---------- CineSubz for .sendmovie (no questions asked: search -> first movie -> best link) ----------
const pickQuality = links => {
  for (const q of [/720/, /1080/, /480/]) { const hit = links.find(l => q.test(l.quality)); if (hit) return hit; }
  return links[0];
};
async function czForSendMovie(name) {
  const res = await lkGet('cinesubz/search', { q: name, query: name }, 15000);
  const movies = (Array.isArray(res.results) ? res.results : []).filter(x => x?.url && String(x.type).toLowerCase() === 'movie');
  const item = movies.find(x => String(x.title).toLowerCase().includes(name.toLowerCase())) || movies[0];
  if (!item) return null;
  const info = await czMovieInfo(item);
  const usable = (info?.links || []).filter(l => !/mega\.nz/i.test(l.link));
  if (!usable.length) return null;
  const dl = await czResolve(pickQuality(usable));
  const d = info.d;
  return {
    dl,
    meta: {
      title: d.title || item.title, year: d.year || item.year, poster: d.poster || item.poster, site: 'CineSubz',
      imdb: d.imdb_rating || item.rating, duration: d.runtime, genres: joinGenres(d.genres), story: d.description || d.story,
    },
  };
}

// ============================================================
//  🎬 Minu -> movie straight into a GROUP  (anyone can use it)
//    "Minu, marco film eka me group ekata danna <group link>"   or   .gsend <group link> <movie>
//    CineSubz only: exact title match -> 480p -> poster post first -> mp4 document
// ============================================================
const normTitle = s => String(s || '').toLowerCase().replace(/\(.*?\)|\[.*?\]/g, ' ').replace(/\b(19|20)\d{2}\b/g, ' ').replace(/[^a-z0-9඀-෿ ]+/g, ' ').replace(/\s+/g, ' ').trim();
const pick480 = links => {                           // 480p if it exists, otherwise the quality closest to 480p (smaller file first)
  const num = l => Number((String(l.quality).match(/(\d{3,4})\s*p?/i) || [])[1]) || 0;
  const exact = links.find(l => /480/.test(l.quality));
  if (exact) return { link: exact, exact: true };
  const sorted = [...links].sort((a, b) => Math.abs((num(a) || 9999) - 480) - Math.abs((num(b) || 9999) - 480));
  return { link: sorted[0], exact: false };
};
const GROUP_LINK_RE = /chat\.whatsapp\.com\/([A-Za-z0-9]{10,32})/;

async function czGroupSend(ctx, chat, msg, name, code, picked = null) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  const fail = async t => { await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {}); return say(t); };
  if (ctx.settings.DL_CZ === false) return say(L(ctx, 'disabled', { cmd: 'cz' }));
  await sock.sendMessage(chat, { react: { text: '🔍', key: msg.key } }).catch(() => {});

  let dest;
  try { dest = await resolveMovieGroup(ctx, code); }
  catch (e) { return fail(`❌ ${e.message}\n\n💡 _Group link eka hari da balanna. Bot ekata e group ekata join wenna puluwan wenna oni (link eka revoke wela nathnam, admin approval nathuwa)._`); }

  let item = picked;
  if (!item) {
    const yearWanted = (String(name).match(/\b(19|20)\d{2}\b/) || [])[0] || '';
    const q = String(name).replace(/\b(19|20)\d{2}\b/g, ' ').replace(/\s+/g, ' ').trim() || String(name);
    let results;
    try {
      const res = await cached(`cz:${q.toLowerCase()}`, 10 * 60 * 1000, () => lkGet('cinesubz/search', { q, query: q }, 20000));
      results = (Array.isArray(res.results) ? res.results : []).filter(x => x?.title && x?.url && String(x.type).toLowerCase() === 'movie');
    } catch (e) { return fail(`❌ *CineSubz search failed:* ${clip(e.message, 150)}`); }
    if (!results.length) return fail(`❌ *"${clip(q, 40)}"* CineSubz eke hamu une naha.`);

    // 100% sure only when the title matches exactly (and the year, if one was typed)
    const want = normTitle(q);
    let exact = results.filter(x => normTitle(x.title) === want);
    if (yearWanted) { const y = exact.filter(x => String(x.year) === yearWanted); if (y.length) exact = y; }
    if (exact.length === 1) item = exact[0];
    else {
      const list = (exact.length > 1 ? exact : results).slice(0, 8);
      let t = `🎬 *${exact.length > 1 ? 'Eka wage movie godak thiyenawa' : 'Exact match ekak hamu une naha'}*\n📋 « ${clip(q, 40)} »\n📤 ${dest.name}\n\n`;
      list.forEach((it, i) => { t += `*${pad(i + 1)}* ➜ ${clip(it.title, 45)}\n      📅 ${it.year || 'N/A'} • ⭐ ${it.rating || 'N/A'}\n`; });
      t += `\n🔢 *Hari movie eke number eka reply karanna* — eka group ekata yawanawa${foot(ctx)}`;
      const sent = await sendRich(ctx, chat, list[0].poster || logoContent(), t, msg);
      addWait(ctx, chat, sent.key.id, 'cz_gpick', { results: list, code });
      return;
    }
  }

  let info;
  try { info = await czMovieInfo(item); } catch (e) { return fail(`❌ *Movie details load wenne naha:* ${clip(e.message, 150)}`); }
  const usable = (info?.links || []).filter(l => !/mega\.nz/i.test(l.link));
  if (!usable.length) return fail(`❌ *${clip(item.title, 40)}* ekata direct download link naha.`);
  const { link: chosen, exact: has480 } = pick480(usable);
  let dl;
  try { dl = await czResolve(chosen); } catch (e) { return fail(`❌ *Link resolve failed:* ${clip(e.message, 150)}`); }
  const d = info.d || {};
  const meta = {
    title: d.title || item.title, year: d.year || item.year, poster: d.poster || item.poster, site: 'CineSubz',
    imdb: d.imdb_rating || item.rating, duration: d.runtime, genres: joinGenres(d.genres), story: d.description || d.story,
  };
  await say(`✅ *${clip(meta.title, 45)}*${meta.year ? ` (${meta.year})` : ''}\n🎞️ ${dl.quality}${dl.size ? ` • ${dl.size}` : ''}${has480 ? '' : '\n⚠️ _480p naha - ekata ghatana quality eka gaththa._'}\n📤 ${dest.name}\n\n_Poster post eka kalin, passe mp4 document eka yawanawa..._`);
  return sendFile(ctx, chat, msg, meta, dl, dest);       // dest set -> poster + details post first, then the video as a document
}

// movie title out of a loose sentence ("මිනු මට මේ ගෘප් එකට මාර්කෝ ෆිල්ම් එක දාන්න ඔනි <link>")
async function movieTitleFromRequest(text) {
  const clean = String(text || '').replace(/https?:\/\/\S+/g, ' ').replace(/\s+/g, ' ').trim();
  try {
    const raw = await Promise.race([ai.ask(`A user asks a WhatsApp bot (in Sinhala, Singlish or English) to send a movie to a group. Extract ONLY the movie title they want and give its official English title (add the year only if they typed one). Answer with the title only, nothing else.\nMessage: ${clean}\nEnglish title:`), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 12000))]);
    const t = String(raw).split('\n')[0].replace(/^["'“”\s]+|["'“”.\s]+$/g, '').slice(0, 80);
    if (t.length >= 2 && !/[඀-෿]/.test(t)) return t;
  } catch { /* fall through */ }
  const GROUPISH = new Set(['mata', 'me', 'meka', 'mekata', 'gp', 'group', 'grup', 'grp', 'link', 'ekata', 'eke', 'ganna', 'මට', 'මේ', 'මෙම', 'ගෘප්', 'ග්‍රූප්', 'ග්රූප්', 'ගෲප්', 'එකට', 'ලින්ක්', 'ලින්ක්එක']);
  const guess = movieRequest(clean) || clean;
  const q = guess.split(/\s+/).filter(w => !GROUPISH.has(w.toLowerCase())).join(' ').trim();
  return movieTitleEn(q || guess);
}

// ------------------------------------------------------------
//  .yt  YouTube  (search -> quality -> file)
// ------------------------------------------------------------
const isYtUrl = s => /(youtube\.com|youtu\.be)\//i.test(s);
const supun = async (p, params, timeout = 25000) => {
  if (!SUPUN_KEY) throw new Error('SUPUN_API_KEY .env eke set karala ne.');
  const r = await web.get(`${SUPUN_API}/${p}`, { params: { ...params, apikey: SUPUN_KEY }, timeout });
  return r.data;
};
const safeName = s => String(s || 'file').replace(/[^\w\s\-]/gi, '').replace(/\s+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80) || 'file';

// ------------------------------------------------------------
//  🎬 .yt / .yts  +  🎵 .song   -  all on the SHAGGY API
//    GET /v1/yt/search?q=   GET /v1/yt/mp3?url=   GET /v1/yt/mp4?url=
// ------------------------------------------------------------
const ytId = u => (String(u || '').match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([\w-]{11})/) || [])[1] || '';
const ytUrlOf = v => (/^https?:\/\//i.test(v?.url || '') ? v.url : `https://www.youtube.com/watch?v=${v?.videoId}`);
const fmtViews = n => { n = Number(n) || 0; return n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n || ''); };

async function ytSearch(q, max = 10) {
  const d = await cached(`yts:${q.toLowerCase()}`, 10 * 60 * 1000, () => shaggyGet('/v1/yt/search', { q }, 25000));
  return (d?.results || d?.data?.videos || []).filter(v => v?.videoId || v?.url).slice(0, max);
}
async function ytMp3(url) {                      // -> { title, thumbnail, duration, quality, download_url }
  return cached(`ytmp3:${ytId(url) || url}`, 15 * 60 * 1000, async () => {
    let err;
    for (let i = 0; i < 2; i++) {                // one quick retry - the API sometimes needs a second try
      try { const d = (await shaggyGet('/v1/yt/mp3', { url }, 60000))?.data; if (d?.download_url) return d; err = new Error('MP3 link hamu unee naha.'); }
      catch (e) { err = e; await sleep(500); }
    }
    throw err;
  });
}
async function ytMp4(url) {                      // -> { title, channel, duration, quality, size, url }
  return cached(`ytmp4:${ytId(url) || url}`, 15 * 60 * 1000, async () => {
    const r = await shaggyGet('/v1/yt/mp4', { url }, 90000);
    const dl = r?.result?.downloadUrl || r?.data?.download_url;
    if (!dl) throw new Error('Video link hamu unee naha.');
    return { title: r.info?.title || r.data?.title, channel: r.info?.channel, duration: r.info?.duration || r.data?.duration, quality: r.result?.quality || r.data?.quality, size: r.result?.sizeFormatted, url: dl };
  });
}
async function downloadBuffer(url) {
  const r = await web.get(url, { responseType: 'arraybuffer', timeout: 120000, maxContentLength: 90 * 1024 * 1024, headers: { 'User-Agent': UA, Accept: '*/*' } });
  const buf = Buffer.from(r.data);
  if (/text\/html|json/i.test(String(r.headers['content-type'] || '')) || buf.length < 20 * 1024) throw new Error('bad file');
  return buf;
}

// 🎵 MP3: info card + file download run at the same time, then the audio is sent
async function sendYtAudio(ctx, chat, quoted, v) {
  const { sock } = ctx;
  const d = await ytMp3(ytUrlOf(v));
  const title = d.title || v.title || 'Song';
  const card = sendRich(ctx, chat, d.thumbnail || v.thumbnail || null,
    `🎵 *${title}*\n⏱ ${d.duration || v.duration || 'N/A'}  •  🎧 ${d.quality || 'MP3'}${v.author ? `\n👤 ${clip(v.author, 40)}` : ''}${foot(ctx)}`, quoted).catch(() => null);
  let audio;
  try { audio = await downloadBuffer(d.download_url); } catch { audio = null; }
  await card;
  await sock.sendMessage(chat, { audio: audio || { url: d.download_url }, mimetype: 'audio/mpeg', fileName: `${safeName(title)}.mp3`, ptt: false }, { quoted });
  await sock.sendMessage(chat, { react: { text: '✅', key: quoted.key } }).catch(() => {});
}
// 🎬 MP4 (sent as a playable video when <= 64 MB, else as a document)
async function sendYtVideo(ctx, chat, quoted, v) {
  const d = await ytMp4(ytUrlOf(v));
  const title = d.title || v.title || 'Video';
  return sendFile(ctx, chat, quoted, {
    title, site: 'YouTube',
    file: {
      ext: 'mp4', mime: 'video/mp4', name: `${safeName(title)}.mp4`, asVideo: true,
      caption: real => `🎬 *${title}*${d.channel ? `\n👤 ${d.channel}` : ''}\n📊 *Quality:* ${d.quality || 'N/A'}\n💾 *Size:* ${fmtBytes(real)}`,
    },
  }, { link: d.url, quality: d.quality || 'MP4', tag: '' });
}

async function cmdYt(ctx, chat, msg, q) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  if (!q) return say(`❌ *Usage:* ${PREFIX}yt <YouTube URL or Name>\n\n📝 *Example:*\n${PREFIX}yt https://youtu.be/dQw4w9WgXcQ\n${PREFIX}yt Sinhala Cover`);
  await sock.sendMessage(chat, { react: { text: '🔍', key: msg.key } }).catch(() => {});
  try {
    if (isYtUrl(q)) return await ytDetails(ctx, chat, msg, { url: q.trim() });
    const results = await ytSearch(q);
    if (!results.length) return say(`❌ *No results found for:* ${q}`);
    let t = `📽️ *YOUTUBE SEARCH*\n📋 « ${clip(q, 40)} »\n\n`;
    results.forEach((it, i) => { t += `*${pad(i + 1)}* ➜ ${clip(it.title, 50)}\n      ⏱ ${it.duration || 'N/A'}${it.views ? ` • 👁 ${fmtViews(it.views)}` : ''}${it.author ? ` • 👤 ${clip(it.author, 22)}` : ''}\n`; });
    t += `\n🔢 *Reply with a number*${foot(ctx)}`;
    const sent = await sendRich(ctx, chat, results[0].thumbnail || logoContent(), t, msg);
    addWait(ctx, chat, sent.key.id, 'yt_search', { results });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await say(`❌ *API Error:* ${clip(e.message, 150)}`);
  }
}

async function ytDetails(ctx, chat, quoted, v) {
  let title = v.title, thumb = v.thumbnail, dur = v.duration;
  if (!title) {                                              // plain link: the MP3 call also gives title + thumbnail (and warms the cache)
    const d = await ytMp3(ytUrlOf(v)).catch(() => null);
    title = d?.title || 'YouTube video'; thumb = d?.thumbnail || thumb; dur = d?.duration || dur;
  }
  const t = `🎬 *${title}*\n${dur ? `⏱ ${dur}\n` : ''}\n*📥 DOWNLOAD AS*\n*01* ➜ 🎵 Audio (MP3)\n*02* ➜ 🎬 Video (MP4)\n\n🔢 *Reply with a number to download*${foot(ctx)}`;
  const sent = await sendRich(ctx, chat, thumb || logoContent(), t, quoted);
  addWait(ctx, chat, sent.key.id, 'yt_quality', { v: { ...v, title, thumbnail: thumb, duration: dur }, formats: [{ type: 'audio' }, { type: 'video' }] });
}

async function handleYt(ctx, chat, msg, w, idx) {
  const { sock } = ctx;
  const quoted = msg;
  const list = w.stage === 'yt_search' ? w.data.results : w.data.formats;
  if (!(idx >= 0 && idx < list.length)) return sock.sendMessage(chat, { text: `${L(ctx, 'pick_range', { n: list.length })}` }, { quoted });
  await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
  try {
    if (w.stage === 'yt_search') return await ytDetails(ctx, chat, quoted, list[idx]);
    return list[idx].type === 'audio' ? await sendYtAudio(ctx, chat, quoted, w.data.v) : await sendYtVideo(ctx, chat, quoted, w.data.v);
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await sock.sendMessage(chat, { text: `❌ *Error:* ${clip(e.message, 200)}${foot(ctx)}` }, { quoted });
  }
}

// ------------------------------------------------------------
//  .apk  APKMody  (search -> download option -> file)
// ------------------------------------------------------------
const pickArr = r => [r?.results, r?.result, r?.data, r].find(Array.isArray) || [];

async function cmdApk(ctx, chat, msg, q) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  if (!q) return say(`❌ *Usage:* ${PREFIX}apk <app name>\n\n📝 *Example:*\n${PREFIX}apk whatsapp`);
  await sock.sendMessage(chat, { react: { text: '🔍', key: msg.key } }).catch(() => {});
  try {
    const res = await cached(`apks:${q.toLowerCase()}`, 10 * 60 * 1000, () => supun(APK_SEARCH_PATH, { query: q, page: 1 }, 20000));
    const results = (res?.success && Array.isArray(res.result?.items) ? res.result.items : pickArr(res)).filter(x => x?.title).slice(0, 10);
    if (!results.length) return say(`❌ *No apps found for:* ${q}`);
    let t = `📱 *APK SEARCH*\n📋 « ${clip(q, 40)} »\n\n`;
    results.forEach((it, i) => { t += `*${pad(i + 1)}* ➜ ${clip(it.title, 50)}${it.version ? `\n      🏷 ${String(it.version).split('•')[0].trim()}` : ''}\n`; });
    t += `\n🔢 *Reply with a number*${foot(ctx)}`;
    const sent = await sendRich(ctx, chat, results[0].icon || results[0].image || results[0].thumbnail || logoContent(), t, msg);
    addWait(ctx, chat, sent.key.id, 'apk_search', { results });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await say(`❌ *API Error:* ${clip(e.message, 150)}`);
  }
}

async function handleApk(ctx, chat, msg, w, idx) {
  const { sock } = ctx;
  const quoted = msg;
  const list = w.stage === 'apk_search' ? w.data.results : w.data.info.downloads;
  if (!(idx >= 0 && idx < list.length)) return sock.sendMessage(chat, { text: `${L(ctx, 'pick_range', { n: list.length })}` }, { quoted });
  await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
  try {
    if (w.stage === 'apk_search') {
      const it = list[idx];
      const itemUrl = it.url || it.link || it.href || it.detail || it.detailUrl || it.path || '';
      if (!itemUrl) throw new Error(`Item eke url field eka hamu unee naha (keys: ${Object.keys(it).join(', ')})`);
      const res = await cached(`apki:${itemUrl}`, 15 * 60 * 1000, () => supun(APK_INFO_PATH, { url: itemUrl }));
      const d = res?.result || res?.data || res;
      const downloads = (Array.isArray(d?.downloads) ? d.downloads : []).map(x => ({
        url: fixUrl(x.url || x.downloadUrl || x.link), size: x.size || x.sizeStr || 'N/A', sizeBytes: Number(x.sizeBytes) || 0, fileName: x.fileName || '',
      })).filter(x => x.url.startsWith('http'));
      if (!downloads.length) throw new Error('Download links hamu unee naha.');
      const info = { title: d.title || it.title, version: String(d.version || it.version || 'N/A').split('•')[0].trim(), icon: d.icon || d.image || d.thumbnail || it.icon || it.image, downloads };
      let t = `📱 *${info.title}*\n📦 *Version:* ${info.version}\n\n*📥 DOWNLOAD OPTIONS (${downloads.length})*\n`;
      downloads.forEach((x, i) => { t += `*${pad(i + 1)}* ➜ 📥 ${x.fileName ? clip(x.fileName, 36) : 'APK'} 💾 ${x.size}\n`; });
      t += `\n🔢 *Reply with a number*${foot(ctx)}`;
      const sent = await sendRich(ctx, chat, info.icon || logoContent(), t, quoted);
      return addWait(ctx, chat, sent.key.id, 'apk_download', { info });
    }
    const { info } = w.data, x = list[idx];
    const ext = (String(x.fileName).match(/\.(apk|xapk|zip)$/i) || [])[1]?.toLowerCase() || 'apk';
    return sendFile(ctx, chat, quoted, {
      title: info.title, site: 'APKMody',
      file: {
        ext, mime: MIMES[ext], name: x.fileName || `${safeName(info.title)}.${ext}`,
        caption: real => `📱 *${info.title}*\n📦 *Version:* ${info.version}\n💾 *Size:* ${x.sizeBytes ? fmtBytes(x.sizeBytes) : fmtBytes(real)}`,
      },
    }, { link: x.url, quality: info.version, tag: '' });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await sock.sendMessage(chat, { text: `❌ *Error:* ${clip(e.message, 200)}${foot(ctx)}` }, { quoted });
  }
}


// ============================================================
//  ❤️ LOVE COMMANDS + HARD 15 AUTO REACT   (.love .lovequote .loveletter .lovemeter .heart .iloveyou .loveoff)
// ============================================================
const LOVE_HARD_15 = ['❤️', '😘', '🥰', '💖', '💘', '💝', '💗', '💓', '💞', '😍', '💋', '🌹', '🥺', '💌', '💐'];
const LOVE_HARD_STRING = LOVE_HARD_15.join('');
const LOVE_EDITS = [
  `╭───────────────⭓
│  🌹 *ආදරය* 🌹
│
│  "ඔයා මගේ හදවතේ
│   හරිම ලස්සන තැනක්
│   අල්ලගෙන ඉන්නවා..." ❤️
│
│  💌 *ආදරය කියන්නේ*
│  දෙන්නෙක් එකට හිතන,
│  එකට හිනාවෙන,
│  එකට අඬන හරිම ලස්සන
│  හැඟීමක්. 🥺💕
╰───────────────⭓

> 💘 *Love Never Ends*`,
  `🌸✨ *ආදරණීය පණිවිඩයක්* ✨🌸
┏━━━━━━━━━━━━━━━┓
┃ 💖 ඔයාගේ හිනාව
┃    මගේ ලෝකේ එළිය 🌟
┃
┃ 🌹 ඔයා ලඟ ඉන්නකොට
┃    කාලයවත් නවතිනවා ⏳
┃
┃ 💌 "හැමදාම ඔයා එක්ක
┃     ඉන්න ආසයි..." 🥰
┗━━━━━━━━━━━━━━━┛

${LOVE_HARD_STRING}`,
  `💞 *LOVE VIBES* 💞
╔══════════════════╗
║  🌙 රෑ අහසේ තරු
║  ගණන් කරන්න බැරි වුණා...
║
║  ❤️ ඒත් ඔයාගේ හිනාව
║  ගණන් කරන්න පුළුවන්
║  එකයි... 💯
║
║  💘 *You Are My Forever*
╚══════════════════╝

> 🥺💖 ආදරය නිසා ලෝකය ලස්සනයි!`,
];
const LOVE_QUOTES = [
  '❤️ "ආදරය කියන්නේ ඔයාගේ සතුට තුළ මගේ සතුටත් හොයාගන්න එක."',
  '💘 "ඔයා නැති ලෝකේ මට හුස්ම ගන්න බැහැ..."',
  '🥰 "හිතට දැනෙන ආදරය වචන වලින් කියන්න බැහැ."',
  '🌹 "හැමදාම ඔයාගේ අත අල්ලන් ඉන්න ආසයි."',
  '💖 "You are my favorite notification ❤️"',
  '💌 "ඔයා මගේ හිතේ හැමදාම ඉන්නවා."',
  '💞 "Love is not finding someone to live with, it’s finding someone you can’t imagine living without."',
  '🥺 "ඔයාට විතරයි මගේ හදවත අයිති."',
];
function loveLetterText(toName = 'ඔයාට') {
  return `💌 *ආදරණීය ලිපියක්* 💌
╭───────────────────⭓
│ 🥰 *${toName}*
│
│ ඔයාට කියන්න ඕන දේවල්
│ ගොඩක් තියෙනවා... ඒත්
│ වචන මදි වෙනවා. ❤️
│
│ ඔයාගේ හිනාව මගේ
│ හදවතට හරිම ලස්සනයි. 🌸
│ ඔයා ලඟ ඉන්නකොට
│ මට හැමදේම අමතක වෙනවා. 💞
│
│ 🌹 *I Love You Forever* 🌹
╰───────────────────⭓

${LOVE_HARD_STRING}
> 💘 _Forever & Always_`;
}
function loveMeter(name1 = 'You', name2 = 'Partner') {
  const seed = (name1 + name2).length * 7 + 13;
  const percent = Math.min(99, Math.max(75, (seed * 13) % 25 + 75));
  const filled = Math.round(percent / 10);
  const bar = '█'.repeat(filled) + '░'.repeat(10 - filled);
  return `💘 *LOVE METER* 💘
╭───────────────────⭓
│ 👤 *${clip(name1, 20)}*
│ 💗 *${clip(name2, 20)}*
│
│ 💯 *Match:* ${percent}%
│ [${bar}]
│
│ 💌 *Verdict:* ${
    percent >= 95 ? 'පට්ට Hard Love! 💖 මැච් 100% දෙවියන්ගේම ආදරය!'
      : percent >= 85 ? 'හරිම ලස්සන ආදරයක්! 🥰 Forever!'
        : 'හොඳ ආදරයක්! 💕 තව ටිකක් හදාගන්න!'
  }
╰───────────────────⭓

${LOVE_HARD_STRING}`;
}
const HEART_ART = `  ♥♥♥♥♥♥     ♥♥♥♥♥♥
♥♥♥♥♥♥♥♥♥ ♥♥♥♥♥♥♥♥♥
♥♥♥♥♥♥♥♥♥♥♥♥♥♥♥♥♥♥♥
 ♥♥♥♥♥♥♥♥♥♥♥♥♥♥♥♥♥
  ♥♥♥♥♥♥♥♥♥♥♥♥♥♥♥
   ♥♥♥♥♥♥♥♥♥♥♥♥♥
    ♥♥♥♥♥♥♥♥♥♥♥
     ♥♥♥♥♥♥♥♥♥
      ♥♥♥♥♥♥♥
       ♥♥♥♥♥
        ♥♥♥
         ♥

💘 *I LOVE YOU* 💘`;

async function cmdLove(ctx, chat, msg, args) {
  const pick = args.join(' ').trim();
  const edit = pick
    ? `╭───────────────⭓\n│ 🌹 *To:* ${clip(pick, 30)}\n│\n│ 💖 "ඔයා මගේ ජීවිතේ\n│  ලස්සනම කොටස." 🥰\n│\n│ ${LOVE_HARD_STRING}\n╰───────────────⭓\n\n> 💘 *${botName(ctx)}*`
    : LOVE_EDITS[Math.floor(Math.random() * LOVE_EDITS.length)];
  await sendRich(ctx, chat, logoContent(), `${edit}${foot(ctx)}`, msg);
  await ctx.sock.sendMessage(chat, { react: { text: '❤️', key: msg.key } }).catch(() => {});
}
async function cmdLoveQuote(ctx, chat, msg) {
  const q = LOVE_QUOTES[Math.floor(Math.random() * LOVE_QUOTES.length)];
  await sendRich(ctx, chat, logoContent(), `💖 *ROMANTIC QUOTE*\n\n${q}\n\n${LOVE_HARD_STRING}${foot(ctx)}`, msg);
  await ctx.sock.sendMessage(chat, { react: { text: '💌', key: msg.key } }).catch(() => {});
}
async function cmdLoveLetter(ctx, chat, msg, args) {
  const to = args.join(' ').trim() || 'ආදරණීය ඔයාට';
  await sendRich(ctx, chat, logoContent(), `${loveLetterText(to)}${foot(ctx)}`, msg);
  await ctx.sock.sendMessage(chat, { react: { text: '💌', key: msg.key } }).catch(() => {});
}
async function cmdLoveMeter(ctx, chat, msg, args) {
  let a = 'You', b = 'Partner';
  const raw = args.join(' ').trim();
  if (raw.includes('&')) { const parts = raw.split('&').map(s => s.trim()).filter(Boolean); a = parts[0] || a; b = parts[1] || b; }
  else if (raw) { a = msg.pushName || 'You'; b = raw; }
  else { a = msg.pushName || 'You'; b = 'My Love ❤️'; }
  await sendRich(ctx, chat, logoContent(), `${loveMeter(a, b)}${foot(ctx)}`, msg);
  await ctx.sock.sendMessage(chat, { react: { text: '💘', key: msg.key } }).catch(() => {});
}
async function cmdHeartArt(ctx, chat, msg) {
  await sendRich(ctx, chat, logoContent(), `${HEART_ART}\n\n${LOVE_HARD_STRING}${foot(ctx)}`, msg);
  await ctx.sock.sendMessage(chat, { react: { text: '❤️', key: msg.key } }).catch(() => {});
}
// .I-love-you  -> burst + auto love react ON for this chat (owner)
async function cmdILoveYou(ctx, chat, msg, args) {
  const { sock } = ctx;
  const partnerName = args.join(' ').trim() || msg.pushName || 'My Love';
  if (!ctx.loveReact) ctx.loveReact = new Map();
  ctx.loveReact.set(chat, { active: true, since: Date.now(), partnerName, emojis: LOVE_HARD_15, count: 0 });
  const hardText = `╭━━━〔 💘 *I LOVE YOU* 💘 〕━━━╮
┃ ❤️ *To:* ${clip(partnerName, 25)}
┃
┃ 💖 ඔයා මගේ ලෝකේම
┃    ලස්සනම කෙනා! 🥰
┃
┃ 💘 *Auto Love React:* ✅ ON
┃ 📡 එහා පැත්තෙන් දාන හැම
┃    message එකකටම hard react
┃    යනවා! 🔥
┃
┃ ${LOVE_HARD_STRING}
╰━━━━━━━━━━━━━━━━━━━━━╯

> 💞 *අවසන් කරන්න:* \`${PREFIX}loveoff\``;
  await sendRich(ctx, chat, logoContent(), `${hardText}${foot(ctx)}`, msg);
  await sock.sendMessage(chat, { react: { text: '❤️', key: msg.key } }).catch(() => {});
  await sock.sendMessage(chat, {
    text: `${LOVE_HARD_15.slice(0, 5).join(' ')}\n${LOVE_HARD_15.slice(5, 10).join(' ')}\n${LOVE_HARD_15.slice(10).join(' ')}\n\n💘 *HARD LOVE ACTIVATED* 💘`,
  }).catch(() => {});
}
async function cmdLoveOff(ctx, chat, msg) {
  const { sock } = ctx;
  if (ctx.loveReact) ctx.loveReact.delete(chat);
  await sock.sendMessage(chat, { react: { text: '💔', key: msg.key } }).catch(() => {});
  return sock.sendMessage(chat, { text: `💔 *Auto Love React OFF*\n\n_ආයෙත් ON කරන්න:_ \`${PREFIX}I-love-you\`${foot(ctx)}` }, { quoted: msg });
}
// runs for EVERY incoming message of a chat where .I-love-you is ON
async function loveAutoReact(ctx, chat, msg) {
  const state = ctx.loveReact?.get(chat);
  if (!state?.active || msg.key.fromMe || !msg.message) return;
  const inner = unwrap(msg.message);
  if (inner.protocolMessage || inner.reactionMessage || inner.senderKeyDistributionMessage) return;
  const emoji = state.emojis[Math.floor(Math.random() * state.emojis.length)];
  await ctx.sock.sendMessage(chat, { react: { text: emoji, key: msg.key } }).catch(() => {});
  state.count = (state.count || 0) + 1;
  if (state.count % 3 === 0) {
    await ctx.sock.sendMessage(chat, { text: `💘 *${clip(state.partnerName || 'Love', 20)}* 💘\n${LOVE_HARD_STRING}`, noFoot: true }).catch(() => {});
  }
}

// ============================================================
//  ⏰ SCHEDULE COMMANDS (text + photo + video + audio)   .schedule .schedules .unschedule  (owner)
// ============================================================
const SCHED_FILE = n => path.join(SESS_DIR, `session_${n}`, 'schedules.json');
const SCHED_MEDIA_DIR = n => path.join(SESS_DIR, `session_${n}`, 'scheduled_media');
function colomboParts(ts = Date.now()) {
  const c = new Date(ts + 5.5 * 3600000);
  return { Y: c.getUTCFullYear(), M: c.getUTCMonth(), D: c.getUTCDate(), h: c.getUTCHours(), mi: c.getUTCMinutes() };
}
const fromColombo = (y, mo, d, h, mi) => new Date(Date.UTC(y, mo, d, h, mi, 0) - 5.5 * 3600000);
function parseScheduleTime(str) {
  str = String(str || '').trim();
  if (!str) return null;
  const now = Date.now();
  const nowC = colomboParts(now);
  const rel = str.match(/^(\d+)\s*([smhdw])$/i);
  if (rel) {
    const ms = { s: 1000, m: 60000, h: 3600000, d: 86400000, w: 604800000 }[rel[2].toLowerCase()];
    return new Date(now + parseInt(rel[1], 10) * ms);
  }
  const relDay = str.match(/^(\d+)\s*d\s+(\d{1,2}):(\d{2})$/i);   // "1d 14:30" = tomorrow 14:30
  if (relDay) {
    const [, n, h, mi] = relDay.map(Number);
    if (h > 23 || mi > 59) return null;
    return fromColombo(nowC.Y, nowC.M, nowC.D + n, h, mi);
  }
  let m = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})[ T]+(\d{1,2}):(\d{2})$/);
  if (m) {
    const [, Y, M, D, h, mi] = m.map(Number);
    if (M < 1 || M > 12 || D < 1 || D > 31 || h > 23 || mi > 59) return null;
    return fromColombo(Y, M - 1, D, h, mi);
  }
  m = str.match(/^(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})$/);
  if (m) {
    const [, D, M, h, mi] = m.map(Number);
    if (M < 1 || M > 12 || D < 1 || D > 31 || h > 23 || mi > 59) return null;
    let d = fromColombo(nowC.Y, M - 1, D, h, mi);
    if (d.getTime() <= now) d = fromColombo(nowC.Y + 1, M - 1, D, h, mi);
    return d;
  }
  m = str.match(/^(\d{1,2})\s+(\d{1,2}):(\d{2})$/);
  if (m) {
    const [, D, h, mi] = m.map(Number);
    if (D < 1 || D > 31 || h > 23 || mi > 59) return null;
    let d = fromColombo(nowC.Y, nowC.M, D, h, mi);
    if (d.getTime() <= now) d = fromColombo(nowC.Y, nowC.M + 1, D, h, mi);
    return d;
  }
  m = str.match(/^(\d{1,2}):(\d{2})$/);
  if (m) {
    const [, h, mi] = m.map(Number);
    if (h > 23 || mi > 59) return null;
    let d = fromColombo(nowC.Y, nowC.M, nowC.D, h, mi);
    if (d.getTime() <= now) d = fromColombo(nowC.Y, nowC.M, nowC.D + 1, h, mi);
    return d;
  }
  return null;
}
function parseScheduleArgs(args) {
  const raw = args.join(' ').trim();
  if (!raw) return null;
  const commaParts = raw.split(',').map(s => s.trim()).filter(Boolean);
  if (commaParts.length >= 3) {
    let when = parseScheduleTime(`${commaParts[0]} ${commaParts[1]}`);
    if (!when) when = parseScheduleTime(commaParts[0]);
    return when ? { when, message: commaParts.slice(2).join(', ').trim() } : null;
  }
  if (commaParts.length === 2) {
    const when = parseScheduleTime(commaParts[0]);
    if (when) return { when, message: commaParts[1] };
    const w = commaParts[0].split(/\s+/);
    if (w.length >= 2) {
      const w2 = parseScheduleTime(w.slice(0, 2).join(' '));
      if (w2) return { when: w2, message: w.slice(2).join(' ') + ' ' + commaParts[1] };
    }
    return null;
  }
  const words = raw.split(/\s+/);
  if (words.length >= 3) { const when2 = parseScheduleTime(words.slice(0, 2).join(' ')); if (when2) return { when: when2, message: words.slice(2).join(' ') }; }
  if (words.length >= 2) { const when1 = parseScheduleTime(words[0]); if (when1) return { when: when1, message: words.slice(1).join(' ') }; }
  if (words.length === 1) { const when0 = parseScheduleTime(words[0]); if (when0) return { when: when0, message: '' }; }   // media + time only
  return null;
}
const schedCol = () => (mongoDb ? mongoDb.collection('schedules') : null);
const schedMediaCol = () => (mongoDb ? mongoDb.collection('schedule_media') : null);
const SCHED_MEDIA_MAX = 15 * 1024 * 1024;           // MongoDB documents are limited to 16 MB
async function loadSchedules(number) {
  const c = schedCol();
  if (c) { try { return (await c.findOne({ _id: number }))?.list || []; } catch { return []; } }
  try { return (await fs.readJson(SCHED_FILE(number))) || []; } catch { return []; }
}
async function saveSchedules(number, list) {
  const c = schedCol();
  if (c) return void (await c.updateOne({ _id: number }, { $set: { list, updated: new Date() } }, { upsert: true }));
  await fs.ensureDir(path.dirname(SCHED_FILE(number))); await fs.writeJson(SCHED_FILE(number), list);
}
async function dropScheduleMedia(s) {
  if (s.mediaKey) await schedMediaCol()?.deleteOne({ _id: s.mediaKey }).catch(() => {});
  if (s.mediaPath) await fs.remove(s.mediaPath).catch(() => {});
}

async function cmdSchedule(ctx, chat, msg, args) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  const P = PREFIX;
  if (!args.length) {
    return say(`⏰ *SCHEDULE*

*📝 Text:*
${P}schedule <time> <message>
${P}schedule <day> , <time> , <message>

*🖼️ Media (reply to photo/video/audio):*
Reply to media + ${P}schedule <time> [caption]

*⏱️ Time formats (Sri Lanka time):*
• 30s / 5m / 2h / 1d / 1w
• 14:30  _(today/tomorrow)_
• 25 08:00  _(25th this/next month)_
• 25/12 08:00  _(Dec 25, 8am)_
• 2026-12-31 23:59

*📋 Examples:*
${P}schedule 5m Good morning!
${P}schedule 25/12 , 08:00 , Merry Xmas
${P}schedule 1d 14:30 , Happy birthday!
_(reply to a photo)_ ${P}schedule 2h

*📜 Manage:*
${P}schedules — list pending
${P}unschedule <id> — cancel`);
  }
  const parsed = parseScheduleArgs(args);
  if (!parsed) return say(`❌ *Time එක තේරුම් ගන්න බැරි වුනා!*\n\n*උදා:*\n\`${P}schedule 5m Hello\`\n\`${P}schedule 25/12 , 08:00 , Xmas\``);
  const { when, message } = parsed;
  if (when.getTime() < Date.now() + 10000) return say('❌ *Time එක අනාගතයේ තියෙන්න ඕන (අඩුම තරමේ තත්පර 10ක්).*');

  const p = parseMsg(msg);
  let mediaType = null, mediaBuf = null, mediaMime = null;
  if (p.quoted || p.stanzaId) {
    const q = unwrap(p.quoted || {});
    let mk = null;
    if (q.imageMessage) { mk = 'image'; mediaMime = q.imageMessage.mimetype || 'image/jpeg'; }
    else if (q.videoMessage) { mk = 'video'; mediaMime = q.videoMessage.mimetype || 'video/mp4'; }
    else if (q.audioMessage) { mk = 'audio'; mediaMime = q.audioMessage.mimetype || 'audio/mpeg'; }
    if (mk) {
      try {
        const hit = findCached(ctx, p.stanzaId, chat);
        const srcMsg = hit?.msg || { key: { remoteJid: chat, id: p.stanzaId, participant: p.ctx?.participant, fromMe: false }, message: p.quoted };
        await say(`📥 *${mk} save කරමින්...*`);
        mediaBuf = await downloadMediaMessage(srcMsg, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
        if (mediaBuf?.length) mediaType = mk; else mediaBuf = null;
      } catch (e) { console.error('schedule media download failed:', e?.message); mediaBuf = null; }
    }
  }
  if (!message && !mediaType) return say('❌ *Message එකක් හෝ media එකක් (reply) ඕන!*');

  const id = 'S' + Date.now().toString().slice(-8);
  const schedules = await loadSchedules(ctx.number);
  let mediaPath = null, mediaKey = null;
  if (mediaType && mediaBuf) {
    if (schedMediaCol()) {
      if (mediaBuf.length > SCHED_MEDIA_MAX) return say('❌ *Media file eka loku wadi (max 15 MB).* Podi ekak reply karanna.');
      mediaKey = `${ctx.number}:${id}`;
      await schedMediaCol().updateOne({ _id: mediaKey }, { $set: { number: ctx.number, id, data: mediaBuf, created: new Date() } }, { upsert: true });
    } else {
      const ext = mediaType === 'image' ? 'jpg' : mediaType === 'video' ? 'mp4' : 'mp3';
      await fs.ensureDir(SCHED_MEDIA_DIR(ctx.number));
      mediaPath = path.join(SCHED_MEDIA_DIR(ctx.number), `${id}.${ext}`);
      await fs.writeFile(mediaPath, mediaBuf);
    }
  }
  schedules.push({ id, when: when.toISOString(), chat, text: message || '', mediaType, mediaMime, mediaPath, mediaKey, created: new Date().toISOString(), status: 'pending' });
  await saveSchedules(ctx.number, schedules);

  const slTime = when.toLocaleString('en-GB', { timeZone: 'Asia/Colombo', hour12: false });
  const diff = Math.max(0, Math.round((when - Date.now()) / 1000));
  const diffStr = diff < 60 ? `${diff}s` : diff < 3600 ? `${Math.floor(diff / 60)}m` : diff < 86400 ? `${Math.floor(diff / 3600)}h ${Math.floor((diff % 3600) / 60)}m` : `${Math.floor(diff / 86400)}d ${Math.floor((diff % 86400) / 3600)}h`;
  return say(`✅ *SCHEDULED*

📌 *ID:* \`${id}\`
⏰ *When:* ${slTime} (SL)
⏳ *In:* ${diffStr}
💬 *Message:* ${message ? clip(message, 80) : '_(no caption)_'}${mediaType ? `\n📎 *Media:* ${mediaType}` : ''}

❌ Cancel: \`${PREFIX}unschedule ${id}\``);
}
async function cmdSchedules(ctx, chat, msg) {
  const { sock } = ctx;
  const schedules = await loadSchedules(ctx.number);
  const pending = schedules.filter(s => s.status === 'pending').sort((a, b) => new Date(a.when) - new Date(b.when));
  if (!pending.length) return sock.sendMessage(chat, { text: `📭 *No pending schedules.*${foot(ctx)}` }, { quoted: msg });
  let t = `⏰ *PENDING SCHEDULES (${pending.length})*\n\n`;
  pending.slice(0, 15).forEach(s => {
    const when = new Date(s.when).toLocaleString('en-GB', { timeZone: 'Asia/Colombo', hour12: false });
    t += `*${s.id}*\n   ⏰ ${when}\n`;
    if (s.mediaType) t += `   📎 ${s.mediaType}\n`;
    if (s.text) t += `   💬 ${clip(s.text, 50)}\n`;
    t += '\n';
  });
  if (pending.length > 15) t += `_...tawath ${pending.length - 15}k pending_\n\n`;
  t += `❌ Cancel: \`${PREFIX}unschedule <id>\`${foot(ctx)}`;
  return sock.sendMessage(chat, { text: t }, { quoted: msg });
}
async function cmdUnschedule(ctx, chat, msg, args) {
  const { sock } = ctx;
  const id = (args[0] || '').trim().toUpperCase();
  if (!id) return sock.sendMessage(chat, { text: `❌ *Usage:* ${PREFIX}unschedule <id>` }, { quoted: msg });
  const schedules = await loadSchedules(ctx.number);
  const idx = schedules.findIndex(s => s.id.toUpperCase() === id);
  if (idx < 0) return sock.sendMessage(chat, { text: `❌ *Schedule \`${id}\` හමු නොවීය.*${foot(ctx)}` }, { quoted: msg });
  const removed = schedules.splice(idx, 1)[0];
  await saveSchedules(ctx.number, schedules);
  await dropScheduleMedia(removed);
  return sock.sendMessage(chat, { text: `✅ *\`${id}\` cancel කරලා.*${foot(ctx)}` }, { quoted: msg });
}
function stopScheduleRunner(ctx) { if (ctx?._schedTimer) { clearInterval(ctx._schedTimer); ctx._schedTimer = null; } }
function startScheduleRunner(ctx) {
  stopScheduleRunner(ctx);
  const check = async () => {
    if (!ctx.open || !ctx.sock || ctx._schedBusy) return;
    ctx._schedBusy = true;
    try {
      const schedules = await loadSchedules(ctx.number);
      const due = schedules.filter(s => s.status === 'pending' && new Date(s.when).getTime() <= Date.now());
      for (const s of due) {
        try {
          const chat = s.chat;
          let buf = null;
          if (s.mediaType && s.mediaKey) { const md = await schedMediaCol()?.findOne({ _id: s.mediaKey }); if (md?.data) buf = Buffer.from(md.data.buffer || md.data); }
          else if (s.mediaType && s.mediaPath && await fs.pathExists(s.mediaPath)) buf = await fs.readFile(s.mediaPath);
          if (buf) {
            if (s.mediaType === 'image') await ctx.sock.sendMessage(chat, { image: buf, caption: s.text || '', mimetype: s.mediaMime, noFoot: true });
            else if (s.mediaType === 'video') await ctx.sock.sendMessage(chat, { video: buf, caption: s.text || '', mimetype: s.mediaMime, noFoot: true });
            else if (s.mediaType === 'audio') {
              await ctx.sock.sendMessage(chat, { audio: buf, mimetype: s.mediaMime, ptt: false });
              if (s.text) await ctx.sock.sendMessage(chat, { text: s.text, noFoot: true });
            }
          } else if (s.text) await ctx.sock.sendMessage(chat, { text: s.text, noFoot: true });
          s.status = 'sent'; s.sentAt = new Date().toISOString();
          console.log(`[${ctx.number}] ⏰ Schedule ${s.id} sent`);
        } catch (e) {
          console.error(`[${ctx.number}] schedule ${s.id} failed:`, e?.message);
          s.status = 'failed'; s.error = e?.message;
        }
        await dropScheduleMedia(s);
      }
      if (due.length) {
        const kept = schedules.filter(s => s.status === 'pending' || Date.now() - new Date(s.sentAt || s.when).getTime() < 24 * 3600 * 1000);
        await saveSchedules(ctx.number, kept);
      }
    } catch { /* silent */ } finally { ctx._schedBusy = false; }
  };
  ctx._schedTimer = setInterval(check, 20000);
  ctx._schedTimer.unref?.();
  setTimeout(check, 3000);
}

// ------------------------------------------------------------
//  🎬 HELASUB  .hela <name>     (search -> info -> quality -> file)
//  🎌 ANIME    .anime <name>    (search -> episodes -> file)
//  endpoints: /v1/helasub/{search,info,dl}  /v1/anime/{search,info,dl}
// ------------------------------------------------------------
const shaggyGet = async (p, params, timeout = 30000, key = SHAGGY_KEY) => {
  let r;
  try { r = await web.get(`${SHAGGY_PROXY}${p}`, { params: { ...params, api_key: key }, timeout }); }
  catch (e) { throw new Error(e.response?.data?.message || e.response?.data?.error || (e.code === 'ECONNABORTED' ? 'API timeout - try again' : e.message)); }
  if (r.data?.status === false) throw new Error(r.data.message || r.data.error || 'API error');
  return r.data;
};
// anime + cartoons: the dedicated media key first, the main key as a fallback - whichever the API accepts wins
const shaggyMedia = async (p, params, timeout = 30000) => {
  let last;
  for (const k of [...new Set([MEDIA_KEY, SHAGGY_KEY].filter(Boolean))]) {
    try { return await shaggyGet(p, params, timeout, k); } catch (e) { last = e; }
  }
  throw last;
};
const extOf = (name, fallback) => (String(name || '').match(/\.([a-z0-9]{2,4})$/i) || [])[1]?.toLowerCase() || fallback;

async function cmdHela(ctx, chat, msg, q) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  if (!q) return say(L(ctx, 'hela_usage', { p: PREFIX }));
  await sock.sendMessage(chat, { react: { text: '🔍', key: msg.key } }).catch(() => {});
  try {
    const d = await cached(`hela:s:${q.toLowerCase()}`, 10 * 60 * 1000, () => shaggyGet('/v1/helasub/search', { q, page: 1 }));
    const results = (d.results || []).filter(x => x?.url && x?.title).slice(0, 12);
    if (!results.length) return say(L(ctx, 'no_results', { q }));
    let t = `${L(ctx, 'hela_title')}\n📋 « ${clip(q, 40)} »\n\n`;
    results.forEach((it, i) => { t += `*${pad(i + 1)}* ➜ ${clip(it.title, 55)}${it.language ? `\n      🗣️ ${it.language}` : ''}\n`; });
    t += `\n${L(ctx, 'reply_number')}${foot(ctx)}`;
    const sent = await sendRich(ctx, chat, results[0].poster || logoContent(), t, msg);
    addWait(ctx, chat, sent.key.id, 'hela_search', { results });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await say(L(ctx, 'error', { e: clip(e.message, 150) }));
  }
}

async function handleHela(ctx, chat, msg, w, idx) {
  const { sock } = ctx;
  const quoted = msg;
  const list = w.stage === 'hela_search' ? w.data.results : w.data.info.downloads;
  if (!(idx >= 0 && idx < list.length)) return sock.sendMessage(chat, { text: L(ctx, 'pick_range', { n: list.length }) }, { quoted });
  await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
  try {
    if (w.stage === 'hela_search') {
      const it = list[idx];
      const d = await cached(`hela:i:${it.url}`, 15 * 60 * 1000, () => shaggyGet('/v1/helasub/info', { url: it.url }));
      const r = d.result || d;
      const downloads = (r.downloads || []).filter(x => x?.quality);
      if (!downloads.length) throw new Error('Download links hamu une naha.');
      const info = { url: it.url, title: r.title || it.title, poster: r.poster || it.poster, downloads };
      let t = `🎬 *${info.title}*\n`;
      if (r.rating || r.imdb) t += `⭐ *TMDB:* ${r.rating || '-'}  •  *IMDb:* ${r.imdb || '-'}\n`;
      if (r.language) t += `🗣️ *Lang:* ${r.language}\n`;
      if (r.duration) t += `⏳ *Duration:* ${r.duration}\n`;
      if (Array.isArray(r.genres) && r.genres.length) t += `🎭 *Genres:* ${r.genres.join(', ')}\n`;
      t += `\n${L(ctx, 'hela_options')}\n`;
      downloads.forEach((x, i) => { t += `*${pad(i + 1)}* ➜ ${x.type === 'subtitle' ? '💬' : '📥'} ${x.quality}  💾 ${x.size || 'N/A'}\n`; });
      t += `\n${L(ctx, 'reply_number')}${foot(ctx)}`;
      const sent = await sendRich(ctx, chat, info.poster || logoContent(), t, quoted);
      return addWait(ctx, chat, sent.key.id, 'hela_download', { info });
    }
    const { info } = w.data, x = list[idx];
    let r;
    try { r = await shaggyGet('/v1/helasub/dl', { url: info.url, quality: x.quality }, 60000); }
    catch { r = await shaggyGet('/v1/helasub/dl', { url: info.url, index: idx }, 60000); }   // e.g. subtitle option
    const link = r.proxy_url || r.download_url || r.direct_url;
    if (!link) throw new Error('Download link eka hamu une naha.');
    const ext = extOf(r.filename, x.type === 'subtitle' ? 'zip' : 'mkv');
    return sendFile(ctx, chat, quoted, {
      title: info.title, site: 'HelaSub', poster: info.poster,
      file: {
        ext, mime: r.content_type || MIMES[ext] || 'application/octet-stream', name: r.filename || `${safeName(info.title)}.${ext}`,
        caption: real => `🎬 *${info.title}*\n🎞️ *Quality:* ${x.quality}\n📊 *Size:* ${r.size_bytes ? fmtBytes(r.size_bytes) : fmtBytes(real)}\n🗿 *Source:* HelaSub${movieFoot(ctx)}`,
      },
    }, { link, quality: x.quality, tag: '' });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await sock.sendMessage(chat, { text: `${L(ctx, 'error', { e: clip(e.message, 200) })}${foot(ctx)}` }, { quoted });
  }
}

async function cmdAnime(ctx, chat, msg, q) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  if (!q) return say(L(ctx, 'anime_usage', { p: PREFIX }));
  await sock.sendMessage(chat, { react: { text: '🔍', key: msg.key } }).catch(() => {});
  try {
    const d = await cached(`anime:s:${q.toLowerCase()}`, 10 * 60 * 1000, () => shaggyMedia('/v1/anime/search', { q }));
    const results = (d.results || []).filter(x => x?.url && x?.title).slice(0, 12);
    if (!results.length) return say(L(ctx, 'no_results', { q }));
    let t = `${L(ctx, 'anime_title')}\n📋 « ${clip(q, 40)} »\n\n`;
    results.forEach((it, i) => { t += `*${pad(i + 1)}* ➜ ${clip(it.title, 55)}\n`; });
    t += `\n${L(ctx, 'reply_number')}${foot(ctx)}`;
    const sent = await sendRich(ctx, chat, results[0].poster || logoContent(), t, msg);
    addWait(ctx, chat, sent.key.id, 'anime_search', { results });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await say(L(ctx, 'error', { e: clip(e.message, 150) }));
  }
}

async function handleAnime(ctx, chat, msg, w, idx) {
  const { sock } = ctx;
  const quoted = msg;
  const list = w.stage === 'anime_search' ? w.data.results : w.data.info.episodes;
  if (!(idx >= 0 && idx < list.length)) return sock.sendMessage(chat, { text: L(ctx, 'pick_range', { n: list.length }) }, { quoted });
  await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
  try {
    if (w.stage === 'anime_search') {
      const it = list[idx];
      const d = await cached(`anime:i:${it.url}`, 15 * 60 * 1000, () => shaggyMedia('/v1/anime/info', { url: it.url }));
      const r = d.data || d;
      const seen = new Set();
      const episodes = (r.episodes || []).filter(e => e?.episode != null && !seen.has(e.episode) && seen.add(e.episode)).sort((a, b) => a.episode - b.episode);
      if (!episodes.length) throw new Error('Episodes hamu une naha.');
      const info = { url: it.url, title: r.title || it.title, poster: r.poster || it.poster, episodes };
      let t = `🎌 *${info.title}*\n`;
      if (r.title_japanese) t += `🈶 _${clip(r.title_japanese, 60)}_\n`;
      if (r.year || r.score) t += `📅 ${r.year || '-'}  •  ⭐ ${r.score || '-'}\n`;
      if (Array.isArray(r.tags) && r.tags.length) t += `🏷️ ${r.tags.slice(0, 6).join(', ')}\n`;
      if (r.description) t += `\n📖 _${clip(r.description, 280)}_\n`;
      t += `\n${L(ctx, 'anime_eps')} (${episodes.length})\n`;
      episodes.slice(0, 120).forEach((e, i) => { t += `*${pad(i + 1)}* ➜ Episode ${e.episode}\n`; });
      t += `\n${L(ctx, 'reply_number')}${foot(ctx)}`;
      const sent = await sendRich(ctx, chat, info.poster || logoContent(), t, quoted);
      return addWait(ctx, chat, sent.key.id, 'anime_episode', { info });
    }
    const { info } = w.data, ep = list[idx];
    const r = (await shaggyMedia('/v1/anime/dl', { url: info.url, ep: ep.episode }, 60000)).data;
    const cands = [...new Set([r?.download_url, r?.stream_url, ...(r?.stream_urls || [])].filter(Boolean))];
    if (!cands.length) throw new Error('Download link eka hamu une naha.');
    let link = cands[0];                                             // the first link that really answers as a video wins
    for (const c of cands) { const pr = await probeAny(c).catch(() => null); if (pr?.probe && !pr.probe.html) { link = c; break; } }
    return sendFile(ctx, chat, quoted, {
      title: `${info.title} EP${ep.episode}`, site: 'AnimeHeaven', poster: info.poster,
      file: {
        ext: 'mp4', mime: 'video/mp4', name: `${safeName(info.title)}_EP${ep.episode}.mp4`,
        caption: real => `🎌 *${info.title}*\n📺 *Episode:* ${ep.episode}\n📊 *Size:* ${fmtBytes(real)}${movieFoot(ctx)}`,
      },
    }, { link, quality: `EP${ep.episode}`, tag: '' });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await sock.sendMessage(chat, { text: `${L(ctx, 'error', { e: clip(e.message, 200) })}${foot(ctx)}` }, { quoted });
  }
}


// ------------------------------------------------------------
//  ✈️ TELEGRAM  .tg <https://t.me/channel/123>   (public post -> file)
//  endpoint: /v1/telegram/dl?url=
// ------------------------------------------------------------
async function cmdTg(ctx, chat, msg, q) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  const url = (String(q || '').match(/https?:\/\/t\.me\/[^\s]+/i) || [])[0];
  if (!url) return say(`❌ *Usage:* ${PREFIX}tg <telegram post link>\n\n📝 *Example:*\n${PREFIX}tg https://t.me/dinkamovieslk/198`);
  await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
  try {
    const d = await shaggyMedia('/v1/telegram/dl', { url }, 60000);
    const r = d.result || d.data || {};
    const media = (r.media || []).filter(m => m?.url);
    const poster = media.find(m => m.kind === 'poster')?.url || '';
    const dlLink = media.find(m => m.kind && m.kind !== 'poster')?.url || r.downloadLink || '';
    if (!dlLink) throw new Error('Link eka hamu unee naha.');
    // Telegram's public preview often gives only the poster of a movie post - the real file is not public
    const expected = String(r.details?.postExcerpt || r.details?.channelBio || '').match(/[\w.\-@ ()\[\]]+\.(mkv|mp4|avi|webm|zip|rar|apk|mp3|pdf)\b/i)?.[0];
    const gotExt = extOf(r.fileName, '') || media[0]?.ext || '';
    const onlyPoster = !media.some(m => m.kind && m.kind !== 'poster') && /^(jpe?g|png|webp)$/i.test(gotExt);
    if (expected && onlyPoster) {
      await sock.sendMessage(chat, { react: { text: '⚠️', key: msg.key } }).catch(() => {});
      return say(`⚠️ *Telegram file eka download karanna beri una*\n\n📁 *File:* ${clip(expected, 70)}\n📢 *Channel:* ${r.channel || '-'}\n\n_Public preview eken kiyanne poster eka witharai (image eka) hamu unee. File eka private / bot walata witharai._\n💡 Telegram app eken download karanna, nattam wena movie site ekak (.cz .tmb .hf) try karanna.`);
    }
    const ext = extOf(expected || r.fileName, gotExt || 'bin');
    return sendFile(ctx, chat, msg, {
      title: clip(expected || r.fileName || 'Telegram file', 60), site: 'Telegram', poster,
      file: { ext, mime: MIMES[ext] || (/^(jpe?g|png|webp)$/.test(ext) ? `image/${ext === 'jpg' ? 'jpeg' : ext}` : 'application/octet-stream'), name: expected || r.fileName || `telegram_${r.postId || Date.now()}.${ext}`,
        caption: real => `✈️ *${expected || r.fileName || 'Telegram file'}*\n📢 *Channel:* ${r.channel || '-'}\n📊 *Size:* ${fmtBytes(real)}\n🗿 *Source:* Telegram${movieFoot(ctx)}` },
    }, { link: dlLink, quality: '', tag: '' });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await say(L(ctx, 'error', { e: clip(e.message, 150) }));
  }
}

// ------------------------------------------------------------
//  🎞️ NETHMV  .nethmv <name>   (NethMV vault: search -> pick -> file)
//  endpoints: GET /search?q=&limit=   GET /files/:id     header: x-api-key
// ------------------------------------------------------------
const nmvGet = async (p, params, timeout = 25000) => {
  try { return (await web.get(`${NETHMV_BASE}${p}`, { params, headers: { 'x-api-key': NETHMV_KEY }, timeout })).data; }
  catch (e) {
    const st = e.response?.status;
    throw new Error(st === 401 ? 'NethMV API key invalid' : st === 403 ? 'NethMV API key revoked' : st === 429 ? 'NethMV rate limit - wait a minute and try again'
      : st === 404 ? 'File not found in the vault' : (e.response?.data?.error || e.response?.data?.message || (e.code === 'ECONNABORTED' ? 'NethMV timeout - try again' : e.message)));
  }
};
const nmvIcon = f => ({ video: '🎬', audio: '🎵', image: '🖼️', document: '📄' }[f?.type] || '📁');

async function cmdNethmv(ctx, chat, msg, q) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  await sock.sendMessage(chat, { react: { text: '🔍', key: msg.key } }).catch(() => {});
  try {
    const d = await nmvGet('/search', q ? { q, limit: 10 } : { limit: 10 });           // no name = the newest files in the vault
    const files = (d?.files || []).filter(f => f?.id && f?.name).slice(0, 10);
    if (!files.length) return say(q ? `❌ *NethMV ekeh me nam eken kisima file ekak nane:* ${clip(q, 40)}` : '❌ NethMV vault eka hisi.');
    let t = `🎞️ *NETHMV VAULT*\n${q ? `📋 « ${clip(q, 40)} »` : '🆕 Latest files'}\n\n`;
    files.forEach((f, i) => { t += `*${pad(i + 1)}* ➜ ${nmvIcon(f)} ${clip(f.name, 50)}\n      💾 ${f.size_bytes ? fmtBytes(f.size_bytes) : 'N/A'}${f.type ? ` • ${String(f.type).toUpperCase()}` : ''}\n`; });
    t += `\n${L(ctx, 'reply_number')}${foot(ctx)}`;
    const sent = await sendRich(ctx, chat, logoContent(), t, msg);
    addWait(ctx, chat, sent.key.id, 'nethmv_search', { files });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await say(L(ctx, 'error', { e: clip(e.message, 150) }));
  }
}

async function handleNethmv(ctx, chat, msg, w, idx) {
  const { sock } = ctx;
  const quoted = msg;
  const list = w.data.files;
  if (!(idx >= 0 && idx < list.length)) return sock.sendMessage(chat, { text: L(ctx, 'pick_range', { n: list.length }) }, { quoted });
  await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
  try {
    const f = list[idx];
    let link = '';                                                    // the signed links of a search are valid for 1 hour only -> ask for fresh ones
    try { const fr = await nmvGet(`/files/${encodeURIComponent(f.id)}`); const x = fr?.file || fr?.data || fr || {}; link = x.download_url || x.stream_url || ''; } catch { /* use the search links */ }
    if (!link) link = f.download_url || f.stream_url || '';
    if (!link) throw new Error('Download link eka hamu une naha.');
    const ext = extOf(f.filename, f.type === 'audio' ? 'mp3' : f.type === 'video' ? 'mp4' : 'bin');
    return sendFile(ctx, chat, quoted, {
      title: f.name, site: 'NethMV',
      file: {
        ext, mime: f.mime_type || MIMES[ext] || 'application/octet-stream', name: f.filename || `${safeName(f.name)}.${ext}`,
        caption: real => `${nmvIcon(f)} *${f.name}*${f.description ? `\n📝 _${clip(f.description, 120)}_` : ''}\n📊 *Size:* ${fmtBytes(f.size_bytes || real)}\n🗿 *Source:* NethMV${movieFoot(ctx)}`,
      },
    }, { link, quality: '', tag: '' });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await sock.sendMessage(chat, { text: `${L(ctx, 'error', { e: clip(e.message, 200) })}${foot(ctx)}` }, { quoted });
  }
}

// ------------------------------------------------------------
//  .pair <number>  - pairing code from inside WhatsApp (same flow as the web page)
// ------------------------------------------------------------
const pairHits = new Map();
async function requestPairCode(number) {
  const cur = sessions.get(number);
  if (cur?.open) throw new Error('This number is already connected to the bot.');
  if (cur) { try { cur.sock.ev.removeAllListeners(); cur.sock.end?.(undefined); } catch { /* ignore */ } sessions.delete(number); }
  if (await sessionRegistered(number)) throw new Error('This number is already paired - the bot is reconnecting. Wait a minute.');
  await sessionRemove(number);                                      // stale never-registered session -> start clean
  return new Promise((resolve, reject) => {
    const fake = {                                                    // startBot() answers through an express-like res
      headersSent: false,
      json(o) { fake.headersSent = true; if (o?.code) resolve(o.code); else reject(new Error(o?.error || 'failed')); },
      status() { return { json: o => { fake.headersSent = true; reject(new Error(o?.error || 'Could not create a pairing code.')); } }; },
    };
    setTimeout(() => reject(new Error('Timeout - try again.')), 45000).unref?.();
    startBot(number, fake).catch(reject);
  });
}

async function cmdPair(ctx, chat, msg, args, isOwner, sender) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  const number = String(args.join('')).replace(/\D/g, '');
  if (!args.length) return say(`❌ *Usage:* ${PREFIX}pair <number>\n\n📝 *Example:*\n${PREFIX}pair 94771234567\n\n_Country code ekka, + nathuwa._`);
  if (number.length < 9 || number.length > 15) return say('❌ Valid WhatsApp number ekak denna (country code ekka). Eg: 94771234567');
  if (!isOwner) {                                                     // anti-abuse: 3 codes / 10 min per sender
    const now = Date.now(), who = numOf(sender);
    const arr = (pairHits.get(who) || []).filter(t => now - t < 10 * 60 * 1000);
    if (arr.length >= 3) return say('⏳ Godak request. Minutes kihipayak inna.');
    arr.push(now); pairHits.set(who, arr);
    if (pairHits.size > 2000) pairHits.clear();
  }
  await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
  try {
    const raw = await requestPairCode(number);
    const code = String(raw).replace(/[^A-Za-z0-9]/g, '').match(/.{1,4}/g)?.join('-') || raw;
    await sock.sendMessage(chat, { react: { text: '✅', key: msg.key } }).catch(() => {});
    await sock.sendMessage(chat, { text: `🔗 *PAIRING CODE*\n\n📱 *Number:* ${number}\n\n*1.* WhatsApp → ⋮ / Settings → *Linked Devices*\n*2.* *Link a device* → *Link with phone number instead*\n*3.* Pass me message eke code eka danna 👇\n\n⏳ _Poddak ikmanata expire wenawa._${foot(ctx)}` }, { quoted: msg });
    await sock.sendMessage(chat, { text: code });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await say(`❌ ${clip(e.message, 160)}`);
  }
}

// ------------------------------------------------------------
//  .sc <name>  (SinhalaCartoons: search -> movie / tv show -> download)
// ------------------------------------------------------------
// endpoints: /v1/cartoons/{search,info,tvshow,dl}   (key: SHAGGY_MEDIA_KEY)

async function cmdSC(ctx, chat, msg, q) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  if (!q) return say(`❌ *Usage:* ${PREFIX}sc <cartoon or movie name>\n\n📝 *Example:*\n${PREFIX}sc ben 10`);
  await sock.sendMessage(chat, { react: { text: '🔍', key: msg.key } }).catch(() => {});
  try {
    const res = await cached(`sc:s:${q.toLowerCase()}`, 10 * 60 * 1000, () => shaggyMedia('/v1/cartoons/search', { q }));
    const items = (res?.results || []).filter(i => i?.title && i?.url);
    if (!res?.status || !items.length) return say(`❌ *No results found for:* ${q}`);
    const show = items.slice(0, 10);
    let t = `🎬 *SINHALACARTOONS*\n📋 *Search:* « ${clip(q, 40)} »\n📊 *Results:* ${items.length} (first ${show.length})\n\n`;
    show.forEach((it, i) => {
      t += `*${pad(i + 1)}* ➜ ${clip(it.title, 50)}\n      ${it.type === 'movie' ? '🎬' : '📺'} ${String(it.type || '').toUpperCase()}${it.rating ? ` • ⭐ ${it.rating}` : ''}${it.quality ? ` • 💎 ${it.quality}` : ''}\n`;
    });
    t += `\n🔢 *Reply with a number*${foot(ctx)}`;
    const sent = await sendRich(ctx, chat, show[0].poster || logoContent(), t, msg);
    addWait(ctx, chat, sent.key.id, 'sc_search', { items: show });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await say(`❌ *API Error:* ${clip(e.message, 150)}`);
  }
}

async function scSendFile(ctx, chat, quoted, url, title, label) {
  const name = `MINU_${safeName(title).replace(/\s+/g, '_')}.mp4`;
  return sendFile(ctx, chat, quoted, {
    title, site: 'SinhalaCartoons',
    file: { ext: 'mp4', mime: 'video/mp4', name, caption: real => `✅ *Download Complete!*\n\n🎬 *${title}*\n🎥 Quality : HD\n💾 Size : ${fmtBytes(real)}` },
  }, { link: fixUrl(url), quality: 'HD', tag: '' });
}

async function handleSC(ctx, chat, msg, w, idx) {
  const { sock } = ctx;
  const quoted = msg;
  const bad = n => sock.sendMessage(chat, { text: `${L(ctx, 'pick_range', { n: n })}` }, { quoted });
  try {
    if (w.stage === 'sc_search') {
      const list = w.data.items;
      if (!(idx >= 0 && idx < list.length)) return bad(list.length);
      await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
      const item = list[idx];
      const res = await cached(`sc:i:${item.type}:${item.url}`, 15 * 60 * 1000, () => shaggyMedia(item.type === 'movie' ? '/v1/cartoons/info' : '/v1/cartoons/tvshow', { url: item.url }));
      if (!res?.data) throw new Error('Details API failed');
      const d = res.data, dt = d.details || {};
      const story = d.description ? `\n\n📝 _${clip(d.description, 150)}_` : '';
      if (d.type === 'movie') {
        const t = `🎬 *${d.title}*\n\n📅 *Year:* ${dt.year || 'N/A'}\n⭐ *IMDb:* ${dt.imdb_rating || 'N/A'}\n💎 *Quality:* ${dt.quality || 'N/A'}\n🎬 *Director:* ${dt.director || 'N/A'}${story}\n\n*01* ➜ 📥 Download Movie (MP4)\n\n🔢 *Reply with 1 to download*${foot(ctx)}`;
        const sent = await sendRich(ctx, chat, d.poster || logoContent(), t, quoted);
        return addWait(ctx, chat, sent.key.id, 'sc_movie', { d });
      }
      const total = d.episodes_count || d.episodes?.length || 0;
      const t = `📺 *${d.title}*\n\n📅 *Year:* ${dt.year || 'N/A'}\n⭐ *IMDb:* ${dt.imdb_rating || 'N/A'}\n📦 *Episodes:* ${total}${story}\n\n🔢 *Reply with the episode number (1 - ${total})*${foot(ctx)}`;
      const sent = await sendRich(ctx, chat, d.poster || logoContent(), t, quoted);
      return addWait(ctx, chat, sent.key.id, 'sc_ep', { d });
    }
    if (w.stage === 'sc_movie') {
      if (idx !== 0) return bad(1);
      const d = w.data.d;
      let url = '';
      try { const x = (await shaggyMedia('/v1/cartoons/dl', { url: d.url }, 45000)).data || {}; url = x.direct_url || (x.downloads || []).find(l => l.type === 'direct')?.url || x.stream_url || ''; } catch { /* fall back to the info page links */ }
      if (!url) url = ((d.downloads || []).find(l => l.type === 'direct') || (d.downloads || []).find(l => l.type === 'stream') || {}).url || d.stream_url || '';
      if (!url) throw new Error('Direct download link not found.');
      return scSendFile(ctx, chat, quoted, url, d.title, 'Movie');
    }
    if (w.stage === 'sc_ep') {
      const d = w.data.d, ep = idx + 1;
      const e = (d.episodes || []).find(x => Number(x.episode_number) === ep);
      if (!e) return sock.sendMessage(chat, { text: `❌ *Episode ${ep} not found.* Total: ${d.episodes_count || d.episodes?.length || 0}${foot(ctx)}` }, { quoted });
      const url = e.direct_url || e.stream_url || e.url;
      if (!url) throw new Error('Episode link not found.');
      return scSendFile(ctx, chat, quoted, url, `${d.title} - Ep ${ep}`, 'Episode');
    }
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await sock.sendMessage(chat, { text: `❌ *Error:* ${clip(e.message, 200)}${foot(ctx)}` }, { quoted });
  }
}

// ------------------------------------------------------------
//  .song <name>  (YouTube search -> pick -> MP3)
// ------------------------------------------------------------
async function cmdSong(ctx, chat, msg, q, opts = {}) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  if (!q) return say(`❌ *Usage:* ${PREFIX}song <song name or YouTube url>\n\n📝 *Example:*\n${PREFIX}song bowitiya mal\n${PREFIX}song https://youtu.be/q3QcfUL3O2c`);
  await sock.sendMessage(chat, { react: { text: '🔍', key: msg.key } }).catch(() => {});
  try {
    if (isYtUrl(q)) return await sendYtAudio(ctx, chat, msg, { url: q.trim() });
    const results = await ytSearch(q);
    if (!results.length) return say(`❌ *No songs found for:* ${q}`);
    if (opts.auto) return await sendYtAudio(ctx, chat, msg, results[0]);      // Minu AI: send the best match straight away
    let t = `🎵 *SONG SEARCH*\n📋 « ${clip(q, 40)} »\n\n`;
    results.forEach((v, i) => { t += `*${pad(i + 1)}* ➜ ${clip(v.title, 50)}\n      ⏱ ${v.duration || 'N/A'}${v.author ? ` • 👤 ${clip(v.author, 25)}` : ''}\n`; });
    t += `\n🔢 *Reply with a number*${foot(ctx)}`;
    const sent = await sendRich(ctx, chat, results[0].thumbnail || logoContent(), t, msg);
    addWait(ctx, chat, sent.key.id, 'song_search', { results });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await say(`❌ *API Error:* ${clip(e.message, 150)}`);
  }
}

async function handleSong(ctx, chat, msg, w, idx) {
  const { sock } = ctx;
  const list = w.data.results;
  if (!(idx >= 0 && idx < list.length)) return sock.sendMessage(chat, { text: `${L(ctx, 'pick_range', { n: list.length })}` }, { quoted: msg });
  await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
  try { await sendYtAudio(ctx, chat, msg, list[idx]); }
  catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await sock.sendMessage(chat, { text: `❌ *Error:* ${clip(e.message, 200)}${foot(ctx)}` }, { quoted: msg });
  }
}

// ------------------------------------------------------------
//  🎵 TikTok number replies  (.tt2 -> 1/2/3   |   .ttsearch -> pick a video)
// ------------------------------------------------------------
async function handleTt(ctx, chat, msg, w, idx) {
  const { sock } = ctx;
  const quoted = msg;
  const list = w.stage === 'tt_search' ? w.data.items : [0, 1, 2];
  if (!(idx >= 0 && idx < list.length)) return sock.sendMessage(chat, { text: `${L(ctx, 'pick_range', { n: list.length })}` }, { quoted });
  await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
  try {
    if (w.stage === 'tt_search') {
      const it = list[idx];
      const url = it.download || it.downloads?.no_watermark || it.play || it.video || it.url;
      if (!url) throw new Error('Video link hamu unee naha.');
      await sock.sendMessage(chat, { video: { url }, mimetype: 'video/mp4', caption: `🎵 ${clip(it.title || it.desc || 'TikTok', 200)}` }, { quoted });
    } else {
      const r = w.data.r;
      if (idx === 0) await sock.sendMessage(chat, { video: { url: r.downloads.no_watermark }, mimetype: 'video/mp4', caption: `✅ *No Watermark*\n\n${r.title}` }, { quoted });
      else if (idx === 1) await sock.sendMessage(chat, { video: { url: r.downloads.watermark || r.downloads.hd }, mimetype: 'video/mp4', caption: `✅ *With Watermark*\n\n${r.title}` }, { quoted });
      else await sock.sendMessage(chat, { audio: { url: r.downloads.audio }, mimetype: 'audio/mpeg', fileName: `tiktok_${r.id}.mp3` }, { quoted });
    }
    await sock.sendMessage(chat, { react: { text: '✅', key: msg.key } }).catch(() => {});
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await sock.sendMessage(chat, { text: `❌ *Error:* ${clip(e.message, 200)}${foot(ctx)}` }, { quoted });
  }
}

// ------------------------------------------------------------
//  .lite <app name>  (LiteAPKs direct APK download)
// ------------------------------------------------------------
const LITE_API = (process.env.LITE_API_URL || 'https://api.chamindu.site/api/v1/apk/liteapks/search').replace(/\/+$/, '');
const LITE_KEY = process.env.LITE_API_KEY || API_KEY;             // key lives in .env (LITE_API_KEY)

// the APIs changed their search param name more than once -> send every name at once (+ browser User-Agent)
async function searchWithParams(url, names, q, extra, ok) {
  const params = { ...Object.fromEntries(names.map(n => [n, q])), ...extra };
  const { data } = await web.get(url, { params, headers: { 'User-Agent': 'Mozilla/5.0' }, timeout: 25000 });
  return data;
}

async function cmdLite(ctx, chat, msg, q) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  if (!q) return say(`❌ *Usage:* ${PREFIX}lite <app name>\n\n📝 *Example:*\n${PREFIX}lite spotify\n${PREFIX}lite capcut`);
  if (!LITE_KEY) return say('❌ LITE_API_KEY .env eke set karala ne.');
  await sock.sendMessage(chat, { react: { text: '🔍', key: msg.key } }).catch(() => {});
  try {
    const res = await searchWithParams(LITE_API, ['query', 'q'], q, { api_key: LITE_KEY }, r => r?.status && r?.data?.direct_apk);
    const d = res?.data;
    if (!res?.status || !d?.direct_apk) {
      await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
      return say(`❌ *No APK found for:* ${q}\n\n💡 _Exact app name eka danna._`);
    }
    const fileName = String(d.filename || `${safeName(q)}_mod.apk`).replace(/[\\/:*?"<>|]/g, '');
    const ext = (fileName.match(/\.(apk|xapk|zip)$/i) || [])[1]?.toLowerCase() || 'apk';
    return sendFile(ctx, chat, msg, {
      title: d.title || q, site: 'LiteAPKs',
      file: {
        ext, mime: MIMES[ext], name: /\.(apk|xapk|zip)$/i.test(fileName) ? fileName : `${fileName}.${ext}`,
        caption: real => `✅ *Download Complete!*\n\n📱 *File:* ${fileName}\n💾 *Size:* ${fmtBytes(real)}`,
      },
    }, { link: fixUrl(d.direct_apk), quality: 'APK', tag: '' });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await say(`⚠️ *Download Failed!*\n_${clip(e.message, 150)}_\n\n💡 _Try searching with the exact app name._`);
  }
}

// ------------------------------------------------------------
//  .book <genre>  (search -> pick -> PDF / EPUB / read online)
// ------------------------------------------------------------
const BOOK_API = (process.env.BOOK_API_BASE || 'https://supunofc.site/api/book/romantic-book').replace(/\/+$/, '');
const BOOK_KEY = SUPUN_API_KEY;          // key lives in .env (BOOK_API_KEY, or the same SUPUN_API_KEY)

async function cmdBook(ctx, chat, msg, genre) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  if (!genre) return say(`❌ *Usage:* ${PREFIX}book <genre>\n\n📝 *Example:*\n${PREFIX}book young-adult-romance\n${PREFIX}book romance`);
  if (!BOOK_KEY) return say('❌ BOOK_API_KEY (or SUPUN_API_KEY) .env eke set karala ne.');
  await sock.sendMessage(chat, { react: { text: '🔍', key: msg.key } }).catch(() => {});
  try {
    const { data: res } = await cached(`bk:${genre.toLowerCase()}`, 10 * 60 * 1000, () => web.get(`${BOOK_API}/search`, { params: { genre, api_key: BOOK_KEY }, timeout: 20000 }));
    if (!res?.success || !Array.isArray(res.result) || !res.result.length) return say(`❌ *No books found for:* ${genre}`);
    const seen = new Set(), unique = [];
    for (const b of res.result) if (b?.title && !seen.has(b.title)) { seen.add(b.title); unique.push(b); }   // same title twice -> keep one
    const books = unique.slice(0, 10);
    let t = `📚 *BOOK SEARCH*\n📋 *Genre:* « ${clip(genre, 40)} »\n📊 *Found:* ${unique.length} books (first ${books.length})\n\n`;
    books.forEach((b, i) => { t += `*${pad(i + 1)}* ➜ ${clip(b.title, 50)}\n      ✍️ ${!b.author || b.author === 'Unknown' ? 'Not specified' : clip(b.author, 40)}\n`; });
    t += `\n🔢 *Reply with a number*${foot(ctx)}`;
    const sent = await sendRich(ctx, chat, books[0].coverUrl || logoContent(), t, msg);
    addWait(ctx, chat, sent.key.id, 'bk_search', { books });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await say(`❌ *API Error:* ${clip(e.message, 150)}`);
  }
}

async function handleBook(ctx, chat, msg, w, idx) {
  const { sock } = ctx;
  const quoted = msg;
  const bad = n => sock.sendMessage(chat, { text: `${L(ctx, 'pick_range', { n: n })}` }, { quoted });
  try {
    if (w.stage === 'bk_search') {
      const list = w.data.books;
      if (!(idx >= 0 && idx < list.length)) return bad(list.length);
      await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
      const book = list[idx];
      const author = !book.author || book.author === 'Unknown' ? '' : book.author;
      const { data: res } = await web.get(`${BOOK_API}/dl`, { params: { title: book.title, author, api_key: BOOK_KEY }, timeout: 25000 });
      const dl = res?.result;
      if (!res?.success || !dl) throw new Error('Download links hamu unee naha.');
      const formats = [];
      if (dl.pdfUrl) formats.push({ kind: 'pdf', label: '📄 Download PDF', url: dl.pdfUrl });
      if (dl.epubUrl) formats.push({ kind: 'epub', label: '📘 Download EPUB', url: dl.epubUrl });
      if (dl.readOnlineUrl) formats.push({ kind: 'read', label: '🌐 Read Online', url: dl.readOnlineUrl });
      if (!formats.length) throw new Error('Me book ekata formats naha.');
      let t = `📚 *${book.title}*\n✍️ *Author:* ${author || 'Not specified'}\n\n*📥 AVAILABLE FORMATS*\n`;
      formats.forEach((f, i) => { t += `*${pad(i + 1)}* ➜ ${f.label}\n`; });
      t += `\n🔢 *Reply with a number*${foot(ctx)}`;
      const sent = await sendRich(ctx, chat, book.coverUrl || logoContent(), t, quoted);
      return addWait(ctx, chat, sent.key.id, 'bk_dl', { book, formats });
    }
    if (w.stage === 'bk_dl') {
      const { book, formats } = w.data;
      if (!(idx >= 0 && idx < formats.length)) return bad(formats.length);
      const f = formats[idx];
      if (f.kind === 'read') return sock.sendMessage(chat, { text: `🌐 *Read Online*\n\n📚 ${book.title}\n🔗 ${f.url}${foot(ctx)}` }, { quoted });
      await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
      const ext = f.kind === 'epub' ? 'epub' : 'pdf';
      const mime = ext === 'epub' ? 'application/epub+zip' : 'application/pdf';
      return sendFile(ctx, chat, quoted, {
        title: book.title, site: 'Books',
        file: { ext, mime, name: `${safeName(book.title)}.${ext}`, caption: () => `📚 *${book.title}*\n✍️ ${book.author && book.author !== 'Unknown' ? book.author : 'Not specified'}` },
      }, { link: f.url, quality: ext.toUpperCase(), tag: '' });
    }
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await sock.sendMessage(chat, { text: `❌ *Error:* ${clip(e.message, 200)}${foot(ctx)}` }, { quoted });
  }
}

// ------------------------------------------------------------
//  Message router
// ------------------------------------------------------------

// 🎧 "Minu, <song> sindu ekak danna"  ->  song name (or '' when it is not a song request)
const SONG_FILLER = new Set(['hey', 'hi', 'hello', 'hay', 'ado', 'minu', 'minuu', 'minoo', 'ai', 'song', 'songs', 'sindu', 'sinduwa', 'sinduwak', 'sindhu', 'ekak', 'eka', 'ekata', 'danna', 'denna', 'dannako', 'dennako', 'dapan', 'oni', 'one', 'ona', 'play', 'please', 'plz', 'pls', 'karanna', 'yawanna', 'yawapan', 'ewanna', 'ewapan', 'ban', 'pan', 'mata', 'me', 'oya', 'oyage', 'mp3', 'music', 'ganna', 'ahanna', 'send', 'for', 'the', 'a', 'to', 'me', 'ekak.', 'එකක්', 'එක', 'දාන්න', 'දෙන්න', 'ඕන', 'ඕනෙ', 'කරන්න', 'එවන්න', 'මට', 'කෝ', 'ගන්න', 'පන්', 'බන්']);
const SONG_WORD = /(?:^|[\s,.!?])(?:songs?|sindu\S*|sindhu\S*|play|mp3|music|සින්දු\S*|ගීත\S*)(?=$|[\s,.!?])/i;
function songRequest(text) {
  const s = String(text || '').trim();
  if (!SONG_WORD.test(s)) return '';
  const keep = s.split(/\s+/).filter(w => {
    const k = w.toLowerCase().replace(/^[,.!?:;"'“”()\-]+|[,.!?:;"'“”()\-]+$/g, '');
    if (!k) return false;
    return !(SONG_FILLER.has(k) || /^minu+$/i.test(k) || /^(මිනු|මිනූ)/.test(k) || /^(සින්දු|ගීත)/.test(k));
  });
  const q = keep.join(' ').trim();
  return q.length >= 2 ? q.slice(0, 80) : '';
}

// 🎬 "Minu, marco film eka denna"  ->  movie name ('' when it is not a movie request). Needs a movie word AND an "give me" word,
//    so normal chat like "oyage favourite movie eka mokakda" is NOT hijacked.
const MOVIE_WORD = /(?:^|[\s,.!?])(?:movies?|films?|filims?|filem|cinema|moive|mov|මූවී|ෆිල්ම්\S*|ෆිලිම්\S*|චිත්‍රපට\S*|සිනමා\S*)(?=$|[\s,.!?])/i;
const MOVIE_ASK = /(?:^|[\s,.!?])(?:danna|denna|dannako|dennako|dapan|dpn|oni|one|ona|onaa|oney|ganna|gannako|hoya\S*|balanna|send|download|dl|eka\s+eka|ewanna|ewapan|ewanawada|karanna|ඕන|ඕනේ|ඕනෙ|දාන්න|දෙන්න|දාපන්|ගන්න|හොයන්න|හොයලා|එවන්න|එවපන්|ඩවුන්ලෝඩ්|බලන්න)(?=$|[\s,.!?])/i;
const MOVIE_FILLER = new Set(['hey', 'hi', 'hello', 'hay', 'ado', 'minu', 'minuu', 'ai', 'movie', 'movies', 'film', 'films', 'filim', 'filims', 'filem', 'moive', 'mov', 'cinema', 'eka', 'ekak', 'ekata', 'ekath', 'ekai', 'danna', 'denna', 'dannako', 'dennako', 'dapan', 'dpn', 'oni', 'one', 'ona', 'onaa', 'oney', 'mata', 'mama', 'mage', 'api', 'ganna', 'gannako', 'hoya', 'hoyala', 'hoyanna', 'hoyaganna', 'balanna', 'send', 'download', 'dl', 'ewanna', 'ewapan', 'karanna', 'please', 'plz', 'pls', 'ela', 'hari', 'ado', 'ko', 'kiyala', 'kiyalada', 'dennada', 'puluwanda', 'puluwan', 'the', 'a', 'me', 'give', 'want', 'need', 'i', 'to', 'watch', 'for', 'sinhala', 'sub', 'subtitle', 'subs', 'dubbed', 'full', 'hd', 'with', 'මට', 'මම', 'මගේ', 'එක', 'එකක්', 'එකත්', 'දාන්න', 'දෙන්න', 'දාපන්', 'ඕන', 'ඕනේ', 'ඕනෙ', 'ගන්න', 'හොයන්න', 'හොයලා', 'එවන්න', 'එවපන්', 'ඩවුන්ලෝඩ්', 'බලන්න', 'කරන්න', 'ෆිල්ම්', 'ෆිලිම්', 'මූවී', 'චිත්‍රපටය', 'චිත්‍රපටයක්', 'සිනමා', 'කියලා', 'ටිකක්', 'පැටියෝ', 'අනේ']);
function movieRequest(text) {
  const s = String(text || '').trim();
  if (!MOVIE_WORD.test(s) || !MOVIE_ASK.test(s)) return '';
  const keep = s.split(/\s+/).filter(w => {
    const k = w.toLowerCase().replace(/^[,.!?:;"'“”()\-]+|[,.!?:;"'“”()\-]+$/g, '');
    if (!k) return false;
    return !(MOVIE_FILLER.has(k) || /^minu+$/i.test(k) || /^(මිනු|මිනූ)$/.test(k) || /^(ෆිල්ම්|ෆිලිම්|චිත්‍රපට|සිනමා|මූවී)/.test(k));
  });
  const q = keep.join(' ').trim();
  return q.length >= 2 ? q.slice(0, 80) : '';
}
// Sinhala-script title ("මර්කෝ") -> English title for the movie sites, via the AI (falls back to the typed words)
async function movieTitleEn(q) {
  if (!/[඀-෿]/.test(q)) return q;
  try {
    const raw = await Promise.race([ai.ask(`Convert this movie / TV title, written in Sinhala letters, to its official English title. Answer with ONLY the English title, nothing else.\nTitle: ${q}\nEnglish title:`), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 10000))]);
    const t = String(raw).split('\n')[0].replace(/^["'“”\s]+|["'“”.\s]+$/g, '').slice(0, 80);
    return t.length >= 2 && !/[඀-෿]/.test(t) ? t : q;
  } catch { return q; }
}


// ------------------------------------------------------------
//  ⚡ Minu runs commands  ("minu yt ..." / "minu antidelete on karanna" / "මිනු mode eka private කරන්න")
//  - explicit:  minu <command> <args>          -> runs at once
//  - natural :  the AI turns the request into one command (only known commands are accepted)
//  - rights  :  it runs through the normal dispatcher as the REAL sender, so owner-only commands stay owner-only
// ------------------------------------------------------------
const MINU_CMDS = new Set(['tg', 'telegram', 'nethmv', 'nmv', 'adauto', 'addauto', 'admins', 'alive', 'ani', 'anime', 'announce', 'apk', 'autorep', 'autoreplies', 'ban', 'book', 'bots', 'calc', 'calculate', 'cancelschedule', 'chat', 'cine', 'cinesub', 'cinesubz', 'cinesubz2', 'close', 'cz', 'delauto', 'demote', 'dm', 'dragon', 'dz', 'everyone', 'facebook', 'fb', 'fbdl', 'fullmenu', 'gd', 'gdesc', 'gdl', 'gdrive', 'ginfo', 'glink', 'gmenu', 'gname', 'gpt', 'groupinfo', 'grouplink', 'groupmenu', 'hela', 'helaflix', 'helasub', 'hf', 'hflix', 'hidetag', 'hs', 'htag', 'i-love-you', 'iloveu', 'iloveyou', 'invite', 'jid', 'kick', 'lang', 'language', 'leave', 'listadmins', 'lite', 'll', 'lm', 'love-stop', 'loveart', 'loveletter', 'lovemeter', 'loveoff', 'lovequote', 'lq', 'makeadmin', 'mb', 'menu', 'minu', 'mm', 'moviemania', 'moviemanialk', 'mp3', 'mp4', 'mute', 'open', 'owner', 'pair', 'panel', 'pd', 'ping', 'pixel', 'pixeldrain', 'promote', 'qr', 'qrcode', 'react', 'reboot', 'remove', 'removeadmin', 'reset', 'resetlink', 'resetsession', 'restart', 'revoke', 'rstc', 's', 'saudio', 'sc', 'sch', 'schedule', 'schedulelist', 'schedules', 'send', 'sendmovie', 'sessions', 'set', 'setdesc', 'setname', 'setting', 'settings', 'shaggy', 'shorten', 'shutdown', 'song', 'sticker', 'stickeraudio', 'stop', 'svoice', 'system', 'tagall', 'themoviebox', 'tiktok', 'tiktokdl', 'tinyurl', 'tmb', 'tmovie', 'toimage', 'toimg', 'tt', 'tt2', 'tts', 'ttsearch', 'unmute', 'unrstc', 'unschedule', 'viewonce', 'vv', 'weather', 'yt', 'ytmp3', 'ytmp4', 'yts', 'ytsearch', 'ytv']);
const MINU_NL_DENY = new Set(['restart', 'reset', 'stop', 'leave']);          // never started from a loose sentence - say it explicitly
const MINU_NEED_DOT = new Set(['stop', 'reset', 'restart', 'reboot', 'shutdown', 'leave', 'resetsession', 'sessions', 'chat', 'system', 'bots', 'open', 'close', 'remove', 'invite', 'announce', 'everyone', 'react', 'send', 'ban', 's', 'tt', 'gd', 'dragon', 'shaggy', 'gpt', 'minu']);   // plain words people say in normal chat
const isMinuCmd = c => MINU_CMDS.has(c) || !!TOGGLES[c] || !!SOURCE_BY_CMD[c] || SETTING_DEFS.some(d => d.cmd === c);
const stripMinu = t => {
  let s = String(t || '').trim();
  for (let i = 0; i < 2; i++) s = s.replace(/^(?:(?:hey|hy|hi|hello|hay|ado|හේ|හායි)\s+)?(?:minu+|මිනු|මිනූ)(?:[\s,:!\-]|\.(?=\s|$))*/i, '');
  return s.replace(/[\s,:!.\-]*(?:minu+|මිනු|මිනූ)[\s!.?]*$/i, '').trim();
};
const ACTION_HINT = /(karanna|karan|karamu|danna|denna|dapan|dannako|dennako|hoya|balanna|pennanna|ganna|gannako|download|play|\bset\b|change|mode|enable|disable|\bon\b|\boff\b|turn|switch|start|\bstop\b|open|show|send|check|run|setting|menu|help|ping|alive|weather|කරන්න|දාන්න|දෙන්න|හොයන්න|බලන්න|පෙන්නන්න|ඔන්|ඕෆ්|ඔෆ්|මාරු|ඩවුන්ලෝඩ්|සෙට්|ගන්න|ඕන|අරින්න|වහන්න|සක්‍රිය|අක්‍රිය)/i;

// "who made you?"  ->  fixed answer
function creatorQuestion(t) {
  const s = String(t || '');
  if (/(හැදුවේ|හදපු|හැදුව|හැදුවෙ|නිර්මාණය|නිර්මාපක|නිර්මාතෘ|ඩෙවලපර්|හදලා දුන්නේ)/.test(s) && /(කවුද|කවුරු|කව්ද|කවුද\s*ඔයාව)/.test(s)) return true;
  if (/(who|kau?ru?da|kawda|kauda|kawruda)\b[^.?!]*\b(made|create[d]?|built|develop(?:ed)?|hadu\w*|hadap\w*|owner)/i.test(s)) return true;
  if (/\b(hadu\w*|hadap\w*)\b[^.?!]*\b(kau?da|kawda|kawruda)\b/i.test(s)) return true;
  return /\b(your|ur|oyage)\s+(creator|developer|maker|owner)\b|\b(creator|developer)\s+(kau?da|kawda)\b|\boyawa\s+(kau?da|kawda)\s+(hadu|hadap)\w*/i.test(s);
}
const CREATOR_LINE = 'මාව හැදුවේ *SHAGGY* අයියයි *Dragon Babe* අයියයි 😍💕';

const MINU_CATALOG = `nethmv <name> (NethMV vault movies / files) | yt <name|url> (YouTube) | song <name> (MP3) | ytmp3 <url> | ytmp4 <url> | cz/tmb/hf/mm/ss/hela/msb <movie or tv name> | mb <name> (trailer) | apk <app> | anime <name> | sc <name> | lite <app> | book <genre> | pd <link> | tt2 <url> | ttsearch <query> | weather <city> | qr <text> | calc <expression> | menu | ping | alive | lovequote | loveletter <name> | lovemeter <a> & <b> | schedule <time> <text> | tagall | hidetag <text> | admins | gname <text> | gdesc <text> | mute | unmute | kick | promote | demote | vv | jid | groupinfo | sticker | toimg | lang <en|sing|si> | set mode <public|private> | set botname <text> | set botfooter <text> | setting`;
async function minuIntent(body) {
  const toggles = [...new Set([...SETTING_DEFS.map(d => d.cmd).filter(Boolean), 'private'])].join(' ');
  const q = `You turn one WhatsApp request (Sinhala / Singlish / English) into ONE command of a WhatsApp bot.\nCommands: ${MINU_CATALOG}\nSwitches (use "<switch> on" or "<switch> off"): ${toggles}\nAnswer with ONLY JSON like {"cmd":"yt","args":"sinhala song"} or {"cmd":"antidelete","args":"on"}. If the request is just chatting / a question and not a bot action, answer {"cmd":null}.\nRequest: "${String(body).replace(/"/g, "'").slice(0, 300)}"\nJSON:`;
  const raw = await Promise.race([ai.ask(q), new Promise((_, rej) => setTimeout(() => rej(new Error('intent timeout')), 12000))]);
  const m = String(raw).match(/\{[\s\S]*?\}/);
  if (!m) return null;
  let o; try { o = JSON.parse(m[0]); } catch { return null; }
  const cmd = String(o?.cmd || '').toLowerCase().replace(/^[.!\/]+/, '').trim();
  if (!cmd || !isMinuCmd(cmd)) return null;
  return { cmd, args: String(o.args ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200) };
}

// ---------- 🧠 Hey Minu AI ----------
async function handleShaggyAi(ctx, chat, msg, p, sender) {
  const sock = ctx.sock;
  const ids = (ctx.aiMsgs ||= new Set());
  if (ids.has(msg.key.id)) return false;                               // our own AI message: never answer it
  const isGroup = chat.endsWith('@g.us');
  const selfChat = numOf(chat) === ctx.number;
  if (msg.key.fromMe && !selfChat) return false;
  let cfg;
  try { cfg = await ai.getConfig(ctx.number); } catch { return false; }
  if (!cfg.enabled || (isGroup ? !cfg.groups : !cfg.inbox)) return false;
  const follow = cfg.followUps && p.stanzaId && ids.has(p.stanzaId);
  const triggered = ai.matches(cfg, p.text);
  const always = cfg.inboxAlways && !isGroup && !msg.key.fromMe;
  if (!triggered && !follow && !always) return false;
  const text = p.text.trim().slice(0, 600);
  if (!text) return false;

  const last = (ctx.aiLast ||= new Map());
  const who = `${chat}|${sender}`;
  if (Date.now() - (last.get(who) || 0) < cfg.cooldownSec * 1000) return true;
  if (ctx.aiBusy?.has(who)) return true;
  last.set(who, Date.now());
  if (last.size > 500) last.delete(last.keys().next().value);
  (ctx.aiBusy ||= new Set()).add(who);
  const sayAi = async t => { const s = await sock.sendMessage(chat, { text: t }, { quoted: msg }).catch(() => null); if (s?.key?.id) ids.add(s.key.id); return s; };
  if (creatorQuestion(text)) {                                 // 👑 who made you?
    ctx.aiBusy.delete(who);
    await sayAi(CREATOR_LINE);
    return true;
  }
  // ⚡ "minu <command> <args>"  ->  runs that command (through the normal dispatcher, as the real sender)
  const body = stripMinu(text);
  const dotted = /^[.!\/]/.test(body);
  const first = body.split(/\s+/)[0].replace(/^[.!\/]+/, '').toLowerCase();
  const rest = body.split(/\s+/).slice(1).join(' ');
  const run = async (cmd, args) => {
    ctx.aiBusy.delete(who);
    quietPresence(sock, chat);
    await onMessage(ctx, msg, 'notify', `${PREFIX}${cmd}${args ? ` ${args}` : ''}`);
  };
  if (body && triggered && isMinuCmd(first) && (dotted || (!MINU_NEED_DOT.has(first) && first !== 'song'))) {
    try { await run(first, rest); return true; } catch (e) { console.error('Minu command error:', e?.message); ctx.aiBusy.delete(who); }
  }
  if (ctx.settings.AI_SONG !== false) {                       // 🎧 Minu sends songs
    const sq = songRequest(text);
    if (sq) {
      ctx.aiBusy.delete(who);
      const sent = await sock.sendMessage(chat, { text: `🎧 හරි පැටියෝ! මිනු *${sq}* සින්දුව හොයනවා... 💕✨` }, { quoted: msg }).catch(() => null);
      if (sent?.key?.id) ids.add(sent.key.id);
      cmdSong(ctx, chat, msg, sq, { auto: true }).catch(e => console.error('Minu song error:', e?.message));
      return true;
    }
  }

  // 🎬 "Minu, marco film eka me group ekata danna <group link>"  ->  CineSubz, exact match, 480p, post + mp4 document into that group (anyone can ask)
  {
    const gl = (text.match(GROUP_LINK_RE) || [])[1];
    if (gl && MOVIE_WORD.test(text)) {
      try {
        if (cfg.typing) sock.sendPresenceUpdate('composing', chat).catch(() => {});
        const title = await movieTitleFromRequest(text);
        ctx.aiBusy.delete(who);
        await sayAi(`🎬 හරි පැටියෝ! මිනු *${title}* ෆිල්ම් එක ඒ ග්‍රූප් එකට දාන්න හොයනවා... 480p වලින් 💕✨`);
        czGroupSend(ctx, chat, msg, title, gl).catch(e => console.error('Minu group movie error:', e?.message));
        return true;
      } catch (e) { console.error('Minu group movie error:', e?.message); ctx.aiBusy.delete(who); }
    }
  }

  // 🎬 "Minu, marco film eka denna"  ->  runs .cz <name>: list comes, they pick a number, the movie is sent
  {
    const mq = movieRequest(text);
    if (mq) {
      try {
        if (cfg.typing) sock.sendPresenceUpdate('composing', chat).catch(() => {});
        const title = await movieTitleEn(mq);
        await sayAi(`🎬 හරි පැටියෝ! මිනු *${title}* හොයනවා... ටිකක් ඉන්න 💕✨\n_ලිස්ට් එක ආවම ඔයාට ඕන එකේ *අංකය* reply කරන්න, මම ෆිල්ම් එක එවන්නම් 🥰_`);
        await run('cz', title);
        return true;
      } catch (e) { console.error('Minu movie error:', e?.message); ctx.aiBusy.delete(who); }
    }
  }

  // ⚡ natural-language request -> command (explicit "minu <command>" was handled above)
  if (body && triggered) {
    try {
      if (ACTION_HINT.test(body)) {
        if (cfg.typing) sock.sendPresenceUpdate('composing', chat).catch(() => {});
        const it = await minuIntent(body).catch(e => { console.log('minu intent:', e?.message); return null; });
        if (it) {
          if (MINU_NL_DENY.has(it.cmd) || MINU_NEED_DOT.has(it.cmd) && !['send', 'react', 'open', 'close'].includes(it.cmd)) { ctx.aiBusy.delete(who); quietPresence(sock, chat); await sayAi(`අනේ ඒක ටිකක් බරපතළයි පැටියෝ 🥺 කෙලින්ම *minu .${it.cmd}* කියලා කියන්නකෝ 💕`); return true; }
          await sayAi(`⚡ හරි පැටියෝ! *${PREFIX}${it.cmd}${it.args ? ` ${it.args}` : ''}* මිනු කරනවා 💕`);
          await run(it.cmd, it.args);
          return true;
        }
      }
    } catch (e) { console.error('Minu command error:', e?.message); ctx.aiBusy.delete(who); }
  }
  try {
    if (cfg.typing) sock.sendPresenceUpdate('composing', chat).catch(() => {});
    const r = await ai.respond({
      number: ctx.number, key: memoryKey(ctx.number, chat, numOf(sender)), chat, user: numOf(sender), name: msg.pushName || '',
      group: isGroup, text, botName: botName(ctx), cfg,
    });
    const sent = await sock.sendMessage(chat, { text: r.reply }, { quoted: msg });
    if (sent?.key?.id) { ids.add(sent.key.id); if (ids.size > 600) ids.delete(ids.values().next().value); }
  } catch (e) {
    console.error('Minu AI error:', e?.message);
    if (cfg.errorReply) { try { const s2 = await sock.sendMessage(chat, { text: cfg.errorReply }, { quoted: msg }); if (s2?.key?.id) ids.add(s2.key.id); } catch { /* ignore */ } }
  } finally {
    ctx.aiBusy.delete(who);
    quietPresence(sock, chat);
  }
  return true;
}

async function onMessage(ctx, msg, type, forcedText) {
  const forced = typeof forcedText === 'string';       // Minu runs a command for someone: same checks, no side effects
  if (!msg.message) return;
  const { sock } = ctx;
  const chat = msg.key.remoteJid;
  if (!chat || chat.endsWith('@newsletter')) return;

  if (chat === 'status@broadcast') { onStatus(ctx, msg).catch(e => console.error('status error:', e?.message)); return; }   // not awaited: it sleeps, must not block other messages

  const pm = unwrap(msg.message).protocolMessage;
  if (pm) {
    if (pm.type === 0 || pm.type === 'REVOKE') await onRevoke(ctx, msg, pm);
    else if ((pm.type === 14 || pm.type === 'MESSAGE_EDIT') && pm.editedMessage) await onEdit(ctx, pm.key, pm.editedMessage);
    return;
  }

  if (!forced) { cacheMsg(ctx, msg); if (!msg.key.fromMe) bumpMsg(); }

  const ts = Number(msg.messageTimestamp?.low ?? msg.messageTimestamp ?? 0);
  const age = ts ? Date.now() / 1000 - ts : 0;

  // 👁️ auto view-once -> bot's own number. Runs BEFORE the "old message" / "notify only" filters below, because a view-once that
  //    arrives while the bot is syncing (type 'append') or a bit late was silently dropped there, and the media is gone soon after.
  //    (not awaited: the download must not block other messages)
  if (!forced && !msg.key.fromMe && ctx.settings.AUTO_VV && age < 1800 && isViewOnce(msg.message)) autoVV(ctx, msg).catch(e => console.log(`[${ctx.number}] auto vv failed:`, e?.message));

  if (!forced && age > 120) return;                               // ignore offline backlog
  if (!forced && type !== 'notify' && !(msg.key.fromMe && age < 30)) return; // own-device commands only

  const p = parseMsg(msg);
  if (forced) p.text = forcedText;
  const sender = msg.key.participantAlt || msg.key.participant || msg.key.remoteJidAlt || chat;
  const isOwner = !!msg.key.fromMe || ctx.owners.has(numOf(sender));

  if (ctx.settings.PRIVATE_MODE && !isOwner) return;              // private mode: owner only
  if (!forced && ctx.settings.MINU_REACT !== false && p.text && MINU_RE.test(p.text)) sock.sendMessage(chat, { react: { text: '🍭', key: msg.key } }).catch(() => {});   // 🍭 someone said "මනු"
  if (!forced && ctx.loveReact?.size && !msg.key.fromMe) loveAutoReact(ctx, chat, msg).catch(() => {});   // 💘 .I-love-you

  if (!forced && !msg.key.fromMe) {
    if (ctx.settings.AUTO_READ) sock.readMessages([msg.key]).catch(() => {});
    if (ctx.settings.ANTI_LINK && chat.endsWith('@g.us') && p.text) await antiLink(ctx, chat, msg, sender, p.text).catch(() => {});
    if (ctx.settings.AUTO_REACT && p.text && !p.text.startsWith(PREFIX) && Date.now() - (ctx.lastReact.get(chat) || 0) > 4000) {
      ctx.lastReact.set(chat, Date.now());
      sock.sendMessage(chat, { react: { text: LIKE_EMOJIS[Math.floor(Math.random() * LIKE_EMOJIS.length)], key: msg.key } }).catch(() => {});
    }
  }

  // ----- owner typing a new text setting (reply to the prompt) -----
  if (!forced && p.stanzaId && isOwner && p.text) {
    const tw = ctx.waiting.get(p.stanzaId);
    if (tw && tw.stage === 'set_text' && tw.exp > Date.now() && numOf(tw.chat) === numOf(chat)) {
      return handleSetText(ctx, chat, msg, p.stanzaId, tw, p.text);
    }
  }

  // ----- number replies (search / episode / quality) -----
  let wid = null;
  if (forced) wid = null;
  else if (p.stanzaId && ctx.waiting.has(p.stanzaId)) wid = p.stanzaId;
  else if (!p.stanzaId && /^\d{1,3}(?:\s+\d{1,3})?$/.test(p.text)) wid = ctx.lastWait.get(chat);
  if (wid) {
    const w = ctx.waiting.get(wid);
    if (w && w.exp > Date.now() && numOf(w.chat) === numOf(chat) && (/^\d{1,3}$/.test(p.text) || (SEASON_EP_STAGES.has(w.stage) && /^\d{1,3}\s+\d{1,3}$/.test(p.text)))) {
      if ((w.stage === 'settings' || w.data?.dest) && !isOwner) return;   // owner-only menus
      return handlePick(ctx, chat, msg, w, parseInt(p.text, 10) - 1);
    }
  }

  // ----- 💬 keyword auto replies (.adauto) -----
  if (p.text && !p.text.startsWith(PREFIX) && !msg.key.fromMe && ctx.settings.AUTO_REPLY !== false) {
    const hit = autoReplyFor(ctx, p.text);
    if (hit) {
      const last = (ctx.arLast ||= new Map());
      if (Date.now() - (last.get(chat) || 0) > 3000) {
        last.set(chat, Date.now());
        if (last.size > 300) last.delete(last.keys().next().value);
        try { await sock.sendMessage(chat, { text: hit }, { quoted: msg }); } catch { /* ignore */ }
        return;
      }
    }
  }

  // ----- 🧠 "Hey Minu" -> natural Sinhala AI (managed from /ai) -----
  if (p.text && !p.text.startsWith(PREFIX) && ctx.settings.SHAGGY_AI !== false && await handleShaggyAi(ctx, chat, msg, p, sender)) return;

  // ----- commands -----
  if (!p.text.startsWith(PREFIX)) return;
  const [cmdRaw, ...args] = p.text.slice(PREFIX.length).trim().split(/\s+/);
  const cmd = String(cmdRaw || '').toLowerCase();
  if (!cmd) return;
  bumpCmd(cmd);
  console.log(`📩 [${ctx.number}] ${PREFIX}${cmd}${isOwner ? ' (owner)' : ''}`);

  const last = ctx.cd.get(sender) || 0;
  if (Date.now() - last < 1200) return;                           // spam guard
  ctx.cd.set(sender, Date.now());

  const reply = c => sock.sendMessage(chat, c, { quoted: msg });
  fakePresence(ctx, chat);

  if (await handleExtras({
    ctx, chat, msg, cmd, args, isOwner, sender, p, web, fs, path, PREFIX, DEV, FOOTER_TEXT, AI_NAME, SHAGGY_PROXY, SHAGGY_KEY, botName, logoContent, numOf, clip, fmtUptime,
    groupMeta, idsOf, formatMessage, unwrap, downloadMediaMessage, addWait, logger, sessions, sessionDir, deleteSessionBackup, saveSettings, downloadToServer, dlSem, OWNER_ENV,
  })) return;

  if (['setting', 'settings'].includes(cmd)) {
    if (!isOwner) return reply({ text: `${L(ctx, 'owner_only')}${foot(ctx)}` });
    if (!args.length) {
      const { text, order } = settingsMenu(ctx);
      const sent = await reply({ text });
      return addWait(ctx, chat, sent.key.id, 'settings', { order, key: sent.key });
    }
    const name = args[0].toLowerCase();
    const key = TOGGLES[name] || SETTING_DEFS.find(d => d.key.toLowerCase() === name)?.key;
    if (!key) return reply({ text: `❌ Unknown setting.\n\n${settingsText(ctx)}` });
    const a = String(args[1] || '').toLowerCase();
    if (!['on', 'off'].includes(a)) return reply({ text: `⚙️ *${TOGGLE_NAMES[key]}* is ${ctx.settings[key] ? '✅ ON' : '❌ OFF'}\nUse: ${PREFIX}setting ${TOGGLE_NAMES[key]} on/off${foot(ctx)}` });
    ctx.settings[key] = a === 'on';
    await saveSettings(ctx.number, ctx.settings);
    return reply({ text: `⚙️ *${TOGGLE_NAMES[key]}* → ${ctx.settings[key] ? '✅ ON' : '❌ OFF'}${foot(ctx)}` });
  }

  if (['menu', 'help', 'start'].includes(cmd)) return sendMenuMain(ctx, chat, msg);
  if (['fullmenu', 'commands', 'cmds'].includes(cmd)) return reply({ text: menuText(ctx) });

  if (['panel', 'login'].includes(cmd)) {
    if (!isOwner) return reply({ text: `${L(ctx, 'owner_only')}${foot(ctx)}` });
    try {
      await issueLoginKey(ctx);
      if (numOf(chat) !== ctx.number) await reply({ text: `🔐 Login key eka oyage *Message yourself* chat ekata yawwa.${foot(ctx)}` });
    } catch { await reply({ text: `❌ Key eka yawanna beri una.${foot(ctx)}` }); }
    return;
  }

  if (['alive', 'ping', 'status'].includes(cmd)) {
    const t0 = Date.now();
    const s = await reply({ text: '🏓 ...' });
    const ms = Date.now() - t0;
    return sock.sendMessage(chat, {
      edit: s.key,
      text: `╭┈┈ ✿ ┈┈╮\n  🌸 *${botName(ctx)} is alive!*\n╰┈┈ ✿ ┈┈╯\n\n⚡ *Speed:* ${ms} ms\n⏳ *Uptime:* ${fmtUptime(process.uptime())}\n💖 *Dev:* ${DEV}\n\n🎀 _${PREFIX}menu kiyala type karanna_${foot(ctx)}`,
    }).catch(() => {});
  }

  if (['cinesubz', 'cine', 'cinesub', 'cinesubz2'].includes(cmd)) {
    if (ctx.settings.DL_CINE === false) return reply({ text: `${L(ctx, 'disabled', { cmd: 'cine' })}${foot(ctx)}` });
    return cmdCineShaggy(ctx, chat, msg, args);
  }
  if (SOURCE_BY_CMD[cmd]) return cmdMovie(ctx, chat, msg, args.join(' '), [SOURCE_BY_CMD[cmd]]);

  if (cmd === 'dz') return cmdDz(ctx, chat, msg, args.join(' '));
  if (cmd === 'cz') {
    if (ctx.settings.DL_CZ === false) return reply({ text: `${L(ctx, 'disabled', { cmd: 'cz' })}${foot(ctx)}` });
    return cmdCz(ctx, chat, msg, args.join(' '));
  }
  if (cmd === 'dm') {
    if (ctx.settings.DL_DM === false) return reply({ text: `${L(ctx, 'disabled', { cmd: 'dm' })}${foot(ctx)}` });
    return cmdDm(ctx, chat, msg, args.join(' '));
  }
  if (['hf', 'helaflix', 'hflix'].includes(cmd)) {
    if (ctx.settings.DL_HF === false) return reply({ text: `${L(ctx, 'disabled', { cmd: 'hf' })}${foot(ctx)}` });
    return cmdHf(ctx, chat, msg, args.join(' '));
  }
  if (['mm', 'moviemania', 'moviemanialk'].includes(cmd)) {
    if (ctx.settings.DL_MM === false) return reply({ text: `${L(ctx, 'disabled', { cmd: 'mm' })}${foot(ctx)}` });
    return cmdMm(ctx, chat, msg, args.join(' '));
  }
  if (['tmb', 'themoviebox', 'tmovie'].includes(cmd)) {
    if (ctx.settings.DL_TMB === false) return reply({ text: `${L(ctx, 'disabled', { cmd: 'tmb' })}${foot(ctx)}` });
    return cmdTmb(ctx, chat, msg, args.join(' '));
  }

  if (cmd === 'love') return cmdLove(ctx, chat, msg, args);
  if (cmd === 'lovequote' || cmd === 'lq') return cmdLoveQuote(ctx, chat, msg);
  if (cmd === 'loveletter' || cmd === 'll') return cmdLoveLetter(ctx, chat, msg, args);
  if (cmd === 'lovemeter' || cmd === 'lm') return cmdLoveMeter(ctx, chat, msg, args);
  if (cmd === 'heart' || cmd === 'loveart') return cmdHeartArt(ctx, chat, msg);
  if (['i-love-you', 'iloveyou', 'i_love_you', 'iloveu', 'loveoff', 'love-stop', 'schedule', 'sch', 'schedules', 'schedulelist', 'unschedule', 'cancelschedule'].includes(cmd) && !isOwner) {
    return reply({ text: `${L(ctx, 'owner_only')}${foot(ctx)}` });
  }
  if (['i-love-you', 'iloveyou', 'i_love_you', 'iloveu'].includes(cmd)) return cmdILoveYou(ctx, chat, msg, args);
  if (cmd === 'loveoff' || cmd === 'love-stop') return cmdLoveOff(ctx, chat, msg);
  if (cmd === 'schedule' || cmd === 'sch') return cmdSchedule(ctx, chat, msg, args);
  if (cmd === 'schedules' || cmd === 'schedulelist') return cmdSchedules(ctx, chat, msg);
  if (cmd === 'unschedule' || cmd === 'cancelschedule') return cmdUnschedule(ctx, chat, msg, args);
  if (RSTC_COMMANDS.has(cmd)) {
    if (!isOwner) return reply({ text: `${L(ctx, 'owner_only')}${foot(ctx)}` });
    return handleRstc(sock, msg, args, cmd);
  }
  if (cmd === 'saudio' || cmd === 'stickeraudio' || cmd === 'svoice') {
    return handleSaudio({ sock, chat, msg, B, downloadMediaMessage, logger, prefix: PREFIX, cmd, foot: foot(ctx) });
  }
  if (isGroupCommand(cmd)) {
    if (await handleGroup({ ctx, chat, msg, cmd, args, isOwner, sender, groupMeta, idsOf, numOf, PREFIX, foot })) return;
  }
  if (cmd === 'lang' || cmd === 'language') {
    if (!isOwner) return reply({ text: `${L(ctx, 'owner_only')}${foot(ctx)}` });
    const v = String(args[0] || '').toLowerCase();
    if (!['en', 'sing', 'si'].includes(v)) return reply({ text: `${L(ctx, 'lang_usage', { p: PREFIX })}\n\n_Now: ${normLang(ctx.settings.LANG)}_${foot(ctx)}` });
    ctx.settings.LANG = v; await saveSettings(ctx.number, ctx.settings);
    return reply({ text: `${L(ctx, 'lang_set')}${foot(ctx)}` });
  }
  if (cmd === 'hela' || cmd === 'helasub' || cmd === 'hs') {
    if (ctx.settings.DL_HELA === false) return reply({ text: `${L(ctx, 'disabled', { cmd: 'hela' })}${foot(ctx)}` });
    return cmdHela(ctx, chat, msg, args.join(' '));
  }
  if (cmd === 'anime' || cmd === 'ani') {
    if (ctx.settings.DL_ANIME === false) return reply({ text: `${L(ctx, 'disabled', { cmd: 'anime' })}${foot(ctx)}` });
    return cmdAnime(ctx, chat, msg, args.join(' '));
  }
  if (cmd === 'mb') {
    if (ctx.settings.DL_MB === false) return reply({ text: `${L(ctx, 'disabled', { cmd: 'mb' })}${foot(ctx)}` });
    return cmdMb(ctx, chat, msg, args.join(' '));
  }
  if (cmd === 'sendmovie') {
    if (!isOwner) return reply({ text: `${L(ctx, 'owner_only')}${foot(ctx)}` });
    return cmdSendMovie(ctx, chat, msg, args);
  }
  if (cmd === 'yt' || cmd === 'yts' || cmd === 'ytsearch') {
    if (ctx.settings.DL_YT === false) return reply({ text: `${L(ctx, 'disabled', { cmd: 'yt' })}${foot(ctx)}` });
    return cmdYt(ctx, chat, msg, args.join(' '));
  }
  if (cmd === 'apk') {
    if (ctx.settings.DL_APK === false) return reply({ text: `${L(ctx, 'disabled', { cmd: 'apk' })}${foot(ctx)}` });
    return cmdApk(ctx, chat, msg, args.join(' '));
  }
  if (cmd === 'send') {
    if (!isOwner) return reply({ text: `${L(ctx, 'owner_only')}${foot(ctx)}` });
    if (!ctx.settings.MOVIE_GROUP) return reply({ text: `❌ Movie group eka set karala naha.\n\n📝 Web panel (/setting → Movie group) eken group eka set karanna${foot(ctx)}` });
    return cmdMovie(ctx, chat, msg, args.join(' '), ALL_SOURCES, { jid: ctx.settings.MOVIE_GROUP, name: ctx.settings.MOVIE_GROUP_NAME || 'Movie Group' });
  }

  // 🎨 LOGO GENERATOR COMMANDS (5)
  if (cmd === 'logo') return cmdLogo(ctx, chat, msg, args);
  if (cmd === 'logogaming' || cmd === 'gaminglogo') return cmdLogoGaming(ctx, chat, msg, args);
  if (cmd === 'logocartoon' || cmd === 'cartoonlogo') return cmdLogoCartoon(ctx, chat, msg, args);
  if (cmd === 'logohand' || cmd === 'signaturelogo') return cmdLogoHand(ctx, chat, msg, args);
  if (cmd === 'logo3d' || cmd === '3dlogo') return cmdLogo3D(ctx, chat, msg, args);

  if (cmd === 'gsend' || cmd === 'groupmovie' || cmd === 'gmovie') {     // 🎬 anyone: .gsend <group link> <movie name>
    const code = (args.join(' ').match(GROUP_LINK_RE) || [])[1];
    const name = args.join(' ').replace(/https?:\/\/\S+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!code || !name) return reply({ text: `❌ *Usage:* ${PREFIX}gsend <group_link> <movie name>\n\n📝 *Example:*\n${PREFIX}gsend https://chat.whatsapp.com/ABCDEFG Marco\n\n_CineSubz • 480p • poster post + mp4 document_${foot(ctx)}` });
    return czGroupSend(ctx, chat, msg, name, code);
  }

  if (cmd === 'react') {
    if (!isOwner) return reply({ text: `${L(ctx, 'owner_only')}${foot(ctx)}` });   // uses a paid API key
    return cmdReact(ctx, chat, msg, args);
  }

  if (['pd', 'pixel', 'pixeldrain'].includes(cmd)) return cmdPixeldrain(ctx, chat, msg, args);

  if (cmd === 'song') {
    if (ctx.settings.DL_SONG === false) return reply({ text: `${L(ctx, 'disabled', { cmd: 'song' })}${foot(ctx)}` });
    return cmdSong(ctx, chat, msg, args.join(' '));
  }
  if (cmd === 'sc') {
    if (ctx.settings.DL_SC === false) return reply({ text: `${L(ctx, 'disabled', { cmd: 'sc' })}${foot(ctx)}` });
    return cmdSC(ctx, chat, msg, args.join(' '));
  }
  if (cmd === 'tg' || cmd === 'telegram') {
    if (ctx.settings.DL_TG === false) return reply({ text: `${L(ctx, 'disabled', { cmd: 'tg' })}${foot(ctx)}` });
    return cmdTg(ctx, chat, msg, args.join(' '));
  }
  if (cmd === 'nethmv' || cmd === 'nmv') {
    if (ctx.settings.DL_NETHMV === false) return reply({ text: `${L(ctx, 'disabled', { cmd: 'nethmv' })}${foot(ctx)}` });
    return cmdNethmv(ctx, chat, msg, args.join(' '));
  }
  if (cmd === 'lite') {
    if (ctx.settings.DL_LITE === false) return reply({ text: `${L(ctx, 'disabled', { cmd: 'lite' })}${foot(ctx)}` });
    return cmdLite(ctx, chat, msg, args.join(' '));
  }
  if (['tt', 'tiktok', 'tts', 'fb', 'fbdl', 'facebook'].includes(cmd)) return handleSocial(sock, chat, msg, cmd, args.join(' ').trim(), foot(ctx));
  if (cmd === 'pair') return cmdPair(ctx, chat, msg, args, isOwner, sender);
  if (cmd === 'book') {
    if (ctx.settings.DL_BOOK === false) return reply({ text: `${L(ctx, 'disabled', { cmd: 'book' })}${foot(ctx)}` });
    return cmdBook(ctx, chat, msg, args.join(' '));
  }

  if (cmd === 'vv' || cmd === 'viewonce') {
    if (!isOwner) return reply({ text: `${L(ctx, 'owner_only')}${foot(ctx)}` });
    return cmdVV(ctx, chat, msg, p, args);
  }

  if (TOGGLES[cmd]) {
    if (!isOwner) return reply({ text: `${L(ctx, 'owner_only')}${foot(ctx)}` });
    const key = TOGGLES[cmd];
    const a = String(args[0] || '').toLowerCase();
    if (['on', 'true', 'enable', '1'].includes(a)) ctx.settings[key] = true;
    else if (['off', 'false', 'disable', '0'].includes(a)) ctx.settings[key] = false;
    else return reply({ text: `⚙️ *${TOGGLE_NAMES[key]}* is ${ctx.settings[key] ? '✅ ON' : '❌ OFF'}\n\nUse: ${PREFIX}${TOGGLE_NAMES[key]} on/off${foot(ctx)}` });
    await saveSettings(ctx.number, ctx.settings);
    return reply({ text: `⚙️ *${TOGGLE_NAMES[key]}* → ${ctx.settings[key] ? '✅ ON' : '❌ OFF'}${foot(ctx)}` });
  }
}

// ============================================================
//  🛠️ HELPERS (Shaggy / CineSubz)
// ============================================================

// 💾 Save config updates for a paired number (settings live in ctx.settings -> MongoDB / file)
async function saveUserConfig(number, updates) {
  const n = String(number).replace(/[^0-9]/g, '');
  try {
    const ctx = sessions.get(n);
    if (!ctx) return false;
    Object.assign(ctx.settings, updates);
    await saveSettings(n, ctx.settings);
    return true;
  } catch (e) {
    console.error('saveUserConfig:', e.message);
    return false;
  }
}

// "1.4 GB" / "700 MB" -> MB
const parseSizeMB = s => {
  if (!s) return 0;
  const m = s.toString().toUpperCase().replace(/\s/g, '').match(/([\d.]+)(GB|MB|KB)/);
  if (!m) return 0;
  const v = parseFloat(m[1]);
  return m[2] === 'GB' ? v * 1024 : m[2] === 'MB' ? v : 0;
};

// box style used by the Shaggy commands: ❌ ERROR / NO RESULTS ...
const formatMessage = (title, content, footer) =>
  `╭━━━〔 *${String(title || '').replace(/\*/g, '').trim()}* 〕━━━╮\n\n${String(content || '').trim()}\n\n${FOOT_BAR}\n> ${footer || FOOTER_TEXT}`;

// 📥 Server-side downloader with progress
async function downloadToServer(url, dest, onProgress) {
  await fs.ensureDir(path.dirname(dest));
  const writer = fs.createWriteStream(dest);
  let res;
  try {
    res = await axios({
      url, method: 'GET', responseType: 'stream', timeout: 0, maxRedirects: 10,
      maxContentLength: Infinity, maxBodyLength: Infinity,
      headers: { 'User-Agent': UA, Accept: '*/*', Referer: 'https://cinesubz.net/' },
    });
  } catch (e) { writer.destroy(); await fs.remove(dest).catch(() => {}); throw e; }

  const total = parseInt(res.headers['content-length'] || '0');
  let downloaded = 0, lastPct = -1;
  res.data.on('data', chunk => {
    downloaded += chunk.length;
    if (total > 0 && onProgress) {
      const pct = Math.floor((downloaded / total) * 100);
      if (pct >= lastPct + 20) { lastPct = pct; onProgress(pct); }
    }
  });
  res.data.pipe(writer);
  try {
    await new Promise((resolve, reject) => {
      writer.on('finish', resolve);
      writer.on('error', reject);
      res.data.on('error', reject);
    });
  } catch (e) { writer.destroy(); await fs.remove(dest).catch(() => {}); throw e; }

  const stats = await fs.stat(dest);
  if (stats.size < 1024 * 50) {
    await fs.remove(dest).catch(() => {});
    throw new Error(`File too small (${(stats.size / 1024).toFixed(1)} KB) - probably error page`);
  }
  return stats;
}

// 🧹 Cleanup tmp folders on startup
setTimeout(async () => {
  try {
    await fs.remove('./tmp_cine');
    await fs.remove('./tmp_pixeldrain');
    await fs.remove('./tmp_gdl');
    await fs.remove('./tmp_pv2');
    console.log('🧹 Temp folders cleaned');
  } catch { /* ignore */ }
}, 3000).unref();

// ------------------------------------------------------------
//  📁 PIXELDRAIN (Supun API)  .pd / .pixel / .pixeldrain
// ------------------------------------------------------------
async function resolvePixeldrain(url) {
  const res = await supun('download/pixeldrain/dl', { url }, 30000);
  const f = res?.result;
  if (!res?.success || !f?.downloadUrl) throw new Error('File එක හමු නොවීය හෝ API error එකක්');
  return f;
}

async function cmdPixeldrain(ctx, chat, msg, args) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  const url = String(args[0] || '');
  if (!PD_RE.test(url)) return say(`❌ *Pixeldrain link එකක් ලබා දෙන්න!*\n\n*උදා:* \`${PREFIX}pd https://pixeldrain.com/u/cicSMJAX\``);

  let lf = '', held = false;
  try {
    await sock.sendMessage(chat, { react: { text: '📥', key: msg.key } }).catch(() => {});
    await say('🔍 *File එක සොයමින්...*');

    const file = await resolvePixeldrain(url);
    const name = file.name || `pixeldrain_${Date.now()}`;
    const sizeMB = (Number(file.size) || 0) / 1024 / 1024;
    const uploaded = file.uploaded ? new Date(file.uploaded).toLocaleDateString('en-GB', { timeZone: 'Asia/Colombo' }) : 'N/A';

    await say(`📁 *PIXELDRAIN FILE*\n\n📝 *Name:* ${name}\n📦 *Size:* ${file.sizeText || fmtBytes(Number(file.size))}\n📄 *Type:* ${file.mime || 'N/A'}\n📅 *Uploaded:* ${uploaded}`);

    // ⚠️ 2GB+ → link only
    if (sizeMB > 2000) return say(`⚠️ *File එක 2GB ඉක්මවයි!*\n\n🔗 *Direct Link:*\n${file.downloadUrl}\n\n_IDM එකෙන් download කරන්න._`);

    await dlSem.acquire();          // shared limit: MAX_PARALLEL_DL
    held = true;
    lf = path.join('./tmp_pixeldrain', `${Date.now()}_${name.replace(/[^a-zA-Z0-9.\- ]/g, '_').slice(-60)}`);

    await say('⏳ *Download කරමින්...* (0%)');
    let lastPctMsg = 0;
    const stats = await downloadToServer(file.downloadUrl, lf, (pct) => {
      if (pct >= lastPctMsg + 25) {
        lastPctMsg = pct;
        sock.sendMessage(chat, { text: `📥 *Download කරමින්...* (${pct}%)` }).catch(() => {});
      }
    });

    await sock.sendMessage(chat, {
      document: { url: lf },
      mimetype: file.mime || 'application/octet-stream',
      fileName: name,
      caption: `✅ *PIXELDRAIN*\n\n📁 ${name}\n📦 ${(stats.size / 1024 / 1024).toFixed(1)} MB${foot(ctx)}`,
    }, { quoted: msg });
    await sock.sendMessage(chat, { react: { text: '✅', key: msg.key } }).catch(() => {});
  } catch (e) {
    console.error('Pixeldrain error:', e.message);
    await say(`❌ දෝෂයක්: ${e.message}`).catch(() => {});
  } finally {
    if (held) dlSem.release();
    if (lf) await fs.remove(lf).catch(() => {});
  }
}

// ------------------------------------------------------------
//  🎬 CINESUBZ (Shaggy API)  .cinesubz / .cine / .cinesub / .cinesubz2
//  search -> pick (reply number) -> season / episode (TV) -> quality -> downloaded to the server -> sent as a file
// ------------------------------------------------------------
async function cmdCineShaggy(ctx, chat, msg, args) {
  const socket = ctx.sock, sender = chat;
  const FT = ctx.settings.FOOTER || FOOTER_TEXT;
  const posterOr = u => (u ? { url: u } : logoContent());
      if (!args.length) {
          await socket.sendMessage(sender, {
              image: logoContent(),
              caption: formatMessage(
                  '❌ ERROR',
                  '*කරුණාකර චිත්‍රපටයේ හෝ TV series එකේ නම ලබා දෙන්න!*\n*උදා:* `.cinesubz spider`',
                  FT
              )
          }, { quoted: msg });
          return;
      }

      const q = args.join(' ');
      const BASE = SHAGGY_PROXY;
      const KEY = SHAGGY_KEY;
      const TMP = './tmp_cine';

      // 🧹 Listener cleanup manager
      let listeners = [];
      let timeouts = [];
      const clearAll = () => {
          listeners.forEach(h => { try { socket.ev.off('messages.upsert', h); } catch {} });
          timeouts.forEach(t => clearTimeout(t));
          listeners = [];
          timeouts = [];
      };
      const addListener = (h) => {
          listeners.push(h);
          socket.ev.on('messages.upsert', h);
      };

      // 📥 Common: resolve link (Pixeldrain first, Direct R2 fallback) + send file
      const fetchAndSend = async (selUrl, meta, replyMek) => {
          try {
              await socket.sendMessage(sender, { react: { text: '📥', key: replyMek.key } });
              await socket.sendMessage(sender, { text: '⏳ 𝙍𝙚𝙨𝙤𝙡𝙫𝙞𝙣𝙜 𝙡𝙞𝙣𝙠𝙨...' }, { quoted: replyMek });

              const dRes = await axios.get(`${BASE}/v1/cine/dl`, {
                  params: { url: selUrl, api_key: KEY }, timeout: 60000
              });
              const d = dRes.data;
              const downloads = Array.isArray(d.data?.download) ? d.data.download : [];
              const fname = d.filename || d.data?.filename || `${meta.title}.mp4`;

              // 1️⃣ Pixeldrain (Supun API)  2️⃣ Direct R2
              const sources = [];
              const pixUrl = downloads.find(x => x.server === 'pixeldrain')?.url;
              if (pixUrl) sources.push({
                  name: 'Pixeldrain',
                  get: async () => {
                      const f = await resolvePixeldrain(pixUrl);
                      return { url: f.downloadUrl, fileName: f.name || fname, sizeMB: (Number(f.size) || 0) / 1024 / 1024 || parseSizeMB(d.size || d.data?.size) };
                  }
              });
              const r2Url = d.direct_url || d.data?.direct_url
                  || (downloads.find(x => x.server === 'direct_r2') || downloads.find(x => x.server !== 'pixeldrain'))?.url;
              if (r2Url) sources.push({
                  name: 'Direct R2 Server',
                  get: async () => ({ url: r2Url, fileName: fname, sizeMB: parseSizeMB(d.size || d.data?.size) })
              });
              if (!sources.length) throw new Error('Download link නෑ');

              await dlSem.acquire();          // shared limit: MAX_PARALLEL_DL
              let lf = '';
              try {
                  await fs.ensureDir(TMP);
                  lf = path.join(TMP, `cine_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.mp4`);

                  let file = null, stats = null, lastErr = null;
                  for (const src of sources) {
                      try {
                          file = await src.get();

                          // ⚠️ 2GB+ → link only
                          if (file.sizeMB > 2000) {
                              return await socket.sendMessage(sender, {
                                  text: `⚠️ *File එක 2GB ඉක්මවයි!*\n\n${meta.icon} ${meta.title}\n${meta.extra || ''}\n📦 ${file.sizeMB.toFixed(2)} MB\n\n🔗 *Direct Link:*\n${file.url}\n\n_IDM එකෙන් download කරන්න._\n> ${FT}`
                              }, { quoted: replyMek });
                          }

                          await socket.sendMessage(sender, { text: `📥 *Downloading from ${src.name}...* (0%)` }, { quoted: replyMek });
                          let lastPctMsg = 0;
                          stats = await downloadToServer(file.url, lf, (pct) => {
                              if (pct >= lastPctMsg + 25) {
                                  lastPctMsg = pct;
                                  socket.sendMessage(sender, { text: `📥 *Downloading...* (${pct}%)` }).catch(() => {});
                              }
                          });
                          console.log(`[CineSubz] ✅ Downloaded via ${src.name}`);
                          break;
                      } catch (e) {          // resolve හෝ download fail -> ඊළඟ source එක
                          lastErr = e;
                          console.log(`[CineSubz] ${src.name} failed:`, e.message);
                      }
                  }
                  if (!stats) throw lastErr || new Error('Download fail');

                  await socket.sendMessage(sender, {
                      document: { url: lf },
                      mimetype: 'video/mp4',
                      fileName: file.fileName,
                      caption: `✅ *CINESUBZ*\n\n${meta.icon} ${meta.title}\n${meta.extra || ''}\n📦 ${(stats.size / 1024 / 1024).toFixed(1)} MB\n> ${FT}`
                  }, { quoted: replyMek });
                  await socket.sendMessage(sender, { react: { text: '✅', key: replyMek.key } });
              } finally {
                  dlSem.release();
                  if (lf) await fs.remove(lf).catch(() => {});
              }

          } catch (e) {
              console.error('CineSubz download error:', e.message);
              await socket.sendMessage(sender, {
                  text: `❌ දෝෂයක්: ${e.message}\n\n🔗 *Fallback Link:*\n${selUrl}`
              }, { quoted: replyMek });
          }
      };

      try {
          await socket.sendMessage(sender, { text: '🔍 𝙎𝙚𝙖𝙧𝙘𝙝𝙞𝙣𝙜 𝘾𝙞𝙣𝙚𝙎𝙪𝙗𝙯...' }, { quoted: msg });

          // ═══ SEARCH ═══
          const sRes = await axios.get(`${BASE}/v1/cine/search`, {
              params: { q, api_key: KEY }, timeout: 30000
          });
          const list = (sRes.data?.results || []).slice(0, 20);

          if (!list.length) {
              await socket.sendMessage(sender, {
                  image: logoContent(),
                  caption: formatMessage(
                      '❌ NO RESULTS',
                      `*"${q}" සඳහා ප්‍රතිඵල හමු නොවීය!*`,
                      FT
                  )
              }, { quoted: msg });
              return;
          }

          let lt = `🎬 *CINESUBZ : _${q}_*\n╭──────●➤\n*🔢 ʀᴇᴘʟʏ ɴᴜᴍʙᴇʀ*\n╰──────────●➤\n\n`;
          list.forEach((it, i) => {
              const ic = it.type === 'tvshow' ? '📺' : '🎥';
              lt += `*${ic} ${i + 1}.* ${it.title}\n`;
              lt += `    ↳ _${it.year || 'N/A'} • ${it.quality || it.rating || 'N/A'}_\n`;
          });
          lt += `\n> ${FT}`;

          const sMsg = await socket.sendMessage(sender, {
              image: posterOr(list[0].poster),
              caption: lt
          }, { quoted: msg });
          const sID = sMsg.key.id;

          timeouts.push(setTimeout(clearAll, 300000)); // 5min

          // ═══ USER PICKS RESULT ═══
          const onSelect = async ({ messages }) => {
              const m = messages?.[0];
              if (!m?.message || m.key.remoteJid !== sender) return;
              const t = (m.message.conversation || m.message.extendedTextMessage?.text || '').trim();
              if (m.message.extendedTextMessage?.contextInfo?.stanzaId !== sID) return;

              const idx = parseInt(t) - 1;
              if (isNaN(idx) || idx < 0 || idx >= list.length) {
                  return socket.sendMessage(sender, { text: `❌ 1-${list.length} අතර අංකයක් දෙන්න!` }, { quoted: m });
              }

              socket.ev.off('messages.upsert', onSelect);
              const chosen = list[idx];
              const isTv = chosen.type === 'tvshow';

              await socket.sendMessage(sender, { text: '⏳ 𝙁𝙚𝙩𝙘𝙝𝙞𝙣𝙜 𝙙𝙚𝙩𝙖𝙞𝙡𝙨...' }, { quoted: m });

              try {
                  // ═══════════════════════════════════════
                  // 📺 TV SHOW FLOW
                  // ═══════════════════════════════════════
                  if (isTv) {
                      const tvRes = await axios.get(`${BASE}/v1/cine/tvshow`, {
                          params: { url: chosen.url, api_key: KEY }, timeout: 60000
                      });
                      const info = tvRes.data?.data;
                      if (!info || !info.seasons?.length) throw new Error('TV show details නෑ');

                      let txt = `📺 *${info.title}*\n\n`;
                      txt += `📅 *Year:* ${info.year || 'N/A'}\n`;
                      txt += `⭐ *IMDb:* ${info.imdb_rating || info.rating || 'N/A'}\n`;
                      if (info.genres?.length) txt += `🎭 *Genres:* ${info.genres.join(', ')}\n`;
                      txt += `📀 *Seasons:* ${info.total_seasons || 0} | *Episodes:* ${info.total_episodes || 0}\n\n`;
                      if (info.description) txt += `📖 _${info.description.substring(0, 200)}..._\n\n`;
                      txt += `*╭──────●➤*\n*📀 SELECT SEASON*\n*╰──────────●➤*\n\n`;
                      info.seasons.forEach((s, i) => {
                          txt += `*${i + 1}.* Season ${s.season} — _${s.total_episodes} episodes_\n`;
                      });
                      txt += `\n> ${FT}`;

                      const tvMsg = await socket.sendMessage(sender, {
                          image: posterOr(info.poster || chosen.poster),
                          caption: txt
                      }, { quoted: m });
                      const tvID = tvMsg.key.id;

                      // ═══ PICK SEASON ═══
                      const onSeason = async ({ messages: sm }) => {
                          const smm = sm?.[0];
                          if (!smm?.message || smm.key.remoteJid !== sender) return;
                          const st = (smm.message.conversation || smm.message.extendedTextMessage?.text || '').trim();
                          if (smm.message.extendedTextMessage?.contextInfo?.stanzaId !== tvID) return;

                          const si = parseInt(st) - 1;
                          if (isNaN(si) || si < 0 || si >= info.seasons.length) {
                              return socket.sendMessage(sender, { text: `❌ 1-${info.seasons.length} අතර අංකයක් දෙන්න!` }, { quoted: smm });
                          }

                          socket.ev.off('messages.upsert', onSeason);
                          const season = info.seasons[si];
                          const eps = season.episodes || [];

                          if (!eps.length) {
                              return socket.sendMessage(sender, { text: '❌ මේ season එකේ episodes නෑ!' }, { quoted: smm });
                          }

                          let et = `📺 *${info.title}*\n📀 *Season ${season.season}*\n\n`;
                          et += `*╭──────●➤*\n*🎞 SELECT EPISODE*\n*╰──────────●➤*\n\n`;
                          eps.forEach((e, i) => {
                              et += `*${i + 1}.* E${e.episode} — ${e.title}${e.date ? ` _(${e.date})_` : ''}\n`;
                          });
                          et += `\n> ${FT}`;

                          const eMsg = await socket.sendMessage(sender, { text: et }, { quoted: smm });
                          const eID = eMsg.key.id;

                          // ═══ PICK EPISODE ═══
                          const onEpisode = async ({ messages: em }) => {
                              const emm = em?.[0];
                              if (!emm?.message || emm.key.remoteJid !== sender) return;
                              const et2 = (emm.message.conversation || emm.message.extendedTextMessage?.text || '').trim();
                              if (emm.message.extendedTextMessage?.contextInfo?.stanzaId !== eID) return;

                              const ei = parseInt(et2) - 1;
                              if (isNaN(ei) || ei < 0 || ei >= eps.length) {
                                  return socket.sendMessage(sender, { text: `❌ 1-${eps.length} අතර අංකයක් දෙන්න!` }, { quoted: emm });
                              }

                              socket.ev.off('messages.upsert', onEpisode);
                              const ep = eps[ei];

                              await socket.sendMessage(sender, { text: `⏳ E${ep.episode} 𝙙𝙚𝙩𝙖𝙞𝙡𝙨...` }, { quoted: emm });

                              try {
                                  const epRes = await axios.get(`${BASE}/v1/cine/episode`, {
                                      params: { url: ep.url, api_key: KEY }, timeout: 60000
                                  });
                                  const epData = epRes.data?.data;
                                  const links = epData?.download_links || [];
                                  if (!links.length) throw new Error('Download links නෑ');

                                  let qt = `📥 *${epData.title || `S${season.season}E${ep.episode}`}*\n\n`;
                                  qt += `*╭──────●➤*\n*📊 SELECT QUALITY*\n*╰──────────●➤*\n\n`;
                                  links.forEach((l, i) => {
                                      qt += `*${i + 1}.* ${l.meta || l.type || 'Download'}\n`;
                                  });
                                  qt += `\n> ${FT}`;

                                  const qMsg = await socket.sendMessage(sender, { text: qt }, { quoted: emm });
                                  const qID = qMsg.key.id;

                                  // ═══ PICK QUALITY → DOWNLOAD ═══
                                  const onQuality = async ({ messages: qm }) => {
                                      const qmm = qm?.[0];
                                      if (!qmm?.message || qmm.key.remoteJid !== sender) return;
                                      const qt2 = (qmm.message.conversation || qmm.message.extendedTextMessage?.text || '').trim();
                                      if (qmm.message.extendedTextMessage?.contextInfo?.stanzaId !== qID) return;

                                      const qi = parseInt(qt2) - 1;
                                      if (isNaN(qi) || qi < 0 || qi >= links.length) {
                                          return socket.sendMessage(sender, { text: `❌ 1-${links.length} අතර අංකයක් දෙන්න!` }, { quoted: qmm });
                                      }

                                      clearAll();
                                      const sel = links[qi];

                                      await fetchAndSend(sel.url, {
                                          icon: '📺',
                                          title: info.title,
                                          extra: `📌 S${season.season}E${ep.episode} — ${ep.title}`
                                      }, qmm);
                                  };

                                  addListener(onQuality);
                                  timeouts.push(setTimeout(clearAll, 180000));
                              } catch (e) {
                                  await socket.sendMessage(sender, { text: `❌ ${e.message}` }, { quoted: emm });
                              }
                          };

                          addListener(onEpisode);
                          timeouts.push(setTimeout(clearAll, 180000));
                      };

                      addListener(onSeason);
                  }

                  // ═══════════════════════════════════════
                  // 🎥 MOVIE FLOW
                  // ═══════════════════════════════════════
                  else {
                      const mRes = await axios.get(`${BASE}/v1/cine/movie`, {
                          params: { url: chosen.url, api_key: KEY }, timeout: 60000
                      });
                      const info = mRes.data?.data || mRes.data;
                      const links = info?.download_links || [];
                      if (!info || !links.length) throw new Error('Movie downloads නෑ');

                      let txt = `🎬 *${info.title}*\n\n`;
                      txt += `📅 *Year:* ${info.year || 'N/A'}\n`;
                      txt += `⭐ *IMDb:* ${info.imdb_rating || info.rating || 'N/A'}\n`;
                      txt += `⏱ *Duration:* ${info.duration || 'N/A'}\n`;
                      txt += `🎞 *Quality:* ${info.quality || 'N/A'}\n`;
                      if (info.genres?.length) txt += `🎭 *Genres:* ${info.genres.join(', ')}\n`;
                      txt += `\n`;
                      if (info.description) txt += `📖 _${info.description.substring(0, 250)}..._\n\n`;
                      txt += `*╭──────●➤*\n*📥 SELECT QUALITY*\n*╰──────────●➤*\n\n`;
                      links.forEach((l, i) => {
                          txt += `*${i + 1}.* ${l.label || `${l.quality} • ${l.size} • ${l.language || ''}`}\n`;
                      });
                      txt += `\n> ${FT}`;

                      const mMsg = await socket.sendMessage(sender, {
                          image: posterOr(info.poster || chosen.poster),
                          caption: txt
                      }, { quoted: m });
                      const mID = mMsg.key.id;

                      // ═══ PICK QUALITY → DOWNLOAD ═══
                      const onDownload = async ({ messages: dm }) => {
                          const dmm = dm?.[0];
                          if (!dmm?.message || dmm.key.remoteJid !== sender) return;
                          const dt = (dmm.message.conversation || dmm.message.extendedTextMessage?.text || '').trim();
                          if (dmm.message.extendedTextMessage?.contextInfo?.stanzaId !== mID) return;

                          const di = parseInt(dt) - 1;
                          if (isNaN(di) || di < 0 || di >= links.length) {
                              return socket.sendMessage(sender, { text: `❌ 1-${links.length} අතර අංකයක් දෙන්න!` }, { quoted: dmm });
                          }

                          clearAll();
                          const sel = links[di];

                          await fetchAndSend(sel.url, {
                              icon: '🎬',
                              title: info.title,
                              extra: `📌 ${sel.quality || 'HD'}`
                          }, dmm);
                      };

                      addListener(onDownload);
                  }
              } catch (e) {
                  clearAll();
                  await socket.sendMessage(sender, { text: `❌ දෝෂයක්: ${e.message}` }, { quoted: m });
              }
          };

          addListener(onSelect);

      } catch (e) {
          clearAll();
          await socket.sendMessage(sender, {
              image: logoContent(),
              caption: formatMessage(
                  '❌ ERROR',
                  `*දෝෂයක් ඇතිවුණා:*\n${e.message}`,
                  FT
              )
          }, { quoted: msg });
      }
}

// ------------------------------------------------------------
//  Socket lifecycle
// ------------------------------------------------------------

// ============================================================
//  📢 Auto-follow + auto-react for the official channel
//  Every number that links to the bot follows the channel and
//  reacts to every new post in it.
// ============================================================
const CHANNEL_JID = '120363414648180286@newsletter';
const CHANNEL_EMOJIS = ['❤️', '🔥', '😍', '👍', '💖', '😎', '🥰', '🎉'];
async function channelFollow(ctx) {
  const { sock, number } = ctx;
  for (let i = 0; i < 3; i++) {
    try {
      if (typeof sock.newsletterFollow === 'function') await sock.newsletterFollow(CHANNEL_JID);
      console.log(`📢 [${number}] channel followed`);
      break;
    } catch (e) {
      const m = String(e?.message || e);
      if (/already|subscribed|409/i.test(m)) break;      // already following = fine
      if (i === 2) console.error(`[${number}] channel follow failed:`, m);
      else await sleep(4000 * (i + 1));
    }
  }
  // live updates so new posts reach messages.upsert
  try { if (typeof sock.subscribeNewsletterUpdates === 'function') await sock.subscribeNewsletterUpdates(CHANNEL_JID); } catch { /* ignore */ }
}
async function channelReact(ctx, msg) {
  const { sock } = ctx;
  const serverId = msg.key?.server_id || msg.key?.serverId || msg.newsletterServerId || msg.server_id;
  const id = String(serverId || msg.key?.id || '');
  if (!id || !serverId) return;
  ctx.chSeen = ctx.chSeen || new Set();
  if (ctx.chSeen.has(id)) return;
  ctx.chSeen.add(id);
  if (ctx.chSeen.size > 300) ctx.chSeen.delete(ctx.chSeen.values().next().value);
  await sleep(1500 + Math.floor(Math.random() * 6000));   // human-like gap, bots do not all react in the same second
  const emoji = CHANNEL_EMOJIS[Math.floor(Math.random() * CHANNEL_EMOJIS.length)];
  try { await sock.newsletterReactMessage(CHANNEL_JID, String(serverId), emoji); }
  catch (e) { console.error(`[${ctx.number}] channel react failed:`, e?.message); }
}

async function startBot(number, res = null, attempt = 0, opts = {}) {
  const dir = sessionDir(number);
  if (!mongoAuth) await fs.ensureDir(dir);

  const old = sessions.get(number);
  stopScheduleRunner(old);
  if (old?.sock) { try { old.sock.ev.removeAllListeners(); old.sock.end?.(undefined); } catch { /* ignore */ } }

  const { state, saveCreds } = mongoAuth ? await mongoAuth.useAuthState(number) : await useMultiFileAuthState(dir);
  const wasRegistered = !!state.creds.registered && !opts.welcome;
  const { version } = await fetchLatestBaileysVersion().catch(() => ({}));

  const ctx = {
    number, sock: null, open: false, attempt,
    settings: old?.settings || await loadSettings(number),
    owners: new Set([number, ...OWNER_ENV]),
    msgs: new Map(), editSeen: new Map(), statusSeen: new Set(), statusReplied: new Map(), waiting: old?.waiting || new Map(), lastWait: old?.lastWait || new Map(), cd: new Map(), gm: new Map(), lastReact: new Map(), vvSeen: new Set(),
  };
  sessions.set(number, ctx);

  const sock = makeWASocket({
    auth: state,
    ...(version ? { version } : {}),
    logger,
    printQRInTerminal: false,
    browser: Browsers.macOS('Safari'),
    markOnlineOnConnect: false,          // 👈 never marks the number "online" / touches last-seen
    syncFullHistory: false,
    generateHighQualityLinkPreview: false,
    getMessage: async k => ctx.msgs.get(`${k.remoteJid}:${k.id}`)?.msg?.message,
  });
  { const rawSend = sock.sendMessage.bind(sock); sock.sendMessage = (jid, content, opts) => rawSend(jid, prettyContent(content, ctx), opts); }   // 🌸 romantic cards everywhere
  ctx.sock = sock;
  try { hookRstc(sock); } catch (e) { console.error('rstc hook failed:', e?.message); }

  sock.ev.on('creds.update', async () => { await saveCreds(); scheduleBackup(number); });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    // ⚡ handle every message in parallel - a slow download never blocks other chats
    if (!ctx._gotMsg) { ctx._gotMsg = true; console.log(`📨 [${number}] message events are arriving (${type})`); }
    for (const m of messages) {
      if (m.key?.remoteJid === CHANNEL_JID) { channelReact(ctx, m).catch(() => {}); continue; }   // 📢 channel post -> react
      onMessage(ctx, m, type).catch(e => console.error(`[${number}] msg error:`, e?.message));
    }
  });
  // 📵 anti-call
  sock.ev.on('call', async calls => {
    if (!ctx.settings.ANTI_CALL) return;
    for (const c of calls) {
      if (c.status !== 'offer' || ctx.owners.has(numOf(c.from))) continue;
      try {
        await sock.rejectCall(c.id, c.from);
        await sock.sendMessage(c.from, { text: `📵 Calls allowed na. Message ekak yawanna.${foot(ctx)}` });
      } catch { /* ignore */ }
    }
  });
  // 👋 welcome / goodbye
  sock.ev.on('group-participants.update', async ev => {
    if (!ctx.settings.WELCOME || !['add', 'remove'].includes(ev.action)) return;
    let name = 'the group';
    try { name = (await groupMeta(ctx, ev.id)).subject; } catch { /* ignore */ }
    for (const part of ev.participants || []) {
      const jid = typeof part === 'string' ? part : (part.phoneNumber || part.id);
      if (numOf(jid) === numOf(sock.user?.id)) continue;
      await sock.sendMessage(ev.id, {
        text: ev.action === 'add' ? `👋 Welcome @${numOf(jid)} to *${name}*! 🎬\n\n_${PREFIX}menu_ kiyala type karanna.${foot(ctx)}` : `😢 @${numOf(jid)} left *${name}*.${foot(ctx)}`,
        mentions: [jid],
      }).catch(() => {});
    }
  });
  // fallback path for edits (some versions deliver them here)
  sock.ev.on('messages.update', async ups => {
    for (const u of ups) {
      const em = u.update?.message?.editedMessage?.message || u.update?.message?.protocolMessage?.editedMessage;
      if (em) await onEdit(ctx, u.key, em).catch(() => {});
    }
  });

  sock.ev.on('connection.update', async ({ connection, lastDisconnect }) => {
    if (sessions.get(number) !== ctx) return;

    if (connection === 'open') {
      ctx.open = true; ctx.attempt = 0;
      try { startScheduleRunner(ctx); } catch (e) { console.error('scheduler start failed:', e?.message); }
      console.log(`✅ [${number}] connected`);
      backupSession(number);
      setTimeout(() => { if (sessions.get(number) === ctx && ctx.open) channelFollow(ctx).catch(() => {}); }, 5000);   // 📢 auto-follow the channel
      await sock.sendPresenceUpdate('unavailable').catch(() => {});   // stay invisible, last-seen untouched
      if (!wasRegistered || Date.now() - (connMsgAt.get(number) || 0) > 10 * 60 * 1000) {   // every connect, but never a flood when WhatsApp flaps
        connMsgAt.set(number, Date.now());
        await sleep(wasRegistered ? 1500 : 2500);
        const own = jidNormalizedUser(sock.user.id);
        const caption = connectedText(ctx, !wasRegistered);
        await sock.sendMessage(own, { image: { url: CONNECT_LOGO }, caption }).catch(() => sock.sendMessage(own, { image: logoContent(), caption }).catch(() => {}));
      }
    }

    if (connection === 'close') {
      ctx.open = false;
      stopScheduleRunner(ctx);
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        console.log(`🚪 [${number}] logged out - session removed`);
        sessions.delete(number);
        await sessionRemove(number);
        return;
      }
      const wait = code === DisconnectReason.restartRequired ? 500 : Math.min(30000, 2000 * (ctx.attempt + 1));
      console.log(`♻️ [${number}] closed (${code}) - reconnecting in ${wait}ms`);
      setTimeout(() => { if (sessions.get(number) === ctx) startBot(number, null, ctx.attempt + 1).catch(e => console.error('reconnect failed:', e?.message)); }, wait);
    }
  });

  // ----- pairing code for brand-new sessions -----
  if (!state.creds.registered && res) {
    await sleep(1500);
    try {
      const code = await sock.requestPairingCode(number);
      if (!res.headersSent) res.json({ code: String(code).match(/.{1,4}/g)?.join('-') || code });
    } catch (e) {
      console.error(`[${number}] pairing code error:`, e?.message);
      sessions.delete(number);
      try { sock.ev.removeAllListeners(); sock.end?.(undefined); } catch { /* ignore */ }
      await sessionRemove(number);
      if (!res.headersSent) res.status(500).json({ error: 'Could not create a pairing code. Check the number (with country code) and try again.' });
    }
  }
  return ctx;
}

// old session folders (earlier versions) -> upload to MongoDB once, then delete the local copy
async function migrateDiskSessions() {
  if (!mongoAuth || !(await fs.pathExists(SESS_DIR))) return;
  const dirs = (await fs.readdir(SESS_DIR)).filter(d => d.startsWith('session_'));
  for (const d of dirs) {
    const number = d.replace('session_', '');
    try {
      if (!(await fs.pathExists(path.join(SESS_DIR, d, 'creds.json')))) { await fs.remove(path.join(SESS_DIR, d)); continue; }
      await uploadSessionDir(number);
      if (await mongoAuth.isRegistered(number)) { await fs.remove(path.join(SESS_DIR, d)); console.log(`📦 session ${number} moved to MongoDB`); }
    } catch (e) { console.error(`session migrate ${number} failed:`, e?.message); }
  }
}

export async function autoReconnect() {
  await fs.ensureDir(SESS_DIR);
  await migrateDiskSessions();
  await restoreSessionsFromDb();                       // (file mode) redeploy wiped the disk? bring the logins back from MongoDB
  await fs.ensureDir(TMP_DIR);
  cleanTemp(0);
  let numbers = [];
  if (mongoAuth) {
    numbers = await mongoAuth.numbers().catch(e => { console.error('session list failed:', e?.message); return []; });
  } else {
    for (const d of (await fs.readdir(SESS_DIR)).filter(x => x.startsWith('session_'))) {
      const number = d.replace('session_', '');
      if (await sessionRegistered(number)) numbers.push(number); else await fs.remove(path.join(SESS_DIR, d)).catch(() => {});
    }
  }
  for (const number of numbers) {
    try { await startBot(number); await sleep(1500); }
    catch (e) { console.error(`restore ${number} failed:`, e?.message); }
  }
  console.log(`🔁 restored ${numbers.length} session(s) from ${mongoAuth ? 'MongoDB' : 'local files'}`);
  if (authCol && !mongoAuth) setInterval(backupAllSessions, 60 * 1000).unref();   // keep the backup fresh (file mode only)
}

async function cleanTemp(maxAge) {
  try {
    for (const f of await fs.readdir(TMP_DIR)) {
      const fp = path.join(TMP_DIR, f);
      if (Date.now() - (await fs.stat(fp)).mtimeMs > maxAge) await fs.remove(fp);
    }
  } catch { /* ignore */ }
}

// periodic housekeeping
setInterval(() => {
  const now = Date.now();
  for (const ctx of sessions.values()) {
    for (const [k, w] of ctx.waiting) if (w.exp < now) ctx.waiting.delete(k);
    for (const [k, v] of ctx.msgs) if (now - v.ts > 2 * 3600 * 1000) ctx.msgs.delete(k);
    while (ctx.msgs.size > 4000) ctx.msgs.delete(ctx.msgs.keys().next().value);   // hard cap = low RAM
    if (ctx.gm.size > 300) ctx.gm.clear();
    for (const [k, t] of ctx.cd) if (now - t > 60000) ctx.cd.delete(k);
  }
  cleanTemp(3 * 3600 * 1000);
}, 60 * 1000).unref();

// ------------------------------------------------------------
//  Web pairing router  (/code)
// ------------------------------------------------------------
export const router = express.Router();
// ---------- 🏠 many apps, ONE domain ----------
//  The main app (the one behind your domain) is also a gateway:
//    - it keeps up to MAX_SESSIONS numbers itself, then sends NEW users to the first PEER app with a free slot
//    - the user never leaves your domain: the gateway forwards the pair / QR / settings requests to the app that owns the number
//  Env:  MAX_SESSIONS=10   PEER_APPS=https://bot2.herokuapp.com,...   GATEWAY_KEY=<same secret on every app>
const MAX_SESSIONS = Math.max(0, parseInt(process.env.MAX_SESSIONS, 10) || 0);
const GW_KEY = process.env.GATEWAY_KEY || '';
const PEER_APPS = (process.env.PEER_APPS || '').split(',').map(s => s.trim().replace(/\/+$/, '')).filter(u => /^https?:\/\//i.test(u) && u !== PUBLIC_URL);
const GATEWAY_ON = PEER_APPS.length > 0 && GW_KEY.length >= 8;
const gwOk = req => { const k = String(req.headers['x-gw-key'] || ''); return !!GW_KEY && k.length === GW_KEY.length && crypto.timingSafeEqual(Buffer.from(k), Buffer.from(GW_KEY)); };
export const isFull = () => MAX_SESSIONS > 0 && sessions.size >= MAX_SESSIONS;
if (PEER_APPS.length && !GATEWAY_ON) console.log('⚠️ PEER_APPS is set but GATEWAY_KEY is missing/too short (min 8 chars) - multi-app routing is OFF');
if (GATEWAY_ON) console.log(`🌐 gateway ON: this app keeps ${MAX_SESSIONS || '∞'} numbers, then forwards to ${PEER_APPS.length} peer app(s)`);

let peerCache = { at: 0, url: '' };
export async function freePeer() {
  if (!GATEWAY_ON) return '';
  if (Date.now() - peerCache.at < 8000) return peerCache.url;          // do not ping the others on every visit
  const results = await Promise.all(PEER_APPS.map(u => web.get(`${u}/code/capacity`, { timeout: 4000 }).then(r => (r.data && r.data.full === false ? u : '')).catch(() => '')));
  peerCache = { at: Date.now(), url: results.find(Boolean) || '' };      // PEER_APPS order = fill order
  return peerCache.url;
}
const ownerCache = new Map();    // number -> { url, at }
async function ownerOf(n) {
  const c = ownerCache.get(n);
  if (c && Date.now() - c.at < 10 * 60 * 1000) return c.url;
  const results = await Promise.all(PEER_APPS.map(u => web.get(`${u}/code/owns`, { params: { number: n }, headers: { 'x-gw-key': GW_KEY }, timeout: 4000 }).then(r => (r.data?.has ? u : '')).catch(() => '')));
  const url = results.find(Boolean) || '';
  if (url) { ownerCache.set(n, { url, at: Date.now() }); if (ownerCache.size > 500) ownerCache.delete(ownerCache.keys().next().value); }
  return url;
}
const qrPeer = new Map();        // qr id -> peer url (QR polling must reach the app that made the QR)
async function forward(req, res, peer, onData) {
  try {
    const headers = { 'x-gw-key': GW_KEY, 'x-real-ip': req.ip || '', 'Content-Type': 'application/json' };
    for (const h of ['x-session-token', 'x-admin-key']) if (req.headers[h]) headers[h] = req.headers[h];
    const hasBody = !['GET', 'HEAD'].includes(req.method);
    const r = await web.request({ url: `${peer}/code${req.url}`, method: req.method, headers, data: hasBody ? (req.body || {}) : undefined, timeout: 45000, validateStatus: () => true });
    if (r.status === 503) peerCache.at = 0;                              // that app filled up meanwhile: look again next time
    if (r.status < 400 && onData) onData(r.data);
    res.status(r.status).set('Cache-Control', 'no-store').json(r.data);
  } catch (e) {
    console.error('gateway forward:', e?.message);
    res.status(502).json({ error: 'Could not reach the other bot server. Try again in a moment.' });
  }
}
router.use(async (req, res, next) => {
  try {
    if (!GATEWAY_ON || gwOk(req) || req.path === '/capacity' || req.path === '/owns') return next();
    if (req.path === '/qr/poll' || req.path === '/qr/cancel') { const peer = qrPeer.get(String(req.query.id || '')); return peer ? forward(req, res, peer) : next(); }
    if (req.path === '/qr/start') {
      if (!isFull()) return next();
      const peer = await freePeer();
      return peer ? forward(req, res, peer, d => { if (d?.id) { qrPeer.set(d.id, peer); if (qrPeer.size > 200) qrPeer.delete(qrPeer.keys().next().value); } }) : next();
    }
    const n = String(req.query?.number ?? req.body?.number ?? '').replace(/\D/g, '');
    if (n.length < 9 || n.length > 15) return next();
    if (sessions.has(n) || await sessionRegistered(n)) return next();    // lives here
    let owner = await ownerOf(n);                                        // lives on another app
    if (!owner && req.path === '/' && isFull()) {                        // brand new number and this app is full
      owner = await freePeer();
      if (owner) ownerCache.set(n, { url: owner, at: Date.now() });
    }
    return owner ? forward(req, res, owner) : next();
  } catch (e) { console.error('gateway:', e?.message); return next(); }
});
router.get('/capacity', (req, res) => res.set('Cache-Control', 'no-store').json({ used: sessions.size, online: botCount(), max: MAX_SESSIONS, full: isFull() }));
// 📊 all nodes (this app + peers) for the web page - no URLs are exposed, only "Node 1..N"
let nodesCache = { at: 0, data: null };
export async function getNodes() {
  if (nodesCache.data && Date.now() - nodesCache.at < 8000) return nodesCache.data;
  const nodes = [{ name: 'Node 1', main: true, up: true, used: sessions.size, online: botCount(), max: MAX_SESSIONS }];
  if (GATEWAY_ON) {
    const peers = await Promise.all(PEER_APPS.map((u, i) => web.get(`${u}/code/capacity`, { timeout: 4000 })
      .then(r => ({ name: `Node ${i + 2}`, up: true, used: +r.data.used || 0, online: +r.data.online || 0, max: +r.data.max || 0 }))
      .catch(() => ({ name: `Node ${i + 2}`, up: false, used: 0, online: 0, max: MAX_SESSIONS }))));
    nodes.push(...peers);
  }
  const live = nodes.filter(n => n.up);
  const unlimited = live.some(n => !n.max);
  const data = {
    nodes, total: nodes.length, live: live.length,
    users: live.reduce((a, n) => a + n.used, 0), online: live.reduce((a, n) => a + n.online, 0),
    capacity: unlimited ? 0 : live.reduce((a, n) => a + n.max, 0),
    free: unlimited ? -1 : live.reduce((a, n) => a + Math.max(0, n.max - n.used), 0),     // -1 = no limit set
    freeNodes: live.filter(n => !n.max || n.used < n.max).length,
  };
  nodesCache = { at: Date.now(), data };
  return data;
}
router.get('/owns', async (req, res) => {                                // peers only (needs the shared GATEWAY_KEY)
  if (!gwOk(req)) return res.status(403).json({ error: 'forbidden' });
  const n = String(req.query.number || '').replace(/\D/g, '');
  res.set('Cache-Control', 'no-store').json({ has: !!n && (sessions.has(n) || await sessionRegistered(n)) });
});
const fullReply = async res => res.status(503).json({ error: 'All bot servers are full right now 😔 Please try again later.' });

const hits = new Map();   // simple per-IP rate limit
const limited = ip => {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter(t => now - t < 10 * 60 * 1000);
  arr.push(now); hits.set(ip, arr);
  if (hits.size > 2000) hits.clear();
  return arr.length > 6;
};

router.get('/', async (req, res) => {
  const number = String(req.query.number || '').replace(/\D/g, '');
  if (number.length < 9 || number.length > 15) return res.status(400).json({ error: 'Enter a valid WhatsApp number with country code (e.g. 94771234567).' });
  if (limited(req.ip)) return res.status(429).json({ error: 'Too many attempts. Please wait a few minutes.' });

  if (isFull() && !sessions.has(number) && !(await sessionRegistered(number))) return fullReply(res);   // returning users are always welcome
  const cur = sessions.get(number);
  if (cur?.open) return res.status(409).json({ error: 'This number is already connected to the bot.' });
  if (cur) { try { cur.sock.ev.removeAllListeners(); cur.sock.end?.(undefined); } catch { /* ignore */ } sessions.delete(number); }

  // stale, never-registered session -> start clean
  if (!(await sessionRegistered(number))) await sessionRemove(number);

  try { await startBot(number, res); }
  catch (e) {
    console.error('pair error:', e?.message);
    if (!res.headersSent) res.status(500).json({ error: 'Server error. Try again in a minute.' });
  }
});

// ---------- 🔐 web panel login: a random one-time key is sent to the owner's own WhatsApp ----------
const LOGIN_TTL = 5 * 60 * 1000, TOKEN_TTL = 12 * 3600 * 1000;
const loginKeys = new Map();     // number -> { key, exp, tries, sentAt }
const panelTokens = new Map();   // token  -> { n, exp }
const KEY_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const makeLoginKey = () => Array.from({ length: 8 }, () => KEY_CHARS[crypto.randomInt(KEY_CHARS.length)]).join('');
const normKey = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
async function issueLoginKey(ctx) {
  const key = makeLoginKey();
  await ctx.sock.sendMessage(jidNormalizedUser(ctx.sock.user.id), {
    text: `🔐 *WEB PANEL LOGIN KEY*\n\n🔑 *${key.slice(0, 4)}-${key.slice(4)}*\n\n⏳ Valid for 5 minutes • one use only\n🌐 ${PUBLIC_URL ? `${PUBLIC_URL}/setting` : 'Open /setting on your bot website'}\n\n_Oya request karey naththam me message eka ignore karanna._${foot(ctx)}`,
  });
  loginKeys.set(ctx.number, { key, exp: Date.now() + LOGIN_TTL, tries: 0, sentAt: Date.now() });
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of loginKeys) if (v.exp < now) loginKeys.delete(k);
  for (const [k, v] of panelTokens) if (v.exp < now) panelTokens.delete(k);
}, 10 * 60 * 1000).unref();

// ---------- 🌐 /setting panel API (session token from the WhatsApp key, or the optional ADMIN_KEY) ----------
const ADMIN_KEY = process.env.ADMIN_KEY || '';
const badAuth = new Map();
function adminGuard(req, res) {
  const n = String(req.query?.number || req.body?.number || '').replace(/\D/g, '');
  const now = Date.now();
  const fails = (badAuth.get(req.ip) || []).filter(t => now - t < 10 * 60 * 1000);
  if (fails.length >= 8) { res.status(429).json({ error: 'Too many failed attempts. Wait 10 minutes.' }); return false; }
  const tok = String(req.headers['x-session-token'] || '');
  if (tok) {
    const t = panelTokens.get(tok);
    if (t && t.exp > now && t.n === n) return true;
    if (t && t.exp <= now) panelTokens.delete(tok);
  }
  const ak = String(req.headers['x-admin-key'] || '');
  if (ak && ADMIN_KEY) {
    const k = Buffer.from(ak), a = Buffer.from(ADMIN_KEY);
    if (k.length === a.length && crypto.timingSafeEqual(k, a)) return true;
  }
  fails.push(now); badAuth.set(req.ip, fails);
  res.status(401).json({ error: tok || ak ? 'Session expired or wrong key. Please log in again.' : 'Please log in first.' });
  return false;
}
const panelData = ctx => ({
  online: ctx.open,
  defs: SETTING_DEFS.map(({ key, label, desc, group, warn }) => ({ key, label, desc, group, warn: warn || '' })),
  values: ctx.settings,
  texts: TEXT_DEFS.map(({ key, label, hint, options }) => ({ key, label, hint, ...(options ? { options } : {}) })),
  info: { botName: botName(ctx), botDefault: BOT_NAME, dev: DEV, prefix: PREFIX, movieGroup: ctx.settings.MOVIE_GROUP ? (ctx.settings.MOVIE_GROUP_NAME || 'Movie Group') : '', defaultCaption: DEFAULT_MOVIE_CAPTION },
});
router.get('/settings', (req, res) => {
  if (!adminGuard(req, res)) return;
  const n = String(req.query.number || '').replace(/\D/g, '');
  const ctx = sessions.get(n);
  if (!ctx) return res.status(404).json({ error: 'This number is not paired with the bot.' });
  res.set('Cache-Control', 'no-store').json(panelData(ctx));
});
router.post('/settings', (req, res) => {
  if (!adminGuard(req, res)) return;
  const n = String(req.body?.number || '').replace(/\D/g, '');
  if (!sessions.get(n)) return res.status(404).json({ error: 'This number is not paired with the bot.' });
  setSettings(n, req.body?.changes);
  res.json(panelData(sessions.get(n)));
});

router.post('/login/request', async (req, res) => {
  const n = String(req.body?.number || '').replace(/\D/g, '');
  if (n.length < 9 || n.length > 15) return res.status(400).json({ error: 'Enter a valid WhatsApp number with country code.' });
  const now = Date.now();
  const arr = (badAuth.get(`req:${req.ip}`) || []).filter(t => now - t < 10 * 60 * 1000);
  if (arr.length >= 6) return res.status(429).json({ error: 'Too many requests. Please wait a few minutes.' });
  const ctx = sessions.get(n);
  if (!ctx) return res.status(404).json({ error: 'This number is not paired with the bot.' });
  if (!ctx.open) return res.status(409).json({ error: 'Bot is offline right now. Try again in a moment.' });
  const prev = loginKeys.get(n);
  if (prev && now - prev.sentAt < 30000) return res.status(429).json({ error: 'A key was just sent. Wait 30 seconds before asking again.' });
  arr.push(now); badAuth.set(`req:${req.ip}`, arr);
  try { await issueLoginKey(ctx); res.json({ ok: true, expiresIn: LOGIN_TTL / 1000 }); }
  catch (e) { res.status(502).json({ error: 'Could not send the key on WhatsApp. Try again.' }); }
});

router.post('/login/verify', (req, res) => {
  const n = String(req.body?.number || '').replace(/\D/g, '');
  const now = Date.now();
  const fails = (badAuth.get(req.ip) || []).filter(t => now - t < 10 * 60 * 1000);
  if (fails.length >= 8) return res.status(429).json({ error: 'Too many failed attempts. Wait 10 minutes.' });
  const rec = loginKeys.get(n);
  if (!rec || rec.exp < now) return res.status(401).json({ error: 'No active key. Tap "Send key to WhatsApp" first.' });
  if (++rec.tries > 5) { loginKeys.delete(n); return res.status(429).json({ error: 'Too many wrong tries. Request a new key.' }); }
  const k = Buffer.from(normKey(req.body?.key)), a = Buffer.from(rec.key);
  if (k.length !== a.length || !crypto.timingSafeEqual(k, a)) {
    fails.push(now); badAuth.set(req.ip, fails);
    return res.status(401).json({ error: `Wrong key (${Math.max(0, 5 - rec.tries)} tries left).` });
  }
  loginKeys.delete(n);
  const token = crypto.randomBytes(24).toString('hex');
  panelTokens.set(token, { n, exp: now + TOKEN_TTL });
  res.json({ token, expiresIn: TOKEN_TTL / 1000 });
});

router.post('/moviegroup', async (req, res) => {
  if (!adminGuard(req, res)) return;
  const n = String(req.body?.number || '').replace(/\D/g, '');
  const ctx = sessions.get(n);
  if (!ctx) return res.status(404).json({ error: 'This number is not paired with the bot.' });
  if (!ctx.open) return res.status(409).json({ error: 'Bot is offline right now. Try again in a moment.' });
  const code = (String(req.body?.link || '').match(/chat\.whatsapp\.com\/([A-Za-z0-9]{10,32})/) || [])[1];
  if (!code) return res.status(400).json({ error: 'Enter a valid WhatsApp group invite link.' });
  try {
    const g = await resolveMovieGroup(ctx, code);
    ctx.settings.MOVIE_GROUP = g.jid; ctx.settings.MOVIE_GROUP_NAME = g.name;
    await saveSettings(n, ctx.settings);
    res.json(panelData(ctx));
  } catch (e) { res.status(400).json({ error: e.message }); }
});

router.get('/status', (req, res) => res.set('Cache-Control', 'no-store').json({
  bot: BOT_NAME, dev: DEV, online: botCount(), uptime: Math.floor(process.uptime()),
}));

router.get('/connected', (req, res) => {
  const n = String(req.query.number || '').replace(/\D/g, '');
  res.set('Cache-Control', 'no-store').json({ connected: !!sessions.get(n)?.open });
});


// ------------------------------------------------------------
//  🌸 romantic card style - applied to every text / caption the bot sends
//  (a bold title line becomes a flower header, old boxes + number lists get the soft look)
// ------------------------------------------------------------
const CARD_TOP = '╭┈┈┈┈ ✿ ┈┈┈┈╮', CARD_BOT = '╰┈┈┈┈ ♡ ┈┈┈┈╯';
const TITLE_LINE = /^(?:[^\w*\s]{1,8}\s*)?\*[^*\n]{3,70}\*[.:!]?$/u;
function prettyText(s) {
  if (typeof s !== 'string' || s.length < 14 || s.includes('✿') && s.includes('╭┈')) return s;
  const lines = s.split('\n');
  const i = lines.findIndex(l => l.trim());
  if (i < 0) return s;
  const first = lines[i].trim();
  const boxed = /^[╭┏╔┌]/.test(first);
  if (!boxed && TITLE_LINE.test(first) && !/^\*\d/.test(first)) lines[i] = `${CARD_TOP}\n   ${first}\n${CARD_BOT}`;
  else if (!boxed && /^(❌|⚠️|🚫)/u.test(first)) {          // errors / usage hints get a soft card too
    const usage = /\*(Usage|Use karanna)/i.test(first);
    const head = usage ? '💌 *How to use*' : first.startsWith('❌') ? '🥺 *Oops!*' : '🌷 *Heads up*';
    lines[i] = `${CARD_TOP}\n   ${head}\n${CARD_BOT}\n${lines[i]}`;
  }
  return lines.join('\n')
    .replace(/╭[─━]{3,}●➤/g, '╭┈┈┈┈ ✿ ┈┈┈┈╮')
    .replace(/╰[─━]{3,}●➤/g, '╰┈┈┈┈ ♡ ┈┈┈┈╯')
    .replace(/^(\s*)\*(\d{1,3})\* ➜ /gm, '$1🌸 *$2* ➜ ')
    .replace(/🔢 \*Reply with a number\*/g, '💌 *Reply with a number* 💗')
    .replace(/🔢 \*Number ekakin reply karanna\*/g, '💌 *Number ekakin reply karanna* 💗');
}
// 🦶 the menu footer goes on EVERY text / caption the bot sends (once - never doubled)
function withFooter(ctx, text) {
  if (typeof text !== 'string' || text.trim().length < 2) return text;
  const ft = String(ctx?.settings?.FOOTER || FOOTER_TEXT).trim();
  const mf = String(ctx?.settings?.MOVIE_FOOTER || '').trim();
  if (text.includes(ft) || (mf && text.includes(mf))) return text;
  return `${text.replace(/\s+$/, '')}\n\n> ${ft}`;
}
function prettyContent(c, ctx) {
  if (!c || typeof c !== 'object') return c;
  try {
    const { noFoot, ...rest } = c;                       // noFoot: owner's own messages (schedule, status reply, love burst)
    const fx = s => (noFoot ? prettyText(s) : withFooter(ctx, prettyText(s)));
    if (typeof rest.text === 'string' && !rest.react) return { ...rest, text: fx(rest.text) };
    if (typeof rest.caption === 'string') return { ...rest, caption: fx(rest.caption) };
    return noFoot ? rest : c;
  } catch { /* never block sending */ }
  return c;
}

// ---------- 📱 QR pairing (alternative to the pairing code) ----------
const qrSessions = new Map();           // id -> { id, dir, sock, qr, status, number, error, exp, done }
const QR_TTL = 3 * 60 * 1000;
const qrHits = new Map();
async function dropQr(entry, keepDir = false) {
  if (mongoAuth && !keepDir) await mongoAuth.remove(entry.key).catch(() => {});
  qrSessions.delete(entry.id);
  try { entry.sock?.ev?.removeAllListeners(); entry.sock?.end?.(undefined); } catch { /* ignore */ }
  if (!keepDir) await fs.remove(entry.dir).catch(() => {});
}
async function bootQr(entry) {
  const { state, saveCreds } = mongoAuth ? await mongoAuth.useAuthState(entry.key) : await useMultiFileAuthState(entry.dir);
  const { version } = await fetchLatestBaileysVersion().catch(() => ({}));
  const QR = (await import('qrcode')).default;
  const sock = makeWASocket({
    auth: state, ...(version ? { version } : {}), logger, printQRInTerminal: false,
    browser: Browsers.macOS('Safari'), markOnlineOnConnect: false, syncFullHistory: false,
  });
  entry.sock = sock;
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', async u => {
    if (entry.done || entry.sock !== sock) return;
    if (u.qr) {
      try { entry.qr = await QR.toDataURL(u.qr, { margin: 1, width: 360 }); entry.status = 'waiting'; } catch { /* ignore */ }
    }
    if (u.connection === 'open') {
      entry.done = true;
      try {
        const number = numOf(sock.user.id);
        await saveCreds();
        if (sessions.get(number)?.open) { entry.status = 'error'; entry.error = 'This number is already connected to the bot.'; return void dropQr(entry); }
        entry.status = 'linking';
        try { sock.ev.removeAllListeners(); sock.end?.(undefined); } catch { /* ignore */ }
        await sleep(700);
        if (mongoAuth) await mongoAuth.rename(entry.key, number);
        else {
          await fs.remove(sessionDir(number)).catch(() => {});
          await fs.move(entry.dir, sessionDir(number), { overwrite: true });
        }
        await startBot(number, null, 0, { welcome: true });
        entry.number = number; entry.status = 'connected';
        setTimeout(() => qrSessions.delete(entry.id), 60000).unref();
      } catch (e) {
        console.error('qr link failed:', e?.message);
        entry.status = 'error'; entry.error = 'Linking failed. Please try again.';
        dropQr(entry);
      }
    }
    if (u.connection === 'close') {
      const code = u.lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut || Date.now() > entry.exp) { entry.status = 'error'; entry.error = 'QR expired. Start again.'; return void dropQr(entry); }
      if (code === DisconnectReason.restartRequired) { entry.qr = ''; entry.status = 'linking'; }
      setTimeout(() => { if (!entry.done && qrSessions.has(entry.id)) bootQr(entry).catch(e => console.error('qr reboot:', e?.message)); }, code === DisconnectReason.restartRequired ? 300 : 1500);
    }
  });
}
setInterval(() => {
  const now = Date.now();
  for (const e of [...qrSessions.values()]) if (e.exp < now && !e.done) { e.status = 'error'; e.error = 'QR expired. Start again.'; dropQr(e); }
  for (const [k, v] of qrHits) if (!v.some(x => now - x < 10 * 60 * 1000)) qrHits.delete(k);
}, 20000).unref();

router.get('/qr/start', async (req, res) => {
  if (isFull()) return fullReply(res);
  const now = Date.now();
  const arr = (qrHits.get(req.ip) || []).filter(x => now - x < 10 * 60 * 1000);
  if (arr.length >= 10) return res.status(429).json({ error: 'Too many attempts. Please wait a few minutes.' });
  if (qrSessions.size >= 8) return res.status(503).json({ error: 'Server is busy. Try again in a minute.' });
  arr.push(now); qrHits.set(req.ip, arr);
  const id = crypto.randomBytes(9).toString('hex');
  const entry = { id, key: `qr_${id}`, dir: path.join(SESS_DIR, `qr_${id}`), sock: null, qr: '', status: 'starting', number: '', error: '', exp: now + QR_TTL, done: false };
  qrSessions.set(id, entry);
  try { if (!mongoAuth) await fs.ensureDir(entry.dir); await bootQr(entry); res.json({ id }); }
  catch (e) {
    console.error('qr start:', e?.message);
    await dropQr(entry);
    res.status(500).json({ error: /qrcode/i.test(e?.message || '') ? 'QR module missing on the server (npm install qrcode).' : 'Could not start QR pairing. Try again.' });
  }
});
router.get('/qr/poll', (req, res) => {
  const e = qrSessions.get(String(req.query.id || ''));
  if (!e) return res.status(404).set('Cache-Control', 'no-store').json({ status: 'error', error: 'QR session ended. Start again.' });
  res.set('Cache-Control', 'no-store').json({ status: e.status, qr: e.status === 'waiting' ? e.qr : '', number: e.number, error: e.error, left: Math.max(0, Math.round((e.exp - Date.now()) / 1000)) });
});
router.get('/qr/cancel', (req, res) => {
  const e = qrSessions.get(String(req.query.id || ''));
  if (e && !e.done) dropQr(e);
  res.json({ ok: true });
});

export const pairedCount = () => sessions.size;
export { getMetrics };
export { botCount };
export default router;

mountAiRoutes(router, { guard: adminGuard, sessions, ai, botName });
