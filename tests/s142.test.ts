// س-۱۴۲ (manager 2026-12-28 00:01): the manager's own offers channel, daily, alarm only, X/Instagram read without sign-in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { OWN_ID, enrich, ownQueueItems, parseFx, parseIg, readSocial, socialRefs, type SocialFetch } from "../src/own-channel.js";
import { bridgeGateMissing } from "../src/bridge.js";

const noSleep = async () => {};

test("own channel: X and Instagram post links are found in text and links, once each", () => {
  const r = socialRefs("see https://x.com/acme/status/123 and https://twitter.com/acme/status/123?s=20 also https://www.instagram.com/reel/AbC_1/.", ["https://instagram.com/p/AbC_1/", "https://example.com/free"]);
  assert.deepEqual(r.map((x) => `${x.kind}:${x.id}`).sort(), ["ig:AbC_1", "x:123"]);
});

test("own channel: fxtwitter answer gives the text, the quoted post and the expanded links", () => {
  const body = JSON.stringify({ tweet: { text: "Free credits at acme", raw_text: { facets: [{ type: "url", replacement: "https://acme.ai/free" }, { type: "mention" }] }, quote: { text: "quoted part" } } });
  const p = parseFx(body)!;
  assert.match(p.text, /Free credits/); assert.match(p.text, /quoted part/);
  assert.deepEqual(p.links, ["https://acme.ai/free"]);
  assert.equal(parseFx("not json"), null);
});

test("own channel: Instagram embed gives the caption; a sign-in page is a challenge", () => {
  const ok = parseIg('<div class="Caption"><a class="CaptionUsername">u</a> Free plan &amp; 100 credits<br/>https://acme.ai</div>');
  assert.equal(ok.challenge, false); assert.match(ok.text, /Free plan & 100 credits\nhttps:\/\/acme\.ai/);
  assert.equal(parseIg("<html>Log in to Instagram login</html>").challenge, true);
});

test("own channel: social reading stops at the first limit or challenge, and pauses 2–9 s between reads", async () => {
  const pauses: number[] = [];
  const refs = socialRefs("https://x.com/a/status/1 https://x.com/a/status/2 https://x.com/a/status/3", []);
  const f429: SocialFetch = async (u) => (u.endsWith("/2") ? { status: 429, body: "" } : { status: 200, body: JSON.stringify({ tweet: { text: "t" } }) });
  const r = await readSocial(refs, f429, { pause: [2000, 9000], max: 60, sleep: async (ms) => { pauses.push(ms); } });
  assert.equal(r.stopped, "x 429"); assert.equal(r.x, 1); assert.equal(r.reads.length, 1);
  assert.ok(pauses.every((p) => p >= 2000 && p <= 9000));
  const ig = socialRefs("https://instagram.com/p/A1 https://instagram.com/p/B2", []);
  const fCh: SocialFetch = async () => ({ status: 200, body: "<html>login</html>" });
  const r2 = await readSocial(ig, fCh, { pause: [0, 0], max: 60, sleep: noSleep });
  assert.equal(r2.stopped, "ig challenge"); assert.equal(r2.ig, 0);
});

test("own channel: posts carry what the linked X post said; queue items are alarms with an opaque address and no Telegram link", async () => {
  const posts = [{ url: "https://lead.invalid/abc", at: "2026-12-28T08:00:00Z", text: "new offer https://x.com/a/status/9", links: ["https://t.me/somewhere/1"] }];
  const r = await readSocial(socialRefs(posts[0]!.text, posts[0]!.links), async () => ({ status: 200, body: JSON.stringify({ tweet: { text: "Acme gives $10 free https://acme.ai/free" } }) }), { pause: [0, 0], max: 60, sleep: noSleep });
  const e = enrich(posts, r.reads);
  assert.match(e[0]!.text, /Acme gives \$10 free/); assert.ok(e[0]!.links.includes("https://acme.ai/free"));
  const q = ownQueueItems(e, "2026-12-28T08:45:00Z")[0]!;
  assert.equal(q.source_id, OWN_ID); assert.equal(q.source_kind, "channel"); assert.equal(q.url, "https://lead.invalid/abc");
  assert.ok(q.flags.includes("own_channel_alarm")); assert.ok(!q.links.some((l) => l.includes("t.me")));
});

test("own channel: a card only the own channel brought needs the official page read (bridge gate)", () => {
  assert.equal(bridgeGateMissing({ sources: [OWN_ID] }).length, 1);
  assert.equal(bridgeGateMissing({ sources: [OWN_ID], official_read_at: "2026-12-28T09:00:00Z" }).length, 0);
  assert.equal(bridgeGateMissing({ sources: [OWN_ID, "be-perq-feed"] }).length, 0);
});

test("own channel: config reads it daily apart from coverage, with 2–9 s social pauses", async () => {
  const c = JSON.parse(await readFile(new URL("../../config/audit.json", import.meta.url), "utf8"));
  assert.equal(c.own_channel, true); assert.deepEqual(c.social_pause_ms, [2000, 9000]);
  const src = await readFile(new URL("../../src/audit-run.ts", import.meta.url), "utf8");
  assert.match(src, /posts\.splice/, "own posts leave the inspectors' coverage");
});

test("answer 101: the eight proposed official sources are regular official sources, labelled, paced, trial (first read is a baseline)", async () => {
  const c = JSON.parse(await readFile(new URL("../../config/sources.json", import.meta.url), "utf8")) as { sources: { id: string; group: string; paced?: boolean; trial?: boolean; label_fa?: string; added?: string; collector: string; schedule?: string }[] };
  const add = c.sources.filter((s) => s.added?.includes("S-142"));
  assert.equal(add.length, 9);
  for (const s of add) { assert.equal(s.group, "vav"); assert.equal(s.paced, true); assert.equal(s.trial, true); assert.equal(s.label_fa, "منبع رسمی"); }
  assert.equal(add.filter((s) => s.collector === "feed").length, 4);
  assert.ok(add.filter((s) => s.collector === "official_page").every((s) => s.schedule === "daily"));
});
