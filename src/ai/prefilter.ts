// س-۱۵۱ (manager 2026-12-31 16:58, item 1-a): code pre-filter before Gemini. Two kinds of post are set aside without
// any AI request: (1) a copy of a post already sent to the AI in the last PREFILTER_DAYS (almost the same text with the
// same numbers, or the same official page link with shared text), (2) a short post with no link at all.
// Never set aside: the manager's own channel (ax-own), official sources and machine feeds, items already in a retry.
// Set-aside posts are kept whole (keys masked by the caller) in a sealed list for PREFILTER_DAYS, then deleted
// automatically (the manager allowed the automatic delete for these set-aside posts only). Pure functions, no network.
import { createHash } from "node:crypto";
import { jaccard, linkKey, words } from "./dedupe.js";
import type { AiItem } from "./types.js";

export const PREFILTER_DAYS = 8;
export const PREFILTER_FA = "کنار رفته پیش از جمنای";
export const OWN_SOURCE_ID = "ax-own";
/** a post with fewer words than this and no link anywhere is «short without a link» */
export const SHORT_WORDS = 12;
const BOTTOM_K = 48;

/** One post already sent to the AI: a compact fingerprint (hashes only, no text, no link). */
/** c = 1 once that post became a card (only copies of a post that is already a card are set aside: zero lost offers) */
export interface SeenPrint { id: string; at: string; src: string; lk?: string; b: string[]; sh: number[]; n: string[]; c?: 1 }
export interface SetAside { item_id: string; source_id: string; url: string; title: string; text: string; why: "duplicate" | "short_no_link"; dup_of?: string; at: string }
export interface PrefilterResult { keep: AiItem[]; aside: SetAside[]; prints: SeenPrint[]; counts: { duplicate: number; short_no_link: number; exempt: number } }

const h32 = (s: string) => createHash("md5").update(s).digest().readUInt32BE(0);
const h8 = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

function shingleSet(ws: string[]): string[] {
  if (ws.length < 3) return ws.length ? [ws.join(" ")] : [];
  const out = new Set<string>();
  for (let i = 0; i + 3 <= ws.length; i++) out.add(ws.slice(i, i + 3).join(" "));
  return [...out];
}
function bands(sh: string[]): string[] {
  const v = new Array<number>(64).fill(0);
  for (const s of sh) { const h = createHash("md5").update(s).digest(); for (let i = 0; i < 64; i++) v[i]! += (h[i >> 3]! >> (i & 7)) & 1 ? 1 : -1; }
  const bits = v.map((x) => (x > 0 ? "1" : "0")).join("");
  return [0, 1, 2, 3].map((b) => `${b}:${bits.slice(b * 16, b * 16 + 16)}`);
}
/** bottom-k of the shingle hashes: a small sample that still estimates the text overlap of two posts */
const bottomK = (sh: string[]) => [...new Set(sh.map(h32))].sort((a, b) => a - b).slice(0, BOTTOM_K);
/** overlap estimate of two bottom-k samples (exact when both posts have at most BOTTOM_K shingles) */
export function overlap(a: number[], b: number[]): number {
  if (!a.length || !b.length) return 0;
  if (a.length < BOTTOM_K && b.length < BOTTOM_K) return jaccard(new Set(a.map(String)), new Set(b.map(String)));
  const union = [...new Set([...a, ...b])].sort((x, y) => x - y).slice(0, BOTTOM_K);
  const A = new Set(a), B = new Set(b);
  return union.filter((x) => A.has(x) && B.has(x)).length / union.length;
}

export function printOf(i: AiItem, at: string): SeenPrint {
  const ws = words(`${i.title}\n${i.text}`);
  const sh = shingleSet(ws);
  const lk = linkKey(i);
  return { id: i.id, at, src: i.source_id, ...(lk ? { lk: h8(lk) } : {}), b: bands(sh), sh: bottomK(sh), n: [...new Set(ws.filter((w) => /\d/.test(w)))].map(h8).sort() };
}

/** only posts of channels, forums and web searches are filtered; lists, diffs, official pages and machine feeds keep
 * their own similar-looking rows (a diff or a list row that looks the same often names another model or another plan) */
export const isExempt = (i: AiItem) => i.source_id === OWN_SOURCE_ID || (i.source_kind !== "channel" && i.source_kind !== "web_search") || !!i.ai_retry || !!i.provisional_rebuild || !!i.retry_screen;
const anyLink = (i: AiItem) => (i.links ?? []).length > 0 || !!i.official_key || /https?:\/\/|www\.|\b[a-z0-9-]+\.(ai|com|io|dev|app|org|net|co|so|gg|me|xyz|cn|tech)\b/i.test(`${i.title}\n${i.text}`);
/** CJK text has no spaces: two CJK characters count as one word */
export function wordCount(t: string): number { const cjk = (t.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g) ?? []).length; return words(t.replace(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]+/g, " ")).length + Math.floor(cjk / 2); }
export const isShortNoLink = (i: AiItem) => !anyLink(i) && wordCount(`${i.title}\n${i.text}`) < SHORT_WORDS;
const sameNums = (a: string[], b: string[]) => a.length === b.length && a.every((x, k) => x === b[k]);

export interface PrefilterOptions { textThreshold: number; linkThreshold: number; days: number }
export const PREFILTER_DEFAULTS: PrefilterOptions = { textThreshold: 0.8, linkThreshold: 0.3, days: PREFILTER_DAYS };

/** `seen` = prints of posts already sent to the AI (oldest first). Returns the posts to send, the posts set aside and
 * the print list to keep (old prints dropped after `days`, prints of the posts kept for the AI added). */
export function prefilter(queue: AiItem[], seen: SeenPrint[], now: Date, o: PrefilterOptions = PREFILTER_DEFAULTS): PrefilterResult {
  const at = now.toISOString();
  const cut = now.getTime() - o.days * 86_400_000;
  const prints = seen.filter((p) => Date.parse(p.at) >= cut);
  const byBand = new Map<string, SeenPrint[]>(), byLink = new Map<string, SeenPrint[]>();
  const index = (p: SeenPrint) => { for (const b of p.b) byBand.set(b, [...(byBand.get(b) ?? []), p]); if (p.lk) byLink.set(p.lk, [...(byLink.get(p.lk) ?? []), p]); };
  prints.forEach(index);
  const keep: AiItem[] = [], aside: SetAside[] = [];
  const counts = { duplicate: 0, short_no_link: 0, exempt: 0 };
  const known = new Set(prints.map((p) => p.id));
  for (const i of queue) {
    const p = printOf(i, at);
    if (isExempt(i)) { counts.exempt++; keep.push(i); if (!known.has(i.id)) { prints.push(p); known.add(i.id); } continue; }
    if (isShortNoLink(i)) { counts.short_no_link++; aside.push({ item_id: i.id, source_id: i.source_id, url: i.url, title: i.title, text: i.text, why: "short_no_link", at }); continue; }
    let dup: SeenPrint | null = null;
    if (p.lk) for (const q of byLink.get(p.lk) ?? []) if (q.c && q.id !== i.id && overlap(p.sh, q.sh) >= o.linkThreshold) { dup = q; break; }
    if (!dup) { const tried = new Set<string>(); for (const b of p.b) for (const q of byBand.get(b) ?? []) { if (!q.c || q.id === i.id || tried.has(q.id)) continue; tried.add(q.id); if (overlap(p.sh, q.sh) >= o.textThreshold && sameNums(p.n, q.n)) { dup = q; break; } } }
    if (dup) { counts.duplicate++; aside.push({ item_id: i.id, source_id: i.source_id, url: i.url, title: i.title, text: i.text, why: "duplicate", dup_of: dup.id, at }); continue; }
    keep.push(i);
    // copies inside one run are left to the existing in-run dedupe (it adds their sources to the card); only posts of
    // earlier runs are matched here, so a new print is stored but not indexed in this run
    if (!known.has(i.id)) { prints.push(p); known.add(i.id); }
  }
  return { keep, aside, prints, counts };
}

/** after the AI step: marks the prints of posts that became cards (the card's own post and the copies folded into it) */
export function markCards(prints: SeenPrint[], cardItemIds: Iterable<string>): number {
  const ids = new Set(cardItemIds); let n = 0;
  for (const p of prints) if (!p.c && ids.has(p.id)) { p.c = 1; n++; }
  return n;
}
