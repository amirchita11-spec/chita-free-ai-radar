import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { applyTerms, collapseSeeSource, computeBadge, countSeeSource, dedupeLines, DETAILS_IN_SOURCE_FA, findTermsLink, fixOneTimeCategory, intlCardWording, isArticleLink, latinizeNameDigits, needsTermsRead, readRequirements, UNCHECKED_REQ } from "../src/ai/details.js";
import { finishExtract, seeSourceRewrite } from "../src/ai/extract.js";
import { applyCardRules } from "../src/output/cards.js";
import { renderCard32 } from "../src/output/card32.js";
import { SEE_SOURCE_FA } from "../src/ai/safety.js";
import type { ScreenOut } from "../src/ai/screen.js";
import type { AiItem, Candidate } from "../src/ai/types.js";
import type { ChainCfg } from "../src/ai/chain.js";

const root = new URL("../../", import.meta.url);
const item = (p: Partial<AiItem> & Pick<AiItem, "id" | "text">): AiItem => ({ source_id: "s", source_group: "dal", source_kind: "channel", url: "https://x.example.com/p", title: "", links: ["https://x.example.com/offer"], flags: [], provider: null, published_at: null, collected_at: "2026-12-20T09:00:00Z", ...p });
const S = { id: "i", label: "free", fake_card: false, gmail_2fa: false, multi_account: false, relay_station: false, evidence: "x", drop: null, reason: "" } as unknown as ScreenOut;
const CTX = { stripParams: [], officialHosts: [], persianSource: false, now: new Date("2026-12-21T10:00:00Z") };

// The real post behind sample card 10 (16:36), shortened.
const HERMES = "Hermes Mobile: неделя Plus с GPT-6.3 Astra, Opus 5.5 и Kling 4.5. Что получаем: GPT-6.3 Astra, Claude Opus 5.5, Gemini 4 Neon, DeepSeek V4 Pro и другие модели. новым пользователям дают неделю подписки Plus. Важно: для активации нужен привязанный способ оплаты.";

test("S-114 / Q72: version numbers inside model names stay as the post writes them (no «مقدار را در منبع ببینید»)", () => {
  const fa = "دسترسی به GPT-۶.۳ Astra، Claude Opus ۵.۵، Gemini ۴ Neon و DeepSeek V۴ Pro برای یک هفته";
  assert.equal(latinizeNameDigits(fa, HERMES), "دسترسی به GPT-6.3 Astra، Claude Opus 5.5، Gemini 4 Neon و DeepSeek V4 Pro برای یک هفته");
  assert.equal(latinizeNameDigits("مدل Foo ۹", HERMES), "مدل Foo ۹"); // not in the source: untouched
  const r = finishExtract(item({ id: "h", text: HERMES, links: ["https://hermesagent.com/mobile"] }), { ...S, label: "trial" } as ScreenOut, {
    provider: "Hermes Mobile", title_fa: "اشتراک یک هفته‌ای Plus در Hermes Mobile", official_url: "https://hermesagent.com/mobile", category: "temporary_or_conditional",
    what_you_get_fa: fa, card_needed: "yes", kind: "tool_app", access: ["mobile"],
    evidence: { what_you_get_fa: "GPT-6.3 Astra, Claude Opus 5.5, Gemini 4 Neon, DeepSeek V4 Pro и другие модели", provider: "Hermes Mobile", card_needed: "нужен привязанный способ оплаты" },
  }, CTX, ["https://hermesagent.com/mobile"]);
  assert.ok(r.ok);
  assert.equal(countSeeSource(r.candidate.what_you_get_fa), 0);
  assert.match(r.candidate.what_you_get_fa, /GPT-6\.3 Astra/);
  // س-۱۱۷ fix 4: a channel post never decides «بله»/«نه»; the company's own post does (below)
  assert.equal(r.candidate.requirements!.intl_card, "unchecked");
  assert.equal(r.candidate.badge, "yellow");
});

test("S-114: more than two «مقدار را در منبع ببینید» → one rewrite; still more → details leave the text with one line", async () => {
  const X = SEE_SOURCE_FA;
  const bad: Candidate = { what_you_get_fa: `اعتبار ${X} دلار، ${X} درخواست در روز، ${X} توکن. بدون کارت.`, conditions_fa: [] } as unknown as Candidate;
  let calls = 0;
  const same = await seeSourceRewrite({ ok: true, candidate: bad }, async () => { calls++; return { ok: true, candidate: { ...bad } }; });
  assert.equal(calls, 1);
  assert.ok(same.ok);
  assert.equal(countSeeSource(same.candidate.what_you_get_fa), 0);
  assert.ok(same.candidate.what_you_get_fa.endsWith(DETAILS_IN_SOURCE_FA));
  assert.equal(same.candidate.details_collapsed, true);
  const good = await seeSourceRewrite({ ok: true, candidate: bad }, async () => ({ ok: true, candidate: { ...bad, what_you_get_fa: "اعتبار ۵ دلار در روز" } }));
  assert.ok(good.ok); assert.equal(good.candidate.what_you_get_fa, "اعتبار ۵ دلار در روز"); assert.equal(good.candidate.rewritten, true);
  let n = 0; await seeSourceRewrite({ ok: true, candidate: { what_you_get_fa: `a ${X} b ${X}`, conditions_fa: [] } as unknown as Candidate }, async () => { n++; return { ok: false, reason: "" }; });
  assert.equal(n, 0); // two or fewer: no rewrite
  assert.equal(collapseSeeSource("x").collapsed, false);
});

test("S-114: one-time or starting credit is never «همیشه رایگان» (sample card 3)", () => {
  assert.equal(fixOneTimeCategory("always_free", "۲۰ دلار کردیت اولیه برای استفاده از مدل"), "temporary_or_conditional");
  assert.equal(fixOneTimeCategory("always_free", "$100 welcome credit for new users"), "temporary_or_conditional");
  assert.equal(fixOneTimeCategory("always_free", "۳ کامپیوتر همیشه روشن"), "always_free");
  assert.equal(fixOneTimeCategory("monthly_credit", "اعتبار اولیه ۵ دلار"), "monthly_credit");
});

test("S-114: newsletters and articles are not cards; an article link is never the source link (sample card 5)", () => {
  assert.equal(isArticleLink("https://alphasignal.ai/paper/maryland-researchers-use-z3"), true);
  assert.equal(isArticleLink("https://example.com/blog/free-credits"), true);
  assert.equal(isArticleLink("https://www.krea.ai/pricing"), false);
  assert.equal(isArticleLink("https://kiro.dev/students/terms/"), false);
  const it = item({ id: "n", text: "AlphaSignal: get the 5-minute AI summary every weekday morning", links: ["https://alphasignal.ai/paper/x"] });
  const r = finishExtract(it, S, { provider: "AlphaSignal", what_you_get_fa: "خلاصه", kind: "newsletter_or_article", evidence: { what_you_get_fa: "5-minute AI summary" } }, CTX, it.links);
  assert.equal(r.ok, false);
  const r2 = finishExtract(item({ id: "m", text: "Acme gives 100 free credits", links: ["https://acme.example/blog/launch"] }), S, { provider: "Acme", what_you_get_fa: "۱۰۰ اعتبار", official_url: "https://acme.example/blog/launch", kind: "tool_app", evidence: { what_you_get_fa: "100 free credits" } }, CTX, ["https://acme.example/blog/launch"]);
  assert.ok(r2.ok); assert.equal(r2.candidate.official_url, null);
});

test("S-114: a line that only repeats another line of the card is dropped (sample card 1); card wording «کارت بین‌المللی»", () => {
  const lines = ["دسترسی به ۳ کامپیوتر همیشه روشن با مشخصات ۲ vCPU، ۳ گیگابایت رم و ۲۰ گیگابایت دیسک برای هر کدام.", "ارائه ۳ کامپیوتر همیشه روشن.", "مشخصات هر ماشین شامل ۲ vCPU، ۳ گیگابایت رم و ۲۰ گیگابایت دیسک.", "بدون نیاز به کارت بانکی."];
  assert.deepEqual(dedupeLines(lines), [lines[0], lines[3]]);
  assert.equal(intlCardWording("بدون نیاز به کارت بانکی."), "بدون نیاز به کارت بین‌المللی.");
  const c = { title_fa: "t", provider: "Hoody", official_url: "https://hoody.com/", what_you_get_fa: lines[0], conditions_fa: lines.slice(1), section: "main", warning_level: "none", multi_account_converted: false } as unknown as Candidate;
  const v = applyCardRules(c, { title: "", text: "", url: "" }, false);
  assert.deepEqual(v.card!.body, [lines[0], "بدون نیاز به کارت بین‌المللی."]);
});

test("S-114: requirements are never guessed — yes/no only with a verbatim quote, else «بررسی نشده»; badge rules", () => {
  const text = "No credit card required. Verify with your .edu email. Available in the US only.";
  const r = readRequirements({ intl_card: { v: "no", evidence: "No credit card required." }, edu_email: { v: "yes", evidence: "Verify with your .edu email." }, region_only: { v: "yes", evidence: "made up quote" }, foreign_phone: "no" }, text);
  assert.deepEqual(r.req, { intl_card: "no", foreign_phone: "unchecked", edu_email: "yes", docs_upload: "unchecked", region_only: "unchecked" });
  assert.equal(computeBadge(UNCHECKED_REQ, "unknown"), "yellow");
  assert.equal(computeBadge({ intl_card: "no", foreign_phone: "no", edu_email: "no", docs_upload: "no", region_only: "no" }, "no"), "green");
  assert.equal(computeBadge({ intl_card: "no", foreign_phone: "no", edu_email: "no", docs_upload: "no", region_only: "no" }, "yes"), "yellow");
  assert.equal(computeBadge({ ...UNCHECKED_REQ, docs_upload: "yes" }, "no"), "red");
  assert.equal(computeBadge({ ...UNCHECKED_REQ, foreign_phone: "yes" }, "no"), "red");
});

test("S-114: terms read — link on the same site, quotes from the page only, guide 3–5 steps only with its page quote, «شرایط خوانده شده»", () => {
  const html = `<a href="https://evil.example/terms">Terms</a><a href="/students/faq#x">Student FAQ</a><a href="/blog">Blog</a>`;
  assert.equal(findTermsLink(html, "https://www.granola.ai/students"), "https://www.granola.ai/students/faq");
  const page = "Granola for students. Sign up with your university email. You must verify enrollment through our partner. Step one: create an account. Step two: verify. Step three: enjoy 12 months.";
  const c = { official_url: "https://www.granola.ai/students", kind: "student", requirements: UNCHECKED_REQ, needs_vpn: "unknown", evidence: {} } as unknown as Candidate;
  assert.equal(needsTermsRead(c), true);
  const out = applyTerms(c, { requirements: { edu_email: { v: "yes", evidence: "Sign up with your university email." }, docs_upload: { v: "yes", evidence: "You must verify enrollment through our partner." }, intl_card: { v: "no", evidence: "no card at all" } },
    guide_fa: ["حساب بسازید", "تأیید دانشجویی", "۱۲ ماه استفاده"], guide_evidence: "Step one: create an account." }, page, "https://www.granola.ai/students/faq");
  assert.equal(out.terms_read, true); assert.equal(out.requirements!.edu_email, "yes"); assert.equal(out.requirements!.docs_upload, "yes"); assert.equal(out.requirements!.intl_card, "unchecked");
  assert.equal(out.badge, "red"); assert.equal(out.guide_fa!.length, 3); assert.equal(needsTermsRead(out), false);
  const noGuide = applyTerms(c, { guide_fa: ["a", "b", "c"], guide_evidence: "not on the page" }, page, "https://www.granola.ai/students");
  assert.deepEqual(noGuide.guide_fa, []);
  assert.equal(needsTermsRead({ ...c, official_url: null } as Candidate), false);
});

test("S-114: the 3.2 card shows every field, unknown as «بررسی نشده», and a place for «آزموده شده»", () => {
  const c = { title_fa: "t", provider: "Acme", official_url: "https://acme.example/pricing", what_you_get_fa: "۱۰ دلار", conditions_fa: [], section: "main", warning_level: "none", multi_account_converted: false,
    screen_label: "trial", category: "temporary_or_conditional", kind: "api_key", access: ["api"], key_info: { where: null, base_url: null, model: "acme-1", openai_compatible: "unchecked" },
    requirements: UNCHECKED_REQ, badge: "yellow", first_seen: "2026-12-21T09:00:00Z", expires_at: null } as unknown as Candidate;
  const t = renderCard32(c, applyCardRules(c, { title: "", text: "", url: "" }, false).card!);
  for (const s of ["نشان کاربر ایرانی: 🟡", "نوع آفر: کلید رایگان", "روش استفاده: ای‌پی‌آی", "اسم دقیق مدل: acme-1", "نشانی اتصال: بررسی نشده", "آزموده شده: هنوز نه", "https://acme.example/pricing"]) assert.ok(t.includes(s), s);
  // س-۱۲۷: no card line unless a card is proven needed
  assert.ok(!t.includes("کارت بین‌المللی"));
});

test("S-114: config — terms reads small and inside the daily cap; review-only kept", async () => {
  const c = JSON.parse(await readFile(new URL("config/ai-chain.json", root), "utf8")) as ChainCfg;
  assert.ok((c.terms_reads_per_run ?? 0) >= 1 && (c.terms_reads_per_run ?? 0) <= 5);
  assert.ok((c.review_only_hours ?? 0) > 24);
});

test("Q70: a date without a year = nearest same day on or after the post; > 10 months later = unknown; a stated year stays", async () => {
  const { resolveExpiry, isExpired, expiryUnknown, OfferIndex, EXPIRY_UNKNOWN_FA, EXPIRED_LABEL_FA } = await import("../src/ai/offers.js");
  // the Pika case: «تا ۱ ژانویه» posted 20 Dec 2026, the model wrote 2025
  assert.deepEqual(resolveExpiry("2025-01-01", "free access until January 1", "2026-12-20T09:00:00Z"), { date: "2027-01-01", unknown: false });
  assert.deepEqual(resolveExpiry("2026-12-20", "until December 20", "2026-12-20T09:00:00Z"), { date: "2026-12-20", unknown: false }); // same day counts
  assert.deepEqual(resolveExpiry("2026-01-01", "until January 1", "2027-01-05T09:00:00Z"), { date: null, unknown: true }); // manager's example
  assert.deepEqual(resolveExpiry("2025-01-01", "until January 1, 2025", "2026-12-20T09:00:00Z"), { date: "2025-01-01", unknown: false }); // year written: as is
  assert.deepEqual(resolveExpiry("2027-03-30", "до 30.03.27", "2026-12-20T09:00:00Z"), { date: "2027-03-30", unknown: false });
  assert.deepEqual(resolveExpiry("2025-01-01", null, "2026-12-20T09:00:00Z"), { date: "2025-01-01", unknown: false }); // no quote kept: unchanged
  const now = new Date("2026-12-21T10:00:00Z");
  const pika = { expires_at: "2025-01-01", evidence: { expires_at: "free until January 1" }, first_seen: "2026-12-20T09:00:00Z" };
  assert.equal(isExpired(pika, now), false);
  const unk = { expires_at: "2026-01-01", evidence: { expires_at: "until January 1" }, first_seen: "2026-01-05T09:00:00Z" };
  assert.equal(isExpired(unk, now), false); assert.equal(expiryUnknown(unk), true);
  const idx = new OfferIndex();
  const base = { provider: "Acme", title_fa: "x", what_you_get_fa: "Acme Orion 5 credits", official_url: "https://acme.example/", conditions_fa: [], sources: ["s"] };
  const a = idx.add({ ...base, ...unk } as unknown as Candidate, "t", now);
  assert.equal(a.offer.label, EXPIRY_UNKNOWN_FA); // review list, neither live nor expired
  const b = idx.add({ ...base, provider: "Beta", what_you_get_fa: "Beta Nova 9 credits", expires_at: "2026-12-01", evidence: { expires_at: "until 1 December 2026" }, first_seen: "2026-11-20T00:00:00Z" } as unknown as Candidate, "t", now);
  assert.equal(b.offer.label, EXPIRED_LABEL_FA);
});

test("Q71: an invite code in the path → the clean home page of the same official site; guard catches path codes", async () => {
  const { referralFix, OfferIndex } = await import("../src/ai/offers.js");
  const { guardReason } = await import("../src/output/review.js");
  const { parseSensitive } = await import("../src/lib/sensitive.js");
  assert.deepEqual(referralFix("https://pickle.com/i/K5SB4VXQZ6KW"), { url: "https://pickle.com/", changed: true });
  assert.deepEqual(referralFix("https://app.example.ai/invite/abcd1234/"), { url: "https://app.example.ai/", changed: true });
  assert.deepEqual(referralFix("https://www.krea.ai/pricing"), { url: "https://www.krea.ai/pricing", changed: false });
  assert.equal(referralFix("https://www.reddit.com/r/LocalLLaMA/").changed, false);
  assert.deepEqual(referralFix("http://10.0.0.1/ref/abcd"), { url: null, changed: true }); // no safe clean page → private
  const s = parseSensitive(JSON.stringify({ names: [], avoid: [] }));
  assert.equal(guardReason("link https://pickle.com/i/K5SB4VXQZ6KW", s), "referral");
  assert.equal(guardReason("link https://pickle.com/", s), null);
  const idx = new OfferIndex();
  const r = idx.add({ provider: "Pickle", title_fa: "x", what_you_get_fa: "Pickle agent", official_url: "https://pickle.com/i/K5SB4VXQZ6KW", conditions_fa: [], sources: ["s"], expires_at: null } as unknown as Candidate, "t", new Date());
  assert.equal(r.offer.card.official_url, "https://pickle.com/"); assert.equal(r.offer.card.referral_replaced, true); assert.ok(!r.offer.guard);
  const f = finishExtract(item({ id: "p", text: "Pickle agent free trial", links: ["https://pickle.com/i/K5SB4VXQZ6KW"] }), S, { provider: "Pickle", what_you_get_fa: "Pickle agent", official_url: "https://pickle.com/i/K5SB4VXQZ6KW", kind: "tool_app", evidence: { what_you_get_fa: "Pickle agent free trial" } }, CTX, ["https://pickle.com/i/K5SB4VXQZ6KW"]);
  assert.ok(f.ok); assert.equal(f.candidate.official_url, "https://pickle.com/"); assert.equal(f.candidate.referral_replaced, true);
});

test("S-114: collapsing keeps no broken fragment (brackets split by commas)", () => {
  const X = SEE_SOURCE_FA;
  const t = `دسترسی به اشتراک Plus به مدت یک هفته شامل مدل‌هایی مانند GPT-${X} Astra، Claude Opus ${X}، Gemini ${X} Neon و ابزارهای تولید تصویر و ویدیو (از جمله Kling 4.5) و یک ایجنت ابری.`;
  const r = collapseSeeSource(t);
  assert.equal(r.collapsed, true);
  assert.ok(!/^\s*[\d)]/.test(r.text), r.text);
  assert.ok(r.text.endsWith(DETAILS_IN_SOURCE_FA));
  assert.equal(countSeeSource(r.text), 0);
});
