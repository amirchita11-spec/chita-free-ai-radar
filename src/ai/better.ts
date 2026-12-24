// س-۱۲۰ (manager, 2026-12-23 19:07, fix 1 of question 80): «only better». A new build never erases the earlier card;
// the two are merged field by field. A field that carries an official quote is replaced only by a newer official
// quote; a card that passed the completeness gate never falls back because of a worse run; the kind, category or
// access never changes between runs without new official evidence (the change is kept as «drift» for the reviewer).
import type { Access, Candidate, Check, KeyInfo, Requirements } from "./types.js";
import { routeInGuide } from "./depth.js";
import { computeBadge, isFrontPage, isOwnSource, isTermsUrl, parentPage, REQ_KEYS, UNCHECKED_REQ } from "./details.js";
import { siteDomain } from "./search.js";
import { gateMissing } from "./depth.js";

/** Share of Persian letters among all letters (Latin names inside a Persian sentence are fine). */
export function persianShare(s: string | null | undefined): number {
  const t = (s ?? "").replace(/https?:\/\/\S+/g, " ");
  const fa = (t.match(/[\u0600-\u06FF]/g) ?? []).length;
  const la = (t.match(/[A-Za-z]/g) ?? []).length;
  return fa + la ? fa / (fa + la) : 0;
}
export const isPersianText = (s: string | null | undefined) => persianShare(s) >= 0.5;

const official = (c: Candidate, k: string) => { const s = (c.evidence ?? {})[`req_src_${k}`]; return s === "terms" || s === "manual" || (s === "post" && isOwnSource(c.sources?.[0])); };
const evOf = (c: Candidate) => (c.evidence ?? {}) as Record<string, string>;

/** Rank of what the card says it gives: a quote (1), the company's own post (2), Persian text (+0.25), a provisional
 * card from the third service (−0.5). */
function rankWhat(c: Candidate): number {
  const ev = evOf(c);
  let r = ev.what_you_get_fa ? (isOwnSource(c.sources?.[0]) ? 2 : 1) : (c.what_you_get_fa?.trim() ? 0.1 : 0);
  if (isPersianText(c.what_you_get_fa)) r += 0.25;
  if (c.provisional) r -= 0.5;
  return r;
}
function rankReq(c: Candidate, k: string, v: Check): number {
  if (v === "unchecked") return 0;
  const src = evOf(c)[`req_src_${k}`];
  if (src === "manual") return 4; // our own manual test
  return official(c, k) ? 3 : 1;
}
function rankKey(c: Candidate, f: "where" | "base_url" | "model"): number {
  const v = c.key_info?.[f]; if (!v) return 0;
  const ev = evOf(c);
  return ev[`key_${f}`] && ev[`key_url_${f}`] ? 3 : ev[`key_${f}`] ? 2 : 1;
}
export function rankGuide(c: Candidate): number {
  const g = c.guide_fa ?? [];
  if (g.length >= 3 && c.guide_official && evOf(c).guide) return 3;
  return g.length ? 1 : 0;
}
/** Fresh wins when it is better; at the same level only a newer quote of the same kind (level ≥ 1) wins. */
const freshWins = (o: number, f: number) => f > o || (f === o && f >= 1);
const officialLevel = 3;

const KIND_FA: Record<string, string> = { api_key: "کلید ای‌پی‌آی", tool_app: "ابزار یا اپ", cloud_credit: "سرور و اعتبار ابری", student: "دانشجویی", course: "آموزش و دوره", unknown: "نامعلوم" };
const sameSet = (a: Access[] | undefined, b: Access[] | undefined) => [...(a ?? [])].sort().join() === [...(b ?? [])].sort().join();

/** Merges a fresh build of one offer into the earlier card. */
export function mergeBetter(old: Candidate, fresh: Candidate): Candidate {
  const oe = evOf(old), fe = evOf(fresh);
  const ev: Record<string, string> = { ...fe, ...oe }; // unknown keys: the earlier card first
  const take = (keys: string[]) => { for (const k of keys) { if (fe[k] !== undefined) ev[k] = fe[k]!; else delete ev[k]; } };
  const out: Candidate = { ...old, sources: [...new Set([...(old.sources ?? []), ...(fresh.sources ?? [])])], first_seen: old.first_seen < fresh.first_seen ? old.first_seen : fresh.first_seen };
  let newOfficial = false;
  // what you get (text of the card) and the official confirmation of it
  const whatFresh = freshWins(rankWhat(old), rankWhat(fresh)) && !!fresh.what_you_get_fa?.trim();
  if (whatFresh) {
    Object.assign(out, { what_you_get_fa: fresh.what_you_get_fa, title_fa: fresh.title_fa, conditions_fa: fresh.conditions_fa, numbers_removed: fresh.numbers_removed, rewritten: fresh.rewritten, details_collapsed: fresh.details_collapsed });
    take(["what_you_get_fa", "title_fa"]);
  }
  if (fe.what_official) { if (!oe.what_official) newOfficial = true; take(["what_official", "what_src_official"]); }
  // requirements, one line at a time
  const req: Requirements = { ...UNCHECKED_REQ, ...(old.requirements ?? {}) };
  const freq: Requirements = { ...UNCHECKED_REQ, ...(fresh.requirements ?? {}) };
  for (const k of REQ_KEYS) {
    const ro = rankReq(old, k, req[k]), rf = rankReq(fresh, k, freq[k]);
    if (rf > 0 && freshWins(ro, rf)) {
      if (rf >= officialLevel && ro < officialLevel) newOfficial = true;
      req[k] = freq[k];
      take([`req_${k}`, `req_src_${k}`, `req_url_${k}`, ...(k === "docs_upload" ? ["req_docs_upload_on_request"] : [])]);
    }
  }
  out.requirements = req;
  // partner schools (student plans)
  const ops = old.extra_req?.partner_schools ?? "unchecked", fps = fresh.extra_req?.partner_schools ?? "unchecked";
  if (fps !== "unchecked" && (ops === "unchecked" || (fe.req_url_partner_schools && !oe.req_url_partner_schools))) { out.extra_req = { ...(old.extra_req ?? {}), partner_schools: fps }; take(["req_partner_schools", "req_url_partner_schools"]); }
  // key details
  if (old.kind === "api_key" || fresh.kind === "api_key" || old.key_info || fresh.key_info) {
    const k: KeyInfo = { where: null, base_url: null, model: null, openai_compatible: "unchecked", ...(old.key_info ?? {}) };
    for (const f of ["where", "base_url", "model"] as const) {
      const ro = rankKey(old, f), rf = rankKey(fresh, f);
      if (rf > 0 && freshWins(ro, rf)) { if (rf >= officialLevel && ro < officialLevel) newOfficial = true; k[f] = fresh.key_info![f]; take([`key_${f}`, `key_url_${f}`]); }
    }
    const fo = fresh.key_info?.openai_compatible ?? "unchecked";
    if (fo !== "unchecked" && (k.openai_compatible === "unchecked" || (fe.key_openai_compatible && !oe.key_openai_compatible))) { k.openai_compatible = fo; take(["key_openai_compatible"]); }
    out.key_info = k;
  }
  // س-۱۲۱ info lines: an earlier quote stays, a new one fills an empty line
  if (old.info || fresh.info) out.info = { ...(fresh.info ?? {}), ...(old.info ?? {}) };
  // guide
  const go = rankGuide(old), gf = rankGuide(fresh);
  // س-۱۲۱ fix 4: when the offer has a claim route, a guide that follows it beats one that does not
  const route = fresh.info?.claim_route?.v ?? old.info?.claim_route?.v;
  const follows = (c: Candidate) => !!route && (c.guide_fa ?? []).length >= 3 && routeInGuide(route, (c.guide_fa ?? []).join("\n"), c.provider);
  const routeWins = !!route && follows(fresh) && !follows(old);
  if ((gf > 0 && freshWins(go, gf) && !(route && follows(old) && !follows(fresh))) || routeWins) { out.guide_fa = fresh.guide_fa; out.guide_official = fresh.guide_official; if (fresh.guide_url) out.guide_url = fresh.guide_url; else delete out.guide_url; take(["guide"]); if (gf >= officialLevel && go < officialLevel) newOfficial = true; }
  // terms page, expiry, official link
  if (fresh.terms_read) { out.terms_read = true; out.terms_url = fresh.terms_url ?? old.terms_url ?? null; }
  { const a = [old.official_read_at, fresh.official_read_at].filter((x): x is string => !!x).sort(); if (a.length) out.official_read_at = a[a.length - 1]; }
  if (!old.expires_at && fresh.expires_at) { out.expires_at = fresh.expires_at; take(["expires_at"]); }
  // the offer page, not a terms page, is the card's source (fix 7 of س-۱۱۷ kept across merges)
  if ((!old.official_url && fresh.official_url) || (old.official_url && fresh.official_url && isTermsUrl(old.official_url) && !isTermsUrl(fresh.official_url) && siteDomain(old.official_url) === siteDomain(fresh.official_url))) out.official_url = fresh.official_url;
  out.searched = [...new Set([...(old.searched ?? []), ...(fresh.searched ?? [])])];
  if (!out.searched.length) delete out.searched;
  // kind, category, access: changed only with new official evidence; otherwise kept, and the change is noted as drift
  const drift: string[] = [];
  if (fresh.kind && old.kind && fresh.kind !== old.kind) { if (newOfficial) out.kind = fresh.kind; else drift.push(`دسته: ${KIND_FA[old.kind] ?? old.kind} ← ${KIND_FA[fresh.kind] ?? fresh.kind}`); }
  if (fresh.category !== old.category && fresh.category !== "unknown") { if (newOfficial || old.category === "unknown") out.category = fresh.category; else drift.push("نوع"); }
  if (fresh.access?.length && !sameSet(old.access, fresh.access)) { if (newOfficial || !old.access?.length) out.access = fresh.access; else drift.push("روش استفاده"); }
  if (drift.length) out.drift = drift; else delete out.drift;
  // provisional only when the card still rests on the third service's text
  out.provisional = !!old.provisional && !whatFresh ? true : whatFresh && !!fresh.provisional ? true : undefined;
  if (!out.provisional) delete out.provisional;
  out.evidence = ev;
  out.badge = computeBadge(req, out.needs_vpn);
  // a card that passed the gate never falls back because of a worse run
  if (!gateMissing(old).length && gateMissing(out).length) return { ...old, sources: out.sources, first_seen: out.first_seen };
  return out;
}

/** Folds a series of builds of one offer, oldest first. */
export function foldBetter(cards: Candidate[]): Candidate | null {
  let c: Candidate | null = null;
  for (const x of cards) c = c ? mergeBetter(c, x) : x;
  return c;
}

/** س-۱۱۷ fix 7 kept on stored and merged cards: a terms page used as the source becomes the terms page, and the source
 * is the offer page above it on the same site (never the front page). No network: the address alone. */
export function offerPageFix(c: Candidate): Candidate {
  const u = c.official_url;
  if (!u || !isTermsUrl(u) || /pricing|plans?(?:[-_/.]|$)/i.test(new URL(u).pathname)) return c;
  const up = parentPage(u);
  if (!up || isFrontPage(up)) return c;
  return { ...c, official_url: up, terms_url: c.terms_url ?? u };
}
