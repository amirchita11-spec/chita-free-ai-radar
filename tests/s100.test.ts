import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { Chain } from "../src/ai/chain.js";
import { EXTRACT_BATCH_SYSTEM, EXTRACT_SYSTEM, extractMany } from "../src/ai/extract.js";
import { clusterDuplicates } from "../src/ai/dedupe.js";
import { countOutcome, countScreen, emptyAiState } from "../src/ai/index.js";
import type { ScreenOut } from "../src/ai/screen.js";
import type { AiItem } from "../src/ai/types.js";

const item = (p: Partial<AiItem>): AiItem => ({ id: "a", source_id: "s1", source_group: "dal", source_kind: "channel", url: "https://t.me/x/1", title: "", text: "", links: [], flags: [], provider: null, published_at: null, collected_at: "2026-12-19T10:00:00.000Z", ...p });
const scr = (id: string): ScreenOut => ({ id, label: "free", fake_card: false, gmail_2fa: false, multi_account: false, relay_station: false, evidence: "1000 requests per day", drop: null, reason: "screen: free" });
const ctx = { stripParams: [], officialHosts: [], persianSource: false, now: new Date("2026-12-19T10:00:00.000Z") };
const answer = (id: string, n: string) => ({ id, provider: "example.ai", title_fa: "پیشنهاد", official_url: "https://example.ai/pricing", category: "always_free", domains: ["text"], what_you_get_fa: `${n} درخواست در روز`, expires_at: null,
  needs_vpn: "unknown", phone: "unknown", card_needed: "unknown", steps_fa: [], single_account_possible: true, conditions: [], activity_rule: null,
  evidence: { provider: "example.ai", what_you_get_fa: `${n} requests per day` } });

test("S-100: run-5 extraction prompt unchanged; the batch prompt only changes the answer shape", () => {
  assert.equal(createHash("sha256").update(EXTRACT_SYSTEM).digest("hex"), "850536aa21412fc83b3ea07f8c25b9b8e3f62595eced9424baf2c9918f14a9c0"); // س-۱۱۴: run-5 text + spec 3.2 details (manager 2026-12-21 17:20)
  assert.notEqual(EXTRACT_BATCH_SYSTEM, EXTRACT_SYSTEM);
  assert.match(EXTRACT_BATCH_SYSTEM, /ONE JSON array/);
  assert.match(EXTRACT_BATCH_SYSTEM, /never mix facts, quotes or links between posts/);
  const head = EXTRACT_SYSTEM.slice(0, EXTRACT_SYSTEM.indexOf("Answer with exactly ONE JSON object"));
  assert.ok(EXTRACT_BATCH_SYSTEM.startsWith(head));
});

test("S-100: batch extraction — one request for several posts; a post missing from the answer falls back to its own request; same code checks", async () => {
  const a = item({ id: "a", text: "example.ai gives 1000 requests per day", links: ["https://example.ai/pricing"] });
  const b = item({ id: "b", text: "example.ai gives 500 requests per day", links: ["https://example.ai/pricing"] });
  const c = item({ id: "c", text: "example.ai gives 200 requests per day", links: ["https://example.ai/pricing"] });
  const calls: string[] = [];
  const chain = { chat: async (_k: string, msgs: { content: string }[]) => {
    calls.push(msgs[0]!.content === EXTRACT_SYSTEM ? "single" : "batch");
    if (msgs[0]!.content === EXTRACT_SYSTEM) return { text: JSON.stringify(answer("x", "200")), service: "gemini", model: "m" };
    return { text: JSON.stringify([answer("a", "1000"), answer("b", "999")]), service: "gemini", model: "m" }; // c missing; b's number not in its post
  } } as unknown as Chain;
  const out = await extractMany(chain, [a, b, c].map((i) => ({ item: i, s: scr(i.id), ctx })));
  assert.deepEqual(calls, ["batch", "single"]);
  assert.equal(out[0]!.ok, true);
  assert.equal(out[1]!.ok, false); // unbacked number → rejected by the same evidence rule
  assert.equal(out[2]!.ok, true);
  if (out[0]!.ok) assert.match(out[0]!.candidate.ai.extract, /batch 3/);
});

test("S-100: duplicates before Gemini — same main link or almost the same text; other numbers or official pages are kept", () => {
  const long = "Big news: Example AI now gives every developer one thousand free API requests per day on its new model, no card needed, sign up on the website today";
  const q = [
    item({ id: "1", source_id: "c1", text: long + " 1000/day", official_key: "example.ai/pricing" }),
    item({ id: "2", source_id: "c2", text: long + " 1000/day!!", official_key: null }), // almost the same text
    item({ id: "3", source_id: "c3", text: "Example AI free tier: 1000 requests per day, details in the link", official_key: "example.ai/pricing" }), // same link, little shared text
    item({ id: "4", source_id: "c4", text: long + " 5000/day", official_key: null }), // other number → another offer
    item({ id: "5", source_id: "off", source_kind: "official", text: long + " 1000/day", official_key: "example.ai/pricing" }),
    item({ id: "6", source_id: "c5", text: "Example AI: one thousand free API requests per day on its new model, no card needed — sign up today 1000/day", official_key: "example.ai/pricing" }),
  ];
  const d = clusterDuplicates(q);
  assert.equal(d.dupOf.get("2"), "1");
  assert.equal(d.dupOf.has("3"), false);
  assert.equal(d.dupOf.has("4"), false);
  assert.equal(d.dupOf.has("5"), false);
  assert.equal(d.dupOf.get("6"), "1");
  assert.deepEqual(d.reps.map((i) => i.id), ["1", "3", "4", "5"]);
});

test("S-100: per-source counts for the 24-hour review (share of free/trial, yield per source)", () => {
  const st = emptyAiState();
  const i = item({ id: "a", source_id: "s1" });
  countScreen(st, i, scr("a"));
  countScreen(st, i, { ...scr("a"), label: "irrelevant" });
  countScreen(st, i, { ...scr("a"), drop: "fake_card" });
  countOutcome(st, i, null, "duplicate of x (S-100)");
  assert.deepEqual(st.yield!.s1, { screened: 3, free: 1, trial: 0, irrelevant: 1, dropped: 1, candidates: 0, duplicates: 1 });
});
