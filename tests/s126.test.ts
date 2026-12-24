import { test } from "node:test";
import assert from "node:assert/strict";
import { apiAddressShape, cleanApiAddress, normalizeCard } from "../src/ai/depth.js";
import type { Candidate } from "../src/ai/types.js";

test("س-۱۲۶: API addresses are stored clean (Persian comma, Latin punctuation, spaces, zero-width marks)", () => {
  for (const raw of ["https://inferaft.com/v1،", "https://inferaft.com/v1,", " https://inferaft.com/v1. ", "«https://inferaft.com/v1»", "https://inferaft.com/v1\u200c", "(https://inferaft.com/v1);", "https://inferaft.com/v1؛"]) assert.equal(cleanApiAddress(raw), "https://inferaft.com/v1", raw);
  assert.equal(cleanApiAddress("http://x.com/v1"), null);
  assert.equal(cleanApiAddress("https://x.com/v1 extra"), null);
  assert.equal(apiAddressShape("https://inferaft.com/v1،"), false);
  assert.equal(apiAddressShape("https://inferaft.com/v1"), true);
});

test("س-۱۲۶: normalizeCard cleans a stored address; a broken one becomes empty", () => {
  const base = { item_id: "a", kind: "api_key", title_fa: "t", evidence: { key_base_url: "base url: https://inferaft.com/v1" } } as unknown as Candidate;
  assert.equal(normalizeCard({ ...base, key_info: { where: null, base_url: "https://inferaft.com/v1،", model: null, openai_compatible: "unchecked" } }).key_info?.base_url, "https://inferaft.com/v1");
  const bad = normalizeCard({ ...base, key_info: { where: null, base_url: "inferaft dot com", model: null, openai_compatible: "unchecked" } });
  assert.equal(bad.key_info?.base_url, null);
  assert.equal(bad.evidence?.key_base_url, undefined);
});
