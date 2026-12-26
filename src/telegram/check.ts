// س-۱۳۹ (manager, 2026-12-27 01:49): one-time connection check of the publishing bot. It prints only yes/no answers,
// never a secret, an id or a name. It sends one short test message to the manager's chat only; it never posts to the
// channel and never reads the channel's posts (the publishing channel is never a source or an inspector).
type Tg = { ok: boolean; result?: Record<string, unknown>; error_code?: number };

const env = process.env;
const has = (k: string) => !!(env[k] ?? "").trim();
const present = { bot_token: has("TELEGRAM_BOT_TOKEN"), channel_id: has("TELEGRAM_CHANNEL_ID"), admin_chat_id: has("TELEGRAM_ADMIN_CHAT_ID") };
const out: Record<string, unknown> = { secrets: Object.fromEntries(Object.entries(present).map(([k, v]) => [k, v ? "هست" : "نیست"])) };

async function call(method: string, body: Record<string, unknown>): Promise<Tg> {
  try {
    const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN!.trim()}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
    return (await r.json()) as Tg;
  } catch { return { ok: false }; }
}

if (present.bot_token) {
  const me = await call("getMe", {});
  out.bot_answers = me.ok ? "جواب داد" : `جواب نداد${me.error_code ? ` (${me.error_code})` : ""}`;
  if (me.ok && present.admin_chat_id) {
    const sent = await call("sendMessage", { chat_id: env.TELEGRAM_ADMIN_CHAT_ID!.trim(), text: "آزمون اتصال رادار چیتا: ربات وصل است. (پیام آزمایشی، بدون کارت)", disable_notification: true });
    out.test_message_to_manager = sent.ok ? "رسید" : `نرسید${sent.error_code ? ` (${sent.error_code})` : ""}`;
  }
  if (me.ok && present.channel_id) {
    const m = await call("getChatMember", { chat_id: env.TELEGRAM_CHANNEL_ID!.trim(), user_id: me.result?.id });
    const st = String(m.result?.status ?? "");
    out.bot_in_channel = m.ok ? (st === "administrator" || st === "creator" ? "ادمین است" : `ادمین نیست (${st})`) : `جواب نداد${m.error_code ? ` (${m.error_code})` : ""}`;
    if (m.ok) out.can_post_messages = m.result?.can_post_messages === true || st === "creator" ? "بله" : "نه";
  }
}
out.channel_posted = "نه"; out.channel_read = "نه";
console.log(JSON.stringify(out));
