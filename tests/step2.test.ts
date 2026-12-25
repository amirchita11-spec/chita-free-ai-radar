import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { Net, FetchOpts } from "../src/lib/net.js";
import type { SourceConfig, SourcesFile } from "../src/lib/types.js";
import { collectAll, isScheduleDue } from "../src/collectors/index.js";
import { dataLines, jsonLines } from "../src/collectors/data.js";
import { kindOf } from "../src/ai/queue.js";

const root = new URL("../../", import.meta.url);
async function cfgWith(sources: SourceConfig[]): Promise<SourcesFile> {
  const real = JSON.parse(await readFile(new URL("config/sources.json", root), "utf8")) as SourcesFile;
  return { settings: { ...real.settings, min_domain_interval_ms: 0, bypass_available: false }, sources };
}
const src = (p: Partial<SourceConfig> & Pick<SourceConfig, "id" | "collector" | "url">): SourceConfig =>
  ({ group: "he2", type: "web_page", weight: 2, enabled: true, needs_bypass: false, ...p }) as SourceConfig;

test("S-097: every added source is trial with a date; hourly only feeds, previews and data under 500 KB; no duplicate ids or URLs", async () => {
  const cfg = JSON.parse(await readFile(new URL("config/sources.json", root), "utf8")) as SourcesFile;
  const ids = cfg.sources.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
  const urls = cfg.sources.map((s) => s.url.toLowerCase());
  assert.equal(new Set(urls).size, urls.length);
  const added = cfg.sources.filter((s) => s.trial);
  assert.ok(added.length >= 200, `added ${added.length}`);
  for (const s of added) {
    assert.match(s.trial_since ?? "", /^\d{4}-\d{2}-\d{2}$/, s.id);
    const sched = s.collector === "official_page" ? "daily" : s.schedule ?? "hourly";
    if (sched === "hourly") {
      assert.ok(["feed", "telegram", "data_diff", "bsky_feed"].includes(s.collector), `${s.id} hourly but ${s.collector}`);
      if (s.collector !== "telegram") assert.equal(s.max_bytes, 500000, `${s.id} hourly without the 500 KB limit`);
    }
    if (s.collector === "github_list") assert.notEqual(sched, "hourly", s.id);
    if (s.needs_bypass) assert.notEqual(sched, "hourly", `${s.id}: browser / anti-bot sources go to the bypass queue, not hourly`);
    if (s.url.includes("api.github.com")) assert.notEqual(sched, "hourly", s.id);
  }
  // relay lists from the new nests: warning section only
  for (const id of ["jim-gongyizhan", "jim-zhongzhuancha"]) assert.equal(cfg.sources.find((s) => s.id === id)?.relay_hub, true);
});

test("S-097: schedules: daily once a Tehran day after the set hour, weekly after seven days", () => {
  const at = (iso: string) => new Date(iso);
  assert.equal(isScheduleDue("hourly", null, at("2026-12-19T00:00:00Z"), 5), true);
  assert.equal(isScheduleDue("daily", null, at("2026-12-19T00:00:00Z"), 5), false); // 03:30 Tehran
  assert.equal(isScheduleDue("daily", null, at("2026-12-19T02:00:00Z"), 5), true); // 05:30 Tehran
  assert.equal(isScheduleDue("daily", "2026-12-19", at("2026-12-19T10:00:00Z"), 5), false);
  assert.equal(isScheduleDue("weekly", "2026-12-15", at("2026-12-19T10:00:00Z"), 5), false);
  assert.equal(isScheduleDue("weekly", "2026-12-12", at("2026-12-19T10:00:00Z"), 5), true);
});

test("S-097: data files become one line per entry; the line filter keeps only free lines", () => {
  assert.deepEqual(jsonLines({ data: [{ id: "a", p: 0 }, { id: "b", p: 1 }, { id: "c", p: 0 }] }), ['{"id":"a","p":0}', '{"id":"b","p":1}', '{"id":"c","p":0}']);
  assert.deepEqual(jsonLines({ m1: { x: 1 }, m2: { x: 0 } }), ['m1 {"x":1}', 'm2 {"x":0}']);
  const t = dataLines(JSON.stringify({ data: [{ id: "x:free", prompt: "0" }, { id: "y", prompt: "0.1" }, { id: "z", prompt: "0" }] }), "json", ':free"|"prompt":"0"', 1000);
  assert.deepEqual(t.split("\n"), ['{"id":"x:free","prompt":"0"}', '{"id":"z","prompt":"0"}']);
  assert.equal(kindOf("data_diff", "he2"), "machine");
  assert.equal(kindOf("data_diff", "vav"), "official");
  assert.equal(kindOf("data_diff", "be"), "list");
});

test("S-097: data_diff: first read is the baseline, a new free model becomes one lead; 304 is a normal read with nothing new", async () => {
  const u = "https://models.example.com/v1/models";
  const cfg = await cfgWith([src({ id: "m", collector: "data_diff", url: u, data_format: "json", line_filter: '"free":true', schedule: "hourly", max_bytes: 500000 })]);
  let body = JSON.stringify({ data: [{ id: "a", free: true }, { id: "b", free: false }, { id: "c", free: false }] });
  const sent: FetchOpts[] = [];
  let notModified = false;
  const net: Net = {
    async fetchText(url, opts = {}) { sent.push(opts); return notModified ? { status: 304, url, text: "" } : { status: 200, url, text: body, etag: '"v1"' }; },
    async resolveFinal(x) { return x; },
  };
  const now = new Date("2026-12-19T10:00:00Z");
  const r1 = await collectAll(cfg, net, { now, seen: {}, groups: {}, prevStates: {}, pages: {} });
  assert.equal(r1.items.length, 0); assert.ok(r1.pages.m!.includes('"id":"a"'));
  assert.equal(sent[0]!.maxBytes, 500000);
  body = JSON.stringify({ data: [{ id: "a", free: true }, { id: "b", free: false }, { id: "d", free: true }] });
  const r2 = await collectAll(cfg, net, { now, seen: r1.seen, groups: r1.groups, prevStates: r1.states, pages: r1.pages });
  assert.equal(r2.items.length, 1); assert.match(r2.items[0]!.text, /"id":"d"/); assert.deepEqual(r2.items[0]!.flags, ["data_changed"]);
  assert.equal(sent[1]!.headers?.["if-none-match"], '"v1"', "asks 'not changed?' once a snapshot exists");
  notModified = true;
  const r3 = await collectAll(cfg, net, { now, seen: r2.seen, groups: r2.groups, prevStates: r2.states, pages: { ...r1.pages, ...r2.pages } });
  assert.equal(r3.items.length, 0); assert.equal(r3.states.m!.state, "ok"); assert.equal(r3.states.m!.not_modified, true);
});

test("S-097: a big file is read only after its commit feed shows a new newest entry; keyword filter drops other posts", async () => {
  const feedU = "https://github.com/x/y/commits/main/big.json.atom", bigU = "https://raw.example.com/big.json";
  const cfg = await cfgWith([
    src({ id: "commits", collector: "feed", url: feedU }),
    src({ id: "big", collector: "data_diff", url: bigU, data_format: "json", schedule: "hourly", gate_source: "commits" }),
    src({ id: "kw", collector: "feed", url: "https://forum.example.com/rss", keyword_filter: "free|免费" }),
  ]);
  let commit = "c1";
  const calls: string[] = [];
  const atom = (id: string) => `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><id>${id}</id><title>update ${id}</title><link href="https://github.com/x/y/commit/${id}"/><updated>2026-12-19T09:00:00Z</updated><content>prices</content></entry></feed>`;
  const rss = `<?xml version="1.0"?><rss><channel><item><title>免费 token 活动</title><link>https://forum.example.com/t/1</link><description>每天免费 1000 token</description></item><item><title>出售 VPS</title><link>https://forum.example.com/t/2</link><description>paid hosting deal for sale</description></item></channel></rss>`;
  const net: Net = {
    async fetchText(url) { calls.push(url); return { status: 200, url, text: url === feedU ? atom(commit) : url === bigU ? JSON.stringify({ a: { input_cost_per_token: 0 } }) : rss }; },
    async resolveFinal(x) { return x; },
  };
  const now = new Date("2026-12-19T10:00:00Z");
  const r1 = await collectAll(cfg, net, { now, seen: {}, groups: {}, prevStates: {}, pages: {} });
  assert.ok(calls.includes(bigU), "no snapshot yet → read");
  assert.equal(r1.items.filter((i) => i.source_id === "kw").length, 1, "keyword filter keeps only the free post");
  calls.length = 0;
  const r2 = await collectAll(cfg, net, { now, seen: r1.seen, groups: r1.groups, prevStates: r1.states, pages: r1.pages });
  assert.ok(!calls.includes(bigU), "same newest commit → big file not read");
  assert.match(r2.states.big!.skip_reason ?? "", /waits for a new entry/);
  commit = "c2"; calls.length = 0;
  await collectAll(cfg, net, { now, seen: r2.seen, groups: r2.groups, prevStates: r2.states, pages: r1.pages });
  assert.ok(calls.includes(bigU), "new commit → big file read");
});

test("S-098: the first read of a trial source is a baseline: only items of the last 48 hours go on; the next read is normal", async () => {
  const u = "https://new.example.com/rss";
  const cfg = await cfgWith([src({ id: "t", collector: "feed", url: u, trial: true, trial_since: "2026-12-19" })]);
  const now = new Date("2026-12-19T10:00:00Z");
  const item = (n: number, iso: string) => `<item><title>Free credits offer ${n}</title><link>https://new.example.com/p/${n}</link><description>Get free API credits number ${n} for everyone today</description><pubDate>${new Date(iso).toUTCString()}</pubDate></item>`;
  let body = `<rss><channel>${item(1, "2026-12-01T00:00:00Z")}${item(2, "2026-12-18T20:00:00Z")}<item><title>No date free API credits</title><link>https://new.example.com/p/3</link><description>Free API credits with no date at all for everyone</description></item></channel></rss>`;
  const net: Net = { async fetchText(url) { return { status: 200, url, text: body }; }, async resolveFinal(x) { return x; } };
  const r1 = await collectAll(cfg, net, { now, seen: {}, groups: {}, prevStates: {}, pages: {} });
  assert.deepEqual(r1.items.map((i) => i.url), ["https://new.example.com/p/2"]);
  assert.equal(r1.summary.baseline_held, 2);
  body = `<rss><channel>${item(4, "2026-11-01T00:00:00Z")}</channel></rss>`;
  const r2 = await collectAll(cfg, net, { now, seen: r1.seen, groups: r1.groups, prevStates: r1.states, pages: {} });
  assert.equal(r2.items.length, 1, "after the baseline, a new item is normal even if old-dated");
});
