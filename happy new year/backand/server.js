const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const express = require('express');
const { Server: SocketServer } = require('socket.io');
const config = require('./config');
const database = require('./database');
const roomEngine = require('./services/room-engine');
const { validateInitData } = require('./services/telegram-auth');
const { logError } = require('./services/safe-logger');

function serializeRoom(room) {
  if (!room) return null;
  return {
    id: room.id,
    roomCode: room.room_code,
    roomType: room.room_type,
    status: room.status,
    ownerId: room.owner_id,
    ownerName: room.owner_name,
    playerCount: room.player_count,
    createdAt: room.created_at,
    startedAt: room.started_at,
    countdownEndsAt: room.countdown_ends_at,
    serverTime: new Date().toISOString(),
    entryCredits: config.gameEntryCredits,
    minimumPlayers: config.minimumPlayers,
    maximumPlayers: config.maximumPlayers,
    players: (room.players || []).map((player) => ({
      id: player.user_id,
      firstName: player.first_name,
      username: player.username,
      isReady: Boolean(player.is_ready),
      isOwner: player.user_id === room.owner_id,
    })),
  };
}

function parseRoomId(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw Object.assign(new Error('Xona raqami noto‘g‘ri.'), { status: 400 });
  return id;
}

const GUEST_COOKIE_NAME = 'yb_guest';
const GUEST_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

function readCookie(header, name) {
  if (typeof header !== 'string') return '';
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    try { return decodeURIComponent(part.slice(separator + 1).trim()); } catch { return ''; }
  }
  return '';
}

function signGuestId(id, sessionKey) {
  return crypto.createHmac('sha256', sessionKey).update(String(id)).digest('hex');
}

function readGuestId(cookieHeader, sessionKey) {
  const token = readCookie(cookieHeader, GUEST_COOKIE_NAME);
  const match = /^(-[1-9]\d{0,15})\.([a-f\d]{64})$/i.exec(token);
  if (!match) return null;
  const id = Number(match[1]);
  if (!Number.isSafeInteger(id) || id >= 0) return null;
  const expected = Buffer.from(signGuestId(id, sessionKey), 'hex');
  const actual = Buffer.from(match[2], 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected) ? id : null;
}

function makeGuestId() {
  const random = BigInt(`0x${crypto.randomBytes(7).toString('hex')}`);
  const value = Number(random & BigInt(Number.MAX_SAFE_INTEGER - 1)) + 1;
  return -value;
}

function setGuestCookie(req, res, id, sessionKey) {
  const signature = signGuestId(id, sessionKey);
  const forwardedProtocol = req.get('x-forwarded-proto')?.split(',')[0].trim();
  const secure = req.secure || forwardedProtocol === 'https';
  const sameSite = secure ? 'None' : 'Lax';
  const securePart = secure ? '; Secure' : '';
  res.append('Set-Cookie', `${GUEST_COOKIE_NAME}=${encodeURIComponent(`${id}.${signature}`)}; Path=/; HttpOnly; SameSite=${sameSite}; Max-Age=${GUEST_COOKIE_MAX_AGE}${securePart}`);
}

function createPlatformServer({ botToken = config.botToken, webAppUrl = config.webAppUrl, maxAgeSeconds = config.telegramInitDataMaxAgeSeconds, guestSessionSecret } = {}) {
  const app = express();
  const httpServer = http.createServer(app);
  const sessionSeed = guestSessionSecret || botToken || config.botToken;
  if (!sessionSeed) throw new Error('Mehmon sessiyasini imzolash uchun BOT_TOKEN yoki GUEST_SESSION_SECRET kerak.');
  const sessionKey = crypto.createHash('sha256').update(sessionSeed).digest();
  let webAppOrigin = null;
  try { webAppOrigin = webAppUrl ? new URL(webAppUrl).origin : null; } catch {}
  const io = new SocketServer(httpServer, {
    serveClient: true,
    maxHttpBufferSize: 16_384,
    pingInterval: 25_000,
    pingTimeout: 20_000,
    cors: {
      origin(origin, callback) {
        if (!origin || (webAppOrigin && origin === webAppOrigin)) return callback(null, true);
        return callback(new Error('Sayt manzili server ruxsat ro‘yxatida yo‘q.'));
      },
      credentials: true,
    },
  });

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const origin = req.get('origin');
    if (origin && webAppOrigin && origin === webAppOrigin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
      if (origin && (!webAppOrigin || origin !== webAppOrigin)) return res.sendStatus(403);
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type');
      return res.sendStatus(204);
    }
    next();
  });
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' https://telegram.org; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; connect-src 'self' ws: wss:; frame-ancestors 'self' https://web.telegram.org https://*.telegram.org; base-uri 'self'; object-src 'none'");
    next();
  });
  app.use(express.json({ limit: '16kb', strict: true }));
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  function telegramIdentity(initData) {
    if (!initData || !botToken) return null;
    try {
      const { user } = validateInitData(initData, botToken, { maxAgeSeconds });
      database.ensureUser({ id: user.id, first_name: user.first_name, username: user.username });
      return {
        id: user.id,
        first_name: user.first_name,
        username: user.username,
        photo_url: user.photo_url,
      };
    } catch {
      return null;
    }
  }

  function guestIdentity(cookieHeader, req, res, createIfMissing) {
    let id = readGuestId(cookieHeader, sessionKey);
    if (id === null && !createIfMissing) return null;
    if (id === null) {
      do { id = makeGuestId(); }
      while (database.read('SELECT 1 AS present FROM users WHERE telegram_id = ?', [id]).length);
      setGuestCookie(req, res, id, sessionKey);
    }
    const user = database.ensureGuestUser(id);
    return { id: user.telegram_id, first_name: user.first_name, username: null, photo_url: null };
  }

  function authenticate(req, res, next) {
    const match = /^tma\s+(.+)$/i.exec(req.get('authorization') || '');
    req.telegramUser = telegramIdentity(match?.[1]) || guestIdentity(req.headers.cookie, req, res, true);
    req.authType = req.telegramUser.id < 0 ? 'guest' : 'telegram';
    next();
  }

  function route(handler) {
    return (req, res, next) => {
      try {
        Promise.resolve(handler(req, res)).catch(next);
      } catch (error) {
        next(error);
      }
    };
  }

  app.get('/api/health', (req, res) => res.json({ status: 'ok' }));

  app.get('/api/bootstrap', authenticate, route((req, res) => {
    const user = database.read('SELECT * FROM users WHERE telegram_id = ?', [req.telegramUser.id])[0];
    const currentRoom = roomEngine.getRoomForUser(user.telegram_id);
    res.json({
      profile: {
        id: user.telegram_id,
        isGuest: req.authType === 'guest',
        username: user.username,
        firstName: user.first_name,
        photoUrl: typeof req.telegramUser.photo_url === 'string' ? req.telegramUser.photo_url : null,
        credits: user.credits,
        registeredAt: user.registered_at,
        gamesPlayed: user.games_played,
        wins: user.wins,
      },
      currentRoom: serializeRoom(currentRoom),
      rules: {
        entryCredits: config.gameEntryCredits,
        minimumPlayers: config.minimumPlayers,
        maximumPlayers: config.maximumPlayers,
        countdownSeconds: config.readyCountdownSeconds,
      },
      world: database.read(`SELECT
        (SELECT COUNT(*) FROM users) AS registeredPlayers,
        (SELECT COUNT(*) FROM rooms WHERE status = 'running') AS startedRooms,
        (SELECT COUNT(*) FROM rooms WHERE status IN ('waiting', 'countdown') AND room_type = 'public') AS openRooms,
        (SELECT COALESCE(SUM(amount), 0) FROM credit_transactions) AS creditsSpent`)[0],
      recentActivity: database.read(`SELECT ct.amount, ct.created_at, r.room_code
        FROM credit_transactions ct JOIN rooms r ON r.id = ct.room_id
        WHERE ct.user_id = ? ORDER BY ct.created_at DESC LIMIT 4`, [user.telegram_id]),
      rooms: roomEngine.listPublicRooms().map((room) => ({
        id: room.id,
        roomCode: room.room_code,
        status: room.status,
        ownerName: room.owner_name,
        playerCount: room.player_count,
        maximumPlayers: config.maximumPlayers,
        countdownEndsAt: room.countdown_ends_at,
      })),
    });
  }));

  app.get('/api/wallet', authenticate, (req, res) => {
    const user = database.read('SELECT credits FROM users WHERE telegram_id = ?', [req.telegramUser.id])[0];
    const transactions = database.read(`SELECT ct.id, ct.amount, ct.transaction_type AS type,
        ct.created_at AS createdAt, r.room_code AS roomCode
      FROM credit_transactions ct JOIN rooms r ON r.id = ct.room_id
      WHERE ct.user_id = ? ORDER BY ct.created_at DESC, ct.id DESC LIMIT 100`, [req.telegramUser.id]);
    res.json({ credits: user.credits, transactions });
  });

  app.get('/api/history', authenticate, (req, res) => {
    const games = database.read(`SELECT r.id, r.room_code AS roomCode, r.room_type AS roomType,
        r.status, r.started_at AS startedAt, p.joined_at AS joinedAt, p.credit_charged AS creditCharged,
        ct.amount AS creditsSpent
      FROM room_players p JOIN rooms r ON r.id = p.room_id
      LEFT JOIN credit_transactions ct ON ct.room_id = r.id AND ct.user_id = p.user_id
      WHERE p.user_id = ? AND p.credit_charged = 1
      ORDER BY COALESCE(r.started_at, p.joined_at) DESC LIMIT 100`, [req.telegramUser.id]);
    res.json({ games });
  });

  app.get('/api/leaderboard', authenticate, (req, res) => {
    const players = database.read(`SELECT telegram_id AS id, username, first_name AS firstName,
        games_played AS gamesPlayed, wins
      FROM users WHERE games_played > 0
      ORDER BY wins DESC, games_played DESC, telegram_id ASC LIMIT 50`);
    res.json({ players });
  });

  app.get('/api/rooms/public', authenticate, (req, res) => {
    res.json({ rooms: roomEngine.listPublicRooms().map((room) => ({
      id: room.id,
      roomCode: room.room_code,
      status: room.status,
      ownerName: room.owner_name,
      playerCount: room.player_count,
      maximumPlayers: config.maximumPlayers,
      countdownEndsAt: room.countdown_ends_at,
    })) });
  });

  app.get('/api/rooms/current', authenticate, (req, res) => {
    res.json({ room: serializeRoom(roomEngine.getRoomForUser(req.telegramUser.id)) });
  });

  function notifyRoom(result) {
    const roomId = result.roomId || result.room?.id;
    const room = result.room || (roomId ? roomEngine.getRoom(roomId) : null);
    const kickedIds = result.insufficient || [];
    if (room) {
      const payload = serializeRoom(room);
      for (const player of room.players) io.to(`user:${player.user_id}`).emit('room:update', payload);
    }
    for (const userId of kickedIds) {
      io.to(`user:${userId}`).emit('room:removed', {
        reason: 'Kredit yetarli emas.',
        requiredCredits: config.gameEntryCredits,
      });
    }
    io.to('lobby:public').emit('rooms:public', roomEngine.listPublicRooms().map((publicRoom) => ({
      id: publicRoom.id,
      roomCode: publicRoom.room_code,
      status: publicRoom.status,
      ownerName: publicRoom.owner_name,
      playerCount: publicRoom.player_count,
      maximumPlayers: config.maximumPlayers,
      countdownEndsAt: publicRoom.countdown_ends_at,
    })));
  }

  app.post('/api/rooms', authenticate, route((req, res) => {
    const roomType = req.body?.roomType;
    if (!['public', 'private'].includes(roomType)) throw Object.assign(new Error('Xona turini tanlang.'), { status: 400 });
    const room = roomEngine.createRoom(req.telegramUser, roomType);
    const payload = serializeRoom(room);
    notifyRoom({ room });
    res.status(201).json({ room: payload });
  }));

  app.post('/api/rooms/join-private', authenticate, route((req, res) => {
    const code = typeof req.body?.code === 'string' ? req.body.code.trim().toUpperCase() : '';
    if (!/^[A-HJ-NP-Z2-9]{5}$/.test(code)) throw Object.assign(new Error('Private xona kodi 5 ta belgi bo‘lishi kerak.'), { status: 400 });
    const room = roomEngine.joinRoom(req.telegramUser, code, 'private');
    const payload = serializeRoom(room);
    notifyRoom({ room });
    res.json({ room: payload });
  }));

  app.post('/api/rooms/:roomId/join', authenticate, route((req, res) => {
    const roomId = parseRoomId(req.params.roomId);
    const room = roomEngine.joinRoom(req.telegramUser, roomId, 'public');
    const payload = serializeRoom(room);
    notifyRoom({ room });
    res.json({ room: payload });
  }));

  app.post('/api/rooms/:roomId/ready', authenticate, route((req, res) => {
    const roomId = parseRoomId(req.params.roomId);
    const result = roomEngine.setReady(req.telegramUser.id, roomId);
    notifyRoom(result);
    res.json({ room: serializeRoom(result.room), status: result.status });
  }));

  app.post('/api/rooms/:roomId/leave', authenticate, route((req, res) => {
    const roomId = parseRoomId(req.params.roomId);
    const result = roomEngine.leaveRoom(req.telegramUser.id, roomId);
    if (!result.left) throw Object.assign(new Error('Siz bu kutish xonasida emassiz.'), { status: 409 });
    io.to(`user:${req.telegramUser.id}`).emit('room:left', { roomId });
    if (result.room) notifyRoom({ room: result.room, roomId });
    else notifyRoom({ roomId });
    res.json({ ok: true, room: serializeRoom(result.room) });
  }));

  app.use('/api', (req, res) => res.status(404).json({ error: 'API manzili topilmadi.' }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const domainError = /(xona|kredit|o‘yinchi|ready|kutish|private|kod|bunker)/i.test(error.message || '');
    const status = Number.isInteger(error.status) ? error.status : domainError ? 409 : 500;
    if (status >= 500) logError('API xatosi:', error, botToken);
    res.status(status).json({ error: status >= 500 ? 'Serverda xatolik yuz berdi. Qayta urinib ko‘ring.' : error.message });
  });

  app.use(express.static(path.join(__dirname, 'public'), {
    extensions: ['html'],
    setHeaders(res, filePath) {
      if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
    },
  }));
  app.get(/.*/, (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/socket.io/')) return next();
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
  });

  io.use((socket, next) => {
    const telegramUser = telegramIdentity(socket.handshake.auth?.initData);
    const user = telegramUser || guestIdentity(socket.handshake.headers.cookie, null, null, false);
    if (!user) return next(new Error('Mehmon sessiyasi topilmadi. Sahifani qayta yuklang.'));
    socket.data.telegramUser = user;
    next();
  });
  io.on('connection', (socket) => {
    const userId = socket.data.telegramUser.id;
    socket.join(`user:${userId}`);
    socket.join('lobby:public');
    socket.emit('connection:ready', { connected: true });
  });

  roomEngine.setRoomUpdateHandler(notifyRoom);

  return {
    app,
    io,
    httpServer,
    webAppUrl,
    publishRoom: notifyRoom,
    listen(port = config.port, host = '0.0.0.0') {
      return new Promise((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(port, host, () => {
          httpServer.off('error', reject);
          resolve(httpServer.address());
        });
      });
    },
    async close() {
      await new Promise((resolve) => io.close(resolve));
    },
  };
}

module.exports = { createPlatformServer, serializeRoom };
