export const CHANNELS = [
  { id: '@UKNOWN_LOOTERS',   title: 'UNKOWN LOOTERS', url: 'https://t.me/UKNOWN_LOOTERS' },
];

export const GROUP = {
  id: '@UKNOWN_LOOTERS',
  title: 'UNKOWN LOOTERS Group',
  url: 'https://t.me/UKNOWN_LOOTERS',
};

export async function isMember(ctx, id) {
  try {
    const m = await ctx.telegram.getChatMember(id, ctx.from.id);
    return ['creator','administrator','member','restricted'].includes(m.status);
  } catch { return false; }
}

export async function allJoined(ctx) {
  for (const c of CHANNELS) if (!(await isMember(ctx, c.id))) return false;
  if (!(await isMember(ctx, GROUP.id))) return false;
  return true;
}

export function joinKeyboard() {
  const rows = CHANNELS.map(c => [{ text: `📢 ${c.title}`, url: c.url }]);
  rows.push([{ text: `💬 ${GROUP.title}`, url: GROUP.url }]);
  rows.push([{ text: '✅ I Joined — Verify', callback_data: 'verify' }]);
  return { inline_keyboard: rows };
}
