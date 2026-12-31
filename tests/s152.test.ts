import { test } from "node:test";
import assert from "node:assert/strict";
import type { Candidate } from "../src/ai/types.js";
import { withGate } from "../src/ai/depth.js";
import { relayCreditOk, RELAY_CREDIT_LABEL_FA, RELAY_CREDIT_WARNING_FA, RELAY_WARNING_FA } from "../src/ai/safety.js";
import { applyCardRules, telegramDraft } from "../src/output/cards.js";

const cand = (p: Partial<Candidate>): Candidate => ({
  id: "c", item_id: "i", title_fa: "توکن رایگان", provider: "relay-example.org", official_url: "https://relay-example.org/", category: "temporary_or_conditional", domains: ["text"],
  what_you_get_fa: "۱۰ میلیون توکن رایگان بعد از ثبت‌نام", expires_at: null, conditions_fa: [], activity_rule_fa: "نامعلوم", needs_vpn: "unknown", phone: "unknown", phone_country: null,
  card_needed: "unknown", steps_fa: [], status: "unverified", warning_level: "unofficial", warning_text_fa: RELAY_WARNING_FA, section: "warning", screen_label: "free", multi_account_converted: false,
  evidence: {}, sources: ["s"], first_seen: "Thu 2026-12-31 11:30 PM (UTC+03:30)", last_verified: null, ai: { screen: "", extract: "" }, kind: "api_key", ...p,
});
const item = { text: "free tokens", title: "", url: "https://relay-example.org/" };

test("س-۱۵۲: a relay with free tokens read on its own page becomes a full card with the relay label", () => {
  const c = withGate(cand({ official_read_at: "Thu 2026-12-31 11:30 PM (UTC+03:30)" }));
  assert.equal(c.section, "main"); assert.equal(c.relay_credit, true); assert.equal(c.warning_text_fa, RELAY_CREDIT_WARNING_FA);
  assert.notEqual(c.offer_type, "warning");
  const r = applyCardRules(c, item, false);
  assert.ok(r.card); assert.equal(r.card!.section, "main");
  assert.ok(r.card!.labels.includes(RELAY_CREDIT_LABEL_FA)); assert.ok(r.card!.body.includes(RELAY_CREDIT_WARNING_FA));
  assert.equal(telegramDraft(r.card!, "https://x"), null, "relay cards never go to Telegram");
});

test("س-۱۵۲: without its own page read, on another site, or selling stolen keys → stays a warning card", () => {
  for (const c0 of [cand({}), cand({ official_read_at: "x", official_url: "https://t.me/s/abc" }), cand({ official_read_at: "x", what_you_get_fa: "فروش کلیدهای لورفته" }), cand({ official_read_at: "x", provider: "v2ex", official_url: "https://www.v2ex.com/t/1" })]) {
    const c = withGate(c0);
    assert.equal(c.section, "warning"); assert.equal(c.relay_credit, undefined); assert.equal(c.warning_text_fa, RELAY_WARNING_FA);
  }
  assert.equal(relayCreditOk(cand({ official_read_at: "x", kind: "tool_app", title_fa: "ابزار نمونه", what_you_get_fa: "یک ابزار" }), true), false, "no tokens or credit → not promoted");
});

test("س-۱۵۲: ordinary cards are untouched", () => {
  const c = withGate(cand({ warning_level: "none", warning_text_fa: null, section: "main", provider: "example.ai", official_url: "https://example.ai/" }));
  assert.equal(c.section, "main"); assert.equal(c.relay_credit, undefined); assert.equal(c.warning_text_fa, null);
});

test("س-۱۵۲ item 2: channel #8 is an alarm bridge only (lead only, low trust, opaque id), never a direct card", async () => {
  const { bridgeSources, bridgeGateMissing } = await import("../src/bridge.js");
  const [s] = bridgeSources({ at: "2026-12-31T19:30:00Z", bridges: [{ id: "ub-09", company: "(telegram alarm channel)", provider: "t.me", collector: "telegram", url: "https://t.me/s/example_channel", names: ["example_channel"], brand: [], official_hosts: [] }] });
  assert.equal(s!.lead_only, true); assert.equal(s!.low_trust, true); assert.equal(s!.sensitive, true); assert.equal(s!.collector, "telegram");
  assert.deepEqual(bridgeGateMissing({ sources: ["ub-09"], official_read_at: undefined }).length, 1, "needs the official page read");
  assert.deepEqual(bridgeGateMissing({ sources: ["ub-09"], official_read_at: "2026-12-31T19:30:00Z" }), []);
});
