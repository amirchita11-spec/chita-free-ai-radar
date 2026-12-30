// س-۱۲۲ (Q83): the hot pass and the hourly run share the data branch and never write at the same time.
//   node scripts/busy.mjs hourly   → prints busy=true when a radar/rework/scout/keepalive run is running or queued (hot then skips)
//   node scripts/busy.mjs wait-hot → waits (at most 8 min) while a hot pass is running (the hourly run waits for it)
// Uses the job's own GITHUB_TOKEN (actions: read); prints no token.
import { appendFileSync } from "node:fs";
const repo = process.env.GITHUB_REPOSITORY, token = process.env.GITHUB_TOKEN;
const api = async (path) => { const r = await fetch(`https://api.github.com/repos/${repo}${path}`, { headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" } }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); };
const active = async (wf) => { let n = 0; for (const s of ["in_progress", "queued"]) { const j = await api(`/actions/workflows/${wf}/runs?status=${s}&per_page=5`); n += (j.workflow_runs ?? []).filter((x) => String(x.id) !== process.env.GITHUB_RUN_ID).length; } return n; };
const mode = process.argv[2];
if (mode === "hourly") {
  let busy = false;
  try { for (const wf of ["radar.yml", "rework.yml", "scout.yml", "keepalive.yml", "rescreen.yml"]) if (await active(wf)) { busy = true; break; } } catch (e) { console.log(`check failed (${e.message}); skipping to be safe`); busy = true; }
  console.log(`busy=${busy}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `busy=${busy}\n`);
} else if (mode === "wait-hot") {
  const until = Date.now() + 8 * 60_000;
  for (;;) { let n = 0; try { n = await active("hot.yml"); } catch { n = 0; } if (!n || Date.now() > until) break; console.log("a hot pass is running; waiting"); await new Promise((r) => setTimeout(r, 20_000)); }
} else { console.error("usage: busy.mjs hourly|wait-hot"); process.exit(2); }
