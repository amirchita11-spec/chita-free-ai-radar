import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isRelayItem } from "../src/ai/safety.js";
import { finishScreen } from "../src/ai/screen.js";
import { settleSocial, socialQueue, bareLinkPost, type SocialRead, type PendingPost } from "../src/own-channel.js";
import { keepQuarantine, AI_QUARANTINE_PATH } from "../src/radar.js";
import { seal, unseal } from "../src/lib/vault.js";
import type { AiItem } from "../src/ai/types.js";

const item = (flags: string[], text: string): AiItem => ({ id: "i1", source_id: "jim-linuxdo", source_group: "jim", source_kind: "channel", url: "https://linux.do/t/1", title: "", text, links: [], flags, provider: null, published_at: null, collected_at: "2026-12-30T00:00:00Z", official_key: null });

test("3-c: a mixed forum post is a relay only when the AI or its words say so", () => {
  assert.equal(isRelayItem(["relay_forum"], "Vodafone Google AI Pro 2 months free", false), false);
  assert.equal(isRelayItem(["relay_forum"], "新开公益站，注册送 10 刀", false), true);
  assert.equal(isRelayItem(["relay_forum"], "anything", true), true);
  assert.equal(isRelayItem(["relay_hub"], "anything", false), true);
  const s = finishScreen(item(["relay_forum"], "Vodafone 送两个月 Google AI Pro"), { id: "i1", label: "free", relay_station: false, evidence: "Google AI Pro" });
  assert.equal(s.relay_station, false);
  const r = finishScreen(item(["relay_hub"], "new relay"), { id: "i1", label: "free", relay_station: false, evidence: "new relay" });
  assert.equal(r.relay_station, true);
});

const read = (id: string, status: number, text: string): SocialRead => ({ ref: { kind: "x", id, url: `https://x.com/a/status/${id}` }, status, text, links: [], challenge: false });
const post = (n: string, extra = "") => ({ url: `own:${n}`, at: `2026-12-2${n}T10:00:00Z`, text: `https://x.com/a/status/${n}00 ${extra}`, links: [] });

test("3-a: a post whose X link was not read waits; it never reaches the gate empty", () => {
  const res = settleSocial([post("1"), post("2")], [read("100", 200, "free credits")], "2026-12-30T00:00:00Z");
  assert.deepEqual(res.ready.map((p) => p.url), ["own:1"]);
  assert.deepEqual(res.waiting.map((p) => p.url), ["own:2"]);
  assert.equal(res.waiting[0]!.tries, 0);
});

test("3-a: waiting posts are read first, oldest first", () => {
  const pend: PendingPost[] = [{ ...post("5"), first: "2026-12-29T00:00:00Z", tries: 0 }, { ...post("3"), first: "2026-12-28T00:00:00Z", tries: 0 }];
  const q = socialQueue(pend, [post("7")]);
  assert.deepEqual(q.map((r) => r.id), ["300", "500", "700"]);
});

test("3-a: a gone link of a bare post is given up; a failed link waits until the third try", () => {
  const gone = settleSocial([post("1")], [read("100", 404, "")], "2026-12-30T00:00:00Z");
  assert.equal(gone.given_up.length, 1); assert.equal(gone.ready.length, 0);
  const withText = settleSocial([post("1", "Free GPU credits for students at the company page")], [read("100", 404, "")], "2026-12-30T00:00:00Z");
  assert.equal(withText.ready.length, 1);
  const f1 = settleSocial([post("1")], [read("100", 0, "")], "2026-12-30T00:00:00Z");
  assert.equal(f1.waiting[0]!.tries, 1);
  const f3 = settleSocial([{ ...post("1"), first: "x", tries: 2 }], [read("100", 0, "")], "2026-12-30T00:00:00Z");
  assert.equal(f3.given_up.length, 1);
  assert.equal(bareLinkPost("https://x.com/a/status/1"), true);
});

test("3-b: quarantine keeps the whole post sealed and lets go after 8 days", async () => {
  const dir = await mkdtemp(join(tmpdir(), "q-"));
  const secret = JSON.stringify({ vault_key: "k".repeat(64) });
  const q = (id: string, at: string) => ({ item_id: id, source_id: "s", url: "u", title: "t", text: "full text", drop: "gmail_2fa", layer: "keyword" as const, reason: "dropped: gmail_2fa (keyword layer)", at });
  await keepQuarantine(dir, [q("a", "2026-12-20T00:00:00Z"), q("b", "2026-12-29T00:00:00Z")], secret, new Date("2026-12-29T00:00:00Z"));
  const r = await keepQuarantine(dir, [q("c", "2026-12-30T00:00:00Z")], secret, new Date("2026-12-30T00:00:00Z"));
  assert.deepEqual(r, { kept: 2, expired: 1 });
  const line = (await readFile(join(dir, AI_QUARANTINE_PATH), "utf8")).trim();
  assert.ok(!line.includes("full text"));
  const v = unseal<{ items: { item_id: string; text: string }[] }>(line, secret);
  assert.deepEqual(v.items.map((x) => x.item_id), ["b", "c"]);
  assert.equal(v.items[0]!.text, "full text");
  void seal;
});
