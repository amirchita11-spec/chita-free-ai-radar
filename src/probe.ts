// S-097 (step 2): one-time test of the added sources. Reads every trial source once (schedules ignored, no
// "not changed" header), through the same ladder as the hourly run, and writes nothing. Prints per group how many
// were added, answered and did not answer (with the reason). Source names of sensitive groups are never printed:
// step 2 adds none, and the probe refuses any source flagged lead_only by printing only its group.
import { appendFile } from "node:fs/promises";
import { createNet } from "./lib/net.js";
import { loadSources } from "./radar.js";
import { collectAll } from "./collectors/index.js";
import { createBrowserRung, createLadder, createSolverRung, dockerSolverDeps } from "./bypass/index.js";

const cfg = await loadSources();
const only = (process.env.PROBE_IDS ?? "").split(",").map((x) => x.trim()).filter(Boolean);
const sources = cfg.sources.filter((s) => s.enabled && (only.length ? only.includes(s.id) : s.trial));
const net = createNet(cfg.settings.min_domain_interval_ms);
const ladder = cfg.settings.bypass_available ? createLadder(net, { browser: createBrowserRung(), solver: createSolverRung(dockerSolverDeps(net)) }, cfg.settings.bypass_budget_ms) : undefined;
const t0 = Date.now();
const r = await collectAll({ ...cfg, sources }, net, { now: new Date(), seen: {}, groups: {}, prevStates: {}, ladder, pages: {}, probe: true });
const NAMES: Record<string, string> = { alef: "الف", be: "ب", jim: "ج", dal: "د", he: "ه", vav: "و", he2: "ح", hah: "ح (شکار ابزار)" };
const lines: string[] = [`probe: ${sources.length} sources, ${Math.round((Date.now() - t0) / 1000)} s`];
const groups = [...new Set(sources.map((s) => s.group))];
for (const g of groups) {
  const list = sources.filter((s) => s.group === g);
  const ok = list.filter((s) => r.states[s.id]?.state === "ok");
  lines.push(`group ${NAMES[g] ?? g} (${g}): added ${list.length}, answered ${ok.length}, not answered ${list.length - ok.length}`);
  for (const s of list) {
    const st = r.states[s.id]!;
    const name = s.lead_only ? "(lead-only source)" : s.id;
    const sched = s.collector === "official_page" ? "daily" : s.schedule ?? "hourly";
    lines.push(`  ${st.state === "ok" ? "✓" : "✗"} ${name} · ${sched} · ${st.state}${st.rung && st.rung > 1 ? ` rung ${st.rung}` : ""} · items ${st.last_count} · ${st.last_bytes ?? "-"} bytes · ${st.duration_ms} ms${st.state === "ok" ? "" : ` · ${st.last_error ?? st.disabled_reason ?? st.skip_reason ?? ""}`}`);
  }
}
console.log(lines.join("\n"));
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, ["## step 2 one-time probe", "", "```", ...lines, "```", ""].join("\n"));
// The first probe printed its result in 171 s but the open browser kept the process alive until the job timeout.
await ladder?.close().catch(() => undefined);
process.exit(0);
