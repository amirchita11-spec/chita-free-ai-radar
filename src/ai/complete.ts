// س-۱۲۷ (manager 2026-12-24 20:19, answer 89): the completion queue. Stored live cards that do not pass the gate are
// read deeply again, a few a run, in priority order, inside their own share of the free caps (40 Gemini a day only while
// the day's Gemini count is under 320; 10 of the 25 daily searches). Pure picking here; the run is src/complete.ts.
import type { ReviewOffer } from "./offers.js";
import type { Candidate } from "./types.js";
import { manualValue, officialHostFits } from "./depth.js";
import { offerType } from "./offertype.js";

export const COMPLETE_MAX_TRIES = 2;
const DAY = 86_400_000;

export function expiresSoon(c: Candidate, now: Date): boolean {
  if (!c.expires_at) return false;
  const t = Date.parse(c.expires_at);
  return Number.isFinite(t) && t - now.getTime() < 7 * DAY;
}
/** «خیلی مهم» (manager's yes): 5 or more sources, or in the top 5% by value. */
export function veryImportant(o: ReviewOffer, top5: number): boolean {
  return new Set(o.sources).size >= 5 || o.copies + 1 >= 5 || manualValue(o.card, o.copies) >= top5;
}
/** Priority tier (lower first): 2 key, app or site, gateway; 3 media, plan, cloud; 4 untyped; 5 warning; 6 ends within
 * 7 days and not very important. Inside a group, a card missing one thing comes first (+0, else +0.5). */
export function completeTier(o: ReviewOffer, now: Date, top5: number): number {
  const c = o.card;
  const t = c.offer_type ?? offerType(c);
  if (expiresSoon(c, now) && !veryImportant(o, top5)) return 6;
  if (t === "warning") return 5;
  // one thing missing goes first inside its group (most cards now miss only the official guide)
  const one = (c.gate_missing ?? []).length === 1 ? 0 : 0.5;
  if (t === "key" || t === "app_or_site" || t === "gateway") return 2 + one;
  if (!t) return 4 + one;
  return 3 + one;
}
/** Fresh and high value first inside a tier: value plus a freshness bonus (+20 up to 3 days old, +10 up to 7). */
export function completeScore(o: ReviewOffer, now: Date): number {
  const age = (now.getTime() - Date.parse(o.first_seen || o.card.first_seen || "")) / DAY;
  return manualValue(o.card, o.copies, now) + (age <= 3 ? 20 : age <= 7 ? 10 : 0);
}
/** The cards to try, in order: live, with an official link, not passing the gate, fewer than 2 tries. */
export function pickForCompletion(offers: ReviewOffer[], now: Date): ReviewOffer[] {
  // a card whose «official» link is a forum, a deals site or a list is not read again (it would read the same page)
  const live = offers.filter((o) => !o.label && !!o.card.official_url && officialHostFits(o.card) && (o.card.gate_missing ?? []).length > 0 && (o.card.complete_tries ?? 0) < COMPLETE_MAX_TRIES);
  const vals = offers.filter((o) => !o.label).map((o) => manualValue(o.card, o.copies, now)).sort((a, b) => b - a);
  const top5 = vals.length ? vals[Math.max(0, Math.ceil(vals.length * 0.05) - 1)]! : Infinity;
  return live.map((o) => ({ o, t: completeTier(o, now, top5), s: completeScore(o, now) }))
    .sort((a, b) => a.t - b.t || b.s - a.s || (b.o.first_seen ?? "").localeCompare(a.o.first_seen ?? "")).map((x) => x.o);
}
/** س-۱۴۳: the manager's named cards, in the order given: live, with an official link of the company, still missing something. */
export function onlyPicks(offers: ReviewOffer[], ids: string[]): ReviewOffer[] {
  return ids.map((id) => offers.find((o) => o.card.id === id)).filter((o): o is ReviewOffer => !!o && !o.label && !!o.card.official_url && officialHostFits(o.card) && (o.card.gate_missing ?? []).length > 0);
}
/** Counts by type and how many pass the gate (status and reports; counts only). */
export function gateCounts(offers: ReviewOffer[]): { live: number; passed: number; one_missing: number; by_type: Record<string, { live: number; passed: number }> } {
  const by: Record<string, { live: number; passed: number }> = {};
  let live = 0, passed = 0, one = 0;
  for (const o of offers) {
    if (o.label) continue;
    live++;
    const t = o.card.offer_type ?? "untyped";
    const e = (by[t] ??= { live: 0, passed: 0 }); e.live++;
    const g = (o.card.gate_missing ?? []).length;
    if (!g) { passed++; e.passed++; } else if (g === 1) one++;
  }
  return { live, passed, one_missing: one, by_type: by };
}
