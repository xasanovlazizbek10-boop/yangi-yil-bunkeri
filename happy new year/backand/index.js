require('dotenv').config();

const { Telegraf } = require('telegraf');
const config = require('./config');
const database = require('./database');
const { start } = require('./handlers/start');
const { profile } = require('./handlers/profile');
const { balance } = require('./handlers/balance');
const { help } = require('./handlers/help');
const roomEngine = require('./services/room-engine');
const { createPlatformServer } = require('./server');
const { logError } = require('./services/safe-logger');

if (!config.botToken) {
  console.error('XATO: BOT_TOKEN .env faylida ko‘rsatilmagan. README.md dagi sozlashni bajaring.');
  process.exit(1);
}

const bot = new Telegraf(config.botToken);
const platform = createPlatformServer();
let stopping = false;
let shutdownPromise;
let retryTimer;
bot.start(start);
bot.command('profile', profile);
bot.command('balance', balance);
bot.command('help', help);
roomEngine.setRoomUpdateHandler(platform.publishRoom);

bot.catch((error, ctx) => {
  logError(`Telegram update ${ctx.update?.update_id ?? 'noma’lum'} xatosi:`, error, config.botToken);
  if (ctx.chat) ctx.reply('⚠️ Xatolik yuz berdi. Birozdan keyin qayta urinib ko‘ring.').catch((replyError) => {
    logError('Xato xabarini yuborib bo‘lmadi:', replyError, config.botToken);
  });
});

function waitBeforeRetry(ms) {
  return new Promise((resolve) => {
    retryTimer = setTimeout(resolve, ms);
  });
}

async function launchTelegramWithRetry() {
  const delays = [2_000, 5_000, 10_000, 20_000, 30_000, 60_000];
  let attempt = 0;
  while (!stopping) {
    try {
      await bot.launch();
      if (!stopping) logError('Telegram polling to‘xtadi; qayta ulaniladi.', new Error('Polling tugadi.'));
    } catch (error) {
      if (stopping) break;
      const delay = delays[Math.min(attempt, delays.length - 1)];
      attempt += 1;
      logError(`Telegram API’ga ulanish muvaffaqiyatsiz. ${Math.ceil(delay / 1000)} soniyadan keyin qayta uriniladi:`, error, config.botToken);
      await waitBeforeRetry(delay);
      clearTimeout(retryTimer);
      retryTimer = undefined;
    }
  }
}

function shutdown(signal) {
  if (shutdownPromise) return shutdownPromise;
  stopping = true;
  if (retryTimer) clearTimeout(retryTimer);
  console.log(`${signal}: server va bot to‘xtatilmoqda...`);
  shutdownPromise = (async () => {
    try { bot.stop(signal); } catch (error) { logError('Telegram botini to‘xtatish xatosi:', error, config.botToken); }
    roomEngine.stop();
    try {
      await platform.close();
      await database.close();
      console.log('Ma’lumotlar bazasi saqlandi va yopildi.');
    } catch (error) {
      process.exitCode = 1;
      logError('Server yoki bazani yopishda xato:', error, config.botToken);
    }
  })();
  return shutdownPromise;
}

process.once('SIGINT', () => { void shutdown('SIGINT'); });
process.once('SIGTERM', () => { void shutdown('SIGTERM'); });

async function main() {
  await database.init();
  await roomEngine.recover();
  const address = await platform.listen();
  console.log(`🎄 YANGIYIL BUNKERI web serveri ishga tushdi (HTTP port ${address.port}).`);
  void launchTelegramWithRetry();
}

main().catch(async (error) => {
  logError('Serverni ishga tushirib bo‘lmadi:', error, config.botToken);
  process.exitCode = 1;
  roomEngine.stop();
  try { await platform.close(); } catch (closeError) { logError('HTTP serverini yopishda xato:', closeError, config.botToken); }
  try { await database.close(); } catch (closeError) { logError('Bazani yopishda xato:', closeError, config.botToken); }
});
