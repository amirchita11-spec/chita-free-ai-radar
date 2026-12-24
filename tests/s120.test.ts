// س-۱۲۰ (manager, 2026-12-23 19:07): «only better» merge, provisional cards of the third service, three more reviewer
// checks, the manual-test list, stored deep reads (Q78), the data-branch leak check (Q79) and the search-key check (Q77).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UNCHECKED_REQ } from "../src/ai/details.js";
import { foldBetter, isPersianText, mergeBetter } from "../src/ai/better.js";
import { apiAddressShape, applyDeep, applyManualTests, gateMissing, manualValue, reviewConsistency, withGate, withReview, type Page } from "../src/ai/depth.js";
import { markProvisional, runBusy } from "../src/ai/index.js";
import { OfferIndex } from "../src/ai/offers.js";
import { pickStoredForDepth } from "../src/radar.js";
import { renderCard32 } from "../src/output/card32.js";
import { applyCardRules } from "../src/output/cards.js";
import { scanDir } from "../src/leakcheck.js";
import { parseSensitive } from "../src/lib/sensitive.js";
import { checkSearchKeys } from "../src/ai/searchcheck.js";
import type { AiItem, Candidate } from "../src/ai/types.js";
import type { CallAudit } from "../src/ai/chain.js";

const NOW = new Date("Wed 2026-12-23 7:30 PM (UTC+03:30)");
const base = (p: Partial<Candidate>): Candidate => ({
  id: "c-x", item_id: "x", title_fa: "پیشنهاد", provider: "Acme", official_url: "https://acme.ai/offer", category: "temporary_or_conditional", domains: ["text"],
  what_you_get_fa: "۱۰ دلار اعتبار", expires_at: null, conditions_fa: [], activity_rule_fa: "نامعلوم", needs_vpn: "unknown", phone: "unknown", phone_country: null, card_needed: "unknown",
  steps_fa: [], status: "unverified", warning_level: "none", warning_text_fa: null, section: "main", screen_label: "free", multi_account_converted: false,
  evidence: { what_you_get_fa: "$10 credits" }, kind: "tool_app", access: ["web"], key_info: null, requirements: { ...UNCHECKED_REQ }, badge: "yellow", guide_fa: [], terms_url: null, terms_read: false,
  sources: ["tg-x"], first_seen: "2026-12-20T10:00:00.000Z", last_verified: null, ai: { screen: "", extract: "gemini/gemini-3.1-flash-lite (batch 3)" }, ...p,
} as Candidate);
const GUIDE = ["به سایت بروید.", "ثبت‌نام کنید.", "کلید را بسازید."];
// a card that passed the gate yesterday (sample card 6, Inferaft)
const passed = base({
  item_id: "c6", provider: "Inferaft", kind: "api_key", access: ["api"], official_url: "https://inferaft.com/pricing", what_you_get_fa: "۵ میلیون توکن رایگان روزانه برای DeepSeek V4.1 Flash",
  requirements: { ...UNCHECKED_REQ, intl_card: "no" }, key_info: { where: "Console", base_url: "https://inferaft.com/v1", model: "DeepSeek V4.1 Flash", openai_compatible: "yes" },
  guide_fa: GUIDE, guide_official: true, terms_read: true, terms_url: "https://inferaft.com/faq",
  evidence: { what_you_get_fa: "5M tokens a day", req_intl_card: "without a plan or a card.", req_src_intl_card: "terms", req_url_intl_card: "https://inferaft.com/pricing", guide: "Sign up with Google, open the console and create a key.", key_base_url: "https://inferaft.com/v1", key_url_base_url: "https://inferaft.com/docs", key_where: "Console", key_url_where: "https://inferaft.com/docs" },
});

test("fix 1: a field with an official quote is replaced only by a newer official quote; the gate never falls back", () => {
  assert.deepEqual(gateMissing(passed), []);
  // today's worse build of card 6: no guide, a pricing page as the API address, English text, no card line
  const worse = base({ ...passed, guide_fa: [], guide_official: false, what_you_get_fa: "Free until March 30, 2027: 5M tokens a day", key_info: { where: "Console", base_url: "https://inferaft.com/pricing", model: "DeepSeek V4.1 Flash", openai_compatible: "yes" }, requirements: { ...UNCHECKED_REQ }, evidence: { what_you_get_fa: "Free until March 30, 2027: 5M tokens a day" } });
  const m = mergeBetter(passed, worse);
  assert.deepEqual(m.guide_fa, GUIDE, "the official guide of the earlier build comes back");
  assert.equal(m.key_info!.base_url, "https://inferaft.com/v1");
  assert.equal(m.requirements!.intl_card, "no");
  assert.ok(isPersianText(m.what_you_get_fa), "the Persian text stays");
  assert.deepEqual(gateMissing(m), [], "a card that passed the gate stays past it");
  // a newer official quote does replace the earlier one
  const newer = base({ ...passed, requirements: { ...UNCHECKED_REQ, intl_card: "yes" }, evidence: { ...passed.evidence, req_intl_card: "A credit card is required to get the free tokens.", req_src_intl_card: "terms", req_url_intl_card: "https://inferaft.com/terms" } });
  const n = mergeBetter(passed, newer);
  assert.equal(n.requirements!.intl_card, "yes"); assert.equal(n.evidence.req_url_intl_card, "https://inferaft.com/terms"); assert.equal(n.badge, "red");
  // a post quote never replaces an official one
  const post = base({ ...passed, requirements: { ...UNCHECKED_REQ, intl_card: "yes" }, evidence: { ...passed.evidence, req_intl_card: "needs a credit card", req_src_intl_card: "post" } });
  assert.equal(mergeBetter(passed, post).requirements!.intl_card, "no");
});

test("fix 1: an item with no card this time keeps its best earlier card (cards 3 and 8); folding keeps each best field", () => {
  const y1 = base({ item_id: "c3", provider: "Hive", what_you_get_fa: "۲۰ دلار کردیت رایگان", evidence: { what_you_get_fa: "$20 free credits" } });
  const y2 = base({ item_id: "c3", provider: "Hive", what_you_get_fa: "۲۰ دلار کردیت رایگان", guide_fa: GUIDE, guide_official: true, terms_read: true, evidence: { what_you_get_fa: "$20 free credits", guide: "Sign in with GitHub" } });
  const f = foldBetter([y1, y2])!;
  assert.deepEqual(f.guide_fa, GUIDE); assert.equal(f.terms_read, true);
  // a later build without the guide does not erase it
  assert.deepEqual(mergeBetter(f, base({ item_id: "c3", provider: "Hive", what_you_get_fa: "۲۰ دلار کردیت رایگان", evidence: { what_you_get_fa: "$20 free credits" } })).guide_fa, GUIDE);
  // the hourly store merges the same way (never replaced by a worse copy)
  const ix = new OfferIndex();
  ix.add(passed, NOW.toISOString(), NOW);
  ix.add(base({ ...passed, guide_fa: [], guide_official: false, evidence: { what_you_get_fa: "5M tokens a day" } }), NOW.toISOString(), NOW);
  assert.equal(ix.offers.length, 1); assert.deepEqual(ix.offers[0]!.card.guide_fa, GUIDE); assert.equal(ix.offers[0]!.copies, 1);
});

test("fix 1 + 3: kind or access changed between two builds without new official evidence keeps the earlier one and is flagged (card 4)", () => {
  const tool = base({ item_id: "c4", provider: "Krea", kind: "tool_app", access: ["web"], what_you_get_fa: "۱۰ نسل رایگان برای Kling 4.5 Preview" });
  const asKey = base({ item_id: "c4", provider: "Krea", kind: "api_key", access: ["api"], what_you_get_fa: "۱۰ نسل رایگان برای Kling 4.5 Preview" });
  const m = withReview(mergeBetter(tool, asKey));
  assert.equal(m.kind, "tool_app"); assert.deepEqual(m.access, ["web"]);
  assert.ok(m.consistency_issues!.some((x) => x.includes("بدون شاهد تازه")));
  // with a new official quote (a key address read on the official docs) the change is taken
  const withProof = base({ ...asKey, key_info: { where: "API keys page", base_url: "https://api.krea.ai/v1", model: null, openai_compatible: "unchecked" }, evidence: { ...asKey.evidence, key_base_url: "https://api.krea.ai/v1", key_url_base_url: "https://docs.krea.ai/api" } });
  const t = mergeBetter(tool, withProof);
  assert.equal(t.kind, "api_key"); assert.equal(t.drift, undefined);
});

test("fix 3: the reviewer catches a pricing/FAQ/front page as the API address, and «what you get» that is not Persian", () => {
  assert.equal(apiAddressShape("https://inferaft.com/pricing"), false);
  assert.equal(apiAddressShape("https://inferaft.com/faq"), false);
  assert.equal(apiAddressShape("https://inferaft.com/"), false);
  assert.equal(apiAddressShape("https://inferaft.com/v1"), true);
  assert.equal(apiAddressShape("https://api.openai.com/v1"), true);
  assert.equal(apiAddressShape("https://generativelanguage.googleapis.com/v1beta/openai"), true);
  assert.equal(apiAddressShape("https://openrouter.ai/api/v1"), true);
  const c6 = base({ kind: "api_key", what_you_get_fa: "Free until March 30, 2027: 5M tokens a day on DeepSeek V4.1 Flash, without a plan or a card", key_info: { where: "Console", base_url: "https://inferaft.com/pricing", model: "DeepSeek V4.1 Flash", openai_compatible: "yes" } });
  const r = reviewConsistency(c6);
  assert.ok(r.issues.some((x) => x.includes("نه نشانی واقعی اتصال")));
  assert.ok(r.issues.includes("متن «چه می‌گیری» فارسی نیست"));
  assert.ok(!reviewConsistency(base({ what_you_get_fa: "۵ میلیون توکن رایگان روزانه برای DeepSeek V4.1 Flash" })).issues.includes("متن «چه می‌گیری» فارسی نیست"));
  // the deep read never fills the API address with a page that is not one, and gives the card Persian text
  const pages: Page[] = [{ url: "https://inferaft.com/pricing", html: "", text: "Free until March 30, 2027: 5M tokens a day. See https://inferaft.com/pricing", rendered: false, role: "pricing" }];
  const a = applyDeep(base({ kind: "api_key", what_you_get_fa: "Free until March 30, 2027: 5M tokens a day", key_info: null }), { what_you_get: { evidence: "Free until March 30, 2027: 5M tokens a day", url: "https://inferaft.com/pricing" }, what_you_get_fa: "تا ۳۰ مارس ۲۰۲۷ روزانه ۵ میلیون توکن رایگان", key: { base_url: { v: "https://inferaft.com/pricing", evidence: "https://inferaft.com/pricing", url: "https://inferaft.com/pricing" } } }, pages);
  assert.equal(a.card.key_info!.base_url, null);
  assert.ok(isPersianText(a.card.what_you_get_fa));
});

test("fix 2: a card from the third service is «موقت» and goes back to the queue (twice at most); Gemini's card is not", () => {
  const item = { id: "i1", text: "", title: "" } as unknown as AiItem;
  const c = base({ ai: { screen: "", extract: "groq/openai/gpt-oss-20b" } });
  assert.equal(markProvisional(c, item, { label: "free" }, "gemini"), true); assert.equal(c.provisional, true); assert.equal(item.provisional_rebuild, 1);
  assert.equal(markProvisional(base({ ai: { screen: "", extract: "main/x" } }), item, {}, "gemini"), true);
  assert.equal(markProvisional(base({ ai: { screen: "", extract: "main/x" } }), item, {}, "gemini"), false, "after two rebuilds it stays as it is");
  const g = base({ ai: { screen: "", extract: "gemini/gemini-3.1-flash-lite (batch 3)" } });
  assert.equal(markProvisional(g, item, {}, "gemini"), false); assert.equal(g.provisional, undefined); assert.equal(item.provisional_rebuild, undefined);
  // the next Gemini build wins over the provisional text at the same level
  const prov = base({ provisional: true, what_you_get_fa: "۱۰ دلار اعتبار", evidence: { what_you_get_fa: "$10 credits" } });
  const gem = base({ what_you_get_fa: "۱۰ دلار اعتبار برای ایجنت", evidence: { what_you_get_fa: "$10 credits for the agent" } });
  const m = mergeBetter(prov, gem);
  assert.equal(m.what_you_get_fa, "۱۰ دلار اعتبار برای ایجنت"); assert.equal(m.provisional, undefined);
  const t = renderCard32(prov, applyCardRules(prov, { title: "", text: "", url: "" }, false).card!);
  assert.match(t, /برچسب: .*موقت/);
  assert.equal(runBusy([{ stage: "extract", service: "gemini", status: "timeout", outcome: "error" } as unknown as CallAudit]), true);
  assert.equal(runBusy([{ stage: "extract", service: "gemini", status: 200, outcome: "answer" } as unknown as CallAudit]), false);
});

test("fix 4: an unknown card line after the deep read and the search goes to «آزمون دستی»; our test result fills it with the label and date", () => {
  const c = withGate(base({ kind: "api_key", terms_read: true, searched: ["intl_card"] }));
  assert.equal(c.manual_test, true);
  // س-۱۲۷: still a manual-test candidate, but no longer in the gate
  assert.ok(!(c.gate_missing ?? []).some((x) => x.includes("کارت بین‌المللی")));
  assert.equal(withGate(base({ terms_read: true })).manual_test, undefined, "no search run yet: not in the list");
  const tested = withGate(applyManualTests(c, [{ at: "2026-12-24T08:00:00.000Z", item_id: "x", field: "intl_card", v: "no", note: "signed up with a Gmail account, no card asked" }]));
  assert.equal(tested.requirements!.intl_card, "no"); assert.equal(tested.manual_test, undefined); assert.equal(tested.tested, true);
  assert.ok(!(tested.gate_missing ?? []).some((x) => x.includes("کارت بین‌المللی")));
  const t = renderCard32(tested, applyCardRules(tested, { title: "", text: "", url: "" }, false).card!);
  assert.match(t, /آزموده شده: آزموده‌شده توسط ما، ۳ دی ۱۴۰۵/); assert.doesNotMatch(t, /کارت بین‌المللی/, "a «no» is not an obstacle: not shown");
  const need = withGate(applyManualTests(c, [{ at: "Thu 2026-12-24 11:30 AM (UTC+03:30)", item_id: "x", field: "intl_card", v: "yes" }]));
  assert.match(renderCard32(need, applyCardRules(need, { title: "", text: "", url: "" }, false).card!), /کارت بین‌المللی: بله \(آزموده‌شده توسط ما، ۳ دی ۱۴۰۵\)/);
  // value order: a key card with dollars above a course; a red badge below
  assert.ok(manualValue(base({ kind: "api_key", what_you_get_fa: "۲۰ دلار اعتبار $20" })) > manualValue(base({ kind: "course" })));
  assert.ok(manualValue(base({ kind: "api_key", badge: "red" })) < manualValue(base({ kind: "api_key" })));
});

test("Q78: stored cards for a deep read — live, not read yet, with a link; key cards first, then the newest", () => {
  const o = (id: string, kind: Candidate["kind"], first: string, extra: Partial<Candidate> = {}, label?: string) => ({ key: { pk: id, names: [], nums: [], page: null }, card: base({ item_id: id, kind, ...extra }), copies: 0, sources: [], first_seen: first, last_seen: first, ...(label ? { label } : {}) });
  const list = pickStoredForDepth([o("a", "tool_app", "2026-12-22"), o("b", "api_key", "2026-12-10"), o("c", "api_key", "2026-12-21"), o("d", "api_key", "2026-12-23", {}, "تمام‌شده"), o("e", "api_key", "2026-12-23", { deep_at: "2026-12-23" }), o("f", "tool_app", "2026-12-23", { official_url: null })]);
  assert.deepEqual(list.map((x) => x.card.item_id), ["c", "b", "a"]);
});

test("Q79: the data-branch leak check finds a sensitive name in a stored page and skips sealed files", async () => {
  const d = await mkdtemp(join(tmpdir(), "leak-"));
  await mkdir(join(d, "state/pages"), { recursive: true });
  await writeFile(join(d, "state/pages/a.txt"), "a list of tools: secretgw-pro and others");
  await writeFile(join(d, "state/pages/b.txt"), "nothing here");
  await writeFile(join(d, "state/x.enc"), "secretgw-pro sealed");
  const s = parseSensitive(JSON.stringify({ sources: [], avoid: [], names: ["secretgw-pro"] }));
  const r = await scanDir(d, s);
  assert.equal(r.files, 2); assert.deepEqual(r.hits, ["state/pages/a.txt"]);
});

test("Q77: the search-key check prints answered / not answered per key, never the key", async () => {
  const seen: string[] = [];
  const lines = await checkSearchKeys({ TINYFISH_API_KEY: "tf-secret", TAVILY_API_KEY: "tv-secret" }, async (url, init) => { seen.push(url); return url.includes("tinyfish") ? { status: 200, json: { results: [{}, {}] } } : { status: 432, json: {} }; });
  assert.deepEqual(lines.map((l) => [l.engine, l.answered, l.status, l.results]), [["tinyfish", true, 200, 2], ["tavily", false, 432, 0]]);
  assert.ok(!JSON.stringify(lines).includes("secret"));
  assert.equal(seen.length, 2, "one search per key");
  assert.deepEqual((await checkSearchKeys({})).map((l) => l.key), ["missing", "missing"]);
});

test("س-۱۲۰: a quote about a paid upgrade or another plan never decides the free part (sample cards 2 and 7); limited stock is caught", async () => {
  const { paidContext, recheckRequirements } = await import("../src/ai/details.js");
  const { offerPageFix } = await import("../src/ai/better.js");
  assert.equal(paidContext("اعتبار رایگان Kiro برای دانشجویان", "Upgrading to a paid subscription requires a valid credit card.", "https://kiro.dev/pricing/"), true);
  assert.equal(paidContext("دوره‌های آموزشی رایگان OpenAI", "A credit card is required.", "https://help.openai.com/en/articles/8980713-sign-up-for-chatgpt-business"), true);
  assert.equal(paidContext("ابزار رایگان", "A credit card is required to start the free trial.", "https://acme.ai/pricing"), false);
  const kiro = base({ kind: "student", title_fa: "اعتبار رایگان Kiro برای دانشجویان", requirements: { ...UNCHECKED_REQ, intl_card: "yes" }, evidence: { what_you_get_fa: "x", req_intl_card: "Upgrading to a paid subscription requires a valid credit card.", req_src_intl_card: "terms", req_url_intl_card: "https://kiro.dev/pricing/" } });
  assert.equal(recheckRequirements(kiro).card.requirements!.intl_card, "unchecked");
  const manual = base({ requirements: { ...UNCHECKED_REQ, intl_card: "no" }, evidence: { req_intl_card: "آزموده‌شده توسط ما (2026-12-24)", req_src_intl_card: "manual" } });
  assert.equal(recheckRequirements(manual).card.requirements!.intl_card, "no", "our manual test stays");
  // the reviewer sees «limited stock» written with words in between (card 1)
  assert.ok(reviewConsistency(base({ category: "always_free", what_you_get_fa: "۳ کامپیوتر همیشه روشن. موجودی این پیشنهاد محدود است." })).issues.some((x) => x.includes("موجودی محدود")));
  // a terms page kept as the source becomes the terms page; the source is the offer page above it
  const f = offerPageFix(base({ official_url: "https://kiro.dev/students/terms/" }));
  assert.equal(f.official_url, "https://kiro.dev/students/"); assert.equal(f.terms_url, "https://kiro.dev/students/terms/");
});
