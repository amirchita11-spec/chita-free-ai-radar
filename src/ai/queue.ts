// AI queue (D-026, D-077): what does not fit in one run waits for the next. Order: official page, machine feed,
// list, channel. The seven-day rule drops only channel and social posts; official pages, machine feeds and
// lists are not dated offers and stay until processed.
import type { CollectorKind, RawItem, SourceConfig } from "../lib/types.js";
import type { AiItem, SourceKind } from "./types.js";

export const KIND_ORDER: SourceKind[] = ["official", "machine", "list", "web_search", "channel"];
const DAY = 86_400_000;
export const ARCHIVE_LAG_FLAG = "archive_lag";

export function kindOf(collector: CollectorKind | undefined, group: string): SourceKind {
  switch (collector) {
    case "official_page": return "official";
    case "change_feed": case "openrouter_models": case "models_dev": return "machine";
    case "github_list": case "web_list": case "relay_cards": return "list";
    case "telegram": case "tg_inbox": return "channel";
    case "data_diff": return group === "vav" ? "official" : group === "he2" ? "machine" : "list"; // S-097
    case "bsky_feed": return group === "vav" ? "official" : "channel"; // س-۱۳۴: an official account is the company's own post; a bridge never
    case "feed": return group === "vav" ? "official" : "channel"; // reddit, hacker news, forums are social; github changelog is official
    default: return "channel";
  }
}

export function toAiItem(r: RawItem, srcById: Map<string, SourceConfig>): AiItem {
  const src = srcById.get(r.source_id);
  return {
    id: r.id, source_id: r.source_id, source_group: r.source_group, source_kind: r.source_id.startsWith("search-") ? "web_search" : kindOf(src?.collector, r.source_group),
    url: r.url, title: r.title, text: r.text, links: r.links, flags: r.flags ?? [], provider: r.provider, published_at: r.published_at, collected_at: r.collected_at, official_key: r.official_key ?? null,
  };
}

export interface QueueResult { queue: AiItem[]; dropped_old: number; dropped_by_source?: Record<string, number> }

/** Adds new items (no duplicates by id), drops channel/social posts older than maxAgeDays, sorts by kind then age. */
export function updateQueue(queue: AiItem[], add: AiItem[], now: Date, maxAgeDays = 7): QueueResult {
  const byId = new Map(queue.map((i) => [i.id, i]));
  for (const i of add) if (!byId.has(i.id)) byId.set(i.id, i);
  let dropped = 0;
  const bySource: Record<string, number> = {};
  const kept: AiItem[] = [];
  for (const i of byId.values()) {
    const dated = i.source_kind === "channel" || i.source_kind === "web_search";
    const t = Date.parse(i.published_at ?? i.collected_at);
    if (dated && Number.isFinite(t) && now.getTime() - t > maxAgeDays * DAY) { dropped++; bySource[i.source_id] = (bySource[i.source_id] ?? 0) + 1; continue; }
    kept.push(i);
  }
  kept.sort((a, b) => KIND_ORDER.indexOf(a.source_kind) - KIND_ORDER.indexOf(b.source_kind) || a.collected_at.localeCompare(b.collected_at));
  return { queue: kept, dropped_old: dropped, dropped_by_source: bySource };
}

/** S-099 (manager, 2026-12-19): when the AI step runs (first of all on the day it is switched on), the backlog goes
 * newest first, and every item older than archiveDays (published date, else the day it was collected) is archived
 * without any AI call. Same Tehran day: the D-077 kind order breaks the tie. */
export function prepareBacklog(queue: AiItem[], now: Date, archiveDays: number): { queue: AiItem[]; archived: AiItem[] } {
  const cut = now.getTime() - archiveDays * DAY;
  // S-113: an archive that lags days behind (Arctic Shift) is aged by the day we collected it; its own 7-day rule
  // (post date) is applied by updateQueue.
  const when = (i: AiItem) => { const t = Date.parse(i.flags.includes(ARCHIVE_LAG_FLAG) ? i.collected_at : (i.published_at ?? i.collected_at)); return Number.isFinite(t) ? t : Date.parse(i.collected_at); };
  const keep: AiItem[] = [], archived: AiItem[] = [];
  for (const i of queue) (when(i) < cut ? archived : keep).push(i);
  const dayOf = (t: number) => Math.floor((t + 3.5 * 3_600_000) / DAY);
  keep.sort((a, b) => dayOf(when(b)) - dayOf(when(a)) || KIND_ORDER.indexOf(a.source_kind) - KIND_ORDER.indexOf(b.source_kind) || when(b) - when(a));
  return { queue: keep, archived };
}
