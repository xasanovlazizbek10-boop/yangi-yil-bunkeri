const fs = require('node:fs');
const path = require('node:path');
const initSqlJs = require('sql.js');
const config = require('./config');

let db;
let initialization;

async function init() {
  if (db) return;
  if (initialization) return initialization;

  initialization = (async () => {
    const SQL = await initSqlJs({
      locateFile: (file) => require.resolve(`sql.js/dist/${file}`),
    });
    fs.mkdirSync(path.dirname(config.databasePath), { recursive: true });
    db = fs.existsSync(config.databasePath)
      ? new SQL.Database(fs.readFileSync(config.databasePath))
      : new SQL.Database();
    db.run('PRAGMA foreign_keys = ON');

    db.run(`
      CREATE TABLE IF NOT EXISTS users (
        telegram_id INTEGER PRIMARY KEY,
        username TEXT,
        first_name TEXT NOT NULL,
        credits INTEGER NOT NULL DEFAULT 0 CHECK (credits >= 0),
        registered_at TEXT NOT NULL,
        games_played INTEGER NOT NULL DEFAULT 0 CHECK (games_played >= 0),
        wins INTEGER NOT NULL DEFAULT 0 CHECK (wins >= 0 AND wins <= games_played)
      )
    `);
    db.run(`
      CREATE TABLE IF NOT EXISTS rooms (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        room_code TEXT NOT NULL UNIQUE,
        owner_id INTEGER NOT NULL REFERENCES users(telegram_id),
        room_type TEXT NOT NULL CHECK (room_type IN ('public', 'private')),
        status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'countdown', 'running', 'cancelled')),
        created_at TEXT NOT NULL,
        started_at TEXT,
        countdown_ends_at TEXT
      )
    `);
    db.run(`
      CREATE TABLE IF NOT EXISTS room_players (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(telegram_id),
        is_ready INTEGER NOT NULL DEFAULT 0 CHECK (is_ready IN (0, 1)),
        joined_at TEXT NOT NULL,
        credit_charged INTEGER NOT NULL DEFAULT 0 CHECK (credit_charged IN (0, 1)),
        active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        panel_chat_id INTEGER,
        panel_message_id INTEGER,
        UNIQUE(room_id, user_id)
      )
    `);
    db.run(`
      CREATE TABLE IF NOT EXISTS credit_transactions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        room_id INTEGER NOT NULL REFERENCES rooms(id),
        user_id INTEGER NOT NULL REFERENCES users(telegram_id),
        amount INTEGER NOT NULL CHECK (amount > 0),
        transaction_type TEXT NOT NULL CHECK (transaction_type = 'room_entry'),
        created_at TEXT NOT NULL,
        UNIQUE(room_id, user_id, transaction_type)
      )
    `);
    db.run('CREATE INDEX IF NOT EXISTS idx_rooms_status_type ON rooms(status, room_type)');
    db.run('CREATE INDEX IF NOT EXISTS idx_room_players_room_active ON room_players(room_id, active)');
    db.run('CREATE INDEX IF NOT EXISTS idx_room_players_user_active ON room_players(user_id, active)');
    db.run(`
      CREATE TRIGGER IF NOT EXISTS room_players_one_waiting_room
      BEFORE INSERT ON room_players
      WHEN NEW.active = 1 AND EXISTS (
        SELECT 1 FROM room_players p
        JOIN rooms r ON r.id = p.room_id
        WHERE p.user_id = NEW.user_id AND p.active = 1
          AND r.status IN ('waiting', 'countdown')
      )
      BEGIN
        SELECT RAISE(ABORT, 'user_already_in_waiting_room');
      END
    `);
    save();
  })();

  try {
    await initialization;
  } catch (error) {
    db?.close();
    db = undefined;
    initialization = undefined;
    throw error;
  }
}

function assertInitialized() {
  if (!db) throw new Error('Ma’lumotlar bazasi hali ishga tushirilmagan.');
}

function save() {
  assertInitialized();
  const temporaryPath = `${config.databasePath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, Buffer.from(db.export()));
    fs.renameSync(temporaryPath, config.databasePath);
  } catch (error) {
    try { fs.rmSync(temporaryPath, { force: true }); } catch {}
    throw new Error(`SQLite bazasini faylga saqlab bo‘lmadi: ${error.message}`, { cause: error });
  }
}

function readUser(telegramId) {
  const statement = db.prepare('SELECT * FROM users WHERE telegram_id = ?');
  try {
    statement.bind([telegramId]);
    return statement.step() ? statement.getAsObject() : undefined;
  } finally {
    statement.free();
  }
}

function read(sql, parameters = []) {
  assertInitialized();
  const statement = db.prepare(sql);
  try {
    statement.bind(parameters);
    const results = [];
    while (statement.step()) results.push(statement.getAsObject());
    return results;
  } finally {
    statement.free();
  }
}

function transaction(callback) {
  assertInitialized();
  db.run('BEGIN IMMEDIATE TRANSACTION');
  try {
    const result = callback(db);
    db.run('COMMIT');
    save();
    return result;
  } catch (error) {
    try { db.run('ROLLBACK'); } catch {}
    throw error;
  }
}

function ensureUser(from) {
  assertInitialized();
  if (!from || !Number.isSafeInteger(from.id) || from.id <= 0) {
    throw new Error('Telegram foydalanuvchi ma’lumotlari noto‘g‘ri.');
  }
  const firstName = typeof from.first_name === 'string' && from.first_name.trim()
    ? from.first_name.trim().slice(0, 128)
    : 'Foydalanuvchi';
  const username = typeof from.username === 'string' && from.username.trim()
    ? from.username.trim().slice(0, 64)
    : null;

  db.run(`
    INSERT INTO users (telegram_id, username, first_name, credits, registered_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(telegram_id) DO UPDATE SET
      username = excluded.username,
      first_name = excluded.first_name
  `, [from.id, username, firstName, config.startingCredits, new Date().toISOString()]);
  save();
  return readUser(from.id);
}

function ensureGuestUser(id) {
  assertInitialized();
  if (!Number.isSafeInteger(id) || id >= 0) {
    throw new Error('Mehmon foydalanuvchi identifikatori noto‘g‘ri.');
  }
  const existing = readUser(id);
  if (existing) return existing;

  const suffix = String(Math.abs(id) % 10_000).padStart(4, '0');
  db.run(`
    INSERT INTO users (telegram_id, username, first_name, credits, registered_at)
    VALUES (?, NULL, ?, ?, ?)
    ON CONFLICT(telegram_id) DO NOTHING
  `, [id, `Mehmon ${suffix}`, config.startingCredits, new Date().toISOString()]);
  save();
  return readUser(id);
}

async function close() {
  if (initialization) await initialization;
  if (!db) return;
  save();
  db.close();
  db = undefined;
  initialization = undefined;
}

module.exports = { init, ensureUser, ensureGuestUser, read, transaction, save, close };
