// Hourly pipeline entry (SPEC §4). Phase 2: collect → normalize → dedupe → store.
// Manual break test (D-052): --break <source_id> or RADAR_BREAK_SOURCE → dry run, nothing written.
import { appendFile } from "node:fs/promises";
import { dataDirFromArgs } from "./lib/cli.js";
import { createNet } from "./lib/net.js";
import { loadSources, runRadar } from "./radar.js";

const argv = process.argv;
const bi = argv.indexOf("--break");
const breakSource = (bi >= 0 ? argv[bi + 1] : process.env.RADAR_BREAK_SOURCE)?.trim() || null;
const cfg = await loadSources();
const { run, status, wrote } = await runRadar({ dataDir: dataDirFromArgs(argv), net: createNet(cfg.settings.min_domain_interval_ms), cfg, breakSource });

const c = status.collect;
const lines = [
  `radar: ${run.result} at ${run.finished_at}${wrote ? "" : " (dry run: nothing written)"}`,
  c ? `sources ok ${c.sources_ok}, failed ${c.sources_failed}, skipped ${c.sources_skipped}; raw ${c.raw_total}, new ${c.raw_new}, duplicates ${c.duplicates}; change events ${c.change_events.total} (unknown ${c.change_events.unknown_pct}%)` : "no collect summary",
];
console.log(lines.join("\n"));
for (const n of c?.not_read ?? []) {
  const lbl = status.sources[n.id]?.waiting_label;
  console.log(`  ${n.id}: ${n.state} — ${n.reason}${lbl ? ` [${lbl}]` : ""}`);
}
if (process.env.GITHUB_STEP_SUMMARY) {
  const rows = Object.entries(status.sources).map(([id, s]) => `| ${id} | ${s.state} | ${s.last_count} | ${s.last_new} | ${s.fail_count} | ${(s.last_error ?? "").replace(/\|/g, "/")} |`);
  await appendFile(process.env.GITHUB_STEP_SUMMARY, [`## ${lines[0]}`, "", lines[1], "", "| source | state | items | new | fails | error |", "|---|---|---|---|---|---|", ...rows, ""].join("\n"));
}
if (run.result === "failure") process.exitCode = 1;
