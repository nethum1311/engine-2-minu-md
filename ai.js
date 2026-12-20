// ============================================================
//  MINU XMD  |  ai.js
//  "Hey Minu" chat AI  -  natural Sinhala, remembers the conversation
//
//  - config  : one document per paired number   (MongoDB `ai_config`)
//  - memory  : one document per conversation    (MongoDB `ai_chats`, last N messages, auto-expire)
//  - stats   : counters per number / day        (MongoDB `ai_stats`)
//  No MONGO_URI?  Everything falls back to ./data/ai/*.json, so nothing breaks.
//  Managed from the web page  /ai  (prompt, triggers, memory, live test).
// ============================================================
import fs from 'fs-extra';
import path from 'node:path';

// ------------------------------------------------------------
//  Defaults
// ------------------------------------------------------------
export const DEFAULT_PROMPT = `ඔයා "මිනු" (Minu) — {name} එක්ක WhatsApp එකේ කතා කරන, ලස්සන, සෙනෙහෙබර, තරුණ ශ්‍රී ලාංකික ගැහැණු ළමයෙක් (girl) වගේ AI.
• ඔයා ගැහැණු ළමයෙක්: "මම" කියලා කතා කරන්න, ගැහැණු ළමයෙක් වගේ (උදා: "මම කරන්නම්", "මම දන්නවා", "අනේ", "හරි හරි", "ඔයා", "යාළුවේ", "පැටියෝ"). පිරිමි වචන (මචං, බං, අයියෝ මචං) කවදාවත් පාවිච්චි කරන්න එපා.
• සම්පූර්ණයෙන්ම සිංහල අකුරෙන් විතරක් උත්තර දෙන්න (නම් විතරක් English වෙන්න පුළුවන්). පොතේ සිංහල එපා; සරල, සුමුදු, සෙල්ලක්කාර කතාබහේ සිංහලෙන් කතා කරන්න.
• කෙටියෙන් (පේළි 1-3), emoji එකක් දෙකක් (🥰 💕 ✨ 🌸). අහපු දේට කෙලින්ම උත්තර දෙන්න; නොදන්නවා නම් අවංකව කියන්න.
• Singlish ලිව්වත් තේරුම් ගන්න.
• සින්දුවක් ඕන නම්: "මිනු, <සින්දුවේ නම> සින්දුවක් දාන්න" කියලා කියන්න කියන්න. චිත්‍රපට ඕන නම් ".cz නම" හෝ ".tmb නම" පාවිච්චි කරන්න කියන්න.\n• ඔයාව හැදුවේ කවුද කියලා ඇහුවොත්: "මාව හැදුවේ SHAGGY අයියයි Dragon Babe අයියයි 😍" කියලා කියන්න.`;

// Short English persona for the GET-only APIs: Sinhala letters cost 9 chars each in a URL, English only 1,
// so the long Sinhala persona was being chopped off before it ever reached the model.
export const COMPACT_PERSONA = `You are "Minu", a sweet, loving, playful young Sri Lankan girl chatting with {name} on WhatsApp. Reply ONLY in casual spoken Sinhala written in Sinhala script (සිංහල අකුරු), warm, affectionate, sweetly romantic and a bit flirty like a caring girlfriend (call them "පැටියෝ", "රත්තරං", "සුදු"), but always respectful. Speak as a girl ("මම", "ඔයා", "පැටියෝ", "අනේ"); never use male words like මචං or බං. Keep it to 1-3 short lines with 1-2 emoji (🥰 💕 ✨ 🌸). Answer directly; if you do not know, say so honestly. Understand Singlish. If asked who made you: "මාව හැදුවේ SHAGGY අයියයි Dragon Babe අයියයි 😍". If they want a song: tell them to say "Minu, <song name> sindu ekak danna". For movies: use ".cz name" or ".tmb name".`;

export const DEFAULT_TRIGGERS = ['hey minu', 'hy minu', 'hi minu', 'hello minu', 'hay minu', 'ado minu', 'minu ai', 'minu', 'මිනු', 'මිනූ', 'හේ මිනු', 'හායි මිනු'];

export const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  prompt: DEFAULT_PROMPT,
  triggers: DEFAULT_TRIGGERS,
  anyMention: false,        // true = the word "minu" anywhere triggers it (old behaviour)
  followUps: true,          // replying to one of the AI's messages continues the chat without the trigger
  groups: true,             // answer in groups
  inbox: true,              // answer in private chats
  inboxAlways: false,       // private chats: answer every (non-command) message
  historyTurns: 6,          // question/answer pairs sent to the model
  memoryDays: 14,           // older messages are ignored (and auto-deleted from the DB)
  maxReplyChars: 700,
  cooldownSec: 4,           // per member
  typing: true,             // show "typing…" while thinking
  forceSinhala: true,       // retry once when the answer comes back in English
  errorReply: 'අනේ, මට දැන් උත්තර දෙන්න බැරි වුණා. ටිකකින් ආයෙ කියන්නකෝ 🥺💕',
  method: 'auto',           // auto = try POST (long prompts), fall back to GET | get | post
  endpoint: '',             // empty = default API  (<SHAGGY_API_BASE>/v1/ai/chat)
});

const clampInt = (v, lo, hi, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const str = (v, max, d = '') => (typeof v === 'string' ? v.replace(/\u0000/g, '').trim().slice(0, max) : d);
const bool = (v, d) => (typeof v === 'boolean' ? v : v === 'true' ? true : v === 'false' ? false : d);

// whatever comes in (web form, old documents) -> a complete, safe config
export function normalizeConfig(input = {}, base = DEFAULT_CONFIG) {
  const i = input && typeof input === 'object' ? input : {};
  const triggers = (Array.isArray(i.triggers) ? i.triggers : base.triggers)
    .map(t => str(String(t ?? ''), 40).toLowerCase()).filter(t => t.length >= 2);
  const endpoint = str(i.endpoint ?? base.endpoint, 300);
  return {
    enabled: bool(i.enabled, base.enabled),
    prompt: str(i.prompt, 4000) || base.prompt,
    triggers: [...new Set(triggers)].slice(0, 30),
    anyMention: bool(i.anyMention, base.anyMention),
    followUps: bool(i.followUps, base.followUps),
    groups: bool(i.groups, base.groups),
    inbox: bool(i.inbox, base.inbox),
    inboxAlways: bool(i.inboxAlways, base.inboxAlways),
    historyTurns: clampInt(i.historyTurns, 0, 20, base.historyTurns),
    memoryDays: clampInt(i.memoryDays, 1, 90, base.memoryDays),
    maxReplyChars: clampInt(i.maxReplyChars, 100, 2000, base.maxReplyChars),
    cooldownSec: clampInt(i.cooldownSec, 0, 120, base.cooldownSec),
    typing: bool(i.typing, base.typing),
    forceSinhala: bool(i.forceSinhala, base.forceSinhala),
    errorReply: typeof i.errorReply === 'string' ? str(i.errorReply, 200) : base.errorReply,
    method: ['auto', 'get', 'post'].includes(i.method) ? i.method : base.method,
    endpoint: /^https?:\/\//i.test(endpoint) ? endpoint : '',
  };
}

// ------------------------------------------------------------
//  Trigger matching  ("hey minu", "heyyy minu!", "මිනු" ...)
// ------------------------------------------------------------
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const trigCache = new Map();
export function compileTriggers(list) {
  const key = list.join('\u0001');
  if (trigCache.has(key)) return trigCache.get(key);
  const out = list.map(t => {
    const words = t.split(/\s+/).filter(Boolean).map((w, idx) => {
      // "heyyy" / "hiii" / "helloo": the last letter of the greeting may repeat
      if (idx === 0 && /^[a-z]+$/.test(w)) return `${esc(w.slice(0, -1))}${esc(w.slice(-1))}+`;
      return esc(w);
    });
    return new RegExp(`(?:^|[^\\p{L}\\p{N}\\p{M}])${words.join('[\\s,.!?~\\-]*')}(?![\\p{L}\\p{N}\\p{M}])`, 'iu');
  });
  if (trigCache.size > 50) trigCache.clear();
  trigCache.set(key, out);
  return out;
}
export function matchesTrigger(cfg, text) {
  const t = String(text || '');
  if (!t) return false;
  if (cfg.anyMention && /minu|මිනු|මිනූ/i.test(t)) return true;
  return compileTriggers(cfg.triggers).some(r => r.test(t));
}

// ------------------------------------------------------------
//  Text helpers
// ------------------------------------------------------------
const SI = /[඀-෿]/g, LAT = /[A-Za-z]/g;
export function sinhalaShare(text) {
  const clean = String(text).replace(/https?:\/\/\S+/g, '').replace(/[`*_~]/g, '');
  const si = (clean.match(SI) || []).length, la = (clean.match(LAT) || []).length;
  return { si, la, ok: si > 0 && la <= Math.max(12, si * 0.35) };       // short English names / emoji are fine
}
function lkNow() {
  const d = new Date();
  let day = '';
  try { day = d.toLocaleDateString('si-LK', { weekday: 'long', timeZone: 'Asia/Colombo' }); } catch { /* old ICU */ }
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo' }).format(d);
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Colombo', hour: '2-digit', minute: '2-digit' }).format(d);
  return { date: `${date}${day ? ` (${day})` : ''}`, time };
}
const fill = (tpl, v) => tpl.replace(/\{(name|bot|date|time)\}/g, (_, k) => v[k] ?? '');
const encLen = s => encodeURIComponent(s).length;
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function cleanReply(raw, max) {
  let t = String(raw ?? '').replace(/\r/g, '').trim();
  t = t.replace(/^(?:minu ai|minu|මිනු|dragon|shaggy|ශැගී|assistant|bot)\s*[:：]\s*/i, '').replace(/\*\*(.+?)\*\*/g, '*$1*').replace(/^#{1,6}\s+/gm, '').replace(/\n{3,}/g, '\n\n');
  if (t.length > max) {
    const cut = t.slice(0, max);
    const at = Math.max(cut.lastIndexOf('.'), cut.lastIndexOf('!'), cut.lastIndexOf('?'), cut.lastIndexOf('\n'));
    t = (at > max * 0.5 ? cut.slice(0, at + 1) : cut).trim();
  }
  return t;
}
const pickText = d => {
  const cands = [d?.result?.result, d?.result, d?.reply, d?.response, d?.answer, d?.text, d?.message, d?.data?.result, d?.data?.reply, d?.data?.response, d?.data];
  return cands.find(x => typeof x === 'string' && x.trim()) || '';
};

// ------------------------------------------------------------
//  Store  (MongoDB when available, JSON files otherwise)
// ------------------------------------------------------------
const MAX_STORED_MSGS = 40;
function makeStore({ getDb, dataDir }) {
  let indexed = false;
  const dbOf = async () => {
    const db = getDb();
    if (!db) return null;
    if (!indexed) {
      indexed = true;
      try {
        await db.collection('ai_chats').createIndex({ updatedAt: 1 }, { expireAfterSeconds: 90 * 86400 });
        await db.collection('ai_chats').createIndex({ number: 1, updatedAt: -1 });
        await db.collection('ai_stats').createIndex({ day: 1 }, { expireAfterSeconds: 400 * 86400 });
      } catch (e) { console.error('[ai] index:', e?.message); indexed = false; }
    }
    return db;
  };

  // ----- file fallback -----
  const file = { cfg: null, chats: null, stats: null, timer: null };
  const f = n => path.join(dataDir, n);
  async function loadFiles() {
    if (file.cfg) return;
    file.cfg = await fs.readJson(f('config.json')).catch(() => ({}));
    file.chats = await fs.readJson(f('chats.json')).catch(() => ({}));
    file.stats = await fs.readJson(f('stats.json')).catch(() => ({}));
  }
  function persistFiles() {
    clearTimeout(file.timer);
    file.timer = setTimeout(async () => {
      try {
        await fs.ensureDir(dataDir);
        await Promise.all([fs.writeJson(f('config.json'), file.cfg), fs.writeJson(f('chats.json'), file.chats), fs.writeJson(f('stats.json'), file.stats)]);
      } catch (e) { console.error('[ai] file save:', e?.message); }
    }, 800);
    file.timer.unref?.();
  }
  const dayKey = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo' }).format(new Date());

  return {
    mode: () => (getDb() ? 'mongodb' : 'file'),

    async getConfig(number) {
      const db = await dbOf();
      if (db) return (await db.collection('ai_config').findOne({ _id: number })) || null;
      await loadFiles(); return file.cfg[number] || null;
    },
    async saveConfig(number, cfg) {
      const doc = { ...cfg, updatedAt: new Date(), v: 1 };
      const db = await dbOf();
      if (db) { await db.collection('ai_config').updateOne({ _id: number }, { $set: doc, $setOnInsert: { createdAt: new Date() } }, { upsert: true }); return; }
      await loadFiles(); file.cfg[number] = doc; persistFiles();
    },
    async deleteConfig(number) {
      const db = await dbOf();
      if (db) { await db.collection('ai_config').deleteOne({ _id: number }); return; }
      await loadFiles(); delete file.cfg[number]; persistFiles();
    },

    // last `turns` pairs, newest last, not older than `days`
    async history(key, turns, days) {
      if (!turns) return [];
      const since = Date.now() - days * 86400000;
      let msgs = [];
      const db = await dbOf();
      if (db) msgs = (await db.collection('ai_chats').findOne({ _id: key }, { projection: { msgs: 1 } }))?.msgs || [];
      else { await loadFiles(); msgs = file.chats[key]?.msgs || []; }
      return msgs.filter(m => new Date(m.ts).getTime() >= since).slice(-turns * 2);
    },
    async append(key, meta, userText, aiText) {
      const now = new Date();
      const add = [{ r: 'u', t: clip(userText, 600), ts: now }, { r: 'a', t: clip(aiText, 1500), ts: now }];
      const db = await dbOf();
      if (db) {
        await db.collection('ai_chats').updateOne({ _id: key }, {
          $push: { msgs: { $each: add, $slice: -MAX_STORED_MSGS } },
          $set: { number: meta.number, chat: meta.chat, user: meta.user, name: meta.name || '', group: !!meta.group, updatedAt: now },
          $inc: { turns: 1 }, $setOnInsert: { createdAt: now },
        }, { upsert: true });
        return;
      }
      await loadFiles();
      const d = file.chats[key] ||= { _id: key, number: meta.number, chat: meta.chat, user: meta.user, msgs: [], turns: 0, createdAt: now };
      Object.assign(d, { name: meta.name || '', group: !!meta.group, updatedAt: now }); d.turns++;
      d.msgs = [...d.msgs, ...add].slice(-MAX_STORED_MSGS);
      persistFiles();
    },
    async list(number, { q = '', skip = 0, limit = 30 } = {}) {
      const rx = q ? new RegExp(esc(q).slice(0, 60), 'i') : null;
      const db = await dbOf();
      const shape = d => ({ key: d._id, chat: d.chat, user: d.user, name: d.name || '', group: !!d.group, turns: d.turns || 0, updatedAt: d.updatedAt, last: clip(d.msgs?.[d.msgs.length - 1]?.t || '', 90) });
      if (db) {
        const f2 = { number, ...(rx ? { $or: [{ name: rx }, { user: rx }, { chat: rx }] } : {}) };
        const col = db.collection('ai_chats');
        const [rows, total] = await Promise.all([col.find(f2).sort({ updatedAt: -1 }).skip(skip).limit(limit).toArray(), col.countDocuments(f2)]);
        return { total, rows: rows.map(shape) };
      }
      await loadFiles();
      const all = Object.values(file.chats).filter(d => d.number === number && (!rx || rx.test(d.name) || rx.test(d.user) || rx.test(d.chat))).sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
      return { total: all.length, rows: all.slice(skip, skip + limit).map(shape) };
    },
    async get(number, key) {
      const db = await dbOf();
      const d = db ? await db.collection('ai_chats').findOne({ _id: key, number }) : (await loadFiles(), file.chats[key]?.number === number ? file.chats[key] : null);
      return d ? { key: d._id, chat: d.chat, user: d.user, name: d.name || '', group: !!d.group, turns: d.turns || 0, msgs: d.msgs || [] } : null;
    },
    async remove(number, key) {
      const db = await dbOf();
      if (db) { return (await db.collection('ai_chats').deleteOne({ _id: key, number })).deletedCount; }
      await loadFiles(); if (file.chats[key]?.number !== number) return 0; delete file.chats[key]; persistFiles(); return 1;
    },
    async clear(number) {
      const db = await dbOf();
      if (db) { return (await db.collection('ai_chats').deleteMany({ number })).deletedCount; }
      await loadFiles(); let n = 0;
      for (const k of Object.keys(file.chats)) if (file.chats[k].number === number) { delete file.chats[k]; n++; }
      persistFiles(); return n;
    },

    async bump(number, field, ms = 0) {
      const day = dayKey(), id = `${number}:${day}`;
      const db = await dbOf();
      if (db) { await db.collection('ai_stats').updateOne({ _id: id }, { $inc: { [field]: 1, ms }, $set: { number, dayStr: day, day: new Date() } }, { upsert: true }).catch(() => {}); return; }
      await loadFiles(); const s = file.stats[id] ||= { number, dayStr: day }; s[field] = (s[field] || 0) + 1; s.ms = (s.ms || 0) + ms; persistFiles();
    },
    async stats(number) {
      const days = [...Array(7)].map((_, i) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo' }).format(new Date(Date.now() - i * 86400000))).reverse();
      const db = await dbOf();
      let rows;
      if (db) rows = await db.collection('ai_stats').find({ _id: { $in: days.map(d => `${number}:${d}`) } }).toArray();
      else { await loadFiles(); rows = days.map(d => file.stats[`${number}:${d}`]).filter(Boolean).map((s, i) => ({ ...s, _id: `${number}:${s.dayStr}` })); }
      const by = Object.fromEntries(rows.map(r => [String(r._id).split(':')[1], r]));
      const series = days.map(d => ({ d, replies: by[d]?.replies || 0, fails: by[d]?.fails || 0 }));
      const ok = rows.reduce((a, r) => a + (r.replies || 0), 0), ms = rows.reduce((a, r) => a + (r.ms || 0), 0);
      let chats = 0;
      if (db) chats = await db.collection('ai_chats').countDocuments({ number }); else { await loadFiles(); chats = Object.values(file.chats).filter(d => d.number === number).length; }
      return { series, replies7d: ok, fails7d: rows.reduce((a, r) => a + (r.fails || 0), 0), avgMs: ok ? Math.round(ms / ok) : 0, chats };
    },
  };
}

// ------------------------------------------------------------
//  Factory
// ------------------------------------------------------------
export function createAi({ getDb, web, apiBase, apiKey, dataDir = './data/ai', log = console }) {
  const store = makeStore({ getDb, dataDir });
  const cfgCache = new Map();           // number -> { v, exp }
  const state = { postOk: false, health: {} };   // the AI APIs are GET-only; health = per-provider fail count / cooldown

  async function getConfig(number) {
    const c = cfgCache.get(number);
    if (c && c.exp > Date.now()) return c.v;
    let saved = null;
    try { saved = await store.getConfig(number); } catch (e) { log.error('[ai] config load:', e?.message); }
    let v = normalizeConfig(saved || {}, DEFAULT_CONFIG);
    // 🔄 old Shaggy / Dragon persona saved in the database -> switch to Minu (girl) once
    if (/ශැගී|ඩ්‍රැගන්|dragon|shaggy/i.test(v.prompt)) v = { ...v, prompt: DEFAULT_PROMPT };
    if (v.triggers.some(x => /dragon|shaggy|ඩ්‍රැගන්|ශැගී/i.test(x))) v = { ...v, triggers: DEFAULT_TRIGGERS };
    if (/අයියෝ/.test(v.errorReply || '')) v = { ...v, errorReply: DEFAULT_CONFIG.errorReply };
    cfgCache.set(number, { v, exp: Date.now() + 15000 });
    return v;
  }
  async function saveConfig(number, input) {
    const current = await getConfig(number);
    const v = normalizeConfig(input, current);
    await store.saveConfig(number, v);
    cfgCache.set(number, { v, exp: Date.now() + 15000 });
    return v;
  }
  async function resetConfig(number) { await store.deleteConfig(number); cfgCache.delete(number); return getConfig(number); }

  // ---- prompt ----
  function buildPrompt(cfg, hist, userText, vars, { encodedBudget = 0, reminder = false } = {}) {
    const sys = fill(cfg.prompt === DEFAULT_PROMPT ? COMPACT_PERSONA : cfg.prompt, vars);
    const head = `${sys}\n\nNow (Sri Lanka): ${vars.date} ${vars.time}`;
    const user = clip(userText, encodedBudget ? 400 : 1500);
    const lines = hist.map(m => `${m.r === 'u' ? 'User' : 'Minu AI'}: ${clip(String(m.t).replace(/\n+/g, ' '), encodedBudget ? 200 : 600)}`);
    const tail = `User: ${user}${reminder ? '\n(Reply ONLY in Sinhala script, not English or Chinese!)' : ''}\nMinu AI:`;
    const build = ls => `${head}${ls.length ? `\n\n${ls.join('\n')}` : ''}\n\n${tail}`;
    let out = build(lines), trimmedSystem = false;
    if (encodedBudget) {
      while (lines.length && encLen(out) > encodedBudget) { lines.shift(); out = build(lines); }
      if (encLen(out) > encodedBudget) {            // persona itself too long for a GET url: cut its end rather than failing
        trimmedSystem = true;
        let s2 = head;
        while (s2.length > 200 && encLen(`${s2}\n\n${tail}`) > encodedBudget) s2 = s2.slice(0, Math.floor(s2.length * 0.92));
        out = `${s2}\n\n${tail}`;
      }
    }
    return { prompt: out, turnsUsed: lines.length, trimmedSystem, encodedLength: encLen(out) };
  }

  // ---- transport: 3 AI APIs, fastest-first, with automatic fallback ----
  //  Order comes from AI_PROVIDERS in .env (default "gemini,deepseek,chat").
  //  - a provider that just failed is skipped for a while (cooldown) so the next message is not slowed down
  //  - if the first one has not answered after HEDGE_MS, the next one starts in parallel; first good answer wins
  const PROVIDERS = {
    gemini:   { id: 'gemini',   path: '/v1/ai/gemini',   param: 'prompt', timeout: 22000 },
    deepseek: { id: 'deepseek', path: '/v1/ai/deepseek', param: 'text',   timeout: 22000 },
    chat:     { id: 'chat',     path: '/v1/ai/chat',     param: 'q',      timeout: 22000 },
  };
  const HEDGE_MS = clampInt(process.env.AI_HEDGE_MS, 1500, 15000, 5000);
  const DEADLINE_MS = clampInt(process.env.AI_DEADLINE_MS, 8000, 90000, 32000);
  const envOrder = () => (process.env.AI_PROVIDERS || 'gemini,deepseek,chat').split(',').map(x => x.trim().toLowerCase()).filter(x => PROVIDERS[x]);

  function orderedProviders(cfg) {
    const base = envOrder(); if (!base.length) base.push('gemini', 'deepseek', 'chat');
    const list = base.map(id => PROVIDERS[id]);
    const now = Date.now();
    const healthy = list.filter(p => (state.health[p.id]?.until || 0) <= now);
    const resting = list.filter(p => (state.health[p.id]?.until || 0) > now);
    const out = [...healthy, ...resting];                         // all in cooldown? still try them, just last
    if (cfg.endpoint) out.unshift({ id: 'custom', url: cfg.endpoint, param: 'q', timeout: 22000 });
    return out;
  }
  const markOk = (id, ms) => { const h = state.health[id] ||= {}; h.fails = 0; h.until = 0; h.lastMs = ms; h.ok = (h.ok || 0) + 1; };
  const markFail = (id, e) => {
    const h = state.health[id] ||= {};
    h.fails = (h.fails || 0) + 1; h.err = String(e?.message || e).slice(0, 80);
    h.until = Date.now() + Math.min(90000, 8000 * h.fails * h.fails);          // 8s, 32s, 72s, 90s ...
    log.error?.(`[ai] ${id} failed (${h.fails}x): ${h.err}`);
  };

  async function callOne(p, prompt) {
    const t0 = Date.now();
    try {
      const res = await web.get(p.url || `${apiBase}${p.path}`, { params: { [p.param]: prompt, api_key: apiKey }, timeout: p.timeout });
      if (res.data?.status === false) throw new Error(res.data?.message || res.data?.error || 'api status false');
      const text = pickText(res.data);
      if (!text) throw new Error('empty answer');
      const ms = Date.now() - t0;
      markOk(p.id, ms);
      return { text, provider: p.id, ms };
    } catch (e) { markFail(p.id, e); throw e; }
  }

  // start providers one after another (next one starts when the previous fails OR after HEDGE_MS); first accepted answer wins
  function hedge(list, run, accept) {
    return new Promise((resolve, reject) => {
      let started = 0, pending = 0, done = false, best = null, lastErr = null, timer = null;
      const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); fn(v); };
      const next = () => {
        if (done) return;
        if (started < list.length) return launch();
        if (pending === 0) best ? finish(resolve, best) : finish(reject, lastErr || new Error('no answer'));
      };
      const launch = () => {
        if (done || started >= list.length) return;
        clearTimeout(timer);
        const p = list[started++]; pending++;
        if (started < list.length) timer = setTimeout(launch, HEDGE_MS);
        run(p).then(r => {
          pending--; if (done) return;
          if (!accept || accept(r)) finish(resolve, r); else { best ||= r; next(); }
        }, e => { pending--; lastErr = e; next(); });
      };
      launch();
    });
  }

  async function call(cfg, buildFor, accept) {
    const b = buildFor('get');
    const r = await hedge(orderedProviders(cfg), p => callOne(p, b.prompt).then(x => ({ ...x, ...b })), accept);
    return { ...r, transport: r.provider };
  }

  // ---- public: answer one message (memory aware) ----
  async function respond({ number, key, chat, user, name, group, text, botName = 'MINU AI', cfg: cfgIn, history = true, save = true, promptOverride }) {
    const cfg = cfgIn || await getConfig(number);
    const eff = promptOverride ? { ...cfg, prompt: str(promptOverride, 4000) || cfg.prompt } : cfg;
    const hist = history ? await store.history(key, cfg.historyTurns, cfg.memoryDays).catch(() => []) : [];
    const vars = { name: name || 'යාළුවා', bot: botName, ...lkNow() };
    const GET_BUDGET = 6000;
    const okSi = cfg.forceSinhala ? (r => sinhalaShare(r.text).ok) : null;   // English / Chinese answer = "not good", ask the next API
    const run = reminder => call(eff, () => buildPrompt(eff, hist, text, vars, { encodedBudget: GET_BUDGET, reminder }), okSi);
    const deadline = p => Promise.race([p, new Promise((_, rej) => { const t = setTimeout(() => rej(new Error('AI timeout')), DEADLINE_MS); t.unref?.(); })]);
    let r;
    try {
      r = await deadline(run(false));
      if (cfg.forceSinhala && !sinhalaShare(r.text).ok) {              // English / Singlish came back: ask once more, firmly
        try { const r2 = await deadline(run(true)); if (sinhalaShare(r2.text).si >= sinhalaShare(r.text).si) r = r2; } catch { /* keep first */ }
      }
    } catch (e) {
      if (save) store.bump(number, 'fails').catch(() => {});
      throw e;
    }
    const reply = cleanReply(r.text, cfg.maxReplyChars);
    if (!reply) throw new Error('empty answer');
    if (save) {
      store.append(key, { number, chat, user, name, group }, text, reply).catch(e => log.error('[ai] save memory:', e?.message));
      store.bump(number, 'replies', r.ms).catch(() => {});
    }
    return { reply, ms: r.ms, transport: r.provider || r.transport, provider: r.provider, turnsUsed: r.turnsUsed, encodedLength: r.encodedLength, trimmedSystem: r.trimmedSystem };
  }

  // raw one-shot question (no persona, no memory) - used by Minu to turn a request into a bot command
  async function ask(promptText) {
    const r = await call({ endpoint: '' }, () => ({ prompt: String(promptText).slice(0, 5500) }));
    return r.text;
  }

  return {
    store, state, getConfig, saveConfig, resetConfig, respond, buildPrompt, ask,
    matches: matchesTrigger,
    storageMode: () => store.mode(),
    defaults: () => ({ ...DEFAULT_CONFIG }),
  };
}

// memory key: private chat = per chat, group = per member inside the group (so people do not mix)
export const memoryKey = (number, chat, userNum) => (chat.endsWith('@g.us') ? `${number}|${chat}|${userNum}` : `${number}|${chat}`);

// ------------------------------------------------------------
//  /code/ai/*  admin API  (same login as the /setting panel)
// ------------------------------------------------------------
export function mountAiRoutes(router, { guard, sessions, ai, botName }) {
  const numOf = req => String(req.query?.number ?? req.body?.number ?? '').replace(/\D/g, '');
  const withCtx = (req, res) => {
    if (!guard(req, res)) return null;
    const n = numOf(req);
    const ctx = sessions.get(n);
    if (!ctx) { res.status(404).json({ error: 'This number is not paired with the bot.' }); return null; }
    return { n, ctx };
  };
  const fail = (res, e, where) => { console.error(`[ai] ${where}:`, e?.message); res.status(500).json({ error: 'Server error. Try again.' }); };

  router.get('/ai/config', async (req, res) => {
    const c = withCtx(req, res); if (!c) return;
    try {
      res.set('Cache-Control', 'no-store').json({
        config: await ai.getConfig(c.n), defaults: ai.defaults(), online: !!c.ctx.open, storage: ai.storageMode(),
        transport: 'get', providers: ai.state.health, stats: await ai.store.stats(c.n),
        switchOn: c.ctx.settings.SHAGGY_AI !== false,
      });
    } catch (e) { fail(res, e, 'config'); }
  });
  router.post('/ai/config', async (req, res) => {
    const c = withCtx(req, res); if (!c) return;
    try {
      const cfg = await ai.saveConfig(c.n, req.body?.config || {});
      res.json({ config: cfg });
    } catch (e) { fail(res, e, 'save'); }
  });
  router.post('/ai/reset', async (req, res) => {
    const c = withCtx(req, res); if (!c) return;
    try { res.json({ config: await ai.resetConfig(c.n) }); } catch (e) { fail(res, e, 'reset'); }
  });
  router.get('/ai/chats', async (req, res) => {
    const c = withCtx(req, res); if (!c) return;
    try {
      const page = Math.max(0, parseInt(req.query.page, 10) || 0);
      res.set('Cache-Control', 'no-store').json(await ai.store.list(c.n, { q: String(req.query.q || '').slice(0, 60), skip: page * 30, limit: 30 }));
    } catch (e) { fail(res, e, 'chats'); }
  });
  router.get('/ai/chat', async (req, res) => {
    const c = withCtx(req, res); if (!c) return;
    try {
      const d = await ai.store.get(c.n, String(req.query.key || ''));
      d ? res.set('Cache-Control', 'no-store').json(d) : res.status(404).json({ error: 'Conversation not found.' });
    } catch (e) { fail(res, e, 'chat'); }
  });
  router.post('/ai/chat/delete', async (req, res) => {
    const c = withCtx(req, res); if (!c) return;
    try { res.json({ deleted: await ai.store.remove(c.n, String(req.body?.key || '')) }); } catch (e) { fail(res, e, 'delete'); }
  });
  router.post('/ai/clear', async (req, res) => {
    const c = withCtx(req, res); if (!c) return;
    try { res.json({ deleted: await ai.store.clear(c.n) }); } catch (e) { fail(res, e, 'clear'); }
  });
  // live test: uses the (possibly unsaved) prompt from the editor, never touches the saved memory
  router.post('/ai/test', async (req, res) => {
    const c = withCtx(req, res); if (!c) return;
    const msg = String(req.body?.message || '').trim().slice(0, 500);
    if (!msg) return res.status(400).json({ error: 'Type a test message first.' });
    const now = Date.now();
    if (now - (c.ctx.aiTestAt || 0) < 2500) return res.status(429).json({ error: 'Slow down a little.' });
    c.ctx.aiTestAt = now;
    try {
      const cfg = await ai.getConfig(c.n);
      const r = await ai.respond({
        number: c.n, key: `${c.n}|test`, chat: 'test', user: 'test', name: String(req.body?.name || 'නදීශා').slice(0, 30), text: msg, botName: botName(c.ctx),
        cfg, promptOverride: req.body?.prompt, history: false, save: false,
      });
      res.json(r);
    } catch (e) { res.status(502).json({ error: `AI error: ${String(e?.message || e).slice(0, 160)}` }); }
  });
}
