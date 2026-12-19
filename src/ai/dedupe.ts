// S-100 (manager, 2026-12-19): duplicate removal before Gemini (behind config dedupe_before_ai, off by default).
// One offer posted in several channels — the same main link, or almost the same text — is sent to the AI only once;
// the other copies wait on it and add their sources to its card. Pure functions, no network.
import { createHash } from "node:crypto";
import type { AiItem } from "./types.js";

/** Words of a post without links, punctuation, zero-width marks or case (digits kept: numbers tell offers apart). */
export function words(text: string): string[] {
  return text.toLowerCase().replace(/https?:\/\/\S+/g, " ").replace(/[\u200c\u200d\u200e\u200f\ufeff]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter((w) => w.length > 1);
}
function shingles(ws: string[]): Set<string> {
  const out = new Set<string>();
  if (ws.length < 3) { if (ws.length) out.add(ws.join(" ")); return out; }
  for (let i = 0; i + 3 <= ws.length; i++) out.add(ws.slice(i, i + 3).join(" "));
  return out;
}
export function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let n = 0; for (const x of a) if (b.has(x)) n++;
  return n / (a.size + b.size - n);
}
/** 64-bit simhash of the shingles, as 4 bands of 16 bits (bucket keys for finding near copies). */
function bands(sh: Set<string>): string[] {
  const v = new Array<number>(64).fill(0);
  for (const s of sh) {
    const h = createHash("md5").update(s).digest();
    for (let i = 0; i < 64; i++) v[i]! += (h[i >> 3]! >> (i & 7)) & 1 ? 1 : -1;
  }
  const bits = v.map((x) => (x > 0 ? "1" : "0")).join("");
  return [0, 1, 2, 3].map((b) => `${b}:${bits.slice(b * 16, b * 16 + 16)}`);
}

const sameNumbers = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((x) => b.has(x));

export interface DedupeOptions { textThreshold: number; linkThreshold: number }
export const DEDUPE_DEFAULTS: DedupeOptions = { textThreshold: 0.8, linkThreshold: 0.3 };
export interface DedupeResult { reps: AiItem[]; dupOf: Map<string, string>; byLink: number; byText: number }

/** A main link that names one page (not just a site's front page) can tie two posts together. */
export function linkKey(i: AiItem): string | null {
  const k = i.official_key;
  if (!k) return null;
  const path = k.slice(k.indexOf("/") + 1).replace(/\/+$/, "");
  return k.includes("/") && path.length > 0 ? k.toLowerCase() : null;
}

/** Queue order is kept: the first item of each cluster (the newest, or an official page or machine feed of the same
 * day) is the one sent to the AI. Same main link + some shared text (≥ linkThreshold), or almost the same text
 * (≥ textThreshold), makes a duplicate. Official pages and machine feeds are never folded into channel posts. */
export function clusterDuplicates(queue: AiItem[], o: DedupeOptions = DEDUPE_DEFAULTS): DedupeResult {
  const reps: AiItem[] = [];
  const dupOf = new Map<string, string>();
  const sh = new Map<string, Set<string>>();
  const nums = new Map<string, Set<string>>(); // almost the same text with other numbers is another offer
  const byLinkKey = new Map<string, string[]>();
  const byBand = new Map<string, string[]>();
  const repById = new Map<string, AiItem>();
  let byLink = 0, byText = 0;
  for (const it of queue) {
    const ws = words(`${it.title}\n${it.text}`);
    const s = shingles(ws);
    const n = new Set(ws.filter((w) => /\d/.test(w)));
    sh.set(it.id, s); nums.set(it.id, n);
    const own = it.source_kind === "official" || it.source_kind === "machine";
    let hit: string | null = null;
    const lk = linkKey(it);
    if (!own && lk) for (const r of byLinkKey.get(lk) ?? []) if (jaccard(s, sh.get(r)!) >= o.linkThreshold) { hit = r; byLink++; break; }
    const bs = bands(s);
    if (!own && !hit) {
      const seen = new Set<string>();
      for (const b of bs) for (const r of byBand.get(b) ?? []) {
        if (seen.has(r)) continue; seen.add(r);
        if (jaccard(s, sh.get(r)!) >= o.textThreshold && sameNumbers(nums.get(r)!, n)) { hit = r; byText++; break; }
      }
    }
    if (hit) { dupOf.set(it.id, hit); continue; }
    reps.push(it); repById.set(it.id, it);
    if (lk) byLinkKey.set(lk, [...(byLinkKey.get(lk) ?? []), it.id]);
    for (const b of bs) byBand.set(b, [...(byBand.get(b) ?? []), it.id]);
  }
  return { reps, dupOf, byLink, byText };
}
