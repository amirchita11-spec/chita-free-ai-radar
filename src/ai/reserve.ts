// س-۱۳۸ (answer 99, manager 2026-12-27 00:29): the completion queue's 40 Gemini requests are kept for it. The hourly run
// stops at (day stop − what the queue has not used yet), so the day total never passes the day stop (360) and the 450
// cap and the run times are unchanged. The rest is freed when the queue has nothing to do, or when the queue's runs of
// this Gemini day are over. New items keep priority: every hourly stop at the reserve is counted for the next report.
import { quotaDay } from "./chain.js";
import { tehranDay } from "./offers.js";
import type { AiState } from "./index.js";

export interface ReserveCfg { gemini_per_day: number; runs_per_day: number }

/** Gemini requests the hourly run must leave for the queue right now (0 = nothing kept). */
export function queueReserve(state: AiState, cfg: ReserveCfg | undefined, queueHasWork: boolean, now: Date, tz = "America/Los_Angeles"): number {
  if (!cfg || !queueHasWork) return 0;
  const q = state.queue_gemini?.[quotaDay(now, tz)];
  if ((q?.runs ?? 0) >= cfg.runs_per_day) return 0;
  // the queue's last run of a Gemini day is at 00:10 UTC; after 01:00 UTC no queue run is left before the reset (08:00 UTC)
  const h = now.getUTCHours();
  if (h >= 1 && h < 8) return 0;
  return Math.max(0, cfg.gemini_per_day - (q?.gemini ?? 0));
}

/** The queue's own use, per Gemini day (kept 7 days). */
export function countQueueGemini(state: AiState, used: number, now: Date, tz = "America/Los_Angeles"): void {
  const all = (state.queue_gemini ??= {});
  const e = (all[quotaDay(now, tz)] ??= { gemini: 0, runs: 0 });
  e.gemini += used; e.runs += 1;
  prune(all, now);
}

/** One hourly run stopped at the reserve with items still waiting. */
export function countReserveStop(state: AiState, left: number, now: Date): void {
  const all = (state.reserve_stops ??= {});
  const e = (all[tehranDay(now)] ??= { runs: 0, left_max: 0, left_sum: 0 });
  e.runs += 1; e.left_max = Math.max(e.left_max, left); e.left_sum += left;
  prune(all, now);
}

function prune(o: Record<string, unknown>, now: Date): void {
  const oldest = new Date(now.getTime() - 7 * 86_400_000).toISOString().slice(0, 10);
  for (const k of Object.keys(o)) if (k < oldest) delete o[k];
}
