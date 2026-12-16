const { Markup } = require('telegraf');
const { ensureUser } = require('../database');
const config = require('../config');

async function start(ctx) {
  await ensureUser(ctx.from);
  const canOpenMiniApp = config.webAppUrl && ctx.chat?.type === 'private';
  const message = canOpenMiniApp
    ? '🎄 YANGIYIL BUNKERI\n\nXush kelibsiz! Bunker xonalari va multiplayer kutish jarayoni Mini App ichida boshqariladi.\n\nPastdagi tugmani bosib o‘yinni oching.'
    : '🎄 YANGIYIL BUNKERI\n\nMini App hozircha ochishga tayyor emas. Administrator HTTPS manzilini WEB_APP_URL sozlamasiga kiritishi kerak.';
  const keyboard = canOpenMiniApp
    ? Markup.inlineKeyboard([[Markup.button.webApp('🎮 YANGIYIL BUNKERIni OCHISH', config.webAppUrl)]])
    : Markup.removeKeyboard();
  await ctx.reply(message, keyboard);
}

module.exports = { start };
