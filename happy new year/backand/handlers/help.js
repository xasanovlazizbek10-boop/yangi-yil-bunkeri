const config = require('../config');

async function help(ctx) {
  await ctx.reply(
    `📖 YORDAM\n\n🎮 /start — Mini App’ni ochish tugmasi. Xona yaratish, qo‘shilish va READY holati Mini App ichida boshqariladi.\n👥 Xonada 4–12 o‘yinchi qatnashadi. To‘rt o‘yinchiga yetganda 30 soniyalik taymer boshlanadi.\n💳 O‘yinga kirish narxi: ${config.gameEntryCredits} kredit. Nol kredit bilan xonaga qo‘shilib bo‘lmaydi.\n👤 /profile — profilingiz va statistikangiz.\n💰 /balance — kredit miqdoringiz.\n\nBuyruqlar: /start, /profile, /balance, /help`,
  );
}

module.exports = { help };
