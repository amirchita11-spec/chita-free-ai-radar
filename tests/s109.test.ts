import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Chain, DailyStop, stopAt, type ChainCfg, type HttpPost } from "../src/ai/chain.js";
import { emptyAiState } from "../src/ai/index.js";
import { applyCardRules, cardText } from "../src/output/cards.js";
import { AGENTROUTER_URL } from "../src/output/rules.js";
import type { Candidate } from "../src/ai/types.js";
const root = new URL("../../", import.meta.url);
const chainCfg = async () => JSON.parse(await readFile(new URL("config/ai-chain.json", root), "utf8")) as ChainCfg;
const ENV = { MAIN_API_KEY: "k-main-xxxxxxxxxxxxxxxx", GEMINI_API_KEY: "k-gem-xxxxxxxxxxxxxxxx", GROQ_API_KEY: "k-groq-xxxxxxxxxxxxxxx" };
const okPost: HttpPost = async () => ({ status: 200, headers: new Headers(), text: async () => JSON.stringify({ choices: [{ message: { content: "[]" } }], usage: { total_tokens: 10 } }) });

test("S-109: config — temperature fixed, batch and dedupe back off after the failed test, 80% stop, 24 h review, AI switch untouched by this test", async () => {
  const c = await chainCfg();
  assert.equal(c.extract_batch_size, 3); assert.equal(c.dedupe_before_ai, true); // س-۱۲۰: batch 3 (a batch of five ran past the wait limit) assert.equal(c.ai_enabled, true); // س-۱۱۰: go-live test 50608563614 passed → on (24 h review only)
  assert.equal(c.daily_stop_ratio, 0.8); assert.ok((c.review_only_hours ?? 0) >= 24); // س-۱۱۱: held above 24 until the manager approves publication
  const g = c.screen.find((l) => l.id === "gemini")!;
  assert.equal(stopAt(g, c.daily_stop_ratio), 360); // 80% of the lower cap (official limit not published → our 450)
  assert.equal(stopAt({ ...g, official_daily_limit: 300 }, 0.8), 240);
  assert.equal(stopAt({ ...g, daily_request_cap: null, official_daily_limit: null }, 0.8), null);
});

test("S-109: the whole AI step stops at 80% of the Gemini cap (no fallback to other services)", async () => {
  const cfg = await chainCfg();
  const state = emptyAiState();
  const c = new Chain(cfg, { env: ENV, post: okPost, state, sleep: async () => {} });
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date());
  state.usage.gemini = { [day]: { tokens: 0, calls: 359 } };
  await c.chat("screen", [{ role: "user", content: "x" }], 10); // 360th request still goes
  await assert.rejects(c.chat("screen", [{ role: "user", content: "x" }], 10), DailyStop);
  await assert.rejects(c.chat("extract", [{ role: "user", content: "x" }], 10), DailyStop);
});

test("S-109: rule 8 — an AgentRouter candidate becomes the fixed card, main address only", () => {
  const c = { provider: "AgentRouter", title_fa: "اعتبار", official_url: "https://agentrouter.org/register", what_you_get_fa: "۲۰۰ دلار", conditions_fa: [], steps_fa: [], section: "main", warning_level: "none", multi_account_converted: false } as unknown as Candidate;
  const r = applyCardRules(c, { title: "x", text: "AgentRouter https://agentrouter.org/register?aff=Xy12", url: "https://example.org/a" }, false);
  assert.ok(r.card); assert.equal(r.card!.link, AGENTROUTER_URL); assert.equal(r.card!.section, "warning");
  assert.doesNotMatch(cardText(r.card!), /aff=/);
});
