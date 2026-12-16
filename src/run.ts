// Hourly pipeline entry (SPEC §4). Phase 2: collect → normalize → dedupe → store.
// Manual break test (D-052): --break <source_id> or RADAR_BREAK_SOURCE → dry run, nothing written.
import { appendFile } from "node:fs/promises";
import { dataDirFromArgs } from "./lib/cli.js";
import { createNet } from "./lib/net.js";
import { loadChain, loadSources, runRadar } from "./radar.js";
import { createBrowserRung, createLadder, createSolverRung, dockerSolverDeps } from "./bypass/index.js";

const argv = process.argv;
const bi = argv.indexOf("--break");
const breakSource = (bi >= 0 ? argv[bi + 1] : process.env.RADAR_BREAK_SOURCE)?.trim() || null;
const cfg = await loadSources();
const net = createNet(cfg.settings.min_domain_interval_ms);
const ladder = cfg.settings.bypass_available
  ? createLadder(net, { browser: createBrowserRung(), solver: createSolverRung(dockerSolverDeps(net)) }, cfg.settings.bypass_budget_ms)
  : undefined;
const t0 = Date.now();
const chain = await loadChain();
const aiDisabled = (process.env.RADAR_AI_DISABLE ?? "").split(",").map((x) => x.trim()).filter(Boolean);
const { run, status, wrote } = await runRadar({ dataDir: dataDirFromArgs(argv), net, cfg, breakSource, ladder, chain, env: process.env, aiDisabled });

const c = status.collect;
const lines = [
  `radar: ${run.result} at ${run.finished_at}${wrote ? "" : " (dry run: nothing written)"}`,
  c ? `sources ok ${c.sources_ok}, failed ${c.sources_failed}, skipped ${c.sources_skipped}; raw ${c.raw_total}, new ${c.raw_new}, duplicates ${c.duplicates}; change events ${c.change_events.total} (unknown ${c.change_events.unknown_pct}%)` : "no collect summary",
];
if (c?.bypass) {
  const b = c.bypass;
  const pct = b.needed ? Math.round((b.read / b.needed) * 100) : 100;
  lines.push(`bypass: read ${b.read} of ${b.needed} needing it (${pct}%), by rung ${JSON.stringify(b.by_rung)}, needs proxy ${b.needs_proxy.length}, solver ${b.solver_started ? "started" : "not started"}, ladder ${Math.round(b.ms / 1000)} s; run ${Math.round((Date.now() - t0) / 1000)} s`);
}
for (const [id, s] of Object.entries(status.sources)) {
  if (s.last_attempt === c?.at && s.state === "ok" && s.rung && s.rung > 1) lines.push(`  ${id}: read at rung ${s.rung}, ${s.last_count} items`);
}
const ai = status.ai?.last;
lines.push(ai ? `ai: ${ai.enabled ? "on" : "off"}; queue ${ai.queue_before}→${ai.queue_after}, screened ${ai.screened} (free ${ai.labels.free}, trial ${ai.labels.trial}, irrelevant ${ai.labels.irrelevant}), dropped fake card ${ai.dropped.fake_card}, gmail/2fa ${ai.dropped.gmail_2fa}, candidates ${ai.extracted}, calls ${ai.calls}${ai.stopped_by ? `, stopped: ${ai.stopped_by}` : ""}` : "ai: off (queue only, waits for the phase 4 evaluation)");
console.log(lines.join("\n"));
for (const n of c?.not_read ?? []) {
  const lbl = status.sources[n.id]?.waiting_label;
  console.log(`  ${n.id}: ${n.state} — ${n.reason}${lbl ? ` [${lbl}]` : ""}`);
}
if (process.env.GITHUB_STEP_SUMMARY) {
  const rows = Object.entries(status.sources).map(([id, s]) => `| ${id} | ${s.state} | ${s.last_count} | ${s.last_new} | ${s.fail_count} | ${(s.last_error ?? "").replace(/\|/g, "/")} |`);
  await appendFile(process.env.GITHUB_STEP_SUMMARY, [`## ${lines[0]}`, "", lines.slice(1).join("\n\n"), "", "| source | state | items | new | fails | error |", "|---|---|---|---|---|---|", ...rows, ""].join("\n"));
}
if (run.result === "failure") process.exitCode = 1;
