// س-۱۴۷ (manager 2026-12-30 17:53, item 2): the stored «ایستگاه غیررسمی» cards are screened again with today's rule
// (a mixed forum post is a relay only when the AI or its own words say so, س-۱۴۶), a few a day, ONLY from the free
// Gemini room above the hourly day stop: this run's requests are counted in their own lane (ai.state.rescreen_gemini),
// never in the hourly count, so the hourly stop (360) and every hourly run are untouched; the Google total stays
// under 450 − 15 (audit) − 10 margin. Gemini only (no other service). The first 429 or 503 stops it for the Gemini day.
// A card changes only when the fresh screen says «not a relay»; a real relay keeps its warning. A card from a relay
// directory (relay_hub) is never asked. Progress and the result per card are sealed (state/review/rescreen.enc);
// the log shows counts only. Nothing public.
import { readdir, readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { loadChain, loadSources, loadOfferIndex, AI_OFFERS_PATH } from "./radar.js";
import { Chain, quotaDay, type ChainCfg } from "./ai/chain.js";
import { screenBatch } from "./ai/screen.js";
import { toAiItem } from "./ai/queue.js";
import { emptyAiState, type AiState } from "./ai/index.js";
import { mask } from "./lib/mask.js";
import { hasVaultKey, seal, unseal } from "./lib/vault.js";
import type { RawItem } from "./lib/types.js";

export const RESCREEN_PATH = "state/review/rescreen.enc";
export interface RescreenState { started: string; done: Record<string, { at: string; result: "changed" | "kept_relay" | "not_asked" | "no_post" }>; paused_day: string | null }

const dataDir = process.env.RADAR_DATA_DIR ?? "data-branch";
const secret = process.env.RADAR_SENSITIVE;
const PER_DAY = Number(process.env.RESCREEN_PER_DAY ?? 40); // Gemini requests of this lane per Gemini day
const PER_RUN = Number(process.env.RESCREEN_PER_RUN ?? 20);
const TOTAL_CEILING = 450 - 15 - 10;

if (process.argv[1]?.endsWith("rescreen.js")) {
  if (!hasVaultKey(secret)) throw new Error("vault key missing");
  const now = new Date();
  const cfg = await loadSources();
  const chainCfg = await loadChain();
  const statusPath = join(dataDir, "state/status.json");
  const status = JSON.parse(await readFile(statusPath, "utf8")) as { ai?: { state?: AiState & { rescreen_gemini?: Record<string, number> } } };
  const state = (status.ai ??= {}).state ??= { ...emptyAiState() } as AiState & { rescreen_gemini?: Record<string, number> };
  const gem = chainCfg.screen.find((l) => l.id === "gemini");
  if (!gem) throw new Error("no gemini link");
  const gday = quotaDay(now, gem.quota_tz);
  let rs: RescreenState = { started: now.toISOString(), done: {}, paused_day: null };
  try { rs = unseal<RescreenState>((await readFile(join(dataDir, RESCREEN_PATH), "utf8")).trim(), secret!); } catch { /* first run */ }
  const laneUsed = state.rescreen_gemini?.[gday] ?? 0;
  const hourlyUsed = state.usage?.gemini?.[gday]?.calls ?? 0;
  const stop = (why: string) => { console.log(`rescreen: ${why}`); process.exit(0); };
  if (rs.paused_day === gday) stop("paused for this Gemini day (429/503 earlier)");
  if (state.exhausted?.gemini === gday) stop("Gemini marked used up today");
  const room = Math.min(PER_RUN, PER_DAY - laneUsed, TOTAL_CEILING - hourlyUsed - laneUsed);
  if (room <= 0) stop(`no free room (lane ${laneUsed}/${PER_DAY}, day ${hourlyUsed}+${laneUsed}/${TOTAL_CEILING})`);

  const ix = await loadOfferIndex(dataDir, secret!, now);
  const srcById = new Map(cfg.sources.map((s) => [s.id, s]));
  const relayHub = (id: string) => { const s = srcById.get(id); return !!s?.relay_hub && s.relay_scope !== "per_post"; };
  const todo = ix.offers.filter((o) => o.card.warning_level === "unofficial" && !rs.done[o.card.item_id]);
  // raw posts by item id
  const want = new Set(todo.map((o) => o.card.item_id));
  const raw = new Map<string, RawItem>();
  for (const f of (await readdir(join(dataDir, "raw"))).filter((x) => x.endsWith(".jsonl"))) {
    for (const l of (await readFile(join(dataDir, "raw", f), "utf8")).split("\n")) { if (!l.trim()) continue; try { const r = JSON.parse(l) as RawItem; if (want.has(r.id) && !raw.has(r.id)) raw.set(r.id, r); } catch { /* skip */ } }
  }
  const at = now.toISOString();
  const ask: typeof todo = [];
  for (const o of todo) {
    const sid = String(o.sources?.[0] ?? o.card.sources?.[0] ?? "");
    if (relayHub(sid)) { rs.done[o.card.item_id] = { at, result: "not_asked" }; continue; }
    if (!raw.has(o.card.item_id)) { rs.done[o.card.item_id] = { at, result: "no_post" }; continue; }
    ask.push(o);
  }
  // a chain with only Gemini, its own request ceiling = what this lane may still send today
  const laneCfg: ChainCfg = { ...chainCfg, daily_stop_ratio: undefined, max_calls_per_run: room, screen: [{ ...gem, daily_request_cap: hourlyUsed + laneUsed + room }], extract: [{ ...gem, daily_request_cap: hourlyUsed + laneUsed + room }] } as ChainCfg;
  const laneState: AiState = JSON.parse(JSON.stringify(state));
  ((laneState.usage.gemini ??= {})[gday] ??= { tokens: 0, calls: 0 }).calls = hourlyUsed + laneUsed;
  const chain = new Chain(laneCfg, { env: process.env, state: laneState });
  const size = chainCfg.screen_batch_size ?? 5;
  let changed = 0, kept = 0, stoppedBy = "";
  const byKey = new Map(ask.map((o) => [o.card.item_id, o]));
  for (let i = 0; i < ask.length; i += size) {
    if (chain.callsLeft() <= 1) { stoppedBy = "lane room used"; break; }
    const batch = ask.slice(i, i + size).map((o) => {
      const r = raw.get(o.card.item_id)!;
      const s = srcById.get(r.source_id);
      const flags = (r.flags ?? []).map((f) => (f === "relay_hub" && s?.relay_scope === "per_post" ? "relay_forum" : f)).filter((f) => f !== "relay_hub" || relayHub(r.source_id));
      return toAiItem({ ...r, text: mask(r.text ?? ""), title: mask(r.title ?? ""), flags }, srcById);
    });
    let outs;
    try { outs = await screenBatch(chain, batch); } catch (e) { stoppedBy = (e as Error).name; break; }
    if (chain.audit.some((a) => a.status === 429 || a.status === 503)) { rs.paused_day = gday; stoppedBy = "429/503"; }
    for (const s of outs) {
      const o = byKey.get(s.id)!;
      if (/no screening answer/.test(s.reason)) continue; // not judged: asked again on a later run
      if (s.relay_station) { rs.done[o.card.item_id] = { at, result: "kept_relay" }; kept++; continue; }
      const c = o.card as typeof o.card & { relabel_s147?: string };
      c.warning_level = "none"; c.warning_text_fa = null;
      if (c.section === "warning" && !c.ai_rules?.regional) c.section = "main";
      c.relabel_s147 = "relay→none";
      rs.done[o.card.item_id] = { at, result: "changed" }; changed++;
    }
    if (rs.paused_day === gday) break;
  }
  const sent = chain.calls;
  (state.rescreen_gemini ??= {})[gday] = laneUsed + sent;
  for (const k of Object.keys(state.rescreen_gemini)) if (k < new Date(now.getTime() - 14 * 86_400_000).toISOString().slice(0, 10)) delete state.rescreen_gemini[k];
  await mkdir(join(dataDir, "state/review"), { recursive: true });
  await writeFile(join(dataDir, AI_OFFERS_PATH), seal({ at, offers: ix.offers }, secret!) + "\n", "utf8");
  await writeFile(join(dataDir, RESCREEN_PATH), seal(rs, secret!) + "\n", "utf8");
  await writeFile(statusPath, JSON.stringify(status, null, 2) + "\n", "utf8");
  const tally: Record<string, number> = {};
  for (const v of Object.values(rs.done)) tally[v.result] = (tally[v.result] ?? 0) + 1;
  const left = ix.offers.filter((o) => o.card.warning_level === "unofficial" && !rs.done[o.card.item_id]).length;
  console.log(`rescreen: asked ${ask.length > 0 ? Math.min(ask.length, sent * size) : 0}, changed ${changed}, kept relay ${kept}, Gemini requests ${sent} (lane today ${laneUsed + sent}/${PER_DAY}, hourly count ${hourlyUsed} untouched), all so far ${JSON.stringify(tally)}, left ${left}, stopped ${stoppedBy || "no"}`);
}
