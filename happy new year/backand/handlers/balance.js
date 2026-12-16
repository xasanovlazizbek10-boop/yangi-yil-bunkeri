const { ensureUser } = require('../database');

async function balance(ctx) {
  const user = await ensureUser(ctx.from);
  await ctx.reply(`💰 Kredit balansingiz: ${user.credits}`);
}

module.exports = { balance };
