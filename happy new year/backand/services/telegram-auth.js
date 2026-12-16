const crypto = require('node:crypto');

function validateInitData(initData, botToken, options = {}) {
  if (typeof initData !== 'string' || !initData || Buffer.byteLength(initData, 'utf8') > 16_384) {
    throw new Error('Telegram tasdiqlash ma’lumoti yo‘q yoki noto‘g‘ri.');
  }
  if (typeof botToken !== 'string' || !botToken) throw new Error('Serverda bot token sozlanmagan.');

  const params = new URLSearchParams(initData);
  const values = new Map();
  for (const [key, value] of params.entries()) {
    if (values.has(key)) throw new Error('Telegram tasdiqlash ma’lumotida takroriy maydon bor.');
    values.set(key, value);
  }

  const receivedHash = values.get('hash');
  if (!receivedHash || !/^[a-f0-9]{64}$/i.test(receivedHash)) {
    throw new Error('Telegram imzosi noto‘g‘ri.');
  }
  const checkString = [...values.entries()]
    .filter(([key]) => key !== 'hash')
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  const secretKey = crypto.createHmac('sha256', botToken).update('WebAppData').digest();
  const expectedHash = crypto.createHmac('sha256', secretKey).update(checkString).digest();
  const actualHash = Buffer.from(receivedHash, 'hex');
  if (actualHash.length !== expectedHash.length || !crypto.timingSafeEqual(actualHash, expectedHash)) {
    throw new Error('Telegram imzosi tekshiruvdan o‘tmadi.');
  }

  const authDate = Number(values.get('auth_date'));
  const now = options.now ?? Math.floor(Date.now() / 1000);
  const maxAgeSeconds = options.maxAgeSeconds ?? 86_400;
  if (!Number.isSafeInteger(authDate) || authDate > now + 60 || now - authDate > maxAgeSeconds) {
    throw new Error('Telegram sessiyasi eskirgan. Mini App’ni yopib, qayta oching.');
  }

  let user;
  try { user = JSON.parse(values.get('user') || 'null'); } catch {
    throw new Error('Telegram foydalanuvchi ma’lumoti noto‘g‘ri.');
  }
  if (!user || !Number.isSafeInteger(user.id) || user.id <= 0
    || typeof user.first_name !== 'string' || !user.first_name.trim()) {
    throw new Error('Telegram foydalanuvchisi aniqlanmadi. Mini App’ni Telegram ichida oching.');
  }
  return { user, authDate };
}

module.exports = { validateInitData };
