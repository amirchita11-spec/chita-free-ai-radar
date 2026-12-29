// س-۱۴۳ (manager 2026-12-29 16:55): first-screen bug — long official pages were cut to their menus, short items had no
// page text, and real offers were rejected as «بی‌ربط». Card rule unchanged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { addPageContext, focusExcerpt, keepUnfinished, officialLink, ownText, shortWithOfficial } from "../src/ai/screen-context.js";
import { screenPrompt } from "../src/ai/screen.js";
import type { AiItem } from "../src/ai/types.js";

const nav = "Products Use cases Pricing Enterprise Resources Download English Deutsch Español Français Italiano Polski Português ".repeat(25);
const item = (over: Partial<AiItem>): AiItem => ({ id: "t1", source_id: "oneoff-x", source_group: "vav", source_kind: "official", url: "https://acme.example/pricing", title: "Official page: acme.example", text: "", links: [], flags: [], provider: null, published_at: null, collected_at: new Date().toISOString(), ...over });

test("fix 1: a long page keeps its head and the lines around offer words, in order", () => {
  const t = `${nav} Individual plan Free $0 per month, 50 agent requests per day, no credit card needed. ${nav} Team plan $20.`;
  const e = focusExcerpt(t);
  assert.ok(e.length <= 1800);
  assert.match(e, /Free \$0 per month, 50 agent requests per day, no credit card needed/);
  assert.ok(e.startsWith(t.slice(0, 100)));
  // the old cut (first 1800 characters) did not reach the offer
  assert.doesNotMatch(t.slice(0, 1800), /no credit card/);
  // a short text is unchanged
  assert.equal(focusExcerpt("Free 100 credits a day"), "Free 100 credits a day");
});

test("fix 1: the screen prompt carries the focused text, not only the menu", () => {
  const p = screenPrompt([item({ text: `${nav} Free tier: 1,000 credits monthly for every account. ${nav}` })]);
  assert.match(p, /1,000 credits monthly/);
});

test("fix 2: a short item with an official link gets that page's text before the screen; social links are not official", async () => {
  const a = item({ id: "a", url: "https://t.me/s/somechannel/5", title: "new tool", text: "free video maker https://tool.example", links: ["https://x.com/u/status/1", "https://tool.example/"] });
  const long = item({ id: "b", url: "https://t.me/s/somechannel/6", title: "long", text: "free ".repeat(100), links: ["https://other.example/"] });
  assert.equal(officialLink(a), "https://tool.example/");
  // a company's own sub-site on a big domain is official; the bare search or social hosts are not
  assert.equal(officialLink(item({ url: "https://t.me/s/c/2", links: ["https://www.google.com/search?q=x", "https://labs.google.com/tool/about/"] })), "https://labs.google.com/tool/about/");
  assert.ok(shortWithOfficial(a)); assert.ok(!shortWithOfficial(long));
  const asked: string[] = [];
  const n = await addPageContext([a, long], async (u) => { asked.push(u); return { url: u, html: `<html><body><nav>${nav}</nav><p>Free plan: 10 videos per day, no sign-up.</p></body></html>` }; }, 5);
  assert.equal(n, 1); assert.deepEqual(asked, ["https://tool.example/"]);
  assert.match(a.text, /\[official page\] https:\/\/tool\.example\/\n/);
  assert.match(a.text, /10 videos per day/);
  assert.ok(a.flags.includes("screen_page_ok"));
  // own words stay short after the page is added, and it is not read twice
  assert.equal(ownText(a).includes("10 videos"), false);
  assert.equal(await addPageContext([a], async () => { throw new Error("no second read"); }, 5), 0);
});

test("fix 2: the page cap holds and a failed read is marked", async () => {
  const xs = [1, 2, 3].map((k) => item({ id: `c${k}`, title: "t", text: `free https://s${k}.example`, links: [`https://s${k}.example/`] }));
  const n = await addPageContext(xs, async () => null, 2);
  assert.equal(n, 2);
  assert.ok(xs[0]!.flags.includes("screen_page")); assert.ok(!xs[0]!.flags.includes("screen_page_ok"));
  assert.ok(!xs[2]!.flags.includes("screen_page"));
});

test("fix 3: only a short item whose official page could not be read is kept «ناتمام»", () => {
  const failed = item({ title: "t", text: "free tool", links: ["https://z.example/"], flags: ["screen_page"] });
  const read = item({ title: "t", text: "free tool", links: ["https://z.example/"], flags: ["screen_page", "screen_page_ok"] });
  const noLink = item({ url: "https://t.me/s/c/1", title: "t", text: "free tool", links: [], flags: ["screen_page"] });
  assert.ok(keepUnfinished(failed)); assert.ok(!keepUnfinished(read)); assert.ok(!keepUnfinished(noLink));
});

test("named completion list: only live cards with the company's own link that still miss something, in the given order", async () => {
  const { onlyPicks } = await import("../src/ai/complete.js");
  const mk = (id: string, over: Record<string, unknown> = {}) => ({ key: { pk: id }, copies: 0, sources: [], first_seen: "", last_seen: "", card: { id, provider: "Acme", official_url: "https://acme.example/", gate_missing: ["سه قدم راهنمای رسمی"], ...over } }) as never;
  const offers = [mk("a"), mk("b", { gate_missing: [] }), mk("c", { official_url: "https://forum.example/x" }), mk("d")];
  assert.deepEqual(onlyPicks(offers, ["d", "b", "c", "a", "zz"]).map((o: { card: { id: string } }) => o.card.id), ["d", "a"]);
});
