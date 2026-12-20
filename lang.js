// ============================================================
//  DRAGON XMD  |  lang.js  -  bot language packs
//  Owner picks the language in the web panel (/setting -> Text & Branding -> Language)
//  or with  .lang en | sing | si
// ============================================================
export const LANGS = [
  ['sing', 'Singlish (Sinhala in English letters)'],
  ['si', 'සිංහල (Sinhala)'],
  ['en', 'English'],
];
export const DEFAULT_LANG = 'sing';

const P = {
  owner_only:   { en: '🔒 Owner only command.', sing: '🔒 Meka owner ta witharai.', si: '🔒 මෙය හිමිකරුට පමණි.' },
  group_only:   { en: '❌ This command works in groups only.', sing: '❌ Meka group ekaka witharai wada karanne.', si: '❌ මෙය කණ්ඩායම් තුළ පමණක් ක්‍රියා කරයි.' },
  need_admin:   { en: '🚫 Only group admins can use this.', sing: '🚫 Meka group admin la ta witharai.', si: '🚫 මෙය group admin වරුන්ට පමණි.' },
  bot_not_admin:{ en: '⚠️ Make the bot a group admin first.', sing: '⚠️ Mulinma bot wa group admin karanna.', si: '⚠️ පළමුව bot එක group admin කරන්න.' },
  disabled:     { en: '🚫 .{cmd} is disabled by the owner.', sing: '🚫 .{cmd} owner disable karala thiyenne.', si: '🚫 .{cmd} හිමිකරු අක්‍රීය කර ඇත.' },
  pick_range:   { en: '❌ Send a number between 1 and {n}.', sing: '❌ 1 - {n} athara number ekak denna.', si: '❌ 1 - {n} අතර අංකයක් එවන්න.' },
  reply_number: { en: '🔢 *Reply with a number*', sing: '🔢 *Number ekakin reply karanna*', si: '🔢 *අංකයකින් පිළිතුරු දෙන්න*' },
  no_results:   { en: '❌ *No results for:* {q}', sing: '❌ *Hamu une naha:* {q}', si: '❌ *ප්‍රතිඵල නැත:* {q}' },
  error:        { en: '❌ *Error:* {e}', sing: '❌ *Error ekak:* {e}', si: '❌ *දෝෂයක්:* {e}' },
  lang_set:     { en: '✅ Language set to *English*.', sing: '✅ Bhashawa *Singlish* kala.', si: '✅ භාෂාව *සිංහල* ලෙස සකසන ලදී.' },
  lang_usage:   { en: '🌐 *Usage:* {p}lang en | sing | si', sing: '🌐 *Use karanna:* {p}lang en | sing | si', si: '🌐 *භාවිතය:* {p}lang en | sing | si' },

  // HelaSub
  hela_usage:   { en: '❌ *Usage:* {p}hela <movie name>\n📝 *Example:* {p}hela cup', sing: '❌ *Use karanna:* {p}hela <movie name>\n📝 *Udaharanaya:* {p}hela cup', si: '❌ *භාවිතය:* {p}hela <චිත්‍රපටයේ නම>\n📝 *උදා:* {p}hela cup' },
  hela_title:   { en: '🎬 *HELASUB SEARCH*', sing: '🎬 *HELASUB SEARCH*', si: '🎬 *HELASUB සෙවීම*' },
  hela_options: { en: '*📥 DOWNLOAD OPTIONS*', sing: '*📥 DOWNLOAD OPTIONS*', si: '*📥 බාගත කිරීමේ විකල්ප*' },
  hela_sending: { en: '⏳ Preparing the file…', sing: '⏳ File eka hadanawa…', si: '⏳ ගොනුව සූදානම් කරමින්…' },

  // Anime
  anime_usage:  { en: '❌ *Usage:* {p}anime <anime name>\n📝 *Example:* {p}anime solo leveling', sing: '❌ *Use karanna:* {p}anime <anime name>\n📝 *Udaharanaya:* {p}anime solo leveling', si: '❌ *භාවිතය:* {p}anime <anime නම>\n📝 *උදා:* {p}anime solo leveling' },
  anime_title:  { en: '🎌 *ANIME SEARCH*', sing: '🎌 *ANIME SEARCH*', si: '🎌 *ANIME සෙවීම*' },
  anime_eps:    { en: '📺 *EPISODES*', sing: '📺 *EPISODES*', si: '📺 *කොටස්*' },

  // groups
  g_target:     { en: '❌ Mention, reply to, or type the number of the member.', sing: '❌ Member wa mention karanna, reply karanna, nathnam number eka denna.', si: '❌ සාමාජිකයා mention කරන්න, reply කරන්න, නැත්නම් අංකය දෙන්න.' },
  g_done:       { en: '✅ Done.', sing: '✅ Una.', si: '✅ සාර්ථකයි.' },
  g_kicked:     { en: '👢 Removed {n} member(s).', sing: '👢 Member {n} kenek ain kala.', si: '👢 සාමාජිකයින් {n} දෙනෙකු ඉවත් කළා.' },
  g_added:      { en: '➕ Added {n}.', sing: '➕ {n} add kala.', si: '➕ {n} එකතු කළා.' },
  g_promoted:   { en: '⬆️ Promoted {n} member(s) to admin.', sing: '⬆️ {n} kenek admin kala.', si: '⬆️ {n} දෙනෙකු admin කළා.' },
  g_demoted:    { en: '⬇️ Demoted {n} admin(s).', sing: '⬇️ {n} kenek admin idan ain kala.', si: '⬇️ {n} දෙනෙකු admin තනතුරෙන් ඉවත් කළා.' },
  g_muted:      { en: '🔇 Group closed. Only admins can send messages.', sing: '🔇 Group eka close kala. Admin la ta witharai message danna puluwan.', si: '🔇 group එක close කළා. admin වරුන්ට පමණක් message යැවිය හැක.' },
  g_unmuted:    { en: '🔊 Group opened. Everyone can send messages.', sing: '🔊 Group eka open kala. Hamotama message danna puluwan.', si: '🔊 group එක open කළා. සැමට message යැවිය හැක.' },
  g_link:       { en: '🔗 *Group link:*\n{l}', sing: '🔗 *Group link eka:*\n{l}', si: '🔗 *group link එක:*\n{l}' },
  g_revoked:    { en: '♻️ Group link reset.\n{l}', sing: '♻️ Group link eka reset kala.\n{l}', si: '♻️ group link එක reset කළා.\n{l}' },
  g_name_done:  { en: '✏️ Group name updated.', sing: '✏️ Group name eka wenas kala.', si: '✏️ group නම වෙනස් කළා.' },
  g_desc_done:  { en: '📝 Group description updated.', sing: '📝 Group description eka wenas kala.', si: '📝 group විස්තරය වෙනස් කළා.' },
  g_need_text:  { en: '❌ Give the new text. Example: {p}{c} My Group', sing: '❌ Aluth text eka denna. Udaharanaya: {p}{c} My Group', si: '❌ නව text එක දෙන්න. උදා: {p}{c} My Group' },
  g_admins:     { en: '👑 *GROUP ADMINS ({n})*', sing: '👑 *GROUP ADMINS ({n})*', si: '👑 *GROUP ADMIN වරු ({n})*' },
  g_left:       { en: '👋 Leaving the group. Bye!', sing: '👋 Group eken yanawa. Bye!', si: '👋 group එකෙන් පිටවෙනවා. Bye!' },
  g_fail:       { en: '❌ Could not do that: {e}', sing: '❌ Karanna beri una: {e}', si: '❌ කළ නොහැකි විය: {e}' },
  g_hidetag_need: { en: '❌ Give a message. Example: {p}hidetag Hello all', sing: '❌ Message ekak denna. Udaharanaya: {p}hidetag Hello all', si: '❌ message එකක් දෙන්න. උදා: {p}hidetag Hello all' },
  g_menu: {
    en: '👥 *GROUP COMMANDS*\n\n{p}kick <@/reply/number>\n{p}add <number>\n{p}promote <@/reply>\n{p}demote <@/reply>\n{p}mute  /  {p}unmute\n{p}hidetag <text>\n{p}tagall\n{p}link  /  {p}revoke\n{p}gname <text>  /  {p}gdesc <text>\n{p}admins\n{p}leave _(owner)_',
    sing: '👥 *GROUP COMMANDS*\n\n{p}kick <@/reply/number>\n{p}add <number>\n{p}promote <@/reply>\n{p}demote <@/reply>\n{p}mute  /  {p}unmute\n{p}hidetag <text>\n{p}tagall\n{p}link  /  {p}revoke\n{p}gname <text>  /  {p}gdesc <text>\n{p}admins\n{p}leave _(owner)_',
    si: '👥 *GROUP විධාන*\n\n{p}kick <@/reply/number>\n{p}add <number>\n{p}promote <@/reply>\n{p}demote <@/reply>\n{p}mute  /  {p}unmute\n{p}hidetag <text>\n{p}tagall\n{p}link  /  {p}revoke\n{p}gname <text>  /  {p}gdesc <text>\n{p}admins\n{p}leave _(owner)_',
  },
};

export const normLang = v => (['en', 'sing', 'si'].includes(String(v)) ? String(v) : DEFAULT_LANG);

// t(ctx, 'key', { n: 3 })  -> text in the language chosen for this bot number
export function t(ctx, key, vars = {}) {
  const lang = normLang(ctx?.settings?.LANG);
  const row = P[key];
  const s = row ? (row[lang] || row.en) : key;
  return s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}
