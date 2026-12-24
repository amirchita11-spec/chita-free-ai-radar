// س-۱۱۴ (manager, 2026-12-21 17:20): the sample cards made again with the spec 3.2 fields, for the manager's review only.
// Reads the given raw items from the data branch, runs the same AI pipeline as the hourly run (screen → extract →
// terms read), renders each card in the 3.2 layout, runs the real guard, and appends ONE sealed line to
// state/review/rework-sample.enc. Nothing public; the daily stop counts this run's requests on top of today's.
import { readdir, readFile, appendFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createNet } from "./lib/net.js";
import { loadChain, loadSources, officialReader } from "./radar.js";
import { createBrowserRung, createLadder, createSolverRung, dockerSolverDeps } from "./bypass/index.js";
import { createOfficialSearch } from "./ai/search.js";
import { fillRate } from "./ai/depth.js";
import { tehranDay } from "./ai/offers.js";
import { runAi, emptyAiState, type AiState } from "./ai/index.js";
import { toAiItem } from "./ai/queue.js";
import { applyCardRules } from "./output/cards.js";
import { renderCard32 } from "./output/card32.js";
import { guardReason } from "./output/review.js";
import { parseSensitive } from "./lib/sensitive.js";
import { hasVaultKey, seal, unseal } from "./lib/vault.js";
import { foldBetter, mergeBetter, offerPageFix } from "./ai/better.js";
import { applyManualTests, withGate, withReview, setGuideDiag, routeInGuide, type GuideDiag } from "./ai/depth.js";
import { rankGuide } from "./ai/better.js";
import { loadManualTests } from "./radar.js";
import type { Candidate } from "./ai/types.js";
import { recheckRequirements } from "./ai/details.js";
import { hostOf, isPublicUrl } from "./lib/url.js";
import type { RawItem } from "./lib/types.js";

const dataDir = process.env.RADAR_DATA_DIR ?? "data-branch";
const ids = new Set((process.env.REWORK_IDS ?? "").split(",").map((x) => x.trim().replace(/^c-/, "")).filter(Boolean));
const secret = process.env.RADAR_SENSITIVE;
if (!ids.size || ids.size > 20) throw new Error("REWORK_IDS: 1 to 20 item ids");
if (!hasVaultKey(secret)) throw new Error("vault key missing: nothing can be stored privately");

const cfg = await loadSources();
const chain = await loadChain();
const raw: RawItem[] = [];
for (const f of (await readdir(join(dataDir, "raw"))).filter((x) => x.endsWith(".jsonl")).sort()) {
  for (const l of (await readFile(join(dataDir, "raw", f), "utf8")).split("\n")) {
    if (!l.trim()) continue;
    try { const r = JSON.parse(l) as RawItem; if (ids.has(r.id) && !raw.some((x) => x.id === r.id)) raw.push(r); } catch { /* skip */ }
  }
}
const srcById = new Map(cfg.sources.map((s) => [s.id, s]));
const items = raw.map((r) => toAiItem(r, srcById));
const status = JSON.parse(await readFile(join(dataDir, "state/status.json"), "utf8")) as { ai?: { state?: AiState } };
const state: AiState = JSON.parse(JSON.stringify(status.ai?.state ?? emptyAiState())); // today's counts, so the 360 stop holds
const before = JSON.parse(JSON.stringify(state.usage)) as AiState["usage"];
const net = createNet(cfg.settings.min_domain_interval_ms);
const ladder = createLadder(net, { browser: createBrowserRung(), solver: createSolverRung(dockerSolverDeps(net)) }, cfg.settings.bypass_budget_ms);
const search = createOfficialSearch(process.env, (state.search_usage ??= {}), tehranDay(new Date()));
console.log(`search keys: tinyfish ${search.keys.tinyfish}, tavily ${search.keys.tavily}`);
const officialHosts = [...new Set(cfg.sources.filter((x) => x.group === "vav").flatMap((x) => [x.provider ?? "", hostOf(x.url) ?? ""]).filter(Boolean))];
let audit: unknown[] = [];
const manual = await loadManualTests(dataDir, secret!);
// س-۱۲۴ (Q85 a): guide-only diagnostic, sealed; deleted after the fix
const diagOn = process.env.REWORK_GUIDE_DIAG === "1";
const diag: GuideDiag[] = [];
if (diagOn) setGuideDiag((d) => diag.push(d));
const res = await runAi({
  onAudit: (a) => { audit = a.map((x) => ({ tag: x.tag, stage: x.stage, service: x.service, status: x.status, outcome: x.outcome, chars: x.chars })); },
  cfg: { ...chain, dedupe_before_ai: false }, env: process.env, queue: items, state, ctx: { stripParams: cfg.settings.strip_params, officialHosts, now: new Date() }, persianSources: new Set(),
  terms: { max: ids.size, fetch: async (u) => { if (!isPublicUrl(u)) return null; try { const r = await net.fetchText(u, { headers: { accept: "text/html" }, maxBytes: 1_000_000 }); return { html: r.text, url: r.url }; } catch { return null; } } },
  // س-۱۱۸: the same deep reads and targeted searches as the hourly run (search usage counted in the shared daily cap)
  depth: { reader: officialReader(net, ladder), max: ids.size, perCard: chain.search_per_card ?? 3, maxPages: chain.depth_pages ?? 3, search, manual },
});
await ladder.close();
const sens = parseSensitive(secret);
// س-۱۲۰ fix 1 («only better»): the earlier builds of each item (every sealed line of this file, oldest first) are
// folded field by field, and the fresh build is merged into them; an item with no card this time keeps its best card
const prior = new Map<string, Candidate[]>();
try {
  for (const l of (await readFile(join(dataDir, "state/review/rework-sample.enc"), "utf8")).split("\n").filter(Boolean)) {
    try { for (const x of (unseal<{ cards: { candidate: Candidate }[] }>(l, secret!).cards ?? [])) if (ids.has(x.candidate.item_id)) prior.set(x.candidate.item_id, [...(prior.get(x.candidate.item_id) ?? []), x.candidate]); } catch { /* skip */ }
  }
} catch { /* none yet */ }
// س-۱۲۰: every merged card is re-checked under today's rules first (a quote that no longer holds goes back to «بررسی نشده»)
const finish = (c0: Candidate) => { const c = recheckRequirements(offerPageFix(c0)).card; return withGate(withReview(manual.length ? applyManualTests(c, manual) : c)); };
const merged: { c: Candidate; kept: "fresh" | "merged" | "earlier" }[] = [];
const freshIds = new Set(res.candidates.map((c) => c.item_id));
const mergeDiag: unknown[] = [];
for (const c of res.candidates) { if (diagOn) { const b = foldBetter(prior.get(c.item_id) ?? []); const route = c.info?.claim_route?.v ?? b?.info?.claim_route?.v; const fol = (x?: Candidate | null) => !!x && !!route && (x.guide_fa ?? []).length >= 3 && routeInGuide(route, (x.guide_fa ?? []).join("\n"), x.provider); mergeDiag.push({ item_id: c.item_id, provider: c.provider ?? null, fresh_guide: c.guide_fa ?? [], fresh_official: !!c.guide_official, fresh_rank: rankGuide(c), fresh_follows: fol(c), old_guide: b?.guide_fa ?? [], old_rank: b ? rankGuide(b) : null, old_follows: fol(b), route: route ?? null }); } }
for (const c of res.candidates) { const before = foldBetter(prior.get(c.item_id) ?? []); merged.push({ c: finish(before ? mergeBetter(before, c) : c), kept: before ? "merged" : "fresh" }); }
for (const [id, list] of prior) if (!freshIds.has(id)) { const b = foldBetter(list); if (b) merged.push({ c: finish(b), kept: "earlier" }); }
const cards = merged.map(({ c, kept }) => {
  const it = items.find((i) => i.id === c.item_id) ?? { text: "", title: "", url: "" } as never;
  const v = applyCardRules(c, it, false);
  const text = v.card ? renderCard32(c, v.card) : null;
  return { candidate: c, kept, text, guard: text ? guardReason(`${text}\n${JSON.stringify(c)}`, sens) : null, rule: v.card ? null : (v as { reason: string }).reason };
});
const rejects = state.rejects.filter((r) => ids.has(r.item_id)).map((r) => ({ item_id: r.item_id, reason: r.reason }));
// Q73: an item kept for a retry (first service busy) is not rejected here: it is shown as «ناتمام»
const unfinished = [...res.queue.filter((i) => ids.has(i.id)).map((i) => ({ item_id: i.id, label: "ناتمام", reason: "first AI service busy" })), ...res.unfinished.map((u) => ({ item_id: u.item_id, label: "ناتمام", reason: u.reason }))];
const missing = [...ids].filter((id) => !raw.some((r) => r.id === id));
// س-۱۱۷: not-AI items (private «filtered») and no-quote answers after one more ask (private review), never rejects
const filtered = res.filtered.filter((x) => ids.has(x.item_id));
const review = res.review.filter((x) => ids.has(x.item_id));
const used: Record<string, number> = {};
for (const [svc, days] of Object.entries(state.usage)) for (const [d, u] of Object.entries(days)) { const b = before[svc]?.[d]?.calls ?? 0; if (u.calls - b) used[`${svc} ${d}`] = u.calls - b; }
await mkdir(join(dataDir, "state/review"), { recursive: true });
await appendFile(join(dataDir, "state/review/rework-sample.enc"), seal({ at: new Date().toISOString(), cards, rejects, unfinished, filtered, review, missing, summary: res.summary, used, audit, rendered: ladder.rendered }, secret) + "\n", "utf8");
if (diagOn) { await writeFile(join(dataDir, "state/review/diag-guide.enc"), seal({ at: new Date().toISOString(), deep: diag, merge: mergeDiag }, secret) + "\n", "utf8"); console.log(`guide diag: deep answers ${diag.length}, merge rows ${mergeDiag.length} (sealed)`); }
// س-۱۱۸: this run's AI and search use is written back to the shared state, so the daily caps hold across runs
try {
  const st = JSON.parse(await readFile(join(dataDir, "state/status.json"), "utf8")) as { ai?: { state?: AiState } };
  if (st.ai?.state) { st.ai.state.usage = state.usage; st.ai.state.search_usage = state.search_usage; await writeFile(join(dataDir, "state/status.json"), JSON.stringify(st, null, 2) + "\n", "utf8"); }
} catch { /* status missing: nothing to write */ }
const fr = fillRate(cards.map((x) => x.candidate));
const fresh = fillRate(res.candidates);
// public log: counts only
const by: Record<string, number> = {};
for (const a of audit as { stage: string; service: string; outcome: string; status: unknown }[]) { const k = `${a.stage}/${a.service}/${a.outcome}/${a.status}`; by[k] = (by[k] ?? 0) + 1; }
console.log(`rework audit: ${JSON.stringify(by)}`);
console.log(`rework: items ${items.length}/${ids.size}, cards ${cards.length}, rejected ${rejects.length}, unfinished ${unfinished.length}, filtered ${filtered.length}, review ${review.length}, missing ${missing.length}, guard hits ${cards.filter((c) => c.guard).length}, terms read ${res.summary.terms_read ?? 0}, depth ${JSON.stringify(res.summary.depth ?? {})}, browser-rendered ${ladder.rendered}, fill ${fr.filled}/${fr.fields} (${fr.pct}%) [this build alone ${fresh.filled}/${fresh.fields}], gate passed ${cards.filter((x) => !x.candidate.gate_missing?.length).length}/${cards.length}, manual test ${cards.filter((x) => x.candidate.manual_test).length}, provisional ${cards.filter((x) => x.candidate.provisional).length}, kept earlier ${cards.filter((x) => x.kept === "earlier").length}, search used today ${search.used()} [${search.log.join(" ")}], requests ${JSON.stringify(used)}, stopped ${res.summary.stopped_by ?? "no"}`);
