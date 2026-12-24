// Entry of the 15-minute hot pass (س-۱۲۲, Q83). Usage: node dist/src/hot-run.js --data data-branch
import { dataDirFromArgs } from "./lib/cli.js";
import { createNet } from "./lib/net.js";
import { readStatus } from "./lib/status.js";
import { loadChain, loadSources, runRadar } from "./radar.js";
import { abortingNet, hotListFor, pickHot } from "./hot.js";
import { loadBenchmark } from "./lead.js";
import { hasVaultKey } from "./lib/vault.js";
import { tehranParts } from "./collectors/official.js";

const dataDir = dataDirFromArgs(process.argv);
const cfg = await loadSources();
const chain = await loadChain();
const now = new Date();
const status = await readStatus(dataDir, now.toISOString());
const secret = process.env.RADAR_SENSITIVE;
const bench = hasVaultKey(secret) ? await loadBenchmark(dataDir, secret!) : new Set<string>();
const prevHot = (status as unknown as { hot?: { list_day?: string; ids?: string[] } }).hot;
const list = hotListFor(tehranParts(now).date, prevHot, () => pickHot(cfg.sources, status.ai?.state?.yield ?? {}, status.sources ?? {}, bench));
if (!list.ids.length) { console.log("hot: no hot sources yet (no yield measured)"); process.exit(0); }
const a = abortingNet(createNet(Math.max(3000, cfg.settings.min_domain_interval_ms)));
const { run, status: st, wrote } = await runRadar({ dataDir, net: a.net, cfg, chain, env: process.env, now: () => now,
  hot: { ids: list.ids, aborted: a.aborted, maxCalls: chain.hot_max_calls ?? 3, geminiBelow: chain.hot_gemini_below ?? 300, listDay: list.day } });
const h = (st as unknown as { hot?: Record<string, unknown> }).hot;
console.log(a.aborted() ? "hot: dropped at the first 429; nothing written" : `hot: ${run.result}; sources ${list.ids.length}, ok ${h?.read_ok ?? 0}, failed ${h?.failed ?? 0}, new ${h?.raw_new ?? 0}; ai ${JSON.stringify(h?.ai ?? null)}${wrote ? "" : " (nothing written)"}`);
