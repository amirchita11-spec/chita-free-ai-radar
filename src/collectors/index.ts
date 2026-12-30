// Phase 2 pipeline: collect → normalize → dedupe (two levels). Each source runs on its own;
// one failing source never stops the others (builder rule 7).
import { arcticBudgetLeft, arcticStats, readArctic } from "./arctic.js";
import { createHash, createHmac } from "node:crypto";
import { vaultKey } from "../lib/vault.js";
import type { CollectSettings, CollectSummary, Draft, RawItem, SourceConfig, SourceState, SourcesFile } from "../lib/types.js";
import { AntiBotError, BlockedUrlError, HttpError, type Net } from "../lib/net.js";
import { cleanUrl, hostMatches, hostOf, isPublicUrl, normalizeKey } from "../lib/url.js";
import { mask } from "../lib/mask.js";
import { parseMarkdownList } from "./github-list.js";
import { parseListingPage } from "./web-list.js";
import { parseTelegramPreview } from "./telegram.js";
import { changeFeedToDrafts, feedToDrafts } from "./feed.js";
import { modelsDevFree, openRouterFree } from "./machine.js";
import { parseRelayCards } from "./relay.js";
import { isPageDue, normalizePageText, pageChangeDrafts, tehranParts } from "./official.js";
import { dataLines } from "./data.js";
import { isAvoided, opaqueUrl, parseSensitive, scrub, type Sensitive } from "../lib/sensitive.js";
import type { Schedule } from "../lib/types.js";
import { repoRefs, stripRepoRefs } from "../hunt/refs.js";
import { BypassBudgetError, NeedsProxyError, type Ladder, type Rung } from "../bypass/index.js";
import { bskyFeedToDrafts } from "./bsky.js";
import { tgInboxDrafts } from "../tg-inbox.js";
import { isSilent, judgeBridgeRead, switchOff } from "../bridge.js";
import type { BridgeOffCode } from "../lib/types.js";

export const sha = (s: string, n = 20) => createHash("sha1").update(s).digest("hex").slice(0, n);
const DAY = 86_400_000;

/** S-097: GitHub API addresses are read with the repo's own token (SPEC §6 load rule), never without it; raw body. */
export function githubHeaders(url: string): Record<string, string> {
  if (hostOf(url) !== "api.github.com") return {};
  const h: Record<string, string> = { accept: "application/vnd.github.raw+json" };
  const tok = process.env.GITHUB_TOKEN;
  if (tok) h.authorization = `Bearer ${tok}`; // never logged
  return h;
}

/** S-097: daily = once a Tehran day after the set hour (as group و); weekly = seven days after the last check. */
export function isScheduleDue(sched: Schedule, lastCheckedOn: string | null, now: Date, hour: number): boolean {
  if (sched === "hourly") return true;
  if (sched === "daily") return isPageDue(lastCheckedOn, now, hour);
  const p = tehranParts(now);
  if (p.hour < hour) return false;
  return !lastCheckedOn || Date.parse(p.date) - Date.parse(lastCheckedOn) >= 7 * DAY;
}
export const scheduleOf = (src: SourceConfig): Schedule => (src.collector === "official_page" ? "daily" : src.schedule ?? "hourly");

class NotModified extends Error { constructor() { super("not modified (304)"); this.name = "NotModified"; } }

/** S-097: per-source network that asks "not changed?" (ETag / If-Modified-Since) for the source's own address,
 * applies the size limit and records the response size. A 304 ends the read with nothing new. */
function sourceNet(base: Net, src: SourceConfig, st: SourceState, conditional: boolean, got: { etag?: string | null; lm?: string | null }): Net {
  return {
    resolveFinal: (u) => base.resolveFinal(u),
    async fetchText(url, opts = {}) {
      const own = url === src.url;
      const headers = { ...(opts.headers ?? {}) };
      if (own && conditional) {
        if (st.http_etag) headers["if-none-match"] = st.http_etag;
        if (st.http_last_modified) headers["if-modified-since"] = st.http_last_modified;
      }
      const r = await base.fetchText(url, { ...opts, headers, maxBytes: own && src.max_bytes ? src.max_bytes : opts.maxBytes, ...(own && src.truncate_ok ? { truncate: true } : {}) });
      if (own) { got.etag = r.etag ?? null; got.lm = r.lastModified ?? null; if (r.status !== 304) st.last_bytes = r.text.length; }
      if (r.status === 304) throw new NotModified();
      return r;
    },
  };
}

/** seen index: hash of a key → first-seen date (YYYY-MM-DD). D-051. */
export type SeenIndex = Record<string, string>;
export interface GroupEntry { first_seen: string; last_seen: string; count: number; sources: string[]; items: string[] }
export type GroupIndex = Record<string, GroupEntry>;

export async function runCollector(src: SourceConfig, s: CollectSettings, net: Net, budget?: number): Promise<Draft[]> {
  const max = src.max_items ?? s.default_max_items;
  switch (src.collector) {
    case "github_list": {
      const repo = src.repo ?? new URL(src.url).pathname.replace(/^\/+|\/+$/g, "");
      const headers: Record<string, string> = { accept: "application/vnd.github.raw+json" };
      const tok = process.env.GITHUB_TOKEN;
      if (tok) headers.authorization = `Bearer ${tok}`; // api.github.com only; never logged
      const r = await net.fetchText(`https://api.github.com/repos/${repo}/readme`, { headers });
      return parseMarkdownList(r.text, repo);
    }
    case "web_list": {
      const r = await net.fetchText(src.url, { headers: { accept: "text/html" } });
      return parseListingPage(r.text, r.url, src.link_patterns ?? ["external"], s.official_key_excluded_hosts, max);
    }
    case "telegram": {
      const r = await net.fetchText(src.url, { headers: { accept: "text/html" } });
      const drafts = parseTelegramPreview(r.text);
      if (drafts.length === 0 && !/tgme_channel_info|tgme_widget_message/.test(r.text)) throw new Error("no public preview for this channel");
      return drafts;
    }
    case "feed":
      return feedToDrafts((await net.fetchText(src.url, { headers: { accept: "application/rss+xml, application/atom+xml, text/xml", ...githubHeaders(src.url) } })).text);
    case "change_feed":
      return changeFeedToDrafts((await net.fetchText(src.url, { headers: { accept: "application/rss+xml, text/xml" } })).text, s.event_prefixes);
    case "openrouter_models":
      return openRouterFree((await net.fetchText(src.url, { headers: { accept: "application/json" } })).text);
    case "relay_cards": {
      const r = await net.fetchText(src.url, { headers: { accept: "text/html" } });
      return parseRelayCards(r.text, r.url, max);
    }
    case "arctic_shift":
      return readArctic(src, net, budget !== undefined ? { maxRequests: Math.min(budget, src.max_requests ?? 2) } : {});
    case "official_page":
    case "data_diff":
      throw new Error(`${src.collector} is read by collectAll (needs the stored snapshot)`);
    case "tg_inbox":
      return tgInboxDrafts(src.id); // س-۱۳۹: posts the read-only reader left in the sealed inbox
    case "bsky_feed":
      return bskyFeedToDrafts((await net.fetchText(src.url, { headers: { accept: "application/json" } })).text);
    case "models_dev":
      return modelsDevFree((await net.fetchText(src.url, { headers: { accept: "application/json" } })).text, s.models_dev_exclude_provider_patterns, s.models_dev_exclude_providers);
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  return Promise.race([p, new Promise<T>((_, rej) => { t = setTimeout(() => rej(new Error(`source timeout after ${ms} ms`)), ms); })]).finally(() => clearTimeout(t));
}

/** S-113: short hash of a source address (the state shows that it changed, never the address). */
export function urlHash(u: string): string { return createHash("sha256").update("chita-src-url\n").update(u).digest("hex").slice(0, 16); }

function freshState(src: SourceConfig, prev?: SourceState): SourceState {
  return {
    group: src.group, type: src.type, enabled: src.enabled, ...(src.sensitive ? {} : { url_hash: urlHash(src.url) }), // a short hash, never an address on the public data branch
    state: prev?.state ?? "ok", disabled_reason: prev?.disabled_reason ?? null, waiting_label: src.waiting_label ?? null,
    needs_bypass: prev?.needs_bypass ?? src.needs_bypass, recent: prev?.recent ?? [],
    rung: prev?.rung ?? null, rung_checked_at: prev?.rung_checked_at ?? null, page_checked_on: prev?.page_checked_on ?? null, skip_reason: null,
    last_attempt: prev?.last_attempt ?? null, last_ok: prev?.last_ok ?? null, fail_count: prev?.fail_count ?? 0,
    retry_after: prev?.retry_after ?? null, last_error: prev?.last_error ?? null, last_count: 0, last_new: 0, duration_ms: 0,
    http_etag: prev?.http_etag ?? null, http_last_modified: prev?.http_last_modified ?? null, gate_last: prev?.gate_last ?? null, last_bytes: prev?.last_bytes, not_modified: false,
    ...(prev?.day_requests ? { day_requests: prev.day_requests } : {}), ...(prev?.off_for_good ? { off_for_good: true } : {}),
    ...(prev?.bridge_off ? { bridge_off: prev.bridge_off } : {}), ...(prev?.newest_post ? { newest_post: prev.newest_post } : {}),
  };
}

/** D-068: a server-side error (HTTP 500-599) is transient; such a source is retried daily, never left for a week. */
export function isTransientError(err: unknown): boolean {
  return err instanceof HttpError && err.status >= 500 && err.status <= 599;
}
const TRANSIENT_TEXT = /\bHTTP 5\d\d\b/;
const transientDays = (s: CollectSettings) => s.retry_transient_after_days ?? 1;

/** D-068: a source disabled earlier by HTTP 5xx under the weekly rule gets the daily rule (retry at most one day after its last attempt). */
export function applyTransientRule(st: SourceState, s: CollectSettings): void {
  if (st.state !== "disabled_auto" || !st.retry_after || !st.last_error || !TRANSIENT_TEXT.test(st.last_error)) return;
  const base = st.last_attempt ? Date.parse(st.last_attempt) : Date.parse(st.retry_after) - s.retry_disabled_after_days * DAY;
  const daily = base + transientDays(s) * DAY;
  if (Date.parse(st.retry_after) > daily) {
    st.retry_after = new Date(daily).toISOString();
    st.disabled_reason = `${st.fail_count} consecutive server errors (HTTP 5xx); retried daily (D-068)`;
  }
}

/** D-058: a watched source that failed in more than half of its runs inside the window gets needs_bypass. */
export function checkInstability(st: SourceState, s: CollectSettings, now: Date): void {
  const cut = now.getTime() - s.instability_window_hours * 3_600_000;
  st.recent = [...st.recent.filter((r) => Date.parse(r.at) >= cut), { at: now.toISOString(), ok: st.state === "ok" }];
  const fails = st.recent.filter((r) => !r.ok).length;
  if (st.recent.length >= s.instability_min_attempts && fails * 2 > st.recent.length && st.state !== "needs_bypass") {
    st.state = "needs_bypass"; st.needs_bypass = true;
    st.disabled_reason = `unstable: failed ${fails} of ${st.recent.length} runs in ${s.instability_window_hours} h; waits for phase 3 bypass`;
    st.retry_after = new Date(now.getTime() + s.retry_disabled_after_days * DAY).toISOString();
  }
}

/** Q84: why a source must not be read now (off for good, or held until a set time), else null. */
export function holdCheck(src: SourceConfig, st: SourceState, now: Date): string | null {
  if (st.off_for_good) return "off for good after the final try (Q84)";
  if (src.hold_until && now.getTime() < Date.parse(src.hold_until)) return `held until ${src.hold_until} (Q84)`;
  return null;
}

/** Whether a source is attempted this run (D-025, D-046, D-047, D-061, D-065). Sets st.skip_reason when not. */
export function shouldAttempt(src: SourceConfig, st: SourceState, now: Date, s?: CollectSettings): boolean {
  if (!src.enabled) return false;
  const waiting = st.retry_after && Date.parse(st.retry_after) > now.getTime();
  // Once the ladder exists, sources that were only waiting for it are tried right away (D-047).
  const bypassReady = !!s?.bypass_available && st.state === "needs_bypass";
  if ((st.state === "disabled_auto" || st.state === "needs_bypass" || st.state === "needs_proxy") && waiting && !bypassReady) {
    st.skip_reason = `${st.state} until ${st.retry_after}`;
    return false;
  }
  const sched = scheduleOf(src);
  if (sched !== "hourly" && s && !isScheduleDue(sched, st.page_checked_on, now, s.official_page_hour_tehran)) {
    st.skip_reason = `${sched} check ${st.page_checked_on ? "done for " + st.page_checked_on : "waits for " + s.official_page_hour_tehran + ":00 Tehran"} (D-061, S-097)`;
    return false;
  }
  return true;
}

/** Rung to start from: the one that worked last time, but from rung 1 again after rung_recheck_days. */
export function startRung(st: SourceState, now: Date, s: CollectSettings): Rung {
  if (!st.rung || st.rung === 1) return 1;
  if (!st.rung_checked_at || now.getTime() - Date.parse(st.rung_checked_at) >= s.rung_recheck_days * DAY) return 1;
  return st.rung;
}

export interface CollectResult {
  items: RawItem[];
  states: Record<string, SourceState>;
  summary: CollectSummary;
  seen: SeenIndex;
  groups: GroupIndex;
  /** Group و snapshots that are new or changed this run (id → cleaned text). */
  pages: Record<string, string>;
  /** Step 4: repo references from the ح lead sources, only for the encrypted hunt inbox (never stored readable). */
  huntRefs: { repo: string; source_id: string; at: string }[];
}

export interface CollectOptions {
  now: Date;
  seen: SeenIndex;
  groups: GroupIndex;
  prevStates: Record<string, SourceState>;
  breakSource?: string | null;
  /** Phase 3 ladder; without it every source is read with a plain request. */
  ladder?: Ladder;
  /** Group و: last stored snapshot per source id. */
  pages?: Record<string, string>;
  /** S-097: one-time probe of new sources: schedules and "not changed" are ignored, nothing is skipped by time. */
  probe?: boolean;
  /** S-098: sensitive groups (from the repo secret); default: RADAR_SENSITIVE from the environment. */
  sensitive?: Sensitive;
  /** س-۱۳۴: the uneven pause of the paced pass (tests pass a fake clock) */
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

/** س-۱۳۴: uneven pause between two paced requests, inside [min, max] ms. */
export const pacedPause = (min: number, max: number, rnd: () => number = Math.random): number => Math.round(min + (max - min) * Math.min(1, Math.max(0, rnd())));

export async function collectAll(cfg: SourcesFile, net: Net, opts: CollectOptions): Promise<CollectResult> {
  const s = cfg.settings;
  const now = opts.now;
  const iso = now.toISOString();
  const day = iso.slice(0, 10);
  const states: Record<string, SourceState> = {};
  const perSource: { src: SourceConfig; drafts: Draft[] }[] = [];
  const pages: Record<string, string> = {};
  const bypass: CollectSummary["bypass"] = { needed: 0, read: 0, by_rung: {}, needs_proxy: [], solver_started: false, ms: 0, excluded: [] };
  const useLadder = !!opts.ladder && s.bypass_available;

  // S-113: a source whose address changed starts fresh at the new one (state and stored page), so its first read
  // there is a baseline and an old failure label does not hold it back.
  {
    const prevStates = { ...opts.prevStates };
    const prevPages = opts.pages ? { ...opts.pages } : opts.pages;
    for (const src of cfg.sources) {
      const p = prevStates[src.id];
      if (p && !src.sensitive && (p.url_hash ?? urlHash(src.replaced_url ?? src.url)) !== urlHash(src.url)) { delete prevStates[src.id]; if (prevPages) delete prevPages[src.id]; }
    }
    opts = { ...opts, prevStates, pages: prevPages };
  }
  const sources = cfg.sources.map((src) =>
    opts.breakSource && src.id === opts.breakSource ? { ...src, url: `https://broken-source-test.invalid/${src.id}`, repo: "broken-source-test/does-not-exist-404", enabled: true } : src,
  );
  if (opts.breakSource && !sources.some((x) => x.id === opts.breakSource)) throw new Error(`unknown source for break test: ${opts.breakSource}`);

  const sens = opts.sensitive ?? parseSensitive(process.env.RADAR_SENSITIVE);
  let avoidDropped = 0;
  const huntRefs: CollectResult["huntRefs"] = [];
  // Step 4: keyed short code per repo (HMAC with the secret's key): unreadable without the secret.
  const hsec = process.env.RADAR_SENSITIVE;
  const huntTag = hsec?.trim() ? (r: string) => createHmac("sha256", vaultKey(hsec)).update(r.toLowerCase()).digest("hex").slice(0, 8) : undefined;
  const pacedSent = new Map<string, number>();
  const newOff: { id: string; code: BridgeOffCode; at: string }[] = [];
  const readOne = async (src: SourceConfig, gateNewest?: string | null, baseNet?: Net) => {
    const st = freshState(src, opts.prevStates[src.id]);
    states[src.id] = st;
    if (!src.enabled) {
      st.state = "disabled_manual"; st.disabled_reason = src.disabled_reason ?? "disabled in config"; return;
    }
    if ((sens.sourceAvoid ?? sens.avoid).some((re) => re.test(src.url))) { st.state = "disabled_manual"; st.disabled_reason = "avoid list: never read (S-098)"; return; }
    // س-۱۳۴ (answer 95): a bridge that switched itself off stays off until the config is changed by hand
    if (src.bridge && st.bridge_off) { st.state = "disabled_auto"; st.disabled_reason = `bridge off: ${st.bridge_off.code} (answer 95)`; st.skip_reason = st.disabled_reason; return; }
    const wasWaiting = st.state === "needs_bypass";
    // Q84: a source whose final try failed stays off for good; a held source is not read before hold_until.
    const hold = holdCheck(src, st, now);
    if (hold) { st.skip_reason = hold; if (st.off_for_good) { st.state = "disabled_manual"; } return; }
    applyTransientRule(st, s);
    const today = tehranParts(now).date;
    const arcticLeft = src.collector === "arctic_shift" ? arcticBudgetLeft(src, st.day_requests, today) : Infinity;
    if (src.collector === "arctic_shift" && arcticLeft <= 0 && !opts.probe) { st.skip_reason = `daily request cap used (${st.day_requests?.n ?? 0}) (Q84)`; return; }
    if (opts.probe) { /* S-097: the one-time test reads every source once */ }
    else if (!shouldAttempt(src, st, now, s)) return; // keeps disabled_auto / needs_bypass / needs_proxy until retry_after
    // S-097: a big file is read only after its commit feed shows a new newest entry (or when no snapshot exists yet).
    if (src.gate_source && !opts.probe && opts.pages?.[src.id] !== undefined && (!gateNewest || gateNewest === st.gate_last)) {
      st.skip_reason = `waits for a new entry in ${src.gate_source} (S-097)`; return;
    }
    const t0 = Date.now();
    st.last_attempt = iso;
    const ladderOk = useLadder && src.collector !== "arctic_shift" && !src.paced; // an API with a 429 rule, or a paced source: never the browser
    const from = ladderOk ? startRung(st, now, s) : 1;
    const lad = ladderOk ? opts.ladder!.forSource(from) : null;
    const got: { etag?: string | null; lm?: string | null } = {};
    const conditional = !opts.probe && (src.collector === "feed" || (src.collector === "data_diff" && opts.pages?.[src.id] !== undefined));
    const srcNet = sourceNet(lad?.net ?? baseNet ?? net, src, st, conditional, got);
    try {
      const target = src.collector === "github_list" ? "https://api.github.com/" : src.url;
      st.not_modified = false;
      if (!isPublicUrl(target)) throw new BlockedUrlError("blocked non-public source URL");
      const limit = s.source_timeout_ms + (useLadder ? s.bypass_budget_ms : 0);
      let drafts: Draft[];
      if (src.collector === "official_page") {
        const r = await withTimeout(srcNet.fetchText(src.url, { headers: { accept: "text/html" } }), limit);
        const page = normalizePageText(r.text, s.official_page_max_chars);
        // س-۱۲۰ (Q79): every stored page is scrubbed, not only pages of sensitive sources (a third-party page may name one)
        const text = scrub(page, sens);
        if (text.length < 40) throw new Error("official page has almost no text");
        drafts = pageChangeDrafts(src.id, src.url, src.provider, opts.pages?.[src.id], text);
        if (opts.pages?.[src.id] !== text) pages[src.id] = text;
        st.page_checked_on = tehranParts(now).date;
      } else if (src.collector === "data_diff") {
        drafts = await withTimeout(readData(src, s, srcNet, opts.pages?.[src.id], pages, sens, src.hunt ? huntTag ?? null : undefined), limit);
      } else {
        drafts = await withTimeout(runCollector(src, s, srcNet, src.collector === "arctic_shift" ? arcticLeft : undefined), limit);
      }
      if (src.keyword_filter) { const re = new RegExp(src.keyword_filter, "i"); drafts = drafts.filter((d) => re.test(`${d.title}\n${d.text}`)); }
      // س-۱۳۴ (answer 95): a bridge read: suspicious link or 14 days silent → off; else every post is an early warning only
      let bridgeOff: BridgeOffCode | null = null;
      if (src.bridge) { const j = judgeBridgeRead(src, st, drafts, now); drafts = j.drafts; bridgeOff = j.off; }
      if (scheduleOf(src) !== "hourly") st.page_checked_on = tehranParts(now).date;
      if (src.gate_source) st.gate_last = gateNewest ?? st.gate_last ?? null;
      if (got.etag !== undefined) { st.http_etag = got.etag; st.http_last_modified = got.lm ?? null; }
      if (src.collector === "arctic_shift") { const a = arcticStats.get(src.id); st.last_requests = a?.requests ?? 0; st.last_429 = a?.rate_limited ?? 0; }
      perSource.push({ src, drafts });
      st.state = "ok"; st.last_ok = iso; st.fail_count = 0; st.retry_after = null; st.last_error = null;
      st.needs_bypass = false; st.disabled_reason = null; st.last_count = drafts.length;
      if (bridgeOff) { switchOff(st, bridgeOff, iso); newOff.push({ id: src.id, code: bridgeOff, at: iso }); }
      if (lad) {
        const used = lad.usedRung() ?? from;
        st.rung = used;
        if (from === 1) st.rung_checked_at = iso;
        if ((wasWaiting || from > 1 || lad.walledAtPlain()) && !src.exclude_from_bypass_ratio) { bypass.needed++; bypass.read++; bypass.by_rung[String(used)] = (bypass.by_rung[String(used)] ?? 0) + 1; }
      }
    } catch (err) {
      if (err instanceof NotModified) {
        // S-097: "not changed" is a normal, successful read with nothing new.
        perSource.push({ src, drafts: [] });
        st.state = "ok"; st.last_ok = iso; st.fail_count = 0; st.retry_after = null; st.last_error = null; st.not_modified = true; st.last_count = 0;
        if (scheduleOf(src) !== "hourly") st.page_checked_on = tehranParts(now).date;
        if (src.bridge && isSilent(st.newest_post, now)) { switchOff(st, "silent_14d", iso); newOff.push({ id: src.id, code: "silent_14d", at: iso }); }
        return;
      }
      const msg = scrub(mask(err instanceof Error ? `${err.name}: ${err.message}` : String(err)), sens).slice(0, 300);
      st.last_error = msg;
      if (lad && (wasWaiting || from > 1 || lad.walledAtPlain() || err instanceof NeedsProxyError)) {
        if (src.exclude_from_bypass_ratio) bypass.excluded!.push(src.id); else bypass.needed++; // D-069
      }
      if (from === 1 && lad) st.rung_checked_at = iso;
      if (err instanceof NeedsProxyError) {
        // SPEC §8, D-065: closed at all three rungs → label, no proxy; not counted as a failure, weekly retry.
        st.state = "needs_proxy"; st.needs_bypass = true;
        st.disabled_reason = "needs proxy: closed at all three rungs";
        st.retry_after = new Date(now.getTime() + s.retry_disabled_after_days * DAY).toISOString();
        bypass.needs_proxy.push(src.id);
      } else if (err instanceof BypassBudgetError) {
        st.state = "needs_bypass"; st.needs_bypass = true;
        st.disabled_reason = "bypass time budget used up; retried next run";
        st.retry_after = null;
      } else if (err instanceof AntiBotError && !s.bypass_available) {
        // D-047: anti-bot only → label, move to phase 3, not counted as a failure.
        st.state = "needs_bypass"; st.needs_bypass = true;
        st.disabled_reason = "anti-bot wall; waits for phase 3 bypass";
        st.retry_after = new Date(now.getTime() + s.retry_disabled_after_days * DAY).toISOString();
      } else {
        st.fail_count += 1;
        if (st.fail_count >= s.auto_disable_after) {
          const transient = isTransientError(err);
          st.state = "disabled_auto";
          st.disabled_reason = transient ? `${st.fail_count} consecutive server errors (HTTP 5xx); retried daily (D-068)` : `${st.fail_count} consecutive failures`;
          st.retry_after = new Date(now.getTime() + (transient ? transientDays(s) : s.retry_disabled_after_days) * DAY).toISOString();
        } else st.state = "failing";
      }
    } finally {
      st.duration_ms = Date.now() - t0;
      if (src.collector === "arctic_shift") {
        const a = arcticStats.get(src.id); const sent = a?.requests ?? 0;
        const d = tehranParts(now).date;
        st.day_requests = { date: d, n: (st.day_requests?.date === d ? st.day_requests.n : 0) + sent };
        arcticStats.delete(src.id);
        if (st.state !== "ok" && src.final_try_on && d >= src.final_try_on) {
          st.off_for_good = true; st.state = "disabled_manual"; st.retry_after = null;
          st.disabled_reason = `final try on ${d} failed; off for good (Q84)`;
        }
      }
      if (src.paced) {
        const d = tehranParts(now).date;
        st.day_requests = { date: d, n: (st.day_requests?.date === d ? st.day_requests.n : 0) + (pacedSent.get(src.id) ?? 0) };
      }
      if (src.watch_instability) checkInstability(st, s, now);
    }
  };
  // س-۱۳۴ (answer 92, limits of س-۱۲۹): official feeds, official Bluesky accounts and bridges are read one after another
  // with an uneven 2-9 s pause, at most daily_cap requests a Tehran day (every request counted), and the pass stops at
  // the first 429 or challenge page; where and why it stopped is kept in the run summary (status.collect.paced).
  const pc = s.paced ?? { min_pause_ms: 2000, max_pause_ms: 9000, daily_cap: 1500 };
  const pacedList = sources.filter((x) => x.paced && !x.gate_source);
  const today0 = tehranParts(now).date;
  let pacedUsed = pacedList.reduce((a, x) => a + (opts.prevStates[x.id]?.day_requests?.date === today0 ? opts.prevStates[x.id]!.day_requests!.n : 0), 0);
  let pacedStop: NonNullable<CollectSummary["paced"]>["stopped"] = null;
  let pacedRead = 0, pacedSkipped = 0;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pacedPass = async () => {
    let first = true;
    for (const src of pacedList) {
      if (pacedStop || (!opts.probe && pacedUsed >= pc.daily_cap)) {
        pacedStop ??= { source_id: src.id, reason: "daily_cap", at: iso };
        const st = freshState(src, opts.prevStates[src.id]); states[src.id] = st;
        if (src.bridge && st.bridge_off) { st.state = "disabled_auto"; st.disabled_reason = `bridge off: ${st.bridge_off.code} (answer 95)`; }
        st.skip_reason = pacedStop.reason === "daily_cap" ? `daily request cap used (${pacedUsed} of ${pc.daily_cap}) (S-134)` : `paced pass stopped at the first ${pacedStop.reason} (S-134)`;
        pacedSkipped++; continue;
      }
      let wall: "429" | "challenge" | null = null;
      const pn: Net = {
        resolveFinal: (u) => net.resolveFinal(u),
        async fetchText(u, o) {
          if (!first) await sleep(pacedPause(pc.min_pause_ms, pc.max_pause_ms, opts.random));
          first = false; pacedUsed++; pacedSent.set(src.id, (pacedSent.get(src.id) ?? 0) + 1);
          try { return await net.fetchText(u, o); }
          catch (e) { if (e instanceof AntiBotError) wall = e.status === 429 ? "429" : "challenge"; else if ((e as { status?: number }).status === 429) wall = "429"; throw e; }
        },
      };
      await readOne(src, undefined, pn);
      if (states[src.id]?.last_attempt === iso) pacedRead++;
      if (wall) pacedStop = { source_id: src.id, reason: wall, at: iso };
    }
  };
  await Promise.all([...sources.filter((x) => !x.gate_source && !x.paced).map((x) => readOne(x)), pacedPass()]);
  // S-097: gated big files after their commit feeds.
  for (const src of sources.filter((x) => x.gate_source)) {
    const g = perSource.find((p) => p.src.id === src.gate_source);
    await readOne(src, g?.drafts[0]?.url ?? null);
  }

  // Normalize + dedupe in config order, so results are deterministic.
  const order = new Map(sources.map((x, i) => [x.id, i]));
  perSource.sort((a, b) => (order.get(a.src.id) ?? 0) - (order.get(b.src.id) ?? 0));

  const seen: SeenIndex = { ...opts.seen };
  const groups: GroupIndex = structuredClone(opts.groups);
  const items: RawItem[] = [];
  const byGroup: CollectSummary["by_group"] = {};
  const ce = { total: 0, new_free: 0, needs_recheck: 0, unknown: 0, unknown_pct: 0, seen_before: 0, baseline: 0 };
  let rawTotal = 0, dup = 0, expansions = 0;
  const shortCache = new Map<string, string | null>();
  const touched = new Set<string>();

  async function officialKey(src: SourceConfig, d: Draft): Promise<string | null> {
    const srcHost = hostOf(src.url);
    // س-۱۳۴: a sensitive source's own post address is never a key, and no address that holds a sensitive name is
    const cands = (d.official_url ? [d.official_url] : src.sensitive ? d.links : [d.url, ...d.links]).filter((u) => !src.sensitive || scrub(u, sens) === u);
    for (const raw of cands) {
      let u = cleanUrl(raw, s.strip_params);
      if (!u || !isPublicUrl(u)) continue; // rule 7: never use or request internal addresses
      let h = hostOf(u);
      if (!h) continue;
      if (hostMatches(h, s.short_link_hosts)) {
        if (!shortCache.has(u)) {
          if (expansions >= s.max_short_link_expansions) { shortCache.set(u, null); }
          else {
            expansions++;
            try { shortCache.set(u, cleanUrl(await net.resolveFinal(u), s.strip_params)); } catch { shortCache.set(u, null); }
          }
        }
        const fin = shortCache.get(u);
        if (!fin || !isPublicUrl(fin)) continue;
        u = fin; h = hostOf(u);
        if (!h || hostMatches(h, s.short_link_hosts)) continue;
      }
      if (hostMatches(h, s.official_key_excluded_hosts)) continue;
      if (!d.official_url && srcHost && h === srcHost) continue; // a listing site is never its own items' official page
      return normalizeKey(u);
    }
    return null;
  }

  let baselineHeld = 0;
  for (const { src, drafts } of perSource) {
    const st = states[src.id]!;
    const g = (byGroup[src.group] ??= { raw: 0, new: 0 });
    // S-098 (manager, 2026-12-19): the first read of a new (trial) source is only a baseline. Its items are marked
    // seen but make no lead and never reach the AI queue, except items published in the last 48 hours.
    // S-099 (manager): the first read of every official page or official change feed is only a baseline too, with no
    // 48-hour exception (its entries are not new events).
    const official = src.group === "vav" || src.collector === "official_page" || src.collector === "change_feed";
    const baseline = (!!src.trial || official) && !opts.prevStates[src.id]?.last_ok && !opts.probe;
    const strictBaseline = baseline && official;
    const recentCut = now.getTime() - (s.baseline_recent_hours ?? 48) * 3_600_000;
    for (const d of drafts) {
      rawTotal++; g.raw++;
      const url = cleanUrl(d.url, s.strip_params);
      if (!url) continue;
      const key = d.event_id ? `${url}#ev:${d.event_id}` : url;
      const text = mask(d.text);
      const keyHash = sha(`u:${key}`);
      const norm = text.toLowerCase().replace(/https?:\/\/\S+/g, "").replace(/[\s\p{P}]+/gu, " ").trim();
      const textHash = !d.event_id && norm.length >= 40 ? sha(`t:${norm}`) : null;
      if (seen[keyHash] || (textHash && seen[textHash])) { dup++; if (d.event_kind) ce.seen_before++; continue; }
      seen[keyHash] = day;
      if (textHash) seen[textHash] = day;
      // S-098: a lead that points to the avoid list is dropped and counted (never stored, never shown).
      if (sens.avoid.length && [d.url, d.official_url ?? "", ...d.links, ...(`${d.title}\n${d.text}`.match(/https?:\/\/[^\s"'<>)\]]+|(?:t\.me|github\.com)\/[^\s"'<>)\]]+/g) ?? [])].some((u) => u && isAvoided(u, sens))) { avoidDropped++; continue; }
      if (baseline) {
        const t = d.published_at ? Date.parse(d.published_at) : NaN;
        if (strictBaseline || !(Number.isFinite(t) && t >= recentCut)) { baselineHeld++; if (d.event_kind) ce.baseline++; continue; }
      }
      // Step 4 (manager's condition 1): in posts of the ح lead sources every GitHub repo reference is replaced by a
      // fixed label; the names go only to the encrypted hunt inbox and the rule-12 filter.
      let title0 = d.title, text0 = text, links0 = d.links;
      let hunted = false;
      if (src.hunt) {
        const all = [...new Set([...(d.hunt_refs ?? []), ...repoRefs([d.url, ...d.links, title0, text0].join(" "))])];
        const a = stripRepoRefs(title0, all, huntTag), b = stripRepoRefs(text0, all, huntTag);
        const refs = all;
        title0 = a.text; text0 = b.text; links0 = d.links.filter((l) => repoRefs(l).length === 0);
        hunted = repoRefs(d.url).length > 0;
        for (const r of refs) huntRefs.push({ repo: r, source_id: src.id, at: iso });
      }
      // S-099: a change event counts only when it is new (not seen before, not part of a first-read baseline).
      if (d.event_kind) { ce.total++; ce[d.event_kind]++; }
      const ok = await officialKey(src, d);
      const provider = d.provider ?? (ok ? ok.split("/")[0]! : null);
      const group_key = ok && provider ? `${provider}|${ok}` : null;
      const id = sha(key, 16);
      const links = [...new Set(links0.map((l) => cleanUrl(l, s.strip_params)).filter((l): l is string => !!l && isPublicUrl(l) && scrub(l, sens) === l))].slice(0, 20);
      // S-098: posts of sensitive sources keep no address of their own; names are scrubbed from every stored text.
      const opaque = src.sensitive || hunted;
      const shownUrl = opaque ? opaqueUrl(url) : url;
      items.push({
        id, key: opaque ? shownUrl : key, source_id: src.id, source_group: src.group, url: shownUrl, title: scrub(mask(title0), sens), text: scrub(text0, sens),
        published_at: d.published_at, collected_at: iso, links, event_id: d.event_id ?? null, event_kind: d.event_kind ?? null,
        provider, official_key: ok, group_key,
        flags: [...new Set([...(src.relay_hub ? [src.relay_scope === "per_post" ? "relay_forum" : "relay_hub"] : []), ...(d.flags ?? [])])], // س-۱۴۶ (3-c)
      });
      st.last_new++; g.new++;
      if (group_key) {
        const e = (groups[group_key] ??= { first_seen: day, last_seen: day, count: 0, sources: [], items: [] });
        e.last_seen = day; e.count++;
        if (!e.sources.includes(src.id)) e.sources.push(src.id);
        e.items = [...e.items, id].slice(-20);
        touched.add(group_key);
      }
    }
  }
  ce.unknown_pct = ce.total ? Math.round((ce.unknown / ce.total) * 1000) / 10 : 0;

  const vals = Object.values(states);
  const summary: CollectSummary = {
    at: iso, dry_run: !!opts.breakSource, broken_source: opts.breakSource ?? null,
    sources_total: vals.length,
    sources_ok: vals.filter((v) => v.state === "ok" && v.last_attempt === iso).length,
    sources_failed: vals.filter((v) => v.last_attempt === iso && v.state !== "ok").length,
    sources_skipped: vals.filter((v) => v.last_attempt !== iso).length,
    not_read: Object.entries(states).filter(([, v]) => !(v.state === "ok" && v.last_attempt === iso))
      .map(([id, v]) => ({ id, state: v.last_attempt === iso ? v.state : (/^(daily|weekly) check|^waits for a new entry/.test(v.skip_reason ?? "") ? "skipped" : v.state), reason: (v.last_attempt === iso ? v.last_error : v.skip_reason ?? v.disabled_reason) ?? v.last_error ?? "skipped" }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    raw_total: rawTotal, raw_new: items.length, baseline_held: baselineHeld, avoid_dropped: avoidDropped, hunt_refs: huntRefs.length,
    sensitive: { loaded: sens.sources.length > 0, avoid_filter: sens.avoid.length > 0 }, // S-099: yes/no only, never content
    duplicates: dup, by_group: byGroup, change_events: ce,
    groups_touched: touched.size, short_links_expanded: expansions,
    bypass: { ...bypass, solver_started: opts.ladder?.solverStarted ?? false, ms: opts.ladder?.spentMs ?? 0 },
    ...(pacedList.length ? { paced: { day: today0, requests_today: pacedUsed, cap: pc.daily_cap, read: pacedRead, skipped: pacedSkipped, stopped: pacedStop } } : {}),
    ...(sources.some((x) => x.bridge) ? { bridges: (() => {
      const ids = sources.filter((x) => x.bridge).map((x) => x.id);
      const off = ids.filter((id) => states[id]?.bridge_off).map((id) => ({ id, code: states[id]!.bridge_off!.code, at: states[id]!.bridge_off!.at }));
      return { total: ids.length, active: ids.length - off.length, off, new_off: newOff };
    })() } : {}),
  };
  return { items, states, summary, seen, groups, pages, huntRefs };
}

/** D-051 / SPEC §15 pruning. */
export function pruneSeen(seen: SeenIndex, now: Date, days: number): SeenIndex {
  const cut = new Date(now.getTime() - days * DAY).toISOString().slice(0, 10);
  return Object.fromEntries(Object.entries(seen).filter(([, d]) => d >= cut));
}
export function pruneGroups(groups: GroupIndex, now: Date, days: number): GroupIndex {
  const cut = new Date(now.getTime() - days * DAY).toISOString().slice(0, 10);
  return Object.fromEntries(Object.entries(groups).filter(([, g]) => g.last_seen >= cut));
}

/** S-097: a data file or a page without a feed, compared line by line with the previous run. */
async function readData(src: SourceConfig, s: CollectSettings, net: Net, prev: string | undefined, pages: Record<string, string>, sens?: Sensitive, huntTag?: ((r: string) => string) | null): Promise<Draft[]> {
  const hunt = huntTag !== undefined;
  const r = await net.fetchText(src.url, { headers: { accept: src.data_format === "html" ? "text/html" : "*/*", ...githubHeaders(src.url) } });
  const fmt = src.data_format ?? (/^\s*[[{]/.test(r.text) ? "json" : /<html|<body|<div/i.test(r.text.slice(0, 2000)) ? "html" : "text");
  let lines = dataLines(r.text, fmt, src.line_filter, src.max_chars ?? s.official_page_max_chars);
  // Step 4: a ح data file keeps no repo names in its public snapshot; refs of new lines go to the hunt inbox.
  let refs: string[] = [];
  if (hunt) {
    const per = lines.split("\n").map((l) => stripRepoRefs(l, [], huntTag ?? undefined));
    const before = new Set((prev ?? "").split("\n"));
    refs = prev === undefined ? [] : [...new Set(per.filter((x) => !before.has(x.text)).flatMap((x) => x.refs))];
    lines = [...new Set(per.map((x) => x.text))].join("\n");
  }
  const text = sens ? scrub(lines, sens) : lines;
  if (r.text.trim().length < 2) throw new Error("empty response");
  if (prev !== text) pages[src.id] = text;
  return pageChangeDrafts(src.id, src.url, src.provider, prev, text).map((d) => {
    const links = [...new Set((d.text.match(/https?:\/\/[^\s"'<>)\]]+/g) ?? []))].slice(0, 20);
    return { ...d, title: d.title.replace(/^Official page changed/, "Data changed"), official_url: undefined, links, flags: ["data_changed"], ...(hunt ? { hunt_refs: refs } : {}) };
  });
}
