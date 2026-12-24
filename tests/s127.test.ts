import { test } from "node:test";
import assert from "node:assert/strict";
import type { Candidate } from "../src/ai/types.js";
import type { ReviewOffer } from "../src/ai/offers.js";
import { offerType, isTrialPlan, AUTO_CHARGE_WARN_FA } from "../src/ai/offertype.js";
import { pickForCompletion, completeTier } from "../src/ai/complete.js";
import { gateMissing, withGate, withReview } from "../src/ai/depth.js";
import { renderCard32 } from "../src/output/card32.js";
import { applyCardRules } from "../src/output/cards.js";
import { UNCHECKED_REQ } from "../src/ai/details.js";

const base = (p: Partial<Candidate>): Candidate => ({ item_id: "x", title_fa: "t", provider: "Acme", official_url: "https://acme.ai/pricing", what_you_get_fa: "۱۰ دلار", conditions_fa: [], section: "main", warning_level: "none",
  multi_account_converted: false, screen_label: "free", category: "temporary_or_conditional", kind: "tool_app", access: ["web"], requirements: UNCHECKED_REQ, badge: "yellow", first_seen: "2026-12-24", expires_at: null, sources: [], evidence: {}, ...p } as unknown as Candidate);

test("س-۱۲۷: offer type — key = one maker's models (server owner does not count), gateway = several makers on one key", () => {
  assert.equal(offerType(base({ kind: "api_key", provider: "Inferaft", title_fa: "دسترسی رایگان روزانه به مدل DeepSeek V4.1 Flash", key_info: { where: "Console", base_url: "https://inferaft.com/v1", model: "deepseek-v4.1-flash", openai_compatible: "yes" } })), "key");
  assert.equal(offerType(base({ kind: "api_key", title_fa: "کلید رایگان برای Llama، Qwen و DeepSeek با یک کلید" })), "gateway");
  assert.equal(offerType(base({ section: "warning", kind: "api_key" })), "warning");
  assert.equal(offerType(base({ kind: "tool_app", domains: ["image", "video"] })), "media");
  assert.equal(offerType(base({ kind: "cloud_credit", title_fa: "۳۰۰ دلار اعتبار ابری" })), "cloud_hosting");
  assert.equal(offerType(base({ kind: "student" })), "plan");
  assert.equal(offerType(base({ kind: "tool_app", title_fa: "اشتراک رایگان یک‌ماهه‌ی Plus" })), "plan");
  assert.equal(offerType(base({ kind: "tool_app", title_fa: "۱۰ دلار اعتبار در برنامه‌ی Sakana Code" })), "app_or_site");
  assert.equal(offerType(base({ kind: undefined as never, title_fa: "؟", what_you_get_fa: "؟", provider: "" })), null, "untyped stays untyped");
});

test("س-۱۲۷: card, VPN and phone lines are out of the gate; shown only when proven needed; trial plans carry the auto-charge warning", () => {
  const ok = base({ guide_fa: ["a", "b", "c"], guide_official: true, evidence: { what_you_get_fa: "$10", guide: "g" } });
  assert.deepEqual(gateMissing(ok), []);
  const t = renderCard32(withGate(withReview(ok)), applyCardRules(ok, { title: "", text: "", url: "" }, false).card!);
  assert.doesNotMatch(t, /کارت بین‌المللی|شماره‌ی خارجی|فقط کشورهای خاص|منطقه‌های مسدود|فیلترشکن کدام/);
  const need = base({ ...ok, sources: [], requirements: { ...UNCHECKED_REQ, intl_card: "yes", foreign_phone: "yes" }, evidence: { ...ok.evidence, req_intl_card: "A credit card is required", req_src_intl_card: "terms", req_foreign_phone: "a US phone number is required", req_src_foreign_phone: "terms" } });
  const tn = renderCard32(need, applyCardRules(need, { title: "", text: "", url: "" }, false).card!);
  assert.match(tn, /کارت بین‌المللی: بله/); assert.match(tn, /شماره‌ی خارجی: بله/);
  const trial = base({ kind: "student", screen_label: "trial", title_fa: "پلن آزمایشی ۱۴ روزه" });
  assert.equal(isTrialPlan(trial), true);
  assert.ok(renderCard32(trial, applyCardRules(trial, { title: "", text: "", url: "" }, false).card!).includes(AUTO_CHARGE_WARN_FA));
});

test("س-۱۲۷: completion queue order — one missing, then key/app/gateway (fresh and valuable first), then others, untyped, warning, ending within 7 days last", () => {
  const now = new Date("2026-12-24T12:00:00Z");
  const o = (id: string, p: Partial<Candidate>, extra: Partial<ReviewOffer> = {}): ReviewOffer => ({ key: { pk: id, names: [], nums: [], page: null }, card: base({ item_id: id, gate_missing: ["a", "b"], ...p }), copies: 0, sources: [], first_seen: "2026-12-20", last_seen: "2026-12-20", ...extra });
  const list = [
    o("warn", { section: "warning" }), o("media", { domains: ["image"] }), o("key-old", { kind: "api_key" }, { first_seen: "2026-12-01" }), o("key-new", { kind: "api_key" }, { first_seen: "2026-12-23" }),
    o("one", { kind: "student", gate_missing: ["a"] }), o("soon", { kind: "api_key", expires_at: "2026-12-26" }), o("done", { gate_missing: [] }),
    o("tried", { kind: "api_key", complete_tries: 2 }), o("expired", { kind: "api_key" }, { label: "تمام‌شده" }),
  ];
  assert.deepEqual(pickForCompletion(list, now).map((x) => x.card.item_id), ["key-new", "key-old", "one", "media", "warn", "soon"]);
  // very important: 5 sources lifts an offer ending soon back to its type's tier
  assert.equal(completeTier(o("soon5", { kind: "api_key", expires_at: "2026-12-26" }, { sources: ["a", "b", "c", "d", "e"] }), now, Infinity), 2.5);
});

test("س-۱۲۷: config — hourly searches 15 of 25; the queue 10 searches, 40 Gemini a day under 320", async () => {
  const { readFile } = await import("node:fs/promises");
  const c = JSON.parse(await readFile(new URL("../../config/ai-chain.json", import.meta.url), "utf8"));
  assert.equal(c.search_hourly_cap, 15);
  assert.deepEqual([c.complete.gemini_per_day, c.complete.gemini_under, c.complete.searches_per_day], [40, 320, 10]);
  assert.equal(c.search_hourly_cap + c.complete.searches_per_day, 25);
  assert.ok(c.review_only_hours >= 8760, "publication stays closed");
});

test("س-۱۲۷: the official link must be the company's own site (a deals site, forum or list never is)", async () => {
  const { officialHostFits } = await import("../src/ai/depth.js");
  assert.equal(officialHostFits({ provider: "Sakana AI", official_url: "https://sakana.ai/sakana-code" }), true);
  assert.equal(officialHostFits({ provider: "freellm.net", official_url: "https://freellm.net/docs" }), true);
  assert.equal(officialHostFits({ provider: "OpenAI", official_url: "https://chatgpt.com/plans" }), true);
  assert.equal(officialHostFits({ provider: "Anthropic", official_url: "https://academy.claude.com/x" }), true);
  assert.equal(officialHostFits({ provider: "TRAE", official_url: "https://www.xianrenbing.com/deal/1" }), false);
  assert.equal(officialHostFits({ provider: "Grok", official_url: "https://www.nodeseek.com/post-1" }), false);
  assert.equal(officialHostFits({ provider: "Acme", official_url: null }), false);
});

test("س-۱۲۷: a key whose API address is on another company's site does not pass the gate; site filters and feed", async () => {
  const { gateMissing } = await import("../src/ai/depth.js");
  const k = (base_url: string) => base({ kind: "api_key", provider: "freellm.net", official_url: "https://freellm.net/docs", guide_fa: ["a", "b", "c"], guide_official: true, evidence: { what_you_get_fa: "x", guide: "g" }, key_info: { where: "Console", base_url, model: "m-1", openai_compatible: "yes" } });
  assert.ok(gateMissing(k("https://proxy.otherbroker.com/v1")).includes("نشانی اتصال روی سایت دیگری است"));
  assert.ok(!gateMissing(k("https://api.freellm.net/v1")).includes("نشانی اتصال روی سایت دیگری است"));
  const { buildSite } = await import("../src/site/index.js");
  const cards = [withGate(base({ item_id: "a", kind: "tool_app", title_fa: "اعتبار در برنامه", domains: ["coding"] })), withGate(base({ item_id: "w", section: "warning", title_fa: "هشدار واسطه" })),
    withGate(base({ item_id: "c", kind: "cloud_credit", title_fa: "اعتبار ابری", requirements: { ...UNCHECKED_REQ, intl_card: "yes" }, evidence: { req_intl_card: "A credit card is required", req_src_intl_card: "terms" } }))];
  const f = buildSite(cards, new Date("2026-12-24T17:00:00Z"));
  assert.match(f["theme.css"]!, /--main:/); assert.match(f["index.html"]!, /var\(--main\)/);
  assert.match(f["index.html"]!, /آفرهای کارت‌دار را نشان نده/); assert.match(f["index.html"]!, /آفرهای فیلترشکن‌دار را نشان نده/); assert.match(f["index.html"]!, /آفرهای شماره‌ی خارجی‌دار را نشان نده/);
  assert.match(f["index.html"]!, /data-type="cloud_hosting"[^>]*data-card="1"/);
  assert.match(f["index.html"]!, /<html lang="fa" dir="rtl">/);
  const feed = JSON.parse(f["data.json"]!); assert.equal(feed.count, 2, "warnings stay out of the feed"); assert.match(feed.updated_at, /^2026-12-24T/);
});
