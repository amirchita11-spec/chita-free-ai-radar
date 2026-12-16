import { test } from "node:test";
import assert from "node:assert/strict";
import { categorize, chainServices, checkService, formatLines, type Fetcher } from "../src/ai/keycheck.js";

const SECRET = "gsk_TESTSECRETVALUE1234567890abcdef";
const fake = (routes: Record<string, { status: number; body: string; headers?: Record<string, string> }>): Fetcher & { calls: string[] } => {
  const calls: string[] = [];
  const f = (async (url: string) => {
    calls.push(url);
    const r = routes[url] ?? { status: 404, body: "" };
    return { status: r.status, headers: new Headers(r.headers ?? {}), text: async () => r.body };
  }) as unknown as Fetcher & { calls: string[] };
  f.calls = calls;
  return f;
};

test("key check: missing key makes no request; output never contains the key or the body", async () => {
  const svc = { id: "groq", base_url: "https://api.groq.com/openai/v1", key_env: "GROQ_API_KEY", model: "openai/gpt-oss-20b" };
  const none = fake({});
  const r0 = await checkService(svc, {}, none);
  assert.equal(r0.key_present, false); assert.equal(none.calls.length, 0); assert.equal(r0.category, "no_key");
  const f = fake({
    "https://api.groq.com/openai/v1/models": { status: 200, body: JSON.stringify({ data: [{ id: "openai/gpt-oss-20b" }] }) },
    "https://api.groq.com/openai/v1/chat/completions": { status: 200, body: JSON.stringify({ choices: [{ message: { content: `ok ${SECRET}` } }] }), headers: { "x-ratelimit-limit-requests": "1000", "x-ratelimit-limit-tokens": "8000" } },
  });
  const r = await checkService(svc, { GROQ_API_KEY: SECRET }, f);
  assert.equal(r.responded, true); assert.equal(r.models_found["openai/gpt-oss-20b"], true);
  assert.equal(r.limits["x-ratelimit-limit-requests"], "1000");
  const text = formatLines([r], { TELEGRAM_BOT_TOKEN: false }).join("\n");
  assert.ok(!text.includes(SECRET) && !text.includes("TESTSECRET"));
  assert.match(text, /groq: key present \| responded yes/);
});

test("key check: billing demand is a STOP; auth and quota are told apart", () => {
  assert.equal(categorize(429, "Quota exceeded for metric generate_content_free_tier_requests, limit: 0"), "billing_required");
  assert.equal(categorize(400, "Please enable billing on project"), "billing_required");
  assert.equal(categorize(401, "invalid api key"), "auth");
  assert.equal(categorize(429, "rate limit reached, retry in 2s"), "quota");
  const lines = formatLines([{ id: "gemini", key_present: true, models_status: 200, models_found: {}, chat_status: 429, responded: false, category: "billing_required", limits: {} }], {});
  assert.ok(lines.some((l) => l.startsWith("STOP:")));
});

test("chain services merge screen and extract models per service", () => {
  const s = chainServices({ screen: [{ id: "main", base_url: "b", key_env: "K", model: "a" }], extract: [{ id: "main", base_url: "b", key_env: "K", models: ["a", "b", "c"] }] });
  assert.equal(s.length, 1); assert.deepEqual(s[0]!.models, ["a", "b", "c"]);
});

test("safe error code keeps only a short code word, never the message", async () => {
  const { safeErrorCode } = await import("../src/ai/keycheck.js");
  assert.equal(safeErrorCode(JSON.stringify({ error: { message: "key gsk_ABCDEFGHIJKLMNOPQRSTUV invalid", code: "rate_limit_exceeded" } })), "rate_limit_exceeded");
  assert.equal(safeErrorCode(JSON.stringify({ error: { code: "gsk_ABCDEFGHIJKLMNOPQRSTUVWX" } })), undefined);
  assert.equal(safeErrorCode("not json"), undefined);
});
