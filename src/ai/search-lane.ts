// س-۱۳۶ (answer 98-b, manager 2026-12-27): separate search counters. Hourly run 15, completion queue 10, shared day
// total 25. The queue already keeps its own count (complete_usage[day].searches); this is the hourly run's own count.
import { tehranDay } from "./offers.js";
import type { AiState } from "./index.js";

/** The hourly run's own counter for this Tehran day. On the first day it starts from the shared total minus what the
 * queue already used, so searches made before the switch are not counted twice or forgotten. Kept 7 days. */
export function hourlySearchLane(state: AiState, day: string, now: Date): Record<string, number> {
  const lane = (state.search_hourly_usage ??= {});
  if (lane[day] === undefined) {
    const total = state.search_usage?.[day] ?? 0;
    const queue = (state as { complete_usage?: Record<string, { searches?: number }> }).complete_usage?.[day]?.searches ?? 0;
    lane[day] = Math.max(0, total - queue);
  }
  const oldest = tehranDay(new Date(now.getTime() - 7 * 86_400_000));
  for (const k of Object.keys(lane)) if (k < oldest) delete lane[k];
  return lane;
}
