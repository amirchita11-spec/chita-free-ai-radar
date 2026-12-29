// س-۱۲۷ (answer 89): one completion-queue run. Re-gates every stored card under today's rules, then reads the first
// cards of the priority queue deeply, inside the queue's own share: Gemini only while the day's count is under 320 and
// at most 40 a day for the queue; at most 10 searches a day (the hourly run keeps 15 of the shared 25). Results are
// merged «only better» into the sealed offer index. Nothing public; the log shows counts only.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createNet } from "./lib/net.js";
import { AI_OFFERS_PATH, loadChain, loadOfferIndex, loadSources, officialReader } from "./radar.js";
import { createBrowserRung, createLadder, createSolverRung, dockerSolverDeps } from "./bypass/index.js";
import { createOfficialSearch } from "./ai/search.js";
import { countQueueGemini } from "./ai/reserve.js";
import { quotaDay } from "./ai/chain.js";
import { applyManualTests, deepenCard, emptyDepth, withGate, withReview } from "./ai/depth.js";
import { tehranDay } from "./ai/offers.js";
import { Chain, ChainExhausted, DailyStop, CallCapReached, BudgetReached } from "./ai/chain.js";
import { emptyAiState, type AiState } from "./ai/index.js";
import { mergeBetter } from "./ai/better.js";
import { recheckRequirements } from "./ai/details.js";
import { gateCounts, onlyPicks, pickForCompletion } from "./ai/complete.js";
import { emptyFindStats, findOfficial, pickForFinding, type FindStats } from "./ai/findofficial.js";
import { SearchStop } from "./ai/search.js";
import { hasVaultKey, seal } from "./lib/vault.js";

const dataDir = process.env.RADAR_DATA_DIR ?? "data-branch";
const secret = process.env.RADAR_SENSITIVE;
if (!hasVaultKey(secret)) throw new Error("vault key missing: nothing can be stored privately");
const now = new Date();
const day = tehranDay(now);
const chainCfg = await loadChain();
const cc = chainCfg.complete ?? { gemini_per_day: 40, gemini_under: 320, searches_per_day: 10, cards_per_run: 4, runs_per_day: 3 };
const statusPath = join(dataDir, "state/status.json");
const status = JSON.parse(await readFile(statusPath, "utf8")) as { ai?: { state?: AiState }; complete?: unknown };
const state: AiState = JSON.parse(JSON.stringify(status.ai?.state ?? emptyAiState()));
type CU = { runs: number; tried: number; completed: number; gemini: number; searches: number; by_type: Record<string, { tried: number; completed: number }>; find?: FindStats };
const cuAll = ((state as { complete_usage?: Record<string, CU> }).complete_usage ??= {});
const cu: CU = (cuAll[day] ??= { runs: 0, tried: 0, completed: 0, gemini: 0, searches: 0, by_type: {} });

const index = await loadOfferIndex(dataDir, secret!, now);
// today's rules on every stored card (gate without the card line, offer type, reviewer)
for (const o of index.offers) o.card = withGate(withReview(recheckRequirements(index.manual.length ? applyManualTests(o.card, index.manual) : o.card).card));
const before = gateCounts(index.offers);

const chain = new Chain(chainCfg, { env: process.env, state });
const gem = () => chain.requestsToday("gemini");
const searchLeft = Math.max(0, cc.searches_per_day - cu.searches);
const searchUsedAtStart = state.search_usage?.[day] ?? 0;
const search = createOfficialSearch(process.env, (state.search_usage ??= {}), day, undefined, Math.min(25, searchUsedAtStart + searchLeft));
const cfg = await loadSources();
const net = createNet(cfg.settings.min_domain_interval_ms);
const ladder = createLadder(net, { browser: createBrowserRung(), solver: createSolverRung(dockerSolverDeps(net)) }, cfg.settings.bypass_budget_ms);
const reader = officialReader(net, ladder);
const ds = emptyDepth();
// س-۱۲۸ (answer 90): first find the company's own page for cards whose link is not official. Links first (no search);
// a search only when no link was found, at most 5 a day out of the queue's 10. No Gemini here.
const fc = chainCfg.complete?.find ?? { searches_per_day: 5, cards_per_run: 25 };
const fst: FindStats = (cu.find ??= emptyFindStats());
const runFind = emptyFindStats();
let findStopped = "";
for (const o of pickForFinding(index.offers)) {
  if (runFind.tried >= fc.cards_per_run) break;
  const canSearch = fst.searches + runFind.searches < Math.min(fc.searches_per_day, cc.searches_per_day) && search.left() > 0;
  if (o.card.find_links_done && !canSearch) continue;
  try {
    o.card = withGate(withReview(recheckRequirements(await findOfficial(o.card, reader, search, canSearch, runFind, now)).card));
  } catch (err) {
    if (err instanceof SearchStop) { findStopped = err.message; break; }
    throw err;
  }
}
fst.tried += runFind.tried; fst.searches += runFind.searches; fst.by_link += runFind.by_link; fst.by_search += runFind.by_search; fst.not_found += runFind.not_found;
// س-۱۴۳ (manager 2026-12-29): a manager-named list of cards (COMPLETE_ONLY, card ids) is read in this run instead of the
// usual picks; same caps and the same gate (three steps only from the company's official page). A card whose maker is
// «نامعلوم» takes the offer key's maker name, so the gate can see whether its link is the company's own.
const only = (process.env.COMPLETE_ONLY ?? "").split(",").map((x) => x.trim()).filter(Boolean);
if (only.length) for (const o of index.offers) if (only.includes(o.card.id) && (!o.card.provider || o.card.provider === "نامعلوم") && o.key?.pk) o.card = withGate({ ...o.card, provider: o.key.pk });
const picks = only.length ? onlyPicks(index.offers, only) : pickForCompletion(index.offers, now);
if (only.length) (cc as { cards_per_run: number }).cards_per_run = Math.max(cc.cards_per_run, picks.length);
const qg0 = state.queue_gemini?.[quotaDay(now, "America/Los_Angeles")]?.gemini ?? 0;
const gStart = gem();
let stopped = "";
let tried = 0;
for (const o of picks) {
  if (tried >= cc.cards_per_run) break;
  // س-۱۳۸ (answer 99): the queue works while its own share of this Gemini day is under 40; the chain's day stop (360)
  // still holds over everything (it throws DailyStop). The old «under 320» rule is gone: the hourly run now leaves the share.
  if ((qg0 + gem() - gStart) >= cc.gemini_per_day) { stopped = `queue share ${cc.gemini_per_day} used (Gemini day)`; break; }
  const g0 = gem();
  const t = o.card.offer_type ?? "untyped";
  try {
    const c1 = await deepenCard(o.card, { chain, reader, search, searchPerCard: Math.min(2, chainCfg.search_per_card ?? 2), maxPages: chainCfg.depth_pages ?? 3 }, ds);
    const merged = withGate(withReview(recheckRequirements(mergeBetter(o.card, { ...c1, deep_at: now.toISOString() })).card));
    o.card = { ...merged, complete_tries: (o.card.complete_tries ?? 0) + 1, deep_at: now.toISOString() };
  } catch (err) {
    if (err instanceof ChainExhausted) { stopped = "no AI service answered"; break; }
    if (err instanceof DailyStop || err instanceof CallCapReached || err instanceof BudgetReached) { stopped = err.message; break; }
    throw err;
  }
  tried++;
  cu.gemini += gem() - g0;
  const done = !(o.card.gate_missing ?? []).length;
  const bt = (cu.by_type[o.card.offer_type ?? t] ??= { tried: 0, completed: 0 }); bt.tried++; if (done) bt.completed++;
  cu.tried++; if (done) cu.completed++;
}
await ladder.close();
countQueueGemini(state, gem() - gStart, now);
cu.runs++;
cu.searches += (state.search_usage?.[day] ?? 0) - searchUsedAtStart;
for (const k of Object.keys(cuAll)) if (k < tehranDay(new Date(now.getTime() - 14 * 86_400_000))) delete cuAll[k];
const after = gateCounts(index.offers);
await writeFile(join(dataDir, AI_OFFERS_PATH), seal({ at: now.toISOString(), offers: index.offers }, secret!) + "\n", "utf8");
// the shared caps hold across runs: usage, searches, the queue's own counts; plus a counts-only summary
const st = JSON.parse(await readFile(statusPath, "utf8")) as Record<string, unknown> & { ai?: { state?: AiState } };
if (st.ai?.state) { st.ai.state.usage = state.usage; st.ai.state.search_usage = state.search_usage; st.ai.state.queue_gemini = state.queue_gemini; (st.ai.state as { complete_usage?: unknown }).complete_usage = cuAll; }
st.complete = { at: now.toISOString(), tried, find_run: runFind, find_stopped: findStopped || null, stopped: stopped || null, today: cu, gate_before: { passed: before.passed, one_missing: before.one_missing }, gate_after: { live: after.live, passed: after.passed, one_missing: after.one_missing, by_type: after.by_type }, search_yield: ds.search_yield ?? {}, pages_read: ds.pages_read, ai_calls: ds.ai_calls };
await writeFile(statusPath, JSON.stringify(st, null, 2) + "\n", "utf8");
console.log(`find official: tried ${runFind.tried}, by link ${runFind.by_link}, by search ${runFind.by_search}, searches ${runFind.searches} (today ${fst.searches}/${fc.searches_per_day}), not found ${runFind.not_found}${findStopped ? `, stopped ${findStopped}` : ""}`);
console.log(`complete: tried ${tried}, completed today ${cu.completed}/${cu.tried}, gemini today ${gem()} (queue ${cu.gemini}/${cc.gemini_per_day}), searches queue ${cu.searches}/${cc.searches_per_day}, gate passed ${before.passed} → ${after.passed} of ${after.live}, one missing ${after.one_missing}, stopped ${stopped || "no"}`);
