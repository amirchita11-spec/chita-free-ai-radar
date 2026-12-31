// س-۱۵۱ (manager 2026-12-31 16:58, 1-c): side-by-side screen test of the free service whose key we already hold (Groq)
// beside Gemini, on 30 recent real posts: 12 that Gemini made cards from and 18 that Gemini called «بی‌ربط». Manual run
// only. Gemini only while today's Gemini count is under 300 (2 requests). No other key, account or project. The log shows
// counts only; the per-post comparison is sealed (state/review/screen-compare.enc). Nothing public, nothing else changes.
import { readdir, readFile, writeFile, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { loadChain, loadSources, loadOfferIndex } from "./radar.js";
import { Chain, quotaDay, type ChainCfg } from "./ai/chain.js";
import { screenBatch, type ScreenOut } from "./ai/screen.js";
import { toAiItem } from "./ai/queue.js";
import { emptyAiState, type AiState } from "./ai/index.js";
import { mask, keysInCode } from "./lib/mask.js";
import { hasVaultKey, seal } from "./lib/vault.js";
import type { RawItem } from "./lib/types.js";
import type { AiItem } from "./ai/types.js";

export const COMPARE_PATH = "state/review/screen-compare.enc";
const coarse = (s: ScreenOut | undefined) => (!s ? "none" : s.drop ? "drop" : s.label === "irrelevant" ? "irrelevant" : "offer");
/** pass = Groq misses none of Gemini's card posts and agrees on at least 27 of 30 */
export function judge(rows: { want: string; groq: string }[]): { agree: number; missed: number; extra: number; pass: boolean } {
  const agree = rows.filter((r) => r.want === r.groq).length;
  const missed = rows.filter((r) => r.want === "offer" && r.groq !== "offer").length;
  const extra = rows.filter((r) => r.want !== "offer" && r.groq === "offer").length;
  return { agree, missed, extra, pass: missed === 0 && agree >= Math.ceil(rows.length * 0.9) };
}

if (process.argv[1]?.endsWith("screen-compare.js")) {
  const dataDir = process.env.RADAR_DATA_DIR ?? "data-branch";
  const secret = process.env.RADAR_SENSITIVE;
  if (!hasVaultKey(secret)) throw new Error("vault key missing");
  const now = new Date();
  const cfg = await loadSources();
  const chainCfg = await loadChain();
  const status = JSON.parse(await readFile(join(dataDir, "state/status.json"), "utf8")) as { ai?: { state?: AiState } };
  const state = status.ai?.state ?? emptyAiState();
  const gem = chainCfg.screen.find((l) => l.id === "gemini")!, groq = chainCfg.screen.find((l) => l.id === "groq");
  if (!groq) throw new Error("no groq link in the chain");
  const used = state.usage?.gemini?.[quotaDay(now, gem.quota_tz)]?.calls ?? 0;
  if (used >= 300) { console.log(`screen-compare: Gemini day count ${used} ≥ 300, not run`); process.exit(0); }
  const srcById = new Map(cfg.sources.map((s) => [s.id, s]));
  const ix = await loadOfferIndex(dataDir, secret!, now);
  const raw = new Map<string, RawItem>();
  for (const f of (await readdir(join(dataDir, "raw"))).filter((x) => x.endsWith(".jsonl")).sort().slice(-4))
    for (const l of (await readFile(join(dataDir, "raw", f), "utf8")).split("\n")) { if (!l.trim()) continue; try { const r = JSON.parse(l) as RawItem; raw.set(r.id, r); } catch { /* skip */ } }
  const ok = (id: string) => { const r = raw.get(id); return !!r && !keysInCode(`${r.title ?? ""}\n${r.text ?? ""}`).length && !/^(lx|bx|ub)-/.test(r.source_id); };
  const cards = ix.offers.filter((o) => o.card.warning_level !== "unofficial" && ok(o.card.item_id)).sort((a, b) => String(b.first_seen).localeCompare(String(a.first_seen))).slice(0, 12).map((o) => o.card.item_id);
  const irr = state.rejects.filter((r) => !/قرنطینه|duplicate|kept in queue|ناتمام/.test(r.reason) && ok(r.item_id) && !cards.includes(r.item_id)).slice(0, 18).map((r) => r.item_id);
  const want = new Map<string, string>([...cards.map((id) => [id, "offer"] as const), ...irr.map((id) => [id, "irrelevant"] as const)]);
  const items: AiItem[] = [...want.keys()].map((id) => { const r = raw.get(id)!; return toAiItem({ ...r, title: mask(r.title ?? ""), text: mask(r.text ?? "") }, srcById); });
  const one = (link: typeof gem): ChainCfg => ({ ...chainCfg, daily_stop_ratio: undefined, max_calls_per_run: 6, screen: [link], extract: [link] } as ChainCfg);
  const run = async (link: typeof gem) => {
    const chain = new Chain(one(link), { env: process.env, state: JSON.parse(JSON.stringify(state)) });
    const out = new Map<string, ScreenOut>();
    for (let k = 0; k < items.length; k += 20) { const b = items.slice(k, k + 20); const r = await screenBatch(chain, b); b.forEach((i, x) => out.set(i.id, r[x]!)); }
    return out;
  };
  let g: Map<string, ScreenOut>, q: Map<string, ScreenOut>;
  try { g = await run(gem); } catch (e) { console.log(`screen-compare: Gemini failed: ${(e as Error).name}`); process.exit(0); }
  try { q = await run(groq); } catch (e) { console.log(`screen-compare: Groq failed: ${(e as Error).name}`); process.exit(0); }
  const rows = items.map((i) => ({ id: i.id, source_id: i.source_id, want: want.get(i.id)!, gemini_now: coarse(g.get(i.id)), groq: coarse(q.get(i.id)), gemini_label: g.get(i.id)?.label ?? null, groq_label: q.get(i.id)?.label ?? null }));
  const vsStored = judge(rows);
  const vsGeminiNow = judge(rows.map((r) => ({ want: r.gemini_now, groq: r.groq })));
  const geminiSelf = rows.filter((r) => r.gemini_now === r.want).length;
  console.log(`screen-compare: samples ${rows.length} (cards ${cards.length}, irrelevant ${irr.length})`);
  console.log(`screen-compare: Gemini now agrees with its stored answer on ${geminiSelf}/${rows.length}`);
  console.log(`screen-compare: Groq vs stored: agree ${vsStored.agree}, missed cards ${vsStored.missed}, extra offers ${vsStored.extra}, pass ${vsStored.pass}`);
  console.log(`screen-compare: Groq vs Gemini now: agree ${vsGeminiNow.agree}, missed ${vsGeminiNow.missed}, extra ${vsGeminiNow.extra}, pass ${vsGeminiNow.pass}`);
  const file = join(dataDir, COMPARE_PATH);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, seal({ at: now.toISOString(), rows, vsStored, vsGeminiNow, geminiSelf }, secret!) + "\n", "utf8");
}
