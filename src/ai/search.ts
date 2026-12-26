// س-۱۱۸ (manager, 2026-12-22 18:08): one targeted search inside the official domain for each important empty field.
// Answer of question 55: TinyFish first, Tavily as the fallback; free mode only (never a paid plan, never a wallet,
// never a gift credit); a fixed cap of 25 searches a day for the whole radar. Keys come only from repository secrets
// by env name and are never printed. Every hit is kept only when it is on the same official domain (checked in code).
import { isPublicUrl } from "../lib/url.js";

export interface SearchHit { url: string; title: string; snippet: string }
export interface SearchAnswer { hits: SearchHit[]; engine: "tinyfish" | "tavily" }
export type HttpGetJson = (url: string, init: { method: "GET" | "POST"; headers: Record<string, string>; body?: string }) => Promise<{ status: number; json: unknown }>;

export const SEARCH_DAILY_CAP = 25;
const TINYFISH = "https://api.search.tinyfish.ai/";
const TAVILY = "https://api.tavily.com/search";

/** The registrable part of a host (last two labels; three for a two-letter second level like co.uk). */
export function siteDomain(u: string | null | undefined): string | null {
  if (!u) return null;
  try {
    const h = new URL(u).hostname.toLowerCase().replace(/^www\./, "");
    const p = h.split(".");
    if (p.length <= 2) return h;
    const two = p.slice(-2).join(".");
    return /^(?:co|com|org|net|ac|gov|edu)\.[a-z]{2}$/.test(two) ? p.slice(-3).join(".") : two;
  } catch { return null; }
}
export function onDomain(u: string, domain: string): boolean {
  try { const h = new URL(u).hostname.toLowerCase().replace(/^www\./, ""); return (h === domain || h.endsWith(`.${domain}`)) && new URL(u).protocol === "https:" && isPublicUrl(u); } catch { return false; }
}

const realHttp: HttpGetJson = async (url, init) => {
  const r = await fetch(url, { method: init.method, headers: init.headers, body: init.body, signal: AbortSignal.timeout(20000) });
  let json: unknown = null;
  try { json = await r.json(); } catch { /* no body */ }
  return { status: r.status, json };
};

export class SearchStop extends Error {}

/** Day counter (Tehran day) kept in the AI state; the cap holds across runs and the rework run. */
export interface SearchUsage { [day: string]: number }

/** س-۱۳۶ (answer 98-b, manager 2026-12-27): an optional own counter for one part of the radar (the hourly run: 15),
 * checked beside the shared day total (25), so one part can no longer use up another part's share. */
export interface SearchLane { usage: SearchUsage; cap: number }

export function createOfficialSearch(env: Record<string, string | undefined>, usage: SearchUsage, day: string, http: HttpGetJson = realHttp, cap = SEARCH_DAILY_CAP, lane?: SearchLane) {
  const tf = env.TINYFISH_API_KEY?.trim();
  const tv = env.TAVILY_API_KEY?.trim();
  let tfDown = false, tvDown = false;
  const log: string[] = [];
  const stopIfFull = () => {
    if ((usage[day] ?? 0) >= cap) throw new SearchStop(`daily search cap ${cap} reached`);
    if (lane && (lane.usage[day] ?? 0) >= lane.cap) throw new SearchStop(`own search cap ${lane.cap} reached`);
  };
  const count = () => { usage[day] = (usage[day] ?? 0) + 1; if (lane) lane.usage[day] = (lane.usage[day] ?? 0) + 1; };
  return {
    keys: { tinyfish: tf ? "present" : "missing", tavily: tv ? "present" : "missing" } as const,
    log,
    used: () => usage[day] ?? 0,
    left: () => Math.max(0, Math.min(cap - (usage[day] ?? 0), lane ? lane.cap - (lane.usage[day] ?? 0) : Infinity)),
    /** One search restricted to the official domain; null when no engine answered or the cap is reached. */
    async search(query: string, domain: string, purpose: string): Promise<SearchAnswer | null> {
      stopIfFull();
      const keep = (hits: SearchHit[]) => hits.filter((h) => onDomain(h.url, domain)).slice(0, 5);
      if (tf && !tfDown) {
        count();
        try {
          const q = new URLSearchParams({ query, include_domains: domain, purpose: purpose.slice(0, 300) });
          const r = await http(`${TINYFISH}?${q}`, { method: "GET", headers: { "X-API-Key": tf, accept: "application/json" } });
          // 402 = the free allowance is used and a wallet would be charged: never pay, stop TinyFish for this run
          if (r.status === 402 || r.status === 429) { tfDown = true; log.push(`tinyfish ${r.status}`); }
          else if (r.status >= 200 && r.status < 300) {
            const res = ((r.json as { results?: { url?: string; title?: string; snippet?: string }[] })?.results ?? []).map((x) => ({ url: String(x.url ?? ""), title: String(x.title ?? ""), snippet: String(x.snippet ?? "") }));
            log.push(`tinyfish ok ${res.length}`);
            return { hits: keep(res), engine: "tinyfish" };
          } else log.push(`tinyfish ${r.status}`);
        } catch { log.push("tinyfish error"); }
        if ((usage[day] ?? 0) >= cap) return null;
      }
      if (tv && !tvDown) {
        count();
        try {
          const r = await http(TAVILY, { method: "POST", headers: { authorization: `Bearer ${tv}`, "content-type": "application/json" }, body: JSON.stringify({ query, include_domains: [domain], max_results: 5, search_depth: "basic", topic: "general" }) });
          if (r.status === 402 || r.status === 429 || r.status === 432 || r.status === 433) { tvDown = true; log.push(`tavily ${r.status}`); return null; }
          if (r.status >= 200 && r.status < 300) {
            const res = ((r.json as { results?: { url?: string; title?: string; content?: string }[] })?.results ?? []).map((x) => ({ url: String(x.url ?? ""), title: String(x.title ?? ""), snippet: String(x.content ?? "") }));
            log.push(`tavily ok ${res.length}`);
            return { hits: keep(res), engine: "tavily" };
          }
          log.push(`tavily ${r.status}`);
        } catch { log.push("tavily error"); }
      }
      return null;
    },
    /** س-۱۲۸ (answer 90): one search with no domain limit, only to find a company's own site; every hit is checked in
     * code by the caller (the domain must fit the company and the offer must be on the page). Same cap and counter. */
    async searchOpen(query: string, purpose: string): Promise<SearchAnswer | null> {
      stopIfFull();
      const keep = (hits: SearchHit[]) => hits.filter((h) => { try { return new URL(h.url).protocol === "https:" && isPublicUrl(h.url); } catch { return false; } }).slice(0, 5);
      if (tf && !tfDown) {
        count();
        try {
          const q = new URLSearchParams({ query, purpose: purpose.slice(0, 300) });
          const r = await http(`${TINYFISH}?${q}`, { method: "GET", headers: { "X-API-Key": tf, accept: "application/json" } });
          if (r.status === 402 || r.status === 429) { tfDown = true; log.push(`tinyfish ${r.status}`); }
          else if (r.status >= 200 && r.status < 300) {
            const res = ((r.json as { results?: { url?: string; title?: string; snippet?: string }[] })?.results ?? []).map((x) => ({ url: String(x.url ?? ""), title: String(x.title ?? ""), snippet: String(x.snippet ?? "") }));
            log.push(`tinyfish open ok ${res.length}`);
            return { hits: keep(res), engine: "tinyfish" };
          } else log.push(`tinyfish ${r.status}`);
        } catch { log.push("tinyfish error"); }
        // one search per card: no second engine when the first one was paid for and answered nothing usable
        return null;
      }
      if (tv && !tvDown) {
        count();
        try {
          const r = await http(TAVILY, { method: "POST", headers: { authorization: `Bearer ${tv}`, "content-type": "application/json" }, body: JSON.stringify({ query, max_results: 5, search_depth: "basic", topic: "general" }) });
          if (r.status === 402 || r.status === 429 || r.status === 432 || r.status === 433) { tvDown = true; log.push(`tavily ${r.status}`); return null; }
          if (r.status >= 200 && r.status < 300) {
            const res = ((r.json as { results?: { url?: string; title?: string; content?: string }[] })?.results ?? []).map((x) => ({ url: String(x.url ?? ""), title: String(x.title ?? ""), snippet: String(x.content ?? "") }));
            log.push(`tavily open ok ${res.length}`);
            return { hits: keep(res), engine: "tavily" };
          }
          log.push(`tavily ${r.status}`);
        } catch { log.push("tavily error"); }
      }
      return null;
    },
  };
}
export type OfficialSearch = ReturnType<typeof createOfficialSearch>;

/** The query for one empty field (English: the official pages are almost always English). */
export const FIELD_QUERY: Record<string, string> = {
  what_you_get: "free tier free credits what you get",
  intl_card: "credit card required free trial sign up",
  region_only: "available countries supported regions",
  student_verify: "student verification university email proof of enrollment",
  base_url: "API base URL endpoint quickstart",
  key_where: "create API key console dashboard",
};
