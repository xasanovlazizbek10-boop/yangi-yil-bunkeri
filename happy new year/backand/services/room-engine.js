const crypto = require('node:crypto');
const database = require('../database');
const config = require('../config');

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const timers = new Map();
let roomUpdateHandler = async () => {};

function setRoomUpdateHandler(handler) {
  roomUpdateHandler = typeof handler === 'function' ? handler : async () => {};
}

function one(db, sql, values = []) {
  const statement = db.prepare(sql);
  try {
    statement.bind(values);
    return statement.step() ? statement.getAsObject() : undefined;
  } finally {
    statement.free();
  }
}

function many(db, sql, values = []) {
  const statement = db.prepare(sql);
  try {
    statement.bind(values);
    const rows = [];
    while (statement.step()) rows.push(statement.getAsObject());
    return rows;
  } finally {
    statement.free();
  }
}

function ensurePlayer(user) {
  if (user && Number.isSafeInteger(user.id) && user.id < 0) return database.ensureGuestUser(user.id);
  return database.ensureUser(user);
}

function makeCode(length = 5) {
  const bytes = crypto.randomBytes(length);
  return Array.from(bytes, (byte) => CODE_CHARS[byte % CODE_CHARS.length]).join('');
}

function getRoom(roomId) {
  const room = database.read(`
    SELECT r.*, u.first_name AS owner_name,
      (SELECT COUNT(*) FROM room_players p WHERE p.room_id = r.id AND
        (p.active = 1 OR (r.status = 'running' AND p.credit_charged = 1))) AS player_count
    FROM rooms r JOIN users u ON u.telegram_id = r.owner_id WHERE r.id = ?
  `, [roomId])[0];
  if (!room) return undefined;
  room.players = database.read(`
    SELECT p.user_id, p.is_ready, p.joined_at, p.credit_charged, p.active,
      p.panel_chat_id, p.panel_message_id, u.first_name, u.username, u.credits
    FROM room_players p JOIN users u ON u.telegram_id = p.user_id
    WHERE p.room_id = ? AND (p.active = 1 OR (? = 'running' AND p.credit_charged = 1))
    ORDER BY p.joined_at, p.id
  `, [roomId, room.status]);
  return room;
}

function findPlayerRoom(userId) {
  return database.read(`
    SELECT r.id, r.room_code, r.room_type, r.status
    FROM room_players p JOIN rooms r ON r.id = p.room_id
    WHERE p.user_id = ? AND p.active = 1 AND r.status IN ('waiting', 'countdown')
    LIMIT 1
  `, [userId])[0];
}

function startCountdownIfReady(roomId) {
  const deadline = database.transaction((db) => {
    const room = one(db, 'SELECT status, countdown_ends_at FROM rooms WHERE id = ?', [roomId]);
    if (!room) return null;
    const count = one(db,
      'SELECT COUNT(*) AS count FROM room_players WHERE room_id = ? AND active = 1', [roomId]).count;
    if (room.status === 'waiting' && count >= config.minimumPlayers) {
      const endAt = new Date(Date.now() + config.readyCountdownSeconds * 1000).toISOString();
      db.run("UPDATE rooms SET status = 'countdown', countdown_ends_at = ? WHERE id = ?", [endAt, roomId]);
      return endAt;
    }
    if (room.status === 'countdown' && count < config.minimumPlayers) {
      db.run("UPDATE rooms SET status = 'waiting', countdown_ends_at = NULL WHERE id = ?", [roomId]);
      db.run('UPDATE room_players SET is_ready = 0 WHERE room_id = ? AND active = 1', [roomId]);
      return null;
    }
    return room.countdown_ends_at;
  });
  if (deadline) scheduleDeadline(roomId, Math.max(0, Date.parse(deadline) - Date.now()));
  else clearDeadline(roomId);
  return deadline;
}

function createRoom(user, roomType) {
  ensurePlayer(user);
  const profile = database.read('SELECT credits FROM users WHERE telegram_id = ?', [user.id])[0];
  if (!profile || profile.credits <= 0) throw new Error('Xonaga kirish uchun balansingizda kredit bo‘lishi kerak.');
  if (!['public', 'private'].includes(roomType)) throw new Error('Xona turi noto‘g‘ri.');

  const roomId = database.transaction((db) => {
    const existing = one(db, `SELECT r.id FROM room_players p JOIN rooms r ON r.id = p.room_id
      WHERE p.user_id = ? AND p.active = 1 AND r.status IN ('waiting', 'countdown')`, [user.id]);
    if (existing) throw new Error('Siz allaqachon kutish xonasidasiz. Avval undan chiqing.');

    let code;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      code = makeCode();
      try {
        db.run(`INSERT INTO rooms (room_code, owner_id, room_type, status, created_at)
          VALUES (?, ?, ?, 'waiting', ?)`, [code, user.id, roomType, new Date().toISOString()]);
        break;
      } catch (error) {
        if (!String(error.message).includes('UNIQUE')) throw error;
        code = undefined;
      }
    }
    if (!code) throw new Error('Xona kodi yaratilmadi. Qayta urinib ko‘ring.');
    const id = one(db, 'SELECT last_insert_rowid() AS id').id;
    db.run('INSERT INTO room_players (room_id, user_id, joined_at) VALUES (?, ?, ?)',
      [id, user.id, new Date().toISOString()]);
    return id;
  });
  return getRoom(roomId);
}

function joinRoom(user, roomIdOrCode, requiredType) {
  ensurePlayer(user);
  const room = database.read('SELECT * FROM rooms WHERE id = ? OR room_code = ?',
    [Number.isSafeInteger(roomIdOrCode) ? roomIdOrCode : -1, String(roomIdOrCode).toUpperCase()])[0];
  if (!room || room.status === 'running' || room.status === 'cancelled') throw new Error('Bu xona topilmadi yoki endi qabul qilmaydi.');
  if (requiredType && room.room_type !== requiredType) throw new Error('Xona turi yoki kirish kodi noto‘g‘ri.');
  const profile = database.read('SELECT credits FROM users WHERE telegram_id = ?', [user.id])[0];
  if (!profile || profile.credits <= 0) throw new Error('0 kredit bilan xonaga qo‘shilib bo‘lmaydi. Avval balansingizni to‘ldiring.');

  database.transaction((db) => {
    const current = one(db, 'SELECT status FROM rooms WHERE id = ?', [room.id]);
    if (!current || !['waiting', 'countdown'].includes(current.status)) throw new Error('Xona endi o‘yinchi qabul qilmaydi.');
    const already = one(db, 'SELECT active FROM room_players WHERE room_id = ? AND user_id = ?', [room.id, user.id]);
    if (already?.active) return;
    const elsewhere = one(db, `SELECT r.id FROM room_players p JOIN rooms r ON r.id = p.room_id
      WHERE p.user_id = ? AND p.active = 1 AND r.status IN ('waiting', 'countdown')`, [user.id]);
    if (elsewhere) throw new Error('Bir vaqtning o‘zida faqat bitta kutish xonasida bo‘lish mumkin.');
    const count = one(db, 'SELECT COUNT(*) AS count FROM room_players WHERE room_id = ? AND active = 1', [room.id]).count;
    if (count >= config.maximumPlayers) throw new Error('Xona to‘la. Boshqa xonani tanlang.');
    db.run(`INSERT INTO room_players (room_id, user_id, joined_at) VALUES (?, ?, ?)
      ON CONFLICT(room_id, user_id) DO UPDATE SET active = 1, is_ready = 0,
        credit_charged = 0, joined_at = excluded.joined_at`, [room.id, user.id, new Date().toISOString()]);
  });
  startCountdownIfReady(room.id);
  return getRoom(room.id);
}

function leaveRoom(userId, roomId) {
  const result = database.transaction((db) => {
    const room = one(db, 'SELECT * FROM rooms WHERE id = ?', [roomId]);
    if (!room || !['waiting', 'countdown'].includes(room.status)) return { left: false, room: null };
    const member = one(db, 'SELECT id FROM room_players WHERE room_id = ? AND user_id = ? AND active = 1', [roomId, userId]);
    if (!member) return { left: false, room: null };
    db.run('UPDATE room_players SET active = 0, is_ready = 0 WHERE id = ?', [member.id]);
    const nextOwner = one(db, 'SELECT user_id FROM room_players WHERE room_id = ? AND active = 1 ORDER BY joined_at, id LIMIT 1', [roomId]);
    if (!nextOwner) {
      db.run('DELETE FROM rooms WHERE id = ?', [roomId]);
      return { left: true, room: null };
    }
    db.run('UPDATE rooms SET owner_id = ? WHERE id = ?', [nextOwner.user_id, roomId]);
    return { left: true, room: getRoom(roomId) };
  });
  if (result.room) {
    startCountdownIfReady(roomId);
    result.room = getRoom(roomId);
  }
  else clearDeadline(roomId);
  return result;
}

function chargeAndStart(roomId) {
  const result = database.transaction((db) => {
    const room = one(db, 'SELECT * FROM rooms WHERE id = ?', [roomId]);
    if (!room || room.status === 'running') return { status: room?.status ?? 'missing', roomId };
    if (room.status !== 'countdown') return { status: room.status, roomId };

    const members = many(db, `SELECT p.user_id, p.credit_charged, u.credits FROM room_players p
      JOIN users u ON u.telegram_id = p.user_id WHERE p.room_id = ? AND p.active = 1`, [roomId]);
    const insufficient = members.filter((p) => !p.credit_charged && p.credits < config.gameEntryCredits);
    for (const player of insufficient) {
      db.run('UPDATE room_players SET active = 0, is_ready = 0 WHERE room_id = ? AND user_id = ?', [roomId, player.user_id]);
    }
    const eligible = members.filter((p) => p.credit_charged || p.credits >= config.gameEntryCredits);
    const ownerIsActive = one(db, 'SELECT 1 AS active FROM room_players WHERE room_id = ? AND user_id = ? AND active = 1',
      [roomId, room.owner_id]);
    if (!ownerIsActive) {
      const nextOwner = one(db, 'SELECT user_id FROM room_players WHERE room_id = ? AND active = 1 ORDER BY joined_at, id LIMIT 1', [roomId]);
      if (nextOwner) db.run('UPDATE rooms SET owner_id = ? WHERE id = ?', [nextOwner.user_id, roomId]);
    }
    if (eligible.length < config.minimumPlayers) {
      const remaining = many(db, 'SELECT user_id FROM room_players WHERE room_id = ? AND active = 1', [roomId]);
      if (!remaining.length) {
        db.run('DELETE FROM rooms WHERE id = ?', [roomId]);
        return { status: 'deleted', insufficient: insufficient.map((p) => p.user_id), roomId };
      }
      db.run("UPDATE rooms SET status = 'waiting', countdown_ends_at = NULL WHERE id = ?", [roomId]);
      db.run('UPDATE room_players SET is_ready = 0 WHERE room_id = ? AND active = 1', [roomId]);
      return { status: 'not_enough_players', insufficient: insufficient.map((p) => p.user_id), roomId };
    }

    const now = new Date().toISOString();
    for (const player of eligible) {
      if (player.credit_charged) continue;
      const existingCharge = one(db, `SELECT id FROM credit_transactions
        WHERE room_id = ? AND user_id = ? AND transaction_type = 'room_entry'`, [roomId, player.user_id]);
      if (!existingCharge) {
        db.run('UPDATE users SET credits = credits - ? WHERE telegram_id = ? AND credits >= ?',
          [config.gameEntryCredits, player.user_id, config.gameEntryCredits]);
        if (db.getRowsModified() !== 1) throw new Error('Kredit balansini yangilashda shart buzildi.');
        db.run(`INSERT INTO credit_transactions (room_id, user_id, amount, transaction_type, created_at)
          VALUES (?, ?, ?, 'room_entry', ?)`, [roomId, player.user_id, config.gameEntryCredits, now]);
        db.run('UPDATE users SET games_played = games_played + 1 WHERE telegram_id = ?', [player.user_id]);
      }
      db.run('UPDATE room_players SET credit_charged = 1, active = 0 WHERE room_id = ? AND user_id = ?', [roomId, player.user_id]);
    }
    db.run("UPDATE rooms SET status = 'running', started_at = ?, countdown_ends_at = NULL WHERE id = ?", [now, roomId]);
    return { status: 'running', insufficient: insufficient.map((p) => p.user_id), roomId };
  });
  clearDeadline(roomId);
  return { ...result, room: getRoom(roomId) };
}

function setReady(userId, roomId) {
  const room = getRoom(roomId);
  if (!room || room.status !== 'countdown') throw new Error('Bu xona hozir READY qabul qilmaydi.');
  const member = room.players.find((player) => player.user_id === userId && player.active);
  if (!member) throw new Error('Siz bu kutish xonasida emassiz.');
  if (member.credits <= 0) throw new Error('0 kredit bilan READY bosib bo‘lmaydi.');
  database.transaction((db) => {
    db.run('UPDATE room_players SET is_ready = 1 WHERE room_id = ? AND user_id = ? AND active = 1', [roomId, userId]);
  });
  const updated = getRoom(roomId);
  if (updated.players.length >= config.minimumPlayers
    && updated.players.every((player) => player.is_ready && player.credits >= config.gameEntryCredits)) {
    return chargeAndStart(roomId);
  }
  return { status: 'countdown', room: updated, insufficient: [] };
}

function listPublicRooms() {
  return database.read(`SELECT r.id, r.room_code, r.status, r.created_at, u.first_name AS owner_name,
    COUNT(p.id) AS player_count FROM rooms r JOIN users u ON u.telegram_id = r.owner_id
    LEFT JOIN room_players p ON p.room_id = r.id AND p.active = 1
    WHERE r.room_type = 'public' AND r.status IN ('waiting', 'countdown')
    GROUP BY r.id HAVING player_count < ? ORDER BY r.created_at`, [config.maximumPlayers]);
}

function setPanelMessage(roomId, userId, chatId, messageId) {
  database.transaction((db) => {
    db.run('UPDATE room_players SET panel_chat_id = ?, panel_message_id = ? WHERE room_id = ? AND user_id = ?',
      [chatId, messageId, roomId, userId]);
  });
}

function allCountdownRooms() {
  return database.read("SELECT id, countdown_ends_at FROM rooms WHERE status = 'countdown'");
}

function cleanEmptyRooms() {
  database.transaction((db) => {
    db.run(`DELETE FROM rooms WHERE status IN ('waiting', 'countdown')
      AND NOT EXISTS (SELECT 1 FROM room_players p WHERE p.room_id = rooms.id AND p.active = 1)`);
  });
}

function clearDeadline(roomId) {
  const timer = timers.get(roomId);
  if (timer) clearTimeout(timer);
  timers.delete(roomId);
}

function stop() {
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
}

function finishCountdown(roomId) {
  return chargeAndStart(roomId);
}

function scheduleDeadline(roomId, milliseconds) {
  clearDeadline(roomId);
  const timer = setTimeout(async () => {
    timers.delete(roomId);
    try {
      const room = database.read("SELECT countdown_ends_at, status FROM rooms WHERE id = ?", [roomId])[0];
      if (!room || room.status !== 'countdown') return;
      const remaining = Date.parse(room.countdown_ends_at) - Date.now();
      if (remaining > 0) return scheduleDeadline(roomId, remaining);
      const result = chargeAndStart(roomId);
      await roomUpdateHandler(result);
    } catch (error) {
      console.error(`[${new Date().toISOString()}] Xona taymeri ${roomId} xatosi:`, error);
    }
  }, Math.max(0, milliseconds));
  timer.unref?.();
  timers.set(roomId, timer);
}

function armCountdown(roomId) {
  const deadline = startCountdownIfReady(roomId);
  if (deadline) scheduleDeadline(roomId, Math.max(0, Date.parse(deadline) - Date.now()));
}

async function recover() {
  cleanEmptyRooms();
  for (const room of allCountdownRooms()) {
    scheduleDeadline(room.id, Math.max(0, Date.parse(room.countdown_ends_at) - Date.now()));
  }
}

function formatRoom(room) {
  const countdown = room.countdown_ends_at
    ? Math.max(0, Math.ceil((Date.parse(room.countdown_ends_at) - Date.now()) / 1000))
    : null;
  const roster = room.players.map((player) => {
    const ready = player.is_ready ? '🟢 READY' : '⚪️ Kutmoqda';
    return `• ${player.first_name}${player.user_id === room.owner_id ? ' 👑' : ''} — ${ready}`;
  }).join('\n');
  const codeLine = room.room_type === 'private' ? `🔑 Kirish kodi: ${room.room_code}\n` : '';
  const statusLine = room.status === 'running'
    ? '✅ O‘yin boshlandi. O‘yin mexanikasi keyingi bosqichda qo‘shiladi.'
    : countdown === null
      ? `👥 O‘yinchilar: ${room.player_count}/${config.maximumPlayers}\n👤 Kamida ${config.minimumPlayers} o‘yinchi kerak.`
      : `👥 O‘yinchilar: ${room.player_count}/${config.maximumPlayers}\n⏳ Boshlanishiga: ${countdown} soniya`;
  return `🎄 YANGIYIL BUNKERI\n\n🏠 Xona: #${room.room_code}\n${codeLine}${statusLine}${roster ? `\n\n${roster}` : ''}\n\n💳 Kirish narxi: ${config.gameEntryCredits} kredit`;
}

function getRoomForUser(userId) {
  const room = database.read(`SELECT r.id FROM room_players p JOIN rooms r ON r.id = p.room_id
    WHERE p.user_id = ? AND ((p.active = 1 AND r.status IN ('waiting', 'countdown'))
      OR (p.credit_charged = 1 AND r.status = 'running'))
    ORDER BY CASE WHEN r.status = 'running' THEN 1 ELSE 0 END, r.created_at DESC LIMIT 1`, [userId])[0];
  return room ? getRoom(room.id) : undefined;
}

async function broadcastRoom(bot, roomId, result = {}) {
  const room = result.room || getRoom(roomId);
  if (!room) {
    for (const userId of result.insufficient || []) {
      try {
        await bot.telegram.sendMessage(userId,
          `💳 Xonaga kirish uchun kamida ${config.gameEntryCredits} kredit kerak. Siz xonadan chiqarildingiz.`);
      } catch (error) {
        console.error(`[${new Date().toISOString()}] Kredit xabari yuborilmadi:`, error.message);
      }
    }
    return;
  }
  const text = formatRoom(room);
  const buttons = room.status === 'running'
    ? []
    : room.status === 'countdown'
      ? [[{ text: '🟢 READY', callback_data: `room:ready:${room.id}` }], [{ text: '🚪 Xonadan chiqish', callback_data: `room:leave:${room.id}` }]]
      : [[{ text: '🚪 Xonadan chiqish', callback_data: `room:leave:${room.id}` }]];
  const markup = buttons.length ? { inline_keyboard: buttons } : undefined;
  for (const player of room.players) {
    if (player.panel_chat_id && player.panel_message_id) {
      try {
        await bot.telegram.editMessageText(player.panel_chat_id, player.panel_message_id, undefined, text, markup);
        continue;
      } catch (error) {
        if (!String(error.description || error.message).includes('message is not modified')) {
          console.error(`[${new Date().toISOString()}] Xona xabarini tahrirlash xatosi:`, error.message);
        } else continue;
      }
    }
    try {
      const message = await bot.telegram.sendMessage(player.user_id, text, markup);
      setPanelMessage(room.id, player.user_id, player.user_id, message.message_id);
    } catch (error) {
      console.error(`[${new Date().toISOString()}] Foydalanuvchi ${player.user_id} ga xona xabari yuborilmadi:`, error.message);
    }
  }
  for (const userId of result.insufficient || []) {
    try {
      await bot.telegram.sendMessage(userId,
        `💳 Xonaga kirish uchun kamida ${config.gameEntryCredits} kredit kerak. Siz xonadan chiqarildingiz.`);
    } catch (error) {
      console.error(`[${new Date().toISOString()}] Kredit xabari yuborilmadi:`, error.message);
    }
  }
  if (result.status === 'not_enough_players') {
    for (const player of room.players) {
      try { await bot.telegram.sendMessage(player.user_id, `⏳ Kredit tekshiruvidan so‘ng ${config.minimumPlayers} o‘yinchi qolmadi. Xona kutish holatiga qaytdi.`); }
      catch (error) { console.error('Xona kutish xabari yuborilmadi:', error.message); }
    }
  }
}

module.exports = {
  createRoom, joinRoom, leaveRoom, setReady, listPublicRooms,
  getRoomForUser, getRoom, formatRoom, broadcastRoom, armCountdown, recover, stop, finishCountdown,
  setRoomUpdateHandler,
};
