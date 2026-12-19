// Step 4 (manager, 2026-12-19 condition 1): everything private on the public data branch is stored encrypted
// (AES-256-GCM) with a key that comes only from the repo secret RADAR_SENSITIVE. When the secret holds a
// "vault_key" field the key comes from that field alone, so the manager can change the source lists in the secret
// without making the stored private files unreadable; otherwise from the whole secret (S-099 behaviour).
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export function vaultKey(secret: string): Buffer {
  let canon = secret.trim();
  try {
    const j = JSON.parse(canon) as { vault_key?: unknown };
    if (j && typeof j === "object" && typeof j.vault_key === "string" && j.vault_key.length >= 16) {
      return createHash("sha256").update("chita-vault-v2\n").update(j.vault_key).digest();
    }
    canon = JSON.stringify(j);
  } catch { /* not JSON: use as is */ }
  return createHash("sha256").update("chita-guard-review-v1\n").update(canon).digest();
}

/** One encrypted base64 line; nothing readable without the secret. */
export function seal(value: unknown, secret: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", vaultKey(secret), iv);
  const body = Buffer.concat([c.update(JSON.stringify(value), "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64");
}

export function unseal<T>(line: string, secret: string): T {
  const b = Buffer.from(line.trim(), "base64");
  const d = createDecipheriv("aes-256-gcm", vaultKey(secret), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8")) as T;
}

/** Step 4: private hunt files are written only when the secret holds its own vault_key (else a later change of the
 * secret would lock them). */
export function hasVaultKey(secret: string | undefined): secret is string {
  if (!secret?.trim()) return false;
  try { const j = JSON.parse(secret) as { vault_key?: unknown }; return typeof j.vault_key === "string" && j.vault_key.length >= 16; } catch { return false; }
}
