// س-۱۲۲ (Q83, manager's yes 2026-12-24): the 15-minute pass over the hot sources (minutes 7, 22, 37, 52 Tehran).
// About 12 sources that gave the most offers, picked once a day from the measured yield. At most 3 Gemini requests a
// pass and only while today's Gemini count is under 300; no search; the deep read stays hourly; 3 s between channels
// (per-domain pause); the first 429 drops the whole pass. Same data branch as the hourly run, never at the same time.
import type { Net } from "./lib/net.js";
import type { SourceConfig, SourceState } from "./lib/types.js";

export const HOT_MAX = 12;
export const HOT_COLLECTORS = new Set(["telegram", "feed", "web_list", "relay_cards"]);
export interface HotYield { free?: number; trial?: number; candidates?: number }

/** The hot list: enabled, hourly, light collectors, read fine last time, not a benchmark channel; most offers first. */
export function pickHot(sources: SourceConfig[], yields: Record<string, HotYield>, states: Record<string, SourceState>, bench: Set<string>, max = HOT_MAX): string[] {
  return sources
    .filter((s) => s.enabled && !s.paced && (s.schedule ?? "hourly") === "hourly" && HOT_COLLECTORS.has(s.collector ?? "") && !bench.has(s.id) && !s.gate_source && (states[s.id]?.state ?? "ok") === "ok") // س-۱۳۴: paced sources stay hourly
    .map((s) => { const y = yields[s.id] ?? {}; return { id: s.id, score: (y.free ?? 0) + (y.trial ?? 0) + 2 * (y.candidates ?? 0) }; })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, max)
    .map((x) => x.id);
}

export class HotAbort extends Error { constructor() { super("hot pass dropped after the first 429"); this.name = "HotAbort"; } }

/** A net that drops every later request of the pass once one answer is 429. */
export function abortingNet(net: Net): { net: Net; aborted: () => boolean } {
  let hit = false;
  const guard = async <T>(f: () => Promise<T>): Promise<T> => {
    if (hit) throw new HotAbort();
    try { return await f(); }
    catch (e) { if ((e as { status?: number }).status === 429) hit = true; throw e; }
  };
  return { net: { fetchText: (u, o) => guard(() => net.fetchText(u, o)), resolveFinal: (u) => guard(() => net.resolveFinal(u)) }, aborted: () => hit };
}

/** The list is picked once per Tehran day and kept for the rest of the day. */
export function hotListFor(day: string, prev: { list_day?: string; ids?: string[] } | undefined, pick: () => string[]): { day: string; ids: string[] } {
  if (prev?.list_day === day && prev.ids?.length) return { day, ids: prev.ids };
  return { day, ids: pick() };
}
