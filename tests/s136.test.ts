// س-۱۳۶ (answer 98-b): separate search counters — hourly 15, queue 10, shared total 25.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createOfficialSearch, SearchStop, type HttpGetJson } from "../src/ai/search.js";
import { hourlySearchLane } from "../src/ai/search-lane.js";
import type { AiState } from "../src/ai/index.js";

const ok: HttpGetJson = async () => ({ status: 200, json: { results: [{ url: "https://acme.ai/a" }] } });

test("hourly lane: queue searches no longer eat the hourly 15", async () => {
  const total = { d: 6 }; // the queue already used 6 today
  const lane = { d: 0 };
  const s = createOfficialSearch({ TINYFISH_API_KEY: "k" }, total, "d", ok, 25, { usage: lane, cap: 15 });
  assert.equal(s.left(), 15);
  for (let i = 0; i < 15; i++) await s.search("q", "acme.ai", "p");
  assert.equal(lane.d, 15); assert.equal(total.d, 21);
  await assert.rejects(s.search("q", "acme.ai", "p"), SearchStop);
  assert.equal(s.left(), 0);
});

test("shared total 25 still holds over the lane", async () => {
  const s = createOfficialSearch({ TINYFISH_API_KEY: "k" }, { d: 25 }, "d", ok, 25, { usage: { d: 2 }, cap: 15 });
  assert.equal(s.left(), 0);
  await assert.rejects(s.searchOpen("q", "p"), /daily search cap 25/);
});

test("no lane: old behaviour unchanged", async () => {
  const total = { d: 24 };
  const s = createOfficialSearch({ TINYFISH_API_KEY: "k" }, total, "d", ok);
  await s.search("q", "acme.ai", "p");
  assert.equal(total.d, 25);
  await assert.rejects(s.search("q", "acme.ai", "p"), SearchStop);
});

test("hourly lane starts from total minus queue on the first day and prunes old days", () => {
  const st = { search_usage: { "2026-12-27": 9 }, complete_usage: { "2026-12-27": { searches: 5 } }, search_hourly_usage: { "2026-12-01": 3 } } as unknown as AiState;
  const lane = hourlySearchLane(st, "2026-12-27", new Date("2026-12-27T00:00:00Z"));
  assert.equal(lane["2026-12-27"], 4);
  assert.equal(lane["2026-12-01"], undefined);
  lane["2026-12-27"] = 7;
  assert.equal(hourlySearchLane(st, "2026-12-27", new Date("2026-12-27T00:00:00Z"))["2026-12-27"], 7);
});
