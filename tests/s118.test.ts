// س-۱۱۸ (manager, 2026-12-22 18:08): Q75, Q76, deep official reads, targeted in-domain search, code consistency
// reviewer, completeness gate and the fill rate — each tested on the cases the manager named (sample cards 1–9).
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Chain } from "../src/ai/chain.js";
import { cardTextForFilter, nonAiReason, recheckRequirements, UNCHECKED_REQ } from "../src/ai/details.js";
import { applyDeep, CHANNEL_CARD_WARN_FA, deepenCard, emptyDepth, emptyImportant, fillRate, gateMissing, MAYBE_CARD_WARN_FA, officialLinks, readOfficialSet, reviewConsistency, withGate, withReview, type PageReader } from "../src/ai/depth.js";
import { createOfficialSearch, onDomain, SearchStop, siteDomain, type HttpGetJson } from "../src/ai/search.js";
import { OfferIndex } from "../src/ai/offers.js";
import { routeCards } from "../src/radar.js";
import { renderCard32 } from "../src/output/card32.js";
import { applyCardRules } from "../src/output/cards.js";
import type { Candidate } from "../src/ai/types.js";

const NOW = new Date("2026-12-22T14:30:00Z");
const base = (p: Partial<Candidate>): Candidate => ({
  id: "c-x", item_id: "x", title_fa: "پیشنهاد", provider: "Acme", official_url: "https://acme.ai/offer", category: "temporary_or_conditional", domains: ["text"],
  what_you_get_fa: "۱۰ دلار اعتبار", expires_at: null, conditions_fa: [], activity_rule_fa: "نامعلوم", needs_vpn: "unknown", phone: "unknown", phone_country: null, card_needed: "unknown",
  steps_fa: [], status: "unverified", warning_level: "none", warning_text_fa: null, section: "main", screen_label: "free", multi_account_converted: false,
  evidence: { what_you_get_fa: "$10 credits" }, kind: "tool_app", access: ["web"], key_info: null, requirements: { ...UNCHECKED_REQ }, badge: "yellow", guide_fa: [], terms_url: null, terms_read: false,
  sources: ["tg-x"], first_seen: "2026-12-20T10:00:00Z", last_verified: null, ai: { screen: "", extract: "" }, ...p,
} as Candidate);
const chainOf = (answers: string[]) => { const asked: string[] = []; return { asked, chain: { tag: "", chat: async (_s: string, m: { content: string }[]) => { asked.push(m[1]!.content.slice(0, 80)); const t = answers.shift(); if (t === undefined) throw new Error("no more answers"); return { text: t, service: "fake", model: "m" }; } } as unknown as Chain }; };
const html = (body: string, links: string[] = []) => `<html><body>${links.map((l) => `<a href="${l}">${l.split("/").pop()}</a>`).join(" ")}<p>${body}</p></body></html>`;
const LONG = " Lorem ipsum filler for a real page.".repeat(40);

test("Q75: proxy and internet-traffic offers move to the private «filtered» list; hosting, cloud credit and AI relays stay", () => {
  assert.equal(nonAiReason("دریافت ۱ گیگابایت پروکسی رایگان residential"), "proxy");
  assert.equal(nonAiReason("Free 5GB of traffic on residential proxies with API access"), "proxy");
  assert.equal(nonAiReason("بسته ترافیک اینترنت رایگان"), "proxy");
  assert.equal(nonAiReason("یک سرور مجازی با 2 هسته پردازنده و 12 گیگابایت رم"), null); // hosting stays
  assert.equal(nonAiReason("۳۰۰ دلار اعتبار ابری Google Cloud"), null); // cloud credit stays
  assert.equal(nonAiReason("طرح رایگان میزبانی ابری: 1 سرویس وب و 4 سایت استاتیک با 50 گیگابایت ترافیک ماهانه"), null); // a hosting plan's traffic stays
  assert.equal(nonAiReason("Claude API proxy relay with free credits"), null); // an AI relay stays (warning section)
  const ix = new OfferIndex([{ key: { pk: "p", names: [], nums: [], page: null }, card: base({ provider: "ProxyCo", title_fa: "پروکسی رایگان", what_you_get_fa: "۱ گیگابایت پروکسی" }), copies: 0, sources: ["tg-x"], first_seen: "", last_seen: "" }]);
  const moved = ix.moveNonAi(NOW.toISOString());
  assert.deepEqual(moved, { proxy: 1 }); assert.equal(ix.offers.length, 0); assert.equal(ix.filtered.length, 1); // moved, never deleted
  assert.equal(nonAiReason(cardTextForFilter(ix.filtered[0]!.card)), "proxy");
});

test("Q76: a channel's «card needed» leaves the line «بررسی نشده», adds the warning line, and starts a card search", () => {
  const c = base({ requirements: { ...UNCHECKED_REQ, intl_card: "yes" }, card_needed: "yes", badge: "red", evidence: { what_you_get_fa: "$10", req_intl_card: "ثبت‌نام نیاز به کارت اعتباری دارد", req_src_intl_card: "post" } });
  const r = recheckRequirements(c);
  assert.equal(r.card.requirements!.intl_card, "unchecked"); assert.equal(r.card.badge, "yellow");
  assert.equal(r.card.evidence.channel_card, "ثبت‌نام نیاز به کارت اعتباری دارد");
  // س-۱۲۷: a channel's claim is not proof: no warning line and no card line; the card search only for cloud and trial plans
  const rv = reviewConsistency(r.card);
  assert.ok(!rv.warnings.includes(CHANNEL_CARD_WARN_FA));
  assert.ok(!emptyImportant(r.card, true).includes("intl_card"));
  assert.ok(emptyImportant({ ...r.card, kind: "cloud_credit", title_fa: "اعتبار ابری" }, true).includes("intl_card"));
  const t = renderCard32(withReview(r.card), applyCardRules(r.card, { title: "", text: "", url: "" }, false).card!);
  assert.doesNotMatch(t, /کارت بین‌المللی/); assert.doesNotMatch(t, /به گفته‌ی یک کانال/);
  // a channel saying «no card» gives no warning
  const n = recheckRequirements(base({ requirements: { ...UNCHECKED_REQ, intl_card: "no" }, evidence: { req_intl_card: "کارت نمیخواد", req_src_intl_card: "post" } }));
  assert.equal(n.card.evidence.channel_card, undefined);
});

test("deep read: offer page + up to three official pages of the same domain (pricing, FAQ, docs); thin pages go to the browser", async () => {
  const site: Record<string, string> = {
    "https://acme.ai/offer": html("Acme free plan." + LONG, ["/pricing", "/faq", "https://docs.acme.ai/quickstart", "https://evil.example/pricing", "/"]),
    "https://acme.ai/pricing": html("Free tier: 10 dollars of credits. No credit card required." + LONG),
    "https://acme.ai/faq": "<html><body><div id=root></div></body></html>", // script-built: thin
    "https://docs.acme.ai/quickstart": html("Create an API key in the Console. Base URL https://api.acme.ai/v1" + LONG),
  };
  const rendered: string[] = [];
  const reader: PageReader = {
    fetch: async (u) => (site[u] ? { html: site[u]!, url: u } : null),
    render: async (u) => { rendered.push(u); return u === "https://acme.ai/faq" ? { html: html("FAQ: Is a card needed? No credit card is required." + LONG), url: u } : null; },
  };
  const links = officialLinks(site["https://acme.ai/offer"]!, "https://acme.ai/offer");
  assert.equal(links.pricing, "https://acme.ai/pricing"); assert.equal(links.faq, "https://acme.ai/faq"); assert.equal(links.docs, "https://docs.acme.ai/quickstart");
  const sum = emptyDepth();
  const pages = await readOfficialSet(base({}), reader, sum);
  assert.deepEqual(pages.map((p) => p.role), ["offer", "pricing", "faq", "docs"]);
  assert.ok(pages.every((p) => onDomain(p.url, "acme.ai")), "never another domain");
  assert.deepEqual(rendered, ["https://acme.ai/faq"]); assert.equal(sum.rendered, 1); assert.equal(sum.pages_read, 4);
});

test("deep read answer: every value only with a quote found on one official page; the API address must be on the page", () => {
  const pages = [
    { url: "https://acme.ai/pricing", html: "", text: "Free tier: 10 dollars of credits. No credit card required to start.", rendered: false, role: "pricing" as const },
    { url: "https://docs.acme.ai/quickstart", html: "", text: "Go to the Console and click Create API key. Base URL: https://api.acme.ai/v1 . Model acme-fast-2. OpenAI-compatible API. Step one sign up. Step two open the Console. Step three create a key.", rendered: false, role: "docs" as const },
  ];
  const ans = { what_you_get: { evidence: "Free tier: 10 dollars of credits", url: "https://acme.ai/pricing" },
    requirements: { intl_card: { v: "no", evidence: "No credit card required to start", url: "https://acme.ai/pricing" }, foreign_phone: { v: "no", evidence: "no phone needed at all", url: "https://acme.ai/pricing" } },
    key: { where: { v: "Console", evidence: "Go to the Console and click Create API key" }, base_url: { v: "https://api.acme.ai/v1", evidence: "Base URL: https://api.acme.ai/v1" }, model: { v: "acme-ultra", evidence: "Model acme-ultra" }, openai_compatible: { v: "yes", evidence: "OpenAI-compatible API" } },
    guide_fa: ["ثبت‌نام کنید", "به کنسول بروید", "کلید بسازید"], guide_evidence: "Step one sign up. Step two open the Console. Step three create a key.", guide_url: "https://docs.acme.ai/quickstart" };
  const { card, filled } = applyDeep(base({ kind: "api_key", access: ["api"] }), ans, pages);
  assert.equal(card.requirements!.intl_card, "no"); assert.equal(card.evidence.req_src_intl_card, "terms"); assert.equal(card.evidence.req_url_intl_card, "https://acme.ai/pricing");
  assert.equal(card.requirements!.foreign_phone, "unchecked", "a quote not on the page fills nothing");
  assert.equal(card.key_info!.where, "Console"); assert.equal(card.key_info!.base_url, "https://api.acme.ai/v1"); assert.equal(card.key_info!.model, null, "a model id not on the page stays empty");
  assert.equal(card.key_info!.openai_compatible, "yes");
  assert.equal(card.guide_fa!.length, 3); assert.equal(card.guide_url, "https://docs.acme.ai/quickstart");
  assert.ok(card.evidence.what_official); assert.ok(filled >= 6);
});

test("targeted search: TinyFish first, Tavily on 429, never a paid answer (402 stops), only the official domain, 25 a day", async () => {
  const calls: string[] = [];
  const http: HttpGetJson = async (url, init) => {
    calls.push(url.startsWith("https://api.search.tinyfish.ai") ? "tinyfish" : "tavily");
    if (url.startsWith("https://api.search.tinyfish.ai")) { assert.equal(init.headers["X-API-Key"], "k1"); assert.match(url, /include_domains=acme\.ai/); return calls.length === 1 ? { status: 200, json: { results: [{ url: "https://acme.ai/faq", title: "", snippet: "" }, { url: "https://other.com/acme", title: "", snippet: "" }] } } : { status: 429, json: {} }; }
    assert.deepEqual(JSON.parse(init.body!).include_domains, ["acme.ai"]);
    return { status: 200, json: { results: [{ url: "https://www.acme.ai/pricing", content: "" }] } };
  };
  const usage: Record<string, number> = {};
  const s = createOfficialSearch({ TINYFISH_API_KEY: "k1", TAVILY_API_KEY: "k2" }, usage, "2026-12-22", http);
  assert.deepEqual(s.keys, { tinyfish: "present", tavily: "present" });
  const a = await s.search("Acme credit card", "acme.ai", "x");
  assert.equal(a!.engine, "tinyfish"); assert.deepEqual(a!.hits.map((h) => h.url), ["https://acme.ai/faq"], "other domains dropped");
  const b = await s.search("Acme countries", "acme.ai", "x");
  assert.equal(b!.engine, "tavily"); assert.deepEqual(calls, ["tinyfish", "tinyfish", "tavily"]);
  // 402 (a wallet would be charged) is never paid: that engine stops for the run
  const pay = createOfficialSearch({ TINYFISH_API_KEY: "k1" }, {}, "d", async () => ({ status: 402, json: {} }));
  assert.equal(await pay.search("q", "acme.ai", "x"), null);
  // the fixed cap of 25 a day holds (counted across runs in the shared state)
  const full = createOfficialSearch({ TINYFISH_API_KEY: "k1" }, { d: 25 }, "d", http);
  await assert.rejects(full.search("q", "acme.ai", "x"), SearchStop);
  assert.equal(siteDomain("https://console.sakana.ai/get-started"), "sakana.ai"); assert.equal(siteDomain("https://www.example.co.uk/x"), "example.co.uk");
  assert.ok(!onDomain("http://acme.ai/x", "acme.ai")); assert.ok(!onDomain("https://acme.ai.evil.com/x", "acme.ai"));
});

test("reviewer: «همیشه رایگان» with limited stock or a preview model is «ناتمام» (cards 1 and 4)", () => {
  const c1 = base({ category: "always_free", what_you_get_fa: "۳ کامپیوتر همیشه روشن با ۲ هسته\nموجودی محدود" });
  const c4 = base({ category: "always_free", what_you_get_fa: "۱۰ نسل رایگان برای مدل‌های Kling 4.5 Preview و Seedance 2.6" });
  for (const c of [c1, c4]) assert.ok(reviewConsistency(c).issues.some((x) => x.includes("همیشه رایگان")));
  assert.equal(reviewConsistency(base({ category: "always_free", what_you_get_fa: "۵۰ پیام در روز" })).issues.length, 0);
});

test("reviewer: a key card without «کلید از کجا» or «نشانی اتصال» is «ناتمام» (cards 6 and 9)", () => {
  const c6 = base({ kind: "api_key", access: ["api"], key_info: { where: null, base_url: null, model: "DeepSeek V4.1 Flash", openai_compatible: "unchecked" } });
  const c9 = base({ kind: "api_key", access: ["api"], key_info: { where: "Console", base_url: null, model: "Fugu Max v2", openai_compatible: "yes" } });
  assert.deepEqual(reviewConsistency(c6).issues.filter((x) => x.startsWith("کارت کلید")).length, 2);
  assert.deepEqual(reviewConsistency(c9).issues.filter((x) => x.startsWith("کارت کلید")), ["کارت کلید بدون «نشانی اتصال»"]);
});

test("reviewer: the text says a requirement but its line is «بررسی نشده» (card 8: countries; card 7: partner universities, documents on request)", () => {
  const c8 = base({ kind: "student", what_you_get_fa: "۱۲ ماه رایگان\nاین پلن فقط برای کشورهای خاصه." });
  // س-۱۲۷: a missing region quote no longer makes a card «ناتمام»
  assert.ok(!reviewConsistency(c8).issues.some((x) => x.includes("فقط کشورهای خاص")));
  const c7 = base({ kind: "student", requirements: { ...UNCHECKED_REQ, edu_email: "yes" }, what_you_get_fa: "فقط برای دانشجویان ثبت‌نام شده در دانشگاه‌های مشارکت‌کننده.", guide_fa: ["داشتن ۱۸ سال", "ثبت‌نام در یک دانشگاه عضو برنامه", "ارائه مدارک اثبات وضعیت دانشجویی در صورت درخواست"] });
  const r7 = reviewConsistency(c7).issues;
  assert.ok(r7.some((x) => x.includes("فقط دانشگاه‌های عضو برنامه"))); assert.ok(r7.some((x) => x.includes("آپلود مدرک")));
  // the official page fills both lines (code only) and the issues go away
  const filled = applyDeep(c7, {}, [{ url: "https://kiro.dev/students/terms/", html: "", rendered: false, role: "pricing", text: "You must be enrolled at a participating university. We may ask you to provide proof of student status upon request." }]).card;
  assert.equal(filled.extra_req!.partner_schools, "yes"); assert.equal(filled.requirements!.docs_upload, "yes"); assert.equal(filled.evidence.req_docs_upload_on_request, "1");
  assert.equal(reviewConsistency(filled).issues.length, 0);
  const t = renderCard32(filled, applyCardRules(filled, { title: "", text: "", url: "" }, false).card!);
  assert.match(t, /آپلود مدرک یا تأیید دانشگاه: بله \(فقط در صورت درخواست\)/); assert.match(t, /فقط دانشگاه‌های عضو برنامه: بله/);
});

test("س-۱۲۷: a guide step to Billing with an unknown card line is no longer «ناتمام» and shows no card warning", () => {
  const c9 = base({ kind: "api_key", access: ["api"], key_info: { where: "Console", base_url: "https://api.sakana.ai/v1", model: "Fugu", openai_compatible: "yes" }, guide_fa: ["به console.sakana.ai بروید", "ثبت‌نام کنید", "از بخش Billing، طرح مورد نظر خود را انتخاب کنید"] });
  const r = reviewConsistency(c9);
  assert.ok(!r.warnings.includes(MAYBE_CARD_WARN_FA)); assert.ok(!r.issues.some((x) => x.includes("پرداخت")));
  assert.equal(reviewConsistency({ ...c9, requirements: { ...UNCHECKED_REQ, intl_card: "no" } }).warnings.length, 0);
});

test("completeness gate: no what-you-get, no official card yes/no, fewer than 3 official steps, or a key card without address/model → «تکمیل»", () => {
  const ok = base({ requirements: { ...UNCHECKED_REQ, intl_card: "no" }, guide_fa: ["a", "b", "c"], guide_official: true, evidence: { what_you_get_fa: "$10", req_intl_card: "No credit card required", req_src_intl_card: "terms", guide: "Sign up, verify, use" } });
  assert.deepEqual(gateMissing(ok), []);
  // س-۱۲۷: the card line is out of the gate
  assert.deepEqual(gateMissing({ ...ok, requirements: UNCHECKED_REQ, evidence: { ...ok.evidence, req_src_intl_card: "post" } }), []);
  assert.deepEqual(gateMissing({ ...ok, sources: ["vav-acme"], evidence: { ...ok.evidence, req_src_intl_card: "post" } }), [], "the company's own post is official");
  assert.deepEqual(gateMissing({ ...ok, guide_fa: ["a", "b"] }), ["سه قدم راهنمای رسمی"]);
  assert.deepEqual(gateMissing({ ...ok, kind: "api_key", key_info: { where: "Console", base_url: null, model: null, openai_compatible: "unchecked" } }), ["نشانی اتصال", "اسم دقیق مدل"]);
  // gated cards never go public; they carry «تکمیل» in the private list
  const g = withGate(withReview(base({})));
  const rv = routeCards([g], new OfferIndex(), false, NOW, () => null);
  assert.equal(rv.publicCards.length, 0); assert.equal(rv.toReview[0]!.label, "تکمیل");
  const pass = withGate(withReview(ok));
  assert.equal(routeCards([pass], new OfferIndex(), false, NOW, () => null).publicCards.length, 1);
});

test("fill rate: share of fields filled with an official quote", () => {
  const empty = base({});
  const full = base({ sources: ["vav-acme"], requirements: { intl_card: "no", foreign_phone: "no", edu_email: "no", docs_upload: "no", region_only: "no" }, guide_fa: ["a", "b", "c"],
    evidence: { what_you_get_fa: "$10", guide: "g", ...Object.fromEntries(["intl_card", "foreign_phone", "edu_email", "docs_upload", "region_only"].flatMap((k) => [[`req_${k}`, "x"], [`req_src_${k}`, "terms"]])) } });
  assert.deepEqual(fillRate([empty]), { fields: 7, filled: 0, pct: 0 });
  assert.deepEqual(fillRate([full]), { fields: 7, filled: 7, pct: 100 });
});

test("deepenCard: pages → one AI read → searches only for what is still empty → one AI read of the pages found", async () => {
  const site: Record<string, string> = {
    "https://acme.ai/offer": html("Acme free plan for developers." + LONG, ["/pricing"]),
    "https://acme.ai/pricing": html("Free tier: 10 dollars of credits." + LONG),
    "https://acme.ai/help/cards": html("Do I need a credit card? No, a credit card is not required for the free tier." + LONG),
  };
  const reader: PageReader = { fetch: async (u) => (site[u] ? { html: site[u]!, url: u } : null) };
  const { chain, asked } = chainOf([
    JSON.stringify({ what_you_get: { evidence: "Free tier: 10 dollars of credits", url: "https://acme.ai/pricing" } }),
    JSON.stringify({ requirements: { intl_card: { v: "no", evidence: "No, a credit card is not required for the free tier", url: "https://acme.ai/help/cards" } } }),
  ]);
  const q: string[] = [];
  const search = createOfficialSearch({ TINYFISH_API_KEY: "k" }, {}, "d", async (url) => { q.push(new URL(url).searchParams.get("query")!); return { status: 200, json: { results: [{ url: "https://acme.ai/help/cards" }] } }; });
  const sum = emptyDepth();
  const c = await deepenCard(base({ kind: "cloud_credit", title_fa: "اعتبار ابری", evidence: { what_you_get_fa: "$10", channel_card: "کارت میخواد" } }), { chain, reader, search, searchPerCard: 3 }, sum);
  assert.equal(asked.length, 2); assert.equal(c.requirements!.intl_card, "no"); assert.equal(c.evidence.req_url_intl_card, "https://acme.ai/help/cards");
  assert.equal(q.length, 1, "what-you-get was found on the pages, so only the card was searched"); assert.match(q[0]!, /credit card/);
  assert.equal(sum.searches, 1); assert.equal(sum.search_pages, 1); assert.equal(c.terms_url, "https://acme.ai/pricing");
  assert.equal(reviewConsistency(c).warnings.length, 0, "the official «no» clears the channel warning");
});

test("no search key in the repository secrets: no search is tried or counted", async () => {
  const reader: PageReader = { fetch: async () => null };
  const { chain } = chainOf([]);
  const s = createOfficialSearch({}, {}, "d", async () => { throw new Error("must not be called"); });
  assert.deepEqual(s.keys, { tinyfish: "missing", tavily: "missing" });
  const sum = emptyDepth();
  await deepenCard(base({}), { chain, reader, search: s }, sum);
  assert.equal(sum.searches, 0);
});

test("card 7 kept: a source link that is the terms page stays the terms page; the source becomes the offer page above it", async () => {
  const site: Record<string, string> = {
    "https://kiro.dev/students/": html("Kiro for Students. Up to 1,000 credits per month." + LONG, ["/faq/"]),
    "https://kiro.dev/students/terms/": html("Students enrolled at a participating university. Proof of student status upon request." + LONG),
    "https://kiro.dev/faq/": html("FAQ." + LONG),
  };
  const reader: PageReader = { fetch: async (u) => (site[u] ? { html: site[u]!, url: u } : null) };
  const { chain } = chainOf([JSON.stringify({})]);
  const c = await deepenCard(base({ kind: "student", official_url: "https://kiro.dev/students/terms/" }), { chain, reader }, emptyDepth());
  assert.equal(c.official_url, "https://kiro.dev/students/"); assert.equal(c.terms_url, "https://kiro.dev/students/terms/");
  assert.equal(c.extra_req!.partner_schools, "yes");
});
