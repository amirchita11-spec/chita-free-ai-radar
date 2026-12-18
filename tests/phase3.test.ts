import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Net } from "../src/lib/net.js";
import { AntiBotError, BlockedUrlError, HttpError } from "../src/lib/net.js";
import type { SourceConfig, SourcesFile, SourceState } from "../src/lib/types.js";
import { collectAll } from "../src/collectors/index.js";
import { isPageDue, normalizePageText, pageChangeDrafts } from "../src/collectors/official.js";
import { parseRelayCards } from "../src/collectors/relay.js";
import { createLadder, createSolverRung, extractXmlFromViewer, NeedsProxyError, SOLVER_ENDPOINT, type RungFetcher } from "../src/bypass/index.js";
import { runRadar } from "../src/radar.js";

const root = new URL("../../", import.meta.url);
const realCfg = async () => JSON.parse(await readFile(new URL("config/sources.json", root), "utf8")) as SourcesFile;
async function cfgWith(sources: SourceConfig[]): Promise<SourcesFile> {
  const c = await realCfg();
  return { settings: { ...c.settings, min_domain_interval_ms: 0, source_timeout_ms: 5000, bypass_budget_ms: 60000 }, sources };
}
const src = (p: Partial<SourceConfig> & Pick<SourceConfig, "id" | "collector" | "url">): SourceConfig =>
  ({ group: "test", type: "feed", weight: 1, enabled: true, needs_bypass: false, ...p });
const RSS = (links: string[]) => `<rss><channel>${links.map((l, i) => `<item><title>Free credits offer number ${i}</title><link>https://news.example.com/p/${i}</link><description>Get it at ${l} today, free API credits for everyone</description></item>`).join("")}</channel></rss>`;

type R = string | Error;
function fakeNet(routes: Record<string, R>): Net & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async fetchText(url) {
      calls.push(url);
      const r = routes[url];
      if (r === undefined) throw new HttpError("HTTP 404", 404);
      if (r instanceof Error) throw r;
      return { status: 200, url, text: r };
    },
    async resolveFinal(url) { calls.push(url); return url; },
  };
}
function fakeRung(routes: Record<string, R>): RungFetcher & { calls: string[] } {
  const calls: string[] = [];
  let started = false;
  return {
    calls,
    get started() { return started; },
    async fetch(url) {
      calls.push(url); started = true;
      const r = routes[url];
      if (r === undefined) throw new AntiBotError("wall", 403);
      if (r instanceof Error) throw r;
      return { status: 200, url, text: r };
    },
    async close() { started = false; },
  };
}
const wall = () => new AntiBotError("anti-bot wall (HTTP 403)", 403);

test("ladder: plain → browser → solver; all closed → needs proxy; a non-wall error does not climb", async () => {
  const u = "https://walled.example.com/feed";
  const base = fakeNet({ [u]: wall() });
  // rung 2 works
  let l = createLadder(base, { browser: fakeRung({ [u]: "ok2" }), solver: fakeRung({}) }, 60000);
  let s = l.forSource(1);
  assert.equal((await s.net.fetchText(u)).text, "ok2");
  assert.equal(s.usedRung(), 2); assert.equal(s.walledAtPlain(), true);
  // rung 3 works
  const solver = fakeRung({ [u]: "ok3" });
  l = createLadder(base, { browser: fakeRung({}), solver }, 60000);
  s = l.forSource(1);
  assert.equal((await s.net.fetchText(u)).text, "ok3");
  assert.equal(s.usedRung(), 3); assert.equal(l.solverStarted, true);
  // all closed
  l = createLadder(base, { browser: fakeRung({}), solver: fakeRung({}) }, 60000);
  await assert.rejects(l.forSource(1).net.fetchText(u), NeedsProxyError);
  // plain 404 is not a wall: browser and solver are never asked
  const b2 = fakeRung({}), s2 = fakeRung({});
  l = createLadder(fakeNet({}), { browser: b2, solver: s2 }, 60000);
  await assert.rejects(l.forSource(1).net.fetchText(u), HttpError);
  assert.equal(b2.calls.length + s2.calls.length, 0);
  // starting at a remembered rung skips the plain request
  const base3 = fakeNet({ [u]: wall() });
  l = createLadder(base3, { browser: fakeRung({ [u]: "ok2" }), solver: fakeRung({}) }, 60000);
  await l.forSource(2).net.fetchText(u);
  assert.equal(base3.calls.length, 0);
});

test("D-066: a local link inside a post is rejected even while the solver is running", async () => {
  const feedUrl = "https://walled.example.com/feed";
  const locals = ["http://127.0.0.1:8191/v1", "http://localhost:8191/", "http://10.0.0.5/admin", "http://[::1]:8191/", "http://radar-solver.internal/", "http://169.254.169.254/latest/meta-data"];
  const base = fakeNet({ [feedUrl]: wall(), ...Object.fromEntries(locals.map((l) => [l, "SECRET"])) });
  const browser = fakeRung({});
  const solver = fakeRung({ [feedUrl]: RSS(locals) });
  const ladder = createLadder(base, { browser, solver }, 60000);
  const cfg = await cfgWith([src({ id: "walled", collector: "feed", url: feedUrl })]);
  const r = await collectAll(cfg, base, { now: new Date("2026-12-16T15:00:00Z"), seen: {}, groups: {}, prevStates: {}, ladder });
  assert.equal(r.states.walled!.state, "ok");
  assert.equal(r.states.walled!.rung, 3);
  assert.equal(ladder.solverStarted, true, "solver is running");
  const all = [...base.calls, ...browser.calls, ...solver.calls];
  for (const l of locals) assert.ok(!all.includes(l), `never requested: ${l}`);
  for (const it of r.items) for (const l of it.links) assert.ok(!locals.includes(l), `never stored as a link: ${l}`);
  // handing a local address to the ladder directly is refused before any rung, the solver included
  for (const l of locals) await assert.rejects(ladder.forSource(3).net.fetchText(l), BlockedUrlError);
  assert.equal(solver.calls.filter((c) => locals.includes(c)).length, 0);
});

test("D-066: the real solver rung checks the target first and only ever posts to the fixed endpoint", async () => {
  assert.equal(SOLVER_ENDPOINT, "http://127.0.0.1:8191/v1");
  const posts: { endpoint: string; body: unknown }[] = [];
  let starts = 0;
  const rung = createSolverRung({
    post: async (endpoint, body) => { posts.push({ endpoint, body }); return { status: "ok", solution: { url: "http://127.0.0.1:9000/x", status: 200, response: "<html>x</html>" } }; },
    start: async () => { starts++; }, stop: async () => {},
    refetch: async () => { throw new Error("not reached"); },
  });
  for (const l of ["http://127.0.0.1:8191/v1", "http://localhost/", "http://192.168.1.1/"]) await assert.rejects(rung.fetch(l), BlockedUrlError);
  assert.equal(posts.length, 0); assert.equal(starts, 0, "solver not even started for a local target");
  // a solver answer that lands on a local address is refused too
  await assert.rejects(rung.fetch("https://1.1.1.1/"), BlockedUrlError);
  assert.deepEqual(posts.map((p) => p.endpoint), [SOLVER_ENDPOINT]);
});

test("needs proxy is a label with a weekly retry, not a failure (SPEC §8, D-065); remembered rung is rechecked from rung 1 after 7 days", async () => {
  const u = "https://walled.example.com/feed";
  const cfg = await cfgWith([src({ id: "w", collector: "feed", url: u })]);
  const mk = () => createLadder(fakeNet({ [u]: wall() }), { browser: fakeRung({}), solver: fakeRung({}) }, 60000);
  const now = new Date("2026-12-16T15:00:00Z");
  const r = await collectAll(cfg, fakeNet({}), { now, seen: {}, groups: {}, prevStates: {}, ladder: mk() });
  const st = r.states.w!;
  assert.equal(st.state, "needs_proxy"); assert.equal(st.fail_count, 0);
  assert.equal(st.retry_after, "2026-12-23T15:00:00.000Z");
  assert.deepEqual(r.summary.bypass.needs_proxy, ["w"]);
  assert.equal(r.summary.not_read[0]!.state, "needs_proxy");
  const r2 = await collectAll(cfg, fakeNet({}), { now: new Date("2026-12-17T15:00:00Z"), seen: {}, groups: {}, prevStates: r.states, ladder: mk() });
  assert.equal(r2.summary.sources_skipped, 1);
  // remembered rung 2, checked 8 days ago → starts at rung 1 again
  const base = fakeNet({ [u]: RSS([]) });
  const prev: Record<string, SourceState> = { w: { ...st, state: "ok", retry_after: null, rung: 2, rung_checked_at: "2026-12-08T15:00:00.000Z" } };
  const r3 = await collectAll(cfg, base, { now, seen: {}, groups: {}, prevStates: prev, ladder: createLadder(base, { browser: fakeRung({}), solver: fakeRung({}) }, 60000) });
  assert.equal(r3.states.w!.rung, 1); assert.equal(base.calls[0], u);
});

test("sources only waiting for the bypass are tried at once; the 70% count uses them (D-063)", async () => {
  const a = "https://a.example.com/feed", b = "https://b.example.com/feed";
  const cfg = await cfgWith([src({ id: "a", collector: "feed", url: a }), src({ id: "b", collector: "feed", url: b })]);
  const waiting = (id: string): SourceState => ({ group: "test", type: "feed", enabled: true, state: "needs_bypass", disabled_reason: "anti-bot wall; waits for phase 3 bypass", waiting_label: null, needs_bypass: true, recent: [], rung: null, rung_checked_at: null, page_checked_on: null, skip_reason: null, last_attempt: null, last_ok: null, fail_count: 0, retry_after: "2026-12-23T15:00:00.000Z", last_error: null, last_count: 0, last_new: 0, duration_ms: 0 });
  const base = fakeNet({ [a]: wall(), [b]: wall() });
  const ladder = createLadder(base, { browser: fakeRung({ [a]: RSS([]) }), solver: fakeRung({}) }, 60000);
  const r = await collectAll(cfg, base, { now: new Date("2026-12-16T15:00:00Z"), seen: {}, groups: {}, prevStates: { a: waiting("a"), b: waiting("b") }, ladder });
  assert.equal(r.summary.bypass.needed, 2);
  assert.equal(r.summary.bypass.read, 1);
  assert.deepEqual(r.summary.bypass.by_rung, { "2": 1 });
});

test("official pages: baseline, unchanged, date-only change, real change; once a day after 05:00 Tehran (D-061)", async () => {
  const html = (body: string) => `<html><nav>menu</nav><body><h1>Pricing</h1><p>Free tier: 30 requests per minute</p>${body}<footer>© 2026</footer></body></html>`;
  const t1 = normalizePageText(html("<p>Updated Dec 15, 2026</p>"), 200000);
  const t2 = normalizePageText(html("<p>Updated Dec 16, 2026</p><p>3 minutes ago</p>"), 200000);
  assert.equal(t1, t2, "dates and clocks are ignored");
  assert.ok(!t1.includes("menu"));
  assert.deepEqual(pageChangeDrafts("p", "https://x.example.com/pricing", "x", undefined, t1), [], "first snapshot is the baseline");
  assert.deepEqual(pageChangeDrafts("p", "https://x.example.com/pricing", "x", t1, t2), []);
  const t3 = normalizePageText(html("<p>New: free tier now 60 requests per minute</p>"), 200000);
  const d = pageChangeDrafts("p", "https://x.example.com/pricing", "x", t1, t3);
  assert.equal(d.length, 1);
  assert.ok(d[0]!.text.includes("Added:\nNew: free tier now 60 requests per minute"));
  assert.deepEqual(d[0]!.flags, ["page_changed"]);
  // due: 01:00 UTC = 04:30 Tehran → not yet; 01:31 UTC = 05:01 Tehran → due; same Tehran day again → not due
  assert.equal(isPageDue(null, new Date("2026-12-16T01:00:00Z"), 5), false);
  assert.equal(isPageDue(null, new Date("2026-12-16T01:31:00Z"), 5), true);
  assert.equal(isPageDue("2026-12-16", new Date("2026-12-16T15:00:00Z"), 5), false);
  assert.equal(isPageDue("2026-12-16", new Date("2026-12-16T21:00:00Z"), 5), false, "00:30 Tehran next day, before 05:00");
  assert.equal(isPageDue("2026-12-16", new Date("2026-12-17T02:00:00Z"), 5), true);
});

test("official page end to end: snapshot stored in state/pages, change becomes one flagged lead", async () => {
  const u = "https://x.example.com/pricing";
  const cfg = await cfgWith([src({ id: "vav-x", group: "vav", type: "official_page", collector: "official_page", url: u, provider: "x.example.com" })]);
  const dataDir = await mkdtemp(join(tmpdir(), "radar3-"));
  const page = (n: number) => `<html><body><h1>Pricing</h1><p>The free tier gives ${n} requests per minute to every account</p></body></html>`;
  let n = 30;
  const net: Net = { async fetchText(url) { return { status: 200, url, text: page(n) }; }, async resolveFinal(x) { return x; } };
  const day1 = new Date("2026-12-16T02:00:00Z"), day2 = new Date("2026-12-17T02:00:00Z");
  await runRadar({ dataDir, net, cfg, now: () => day1, trigger: "test" });
  const snap = await readFile(join(dataDir, "state", "pages", "vav-x.txt"), "utf8");
  assert.ok(snap.includes("30 requests"));
  const again = await runRadar({ dataDir, net, cfg, now: () => new Date("2026-12-16T05:00:00Z"), trigger: "test" });
  assert.equal(again.status.collect!.sources_skipped, 1, "not due twice on the same Tehran day");
  n = 60;
  const out = await runRadar({ dataDir, net, cfg, now: () => day2, trigger: "test" });
  assert.equal(out.status.collect!.raw_new, 1);
  const raw = (await readFile(join(dataDir, "raw", "2026-12-17.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(raw[0].flags, ["page_changed"]);
  assert.ok((await readFile(join(dataDir, "state", "pages", "vav-x.txt"), "utf8")).includes("60 requests"));
});

test("group ج: relay directory cards parsed; every item flagged relay_hub; login-only site disabled with no request (D-064)", async () => {
  const html = await readFile(new URL("tests/fixtures/phase3/relay-cards.html", root), "utf8");
  const cards = parseRelayCards(html, "https://mozhenzhen.com/free-relays", 100);
  assert.equal(cards.length, 3);
  assert.match(cards[0]!.url, /^https:\/\/mozhenzhen\.com\/free-relays\/\d+$/);
  assert.ok(cards.every((c) => c.links.length === 1 && c.links[0]!.startsWith("https://")));
  const real = await realCfg();
  const jim = real.sources.filter((x) => x.group === "jim" && !x.trial); // phase 3 set; step 2 trial sources are tested in step2.test
  assert.equal(jim.length, 7);
  assert.ok(jim.every((x) => x.relay_hub));
  const ldoh = jim.find((x) => x.id === "jim-ldoh")!;
  assert.equal(ldoh.enabled, false); assert.match(ldoh.disabled_reason ?? "", /login only/);
  const net = fakeNet({ "https://mozhenzhen.com/free-relays": html });
  const cfg = await cfgWith(jim.filter((x) => x.id === "jim-mozhenzhen" || x.id === "jim-ldoh"));
  const r = await collectAll(cfg, net, { now: new Date("2026-12-16T15:00:00Z"), seen: {}, groups: {}, prevStates: {} });
  assert.ok(!net.calls.some((c) => c.includes("ldoh")), "login-only site never requested");
  assert.ok(r.items.length === 3 && r.items.every((i) => i.flags.includes("relay_hub")));
  const vav = real.sources.filter((x) => x.group === "vav" && !x.trial);
  assert.equal(vav.length, 21);
  assert.ok(vav.some((x) => x.url === "https://console.groq.com/docs/changelog"));
});

test("a feed answered with an HTML page counts as a wall and climbs; Chrome's XML viewer is unwrapped", async () => {
  const u = "https://walled.example.com/feed";
  const feedOpts = { headers: { accept: "application/rss+xml, text/xml" } };
  const browser = fakeRung({ [u]: "<html><body>blocked</body></html>" });
  const solver = fakeRung({ [u]: RSS([]) });
  const l = createLadder(fakeNet({ [u]: wall() }), { browser, solver }, 60000);
  const s = l.forSource(1);
  await s.net.fetchText(u, feedOpts);
  assert.equal(s.usedRung(), 3);
  // all rungs answer HTML → needs proxy, never an "ok" with zero items
  const l2 = createLadder(fakeNet({ [u]: "<html>blocked</html>" }), { browser: fakeRung({ [u]: "<html>x</html>" }), solver: fakeRung({ [u]: "<html>y</html>" }) }, 60000);
  await assert.rejects(l2.forSource(1).net.fetchText(u, feedOpts), NeedsProxyError);
  const viewer = `<html><body><div id="webkit-xml-viewer-source-xml"><rss version="2.0"><channel><item><title>a</title></item></channel></rss></div><div class="header">This XML file does not appear</div></body></html>`;
  assert.match(extractXmlFromViewer(viewer) ?? "", /^<rss/);
  assert.equal(extractXmlFromViewer("<html>no</html>"), null);
});

test("Reddit-style needs-proxy source is kept out of the 70% denominator but still labelled and retried weekly (D-069)", async () => {
  const a = "https://a.example.com/feed", r = "https://reddit.example.com/feed";
  const cfg = await cfgWith([src({ id: "a", collector: "feed", url: a }), src({ id: "rd", collector: "feed", url: r, exclude_from_bypass_ratio: true })]);
  const base = fakeNet({ [a]: wall(), [r]: wall() });
  const ladder = createLadder(base, { browser: fakeRung({ [a]: RSS([]) }), solver: fakeRung({}) }, 60000);
  const out = await collectAll(cfg, base, { now: new Date("2026-12-16T15:00:00Z"), seen: {}, groups: {}, prevStates: {}, ladder });
  assert.equal(out.summary.bypass.needed, 1);
  assert.equal(out.summary.bypass.read, 1);
  assert.deepEqual(out.summary.bypass.excluded, ["rd"]);
  assert.equal(out.states.rd!.state, "needs_proxy");
  assert.equal(out.states.rd!.retry_after, "2026-12-23T15:00:00.000Z");
  const real = await realCfg();
  assert.ok(real.sources.filter((x) => x.id.startsWith("feed-reddit-")).every((x) => x.exclude_from_bypass_ratio));
});
