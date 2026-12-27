// س-۱۳۴ (step 3a; answers 92 and 95): official company feeds, official Bluesky accounts, unofficial bridges.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { Net } from "../src/lib/net.js";
import { AntiBotError, HttpError } from "../src/lib/net.js";
import type { SourceConfig, SourcesFile, SourceState } from "../src/lib/types.js";
import { collectAll, pacedPause } from "../src/collectors/index.js";
import { bskyFeedToDrafts, bskyFeedUrl } from "../src/collectors/bsky.js";
import { BRIDGE_FLAG, BRIDGE_GATE_FA, BRIDGE_ID, BRIDGE_LIST_URL, bridgeGateMissing, bridgeNames, bridgeSources, isSilent, judgeBridgeRead, loadBridgeList, newestPost, suspiciousLink, unconfirmedBridges, type BridgeList } from "../src/bridge.js";
import { gateMissing } from "../src/ai/depth.js";
import { kindOf } from "../src/ai/queue.js";
import { pickHot } from "../src/hot.js";
import { seal } from "../src/lib/vault.js";
import { leaksSensitive, parseSensitive, type Sensitive } from "../src/lib/sensitive.js";
import { scanDir } from "../src/leakcheck.js";
import type { Candidate } from "../src/ai/types.js";

const root = new URL("../../", import.meta.url);
const realCfg = async () => JSON.parse(await readFile(new URL("config/sources.json", root), "utf8")) as SourcesFile;
async function cfgWith(sources: SourceConfig[]): Promise<SourcesFile> {
  const c = await realCfg();
  return { settings: { ...c.settings, min_domain_interval_ms: 0, source_timeout_ms: 5000 }, sources };
}
const src = (p: Partial<SourceConfig> & Pick<SourceConfig, "id" | "collector" | "url">): SourceConfig =>
  ({ group: "vav", type: "feed", weight: 1, enabled: true, needs_bypass: false, schedule: "hourly", ...p });
type R = string | Error;
function fakeNet(routes: Record<string, R>): Net & { calls: string[]; opts: Record<string, unknown>[] } {
  const calls: string[] = []; const opts: Record<string, unknown>[] = [];
  return {
    calls, opts,
    async fetchText(url, o) {
      calls.push(url); opts.push({ ...(o ?? {}) });
      const r = routes[url];
      if (r === undefined) throw new HttpError("HTTP 404", 404);
      if (r instanceof Error) throw r;
      return { status: 200, url, text: r };
    },
    async resolveFinal(url) { return url; },
  };
}
const NOW = new Date("2026-12-26T00:00:00Z");
const RSS = (n: number, host = "news.example.com", date = "Fri, 25 Dec 2026 10:00:00 GMT") => `<rss><channel>${Array.from({ length: n }, (_, i) => `<item><title>Item ${i} free credits</title><link>https://${host}/p/${i}</link><pubDate>${date}</pubDate><description>Free API credits number ${i} for everyone</description></item>`).join("")}</channel></rss>`;
const okState = (p: Partial<SourceState> = {}): SourceState => ({ group: "vav", type: "feed", enabled: true, state: "ok", disabled_reason: null, waiting_label: null, needs_bypass: false, recent: [], rung: null, rung_checked_at: null, page_checked_on: null, skip_reason: null, last_attempt: null, last_ok: "2026-12-25T00:00:00.000Z", fail_count: 0, retry_after: null, last_error: null, last_count: 0, last_new: 0, duration_ms: 0, ...p });

// ---------- Bluesky ----------
const BSKY = JSON.stringify({ feed: [
  { post: { uri: "at://did:plc:abc/app.bsky.feed.post/3kown1", author: { did: "did:plc:abc", handle: "acme.example" }, indexedAt: "2026-12-25T10:00:00Z",
    record: { text: "Free tier for Workers AI https://acme.example/free", createdAt: "2026-12-25T09:59:00Z", facets: [{ features: [{ $type: "app.bsky.richtext.facet#link", uri: "https://acme.example/free-tier" }] }], embed: { external: { uri: "https://acme.example/blog/free" } } } } },
  { post: { uri: "at://did:plc:zzz/app.bsky.feed.post/3krepost", author: { did: "did:plc:zzz", handle: "other.example" }, record: { text: "someone else", createdAt: "2026-12-25T08:00:00Z" } }, reason: { $type: "app.bsky.feed.defs#reasonRepost" } },
] });

test("S-134: Bluesky author feed → the account's own posts with their links; reposts dropped", () => {
  const d = bskyFeedToDrafts(BSKY);
  assert.equal(d.length, 1);
  assert.equal(d[0]!.url, "https://bsky.app/profile/acme.example/post/3kown1");
  assert.equal(d[0]!.published_at, "2026-12-25T09:59:00.000Z");
  assert.deepEqual(new Set(d[0]!.links), new Set(["https://acme.example/free-tier", "https://acme.example/blog/free", "https://acme.example/free"]));
  assert.throws(() => bskyFeedToDrafts("{}"), /not a Bluesky author feed/);
  assert.equal(bskyFeedUrl("acme.example"), "https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=acme.example&limit=30&filter=posts_no_replies");
  assert.equal(kindOf("bsky_feed", "vav"), "official");
  assert.equal(kindOf("bsky_feed", "he"), "channel");
});

// ---------- config ----------
test("S-134: official feeds and the two official Bluesky accounts are in config, labelled, paced and hourly; no bridge in the public file", async () => {
  const cfg = await realCfg();
  const off = cfg.sources.filter((s) => s.official_feed);
  assert.ok(off.length >= 20, `official ${off.length}`);
  for (const s of off) {
    assert.equal(s.group, "vav", s.id); assert.equal(s.paced, true, s.id); assert.equal(s.schedule, "hourly", s.id); assert.equal(s.enabled, true, s.id);
    assert.equal((s as unknown as { label_fa?: string }).label_fa, "منبع رسمی", s.id);
    assert.equal(s.max_bytes, 500000, s.id); assert.ok(s.provider, s.id); assert.ok(s.trial && /^2026-12-\d\d$/.test(s.trial_since ?? "") && s.trial_since! >= "2026-12-26", s.id);
    assert.ok(/^https:\/\//.test(s.url), s.id);
  }
  const bsky = off.filter((s) => s.collector === "bsky_feed");
  assert.deepEqual(bsky.map((s) => s.id).sort(), ["off-bsky-cloudflare", "off-bsky-github"]);
  for (const s of bsky) assert.match(s.url, /^https:\/\/public\.api\.bsky\.app\/xrpc\/app\.bsky\.feed\.getAuthorFeed\?actor=/);
  assert.deepEqual(cfg.settings.paced, { min_pause_ms: 2000, max_pause_ms: 9000, daily_cap: 1500 });
  assert.ok(!cfg.sources.some((s) => s.bridge || BRIDGE_ID.test(s.id)), "bridges never in the public source file");
  // about 25 paced sources a run, 24 runs a day stay far under the daily cap
  assert.ok((off.length + 5) * 24 < 1500);
});

test("S-134: paced sources never join the 15-minute hot list", () => {
  const a = src({ id: "a", collector: "feed", url: "https://a.example/rss", paced: true });
  const b = src({ id: "b", collector: "feed", url: "https://b.example/rss" });
  assert.deepEqual(pickHot([a, b], { a: { free: 9 }, b: { free: 1 } }, {}, new Set()), ["b"]);
});

// ---------- paced pass ----------
test("S-134: uneven pause inside 2-9 s", () => {
  assert.equal(pacedPause(2000, 9000, () => 0), 2000);
  assert.equal(pacedPause(2000, 9000, () => 1), 9000);
  for (let i = 0; i < 50; i++) { const p = pacedPause(2000, 9000); assert.ok(p >= 2000 && p <= 9000); }
});

test("S-134: paced sources are read one after another with a pause between requests; requests counted per Tehran day", async () => {
  const a = src({ id: "off-a", collector: "feed", url: "https://a.example/rss", paced: true, official_feed: true });
  const b = src({ id: "off-b", collector: "feed", url: "https://b.example/rss", paced: true, official_feed: true });
  const c = src({ id: "plain", group: "he", collector: "feed", url: "https://c.example/rss" });
  const net = fakeNet({ [a.url]: RSS(2), [b.url]: RSS(1, "b.example"), [c.url]: RSS(1, "c.example") });
  const waits: number[] = [];
  const r = await collectAll(await cfgWith([a, b, c]), net, { now: NOW, seen: {}, groups: {}, prevStates: { "off-a": okState({ day_requests: { date: "2026-12-26", n: 10 } }) }, sleep: async (ms) => { waits.push(ms); }, random: () => 0.5 });
  assert.deepEqual(waits, [5500], "one pause between the two paced requests, none before the first");
  assert.equal(r.states["off-a"]!.day_requests!.n, 11);
  assert.equal(r.states["off-b"]!.day_requests!.n, 1);
  assert.equal(r.summary.paced!.requests_today, 12);
  assert.equal(r.summary.paced!.read, 2);
  assert.equal(r.summary.paced!.stopped, null);
  assert.equal(r.states.plain!.day_requests, undefined);
});

test("S-134: the paced pass stops at the first 429 and at the first challenge page; the rest is skipped and the stop is kept", async () => {
  for (const [err, why] of [[new AntiBotError("anti-bot wall (HTTP 429)", 429), "429"], [new AntiBotError("anti-bot wall (HTTP 403)", 403), "challenge"]] as const) {
    const a = src({ id: "off-a", collector: "feed", url: "https://a.example/rss", paced: true });
    const b = src({ id: "off-b", collector: "feed", url: "https://b.example/rss", paced: true });
    const net = fakeNet({ [a.url]: err, [b.url]: RSS(1) });
    const r = await collectAll(await cfgWith([a, b]), net, { now: NOW, seen: {}, groups: {}, prevStates: {}, sleep: async () => {} });
    assert.deepEqual(net.calls, [a.url], `${why}: nothing after the first wall`);
    assert.deepEqual(r.summary.paced!.stopped, { source_id: "off-a", reason: why, at: NOW.toISOString() });
    assert.match(r.states["off-b"]!.skip_reason ?? "", new RegExp(`stopped at the first ${why}`));
    assert.equal(r.summary.paced!.skipped, 1);
  }
});

test("S-134: the daily cap of 1500 paced requests is kept across runs", async () => {
  const a = src({ id: "off-a", collector: "feed", url: "https://a.example/rss", paced: true });
  const net = fakeNet({ [a.url]: RSS(1) });
  const r = await collectAll(await cfgWith([a]), net, { now: NOW, seen: {}, groups: {}, prevStates: { "off-a": okState({ day_requests: { date: "2026-12-26", n: 1500 } }) }, sleep: async () => {} });
  assert.equal(net.calls.length, 0);
  assert.equal(r.summary.paced!.stopped!.reason, "daily_cap");
  // a new Tehran day starts the count again
  const r2 = await collectAll(await cfgWith([a]), net, { now: NOW, seen: {}, groups: {}, prevStates: { "off-a": okState({ day_requests: { date: "2026-12-25", n: 1500 } }) }, sleep: async () => {} });
  assert.equal(net.calls.length, 1); assert.equal(r2.states["off-a"]!.day_requests!.n, 1);
});

test("S-134: a big official feed is cut at max_bytes (newest first) instead of failing; paced sources never use the browser ladder", async () => {
  const a = src({ id: "off-a", collector: "feed", url: "https://a.example/rss", paced: true, max_bytes: 500000, truncate_ok: true });
  const net = fakeNet({ [a.url]: RSS(1) });
  await collectAll(await cfgWith([a]), net, { now: NOW, seen: {}, groups: {}, prevStates: {}, sleep: async () => {} });
  assert.equal(net.opts[0]!.truncate, true); assert.equal(net.opts[0]!.maxBytes, 500000);
  const cfg = await realCfg();
  assert.ok(cfg.sources.filter((s) => s.truncate_ok).every((s) => s.official_feed && s.max_bytes === 500000));
});

test("S-134: first read of an official feed is a baseline only (old entries never reach the AI queue)", async () => {
  const a = src({ id: "off-a", collector: "feed", url: "https://a.example/rss", paced: true, official_feed: true, trial: true });
  const net = fakeNet({ [a.url]: RSS(3, "a.example", new Date(NOW.getTime() - 3_600_000).toUTCString()) });
  const r = await collectAll(await cfgWith([a]), net, { now: NOW, seen: {}, groups: {}, prevStates: {}, sleep: async () => {} });
  assert.equal(r.items.length, 0); assert.equal(r.summary.baseline_held, 3);
});

// ---------- bridges ----------
const BR = { brand: ["acmeai"], official_hosts: ["acmeai.com", "acme.chat"] };
const bridgeSrc = (p: Partial<SourceConfig> = {}): SourceConfig => src({ id: "ub-01", group: "he", collector: "feed", url: "https://bridge-host.example/@acme.rss", paced: true, sensitive: true, lead_only: true, trial: true, bridge: BR, ...p });

test("S-134: suspicious links: look-alike brand host, punycode, bare IP; the company's own hosts and ordinary sites are fine", () => {
  assert.equal(suspiciousLink("https://acmeai-free-credits.xyz/claim", BR), true);
  assert.equal(suspiciousLink("https://xn--acmai-abc.com/", BR), true);
  assert.equal(suspiciousLink("http://203.0.113.9/login", BR), true);
  assert.equal(suspiciousLink("https://platform.acmeai.com/keys", BR), false);
  assert.equal(suspiciousLink("https://acme.chat/", BR), false);
  assert.equal(suspiciousLink("https://x.com/acmeai/status/1", BR), false);
  assert.equal(suspiciousLink("https://www.youtube.com/watch?v=1", BR), false);
  // cut or sentence-ended links from a bridge are not judged as look-alikes
  assert.equal(suspiciousLink("https://www.", BR), false);
  assert.equal(suspiciousLink("https://acm…", BR), false);
  assert.equal(suspiciousLink("https://AcmeAI.com,", BR), false);
  assert.equal(suspiciousLink("https://acmeai-gift.top/now.", BR), true);
});

test("S-134: 14 days without a post switches a bridge off; newest post is kept across reads", () => {
  assert.equal(newestPost([{ url: "u", title: "", text: "", links: [], published_at: "2026-12-01T00:00:00Z" }], "2026-12-10T00:00:00Z"), "2026-12-10T00:00:00.000Z");
  assert.equal(isSilent("2026-12-11T00:00:00Z", NOW), true);
  assert.equal(isSilent("2026-12-13T00:00:00Z", NOW), false);
  const st = okState();
  const j = judgeBridgeRead(bridgeSrc(), st, [{ url: "u", title: "t", text: "x", links: [], published_at: "2026-12-01T00:00:00Z" }], NOW);
  assert.equal(j.off, "silent_14d"); assert.equal(j.drafts.length, 0);
  const k = judgeBridgeRead(bridgeSrc(), okState(), [{ url: "u", title: "t", text: "x", links: ["https://acmeai.com/free"], published_at: "2026-12-25T00:00:00Z" }], NOW);
  assert.equal(k.off, null); assert.ok(k.drafts[0]!.flags!.includes(BRIDGE_FLAG));
});

test("S-134: a bridge post with a suspicious link switches the bridge off at once, its posts dropped; it stays off in later runs", async () => {
  const b = bridgeSrc();
  const xml = `<rss><channel><item><title>New free plan</title><link>https://bridge-host.example/@acme/1</link><pubDate>Fri, 25 Dec 2026 10:00:00 GMT</pubDate><description>Claim at https://acmeai-gift.top/now</description></item></channel></rss>`;
  const net = fakeNet({ [b.url]: xml });
  const r = await collectAll(await cfgWith([b]), net, { now: NOW, seen: {}, groups: {}, prevStates: { "ub-01": okState({ group: "he" }) }, sleep: async () => {} });
  assert.equal(r.items.length, 0);
  assert.deepEqual(r.states["ub-01"]!.bridge_off, { code: "suspicious_link", at: NOW.toISOString() });
  assert.equal(r.states["ub-01"]!.state, "disabled_auto");
  assert.deepEqual(r.summary.bridges, { total: 1, active: 0, off: [{ id: "ub-01", code: "suspicious_link", at: NOW.toISOString() }], new_off: [{ id: "ub-01", code: "suspicious_link", at: NOW.toISOString() }] });
  const later = new Date(NOW.getTime() + 3_600_000);
  const r2 = await collectAll(await cfgWith([b]), net, { now: later, seen: {}, groups: {}, prevStates: r.states, sleep: async () => {} });
  assert.equal(net.calls.length, 1, "never read again");
  assert.equal(r2.summary.bridges!.new_off.length, 0); assert.equal(r2.summary.bridges!.off.length, 1);
});

test("S-134: bridge posts are early warnings only: opaque address, flagged, names scrubbed, never a public card link", async () => {
  const b = bridgeSrc();
  const xml = `<rss><channel><item><title>AcmeAI: free API credits via bridge-host</title><link>https://bridge-host.example/@acme/7</link><pubDate>Fri, 25 Dec 2026 22:00:00 GMT</pubDate><description>Free credits https://acmeai.com/free mirrored by bridge-host</description></item></channel></rss>`;
  const net = fakeNet({ [b.url]: xml });
  const sens: Sensitive = { sources: [], avoid: [], names: ["bridge-host"] };
  const r = await collectAll(await cfgWith([b]), net, { now: NOW, seen: {}, groups: {}, prevStates: { "ub-01": okState({ group: "he" }) }, sensitive: sens, sleep: async () => {} });
  assert.equal(r.items.length, 1);
  const it = r.items[0]!;
  assert.match(it.url, /^https:\/\/lead\.invalid\//);
  assert.ok(it.flags.includes(BRIDGE_FLAG));
  assert.ok(!leaksSensitive(JSON.stringify(r.items), sens) && !leaksSensitive(JSON.stringify(r.states), sens) && !leaksSensitive(JSON.stringify(r.summary), sens));
  assert.equal(r.states["ub-01"]!.url_hash, undefined, "no address hash of a bridge in public status");
});

test("S-134: a Bluesky bridge post leaves no bridge name anywhere stored (items, keys, groups, states, summary)", async () => {
  const b = bridgeSrc({ collector: "bsky_feed", type: "bsky_account", url: bskyFeedUrl("acme.mirror.example") });
  const feed = JSON.stringify({ feed: [{ post: { uri: "at://did:plc:m/app.bsky.feed.post/3kb1", author: { did: "did:plc:m", handle: "acme.mirror.example" }, record: { text: "Free credits for everyone https://acmeai.com/free (via acme.mirror.example)", createdAt: "2026-12-25T22:00:00Z" } } },
    { post: { uri: "at://did:plc:m/app.bsky.feed.post/3kb2", author: { did: "did:plc:m", handle: "acme.mirror.example" }, record: { text: "see https://bsky.app/profile/acme.mirror.example/post/3kb1", createdAt: "2026-12-25T22:05:00Z" } } }] });
  const net = fakeNet({ [b.url]: feed });
  const sens: Sensitive = { sources: [], avoid: [], names: ["acme.mirror.example", "mirror.example"] };
  const r = await collectAll(await cfgWith([b]), net, { now: NOW, seen: {}, groups: {}, prevStates: { "ub-01": okState({ group: "he" }) }, sensitive: sens, sleep: async () => {} });
  assert.equal(r.items.length, 2);
  for (const part of [r.items, r.groups, r.states, r.summary, r.seen]) assert.ok(!leaksSensitive(JSON.stringify(part), sens), "a bridge name leaked");
  assert.equal(r.items[0]!.official_key, "acmeai.com/free");
  assert.equal(r.items[1]!.official_key, null);
});

test("S-134: a card only bridges reported needs an official read; a bridge whose claim the official side did not confirm is named", () => {
  const card = (p: Partial<Candidate>) => ({ provider: "AcmeAI", official_url: "https://acmeai.com/free", what_you_get_fa: "x", evidence: { what_you_get_fa: "x" }, sources: ["ub-01"], ...p }) as unknown as Candidate;
  assert.deepEqual(bridgeGateMissing(card({})), [BRIDGE_GATE_FA]);
  assert.ok(gateMissing(card({})).includes(BRIDGE_GATE_FA));
  assert.deepEqual(bridgeGateMissing(card({ official_read_at: "2026-12-25T00:00:00Z" })), []);
  assert.deepEqual(bridgeGateMissing(card({ sources: ["ub-01", "be-perq-feed"] })), [], "another source saw it too");
  const offers = [{ card: card({ deep_at: "2026-12-25T00:00:00Z" }) }, { card: card({ sources: ["ub-02"] }) }, { card: card({ sources: ["ub-03"], deep_at: "2026-12-25T00:00:00Z", official_read_at: "2026-12-25T00:00:00Z" }) }];
  assert.deepEqual(unconfirmedBridges(offers, gateMissing), ["ub-01"]);
});

test("S-134: the sealed bridge list opens only with the secret's vault key; ids must be opaque", async () => {
  const secret = JSON.stringify({ vault_key: "test-vault-key-0123456789" });
  const list: BridgeList = { at: "2026-12-26T00:00:00Z", bridges: [{ id: "ub-01", company: "AcmeAI", provider: "acmeai.com", collector: "bsky_feed", url: bskyFeedUrl("acme.mirror.example"), names: ["acme.mirror.example", "mirror.example", "abc"], brand: ["acmeai"], official_hosts: ["acmeai.com"] }] };
  const dir = await mkdtemp(join(tmpdir(), "s134-"));
  const f = join(dir, "bridges.enc");
  await writeFile(f, seal(list, secret) + "\n");
  const back = await loadBridgeList(secret, f);
  assert.equal(back!.bridges[0]!.company, "AcmeAI");
  assert.equal(await loadBridgeList(undefined, f), null);
  assert.equal(await loadBridgeList("{}", f), null);
  assert.deepEqual(bridgeNames(back), ["acme.mirror.example", "mirror.example"], "names under 4 characters are ignored");
  const s = bridgeSources(back)[0]!;
  assert.equal(s.id, "ub-01"); assert.ok(s.sensitive && s.lead_only && s.paced && s.low_trust); assert.equal(s.type, "bsky_account");
  assert.throws(() => bridgeSources({ ...list, bridges: [{ ...list.bridges[0]!, id: "acme-bridge" }] }), /opaque/);
  assert.ok(!(await readFile(f, "utf8")).includes("mirror"), "nothing readable in the sealed file");
});

// ---------- leak guard ----------
async function repoTextFiles(): Promise<string[]> {
  const base = fileURLToPath(root);
  const out: string[] = [];
  const walk = async (d: string): Promise<void> => {
    for (const n of await readdir(d)) {
      if ([".git", "node_modules", "dist"].includes(n)) continue;
      const p = join(d, n);
      if ((await stat(p)).isDirectory()) { await walk(p); continue; }
      if (/\.(?:enc|bundle|zip|png|jpe?g|gif|webp|ico|xlsx)$/i.test(n)) continue;
      out.push(relative(base, p));
    }
  };
  await walk(base);
  return out;
}

test("S-134 leak guard: the data-branch check catches a bridge name; the public repository holds no bridge name (real list when the secret is there)", async () => {
  const fake: Sensitive = { sources: [], avoid: [], names: ["acme.mirror.example"] };
  const dir = await mkdtemp(join(tmpdir(), "s134-leak-"));
  await writeFile(join(dir, "status.json"), JSON.stringify({ note: "read from acme.mirror.example" }));
  await writeFile(join(dir, "ok.json"), JSON.stringify({ note: "ub-01 off" }));
  const r = await scanDir(dir, fake);
  assert.deepEqual(r.hits, ["status.json"]);
  const real = await loadBridgeList(process.env.RADAR_SENSITIVE, BRIDGE_LIST_URL).catch(() => null);
  if (!real) { console.log("bridge list not opened (no secret here): the real-name check runs in CI"); return; }
  const names: Sensitive = { ...parseSensitive(undefined), names: bridgeNames(real) };
  assert.ok(names.names.length >= 5);
  for (const f of await repoTextFiles()) assert.ok(!leaksSensitive(await readFile(join(fileURLToPath(root), f), "utf8"), names), `${f} holds a bridge name`);
  // count comes from the sealed list itself (S-142): ids unique and numbered ub-01..ub-N with no gap, so adding a bridge never breaks this check
  const ids = real.bridges.map((b) => b.id).sort();
  assert.ok(ids.length >= 1);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(ids, ids.map((_, i) => `ub-${String(i + 1).padStart(2, "0")}`));
  assert.ok(real.bridges.every((b) => BRIDGE_ID.test(b.id)));
});
