// Group و: official company pages (SPEC §6 و, D-060, D-061, D-065). The cleaned text of each page is kept in
// state/pages/<id>.txt on branch data; a real change becomes one lead. Older versions live in git history.
import type { Draft } from "../lib/types.js";
import { htmlToText } from "./text.js";
import { createHash } from "node:crypto";

const TEHRAN_OFFSET_MS = 3.5 * 3_600_000; // Iran has no daylight saving time since 2022

export function tehranParts(now: Date): { date: string; hour: number } {
  const t = new Date(now.getTime() + TEHRAN_OFFSET_MS);
  return { date: t.toISOString().slice(0, 10), hour: t.getUTCHours() };
}

/** D-061: once a day, in the first run after the set hour Tehran time. */
export function isPageDue(lastCheckedOn: string | null, now: Date, hour: number): boolean {
  const p = tehranParts(now);
  return p.hour >= hour && lastCheckedOn !== p.date;
}

const VOLATILE = [
  /^(updated|last updated|published|posted|copyright|©)\b.*$/i,
  /^\d{1,2}:\d{2}(:\d{2})?\s*(am|pm)?$/i,
  /^(\d+\s+(seconds?|minutes?|hours?|days?)\s+ago)$/i,
  /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2},?\s+\d{4}$/i,
  /^\d{4}-\d{2}-\d{2}([ t]\d{2}:\d{2}(:\d{2})?)?z?$/i,
  /^\d{1,2}\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{4}$/i,
];

/** Clean page text: no markup, no lines that change on every load (dates, clocks, "x minutes ago"). */
export function normalizePageText(html: string, maxChars: number): string {
  const lines = htmlToText(html.replace(/<(nav|footer|noscript|svg|template)[\s\S]*?<\/\1>/gi, " "))
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l.length > 1 && !VOLATILE.some((re) => re.test(l)));
  return lines.join("\n").slice(0, maxChars);
}

/** First snapshot is the baseline (no lead). Same text → nothing. Different → one lead with the changed lines. */
export function pageChangeDrafts(id: string, url: string, provider: string | undefined, prev: string | undefined, next: string): Draft[] {
  if (prev === undefined || prev === next) return [];
  const before = new Set(prev.split("\n"));
  const after = new Set(next.split("\n"));
  const added = [...after].filter((l) => !before.has(l));
  const removed = [...before].filter((l) => !after.has(l));
  if (added.length === 0 && removed.length === 0) return [];
  const text = [
    added.length ? "Added:\n" + added.slice(0, 40).join("\n") : "",
    removed.length ? "Removed:\n" + removed.slice(0, 40).join("\n") : "",
  ].filter(Boolean).join("\n\n").slice(0, 4000);
  const version = createHash("sha1").update(next).digest("hex").slice(0, 12);
  return [{
    url, title: `Official page changed: ${id} (+${added.length} / -${removed.length} lines)`, text,
    published_at: null, links: [url], event_id: `page-${version}`, official_url: url, provider, flags: ["page_changed"],
  }];
}
