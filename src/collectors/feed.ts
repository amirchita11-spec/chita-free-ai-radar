// Groups ه and ح: RSS 2.0 / Atom feeds, including change feeds (D-049).
import type { Draft, EventKind, EventPrefixes } from "../lib/types.js";
import { decodeEntities, htmlToText, oneLine, stripCdata } from "./text.js";

export interface FeedEntry { title: string; link: string; id: string | null; date: string | null; summary: string }

function tag(block: string, name: string): string | null {
  const m = block.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, "i"));
  return m ? decodeEntities(stripCdata(m[1] ?? "")).trim() : null;
}

export function parseFeed(xml: string): FeedEntry[] {
  const out: FeedEntry[] = [];
  const items = xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? [];
  for (const it of items) {
    out.push({
      title: htmlToText(tag(it, "title") ?? ""),
      link: tag(it, "link") ?? "",
      id: tag(it, "guid"),
      date: tag(it, "pubDate") ?? tag(it, "dc:date"),
      summary: htmlToText(tag(it, "description") ?? tag(it, "content:encoded") ?? ""),
    });
  }
  const entries = xml.match(/<entry\b[\s\S]*?<\/entry>/gi) ?? [];
  for (const e of entries) {
    const alt = e.match(/<link\b[^>]*rel="alternate"[^>]*href="([^"]+)"/i)?.[1] ?? e.match(/<link\b[^>]*href="([^"]+)"/i)?.[1] ?? "";
    out.push({
      title: htmlToText(tag(e, "title") ?? ""),
      link: decodeEntities(alt),
      id: tag(e, "id"),
      date: tag(e, "updated") ?? tag(e, "published"),
      summary: htmlToText(tag(e, "content") ?? tag(e, "summary") ?? ""),
    });
  }
  return out;
}

function isoOrNull(d: string | null): string | null {
  if (!d) return null;
  const t = Date.parse(d);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

export function feedToDrafts(xml: string): Draft[] {
  return parseFeed(xml)
    .filter((e) => e.link)
    .map((e) => ({ url: e.link, title: oneLine(e.title, 160), text: oneLine(e.summary || e.title, 1500), published_at: isoOrNull(e.date), links: [e.link] }));
}

export function classifyEvent(title: string, prefixes: EventPrefixes): EventKind {
  const t = title.trim().toLowerCase();
  if (prefixes.new_free.some((p) => t.startsWith(p.toLowerCase()))) return "new_free";
  if (prefixes.needs_recheck.some((p) => t.startsWith(p.toLowerCase()))) return "needs_recheck";
  return "unknown";
}

/** Change feeds: one row per event; unique key = link + event id (SPEC §6 ح). */
export function changeFeedToDrafts(xml: string, prefixes: EventPrefixes): Draft[] {
  return parseFeed(xml)
    .filter((e) => e.link)
    .map((e) => ({
      url: e.link,
      title: oneLine(e.title, 200),
      text: oneLine(e.summary || e.title, 1500),
      published_at: isoOrNull(e.date),
      links: [e.link],
      event_id: e.id ?? `${e.date ?? ""}|${e.title}`,
      event_kind: classifyEvent(e.title, prefixes),
    }));
}
