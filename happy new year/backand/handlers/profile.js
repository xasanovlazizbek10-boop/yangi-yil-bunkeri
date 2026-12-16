const { ensureUser } = require('../database');

async function profile(ctx) {
  const user = await ensureUser(ctx.from);
  const username = user.username ? `@${user.username}` : 'Ko‘rsatilmagan';
  const date = new Date(user.registered_at).toLocaleDateString('uz-UZ', { timeZone: 'UTC' });
  await ctx.reply(
    `👤 PROFILIM\n\n🪪 Ism: ${user.first_name}\n🔹 Username: ${username}\n🆔 Telegram ID: ${user.telegram_id}\n💰 Kredit: ${user.credits}\n📅 Ro‘yxatdan o‘tgan: ${date}\n🎮 O‘ynagan o‘yinlar: ${user.games_played}\n🏆 G‘alabalar: ${user.wins}`,
  );
}

module.exports = { profile };
