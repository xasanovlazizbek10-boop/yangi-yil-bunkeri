const path = require('node:path');

function parseNonNegativeInteger(value, fallback, name) {
  if (value === undefined || value.trim() === '') return fallback;
  if (!/^\d+$/.test(value.trim())) {
    throw new Error(`${name} musbat yoki nol butun son bo'lishi kerak.`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new Error(`${name} xavfsiz butun son bo'lishi kerak.`);
  return parsed;
}

const databasePath = process.env.DATABASE_PATH || './data/bunker.sqlite';
const gameEntryCredits = parseNonNegativeInteger(process.env.GAME_ENTRY_CREDITS, 30, 'GAME_ENTRY_CREDITS');
if (gameEntryCredits < 1) throw new Error('GAME_ENTRY_CREDITS kamida 1 bo‘lishi kerak.');
const webAppUrl = process.env.WEB_APP_URL?.trim() || '';
if (webAppUrl) {
  let parsedWebAppUrl;
  try { parsedWebAppUrl = new URL(webAppUrl); } catch { throw new Error('WEB_APP_URL haqiqiy URL bo‘lishi kerak.'); }
  if (parsedWebAppUrl.protocol !== 'https:') throw new Error('WEB_APP_URL HTTPS manzil bo‘lishi kerak.');
}
const port = parseNonNegativeInteger(process.env.PORT, 3000, 'PORT');
if (port > 65_535) throw new Error('PORT 65535 dan oshmasligi kerak.');
const telegramInitDataMaxAgeSeconds = parseNonNegativeInteger(
  process.env.TELEGRAM_INIT_DATA_MAX_AGE_SECONDS, 86_400, 'TELEGRAM_INIT_DATA_MAX_AGE_SECONDS',
);
if (telegramInitDataMaxAgeSeconds < 1) throw new Error('TELEGRAM_INIT_DATA_MAX_AGE_SECONDS kamida 1 bo‘lishi kerak.');

module.exports = {
  botToken: process.env.BOT_TOKEN?.trim(),
  startingCredits: parseNonNegativeInteger(process.env.STARTING_CREDITS, 0, 'STARTING_CREDITS'),
  gameEntryCredits,
  minimumPlayers: 4,
  maximumPlayers: 12,
  readyCountdownSeconds: 30,
  webAppUrl,
  port,
  telegramInitDataMaxAgeSeconds,
  databasePath: path.resolve(databasePath),
};
