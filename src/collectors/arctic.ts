// Manager (2026-12-21 15:54, plan of 13:24): Reddit through the public Arctic Shift archive (no key, no login).
// One daily read per subreddit, at most max_requests pages of 100 posts, at least pause_ms between any two requests to
// the archive (shared by every Arctic Shift source), and a 429 stops the source for the day with what it already has.
// Lead only: the Reddit link is the item's own address (private); a public card may carry only the official source.
import type { Draft, SourceConfig } from "../lib/types.js";
import type { Net } from "../lib/net.js";
import { AntiBotError, HttpError } from "../lib/net.js";

export const ARCTIC_HOST = "arctic-shift.photon-reddit.com";
const FIELDS = "id,title,selftext,url,created_utc,subreddit";

export interface ArcticStats { requests: number; rate_limited: number; posts: number }
/** Per-source counts of the last read (copied into the source state by collectAll). */
export const arcticStats = new Map<string, ArcticStats>();

let lastRequestAt = 0;
let chain: Promise<void> = Promise.resolve();
/** Every Arctic Shift request waits for its turn and at least pauseMs after the previous one. */
async function turn(pauseMs: number, sleep: (ms: number) => Promise<void>): Promise<void> {
  const mine = chain.then(async () => {
    const wait = lastRequestAt + pauseMs - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequestAt = Date.now();
  });
  chain = mine.catch(() => {});
  return mine;
}
export function resetArcticPacing(): void { lastRequestAt = 0; chain = Promise.resolve(); }

interface Post { id?: string; title?: string; selftext?: string; url?: string; created_utc?: number; subreddit?: string }

const isReddit = (u: string) => /^https?:\/\/(?:[\w-]+\.)*(?:reddit\.com|redd\.it)\//i.test(u);

export function postToDraft(p: Post, sub: string): Draft | null {
  if (!p.id || !p.title || typeof p.created_utc !== "number") return null;
  const link = `https://www.reddit.com/r/${sub}/comments/${p.id}/`;
  const body = (p.selftext ?? "").replace(/^\[(?:removed|deleted)\]$/, "").slice(0, 4000);
  const out = p.url && /^https?:\/\//i.test(p.url) && !isReddit(p.url) ? p.url : null;
  return {
    url: link,
    title: p.title.slice(0, 300),
    text: [body, out ?? ""].filter(Boolean).join("\n"),
    published_at: new Date(p.created_utc * 1000).toISOString(),
    links: out ? [out] : [],
    flags: ["archive_lag"], // S-113: aged by the day collected for the backlog rule; 7 days by post date
  };
}

export interface ArcticOpts { pauseMs?: number; maxRequests?: number; sleep?: (ms: number) => Promise<void> }

/** Q84: requests left today for an Arctic Shift source; every attempt and every retry counts (cap = max_daily_requests ?? max_requests ?? 2). */
export function arcticBudgetLeft(src: SourceConfig, used: { date: string; n: number } | undefined, today: string): number {
  const cap = src.max_daily_requests ?? src.max_requests ?? 2;
  const n = used && used.date === today ? used.n : 0;
  return Math.max(0, cap - n);
}

export async function readArctic(src: SourceConfig, net: Net, o: ArcticOpts = {}): Promise<Draft[]> {
  const u = new URL(src.url);
  if (u.hostname !== ARCTIC_HOST) throw new Error("arctic_shift source must use the Arctic Shift API host");
  const sub = u.searchParams.get("subreddit");
  if (!sub || !/^\w{2,32}$/.test(sub)) throw new Error("arctic_shift source needs ?subreddit=");
  const pause = o.pauseMs ?? src.pause_ms ?? 5000;
  const max = o.maxRequests ?? src.max_requests ?? 2;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const stats: ArcticStats = { requests: 0, rate_limited: 0, posts: 0 };
  arcticStats.set(src.id, stats);
  const drafts: Draft[] = [];
  let before: number | null = null;
  for (let i = 0; i < max; i++) {
    const q = new URL(`https://${ARCTIC_HOST}/api/posts/search`);
    q.searchParams.set("subreddit", sub); q.searchParams.set("limit", "100"); q.searchParams.set("sort", "desc"); q.searchParams.set("fields", FIELDS);
    if (before !== null) q.searchParams.set("before", String(before));
    await turn(pause, sleep);
    stats.requests++;
    let text: string;
    try { text = (await net.fetchText(q.toString(), { headers: { accept: "application/json" } })).text; }
    catch (err) {
      const status = err instanceof HttpError || err instanceof AntiBotError ? err.status : 0;
      if (status === 429) { stats.rate_limited++; break; } // 429 = stop for today with what we have
      if (drafts.length) break;
      throw err;
    }
    let posts: Post[];
    try { const j = JSON.parse(text) as { data?: Post[] | null; error?: string | null }; if (!Array.isArray(j.data)) throw new Error(j.error ?? "no data"); posts = j.data; }
    catch (e) { if (drafts.length) break; throw new Error(`arctic_shift: bad answer (${e instanceof Error ? e.message : "parse"})`); }
    stats.posts += posts.length;
    for (const p of posts) { const d = postToDraft(p, sub); if (d) drafts.push(d); }
    if (posts.length < 100) break;
    const oldest = Math.min(...posts.map((p) => p.created_utc ?? Infinity));
    if (!Number.isFinite(oldest)) break;
    before = Math.floor(oldest);
  }
  return drafts;
}
