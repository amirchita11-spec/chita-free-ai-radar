// س-۱۲۷ (answer 88): the Telegram run. OFF unless config/telegram.json says enabled AND the three secrets exist; even
// then nothing reaches the channel without the manager's button press. State is sealed on the data branch.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadOfferIndex } from "../radar.js";
import { applyManualTests, withGate, withReview } from "../ai/depth.js";
import { recheckRequirements } from "../ai/details.js";
import { guardReason } from "../output/review.js";
import { parseSensitive } from "../lib/sensitive.js";
import { hasVaultKey, seal, unseal } from "../lib/vault.js";
import { emptyTgState, enqueue, realTgHttp, runTelegram, type TgState } from "./index.js";

export const TG_STATE_PATH = "state/telegram.enc";
const cfg = JSON.parse(await readFile(new URL("../../../config/telegram.json", import.meta.url), "utf8")) as { enabled?: boolean };
const env = { token: process.env.TELEGRAM_BOT_TOKEN ?? "", channel: process.env.TELEGRAM_CHANNEL_ID ?? "", admin: process.env.TELEGRAM_ADMIN_CHAT_ID ?? "" };
const secret = process.env.RADAR_SENSITIVE;
const missing = Object.entries(env).filter(([, v]) => !v.trim()).map(([k]) => k);
if (!cfg.enabled || missing.length || !hasVaultKey(secret)) {
  console.log(`telegram: off (enabled ${!!cfg.enabled}, secrets missing ${missing.length}, vault ${hasVaultKey(secret)})`);
  process.exit(0);
}
const dataDir = process.env.RADAR_DATA_DIR ?? "data-branch";
const sens = parseSensitive(secret!);
let st: TgState = emptyTgState();
try { const l = (await readFile(join(dataDir, TG_STATE_PATH), "utf8")).trim(); if (l) st = unseal<TgState>(l, secret!); } catch { /* first run */ }
const now = new Date();
const ix = await loadOfferIndex(dataDir, secret!, now);
const cards = ix.offers.filter((o) => !o.label).map((o) => withGate(withReview(recheckRequirements(ix.manual.length ? applyManualTests(o.card, ix.manual) : o.card).card)))
  .filter((c) => !(c.gate_missing ?? []).length && !guardReason(JSON.stringify(c), sens));
const added = enqueue(st, cards, now.toISOString());
for (const p of st.posts) if (p.status === "new" && guardReason(p.text, sens)) { p.status = "failed"; p.error = "guard"; }
const r = await runTelegram(st, realTgHttp(env.token), { admin: env.admin, channel: env.channel }, now);
await writeFile(join(dataDir, TG_STATE_PATH), seal(st, secret!) + "\n", "utf8");
console.log(`telegram: new ${added}, asked ${r.asked}, approved ${r.approved}, rejected ${r.rejected}, sent ${r.sent}, retry ${r.retry}, failed ${r.failed}`);
