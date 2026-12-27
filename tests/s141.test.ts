// س-۱۴۱ (manager 2026-12-27 19:33): public Telegram channels as alarms only, in the sealed bridge list (ub-NN).
import { test } from "node:test";
import assert from "node:assert/strict";
import { bridgeGateMissing, bridgeSources, judgeBridgeRead, suspiciousLink, type BridgeList } from "../src/bridge.js";
import { kindOf } from "../src/ai/queue.js";
import type { SourceState } from "../src/lib/types.js";

const list: BridgeList = { at: "2026-12-27T16:10:00Z", bridges: [{ id: "ub-06", company: "(channel)", provider: "t.me", collector: "telegram", url: "https://t.me/s/example_alarm", names: ["example_alarm"], brand: [], official_hosts: [] }] };

test("a Telegram alarm is a sensitive, lead-only, low-trust, paced channel source", () => {
  const s = bridgeSources(list)[0]!;
  assert.equal(s.type, "telegram_channel"); assert.equal(s.collector, "telegram");
  assert.ok(s.sensitive && s.lead_only && s.low_trust && s.paced);
  assert.equal(kindOf(s.collector, s.group), "channel");
});

test("with no brand, only punycode or bare-IP links are suspicious", () => {
  const b = { brand: [], official_hosts: [] };
  assert.equal(suspiciousLink("https://inferaft.com/pricing", b), false);
  assert.equal(suspiciousLink("https://openai.com/blog/x", b), false);
  assert.equal(suspiciousLink("http://203.0.113.9/free", b), true);
  assert.equal(suspiciousLink("https://xn--pple-43d.com/", b), true);
});

test("its posts are early warnings only and a card from it alone needs the official read", () => {
  const s = bridgeSources(list)[0]!;
  const st = {} as SourceState;
  const j = judgeBridgeRead(s, st, [{ url: "https://t.me/example_alarm/5", title: "t", text: "free credits https://inferaft.com", links: [], published_at: new Date().toISOString() } as never], new Date());
  assert.equal(j.off, null); assert.ok(j.drafts[0]!.flags!.includes("bridge_unofficial"));
  assert.ok(bridgeGateMissing({ sources: ["ub-06"], official_read_at: null } as never).length === 1);
});
