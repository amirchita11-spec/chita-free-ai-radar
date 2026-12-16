// URL cleaning and safety (SPEC §10 rules 5 and 7, D-050).
import { isIP } from "node:net";

const LOCAL_SUFFIXES = [".local", ".localhost", ".internal", ".lan", ".home", ".corp", ".intranet", ".home.arpa"];

export function isPrivateIp(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const p = ip.split(".").map(Number);
    const [a = 0, b = 0, c = 0] = p;
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0 && c === 0) ||
      (a === 198 && (b === 18 || b === 19))
    );
  }
  if (v === 6) {
    const s = ip.toLowerCase().replace(/^\[|\]$/g, "");
    if (s === "::" || s === "::1") return true;
    const mapped = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped?.[1]) return isPrivateIp(mapped[1]);
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(s);
  }
  return false;
}

/** Syntax-level check: public http(s) URL on a default port, no credentials, no local names. */
export function isPublicUrl(raw: string): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  if (u.username || u.password) return false;
  if (u.port && u.port !== "80" && u.port !== "443") return false;
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || !host.includes(".") && isIP(host) === 0) return false;
  if (LOCAL_SUFFIXES.some((s) => host.endsWith(s))) return false;
  if (isIP(host) && isPrivateIp(host)) return false;
  return true;
}

export function hostOf(raw: string): string | null {
  try { return new URL(raw).hostname.toLowerCase().replace(/^www\./, ""); } catch { return null; }
}

/** Suffix match: "github.com" matches "gist.github.com" but not "notgithub.com". */
export function hostMatches(host: string, list: string[]): boolean {
  const h = host.toLowerCase().replace(/^www\./, "");
  return list.some((d) => h === d || h.endsWith("." + d));
}

/** Removes referral, invite and tracking parameters. Keeps the fragment (change feeds use it). */
export function cleanUrl(raw: string, stripParams: string[]): string | null {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const res = stripParams.map((p) => new RegExp(`^(?:${p})$`, "i"));
  for (const name of [...u.searchParams.keys()]) {
    if (res.some((re) => re.test(name))) u.searchParams.delete(name);
  }
  u.hostname = u.hostname.toLowerCase();
  return u.toString();
}

/** D-050: host + path, no query, no fragment, no trailing slash, no "www.". */
export function normalizeKey(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  let path = u.pathname;
  try { path = decodeURI(path); } catch { /* keep encoded */ }
  path = path.replace(/\/+$/, "");
  return host + path;
}
