// س-۱۲۰ (manager, 2026-12-23, answer of question 79): the leak test reaches the data branch too. Every stored text on
// the data branch (pages, raw posts, state files; sealed .enc files excepted, they are encrypted) is checked with the
// same sensitive list as the public repository test. Prints counts only (and the file path, never the name found);
// any hit fails, so scripts/data-branch.sh does not commit it.
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { leaksSensitive, parseSensitive, type Sensitive } from "./lib/sensitive.js";
import { AUDIT_LIST_PATH, extraHandles, listHandles, ownHandle, type AuditList } from "./audit.js";
import { hasVaultKey, unseal } from "./lib/vault.js";
import { bridgeNames, loadBridgeList } from "./bridge.js";

export async function scanDir(root: string, s: Sensitive): Promise<{ files: number; hits: string[] }> {
  const hits: string[] = [];
  let files = 0;
  const walk = async (d: string): Promise<void> => {
    for (const n of await readdir(d)) {
      if (n === ".git" || n === "node_modules") continue;
      const p = join(d, n);
      if ((await stat(p)).isDirectory()) { await walk(p); continue; }
      if (/\.(?:enc|bundle|zip|png|jpe?g|gif|webp)$/i.test(n)) continue;
      files++;
      if (leaksSensitive(await readFile(p, "utf8"), s)) hits.push(relative(root, p));
    }
  };
  await walk(root);
  return { files, hits };
}

/** س-۱۳۲: inspector channel names that must never appear unsealed. */
export function auditNames(secret: string | undefined, channel: string | undefined): string[] {
  const own = ownHandle(channel);
  return [...extraHandles(secret), ...(own ? [own] : [])].filter((n) => n.length >= 4);
}

/** س-۱۴۶: the full guarded list (sensitive names, inspector channels, sealed inspector list, bridge names), used by
 * the data leak test and by the audit before it writes the manager's channel posts to the public queue. */
export async function fullSensitive(dir: string, secret: string | undefined, channel: string | undefined): Promise<Sensitive> {
  const s0 = parseSensitive(secret);
  let listed: string[] = [];
  if (hasVaultKey(secret)) {
    try { const l = listHandles(unseal<AuditList>((await readFile(join(dir, AUDIT_LIST_PATH), "utf8")).trim(), secret)); listed = [...(l.own ? [l.own] : []), ...l.channels]; } catch { /* no list */ }
  }
  let bridges: string[] = [];
  try { bridges = bridgeNames(await loadBridgeList(secret)); } catch { /* no list */ }
  return { ...s0, names: [...s0.names, ...auditNames(secret, channel), ...listed, ...bridges] };
}

if (process.argv[1]?.endsWith("leakcheck.js")) {
  const dir = process.argv[2] ?? "data-branch";
  const s = await fullSensitive(dir, process.env.RADAR_SENSITIVE, process.env.TELEGRAM_CHANNEL_ID);
  if (!s.names.length) { console.log("data leak check: RADAR_SENSITIVE not set, skipped"); process.exit(0); }
  const r = await scanDir(dir, s);
  console.log(`data leak check: files ${r.files} hits ${r.hits.length}${r.hits.length ? ` (${r.hits.join(", ")})` : ""}`);
  if (r.hits.length) process.exit(1);
}
