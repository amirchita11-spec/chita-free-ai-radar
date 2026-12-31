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
  // س-۱۴۷: Zhipu-style key (32 hex, a dot, 16 letters/digits)
  /\b[0-9a-f]{32}\.[A-Za-z0-9]{12,20}\b/g,
];
// س-۱۴۷: a key hidden in Base64 (forum posts write "base64 key: c2st…"): a Base64 run whose decoded text holds a key,
// a token parameter, or a short "sk-…" string is masked whole.
const B64 = /(?<![A-Za-z0-9+/=_-])[A-Za-z0-9+/]{12,}={0,2}(?![A-Za-z0-9+/=_-])/g;
const DECODED_HINT = /\bsk-[A-Za-z0-9_-]{6,}|[?&]token=[A-Za-z0-9]{8,}|\b[0-9a-f]{32}\.[A-Za-z0-9]{8,}/;
// س-۱۴۷: an email followed by a password-like word (a shared account "user@x.com Passw0rd!") keeps the email, masks the word
const EMAIL_PASS = /(\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b)([\s:|/,-]{1,3})((?=\S*[A-Za-z])(?=\S*\d)\S{8,64})/g;

function decodes(b: string): boolean {
  if (b.length % 4 === 1) return false;
  try {
    const t = Buffer.from(b, "base64").toString("latin1");
    if (!/^[\x20-\x7e]{6,}$/.test(t)) return false;
    return DECODED_HINT.test(t) || PATTERNS.some((re) => { re.lastIndex = 0; const hit = re.test(t); re.lastIndex = 0; return hit; });
  } catch { return false; }
}

export function mask(text: string): string {
  let out = text;
  for (const re of PATTERNS) out = out.replace(re, (m) => `${m.slice(0, 4)}…[masked]`);
  out = out.replace(B64, (m) => (decodes(m) ? `${m.slice(0, 4)}…[masked]` : m));
  out = out.replace(EMAIL_PASS, (_m, e: string, sep: string, p: string) => (/^[A-Za-z]+$|^\d+$/.test(p) || /…\[masked\]/.test(p) ? `${e}${sep}${p}` : `${e}${sep}${p.slice(0, 2)}…[masked]`));
  return out;
}

/** س-۱۴۷: true when a text still holds something mask() would hide. */
export function holdsKey(text: string): boolean { return mask(text) !== text; }

/** س-۱۴۸ (manager 2026-12-31, item 1-f): the key gate for source code and config. The generic "secret = …" pattern is
 * skipped when its value is a program name (process.env.X, a.b.c), so code that only reads a secret by name passes. */
export function keysInCode(text: string): string[] {
  const hits: string[] = [];
  const generic = PATTERNS[PATTERNS.length - 2]!;
  for (const re of PATTERNS) {
    re.lastIndex = 0;
    for (const m of text.matchAll(new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g"))) {
      if (re === generic && /[:=]\s*["']?(?:process\.env|[A-Za-z_$][\w$]*\.[\w$.]+|[A-Za-z_$][\w$]*\()/.test(m[0])) continue;
      if (re === generic && /^[A-Za-z_$][\w$]*$/.test(m[0].replace(/^.*[:=]\s*["']?/, "")) && !/\d/.test(m[0].replace(/^.*[:=]/, ""))) continue;
      hits.push(m[0]);
    }
  }
  for (const m of text.matchAll(B64)) if (decodes(m[0])) hits.push(m[0]);
  return hits;
}
