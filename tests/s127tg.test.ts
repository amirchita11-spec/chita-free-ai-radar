import { test } from "node:test";
import assert from "node:assert/strict";
import type { Candidate } from "../src/ai/types.js";
import { emptyTgState, enqueue, runTelegram, postText, TG_MAX_PER_RUN, type TgHttp } from "../src/telegram/index.js";
import { UNCHECKED_REQ } from "../src/ai/details.js";

const card = (id: string, p: Partial<Candidate> = {}): Candidate => ({ item_id: id, title_fa: `آفر ${id}`, provider: "Acme", official_url: "https://acme.ai/x", what_you_get_fa: "۱۰ دلار", section: "main", offer_type: "app_or_site", category: "temporary_or_conditional", requirements: UNCHECKED_REQ, guide_fa: ["یک", "دو", "سه"], evidence: {}, first_seen: "2026-12-24", expires_at: null, ...p } as unknown as Candidate);
const ENV = { admin: "111", channel: "@chan" };
function fake(script: (method: string, body: Record<string, unknown>) => { status: number; json: Record<string, unknown> } | null) {
  const log: { method: string; body: Record<string, unknown> }[] = [];
  const http: TgHttp = async (method, body) => { log.push({ method, body }); const r = script(method, body); return (r ?? { status: 200, json: { ok: true, result: method === "getUpdates" ? [] : { message_id: log.length } } }) as never; };
  return { http, log };
}

test("س-۱۲۷ telegram: a post once; first to the manager with two buttons; warnings never", async () => {
  const st = emptyTgState();
  assert.equal(enqueue(st, [card("a"), card("w", { offer_type: "warning", section: "warning" }), card("g", { gate_missing: ["x"] })], "t"), 1);
  assert.equal(enqueue(st, [card("a")], "t"), 0, "once only");
  const f = fake(() => null);
  const r = await runTelegram(st, f.http, ENV);
  assert.equal(r.asked, 1); assert.equal(r.sent, 0, "nothing reaches the channel before approval");
  const m = f.log.find((x) => x.method === "sendMessage")!;
  assert.equal(m.body.chat_id, "111"); assert.match(JSON.stringify(m.body.reply_markup), /ok:a.*no:a/);
  assert.ok(!f.log.some((x) => x.body.chat_id === "@chan"));
});

test("س-۱۲۷ telegram: approval from the manager's chat only; at most 5 a run; the rest wait for the next run", async () => {
  const st = emptyTgState();
  enqueue(st, Array.from({ length: 7 }, (_, i) => card(`c${i}`)), "t");
  await runTelegram(st, fake(() => null).http, ENV);
  const presses = [...st.posts.map((p, i) => ({ update_id: i + 1, callback_query: { id: `q${i}`, data: `ok:${p.id}`, message: { chat: { id: 111 } } } })), { update_id: 99, callback_query: { id: "z", data: "no:c0", message: { chat: { id: 222 } } } }];
  const f = fake((m) => (m === "getUpdates" ? { status: 200, json: { ok: true, result: presses } } : null));
  const r = await runTelegram(st, f.http, ENV);
  assert.equal(r.approved, 7); assert.equal(r.sent, TG_MAX_PER_RUN); assert.equal(st.posts.filter((p) => p.status === "approved").length, 2);
  assert.equal(st.update_offset, 100);
  const r2 = await runTelegram(st, fake(() => null).http, ENV);
  assert.equal(r2.sent, 2, "unsent posts are not lost");
});

test("س-۱۲۷ telegram: temporary errors (network, 5xx, 429) retried later; permanent (400, 403) never, and the manager is told", async () => {
  const st = emptyTgState();
  enqueue(st, [card("t"), card("p")], "t");
  for (const p of st.posts) p.status = "approved";
  const f = fake((m, b) => (m === "sendMessage" && b.chat_id === "@chan" ? (String(b.text).includes("آفر t") ? { status: 502, json: { ok: false } } : { status: 403, json: { ok: false, description: "Forbidden" } }) : null));
  const r = await runTelegram(st, f.http, ENV);
  assert.equal(r.retry, 1); assert.equal(r.failed, 1);
  assert.equal(st.posts.find((p) => p.id === "t")!.status, "approved"); assert.equal(st.posts.find((p) => p.id === "p")!.status, "failed");
  assert.ok(f.log.some((x) => x.body.chat_id === "111" && String(x.body.text).includes("403")));
  const r2 = await runTelegram(st, fake(() => null).http, ENV);
  assert.equal(r2.sent, 1);
  const net: TgHttp = async () => { throw new Error("network"); };
  const st3 = emptyTgState(); enqueue(st3, [card("n")], "t"); st3.posts[0]!.status = "approved";
  assert.equal((await runTelegram(st3, net, ENV)).retry, 1);
});

test("س-۱۲۷ telegram: post text — Persian, only proven obstacles, trial warning, no formatting marks", () => {
  const t = postText(card("x", { offer_type: "plan", screen_label: "trial", title_fa: "پلن آزمایشی ۱۴ روزه" }));
  assert.match(t, /هشدار: بعد از دوره‌ی آزمایشی/); assert.doesNotMatch(t, /کارت بین‌المللی/); assert.doesNotMatch(t, /[*_`]/);
});
