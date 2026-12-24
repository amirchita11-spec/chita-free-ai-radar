import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { postToDraft, readArctic, resetArcticPacing, arcticStats } from "../src/collectors/arctic.js";
import { HttpError, type Net } from "../src/lib/net.js";
import { kindOf, prepareBacklog, updateQueue } from "../src/ai/queue.js";
import { isLeadOnlyLink, routeCards } from "../src/radar.js";
import { OfferIndex } from "../src/ai/offers.js";
import { urlHash } from "../src/collectors/index.js";
import type { AiItem, Candidate } from "../src/ai/types.js";
import type { SourceConfig, SourcesFile } from "../src/lib/types.js";

const root = new URL("../../", import.meta.url);
const SRC: SourceConfig = { id: "reddit-arctic-x", group: "he", type: "feed", collector: "arctic_shift", url: "https://arctic-shift.photon-reddit.com/api/posts/search?subreddit=LocalLLaMA", weight: 1, enabled: true, needs_bypass: false, schedule: "daily", lead_only: true };
const post = (i: number, t = 1797530840 - i * 600) => ({ id: `p${i}`, title: `post ${i}`, selftext: "free credits", url: i % 2 ? "https://example.org/offer" : `https://www.reddit.com/r/LocalLLaMA/comments/p${i}/`, created_utc: t, subreddit: "LocalLLaMA" });
function fakeNet(pages: (unknown[] | number)[], seen: string[]): Net {
  let k = 0;
  return {
    fetchText: async (url) => {
      seen.push(url);
      const p = pages[k++];
      if (typeof p === "number") throw new HttpError(`HTTP ${p}`, p);
      return { status: 200, url, text: JSON.stringify({ data: p ?? [], error: null }) };
    },
    resolveFinal: async (u) => u,
  };
}

test("S-113: config — two Arctic Shift sources (lead only, weight 1, daily, ≤2 requests, ≥5 s) and the three alternate official addresses", async () => {
  const cfg = JSON.parse(await readFile(new URL("config/sources.json", root), "utf8")) as SourcesFile;
  const by = new Map(cfg.sources.map((s) => [s.id, s]));
  for (const id of ["reddit-arctic-localllama", "reddit-arctic-singularity"]) {
    const s = by.get(id)!;
    assert.equal(s.collector, "arctic_shift"); assert.equal(s.weight, 1); assert.equal(s.lead_only, true); assert.equal(s.schedule, "daily");
    assert.ok((s.max_requests ?? 2) <= 2); assert.ok((s.pause_ms ?? 5000) >= 5000);
    assert.equal(kindOf(s.collector, s.group), "channel"); // 7-day rule by post date applies
  }
  assert.equal(by.get("vav-stepfun")!.url, "https://platform.stepfun.ai/docs/en/guides/pricing/details");
  assert.equal(by.get("vav-amd-ai-developer-program")!.url, "https://developer.amd.com/ai-developer-program/");
  assert.equal(by.get("vav-v0-vercel")!.url, "https://v0.app/docs/pricing");
  assert.equal(by.get("he-v0-community")!.lead_only, true);
  assert.equal(by.get("vav-amd-rocm-blog")!.url, "https://rocm.blogs.amd.com/blog/atom.xml");
  // the old Reddit feeds are unchanged (still waiting for a proxy, weekly test)
  assert.equal(by.get("feed-reddit-localllama")!.url, "https://reddit.com/r/LocalLLaMA/new/.rss");
});

test("S-113: Arctic Shift — at most 2 requests, every request ≥ pause apart, permalink as the item address, archive-lag flag", async () => {
  resetArcticPacing();
  const waits: number[] = [];
  const seen: string[] = [];
  const page1 = Array.from({ length: 100 }, (_, i) => post(i));
  const d = await readArctic(SRC, fakeNet([page1, [post(100)], [post(200)]], seen), { pauseMs: 5000, sleep: async (ms) => { waits.push(ms); } });
  assert.equal(seen.length, 2);
  assert.ok(waits.length >= 1 && waits.every((w) => w > 4000));
  assert.match(seen[1]!, /before=\d+/);
  assert.equal(d.length, 101);
  assert.equal(d[0]!.url, "https://www.reddit.com/r/LocalLLaMA/comments/p0/");
  assert.deepEqual(d[1]!.links, ["https://example.org/offer"]); // the outside link, never the Reddit one
  assert.deepEqual(d[0]!.links, []);
  assert.deepEqual(d[0]!.flags, ["archive_lag"]);
  assert.equal(d[0]!.published_at, new Date(1797530840 * 1000).toISOString());
  assert.deepEqual(arcticStats.get(SRC.id), { requests: 2, rate_limited: 0, posts: 101 });
});

test("S-113: Arctic Shift — a 429 stops the read with what it has and is counted; nothing more is asked", async () => {
  resetArcticPacing();
  const seen: string[] = [];
  const d = await readArctic(SRC, fakeNet([Array.from({ length: 100 }, (_, i) => post(i)), 429, [post(300)]], seen), { pauseMs: 0, sleep: async () => {} });
  assert.equal(d.length, 100); assert.equal(seen.length, 2);
  assert.deepEqual(arcticStats.get(SRC.id), { requests: 2, rate_limited: 1, posts: 100 });
  resetArcticPacing();
  const seen2: string[] = [];
  assert.deepEqual(await readArctic(SRC, fakeNet([429], seen2), { pauseMs: 0, sleep: async () => {} }), []);
  assert.equal(seen2.length, 1);
});

test("S-113: Arctic Shift — only its own host, a valid subreddit, and deleted posts carry no body", async () => {
  await assert.rejects(readArctic({ ...SRC, url: "https://example.org/api/posts/search?subreddit=x" }, fakeNet([], []), { pauseMs: 0 }));
  await assert.rejects(readArctic({ ...SRC, url: "https://arctic-shift.photon-reddit.com/api/posts/search" }, fakeNet([], []), { pauseMs: 0 }));
  assert.equal(postToDraft({ id: "a", title: "t", selftext: "[removed]", created_utc: 1 }, "x")!.text, "");
  assert.equal(postToDraft({ id: "a", created_utc: 1 }, "x"), null);
});

const item = (p: Partial<AiItem>): AiItem => ({ id: "i", source_id: "reddit-arctic-x", source_group: "he", source_kind: "channel", url: "u", title: "", text: "", links: [], flags: [], provider: null, published_at: null, collected_at: "2026-12-21T02:00:00Z", ...p });

test("S-113: the 7-day rule goes by post date (counted per source); the 3-day backlog rule goes by the day collected for a lagging archive", () => {
  const now = new Date("2026-12-21T02:00:00Z");
  const q = updateQueue([], [
    item({ id: "a", published_at: "2026-12-17T10:00:00Z", flags: ["archive_lag"] }), // 3.7 days old: kept
    item({ id: "b", published_at: "2026-12-12T10:00:00Z", flags: ["archive_lag"] }), // 8.7 days: dropped
  ], now);
  assert.deepEqual(q.queue.map((i) => i.id), ["a"]);
  assert.deepEqual(q.dropped_by_source, { "reddit-arctic-x": 1 });
  const b = prepareBacklog(q.queue, now, 3);
  assert.deepEqual(b.queue.map((i) => i.id), ["a"]); // not archived although the post is older than 3 days
  const plain = prepareBacklog([item({ id: "c", published_at: "2026-12-17T10:00:00Z" })], now, 3);
  assert.equal(plain.archived.length, 1); // other sources unchanged
});

test("S-113 / Q67: a Reddit link is never the link of a public card", () => {
  assert.equal(isLeadOnlyLink("https://www.reddit.com/r/LocalLLaMA/comments/x/"), true);
  assert.equal(isLeadOnlyLink("https://redd.it/abc"), true);
  assert.equal(isLeadOnlyLink("https://old.reddit.com/r/x"), true);
  assert.equal(isLeadOnlyLink("https://notreddit.com/x"), false);
  const c = { provider: "Acme", title_fa: "Acme Orion credits", what_you_get_fa: "", official_url: "https://www.reddit.com/r/x/comments/1/", expires_at: null, sources: ["s"], conditions_fa: [], steps_fa: [] } as unknown as Candidate;
  const r = routeCards([c], new OfferIndex(), false, new Date("2026-12-21T10:00:00Z"), () => null);
  assert.equal(r.publicCards.length, 0); assert.equal(r.toReview.length, 1);
  // س-۱۱۸: a card that passes the completeness gate
  const ok = routeCards([{ ...c, official_url: "https://acme.example/pricing", what_you_get_fa: "x", requirements: { intl_card: "no", foreign_phone: "unchecked", edu_email: "unchecked", docs_upload: "unchecked", region_only: "unchecked" }, guide_fa: ["a", "b", "c"], guide_official: true, evidence: { what_you_get_fa: "x", req_intl_card: "No credit card required", req_src_intl_card: "terms", guide: "g" } } as Candidate], new OfferIndex(), false, new Date("2026-12-21T10:00:00Z"), () => null);
  assert.equal(ok.publicCards.length, 1);
});

test("S-113: a source whose address changed is told apart by a short hash, never the address", () => {
  const h = urlHash("https://v0.app/docs/pricing");
  assert.match(h, /^[0-9a-f]{16}$/);
  assert.notEqual(h, urlHash("https://v0.app/pricing"));
});

test("S-113: a moved official source starts fresh at its new address (old failure label dropped, first read only a baseline), once", async () => {
  const { collectAll } = await import("../src/collectors/index.js");
  const real = JSON.parse(await readFile(new URL("config/sources.json", root), "utf8")) as SourcesFile;
  const xml = await readFile(new URL("tests/fixtures/phase2/change-feed.xml", root), "utf8");
  const NEW = "https://feed.example.com/new.xml", OLD = "https://feed.example.com/old.xml";
  const s: SourceConfig = { id: "moved", group: "vav", type: "feed", collector: "change_feed", url: NEW, replaced_url: OLD, weight: 1, enabled: true, needs_bypass: false };
  const cfg: SourcesFile = { settings: { ...real.settings, min_domain_interval_ms: 0, source_timeout_ms: 5000, bypass_available: false }, sources: [s] };
  const net: Net = { fetchText: async (url) => { if (url !== NEW) throw new HttpError("HTTP 404", 404); return { status: 200, url, text: xml }; }, resolveFinal: async (u) => u };
  const now = new Date("2026-12-21T10:00:00Z");
  const prev = { moved: { state: "disabled_auto", retry_after: "2026-12-26T00:00:00Z", last_ok: "2026-12-10T00:00:00Z", last_error: "HTTP 404", fail_count: 3 } } as unknown as Parameters<typeof collectAll>[2]["prevStates"];
  const r = await collectAll(cfg, net, { now, seen: {}, groups: {}, prevStates: prev });
  assert.equal(r.states.moved!.state, "ok");
  assert.equal(r.states.moved!.url_hash, urlHash(NEW));
  assert.equal(r.items.length, 0); // baseline at the new address
  assert.ok(!JSON.stringify(r.states).includes("feed.example.com")); // the address itself is never stored
  // next run: same address, normal reading (not reset again)
  const r2 = await collectAll(cfg, net, { now: new Date("2026-12-21T11:00:00Z"), seen: {}, groups: {}, prevStates: r.states });
  assert.equal(r2.states.moved!.last_ok !== null, true);
  assert.ok(r2.items.length > 0);
});
