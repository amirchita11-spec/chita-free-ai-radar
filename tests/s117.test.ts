// س-۱۱۷ (manager, 2026-12-22 00:47): seven fixes, each tested on the cases the manager named.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { Chain, ChainCfg } from "../src/ai/chain.js";
import { applyTerms, findTermsLink, fillMustCheck, isFrontPage, isStudentOffer, isTermsUrl, missingMust, needsTermsRead, nonAiReason, cardTextForFilter, parentPage, recheckStoredCard, requirementFromSentences, UNCHECKED_REQ } from "../src/ai/details.js";
import { extractOne, finishExtract } from "../src/ai/extract.js";
import { emptyAiState, readTermsStep, runAi, type AiRunSummary } from "../src/ai/index.js";
import { OfferIndex, resolveExpiry } from "../src/ai/offers.js";
import { screenBatch, type ScreenOut } from "../src/ai/screen.js";
import { applyCardRules } from "../src/output/cards.js";
import { renderCard32 } from "../src/output/card32.js";
import { routeCards } from "../src/radar.js";
import type { AiItem, Candidate } from "../src/ai/types.js";

const root = new URL("../../", import.meta.url);
const chainCfg = async () => JSON.parse(await readFile(new URL("config/ai-chain.json", root), "utf8")) as ChainCfg;
const item = (p: Partial<AiItem> & Pick<AiItem, "id" | "text">): AiItem => ({ source_id: "tg-x", source_group: "dal", source_kind: "channel", url: "https://t.me/x/1", title: "", links: [], flags: [], provider: null, published_at: "Sat 2026-12-19 11:30 AM (UTC+03:30)", collected_at: "Sat 2026-12-19 12:30 PM (UTC+03:30)", ...p });
const S = { id: "i", label: "free", fake_card: false, gmail_2fa: false, multi_account: false, relay_station: false, evidence: "x", drop: null, reason: "" } as unknown as ScreenOut;
const CTX = { stripParams: [], officialHosts: [], persianSource: false, now: new Date("2026-12-22T06:00:00Z") };
/** A chain that answers from a list, recording the stages asked. */
const fakeChain = (answers: string[]) => { const asked: string[] = []; return { asked, chain: { tag: "", chat: async (stage: string) => { asked.push(stage); const t = answers.shift(); if (t === undefined) throw new Error("no more answers"); return { text: t, service: "fake", model: "m" }; } } as unknown as Chain }; };

// Hive (sample card 3): a Persian channel post, not the company's own
const HIVE = "لینک Hive: https://hive.codes با گوگل یا گیت هاب وارد شو؛ ۲۰ دلار کردیت شروع میگیری، کارت و کلید API نمیخواد و کردیت انقضا نداره. مدل رایگانش Gemini 3.8 Flash ـه";

test("fix 1: every «کلید ای‌پی‌آی» card is used by «ای‌پی‌آی» (sample card 9 had «وب»)", () => {
  const sakana = "SAKANA AI: $10 credits for the coding agent. Create an API key in the console.";
  const r = finishExtract(item({ id: "k", text: sakana, links: ["https://console.sakana.ai/get-started"] }), S, {
    provider: "Sakana AI", title_fa: "اعتبار رایگان Sakana AI", official_url: "https://console.sakana.ai/get-started", category: "temporary_or_conditional",
    what_you_get_fa: "۱۰ دلار اعتبار برای ایجنت کدنویسی", kind: "api_key", access: ["web"], evidence: { what_you_get_fa: "$10 credits for the coding agent", provider: "SAKANA AI" },
  }, CTX, ["https://console.sakana.ai/get-started"]);
  assert.ok(r.ok); assert.equal(r.candidate.kind, "api_key"); assert.deepEqual(r.candidate.access, ["api"]);
  // a stored key card with «وب» is corrected without any AI call, and the rendered card says «ای‌پی‌آی»
  const stored = { ...r.candidate, access: ["web"] } as Candidate;
  const rs = recheckStoredCard(stored, resolveExpiry);
  assert.deepEqual(rs.card.access, ["api"]);
  const v = applyCardRules(stored, { title: "", text: "", url: "" }, false);
  assert.ok(v.card); assert.match(renderCard32(stored, v.card!), /روش استفاده: ای‌پی‌آی\n/);
});

test("fix 2: the four non-AI offers of the last report never become cards; stored ones move to the private «filtered» list", () => {
  const four: [Pick<Candidate, "provider" | "title_fa" | "what_you_get_fa" | "conditions_fa" | "evidence">, string][] = [
    [{ provider: "Spotify", title_fa: "اشتراک ۳ ماهه رایگان Spotify Premium", what_you_get_fa: "اشتراک ۳ ماهه رایگان Spotify Premium Individual.", conditions_fa: ["فقط برای حساب‌هایی که قبلاً از Premium استفاده نکرده‌اند."], evidence: { what_you_get_fa: "Spotify Premium 免费 3 个月" } }, "music"],
    [{ provider: "Epic Games", title_fa: "دریافت رایگان بازی Graveyard Keeper", what_you_get_fa: "دریافت رایگان بازی Graveyard Keeper که برای همیشه در حساب شما باقی می‌ماند.", conditions_fa: [], evidence: { what_you_get_fa: "Epic 假日特卖「神秘游戏 5」揭晓为 Graveyard Keeper" } }, "game"],
    [{ provider: "Lensprint", title_fa: "اپلیکیشن چاپ Lensprint", what_you_get_fa: "دسترسی رایگان به تمام قابلیت‌های اپلیکیشن تا تاریخ 12 月 25 日", conditions_fa: [], evidence: { what_you_get_fa: "圣诞节（12 月 25 日）前全部功能免费" } }, "subscription"],
    [{ provider: "Lenovo Legion", title_fa: "دریافت کلید بازی رایگان از Lenovo Legion", what_you_get_fa: "دریافت یک کلید بازی برای استیم (تعداد محدود ۹,۵۰۰ عدد).", conditions_fa: [], evidence: { what_you_get_fa: "共 9,500 个 key 先到先得" } }, "game_key"],
  ];
  for (const [c, k] of four) assert.equal(nonAiReason(cardTextForFilter(c as Candidate)), k, c.provider);
  // AI offers stay: an AI game maker, image generation, a cloud server, the Hive agent credit
  assert.equal(nonAiReason("ساخت بازی با هوش مصنوعی در Rosebud AI"), null);
  assert.equal(nonAiReason("۱۰ نسل رایگان برای مدل‌های Kling 4.5"), null);
  assert.equal(nonAiReason("یک سرور مجازی با 2 هسته پردازنده و 12 گیگابایت رم"), null);
  assert.equal(nonAiReason("پشتیبان‌گیری و بازیابی ابری رمزنگاری شده"), null); // «بازیابی» is not «بازی»
  // a new post about a game is not a card (it goes to the private filtered list, not to rejects)
  const r = finishExtract(item({ id: "g", text: "Epic Games: Graveyard Keeper free for 24 hours" }), S, {
    provider: "Epic Games", title_fa: "دریافت رایگان بازی Graveyard Keeper", what_you_get_fa: "دریافت رایگان بازی Graveyard Keeper", evidence: { what_you_get_fa: "Graveyard Keeper free for 24 hours" },
  }, CTX, []);
  assert.ok(!r.ok); assert.equal((r as { nonAi?: string }).nonAi, "game");
  // stored: moved, never deleted
  const now = new Date("2026-12-22T06:00:00Z");
  const ix = new OfferIndex();
  for (const [c] of four) ix.add({ id: c.provider, item_id: c.provider, official_url: null, category: "unknown", sources: ["jim-x"], first_seen: now.toISOString(), needs_vpn: "unknown", ...c } as unknown as Candidate, now.toISOString(), now);
  ix.add({ id: "h", item_id: "h", provider: "Hive", title_fa: "۲۰ دلار کردیت Hive", what_you_get_fa: "۲۰ دلار کردیت برای مدل Gemini 3.8 Flash", conditions_fa: [], official_url: "https://hive.codes/", category: "unknown", sources: ["tg-x"], first_seen: now.toISOString(), needs_vpn: "unknown", evidence: {} } as unknown as Candidate, now.toISOString(), now);
  const moved = ix.moveNonAi(now.toISOString());
  assert.deepEqual(moved, { music: 1, game: 1, subscription: 1, game_key: 1 });
  assert.equal(ix.offers.length, 1); assert.equal(ix.filtered.length, 4); // kept, only moved
});

test("fix 3: the AI said free but its quote was unusable → one quote-only request; still none → private review, not a reject (cards 2 and 10)", async () => {
  const post = item({ id: "s2", text: "OpenAI has 8 free developer courses on APIs and Codex — with official certificates." });
  // screening: first answer has a quote with nothing concrete, the quote-only answer fixes it
  let f = fakeChain([JSON.stringify([{ id: "s2", label: "free", evidence: "free developer courses" }]), JSON.stringify([{ id: "s2", evidence: "OpenAI has 8 free developer courses on APIs and Codex" }])]);
  let out = await screenBatch(f.chain, [post]);
  assert.equal(out[0]!.label, "free"); assert.deepEqual(f.asked, ["screen", "screen"]);
  // still nothing usable → flagged for private review
  f = fakeChain([JSON.stringify([{ id: "s2", label: "free", evidence: "free developer courses" }]), JSON.stringify([{ id: "s2", evidence: null }])]);
  out = await screenBatch(f.chain, [post]);
  assert.equal(out[0]!.label, "irrelevant"); assert.equal(out[0]!.review_no_evidence, true);
  // a plain «irrelevant» answer is not asked again
  f = fakeChain([JSON.stringify([{ id: "s2", label: "irrelevant", evidence: null }])]);
  out = await screenBatch(f.chain, [post]); assert.equal(f.asked.length, 1); assert.ok(!out[0]!.review_no_evidence);
  // extraction: what you get with no quote → one quote-only request
  const ex = { provider: "OpenAI", title_fa: "۸ دوره‌ی رایگان OpenAI", what_you_get_fa: "۸ دوره‌ی رایگان برنامه‌نویسی با API و Codex", category: "always_free", evidence: { what_you_get_fa: "هشت دوره رایگان" } };
  f = fakeChain([JSON.stringify(ex), JSON.stringify({ evidence: "OpenAI has 8 free developer courses on APIs and Codex" })]);
  const r1 = await extractOne(f.chain, post, S, CTX);
  assert.ok(r1.ok); assert.deepEqual(f.asked, ["extract", "extract"]);
  f = fakeChain([JSON.stringify(ex), JSON.stringify({ evidence: null }), JSON.stringify(ex), JSON.stringify({ evidence: null })]);
  const r2 = await extractOne(f.chain, post, S, CTX);
  assert.ok(!r2.ok); assert.equal((r2 as { noEvidence?: boolean }).noEvidence, true);
  // runAi: such an item goes to the private review list and is not counted as rejected
  const cfg = { ...(await chainCfg()), dedupe_before_ai: false, extract_batch_size: 1 };
  const res = await runAi({ cfg, env: {}, queue: [post], state: emptyAiState(), ctx: { stripParams: [], officialHosts: [], now: new Date() }, persianSources: new Set(), sleep: async () => {}, prescreened: new Map([["s2", { ...S, id: "s2", label: "irrelevant", review_no_evidence: true, reason: "x" } as ScreenOut]]) });
  assert.equal(res.review.length, 1); assert.equal(res.summary.rejected, 0);
});

test("fix 4: «بله»/«نه» only from the company's own post or official page (sample card 3: a channel's «کارت نمیخواد» does not count)", () => {
  const raw = { provider: "Hive", title_fa: "۲۰ دلار کردیت Hive", official_url: "https://hive.codes", what_you_get_fa: "۲۰ دلار کردیت شروع", card_needed: "no", requirements: { intl_card: { v: "no", evidence: "کارت و کلید API نمیخواد" } }, evidence: { what_you_get_fa: "۲۰ دلار کردیت شروع میگیری", card_needed: "کارت و کلید API نمیخواد" } };
  const ch = finishExtract(item({ id: "h", text: HIVE, links: ["https://hive.codes"] }), S, raw, CTX, ["https://hive.codes"]);
  assert.ok(ch.ok); assert.equal(ch.candidate.requirements!.intl_card, "unchecked");
  const own = finishExtract(item({ id: "h2", text: HIVE, links: ["https://hive.codes"], source_id: "vav-hive", source_group: "vav", source_kind: "official" }), S, raw, CTX, ["https://hive.codes"]);
  assert.ok(own.ok); assert.equal(own.candidate.requirements!.intl_card, "no");
  // the official terms page still can say it
  const t = applyTerms(ch.candidate, { requirements: { intl_card: { v: "no", evidence: "No credit card required." } } }, "Terms. No credit card required.", "https://hive.codes/terms");
  assert.equal(t.requirements!.intl_card, "no"); assert.equal(t.evidence.req_src_intl_card, "terms");
  // stored: a channel quote is re-checked to «بررسی نشده»; a terms quote stays
  const st = recheckStoredCard({ ...ch.candidate, requirements: { ...UNCHECKED_REQ, intl_card: "no" }, evidence: { ...ch.candidate.evidence, req_intl_card: "کارت و کلید API نمیخواد" } }, resolveExpiry);
  assert.equal(st.card.requirements!.intl_card, "unchecked");
  assert.equal(recheckStoredCard(t, resolveExpiry).card.requirements!.intl_card, "no");
});

test("fix 5: student and region-only cards never leave those lines «بررسی نشده» silently; a student plan says email or upload", () => {
  assert.deepEqual(requirementFromSentences("region_only", "Granola for Students. 12 months free of Granola Business. US + Canada. Currently enrolled students."), { v: "yes", quote: "US + Canada." });
  assert.equal(requirementFromSentences("docs_upload", "Verify your student status with SheerID to get started.")!.v, "yes");
  assert.equal(requirementFromSentences("edu_email", "Sign up with your .edu email address.")!.v, "yes");
  const kiro = { id: "k", item_id: "k", kind: "student", title_fa: "طرح Kiro برای دانشجویان", what_you_get_fa: "۱۰۰۰ اعتبار در ماه", conditions_fa: [], requirements: { ...UNCHECKED_REQ }, needs_vpn: "unknown", evidence: {}, official_url: "https://kiro.dev/students/", sources: ["site-x"], screen_label: "free", section: "main", category: "unknown", first_seen: "2026-12-21T00:00:00Z", ai_rules: { regional: false, shared_key: "none" } } as unknown as Candidate;
  assert.deepEqual(missingMust(kiro), ["edu_email", "docs_upload"]);
  assert.ok(needsTermsRead(kiro));
  const read = applyTerms(kiro, {}, "Kiro for Students. Verify your student status through SheerID before you claim credits.", "https://kiro.dev/students/terms/");
  assert.equal(read.requirements!.docs_upload, "yes"); assert.equal(read.evidence.req_src_docs_upload, "terms");
  assert.deepEqual(missingMust(read), []);
  const v = applyCardRules(read, { title: "", text: "", url: "" }, false);
  assert.match(renderCard32(read, v.card!), /راه تأیید دانشجو: آپلود مدرک یا تأیید دانشگاه/);
  // nothing on the page: «ناتمام», private review only (never public, even with publishing open)
  const none = applyTerms(kiro, {}, "Kiro for Students. Up to 1,000 credits a month.", "https://kiro.dev/students/terms/");
  const m = { ...none, missing_required: missingMust(none) };
  assert.deepEqual(m.missing_required, ["edu_email", "docs_upload"]);
  const rv = routeCards([m], new OfferIndex(), false, new Date("2026-12-22T06:00:00Z"), () => null);
  assert.equal(rv.publicCards.length, 0); assert.equal(rv.toReview[0]!.label, "ناتمام");
  assert.match(renderCard32(m, applyCardRules(m, { title: "", text: "", url: "" }, false).card!), /برچسب: .*ناتمام/);
  // regional from the company's own sentence
  const g = fillMustCheck({ ...kiro, title_fa: "Granola for Students", ai_rules: { regional: true, shared_key: "none" } } as Candidate, "Granola for Students. 12 months free. US + Canada.", "post");
  assert.equal(g.requirements!.region_only, "yes");
});

test("fix 6: every student plan is «دانشجویی» (sample card 7 was «ابزار یا اپ»)", () => {
  assert.ok(isStudentOffer("دریافت 1,000 اعتبار Kiro در هر ماه به مدت 12 ماه برای دانشجویان."));
  assert.ok(!isStudentOffer("۲۰ دلار کردیت برای مدل Gemini"));
  const KIRO = "Kiro for Students Up to 1,000 Kiro credits per month for 12 months Students currently enrolled at a participating university";
  const r = finishExtract(item({ id: "k7", text: KIRO, links: ["https://kiro.dev/students/terms/"] }), S, {
    provider: "Kiro", title_fa: "طرح دانشجویی Kiro", official_url: "https://kiro.dev/students/terms/", what_you_get_fa: "دریافت حداکثر 1,000 اعتبار Kiro در ماه به مدت 12 ماه برای دانشجویان.", kind: "tool_app", access: ["web"],
    evidence: { what_you_get_fa: "Up to 1,000 Kiro credits per month for 12 months", provider: "Kiro" },
  }, CTX, ["https://kiro.dev/students/terms/"]);
  assert.ok(r.ok); assert.equal(r.candidate.kind, "student");
  const st = recheckStoredCard({ ...r.candidate, kind: "tool_app" }, resolveExpiry);
  assert.equal(st.card.kind, "student"); assert.ok(st.kindChanged);
});

test("fix 7: «صفحه‌ی شرایط» is a terms, pricing or FAQ page, never the front page (card 1); source and terms links never swap (card 7)", async () => {
  assert.ok(!isTermsUrl("https://hoody.com/")); assert.ok(isFrontPage("https://hoody.com/"));
  assert.ok(isTermsUrl("https://hive.codes/terms")); assert.ok(isTermsUrl("https://www.granola.ai/pricing")); assert.ok(isTermsUrl("https://kiro.dev/students/terms/"));
  assert.ok(!isTermsUrl("https://kiro.dev/students/"));
  assert.equal(parentPage("https://kiro.dev/students/terms/"), "https://kiro.dev/students/");
  // the offer page is no longer taken as the terms link
  assert.equal(findTermsLink('<a href="/students/">Students</a><a href="/students/terms/">Terms</a>', "https://kiro.dev/students/terms/"), null);
  assert.equal(findTermsLink('<a href="/students/">Students</a>', "https://kiro.dev/"), null);
  // card 1: front page answer is never kept as the terms page
  const c1 = { id: "h", item_id: "h", kind: "cloud_credit", title_fa: "x", what_you_get_fa: "y", conditions_fa: [], requirements: { ...UNCHECKED_REQ }, needs_vpn: "unknown", evidence: {}, official_url: "https://hoody.com/", sources: ["gh-x"], ai_rules: { regional: false, shared_key: "none" } } as unknown as Candidate;
  assert.equal(applyTerms(c1, {}, "Hoody home", "https://hoody.com/").terms_url, null);
  // steps keep no number of their own (the card numbers them)
  const g = applyTerms(c1, { guide_fa: ["۱. به سایت بروید.", "2) ثبت‌نام کنید.", "۳. وارد شوید."], guide_evidence: "Sign up" }, "Sign up to start.", "https://hoody.com/pricing/");
  assert.deepEqual(g.guide_fa, ["به سایت بروید.", "ثبت‌نام کنید.", "وارد شوید."]);
  const PAGE = "<html><body>" + "words ".repeat(40) + "No credit card required.</body></html>";
  const fetched: string[] = [];
  const chain = fakeChain(['{"requirements":{"intl_card":{"v":"no","evidence":"No credit card required."}},"guide_fa":[]}', '{"requirements":{},"guide_fa":[]}']).chain;
  const sum = { terms_read: 0 } as AiRunSummary;
  // the front page has no terms link → the usual /pricing of the same site is read instead
  const cards = [c1];
  await readTermsStep(chain, cards, { max: 3, fetch: async (u) => { fetched.push(u); return u === "https://hoody.com/" ? { html: "<html>home</html>", url: u } : u === "https://hoody.com/pricing" ? { html: PAGE, url: u } : null; } }, sum);
  assert.equal(cards[0]!.terms_url, "https://hoody.com/pricing"); assert.ok(fetched.includes("https://hoody.com/pricing"));
  // card 7: the post's link was the terms page → it is the terms page; the source is the offer page above it
  const c7 = { ...c1, id: "k", item_id: "k", kind: "student", official_url: "https://kiro.dev/students/terms/" } as Candidate;
  const cards7 = [c7];
  await readTermsStep(chain, cards7, { max: 3, fetch: async (u) => (u.startsWith("https://kiro.dev/students/") ? { html: PAGE, url: u } : null) }, sum);
  assert.equal(cards7[0]!.official_url, "https://kiro.dev/students/"); assert.equal(cards7[0]!.terms_url, "https://kiro.dev/students/terms/");
});
