// س-۱۱۰ (manager, 2026-12-20): permanent tests for the evidence rule fix.
// 1) a number that is part of a model or tool name written in the post needs no quote;
// 2) an unbacked quantity asks for one more single extraction, then only that number is removed and the card goes on;
// 3) a card is rejected only when the offer itself has no verbatim quote.
import { test } from "node:test";
import assert from "node:assert/strict";
import { extractMany, extractOne, finishExtract } from "../src/ai/extract.js";
import { nameSpans, SEE_SOURCE_FA, stripUnbacked, unbackedQuantities } from "../src/ai/safety.js";
import type { Chain } from "../src/ai/chain.js";
import type { AiItem } from "../src/ai/types.js";
import type { ScreenOut } from "../src/ai/screen.js";

const item = (p: Partial<AiItem> & Pick<AiItem, "id" | "text">): AiItem => ({ source_id: "s", source_group: "dal", source_kind: "channel", url: "https://x.example.com/p", title: "", links: ["https://x.example.com/offer"], flags: [], provider: null, published_at: null, collected_at: "2026-12-20T09:00:00Z", ...p });
const S: ScreenOut = { id: "i", label: "free", fake_card: false, gmail_2fa: false, multi_account: false, relay_station: false, evidence: "x", drop: null, reason: "" } as ScreenOut;
const ctx = { stripParams: [], officialHosts: [], persianSource: false, now: new Date("2026-12-20T09:00:00Z") };

// The two failed cases of run 50552750262, kept as permanent samples.
const R06 = "سرویس Veltrix AI به هر کاربر ماهانه ۱۰۰ هزار توکن رایگان برای مدل Veltrix-2 Mini می‌ده. فقط ثبت‌نام با ایمیل، کارت بانکی لازم نیست.";
const F08 = "Jarvisai.to free relay for Codex. $300 on the dashboard after sign-up. Daily check-in gives 100 more credits.";

test("س-۱۱۰: R06 — the 2 in «Veltrix-2» is a version, not a quantity; the card is accepted on the first answer", () => {
  const r = finishExtract(item({ id: "R06", text: R06 }), S, { provider: "Veltrix AI", what_you_get_fa: "۱۰۰ هزار توکن رایگان در ماه برای مدل Veltrix-2 Mini", category: "monthly_credit", evidence: { what_you_get_fa: "ماهانه ۱۰۰ هزار توکن رایگان" } }, ctx, []);
  assert.ok(r.ok, r.ok ? "" : r.reason);
  if (r.ok) { assert.match(r.candidate.what_you_get_fa, /Veltrix-2 Mini/); assert.equal(r.candidate.numbers_removed, undefined); }
});

test("س-۱۱۰: F08 — a number from another sentence asks for one more extraction; then only that number goes, the card stays with its link", () => {
  const raw = { provider: "Jarvis", what_you_get_fa: "۳۰۰ دلار اعتبار و روزانه ۱۰۰ اعتبار بیشتر", category: "monthly_credit", official_url: "https://x.example.com/offer", evidence: { what_you_get_fa: "$300 on the dashboard after sign-up" } };
  const first = finishExtract(item({ id: "F08", text: F08 }), S, raw, ctx, ["https://x.example.com/offer"]);
  assert.ok(!first.ok && first.retry);
  const last = finishExtract(item({ id: "F08", text: F08 }), S, raw, ctx, ["https://x.example.com/offer"], { strip: true });
  assert.ok(last.ok);
  if (last.ok) {
    assert.match(last.candidate.what_you_get_fa, /۳۰۰ دلار/);
    assert.ok(last.candidate.what_you_get_fa.includes(SEE_SOURCE_FA));
    assert.doesNotMatch(last.candidate.what_you_get_fa, /۱۰۰/);
    assert.equal(last.candidate.official_url, "https://x.example.com/offer");
    assert.equal(last.candidate.numbers_removed, 1);
  }
});

test("س-۱۱۰: model and tool names with numbers need only the full name in the post", () => {
  const src = "Gemini 2.5 Flash gives 500 requests a day. GPT-4o mini and Llama 3.3 70B are free too. Qwen3-Coder 480B in preview. Claude 3 Opus not included.";
  const q = "Gemini 2.5 Flash gives 500 requests a day";
  assert.deepEqual(unbackedQuantities("۵۰۰ درخواست در روز برای Gemini 2.5 Flash", q, src), []);
  assert.deepEqual(unbackedQuantities("دسترسی رایگان به GPT-4o mini و Llama 3.3 70B", q, src), []);
  assert.deepEqual(unbackedQuantities("Qwen3-Coder 480B رایگان", q, src), []);
  assert.deepEqual(unbackedQuantities("Claude 3 Opus", q, src), []);
  assert.ok(nameSpans("مدل Llama 3.3 70B", src).length === 1);
});

test("س-۱۱۰: a name not written in the post gets no exemption; quantity numbers next to a name still need the quote", () => {
  const src = "Gemini 2.5 Flash gives 500 requests a day.";
  assert.deepEqual(unbackedQuantities("مدل Veltrix-9 رایگان", "free", src), ["9"]); // name not in the post
  assert.deepEqual(unbackedQuantities("Gemini 2.5 Flash 900 requests", "Gemini 2.5 Flash gives 500 requests a day", "Gemini 2.5 Flash 900 requests"), ["900"]);
  assert.deepEqual(unbackedQuantities("Gemini 2.5 Flash 10 requests", "x", "Gemini 2.5 Flash 10 requests"), ["10"]); // a unit follows → quantity
  assert.deepEqual(unbackedQuantities("۵۰ دلار اعتبار", "$5 credit", "$5 credit"), ["50"]);
});

test("س-۱۱۰: a made-up amount is removed, the rest of the card stays", () => {
  const src = "NovaAI gives every new account $5 free API credit, valid 30 days, no card.";
  const raw = { provider: "NovaAI", what_you_get_fa: "۵۰۰ دلار اعتبار رایگان API برای ۳۰ روز", category: "temporary_or_conditional", evidence: { what_you_get_fa: "$5 free API credit, valid 30 days" } };
  const r = finishExtract(item({ id: "E", text: src }), S, raw, ctx, [], { strip: true });
  assert.ok(r.ok);
  if (r.ok) { assert.doesNotMatch(r.candidate.what_you_get_fa, /۵۰۰/); assert.match(r.candidate.what_you_get_fa, /۳۰ روز/); assert.ok(r.candidate.what_you_get_fa.includes(SEE_SOURCE_FA)); }
  assert.equal(stripUnbacked("۵ دلار", "$5", "$5").removed, 0);
});

test("س-۱۱۰: a card is still rejected when the offer itself has no verbatim quote", () => {
  const r = finishExtract(item({ id: "N", text: "Nothing about any free offer here." }), S, { what_you_get_fa: "۱۰ دلار رایگان", evidence: { what_you_get_fa: "$10 free credit" } }, ctx, [], { strip: true });
  assert.ok(!r.ok && !r.retry);
});

/** A fake chain: returns the answers in order and counts requests (every request counts toward the daily cap). */
function fakeChain(answers: unknown[]): Chain & { n: number } {
  const c = { n: 0, async chat() { const a = answers[Math.min(c.n, answers.length - 1)]; c.n++; return { text: JSON.stringify(a), service: "fake", model: "m", tokens: 1 }; } };
  return c as unknown as Chain & { n: number };
}

test("س-۱۱۰: single mode — unbacked number → exactly one more single request → still unbacked → number removed, card kept", async () => {
  const bad = { provider: "Jarvis", what_you_get_fa: "۳۰۰ دلار و ۱۰۰ اعتبار روزانه", category: "monthly_credit", evidence: { what_you_get_fa: "$300 on the dashboard after sign-up" } };
  const ch = fakeChain([bad, bad, bad]);
  const r = await extractOne(ch, item({ id: "F08", text: F08 }), S, ctx);
  assert.equal(ch.n, 2);
  assert.ok(r.ok && r.candidate.numbers_removed === 1);
});

test("س-۱۱۰: single mode — the extra request fixes it → full card, nothing removed", async () => {
  const bad = { what_you_get_fa: "۳۰۰ دلار و ۱۰۰ اعتبار", category: "monthly_credit", evidence: { what_you_get_fa: "$300 on the dashboard" } };
  const good = { what_you_get_fa: "۳۰۰ دلار در داشبورد", category: "monthly_credit", evidence: { what_you_get_fa: "$300 on the dashboard" } };
  const ch = fakeChain([bad, good]);
  const r = await extractOne(ch, item({ id: "F08", text: F08 }), S, ctx);
  assert.equal(ch.n, 2);
  assert.ok(r.ok && r.candidate.numbers_removed === undefined && /۳۰۰/.test(r.candidate.what_you_get_fa));
});

test("س-۱۱۰: batch mode — an unbacked number in the batch answer → that post once on its own; the others keep the batch answer", async () => {
  const a = item({ id: "A", text: F08 }), b = item({ id: "B", text: R06 });
  const batch = [
    { id: "A", what_you_get_fa: "۳۰۰ دلار و ۱۰۰ اعتبار", category: "monthly_credit", evidence: { what_you_get_fa: "$300 on the dashboard" } },
    { id: "B", what_you_get_fa: "۱۰۰ هزار توکن برای Veltrix-2 Mini", category: "monthly_credit", evidence: { what_you_get_fa: "ماهانه ۱۰۰ هزار توکن رایگان" } },
  ];
  const single = { what_you_get_fa: "۳۰۰ دلار و ۱۰۰ اعتبار", category: "monthly_credit", evidence: { what_you_get_fa: "$300 on the dashboard" } };
  const ch = fakeChain([batch, single]);
  const out = await extractMany(ch, [{ item: a, s: S, ctx }, { item: b, s: S, ctx }]);
  assert.equal(ch.n, 2); // one batch request + one single request for A only
  assert.ok(out[0]!.ok && out[0]!.candidate.numbers_removed === 1);
  assert.ok(out[1]!.ok && out[1]!.candidate.numbers_removed === undefined);
});

test("س-۱۱۰: when the extra request cannot be made (daily stop), the earlier answer is kept with the number removed", async () => {
  const bad = { what_you_get_fa: "۳۰۰ دلار و ۱۰۰ اعتبار", category: "monthly_credit", evidence: { what_you_get_fa: "$300 on the dashboard" } };
  let n = 0;
  const ch = { async chat() { n++; if (n > 1) throw new Error("daily stop"); return { text: JSON.stringify(bad), service: "fake", model: "m", tokens: 1 }; } } as unknown as Chain;
  const r = await extractOne(ch, item({ id: "F08", text: F08 }), S, ctx);
  assert.ok(r.ok && r.candidate.numbers_removed === 1);
});
