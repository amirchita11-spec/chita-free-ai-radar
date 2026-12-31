// The hourly radar run (phase 2: collect → normalize → dedupe → store).
import { parseSensitive } from "./lib/sensitive.js";
import { readFile } from "node:fs/promises";
import type { RunRecord, SourcesFile, Status } from "./lib/types.js";
import type { Net } from "./lib/net.js";
import { applyRun, readStatus, writeStatus } from "./lib/status.js";
import { appendRaw, GROUPS_PATH, pruneRaw, readJson, readPages, SEEN_PATH, writeJsonSorted, writePages } from "./lib/store.js";
import type { Ladder } from "./bypass/index.js";
import { collectAll, pruneGroups, pruneSeen, type GroupIndex, type SeenIndex } from "./collectors/index.js";
import { countOutcome, countScreen, emptyAiState, QUARANTINE_DAYS, runAi, UNFINISHED_FA, type Quarantined } from "./ai/index.js";
import { markCards, prefilter, PREFILTER_DAYS, PREFILTER_FA, type SeenPrint, type SetAside } from "./ai/prefilter.js";
import { gateMissing, INCOMPLETE_FA, manualValue, MANUAL_TEST_FA, weeklyPicks, type ManualTest, type PageReader, type WeeklyPicks } from "./ai/depth.js";
import { join as join2 } from "node:path";
import { createOfficialSearch, SEARCH_DAILY_CAP } from "./ai/search.js";
import { hourlySearchLane } from "./ai/search-lane.js";
import { countReserveStop, queueReserve } from "./ai/reserve.js";
import { pickForCompletion } from "./ai/complete.js";
import { tehranDay } from "./ai/offers.js";
import { EXPIRED_LABEL_FA, EXPIRY_UNKNOWN_FA, expiryUnknown, isExpired, mergePublic, OfferIndex, referralFix, type ReviewOffer } from "./ai/offers.js";
import { quotaDay, type ChainCfg, type HttpPost } from "./ai/chain.js";
import { prepareBacklog, toAiItem, updateQueue } from "./ai/queue.js";
import type { AiItem, Candidate } from "./ai/types.js";
import { hostOf, isPublicUrl } from "./lib/url.js";
import { appendHuntInbox, huntAvoid } from "./hunt/index.js";
import { applyCardRules, cardText, combineRules } from "./output/cards.js";
import { extraRules } from "./output/rules.js";
import { mask } from "./lib/mask.js";
import { guardReason, type GuardReason } from "./output/review.js";
import { hasVaultKey, seal, unseal } from "./lib/vault.js";
import { LEAD_PATH, leadReport, loadBenchmark, readRaw, sourceLatency } from "./lead.js";
import { emptyTgInbox, loadTgInbox, loadTgReaderList, tgReaderEnabled, tgReaderNames, tgReaderSources, type TgInbox, type TgReaderList } from "./tg-inbox.js";
import { bridgeNames, bridgeSources, loadBridgeList, switchOff, unconfirmedBridges } from "./bridge.js";

export const AI_QUEUE_PATH = "state/ai-queue.json";
export const OFFERS_PATH = "state/offers.json";
/** س-۱۰۹: cards of the first review_only_hours after switching the AI on, and every card the output guard rejects,
 * go only here: one sealed (AES-256-GCM) line per run, key from the repo secret; nothing readable on the data branch. */
export const AI_REVIEW_PATH = "state/review/ai-cards.enc";
export const AI_ARCHIVE_PATH = "state/ai-archive.json";
/** S-112: the private review list as one card per offer (copies counted, «تمام‌شده» label), one sealed line, rewritten
 * every run. Built once from AI_REVIEW_PATH when it is not there yet. */
export const AI_OFFERS_PATH = "state/review/ai-offers.enc";
/** Q73: items whose extraction failed only while the first AI service was busy, after two retries (sealed, private) */
export const AI_UNFINISHED_PATH = "state/review/ai-unfinished.enc";
/** س-۱۱۷ fix 2: offers that are not AI (stored ones moved, new ones never made into cards); sealed, rewritten every run */
export const AI_FILTERED_PATH = "state/review/ai-filtered.enc";
/** س-۱۱۷ fix 3: the AI answered but gave no quote for what you get, even after one more ask; sealed, one line per run */
export const AI_NO_EVIDENCE_PATH = "state/review/ai-no-evidence.enc";
/** س-۱۴۷ (manager 2026-12-30 17:53, item 1): every shared-key post (either layer) goes here, sealed, for manual review. */
export const KEYS_REVIEW_PATH = "state/review/keys-review.enc";

/** س-۱۴۷: the shared-key posts of one run, with both layers' verdicts; the post text masked again with today's mask. */
export function keyReviewRows(cands: Candidate[], itemById: Map<string, AiItem>): { item_id: string; source_id: string | null; url: string | null; provider: string; title_fa: string; ai_shared_key: string; ai_key_why: string | null; ai_evidence: unknown; code_key: string; combined: string | null; post_text: string }[] {
  const out: ReturnType<typeof keyReviewRows> = [];
  for (const c of cands) {
    const it = itemById.get(c.item_id);
    const text = mask(`${it?.title ?? ""}\n${it?.text ?? ""}`);
    const code = extraRules(text);
    const ai = c.ai_rules?.shared_key ?? "none";
    if (ai === "none" && !code.key) continue;
    out.push({ item_id: c.item_id, source_id: it?.source_id ?? null, url: it?.url ?? null, provider: c.provider, title_fa: c.title_fa, ai_shared_key: ai, ai_key_why: c.ai_rules?.key_why ?? null, ai_evidence: c.evidence ?? null, code_key: code.key ?? "none", combined: combineRules(code, c.ai_rules).key, post_text: text });
  }
  return out;
}
/** س-۱۴۶ (3-b): sealed quarantine list — every post a layer would drop, whole text (keys masked), source, reason; kept QUARANTINE_DAYS */
export const AI_QUARANTINE_PATH = "state/review/quarantine.enc";
/** س-۱۲۰ fix 4: our own manual test results (one sealed line per result, added by the builder on the manager's word) */
export const AI_MANUAL_TESTS_PATH = "state/review/manual-tests.enc";
/** س-۱۲۰ fix 4: the private list «آزمون دستی», in value order; one sealed line, rewritten every run */
export const AI_MANUAL_LIST_PATH = "state/review/manual-test-list.enc";
/** س-۱۲۲: at most 2 manual-test suggestions per week (sealed) */
export const AI_MANUAL_PICKS_PATH = "state/review/manual-picks.enc";

/** س-۱۲۰ (Q78): stored cards for a deep read: live, AI (the filtered list is apart), not read deeply yet; key cards
 * first, then the newest. */
export function pickStoredForDepth(offers: ReviewOffer[]): ReviewOffer[] {
  return offers.filter((o) => !o.label && !o.card.deep_at && !!o.card.official_url)
    .sort((a, b) => Number(b.card.kind === "api_key") - Number(a.card.kind === "api_key") || (b.first_seen ?? "").localeCompare(a.first_seen ?? ""));
}
export async function loadManualTests(dataDir: string, secret: string): Promise<ManualTest[]> {
  const out: ManualTest[] = [];
  try { for (const l of (await readFile(join2(dataDir, AI_MANUAL_TESTS_PATH), "utf8")).split("\n").filter(Boolean)) { try { out.push(unseal<ManualTest>(l, secret)); } catch { /* skip */ } } } catch { /* none yet */ }
  return out;
}

/** Q67 (manager, 2026-12-21): Reddit (and its short links) is a lead, never the link of a public card. */
export function isLeadOnlyLink(u: string | null | undefined): boolean {
  if (!u) return false;
  try { return /(^|\.)(reddit\.com|redd\.it|redditmedia\.com)$/i.test(new URL(u).hostname); } catch { return false; }
}

/** S-112: where each new card goes. A copy of an offer already listed only adds its sources to that card; an expired
 * card goes only to the private list with «تمام‌شده»; review-only or a guard hit → private list; else public. */
export function routeCards(cards: Candidate[], index: OfferIndex, reviewOnly: boolean, now: Date, guard: (c: Candidate) => GuardReason | null) {
  const at = now.toISOString();
  const toReview: { candidate: Candidate; guard: GuardReason | null; label?: string }[] = [];
  const publicCards: Candidate[] = [];
  let folded = 0, expired = 0;
  for (const c0 of cards) {
    // Q71: an invite code in the link → the clean home page of the same official site first; no clean page → private
    const rf = referralFix(c0.official_url);
    const c: Candidate = rf.changed ? { ...c0, official_url: rf.url, referral_replaced: !!rf.url } : c0;
    const g = rf.changed && !rf.url ? "referral" : guard(c);
    const added = index.add(c, at, now, g);
    // Q70: an unknown expiry goes to the review list only, like an expired one
    const unk = expiryUnknown(added.offer.card);
    const ex = isExpired(added.offer.card, now) || unk;
    const unfinishedReq = !!c.missing_required?.length || !!c.consistency_issues?.length; // س-۱۱۷ fix 5, س-۱۱۸ reviewer: «ناتمام» → private only
    const incomplete = !!c.gate_missing?.length || gateMissing(c).length > 0; // س-۱۱۸ completeness gate: private list «تکمیل», never public
    if (!added.isNew) {
      folded++;
      // a known offer first seen while review-only may go public once, later, as its one card
      if (!reviewOnly && !g && !added.offer.guard && !ex && !unfinishedReq && !incomplete && !added.offer.card.missing_required?.length && !added.offer.card.consistency_issues?.length && !added.offer.card.gate_missing?.length && !isLeadOnlyLink(added.offer.card.official_url) && !added.offer.published) { added.offer.published = true; publicCards.push(added.offer.card); }
      continue;
    }
    if (ex) expired++;
    const leadLink = isLeadOnlyLink(c.official_url); // manager (Q67): a Reddit link stays private; public cards carry the official source only
    if (reviewOnly || g || ex || leadLink || unfinishedReq || incomplete) toReview.push({ candidate: c, guard: g, ...(ex ? { label: unk ? EXPIRY_UNKNOWN_FA : EXPIRED_LABEL_FA } : unfinishedReq ? { label: UNFINISHED_FA } : incomplete ? { label: INCOMPLETE_FA } : {}) });
    else { added.offer.published = true; publicCards.push(c); }
  }
  return { toReview, publicCards, folded, expired };
}

export async function loadOfferIndex(dataDir: string, secret: string, now: Date): Promise<OfferIndex> {
  const { readFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  try {
    const line = (await readFile(join(dataDir, AI_OFFERS_PATH), "utf8")).trim();
    if (line) {
      let filtered: ConstructorParameters<typeof OfferIndex>[1] = [];
      try { const fl = (await readFile(join(dataDir, AI_FILTERED_PATH), "utf8")).trim(); if (fl) filtered = unseal<{ offers: NonNullable<typeof filtered> }>(fl, secret).offers; } catch { /* none yet */ }
      const ix = new OfferIndex(unseal<{ offers: ReviewOffer[] }>(line, secret).offers, filtered, await loadManualTests(dataDir, secret)); ix.relabelAll(now); return ix;
    }
  } catch { /* not there yet: rebuild below */ }
  const ix = new OfferIndex();
  let lines: string[] = [];
  try { lines = (await readFile(join(dataDir, AI_REVIEW_PATH), "utf8")).split("\n").filter(Boolean); } catch { return ix; }
  for (const l of lines) {
    let run: { at: string; cards: { candidate: Candidate; guard: string | null }[] };
    try { run = unseal(l, secret); } catch { continue; }
    for (const x of run.cards) ix.add(x.candidate, run.at, now, x.guard);
  }
  return ix;
}

export async function loadChain(path = new URL("../../config/ai-chain.json", import.meta.url)): Promise<ChainCfg> {
  return JSON.parse(await readFile(path, "utf8")) as ChainCfg;
}

export async function loadSources(path = new URL("../../config/sources.json", import.meta.url)): Promise<SourcesFile> {
  const cfg = JSON.parse(await readFile(path, "utf8")) as SourcesFile;
  // S-098: the sensitive groups come only from the repo secret, never from this public file.
  return { ...cfg, sources: [...cfg.sources, ...parseSensitive(process.env.RADAR_SENSITIVE).sources] };
}

/** س-۱۱۸: official pages through the polite net (rule 7, per-domain pause); thin pages through the ladder's browser rung. */
export function officialReader(net: Net, ladder?: Ladder): PageReader {
  return {
    fetch: async (u) => { if (!isPublicUrl(u)) return null; try { const r = await net.fetchText(u, { headers: { accept: "text/html" }, maxBytes: 1_000_000 }); return { html: r.text, url: r.url }; } catch { return null; } },
    ...(ladder ? { render: async (u: string) => { if (!isPublicUrl(u)) return null; try { const r = await ladder.render(u); return r ? { html: r.text, url: r.url } : null; } catch { return null; } } } : {}),
  };
}

export interface RadarOptions {
  dataDir: string;
  net: Net;
  cfg: SourcesFile;
  now?: () => Date;
  breakSource?: string | null; // D-052: dry run, writes nothing
  trigger?: string;
  runId?: string | null;
  /** Phase 3 anti-bot ladder (closed at the end of the run, which also stops the solver). */
  ladder?: Ladder;
  /** Phase 4: AI chain config; the AI step runs only when ai_enabled is true (off until the evaluation passes). */
  chain?: ChainCfg;
  env?: Record<string, string | undefined>;
  aiDisabled?: string[];
  aiPost?: HttpPost;
  /** س-۱۲۲ (Q83): the 15-minute pass over the hot sources only (see src/hot.ts) */
  hot?: HotRun;
}

/** س-۱۲۲ (Q83, manager 2026-12-24): a short pass at minutes 7, 22, 37, 52 over the hot sources only: at most 3 Gemini
 * requests, only while today's Gemini count is under 300, no search, no deep or terms read, 3 s between channels (per-domain
 * pause), and the whole pass is dropped at the first 429. Its failures never touch a source's state. */
export interface HotRun { ids: string[]; aborted: () => boolean; maxCalls: number; geminiBelow: number; listDay?: string }

export interface RadarOutcome { run: RunRecord; status: Status; wrote: boolean }

export async function runRadar(o: RadarOptions): Promise<RadarOutcome> {
  const now = o.now ?? (() => new Date());
  const start = now();
  const dry = !!o.breakSource;
  let status = await readStatus(o.dataDir, start.toISOString());
  let result: RunRecord["result"] = "success";
  try {
    const s = o.cfg.settings;
    const seen = await readJson<SeenIndex>(o.dataDir, SEEN_PATH, {});
    const groups = await readJson<GroupIndex>(o.dataDir, GROUPS_PATH, {});
    const pages = await readPages(o.dataDir);
    // Step 4: the automatic avoids of the tool hunt (encrypted file) join the avoid filter.
    const secret = process.env.RADAR_SENSITIVE;
    const base = parseSensitive(secret);
    const ha = await huntAvoid(o.dataDir, secret);
    // س-۱۰۸: the hunt's automatic avoids filter posts only; they never switch an existing source off.
    const hot = o.hot;
    // س-۱۳۴ (answer 95): unofficial bridges come only from the sealed list (hourly run only); their names join the scrub list
    let bridgeList: Awaited<ReturnType<typeof loadBridgeList>> = null;
    if (!hot) { try { bridgeList = await loadBridgeList(secret); } catch { console.error("bridge list: could not be opened (S-134)"); } }
    // س-۱۳۹ (Q93): the read-only Telegram reader's channels, only when it is switched on (hourly run only)
    let tgList: TgReaderList | null = null, tgInbox: TgInbox | null = null;
    if (!hot && hasVaultKey(secret) && await tgReaderEnabled()) { tgList = await loadTgReaderList(secret); if (tgList) tgInbox = await loadTgInbox(o.dataDir, secret); }
    const sensitive = { ...base, avoid: [...base.avoid, ...ha.avoid], names: [...base.names, ...ha.names, ...bridgeNames(bridgeList), ...tgReaderNames(tgList)], sourceAvoid: base.avoid };
    const extraSources = [...bridgeSources(bridgeList), ...(tgInbox ? tgReaderSources(tgList) : [])];
    const cfgAll = extraSources.length ? { ...o.cfg, sources: [...o.cfg.sources, ...extraSources] } : o.cfg;
    const cfgRun = hot ? { ...o.cfg, sources: o.cfg.sources.filter((x) => hot.ids.includes(x.id)) } : cfgAll;
    const r = await collectAll(cfgRun, o.net, { now: start, seen, groups, prevStates: status.sources ?? {}, breakSource: o.breakSource ?? null, ladder: hot ? undefined : o.ladder, pages, sensitive });
    if (tgInbox && hasVaultKey(secret)) await emptyTgInbox(o.dataDir, secret, tgInbox, tgReaderSources(tgList).map((x) => x.id).filter((id) => r.states?.[id]?.state !== "failing"));
    if (hot && hot.aborted()) {
      // first 429: the pass is dropped whole; nothing is written
      const run: RunRecord = { workflow: "radar-hot" as RunRecord["workflow"], started_at: start.toISOString(), finished_at: now().toISOString(), trigger: o.trigger ?? process.env.GITHUB_EVENT_NAME ?? "local", run_id: o.runId ?? process.env.GITHUB_RUN_ID ?? null, result: "skipped" as RunRecord["result"] };
      return { run, status, wrote: false };
    }
    if (!dry) {
      // Step 4 (condition 1): repo names from the ح lead sources only go to the encrypted inbox.
      await appendHuntInbox(o.dataDir, r.huntRefs, secret);
      await writePages(o.dataDir, r.pages);
      await appendRaw(o.dataDir, r.items);
      await pruneRaw(o.dataDir, start, s.raw_retention_days);
      await writeJsonSorted(o.dataDir, SEEN_PATH, pruneSeen(r.seen, start, s.seen_retention_days));
      await writeJsonSorted(o.dataDir, GROUPS_PATH, pruneGroups(r.groups, start, s.seen_retention_days) as Record<string, unknown>);
    }
    if (hot) {
      const merged = { ...(status.sources ?? {}) };
      for (const [id, st] of Object.entries(r.states)) if (st.state === "ok") merged[id] = st; // a hot failure is left to the hourly run
      status = { ...status, sources: merged };
      (status as unknown as Record<string, unknown>).hot = { ...((status as unknown as { hot?: Record<string, unknown> }).hot ?? {}), at: start.toISOString(), list_day: hot.listDay ?? null, ids: hot.ids, sources: hot.ids.length, read_ok: r.summary.sources_ok, failed: r.summary.sources_failed, raw_new: r.summary.raw_new };
    } else status = { ...status, sources: r.states, collect: r.summary };
    if (!dry && o.chain) {
      // Phase 4: every new raw item enters the AI queue; the AI step itself is switched on in config (D-076).
      const srcById = new Map(cfgAll.sources.map((x) => [x.id, x]));
      const prevQ = await readJson<{ items: AiItem[] }>(o.dataDir, AI_QUEUE_PATH, { items: [] });
      const q = updateQueue(prevQ.items, r.items.map((i) => toAiItem(i, srcById)), start);
      let queue = q.queue;
      // س-۱۲۱ (ت): benchmark channels are only a yardstick: their posts never become cards
      const bench = hasVaultKey(secret) ? await loadBenchmark(o.dataDir, secret!) : new Set<string>();
      const benchSkipped = queue.filter((i) => bench.has(i.source_id)).length;
      if (benchSkipped) queue = queue.filter((i) => !bench.has(i.source_id));
      if (bench.size && !hot) {
        const rows = await readRaw(o.dataDir, 8, start);
        const lead = leadReport(rows, bench);
        // public status carries counts only; the groups, times and sources stay in the sealed file
        (status as unknown as Record<string, unknown>).lead = { at: start.toISOString(), groups: lead.groups, won: lead.won, pct: lead.pct, median_lead_min: lead.median_lead_min, median_win_min: lead.median_win_min, bench_items_skipped: benchSkipped };
        const fsp = await import("node:fs/promises");
        await fsp.mkdir(join2(o.dataDir, "state/review"), { recursive: true });
        await fsp.writeFile(join2(o.dataDir, LEAD_PATH), seal({ at: start.toISOString(), lead, latency: sourceLatency(rows).slice(0, 60) }, secret!) + "\n", "utf8");
      }
      const aiState = status.ai?.state ?? emptyAiState();
      // S-113: per-source count of posts dropped by the 7-day rule (post date), for the source reports
      for (const [id, n] of Object.entries(q.dropped_by_source ?? {})) { const y = ((aiState.yield ??= {})[id] ??= { screened: 0, free: 0, trial: 0, irrelevant: 0, dropped: 0, candidates: 0, duplicates: 0 }); y.too_old = (y.too_old ?? 0) + n; }
      let last = status.ai?.last ?? null;
      const hourlyLast = last;
      // س-۱۲۲: the hot pass asks Gemini only while today's count is under the limit, at most 3 requests, Gemini only
      const gemToday = aiState.usage?.gemini?.[quotaDay(start, "America/Los_Angeles")]?.calls ?? 0;
      const hotAi = !hot || gemToday < hot.geminiBelow;
      const chainRun: ChainCfg = hot ? { ...o.chain, max_calls_per_run: hot.maxCalls, depth_cards_per_run: 0, terms_reads_per_run: 0, stored_depth_per_run: 0, stored_depth_per_day: 0, ai_budget_ms: Math.min(o.chain.ai_budget_ms, 180_000) } : o.chain;
      const hotIds = new Set(hot?.ids ?? []);
      const hotRest = hot ? queue.filter((i) => !hotIds.has(i.source_id)) : [];
      if (hot) queue = queue.filter((i) => hotIds.has(i.source_id));
      if (o.chain.ai_enabled && hotAi) {
        // S-099: newest first; items older than backlog_archive_days are archived without AI.
        // S-100: the first 24 hours after switching on use the shorter limit (manager: 1 day), then the normal one (3).
        aiState.enabled_at ??= start.toISOString();
        const firstDay = start.getTime() - Date.parse(aiState.enabled_at) < 86_400_000;
        const days = firstDay ? (o.chain.backlog_archive_days_first_day ?? o.chain.backlog_archive_days ?? 3) : (o.chain.backlog_archive_days ?? 3);
        const b = prepareBacklog(queue, start, days);
        queue = b.queue;
        if (b.archived.length) {
          const arch = await readJson<{ items: unknown[] }>(o.dataDir, AI_ARCHIVE_PATH, { items: [] });
          arch.items.push(...b.archived.map((i) => ({ id: i.id, source_id: i.source_id, source_kind: i.source_kind, published_at: i.published_at, collected_at: i.collected_at, archived_at: start.toISOString(), reason: "older than backlog_archive_days (S-099)" })));
          await writeJsonSorted(o.dataDir, AI_ARCHIVE_PATH, arch as Record<string, unknown>);
        }
        // س-۱۵۱ (manager 2026-12-31, 1-a): copies of a post that is already a card and short posts with no link are set
        // aside before Gemini (never the manager's channel, official sources, machine feeds or lists); kept sealed 8 days
        let prints: SeenPrint[] = [];
        let pre: { duplicate: number; short_no_link: number; exempt: number } | null = null;
        if (o.chain.prefilter_enabled && hasVaultKey(secret)) {
          prints = (await readJson<{ prints: SeenPrint[] }>(o.dataDir, AI_SEEN_PATH, { prints: [] })).prints ?? [];
          const pf = prefilter(queue, prints, start);
          queue = pf.keep; prints = pf.prints; pre = pf.counts;
          await keepSetAside(o.dataDir, pf.aside, secret!, start);
        }
        const officialHosts = [...new Set(o.cfg.sources.filter((x) => x.group === "vav").flatMap((x) => [x.provider ?? "", hostOf(x.url) ?? ""]).filter(Boolean))];
        const itemById = new Map(queue.map((i) => [i.id, i]));
        // س-۱۲۰ (Q78, manager's yes 2026-12-23): stored cards read deeply, at most 30 a day inside the 360 stop, only after
        // a calm hourly run (no busy or slow service in the last run's log) and while this run stays calm
        const index = hasVaultKey(secret) ? await loadOfferIndex(o.dataDir, secret, start) : new OfferIndex();
        const day = tehranDay(start);
        const storedUsage = ((aiState as { stored_depth_usage?: Record<string, number> }).stored_depth_usage ??= {});
        const storedLeft = Math.max(0, (chainRun.stored_depth_per_day ?? 0) - (storedUsage[day] ?? 0));
        const storedMax = Math.min(chainRun.stored_depth_per_run ?? 0, storedLeft);
        const prevCalm = !(status.ai?.last?.services_log ?? []).length && !status.ai?.last?.stopped_by;
        const storedPick = storedMax > 0 ? pickStoredForDepth(index.offers).slice(0, storedMax).map((x) => ({ key: x.card.item_id, card: x.card })) : [];
        // س-۱۳۸ (answer 99): keep the completion queue's Gemini share unless it has nothing to do (hot pass keeps none)
        const reserve = hot ? 0 : queueReserve(aiState, o.chain.complete, index.offers.length > 0 && pickForCompletion(index.offers, start).length > 0, start);
        const res = await runAi({ cfg: chainRun, env: o.env ?? process.env, queue, state: aiState, reserve: reserve > 0 ? { gemini: reserve } : undefined, ctx: { stripParams: s.strip_params, officialHosts, now: start }, persianSources: new Set(), disabled: hot ? [...new Set([...(o.aiDisabled ?? []), ...[...chainRun.screen, ...chainRun.extract].map((l) => l.id).filter((id) => id !== "gemini")])] : o.aiDisabled, post: o.aiPost, now,
          onScreen: (item, sc) => countScreen(aiState, item, sc), onItem: (item, _s, out, reason) => countOutcome(aiState, item, out, reason),
          // س-۱۱۴: official terms/FAQ read for new cards, through the same polite net (per-domain pause, rule 7)
          terms: { max: chainRun.terms_reads_per_run ?? 0, fetch: async (u) => { if (!isPublicUrl(u)) return null; try { const r = await o.net.fetchText(u, { headers: { accept: "text/html" }, maxBytes: 1_000_000 }); return { html: r.text, url: r.url }; } catch { return null; } } },
          // س-۱۱۸: deep official reads (browser rung of the ladder for thin pages) and targeted in-domain searches (25/day)
          ...((chainRun.depth_cards_per_run ?? 0) > 0 ? { depth: { reader: officialReader(o.net, o.ladder), max: o.chain.depth_cards_per_run!, perCard: o.chain.search_per_card ?? 3, maxPages: o.chain.depth_pages ?? 3, manual: index.manual,
            // س-۱۲۷ (answer 89): the hourly run may use 15 of the 25 daily searches; the completion queue keeps 10
            // س-۱۳۶ (answer 98-b): the 15 counts only the hourly run's own searches; the shared day total stays 25
            search: createOfficialSearch(o.env ?? process.env, (aiState.search_usage ??= {}), day, undefined, SEARCH_DAILY_CAP, { usage: hourlySearchLane(aiState, day, start), cap: o.chain.search_hourly_cap ?? 15 }) } } : {}),
          ...(storedPick.length ? { stored: { cards: storedPick, max: storedMax, prevCalm } } : {}) });
        for (const d of res.stored_deepened ?? []) {
          const off = index.offers.find((x) => x.card.item_id === d.key);
          if (off) off.card = d.card;
          storedUsage[day] = (storedUsage[day] ?? 0) + 1;
        }
        for (const k of Object.keys(storedUsage)) if (k < tehranDay(new Date(start.getTime() - 7 * 86_400_000))) delete storedUsage[k];
        if (res.summary.reserve_stop) countReserveStop(aiState, res.summary.reserve_stop.left_in_queue, start);
        queue = res.queue;
        last = { ...res.summary, dropped_old: q.dropped_old, archived_old: b.archived.length, ...(pre ? { prefilter: pre } : {}) };
        if (pre) {
          markCards(prints, res.candidates.map((c) => c.item_id));
          await writeJsonSorted(o.dataDir, AI_SEEN_PATH, { days: PREFILTER_DAYS, prints } as Record<string, unknown>);
          const pu = ((aiState as { prefilter_usage?: Record<string, { duplicate: number; short_no_link: number }> }).prefilter_usage ??= {});
          const pd = (pu[day] ??= { duplicate: 0, short_no_link: 0 }); pd.duplicate += pre.duplicate; pd.short_no_link += pre.short_no_link;
          for (const k of Object.keys(pu)) if (k < tehranDay(new Date(start.getTime() - 30 * 86_400_000))) delete pu[k];
        }
        // س-۱۰۹ (manager, 2026-12-20): the first review_only_hours (24) after switching on, every card goes only to the
        // private review list; afterwards a card the output guard rejects goes there too, never to the public data file.
        const reviewOnly = start.getTime() - Date.parse(aiState.enabled_at) < (o.chain.review_only_hours ?? 24) * 3_600_000;
        const guardBy: Record<GuardReason, number> = { sensitive_name: 0, avoid_address: 0, key: 0, referral: 0 };
        // S-112 (manager, 2026-12-21): after the AI, one offer is one card (provider + the offer itself, not the text),
        // and an expired card never reaches the public file; in the private review list it carries «تمام‌شده».
        const at = start.toISOString();
        const toReview: { candidate: Candidate; guard: GuardReason | null; label?: string }[] = [];
        const publicCards: Candidate[] = [];
        const routed = routeCards(res.candidates, index, reviewOnly, start, (c) => {
          const it = itemById.get(c.item_id);
          const rc = applyCardRules(c, it ?? { text: "", title: "", url: "" }, /^(lx|bx|ub)-/.test(it?.source_id ?? ""));
          const text = [rc.card ? cardText(rc.card) : "", c.title_fa, c.what_you_get_fa, ...c.conditions_fa, ...c.steps_fa, c.official_url ?? ""].join("\n");
          const g = guardReason(text, sensitive);
          if (g) guardBy[g]++;
          return g;
        });
        toReview.push(...routed.toReview); publicCards.push(...routed.publicCards);
        const folded = routed.folded, expiredNow = routed.expired;
        let stored = false;
        let movedNonAi: Record<string, number> = {};
        let manualPicks = 0;
        if (hasVaultKey(secret)) {
          const { appendFile, mkdir, writeFile } = await import("node:fs/promises");
          const { dirname, join } = await import("node:path");
          const file = join(o.dataDir, AI_REVIEW_PATH);
          await mkdir(dirname(file), { recursive: true });
          if (toReview.length) { await appendFile(file, seal({ at, review_only: reviewOnly, cards: toReview }, secret) + "\n", "utf8"); stored = true; }
          if (res.unfinished.length) await appendFile(join(o.dataDir, AI_UNFINISHED_PATH), seal({ at, label: UNFINISHED_FA, items: res.unfinished }, secret) + "\n", "utf8");
          if (res.review.length) await appendFile(join(o.dataDir, AI_NO_EVIDENCE_PATH), seal({ at, label: "بررسی", items: res.review }, secret) + "\n", "utf8");
          { const kr = keyReviewRows(res.candidates, itemById); if (kr.length) await appendFile(join(o.dataDir, KEYS_REVIEW_PATH), seal({ at, label: "بررسی دستی کلید", items: kr }, secret) + "\n", "utf8"); }
          await keepQuarantine(o.dataDir, res.quarantine, secret, start);
          index.relabelAll(start);
          // س-۱۳۴ (answer 95): a bridge whose claim the official page did not confirm switches itself off (named in the next report)
          if (!hot) for (const id of unconfirmedBridges(index.offers, gateMissing)) {
            const bst = status.sources?.[id];
            if (bst && !bst.bridge_off) { switchOff(bst, "unconfirmed", at); status.collect?.bridges?.new_off.push({ id, code: "unconfirmed", at }); const b = status.collect?.bridges; if (b) { b.off.push({ id, code: "unconfirmed", at }); b.active = b.total - b.off.length; } }
          }
          // س-۱۱۷ fix 2: stored offers that are not AI move to the private «filtered» list (never deleted); new ones join it
          movedNonAi = index.moveNonAi(at);
          for (const f of res.filtered) index.filtered.push({ key: { pk: "", names: [], nums: [], page: null }, card: { item_id: f.item_id, title_fa: f.title, sources: [f.source_id] } as unknown as Candidate, copies: 0, sources: [f.source_id], first_seen: at, last_seen: at, filtered_as: f.kind ?? "", filtered_at: at });
          await writeFile(join(o.dataDir, AI_OFFERS_PATH), seal({ at, offers: index.offers }, secret) + "\n", "utf8");
          await writeFile(join(o.dataDir, AI_FILTERED_PATH), seal({ at, offers: index.filtered }, secret) + "\n", "utf8");
          // س-۱۲۰ fix 4: the private list «آزمون دستی», highest value first
          const manualList = index.offers.filter((x) => !x.label && x.card.manual_test).map((x) => ({ item_id: x.card.item_id, provider: x.card.provider, title_fa: x.card.title_fa, value: manualValue(x.card, x.copies, start) })).sort((a, b) => b.value - a.value);
          await writeFile(join(o.dataDir, AI_MANUAL_LIST_PATH), seal({ at, label: MANUAL_TEST_FA, items: manualList }, secret) + "\n", "utf8");
          // س-۱۲۲: manual tests are optional; at most 2 suggestions a week
          { let prevPicks: WeeklyPicks | null = null;
            try { const raw = (await readFile(join(o.dataDir, AI_MANUAL_PICKS_PATH), "utf8")).trim(); if (raw) prevPicks = unseal<WeeklyPicks>(raw, secret); } catch { /* first week */ }
            const wp = weeklyPicks(prevPicks, index.offers, start);
            await writeFile(join(o.dataDir, AI_MANUAL_PICKS_PATH), seal(wp, secret) + "\n", "utf8");
            manualPicks = wp.picks.length; }
        }
        const prevOffers = await readJson<{ candidates: Candidate[] } | null>(o.dataDir, OFFERS_PATH, null);
        if (publicCards.length || prevOffers) {
          await writeJsonSorted(o.dataDir, OFFERS_PATH, { candidates: mergePublic(prevOffers?.candidates ?? [], publicCards, start) } as Record<string, unknown>);
        }
        const ic = index.counts();
        last = { ...last, review: { review_only: reviewOnly, to_review: toReview.length, stored, public: publicCards.length, guard_rejected: Object.values(guardBy).reduce((a, b) => a + b, 0), guard_by_reason: guardBy, duplicates_folded: folded, expired: expiredNow, offers_total: ic.offers, offers_expired: ic.expired, recheck: index.recheck, filtered_total: index.filtered.length, filtered_moved: movedNonAi, manual_picks_week: manualPicks } };
      }
      if (hot) queue = [...hotRest, ...queue];
      await writeJsonSorted(o.dataDir, AI_QUEUE_PATH, { items: queue } as Record<string, unknown>);
      if (hot) {
        const h = (status as unknown as { hot: Record<string, unknown> }).hot;
        h.ai = hotAi ? (last && last !== hourlyLast ? { calls: last.calls, screened: last.screened, extracted: last.extracted, stopped_by: last.stopped_by ?? null } : null) : `skipped: Gemini ${gemToday} today (limit ${hot.geminiBelow})`;
        last = hourlyLast; // the hourly summary stays the one the reports and the calm check read
      }
      status = { ...status, ai: { last, state: aiState } };
    }
    if (r.summary.sources_ok === 0 && r.summary.sources_failed > 0) result = "failure";
  } catch (err) {
    result = "failure";
    console.error(err instanceof Error ? err.message : err);
  } finally {
    await o.ladder?.close(); // stops the browser and the solver container (D-066)
  }
  const run: RunRecord = {
    workflow: "radar", started_at: start.toISOString(), finished_at: now().toISOString(),
    trigger: o.trigger ?? process.env.GITHUB_EVENT_NAME ?? "local", run_id: o.runId ?? process.env.GITHUB_RUN_ID ?? null, result,
  };
  if (o.hot) { run.workflow = "radar-hot" as RunRecord["workflow"]; const st2 = status as unknown as { hot?: Record<string, unknown> }; (st2.hot ??= {}).last_run = run; } // never fills the hourly history
  else status = applyRun(status, run);
  if (!dry) await writeStatus(o.dataDir, status);
  return { run, status, wrote: !dry };
}

/** س-۱۵۱ (1-a): posts the pre-filter set aside, whole (keys masked), sealed; deleted automatically after PREFILTER_DAYS. */
export const AI_SEEN_PATH = "state/ai-seen.json";
export const AI_PREFILTER_PATH = "state/review/prefilter.enc";
export async function keepSetAside(dataDir: string, add: SetAside[], secret: string, now: Date): Promise<{ kept: number; expired: number }> {
  const { readFile, writeFile, mkdir } = await import("node:fs/promises");
  const { dirname, join } = await import("node:path");
  const file = join(dataDir, AI_PREFILTER_PATH);
  let items: SetAside[] = [];
  try { const l = (await readFile(file, "utf8")).trim(); if (l) items = unseal<{ items: SetAside[] }>(l, secret).items ?? []; } catch { /* first time */ }
  const cut = now.getTime() - PREFILTER_DAYS * 86_400_000;
  const keep = items.filter((q) => Date.parse(q.at) >= cut);
  const expired = items.length - keep.length;
  const have = new Set(keep.map((q) => q.item_id));
  for (const q of add) if (!have.has(q.item_id)) { keep.push({ ...q, title: mask(q.title).slice(0, 300), text: mask(q.text).slice(0, 6000) }); have.add(q.item_id); }
  if (add.length || expired) { await mkdir(dirname(file), { recursive: true }); await writeFile(file, seal({ at: now.toISOString(), label: PREFILTER_FA, days: PREFILTER_DAYS, items: keep }, secret) + "\n", "utf8"); }
  return { kept: keep.length, expired };
}

/** س-۱۴۶ (3-b): adds this run's quarantined posts to the sealed list and lets go of those older than QUARANTINE_DAYS. */
export async function keepQuarantine(dataDir: string, add: Quarantined[], secret: string, now: Date): Promise<{ kept: number; expired: number }> {
  const { readFile, writeFile, mkdir } = await import("node:fs/promises");
  const { dirname, join } = await import("node:path");
  const file = join(dataDir, AI_QUARANTINE_PATH);
  let items: Quarantined[] = [];
  try { const l = (await readFile(file, "utf8")).trim(); if (l) items = unseal<{ items: Quarantined[] }>(l, secret).items ?? []; } catch { /* first time */ }
  const cut = now.getTime() - QUARANTINE_DAYS * 86_400_000;
  const keep = items.filter((q) => Date.parse(q.at) >= cut);
  const expired = items.length - keep.length;
  const have = new Set(keep.map((q) => q.item_id));
  for (const q of add) if (!have.has(q.item_id)) { keep.push(q); have.add(q.item_id); }
  if (add.length || expired) { await mkdir(dirname(file), { recursive: true }); await writeFile(file, seal({ at: now.toISOString(), days: QUARANTINE_DAYS, items: keep }, secret) + "\n", "utf8"); }
  return { kept: keep.length, expired };
}
