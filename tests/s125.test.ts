import { test } from "node:test";
import assert from "node:assert/strict";
import { applyManualTests, hasRealTest, withGate, withReview, type ManualTest } from "../src/ai/depth.js";
import { renderCard32 } from "../src/output/card32.js";
import { applyCardRules } from "../src/output/cards.js";
import type { Candidate } from "../src/ai/types.js";

const LOCK: ManualTest = { at: "2026-12-24T19:20:00+03:30", item_id: "x9", field: "guide_lock", v: JSON.stringify({ steps: ["Sakana Code را نصب کنید.", "از داخل برنامه وارد شوید.", "با ورود از داخل برنامه، ۱۰ دلار اعتبار می‌گیری."], tip: "موجودی را می‌شود در کنسول دید." }), quote: "accounts that sign in to the Sakana API Platform from Sakana Code ... receive $10 in credits", url: "https://sakana.ai/code/" };

test("س-۱۲۵: a guide lock replaces any rebuilt guide, keeps its quote, and is not a test", () => {
  const c = { item_id: "x9", provider: "Sakana AI", title_fa: "t", guide_fa: ["به کنسول بروید.", "کلید بسازید.", "استفاده کنید."], guide_official: true, evidence: { guide: "create an API key" } } as unknown as Candidate;
  const out = applyManualTests(c, [LOCK]);
  assert.deepEqual(out.guide_fa, JSON.parse(LOCK.v).steps);
  assert.equal(out.guide_locked, true);
  assert.equal(out.guide_url, "https://sakana.ai/code/");
  assert.equal(out.evidence?.guide, LOCK.quote);
  assert.equal(out.guide_tip_fa, "موجودی را می‌شود در کنسول دید.");
  assert.equal(hasRealTest(out), false);
  assert.ok(!out.tested);
});

test("س-۱۲۵: a lock without a quote or with fewer than 3 steps is ignored", () => {
  const c = { item_id: "x9", title_fa: "t", guide_fa: ["a", "b", "c"] } as unknown as Candidate;
  assert.deepEqual(applyManualTests(c, [{ ...LOCK, quote: undefined }]).guide_fa, ["a", "b", "c"]);
  assert.deepEqual(applyManualTests(c, [{ ...LOCK, v: JSON.stringify({ steps: ["a", "b"] }) }]).guide_fa, ["a", "b", "c"]);
});

test("س-۱۲۵: the tip renders as an optional note, not a step", () => {
  const c0 = { item_id: "x9", provider: "Sakana AI", title_fa: "آفر", what_you_get_fa: "۱۰ دلار اعتبار", kind: "tool", category: "temporary_or_conditional", sources: [{ url: "https://sakana.ai/code/" }], official_url: "https://sakana.ai/code/", first_seen: "2026-12-21T00:00:00Z", guide_fa: [], conditions_fa: [], access: ["app"], requirements: {} } as unknown as Candidate;
  const c = withGate(withReview(applyManualTests(c0, [LOCK])));
  const v = applyCardRules(c, { title: "", text: "", url: "" } as never, false);
  assert.ok(v.card, (v as { reason?: string }).reason)
  const t = renderCard32(c, v.card);
  assert.match(t, /نکته‌ی اختیاری: موجودی را می‌شود در کنسول دید\./);
  assert.match(t, /۳\. با ورود از داخل برنامه، ۱۰ دلار اعتبار می‌گیری\./);
});
