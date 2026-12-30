// Phase 4 pipeline: queue → screen (batched) → extract → safety → candidates (all "unverified", D-076).
import { hostOf } from "../lib/url.js";
import { mask } from "../lib/mask.js";
import { BudgetReached, CallCapReached, Chain, ChainExhausted, DailyStop, ReserveStop, parseJsonAnswer, type AiStatusUsage, type CallAudit, type ChainCfg, type HttpPost } from "./chain.js";
import { type EvidenceDetail, extractMany, extractOne, type ExtractCtx, type ExtractOutcome } from "./extract.js";
import { clusterDuplicates } from "./dedupe.js";
import { applyTerms, COMMON_TERMS_PATHS, findDocsLink, findTermsLink, isFrontPage, isTermsUrl, missingMust, needsTermsRead, parentPage, TERMS_SYSTEM } from "./details.js";
import { htmlToText } from "../collectors/text.js";
import { fencePost } from "./safety.js";
import { preDrop } from "./safety.js";
import { screenBatch, type ScreenOut } from "./screen.js";
import { addPageContext, keepUnfinished } from "./screen-context.js";
import type { AiItem, Candidate, Reject } from "./types.js";
import { applyManualTests, deepenCard, emptyDepth, withGate, withReview, type DepthSummary, type ManualTest, type PageReader } from "./depth.js";
import type { OfficialSearch } from "./search.js";
import { mergeBetter } from "./better.js";

export interface AiRunSummary {
  at: string;
  enabled: boolean;
  queue_before: number;
  queue_after: number;
  dropped_old: number;
  /** س-۱۴۳: official pages read for short items before the screen; short items kept «ناتمام» instead of rejected */
  screen_pages?: number;
  short_unfinished?: number;
  deduped?: number; // S-100: copies of one offer not sent to the AI
  archived_old?: number; // S-099: archived without AI (older than backlog_archive_days)
  screened: number;
  labels: { free: number; trial: number; irrelevant: number };
  dropped: { fake_card: number; gmail_2fa: number; forged_docs?: number };
  extracted: number;
  rejected: number;
  multi_converted: number;
  relay_warned: number;
  calls: number;
  ms: number;
  stopped_by: string | null;
  services_log: string[];
  keepalive: string | null;
  /** س-۱۰۹: the 80 % daily stop was reached in this run (the AI step stopped for the day). */
  daily_stop?: string | null;
  /** س-۱۳۸: this run stopped at the queue reserve; left_in_queue = items still waiting when it stopped */
  reserve_stop?: { kept: number; left_in_queue: number };
  /** Q73: kept in the queue because the first service was busy / retried this run / sent to review as «ناتمام» */
  retry?: { requeued: number; retried: number; unfinished: number };
  /** س-۱۱۷: not-AI offers moved to the private «filtered» list; no-quote answers moved to private review */
  filtered?: number;
  /** س-۱۴۶: posts kept in the sealed quarantine list instead of an immediate removal */
  quarantined?: number;
  no_evidence_review?: number;
  /** س-۱۱۴: official terms/FAQ pages read this run */
  terms_read?: number;
  /** س-۱۱۸: deep reads and targeted searches */
  depth?: DepthSummary;
  search?: { keys: { tinyfish: string; tavily: string }; used_today: number; log: string[] };
  /** س-۱۰۹: requests sent today (provider's quota day) per service, after this run. */
  requests_today?: Record<string, number>;
  /** س-۱۰۹: where this run's cards went (private review list or public data file) and the output guard counts. */
  review?: { review_only: boolean; to_review: number; stored: boolean; public: number; guard_rejected: number; guard_by_reason: Record<string, number>; duplicates_folded?: number; expired?: number; offers_total?: number; offers_expired?: number; recheck?: { kept: number; changed: number; kind: number; category: number; expiry: number }; filtered_total?: number; filtered_moved?: Record<string, number>; manual_picks_week?: number };
}

/** S-100: per-source counts since the AI step was switched on (share of free/trial and yield per source). */
export interface SourceYield { screened: number; free: number; trial: number; irrelevant: number; dropped: number; candidates: number; duplicates: number; /** S-113: dropped by the 7-day rule */ too_old?: number }
export interface AiState extends AiStatusUsage {
  rejects: Reject[];
  /** S-100: first run with ai_enabled (the first 24 hours use backlog_archive_days_first_day). */
  enabled_at?: string;
  yield?: Record<string, SourceYield>;
  /** س-۱۱۸: targeted searches per Tehran day (fixed cap 25 for the whole radar) */
  search_usage?: Record<string, number>;
  /** س-۱۳۶ (answer 98-b): the hourly run's own searches per Tehran day (cap 15, beside the shared 25) */
  search_hourly_usage?: Record<string, number>;
  /** س-۱۳۸ (answer 99): the completion queue's Gemini use and runs per Gemini quota day (Pacific) */
  queue_gemini?: Record<string, { gemini: number; runs: number }>;
  /** س-۱۳۸: hourly runs that stopped at the queue reserve per Tehran day, and the most items left waiting */
  reserve_stops?: Record<string, { runs: number; left_max: number; left_sum: number }>;
  /** س-۱۲۰ (Q78): stored cards read deeply per Tehran day (cap 30) */
  stored_depth_usage?: Record<string, number>;
}

const blankYield = (): SourceYield => ({ screened: 0, free: 0, trial: 0, irrelevant: 0, dropped: 0, candidates: 0, duplicates: 0 });
/** S-100: per-source counts — the screening result of each item (onScreen). */
export function countScreen(state: AiState, item: AiItem, s: ScreenOut): void {
  const y = ((state.yield ??= {})[item.source_id] ??= blankYield());
  y.screened++;
  if (s.drop) y.dropped++; else y[s.label]++;
}
/** S-100: per-source counts — cards made and copies folded into another item (onItem). */
export function countOutcome(state: AiState, item: AiItem, out: Candidate | null, reason: string): void {
  const y = ((state.yield ??= {})[item.source_id] ??= blankYield());
  if (out) y.candidates++;
  else if (reason.startsWith("duplicate of ")) y.duplicates++;
}

export const emptyAiState = (): AiState => ({ usage: {}, last_used: {}, exhausted: {}, rejects: [] });

export interface RunAiOptions {
  cfg: ChainCfg;
  env: Record<string, string | undefined>;
  queue: AiItem[];
  state: AiState;
  ctx: Omit<ExtractCtx, "persianSource">;
  persianSources: Set<string>;
  disabled?: string[];
  /** س-۱۳۸: Gemini requests kept for the completion queue (the hourly run stops that many below the day stop) */
  reserve?: Record<string, number>;
  post?: HttpPost;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  /** S-093: screening results kept from an earlier run; these items are not screened again. */
  prescreened?: Map<string, ScreenOut>;
  /** Called as soon as an item is screened (before extraction); the evaluation records it at once. */
  onScreen?: (item: AiItem, s: ScreenOut) => void;
  /** Called per item outcome; the evaluation uses it. */
  onItem?: (item: AiItem, s: ScreenOut | null, out: Candidate | null, reason: string, detail?: EvidenceDetail) => void;
  /** س-۱۱۴: reads the official terms or FAQ page of new cards that need it (student, course, unchecked requirement);
   * the caller's fetch keeps the per-domain pause and rule 7; each read is one request in the daily cap. */
  terms?: { fetch: (url: string) => Promise<{ html: string; url: string } | null>; max: number };
  /** س-۱۱۸: deep reads (up to 3 official pages, browser for thin pages) + targeted in-domain searches; replaces terms */
  depth?: { reader: PageReader; search?: OfficialSearch | null; max: number; perCard: number; maxPages?: number; /** س-۱۲۱: our manual facts (e.g. the offer's own page) applied before the deep read */ manual?: ManualTest[] };
  /** س-۱۲۰ (Q78): stored cards read deeply, a few a run, only when the previous and this run were calm */
  stored?: { cards: { key: string; card: Candidate }[]; max: number; prevCalm: boolean };
  /** س-۱۴۳ fix 2: page fetch for short items with an official link (defaults to the depth reader), at most `max` a run */
  screenPage?: { fetch?: (url: string) => Promise<{ html: string; url: string } | null>; max: number };
  /** S-094: receives the chain's per-request audit at the end of the run. */
  onAudit?: (audit: CallAudit[]) => void;
}

/** Q73: an item whose extraction failed only while the first service was busy, after its two retries: private review «ناتمام». */
export interface Unfinished { item_id: string; source_id: string; url: string; title: string; reason: string; at: string }
/** س-۱۱۷: private lists — «filtered» (not an AI offer; never deleted without the manager's yes) and «review» (the AI
 * answered but gave no quote for what you get, even after one more ask). */
export interface PrivateItem { item_id: string; source_id: string; url: string; title: string; reason: string; at: string; kind?: string }
/** س-۱۴۶ (manager 2026-12-30 16:25, 3-b): no removal is immediate. A post either layer would drop is kept with its
 * whole text (keys masked), source and reason in a sealed private list for QUARANTINE_DAYS, listed every week. */
export interface Quarantined { item_id: string; source_id: string; url: string; title: string; text: string; drop: string; layer: "keyword" | "ai"; reason: string; at: string }
export const QUARANTINE_DAYS = 8; // ۷ روز به‌اضافه‌ی یک روز حاشیه تا فهرست هفتگی چیزی را جا نیندازد
export const QUARANTINE_FA = "قرنطینه";
export interface RunAiResult { candidates: Candidate[]; queue: AiItem[]; summary: AiRunSummary; unfinished: Unfinished[]; filtered: PrivateItem[]; review: PrivateItem[]; quarantine: Quarantined[]; stored_deepened?: { key: string; card: Candidate }[] }
/** س-۱۲۰ fix 2: label of a card made by the third (fallback) service */
export const PROVISIONAL_FA = "موقت";
/** س-۱۲۰ fix 2: marks a card made by a later service than the first as «موقت»; true = keep the item in the queue so the
 * next run makes it again with the first service (Gemini), at most RETRY_MAX times. */
export function markProvisional(c: Candidate, item: AiItem, s: unknown, firstExtract: string): boolean {
  if (!c.ai.extract.startsWith(`${firstExtract}/`)) {
    c.provisional = true;
    const n = item.provisional_rebuild ?? 0;
    if (n < RETRY_MAX) { item.provisional_rebuild = n + 1; item.retry_screen = s; return true; }
    return false;
  }
  delete c.provisional;
  if (item.provisional_rebuild) delete item.provisional_rebuild;
  return false;
}
/** س-۱۲۰ (Q78): was any AI service busy or slow in this run (429, 503, other 5xx, timeout)? */
export function runBusy(audit: CallAudit[]): boolean {
  return audit.some((a) => a.outcome === "error" && (a.status === 429 || a.status === 503 || a.status === "429" || a.status === "503" || (typeof a.status === "number" && a.status >= 500) || /timeout|abort/i.test(String(a.status))));
}
export const UNFINISHED_FA = "ناتمام";
export const RETRY_MAX = 2;
/** Q73: did the first service of the extraction chain answer busy (503 or 429) for this item in this run? */
export function busyFor(audit: CallAudit[], itemId: string, first: string): boolean {
  return audit.some((a) => a.stage === "extract" && a.service === first && (a.status === 503 || a.status === 429 || a.status === "503" || a.status === "429") && a.tag.replace(/^terms:/, "").split(",").includes(itemId));
}

const REJECT_KEEP = 300;

export async function runAi(o: RunAiOptions): Promise<RunAiResult> {
  const now = o.now ?? (() => new Date());
  const t0 = now().getTime();
  const chain = new Chain(o.cfg, { env: o.env, post: o.post, now, sleep: o.sleep, disabled: o.disabled, state: o.state, reserve: o.reserve });
  const sum: AiRunSummary = {
    at: now().toISOString(), enabled: o.cfg.ai_enabled !== false, queue_before: o.queue.length, queue_after: o.queue.length, dropped_old: 0, screened: 0,
    labels: { free: 0, trial: 0, irrelevant: 0 }, dropped: { fake_card: 0, gmail_2fa: 0, forged_docs: 0 }, extracted: 0, rejected: 0, multi_converted: 0, relay_warned: 0,
    calls: 0, ms: 0, stopped_by: null, services_log: [], keepalive: null,
  };
  const candidates: Candidate[] = [];
  let stored: { key: string; card: Candidate }[] | undefined;
  const unfinished: Unfinished[] = [];
  const filtered: PrivateItem[] = [];
  const review: PrivateItem[] = [];
  const quarantine: Quarantined[] = [];
  const priv = (i: AiItem, reason: string, kind?: string): PrivateItem => ({ item_id: i.id, source_id: i.source_id, url: i.url, title: i.title.slice(0, 200), reason, at: sum.at, ...(kind ? { kind } : {}) });
  const done = new Set<string>();
  // Q73: items kept for a retry enter at most retry_per_run per run (the rest wait); their screening answer is reused.
  const retryCap = o.cfg.retry_per_run ?? 10;
  const firstExtract = o.cfg.extract[0]?.id ?? "gemini";
  const pre0 = new Map<string, ScreenOut>(o.prescreened ?? []);
  let pageLeft = o.screenPage?.max ?? 15;
  let retryIn = 0;
  const queueIn = o.queue.filter((i) => { if (!i.ai_retry && !i.provisional_rebuild) return true; if (retryIn >= retryCap) return false; retryIn++; if (i.retry_screen) pre0.set(i.id, i.retry_screen as ScreenOut); return true; });
  sum.retry = { requeued: 0, retried: retryIn, unfinished: 0 };
  // S-100: copies of one offer go to the AI once (dedupe_before_ai); the copies wait on the item that is sent.
  const dupMembers = new Map<string, AiItem[]>();
  let work = queueIn;
  if (o.cfg.dedupe_before_ai) {
    const d = clusterDuplicates(queueIn);
    work = d.reps;
    const byId = new Map(o.queue.map((i) => [i.id, i]));
    for (const [id, rep] of d.dupOf) dupMembers.set(rep, [...(dupMembers.get(rep) ?? []), byId.get(id)!]);
    sum.deduped = d.dupOf.size;
  }
  const reject = (i: AiItem, reason: string) => {
    o.state.rejects = [{ item_id: i.id, source_id: i.source_id, at: sum.at, reason }, ...o.state.rejects].slice(0, REJECT_KEEP);
    sum.rejected++;
  };
  try {
    chain.tag = "keepalive";
    sum.keepalive = await chain.keepalive();
    const n = Math.max(1, o.cfg.screen_batch_size);
    for (let k = 0; k < work.length; k += n) {
      const batch = work.slice(k, k + n);
      const pre = pre0;
      // س-۱۴۳ fix 2: short items with an official link get that page's text before the screen (one fetch each, capped)
      const pf = o.screenPage?.fetch ?? o.depth?.reader.fetch.bind(o.depth.reader) ?? o.terms?.fetch;
      if (pf && pageLeft > 0) { const got = await addPageContext(batch.filter((i) => !pre.has(i.id)), pf, pageLeft); pageLeft -= got; sum.screen_pages = (sum.screen_pages ?? 0) + got; }
      const need = batch.filter((i) => !pre.has(i.id));
      let fresh: ScreenOut[] = [];
      // S-095: the audit tag names only items really sent to a model; keyword-layer drops never reach one.
      chain.tag = `screen:${need.filter((i) => !preDrop(`${i.title}\n${i.text}`)).map((i) => i.id).join(",")}`;
      try { if (need.length) fresh = await screenBatch(chain, need); }
      catch (err) { if (err instanceof ChainExhausted) { sum.stopped_by = "no AI service answered for screening"; break; } throw err; }
      need.forEach((i, x) => o.onScreen?.(i, fresh[x]!));
      const byId = new Map(need.map((i, x) => [i.id, fresh[x]!]));
      const screened = batch.map((i) => pre.get(i.id) ?? byId.get(i.id)!);
      const toExtract: { item: AiItem; s: ScreenOut }[] = [];
      for (let j = 0; j < batch.length; j++) {
        const item = batch[j]!, s = screened[j]!;
        sum.screened++;
        if (s.drop) {
          // س-۱۴۵: a dropped item leaves a line (id, source, reason; no text) so a wrong drop can be found and restored
          // س-۱۴۶ (3-b): never removed at once — the whole post (keys masked) waits in the sealed quarantine list
          sum.dropped[s.drop] = (sum.dropped[s.drop] ?? 0) + 1; reject(item, `${QUARANTINE_FA}: ${s.reason}`); done.add(item.id); o.onItem?.(item, s, null, `${QUARANTINE_FA}: ${s.reason}`);
          quarantine.push({ item_id: item.id, source_id: item.source_id, url: item.url, title: mask(item.title).slice(0, 300), text: mask(item.text).slice(0, 6000), drop: s.drop, layer: /keyword layer/.test(s.reason) ? "keyword" : "ai", reason: s.reason, at: sum.at });
          sum.quarantined = (sum.quarantined ?? 0) + 1;
          continue; // rule 1 / rule 2: nothing published, no warning; the manager reviews the quarantine list weekly
        }
        sum.labels[s.label]++;
        if (s.label === "irrelevant" && s.review_no_evidence) { review.push(priv(item, s.reason)); sum.no_evidence_review = (sum.no_evidence_review ?? 0) + 1; done.add(item.id); o.onItem?.(item, s, null, s.reason); continue; }
        // س-۱۴۳ fix 3: a short item with an official link is «ناتمام» (private review), never rejected as «بی‌ربط»
        if (s.label === "irrelevant" && keepUnfinished(item)) { const r = `${s.reason}; short text, official page not readable → ${UNFINISHED_FA} (س-۱۴۳)`; unfinished.push({ item_id: item.id, source_id: item.source_id, url: item.url, title: item.title.slice(0, 200), reason: r, at: sum.at }); sum.short_unfinished = (sum.short_unfinished ?? 0) + 1; done.add(item.id); o.onItem?.(item, s, null, r); continue; }
        if (s.label === "irrelevant") { reject(item, s.reason); done.add(item.id); o.onItem?.(item, s, null, s.reason); continue; }
        toExtract.push({ item, s });
      }
      // S-100: extract_batch_size posts per request (1 = one per request, as in run 5).
      const per = Math.max(1, o.cfg.extract_batch_size ?? 1);
      for (let x = 0; x < toExtract.length; x += per) {
        const group = toExtract.slice(x, x + per).map(({ item, s }) => ({ item, s, ctx: { ...o.ctx, persianSource: o.persianSources.has(item.source_id) || /[پچژگ]/.test(item.text) } }));
        let outs: ExtractOutcome[];
        chain.tag = group.map((g) => g.item.id).join(",");
        try {
          outs = per === 1 ? [await extractOne(chain, group[0]!.item, group[0]!.s, group[0]!.ctx)] : await extractMany(chain, group);
        } catch (err) {
          if (err instanceof ChainExhausted) { sum.stopped_by = "no AI service answered for extraction"; throw new Stop(); }
          throw err;
        }
        group.forEach(({ item, s }, k) => {
          const out = outs[k]!;
          done.add(item.id);
          if (!out.ok) {
            // Q73: rejected only after the first service was busy → back to the queue (twice at most), then private review «ناتمام»
            if (busyFor(chain.audit, item.id, firstExtract)) {
              const n = item.ai_retry ?? 0;
              if (n < RETRY_MAX) { done.delete(item.id); item.ai_retry = n + 1; item.retry_screen = s; sum.retry!.requeued++; o.onItem?.(item, s, null, `kept in queue: first AI service busy (retry ${n + 1} of ${RETRY_MAX})`); return; }
              unfinished.push({ item_id: item.id, source_id: item.source_id, url: item.url, title: item.title.slice(0, 200), reason: out.reason, at: sum.at });
              sum.retry!.unfinished++; o.onItem?.(item, s, null, `${UNFINISHED_FA}: first AI service busy after ${RETRY_MAX} retries`); return;
            }
            // س-۱۱۷: not AI → private «filtered» list; no quote for what you get after one more ask → private review
            if (out.nonAi) { filtered.push(priv(item, out.reason, out.nonAi)); sum.filtered = (sum.filtered ?? 0) + 1; o.onItem?.(item, s, null, out.reason); return; }
            if (out.noEvidence) { review.push(priv(item, out.reason)); sum.no_evidence_review = (sum.no_evidence_review ?? 0) + 1; o.onItem?.(item, s, null, out.reason); return; }
            reject(item, out.reason); o.onItem?.(item, s, null, out.reason, out.detail); return;
          }
          out.candidate.ai.screen = "screen";
          // س-۱۲۰ fix 2: a card made by a later service (not the first) is «موقت» and goes back to the queue once or
          // twice, so the next run makes it again with Gemini; the better build then wins field by field
          if (markProvisional(out.candidate, item, s, firstExtract)) done.delete(item.id);
          const copies = dupMembers.get(item.id) ?? [];
          if (copies.length) out.candidate.sources = [...new Set([...out.candidate.sources, ...copies.map((c) => c.source_id)])];
          candidates.push(out.candidate);
          sum.extracted++;
          if (out.candidate.multi_account_converted) sum.multi_converted++;
          if (out.candidate.warning_level === "unofficial") sum.relay_warned++;
          o.onItem?.(item, s, out.candidate, "candidate");
        });
      }
    }
    if (o.depth && o.depth.max > 0) {
      const ds = (sum.depth ??= emptyDepth());
      let n = 0;
      for (let i = 0; i < candidates.length && n < o.depth.max; i++) {
        if (o.depth.manual?.length) candidates[i] = applyManualTests(candidates[i]!, o.depth.manual);
        if (!candidates[i]!.official_url) continue;
        n++;
        try { candidates[i] = await deepenCard(candidates[i]!, { chain, reader: o.depth.reader, search: o.depth.search, searchPerCard: o.depth.perCard, maxPages: o.depth.maxPages }, ds); }
        catch (err) { if (err instanceof ChainExhausted) { ds.stopped = "no AI service answered"; break; } throw err; }
        sum.terms_read = (sum.terms_read ?? 0) + (candidates[i]!.terms_read ? 1 : 0);
      }
      // س-۱۲۰ (Q78): stored cards, a few a run, only after a calm run and while this run is calm
      if (o.stored && o.stored.max > 0 && o.stored.prevCalm && !runBusy(chain.audit)) {
        stored = [];
        for (const s0 of o.stored.cards.slice(0, o.stored.max)) {
          if (runBusy(chain.audit)) { ds.stopped = "stored deep read stopped: a service was busy"; break; }
          try { const c1 = await deepenCard(s0.card, { chain, reader: o.depth.reader, search: o.depth.search, searchPerCard: o.depth.perCard, maxPages: o.depth.maxPages }, ds); stored.push({ key: s0.key, card: withGate(withReview({ ...mergeBetter(s0.card, c1), deep_at: sum.at })) }); }
          catch (err) { if (err instanceof ChainExhausted) { ds.stopped = "no AI service answered"; break; } throw err; }
        }
        ds.stored = stored.length;
      }
      if (o.depth.search) sum.search = { keys: o.depth.search.keys, used_today: o.depth.search.used(), log: o.depth.search.log.slice(-10) };
    } else if (o.terms && o.terms.max > 0) await readTermsStep(chain, candidates, o.terms, sum);
    // س-۱۱۸: code consistency reviewer («ناتمام» + warning lines) and the completeness gate («تکمیل»), every card
    for (let i = 0; i < candidates.length; i++) candidates[i] = withGate(withReview(candidates[i]!));
    // س-۱۱۷ fix 5: a student or regional card whose requirement is still «بررسی نشده» is «ناتمام» (private review only)
    for (let i = 0; i < candidates.length; i++) { const m = missingMust(candidates[i]!); if (m.length) candidates[i] = { ...candidates[i]!, missing_required: m }; }
  } catch (err) {
    if (err instanceof CallCapReached) sum.stopped_by = "call cap reached (left in queue)";
    else if (err instanceof BudgetReached) sum.stopped_by = "time budget used up (left in queue)";
    else if (err instanceof ReserveStop) { sum.stopped_by = `reserve stop (left in queue): ${err.service} ${err.used}/${err.limit}, ${err.reserved} kept for the completion queue`; sum.reserve_stop = { kept: err.reserved, left_in_queue: 0 }; }
    else if (err instanceof DailyStop) { sum.stopped_by = `daily 80% stop (left in queue): ${err.service} ${err.used}/${err.limit}`; sum.daily_stop = err.service; }
    else if (!(err instanceof Stop)) throw err;
  }
  for (const [rep, copies] of dupMembers) if (done.has(rep)) for (const c of copies) { done.add(c.id); o.onItem?.(c, null, null, `duplicate of ${rep} (S-100)`); }
  const rest = o.queue.filter((i) => !done.has(i.id));
  sum.queue_after = rest.length;
  if (sum.reserve_stop) sum.reserve_stop.left_in_queue = rest.length;
  sum.calls = chain.calls;
  sum.requests_today = Object.fromEntries([...new Set([...o.cfg.screen, ...o.cfg.extract].map((l) => l.id))].map((id) => [id, chain.requestsToday(id)]));
  sum.ms = now().getTime() - t0;
  sum.services_log = chain.log.slice(-20);
  o.onAudit?.(chain.audit);
  return { candidates, queue: rest, summary: sum, unfinished, filtered, review, quarantine, ...(stored ? { stored_deepened: stored } : {}) };
}

class Stop extends Error {}

/** س-۱۱۴ (spec 3.2 item 2): one read of the official terms/FAQ page for each new card that needs it, up to max per run. */
export async function readTermsStep(chain: Chain, cards: Candidate[], t: NonNullable<RunAiOptions["terms"]>, sum: AiRunSummary): Promise<void> {
  let n = 0;
  for (let i = 0; i < cards.length && n < t.max; i++) {
    const c = cards[i]!;
    if (!needsTermsRead(c)) continue;
    n++;
    let page: { html: string; url: string } | null = null;
    let first: { html: string; url: string } | null = null;
    try {
      const off = c.official_url!;
      const strictTerms = isTermsUrl(off) && !/pricing|plans?(?:[-_/.]|$)/i.test(new URL(off).pathname);
      if (strictTerms) {
        // س-۱۱۷ fix 7 (card 7): the link the post gave is the terms page itself → it is the terms page, and the source
        // becomes the offer page above it on the same site (never the front page), when that page answers
        page = await t.fetch(off);
        if (!page) continue;
        const up = parentPage(off);
        if (up && !isFrontPage(up)) { const pp = await t.fetch(up).catch(() => null); if (pp) cards[i] = c.official_url === up ? c : { ...c, official_url: up }; }
        first = page;
      } else {
        first = await t.fetch(off);
        if (!first) continue;
        const link = findTermsLink(first.html, first.url);
        if (link) page = (await t.fetch(link)) ?? null;
        // س-۱۱۷ fix 7 (card 1): no terms link on the page → the usual pricing, FAQ or terms address of the same site
        if (!page && !isTermsUrl(first.url)) for (const p of COMMON_TERMS_PATHS) { const u = new URL(p, first.url).href; const g = await t.fetch(u).catch(() => null); if (g && isTermsUrl(g.url) && !isFrontPage(g.url)) { page = g; break; } }
        if (!page && isTermsUrl(first.url) && !isFrontPage(first.url)) page = first;
        // the front page is never read as «صفحه‌ی شرایط»
        if (!page) continue;
      }
    } catch { continue; }
    const cc = cards[i]!;
    const text = htmlToText(page.html).slice(0, 6000);
    if (text.length < 80) continue;
    chain.tag = `terms:${c.item_id}`;
    try {
      const res = await chain.chat("extract", [{ role: "system", content: TERMS_SYSTEM }, { role: "user", content: `<page url="${page.url}">\n${fencePost(text, 6000)}\n</page>` }], 700);
      cards[i] = applyTerms(cc, parseJsonAnswer(res.text), text, page.url);
      sum.terms_read = (sum.terms_read ?? 0) + 1;
      // Q74: a key card whose terms page gave no steps reads the quick-start or official guide of the same domain, inside the same cap
      if (cards[i]!.kind === "api_key" && !(cards[i]!.guide_fa ?? []).length && n < t.max) {
        const docs = findDocsLink(page.html, page.url, [page.url]) ?? (first && first !== page ? findDocsLink(first.html, first.url, [page.url]) : null);
        const dp = docs ? await t.fetch(docs).catch(() => null) : null;
        const dt = dp ? htmlToText(dp.html).slice(0, 6000) : "";
        if (dp && dt.length >= 80) {
          n++;
          chain.tag = `terms:${c.item_id}`;
          const r2 = await chain.chat("extract", [{ role: "system", content: TERMS_SYSTEM }, { role: "user", content: `<page url="${dp.url}">\n${fencePost(dt, 6000)}\n</page>` }], 700);
          const withGuide = applyTerms(cards[i]!, parseJsonAnswer(r2.text), dt, page.url);
          if ((withGuide.guide_fa ?? []).length) cards[i] = { ...withGuide, guide_url: dp.url };
          sum.terms_read = (sum.terms_read ?? 0) + 1;
        }
      }
    } catch (err) {
      if (err instanceof ChainExhausted) break;
      if (err instanceof CallCapReached || err instanceof BudgetReached || err instanceof DailyStop) throw err;
    }
  }
}

/** Merges new candidates into the candidates file by id (newest wins), and by provider + official URL. */
export function mergeCandidates(prev: Candidate[], add: Candidate[]): Candidate[] {
  const key = (c: Candidate) => `${c.provider.toLowerCase()}|${c.official_url ? hostOf(c.official_url) : c.item_id}`;
  const m = new Map(prev.map((c) => [key(c), c]));
  for (const c of add) {
    const old = m.get(key(c));
    m.set(key(c), old ? { ...c, sources: [...new Set([...old.sources, ...c.sources])], first_seen: old.first_seen } : c);
  }
  return [...m.values()];
}
