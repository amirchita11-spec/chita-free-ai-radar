import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { Net } from "../src/lib/net.js";
import { AntiBotError, HttpError } from "../src/lib/net.js";
import type { SourceConfig, SourcesFile, SourceState } from "../src/lib/types.js";
import { applyTransientRule, collectAll, isTransientError } from "../src/collectors/index.js";

const root = new URL("../../", import.meta.url);
const DAY = 86_400_000;
const realCfg = async () => JSON.parse(await readFile(new URL("config/sources.json", root), "utf8")) as SourcesFile;
const feed: SourceConfig = { id: "t-feed", group: "test", type: "feed", weight: 1, enabled: true, needs_bypass: false, collector: "feed", url: "https://feed.example.com/rss" } as SourceConfig;
const RSS = `<rss><channel><item><title>Free API credits for everyone today</title><link>https://news.example.com/p/1</link><description>free credits</description></item></channel></rss>`;
const netOf = (r: string | Error): Net & { calls: number } => {
  const n = { calls: 0, async fetchText(url: string) { n.calls++; if (r instanceof Error) throw r; return { status: 200, url, text: r }; }, async resolveFinal(u: string) { return u; } };
  return n as Net & { calls: number };
};
async function run(prev: Record<string, SourceState>, net: Net, now: Date) {
  const c = await realCfg();
  const cfg: SourcesFile = { settings: { ...c.settings, bypass_available: false, min_domain_interval_ms: 0, source_timeout_ms: 5000 }, sources: [feed] };
  return collectAll(cfg, net, { now, seen: {}, groups: {}, prevStates: prev });
}

test("D-068: only HTTP 500-599 counts as transient", () => {
  for (const s of [500, 502, 503, 504, 599]) assert.ok(isTransientError(new HttpError(`HTTP ${s}`, s)));
  for (const s of [400, 403, 404, 410, 499, 600]) assert.ok(!isTransientError(new HttpError(`HTTP ${s}`, s)));
  assert.ok(!isTransientError(new AntiBotError("wall", 503)));
  assert.ok(!isTransientError(new Error("fetch failed")));
});

test("D-068: five server errors in a row disable for one day, then retried; a 404 run still waits a week", async () => {
  let prev: Record<string, SourceState> = {};
  let now = new Date("2026-12-16T10:00:00Z");
  for (let i = 0; i < 5; i++) {
    const r = await run(prev, netOf(new HttpError("HTTP 502", 502)), now);
    prev = r.states; now = new Date(now.getTime() + 3_600_000);
  }
  const st = prev["t-feed"]!;
  assert.equal(st.state, "disabled_auto");
  const last = Date.parse(st.last_attempt!);
  assert.equal(Date.parse(st.retry_after!) - last, DAY, "daily, not weekly");
  assert.match(st.disabled_reason ?? "", /HTTP 5xx.*daily/);
  // before a day: skipped, no request
  const early = netOf(RSS);
  await run(prev, early, new Date(last + 20 * 3_600_000));
  assert.equal(early.calls, 0);
  // after a day: tried and back to ok
  const later = netOf(RSS);
  const r = await run(prev, later, new Date(last + DAY + 60_000));
  assert.equal(later.calls, 1);
  assert.equal(r.states["t-feed"]!.state, "ok");
  // permanent error keeps the weekly rule
  let p2: Record<string, SourceState> = {}; let t = new Date("2026-12-16T10:00:00Z");
  for (let i = 0; i < 5; i++) { p2 = (await run(p2, netOf(new HttpError("HTTP 404", 404)), t)).states; t = new Date(t.getTime() + 3_600_000); }
  assert.equal(Date.parse(p2["t-feed"]!.retry_after!) - Date.parse(p2["t-feed"]!.last_attempt!), 7 * DAY);
});

test("D-068: a source disabled earlier for HTTP 5xx under the weekly rule moves to the daily rule", async () => {
  const c = await realCfg();
  const st = { state: "disabled_auto", fail_count: 5, last_error: "HttpError: HTTP 502", last_attempt: "2026-12-16T12:00:00.000Z", retry_after: "2026-12-23T12:00:00.000Z", disabled_reason: "5 consecutive failures" } as SourceState;
  applyTransientRule(st, c.settings);
  assert.equal(st.retry_after, "2026-12-17T12:00:00.000Z");
  const perm = { ...st, last_error: "HttpError: HTTP 404", retry_after: "2026-12-23T12:00:00.000Z" } as SourceState;
  applyTransientRule(perm, c.settings);
  assert.equal(perm.retry_after, "2026-12-23T12:00:00.000Z");
});
