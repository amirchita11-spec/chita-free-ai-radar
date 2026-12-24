// س-۱۲۸ (manager 2026-12-25 00:07, answer 90): find the company's own page for a card whose link is a deals site, a
// forum or a list (or that has no link). Order, as the manager set it:
//   1. no search: the outbound links of the page the card already points to, kept only when they go to the company's site;
//   2. only when none is found: one search with the company's name, at most 5 a day out of the queue's 10 searches.
// A page counts as official only when its domain fits the company or product name AND the offer or product is on it.
// Priority: cards missing only this one thing, then key, in-app/site and gateway cards, then the rest. Warnings are
// never published (answer 91), so they get no search and no page reads here.
import type { ReviewOffer } from "./offers.js";
import type { Candidate } from "./types.js";
import { officialHostFits } from "./depth.js";
import { offerType } from "./offertype.js";
import { isPublicUrl } from "../lib/url.js";

export const OFFICIAL_MISSING = "صفحه‌ی رسمی خود شرکت";
export const FIND_MAX_TRIES = 1;

export interface FindReader { fetch(u: string): Promise<{ html: string; url: string } | null> }
export interface OpenSearch { searchOpen(query: string, purpose: string): Promise<{ hits: { url: string; title: string; snippet: string }[] } | null> }
export interface FindStats { tried: number; by_link: number; by_search: number; searches: number; not_found: number }
export const emptyFindStats = (): FindStats => ({ tried: 0, by_link: 0, by_search: 0, searches: 0, not_found: 0 });

export function needsOfficial(o: ReviewOffer): boolean {
  const c = o.card;
  if (o.label) return false;
  if ((c.offer_type ?? offerType(c)) === "warning" || c.section === "warning") return false;
  if ((c.find_official_tries ?? 0) >= FIND_MAX_TRIES) return false;
  return (c.gate_missing ?? []).includes(OFFICIAL_MISSING) || !officialHostFits(c);
}
/** Lower first: 0 only this missing; 1 key, in-app/site, gateway; 2 the rest. */
export function findTier(o: ReviewOffer): number {
  const c = o.card;
  const g = c.gate_missing ?? [];
  if (g.length === 1 && g[0] === OFFICIAL_MISSING) return 0;
  const t = c.offer_type ?? offerType(c);
  if (t === "key" || t === "app_or_site" || t === "gateway") return 1;
  return 2;
}
export function pickForFinding(offers: ReviewOffer[]): ReviewOffer[] {
  return offers.filter(needsOfficial).map((o, i) => ({ o, i, t: findTier(o) }))
    .sort((a, b) => a.t - b.t || (b.o.first_seen ?? "").localeCompare(a.o.first_seen ?? "") || a.i - b.i).map((x) => x.o);
}

function hostOf(u: string): string { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; } }
/** The outbound https links of a page whose host fits the company (the page's own host excluded). */
export function companyLinks(html: string, base: string, provider: string): string[] {
  const own = hostOf(base);
  const out: string[] = [];
  for (const m of html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["']/gi)) {
    let u: URL;
    try { u = new URL(m[1]!.replace(/&amp;/g, "&"), base); } catch { continue; }
    if (u.protocol !== "https:" || !isPublicUrl(u.href)) continue;
    const h = u.hostname.toLowerCase().replace(/^www\./, "");
    if (!h || h === own) continue;
    u.hash = "";
    // a tracking redirect is not the company's page
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|ref$|via$|aff|fbclid|gclid)/i.test(k)) u.searchParams.delete(k);
    const href = u.href;
    if (officialHostFits({ provider, official_url: href }) && !out.includes(href)) out.push(href);
  }
  // the front page or a page whose path names the offer first, deeper pages after
  return out.sort((a, b) => new URL(a).pathname.length - new URL(b).pathname.length).slice(0, 4);
}

const STOP = new Set(["the", "and", "for", "free", "with", "your", "you", "get", "inc", "labs", "lab", "app", "pro", "new", "plan", "tier", "ai", "api", "credits", "credit", "trial"]);
function words(s: string | null | undefined): string[] {
  return (s ?? "").toLowerCase().replace(/\.(?:ai|com|io|dev|net|org|app|co|sh|so|cloud)\b/g, "").split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOP.has(w));
}
/** The offer or the product is on the page: the company or product name appears in its text. */
export function pageShowsOffer(text: string, c: Pick<Candidate, "provider" | "title_fa">): boolean {
  const t = text.toLowerCase();
  const ws = [...new Set([...words(c.provider), ...words(c.title_fa)])];
  return ws.length > 0 && ws.some((w) => t.includes(w));
}
function textOf(html: string): string { return html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " "); }

async function verify(r: FindReader, u: string, c: Candidate): Promise<string | null> {
  if (!officialHostFits({ provider: c.provider, official_url: u })) return null;
  const got = await r.fetch(u).catch(() => null);
  if (!got || !officialHostFits({ provider: c.provider, official_url: got.url })) return null;
  return pageShowsOffer(textOf(got.html), c) ? got.url : null;
}

/** One card: links first, then (when allowed) one search. Returns the card with the new official link, or unchanged. */
export async function findOfficial(c: Candidate, r: FindReader, s: OpenSearch | null, canSearch: boolean, st: FindStats, now: Date): Promise<Candidate> {
  st.tried++;
  const tries = (c.find_official_tries ?? 0) + 1;
  const prev = c.official_url ?? null;
  if (prev && isPublicUrl(prev) && !c.find_links_done) {
    const page = await r.fetch(prev).catch(() => null);
    for (const u of page ? companyLinks(page.html, page.url, c.provider) : []) {
      const ok = await verify(r, u, c);
      if (ok) { st.by_link++; return { ...c, official_url: ok, find_official_tries: tries, official_found: { how: "link", at: now.toISOString(), ...(prev ? { from: prev } : {}) } }; }
    }
  }
  c = { ...c, find_links_done: true };
  if (canSearch && s && c.provider?.trim()) {
    st.searches++;
    const ans = await s.searchOpen(`${c.provider.trim()} official site`, "find the company's own official website");
    for (const h of (ans?.hits ?? []).slice(0, 3)) {
      const ok = await verify(r, h.url, c);
      if (ok) { st.by_search++; return { ...c, official_url: ok, find_official_tries: tries, official_found: { how: "search", at: now.toISOString(), ...(prev ? { from: prev } : {}) } }; }
    }
    st.not_found++;
    return { ...c, find_official_tries: tries };
  }
  if (!canSearch) {
    // no search left today: the card waits for a later run (its try is not spent; the link step is not repeated)
    st.not_found++;
    return c;
  }
  st.not_found++;
  return { ...c, find_official_tries: tries };
}
