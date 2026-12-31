// س-۱۲۷ (manager 2026-12-24, answer 88): phase 8, Telegram. Built and OFF. A new public card becomes a post once; every
// post goes first to the manager's private chat with the bot with two buttons (publish / do not publish); only an
// approved post goes to the channel. At most 5 channel posts a run; a temporary error (network, 5xx, 429) is tried again
// later, a permanent one (400, 403) never, and the manager gets a message about it; nothing unsent is lost between runs.
// Secrets come only from repository secrets: TELEGRAM_BOT_TOKEN, TELEGRAM_CHANNEL_ID, TELEGRAM_ADMIN_CHAT_ID.
import type { Candidate } from "../ai/types.js";
import { OFFER_TYPE_FA, isTrialPlan, AUTO_CHARGE_WARN_FA } from "../ai/offertype.js";
import { provenObstacles, faDay } from "../site/index.js";

export const TG_MAX_PER_RUN = 5;
export const TG_MAX_TRIES = 5;
export type PostStatus = "new" | "awaiting" | "approved" | "rejected" | "sent" | "failed";
export interface Post { id: string; text: string; status: PostStatus; tries: number; admin_msg?: number; error?: string; created_at: string; sent_at?: string }
export interface TgState { posts: Post[]; update_offset: number }
export const emptyTgState = (): TgState => ({ posts: [], update_offset: 0 });

export interface TgHttp { (method: string, body: Record<string, unknown>): Promise<{ status: number; json: { ok?: boolean; result?: unknown; description?: string; parameters?: { retry_after?: number } } }> }
export function realTgHttp(token: string): TgHttp {
  return async (method, body) => {
    const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
    let json = {}; try { json = await r.json(); } catch { /* not json */ }
    return { status: r.status, json };
  };
}

/** The post text (plain text, no formatting marks): what a channel reader needs, Persian, only proven obstacles. */
export function postText(c: Candidate): string {
  const ob = provenObstacles(c);
  const L = [`${c.offer_type ? `«${OFFER_TYPE_FA[c.offer_type]}» ` : ""}${c.title_fa}`, ""];
  if (c.what_you_get_fa) L.push(c.what_you_get_fa);
  if (c.expires_at) L.push(`تا ${faDay(c.expires_at)}`);
  if ((c.offer_type === "key" || c.offer_type === "gateway") && c.key_info?.base_url) L.push(`نشانی اتصال: ${c.key_info.base_url}`, ...(c.key_info.model ? [`مدل: ${c.key_info.model}`] : []));
  const need = [ob.card ? "کارت بین‌المللی لازم است" : "", ob.phone ? "شماره‌ی خارجی لازم است" : "", ob.vpn ? "از ایران فیلترشکن لازم است" : ""].filter(Boolean);
  if (need.length) L.push(need.join(" · "));
  if ((c.guide_fa ?? []).length) L.push("", "راهنما:", ...c.guide_fa!.map((s, i) => `${"۰۱۲۳۴۵۶۷۸۹"[i + 1] ?? i + 1}. ${s}`));
  if (isTrialPlan(c)) L.push("", `هشدار: ${AUTO_CHARGE_WARN_FA}`);
  if (c.official_url) L.push("", `صفحه‌ی رسمی: ${c.official_url}`);
  return L.join("\n").slice(0, 3900);
}

/** A new public card becomes a post once (by card id); warnings never go to Telegram. */
export function enqueue(st: TgState, cards: Candidate[], at: string): number {
  let n = 0;
  for (const c of cards) {
    if (c.offer_type === "warning" || c.section === "warning" || c.relay_credit || (c.gate_missing ?? []).length) continue;
    if (st.posts.some((p) => p.id === c.item_id)) continue;
    st.posts.push({ id: c.item_id, text: postText(c), status: "new", tries: 0, created_at: at }); n++;
  }
  return n;
}

const temporary = (s: number) => s === 0 || s === 429 || s >= 500;
type Env = { admin: string; channel: string };

async function call(http: TgHttp, method: string, body: Record<string, unknown>): Promise<{ ok: boolean; status: number; result?: unknown; error?: string; retryAfter?: number }> {
  try {
    const r = await http(method, body);
    if (r.status === 200 && r.json.ok) return { ok: true, status: 200, result: r.json.result };
    return { ok: false, status: r.status, error: r.json.description ?? `status ${r.status}`, retryAfter: r.json.parameters?.retry_after };
  } catch (e) { return { ok: false, status: 0, error: (e as Error).name || "network" }; }
}

/** One run: read the manager's button presses, send new posts to the manager for approval, send approved posts to the
 * channel (at most 5). Returns counts only. */
export async function runTelegram(st: TgState, http: TgHttp, env: Env, now = new Date()): Promise<{ asked: number; approved: number; rejected: number; sent: number; retry: number; failed: number }> {
  const out = { asked: 0, approved: 0, rejected: 0, sent: 0, retry: 0, failed: 0 };
  // 1. button presses from the manager's chat only
  const up = await call(http, "getUpdates", { offset: st.update_offset, timeout: 0, allowed_updates: ["callback_query"] });
  if (up.ok) {
    for (const u of (up.result as { update_id: number; callback_query?: { id: string; data?: string; from?: { id: number }; message?: { chat?: { id: number } } } }[]) ?? []) {
      st.update_offset = Math.max(st.update_offset, u.update_id + 1);
      const q = u.callback_query;
      if (!q || String(q.message?.chat?.id ?? q.from?.id) !== String(env.admin)) continue;
      const [act, id] = (q.data ?? "").split(":");
      const p = st.posts.find((x) => x.id === id && x.status === "awaiting");
      if (p && act === "ok") { p.status = "approved"; out.approved++; }
      if (p && act === "no") { p.status = "rejected"; out.rejected++; }
      await call(http, "answerCallbackQuery", { callback_query_id: q.id, text: p ? (act === "ok" ? "تأیید شد" : "منتشر نمی‌شود") : "قبلاً ثبت شده" });
    }
  }
  // 2. new posts to the manager, with the two buttons
  for (const p of st.posts.filter((x) => x.status === "new")) {
    const r = await call(http, "sendMessage", { chat_id: env.admin, text: `پیش‌نویس پست کانال:\n\n${p.text}`, disable_web_page_preview: true, reply_markup: { inline_keyboard: [[{ text: "منتشر شود", callback_data: `ok:${p.id}` }, { text: "منتشر نشود", callback_data: `no:${p.id}` }]] } });
    if (r.ok) { p.status = "awaiting"; p.admin_msg = (r.result as { message_id?: number })?.message_id; out.asked++; }
    else if (!temporary(r.status)) { p.status = "failed"; p.error = r.error; out.failed++; }
    else break; // the manager's chat is not reachable now: try again next run
  }
  // 3. approved posts to the channel, at most 5 a run
  let sent = 0;
  for (const p of st.posts.filter((x) => x.status === "approved")) {
    if (sent >= TG_MAX_PER_RUN) break;
    const r = await call(http, "sendMessage", { chat_id: env.channel, text: p.text, disable_web_page_preview: false });
    if (r.ok) { p.status = "sent"; p.sent_at = now.toISOString(); sent++; out.sent++; continue; }
    p.tries++;
    p.error = r.error;
    if (!temporary(r.status) || p.tries >= TG_MAX_TRIES) {
      p.status = "failed"; out.failed++;
      await call(http, "sendMessage", { chat_id: env.admin, text: `خطا در ارسال پست به کانال (${r.status}): ${r.error ?? ""}. این پست دوباره امتحان نمی‌شود.` });
    } else { out.retry++; if (r.status === 429) break; }
  }
  return out;
}
