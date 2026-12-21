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
    // Expand to 8 numbers so every spelling of one address is checked the same way (Q66).
    const g = expandIPv6(ip.toLowerCase().replace(/^\[|\]$/g, ""));
    if (!g) return true; // unreadable: treat as not public
    const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
    const zero = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
    if (zero(0, 8) || (zero(0, 7) && g[7] === 1)) return true; // :: and ::1
    if (zero(0, 6)) return isPrivateIp(v4(g[6]!, g[7]!)); // IPv4-compatible ::a.b.c.d
    if (zero(0, 5) && g[5] === 0xffff) return isPrivateIp(v4(g[6]!, g[7]!)); // IPv4-mapped ::ffff:a.b.c.d (also written ::ffff:7f00:1)
    if (zero(0, 4) && g[4] === 0xffff && g[5] === 0) return isPrivateIp(v4(g[6]!, g[7]!)); // IPv4-translated ::ffff:0:a.b.c.d
    if (g[0] === 0x64 && g[1] === 0xff9b && zero(2, 6)) return isPrivateIp(v4(g[6]!, g[7]!)); // NAT64 64:ff9b::a.b.c.d
    if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return true; // local-use NAT64
    if (g[0] === 0x2002) return isPrivateIp(v4(g[1]!, g[2]!)); // 6to4 carries an IPv4 address
    if (g[0] === 0x2001 && g[1] === 0) return true; // Teredo: hides its IPv4 address, never needed
    if (g[0] === 0x2001 && g[1] === 0xdb8) return true; // documentation range
    if (g[0] === 0x100 && zero(1, 4)) return true; // discard range
    const top = g[0]!;
    return (top & 0xfe00) === 0xfc00 || (top & 0xffc0) === 0xfe80 || (top & 0xffc0) === 0xfec0 || (top & 0xff00) === 0xff00;
  }
  return false;
}

/** "1:2::3" or "::ffff:1.2.3.4" → eight 16-bit numbers; null when it cannot be read. */
export function expandIPv6(s: string): number[] | null {
  let t = s.split("%")[0]!;
  const tail = t.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (tail?.[1]) {
    const p = tail[1].split(".").map(Number);
    if (p.length !== 4 || p.some((n) => !(n >= 0 && n <= 255))) return null;
    t = t.slice(0, -tail[1].length) + ((p[0]! << 8) | p[1]!).toString(16) + ":" + ((p[2]! << 8) | p[3]!).toString(16);
  }
  const halves = t.split("::");
  if (halves.length > 2) return null;
  const part = (x: string) => (x ? x.split(":") : []);
  const head = part(halves[0]!), rest = halves.length === 2 ? part(halves[1]!) : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const all = [...head, ...Array(fill).fill("0"), ...rest];
  if (all.length !== 8 || all.some((x) => !/^[0-9a-f]{1,4}$/.test(x))) return null;
  return all.map((x) => parseInt(x, 16));
}

/** Syntax-level check: public http(s) URL on a default port, no credentials, no local names. */
export function isPublicUrl(raw: string): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  if (u.username || u.password) return false;
  if (u.port && u.port !== "80" && u.port !== "443") return false;
  if (u.hostname.startsWith("[")) return false; // no IPv6 literal host at all: real sites use names (Q66, review 2026-12-21)
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, ""); // a trailing dot is the same name (Q66)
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
