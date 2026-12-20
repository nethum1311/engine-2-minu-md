// ============================================================
//  MINU XMD  |  rstc.js  -  react to messages with STICKERS (normal + sound stickers)
//  Commands (owner):  .rstc  .unrstc      (ported from react-stiker.js by Sahril2nd / JavraaXaturn)
//    .rstc <count> [<no>] | .rstc no5, 11 | .rstc            send sticker reactions (reply to a message)
//    .rstc add | set (reply to a sticker) | list | del <no> | reset   manage the list (max 20)
//    .rstc auto on | random | off                            auto react in this chat
//    .unrstc (reply) | .unrstc all                           delete the bot's sticker reactions
// ============================================================
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const DATA_DIR = path.join(process.cwd(), 'data', 'rstc');
const DB_FILE = path.join(DATA_DIR, 'reactstc.json');
const LOG_FILE = path.join(DATA_DIR, 'rstc_sent.json');
const STORE_FILE = path.join(DATA_DIR, 'astk.json');
const MAX_LIST = 20, MAX_COUNT = 100, MAX_STICKER_BYTES = 8 * 1024 * 1024;
const DELAY_SMALL = 100, DELAY_BIG = 300, CONFIRM_MS = 30000;
const AUTO_COOLDOWN = Math.max(0, Number(process.env.RSTC_AUTO_COOLDOWN || 3000));
export const UNDO_NAMES = new Set(['unrstc', 'rstcundo', 'hapusrstc', 'delrstc']);
export const RSTC_COMMANDS = new Set(['rstc', 'reactstc', ...UNDO_NAMES]);
const NOLOG = { trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {}, child() { return NOLOG; }, level: 'silent' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const friendly = msg => { const e = new Error(msg); e.friendly = true; return e; };

// ---------- baileys (injected by pair.js) ----------
let B = null;
let ACTIVE = false;     // the Baileys patches are installed ONLY after the owner uses .rstc once (normal bot use is never touched)
export function initRstc(baileys) {
  B = baileys;
  try { if (fs.existsSync(DB_FILE)) { ACTIVE = true; installDecode(B.proto); } } catch { /* ignore */ }
}
function activate(sock) {
  if (!ACTIVE) { ACTIVE = true; try { installDecode(B.proto); } catch { /* ignore */ } }
  try { hookRstc(sock); } catch { /* ignore */ }
}
const loadBaileys = async () => { if (!B) throw new Error('Baileys not ready'); return B; };
async function downloadMedia(info) {
  const fn = B.downloadContentFromMessage || B.default?.downloadContentFromMessage;
  if (!fn) throw new Error('downloadContentFromMessage not available');
  const chunks = [];
  for await (const c of await fn(info.msg, info.type)) chunks.push(c);
  return Buffer.concat(chunks);
}

// ---------- message helpers ----------
const WRAPPERS = ['ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension', 'documentWithCaptionMessage'];
function unwrap(message) {
  let m = message;
  for (let i = 0; i < 6 && m; i++) {
    const key = WRAPPERS.find(w => m[w] && m[w].message);
    if (!key) break;
    m = m[key].message;
  }
  return m;
}
function contextField(message, field) {
  const m = unwrap(message);
  if (!m) return null;
  for (const v of Object.values(m)) {
    const x = v && typeof v === 'object' && v.contextInfo ? v.contextInfo[field] : null;
    if (x) return x;
  }
  return null;
}
const getQuoted = message => contextField(message, 'quotedMessage');
const getQuotedId = message => contextField(message, 'stanzaId');
const quotedParticipant = message => contextField(message, 'participant');
function sizeOf(msg) {
  const fl = msg && msg.fileLength;
  if (fl == null) return 0;
  if (typeof fl === 'object') return typeof fl.toNumber === 'function' ? fl.toNumber() : Number(fl.low) || 0;
  return Number(fl) || 0;
}

// ---------- read incoming sound stickers (proto drops field 134, keep raw bytes) ----------
function readVarint(b, p) {
  let r = 0, mul = 1;
  for (let i = 0; i < 10; i++) {
    if (p + i >= b.length) return [0, -1];
    const c = b[p + i];
    r += (c & 0x7f) * mul;
    if (!(c & 0x80)) return [r, p + i + 1];
    mul *= 128;
  }
  return [0, -1];
}
function scanField(buf, start, end, field) {
  let p = start;
  while (p < end) {
    let tag; [tag, p] = readVarint(buf, p);
    if (p < 0) return null;
    const f = Math.floor(tag / 8), wt = tag % 8;
    if (wt === 0) { [, p] = readVarint(buf, p); if (p < 0) return null; }
    else if (wt === 1) p += 8;
    else if (wt === 5) p += 4;
    else if (wt === 2) {
      let len; [len, p] = readVarint(buf, p);
      if (p < 0 || p + len > end) return null;
      if (f === field) return buf.subarray(p, p + len);
      p += len;
    } else return null;
  }
  return null;
}
const RAW_MAX = 300000;
function bounds(reader, length) {
  if (reader instanceof Uint8Array) return { buf: reader, start: 0, end: length === undefined ? reader.length : Math.min(reader.length, length) };
  if (reader && reader.buf) { const start = reader.pos; return { buf: reader.buf, start, end: length === undefined ? reader.len : Math.min(reader.len, start + length) }; }
  return null;
}
function installSticker(proto) {
  const SM = proto && proto.Message && proto.Message.StickerMessage;
  if (!SM || typeof SM.decode !== 'function' || SM.decode.__astk) return false;
  const orig = SM.decode;
  const wrapped = function decode(reader, length) {
    const bd = bounds(reader, length);
    const msg = orig.apply(this, arguments);
    if (bd && msg && typeof msg === 'object') {
      try {
        const au = scanField(bd.buf, bd.start, bd.end, 26);
        if (au) msg.__audioRaw = Buffer.from(au);
        if (bd.end - bd.start < RAW_MAX) msg.__raw = Buffer.from(bd.buf.subarray(bd.start, bd.end));
      } catch { /* ignore */ }
    }
    return msg;
  };
  wrapped.__astk = true;
  SM.decode = wrapped;
  return true;
}
function installDecode(proto) {
  try { installSticker(proto); } catch { /* ignore */ }
  if (!proto || !proto.Message || typeof proto.Message.decode !== 'function' || proto.Message.decode.__astk) return false;
  const orig = proto.Message.decode;
  let depth = 0;
  const wrapped = function decode(reader, length) {
    let buf = null, start = 0, end = 0;
    if (reader instanceof Uint8Array) { buf = reader; end = length === undefined ? reader.length : Math.min(reader.length, length); }
    else if (reader && reader.buf) { buf = reader.buf; start = reader.pos; end = length === undefined ? reader.len : Math.min(reader.len, start + length); }
    const top = depth === 0;
    depth++;
    let msg;
    try { msg = orig.apply(this, arguments); } finally { depth--; }
    if (buf && msg && typeof msg === 'object') {
      try {
        const fp = scanField(buf, start, end, 134);
        if (fp) msg.__audioSticker = Buffer.from(fp);
        if ((fp || msg.stickerMessage) && end - start < RAW_MAX) msg.__raw = Buffer.from(buf.subarray(start, end));
        if (top && end - start < RAW_MAX) {
          const inner = msg.deviceSentMessage && msg.deviceSentMessage.message;
          if (fp || msg.stickerMessage || (inner && (inner.stickerMessage || inner.__audioSticker))) {
            const outer = Buffer.from(buf.subarray(start, end));
            msg.__outerRaw = outer;
            if (inner && typeof inner === 'object') inner.__outerRaw = outer;
          }
        }
      } catch { /* ignore */ }
    }
    return msg;
  };
  wrapped.__astk = true;
  proto.Message.decode = wrapped;
  return true;
}

function parseStrict(buf) {
  const out = []; let p = 0;
  while (p < buf.length) {
    let tag; [tag, p] = readVarint(buf, p);
    if (p < 0) return null;
    const f = Math.floor(tag / 8), wt = tag % 8;
    if (f < 1) return null;
    if (wt === 0) { [, p] = readVarint(buf, p); if (p < 0) return null; out.push({ f, wt }); }
    else if (wt === 1) { p += 8; if (p > buf.length) return null; out.push({ f, wt }); }
    else if (wt === 5) { p += 4; if (p > buf.length) return null; out.push({ f, wt }); }
    else if (wt === 2) {
      let len; [len, p] = readVarint(buf, p);
      if (p < 0 || p + len > buf.length) return null;
      out.push({ f, wt, sub: buf.subarray(p, p + len) });
      p += len;
    } else return null;
  }
  return out;
}
function looksLikeAudio(fields) {
  const mime = fields.find(x => x.f === 2 && x.sub);
  if (!mime || !mime.sub.toString('latin1').startsWith('audio/')) return false;
  const url = fields.find(x => x.f === 1 && x.sub);
  const dp = fields.find(x => x.f === 9 && x.sub);
  return !!((url && url.sub.toString('latin1').startsWith('http')) || (dp && dp.sub.toString('latin1').startsWith('/')) || fields.some(x => x.f === 7 && x.sub));
}
function findAudioDeep(buf, depth = 0) {
  const fields = parseStrict(buf);
  if (!fields || depth > 8) return null;
  if (depth > 0 && looksLikeAudio(fields)) return buf;
  for (const x of fields) {
    if (!x.sub || x.sub.length < 8) continue;
    const r = findAudioDeep(x.sub, depth + 1);
    if (r) return r;
  }
  return null;
}

const STORE_MAX = 300;
let store = null;
function loadStore() {
  if (store) return store;
  store = new Map();
  try { for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(STORE_FILE, 'utf8')))) store.set(k, v); } catch { /* none yet */ }
  return store;
}
let storeTimer = null;
function saveStore() {
  if (storeTimer) return;
  storeTimer = setTimeout(() => {
    storeTimer = null;
    try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(STORE_FILE, JSON.stringify(Object.fromEntries(store))); } catch (e) { console.error('[rstc] save incoming failed:', e.message); }
  }, 2000);
  storeTimer.unref?.();
}
function extractRaw(um, b) {
  if (!um) return null;
  if (um.stickerMessage && um.stickerMessage.__audioRaw) return { stickerMsg: um.stickerMessage, audioBytes: um.stickerMessage.__audioRaw };
  if (um.__audioSticker) {
    const fp = um.__audioSticker;
    const inner = scanField(fp, 0, fp.length, 1);
    const st = inner && scanField(inner, 0, inner.length, 26);
    if (st) {
      const au = scanField(st, 0, st.length, 26) || findAudioDeep(st);
      if (au) return { stickerMsg: b.proto.Message.StickerMessage.decode(st), audioBytes: au };
    }
    const au = findAudioDeep(fp);
    if (au && um.stickerMessage) return { stickerMsg: um.stickerMessage, audioBytes: au };
  }
  const raw = um.__outerRaw || um.__raw || (um.stickerMessage && um.stickerMessage.__raw);
  if (raw) {
    const au = findAudioDeep(raw);
    if (au) {
      let sm = um.stickerMessage;
      if (!sm) { const st = scanField(raw, 0, raw.length, 26); if (st) sm = b.proto.Message.StickerMessage.decode(st); }
      if (sm) return { stickerMsg: sm, audioBytes: au };
    }
  }
  return null;
}
async function recordIncoming(m) {
  try {
    const um = m && m.message && unwrap(m.message);
    if (!um || !(um.stickerMessage || um.__audioSticker || um.__outerRaw)) return;
    const b = await loadBaileys();
    const r = extractRaw(um, b);
    const id = m.key && m.key.id;
    if (!r || !id) return;
    loadStore().set(id, { st: Buffer.from(b.proto.Message.StickerMessage.encode(r.stickerMsg).finish()).toString('base64'), au: Buffer.from(r.audioBytes).toString('base64') });
    while (store.size > STORE_MAX) store.delete(store.keys().next().value);
    saveStore();
  } catch (e) { console.error('[rstc] record failed:', e.message); }
}
async function getAudioSticker(message, stanzaId) {
  const b = await loadBaileys();
  const r = extractRaw(unwrap(message), b);
  if (r) return { sticker: { type: 'sticker', msg: r.stickerMsg }, audio: { type: 'audio', msg: b.proto.Message.AudioMessage.decode(r.audioBytes) } };
  const rec = stanzaId && loadStore().get(stanzaId);
  if (!rec) return null;
  return {
    sticker: { type: 'sticker', msg: b.proto.Message.StickerMessage.decode(Buffer.from(rec.st, 'base64')) },
    audio: { type: 'audio', msg: b.proto.Message.AudioMessage.decode(Buffer.from(rec.au, 'base64')) },
  };
}
async function getSticker(m) {
  const q = getQuoted(m.message);
  if (!q) return null;
  const as = await getAudioSticker(q, getQuotedId(m.message));
  if (as) {
    if (sizeOf(as.sticker.msg) > MAX_STICKER_BYTES) throw friendly('Sticker is too big.');
    const vis = await downloadMedia(as.sticker);
    const audio = as.audio ? await downloadMedia(as.audio) : null;
    return { kind: 'audio', vis, audio, audioSec: as.audio ? Number(as.audio.msg.seconds) || null : null };
  }
  const um = unwrap(q);
  if (um && um.stickerMessage) {
    if (sizeOf(um.stickerMessage) > MAX_STICKER_BYTES) throw friendly('Sticker is too big.');
    return { kind: 'normal', vis: await downloadMedia({ type: 'sticker', msg: um.stickerMessage }), audio: null, audioSec: null };
  }
  return null;
}

// ---------- DB ----------
function loadDB() {
  try {
    const j = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    return { stickers: Array.isArray(j.stickers) ? j.stickers : [], autoChats: j.autoChats && typeof j.autoChats === 'object' ? j.autoChats : {} };
  } catch { return { stickers: [], autoChats: {} }; }
}
function saveDB(db) { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(DB_FILE, JSON.stringify(db)); }

// ---------- encode patch (raw fields) ----------
let patched = false;
function patchProto(proto) {
  if (patched) return;
  patched = true;
  const orig = proto.Message.encode;
  const wrapped = function encode(message, writer) {
    const w = orig.call(this, message, writer);
    if (message && message.__rstcCtx) w.uint32(282).bytes(message.__rstcCtx);
    if (message && message.__rstcAudio) w.uint32(1074).bytes(message.__rstcAudio);
    return w;
  };
  for (const k of Object.keys(orig)) if (k.startsWith('__')) wrapped[k] = orig[k];
  wrapped.__rstc = true;
  proto.Message.encode = wrapped;
}
let nativeAssoc = null;
function supportsAssoc(proto) {
  if (nativeAssoc !== null) return nativeAssoc;
  try {
    const bytes = proto.MessageContextInfo.encode({ messageAssociation: { associationType: 11, parentMessageKey: { remoteJid: 'a@s.whatsapp.net', fromMe: false, id: 'X' } } }).finish();
    nativeAssoc = bytes.length > 0;
  } catch { nativeAssoc = false; }
  return nativeAssoc;
}
function ctxBytes(key) {
  const { Writer } = require('protobufjs/minimal');
  const kw = Writer.create();
  kw.uint32(10).string(key.remoteJid);
  kw.uint32(16).bool(!!key.fromMe);
  kw.uint32(26).string(key.id);
  if (key.participant) kw.uint32(34).string(key.participant);
  const assoc = Writer.create().uint32(8).uint32(11).uint32(18).bytes(kw.finish()).finish();
  return Buffer.from(Writer.create().uint32(82).bytes(assoc).finish());
}
function ctxObject(key) {
  const k = { remoteJid: key.remoteJid, fromMe: !!key.fromMe, id: key.id };
  if (key.participant) k.participant = key.participant;
  return { messageAssociation: { associationType: 11, parentMessageKey: k } };
}

// ---------- target message ----------
const numberOf = jid => String(jid || '').split('@')[0].split(':')[0];
function isMe(sock, jid) {
  const n = numberOf(jid);
  if (!n) return false;
  const u = sock.user || {};
  return n === numberOf(u.id) || (!!u.lid && n === numberOf(u.lid));
}
function targetFromReply(sock, m) {
  const id = getQuotedId(m.message);
  if (!id) return null;
  const chat = m.key.remoteJid;
  const part = quotedParticipant(m.message);
  const fromMe = !!part && isMe(sock, part);
  const key = { remoteJid: chat, fromMe, id };
  if (String(chat).endsWith('@g.us') && !fromMe && part) key.participant = part;
  return key;
}

// ---------- send one sticker reaction ----------
async function sendReact(sock, b, chat, entry, key) {
  patchProto(b.proto);
  const gen = b.generateMessageIDV2 || b.generateMessageID;
  const id = gen(sock.user && sock.user.id);
  const native = supportsAssoc(b.proto);
  const SM = b.proto.Message.StickerMessage;
  const smObj = SM.decode(Buffer.from(entry.st, 'base64'));
  let msg;
  if (entry.k === 'a' && entry.au) {
    const { Writer } = require('protobufjs/minimal');
    const smW = SM.encode(smObj);
    smW.uint32(210).bytes(Buffer.from(entry.au, 'base64'));
    const iw = Writer.create().uint32(210).bytes(Buffer.from(smW.finish()));
    iw.uint32(282).bytes(ctxBytes(key));
    const fp = Writer.create().uint32(10).bytes(iw.finish()).finish();
    msg = { __rstcAudio: Buffer.from(fp) };
    if (native) msg.messageContextInfo = ctxObject(key); else msg.__rstcCtx = ctxBytes(key);
  } else {
    msg = { stickerMessage: smObj };
    if (native) msg.messageContextInfo = ctxObject(key); else msg.__rstcCtx = ctxBytes(key);
  }
  await sock.relayMessage(chat, msg, { messageId: id });
  return id;
}

function isAnimatedWebp(buf) { try { return buf.toString('ascii', 12, 16) === 'VP8X' && (buf[20] & 0x02) !== 0; } catch { return false; } }
async function buildEntry(sock, b, sk) {
  const up = { upload: sock.waUploadToServer, logger: NOLOG };
  const animated = isAnimatedWebp(sk.vis);
  const st = await b.prepareWAMessageMedia({ sticker: sk.vis, mimetype: 'image/webp', width: 512, height: 512, isAnimated: animated }, up);
  const e = {
    k: 's', animated, size: sk.vis.length,
    h: crypto.createHash('sha256').update(sk.vis).update(sk.audio || '').digest('hex'),
    st: Buffer.from(b.proto.Message.StickerMessage.encode(st.stickerMessage).finish()).toString('base64'),
  };
  if (sk.kind === 'audio' && sk.audio) {
    const au = await b.prepareWAMessageMedia({ audio: sk.audio, mimetype: 'audio/ogg; codecs=opus', ptt: false }, up);
    if (sk.audioSec) au.audioMessage.seconds = Math.max(1, Math.round(sk.audioSec));
    e.k = 'a';
    e.sec = au.audioMessage.seconds || null;
    e.au = Buffer.from(b.proto.Message.AudioMessage.encode(au.audioMessage).finish()).toString('base64');
  }
  return e;
}

// ---------- reaction log (for .unrstc) ----------
const LOG_MAX_TARGETS = 100, LOG_MAX_IDS = 500;
let logDb = null;
function logLoad() {
  if (logDb) return logDb;
  try { logDb = JSON.parse(fs.readFileSync(LOG_FILE, 'utf8')); } catch { logDb = {}; }
  if (!logDb || typeof logDb !== 'object') logDb = {};
  return logDb;
}
let logTimer = null;
function logSave() {
  if (logTimer) return;
  logTimer = setTimeout(() => {
    logTimer = null;
    try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(LOG_FILE, JSON.stringify(logDb)); } catch (e) { console.error('[rstc] save log failed:', e.message); }
  }, 800);
  logTimer.unref?.();
}
function logAdd(chat, parentId, id) {
  const d = logLoad();
  const c = d[chat] || (d[chat] = {});
  const arr = c[parentId] || (c[parentId] = []);
  arr.push(id);
  if (arr.length > LOG_MAX_IDS) arr.shift();
  const keys = Object.keys(c);
  if (keys.length > LOG_MAX_TARGETS) delete c[keys[0]];
  logSave();
}
const logPeek = (chat, parentId) => { const c = logLoad()[chat]; return (c && c[parentId] && c[parentId].slice()) || []; };
const logTargets = chat => { const c = logLoad()[chat] || {}; return Object.keys(c).filter(k => c[k] && c[k].length); };
function logRemove(chat, parentId, id) {
  const c = logLoad()[chat];
  if (!c || !c[parentId]) return;
  c[parentId] = c[parentId].filter(x => x !== id);
  if (!c[parentId].length) delete c[parentId];
  if (!Object.keys(c).length) delete logLoad()[chat];
  logSave();
}
function parseCtxId(buf) {
  try {
    const { Reader } = require('protobufjs/minimal');
    const r = Reader.create(buf);
    while (r.pos < r.len) {
      const t = r.uint32();
      if (t === 82) {
        const a = Reader.create(r.bytes());
        let type = 0;
        while (a.pos < a.len) {
          const ta = a.uint32();
          if (ta === 8) type = a.uint32();
          else if (ta === 18) {
            const k = Reader.create(a.bytes());
            let id = null;
            while (k.pos < k.len) { const tk = k.uint32(); if (tk === 26) id = k.string(); else k.skipType(tk & 7); }
            if (type === 11 && id) return id;
          } else a.skipType(ta & 7);
        }
      } else r.skipType(t & 7);
    }
  } catch { /* ignore */ }
  return null;
}
function parentIdOf(msg) {
  if (!msg || typeof msg !== 'object') return null;
  const na = msg.messageContextInfo && msg.messageContextInfo.messageAssociation;
  if (na && Number(na.associationType) === 11 && na.parentMessageKey && na.parentMessageKey.id) return na.parentMessageKey.id;
  if (msg.__rstcCtx) return parseCtxId(msg.__rstcCtx);
  return null;
}

// ---------- texts ----------
const kb = n => (n / 1024).toFixed(0) + ' KB';
const descr = s => (s.k === 'a' ? 'sound' + (s.sec ? ' ' + s.sec + 's' : '') : 'normal') + ', ' + (s.animated ? 'animated' : 'static') + ', ' + kb(s.size);
const HELP = 'ℹ️ *rstc: react with stickers*\n' +
  '*Send* (reply to the target message): *rstc <count>* (max ' + MAX_COUNT + '), *rstc <count> <no>* (use sticker no), *rstc no5, 11* (sticker 5 x11), *rstc* (one round)\n' +
  '*Manage* (reply to a sticker): *rstc set* (replace with 1), *rstc add* (max ' + MAX_LIST + ')\n' +
  '*No reply*: *rstc list*, *rstc del <no>*, *rstc reset*\n' +
  '*Auto*: *rstc auto on* (first sticker), *rstc auto random*, *rstc auto off*\n' +
  '*Remove*: *unrstc* (reply), *unrstc all*\n' +
  'set / del / reset ask for confirmation: add *ya* (or yes) within ' + CONFIRM_MS / 1000 + 's.';
const EMPTY = '⚠️ Sticker list is empty. Reply to a sticker with *rstc add* first.';
const USAGE = '⚠️ Format: *.rstc no5, 11* (sticker 5 x11) or *.rstc 11,no5*. Without a count (*.rstc no5*) = once. Reply to the message to react to.';
const isYes = a => ['ya', 'yes', 'y', 'confirm'].includes(String(a || '').toLowerCase());

function rewriteArgs(args) {
  const raw = args.join(' ').toLowerCase();
  const m = raw.match(/(?<![a-z])no\.?\s*(\d+)/);
  if (!m) return args;
  const rest = raw.replace(m[0], ' ');
  if (!/^[\s,;]*(\d+)?[\s,;]*$/.test(rest)) return null;
  const c = rest.match(/\d+/);
  return [c ? c[0] : '1', m[1]];
}

let busy = false;
const pending = new Map();

async function rstcMain(sock, m, args) {
  const chat = m.key.remoteJid;
  const say = text => sock.sendMessage(chat, { text }, { quoted: m });
  const react = emoji => sock.sendMessage(chat, { react: { text: emoji, key: m.key } }).catch(() => {});
  const sub = String(args[0] || '').toLowerCase();
  const db = loadDB();
  const who = chat + '|' + (m.key.fromMe ? 'me' : (m.key.participant || chat));
  const ask = a => pending.set(who + '|' + a, Date.now() + CONFIRM_MS);
  const live = a => (pending.get(who + '|' + a) || 0) > Date.now();
  const done = a => pending.delete(who + '|' + a);
  const noPending = cmd => say('⚠️ Nothing is waiting for confirmation (or it expired). Type *' + cmd + '* first.');

  if (sub === 'help') return say(HELP);
  if (sub === 'list') {
    if (!db.stickers.length) return say(EMPTY);
    const rows = db.stickers.map((s, i) => (i + 1) + '. ' + (s.k === 'a' ? '🔊 sound' + (s.sec ? ' ' + s.sec + 's' : '') : '🖼️ normal') + ' · ' + (s.animated ? 'animated' : 'static') + ' · ' + kb(s.size));
    return say('📋 *Reaction stickers* (' + db.stickers.length + '/' + MAX_LIST + ')\n' + rows.join('\n'));
  }
  if (sub === 'reset') {
    const arg = String(args[1] || '').toLowerCase();
    if (arg === 'cancel' || arg === 'batal') { done('reset'); return say('👍 Reset cancelled.'); }
    if (isYes(arg)) {
      if (!live('reset')) return noPending('rstc reset');
      done('reset');
      const n = db.stickers.length; db.stickers = []; saveDB(db);
      return say('🗑️ List cleared (' + n + ' stickers removed).');
    }
    if (!db.stickers.length) return say('ℹ️ The list is already empty.');
    ask('reset');
    return say('⚠️ This removes *' + db.stickers.length + ' stickers*. Type *rstc reset ya* within ' + CONFIRM_MS / 1000 + 's, or *rstc reset cancel*.');
  }
  if (sub === 'del') {
    const n = parseInt(args[1], 10);
    if (!(n >= 1 && n <= db.stickers.length)) return say('⚠️ Use: *rstc del <no>* (see *rstc list*).');
    const act = 'del' + n;
    if (isYes(args[2])) {
      if (!live(act)) return noPending('rstc del ' + n);
      done(act); db.stickers.splice(n - 1, 1); saveDB(db);
      return say('🗑️ Sticker ' + n + ' deleted. ' + db.stickers.length + ' left.');
    }
    ask(act);
    return say('⚠️ Delete sticker *no ' + n + '* (' + descr(db.stickers[n - 1]) + ')? Type *rstc del ' + n + ' ya* within ' + CONFIRM_MS / 1000 + 's.');
  }
  if (sub === 'auto') {
    const mode = String(args[1] || '').toLowerCase();
    if (mode === 'on' || mode === 'random') {
      if (!db.stickers.length) return say(EMPTY);
      db.autoChats[chat] = mode === 'on' ? 'first' : 'random'; saveDB(db);
      return say('✅ Auto react ' + (mode === 'on' ? '(first sticker)' : '(random)') + ' ON in this chat. Cooldown ' + Math.round(AUTO_COOLDOWN / 1000) + 's per chat.');
    }
    if (mode === 'off') { delete db.autoChats[chat]; saveDB(db); return say('⛔ Auto react OFF in this chat.'); }
    return say('Use: *rstc auto on* / *rstc auto random* / *rstc auto off*. This chat: ' + (db.autoChats[chat] ? (db.autoChats[chat] === 'random' ? 'random' : 'first sticker') : 'off') + '.');
  }

  if (sub === 'set' || sub === 'add') {
    if (sub === 'add' && db.stickers.length >= MAX_LIST) return say('⚠️ List is full (max ' + MAX_LIST + '). Use *rstc del <no>*.');
    if (sub === 'set' && db.stickers.length) {
      if (isYes(args[1])) { if (!live('set')) return noPending('rstc set'); }
      else { ask('set'); return say('⚠️ *rstc set* replaces ' + db.stickers.length + ' stickers with 1. Reply to the sticker and type *rstc set ya* within ' + CONFIRM_MS / 1000 + 's. To keep the others use *rstc add*.'); }
    }
    if (busy) return say('⏳ Busy with another sticker, try again in a moment.');
    busy = true;
    await react('⏳');
    try {
      const sk = await getSticker(m);
      if (!sk) { await react('⚠️'); return say('⚠️ Reply to a *sticker* first, then type *rstc ' + sub + (sub === 'set' && db.stickers.length ? ' ya' : '') + '*.'); }
      const b = await loadBaileys();
      const e = await buildEntry(sock, b, sk);
      if (sub === 'add' && db.stickers.some(s => s.h === e.h)) { await react('⚠️'); return say('⚠️ That sticker is already in the list.'); }
      if (sub === 'set') { db.stickers = [e]; done('set'); } else db.stickers.push(e);
      saveDB(db);
      await react('✅');
      return say('✅ ' + (sub === 'set' ? 'List replaced with 1 sticker' : 'Sticker added (no ' + db.stickers.length + ')') + ' — ' + descr(e) + '. Total: ' + db.stickers.length + '/' + MAX_LIST + '.');
    } catch (e) {
      if (!e.friendly) console.error('[rstc] ' + sub + ':', e?.stack || e?.message || e);
      await react('❌');
      return say('❌ Failed: ' + String(e?.message || e).slice(0, 200));
    } finally { busy = false; }
  }

  if (sub && !/^\d+$/.test(sub)) return say(HELP);
  if (!db.stickers.length) return say(EMPTY);
  const key = targetFromReply(sock, m);
  if (!key) return say('⚠️ Reply to the message you want to react to. Help: *rstc help*.');

  let list = db.stickers;
  if (args[1] !== undefined) {
    const n = parseInt(args[1], 10);
    if (!(n >= 1 && n <= db.stickers.length)) return say('⚠️ No such sticker (see *rstc list*, you have ' + db.stickers.length + ').');
    list = [db.stickers[n - 1]];
  }
  let count = sub ? parseInt(sub, 10) : list.length;
  if (!(count >= 1)) return say(HELP);
  if (count > MAX_COUNT) count = MAX_COUNT;
  if (busy) return say('⏳ Busy with another reaction run, try again in a moment.');
  busy = true;
  try {
    const b = await loadBaileys();
    const delay = count > 20 ? DELAY_BIG : DELAY_SMALL;
    let ok = 0, failStreak = 0, lastErr = '';
    for (let i = 0; i < count; i++) {
      try { await sendReact(sock, b, chat, list[i % list.length], key); ok++; failStreak = 0; }
      catch (e) {
        lastErr = String(e?.message || e).slice(0, 150);
        console.error('[rstc] send failed:', e?.stack || e?.message || e);
        if (++failStreak >= 3) break;
      }
      if (i < count - 1) await sleep(delay);
    }
    if (ok < count) return say('⚠️ Sent ' + ok + '/' + count + (lastErr ? ' (error: ' + lastErr + ')' : '') + '.');
    if (count > 5) return say('✅ ' + ok + ' reactions sent.');
  } finally { busy = false; }
}

let undoBusy = false;
async function unrstc(sock, m, args) {
  const chat = m.key.remoteJid;
  const say = text => sock.sendMessage(chat, { text }, { quoted: m });
  const sub = String(args[0] || '').toLowerCase();
  let targets;
  if (sub === 'all') {
    targets = logTargets(chat);
    if (!targets.length) return say('ℹ️ No sticker reactions are recorded in this chat.');
  } else {
    const tid = getQuotedId(m.message);
    if (!tid) return say('⚠️ Reply to the message whose sticker reactions you want removed, or use *unrstc all*.');
    targets = [tid];
    if (!logPeek(chat, tid).length) return say('ℹ️ No bot sticker reactions recorded on that message. (Reactions sent before this feature was active are not recorded.)');
  }
  if (undoBusy) return say('⏳ Busy removing other reactions, try again in a moment.');
  undoBusy = true;
  try {
    const total = targets.reduce((n, t) => n + logPeek(chat, t).length, 0);
    const delay = total > 20 ? DELAY_BIG : DELAY_SMALL + 20;
    let ok = 0, fail = 0, failStreak = 0, lastErr = '';
    outer:
    for (const t of targets) {
      for (const id of logPeek(chat, t)) {
        try {
          await sock.sendMessage(chat, { delete: { remoteJid: chat, fromMe: true, id } });
          logRemove(chat, t, id); ok++; failStreak = 0;
        } catch (e) {
          fail++; lastErr = String(e?.message || e).slice(0, 150);
          if (++failStreak >= 3) break outer;
        }
        await sleep(delay);
      }
    }
    if (fail) return say('⚠️ Removed ' + ok + '/' + total + (lastErr ? ' (error: ' + lastErr + ')' : '') + '.');
    return say('✅ ' + ok + ' sticker reactions removed.');
  } finally { undoBusy = false; }
}

// owner command entry: cmd is the typed command name
export async function handleRstc(sock, m, args, cmd) {
  activate(sock);
  if (UNDO_NAMES.has(cmd)) return unrstc(sock, m, args);
  const a = rewriteArgs(args);
  if (!a) return sock.sendMessage(m.key.remoteJid, { text: USAGE }, { quoted: m });
  return rstcMain(sock, m, a);
}

// ---------- auto react + reaction log + incoming sound-sticker recorder ----------
const lastAuto = new Map();
const SKIP_KEYS = new Set(['messageContextInfo', 'senderKeyDistributionMessage', 'protocolMessage', 'reactionMessage', 'pollUpdateMessage', 'keepInChatMessage', 'encReactionMessage']);
async function onUpsert(sock, ev) {
  let db = null;
  for (const m of (ev && ev.messages) || []) {
    try {
      if (!m || !m.key || !m.message) continue;
      recordIncoming(m);
      if (ev.type && ev.type !== 'notify') continue;
      if (m.key.fromMe) continue;
      const chat = m.key.remoteJid;
      if (!chat || chat === 'status@broadcast' || String(chat).endsWith('@newsletter')) continue;
      const ts = Number((m.messageTimestamp && (m.messageTimestamp.low ?? m.messageTimestamp)) || 0);
      if (ts && Date.now() / 1000 - ts > 120) continue;
      if (!db) db = loadDB();
      const mode = db.autoChats[chat];
      if (!mode || !db.stickers.length) continue;
      const um = unwrap(m.message) || {};
      if (!Object.keys(um).some(k => !SKIP_KEYS.has(k) && !k.startsWith('__'))) continue;
      const assoc = um.messageContextInfo && um.messageContextInfo.messageAssociation;
      if ((um.stickerMessage || um.__audioSticker) && assoc && Number(assoc.associationType) === 11) continue;
      const now = Date.now();
      if (now - (lastAuto.get(chat) || 0) < AUTO_COOLDOWN) continue;
      lastAuto.set(chat, now);
      if (lastAuto.size > 500) lastAuto.delete(lastAuto.keys().next().value);
      const entry = mode === 'random' ? db.stickers[Math.floor(Math.random() * db.stickers.length)] : db.stickers[0];
      const key = { remoteJid: chat, fromMe: false, id: m.key.id };
      if (String(chat).endsWith('@g.us') && (m.key.participant || m.participant)) key.participant = m.key.participant || m.participant;
      await sendReact(sock, await loadBaileys(), chat, entry, key);
    } catch (e) { console.error('[rstc] auto failed:', e?.message || e); }
  }
}

// call once for every new socket
export function hookRstc(s) {
  if (!ACTIVE || !s || s.__rstcHooked || !s.ev || typeof s.relayMessage !== 'function') return;
  s.__rstcHooked = true;
  const orig = s.relayMessage.bind(s);
  s.relayMessage = async (jid, message, opts) => {
    const r = await orig(jid, message, opts);
    try { const pid = parentIdOf(message), id = opts && opts.messageId; if (pid && id) logAdd(jid, pid, id); } catch { /* never break sending */ }
    return r;
  };
  s.ev.on('messages.upsert', ev => { onUpsert(s, ev).catch(() => {}); });
}
