import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";

const root = new URL("../../", import.meta.url); // dist/tests → repo root

test("all config files are valid JSON", async () => {
  const files = (await readdir(new URL("config/", root))).filter((f) => f.endsWith(".json"));
  for (const f of ["sources.json", "blocklist.json", "ai-chain.json", "watch.json", "overrides.json"]) {
    assert.ok(files.includes(f), `missing config/${f}`);
  }
  for (const f of files) JSON.parse(await readFile(new URL(`config/${f}`, root), "utf8"));
});

test("offer schema uses a domains list (D-039)", async () => {
  const schema = JSON.parse(await readFile(new URL("config/schema/offer.schema.json", root), "utf8"));
  assert.equal(schema.properties.domains.type, "array");
  assert.deepEqual(schema.properties.domains.items.enum, ["text", "image", "video", "audio", "coding"]);
  assert.equal(schema.properties.domain, undefined);
});

test("no secret values in config", async () => {
  for (const f of await readdir(new URL("config/", root))) {
    if (!f.endsWith(".json")) continue;
    const txt = await readFile(new URL(`config/${f}`, root), "utf8");
    assert.doesNotMatch(txt, /(sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}|github_pat_|AIza[0-9A-Za-z_-]{30,}|\d{8,10}:[A-Za-z0-9_-]{30,})/);
  }
});
