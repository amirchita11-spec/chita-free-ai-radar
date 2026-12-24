import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXPIRED_LABEL_FA, isExpired, mergePublic, offerKey, OfferIndex, providerKey, sameOffer } from "../src/ai/offers.js";
import { AI_REVIEW_PATH, loadOfferIndex, routeCards } from "../src/radar.js";
import { seal } from "../src/lib/vault.js";
import type { Candidate } from "../src/ai/types.js";

const NOW = new Date("2026-12-21T10:00:00Z"); // 13:30 Tehran
// س-۱۱۸: a card that passes the completeness gate (what you get, official card answer, three official steps)
const COMPLETE = { requirements: { intl_card: "no", foreign_phone: "unchecked", edu_email: "unchecked", docs_upload: "unchecked", region_only: "unchecked" }, guide_fa: ["a", "b", "c"], guide_official: true, key_info: { where: "Console", base_url: "https://api.example/v1", model: "m-1", openai_compatible: "unchecked" }, evidence: { what_you_get_fa: "x", req_intl_card: "No credit card required", req_src_intl_card: "terms", guide: "g", key_base_url: "base_url=\"https://api.example/v1\"" } } as Partial<Candidate>;
const BOLT_KEY = { key_info: { where: "Console", base_url: "https://api.bolt.new/v1", model: "m-1", openai_compatible: "unchecked" }, evidence: { ...(COMPLETE.evidence as Record<string, string>), key_base_url: "base_url=\"https://api.bolt.new/v1\"" } } as Partial<Candidate>;
const card = (p: Partial<Candidate>): Candidate => ({
  id: `c-${Math.random().toString(16).slice(2)}`, item_id: "i", title_fa: "", provider: "", official_url: null, category: "always_free", domains: [],
  what_you_get_fa: "", expires_at: null, conditions_fa: [], activity_rule_fa: "نامعلوم", needs_vpn: "unknown", phone: "unknown", phone_country: null,
  card_needed: "unknown", steps_fa: [], status: "unverified", warning_level: "none", warning_text_fa: null, section: "main", screen_label: "free",
  multi_account_converted: false, evidence: {}, sources: ["src-a"], first_seen: NOW.toISOString(), last_verified: null, ai: { screen: "", extract: "" }, ...COMPLETE, ...p,
} as Candidate);

// The 43-copy offer of the 24 h review, in the shapes it really took run after run.
const stealth = [
  { provider: "OpenCode", title_fa: "دسترسی رایگان به مدل هوش مصنوعی Stealth", what_you_get_fa: "دسترسی رایگان به مدل Stealth با محدودیت ۲۶۲۱۴۴ توکن در ورودی و ۱۳۱۰۷۲ توکن در خروجی.", official_url: null },
  { provider: "OpenCode", title_fa: "مدل هوش مصنوعی Stealth رایگان", what_you_get_fa: "دسترسی رایگان به مدل هوش مصنوعی Stealth با محدودیت کانتکست 262144 و خروجی 131072", official_url: "https://opencode.ai/inference/openai/v1" },
  { provider: "opencode.ai", title_fa: "مدل Stealth", what_you_get_fa: "کانتکست 262,144 توکن", official_url: "https://opencode.ai/inference/openai/v1" },
  { provider: "نامعلوم", title_fa: "مدل رایگان Stealth", what_you_get_fa: "استفاده‌ی رایگان برای مدت محدود", official_url: "https://opencode.ai/" },
  { provider: "Open Code", title_fa: "OpenCode Stealth free model", what_you_get_fa: "Free for a limited time, 262144 context", official_url: "https://opencode.ai/" },
];

test("S-112: the offer copied 43 times becomes one card, however the wording, digits and provider spelling change", () => {
  const ix = new OfferIndex();
  for (let i = 0; i < 43; i++) ix.add(card({ ...stealth[i % stealth.length]!, expires_at: "2027-01-30", sources: [`s${i % 3}`] }), NOW.toISOString(), NOW);
  assert.equal(ix.offers.length, 1);
  assert.equal(ix.offers[0]!.copies, 42);
  assert.deepEqual(ix.offers[0]!.sources.sort(), ["s0", "s1", "s2"]);
  assert.equal(ix.offers[0]!.card.official_url, "https://opencode.ai/inference/openai/v1"); // the copy with a link replaces the one without
});

test("S-112: provider key — spelling, web suffix and unknown provider", () => {
  assert.equal(providerKey({ provider: "OpenCode", official_url: null }), "opencode");
  assert.equal(providerKey({ provider: "opencode.ai", official_url: null }), "opencode");
  assert.equal(providerKey({ provider: "Open Code", official_url: null }), "opencode");
  assert.equal(providerKey({ provider: "Maxlayer Cloud", official_url: null }), "maxlayer");
  assert.equal(providerKey({ provider: "نامعلوم", official_url: "https://www.krea.ai/pricing" }), "krea");
});

test("S-112: different offers stay apart — other amounts, other models, other providers", () => {
  const k = (p: Partial<Candidate>) => offerKey(card(p));
  // same provider, other numbers
  assert.equal(sameOffer(k({ provider: "Krea", title_fa: "۱۰ ساخت Kling", what_you_get_fa: "۱۰ ساخت رایگان Kling" }), k({ provider: "Krea", title_fa: "۲۰ ساخت Kling", what_you_get_fa: "۲۰ ساخت رایگان Kling" })), false);
  // same provider, other model
  assert.equal(sameOffer(k({ provider: "OpenRouter", title_fa: "مدل intellect-4 رایگان" }), k({ provider: "OpenRouter", title_fa: "مدل NVIDIA Nemotron 3 Nano رایگان" })), false);
  // same model, other provider
  assert.equal(sameOffer(k({ provider: "OpenRouter", title_fa: "مدل intellect-4 رایگان" }), k({ provider: "Prime Intellect", title_fa: "مدل intellect-4 رایگان" })), false);
  // one shared word only is not enough
  assert.equal(sameOffer(k({ provider: "Anthropic", title_fa: "برنامه‌ی تحقیقات زیست‌شناسی با Claude", what_you_get_fa: "۱۰۰ دلار" }), k({ provider: "Anthropic", title_fa: "اعتبار Claude Ship برای Enterprise", what_you_get_fa: "۱۰۰ دلار" })), false);
  // the same offer, one copy leaving the amount out
  assert.equal(sameOffer(k({ provider: "Maxlayer", title_fa: "۱۰۰ دلار اعتبار سرور" }), k({ provider: "maxlayer.cloud", title_fa: "اعتبار سرور", what_you_get_fa: "۱۰۰ دلار اعتبار" })), true);
});

test("S-112: expired by Tehran day; the review list labels it «تمام‌شده»", () => {
  assert.equal(isExpired({ expires_at: "2026-12-20" }, NOW), true);
  assert.equal(isExpired({ expires_at: "2026-12-21" }, NOW), false); // last day is today: still on
  assert.equal(isExpired({ expires_at: null }, NOW), false);
  // 23:00 UTC on Dec 20 is already Dec 21 in Tehran
  assert.equal(isExpired({ expires_at: "2026-12-20" }, new Date("2026-12-20T21:00:00Z")), true);
  const ix = new OfferIndex();
  ix.add(card({ provider: "A", title_fa: "Alpha model", expires_at: "2026-11-06" }), NOW.toISOString(), NOW);
  ix.add(card({ provider: "B", title_fa: "Orion model", expires_at: "2027-01-01" }), NOW.toISOString(), NOW);
  assert.equal(ix.offers[0]!.label, EXPIRED_LABEL_FA);
  assert.equal(ix.offers[1]!.label, undefined);
  ix.relabelAll(new Date("2027-01-03T10:00:00Z")); // time passes: the second one ends too
  assert.equal(ix.offers[1]!.label, EXPIRED_LABEL_FA);
  assert.deepEqual(ix.counts(), { offers: 2, copies_folded: 0, expired: 2, live: 0 });
});

test("S-112: an expired card never enters the public file, and one already there leaves it", () => {
  const live = card({ provider: "B", title_fa: "Orion model", expires_at: "2027-01-01" });
  const old = card({ provider: "C", title_fa: "Gamma model", expires_at: "2026-12-01" });
  const ending = card({ provider: "D", title_fa: "Delta model", expires_at: "2026-12-20" });
  const out = mergePublic([ending], [live, old, card({ provider: "B", title_fa: "Orion model", expires_at: "2027-01-01", sources: ["src-b"] })], NOW);
  assert.deepEqual(out.map((c) => c.provider), ["B"]);
  assert.deepEqual(out[0]!.sources.sort(), ["src-a", "src-b"]);
});

test("S-112: routing — copies fold, expired goes only to review with the label, review-only keeps everything private", () => {
  const cards = [
    card({ ...stealth[0]!, expires_at: "2026-11-06" }), card({ ...stealth[1]!, expires_at: "2026-11-06" }),
    card({ provider: "Bolt", title_fa: "Bolt free plan", what_you_get_fa: "۳۰۰۰۰۰ توکن در روز", official_url: "https://bolt.new/pricing", ...BOLT_KEY }),
    card({ provider: "Bolt", title_fa: "Bolt free plan", what_you_get_fa: "۳۰۰۰۰۰ توکن در روز", official_url: "https://bolt.new/pricing", ...BOLT_KEY }),
  ];
  const ro = routeCards(cards, new OfferIndex(), true, NOW, () => null);
  assert.equal(ro.publicCards.length, 0); assert.equal(ro.toReview.length, 2); assert.equal(ro.folded, 2); assert.equal(ro.expired, 1);
  assert.equal(ro.toReview.find((x) => x.candidate.provider === "OpenCode")!.label, EXPIRED_LABEL_FA);
  // after approval: the expired one still never public; the live one public once
  const ix = new OfferIndex();
  const pub = routeCards(cards, ix, false, NOW, () => null);
  assert.deepEqual(pub.publicCards.map((c) => c.provider), ["Bolt"]);
  assert.equal(pub.toReview.length, 1);
  // a known offer first seen while review-only goes public once after approval, as its one card
  const ix2 = new OfferIndex(); routeCards(cards.slice(2, 3), ix2, true, NOW, () => null);
  const later = routeCards(cards.slice(3), ix2, false, NOW, () => null);
  assert.equal(later.publicCards.length, 1);
  assert.equal(routeCards(cards.slice(3), ix2, false, NOW, () => null).publicCards.length, 0);
  // a guard hit never goes public
  assert.equal(routeCards([card({ provider: "E", title_fa: "Eps model" })], new OfferIndex(), false, NOW, () => "key").publicCards.length, 0);
});

test("S-112: the one-card review list is rebuilt from the existing sealed review lines", async () => {
  const dir = await mkdtemp(join(tmpdir(), "s112-"));
  const secret = JSON.stringify({ vault_key: "test-vault-key-0123456789" });
  await mkdir(join(dir, "state/review"), { recursive: true });
  const lines = [0, 1, 2].map((r) => seal({ at: `2026-12-20T1${r}:00:00Z`, review_only: true, cards: stealth.map((s) => ({ candidate: card({ ...s, expires_at: "2026-11-06" }), guard: null })) }, secret));
  await writeFile(join(dir, AI_REVIEW_PATH), lines.join("\n") + "\n");
  const ix = await loadOfferIndex(dir, secret, NOW);
  assert.equal(ix.offers.length, 1);
  assert.equal(ix.offers[0]!.copies, 14);
  assert.equal(ix.offers[0]!.label, EXPIRED_LABEL_FA);
  assert.doesNotMatch(await readFile(join(dir, AI_REVIEW_PATH), "utf8"), /Stealth/); // nothing readable on the data branch
});
