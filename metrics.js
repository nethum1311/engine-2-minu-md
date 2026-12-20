// ============================================================
//  MINU XMD  |  metrics.js  -  REAL usage numbers for the web page (no mock data)
//  Counts commands / messages, remembers a daily snapshot of paired + online bots.
//  Saved to MongoDB (collection `metrics`) when available, else ./data/metrics.json
// ============================================================
import fs from 'node:fs';
import path from 'node:path';

const FILE = path.join(process.cwd(), 'data', 'metrics.json');
const KEEP_DAYS = 120;
const today = () => new Date().toISOString().slice(0, 10);
const state = { cmds: 0, msgs: 0, firstSeen: Date.now(), days: {}, top: {} };
let col = null, timer = null, probe = () => ({ paired: 0, online: 0 });

const dayRow = () => (state.days[today()] ||= { cmds: 0, msgs: 0, paired: 0, online: 0 });
function prune() {
  const keys = Object.keys(state.days).sort();
  while (keys.length > KEY_LIMIT()) delete state.days[keys.shift()];
}
const KEY_LIMIT = () => KEEP_DAYS;

function schedule() {
  if (timer) return;
  timer = setTimeout(async () => {
    timer = null;
    prune();
    const doc = JSON.parse(JSON.stringify(state));
    try { if (col) await col.updateOne({ _id: 'metrics' }, { $set: { state: doc, updated: new Date() } }, { upsert: true }); } catch { /* ignore */ }
    try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(doc)); } catch { /* ignore */ }
  }, 20000);
  timer.unref?.();
}

export async function initMetrics(collection, probeFn) {
  col = collection || null;
  if (probeFn) probe = probeFn;
  let saved = null;
  try { if (col) saved = (await col.findOne({ _id: 'metrics' }))?.state; } catch { /* ignore */ }
  if (!saved) { try { saved = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { /* none yet */ } }
  if (saved && typeof saved === 'object') {
    state.cmds = Number(saved.cmds) || 0; state.msgs = Number(saved.msgs) || 0;
    state.firstSeen = Number(saved.firstSeen) || state.firstSeen;
    state.days = saved.days && typeof saved.days === 'object' ? saved.days : {};
    state.top = saved.top && typeof saved.top === 'object' ? saved.top : {};
  }
  snapshot();
  setInterval(snapshot, 5 * 60 * 1000).unref?.();
}

// remember today's paired bots + the highest number online
export function snapshot() {
  try {
    const p = probe(), r = dayRow();
    r.paired = Math.max(r.paired || 0, p.paired || 0);
    r.online = Math.max(r.online || 0, p.online || 0);
    schedule();
  } catch { /* ignore */ }
}
export function bumpMsg() { state.msgs++; dayRow().msgs++; schedule(); }
export function bumpCmd(name) {
  state.cmds++; dayRow().cmds++;
  const k = String(name || '').slice(0, 24);
  if (k) { state.top[k] = (state.top[k] || 0) + 1; if (Object.keys(state.top).length > 200) { const lo = Object.entries(state.top).sort((a, b) => a[1] - b[1])[0]; delete state.top[lo[0]]; } }
  schedule();
}
export function getMetrics(days = 14) {
  snapshot();
  const keys = Object.keys(state.days).sort().slice(-days);
  return {
    commands: state.cmds, messages: state.msgs, since: state.firstSeen,
    days: keys.map(d => ({ d, ...state.days[d] })),
    top: Object.entries(state.top).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([name, count]) => ({ name, count })),
  };
}
