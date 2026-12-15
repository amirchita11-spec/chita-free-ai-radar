import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { RunRecord, Status } from "./types.js";

export const HISTORY_LIMIT = 200;
export const STATUS_PATH = join("state", "status.json");

export function emptyStatus(now: string): Status {
  return { schema_version: 1, updated_at: now, last_run: {}, consecutive_failures: 0, history: [], sources: {} };
}

/** Pure: returns a new status with the run applied. */
export function applyRun(prev: Status, run: RunRecord): Status {
  return {
    ...prev,
    updated_at: run.finished_at,
    last_run: { ...prev.last_run, [run.workflow]: run },
    consecutive_failures: run.result === "success" ? 0 : prev.consecutive_failures + 1,
    history: [run, ...prev.history].slice(0, HISTORY_LIMIT),
  };
}

export async function readStatus(dataDir: string, now: string): Promise<Status> {
  try {
    const raw = await readFile(join(dataDir, STATUS_PATH), "utf8");
    const parsed = JSON.parse(raw) as Status;
    if (parsed.schema_version !== 1) throw new Error("unknown schema_version");
    return parsed;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return emptyStatus(now);
    throw err;
  }
}

/** Atomic write: temp file then rename, so a crash never leaves a half-written status. */
export async function writeStatus(dataDir: string, status: Status): Promise<void> {
  const target = join(dataDir, STATUS_PATH);
  await mkdir(dirname(target), { recursive: true });
  const tmp = `${target}.tmp`;
  await writeFile(tmp, JSON.stringify(status, null, 2) + "\n", "utf8");
  await rename(tmp, target);
}
