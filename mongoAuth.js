// ============================================================
//  MINU XMD  |  mongoAuth.js  -  WhatsApp login (session) stored ONLY in MongoDB
//  Same documents the old file-backup used:  _id "<number>:<file>"  { number, name, data }
//  so logins that were already backed up keep working with no migration.
// ============================================================
export function createMongoAuth(col, B) {
  const { initAuthCreds, BufferJSON, proto } = B;
  if (!initAuthCreds || !BufferJSON) throw new Error('This Baileys build has no initAuthCreds / BufferJSON');
  const CACHE_MAX = 6000;
  const caches = new Map();                                   // number -> Map(fileName -> parsed value)
  const cacheOf = n => { let c = caches.get(n); if (!c) caches.set(n, c = new Map()); return c; };
  const fname = (type, id) => `${type}-${id}`.replace(/\//g, '__').replace(/:/g, '-') + '.json';
  const _id = (n, f) => `${n}:${f}`;
  const put = (c, f, v) => { c.set(f, v); if (c.size > CACHE_MAX) c.delete(c.keys().next().value); };

  async function readFile(n, f) {
    const c = cacheOf(n);
    if (c.has(f)) return c.get(f);
    const d = await col.findOne({ _id: _id(n, f) });
    if (!d?.data) return null;
    const v = JSON.parse(d.data, BufferJSON.reviver);
    put(c, f, v);
    return v;
  }

  async function useAuthState(number) {
    const c = cacheOf(number);
    const creds = (await readFile(number, 'creds.json')) || initAuthCreds();
    c.delete('creds.json');                                    // creds is the live object, never serve it from the cache
    const state = {
      creds,
      keys: {
        get: async (type, ids) => {
          const out = {};
          await Promise.all(ids.map(async id => {
            let v = await readFile(number, fname(type, id));
            if (type === 'app-state-sync-key' && v) v = proto.Message.AppStateSyncKeyData.fromObject(v);
            out[id] = v;
          }));
          return out;
        },
        set: async data => {
          const ops = [];
          for (const cat of Object.keys(data)) {
            for (const id of Object.keys(data[cat])) {
              const v = data[cat][id], f = fname(cat, id);
              if (v) {
                put(c, f, JSON.parse(JSON.stringify(v, BufferJSON.replacer), BufferJSON.reviver));
                ops.push({ updateOne: { filter: { _id: _id(number, f) }, update: { $set: { number, name: f, data: JSON.stringify(v, BufferJSON.replacer), updated: new Date() } }, upsert: true } });
              } else {
                c.delete(f);
                ops.push({ deleteOne: { filter: { _id: _id(number, f) } } });
              }
            }
          }
          if (ops.length) await col.bulkWrite(ops, { ordered: false });
        },
      },
    };
    const saveCreds = () => col.updateOne({ _id: _id(number, 'creds.json') },
      { $set: { number, name: 'creds.json', data: JSON.stringify(creds, BufferJSON.replacer), updated: new Date() } }, { upsert: true });
    return { state, saveCreds };
  }

  const isRegistered = async n => {
    const d = await col.findOne({ _id: _id(n, 'creds.json') }, { projection: { data: 1 } });
    if (!d?.data) return false;
    try { return !!JSON.parse(d.data).registered; } catch { return false; }
  };
  const remove = async n => { caches.delete(n); await col.deleteMany({ number: n }); };
  const numbers = async () => {
    const out = [];
    for (const n of await col.distinct('number')) if (!String(n).startsWith('qr_') && await isRegistered(n)) out.push(n);
    return out;
  };
  // QR login starts under a temporary name, then moves to the real number once WhatsApp tells us who scanned
  const rename = async (from, to) => {
    caches.delete(from); caches.delete(to);
    await col.deleteMany({ number: to });
    for (const d of await col.find({ number: from }).toArray()) {
      await col.replaceOne({ _id: _id(to, d.name) }, { number: to, name: d.name, data: d.data, updated: new Date() }, { upsert: true });
    }
    await col.deleteMany({ number: from });
  };
  return { useAuthState, isRegistered, remove, numbers, rename };
}
