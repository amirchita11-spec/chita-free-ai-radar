// Safety rule 7: keys and tokens are masked in reports, raw data and the status file.
const PATTERNS: RegExp[] = [
  /\bsk-(?:or-|proj-|ant-)?[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bgsk_[A-Za-z0-9]{20,}/g,
  /\bxox[abpr]-[A-Za-z0-9-]{10,}/g,
  /\bhf_[A-Za-z0-9]{20,}/g,
  /\b\d{8,10}:[A-Za-z0-9_-]{30,}\b/g, // telegram bot token
  /\bBearer\s+[A-Za-z0-9._-]{16,}/gi,
  /\b(?:api[_-]?key|token|secret|password)\s*[:=]\s*["']?[A-Za-z0-9._-]{12,}/gi,
];

export function mask(text: string): string {
  let out = text;
  for (const re of PATTERNS) out = out.replace(re, (m) => `${m.slice(0, 4)}…[masked]`);
  return out;
}
