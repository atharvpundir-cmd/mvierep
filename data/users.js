'use strict';

/**
 * Account store.
 *
 * A JSON file, not a database - this app has no other dependencies and a
 * single-process server, so a file guarded by a write queue is honest for the
 * scale involved. Swap this module for a real DB and nothing else changes.
 *
 * The file holds password *verifiers*, never passwords: scrypt with a random
 * per-user salt. Session tokens are likewise stored only as SHA-256 digests,
 * so a leaked copy of users.json cannot be replayed as a login.
 */

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

const FILE = path.join(__dirname, 'users.json');

// scrypt cost. N=16384 keeps a verify at a few tens of milliseconds, which is
// slow enough to matter for offline cracking and fast enough for a login form.
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/* ------------------------------------------------------------------- store */

let db = { users: [], sessions: {} };

function load() {
  try {
    const parsed = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    db = {
      users: Array.isArray(parsed.users) ? parsed.users : [],
      sessions: parsed.sessions && typeof parsed.sessions === 'object' ? parsed.sessions : {},
    };
  } catch {
    db = { users: [], sessions: {} };
  }
}

// Writes are chained so two in-flight requests cannot interleave a
// read-modify-write and lose one of the two changes.
let writeQueue = Promise.resolve();
function save() {
  const snapshot = JSON.stringify(db, null, 2);
  writeQueue = writeQueue
    .then(() => fsp.writeFile(FILE, snapshot, { mode: 0o600 }))
    .catch((err) => console.error('[users] write failed:', err.message));
  return writeQueue;
}

/* ---------------------------------------------------------------- passwords */

// scrypt is deliberately expensive, so it must not run on the event loop: the
// sync variant blocks every other in-flight request for the whole derivation,
// which turns the login and signup forms into a cheap denial-of-service lever.
// The callback form hands the work to the threadpool instead.
function scrypt(password, salt, keylen, opts) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, opts, (err, derived) =>
      err ? reject(err) : resolve(derived)
    );
  });
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = await scrypt(password, salt, SCRYPT.keylen, {
    N: SCRYPT.N,
    r: SCRYPT.r,
    p: SCRYPT.p,
  });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

async function verifyPassword(password, stored) {
  try {
    const [scheme, N, r, p, saltHex, hashHex] = String(stored).split('$');
    if (scheme !== 'scrypt') return false;
    const expected = Buffer.from(hashHex, 'hex');
    if (!expected.length) return false;
    const actual = await scrypt(password, Buffer.from(saltHex, 'hex'), expected.length, {
      N: Number(N),
      r: Number(r),
      p: Number(p),
    });
    return crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

// A login for an address with no account used to skip the hash entirely and
// answer in microseconds, while a real address paid for a full derivation. That
// gap is a reliable account-enumeration oracle no matter how carefully the two
// responses are worded, so the no-account path burns an equivalent derivation
// against this throwaway verifier.
const DUMMY_VERIFIER = `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${crypto
  .randomBytes(16)
  .toString('hex')}$${crypto.randomBytes(SCRYPT.keylen).toString('hex')}`;

async function verifyDummy(password) {
  await verifyPassword(password, DUMMY_VERIFIER);
  return false;
}

/* -------------------------------------------------------------------- users */

const normEmail = (email) => String(email || '').trim().toLowerCase();

function findByEmail(email) {
  const wanted = normEmail(email);
  return db.users.find((u) => u.email === wanted) || null;
}

function findById(id) {
  return db.users.find((u) => u.id === id) || null;
}

function publicUser(u) {
  return u ? { id: u.id, name: u.name, email: u.email, createdAt: u.createdAt } : null;
}

async function createUser({ name, email, password }) {
  const user = {
    id: crypto.randomUUID(),
    name: String(name).trim(),
    email: normEmail(email),
    password: await hashPassword(password),
    createdAt: new Date().toISOString(),
  };
  db.users.push(user);
  await save();
  return user;
}

/* ----------------------------------------------------------------- sessions */

const digest = (token) => crypto.createHash('sha256').update(token).digest('hex');

function pruneSessions() {
  const now = Date.now();
  let dropped = 0;
  for (const [key, s] of Object.entries(db.sessions)) {
    if (!s || s.expires < now) {
      delete db.sessions[key];
      dropped++;
    }
  }
  return dropped;
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  pruneSessions();
  db.sessions[digest(token)] = { userId, expires: Date.now() + SESSION_TTL_MS };
  save();
  return { token, maxAge: Math.floor(SESSION_TTL_MS / 1000) };
}

function userForToken(token) {
  if (!token) return null;
  const session = db.sessions[digest(token)];
  if (!session) return null;
  if (session.expires < Date.now()) {
    delete db.sessions[digest(token)];
    save();
    return null;
  }
  return findById(session.userId);
}

function destroySession(token) {
  if (!token) return;
  const key = digest(token);
  if (db.sessions[key]) {
    delete db.sessions[key];
    save();
  }
}

/* --------------------------------------------------------------------- seed */

// A fresh install has no accounts, which would leave the login page unusable
// until somebody signs up. Seed one so the app is loginable out of the box.
// Keyed on the email rather than "is the table empty" so it stays idempotent
// without clobbering accounts that already exist.
async function ensureAccount({ name, email, password }) {
  if (findByEmail(email)) return null;
  await createUser({ name, email, password });
  return { email: normEmail(email), password };
}

load();

module.exports = {
  FILE,
  createUser,
  findByEmail,
  findById,
  publicUser,
  verifyPassword,
  verifyDummy,
  createSession,
  userForToken,
  destroySession,
  pruneSessions,
  ensureAccount,
  count: () => db.users.length,
};
