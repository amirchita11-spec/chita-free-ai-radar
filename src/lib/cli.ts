import { readStatus, writeStatus, applyRun } from "./status.js";
import type { RunRecord, Workflow } from "./types.js";

export function dataDirFromArgs(argv: string[]): string {
  const i = argv.indexOf("--data");
  const dir = i >= 0 ? argv[i + 1] : process.env.RADAR_DATA_DIR;
  if (!dir) throw new Error("data directory missing: pass --data <dir> or set RADAR_DATA_DIR");
  return dir;
}

/** Runs one workflow body and records the result in state/status.json. */
export async function recordRun(workflow: Workflow, body: () => Promise<void>, argv = process.argv): Promise<RunRecord> {
  const dataDir = dataDirFromArgs(argv);
  const started_at = new Date().toISOString();
  let result: RunRecord["result"] = "success";
  try {
    await body();
  } catch (err) {
    result = "failure";
    console.error(err);
  }
  const run: RunRecord = {
    workflow,
    started_at,
    finished_at: new Date().toISOString(),
    trigger: process.env.GITHUB_EVENT_NAME ?? "local",
    run_id: process.env.GITHUB_RUN_ID ?? null,
    result,
  };
  const prev = await readStatus(dataDir, run.finished_at);
  await writeStatus(dataDir, applyRun(prev, run));
  console.log(`${workflow}: ${result} at ${run.finished_at}`);
  if (result === "failure") process.exitCode = 1;
  return run;
}
