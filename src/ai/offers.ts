// S-112 (manager, 2026-12-21 15:54): after the AI, one offer is one card. Two cards are the same offer when their
// provider is the same (normalized, or the official site when the provider is unknown) and the offer itself is the
// same — the same distinctive names and numbers — however the wording changed between runs. Expired cards never go to
// the public file and carry the label «تمام‌شده» in the private review list. Pure functions, no network.
import type { Candidate } from "./types.js";

export const EXPIRED_LABEL_FA = "تمام‌شده";

const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹", AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";
export function latinDigits(s: string): string {
  return s.replace(/[۰-۹٠-٩]/g, (d) => String(FA_DIGITS.includes(d) ? FA_DIGITS.indexOf(d) : AR_DIGITS.indexOf(d)));
}

const UNKNOWN = /^(?:|نامعلوم|unknown|n\/a|none|null|ناشناخته|-)$/i;
/** Host of a URL without www., or null. */
function host(u: string | null | undefined): string | null {
  if (!u) return null;
  try { return new URL(u).hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, ""); } catch { return null; }
}
/** Main name of a host: opencode.ai → opencode, aistudio.google.com → google (two-part public suffixes kept apart). */
function siteName(h: string): string {
  const p = h.split(".");
  if (p.length >= 3 && /^(?:co|com|org|net|ac|gov|edu)$/.test(p[p.length - 2]!) && p[p.length - 1]!.length === 2) return p[p.length - 3]!;
  return p.length >= 2 ? p[p.length - 2]! : p[0]!;
}

/** Provider key: lower case, no spaces or punctuation, no web suffix ("OpenCode", "opencode.ai", "Open Code" → opencode).
 * An unknown provider takes the name of its official site. */
export function providerKey(c: Pick<Candidate, "provider" | "official_url">): string {
  const p = (c.provider ?? "").trim();
  if (UNKNOWN.test(p)) { const h = host(c.official_url); return h ? siteName(h) : ""; }
  const asHost = /^[\w-]+(?:\.[\w-]+)+$/.test(p.toLowerCase()) ? siteName(p.toLowerCase()) : p.replace(/(?<=\S)\s+(?:ai|cloud|inc\.?|llc|app|io|hq)$/i, "");
  return latinDigits(asHost).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

// Words every offer shares: they never tell two offers apart.
const STOP = new Set(["free", "ai", "api", "model", "models", "token", "tokens", "access", "plan", "tier", "credit", "credits", "the", "and", "for", "with", "via", "in", "of", "to", "on", "per", "new", "users", "user", "account", "month", "monthly", "day", "daily", "limited", "time", "trial", "pro", "plus", "context", "output", "input", "key", "keys", "usd", "k", "m", "x", "beta", "preview", "version"]);

/** The offer itself: the Latin names (models, products) and the numbers of the title and what you get, without the
 * provider's own name. Persian wording, digits style and word order do not matter. */
export function offerSignature(c: Pick<Candidate, "provider" | "official_url" | "title_fa" | "what_you_get_fa">): { names: string[]; nums: string[] } {
  const pk = providerKey(c);
  const t = latinDigits(`${c.title_fa}\n${c.what_you_get_fa}`).toLowerCase()
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/(\d)[,٬،](?=\d{3}\b)/g, "$1"); // 262,144 → 262144
  const names = new Set<string>(), nums = new Set<string>();
  for (const w of t.match(/[a-z][a-z0-9.+-]*[a-z0-9+]|[a-z]/g) ?? []) {
    for (const part of w.split(/[-.]/)) if (part.length > 1 && !STOP.has(part) && part !== pk && !/^\d+$/.test(part)) names.add(part);
  }
  for (const n of t.match(/\d+(?:\.\d+)?/g) ?? []) nums.add(n.replace(/\.0+$/, ""));
  return { names: [...names].sort(), nums: [...nums].sort() };
}

const jac = (a: string[], b: string[]) => {
  if (!a.length && !b.length) return 1;
  const B = new Set(b); let n = 0; for (const x of a) if (B.has(x)) n++;
  return n / (a.length + b.length - n);
};
const subset = (a: string[], b: string[]) => { const B = new Set(b); return a.every((x) => B.has(x)); };

/** Official link that names one page (not the site's front page): host + path, lower case. */
export function pageKey(u: string | null | undefined): string | null {
  if (!u) return null;
  try { const x = new URL(u); const p = x.pathname.replace(/\/+$/, ""); return p ? `${x.hostname.toLowerCase().replace(/^www\./, "")}${p.toLowerCase()}` : null; } catch { return null; }
}

export interface OfferKey { pk: string; names: string[]; nums: string[]; page: string | null }
export function offerKey(c: Candidate): OfferKey {
  return { pk: providerKey(c), ...offerSignature(c), page: pageKey(c.official_url) };
}

/** Same provider and the same offer. Numbers decide first: other amounts are another offer, but a copy that leaves
 * the numbers out (or keeps only some) is still the same one. Names must mostly agree, or the same official page. */
export function sameOffer(a: OfferKey, b: OfferKey): boolean {
  if (!a.pk || a.pk !== b.pk) return false;
  const numsOk = subset(a.nums, b.nums) || subset(b.nums, a.nums);
  if (!numsOk) return false;
  if (a.page && a.page === b.page) return true;
  if (!a.names.length || !b.names.length) return !a.names.length && !b.names.length && a.nums.length > 0 && a.nums.join() === b.nums.join();
  return jac(a.names, b.names) >= 0.5 || ((subset(a.names, b.names) || subset(b.names, a.names)) && Math.min(a.names.length, b.names.length) >= 2);
}

/** Tehran calendar day (the radar's readers are in Iran). */
export function tehranDay(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tehran" }).format(d);
}
/** Expired: the stated last day is before today (Tehran). A card with no date is not expired. */
export function isExpired(c: Pick<Candidate, "expires_at">, now: Date): boolean {
  return !!c.expires_at && /^\d{4}-\d{2}-\d{2}/.test(c.expires_at) && c.expires_at.slice(0, 10) < tehranDay(now);
}

/** One offer in the private review list: the first card, how many copies came after it, from which sources. */
export interface ReviewOffer {
  key: OfferKey;
  card: Candidate;
  copies: number;
  sources: string[];
  first_seen: string;
  last_seen: string;
  /** «تمام‌شده» when expired, else absent. */
  label?: string;
  guard?: string | null;
  /** Already sent to the public offers file (never while review-only). */
  published?: boolean;
}

export class OfferIndex {
  offers: ReviewOffer[];
  constructor(offers: ReviewOffer[] = []) { this.offers = offers; }
  find(k: OfferKey): ReviewOffer | null {
    for (const o of this.offers) if (sameOffer(k, o.key)) return o;
    return null;
  }
  /** Adds a card: a new offer, or one more copy of a known offer (null). The newer card keeps the newest wording
   * only when the older one had no official link. */
  add(c: Candidate, at: string, now: Date, guard: string | null = null): { offer: ReviewOffer; isNew: boolean } {
    const k = offerKey(c);
    const hit = this.find(k);
    if (hit) {
      hit.copies++;
      hit.sources = [...new Set([...hit.sources, ...c.sources])];
      hit.last_seen = at;
      if (!hit.card.official_url && c.official_url) { hit.card = c; hit.key = k; }
      if (!hit.card.expires_at && c.expires_at) hit.card = { ...hit.card, expires_at: c.expires_at };
      this.relabel(hit, now);
      return { offer: hit, isNew: false };
    }
    const o: ReviewOffer = { key: k, card: c, copies: 0, sources: [...c.sources], first_seen: at, last_seen: at, guard };
    this.relabel(o, now);
    this.offers.push(o);
    return { offer: o, isNew: true };
  }
  relabel(o: ReviewOffer, now: Date): void {
    if (isExpired(o.card, now)) o.label = EXPIRED_LABEL_FA; else delete o.label;
  }
  relabelAll(now: Date): void { for (const o of this.offers) this.relabel(o, now); }
  counts(): { offers: number; copies_folded: number; expired: number; live: number } {
    const expired = this.offers.filter((o) => o.label === EXPIRED_LABEL_FA).length;
    return { offers: this.offers.length, copies_folded: this.offers.reduce((a, o) => a + o.copies, 0), expired, live: this.offers.length - expired };
  }
}

/** Public offers file: same-offer merge (provider + offer), and an expired card never stays in it. */
export function mergePublic(prev: Candidate[], add: Candidate[], now: Date): Candidate[] {
  const out: { k: OfferKey; c: Candidate }[] = [];
  for (const c of [...prev, ...add]) {
    if (isExpired(c, now)) continue;
    const k = offerKey(c);
    const i = out.findIndex((x) => sameOffer(k, x.k));
    if (i < 0) { out.push({ k, c }); continue; }
    const old = out[i]!.c;
    out[i] = { k, c: { ...c, sources: [...new Set([...old.sources, ...c.sources])], first_seen: old.first_seen } };
  }
  return out.map((x) => x.c);
}
