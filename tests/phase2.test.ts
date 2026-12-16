import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Net } from "../src/lib/net.js";
import { AntiBotError, HttpError, looksLikeAntiBot } from "../src/lib/net.js";
import type { SourceConfig, SourcesFile } from "../src/lib/types.js";
import { cleanUrl, isPublicUrl, normalizeKey } from "../src/lib/url.js";
import { mask } from "../src/lib/mask.js";
import { collectAll } from "../src/collectors/index.js";
import { changeFeedToDrafts } from "../src/collectors/feed.js";
import { parseMarkdownList } from "../src/collectors/github-list.js";
import { modelsDevFree, openRouterFree } from "../src/collectors/machine.js";
import { runRadar } from "../src/radar.js";

const root = new URL("../../", import.meta.url);
const fx = (f: string) => readFile(new URL(`tests/fixtures/phase2/${f}`, root), "utf8");
const realCfg = async () => JSON.parse(await readFile(new URL("config/sources.json", root), "utf8")) as SourcesFile;

type Route = string | Error | (() => string | Error);
function fakeNet(routes: Record<string, Route>, resolved: Record<string, string> = {}): Net & { calls: string[]; resolveCalls: string[] } {
  const calls: string[] = [], resolveCalls: string[] = [];
  return {
    calls, resolveCalls,
    async fetchText(url) {
      calls.push(url);
      let r = routes[url];
      if (typeof r === "function") r = r();
      if (r === undefined) throw new HttpError("HTTP 404", 404);
      if (r instanceof Error) throw r;
      return { status: 200, url, text: r };
    },
    async resolveFinal(url) { resolveCalls.push(url); const f = resolved[url]; if (!f) throw new Error("no"); return f; },
  };
}

const src = (p: Partial<SourceConfig> & Pick<SourceConfig, "id" | "collector" | "url">): SourceConfig =>
  ({ group: "test", type: "feed", weight: 1, enabled: true, needs_bypass: false, ...p });

async function testCfg(sources: SourceConfig[]): Promise<SourcesFile> {
  const c = await realCfg();
  return { settings: { ...c.settings, min_domain_interval_ms: 0, source_timeout_ms: 5000 }, sources };
}

async function fixtureWorld() {
  const routes: Record<string, Route> = {
    "https://feed.example.com/changes.xml": await fx("change-feed.xml"),
    "https://t.me/s/testchan": await fx("telegram.html"),
    "https://api.github.com/repos/test/repo/readme": await fx("list.md"),
    "https://list.example.com/free": await fx("listing.html"),
    "https://openrouter.ai/api/v1/models": await fx("openrouter.json"),
    "https://models.dev/api.json": await fx("models-dev.json"),
  };
  const sources = [
    src({ id: "chg", collector: "change_feed", url: "https://feed.example.com/changes.xml" }),
    src({ id: "tg", collector: "telegram", url: "https://t.me/s/testchan", type: "telegram_channel" }),
    src({ id: "gh", collector: "github_list", url: "https://github.com/test/repo", repo: "test/repo", type: "github_list" }),
    src({ id: "site", collector: "web_list", url: "https://list.example.com/free", type: "web_page", link_patterns: ["^https://list\\.example\\.com/api/[^/]+/$", "external"] }),
    src({ id: "or", collector: "openrouter_models", url: "https://openrouter.ai/api/v1/models" }),
    src({ id: "md", collector: "models_dev", url: "https://models.dev/api.json" }),
  ];
  return { routes, sources };
}

test("URL cleaning strips invite/referral/tracking params and keeps the offer (D-035)", async () => {
  const s = (await realCfg()).settings;
  assert.equal(cleanUrl("https://Example.ai/signup?ref=abc&utm_source=x&invite_code=Z9&plan=free#top", s.strip_params), "https://example.ai/signup?plan=free#top");
  assert.equal(normalizeKey("https://www.Example.ai/a/b/?x=1#frag"), "example.ai/a/b");
});

test("only public internet URLs are allowed (rule 7)", () => {
  for (const bad of ["http://localhost/x", "http://127.0.0.1/", "http://10.1.2.3/", "http://192.168.0.1/", "http://172.20.0.1/", "http://[::1]/", "http://169.254.169.254/latest", "http://printer.local/", "file:///etc/passwd", "http://example.com:8080/", "http://user:pw@example.com/"]) {
    assert.equal(isPublicUrl(bad), false, bad);
  }
  assert.equal(isPublicUrl("https://example.com/path"), true);
});

test("keys and tokens are masked", () => {
  const out = mask("my key sk-abcdefghijklmnopqrstuvwxyz123456 and AIzaSyA1234567890abcdefghijklmnopqrstu");
  assert.doesNotMatch(out, /abcdefghijklmnopqrstuvwxyz123456|1234567890abcdefghijklmnopqrstu/);
});

test("ten events under one link become ten rows; prefix rule classifies them (D-049)", async () => {
  const xml = await fx("change-feed.xml");
  const s = (await realCfg()).settings;
  const drafts = changeFeedToDrafts(xml, s.event_prefixes);
  assert.equal(drafts.length, 10);
  assert.equal(new Set(drafts.map((d) => d.url)).size, 1);
  assert.equal(drafts.filter((d) => d.event_kind === "new_free").length, 1);
  assert.equal(drafts.filter((d) => d.event_kind === "needs_recheck").length, 7);
  assert.equal(drafts.filter((d) => d.event_kind === "unknown").length, 2);
  const cfg = await testCfg([src({ id: "chg", collector: "change_feed", url: "https://feed.example.com/changes.xml" })]);
  const r = await collectAll(cfg, fakeNet({ "https://feed.example.com/changes.xml": xml }), { now: new Date("2026-12-16T12:00:00Z"), seen: {}, groups: {}, prevStates: {} });
  assert.equal(r.items.length, 10);
  assert.equal(new Set(r.items.map((i) => i.key)).size, 10);
  assert.equal(r.summary.change_events.unknown_pct, 20);
});

test("github list parser: rows with links, no badges, no self links, trims trailing backtick", async () => {
  const d = parseMarkdownList(await fx("list.md"), "test/repo");
  assert.deepEqual(d.map((x) => x.url), ["https://console.groq.com/keys?ref=list", "https://mistral.ai/", "https://cerebras.ai/inference", "https://ai.google.dev/pricing"]);
});

test("machine lists: openrouter both prices zero only; models.dev drops paid plans and local runtimes (D-048)", async () => {
  assert.deepEqual(openRouterFree(await fx("openrouter.json")).map((d) => d.event_id), ["a/free-one:free"]);
  const s = (await realCfg()).settings;
  assert.deepEqual(modelsDevFree(await fx("models-dev.json"), s.models_dev_exclude_provider_patterns, s.models_dev_exclude_providers).map((d) => d.event_id), ["nvidia/m1"]);
});

test("full collection: second run makes no duplicates; internal links never requested; groups by provider + official URL", async () => {
  const { routes, sources } = await fixtureWorld();
  const cfg = await testCfg(sources);
  const net = fakeNet(routes, { "https://bit.ly/xyz": "https://example.ai/signup?ref=zzz" });
  const now = new Date("2026-12-16T12:00:00Z");
  const r1 = await collectAll(cfg, net, { now, seen: {}, groups: {}, prevStates: {} });
  assert.ok(r1.items.length >= 20, `got ${r1.items.length}`);
  assert.equal(new Set(r1.items.map((i) => i.key)).size, r1.items.length);
  // invite link cleaned, offer kept, key masked
  const tg = r1.items.find((i) => i.url === "https://t.me/testchan/101");
  assert.ok(tg);
  assert.ok(tg.links.includes("https://example.ai/signup?plan=free"));
  assert.equal(tg.official_key, "example.ai/signup");
  assert.doesNotMatch(tg.text, /abcdefghijklmnopqrstuvwxyz123456/);
  // post linking only internal addresses: those are dropped, the short link is expanded once
  const local = r1.items.find((i) => i.url === "https://t.me/testchan/102");
  assert.ok(local);
  assert.ok(local.links.every((l) => !/127\.0\.0\.1|192\.168/.test(l)));
  assert.equal(local.official_key, "example.ai/signup");
  assert.equal(local.group_key, tg.group_key); // same offer from two posts → one group
  assert.ok(net.calls.every((u) => !/127\.0\.0\.1|192\.168/.test(u)));
  assert.deepEqual(net.resolveCalls, ["https://bit.ly/xyz"]);
  // excluded hosts never become the official key; listing site never its own items' official page
  assert.ok(r1.items.every((i) => !i.official_key || !/^(t\.me|github\.com|x\.com|reddit\.com|youtube\.com)\b/.test(i.official_key)));
  assert.ok(r1.items.filter((i) => i.source_id === "site" && i.url.includes("list.example.com/api/")).every((i) => i.official_key === null));
  assert.ok(r1.groups[tg.group_key!]!.items.length >= 2, "grouped, not deleted");
  // second run with the same inputs → zero new items
  const r2 = await collectAll(cfg, net, { now, seen: r1.seen, groups: r1.groups, prevStates: r1.states });
  assert.equal(r2.items.length, 0);
  assert.equal(r2.summary.duplicates, r2.summary.raw_total);
});

test("a deliberately broken source does not stop the others and is logged in the status file", async () => {
  const { routes, sources } = await fixtureWorld();
  sources.push(src({ id: "broken", collector: "feed", url: "https://broken-source-test.invalid/feed.xml" }));
  routes["https://broken-source-test.invalid/feed.xml"] = new Error("getaddrinfo ENOTFOUND broken-source-test.invalid");
  const dataDir = await mkdtemp(join(tmpdir(), "radar-"));
  const out = await runRadar({ dataDir, net: fakeNet(routes), cfg: await testCfg(sources), trigger: "test", runId: null });
  assert.equal(out.run.result, "success");
  const status = JSON.parse(await readFile(join(dataDir, "state/status.json"), "utf8"));
  assert.equal(status.sources.broken.state, "failing");
  assert.equal(status.sources.broken.fail_count, 1);
  assert.match(status.sources.broken.last_error, /ENOTFOUND/);
  assert.equal(status.sources.tg.state, "ok");
  assert.ok(status.collect.raw_new >= 20);
  assert.ok((await readdir(join(dataDir, "raw"))).length === 1);
});

test("manual break run (D-052) writes nothing to the data directory and leaves the seen index alone", async () => {
  const { routes, sources } = await fixtureWorld();
  const dataDir = await mkdtemp(join(tmpdir(), "radar-"));
  const cfg = await testCfg(sources);
  await runRadar({ dataDir, net: fakeNet(routes), cfg, trigger: "test" });
  const before = await Promise.all(["state/status.json", "state/seen.json", "state/groups.json"].map((f) => readFile(join(dataDir, f), "utf8")));
  const rawBefore = await readFile(join(dataDir, "raw", (await readdir(join(dataDir, "raw")))[0]!), "utf8");
  routes["https://feed.example.com/changes.xml"] = await fx("change-feed.xml");
  const out = await runRadar({ dataDir, net: fakeNet(routes), cfg, breakSource: "tg", trigger: "test" });
  assert.equal(out.wrote, false);
  assert.equal(out.status.sources.tg!.state, "failing");
  assert.equal(out.status.sources.chg!.state, "ok");
  const after = await Promise.all(["state/status.json", "state/seen.json", "state/groups.json"].map((f) => readFile(join(dataDir, f), "utf8")));
  assert.deepEqual(after, before);
  assert.equal(await readFile(join(dataDir, "raw", (await readdir(join(dataDir, "raw")))[0]!), "utf8"), rawBefore);
});

test("anti-bot only → needs_bypass, not counted (D-047); counted once bypass exists; five failures → auto-disabled with weekly retry", async () => {
  const s = src({ id: "wall", collector: "feed", url: "https://wall.example.com/feed" });
  const net = fakeNet({ "https://wall.example.com/feed": new AntiBotError("anti-bot wall (HTTP 403)", 403) });
  const now = new Date("2026-12-16T12:00:00Z");
  const cfg = await testCfg([s]);
  const r = await collectAll(cfg, net, { now, seen: {}, groups: {}, prevStates: {} });
  assert.equal(r.states.wall!.state, "needs_bypass");
  assert.equal(r.states.wall!.fail_count, 0);
  // skipped until retry_after, then retried
  const r2 = await collectAll(cfg, net, { now: new Date("2026-12-17T12:00:00Z"), seen: {}, groups: {}, prevStates: r.states });
  assert.equal(r2.summary.sources_skipped, 1);
  // after phase 3 (bypass available) it counts as a failure
  const cfg3 = { ...cfg, settings: { ...cfg.settings, bypass_available: true } };
  const r3 = await collectAll(cfg3, net, { now, seen: {}, groups: {}, prevStates: {} });
  assert.equal(r3.states.wall!.fail_count, 1);
  // five plain failures → disabled_auto, retry after 7 days
  let prev = {};
  const bad = fakeNet({});
  for (let i = 0; i < 5; i++) prev = (await collectAll(cfg, bad, { now, seen: {}, groups: {}, prevStates: prev })).states;
  const st = (prev as Record<string, { state: string; retry_after: string }>).wall!;
  assert.equal(st.state, "disabled_auto");
  assert.equal(st.retry_after, "2026-12-23T12:00:00.000Z");
});

test("manually disabled sources are never requested (D-046)", async () => {
  const cfg = await realCfg();
  const off = cfg.sources.filter((x) => !x.enabled).map((x) => x.id).sort();
  assert.deepEqual(off, ["gh-cheahjs-free-llm-api-resources", "gh-tkkdy-free-ai-api-list"]);
  assert.ok(cfg.sources.filter((x) => !x.enabled).every((x) => /404/.test(x.disabled_reason ?? "")));
  const groups = new Set(cfg.sources.map((x) => x.group));
  assert.deepEqual([...groups].sort(), ["alef", "be", "dal", "he", "he2"]);
  assert.ok(cfg.sources.filter((x) => x.group === "be").every((x) => x.max_items === 100));
});

test("anti-bot detection: 429, challenge pages, and reddit's rate-limit 404", () => {
  assert.equal(looksLikeAntiBot(429, "", new Headers()), true);
  assert.equal(looksLikeAntiBot(403, "<title>Just a moment...</title>", new Headers()), true);
  assert.equal(looksLikeAntiBot(404, "<feed/>", new Headers({ "x-ratelimit-remaining": "0.0" })), true);
  assert.equal(looksLikeAntiBot(404, "not found", new Headers()), false);
  assert.equal(looksLikeAntiBot(500, "error", new Headers()), false);
});
