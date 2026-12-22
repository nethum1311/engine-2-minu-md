// ============================================================
//  MINU XMD  |  viral.js
//  Status tools (.status .save .getdp .sstatus), group fun (.catchup .wrapped .confess .timecapsule
//  .duel .movienight .roast .birthday .poya .lagna) and Sri Lanka utilities (.cricket .ceb .rate .ghostmembers)
//
//  pair.js injects everything it needs with initViral(deps). Needs MongoDB for anything that must survive a restart.
// ============================================================
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';

let D = null;
export const initViral = deps => { D = deps; };

const COMMANDS = new Set([
  'status', 'poststatus', 'ps', 'sstatus', 'statussch', 'sstatuslist', 'sstatuscancel', 'audience',
  'save', 'getdp',
  'stats', 'catchup', 'wrapped', 'ghostmembers',
  'confessions', 'confess', 'confessban',
  'timecapsule', 'tc', 'capsules',
  'duel', 'leaderboard', 'lb', 'movienight', 'mn',
  'roast', 'vibecheck', 'noroast', 'birthday', 'bday',
  'poya', 'lagna', 'daily', 'cricket', 'ceb', 'rate', 'viral',
]);
export const isViralCommand = cmd => COMMANDS.has(cmd);

// ---------- small helpers ----------
const col = n => { const db = D?.getDb?.(); return db ? db.collection(n) : null; };
const SL_MS = 5.5 * 3600e3;
const sl = t => new Date((t instanceof Date ? t.getTime() : t) + SL_MS);          // read with getUTC*()
const pad2 = n => String(n).padStart(2, '0');
const fmtSL = t => { const d = sl(t); return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`; };
const dayKeySL = t => fmtSL(t).slice(0, 10);
const rnd = n => Math.floor(Math.random() * n);
const pick = a => a[rnd(a.length)];
const tail = n => String(n || '').slice(-4);
const EMOJI_RE = /\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*/gu;
const MEDALS = ['🥇', '🥈', '🥉'];
const card = (title, body) => `╭━━〔 ${title} 〕━━╮\n${body}\n╰━━━━━━━━━━━━━━╯`;
const bar = (n, max, w = 10) => '█'.repeat(Math.max(0, Math.round((n / (max || 1)) * w))) || '▏';
const jidOf = n => `${String(n).replace(/\D/g, '')}@s.whatsapp.net`;

async function askAi(prompt, ms = 45000) {
  return Promise.race([D.ai.ask(prompt), new Promise((_, rej) => setTimeout(() => rej(new Error('AI timeout')), ms))]);
}

// =====================================================================
//  PURE LOGIC (unit-tested)
// =====================================================================

// ---- time spans / dates:  "1y 6mo 2w 3d 5h 30m",  "2027-01-01 [08:00]",  "25/12/2027 [08:00]" ----
export function parseWhen(tokens, now = Date.now()) {
  const t = [...tokens];
  const spanRe = /^(\d+)(y|yr|yrs|mo|mon|w|d|h|m|min)$/i;
  let ms = 0, used = 0;
  while (t.length && spanRe.test(t[0])) {
    const [, n, u] = t[0].match(spanRe); const k = Number(n);
    const unit = u.toLowerCase();
    ms += unit.startsWith('y') ? k * 365 * 864e5 : unit.startsWith('mo') ? k * 30 * 864e5 : unit === 'w' ? k * 7 * 864e5 : unit === 'd' ? k * 864e5 : unit === 'h' ? k * 36e5 : k * 6e4;
    t.shift(); used++;
  }
  if (used) return { when: new Date(now + ms), rest: t };
  const dm = (t[0] || '').match(/^(?:(\d{4})-(\d{1,2})-(\d{1,2})|(\d{1,2})\/(\d{1,2})\/(\d{4}))$/);
  if (dm) {
    const [y, mo, d] = dm[1] ? [+dm[1], +dm[2], +dm[3]] : [+dm[6], +dm[5], +dm[4]];
    let hh = 8, mm = 0; t.shift();
    const tm = (t[0] || '').match(/^(\d{1,2}):(\d{2})$/);
    if (tm) { hh = +tm[1]; mm = +tm[2]; t.shift(); }
    const when = new Date(Date.UTC(y, mo - 1, d, hh, mm) - SL_MS);       // typed in Sri Lanka time
    if (!isNaN(when)) return { when, rest: t };
  }
  return null;
}

// ---- Poya days (approximate, from the astronomical full moon) ----
const rad = x => x * Math.PI / 180;
function fullMoonInfo(k) {                            // k = integer + 0.5  (Meeus, Astronomical Algorithms ch.49)
  const T = k / 1236.85;
  let jde = 2451550.09766 + 29.530588861 * k + 0.00015437 * T * T - 0.00000015 * T ** 3 + 0.00000000073 * T ** 4;
  const E = 1 - 0.002516 * T - 0.0000074 * T * T;
  const M = rad(2.5534 + 29.1053567 * k - 0.0000014 * T * T);
  const Mp = rad(201.5643 + 385.81693528 * k + 0.0107582 * T * T + 0.00001238 * T ** 3);
  const F = rad(160.7108 + 390.67050284 * k - 0.0016118 * T * T);
  const Om = rad(124.7746 - 1.56375588 * k + 0.0020672 * T * T);
  jde += -0.40614 * Math.sin(Mp) + 0.17302 * E * Math.sin(M) + 0.01614 * Math.sin(2 * Mp) + 0.01043 * Math.sin(2 * F)
    + 0.00734 * E * Math.sin(Mp + M) - 0.00515 * E * Math.sin(Mp - M) + 0.00209 * E * E * Math.sin(2 * M)
    - 0.00111 * Math.sin(Mp - 2 * F) - 0.00057 * Math.sin(Mp + 2 * F) + 0.00056 * E * Math.sin(2 * Mp + M)
    - 0.00042 * Math.sin(3 * Mp) + 0.00042 * E * Math.sin(M + 2 * F) + 0.00038 * E * Math.sin(M - 2 * F)
    - 0.00024 * E * Math.sin(2 * Mp - M) - 0.00017 * Math.sin(Om);
  const t = (jde - 2440587.5) * 864e5 - 69000;       // TT -> UT (about 69 s)
  // the Purnima tithi = the 12 degrees before the full moon; its length depends on how fast the moon moves (fast at perigee)
  const rel = (13.1764 + 1.5 * Math.cos(Mp)) - (0.9856 + 0.0334 * Math.cos(M));      // deg / day, moon relative to sun
  return { t, start: t - (12 / rel) * 864e5 };
}
export const fullMoonUTC = k => fullMoonInfo(k).t;
const POYA_NAMES = ['Duruthu', 'Navam', 'Medin', 'Bak', 'Vesak', 'Poson', 'Esala', 'Nikini', 'Binara', 'Vap', 'Il', 'Unduvap'];
// Colombo sunset (minutes after midnight): ~17:54 in December .. ~18:34 in June
const sunsetMin = ms => { const d = sl(ms); const doy = (Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(d.getUTCFullYear(), 0, 0)) / 864e5; return 18 * 60 + 14 + 20 * Math.sin(2 * Math.PI * (doy - 80) / 365); };
// Poya day = the day on which the Purnima tithi is running at sunset (Sinhala panchanga rule)
export function poyaDays(fromMs, count = 3) {
  const out = [];
  const y = sl(fromMs).getUTCFullYear();
  const k0 = Math.floor((Date.UTC(y - 1, 11, 1) - Date.UTC(2000, 0, 6)) / 864e5 / 29.530588861);
  for (let k = k0; out.length < count && k < k0 + 40; k++) {
    const { t, start } = fullMoonInfo(k + 0.5);
    const s = sl(t);
    let best = null;
    for (const off of [-1, 0, 1]) {                                          // the (SL) days around the full moon
      const day = Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate() + off);
      const sunset = day + sunsetMin(day - SL_MS + 12 * 36e5 - 12 * 36e5) * 6e4 - SL_MS;
      const margin = Math.min(sunset - start, t - sunset);                   // > 0  =>  purnima is running at that sunset
      const overlap = Math.max(0, Math.min(t, day + 864e5 - SL_MS) - Math.max(start, day - SL_MS));
      if (!best || margin > best.margin) best = { day, margin, overlap, ovDay: best?.ovDay, ovBest: best?.ovBest };
      const prevOv = best.ovBest ?? -1;
      if (overlap > prevOv) { best.ovBest = overlap; best.ovDay = day; }
    }
    if (best.margin <= 0) best = { ...best, day: best.ovDay };               // purnima missed both sunsets: take the day it mostly covers
    const poya = new Date(best.day);
    if (poya.getTime() + 864e5 - SL_MS < fromMs) continue;
    out.push({ date: poya, fullMoon: t, name: `${POYA_NAMES[poya.getUTCMonth()]} Poya`, close: Math.abs(best.margin) < 45 * 60e3 });
  }
  return out;
}

// ---- CEB domestic tariff (PUCSL, effective 1 Apr 2026; the Jul 2026 decision kept it). EDIT HERE when it changes. ----
export const CEB_TARIFF = {
  asOf: '2026-04-01',
  upTo60: [{ to: 30, rate: 5, fixed: 80 }, { to: 60, rate: 9, fixed: 210 }],
  above60: [{ to: 60, rate: 14, fixed: 0 }, { to: 90, rate: 20, fixed: 400 }, { to: 120, rate: 28, fixed: 1000 }, { to: 180, rate: 44, fixed: 1500 }, { to: Infinity, rate: 85, fixed: 2100 }],
};
export function cebBill(units, tariff = CEB_TARIFF) {
  const blocks = units <= 60 ? tariff.upTo60 : tariff.above60;
  let prev = 0, energy = 0, fixed = 0; const lines = [];
  for (const b of blocks) {
    if (units <= prev) break;
    const used = Math.min(units, b.to) - prev;
    const cost = used * b.rate;
    energy += cost; fixed = b.fixed;
    lines.push({ from: prev + 1, to: Math.min(units, b.to), used, rate: b.rate, cost });
    prev = b.to;
  }
  return { units, lines, energy, fixed, total: energy + fixed };
}

// ---- wrapped / ghost stats ----
export function wrappedStats(docs, members = []) {
  const per = new Map(), hours = Array(24).fill(0), emo = new Map();
  let prevAt = 0, gap = { ms: 0, from: 0, to: 0 };
  for (const d of docs) {
    const u = per.get(d.from) || { from: d.from, name: d.name, n: 0, words: 0, night: 0, early: 0, media: 0 };
    u.n++; u.words += d.words || 0; if (d.name) u.name = d.name;
    if (d.hour >= 0 && d.hour < 5) u.night++;
    if (d.hour >= 5 && d.hour < 8) u.early++;
    if (d.kind && d.kind !== 'text') u.media++;
    per.set(d.from, u);
    hours[d.hour]++;
    for (const e of d.emojis || []) emo.set(e, (emo.get(e) || 0) + 1);
    const at = new Date(d.at).getTime();
    if (prevAt && at - prevAt > gap.ms) gap = { ms: at - prevAt, from: prevAt, to: at };
    prevAt = at;
  }
  const users = [...per.values()].sort((a, b) => b.n - a.n);
  const top = (f, min = 1) => [...users].filter(u => f(u) >= min).sort((a, b) => f(b) - f(a))[0];
  const spoke = new Set(users.map(u => u.from));
  return {
    total: docs.length, users,
    nightOwl: top(u => u.night), earlyBird: top(u => u.early),
    chatty: top(u => (u.n >= 10 ? u.words / u.n : 0), 1),
    busiestHour: hours.indexOf(Math.max(...hours)),
    emojis: [...emo.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5),
    gap, ghosts: members.filter(m => !spoke.has(m)),
  };
}

// ---- duel challenges ----
const SENTENCES = ['the quick brown fox jumps over the lazy dog', 'sri lanka is the pearl of the indian ocean', 'practice makes a man perfect every single day', 'never stop learning because life never stops teaching', 'a journey of a thousand miles begins with one step', 'good friends are like stars you do not always see them'];
export function makeChallenge(mode) {
  if (mode === 'math') {
    const a = 12 + rnd(88), b = 3 + rnd(17), op = pick(['+', '-', '×']);
    const ans = op === '+' ? a + b : op === '-' ? a - b : a * b;
    return { text: `🧮 *${a} ${op} ${b} = ?*`, answer: String(ans), mode };
  }
  const s = pick(SENTENCES);
  return { text: `⌨️ Type this *exactly*:\n\n_${s}_`, answer: s, mode: 'type' };
}
export const sameAnswer = (given, answer) => String(given).trim().toLowerCase().replace(/\s+/g, ' ') === String(answer).toLowerCase();

// ---- birthday "dd/mm" ----
export function parseDayMonth(s) {
  const m = String(s || '').match(/^(\d{1,2})[\/\-.](\d{1,2})$/);
  if (!m) return null;
  let a = +m[1], b = +m[2];
  if (a <= 12 && b > 12) [a, b] = [b, a];            // "12-25" -> 25 Dec
  if (b < 1 || b > 12 || a < 1 || a > 31) return null;
  return { dd: a, mm: b };
}

// ---- confession text filter ----
export function confessProblem(text) {
  if (text.length < 5) return 'Too short.';
  if (text.length > 600) return 'Too long (max 600 characters).';
  if (/https?:\/\/|www\.|chat\.whatsapp|\.com\b|wa\.me/i.test(text)) return 'Links are not allowed.';
  if (/(?:\+?\d[\s-]?){8,}/.test(text)) return 'Phone numbers are not allowed.';
  if (/@\d{6,}/.test(text)) return 'Tagging people is not allowed.';
  return '';
}

// =====================================================================
//  Storage helpers
// =====================================================================
let indexed = false;
async function ensureIndexes() {
  if (indexed) return; indexed = true;
  try {
    await col('viral_msgs')?.createIndex({ at: 1 }, { expireAfterSeconds: 14 * 86400 });
    await col('viral_msgs')?.createIndex({ number: 1, chat: 1, at: -1 });
    await col('viral_jobs')?.createIndex({ status: 1, when: 1 });
  } catch { /* ignore */ }
}
async function bucket() {
  const db = D.getDb();
  if (!db) throw new Error('MongoDB is needed for this.');
  const { GridFSBucket } = await import('mongodb');
  return new GridFSBucket(db, { bucketName: 'viral_files' });
}
async function putFile(name, filePath) {
  const b = await bucket();
  await new Promise((res, rej) => D.fs.createReadStream(filePath).pipe(b.openUploadStream(name)).on('finish', res).on('error', rej));
}
async function getFile(name, filePath) {
  const b = await bucket();
  await pipeline(b.openDownloadStreamByName(name), D.fs.createWriteStream(filePath));
}
async function delFile(name) {
  try { const b = await bucket(); for (const f of await b.find({ filename: name }).toArray()) await b.delete(f._id); } catch { /* ignore */ }
}
const groupDoc = (ctx, chat) => col('viral_groups')?.findOne({ _id: `${ctx.number}:${chat}` });
const setGroup = (ctx, chat, set) => col('viral_groups')?.updateOne({ _id: `${ctx.number}:${chat}` }, { $set: { number: ctx.number, chat, ...set } }, { upsert: true });
const newId = p => `${p}${Date.now().toString(36).slice(-5)}${rnd(36).toString(36)}`.toUpperCase();

async function loadGroupFlags(ctx) {
  const c = col('viral_groups');
  ctx.vg = new Set(); ctx.vgDaily = new Set();
  if (!c) return;
  for (const g of await c.find({ number: ctx.number }).toArray()) { if (g.stats) ctx.vg.add(g.chat); if (g.daily) ctx.vgDaily.add(g.chat); }
}

// =====================================================================
//  Hook: every incoming message
// =====================================================================
const senderId = (msg, chat) => D.numOf(msg.key.participantAlt || msg.key.participant || msg.key.remoteJidAlt || chat);
export function viralHook(ctx, msg) {
  if (!D || !msg?.message) return;
  const chat = msg.key.remoteJid;
  if (!chat) return;

  if (chat === 'status@broadcast') {                                     // keep statuses so  .save  can find the media later
    if (!msg.key.fromMe) {
      const who = msg.key.participantAlt || msg.key.participant;
      if (who && String(who).endsWith('@s.whatsapp.net')) noteContact(ctx, who);
      try { D.cacheMsg(ctx, msg); } catch { /* ignore */ }
    }
    return;
  }
  if (!chat.endsWith('@g.us')) {                                         // people who talk to the bot = status audience
    const j = msg.key.remoteJidAlt || chat;
    if (!msg.key.fromMe && String(j).endsWith('@s.whatsapp.net')) noteContact(ctx, j);
    return;
  }
  const p = D.parseMsg(msg);
  const text = p.text || '';
  const who = senderId(msg, chat);
  gameHook(ctx, msg, chat, who, text, p).catch(() => {});
  pollHook(ctx, msg, who, text, p).catch(() => {});
  if (!ctx.vg?.has(chat) || !col('viral_msgs')) return;
  const inner = D.unwrap(msg.message) || {};
  const kind = inner.imageMessage ? 'image' : inner.videoMessage ? 'video' : inner.audioMessage ? 'audio' : inner.stickerMessage ? 'sticker' : inner.documentMessage ? 'doc' : 'text';
  const at = new Date(Number(msg.messageTimestamp?.low ?? msg.messageTimestamp ?? 0) * 1000 || Date.now());
  (ctx.vbuf ||= []).push({
    number: ctx.number, chat, from: who, name: msg.pushName || '', at, hour: sl(at).getUTCHours(),
    words: text ? text.split(/\s+/).length : 0, kind, text: text.slice(0, 300), emojis: (text.match(EMOJI_RE) || []).slice(0, 5),
  });
  if (ctx.vbuf.length >= 40) flushBuf(ctx);
}
async function flushBuf(ctx) {
  const c = col('viral_msgs');
  if (!c || !ctx.vbuf?.length) return;
  const docs = ctx.vbuf.splice(0);
  try { await ensureIndexes(); await c.insertMany(docs, { ordered: false }); } catch { /* ignore */ }
}
function noteContact(ctx, jid) {
  const s = (ctx.vcontacts ||= new Set());
  if (s.has(jid)) return;
  s.add(jid); ctx.vcontactsDirty = true;
}
async function saveContacts(ctx) {
  if (!ctx.vcontactsDirty) return;
  ctx.vcontactsDirty = false;
  try { await col('viral_contacts')?.updateOne({ _id: ctx.number }, { $set: { jids: [...ctx.vcontacts].slice(-3000) } }, { upsert: true }); } catch { /* ignore */ }
}
const audienceOf = ctx => [...new Set([D.jidNormalizedUser(ctx.sock.user.id), ...(ctx.vcontacts || [])])];

// =====================================================================
//  Start / stop  (timers, contact sync, job runner)
// =====================================================================
export async function viralStart(ctx) {
  if (!D) return;
  viralStop(ctx);
  await ensureIndexes();
  await loadGroupFlags(ctx).catch(() => {});
  ctx.vcontacts = new Set();
  try { const d = await col('viral_contacts')?.findOne({ _id: ctx.number }); (d?.jids || []).forEach(j => ctx.vcontacts.add(j)); } catch { /* ignore */ }
  const addC = list => { for (const c of list || []) { const j = c.phoneNumber || c.jid || c.id; if (j && String(j).endsWith('@s.whatsapp.net')) noteContact(ctx, j); } };
  ctx.vcHandlers = [['contacts.upsert', addC], ['contacts.set', e => addC(e?.contacts)], ['messaging-history.set', e => addC(e?.contacts)]];
  for (const [ev, h] of ctx.vcHandlers) { try { ctx.sock.ev.on(ev, h); } catch { /* ignore */ } }
  await loadPolls(ctx).catch(() => {});
  ctx.vTimer = setInterval(() => tick(ctx).catch(e => console.error(`[${ctx.number}] viral tick:`, e?.message)), 20000);
  ctx.vTimer.unref?.();
  setTimeout(() => tick(ctx).catch(() => {}), 5000);
}
export function viralStop(ctx) {
  if (!ctx) return;
  if (ctx.vTimer) { clearInterval(ctx.vTimer); ctx.vTimer = null; }
  for (const [ev, h] of ctx.vcHandlers || []) { try { ctx.sock?.ev?.off?.(ev, h); } catch { /* ignore */ } }
  ctx.vcHandlers = null;
}

async function tick(ctx) {
  if (!ctx.open || !ctx.sock || ctx._vBusy) return;
  ctx._vBusy = true;
  try {
    await flushBuf(ctx); await saveContacts(ctx);
    const c = col('viral_jobs');
    if (c) {
      for (let i = 0; i < 5; i++) {
        const r = await c.findOneAndUpdate({ number: ctx.number, status: 'pending', when: { $lte: new Date() } }, { $set: { status: 'running', startedAt: new Date() } }, { returnDocument: 'after' });
        const job = r?.value !== undefined ? r.value : r;
        if (!job) break;
        try { await runJob(ctx, job); await c.updateOne({ _id: job._id }, { $set: { status: 'done', doneAt: new Date() } }); }
        catch (e) { console.error(`[${ctx.number}] viral job ${job._id} failed:`, e?.message); await c.updateOne({ _id: job._id }, { $set: { status: 'failed', error: String(e?.message || e).slice(0, 200) } }); }
      }
    }
    await dailyTasks(ctx);
    await cricketTick(ctx);
  } finally { ctx._vBusy = false; }
}

async function runJob(ctx, job) {
  const { sock } = ctx;
  if (job.type === 'status') {
    const pl = job.payload || {};
    if (pl.fileId) {
      const file = D.path.join(D.TMP_DIR, `vs_${job._id}${pl.ext || ''}`);
      await D.fs.ensureDir(D.TMP_DIR);
      try { await getFile(pl.fileId, file); await postStatus(ctx, buildStatusContent(pl.kind, file, pl.mime, pl.caption)); }
      finally { D.fs.remove(file).catch(() => {}); delFile(pl.fileId); }
    } else await postStatus(ctx, { text: pl.text || '', backgroundColor: pl.bg || '#075E54', font: 2, noFoot: true });
    await sock.sendMessage(D.jidNormalizedUser(sock.user.id), { text: `✅ Scheduled status *${job._id}* posted.`, noFoot: true }).catch(() => {});
  } else if (job.type === 'capsule') {
    const pl = job.payload;
    await sock.sendMessage(pl.chat, {
      text: card('⏳ *TIME CAPSULE*', `┃ 📅 *Sealed:* ${pl.sealed}\n┃ 👤 *By:* @${D.numOf(pl.jid)}\n┃\n┃ “${pl.text}”`),
      mentions: [pl.jid], noFoot: true,
    });
  } else if (job.type === 'movienight') await finishMovieNight(ctx, job);
}

async function dailyTasks(ctx) {
  const now = Date.now(), s = sl(now), today = dayKeySL(now), mins = s.getUTCHours() * 60 + s.getUTCMinutes();
  // 🎂 birthdays: first tick after 00:01 (SL)
  if (mins >= 1 && ctx._bdayDone !== today && col('viral_bday')) {
    ctx._bdayDone = today;
    const list = await col('viral_bday').find({ number: ctx.number, mm: s.getUTCMonth() + 1, dd: s.getUTCDate() }).toArray();
    for (const b of list) {
      await ctx.sock.sendMessage(b.chat, {
        text: card('🎂 *HAPPY BIRTHDAY*', `┃ 🥳 @${D.numOf(b.jid)}\n┃\n┃ Many happy returns of the day!\n┃ 🎉🎈 Everyone wish them now 💖`),
        mentions: [b.jid], noFoot: true,
      }).catch(() => {});
      await D.sleep(1500);
    }
  }
  // 🌅 morning post (06:00 SL) for groups that turned  .daily on
  if (mins >= 360 && ctx._dailyDone !== today && ctx.vgDaily?.size) {
    ctx._dailyDone = today;
    const poya = poyaDays(now, 1)[0];
    const todayDate = Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate());
    const diff = poya ? Math.round((poya.date.getTime() - todayDate) / 864e5) : 99;
    const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const line = diff === 0 ? `🌕 *Ada ${poya.name} Day!* (approx)` : diff === 1 ? `🌕 Heta ${poya.name} Day (approx)` : poya ? `🌕 Next poya: ${poya.name} • ${poya.date.toISOString().slice(0, 10)} (approx)` : '';
    for (const chat of ctx.vgDaily) {
      await ctx.sock.sendMessage(chat, { text: card('🌅 *GOOD MORNING*', `┃ 📅 ${days[s.getUTCDay()]}, ${today}\n┃ ${line}\n┃ 💖 Have a great day!`), noFoot: true }).catch(() => {});
      await D.sleep(1500);
    }
  }
}

// =====================================================================
//  Command entry
// =====================================================================
export async function handleViral(X) {
  const { ctx, cmd } = X;
  if (!D || !COMMANDS.has(cmd)) return false;
  const { sock } = ctx;
  X.reply = t => sock.sendMessage(X.chat, { text: t + D.foot(ctx) }, { quoted: X.msg });
  X.react = e => sock.sendMessage(X.chat, { react: { text: e, key: X.msg.key } }).catch(() => {});
  X.isGroup = X.chat.endsWith('@g.us');
  X.P = D.PREFIX;
  const ownerOnly = async () => { await X.reply('❌ *Owner only!*'); };
  const adminOnly = async () => {
    if (!X.isGroup) { await X.reply('❌ Group ekak athule witharai.'); return false; }
    if (X.isOwner || await isAdmin(X)) return true;
    await X.reply('❌ *Group admin* kenekta witharai.'); return false;
  };
  const needGroup = async () => { if (X.isGroup) return true; await X.reply('❌ Me command eka group ekak athule witharai.'); return false; };
  try {
    switch (cmd) {
      case 'viral': await help(X); return true;
      case 'status': case 'poststatus': case 'ps': if (!X.isOwner) { await ownerOnly(); return true; } await cmdStatus(X); return true;
      case 'sstatus': case 'statussch': if (!X.isOwner) { await ownerOnly(); return true; } await cmdSStatus(X); return true;
      case 'sstatuslist': case 'sstatuscancel': if (!X.isOwner) { await ownerOnly(); return true; } await cmdSStatusList(X); return true;
      case 'audience': if (!X.isOwner) { await ownerOnly(); return true; } await cmdAudience(X); return true;
      case 'save': if (!X.isOwner) { await ownerOnly(); return true; } await cmdSave(X); return true;
      case 'getdp': if (!X.isOwner) { await ownerOnly(); return true; } await cmdGetDp(X); return true;
      case 'stats': if (!(await adminOnly())) return true; await cmdStats(X); return true;
      case 'catchup': if (!(await needGroup())) return true; await cmdCatchup(X); return true;
      case 'wrapped': if (!(await needGroup())) return true; await cmdWrapped(X); return true;
      case 'ghostmembers': if (!(await adminOnly())) return true; await cmdGhost(X); return true;
      case 'confessions': if (!(await adminOnly())) return true; await cmdConfessions(X); return true;
      case 'confessban': if (!(await adminOnly())) return true; await cmdConfessBan(X); return true;
      case 'confess': await cmdConfess(X); return true;
      case 'timecapsule': case 'tc': await cmdCapsule(X); return true;
      case 'capsules': await cmdCapsules(X); return true;
      case 'duel': if (!(await needGroup())) return true; await cmdDuel(X); return true;
      case 'leaderboard': case 'lb': if (!(await needGroup())) return true; await cmdLeaderboard(X); return true;
      case 'movienight': case 'mn': if (!(await adminOnly())) return true; await cmdMovieNight(X); return true;
      case 'roast': case 'vibecheck': if (!(await needGroup())) return true; await cmdRoast(X); return true;
      case 'noroast': await cmdNoRoast(X); return true;
      case 'birthday': case 'bday': await cmdBirthday(X); return true;
      case 'poya': await cmdPoya(X); return true;
      case 'lagna': await cmdLagna(X); return true;
      case 'daily': if (!(await adminOnly())) return true; await cmdDaily(X); return true;
      case 'cricket': await cmdCricket(X); return true;
      case 'ceb': await cmdCeb(X); return true;
      case 'rate': await cmdRate(X); return true;
    }
  } catch (e) { console.error(`[${ctx.number}] viral ${cmd}:`, e?.message); await X.reply(`❌ *Error:* ${D.clip(e?.message || e, 150)}`).catch(() => {}); return true; }
  return false;
}

async function isAdmin(X) {
  try {
    const gm = await D.groupMeta(X.ctx, X.chat);
    const admins = new Set(gm.participants.filter(x => x.admin).flatMap(D.idsOf));
    const who = [D.numOf(X.sender), D.numOf(X.msg.key.participantAlt), D.numOf(X.msg.key.participant)].filter(Boolean);
    return who.some(i => admins.has(i));
  } catch { return false; }
}
const targetOf = X => {                                      // @mention  >  replied-to person  >  number typed
  const m = X.p?.ctx?.mentionedJid?.[0];
  if (m) return m;
  if (X.p?.ctx?.participant && X.p?.stanzaId) return X.p.ctx.participant;
  const n = (X.args.join(' ').match(/\d{7,15}/) || [])[0];
  return n ? jidOf(n) : '';
};

function help(X) {
  const P = X.P;
  return X.reply(card('✨ *VIRAL PACK*', [
    '┃ *📲 Status (owner)*', `┃ ${P}status · ${P}sstatus <time> · ${P}save · ${P}getdp <no>`,
    '┃', '┃ *👥 Group*', `┃ ${P}stats on · ${P}catchup · ${P}wrapped · ${P}ghostmembers`,
    `┃ ${P}confessions on · ${P}confess (DM) · ${P}duel · ${P}lb · ${P}movienight`,
    `┃ ${P}roast @x · ${P}birthday set 25/12 · ${P}timecapsule 1y text · ${P}daily on`,
    '┃', '┃ *🇱🇰 Sri Lanka*', `┃ ${P}poya · ${P}lagna <sign> · ${P}cricket · ${P}ceb <units> · ${P}rate`,
  ].join('\n')));
}

// =====================================================================
//  📲 STATUS TOOLS
// =====================================================================
const MEDIA_KEYS = ['imageMessage', 'videoMessage', 'audioMessage', 'documentMessage'];
function mediaKindOf(mk, node) {
  const mime = String(node?.mimetype || '');
  if (mk === 'imageMessage') return 'image';
  if (mk === 'videoMessage') return 'video';
  if (mk === 'audioMessage') return 'audio';
  if (mime.startsWith('video/')) return 'video';        // a video sent as DOCUMENT keeps its original 4K bytes
  if (mime.startsWith('image/')) return 'image';
  return 'file';
}
// the media the command is about: the replied-to message (also a status), else the message carrying the command itself
function findSource(X) {
  const { ctx, chat, msg, p } = X;
  const sources = [];
  if (p.stanzaId) {
    const hit = D.findCached(ctx, p.stanzaId, chat, 'status@broadcast', p.ctx?.remoteJid);
    if (hit?.msg?.message) sources.push(hit.msg);
    if (p.quoted) sources.push({ key: { remoteJid: p.ctx?.remoteJid || chat, id: p.stanzaId, participant: p.ctx?.participant, fromMe: false }, message: p.quoted });
  }
  sources.push(msg);
  for (const src of sources) {
    const inner = D.unwrap(src.message) || {};
    const mk = MEDIA_KEYS.find(k => inner[k]);
    if (mk) return { src, inner, mk, node: inner[mk], kind: mediaKindOf(mk, inner[mk]) };
    const txt = inner.conversation || inner.extendedTextMessage?.text;
    if (txt && src !== msg) return { src, inner, mk: '', node: null, kind: 'text', text: String(txt) };
  }
  return null;
}
async function downloadToFile(X, s, file) {
  const m = { key: s.src.key, message: { [s.mk]: s.node } };
  let lastErr;
  for (let a = 0; a < 3; a++) {
    try {
      const stream = await D.downloadMediaMessage(m, 'stream', {}, { logger: D.logger, reuploadRequest: X.ctx.sock.updateMediaMessage });
      await pipeline(stream, D.fs.createWriteStream(file));
      return;
    } catch (e) { lastErr = e; await D.sleep(700 * (a + 1)); }
  }
  throw lastErr;
}
const extOf = (mime, kind) => ({ 'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/x-matroska': '.mkv', 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' }[String(mime).split(';')[0]] || (kind === 'video' ? '.mp4' : kind === 'image' ? '.jpg' : ''));

// the file is uploaded exactly as it is: no ffmpeg, no sharp, no re-encode  =>  no quality loss
function buildStatusContent(kind, file, mime, caption) {
  const url = { url: file };
  if (kind === 'image') return { image: url, caption: caption || '', noFoot: true };
  if (kind === 'video') return { video: url, caption: caption || '', mimetype: 'video/mp4', noFoot: true };
  return { audio: url, mimetype: mime || 'audio/mp4', ptt: true, noFoot: true };
}
async function postStatus(ctx, content) {
  const { backgroundColor, font, ...rest } = content;
  return ctx.sock.sendMessage('status@broadcast', rest, { statusJidList: audienceOf(ctx), ...(backgroundColor ? { backgroundColor, font: font ?? 2 } : {}) });
}

async function cmdStatus(X) {
  const { ctx, args } = X;
  const s = findSource(X);
  const text = args.join(' ').trim();
  if (!s || s.kind === 'file') {
    if (!text && !s?.text) return X.reply(`📲 *STATUS (full quality)*\n\n*Media:* reply to a photo / video / voice note + ${X.P}status [caption]\n*Text:* ${X.P}status Hello world\n\n💡 *4K tip:* Video eka WhatsApp walin normal widiyata yawwoth WhatsApp eka compress karanawa. *Document* widiyata (📎 → Document) bot ekata yawala, eka reply karala ${X.P}status gahanna. Eka bot eka upload karanne original file eka vitharai (re-encode na).\n\n⏰ Schedule: ${X.P}sstatus <time> [caption]\n👥 Audience: ${X.P}audience`);
    await postStatus(ctx, { text: text || s.text, backgroundColor: pick(['#075E54', '#6C3483', '#1B4F72', '#7B241C', '#145A32']), font: 2, noFoot: true });
    await X.react('✅');
    return X.reply(`✅ Text status posted to *${audienceOf(ctx).length}* contacts.`);
  }
  if (s.kind === 'text') return X.reply('❌ Text message ekak neme.');
  await X.react('⏳');
  const file = D.path.join(D.TMP_DIR, `st_${Date.now()}${extOf(s.node.mimetype, s.kind)}`);
  await D.fs.ensureDir(D.TMP_DIR);
  try {
    await downloadToFile(X, s, file);
    const size = (await D.fs.stat(file)).size;
    const warn = s.kind === 'video' && !/mp4/i.test(String(s.node.mimetype)) ? `\n⚠️ _Format eka ${s.node.mimetype} — mp4 (H.264) nathnam WhatsApp ekata play wenne nathi wenna puluwan._` : '';
    await postStatus(ctx, buildStatusContent(s.kind, file, s.node.mimetype, text || s.node.caption || ''));
    await X.react('✅');
    await X.reply(`✅ *Status posted* (original quality)\n📦 ${D.fmtBytes(size)} • 👥 ${audienceOf(ctx).length} contacts${warn}`);
  } catch (e) {
    await X.react('❌');
    await X.reply(`❌ Status post karanna beri una: ${D.clip(e.message, 140)}\n\n💡 File eka loku wadi nam WhatsApp server eka reject karanna puluwan.`);
  } finally { D.fs.remove(file).catch(() => {}); }
}

async function cmdAudience(X) {
  const { ctx } = X;
  const n = audienceOf(ctx).length;
  return X.reply(`👥 *STATUS AUDIENCE*\n\nBot ekata dannna contacts: *${n}*\n\n_Audience eka hadenne WhatsApp sync karana contacts + bot ekata message karapu / status dapu minissu walin. Bot eka aluth nam podi gananak thiyenna puluwan — kalaya gamanin wadi wenawa._`);
}

async function cmdSStatus(X) {
  const { ctx, args } = X;
  if (!args.length) return X.reply(`⏰ *SCHEDULE STATUS*\n\n${X.P}sstatus <time> [caption]  _(reply to photo/video, or add text)_\n\n*Time:* 30m · 2h · 1d · 14:30 · 25/12 08:00\n📋 ${X.P}sstatuslist\n❌ ${X.P}sstatuscancel <id>`);
  const parsed = D.parseScheduleArgs(args);
  if (!parsed) return X.reply('❌ Time eka therum gaththe na. Eg: `.sstatus 2h`, `.sstatus 14:30 Good morning`');
  if (parsed.when.getTime() < Date.now() + 10000) return X.reply('❌ Time eka anagathayen thiyenna oni.');
  if (!col('viral_jobs')) return X.reply('❌ MongoDB nathuwa schedule karanna ba.');
  const s = findSource(X);
  const id = newId('ST');
  let payload;
  if (s && s.kind !== 'text' && s.kind !== 'file') {
    const file = D.path.join(D.TMP_DIR, `sc_${id}${extOf(s.node.mimetype, s.kind)}`);
    await D.fs.ensureDir(D.TMP_DIR);
    try { await X.reply('📥 Media save karanawa...'); await downloadToFile(X, s, file); await putFile(`${ctx.number}_${id}`, file); }
    finally { D.fs.remove(file).catch(() => {}); }
    payload = { kind: s.kind, mime: s.node.mimetype, ext: extOf(s.node.mimetype, s.kind), caption: parsed.message || s.node.caption || '', fileId: `${ctx.number}_${id}` };
  } else {
    if (!parsed.message && !s?.text) return X.reply('❌ Media eka reply karanna, nathnam text ekak danna.');
    payload = { text: parsed.message || s.text };
  }
  await col('viral_jobs').insertOne({ _id: id, number: ctx.number, type: 'status', when: parsed.when, status: 'pending', created: new Date(), payload });
  return X.reply(`✅ *STATUS SCHEDULED*\n\n🆔 \`${id}\`\n⏰ ${fmtSL(parsed.when)} (SL)\n${payload.fileId ? `📎 ${payload.kind}` : '💬 text'}\n\n❌ ${X.P}sstatuscancel ${id}`);
}
async function cmdSStatusList(X) {
  const c = col('viral_jobs');
  if (!c) return X.reply('❌ MongoDB nathuwa.');
  if (X.cmd === 'sstatuscancel') {
    const id = (X.args[0] || '').toUpperCase();
    const job = id && await c.findOne({ _id: id, number: X.ctx.number, type: 'status', status: 'pending' });
    if (!job) return X.reply('❌ Mekata adala pending status ekak hamu une na.');
    await c.deleteOne({ _id: id }); if (job.payload?.fileId) await delFile(job.payload.fileId);
    return X.reply(`✅ \`${id}\` cancel kala.`);
  }
  const list = await c.find({ number: X.ctx.number, type: 'status', status: 'pending' }).sort({ when: 1 }).limit(15).toArray();
  if (!list.length) return X.reply('📭 Pending status schedules na.');
  return X.reply(`⏰ *PENDING STATUSES*\n\n${list.map(j => `*${j._id}* — ${fmtSL(j.when)}  ${j.payload.fileId ? '📎' : '💬'} ${D.clip(j.payload.caption || j.payload.text || '', 30)}`).join('\n')}`);
}

async function cmdSave(X) {
  const { ctx, msg, p } = X;
  const s = findSource(X);
  if (!s || (s.src === msg && !p.stanzaId)) return X.reply(`💾 Status ekakata (hari media message ekakata) *reply* karala ${X.P}save kiyanna.\n_Oyage ma number ekata (self chat) yawanawa._`);
  const own = D.jidNormalizedUser(ctx.sock.user.id);
  const from = D.numOf(s.src.key.participantAlt || s.src.key.participant || s.src.key.remoteJid);
  const head = `💾 *SAVED*${p.ctx?.remoteJid === 'status@broadcast' ? ' (status)' : ''}\n👤 wa.me/${from}`;
  if (X.msg.key.fromMe && p.ctx?.remoteJid === 'status@broadcast') ctx.sock.sendMessage(X.chat, { delete: msg.key }).catch(() => {});   // no ".save" left in the poster's chat
  if (s.kind === 'text') { await ctx.sock.sendMessage(own, { text: `${s.text}\n\n${head}`, noFoot: true }); return X.react('✅'); }
  const file = D.path.join(D.TMP_DIR, `sv_${Date.now()}${extOf(s.node.mimetype, s.kind)}`);
  await D.fs.ensureDir(D.TMP_DIR);
  try {
    await downloadToFile(X, s, file);
    const cap = `${head}${s.node.caption ? `\n\n${s.node.caption}` : ''}`;
    if (s.kind === 'image') await ctx.sock.sendMessage(own, { image: { url: file }, caption: cap, noFoot: true });
    else if (s.kind === 'video') await ctx.sock.sendMessage(own, { video: { url: file }, mimetype: 'video/mp4', caption: cap, noFoot: true });
    else if (s.kind === 'audio') { await ctx.sock.sendMessage(own, { audio: { url: file }, mimetype: s.node.mimetype || 'audio/mp4', ptt: !!s.node.ptt }); await ctx.sock.sendMessage(own, { text: head, noFoot: true }); }
    else await ctx.sock.sendMessage(own, { document: { url: file }, mimetype: s.node.mimetype, fileName: s.node.fileName || 'file', caption: cap, noFoot: true });
    await X.react('✅');
  } catch (e) {
    await X.react('❌');
    await X.reply(`❌ Save karanna beri una (${D.clip(e.message, 100)}).\n💡 Status eka bot online inna welawe awa nam witharai save wenne (media key oni).`);
  } finally { D.fs.remove(file).catch(() => {}); }
}

async function cmdGetDp(X) {
  const { ctx, args, chat } = X;
  const n = (args.join(' ').match(/\d{7,15}/) || [])[0];
  const jid = n ? jidOf(n) : targetOf(X) || (!X.isGroup ? chat : '');
  if (!jid) return X.reply(`🖼️ *Usage:* ${X.P}getdp 947XXXXXXXX\n_(nathnam message ekakata reply / @mention)_`);
  const own = D.jidNormalizedUser(ctx.sock.user.id);
  let url;
  try { url = await ctx.sock.profilePictureUrl(jid, 'image'); } catch { /* hidden / none */ }
  if (!url) return X.reply(`❌ wa.me/${D.numOf(jid)} ge DP eka hamu une na (nathnam privacy nisa hide).`);
  const r = await D.web.get(url, { responseType: 'arraybuffer', timeout: 30000 });
  await ctx.sock.sendMessage(own, { image: Buffer.from(r.data), caption: `🖼️ *DP*\n👤 wa.me/${D.numOf(jid)}`, noFoot: true });
  await X.react('✅');
  if (chat !== own) await X.reply('✅ DP eka oyage ma number ekata (self chat) yawwa.');
}

// =====================================================================
//  👥 GROUP: stats / catchup / wrapped / ghosts
// =====================================================================
async function cmdStats(X) {
  const { ctx, chat, args } = X;
  const a = (args[0] || '').toLowerCase();
  if (!col('viral_groups')) return X.reply('❌ MongoDB nathuwa me feature eka wada karanne na.');
  if (a === 'on') {
    await setGroup(ctx, chat, { stats: true, statsSince: new Date() });
    ctx.vg.add(chat);
    return X.reply(`📊 *GROUP STATS ON*\n\nBot eka me group eke messages *count* karanawa (text eke aksara 300k witharai, dawas 14ak thiyaganinawa) — ${X.P}catchup, ${X.P}wrapped, ${X.P}ghostmembers walata.\n\n🛑 Nawattanna: ${X.P}stats off  _(data okkoma delete wenawa)_`);
  }
  if (a === 'off') {
    await setGroup(ctx, chat, { stats: false }); ctx.vg.delete(chat);
    await col('viral_msgs')?.deleteMany({ number: ctx.number, chat });
    return X.reply('🛑 Stats off. Save karapu data okkoma delete kala.');
  }
  await flushBuf(ctx);
  const n = await col('viral_msgs')?.countDocuments({ number: ctx.number, chat }) || 0;
  return X.reply(`📊 *Stats:* ${ctx.vg.has(chat) ? 'ON' : 'OFF'}\n💬 Stored: ${n} messages\n\n${X.P}stats on / off`);
}
async function needStats(X) {
  if (X.ctx.vg?.has(X.chat)) return true;
  await X.reply(`📊 Me group ekata stats on na. Group admin kenek *${X.P}stats on* gahanna oni (eken passe awa messages walin pamanai wada karanne).`);
  return false;
}
async function recent(X, ms, limit = 20000) {
  await flushBuf(X.ctx);
  return col('viral_msgs').find({ number: X.ctx.number, chat: X.chat, at: { $gte: new Date(Date.now() - ms) } }).sort({ at: 1 }).limit(limit).toArray();
}
const nameOf = (users, id) => { const u = users.find(x => x.from === id); return u?.name || `+${tail(id)}`; };

async function cmdCatchup(X) {
  if (!(await needStats(X))) return;
  const hours = Math.min(48, Math.max(1, Number(X.args[0]) || 6));
  const docs = (await recent(X, hours * 36e5)).filter(d => d.text);
  if (docs.length < 5) return X.reply(`📭 Last ${hours}h wala ekat adu messages (${docs.length}). Summarize karanna thawa oni.`);
  await X.react('🧠');
  let lines = docs.map(d => `${d.name || '+' + tail(d.from)}: ${d.text}`);
  let t = lines.join('\n');
  if (t.length > 9000) t = t.slice(-9000);
  const out = await askAi(`You summarise WhatsApp group chats. Summarise the chat below in SINHALA (casual, friendly, you may keep names and English words). Max 6 short bullet points: main topics, any plans/decisions (with time/place if said), unanswered questions. Do NOT invent anything that is not in the chat.\n\nChat (${docs.length} messages, last ${hours} hours):\n${t}`);
  await X.reply(card(`🧠 *CATCH-UP · ${hours}h · ${docs.length} msgs*`, `\n${String(out).trim().slice(0, 1800)}\n`));
}

async function cmdWrapped(X) {
  if (!(await needStats(X))) return;
  const days = Math.min(14, Math.max(1, Number(X.args[0]) || 7));
  const docs = await recent(X, days * 864e5);
  if (docs.length < 20) return X.reply(`📭 Wrapped hadanna messages godak na (${docs.length}). Thawa poddak innna.`);
  let members = [];
  try { const gm = await D.groupMeta(X.ctx, X.chat); members = gm.participants.map(pp => D.numOf(pp.phoneNumber || pp.id)); } catch { /* ignore */ }
  const w = wrappedStats(docs, members.filter(m => m && m !== X.ctx.number));
  const L = [];
  L.push(`┃ 💬 *${w.total}* messages • 👥 ${w.users.length} active`);
  L.push('┃', '┃ 🏆 *TOP TALKERS*');
  const max = w.users[0].n;
  w.users.slice(0, 5).forEach((u, i) => L.push(`┃ ${MEDALS[i] || '▫️'} ${D.clip(u.name || '+' + tail(u.from), 16)}  ${bar(u.n, max, 8)} ${u.n}`));
  L.push('┃');
  if (w.nightOwl) L.push(`┃ 🦉 *Night owl:* ${D.clip(w.nightOwl.name || '+' + tail(w.nightOwl.from), 18)} (${w.nightOwl.night} msgs 12–5am)`);
  if (w.earlyBird) L.push(`┃ 🐓 *Early bird:* ${D.clip(w.earlyBird.name || '+' + tail(w.earlyBird.from), 18)}`);
  if (w.chatty) L.push(`┃ 📝 *Essay writer:* ${D.clip(w.chatty.name || '+' + tail(w.chatty.from), 18)} (${(w.chatty.words / w.chatty.n).toFixed(1)} words/msg)`);
  L.push(`┃ ⏰ *Busiest hour:* ${pad2(w.busiestHour)}:00`);
  if (w.emojis.length) L.push(`┃ 😎 *Top emojis:* ${w.emojis.map(([e, n]) => `${e}${n}`).join(' ')}`);
  if (w.gap.ms > 36e5) L.push(`┃ 🤫 *Longest silence:* ${(w.gap.ms / 36e5).toFixed(1)}h`);
  if (w.ghosts.length) L.push(`┃ 👻 *Ghosts:* ${w.ghosts.length} member(s) never spoke`);
  await X.reply(card(`🎁 *GROUP WRAPPED · ${days}d*`, L.join('\n')));
}

async function cmdGhost(X) {
  if (!(await needStats(X))) return;
  const days = Math.min(14, Math.max(1, Number(X.args[0]) || 14));
  const since = (await groupDoc(X.ctx, X.chat))?.statsSince;
  const docs = await recent(X, days * 864e5);
  const gm = await D.groupMeta(X.ctx, X.chat);
  const spoke = new Set(docs.map(d => d.from));
  const ghosts = gm.participants.map(pp => D.numOf(pp.phoneNumber || pp.id)).filter(n => n && n !== X.ctx.number && !spoke.has(n));
  const note = since ? `_Stats on kala: ${fmtSL(since)}_` : '';
  if (!ghosts.length) return X.reply(`✅ Last ${days}d ekata okkoma kenek katha kala! 🎉\n${note}`);
  await X.reply(`👻 *GHOST MEMBERS* (${ghosts.length}/${gm.participants.length})\nLast ${days}d ekata message na:\n\n${ghosts.slice(0, 50).map(n => `• +${n}`).join('\n')}${ghosts.length > 50 ? `\n…+${ghosts.length - 50}` : ''}\n\n${note}\n_Stats on kala welawata kalin ekata data na — eka nisa ehema inna aya ghost newei wenna puluwan._`);
}

// =====================================================================
//  🤫 CONFESSIONS
// =====================================================================
const hashSender = (ctx, chat, who) => crypto.createHash('sha256').update(`${ctx.number}|${chat}|${who}|minu`).digest('hex').slice(0, 16);

async function cmdConfessions(X) {
  const { ctx, chat, args } = X;
  if (!col('viral_groups')) return X.reply('❌ MongoDB nathuwa.');
  const a = (args[0] || '').toLowerCase();
  if (a === 'on') {
    let subject = 'Group'; try { subject = (await D.groupMeta(ctx, chat)).subject; } catch { /* ignore */ }
    await setGroup(ctx, chat, { confess: true, subject });
    return X.reply(`🤫 *CONFESSIONS ON*\n\nMembers dennata bot ekata *inbox* eke:\n${X.P}confess <message>\n\nGroup ekata anonymous widiyata post wenawa (links / numbers allowed na).\n🚫 Abuse karana kenekwa ban karanna: post eka *#id* eka balala ${X.P}confessban <id> (identity eka admin ta pennanne na).\n🛑 Nawattanna: ${X.P}confessions off`);
  }
  if (a === 'off') { await setGroup(ctx, chat, { confess: false }); return X.reply('🛑 Confessions off.'); }
  return X.reply(`🤫 Confessions: ${(await groupDoc(ctx, chat))?.confess ? 'ON' : 'OFF'}\n${X.P}confessions on / off`);
}
async function cmdConfess(X) {
  const { ctx, args, sender } = X;
  const gc = col('viral_groups');
  if (!gc) return X.reply('❌ MongoDB nathuwa.');
  if (X.isGroup) {
    try { await ctx.sock.sendMessage(X.chat, { delete: X.msg.key }); } catch { /* not admin */ }
    return ctx.sock.sendMessage(X.chat, { text: `🤫 Confession eka *group eke type karanna epa* — bot ekata *inbox* eke yawanna: ${X.P}confess <message>`, mentions: [] }).catch(() => {});
  }
  const groups = await gc.find({ number: ctx.number, confess: true }).toArray();
  if (!groups.length) return X.reply('🤫 Confessions on karapu group ekak naha.');
  let g = groups[0], text = args.join(' ').trim();
  if (groups.length > 1) {
    const idx = Number((args[0] || '').replace(/\D/g, ''));
    if (!idx || idx > groups.length) return X.reply(`🤫 Kohe danna da?\n\n${groups.map((x, i) => `*${i + 1}* ➜ ${x.subject || x.chat}`).join('\n')}\n\nUsage: ${X.P}confess <number> <message>`);
    g = groups[idx - 1]; text = args.slice(1).join(' ').trim();
  }
  if (!text) return X.reply(`🤫 *Usage:* ${X.P}confess <message>\n_(${g.subject || 'group'} ekata anonymous widiyata post wenawa)_`);
  const bad = confessProblem(text);
  if (bad) return X.reply(`❌ ${bad}`);
  const who = D.numOf(X.msg.key.participantAlt || sender || X.chat);
  // only real members may post
  let member = false;
  try { const gm = await D.groupMeta(ctx, g.chat); member = gm.participants.flatMap(D.idsOf).includes(who); } catch { /* ignore */ }
  if (!member) return X.reply('❌ Oya me group eke member kenek wage hamu une na.');
  const h = hashSender(ctx, g.chat, who);
  if ((g.confBan || []).includes(h)) return X.reply('🚫 Oyata me group ekata confess karanna ba.');
  const last = (ctx.vconfLast ||= new Map()).get(h) || 0;
  if (Date.now() - last < 3 * 60 * 1000) return X.reply('⏳ Tikak inna (minute 3ak athule ekak witharai).');
  ctx.vconfLast.set(h, Date.now());
  const r = await gc.findOneAndUpdate({ _id: g._id }, { $inc: { seq: 1 } }, { returnDocument: 'after' });
  const seq = (r?.value ?? r)?.seq || 1;
  await col('viral_conf')?.insertOne({ number: ctx.number, chat: g.chat, id: seq, h, at: new Date() });
  await ctx.sock.sendMessage(g.chat, { text: card(`🤫 *CONFESSION #${seq}*`, `\n${text}\n\n_— anonymous 🎭_`), noFoot: true });
  return X.reply(`✅ *#${seq}* ${g.subject || 'group'} ekata anonymous widiyata post kala.`);
}
async function cmdConfessBan(X) {
  const id = Number((X.args[0] || '').replace(/\D/g, ''));
  if (!id) return X.reply(`Usage: ${X.P}confessban <confession id>`);
  const c = await col('viral_conf')?.findOne({ number: X.ctx.number, chat: X.chat, id });
  if (!c) return X.reply('❌ E id ekata confession ekak naha.');
  await col('viral_groups').updateOne({ _id: `${X.ctx.number}:${X.chat}` }, { $addToSet: { confBan: c.h } });
  return X.reply(`🚫 #${id} yawapu kenawa confess karanna ban kala _(identity eka kisiwekuta pennanne na)_.`);
}

// =====================================================================
//  ⏳ TIME CAPSULE
// =====================================================================
async function cmdCapsule(X) {
  const { ctx, args, sender } = X;
  if (!col('viral_jobs')) return X.reply('❌ MongoDB nathuwa.');
  const w = parseWhen(args);
  const text = w?.rest.join(' ').trim();
  if (!w || !text) return X.reply(`⏳ *TIME CAPSULE*\n\n${X.P}timecapsule 1y Mama me dawase mewa kiwwa\n${X.P}timecapsule 6mo 2w <text>\n${X.P}timecapsule 25/12/2027 08:00 <text>\n\n_Me chat ekatama anagathayata yawanawa (max 5y)._\n📋 ${X.P}capsules`);
  const ms = w.when.getTime() - Date.now();
  if (ms < 60e3) return X.reply('❌ Adu tharam minute 1k anagathayen.');
  if (ms > 5 * 365 * 864e5 + 864e5) return X.reply('❌ Max 5 years.');
  if (text.length > 800) return X.reply('❌ Message eka loku wadi (max 800).');
  const id = newId('TC');
  await col('viral_jobs').insertOne({ _id: id, number: ctx.number, type: 'capsule', when: w.when, status: 'pending', created: new Date(), payload: { chat: X.chat, jid: sender, text, sealed: fmtSL(Date.now()).slice(0, 10), by: D.numOf(sender) } });
  return X.reply(`⏳ *SEALED*\n\n🆔 \`${id}\`\n📬 Open wenne: *${fmtSL(w.when)}* (SL)\n\n_Bot eka online inna thuru wada karanawa._`);
}
async function cmdCapsules(X) {
  const c = col('viral_jobs');
  if (!c) return X.reply('❌ MongoDB nathuwa.');
  const mine = { number: X.ctx.number, type: 'capsule', status: 'pending', 'payload.chat': X.chat, 'payload.by': D.numOf(X.sender) };
  if ((X.args[0] || '').toLowerCase() === 'cancel') {
    const r = await c.deleteOne({ ...mine, _id: (X.args[1] || '').toUpperCase() });
    return X.reply(r.deletedCount ? '✅ Cancel kala.' : '❌ Hamu une na.');
  }
  const list = await c.find(mine).sort({ when: 1 }).limit(10).toArray();
  if (!list.length) return X.reply('📭 Oyage capsules na.');
  return X.reply(`⏳ *YOUR CAPSULES*\n\n${list.map(j => `*${j._id}* — ${fmtSL(j.when)}\n   “${D.clip(j.payload.text, 40)}”`).join('\n')}\n\n❌ ${X.P}capsules cancel <id>`);
}

// =====================================================================
//  ⚔️ DUEL + leaderboard
// =====================================================================
async function cmdDuel(X) {
  const { ctx, chat, sender } = X;
  const games = (ctx.vgames ||= new Map());
  if (games.has(chat)) return X.reply('⚔️ Duel ekak dan yanawa. Iwara wenakan inna.');
  const mode = X.args.some(a => /^math$/i.test(a)) ? 'math' : X.args.some(a => /^type$/i.test(a)) ? 'type' : pick(['math', 'type']);
  const b = targetOf(X);
  const g = { stage: 'wait', mode, a: sender, b: b || '', aNum: D.numOf(X.msg.key.participantAlt || sender), exp: Date.now() + 60000 };
  games.set(chat, g);
  setTimeout(() => { if (games.get(chat) === g && g.stage === 'wait') { games.delete(chat); ctx.sock.sendMessage(chat, { text: '⌛ Duel eka expire una (kisima kenek accept kale na).', noFoot: true }).catch(() => {}); } }, 62000).unref?.();
  const mentions = [sender, b].filter(Boolean);
  return ctx.sock.sendMessage(chat, { text: card('⚔️ *DUEL*', `┃ @${D.numOf(sender)} ${b ? `vs @${D.numOf(b)}` : 'is challenging *anyone*'}\n┃ Mode: *${mode === 'math' ? '🧮 Math' : '⌨️ Typing'}*\n┃\n┃ ${b ? `@${D.numOf(b)}` : 'Challenger'}, reply *accept* (seconds 60k athule)`), mentions, noFoot: true }, { quoted: X.msg });
}
async function gameHook(ctx, msg, chat, who, text) {
  const g = ctx.vgames?.get(chat);
  if (!g || !text) return;
  const sender = msg.key.participant || msg.key.participantAlt || '';
  const norm = x => D.numOf(x);
  const isA = [norm(sender), norm(msg.key.participantAlt)].includes(g.aNum) || sender === g.a;
  if (g.stage === 'wait') {
    if (isA || !/^(accept|ok|yes|ow|hari|ah|aah)$/i.test(text.trim())) return;
    if (g.b && ![norm(sender), norm(msg.key.participantAlt)].includes(norm(g.b)) && sender !== g.b) return;
    g.b = sender; g.bNum = who; g.stage = 'count';
    await ctx.sock.sendMessage(chat, { text: '🔥 Duel start wenawa... *3*', noFoot: true });
    await D.sleep(1100); await ctx.sock.sendMessage(chat, { text: '*2*', noFoot: true });
    await D.sleep(1100); await ctx.sock.sendMessage(chat, { text: '*1*', noFoot: true });
    await D.sleep(1000 + rnd(1500));
    g.ch = makeChallenge(g.mode); g.stage = 'live'; g.startedAt = Date.now();
    await ctx.sock.sendMessage(chat, { text: `⚡ *GO!*\n\n${g.ch.text}`, noFoot: true });
    setTimeout(() => { if (ctx.vgames.get(chat) === g) { ctx.vgames.delete(chat); ctx.sock.sendMessage(chat, { text: `⌛ Time up! Kisima kenek hariyata kiwwe na.\n✅ Answer: *${g.ch.answer}*`, noFoot: true }).catch(() => {}); } }, 45000).unref?.();
    return;
  }
  if (g.stage !== 'live') return;
  const isB = [norm(sender), norm(msg.key.participantAlt)].includes(g.bNum) || sender === g.b;
  if (!isA && !isB) return;
  if (!sameAnswer(text, g.ch.answer)) return;
  ctx.vgames.delete(chat);
  const secs = ((Date.now() - g.startedAt) / 1000).toFixed(1);
  const winner = isA ? g.a : g.b;
  await col('viral_scores')?.updateOne({ _id: `${ctx.number}:${chat}:${D.numOf(winner)}` }, { $inc: { wins: 1 }, $set: { number: ctx.number, chat, user: D.numOf(winner), name: msg.pushName || '' } }, { upsert: true }).catch(() => {});
  await ctx.sock.sendMessage(chat, { text: card('🏆 *WINNER*', `┃ 🥇 @${D.numOf(winner)}\n┃ ⏱️ ${secs}s\n┃ ✅ ${g.ch.answer}`), mentions: [winner], noFoot: true });
}
async function cmdLeaderboard(X) {
  const list = await col('viral_scores')?.find({ number: X.ctx.number, chat: X.chat }).sort({ wins: -1 }).limit(10).toArray() || [];
  if (!list.length) return X.reply(`🏆 Thawama winners na. ${X.P}duel @friend gahala patan ganna!`);
  return X.reply(card('🏆 *LEADERBOARD*', list.map((u, i) => `┃ ${MEDALS[i] || '▫️'} ${D.clip(u.name || '+' + tail(u.user), 18)} — *${u.wins}* win${u.wins > 1 ? 's' : ''}`).join('\n')));
}

// =====================================================================
//  🍿 MOVIE NIGHT  (vote by replying with a number, winner is sent by the .gsend flow)
// =====================================================================
async function loadPolls(ctx) {
  ctx.vpolls = new Map();
  const c = col('viral_jobs');
  if (!c) return;
  for (const j of await c.find({ number: ctx.number, type: 'movienight', status: 'pending' }).toArray()) ctx.vpolls.set(j.payload.pollId, { id: j._id, chat: j.payload.chat, options: j.payload.options, votes: j.payload.votes || {} });
}
async function cmdMovieNight(X) {
  const { ctx, chat, args } = X;
  if (!col('viral_jobs')) return X.reply('❌ MongoDB nathuwa.');
  const parts = args.join(' ').split('|').map(s => s.trim()).filter(Boolean);
  let mins = 20;
  const last = parts[parts.length - 1] || '';
  const tm = last.match(/^(\d+)\s*(m|min|h)$/i);
  if (tm) { mins = Math.min(180, Math.max(2, Number(tm[1]) * (tm[2].toLowerCase() === 'h' ? 60 : 1))); parts.pop(); }
  if (parts.length < 2 || parts.length > 6) return X.reply(`🍿 *MOVIE NIGHT*\n\n${X.P}movienight Marco | Leo | Avatar\n${X.P}movienight Marco | Leo | 30m  _(vote time)_\n\nMembers *number eka reply* karala vote karanawa. Winner movie eka *480p* walin group ekata auto yanawa.`);
  const text = card('🍿 *MOVIE NIGHT VOTE*', `┃ Reply to *this message* with a number:\n┃\n${parts.map((o, i) => `┃ *${i + 1}* ➜ ${o}`).join('\n')}\n┃\n┃ ⏳ Voting ends in *${mins} min*`);
  const sent = await ctx.sock.sendMessage(chat, { text, noFoot: true }, { quoted: X.msg });
  const id = newId('MN');
  const pollId = sent.key.id;
  const job = { _id: id, number: ctx.number, type: 'movienight', when: new Date(Date.now() + mins * 60e3), status: 'pending', created: new Date(), payload: { chat, pollId, options: parts, votes: {}, key: sent.key } };
  await col('viral_jobs').insertOne(job);
  ctx.vpolls.set(pollId, { id, chat, options: parts, votes: {} });
}
async function pollHook(ctx, msg, who, text, p) {
  const poll = ctx.vpolls?.get(p.stanzaId);
  if (!poll || poll.chat !== msg.key.remoteJid) return;
  const n = Number(text.trim());
  if (!Number.isInteger(n) || n < 1 || n > poll.options.length) return;
  poll.votes[who] = n - 1;
  await col('viral_jobs')?.updateOne({ _id: poll.id }, { $set: { [`payload.votes.${who}`]: n - 1 } }).catch(() => {});
  ctx.sock.sendMessage(msg.key.remoteJid, { react: { text: '🗳️', key: msg.key } }).catch(() => {});
}
async function finishMovieNight(ctx, job) {
  const pl = job.payload;
  const poll = ctx.vpolls?.get(pl.pollId);
  const votes = poll?.votes || pl.votes || {};
  ctx.vpolls?.delete(pl.pollId);
  const tally = pl.options.map(() => 0);
  Object.values(votes).forEach(i => { if (tally[i] !== undefined) tally[i]++; });
  const best = Math.max(...tally);
  if (best === 0) return ctx.sock.sendMessage(pl.chat, { text: '🍿 Movie night vote ekata kisima kenek vote kale na 😅', noFoot: true });
  const winners = tally.map((v, i) => (v === best ? i : -1)).filter(i => i >= 0);
  const win = pick(winners);
  await ctx.sock.sendMessage(pl.chat, { text: card('🍿 *VOTE RESULT*', `${pl.options.map((o, i) => `┃ ${i === win ? '🏆' : '▫️'} ${o} — ${tally[i]}`).join('\n')}${winners.length > 1 ? '\n┃ _(tie — randomly picked)_' : ''}\n┃\n┃ 🎬 *${pl.options[win]}* yawanawa...`), noFoot: true });
  const fake = { key: pl.key, message: { conversation: 'movie night' } };
  await D.czGroupSend(ctx, pl.chat, fake, pl.options[win], { jid: pl.chat, name: 'Movie Night' });
}

// =====================================================================
//  🔥 ROAST / VIBECHECK  (light-hearted, opt-out with .noroast)
// =====================================================================
const roastCool = new Map();
async function cmdNoRoast(X) {
  const c = col('viral_flags');
  if (!c) return X.reply('❌ MongoDB nathuwa.');
  const who = D.numOf(X.msg.key.participantAlt || X.sender);
  const id = `${X.ctx.number}:noroast:${who}`;
  const ex = await c.findOne({ _id: id });
  if (ex) { await c.deleteOne({ _id: id }); return X.reply('✅ Ayeth roast / vibecheck karanna puluwan.'); }
  await c.insertOne({ _id: id, number: X.ctx.number, user: who });
  return X.reply(`🚫 Hari — oya gana ${X.P}roast / ${X.P}vibecheck wada karanne na. (Ayeth on karanna: ${X.P}noroast)`);
}
async function cmdRoast(X) {
  const { ctx, chat } = X;
  const jid = targetOf(X) || X.sender;
  const num = D.numOf(jid);
  if (await col('viral_flags')?.findOne({ _id: `${ctx.number}:noroast:${num}` })) return X.reply('🚫 Meyaa roast / vibecheck wala athin opt-out wela inne.');
  if (Date.now() - (roastCool.get(chat) || 0) < 20000) return X.reply('⏳ Tikak inna.');
  roastCool.set(chat, Date.now());
  const docs = ctx.vg?.has(chat) ? (await col('viral_msgs').find({ number: ctx.number, chat, from: num, text: { $ne: '' } }).sort({ at: -1 }).limit(40).toArray()) : [];
  const name = docs[0]?.name || `+${tail(num)}`;
  const vibe = X.cmd === 'vibecheck';
  await X.react('🔥');
  const ctxText = docs.length >= 5 ? `Their recent group messages:\n${docs.map(d => `- ${d.text}`).join('\n')}` : 'You know nothing about them except their name, so keep it generic and silly.';
  const out = await askAi(`Write a ${vibe ? 'fun "vibe check" personality card' : 'light-hearted friendly roast'} for "${name}" in casual SINHALA (Sinhala script, with a few English words ok), max 5 short lines, lots of emojis. STRICT: playful only — no insults about looks, body, religion, race, family, health, disability or sexuality; nothing hurtful or sexual; no personal data. ${vibe ? 'Give: vibe title, a "rating" out of 100, one superpower, one weakness (funny).' : ''}\n${ctxText}`);
  await ctx.sock.sendMessage(chat, { text: card(vibe ? '✨ *VIBE CHECK*' : '🔥 *ROAST*', `┃ @${num}\n┃\n${String(out).trim().slice(0, 900)}\n┃\n┃ _just for fun 😄 · ${X.P}noroast to opt out_`), mentions: [jid], noFoot: true }, { quoted: X.msg });
}

// =====================================================================
//  🎂 BIRTHDAYS
// =====================================================================
async function cmdBirthday(X) {
  const { ctx, chat, args } = X;
  const c = col('viral_bday');
  if (!c) return X.reply('❌ MongoDB nathuwa.');
  if (!X.isGroup) return X.reply('🎂 Group ekak athule use karanna (wish eka group ekata yanawa).');
  const sub = (args[0] || '').toLowerCase();
  const me = D.numOf(X.msg.key.participantAlt || X.sender);
  if (sub === 'set') {
    const dm = parseDayMonth(args[1]);
    if (!dm) return X.reply(`❌ ${X.P}birthday set 25/12  _(day/month)_`);
    await c.updateOne({ _id: `${ctx.number}:${chat}:${me}` }, { $set: { number: ctx.number, chat, user: me, jid: X.sender, ...dm, name: X.msg.pushName || '' } }, { upsert: true });
    return X.reply(`🎂 Hari! *${dm.dd}/${dm.mm}* dawasata wish karanawa 🎉`);
  }
  if (sub === 'remove') { await c.deleteOne({ _id: `${ctx.number}:${chat}:${me}` }); return X.reply('✅ Birthday eka ain kala.'); }
  const nowSL = sl(Date.now());
  const all = await c.find({ number: ctx.number, chat }).toArray();
  const left = b => { let d = (Date.UTC(nowSL.getUTCFullYear(), b.mm - 1, b.dd) - Date.UTC(nowSL.getUTCFullYear(), nowSL.getUTCMonth(), nowSL.getUTCDate())) / 864e5; if (d < 0) d += 365; return d; };
  const next = all.sort((a, b) => left(a) - left(b)).slice(0, 6);
  if (!next.length) return X.reply(`🎂 Thawama birthdays na.\n${X.P}birthday set 25/12`);
  return X.reply(card('🎂 *UPCOMING BIRTHDAYS*', next.map(b => `┃ ${b.dd}/${b.mm} — ${D.clip(b.name || '+' + tail(b.user), 18)} _(${left(b) === 0 ? 'today!' : left(b) + 'd'})_`).join('\n') + `\n┃\n┃ ${X.P}birthday set 25/12`));
}

// =====================================================================
//  🇱🇰 POYA / LAGNA / DAILY
// =====================================================================
function cmdPoya(X) {
  const list = poyaDays(Date.now(), 4);
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return X.reply(card('🌕 *POYA DAYS*', list.map(p => `┃ 🌕 *${p.name}*\n┃    ${p.date.toISOString().slice(0, 10)} (${days[p.date.getUTCDay()]})${p.close ? ' ⚠️' : ''}`).join('\n') + '\n┃\n┃ _Aprox. (full moon eken gananawa) — ⚠️ thiyena dawas oni nam\n┃ ±1 dawasak wenas wenna puluwan. Official calendar eka balanna._'));
}
const SIGNS = [['mesha', 'Aries', 'මේෂ'], ['vrushabha', 'Taurus', 'වෘෂභ'], ['mithuna', 'Gemini', 'මිථුන'], ['kataka', 'Cancer', 'කටක'], ['simha', 'Leo', 'සිංහ'], ['kanya', 'Virgo', 'කන්‍යා'], ['thula', 'Libra', 'තුලා'], ['vrushchika', 'Scorpio', 'වෘශ්චික'], ['dhanu', 'Sagittarius', 'ධනු'], ['makara', 'Capricorn', 'මකර'], ['kumbha', 'Aquarius', 'කුම්භ'], ['meena', 'Pisces', 'මීන']];
const lagnaCache = new Map();
async function cmdLagna(X) {
  const q = (X.args[0] || '').toLowerCase();
  const s = SIGNS.find(x => x.some(v => v.toLowerCase() === q || v.toLowerCase().startsWith(q) && q.length >= 3));
  if (!s) return X.reply(`🔮 *Usage:* ${X.P}lagna mesha\n\n${SIGNS.map(x => `${x[0]} (${x[1]})`).join(' · ')}\n\n_Entertainment witharai — ewa sathya palapala newei._`);
  const key = `${dayKeySL(Date.now())}:${s[0]}`;
  if (!lagnaCache.has(key)) {
    const out = await askAi(`Write a fun, positive daily horoscope for the zodiac sign ${s[1]} (${s[2]}) in casual SINHALA, max 4 short lines with emojis: general mood, one lucky tip, a lucky colour and number. It is just for entertainment; keep it light, never about health, money loss or death.`);
    lagnaCache.set(key, String(out).trim().slice(0, 700));
    if (lagnaCache.size > 100) lagnaCache.delete(lagnaCache.keys().next().value);
  }
  return X.reply(card(`🔮 *${s[2]} (${s[1]}) · ${dayKeySL(Date.now())}*`, `\n${lagnaCache.get(key)}\n\n_🎭 Entertainment only_`));
}
async function cmdDaily(X) {
  const a = (X.args[0] || '').toLowerCase();
  if (!col('viral_groups')) return X.reply('❌ MongoDB nathuwa.');
  if (a === 'on') { await setGroup(X.ctx, X.chat, { daily: true }); X.ctx.vgDaily.add(X.chat); return X.reply('🌅 Daily morning post ON (6:00 AM SL — date + poya info).'); }
  if (a === 'off') { await setGroup(X.ctx, X.chat, { daily: false }); X.ctx.vgDaily.delete(X.chat); return X.reply('🛑 Daily post off.'); }
  return X.reply(`🌅 ${X.P}daily on / off`);
}

// =====================================================================
//  🏏 CRICKET  (ESPNcricinfo public JSON; shared 60s cache)
// =====================================================================
let cricCache = { at: 0, list: [] };
export async function fetchCricket() {
  if (Date.now() - cricCache.at < 60000) return cricCache.list;
  const r = await D.web.get('https://hs-consumer-api.espncricinfo.com/v1/pages/matches/current', { params: { lang: 'en', latest: 'true' }, timeout: 15000, headers: { 'User-Agent': 'Mozilla/5.0' } });
  const list = (r.data?.matches || []).map(m => ({
    id: m.objectId || m.id, series: m.series?.name || '', title: m.title || '', state: String(m.state || '').toUpperCase(), status: m.statusText || m.status || '',
    teams: (m.teams || []).map(t => ({ name: t.team?.longName || t.team?.name || '?', score: [t.score, t.scoreInfo].filter(Boolean).join(' ') })),
  }));
  cricCache = { at: Date.now(), list };
  return list;
}
const isSL = m => m.teams.some(t => /sri lanka/i.test(t.name));
const fmtMatch = m => `┃ 🏏 *${m.teams.map(t => t.name).join(' vs ')}*\n${m.teams.map(t => `┃    ${t.name}: ${t.score || '-'}`).join('\n')}\n┃ _${D.clip(m.status || m.state, 60)}_`;
async function cmdCricket(X) {
  const a = (X.args[0] || '').toLowerCase();
  if (a === 'alerts') {
    if (!X.isGroup || !(X.isOwner || await isAdmin(X))) return X.reply('❌ Group admin kenekta, group ekak athule witharai.');
    const on = (X.args[1] || '').toLowerCase() === 'on';
    await setGroup(X.ctx, X.chat, { cricket: on });
    return X.reply(on ? '🏏 Sri Lanka match alerts ON (wicket / start / result).' : '🛑 Cricket alerts off.');
  }
  let list;
  try { list = await fetchCricket(); } catch (e) { return X.reply(`❌ Cricket data ganna beri una (${D.clip(e.message, 80)}).`); }
  const wanted = a === 'all' ? list : list.filter(isSL);
  const show = (wanted.length ? wanted : list).filter(m => m.state !== 'PRE').slice(0, 5);
  if (!show.length) return X.reply('🏏 Dan live / recent matches na.');
  return X.reply(card(wanted.length ? '🏏 *SRI LANKA*' : '🏏 *LIVE & RECENT*', show.map(fmtMatch).join('\n┃\n')) + `\n\n_${X.P}cricket all · ${X.P}cricket alerts on_`);
}
async function cricketTick(ctx) {
  if (Date.now() - (ctx._cricAt || 0) < 90000) return;
  ctx._cricAt = Date.now();
  const gs = await col('viral_groups')?.find({ number: ctx.number, cricket: true }).toArray();
  if (!gs?.length) return;
  let list; try { list = await fetchCricket(); } catch { return; }
  const seen = (ctx._cricSeen ||= new Map());
  for (const m of list.filter(isSL)) {
    const wk = m.teams.map(t => (String(t.score).match(/\/(\d+)/) || [])[1] || '').join('-');
    const sig = `${m.state}|${wk}`;
    const prev = seen.get(m.id);
    seen.set(m.id, sig);
    if (prev === undefined || prev === sig) continue;                      // first sight / nothing important changed
    const head = m.state === 'POST' ? '🏁 *RESULT*' : m.state === 'LIVE' && prev.startsWith('PRE') ? '🟢 *MATCH STARTED*' : '☝️ *WICKET!*';
    for (const g of gs) await ctx.sock.sendMessage(g.chat, { text: card(head, fmtMatch(m)), noFoot: true }).catch(() => {});
  }
}

// =====================================================================
//  💡 CEB bill / 💱 rates
// =====================================================================
function cmdCeb(X) {
  const units = Number(X.args[0]);
  if (!Number.isFinite(units) || units <= 0 || units > 5000) return X.reply(`💡 *Usage:* ${X.P}ceb <units>\nEg: ${X.P}ceb 120`);
  const b = cebBill(units);
  const L = b.lines.map(l => `┃ ${l.from}–${l.to}  ${l.used}u × Rs.${l.rate} = Rs.${l.cost.toLocaleString('en-US')}`);
  return X.reply(card(`💡 *CEB BILL · ${units} units*`, `${L.join('\n')}\n┃ Fixed charge: Rs.${b.fixed.toLocaleString('en-US')}\n┃\n┃ 💰 *Total: Rs.${b.total.toLocaleString('en-US')}*\n┃\n┃ _Domestic tariff (PUCSL, ${CEB_TARIFF.asOf}). Taxes / levies / arrears nathuwa — aprox. witharai. pucsl.gov.lk balanna._`));
}
let rateCache = { at: 0, data: null };
async function cmdRate(X) {
  const amount = Number((X.args.find(a => /^\d+(\.\d+)?$/.test(a))) || 1);
  const cur = (X.args.find(a => /^[a-z]{3}$/i.test(a)) || 'USD').toUpperCase();
  if (Date.now() - rateCache.at > 30 * 60e3) {
    try { const r = await D.web.get('https://open.er-api.com/v6/latest/USD', { timeout: 15000 }); if (r.data?.rates?.LKR) rateCache = { at: Date.now(), data: r.data }; }
    catch (e) { if (!rateCache.data) return X.reply(`❌ Rate ganna beri una (${D.clip(e.message, 80)}).`); }
  }
  const rt = rateCache.data?.rates;
  if (!rt || !rt[cur]) return X.reply(`❌ *${cur}* currency eka hamu une na.`);
  const lkr = (amount / rt[cur]) * rt.LKR;
  const list = ['USD', 'EUR', 'GBP', 'AUD', 'INR', 'SAR', 'AED', 'JPY'].map(c => `┃ 1 ${c} = Rs.${(rt.LKR / rt[c]).toFixed(2)}`);
  return X.reply(card('💱 *RATES*', `┃ ${amount} ${cur} = *Rs.${lkr.toLocaleString('en-US', { maximumFractionDigits: 2 })}*\n┃\n${list.join('\n')}\n┃\n┃ _Mid-market rate (bank buy/sell nemei). ${rateCache.data.time_last_update_utc?.slice(0, 16) || ''}_`));
}

export const _test = { parseWhen, poyaDays, fullMoonUTC, cebBill, wrappedStats, makeChallenge, sameAnswer, parseDayMonth, confessProblem };
