const { Markup } = require('telegraf');
const { ensureUser } = require('../database');
const roomEngine = require('../services/room-engine');
const config = require('../config');

const back = Markup.inlineKeyboard([[Markup.button.callback('🔙 Orqaga', 'room:back')]]);

async function show(ctx, text, keyboard) {
  if (ctx.callbackQuery?.message) {
    try {
      await ctx.editMessageText(text, keyboard);
      return;
    } catch (error) {
      if (String(error.description || error.message).includes('message is not modified')) return;
    }
  }
  await ctx.reply(text, keyboard);
}

async function answer(ctx, text) {
  if (ctx.answerCbQuery) {
    try { await ctx.answerCbQuery(text); } catch {}
  }
}

async function presentRoom(bot, room) {
  await roomEngine.broadcastRoom(bot, room.id);
}

function registerRoomHandlers(bot) {
  bot.hears('🎮 O‘yin boshlash', async (ctx) => openLobby(ctx));

  bot.action('room:back', async (ctx) => {
    await answer(ctx);
    await openLobby(ctx);
  });
  bot.action('room:menu', async (ctx) => {
    await answer(ctx);
    await show(ctx, '🎮 O‘YIN XONALARI\n\nQaysi xona turini tanlaysiz?', Markup.inlineKeyboard([
      [Markup.button.callback('🌍 Public xona', 'room:public')],
      [Markup.button.callback('🔒 Private xona', 'room:private')],
      [Markup.button.callback('🏠 Mening xonam', 'room:my')],
      [Markup.button.callback('🔙 Orqaga', 'room:back')],
    ]));
  });
  bot.action('room:public', async (ctx) => {
    await answer(ctx);
    const rooms = roomEngine.listPublicRooms();
    const buttons = rooms.slice(0, 15).map((room) => [Markup.button.callback(
      `🏠 #${room.room_code} · ${room.player_count}/${config.maximumPlayers}${room.status === 'countdown' ? ' ⏳' : ''}`,
      `room:join:${room.id}`,
    )]);
    buttons.push([Markup.button.callback('➕ Public xona yaratish', 'room:create:public')]);
    buttons.push([Markup.button.callback('🔙 Orqaga', 'room:menu')]);
    await show(ctx, rooms.length
      ? '🌍 PUBLIC XONALAR\n\nXonani tanlang yoki yangisini yarating.'
      : '🌍 Hozircha ochiq xona yo‘q. Birinchi bo‘lib xona yarating.', Markup.inlineKeyboard(buttons));
  });
  bot.action('room:private', async (ctx) => {
    await answer(ctx);
    await show(ctx, '🔒 PRIVATE XONA\n\nYangi yopiq xona yarating yoki mavjud xonaga kirish kodini yuboring.',
      Markup.inlineKeyboard([
        [Markup.button.callback('➕ Private xona yaratish', 'room:create:private')],
        [Markup.button.callback('🔑 Kod orqali kirish', 'room:joincode')],
        [Markup.button.callback('🔙 Orqaga', 'room:menu')],
      ]));
  });
  bot.action(/^room:create:(public|private)$/, async (ctx) => {
    await answer(ctx);
    try {
      ensureUser(ctx.from);
      const room = roomEngine.createRoom(ctx.from, ctx.match[1]);
      await presentRoom(bot, room);
    } catch (error) {
      await show(ctx, `⚠️ ${error.message}`, back);
    }
  });
  bot.action(/^room:join:(\d+)$/, async (ctx) => {
    await answer(ctx);
    try {
      const room = roomEngine.joinRoom(ctx.from, Number(ctx.match[1]), 'public');
      await presentRoom(bot, room);
    } catch (error) {
      await show(ctx, `⚠️ ${error.message}`, back);
    }
  });
  bot.action('room:joincode', async (ctx) => {
    await answer(ctx);
    await show(ctx, '🔑 Private xona kodini yuboring (5 ta harf yoki raqam).', back);
  });
  bot.hears(/^[A-HJ-NP-Z2-9]{5}$/i, async (ctx) => {
    try {
      const room = roomEngine.joinRoom(ctx.from, ctx.message.text.trim().toUpperCase(), 'private');
      await presentRoom(bot, room);
    } catch (error) {
      await ctx.reply(`⚠️ ${error.message}`);
    }
  });
  bot.action('room:my', async (ctx) => {
    await answer(ctx);
    const room = roomEngine.getRoomForUser(ctx.from.id);
    if (!room) return show(ctx, '🏠 Siz kutish xonasida emassiz.', back);
    await presentRoom(bot, room);
  });
  bot.action(/^room:ready:(\d+)$/, async (ctx) => {
    await answer(ctx, 'Tayyor holatingiz saqlandi.');
    try {
      const result = roomEngine.setReady(ctx.from.id, Number(ctx.match[1]));
      await roomEngine.broadcastRoom(bot, Number(ctx.match[1]), result);
    } catch (error) {
      await show(ctx, `⚠️ ${error.message}`, back);
    }
  });
  bot.action(/^room:leave:(\d+)$/, async (ctx) => {
    await answer(ctx, 'Xonadan chiqdingiz.');
    const roomId = Number(ctx.match[1]);
    const result = roomEngine.leaveRoom(ctx.from.id, roomId);
    try { await ctx.editMessageText('🚪 Siz xonadan chiqdingiz.'); } catch {}
    if (result.room) await roomEngine.broadcastRoom(bot, roomId);
    await ctx.reply('🎮 Yangi xona tanlash uchun tugmani bosing.', Markup.keyboard([
      ['🎮 O‘yin boshlash'],
      ['👤 Mening profilim', '💰 Kredit balansim'],
      ['📖 Yordam'],
    ]).resize());
  });
  return bot;
}

async function openLobby(ctx) {
  const room = ctx.from ? roomEngine.getRoomForUser(ctx.from.id) : undefined;
  const buttons = [
    [Markup.button.callback('🌍 Public xona', 'room:public')],
    [Markup.button.callback('🔒 Private xona', 'room:private')],
  ];
  if (room) buttons.push([Markup.button.callback('🏠 Mening xonam', 'room:my')]);
  await show(ctx, '🎄 YANGIYIL BUNKERI\n\n🌍 Public yoki 🔒 private xonani tanlang.', Markup.inlineKeyboard(buttons));
}

module.exports = { registerRoomHandlers, openLobby };
