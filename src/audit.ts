// س-۱۳۲ (manager, 2026-12-26 00:55, answer 94 step 2): the daily completeness audit. A few public Telegram channels
// (the sealed benchmark list, the manager's own channel, and channels the manager adds to the secret) are inspectors
// only, never a source: no card is made from them. For every offer they posted in the last 24 hours the audit records
// whether the radar had it, how many hours earlier or later, and from which source; a miss gets a reason (no source,
// read late, only on X) and, when the post links to a public page, that page's host as a source suggestion (added
// only with the manager's approval). Channel names never leave the sealed file; public status holds counts only.
import { siteDomain } from "./ai/search.js";
import type { RawRow } from "./lead.js";

export const AUDIT_PATH = "state/review/audit.enc";
/** hosts that carry every kind of offer (same list as the lead report); never an offer's own domain */
export const GENERIC = new Set(["t.me", "telegram.me", "telegram.org", "x.com", "twitter.com", "youtube.com", "youtu.be", "github.com", "githubusercontent.com", "huggingface.co", "google.com", "reddit.com", "linux.do", "medium.com", "bit.ly", "t.co", "instagram.com", "linkedin.com", "producthunt.com", "news.ycombinator.com", "ycombinator.com", "archive.org", "goo.gl", "tinyurl.com", "wikipedia.org"]);
const OFFER_WORDS = /\bfree\b|free[- ]tier|credits?\b|trial|coupon|promo|\bapi[- ]?key|tokens?\b|no cost|\$\d|رایگان|اعتبار|کلید|توکن|تخفیف|کد هدیه|کوپن|آزمایشی|免费|赠送|额度/i;

export interface InspectorPost { inspector: string; url: string; at: string; text: string; links: string[] }
export interface Sighting { source_id: string; at: string }
export type MissReason = "no_source" | "x_only";
export interface AuditRow {
  inspector: string; post: string; at: string; domain: string | null;
  had: boolean; late: boolean; lead_h: number | null; ours: Sighting | null;
  reason: MissReason | "late" | null; suggest: string | null; ai: "offer" | "not_offer" | null;
}
export interface AuditDay {
  day: string; at: string; inspectors: { bench: number; extra: number; own: boolean };
  posts: number; offers: number; had: number; late: number; missed: number;
  miss_reasons: { no_source: number; x_only: number }; late_read: number;
  coverage_pct: number | null; median_lead_h: number | null; gemini: number; unclassified: number; suggestions: number;
}

const ms = (s: string | null | undefined) => (s ? Date.parse(s) : NaN);
export function median(xs: number[]): number | null { if (!xs.length) return null; const a = [...xs].sort((x, y) => x - y); const m = a.length >> 1; return a.length % 2 ? a[m]! : (a[m - 1]! + a[m]!) / 2; }
const isXStatus = (u: string) => /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/\w+\/status\/\d+/i.test(u);

export function offerDomains(links: string[]): string[] {
  const out = new Set<string>();
  for (const u of links) { const d = siteDomain(u); if (d && !GENERIC.has(d)) out.add(d); }
  return [...out];
}
/** links written as plain text in a post (many channels do not make them clickable) */
export const textUrls = (t: string): string[] => (t.match(/https?:\/\/[^\s"'<>)\]]+/g) ?? []).map((u) => u.replace(/[.,;:!?»]+$/, ""));
export const looksLikeOffer = (text: string) => OFFER_WORDS.test(text);

/** The radar's first sighting per domain from any source that is not an inspector, plus stored cards' first_seen. */
export function sightings(rows: RawRow[], inspectors: Set<string>, cards: { domain: string | null; first_seen: string }[] = []): Map<string, Sighting> {
  const m = new Map<string, Sighting>();
  const put = (d: string, s: Sighting) => { const p = m.get(d); if (!p || ms(s.at) < ms(p.at)) m.set(d, s); };
  for (const r of rows) {
    if (inspectors.has(r.source_id) || !Number.isFinite(ms(r.collected_at))) continue;
    const ds = new Set<string>();
    const h = r.group_key?.split("|")[0]; if (h) { const d = siteDomain(`https://${h}`); if (d) ds.add(d); }
    for (const d of offerDomains(r.links ?? [])) ds.add(d);
    for (const d of ds) if (!GENERIC.has(d)) put(d, { source_id: r.source_id, at: r.collected_at });
  }
  for (const c of cards) if (c.domain && !GENERIC.has(c.domain) && Number.isFinite(ms(c.first_seen))) put(c.domain, { source_id: "card", at: c.first_seen });
  return m;
}

/**
 * One audit over the inspectors' posts of the window. `classify` (Gemini, capped by the caller) is asked only for a
 * post the radar did not have, to tell a real free offer from news; without it such a post counts as unclassified.
 */
export async function runAudit(posts: InspectorPost[], seen: Map<string, Sighting>, classify: ((p: InspectorPost) => Promise<"offer" | "not_offer" | null>) | null): Promise<{ rows: AuditRow[]; unclassified: number }> {
  const rows: AuditRow[] = [];
  let unclassified = 0;
  const done = new Set<string>(); // one row per inspector+domain
  for (const p of [...posts].sort((a, b) => ms(a.at) - ms(b.at))) {
    const all = [...p.links, ...textUrls(p.text)];
    const ds = offerDomains(all);
    const xOnly = !ds.length && all.some(isXStatus);
    if (!ds.length && !xOnly) continue;
    if (!looksLikeOffer(p.text)) continue;
    if (xOnly) {
      const k = `${p.inspector}|x|${p.url}`; if (done.has(k)) continue; done.add(k);
      rows.push({ inspector: p.inspector, post: p.url, at: p.at, domain: null, had: false, late: false, lead_h: null, ours: null, reason: "x_only", suggest: null, ai: null });
      continue;
    }
    const hit = ds.map((d) => ({ d, s: seen.get(d) })).filter((x) => x.s).sort((a, b) => ms(a.s!.at) - ms(b.s!.at))[0];
    const domain = hit?.d ?? ds[0]!;
    const k = `${p.inspector}|${domain}`; if (done.has(k)) continue; done.add(k);
    if (hit) {
      const lead = Math.round(((ms(p.at) - ms(hit.s!.at)) / 3_600_000) * 10) / 10;
      rows.push({ inspector: p.inspector, post: p.url, at: p.at, domain, had: true, late: lead < 0, lead_h: lead, ours: hit.s!, reason: lead < 0 ? "late" : null, suggest: null, ai: null });
      continue;
    }
    const ai = classify ? await classify(p) : null;
    if (ai === null) unclassified++;
    if (ai === "not_offer") continue;
    rows.push({ inspector: p.inspector, post: p.url, at: p.at, domain, had: false, late: false, lead_h: null, ours: null, reason: "no_source", suggest: domain, ai });
  }
  return { rows, unclassified };
}

export function summarize(day: string, at: string, rows: AuditRow[], posts: number, insp: AuditDay["inspectors"], gemini: number, unclassified: number): AuditDay {
  const had = rows.filter((r) => r.had);
  const missed = rows.filter((r) => !r.had);
  const offers = rows.length;
  const leads = had.map((r) => r.lead_h!).filter(Number.isFinite);
  return {
    day, at, inspectors: insp, posts, offers, had: had.length, late: had.filter((r) => r.late).length, missed: missed.length,
    miss_reasons: { no_source: missed.filter((r) => r.reason === "no_source").length, x_only: missed.filter((r) => r.reason === "x_only").length },
    late_read: had.filter((r) => r.late).length,
    coverage_pct: offers ? Math.round((had.length / offers) * 1000) / 10 : null,
    median_lead_h: leads.length ? Math.round(median(leads)! * 10) / 10 : null,
    gemini, unclassified, suggestions: new Set(missed.map((r) => r.suggest).filter(Boolean)).size,
  };
}

/** The manager's own channel from TELEGRAM_CHANNEL_ID when it is a public @username (a numeric id cannot be read on the web). */
export function ownHandle(v: string | undefined): string | null {
  const m = (v ?? "").trim().match(/^@?([A-Za-z][A-Za-z0-9_]{3,31})$/);
  return m && !/^-?\d+$/.test((v ?? "").trim()) ? m[1]! : null;
}
/** Extra inspectors from the secret: {"audit_channels": ["name", ...]} (at most 8). */
export function extraHandles(secret: string | undefined): string[] {
  try { const j = JSON.parse(secret ?? "") as { audit_channels?: unknown }; return Array.isArray(j.audit_channels) ? j.audit_channels.filter((x): x is string => typeof x === "string" && /^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(x)).slice(0, 8) : []; } catch { return []; }
}

export const AUDIT_LIST_PATH = "state/review/audit-list.enc";
export interface AuditList { own?: string | null; channels?: string[] }
const HANDLE = /^[A-Za-z][A-Za-z0-9_]{3,31}$/;
/** The sealed inspector list (the manager's own channel first, then up to 8 others), valid usernames only. */
export function listHandles(l: AuditList | null): { own: string | null; channels: string[] } {
  const own = l?.own && HANDLE.test(l.own) ? l.own : null;
  return { own, channels: (l?.channels ?? []).filter((x) => HANDLE.test(x) && x.toLowerCase() !== own?.toLowerCase()).slice(0, 8) };
}
