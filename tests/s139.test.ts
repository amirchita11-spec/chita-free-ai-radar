// س-۱۳۹: Telegram reader built OFF; publishing channel never an inspector; bot check prints no secret.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tgReaderEnabled, tgReaderSources, loadTgReaderList, loadTgInbox, emptyTgInbox, tgInboxDrafts, TG_INBOX_PATH } from "../src/tg-inbox.js";
import { seal } from "../src/lib/vault.js";

const secret = JSON.stringify({ vault_key: "k".repeat(32), names: [], avoid: [] });

test("reader is off in the repo config", async () => {
  assert.equal(await tgReaderEnabled(), false);
  const cfg = JSON.parse(await readFile(new URL("../../config/tg-reader.json", import.meta.url), "utf8"));
  assert.equal(cfg.max_channels, 8);
});
test("sealed list: opaque ids, valid handles, at most 8; sources are sensitive tg_inbox", async () => {
  const d = await mkdtemp(join(tmpdir(), "tg-"));
  const chans = [{ id: "tr-01", handle: "goodchan" }, { id: "x", handle: "badid" }, { id: "tr-02", handle: "1bad" }, ...Array.from({ length: 10 }, (_, i) => ({ id: `tr-${String(i + 3).padStart(2, "0")}`, handle: `chan${i}abc` }))];
  await writeFile(join(d, "l.enc"), seal({ at: "2026-12-27", channels: chans }, secret));
  const l = await loadTgReaderList(secret, join(d, "l.enc"));
  assert.equal(l!.channels.length, 8);
  assert.ok(l!.channels.every((c) => /^tr-\d{2}$/.test(c.id)));
  const s = tgReaderSources(l);
  assert.ok(s.every((x) => x.sensitive === true && x.collector === "tg_inbox" && !x.id.includes(x.url.split("/").pop()!)));
});
test("inbox: radar takes the drafts and empties them, last id kept", async () => {
  const d = await mkdtemp(join(tmpdir(), "tg-"));
  await mkdir(join(d, "state/review"), { recursive: true });
  await writeFile(join(d, TG_INBOX_PATH), seal({ at: null, channels: { "tr-01": { last_id: 50, drafts: [{ url: "https://t.me/x/50", title: "t", text: "t", published_at: null, links: [] }] } } }, secret));
  const ib = await loadTgInbox(d, secret);
  assert.equal(tgInboxDrafts("tr-01").length, 1);
  await emptyTgInbox(d, secret, ib!, ["tr-01"]);
  const ib2 = await loadTgInbox(d, secret);
  assert.deepEqual(ib2!.channels["tr-01"], { last_id: 50, drafts: [] });
});
test("audit never gets the publishing channel; bot check prints yes/no only", async () => {
  const wf = await readFile(new URL("../../.github/workflows/audit.yml", import.meta.url), "utf8");
  assert.ok(!wf.includes("TELEGRAM_CHANNEL_ID"));
  const src = await readFile(new URL("../../src/audit-run.ts", import.meta.url), "utf8");
  assert.ok(!src.includes("process.env.TELEGRAM_CHANNEL_ID"));
  const chk = await readFile(new URL("../../src/telegram/check.ts", import.meta.url), "utf8");
  assert.ok(!/console\.log\([^)]*env\./.test(chk));
  assert.ok(!chk.includes('"sendMessage", { chat_id: env.TELEGRAM_CHANNEL_ID'));
});
test("reader script never sends, joins or marks read", async () => {
  const r = await readFile(new URL("../../tg-reader/read.mjs", import.meta.url), "utf8");
  for (const bad of ["sendMessage", "JoinChannel", "joinChannel", "ReadHistory", "markAsRead", "TELEGRAM_CHANNEL_ID"]) assert.ok(!r.includes(bad), bad);
});
