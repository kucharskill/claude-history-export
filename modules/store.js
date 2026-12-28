import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readNew, savedOutputs } from './source.js';

export function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

export class DuplicateError extends Error {}

// Only one export runs at a time, and each conversation can have one more
// waiting. The OS releases both locks if the process dies. Keep the files so
// that all processes lock the same ones.
export function locked(dir, work, id) {
  if (!id) return exclusive(dir, work);
  const locks = join(dir, 'locks');
  mkdirSync(locks, { recursive: true, mode: 0o700 });
  const reservation = new DatabaseSync(join(locks, id + '.sqlite'));
  try {
    try { reservation.exec('PRAGMA busy_timeout = 0; BEGIN IMMEDIATE'); }
    catch (e) {
      if (!/database is locked/.test(e.message)) throw e;
      throw new DuplicateError('An export of this conversation is already waiting.');
    }
    return exclusive(dir, db => {
      // Reopen the waiting slot before reading anything, so that an event
      // arriving during this export gets its own pass.
      reservation.exec('ROLLBACK');
      return work(db);
    });
  } finally { reservation.close(); }
}

function exclusive(dir, work) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const guard = new DatabaseSync(join(dir, 'process.lock.sqlite'));
  try {
    guard.exec('PRAGMA busy_timeout = 3600000; BEGIN IMMEDIATE');
    const db = open(dir);
    try { return work(db); }
    finally { db.close(); }
  } finally { guard.close(); }
}

function open(dir) {
  const db = new DatabaseSync(join(dir, 'history.sqlite'));
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS conversations(
      id TEXT PRIMARY KEY, session TEXT NOT NULL, metadata TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 0, rendered TEXT
    );
    CREATE INDEX IF NOT EXISTS by_session ON conversations(session);
    CREATE TABLE IF NOT EXISTS entries(
      position INTEGER PRIMARY KEY, conversation TEXT NOT NULL REFERENCES conversations(id),
      uuid TEXT NOT NULL, entry TEXT NOT NULL, UNIQUE(conversation, uuid)
    );
    CREATE TABLE IF NOT EXISTS outputs(
      session TEXT NOT NULL, name TEXT NOT NULL, content TEXT NOT NULL, PRIMARY KEY(session, name)
    );
    CREATE TABLE IF NOT EXISTS files(path TEXT PRIMARY KEY, position INTEGER NOT NULL, tail TEXT NOT NULL);
  `);
  return db;
}

const kept = record => typeof record.uuid === 'string' && (['user', 'assistant', 'system'].includes(record.type) ||
  (record.type === 'attachment' && record.attachment?.type === 'queued_command'));

function describe(meta, records, id) {
  for (const record of records) {
    if (record.type === 'custom-title') meta.title = record.customTitle;
    else if (record.type === 'ai-title') meta.suggested = record.aiTitle;
    else if (record.type === 'relocated') meta.cwd = record.relocatedCwd;
    if (!kept(record)) continue;
    meta.cwd ??= record.cwd;
    // A fork starts with entries copied from another session.
    if (!meta.agent && record.sessionId && record.sessionId.toLowerCase() !== id)
      meta.parent = record.sessionId.toLowerCase();
    if (record.timestamp) {
      meta.created ??= record.timestamp;
      if (!meta.updated || record.timestamp > meta.updated) meta.updated = record.timestamp;
    }
  }
  return meta;
}

// Saved entries are never removed, so the backup outlives the source file.
export function importFile(db, source) {
  const saved = db.prepare('SELECT position, tail FROM files WHERE path=?').get(source.path);
  const { records, invalid, position, tail } = readNew(source.path, saved);
  return transaction(db, () => {
    const row = db.prepare('SELECT metadata FROM conversations WHERE id=?').get(source.id);
    const before = row?.metadata ?? '{}';
    const meta = JSON.parse(before);
    if (source.agent) meta.agent = source.agent;
    const metadata = JSON.stringify(describe(meta, records, source.id));
    if (!row) db.prepare('INSERT INTO conversations(id,session,metadata) VALUES(?,?,?)')
      .run(source.id, source.session ?? source.id, metadata);
    const add = db.prepare('INSERT OR IGNORE INTO entries(conversation,uuid,entry) VALUES(?,?,?)');
    let added = 0;
    for (const record of records)
      if (kept(record)) added += Number(add.run(source.id, record.uuid, JSON.stringify(record)).changes);
    db.prepare('INSERT OR REPLACE INTO files VALUES(?,?,?)').run(source.path, position, tail);
    const changed = added > 0 || metadata !== before;
    if (changed) db.prepare('UPDATE conversations SET metadata=?, revision=revision+1 WHERE id=?').run(metadata, source.id);
    return { changed, invalid };
  });
}

export function importOutputs(db, source) {
  const has = db.prepare('SELECT 1 FROM outputs WHERE session=? AND name=?');
  for (const { name, path } of savedOutputs(source))
    if (!has.get(source.id, name))
      db.prepare('INSERT INTO outputs VALUES(?,?,?)').run(source.id, name, readFileSync(path, 'utf8'));
}
