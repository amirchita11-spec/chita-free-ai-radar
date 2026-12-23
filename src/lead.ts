// س-۱۲۱ (manager, 2026-12-24 00:29, part ت): «being first» is the radar's main goal. Benchmark channels (a private, sealed
// list; their names never appear in the code, the public data or the main chat) are only a yardstick: no card is made
// from them. For every offer group they also posted, the radar records when and where it first saw the offer itself,
// and when they posted it. Delay of every source (post time → seen by the radar) is measured too.
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { unseal } from "./lib/vault.js";
import { siteDomain } from "./ai/search.js";

export const BENCHMARK_PATH = "state/review/benchmark.enc";
export const LEAD_PATH = "state/review/lead.enc";

export interface RawRow { id: string; source_id: string; published_at: string | null; collected_at: string; group_key: string | null; provider: string | null; links?: string[] }
export interface LeadGroup { domain: string; won: boolean; lead_min: number; ours_at: string | null; ours_source: string | null; theirs_at: string; theirs_source: string }
export interface LeadSummary { groups: number; won: number; pct: number; median_lead_min: number | null; median_win_min: number | null; detail: LeadGroup[] }

/** The sealed list of benchmark sources (ids only). */
export async function loadBenchmark(dataDir: string, secret: string): Promise<Set<string>> {
  try { const l = (await readFile(join(dataDir, BENCHMARK_PATH), "utf8")).trim(); if (l) return new Set(unseal<{ sources: string[] }>(l, secret).sources); } catch { /* none yet */ }
  return new Set();
}
/** Raw items of the last `days` days. */
export async function readRaw(dataDir: string, days = 8, now = new Date()): Promise<RawRow[]> {
  const out: RawRow[] = [];
  let files: string[] = [];
  try { files = (await readdir(join(dataDir, "raw"))).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)); } catch { return out; }
  const from = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  for (const f of files.filter((f) => f.slice(0, 10) >= from).sort()) {
    for (const l of (await readFile(join(dataDir, "raw", f), "utf8")).split("\n")) {
      if (!l.trim()) continue;
      try { const r = JSON.parse(l) as RawRow; if (r.id && r.source_id && r.collected_at) out.push(r); } catch { /* skip */ }
    }
  }
  return out;
}
/** hosts that carry every kind of offer (chats, code hosts, video, shorteners): never an offer's own domain */
const GENERIC = new Set(["t.me", "telegram.me", "x.com", "twitter.com", "youtube.com", "youtu.be", "github.com", "githubusercontent.com", "huggingface.co", "google.com", "reddit.com", "linux.do", "medium.com", "bit.ly", "t.co", "instagram.com", "linkedin.com", "producthunt.com", "news.ycombinator.com", "ycombinator.com", "archive.org"]);
function domainsOf(r: RawRow): string[] {
  const out = new Set<string>();
  const h = r.group_key?.split("|")[0];
  if (h) { const d = siteDomain(`https://${h}`); if (d) out.add(d); }
  for (const u of r.links ?? []) { const d = siteDomain(u); if (d) out.add(d); }
  return [...out].filter((d) => !GENERIC.has(d));
}
const ms = (s: string | null | undefined) => (s ? Date.parse(s) : NaN);
function median(xs: number[]): number | null { if (!xs.length) return null; const a = [...xs].sort((x, y) => x - y); const m = a.length >> 1; return a.length % 2 ? a[m]! : Math.round((a[m - 1]! + a[m]!) / 2); }

/** Per offer domain the benchmark also posted: our first sighting from any other source against their first post. */
export function leadReport(rows: RawRow[], bench: Set<string>, since?: number): LeadSummary {
  const by = new Map<string, RawRow[]>();
  for (const r of rows) for (const d of domainsOf(r)) (by.get(d) ?? by.set(d, []).get(d)!).push(r);
  // only their posts made after the radar was already reading (older posts it read in its first sweep are no race)
  const from = since ?? Math.min(...rows.map((r) => ms(r.collected_at)).filter(Number.isFinite)) + 3_600_000;
  const detail: LeadGroup[] = [];
  for (const [domain, rs] of by) {
    const theirs = rs.filter((r) => bench.has(r.source_id)).map((r) => ({ r, t: Number.isFinite(ms(r.published_at)) ? ms(r.published_at) : ms(r.collected_at) })).sort((a, b) => a.t - b.t)[0];
    if (!theirs || theirs.t < from) continue;
    const ours = rs.filter((r) => !bench.has(r.source_id)).map((r) => ({ r, t: ms(r.collected_at) })).filter((x) => Number.isFinite(x.t)).sort((a, b) => a.t - b.t)[0];
    const won = !!ours && ours.t < theirs.t;
    detail.push({ domain, won, lead_min: ours ? Math.round((theirs.t - ours.t) / 60_000) : Number.NaN, ours_at: ours ? new Date(ours.t).toISOString() : null, ours_source: ours?.r.source_id ?? null, theirs_at: new Date(theirs.t).toISOString(), theirs_source: theirs.r.source_id });
  }
  const won = detail.filter((d) => d.won).length;
  return { groups: detail.length, won, pct: detail.length ? Math.round((won / detail.length) * 1000) / 10 : 0, median_lead_min: median(detail.filter((d) => Number.isFinite(d.lead_min)).map((d) => d.lead_min)), median_win_min: median(detail.filter((d) => d.won).map((d) => d.lead_min)), detail: detail.sort((a, b) => a.theirs_at.localeCompare(b.theirs_at)) };
}
/** Median and 90th-percentile delay (minutes) between a post and the radar seeing it, per source. */
export function sourceLatency(rows: RawRow[]): { source_id: string; n: number; median_min: number; p90_min: number }[] {
  const by = new Map<string, number[]>();
  for (const r of rows) { const d = (ms(r.collected_at) - ms(r.published_at)) / 60_000; if (Number.isFinite(d) && d >= 0 && d < 7 * 1440) (by.get(r.source_id) ?? by.set(r.source_id, []).get(r.source_id)!).push(d); }
  return [...by].map(([source_id, xs]) => { const a = [...xs].sort((x, y) => x - y); return { source_id, n: a.length, median_min: Math.round(median(a)!), p90_min: Math.round(a[Math.min(a.length - 1, Math.floor(a.length * 0.9))]!) }; }).sort((a, b) => b.n - a.n);
}
