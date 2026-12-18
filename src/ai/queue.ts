// AI queue (D-026, D-077): what does not fit in one run waits for the next. Order: official page, machine feed,
// list, channel. The seven-day rule drops only channel and social posts; official pages, machine feeds and
// lists are not dated offers and stay until processed.
import type { CollectorKind, RawItem, SourceConfig } from "../lib/types.js";
import type { AiItem, SourceKind } from "./types.js";

export const KIND_ORDER: SourceKind[] = ["official", "machine", "list", "web_search", "channel"];
const DAY = 86_400_000;

export function kindOf(collector: CollectorKind | undefined, group: string): SourceKind {
  switch (collector) {
    case "official_page": return "official";
    case "change_feed": case "openrouter_models": case "models_dev": return "machine";
    case "github_list": case "web_list": case "relay_cards": return "list";
    case "telegram": return "channel";
    case "data_diff": return group === "vav" ? "official" : group === "he2" ? "machine" : "list"; // S-097
    case "feed": return group === "vav" ? "official" : "channel"; // reddit, hacker news, forums are social; github changelog is official
    default: return "channel";
  }
}

export function toAiItem(r: RawItem, srcById: Map<string, SourceConfig>): AiItem {
  const src = srcById.get(r.source_id);
  return {
    id: r.id, source_id: r.source_id, source_group: r.source_group, source_kind: r.source_id.startsWith("search-") ? "web_search" : kindOf(src?.collector, r.source_group),
    url: r.url, title: r.title, text: r.text, links: r.links, flags: r.flags ?? [], provider: r.provider, published_at: r.published_at, collected_at: r.collected_at,
  };
}

export interface QueueResult { queue: AiItem[]; dropped_old: number }

/** Adds new items (no duplicates by id), drops channel/social posts older than maxAgeDays, sorts by kind then age. */
export function updateQueue(queue: AiItem[], add: AiItem[], now: Date, maxAgeDays = 7): QueueResult {
  const byId = new Map(queue.map((i) => [i.id, i]));
  for (const i of add) if (!byId.has(i.id)) byId.set(i.id, i);
  let dropped = 0;
  const kept: AiItem[] = [];
  for (const i of byId.values()) {
    const dated = i.source_kind === "channel" || i.source_kind === "web_search";
    const t = Date.parse(i.published_at ?? i.collected_at);
    if (dated && Number.isFinite(t) && now.getTime() - t > maxAgeDays * DAY) { dropped++; continue; }
    kept.push(i);
  }
  kept.sort((a, b) => KIND_ORDER.indexOf(a.source_kind) - KIND_ORDER.indexOf(b.source_kind) || a.collected_at.localeCompare(b.collected_at));
  return { queue: kept, dropped_old: dropped };
}
