import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { finishScreen, SCREEN_SYSTEM, SCREEN_SYSTEM_RUN5 } from "../src/ai/screen.js";
import { prepareBacklog } from "../src/ai/queue.js";
import type { AiItem, Candidate } from "../src/ai/types.js";
import { applyCardRules, combineRules } from "../src/output/cards.js";
import { extraRules, REGIONAL_LABEL_FA } from "../src/output/rules.js";
import { parseSensitive } from "../src/lib/sensitive.js";
import { guardOrReview, guardReason, openReview, ReviewList, sealReview } from "../src/output/review.js";
import { collectAll } from "../src/collectors/index.js";
import type { Net } from "../src/lib/net.js";

// Made-up names only (the real lists live in the repo secret).
const SECRET = JSON.stringify({ sources: [], avoid: ["(^|//|\\.)badsite\\.example"], names: ["exampleleadchan", "badsite.example"] });
const sens = parseSensitive(SECRET);
const item = (p: Partial<AiItem>): AiItem => ({ id: "a", source_id: "s", source_group: "dal", source_kind: "channel", url: "https://t.me/x/1", title: "", text: "", links: [], flags: [], provider: null, published_at: null, collected_at: "2026-12-19T10:00:00.000Z", ...p });
const cand = (p: Partial<Candidate>): Candidate => ({
  id: "c", item_id: "i", title_fa: "نمونه", provider: "example.ai", official_url: "https://example.ai/pricing", category: "always_free", domains: ["text"],
  what_you_get_fa: "۱۰۰ درخواست", expires_at: null, conditions_fa: [], activity_rule_fa: "نامعلوم", needs_vpn: "unknown", phone: "unknown", phone_country: null,
  card_needed: "unknown", steps_fa: [], status: "unverified", warning_level: "none", warning_text_fa: null, section: "main", screen_label: "free", multi_account_converted: false,
  evidence: {}, sources: ["s"], first_seen: "x", last_verified: null, ai: { screen: "", extract: "" }, ...p,
});

test("S-099: the run-5 screening prompt is kept unchanged as the reference; rules 7 and 11 are only appended", () => {
  assert.equal(createHash("sha256").update(SCREEN_SYSTEM_RUN5).digest("hex"), "e3dfa6373d0b1c15686a52326bd32e7f62829fff90e4520e3b2d87fab63442f2");
  assert.ok(SCREEN_SYSTEM.startsWith(SCREEN_SYSTEM_RUN5));
  assert.match(SCREEN_SYSTEM, /regional/);
  assert.match(SCREEN_SYSTEM, /shared_key/);
});

test("S-099: AI layer of rules 7 and 11 — forged documents dropped by either layer; regional and key kind carried", () => {
  const i = item({ text: "Get 1000 free requests per day" });
  const f = finishScreen(i, { id: "a", label: "free", evidence: "1000 free requests per day", forged_docs: true });
  assert.equal(f.drop, "forged_docs");
  assert.match(f.reason, /AI layer/);
  const r = finishScreen(i, { id: "a", label: "free", evidence: "1000 free requests per day", regional: true, shared_key: "donated" });
  assert.equal(r.drop, null);
  assert.equal(r.regional, true);
  assert.equal(r.shared_key, "donated");
  assert.equal(finishScreen(i, { id: "a", label: "free", evidence: "1000 free requests per day", shared_key: "whatever" }).shared_key, "none");
});

test("S-099: code and AI layers together — regional if either says so; a key card only when both agree", () => {
  const none = { forged_docs: false, regional: false, key: null } as const;
  assert.equal(combineRules(none, { regional: true, shared_key: "none" }).regional, true);
  assert.equal(combineRules({ ...none, key: "leaked" }, { regional: false, shared_key: "leaked" }).key, "leaked");
  assert.equal(combineRules({ ...none, key: "leaked" }, { regional: false, shared_key: "donated" }).key, "suspicious");
  assert.equal(combineRules(none, { regional: false, shared_key: "leaked" }).key, "suspicious");
  assert.equal(combineRules({ ...none, key: "donated" }, { regional: false, shared_key: "unsure" }).key, "suspicious");
  assert.equal(combineRules(none, { regional: false, shared_key: "none" }).key, null);
  assert.deepEqual(combineRules(extraRules("only in India"), undefined), extraRules("only in India"));
  const out = applyCardRules(cand({ ai_rules: { regional: true, shared_key: "none" } }), { title: "Free plan", text: "1000 requests a day", url: "https://example.ai" }, false);
  assert.ok(out.card && out.card.section === "warning" && out.card.labels.includes(REGIONAL_LABEL_FA));
  const no = applyCardRules(cand({ ai_rules: { regional: false, shared_key: "unsure" } }), { title: "Key", text: "here is a key", url: "https://example.ai" }, false);
  assert.equal(no.card, null);
});

test("S-099: backlog on the day AI is switched on — newest first, items older than 7 days archived without AI", () => {
  const now = new Date("2026-12-20T10:00:00.000Z");
  const q = [
    item({ id: "old-official", source_kind: "official", collected_at: "2026-12-10T10:00:00.000Z" }),
    item({ id: "old-chan", published_at: "2026-12-01T10:00:00.000Z", collected_at: "2026-12-19T10:00:00.000Z" }),
    item({ id: "new-chan", published_at: "2026-12-20T08:00:00.000Z" , collected_at: "2026-12-20T08:00:00.000Z" }),
    item({ id: "new-official", source_kind: "official", collected_at: "2026-12-20T07:00:00.000Z" }),
    item({ id: "mid", source_kind: "list", collected_at: "2026-12-17T10:00:00.000Z" }),
  ];
  const b = prepareBacklog(q, now, 7);
  assert.deepEqual(b.archived.map((i) => i.id).sort(), ["old-chan", "old-official"]);
  assert.deepEqual(b.queue.map((i) => i.id), ["new-official", "new-chan", "mid"]);
});

test("S-099: a text the guard rejects goes to the private review list with its reason, hidden and encrypted", () => {
  const list = new ReviewList();
  const ctx = { at: "2026-12-19T10:00:00.000Z", where: "site" as const, item_id: "i1" };
  assert.equal(guardOrReview("Free credits at https://example.ai/pricing", sens, list, ctx), "Free credits at https://example.ai/pricing");
  assert.equal(guardOrReview("via exampleleadchan: free", sens, list, ctx), null);
  assert.equal(guardOrReview("see https://badsite.example/x", sens, list, ctx), null);
  assert.equal(guardOrReview("key sk-abcdefghijklmnopqrstuvwxyz0123456789", sens, list, ctx), null);
  assert.equal(guardOrReview("join https://example.ai/signup?ref=abc123", sens, list, ctx), null);
  assert.deepEqual(list.counts, { sensitive_name: 1, avoid_address: 1, key: 1, referral: 1 });
  const all = list.entries.map((e) => e.text).join("\n");
  assert.doesNotMatch(all, /exampleleadchan|badsite|abcdefghijklmnopqrstuvwxyz0123456789|abc123/);
  assert.equal(guardReason(all, sens), null);
  const sealed = sealReview(list.entries, SECRET);
  assert.doesNotMatch(Buffer.from(sealed, "base64").toString("latin1"), /exampleleadchan|حذف|site/);
  assert.deepEqual(openReview(sealed, ` ${SECRET}\n`), list.entries);
  assert.throws(() => openReview(sealed, "{}"));
});

test("S-099: the status says only yes/no for the secret and the avoid filter", async () => {
  const net: Net = { fetchText: async () => { throw new Error("no network"); }, resolveFinal: async (u: string) => u } as unknown as Net;
  const real = JSON.parse(await readFile(new URL("../../config/sources.json", import.meta.url), "utf8"));
  const cfg = { settings: { ...real.settings, min_domain_interval_ms: 0, bypass_available: false }, sources: [] } as never;
  const off = await collectAll(cfg, net, { now: new Date(), seen: {}, groups: {}, prevStates: {}, sensitive: parseSensitive("") });
  assert.deepEqual(off.summary.sensitive, { loaded: false, avoid_filter: false });
  const on = await collectAll(cfg, net, { now: new Date(), seen: {}, groups: {}, prevStates: {}, sensitive: parseSensitive(JSON.stringify({ sources: [{ id: "lx-01", group: "lead", collector: "telegram", url: "https://t.me/s/exampleleadchan", enabled: false }], avoid: ["badsite"], names: [] })) });
  assert.deepEqual(on.summary.sensitive, { loaded: true, avoid_filter: true });
  assert.doesNotMatch(JSON.stringify(on.summary), /exampleleadchan|badsite/);
});
