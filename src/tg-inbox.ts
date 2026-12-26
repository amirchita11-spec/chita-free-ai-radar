// س-۱۳۹ (Q93): the hourly radar's side of the read-only Telegram reader. The reader (tg-reader/read.mjs, its own
// workflow) leaves new posts in the sealed inbox on the data branch; here they become sources tr-NN (names only in the
// sealed list config/tg-reader-list.enc) and the inbox is emptied of what was taken. Nothing happens while
// config/tg-reader.json has "enabled": false.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Draft, SourceConfig } from "./lib/types.js";
import { hasVaultKey, seal, unseal } from "./lib/vault.js";

export const TG_READER_CFG_URL = new URL("../../config/tg-reader.json", import.meta.url);
export const TG_READER_LIST_URL = new URL("../../config/tg-reader-list.enc", import.meta.url);
export const TG_INBOX_PATH = "state/review/tg-inbox.enc";
export const TG_READER_ID = /^tr-\d{2}$/;
const HANDLE = /^[A-Za-z][A-Za-z0-9_]{3,31}$/;

export interface TgReaderList { at: string; channels: { id: string; handle: string }[] }
export interface TgInbox { at: string | null; channels: Record<string, { last_id: number; drafts: Draft[] }> }

let inboxDrafts = new Map<string, Draft[]>();
/** The drafts the reader left for one tr-NN source (the collector's answer). */
export const tgInboxDrafts = (id: string): Draft[] => inboxDrafts.get(id) ?? [];

export async function tgReaderEnabled(path: URL | string = TG_READER_CFG_URL): Promise<boolean> {
  try { return (JSON.parse(await readFile(path, "utf8")) as { enabled?: unknown }).enabled === true; } catch { return false; }
}

export async function loadTgReaderList(secret: string | undefined, path: URL | string = TG_READER_LIST_URL): Promise<TgReaderList | null> {
  if (!hasVaultKey(secret)) return null;
  try { const l = unseal<TgReaderList>((await readFile(path, "utf8")).trim(), secret); return { at: l.at, channels: (l.channels ?? []).filter((c) => TG_READER_ID.test(c.id) && HANDLE.test(c.handle)).slice(0, 8) }; } catch { return null; }
}

export function tgReaderSources(list: TgReaderList | null): SourceConfig[] {
  return (list?.channels ?? []).map((c) => ({ id: c.id, group: "dal", type: "telegram_channel", collector: "tg_inbox", url: `https://t.me/${c.handle}`, weight: 2, enabled: true, needs_bypass: false, sensitive: true } satisfies SourceConfig));
}
export const tgReaderNames = (list: TgReaderList | null): string[] => (list?.channels ?? []).map((c) => c.handle);

/** Load the inbox before collecting. */
export async function loadTgInbox(dataDir: string, secret: string): Promise<TgInbox | null> {
  try { const ib = unseal<TgInbox>((await readFile(join(dataDir, TG_INBOX_PATH), "utf8")).trim(), secret); inboxDrafts = new Map(Object.entries(ib.channels).map(([k, v]) => [k, v.drafts ?? []])); return ib; } catch { inboxDrafts = new Map(); return null; }
}
/** After collecting: the taken drafts leave the inbox (last_id stays, so the reader does not read them again). */
export async function emptyTgInbox(dataDir: string, secret: string, ib: TgInbox, taken: string[]): Promise<void> {
  for (const id of taken) if (ib.channels[id]) ib.channels[id] = { last_id: ib.channels[id]!.last_id, drafts: [] };
  await writeFile(join(dataDir, TG_INBOX_PATH), seal(ib, secret) + "\n", "utf8");
}
