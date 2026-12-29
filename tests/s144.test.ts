import { test } from "node:test";
import assert from "node:assert/strict";
import { auditDomain, domainNameKeys, offerDomains, runAudit, sightings, toolNameKeys, type InspectorPost } from "../src/audit.js";

const post = (p: Partial<InspectorPost>): InspectorPost => ({ inspector: "bx-01", url: "u", at: "2026-12-26T16:00:00Z", text: "Free cloud Linux PC, free tier", links: [], ...p });

test("shared hosting: the whole host is the offer", () => {
  assert.equal(auditDomain("https://foo.github.io/x"), "foo.github.io");
  assert.equal(auditDomain("https://a.pages.dev"), "a.pages.dev");
  assert.equal(auditDomain("https://www.acme.ai/free"), "acme.ai");
  assert.deepEqual(offerDomains(["https://foo.github.io", "https://bar.github.io"]), ["foo.github.io", "bar.github.io"]);
});

test("name keys: short names never used", () => {
  assert.deepEqual(domainNameKeys("pc.place"), ["name:pcplace"]);
  assert.deepEqual(toolNameKeys("PC Place"), ["name:pcplace"]);
  assert.deepEqual(toolNameKeys("Kimi"), []);
  assert.ok(toolNameKeys("freellm.net").includes("name:freellm"));
});

test("a card that links to a list site matches the tool's own domain by name", async () => {
  const seen = sightings([], new Set(), [{ domain: "ximilo.com", first_seen: "2026-12-21T00:00:00Z", name: "PC Place" }]);
  const { rows } = await runAudit([post({ links: ["https://pc.place/"] })], seen, async () => "offer");
  assert.equal(rows.length, 1); assert.equal(rows[0]!.had, true); assert.equal(rows[0]!.domain, "pc.place"); assert.ok(rows[0]!.lead_h! > 100);
});

test("a card's official evidence page domain is matched too", async () => {
  const seen = sightings([], new Set(), [{ domain: "freellm.net", first_seen: "2026-12-25T00:00:00Z", name: "Some Tool", official: ["https://sometool.dev/pricing"] }]);
  const { rows } = await runAudit([post({ links: ["https://sometool.dev/"] })], seen, async () => "offer");
  assert.equal(rows[0]!.had, true);
});

test("two pages on one shared host do not match each other", async () => {
  const seen = sightings([], new Set(), [{ domain: auditDomain("https://other.github.io/"), first_seen: "2026-12-20T00:00:00Z", name: "Other" }]);
  const { rows } = await runAudit([post({ links: ["https://mine.github.io/"] })], seen, async () => "offer");
  assert.equal(rows[0]!.had, false);
});

test("an unrelated name does not match", async () => {
  const seen = sightings([], new Set(), [{ domain: "gonkabroker.com", first_seen: "2026-12-20T00:00:00Z", name: "Gonka Broker" }]);
  const { rows } = await runAudit([post({ links: ["https://gonka-api.org/"] })], seen, async () => "offer");
  assert.equal(rows[0]!.had, false);
});
