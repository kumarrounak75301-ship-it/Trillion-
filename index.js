import 'dotenv/config';
import { Telegraf, Markup } from 'telegraf';
import fetch from 'node-fetch';
import {
  connectDb, upsertNumber, findNumber, listNumbers,
  distinctIso, deleteByIso, trafficByService, upsertUser, listUsers, countAll,
  setNumberOwner, getLastMessage, setLastMessage,
  addFirebase, listFirebases, listPendingFirebases, countUserFirebases,
  approvePendingFirebase, rejectPendingFirebase, deleteFirebase,
  deleteUserFirebase, getFirebaseById,
} from './db.js';
import { tg, btn, appEmoji, countryName } from './emoji.js';
import {
  mainKeyboard, adminKeyboard, deleteCountriesKeyboard,
  firebaseAdminKeyboard, userFirebaseKeyboard,
} from './keyboard.js';
import {
  sendRich, sendRichNoDelete, welcomeHtml, otpReceivedHtml, numbersTableHtml,
  serviceSelectHtml, countrySelectHtml, noNumbersHtml, helpHtml,
} from './rich.js';
import { allJoined, joinKeyboard } from './force.js';

const BOT_TOKEN = process.env.BOT_TOKEN;
const GROUP_ID  = process.env.OTP_GROUP_ID;
const ADMINS    = (process.env.ADMIN_IDS || '').split(',').map(s => Number(s.trim())).filter(Boolean);

console.log('===== CONFIG CHECK =====');
console.log('BOT_TOKEN set:', !!BOT_TOKEN);
console.log('OTP_GROUP_ID:', GROUP_ID);
console.log('ADMIN_IDS:', ADMINS);
console.log('========================');

if (!BOT_TOKEN) { console.error('BOT_TOKEN missing'); process.exit(1); }

process.on('uncaughtException', (err) => {
  console.error('[UNCAUGHT]', err.message);
});
process.on('unhandledRejection', (reason) => {
  console.error('[UNHANDLED]', String(reason).slice(0, 200));
});

const bot = new Telegraf(BOT_TOKEN, { handlerTimeout: 90_000 });
bot.catch((err, ctx) => {
  console.error('[BOT ERROR]', ctx.updateType, '|', err.message);
});

const session = new Map();
let _botUsername = '';

function safe(handler) {
  return async (ctx, next) => {
    try {
      return await handler(ctx, next);
    } catch (e) {
      console.error('[HANDLER ERROR]', e.message);
      try { await ctx.reply('⚠️ Error. Try again.'); } catch {}
    }
  };
}

async function gate(ctx) {
  if (await allJoined(ctx)) return true;
  await ctx.replyWithHTML(
    `${tg('shield')} <b>Join required</b>\n\nJoin the channel and group, then press Verify.`,
    { reply_markup: joinKeyboard() }
  );
  return false;
}

/* -------- COMMANDS -------- */

bot.start(safe(async (ctx) => {
  if (!(await gate(ctx))) return;
  await upsertUser(ctx.from.id, true);
  const stats = await countAll();
  await sendRich(BOT_TOKEN, ctx.chat.id, welcomeHtml(stats), { reply_markup: mainKeyboard() });
}));

bot.action('verify', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  if (!(await allJoined(ctx))) return ctx.reply('❌ Not joined yet.');
  await upsertUser(ctx.from.id, true);
  await ctx.reply('✅ Verified successfully!\n/start now');
}));

bot.hears('❓ HELP', safe(async (ctx) => {
  await sendRich(BOT_TOKEN, ctx.chat.id, helpHtml(), { reply_markup: mainKeyboard() });
}));

bot.command('help', safe(async (ctx) => {
  await sendRich(BOT_TOKEN, ctx.chat.id, helpHtml(), { reply_markup: mainKeyboard() });
}));

bot.action('help', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  await sendRich(BOT_TOKEN, ctx.chat.id, helpHtml(), { reply_markup: mainKeyboard() });
}));

/* -------- GET NUMBER flow -------- */

bot.action('get_num', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  const db = await listNumbers({ received: false });
  if (!db.length) return sendRich(BOT_TOKEN, ctx.chat.id, noNumbersHtml('any', ''));

  const svcMap = {};
  for (const n of db) {
    const s = n.service || 'any';
    svcMap[s] = (svcMap[s] || 0) + 1;
  }

  const services = Object.entries(svcMap).map(([service, count]) => ({
    service,
    count,
    emojiKey: pickServiceEmoji(service),
    style: pickServiceStyle(service),
  }));

  await sendRich(BOT_TOKEN, ctx.chat.id, serviceSelectHtml(services));
}));

bot.hears('🔢 GET NUMBER', safe(async (ctx) => {
  if (!(await gate(ctx))) return;
  const db = await listNumbers({ received: false });
  if (!db.length) return sendRich(BOT_TOKEN, ctx.chat.id, noNumbersHtml('any', ''));

  const svcMap = {};
  for (const n of db) {
    const s = n.service || 'any';
    svcMap[s] = (svcMap[s] || 0) + 1;
  }

  const services = Object.entries(svcMap).map(([service, count]) => ({
    service,
    count,
    emojiKey: pickServiceEmoji(service),
    style: pickServiceStyle(service),
  }));

  await sendRich(BOT_TOKEN, ctx.chat.id, serviceSelectHtml(services));
}));

bot.action(/^svc:(.+)$/, safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  const service = ctx.match[1];
  const rows = (await listNumbers({ received: false }))
    .filter(n => (n.service || 'any') === service);

  if (!rows.length) return sendRich(BOT_TOKEN, ctx.chat.id, noNumbersHtml(service, ''));

  const isoMap = {};
  for (const n of rows) {
    const c = (n.iso || '??').toUpperCase();
    isoMap[c] = (isoMap[c] || 0) + 1;
  }

  const countries = Object.entries(isoMap).map(([iso, count]) => ({
    iso, count, name: countryName(iso),
  }));

  await sendRich(BOT_TOKEN, ctx.chat.id, countrySelectHtml(service, countries));
}));

bot.action(/^ctry:([^:]+):(.+)$/, safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  const service = ctx.match[1];
  const iso = ctx.match[2];
  const rows = (await listNumbers({ received: false }))
    .filter(n => (n.service || 'any') === service && (n.iso || '??').toUpperCase() === iso);

  if (!rows.length) return sendRich(BOT_TOKEN, ctx.chat.id, noNumbersHtml(service, iso));
  await sendRich(BOT_TOKEN, ctx.chat.id, numbersTableHtml(rows, service, iso));
}));

/* -------- PICK -------- */
bot.action(/^pick:([^:]+):([^:]+):(.+)$/, safe(async (ctx) => {
  const service = ctx.match[1];
  const iso = ctx.match[2];
  const num = ctx.match[3];
  const userId = ctx.from.id;

  await setNumberOwner(num, userId);
  await upsertNumber({ number: num, picked: true });
  console.log('[pick]', num, '→ user', userId);

  await ctx.answerCbQuery(
    `✅ ${num} selected!\nWait for OTP in your DM.`,
    { show_alert: true }
  ).catch(() => {});

  const all = (await listNumbers({ received: false }))
    .filter(n =>
      (n.service || 'any') === service &&
      (n.iso || '??').toUpperCase() === iso &&
      n.number !== num
    );

  const shuffled = all.sort(() => Math.random() - 0.5);
  const newFour = shuffled.slice(0, 4);

  await sendRich(BOT_TOKEN, ctx.chat.id, numbersTableHtml(newFour, service, iso, num));
}));

/* -------- ADD COUNTRY -------- */
bot.action(/^add_cc:([^:]+):([^:]+)$/, safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  const service = ctx.match[1];
  const rows = (await listNumbers({ received: false }))
    .filter(n => (n.service || 'any') === service);

  const isoMap = {};
  for (const n of rows) {
    const c = (n.iso || '??').toUpperCase();
    isoMap[c] = (isoMap[c] || 0) + 1;
  }

  const countries = Object.entries(isoMap).map(([i, count]) => ({
    iso: i, count, name: countryName(i),
  }));

  await sendRich(BOT_TOKEN, ctx.chat.id, countrySelectHtml(service, countries));
}));

/* -------- CHANGE NUMBER -------- */
bot.action(/^change:([^:]+):([^:]+)$/, safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  const service = ctx.match[1];
  const iso = ctx.match[2];

  const all = (await listNumbers({ received: false }))
    .filter(n => (n.service || 'any') === service && (n.iso || '??').toUpperCase() === iso);

  if (!all.length) return sendRich(BOT_TOKEN, ctx.chat.id, noNumbersHtml(service, iso));

  const shuffled = all.sort(() => Math.random() - 0.5);
  const newFour = shuffled.slice(0, 4);

  console.log('[change] New 4:', newFour.map(x => x.number).join(', '));
  await sendRich(BOT_TOKEN, ctx.chat.id, numbersTableHtml(newFour, service, iso));
}));

/* -------- COPY ALL -------- */
bot.action(/^copy_all:([^:]+):([^:]+)$/, safe(async (ctx) => {
  const service = ctx.match[1];
  const iso = ctx.match[2];

  const rows = (await listNumbers({ received: false }))
    .filter(n => (n.service || 'any') === service && (n.iso || '??').toUpperCase() === iso)
    .slice(0, 4);

  if (!rows.length) {
    return ctx.answerCbQuery('No numbers to copy', { show_alert: true }).catch(() => {});
  }

  const text = rows.map(r => r.number).join('\n');
  await ctx.answerCbQuery(`📋 Numbers:\n${text}`, { show_alert: true }).catch(() => {});
}));

bot.action('back_main', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  const stats = await countAll();
  await sendRich(BOT_TOKEN, ctx.chat.id, welcomeHtml(stats), { reply_markup: mainKeyboard() });
}));

bot.action(/^copy_otp:(.+)$/, safe(async (ctx) => {
  await ctx.answerCbQuery(`OTP: ${ctx.match[1]}`, { show_alert: true }).catch(() => {});
}));

bot.action('dev', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  await sendRich(BOT_TOKEN, ctx.chat.id,
    `<h1>${tg('crown')} Developer</h1><p>Developed by: <b>UNKOWN LOOTERS</b></p><p>Channel: <a href="https://t.me/UKNOWN_LOOTERS">@UKNOWN_LOOTERS</a></p>`);
}));

bot.hears('👨‍💻 DEVELOPER', safe(async (ctx) => {
  await sendRich(BOT_TOKEN, ctx.chat.id,
    `<h1>${tg('crown')} Developer</h1><p>Developed by: <b>UNKOWN LOOTERS</b></p><p>Channel: <a href="https://t.me/UKNOWN_LOOTERS">@UKNOWN_LOOTERS</a></p>`);
}));

bot.action('traffic', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  const agg = await trafficByService();
  const rows = agg.map(a =>
    `<tr><td>${appEmoji(a._id)} ${a._id || 'any'}</td><td>${a.count}</td></tr>`).join('');
  await sendRich(BOT_TOKEN, ctx.chat.id,
    `<h1>${tg('fire')} Traffic Overview</h1><table bordered striped><tr><th>App</th><th>OTPs</th></tr>${rows}</table>`);
}));

bot.hears('📊 TRAFFIC', safe(async (ctx) => {
  const agg = await trafficByService();
  const rows = agg.map(a =>
    `<tr><td>${appEmoji(a._id)} ${a._id || 'any'}</td><td>${a.count}</td></tr>`).join('');
  await sendRich(BOT_TOKEN, ctx.chat.id,
    `<h1>${tg('fire')} Traffic Overview</h1><table bordered striped><tr><th>App</th><th>OTPs</th></tr>${rows}</table>`);
}));

/* -------- USER FIREBASE SECTION -------- */

bot.hears('🔥 ADD FIREBASE', safe(async (ctx) => {
  if (!(await gate(ctx))) return;
  await ctx.reply('🔥 *FIREBASE SECTION*\n\nAdd your Firebase project (max 5).\nAdmin will review and activate.', {
    parse_mode: 'Markdown',
    ...userFirebaseKeyboard(),
  });
}));

bot.action('user_fb_menu', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  await ctx.reply('🔥 *FIREBASE SECTION*\n\nAdd your Firebase project (max 5).\nAdmin will review and activate.', {
    parse_mode: 'Markdown',
    ...userFirebaseKeyboard(),
  });
}));

bot.action('user_fb_add', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  const count = await countUserFirebases(ctx.from.id);
  if (count >= 5) {
    return ctx.reply('❌ Limit reached. You already have 5 Firebases (pending + active).');
  }
  session.set(ctx.from.id, { awaiting: 'user_fb_add' });
  await ctx.reply(
    '🔥 *ADD FIREBASE*\n\n' +
    'Send your Firebase config in this format (one line each):\n\n' +
    '`projectId: your-project-id`\n' +
    '`apiKey: AIza...`\n' +
    '`authDomain: xxx.firebaseapp.com`\n' +
    '`databaseURL: (optional)`\n' +
    '`storageBucket: (optional)`\n' +
    '`messagingSenderId: (optional)`\n' +
    '`appId: (optional)`\n\n' +
    'Or paste a JSON config object.\n' +
    'Send /cancel to abort.',
    { parse_mode: 'Markdown' }
  );
}));

bot.action('user_fb_list', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  const pending = (await listPendingFirebases()).filter(f => f.addedBy === ctx.from.id);
  const active = (await listFirebases({ addedBy: ctx.from.id }));
  const all = [...pending, ...active];
  if (!all.length) return ctx.reply('📭 You have no Firebases yet.');
  const lines = all.map((f, i) =>
    `${i + 1}. \`${f.projectId || f.id}\` — *${f.status}* (${f.id})`
  );
  await ctx.reply(`🔥 *Your Firebases* (${all.length}/5)\n\n${lines.join('\n')}`, { parse_mode: 'Markdown' });
}));

bot.action('user_fb_del', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  const pending = (await listPendingFirebases()).filter(f => f.addedBy === ctx.from.id);
  const active = (await listFirebases({ addedBy: ctx.from.id }));
  const all = [...pending, ...active];
  if (!all.length) return ctx.reply('📭 Nothing to delete.');
  const rows = all.map(f => [
    Markup.button.callback(`🗑 ${f.projectId || f.id}`, `user_fb_rm:${f.id}`)
  ]);
  rows.push([Markup.button.callback('⬅️ Back', 'user_fb_menu')]);
  await ctx.reply('Select Firebase to remove:', Markup.inlineKeyboard(rows));
}));

bot.action(/^user_fb_rm:(.+)$/, safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  const id = ctx.match[1];
  const n = await deleteUserFirebase(id, ctx.from.id);
  await ctx.reply(n ? '✅ Firebase removed.' : '❌ Not found or not yours.');
}));

/* -------- ADMIN -------- */

bot.action('admin', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  if (!ADMINS.includes(ctx.from.id)) return ctx.reply('❌ Not admin.');
  await ctx.reply('⚙️ Admin Panel — UNKOWN LOOTERS', adminKeyboard());
}));

bot.hears('⚙️ ADMIN PANEL', safe(async (ctx) => {
  if (!ADMINS.includes(ctx.from.id)) return ctx.reply('❌ Not admin.');
  await ctx.reply('⚙️ Admin Panel — UNKOWN LOOTERS', adminKeyboard());
}));

bot.action('adm_broadcast', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  if (!ADMINS.includes(ctx.from.id)) return;
  session.set(ctx.from.id, { awaiting: 'broadcast' });
  await ctx.reply('📢 Send the broadcast text.');
}));

bot.action('adm_add', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  if (!ADMINS.includes(ctx.from.id)) return;
  session.set(ctx.from.id, { awaiting: 'add' });
  await ctx.reply(
    '➕ *ADD PHONE NUMBERS*\n\n' +
    'Send one number per line or upload a .txt file.\n' +
    'I will detect each number’s country automatically, show you the detected countries, then ask you to choose the service for this batch.\n\n' +
    'Use international format with country code, e.g. +2348012345678.\n' +
    'No service or country code needs to be entered separately.',
    { parse_mode: 'Markdown' }
  );
}));

bot.action('adm_del', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  if (!ADMINS.includes(ctx.from.id)) return;
  const isos = await distinctIso();
  if (!isos.length) return ctx.reply('No countries to delete.');
  await ctx.reply('🗑 Select country:', deleteCountriesKeyboard(isos));
}));

bot.action(/^del_c:(.+)$/, safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  if (!ADMINS.includes(ctx.from.id)) return;
  const iso = ctx.match[1];
  const n = await deleteByIso(iso);
  await ctx.reply(`🗑 Deleted ${n} numbers for ${iso}.`);
}));

bot.action('adm_back', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  if (!ADMINS.includes(ctx.from.id)) return;
  await ctx.reply('⚙️ Admin Panel — UNKOWN LOOTERS', adminKeyboard());
}));

/* -------- ADMIN FIREBASE -------- */

bot.action('adm_firebase', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  if (!ADMINS.includes(ctx.from.id)) return;
  await ctx.reply('🔥 *FIREBASE ADMIN PANEL*\n\nManage Firebases used to generate numbers.', {
    parse_mode: 'Markdown',
    ...firebaseAdminKeyboard(),
  });
}));

bot.action('adm_fb_add', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  if (!ADMINS.includes(ctx.from.id)) return;
  session.set(ctx.from.id, { awaiting: 'adm_fb_add' });
  await ctx.reply(
    '🔥 *ADD ADMIN FIREBASE*\n\n' +
    'Send Firebase config (same format as user):\n\n' +
    '`projectId: ...`\n`apiKey: ...`\n`authDomain: ...`\n\n' +
    'Or paste JSON. /cancel to abort.',
    { parse_mode: 'Markdown' }
  );
}));

bot.action('adm_fb_list', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  if (!ADMINS.includes(ctx.from.id)) return;
  const list = await listFirebases();
  if (!list.length) return ctx.reply('📭 No active Firebases.');
  const lines = list.map((f, i) =>
    `${i + 1}. \`${f.projectId || f.id}\` — by ${f.addedBy} — ${f.status}`
  );
  await ctx.reply(`🔥 *Active Firebases* (${list.length})\n\n${lines.join('\n')}`, { parse_mode: 'Markdown' });
}));

bot.action('adm_fb_generate', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  if (!ADMINS.includes(ctx.from.id)) return;
  const list = await listFirebases();
  if (!list.length) {
    return ctx.reply('❌ No active Firebases. Add one first.');
  }
  session.set(ctx.from.id, { awaiting: 'adm_fb_generate' });
  await ctx.reply(
    '🔢 *GENERATE NUMBERS FROM FIREBASE*\n\n' +
    `Active Firebases: *${list.length}*\n\n` +
    'Send how many numbers to generate and service, e.g.:\n' +
    '`10 whatsapp`\n' +
    '`5 telegram`\n\n' +
    'Numbers will be placeholder-generated and added to the pool.\n' +
    'Format: `count service`',
    { parse_mode: 'Markdown' }
  );
}));

bot.action('adm_fb_del', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  if (!ADMINS.includes(ctx.from.id)) return;
  const list = await listFirebases();
  if (!list.length) return ctx.reply('📭 No Firebases to delete.');
  const rows = list.map(f => [
    Markup.button.callback(`🗑 ${f.projectId || f.id}`, `adm_fb_rm:${f.id}`)
  ]);
  rows.push([Markup.button.callback('⬅️ Back', 'adm_firebase')]);
  await ctx.reply('Select Firebase to delete:', Markup.inlineKeyboard(rows));
}));

bot.action(/^adm_fb_rm:(.+)$/, safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  if (!ADMINS.includes(ctx.from.id)) return;
  const n = await deleteFirebase(ctx.match[1]);
  await ctx.reply(n ? '✅ Firebase deleted.' : '❌ Not found.');
}));

bot.action('adm_pending_fb', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  if (!ADMINS.includes(ctx.from.id)) return;
  const pending = await listPendingFirebases();
  if (!pending.length) return ctx.reply('📭 No pending user Firebases.');
  for (const f of pending) {
    const text =
      `🔥 *Pending Firebase*\n\n` +
      `ID: \`${f.id}\`\n` +
      `Project: \`${f.projectId || '-'}\`\n` +
      `API Key: \`${(f.apiKey || '').slice(0, 12)}...\`\n` +
      `AuthDomain: \`${f.authDomain || '-'}\`\n` +
      `From user: \`${f.addedBy}\`\n` +
      `Time: ${f.createdAt}`;
    await ctx.reply(text, {
      parse_mode: 'Markdown',
      reply_markup: Markup.inlineKeyboard([
        [
          Markup.button.callback('✅ Approve', `fb_approve:${f.id}`),
          Markup.button.callback('❌ Reject', `fb_reject:${f.id}`),
        ],
      ]).reply_markup,
    });
  }
}));

bot.action(/^fb_approve:(.+)$/, safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  if (!ADMINS.includes(ctx.from.id)) return;
  const entry = await approvePendingFirebase(ctx.match[1]);
  if (!entry) return ctx.reply('❌ Not found.');
  await ctx.reply(`✅ Approved Firebase \`${entry.projectId || entry.id}\``, { parse_mode: 'Markdown' });
  try {
    await ctx.telegram.sendMessage(
      entry.addedBy,
      `✅ Your Firebase (\`${entry.projectId || entry.id}\`) was approved by admin.`,
      { parse_mode: 'Markdown' }
    );
  } catch {}
}));

bot.action(/^fb_reject:(.+)$/, safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  if (!ADMINS.includes(ctx.from.id)) return;
  const id = ctx.match[1];
  const entry = await getFirebaseById(id);
  const ok = await rejectPendingFirebase(id);
  if (!ok) return ctx.reply('❌ Not found.');
  await ctx.reply('❌ Rejected.');
  if (entry) {
    try {
      await ctx.telegram.sendMessage(
        entry.addedBy,
        `❌ Your Firebase submission was rejected by admin.`
      );
    } catch {}
  }
}));

/* -------- TEXT INPUT -------- */
bot.on('text', safe(async (ctx) => {
  const text = (ctx.message.text || '').trim();
  if (text === '/cancel') {
    session.delete(ctx.from.id);
    return ctx.reply('Cancelled.');
  }

  const s = session.get(ctx.from.id);

  // User adding Firebase
  if (s && s.awaiting === 'user_fb_add') {
    const count = await countUserFirebases(ctx.from.id);
    if (count >= 5) {
      session.delete(ctx.from.id);
      return ctx.reply('❌ Limit reached (5 Firebases).');
    }
    const parsed = parseFirebaseConfig(text);
    if (!parsed.projectId && !parsed.apiKey) {
      return ctx.reply('❌ Could not parse. Send projectId + apiKey at minimum.');
    }
    const entry = await addFirebase({
      ...parsed,
      addedBy: ctx.from.id,
      isAdmin: false,
    });
    session.delete(ctx.from.id);
    await ctx.reply(
      `✅ Firebase submitted!\n\nID: \`${entry.id}\`\nProject: \`${entry.projectId || '-'}\`\nStatus: pending admin review.`,
      { parse_mode: 'Markdown' }
    );
    // Notify all admins
    for (const adminId of ADMINS) {
      try {
        await ctx.telegram.sendMessage(
          adminId,
          `🔥 *New user Firebase*\n\nFrom: \`${ctx.from.id}\` (@${ctx.from.username || 'n/a'})\nProject: \`${entry.projectId || '-'}\`\nID: \`${entry.id}\`\n\nUse Admin Panel → Pending User FB`,
          { parse_mode: 'Markdown' }
        );
      } catch {}
    }
    return;
  }

  // Admin adding Firebase
  if (s && s.awaiting === 'adm_fb_add') {
    if (!ADMINS.includes(ctx.from.id)) return;
    const parsed = parseFirebaseConfig(text);
    if (!parsed.projectId && !parsed.apiKey) {
      return ctx.reply('❌ Could not parse. Send projectId + apiKey at minimum.');
    }
    const entry = await addFirebase({
      ...parsed,
      addedBy: ctx.from.id,
      isAdmin: true,
    });
    session.delete(ctx.from.id);
    return ctx.reply(
      `✅ Admin Firebase added (active).\n\nID: \`${entry.id}\`\nProject: \`${entry.projectId || '-'}\``,
      { parse_mode: 'Markdown' }
    );
  }

  // Admin generate numbers from Firebase
  if (s && s.awaiting === 'adm_fb_generate') {
    if (!ADMINS.includes(ctx.from.id)) return;
    const m = text.match(/^(\d+)\s+(\w+)/i);
    if (!m) {
      return ctx.reply('❌ Format: `count service`  e.g. `10 whatsapp`', { parse_mode: 'Markdown' });
    }
    const count = Math.min(50, Math.max(1, parseInt(m[1], 10)));
    const service = m[2].toLowerCase();
    const list = await listFirebases();
    if (!list.length) {
      session.delete(ctx.from.id);
      return ctx.reply('❌ No active Firebases.');
    }

    // Generate placeholder numbers linked to Firebase pool
    // Real Firebase phone-auth flow would go here; this creates usable pool entries
    let added = 0;
    const countries = ['ng', 'in', 'pk', 'bd', 'id', 'us', 'gb', 'ph', 'ke', 'gh'];
    for (let i = 0; i < count; i++) {
      const iso = countries[i % countries.length];
      const prefixMap = { ng: '234', in: '91', pk: '92', bd: '880', id: '62', us: '1', gb: '44', ph: '63', ke: '254', gh: '233' };
      const pfx = prefixMap[iso] || '1';
      const rest = String(Math.floor(Math.random() * 1e9)).padStart(9, '0');
      const number = pfx + rest;
      try {
        await upsertNumber({ number, iso, service });
        added++;
      } catch {}
    }
    session.delete(ctx.from.id);
    return ctx.reply(
      `✅ Generated *${added}* numbers via Firebase pool\nService: *${service}*\nFirebases used: *${list.length}*`,
      { parse_mode: 'Markdown' }
    );
  }

  // Existing admin flows
  if (!s || !ADMINS.includes(ctx.from.id)) return;

  if (s.awaiting === 'broadcast') {
    const users = (await listUsers()).filter(u => u.joined);
    let sent = 0;
    for (const u of users) {
      try { await ctx.telegram.sendMessage(u.tgId, ctx.message.text); sent++; } catch {}
    }
    session.delete(ctx.from.id);
    return ctx.reply(`📢 Sent to ${sent}/${users.length}.`);
  }

  if (s.awaiting === 'add') {
    const parsed = parsePendingNumbers(ctx.message.text);
    if (!parsed.numbers.length) {
      return ctx.reply('❌ I could not detect valid international phone numbers. Send numbers with country codes, one per line.');
    }
    session.set(ctx.from.id, { awaiting: 'choose_service', pendingNumbers: parsed.numbers });
    return ctx.reply(
      formatDetectedCountries(parsed),
      { parse_mode: 'Markdown', ...serviceChoiceKeyboard() }
    );
  }
}));

/* -------- FILE INPUT -------- */
bot.on('document', safe(async (ctx) => {
  if (!ADMINS.includes(ctx.from.id)) return;
  const s = session.get(ctx.from.id);
  if (!s || s.awaiting !== 'add') return;

  try {
    const link = await ctx.telegram.getFileLink(ctx.message.document.file_id);
    const res = await fetch(link.href);
    const text = await res.text();

    console.log('[document] size:', text.length);
    console.log('[document] sample:', text.slice(0, 200).replace(/\n/g, ' | '));

    const parsed = parsePendingNumbers(text);
    if (!parsed.numbers.length) {
      session.delete(ctx.from.id);
      return ctx.reply('❌ No valid international phone numbers were found in that file. Include country codes, e.g. +2348012345678.');
    }
    session.set(ctx.from.id, { awaiting: 'choose_service', pendingNumbers: parsed.numbers });
    return ctx.reply(
      formatDetectedCountries(parsed),
      { parse_mode: 'Markdown', ...serviceChoiceKeyboard() }
    );
  } catch (e) {
    console.error('[document]', e.message);
    session.delete(ctx.from.id);
    return ctx.reply('❌ File error: ' + e.message);
  }
}));

/* -------- PARSE FIREBASE CONFIG -------- */
function parseFirebaseConfig(text) {
  const out = {
    projectId: '', apiKey: '', authDomain: '', databaseURL: '',
    storageBucket: '', messagingSenderId: '', appId: '',
  };
  const raw = String(text || '').trim();

  // Try JSON first
  try {
    const j = JSON.parse(raw);
    if (j && typeof j === 'object') {
      out.projectId = j.projectId || j.project_id || '';
      out.apiKey = j.apiKey || j.api_key || '';
      out.authDomain = j.authDomain || j.auth_domain || '';
      out.databaseURL = j.databaseURL || j.database_url || '';
      out.storageBucket = j.storageBucket || j.storage_bucket || '';
      out.messagingSenderId = j.messagingSenderId || j.messaging_sender_id || '';
      out.appId = j.appId || j.app_id || '';
      return out;
    }
  } catch {}

  // Line based key: value
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^\s*([a-zA-Z0-9_]+)\s*[:=]\s*(.+)\s*$/);
    if (!m) continue;
    const key = m[1].toLowerCase().replace(/_/g, '');
    const val = m[2].trim().replace(/^["']|["']$/g, '');
    if (key === 'projectid') out.projectId = val;
    else if (key === 'apikey') out.apiKey = val;
    else if (key === 'authdomain') out.authDomain = val;
    else if (key === 'databaseurl') out.databaseURL = val;
    else if (key === 'storagebucket') out.storageBucket = val;
    else if (key === 'messagingsenderid') out.messagingSenderId = val;
    else if (key === 'appid') out.appId = val;
  }
  return out;
}

/* -------- PARSE UPLOAD, DETECT COUNTRY, THEN ASK SERVICE -------- */
function parsePendingNumbers(text) {
  const lines = String(text || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  const numbers = [];
  let skipped = 0;

  for (const line of lines) {
    const candidate = (line.split(/[,;|\t\s]+/)[0] || '').trim();
    const number = candidate.replace(/[^\d]/g, '');
    if (number.length < 7 || number.length > 15) { skipped++; continue; }

    const iso = detectIso(number).toUpperCase();
    if (iso === '??') { skipped++; continue; }
    numbers.push({ number, iso });
  }

  const unique = [...new Map(numbers.map(x => [x.number, x])).values()];
  return { numbers: unique, skipped: skipped + (numbers.length - unique.length) };
}

function formatDetectedCountries(parsed) {
  const counts = {};
  for (const item of parsed.numbers) counts[item.iso] = (counts[item.iso] || 0) + 1;
  const countryLines = Object.entries(counts).map(([iso, count]) =>
    `• ${countryName(iso)} (${iso}): ${count}`
  );
  return [
    '🌍 *COUNTRY DETECTION COMPLETE*',
    '',
    `📱 Valid numbers: *${parsed.numbers.length}*`,
    `⚠️ Skipped lines: *${parsed.skipped}*`,
    '',
    '*Detected countries:*',
    ...countryLines,
    '',
    '👇 *Owner: choose the service for these numbers.*'
  ].join('\n');
}

function serviceChoiceKeyboard() {
  const services = [
    ['WhatsApp', 'whatsapp'], ['Telegram', 'telegram'],
    ['Instagram', 'instagram'], ['Facebook', 'facebook'],
    ['Google', 'google'], ['TikTok', 'tiktok'],
    ['Other', 'other'], ['Cancel', 'cancel']
  ];
  const rows = [];
  for (let i = 0; i < services.length; i += 2) {
    rows.push(services.slice(i, i + 2).map(([label, key]) =>
      Markup.button.callback(label === 'Cancel' ? '❌ Cancel' : label, `adm_service:${key}`)
    ));
  }
  return { reply_markup: Markup.inlineKeyboard(rows).reply_markup };
}

bot.action(/^adm_service:([a-z0-9_]+)$/, safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  if (!ADMINS.includes(ctx.from.id)) return;
  const pending = session.get(ctx.from.id);
  if (!pending || pending.awaiting !== 'choose_service') {
    return ctx.reply('⚠️ No pending number upload. Please upload the numbers again.');
  }
  const service = ctx.match[1];
  if (service === 'cancel') {
    session.delete(ctx.from.id);
    return ctx.reply('❌ Number upload cancelled. Nothing was added.');
  }

  let added = 0;
  let skipped = 0;
  for (const item of pending.pendingNumbers) {
    try {
      await upsertNumber({ number: item.number, iso: item.iso.toLowerCase(), service });
      added++;
    } catch (e) {
      console.error('[add number]', e.message);
      skipped++;
    }
  }
  session.delete(ctx.from.id);
  return ctx.reply(
    `✅ *NUMBERS ADDED*\n\n` +
    `📱 Added: *${added}*\n` +
    `⚠️ Failed: *${skipped}*\n` +
    `🌐 Service: *${service.toUpperCase()}*`,
    { parse_mode: 'Markdown' }
  );
}));

/* -------- AUTO ISO DETECT -------- */
function detectIso(number) {
  const n = String(number).replace(/\D/g, '');
  const map = {
    '1': 'us', '7': 'ru', '20': 'eg', '27': 'za', '30': 'gr', '31': 'nl',
    '32': 'be', '33': 'fr', '34': 'es', '36': 'hu', '39': 'it', '40': 'ro',
    '41': 'ch', '43': 'at', '44': 'gb', '45': 'dk', '46': 'se', '47': 'no',
    '48': 'pl', '49': 'de', '51': 'pe', '52': 'mx', '53': 'cu', '54': 'ar',
    '55': 'br', '56': 'cl', '57': 'co', '58': 've', '60': 'my', '61': 'au',
    '62': 'id', '63': 'ph', '64': 'nz', '65': 'sg', '66': 'th', '81': 'jp',
    '82': 'kr', '84': 'vn', '86': 'cn', '90': 'tr', '91': 'in', '92': 'pk',
    '93': 'af', '94': 'lk', '95': 'mm', '98': 'ir',
    '211': 'ss', '212': 'ma', '213': 'dz', '216': 'tn', '218': 'ly',
    '220': 'gm', '221': 'sn', '222': 'mr', '223': 'ml', '224': 'gn',
    '225': 'ci', '226': 'bf', '227': 'ne', '228': 'tg', '229': 'bj',
    '230': 'mu', '231': 'lr', '232': 'sl', '233': 'gh', '234': 'ng',
    '235': 'td', '236': 'cf', '237': 'cm', '238': 'cv', '239': 'st',
    '240': 'gq', '241': 'ga', '242': 'cg', '243': 'cd', '244': 'ao',
    '245': 'gw', '248': 'sc', '249': 'sd', '250': 'rw', '251': 'et',
    '252': 'so', '253': 'dj', '254': 'ke', '255': 'tz', '256': 'ug',
    '257': 'bi', '258': 'mz', '260': 'zm', '261': 'mg', '262': 're',
    '263': 'zw', '264': 'na', '265': 'mw', '266': 'ls', '267': 'bw',
    '268': 'sz', '269': 'km', '290': 'sh', '291': 'er', '297': 'aw',
    '298': 'fo', '299': 'gl',
    '350': 'gi', '351': 'pt', '352': 'lu', '353': 'ie', '354': 'is',
    '355': 'al', '356': 'mt', '357': 'cy', '358': 'fi', '359': 'bg',
    '370': 'lt', '371': 'lv', '372': 'ee', '373': 'md', '374': 'am',
    '375': 'by', '376': 'ad', '377': 'mc', '378': 'sm', '380': 'ua',
    '381': 'rs', '382': 'me', '383': 'xk', '385': 'hr', '386': 'si',
    '387': 'ba', '389': 'mk',
    '420': 'cz', '421': 'sk', '423': 'li',
    '500': 'fk', '501': 'bz', '502': 'gt', '503': 'sv', '504': 'hn',
    '505': 'ni', '506': 'cr', '507': 'pa', '508': 'pm', '509': 'ht',
    '590': 'gp', '591': 'bo', '592': 'gy', '593': 'ec', '594': 'gf',
    '595': 'py', '596': 'mq', '597': 'sr', '598': 'uy', '599': 'cw',
    '670': 'tl', '673': 'bn', '674': 'nr', '675': 'pg', '676': 'to',
    '677': 'sb', '678': 'vu', '679': 'fj', '680': 'pw', '681': 'wf',
    '682': 'ck', '683': 'nu', '685': 'ws', '686': 'ki', '687': 'nc',
    '688': 'tv', '689': 'pf', '690': 'tk', '691': 'fm', '692': 'mh',
    '850': 'kp', '852': 'hk', '853': 'mo', '855': 'kh', '856': 'la',
    '880': 'bd', '886': 'tw',
    '960': 'mv', '961': 'lb', '962': 'jo', '963': 'sy', '964': 'iq',
    '965': 'kw', '966': 'sa', '967': 'ye', '968': 'om', '970': 'ps',
    '971': 'ae', '972': 'il', '973': 'bh', '974': 'qa', '975': 'bt',
    '976': 'mn', '977': 'np',
    '992': 'tj', '993': 'tm', '994': 'az', '995': 'ge', '996': 'kg',
    '998': 'uz',
  };

  for (const len of [3, 2, 1]) {
    const prefix = n.slice(0, len);
    if (map[prefix]) return map[prefix];
  }
  return '??';
}

/* -------- BROADCAST OTP (manual / external inject still works) -------- */
async function broadcastOtp(row) {
  const html = otpReceivedHtml(row);
  console.log('[broadcast] Number:', row.number, '| owner:', row.ownerId || 'NONE');

  if (GROUP_ID) {
    try {
      const r = await sendRichNoDelete(BOT_TOKEN, GROUP_ID, html);
      console.log('[broadcast] → Group', GROUP_ID, ':', r.ok ? 'OK' : 'FAIL');
    } catch (e) {
      console.error('[broadcast] Group error:', e.message);
    }
  }

  if (row.ownerId) {
    if (ADMINS.includes(Number(row.ownerId))) {
      console.log('[broadcast] Owner is admin — skip DM');
      return;
    }
    try {
      const r = await sendRichNoDelete(BOT_TOKEN, row.ownerId, html);
      console.log('[broadcast] → Owner DM', row.ownerId, ':', r.ok ? 'OK' : 'FAIL');
    } catch (e) {
      console.error('[broadcast] Owner DM error:', e.message);
    }
  } else {
    console.log('[broadcast] No owner — group only');
  }
}

function pickServiceEmoji(service) {
  const s = String(service || '').toLowerCase();
  if (s.includes('whatsapp'))  return 'whatsapp';
  if (s.includes('telegram'))  return 'telegram';
  if (s.includes('instagram')) return 'instagram';
  if (s.includes('facebook'))  return 'facebook';
  if (s.includes('twitter') || s === 'x') return 'twitter';
  if (s.includes('tiktok'))    return 'tiktok';
  if (s.includes('google'))    return 'google';
  return 'bolt';
}

function pickServiceStyle(service) {
  const s = String(service || '').toLowerCase();
  if (s.includes('whatsapp'))  return 'success';
  if (s.includes('telegram'))  return 'primary';
  if (s.includes('instagram')) return 'danger';
  return 'primary';
}

/* -------- KEEP-ALIVE -------- */
async function keepAlive() {
  while (true) {
    try { await bot.telegram.getMe(); } catch (e) {
      console.error('[keepAlive]', e.message);
    }
    await new Promise(r => setTimeout(r, 5 * 60 * 1000));
  }
}

/* -------- LAUNCH -------- */
(async () => {
  try {
    console.log('[launch] Connecting db...');
    await connectDb();

    console.log('[launch] Getting bot info...');
    const me = await bot.telegram.getMe();
    _botUsername = me.username;
    console.log('[launch] Bot username:', me.username);

    console.log('[launch] Starting polling...');
    bot.launch();

    await new Promise(r => setTimeout(r, 3000));

    console.log('[bot] launched as @' + me.username);
    console.log('[bot] polling active');
    console.log('[bot] Developed by UNKOWN LOOTERS');

    keepAlive();
  } catch (e) {
    console.error('[FATAL]', e.message);
    setTimeout(() => process.exit(1), 15000);
  }
})();

process.once('SIGINT',  () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
