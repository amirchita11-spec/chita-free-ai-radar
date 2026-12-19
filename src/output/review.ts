// S-099 (manager, 2026-12-19): a text the output guard rejects is neither thrown away nor fixed and published by
// itself. It goes to a private review list for the manager, with the reason (sensitive name, avoid address, key or
// referral link) and a copy in which the name, address, key and referral part are already hidden. The list is
// stored encrypted (the key comes from the repo secret RADAR_SENSITIVE), so the public data branch shows nothing.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { mask } from "../lib/mask.js";
import { isAvoided, leaksSensitive, scrub, type Sensitive } from "../lib/sensitive.js";

export type GuardReason = "sensitive_name" | "avoid_address" | "key" | "referral";
export const GUARD_REASON_FA: Record<GuardReason, string> = { sensitive_name: "اسم حساس", avoid_address: "نشانی فهرست پرهیز", key: "کلید", referral: "لینک دعوت" };
const REFERRAL = /[?&](?:ref|aff|invite|inv|referral|start)\w*=[^\s&#]*/gi;
const URLS = /https?:\/\/[^\s"'<>)\]]+|(?:t\.me|github\.com)\/[^\s"'<>)\]]+/g;

/** Why the guard rejects a text, or null when it may be published. */
export function guardReason(text: string, s: Sensitive): GuardReason | null {
  if ((text.match(URLS) ?? []).some((u) => isAvoided(u, s))) return "avoid_address";
  if (leaksSensitive(text, s)) return "sensitive_name";
  if (mask(text) !== text) return "key";
  if (/[?&](?:ref|aff|invite|inv|referral|start)\w*=/i.test(text)) return "referral";
  return null;
}

/** The copy kept for review: name, avoid address, key and referral part hidden. */
export function redactForReview(text: string, s: Sensitive): string {
  return scrub(mask(text), s).replace(REFERRAL, (m) => `${m[0]}[حذف‌شده]`);
}

export interface ReviewEntry { at: string; where: "site" | "telegram"; item_id: string; reason: GuardReason; text: string }

export class ReviewList {
  entries: ReviewEntry[] = [];
  counts: Record<GuardReason, number> = { sensitive_name: 0, avoid_address: 0, key: 0, referral: 0 };
  get total(): number { return this.entries.length; }
}

/** Guard for every site or Telegram output: the text when it is safe, else null and one entry in the review list. */
export function guardOrReview(text: string, s: Sensitive, list: ReviewList, ctx: { at: string; where: "site" | "telegram"; item_id: string }): string | null {
  const reason = guardReason(text, s);
  if (!reason) return text;
  list.counts[reason]++;
  list.entries.push({ ...ctx, reason, text: redactForReview(text, s) });
  return null;
}

function keyFrom(secret: string): Buffer {
  let canon = secret.trim();
  try { canon = JSON.stringify(JSON.parse(canon)); } catch { /* not JSON: use as is */ }
  return createHash("sha256").update("chita-guard-review-v1\n").update(canon).digest();
}

/** One encrypted line (AES-256-GCM) per run; nothing readable without the secret. */
export function sealReview(entries: ReviewEntry[], secret: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", keyFrom(secret), iv);
  const body = Buffer.concat([c.update(JSON.stringify(entries), "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64");
}

export function openReview(line: string, secret: string): ReviewEntry[] {
  const b = Buffer.from(line, "base64");
  const d = createDecipheriv("aes-256-gcm", keyFrom(secret), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8")) as ReviewEntry[];
}

export const REVIEW_PATH = "state/review/guard-rejected.enc";

/** Called once at the end of every run that publishes (site, Telegram): appends one sealed line to the review file
 * on the data branch and returns the counts for the status file and the report. Without the secret nothing
 * readable can be stored, so only the counts are kept. */
export async function saveReview(dataDir: string, list: ReviewList, secret: string | undefined): Promise<{ total: number; by_reason: Record<GuardReason, number>; stored: boolean }> {
  const out = { total: list.total, by_reason: { ...list.counts }, stored: false };
  if (!list.total || !secret?.trim()) return out;
  const { appendFile, mkdir } = await import("node:fs/promises");
  const { dirname, join } = await import("node:path");
  const file = join(dataDir, REVIEW_PATH);
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, sealReview(list.entries, secret) + "\n", "utf8");
  out.stored = true;
  return out;
}
