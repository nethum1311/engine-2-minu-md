// ============================================================
//  MINU XMD  |  groups.js  -  group management commands
// ============================================================
import { t } from './lang.js';

const MAP = {
  kick: 'kick', remove: 'kick', ban: 'kick',
  add: 'add', invite: 'add',
  promote: 'promote', makeadmin: 'promote',
  demote: 'demote', removeadmin: 'demote',
  mute: 'mute', close: 'mute', unmute: 'unmute', open: 'unmute',
  hidetag: 'hidetag', htag: 'hidetag', announce: 'hidetag',
  link: 'link', glink: 'link', grouplink: 'link',
  revoke: 'revoke', resetlink: 'revoke',
  gname: 'gname', setname: 'gname',
  gdesc: 'gdesc', setdesc: 'gdesc',
  admins: 'admins', listadmins: 'admins',
  leave: 'leave', gmenu: 'gmenu', groupmenu: 'gmenu',
};
export const isGroupCommand = cmd => cmd in MAP;

const findCtx = (o, depth = 0) => {
  if (!o || typeof o !== 'object' || depth > 6) return null;
  if (o.contextInfo) return o.contextInfo;
  for (const v of Object.values(o)) { const r = findCtx(v, depth + 1); if (r) return r; }
  return null;
};

export async function handleGroup(D) {
  const { ctx, chat, msg, cmd, args, isOwner, sender, groupMeta, idsOf, numOf, PREFIX, foot } = D;
  const { sock } = ctx;
  const act = MAP[cmd];
  if (!act) return false;
  const tr = (k, v = {}) => t(ctx, k, { p: PREFIX, ...v });
  const say = text => sock.sendMessage(chat, { text: text + foot(ctx) }, { quoted: msg });
  const react = e => sock.sendMessage(chat, { react: { text: e, key: msg.key } }).catch(() => {});

  if (!chat.endsWith('@g.us')) { await say(tr('group_only')); return true; }
  if (act === 'gmenu') { await say(tr('g_menu')); return true; }

  let meta;
  try { meta = await groupMeta(ctx, chat); } catch (e) { await say(tr('g_fail', { e: e.message })); return true; }
  const meNums = [numOf(sock.user?.id), numOf(sock.user?.lid)].filter(Boolean);
  const isAdminP = p => p.admin === 'admin' || p.admin === 'superadmin';
  const senderNum = numOf(sender);
  const senderP = meta.participants.find(p => idsOf(p).includes(senderNum));
  const senderAdmin = isOwner || (senderP && isAdminP(senderP));
  const botAdmin = meta.participants.some(p => isAdminP(p) && idsOf(p).some(i => meNums.includes(i)));

  const refresh = () => { ctx.gm.delete(chat); };
  const need = (admin = true) => {
    if (!senderAdmin) { say(tr('need_admin')); return false; }
    if (admin && !botAdmin) { say(tr('bot_not_admin')); return false; }
    return true;
  };

  // members named by @mention, by replying to them, or by typing their number
  const targets = () => {
    const ci = findCtx(msg.message) || {};
    const set = new Set([...(ci.mentionedJid || [])]);
    if (ci.quotedMessage && ci.participant) set.add(ci.participant);
    for (const a of args) { const d = a.replace(/\D/g, ''); if (d.length >= 7 && d.length <= 15) set.add(`${d}@s.whatsapp.net`); }
    return [...set].map(j => {
      const hit = meta.participants.find(p => idsOf(p).includes(numOf(j)));
      return { jid: hit?.id || j, member: hit };
    });
  };

  try {
    switch (act) {
      case 'kick': case 'promote': case 'demote': {
        if (!need()) return true;
        let list = targets();
        if (act === 'kick') list = list.filter(x => x.member && !idsOf(x.member).some(i => meNums.includes(i)) && !(x.member.admin === 'superadmin'));
        if (act === 'promote') list = list.filter(x => x.member && !isAdminP(x.member));
        if (act === 'demote') list = list.filter(x => x.member && x.member.admin === 'admin');
        if (!list.length) { await say(tr('g_target')); return true; }
        const op = act === 'kick' ? 'remove' : act;
        await sock.groupParticipantsUpdate(chat, list.map(x => x.jid), op);
        refresh(); await react('✅');
        await say(tr(act === 'kick' ? 'g_kicked' : act === 'promote' ? 'g_promoted' : 'g_demoted', { n: list.length }));
        return true;
      }
      case 'add': {
        if (!need()) return true;
        const nums = args.map(a => a.replace(/\D/g, '')).filter(d => d.length >= 7 && d.length <= 15);
        if (!nums.length) { await say(tr('g_target')); return true; }
        const r = await sock.groupParticipantsUpdate(chat, nums.map(n => `${n}@s.whatsapp.net`), 'add');
        refresh();
        const ok = (r || []).filter(x => String(x.status) === '200').length;
        await react(ok ? '✅' : '⚠️');
        await say(ok ? tr('g_added', { n: ok }) : tr('g_fail', { e: 'privacy / already in group / invalid number' }));
        return true;
      }
      case 'mute': case 'unmute': {
        if (!need()) return true;
        await sock.groupSettingUpdate(chat, act === 'mute' ? 'announcement' : 'not_announcement');
        await react('✅'); await say(tr(act === 'mute' ? 'g_muted' : 'g_unmuted'));
        return true;
      }
      case 'hidetag': {
        if (!need(false)) return true;
        const text = args.join(' ').trim();
        if (!text) { await say(tr('g_hidetag_need')); return true; }
        await sock.sendMessage(chat, { text, mentions: meta.participants.map(p => p.id) });
        return true;
      }
      case 'link': case 'revoke': {
        if (!need()) return true;
        const code = act === 'revoke' ? await sock.groupRevokeInvite(chat) : await sock.groupInviteCode(chat);
        const l = `https://chat.whatsapp.com/${code}`;
        await say(tr(act === 'revoke' ? 'g_revoked' : 'g_link', { l }));
        return true;
      }
      case 'gname': case 'gdesc': {
        if (!need()) return true;
        const text = args.join(' ').trim();
        if (!text) { await say(tr('g_need_text', { c: cmd })); return true; }
        if (act === 'gname') await sock.groupUpdateSubject(chat, text.slice(0, 100));
        else await sock.groupUpdateDescription(chat, text.slice(0, 2000));
        refresh(); await react('✅'); await say(tr(act === 'gname' ? 'g_name_done' : 'g_desc_done'));
        return true;
      }
      case 'admins': {
        const ads = meta.participants.filter(isAdminP);
        let txt = tr('g_admins', { n: ads.length }) + '\n\n';
        ads.forEach((p, i) => { txt += `${i + 1}. @${numOf(p.phoneNumber || p.id)}${p.admin === 'superadmin' ? ' 👑' : ''}\n`; });
        await sock.sendMessage(chat, { text: txt + foot(ctx), mentions: ads.map(p => p.id) }, { quoted: msg });
        return true;
      }
      case 'leave': {
        if (!isOwner) { await say(tr('owner_only')); return true; }
        await say(tr('g_left'));
        await sock.groupLeave(chat);
        return true;
      }
    }
  } catch (e) {
    await react('❌');
    await say(tr('g_fail', { e: String(e?.message || e).slice(0, 120) }));
  }
  return true;
}
