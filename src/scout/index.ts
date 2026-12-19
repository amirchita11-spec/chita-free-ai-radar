// Daily source scout (04:30 Tehran). Step 4: SPEC §6 ح hunt for free gateway tools with the rule-12 filter.
// Prints and stores counts only; names live only in the encrypted file (manager's condition 1).
import { appendFile, readFile } from "node:fs/promises";
import { dataDirFromArgs, recordRun } from "../lib/cli.js";
import { createNet } from "../lib/net.js";
import { parseSensitive } from "../lib/sensitive.js";
import { readStatus, writeStatus } from "../lib/status.js";
import { loadSources } from "../radar.js";
import { runHunt, type HuntConfig } from "./../hunt/index.js";

await recordRun("scout", async () => {
  const dataDir = dataDirFromArgs(process.argv);
  const cfg = JSON.parse(await readFile(new URL("../../../config/hunt.json", import.meta.url), "utf8")) as HuntConfig;
  const sources = await loadSources();
  const secret = process.env.RADAR_SENSITIVE;
  const t0 = Date.now();
  // س-۱۰۸: config/overrides.json hunt_restore — one line (an avoid number) takes an automatic avoid back.
  const overrides = JSON.parse(await readFile(new URL("../../../config/overrides.json", import.meta.url), "utf8")) as { hunt_restore?: (number | string)[] };
  const sum = await runHunt({ dataDir, net: createNet(sources.settings.min_domain_interval_ms), cfg, sources, sens: parseSensitive(secret), secret, restore: (overrides.hunt_restore ?? []).filter((x): x is number => typeof x === "number") });
  const status = await readStatus(dataDir, sum.at);
  await writeStatus(dataDir, { ...status, hunt: sum });
  const lines = [
    `hunt: secret ${sum.secret ? "yes" : "no"}, new secret text ${sum.secret_ready ? "yes" : "no"}, private file readable ${sum.state_readable ? "yes" : "no"}, ${Math.round((Date.now() - t0) / 1000)} s`,
    ...sum.places.map((p) => `  ${p.ok ? "✓" : "✗"} ${p.id}: ${p.found}${p.error ? ` (${p.error})` : ""}`),
    `searches ${sum.searches}; inbox refs ${sum.inbox_refs}; new candidates ${sum.candidates_new}; known skipped ${sum.known_skipped}`,
    `checked ${sum.checked} (avoid ${sum.verdicts.avoid}, suspicious ${sum.verdicts.suspicious}, clean ${sum.verdicts.clean}), failed ${sum.check_failed}, waiting ${sum.pending_left}; cards 0`,
    `signals ${JSON.stringify(sum.signals)}; automatic avoids in total ${sum.auto_avoid_total}; restored now ${sum.restored_now}`,
    `week: checked ${sum.week.checked}, avoid ${sum.week.auto_avoid.length}, suspicious ${sum.week.suspicious}, restored ${sum.week.restored}, account with an existing source ${sum.week.owner_has_source}${sum.week.warn_third ? "; WARNING: more than one third suspicious or avoided" : ""}`,
  ];
  console.log(lines.join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, ["## scout: tool hunt (counts only)", "", "```", ...lines, "```", ""].join("\n"));
});
