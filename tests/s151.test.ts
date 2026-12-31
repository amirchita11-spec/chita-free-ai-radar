import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { markCards, prefilter, isShortNoLink, wordCount, PREFILTER_DAYS } from "../src/ai/prefilter.js";
import { socialCap } from "../src/own-channel.js";
import type { AiItem } from "../src/ai/types.js";

const root = new URL("../../", import.meta.url);
const item = (id: string, text: string, o: Partial<AiItem> = {}): AiItem => ({ id, source_id: "tg-a", source_group: "dal", source_kind: "channel", url: `https://t.me/a/${id}`, title: "", text, links: [], flags: [], provider: null, published_at: null, collected_at: "2026-12-31T10:00:00Z", ...o });
const offer = "Groq gives 1000 free requests per day for gpt-oss models, sign up at console.groq.com with only an email address and no card";

test("س-۱۵۱ 1-a: a copy of a post that became a card is set aside; a copy of a post that did not is still sent", () => {
  const t0 = new Date("2026-12-31T10:00:00Z");
  const a = prefilter([item("a", offer)], [], t0);
  assert.equal(a.keep.length, 1);
  // not a card yet → the copy goes to the AI (zero lost offers)
  const b = prefilter([item("b", offer + " !")], a.prints, new Date(t0.getTime() + 3_600_000));
  assert.equal(b.keep.length, 1); assert.equal(b.counts.duplicate, 0);
  markCards(a.prints, ["a"]);
  const c = prefilter([item("c", offer + " !")], a.prints, new Date(t0.getTime() + 3_600_000));
  assert.equal(c.keep.length, 0); assert.equal(c.aside[0]!.why, "duplicate"); assert.equal(c.aside[0]!.dup_of, "a");
  // other numbers → another offer, never set aside
  const d = prefilter([item("d", offer.replace("1000", "5000"))], a.prints, new Date(t0.getTime() + 3_600_000));
  assert.equal(d.keep.length, 1);
});

test("س-۱۵۱ 1-a: the manager's channel, official sources, machine feeds and lists are never set aside", () => {
  const t0 = new Date("2026-12-31T10:00:00Z");
  const a = prefilter([item("a", offer)], [], t0); markCards(a.prints, ["a"]);
  for (const o of [{ source_id: "ax-own" }, { source_kind: "official" as const }, { source_kind: "machine" as const }, { source_kind: "list" as const }]) {
    const r = prefilter([item("x", offer, o), item("y", "free ai", o)], a.prints, t0);
    assert.equal(r.keep.length, 2, JSON.stringify(o)); assert.equal(r.aside.length, 0);
  }
});

test("س-۱۵۱ 1-a: short posts with no link are set aside; a link, a domain or a longer text keeps them", () => {
  assert.equal(isShortNoLink(item("a", "free credits today")), true);
  assert.equal(isShortNoLink(item("a", "free credits at groq.com")), false);
  assert.equal(isShortNoLink(item("a", "free credits", { links: ["https://x.example"] })), false);
  assert.equal(isShortNoLink(item("a", offer)), false);
  // CJK: two characters count as one word
  assert.ok(wordCount("签到奖励文案与兜底更新至额度并动态透传代点金额与说明") >= 12);
});

test("س-۱۵۱ 1-a: prints older than 8 days are dropped", () => {
  const a = prefilter([item("a", offer)], [], new Date("2026-12-20T10:00:00Z")); markCards(a.prints, ["a"]);
  const r = prefilter([item("b", offer + " !")], a.prints, new Date(Date.parse("2026-12-20T10:00:00Z") + (PREFILTER_DAYS + 1) * 86_400_000));
  assert.equal(r.keep.length, 1); assert.ok(!r.prints.some((p) => p.id === "a"));
});

test("س-۱۵۱ item 2: X cap 120 until 2027-01-04 00:00 Tehran, then 60 by itself", async () => {
  const cfg = JSON.parse(await readFile(new URL("config/audit.json", root), "utf8"));
  assert.equal(cfg.social_max, 60);
  assert.equal(socialCap(cfg, new Date("2027-01-01T08:45:00Z")), 120);
  assert.equal(socialCap(cfg, new Date("2027-01-03T08:45:00Z")), 120);
  assert.equal(socialCap(cfg, new Date("2027-01-04T08:45:00Z")), 60);
  assert.equal(socialCap({ social_max: 60 }, new Date()), 60);
});

test("س-۱۵۱ 1-b: slowed sources are daily, never official, never off", async () => {
  const cfg = JSON.parse(await readFile(new URL("config/sources.json", root), "utf8"));
  const slow = cfg.sources.filter((s: { slowed?: string }) => s.slowed === "s151");
  assert.ok(slow.length > 0);
  for (const s of slow) { assert.equal(s.schedule, "daily", s.id); assert.equal(s.enabled, true, s.id); assert.ok(!s.official_feed && s.group !== "vav", s.id); }
  const chain = JSON.parse(await readFile(new URL("config/ai-chain.json", root), "utf8"));
  assert.equal(chain.prefilter_enabled, true);
});
