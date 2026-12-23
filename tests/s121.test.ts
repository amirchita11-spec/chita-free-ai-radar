// س-۱۲۱ (manager, 2026-12-24 00:29): key details from code samples, kind and model-id rules, limited stock, «ناتمام»
// never passes the gate, the manual tests of 2 Dey 1405 with their label, «قابل آزمون نیست», claim route, lead metric.
import { test } from "node:test";
import assert from "node:assert/strict";
import { UNCHECKED_REQ } from "../src/ai/details.js";
import { applyDeep, applyManualTests, codeBlocks, gateMissing, isModelId, modelFitsOffer, modelIdOnPages, keyFromCode, manualTestDue, normalizeCard, reviewConsistency, routeInGuide, withGate, withReview, type ManualTest, type Page } from "../src/ai/depth.js";
import { renderCard32 } from "../src/output/card32.js";
import { applyCardRules } from "../src/output/cards.js";
import { leadReport, sourceLatency } from "../src/lead.js";
import type { Candidate } from "../src/ai/types.js";

const base = (p: Partial<Candidate>): Candidate => ({
  id: "c-x", item_id: "x", title_fa: "پیشنهاد", provider: "Acme", official_url: "https://acme.ai/offer", category: "temporary_or_conditional", domains: ["text"],
  what_you_get_fa: "۱۰ دلار اعتبار", expires_at: null, conditions_fa: [], activity_rule_fa: "نامعلوم", needs_vpn: "unknown", phone: "unknown", phone_country: null, card_needed: "unknown",
  steps_fa: [], status: "unverified", warning_level: "none", warning_text_fa: null, section: "main", screen_label: "free", multi_account_converted: false,
  evidence: { what_you_get_fa: "$10 credits" }, kind: "tool_app", access: ["web"], key_info: null, requirements: { ...UNCHECKED_REQ }, badge: "yellow", guide_fa: [], terms_url: null, terms_read: true,
  sources: ["tg-x"], first_seen: "Sun 2026-12-20 1:30 PM (UTC+03:30)", last_verified: null, ai: { screen: "", extract: "" }, ...p,
} as Candidate);
const page = (url: string, html: string): Page => ({ url, html, text: html.replace(/<[^>]+>/g, " "), rendered: false, role: "docs" });

test("س-۱۲۱: the API address and the model id come from the code samples of the official page (card 9)", () => {
  const html = `<p>Quick start</p><pre><code>from openai import OpenAI
client = OpenAI(base_url=&quot;https://api.acme.ai/v1&quot;, api_key=KEY)
r = client.chat.completions.create(model=&quot;fugu-max-v2.0&quot;, messages=[])</code></pre>`;
  assert.equal(codeBlocks(html).length, 1);
  const k = keyFromCode(base({ kind: "api_key", title_fa: "Fugu Max" }), [page("https://console.acme.ai/get-started", html)]);
  assert.equal(k.base_url?.v, "https://api.acme.ai/v1"); assert.equal(k.model?.v, "fugu-max-v2.0");
  // a curl call gives the address too; another site's address never counts
  assert.equal(keyFromCode(base({}), [page("https://acme.ai/docs", "<pre>curl https://api.acme.ai/v1/chat/completions -d '{\"model\": \"acme-1\"}'</pre>")]).base_url?.v, "https://api.acme.ai/v1");
  assert.equal(keyFromCode(base({}), [page("https://acme.ai/docs", "<pre>base_url=\"https://api.other.com/v1\"</pre>")]).base_url, undefined);
  const d = applyDeep(base({ kind: "api_key", access: ["api"], title_fa: "۱۰ دلار اعتبار Fugu Max" }), {}, [page("https://console.acme.ai/get-started", html)]);
  assert.equal(d.card.key_info?.base_url, "https://api.acme.ai/v1"); assert.equal(d.card.key_info?.model, "fugu-max-v2.0");
  assert.equal(normalizeCard(d.card).key_info?.base_url, "https://api.acme.ai/v1", "a code-sample address is backed by its line");
});

test("س-۱۲۱ fix 2: the model is the request id, never a display name; the address needs its official quote", () => {
  assert.ok(isModelId("deepseek-v4.1-flash-1214-free")); assert.ok(isModelId("fugu-max-v2.0"));
  assert.ok(!isModelId("DeepSeek V4.1 Flash")); assert.ok(!isModelId("Fugu Max v2")); assert.ok(!isModelId("custom/YOUR_MODEL_ID"));
  assert.deepEqual(modelIdOnPages("DeepSeek V4.1 Flash", [page("https://acme.ai/pricing", '{"models":["deepseek-v4.1-flash","deepseek-v4.1-flash-speed"]}')]), { v: "deepseek-v4.1-flash", url: "https://acme.ai/pricing" });
  assert.equal(modelFitsOffer("custom/glm-5.3-flash", base({ title_fa: "دسترسی رایگان به مدل DeepSeek V4.1 Flash" })), false);
  assert.equal(modelFitsOffer("deepseek-v4.1-flash", base({ title_fa: "دسترسی رایگان به مدل DeepSeek V4.1 Flash" })), true);
  assert.equal(modelIdOnPages("Fugu Max v2", [page("https://acme.ai/pricing", "fugu-max-v2.0")]), null);
  // a cloud card's code sample with a token never becomes key details or evidence
  assert.equal(applyDeep(base({ kind: "cloud_credit" }), {}, [page("https://acme.ai/docs", "<pre>new Client({ baseURL: 'https://api.acme.ai/v1', token: process.env.ACME_TOKEN })</pre>")]).card.key_info, null);
  const c = normalizeCard(base({ kind: "api_key", key_info: { where: "Console", base_url: "https://acme.ai/v1", model: "Acme Max v2", openai_compatible: "yes" }, evidence: { key_openai_compatible: "OpenAI-compatible" } }));
  assert.equal(c.key_info?.model, null); assert.equal(c.key_info?.base_url, null, "no quote on an official page: «بررسی نشده»");
  assert.equal(c.kind, "api_key", "an official OpenAI-compatible sign keeps the key card, which then fails the gate");
  assert.ok(gateMissing(withReview(c)).includes("نشانی اتصال"));
  assert.match(renderCard32(withGate(withReview(c)), applyCardRules(withGate(withReview(c)), { title: "", text: "", url: "" }, false).card!), /اسم نمایشی «Acme Max v2» شناسه‌ی درخواست نیست/);
});

test("س-۱۲۱ fix 1: credit spent only inside the app is «ابزار یا اپ», not «کلید» (card 3)", () => {
  const c = normalizeCard(base({ kind: "api_key", access: ["api"], key_info: { where: "Settings → Agents & models", base_url: null, model: null, openai_compatible: "unchecked" } }));
  assert.equal(c.kind, "tool_app"); assert.deepEqual(c.access, ["web"]); assert.equal(c.key_info, null); assert.ok(c.kind_note);
  // before the deep read the code does not decide
  assert.equal(normalizeCard(base({ kind: "api_key", terms_read: false })).kind, "api_key");
});

test("س-۱۲۱ fix 3: «همیشه رایگان» with limited stock becomes «موقت یا مشروط»; a «ناتمام» card never passes the gate", () => {
  const c = withReview(base({ category: "always_free", what_you_get_fa: "۳ کامپیوتر همیشه روشن. موجودی این پیشنهاد محدود است." }));
  assert.equal(c.category, "temporary_or_conditional"); assert.equal(c.category_note, "موجودی محدود");
  assert.ok(!(c.consistency_issues ?? []).some((x) => x.includes("همیشه رایگان")));
  const bad = { ...base({ requirements: { ...UNCHECKED_REQ, intl_card: "no" }, guide_fa: ["a", "b", "c"], evidence: { what_you_get_fa: "x", req_intl_card: "no card", req_src_intl_card: "terms", guide: "g" } }), consistency_issues: ["x"] } as Candidate;
  assert.ok(gateMissing(bad).includes("رفع «ناتمام»"));
});

test("س-۱۲۱ fix 4: a claim route the guide does not follow is «ناتمام»", () => {
  assert.ok(routeInGuide("only accounts signed in from the Sakana Code app", "Sakana Code را نصب کنید و وارد شوید"));
  assert.ok(!routeInGuide("only accounts signed in from the Sakana Code app", "به کنسول بروید و کلید بسازید"));
  const c = base({ guide_fa: ["به کنسول بروید", "کلید بسازید", "استفاده کنید"], info: { claim_route: { v: "فقط حسابی که از داخل برنامه‌ی Sakana Code وارد شود", src: "terms", quote: "q", url: "u" } } });
  assert.ok(reviewConsistency(c).issues.some((x) => x.includes("راه گرفتن اعتبار")));
});

test("س-۱۲۱ manual tests of 2 Dey 1405: label with the date, kind, optional step, info lines, «قابل آزمون نیست»", () => {
  const T: ManualTest[] = [
    { at: "2026-12-23", item_id: "h", field: "intl_card", v: "no" },
    { at: "2026-12-23", item_id: "h", field: "kind", v: "tool_app" },
    { at: "2026-12-23", item_id: "h", field: "guide_optional_step", v: "مخزن|github" },
    { at: "2026-12-23", item_id: "s", field: "vpn_works", v: "آمریکا کار کرد؛ فنلاند نه" },
    { at: "2026-12-23", item_id: "s", field: "base_url", v: "https://api.acme.ai/v1", note: "نمونه‌کد صفحه‌ی شروع" },
    { at: "2026-12-23", item_id: "k", field: "untestable", v: "فقط دانشجوی فعلی" },
  ];
  const h = withGate(withReview(applyManualTests(base({ item_id: "h", kind: "api_key", access: ["api"], guide_fa: ["یک", "دو", "مخزن را وصل کنید", "چهار"], evidence: { what_you_get_fa: "x", channel_card: "card needed" } }), T)));
  assert.equal(h.kind, "tool_app"); assert.equal(h.requirements?.intl_card, "no"); assert.equal(h.evidence?.channel_card, undefined, "never mixed with the channel's claim");
  assert.match(h.guide_fa![2]!, /\(اختیاری\)$/);
  const t = renderCard32(h, applyCardRules(h, { title: "", text: "", url: "" }, false).card!);
  assert.match(t, /کارت بین‌المللی: نه \(آزموده‌شده توسط ما، ۲ دی ۱۴۰۵\)/);
  assert.match(t, /آزموده شده: آزموده‌شده توسط ما، ۲ دی ۱۴۰۵/);
  assert.match(t, /• راه گرفتن اعتبار: بررسی نشده/); assert.match(t, /• منطقه‌های مسدود: بررسی نشده/);
  const s = withReview(applyManualTests(base({ item_id: "s", kind: "api_key", access: ["api"] }), T));
  assert.equal(s.key_info?.base_url, "https://api.acme.ai/v1", "our test backs the address");
  assert.match(renderCard32(s, applyCardRules(s, { title: "", text: "", url: "" }, false).card!), /فیلترشکن کدام کشور کار می‌کند: آمریکا کار کرد؛ فنلاند نه \(آزموده‌شده توسط ما، ۲ دی ۱۴۰۵\)/);
  const k = withGate(applyManualTests(base({ item_id: "k", kind: "student", searched: ["intl_card"] }), T));
  assert.equal(manualTestDue(k), false); assert.equal(k.manual_test, undefined);
  assert.ok(gateMissing(k).includes("کارت بین‌المللی: قابل آزمون نیست"));
  assert.match(renderCard32(k, applyCardRules(k, { title: "", text: "", url: "" }, false).card!), /برچسب: .*قابل آزمون نیست/);
});

test("س-۱۲۱ (ت): lead over the benchmark channels and per-source delay, from the raw items", () => {
  const rows = [
    { id: "1", source_id: "bench", published_at: "2026-12-22T12:32:00Z", collected_at: "2026-12-22T14:44:00Z", group_key: "fly.ai|fly.ai/xmas", provider: null },
    { id: "2", source_id: "cn", published_at: "2026-12-22T17:00:00Z", collected_at: "2026-12-22T17:10:00Z", group_key: "fly.ai|fly.ai", provider: null },
    { id: "3", source_id: "bench", published_at: "2026-12-19T18:42:00Z", collected_at: "2026-12-19T18:50:00Z", group_key: "hive.codes|hive.codes", provider: null },
    { id: "4", source_id: "cn", published_at: "2026-12-18T06:00:00Z", collected_at: "2026-12-18T06:30:00Z", group_key: "hive.codes|hive.codes/x", provider: null },
  ];
  const r = leadReport(rows, new Set(["bench"]));
  assert.equal(r.groups, 2); assert.equal(r.won, 1); assert.equal(r.pct, 50);
  const hive = r.detail.find((d) => d.domain === "hive.codes")!; assert.equal(hive.won, true); assert.equal(hive.lead_min, 36 * 60 + 12);
  const fly = r.detail.find((d) => d.domain === "fly.ai")!; assert.equal(fly.won, false); assert.equal(fly.ours_source, "cn");
  const lat = sourceLatency(rows); assert.equal(lat.find((x) => x.source_id === "bench")!.median_min, 70);
});

test("س-۱۲۱ fix 4: with a claim route, the guide that follows it wins the merge; the provider's own name does not count", async () => {
  const { mergeBetter } = await import("../src/ai/better.js");
  const route = { v: "فقط حسابی که از داخل برنامه‌ی Sakana Code وارد شود", src: "terms" as const, quote: "q", url: "u" };
  assert.ok(!routeInGuide(route.v, "به کنسول Sakana AI بروید", "Sakana AI"));
  const ev = { what_you_get_fa: "x", guide: "g" };
  const old = base({ provider: "Sakana AI", guide_fa: ["به کنسول Sakana AI بروید", "کلید بسازید", "استفاده کنید"], guide_official: true, evidence: ev, info: { claim_route: route } });
  const fresh = base({ provider: "Sakana AI", guide_fa: ["Sakana Code را نصب کنید", "از داخل برنامه وارد شوید", "اعتبار را در کنسول ببینید"], guide_official: true, evidence: ev });
  const m = mergeBetter(old, fresh);
  assert.match(m.guide_fa![0]!, /Sakana Code/); assert.equal(m.info?.claim_route?.v, route.v);
});
