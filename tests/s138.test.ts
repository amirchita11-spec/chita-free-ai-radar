// س-۱۳۸ (answer 99): the completion queue's Gemini share is kept for it; freed when the queue has nothing to do.
import { test } from "node:test";
import assert from "node:assert/strict";
import { queueReserve, countQueueGemini, countReserveStop } from "../src/ai/reserve.js";
import { Chain, DailyStop, ReserveStop, quotaDay, type ChainCfg } from "../src/ai/chain.js";
import type { AiState } from "../src/ai/index.js";

const cfg = { gemini_per_day: 40, runs_per_day: 3 };
const noon = new Date("2026-12-27T09:00:00Z"); // 12:30 Tehran, just after the Gemini reset

test("full 40 kept at the start of the Gemini day when the queue has work", () => {
  assert.equal(queueReserve({} as AiState, cfg, true, noon), 40);
});
test("freed when the queue has nothing to do", () => {
  assert.equal(queueReserve({} as AiState, cfg, false, noon), 0);
});
test("shrinks as the queue uses its share; freed after the day's queue runs", () => {
  const st = {} as AiState;
  countQueueGemini(st, 15, noon);
  assert.equal(queueReserve(st, cfg, true, noon), 25);
  countQueueGemini(st, 5, noon); countQueueGemini(st, 0, noon);
  assert.equal(queueReserve(st, cfg, true, noon), 0);
});
test("freed between 01:00 and 08:00 UTC (no queue run left before the reset)", () => {
  assert.equal(queueReserve({} as AiState, cfg, true, new Date("2026-12-27T03:00:00Z")), 0);
  assert.equal(queueReserve({} as AiState, cfg, true, new Date("2026-12-27T00:05:00Z")), 40);
});

function chainAt(used: number, reserve?: Record<string, number>) {
  const link = { id: "gemini", key_env: "K", daily_request_cap: 450, quota_tz: "America/Los_Angeles", models: ["m"] };
  const c = { ai_budget_ms: 1000, max_calls_per_run: 5, daily_stop_ratio: 0.8, screen: [link], extract: [link] } as unknown as ChainCfg;
  const state = { usage: { gemini: { [quotaDay(noon, "America/Los_Angeles")]: { tokens: 0, calls: used } } }, last_used: {}, exhausted: {} } as never;
  return new Chain(c, { env: { K: "x" }, state, now: () => noon, reserve });
}
test("hourly chain stops at 360 − reserve; day stop 360 unchanged", () => {
  assert.throws(() => chainAt(320, { gemini: 40 }).checkDailyStop(), ReserveStop);
  assert.doesNotThrow(() => chainAt(319, { gemini: 40 }).checkDailyStop());
  assert.doesNotThrow(() => chainAt(330, {}).checkDailyStop());
  assert.throws(() => chainAt(360, {}).checkDailyStop(), (e) => e instanceof DailyStop && !(e instanceof ReserveStop));
});
test("reserve stops counted with items left waiting", () => {
  const st = {} as AiState;
  countReserveStop(st, 7, noon); countReserveStop(st, 3, noon);
  const e = Object.values(st.reserve_stops!)[0]!;
  assert.deepEqual(e, { runs: 2, left_max: 7, left_sum: 10 });
});
