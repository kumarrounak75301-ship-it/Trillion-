import fs from 'fs/promises';
import path from 'path';

const DATA_FILE = path.resolve('./data.json');
const DEFAULT = {
  numbers: [],
  users: [],
  lastMessages: {},
  firebases: [],       // approved / admin firebases
  pendingFirebases: [], // user-submitted awaiting admin
};
let _cache = null;

async function load() {
  if (_cache) return _cache;
  try {
    const raw = await fs.readFile(DATA_FILE, 'utf8');
    _cache = JSON.parse(raw);
    if (!_cache.numbers) _cache.numbers = [];
    if (!_cache.users) _cache.users = [];
    if (!_cache.lastMessages) _cache.lastMessages = {};
    if (!_cache.firebases) _cache.firebases = [];
    if (!_cache.pendingFirebases) _cache.pendingFirebases = [];
  } catch {
    _cache = JSON.parse(JSON.stringify(DEFAULT));
    await save();
  }
  return _cache;
}

async function save() {
  await fs.writeFile(DATA_FILE, JSON.stringify(_cache, null, 2));
}

export async function upsertNumber({
  number, iso = '??', service = 'any', otp, received, ownerId, picked,
}) {
  const db = await load();
  let row = db.numbers.find(n => n.number === number);
  if (!row) {
    row = {
      number,
      iso,
      service,
      received: false,
      addedAt: new Date().toISOString(),
    };
    db.numbers.push(row);
  }
  if (iso) row.iso = iso;
  if (service) row.service = service;
  if (otp !== undefined) row.otp = otp;
  if (received !== undefined) {
    row.received = received;
    row.receivedAt = new Date().toISOString();
  }
  if (ownerId !== undefined) row.ownerId = ownerId;
  if (picked !== undefined) row.picked = picked;
  await save();
  return row;
}

export async function setNumberOwner(number, ownerId) {
  const db = await load();
  const row = db.numbers.find(n => n.number === number);
  if (row) {
    row.ownerId = ownerId;
    row.claimedAt = new Date().toISOString();
    await save();
    console.log('[db] setNumberOwner:', number, '→', ownerId);
  } else {
    console.log('[db] setNumberOwner: number not found', number);
  }
  return row;
}

export async function findNumber(query) {
  const db = await load();
  return db.numbers.find(n => {
    for (const k of Object.keys(query)) if (n[k] !== query[k]) return false;
    return true;
  });
}

export async function listNumbers(filter = {}, limit = 0) {
  const db = await load();
  let rows = db.numbers.filter(n => {
    for (const k of Object.keys(filter)) {
      const v = filter[k];
      if (k === 'received' && v === false) {
        if (n.received === true) return false;
        continue;
      }
      if (n[k] !== v) return false;
    }
    return true;
  });
  if (limit > 0) rows = rows.slice(0, limit);
  return rows;
}

export async function distinctIso() {
  const db = await load();
  return [...new Set(db.numbers.map(n => n.iso).filter(Boolean))];
}

export async function deleteByIso(iso) {
  const db = await load();
  const before = db.numbers.length;
  db.numbers = db.numbers.filter(n => n.iso !== iso);
  await save();
  return before - db.numbers.length;
}

export async function trafficByService() {
  const db = await load();
  const map = {};
  for (const n of db.numbers) {
    const k = n.service || 'any';
    map[k] = (map[k] || 0) + 1;
  }
  return Object.entries(map)
    .map(([_id, count]) => ({ _id, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 20);
}

export async function upsertUser(tgId, joined = true) {
  const db = await load();
  let u = db.users.find(x => x.tgId === tgId);
  if (!u) {
    u = { tgId, joined, createdAt: new Date().toISOString() };
    db.users.push(u);
  } else {
    u.joined = joined;
  }
  await save();
  return u;
}

export async function listUsers() {
  const db = await load();
  return db.users;
}

export async function countAll() {
  const db = await load();
  return {
    numbers: db.numbers.length,
    available: db.numbers.filter(n => n.received !== true).length,
    received: db.numbers.filter(n => n.received === true).length,
    users: db.users.length,
    firebases: (db.firebases || []).length,
    pendingFb: (db.pendingFirebases || []).length,
  };
}

/* -------- Last message tracking (for delete-on-new) -------- */
export async function setLastMessage(chatId, messageId) {
  const db = await load();
  db.lastMessages = db.lastMessages || {};
  db.lastMessages[String(chatId)] = messageId;
  await save();
}

export async function getLastMessage(chatId) {
  const db = await load();
  db.lastMessages = db.lastMessages || {};
  return db.lastMessages[String(chatId)] || null;
}

/* -------- FIREBASE STORAGE -------- */
export async function addFirebase({ projectId, apiKey, authDomain, databaseURL, storageBucket, messagingSenderId, appId, addedBy, isAdmin = false, note = '' }) {
  const db = await load();
  const entry = {
    id: `fb_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    projectId: projectId || '',
    apiKey: apiKey || '',
    authDomain: authDomain || '',
    databaseURL: databaseURL || '',
    storageBucket: storageBucket || '',
    messagingSenderId: messagingSenderId || '',
    appId: appId || '',
    addedBy: Number(addedBy),
    isAdmin: !!isAdmin,
    note: note || '',
    createdAt: new Date().toISOString(),
    status: isAdmin ? 'active' : 'pending',
  };
  if (isAdmin) {
    db.firebases.push(entry);
  } else {
    db.pendingFirebases.push(entry);
  }
  await save();
  return entry;
}

export async function listFirebases(filter = {}) {
  const db = await load();
  let rows = db.firebases || [];
  if (filter.addedBy) rows = rows.filter(f => f.addedBy === Number(filter.addedBy));
  if (filter.status) rows = rows.filter(f => f.status === filter.status);
  return rows;
}

export async function listPendingFirebases() {
  const db = await load();
  return db.pendingFirebases || [];
}

export async function countUserFirebases(tgId) {
  const db = await load();
  const pending = (db.pendingFirebases || []).filter(f => f.addedBy === Number(tgId)).length;
  const active = (db.firebases || []).filter(f => f.addedBy === Number(tgId)).length;
  return pending + active;
}

export async function approvePendingFirebase(id) {
  const db = await load();
  const idx = (db.pendingFirebases || []).findIndex(f => f.id === id);
  if (idx === -1) return null;
  const entry = db.pendingFirebases.splice(idx, 1)[0];
  entry.status = 'active';
  entry.approvedAt = new Date().toISOString();
  db.firebases.push(entry);
  await save();
  return entry;
}

export async function rejectPendingFirebase(id) {
  const db = await load();
  const idx = (db.pendingFirebases || []).findIndex(f => f.id === id);
  if (idx === -1) return false;
  db.pendingFirebases.splice(idx, 1);
  await save();
  return true;
}

export async function deleteFirebase(id) {
  const db = await load();
  const before = db.firebases.length;
  db.firebases = db.firebases.filter(f => f.id !== id);
  await save();
  return before - db.firebases.length;
}

export async function deleteUserFirebase(id, tgId) {
  const db = await load();
  let removed = 0;
  const beforeP = db.pendingFirebases.length;
  db.pendingFirebases = db.pendingFirebases.filter(f => {
    if (f.id === id && f.addedBy === Number(tgId)) { removed++; return false; }
    return true;
  });
  const beforeA = db.firebases.length;
  db.firebases = db.firebases.filter(f => {
    if (f.id === id && f.addedBy === Number(tgId)) { removed++; return false; }
    return true;
  });
  if (removed) await save();
  return removed;
}

export async function getFirebaseById(id) {
  const db = await load();
  return (db.firebases || []).find(f => f.id === id)
    || (db.pendingFirebases || []).find(f => f.id === id)
    || null;
}

export async function connectDb() {
  await load();
  console.log('[db] file storage ready');
}
