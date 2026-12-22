// Q73 / Q74 (manager, 2026-12-21 23:54): queue retry when the first AI service is busy; requirement quotes must name the
// requirement and its direction; token/key/gateway text → «کلید ای‌پی‌آی»; «until <date>» is never «همیشه رایگان».
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { ChainCfg, HttpPost } from "../src/ai/chain.js";
import { finishExtract } from "../src/ai/extract.js";
import { busyFor, emptyAiState, runAi, RETRY_MAX } from "../src/ai/index.js";
import { apiKindByText, applyTerms, quoteDirection, readRequirements, recheckRequirements, untilDate, UNCHECKED_REQ } from "../src/ai/details.js";
import type { AiItem, Candidate } from "../src/ai/types.js";
import type { ScreenOut } from "../src/ai/screen.js";

const root = new URL("../../", import.meta.url);
const chainCfg = async () => JSON.parse(await readFile(new URL("config/ai-chain.json", root), "utf8")) as ChainCfg;
const item = (p: Partial<AiItem> & Pick<AiItem, "id" | "text">): AiItem => ({ source_id: "s", source_group: "dal", source_kind: "channel", url: "https://x.example.com/p", title: "", links: [], flags: [], provider: null, published_at: "2026-12-19T08:00:00Z", collected_at: "2026-12-19T09:00:00Z", ...p });
const S = { id: "i", label: "free", fake_card: false, gmail_2fa: false, multi_account: false, relay_station: false, evidence: "x", drop: null, reason: "" } as unknown as ScreenOut;
const CTX = { stripParams: [], officialHosts: [], persianSource: false, now: new Date("2026-12-21T10:00:00Z") };
const PADDLE = "Paddle.com is the merchant of record for our subscriptions and credit packs and handles checkout, card processing, invoicing and sales tax.";
// the real official text behind sample card 6 (Inferaft), shortened
const INFERAFT = "Inferaft pricing. Free until March 30, 2027: 5M tokens a day on DeepSeek V4.1 Flash, without a plan or a card. Resets at 00:00 UTC. Other 14 models are pay as you go.";

test("Q74: a «yes» or «no» needs a quote that names the requirement and says which way; the paid-plan payment sentence says neither", () => {
  assert.equal(quoteDirection("intl_card", PADDLE), null);
  assert.equal(quoteDirection("intl_card", "without a plan or a card."), "no");
  assert.equal(quoteDirection("intl_card", "No credit card required."), "no");
  assert.equal(quoteDirection("intl_card", "A valid credit card is required to start the trial."), "yes");
  assert.equal(quoteDirection("intl_card", "No sign-up needed."), null); // a negation word alone is not enough
  assert.equal(quoteDirection("foreign_phone", "Phone verification required"), "yes");
  assert.equal(quoteDirection("region_only", "Only available in the US and Canada."), "yes");
  assert.equal(quoteDirection("edu_email", "Sign up with your university email."), "yes");
  assert.equal(quoteDirection("intl_card", "بدون نیاز به کارت بین‌المللی"), "no");
  const r = readRequirements({ intl_card: { v: "no", evidence: PADDLE } }, `pricing page\n${PADDLE}`);
  assert.equal(r.req.intl_card, "unchecked");
});

test("Q74: card 6 — the terms page's payment sentence never replaces the post's «without a plan or a card.»", () => {
  const c = { id: "c6", item_id: "i6", official_url: "https://inferaft.com/pricing", requirements: { ...UNCHECKED_REQ, intl_card: "no" }, needs_vpn: "unknown", evidence: { req_intl_card: "without a plan or a card." } } as unknown as Candidate;
  const out = applyTerms(c, { requirements: { intl_card: { v: "no", evidence: PADDLE } } }, `Terms.\n${PADDLE}`, "https://inferaft.com/terms");
  assert.equal(out.requirements!.intl_card, "no");
  assert.equal(out.evidence.req_intl_card, "without a plan or a card.");
  // a stored card that kept the payment sentence as its quote is re-checked to «بررسی نشده» (no AI call)
  const stored = { ...c, evidence: { req_intl_card: PADDLE } } as unknown as Candidate;
  const rc = recheckRequirements(stored);
  assert.equal(rc.card.requirements!.intl_card, "unchecked"); assert.equal(rc.changed, 1); assert.equal(rc.kept, 0);
  // س-۱۱۷ fix 4: the post's quote counts only when the post is the company's own (official source)
  assert.equal(recheckRequirements({ ...c, sources: ["vav-inferaft"] } as Candidate).kept, 1);
  assert.equal(recheckRequirements({ ...c, sources: ["ghd-token-fbi-data"] } as Candidate).kept, 0);
  // an older card with only card_needed and its quote is checked the same way
  const old = { id: "o", item_id: "o", sources: ["vav-x"], card_needed: "no", needs_vpn: "unknown", evidence: { card_needed: "No credit card required." } } as unknown as Candidate;
  const ro = recheckRequirements(old); assert.equal(ro.kept, 1); assert.equal(ro.card.requirements!.intl_card, "no");
  const old2 = { ...old, evidence: { card_needed: "Credits valid for 30 days." } } as unknown as Candidate;
  const r2 = recheckRequirements(old2); assert.equal(r2.changed, 1); assert.equal(r2.card.card_needed, "unknown");
});

test("Q74: token allowance, key, gateway or endpoint → «کلید ای‌پی‌آی» / «ای‌پی‌آی»; «until <date>» → never always free, expiry filled", () => {
  assert.ok(apiKindByText("5M tokens a day on DeepSeek V4.1 Flash"));
  assert.ok(apiKindByText("Inferaft（DeepSeek V4.1 Flash 每日免费网关）"));
  assert.ok(apiKindByText("base_url: https://api.example.com/v1"));
  assert.ok(!apiKindByText("۱۲ ماه اشتراک رایگان طرح Granola Business"));
  assert.deepEqual(untilDate("Free until March 30, 2027: 5M tokens a day"), { date: "2027-03-30", quote: "until March 30, 2027" });
  assert.equal(untilDate("活动截至2027年3月30日")!.date, "2027-03-30");
  assert.equal(untilDate("رایگان تا ۱ ژانویه")!.date, "0000-01-01"); // year-less: Q70 decides the year from the post date
  assert.equal(untilDate("free forever"), null);
  const r = finishExtract(item({ id: "i6", text: INFERAFT, links: ["https://inferaft.com/pricing"] }), S, {
    provider: "Inferaft", title_fa: "دسترسی رایگان به مدل DeepSeek V4.1 Flash در Inferaft", official_url: "https://inferaft.com/pricing", category: "always_free",
    what_you_get_fa: "دریافت ۵ میلیون توکن روزانه برای مدل DeepSeek V4.1 Flash", kind: "tool_app", access: ["web"], card_needed: "no",
    requirements: { intl_card: { v: "no", evidence: "without a plan or a card." } },
    evidence: { provider: "Inferaft", what_you_get_fa: "5M tokens a day on DeepSeek V4.1 Flash", category: "Free until March 30, 2027", card_needed: "without a plan or a card." },
  }, CTX, ["https://inferaft.com/pricing"]);
  assert.ok(r.ok);
  assert.equal(r.candidate.kind, "api_key"); assert.deepEqual(r.candidate.access, ["api"]);
  assert.equal(r.candidate.category, "temporary_or_conditional");
  assert.equal(r.candidate.expires_at, "2027-03-30");
  // س-۱۱۷ fix 4: this text came from a list, not the company's own post → «بررسی نشده»
  assert.equal(r.candidate.requirements!.intl_card, "unchecked");
});

test("Q73: rejected only while the first service was busy → kept in the queue, at most twice, then «ناتمام» in private review", async () => {
  const cfg = { ...(await chainCfg()), dedupe_before_ai: false, extract_batch_size: 1, retry_per_run: 1 };
  const ok = (content: string) => ({ status: 200, body: { choices: [{ message: { content } }], usage: { total_tokens: 100 } } });
  const post = (async (url: string) => {
    const host = new URL(url).hostname;
    const r = host === "generativelanguage.googleapis.com" ? { status: 503, body: {} } : ok("{}");
    return { status: r.status, headers: new Headers(), text: async () => JSON.stringify(r.body) };
  }) as unknown as HttpPost;
  const ENV = { MAIN_API_KEY: "k-main-xxxxxxxxxxxxxxxx", GEMINI_API_KEY: "k-gem-xxxxxxxxxxxxxxxx", GROQ_API_KEY: "k-groq-xxxxxxxxxxxxxxx" };
  const a = item({ id: "a", text: "Acme gives 5M tokens a day free" }), b = item({ id: "b", text: "Beta gives 1M tokens a day free" });
  const pre = new Map([["a", S], ["b", S]]);
  const run = (queue: AiItem[]) => runAi({ cfg, env: ENV, queue, state: emptyAiState(), ctx: { stripParams: [], officialHosts: [], now: new Date() }, persianSources: new Set(), post, sleep: async () => {}, prescreened: pre });
  let r = await run([a, b]);
  assert.equal(r.summary.retry!.requeued, 2); assert.equal(r.summary.rejected, 0); assert.equal(r.queue.length, 2);
  assert.equal(r.queue[0]!.ai_retry, 1);
  r = await run(r.queue); // retry_per_run 1: one retried, the other waits
  assert.equal(r.summary.retry!.retried, 1); assert.equal(r.queue.length, 2);
  const un: string[] = [];
  for (let k = 0; k < 4; k++) { r = await run(r.queue); un.push(...r.unfinished.map((u) => u.item_id)); assert.equal(r.summary.rejected, 0); }
  assert.deepEqual([...un].sort(), ["a", "b"]); assert.equal(r.queue.length, 0);
  // never dropped as «rejected»; after two retries each item goes to the private review list as «ناتمام»
  assert.equal(RETRY_MAX, 2);
  assert.ok(busyFor([{ tag: "x,a", stage: "extract", service: "gemini", model: "m", ms: 1, status: 429, outcome: "error", chars: 0, cached_tokens: 0 }], "a", "gemini"));
  assert.ok(!busyFor([{ tag: "x,a", stage: "extract", service: "gemini", model: "m", ms: 1, status: 400, outcome: "error", chars: 0, cached_tokens: 0 }], "a", "gemini"));
});

test("Q74: a key card whose terms page gives no steps reads the quick-start of the same domain, inside the same cap", async () => {
  const { readTermsStep } = await import("../src/ai/index.js");
  const { Chain } = await import("../src/ai/chain.js");
  const cfg = await chainCfg();
  const pages: Record<string, string> = {
    "https://acme.ai/pricing": `<html><body><p>Acme free tier: 1M tokens a day for every account, no payment needed at all here.</p><a href="/terms">Terms</a><a href="/docs/quickstart">Quickstart</a></body></html>`,
    "https://acme.ai/terms": `<html><body><p>${"These terms govern your use of the Acme service and all related products. ".repeat(3)}</p></body></html>`,
    "https://acme.ai/docs/quickstart": `<html><body><p>Step 1: Create an account at acme.ai. Step 2: Open the API keys page and create a key. Step 3: Call https://api.acme.ai/v1 with the key.</p></body></html>`,
  };
  const ok = (content: string) => ({ status: 200, body: { choices: [{ message: { content } }], usage: { total_tokens: 100 } } });
  const post = (async (_url: string, init: { body: string }) => {
    const body = init.body;
    const r = body.includes("docs/quickstart")
      ? ok(JSON.stringify({ requirements: {}, guide_fa: ["در acme.ai حساب بساز", "صفحه‌ی کلیدها را باز کن و کلید بساز", "با کلید به نشانی اتصال درخواست بفرست"], guide_evidence: "Step 2: Open the API keys page and create a key." }))
      : ok(JSON.stringify({ requirements: {}, guide_fa: [], guide_evidence: "" }));
    return { status: r.status, headers: new Headers(), text: async () => JSON.stringify(r.body) };
  }) as unknown as HttpPost;
  const ENV = { MAIN_API_KEY: "k-main-xxxxxxxxxxxxxxxx", GEMINI_API_KEY: "k-gem-xxxxxxxxxxxxxxxx", GROQ_API_KEY: "k-groq-xxxxxxxxxxxxxxx" };
  const chain = new Chain(cfg, { env: ENV, post, state: emptyAiState(), sleep: async () => {} });
  const cards = [{ id: "c", item_id: "k", kind: "api_key", official_url: "https://acme.ai/pricing", requirements: { ...UNCHECKED_REQ }, needs_vpn: "unknown", evidence: {}, guide_fa: [] } as unknown as Candidate];
  const fetched: string[] = [];
  const sum = {} as Parameters<typeof readTermsStep>[3];
  await readTermsStep(chain, cards, { max: 3, fetch: async (u) => { fetched.push(u); return pages[u] ? { html: pages[u]!, url: u } : null; } }, sum);
  assert.equal(cards[0]!.guide_fa!.length, 3);
  assert.equal(cards[0]!.guide_url, "https://acme.ai/docs/quickstart");
  assert.equal(sum.terms_read, 2);
  // with a cap of 1 the guide page is not read
  const c2 = [{ ...cards[0]!, guide_fa: [], guide_url: undefined, terms_read: false } as unknown as Candidate];
  const s2 = {} as Parameters<typeof readTermsStep>[3];
  await readTermsStep(chain, c2, { max: 1, fetch: async (u) => (pages[u] ? { html: pages[u]!, url: u } : null) }, s2);
  assert.equal(s2.terms_read, 1); assert.equal(c2[0]!.guide_fa!.length, 0);
});

test("Q74: the key-card rule ignores context sizes, keys that are not needed, and game keys", () => {
  assert.ok(!apiKindByText("مدل INTELLECT-4 با طول کانتکست 1048576 توکن"));
  assert.ok(!apiKindByText("دریافت کلید بازی رایگان از Lenovo Legion"));
  assert.ok(!apiKindByText("استفاده بدون نیاز به کارت بانکی یا کلید API"));
  assert.ok(apiKindByText("دریافت ۱۰۰ میلیون توکن رایگان روزانه"));
  assert.ok(apiKindByText("Jina AI 1000万 توکن رایگان برای هر کلید API"));
  assert.ok(apiKindByText("دریافت کلید API برای مدل Claude"));
});
