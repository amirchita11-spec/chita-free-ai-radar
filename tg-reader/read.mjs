// س-۱۳۹ (Q93): read-only Telegram reader. OFF unless config/tg-reader.json has "enabled": true AND the three secrets
// exist AND the sealed channel list opens. Reads at most 8 public channels with getMessages only: never sends, never
// joins, never marks read. Writes the new posts (sealed) to the data branch inbox; the hourly radar reads them from there.
// Logs only counts and yes/no; never a secret, a session, a channel name or an address.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions/index.js";
import { seal, unseal, hasVaultKey } from "../dist/src/lib/vault.js";
import { parseSensitive, isAvoided } from "../dist/src/lib/sensitive.js";

const cfg = JSON.parse(await readFile(new URL("../config/tg-reader.json", import.meta.url), "utf8"));
const env = process.env;
const has = (k) => !!(env[k] ?? "").trim();
const secrets = { api_id: has("TG_READER_API_ID"), api_hash: has("TG_READER_API_HASH"), session: has("TG_READER_SESSION") };
const say = (o) => console.log(JSON.stringify({ tg_reader: { enabled: cfg.enabled === true, secrets: Object.fromEntries(Object.entries(secrets).map(([k, v]) => [k, v ? "هست" : "نیست"])), ...o } }));
if (cfg.enabled !== true) { say({ ran: "نه (خاموش)" }); process.exit(0); }
if (!secrets.api_id || !secrets.api_hash || !secrets.session) { say({ ran: "نه (راز کم است)" }); process.exit(0); }
const secret = env.RADAR_SENSITIVE;
if (!hasVaultKey(secret)) { say({ ran: "نه (کلید مهروموم نیست)" }); process.exit(0); }
let list;
try { list = unseal((await readFile(new URL("../config/tg-reader-list.enc", import.meta.url), "utf8")).trim(), secret); } catch { say({ ran: "نه (فهرست کانال نیست)" }); process.exit(0); }
const sens = parseSensitive(secret);
const HANDLE = /^[A-Za-z][A-Za-z0-9_]{3,31}$/;
const channels = (list.channels ?? []).filter((c) => /^tr-\d{2}$/.test(c.id) && HANDLE.test(c.handle) && !isAvoided(`https://t.me/${c.handle}`, sens)).slice(0, Math.min(8, cfg.max_channels ?? 8));
const dataDir = env.RADAR_DATA_DIR ?? "data-branch";
const inboxPath = join(dataDir, "state/review/tg-inbox.enc");
let inbox = { at: null, channels: {} };
try { inbox = unseal((await readFile(inboxPath, "utf8")).trim(), secret); } catch { /* first run */ }
const client = new TelegramClient(new StringSession(env.TG_READER_SESSION.trim()), Number(env.TG_READER_API_ID.trim()), env.TG_READER_API_HASH.trim(), { connectionRetries: 2 });
client.setLogLevel("none");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const [pmin, pmax] = cfg.pause_ms ?? [3000, 9000];
let read = 0, fresh = 0, failed = 0, stopped = "";
try {
  await client.connect();
  for (const c of channels) {
    const prev = inbox.channels[c.id] ?? { last_id: 0, drafts: [] };
    try {
      const msgs = await client.getMessages(c.handle, { limit: cfg.messages_per_channel ?? 30, minId: prev.last_id || undefined });
      const drafts = [];
      for (const m of msgs) {
        if (!m?.id || !m.message) continue;
        const links = [...new Set([...(m.message.match(/https?:\/\/[^\s"'<>)\]]+/g) ?? []), ...((m.entities ?? []).map((e) => e.url).filter(Boolean))])];
        drafts.push({ url: `https://t.me/${c.handle}/${m.id}`, title: m.message.replace(/\s+/g, " ").slice(0, 160), text: m.message.replace(/\s+/g, " ").slice(0, 1500), published_at: new Date(m.date * 1000).toISOString(), links });
      }
      const last = Math.max(prev.last_id, ...msgs.map((m) => m?.id ?? 0));
      // the inbox keeps only posts not yet taken by the radar (the radar empties a channel's drafts after reading)
      inbox.channels[c.id] = { last_id: last, drafts: [...prev.drafts, ...drafts].slice(-100) };
      read++; fresh += drafts.length;
    } catch (e) {
      failed++;
      if (/FLOOD_WAIT|420/.test(String(e?.message ?? e))) { stopped = "flood wait"; break; }
    }
    await sleep(pmin + Math.random() * (pmax - pmin));
  }
} catch { stopped = "connect failed"; }
finally { try { await client.disconnect(); } catch { /* ignore */ } }
inbox.at = new Date().toISOString();
await mkdir(dirname(inboxPath), { recursive: true });
await writeFile(inboxPath, seal(inbox, secret) + "\n", "utf8");
say({ ran: "بله", channels: channels.length, read, failed, new_posts: fresh, ...(stopped ? { stopped } : {}) });
