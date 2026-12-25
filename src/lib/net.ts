// Polite, safe HTTP for collectors: per-domain pacing (SPEC §6), public URLs only (rule 7),
// anti-bot detection (D-047), bounded size and time.
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isPrivateIp, isPublicUrl } from "./url.js";

export class AntiBotError extends Error {
  constructor(message: string, public status: number) { super(message); this.name = "AntiBotError"; }
}
export class HttpError extends Error {
  constructor(message: string, public status: number) { super(message); this.name = "HttpError"; }
}
export class BlockedUrlError extends Error {
  constructor(message: string) { super(message); this.name = "BlockedUrlError"; }
}

export interface FetchOpts { headers?: Record<string, string>; timeoutMs?: number; maxBytes?: number; /** س-۱۳۴: cut at maxBytes instead of failing */ truncate?: boolean }
export interface FetchResult { status: number; url: string; text: string; etag?: string | null; lastModified?: string | null }

/** The network surface collectors use; tests pass a fake. */
export interface Net {
  fetchText(url: string, opts?: FetchOpts): Promise<FetchResult>;
  /** Follows redirects (public hops only) and returns the final URL. */
  resolveFinal(url: string): Promise<string>;
}

const UA = "Mozilla/5.0 (compatible; ChitaFreeAIRadar/0.2; +https://github.com/amirchita11-spec/chita-free-ai-radar)";
const ANTIBOT_MARKERS = [
  "just a moment", "attention required", "cf-chl", "challenge-platform", "captcha",
  "ddos-guard", "network security", "whoa there, pardner", "access denied", "bot verification",
];

export function looksLikeAntiBot(status: number, body: string, headers: Headers): boolean {
  if (status === 429) return true;
  // Reddit answers a rate-limited client with 404 and x-ratelimit-remaining: 0.
  const remaining = headers.get("x-ratelimit-remaining");
  if (status === 404 && remaining !== null && Number(remaining) === 0) return true;
  if (status !== 403 && status !== 503) return false;
  if (headers.get("cf-ray") || /cloudflare|ddos-guard/i.test(headers.get("server") ?? "")) return true;
  const head = body.slice(0, 20000).toLowerCase();
  return ANTIBOT_MARKERS.some((m) => head.includes(m));
}

export async function assertPublicTarget(url: string): Promise<void> {
  if (!isPublicUrl(url)) throw new BlockedUrlError("blocked non-public URL");
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) return; // literal already checked
  const addrs = await lookup(host, { all: true });
  if (addrs.length === 0 || addrs.some((a) => isPrivateIp(a.address))) throw new BlockedUrlError(`blocked: ${host} resolves to a non-public address`);
}

export function createNet(minIntervalMs = 3000): Net {
  const lastAt = new Map<string, number>();
  const chains = new Map<string, Promise<unknown>>();

  function paced<T>(host: string, fn: () => Promise<T>): Promise<T> {
    const prev = chains.get(host) ?? Promise.resolve();
    const run = prev.then(async () => {
      const wait = (lastAt.get(host) ?? 0) + minIntervalMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      try { return await fn(); } finally { lastAt.set(host, Date.now()); }
    });
    chains.set(host, run.catch(() => undefined));
    return run;
  }

  async function hop(url: string, method: "GET" | "HEAD", opts: FetchOpts): Promise<Response> {
    await assertPublicTarget(url);
    const host = new URL(url).hostname;
    return paced(host, () =>
      fetch(url, {
        method,
        redirect: "manual",
        headers: { "user-agent": UA, accept: "*/*", ...(opts.headers ?? {}) },
        signal: AbortSignal.timeout(opts.timeoutMs ?? 45000),
      }),
    );
  }

  async function follow(url: string, method: "GET" | "HEAD", opts: FetchOpts): Promise<{ res: Response; url: string }> {
    let current = url;
    for (let i = 0; i <= 5; i++) {
      const res = await hop(current, method, opts);
      const loc = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && loc) {
        await res.body?.cancel();
        current = new URL(loc, current).toString();
        // Never forward an auth header to another host.
        if (opts.headers?.authorization && new URL(current).hostname !== new URL(url).hostname) {
          const { authorization: _drop, ...rest } = opts.headers;
          opts = { ...opts, headers: rest };
        }
        continue;
      }
      return { res, url: current };
    }
    throw new HttpError("too many redirects", 310);
  }

  async function readLimited(res: Response, maxBytes: number, truncate = false): Promise<string> {
    const reader = res.body?.getReader();
    if (!reader) return "";
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        if (!truncate) throw new HttpError(`response larger than ${maxBytes} bytes`, 413);
        chunks.push(value.subarray(0, value.byteLength - (size - maxBytes)));
        break;
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString("utf8");
  }

  return {
    async fetchText(url, opts = {}) {
      const { res, url: finalUrl } = await follow(url, "GET", opts);
      // S-097: conditional request answered "not changed".
      if (res.status === 304) { await res.body?.cancel(); return { status: 304, url: finalUrl, text: "", etag: res.headers.get("etag"), lastModified: res.headers.get("last-modified") }; }
      const text = await readLimited(res, opts.maxBytes ?? 20_000_000, !!opts.truncate);
      if (looksLikeAntiBot(res.status, text, res.headers)) throw new AntiBotError(`anti-bot wall (HTTP ${res.status})`, res.status);
      if (res.status < 200 || res.status >= 300) throw new HttpError(`HTTP ${res.status}`, res.status);
      return { status: res.status, url: finalUrl, text, etag: res.headers.get("etag"), lastModified: res.headers.get("last-modified") };
    },
    async resolveFinal(url) {
      let r = await follow(url, "HEAD", { timeoutMs: 15000 });
      if (r.res.status === 405 || r.res.status === 403) { await r.res.body?.cancel(); r = await follow(url, "GET", { timeoutMs: 15000 }); }
      await r.res.body?.cancel();
      return r.url;
    },
  };
}
