import { test } from "node:test";
import assert from "node:assert/strict";
import { extraHandles, listHandles, textUrls, looksLikeOffer, offerDomains, ownHandle, runAudit, sightings, summarize, type InspectorPost } from "../src/audit.js";
import { auditNames } from "../src/leakcheck.js";
import { scanDir } from "../src/leakcheck.js";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RawRow } from "../src/lead.js";

const raw = (p: Partial<RawRow>): RawRow => ({ id: "r", source_id: "src-a", published_at: null, collected_at: "2026-12-25T10:00:00Z", group_key: null, provider: null, links: [], ...p });
const post = (p: Partial<InspectorPost>): InspectorPost => ({ inspector: "bx-01", url: "u", at: "2026-12-25T12:00:00Z", text: "Free credits for everyone", links: [], ...p });

test("generic hosts are never an offer's domain", () => {
  assert.deepEqual(offerDomains(["https://t.me/x/1", "https://x.com/a/status/1", "https://console.acme.ai/keys", "https://github.com/a/b"]), ["acme.ai"]);
});

test("had earlier: positive lead in hours, from the first non-inspector source", () => {
  const seen = sightings([raw({ source_id: "src-a", links: ["https://acme.ai/free"], collected_at: "2026-12-25T09:00:00Z" }), raw({ source_id: "bx-01", links: ["https://acme.ai/free"], collected_at: "2026-12-25T08:00:00Z" })], new Set(["bx-01"]));
  return runAudit([post({ links: ["https://acme.ai/free"] })], seen, null).then(({ rows }) => {
    assert.equal(rows.length, 1); assert.equal(rows[0]!.had, true); assert.equal(rows[0]!.lead_h, 3); assert.equal(rows[0]!.ours!.source_id, "src-a"); assert.equal(rows[0]!.late, false);
  });
});

test("had later: counted as had but late (read late)", async () => {
  const seen = sightings([raw({ links: ["https://acme.ai"], collected_at: "2026-12-25T14:00:00Z" })], new Set());
  const { rows } = await runAudit([post({ links: ["https://acme.ai"] })], seen, null);
  assert.equal(rows[0]!.late, true); assert.equal(rows[0]!.reason, "late"); assert.equal(rows[0]!.lead_h, -2);
});

test("stored card first_seen counts as a sighting", async () => {
  const seen = sightings([], new Set(), [{ domain: "acme.ai", first_seen: "2026-12-20T00:00:00Z" }]);
  const { rows } = await runAudit([post({ links: ["https://acme.ai"] })], seen, null);
  assert.equal(rows[0]!.had, true); assert.equal(rows[0]!.ours!.source_id, "card");
});

test("miss: Gemini decides offer or news; no Gemini = unclassified but still a miss with a suggestion", async () => {
  const seen = sightings([], new Set());
  const a = await runAudit([post({ links: ["https://newco.dev/promo"] })], seen, async () => "not_offer");
  assert.equal(a.rows.length, 0);
  const b = await runAudit([post({ links: ["https://newco.dev/promo"] })], seen, async () => "offer");
  assert.equal(b.rows[0]!.reason, "no_source"); assert.equal(b.rows[0]!.suggest, "newco.dev");
  const c = await runAudit([post({ links: ["https://newco.dev/promo"] })], seen, null);
  assert.equal(c.unclassified, 1); assert.equal(c.rows.length, 1);
});

test("only an X link: reason x_only; posts without offer words are skipped", async () => {
  const seen = sightings([], new Set());
  const { rows } = await runAudit([post({ links: ["https://x.com/acme/status/123"] }), post({ text: "Our new office", links: ["https://acme.ai"] })], seen, null);
  assert.equal(rows.length, 1); assert.equal(rows[0]!.reason, "x_only");
  assert.ok(looksLikeOffer("اعتبار رایگان ۱۰ دلاری")); assert.ok(!looksLikeOffer("hello world"));
});

test("one row per inspector and domain; summary numbers", async () => {
  const seen = sightings([raw({ links: ["https://acme.ai"], collected_at: "2026-12-25T10:00:00Z" })], new Set());
  const { rows } = await runAudit([post({ links: ["https://acme.ai"] }), post({ url: "u2", links: ["https://acme.ai/x"] }), post({ inspector: "bx-02", links: ["https://acme.ai"] }), post({ links: ["https://x.com/a/status/9"] })], seen, null);
  assert.equal(rows.length, 3);
  const s = summarize("2026-12-26", "t", rows, 4, { bench: 2, extra: 0, own: false }, 0, 0);
  assert.equal(s.offers, 3); assert.equal(s.had, 2); assert.equal(s.coverage_pct, 66.7); assert.equal(s.median_lead_h, 2); assert.equal(s.miss_reasons.x_only, 1);
});

test("inspector channel names: own channel only as public @username; secret list capped at 8; guarded by the leak check", async () => {
  assert.equal(ownHandle("@my_channel"), "my_channel"); assert.equal(ownHandle("-1001234567890"), null); assert.equal(ownHandle(""), null);
  const secret = JSON.stringify({ vault_key: "x".repeat(20), audit_channels: ["alpha_chan", "bad name", ...Array.from({ length: 10 }, (_, i) => `chan_${i}xx`)] });
  const ex = extraHandles(secret); assert.equal(ex.length, 8); assert.ok(!ex.includes("bad name"));
  const names = auditNames(secret, "@my_channel");
  assert.ok(names.includes("my_channel") && names.includes("alpha_chan"));
  const dir = await mkdtemp(join(tmpdir(), "s132-")); await writeFile(join(dir, "status.json"), '{"audit":{"note":"seen on t.me/alpha_chan"}}');
  const r = await scanDir(dir, { sources: [], avoid: [], names });
  assert.equal(r.hits.length, 1);
});

test("س-۱۳۳: sealed list keeps valid usernames, own first, at most 8 others; plain-text links count", async () => {
  const l = listHandles({ own: "my_channel", channels: ["my_channel", "bad name", ...Array.from({ length: 10 }, (_, i) => `chan_${i}xx`)] });
  assert.equal(l.own, "my_channel"); assert.equal(l.channels.length, 8); assert.ok(!l.channels.includes("my_channel"));
  assert.deepEqual(textUrls("see https://acme.ai/free. now"), ["https://acme.ai/free"]);
  const { rows } = await runAudit([post({ text: "Free credits https://acme.ai/free", links: [] })], sightings([], new Set()), async () => "offer");
  assert.equal(rows[0]!.domain, "acme.ai");
});
