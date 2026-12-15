import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyRun, emptyStatus, readStatus, writeStatus, HISTORY_LIMIT, STATUS_PATH } from "../src/lib/status.js";
import type { RunRecord } from "../src/lib/types.js";

const run = (over: Partial<RunRecord> = {}): RunRecord => ({
  workflow: "radar",
  started_at: "2026-12-16T00:17:00.000Z",
  finished_at: "2026-12-16T00:17:05.000Z",
  trigger: "local",
  run_id: null,
  result: "success",
  ...over,
});

test("applyRun records last run and timestamp", () => {
  const s = applyRun(emptyStatus("x"), run());
  assert.equal(s.updated_at, "2026-12-16T00:17:05.000Z");
  assert.equal(s.last_run.radar?.result, "success");
  assert.equal(s.history.length, 1);
});

test("consecutive failures count and reset", () => {
  let s = emptyStatus("x");
  s = applyRun(s, run({ result: "failure" }));
  s = applyRun(s, run({ result: "failure" }));
  assert.equal(s.consecutive_failures, 2);
  s = applyRun(s, run());
  assert.equal(s.consecutive_failures, 0);
});

test("history is capped", () => {
  let s = emptyStatus("x");
  for (let i = 0; i < HISTORY_LIMIT + 5; i++) s = applyRun(s, run());
  assert.equal(s.history.length, HISTORY_LIMIT);
});

test("workflows keep separate last_run entries", () => {
  let s = applyRun(emptyStatus("x"), run());
  s = applyRun(s, run({ workflow: "keepalive" }));
  assert.ok(s.last_run.radar && s.last_run.keepalive);
});

test("status file round-trips and leaves no temp file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "radar-"));
  assert.deepEqual(await readStatus(dir, "now"), emptyStatus("now"));
  const s = applyRun(emptyStatus("x"), run());
  await writeStatus(dir, s);
  assert.deepEqual(await readStatus(dir, "now"), s);
  assert.deepEqual(await readdir(join(dir, "state")), ["status.json"]);
  JSON.parse(await readFile(join(dir, STATUS_PATH), "utf8"));
});
