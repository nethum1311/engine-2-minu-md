// ============================================================
//  MINU XMD  |  saudio.js  -  video -> moving sticker WITH sound  (.saudio)
//  Needs ffmpeg (ffmpeg-static is installed automatically; or set FFMPEG_PATH)
// ============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const MAX_STICKER_BYTES = 500000;
const SOUND_SECONDS = 5;
let ffmpegPath = null, protoPatched = false;

async function getFfmpeg() {
  if (ffmpegPath) return ffmpegPath;
  if (process.env.FFMPEG_PATH) return (ffmpegPath = process.env.FFMPEG_PATH);
  try { const m = await import('ffmpeg-static'); const p = m.default || m; if (typeof p === 'string' && fs.existsSync(p)) return (ffmpegPath = p); } catch { /* not installed */ }
  return (ffmpegPath = 'ffmpeg');
}

function run(bin, args, { timeoutMs = 120000, capture = false } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false, stderr = '';
    const child = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    const finish = (err, val) => { if (settled) return; settled = true; clearTimeout(timer); err ? reject(err) : resolve(val); };
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } finish(new Error('Media process took too long.')); }, timeoutMs);
    child.stderr.on('data', c => { stderr += c.toString(); if (stderr.length > 20000) stderr = stderr.slice(-20000); });
    child.on('error', e => finish(e.code === 'ENOENT' ? new Error('ffmpeg not found. Install ffmpeg-static (npm install) or set FFMPEG_PATH.') : e));
    child.on('close', code => {
      if (capture) return finish(null, stderr);
      if (code === 0) return finish(null, '');
      finish(new Error(stderr.trim().split('\n').slice(-3).join(' | ') || `ffmpeg failed (${code})`));
    });
  });
}

// ffmpeg -i prints stream info on stderr (exit code 1 without output file is expected)
async function info(file) {
  const err = await run(await getFfmpeg(), ['-hide_banner', '-i', file], { capture: true, timeoutMs: 30000 });
  const dur = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(err);
  return {
    hasAudio: /Stream #\d+:\d+.*Audio:/.test(err),
    duration: dur ? (+dur[1]) * 3600 + (+dur[2]) * 60 + parseFloat(dur[3]) : SOUND_SECONDS,
  };
}

const stickerArgs = (i, o, q, fps) => ['-y', '-hide_banner', '-loglevel', 'error', '-i', i, '-t', String(SOUND_SECONDS), '-an',
  '-vf', `scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black,fps=${fps}`,
  '-c:v', 'libwebp_anim', '-lossless', '0', '-quality', String(q), '-loop', '0', '-f', 'webp', o];
const audioArgs = (i, o) => ['-y', '-hide_banner', '-loglevel', 'error', '-i', i, '-t', String(SOUND_SECONDS), '-vn', '-map', '0:a:0',
  '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', '64k', '-application', 'voip', '-f', 'ogg', o];

async function convertSticker(input, output) {
  let last = 0;
  for (const [q, fps] of [[68, 12], [55, 12], [45, 10], [35, 10], [25, 8], [15, 8]]) {
    await run(await getFfmpeg(), stickerArgs(input, output, q, fps));
    last = fs.statSync(output).size;
    if (last <= MAX_STICKER_BYTES) return fs.readFileSync(output);
  }
  throw new Error(`Sticker is still ${Math.ceil(last / 1024)} KB (max 500 KB). Try a shorter / simpler video.`);
}

function ensurePatch(proto) {
  if (protoPatched) return;
  const SM = proto?.Message?.StickerMessage, AM = proto?.Message?.AudioMessage, Message = proto?.Message;
  if (!SM || !AM) throw new Error('This Baileys build does not support sound stickers.');
  const enc = String(SM.encode);
  const nAudio = enc.includes('audioMessage'), nPrem = enc.includes('premium'), nEmo = enc.includes('emojis');
  if ((!nAudio || !nPrem || !nEmo) && !SM.__stickerAudioPatched && !SM.__svoicePatched) {
    const fromObj = SM.fromObject;
    SM.fromObject = function (data) {
      const m = fromObj.call(this, data);
      if (data) {
        if (data.audioMessage != null) m.audioMessage = data.audioMessage instanceof AM ? data.audioMessage : AM.fromObject(data.audioMessage);
        if (data.premium != null) m.premium = data.premium | 0;
        if (data.emojis != null) m.emojis = String(data.emojis);
      }
      return m;
    };
    const orig = SM.encode;
    SM.encode = function (message, writer) {
      const out = orig.call(this, message, writer);
      if (!message) return out;
      if (!nPrem && message.premium != null && Object.prototype.hasOwnProperty.call(message, 'premium')) out.uint32(192).int32(message.premium);
      if (!nEmo && message.emojis != null && Object.prototype.hasOwnProperty.call(message, 'emojis')) out.uint32(202).string(message.emojis);
      if (!nAudio && message.audioMessage != null && Object.prototype.hasOwnProperty.call(message, 'audioMessage')) AM.encode(message.audioMessage, out.uint32(210).fork()).ldelim();
      return out;
    };
    SM.__stickerAudioPatched = SM.__svoicePatched = true;
  }
  const hasWrapper = !!Message && ('audioStickerMessage' in Message.prototype || String(Message.encode).includes('audioStickerMessage'));
  if (Message?.FutureProofMessage && !hasWrapper && !Message.__stickerAudioPatched && !Message.__svoicePatched) {
    const inner = new WeakSet();
    const orig = Message.encode;
    Message.encode = function (message, writer) {
      if (!message || inner.has(message)) return orig.call(this, message, writer);
      const st = message.stickerMessage;
      const has = st && st.audioMessage != null && Object.prototype.hasOwnProperty.call(st, 'audioMessage');
      if (!has) return orig.call(this, message, writer);
      if (st.premium == null) st.premium = 0;
      let out;
      delete message.stickerMessage;
      try { out = orig.call(this, message, writer); } finally { message.stickerMessage = st; }
      const i = { stickerMessage: st };
      inner.add(i);
      Message.FutureProofMessage.encode({ message: i }, out.uint32(1074).fork()).ldelim();
      return out;
    };
    Message.__stickerAudioPatched = Message.__svoicePatched = true;
  }
  protoPatched = true;
}

// find a video in the message itself or in the replied-to message
function pickVideo(message) {
  const unwrap = m => { for (let i = 0; i < 5 && m; i++) { const k = ['ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'documentWithCaptionMessage'].find(w => m[w]?.message); if (!k) break; m = m[k].message; } return m || {}; };
  const isVid = x => x?.videoMessage || (x?.documentMessage && String(x.documentMessage.mimetype || '').startsWith('video/'));
  const own = unwrap(message);
  if (isVid(own)) return { message: own, quoted: false };
  const ci = Object.values(own).map(v => v?.contextInfo).find(Boolean);
  const q = ci?.quotedMessage && unwrap(ci.quotedMessage);
  if (q && isVid(q)) return { message: q, quoted: true, id: ci.stanzaId, participant: ci.participant };
  return null;
}

export async function handleSaudio({ sock, chat, msg, B, downloadMediaMessage, logger, prefix, cmd, foot }) {
  const react = e => sock.sendMessage(chat, { react: { text: e, key: msg.key } }).catch(() => {});
  const say = t => sock.sendMessage(chat, { text: t + (foot || '') }, { quoted: msg });
  const target = pickVideo(msg.message);
  if (!target) return say(`🎞️ Send a video with the caption *${prefix}${cmd}*, or reply to a video with *${prefix}${cmd}* to make a sticker that plays sound.`);
  let dir = null;
  try {
    await react('⏳');
    const key = target.quoted ? { remoteJid: chat, id: target.id, participant: target.participant } : msg.key;
    const buf = await downloadMediaMessage({ key, message: target.message }, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
    if (!Buffer.isBuffer(buf) || !buf.length) throw new Error('Could not download the video.');
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saudio-'));
    const input = path.join(dir, 'input.mp4');
    fs.writeFileSync(input, buf);
    const meta = await info(input);
    if (!meta.hasAudio) throw new Error('This video has no audio.');
    const stickerBuf = await convertSticker(input, path.join(dir, 'sticker.webp'));
    const audioOut = path.join(dir, 'audio.ogg');
    await run(await getFfmpeg(), audioArgs(input, audioOut));
    const audioBuf = fs.readFileSync(audioOut);
    const seconds = Math.max(1, Math.min(SOUND_SECONDS, Math.round(Math.min(meta.duration, SOUND_SECONDS))));
    const animated = stickerBuf.includes(Buffer.from('ANIM'));
    if (typeof sock.waUploadToServer !== 'function') throw new Error('Media upload is not available on this connection.');
    const prepared = await B.prepareWAMessageMedia({ audio: audioBuf, ptt: false, seconds, mimetype: 'audio/ogg; codecs=opus' },
      { upload: sock.waUploadToServer, logger: logger || console, options: {}, jid: chat });
    if (!prepared?.audioMessage) throw new Error('Could not prepare the sticker audio.');
    ensurePatch(B.proto);
    try {
      await sock.sendMessage(chat, { sticker: stickerBuf, isAnimated: animated, width: 512, height: 512, premium: 0, emojis: '🎵', audioMessage: prepared.audioMessage }, { quoted: msg });
    } catch (e) {
      console.error('[saudio] sound sticker failed:', e?.message);
      await sock.sendMessage(chat, { sticker: stickerBuf, isAnimated: animated, width: 512, height: 512 }, { quoted: msg });
      await sock.sendMessage(chat, { audio: audioBuf, ptt: true, seconds, mimetype: 'audio/ogg; codecs=opus' }, { quoted: msg });
      await say('ℹ️ Sound stickers are not supported on this send, so I sent the sticker + a voice note.');
    }
    await react('✅');
  } catch (e) {
    await react('❌');
    await say(`❌ Could not make the sound sticker: ${String(e?.message || e).slice(0, 200)}`);
  } finally {
    if (dir) try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
