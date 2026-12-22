// Phase 3: anti-bot ladder (SPEC §8). Rung 1 plain request → rung 2 headless browser → rung 3 solver.
// Safety (D-066): every target passes the rule 7 check before any rung; the solver's own address is the
// only local address ever contacted, it is fixed here in code and never built from content.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { AntiBotError, BlockedUrlError, assertPublicTarget, looksLikeAntiBot, type FetchOpts, type FetchResult, type Net } from "../lib/net.js";
import { isPublicUrl } from "../lib/url.js";

const run = promisify(execFile);

/** D-066: the only local address allowed. Not configurable. */
export const SOLVER_ENDPOINT = "http://127.0.0.1:8191/v1";
const SOLVER_HEALTH = "http://127.0.0.1:8191/";
const SOLVER_CONTAINER = "radar-solver";
/** Pinned release (tag + digest), never :latest. Free public image. */
export const SOLVER_IMAGE = "ghcr.io/flaresolverr/flaresolverr:v3.5.2@sha256:c80ae007ce2ccdcd217a12426e4f039ef763ff90738c808d38810c3e59323767";

export type Rung = 1 | 2 | 3;

/** A feed request must come back as a feed; an HTML page in its place is a wall in disguise. */
export function expectsFeed(opts?: FetchOpts): boolean {
  return /rss|atom|xml/i.test(opts?.headers?.accept ?? "") && !/json|html/i.test(opts?.headers?.accept ?? "");
}
export function looksLikeFeed(text: string): boolean {
  return /<(rss|feed|rdf:RDF)\b/i.test(text.slice(0, 5000));
}
/** Chrome shows XML in a viewer; the original document sits inside this element of the rendered page. */
export function extractXmlFromViewer(html: string): string | null {
  const m = html.match(/<div[^>]*id="webkit-xml-viewer-source-xml"[^>]*>([\s\S]*?)<\/div>\s*(<div|<\/body)/i);
  const inner = m?.[1]?.trim();
  if (inner && /<(rss|feed|rdf:RDF)\b/i.test(inner)) return inner;
  // XML served as text: Chrome shows it escaped inside <pre>.
  const pre = html.match(/<pre[^>]*>([\s\S]*?)<\/pre>/i)?.[1];
  if (pre && /&lt;(rss|feed|rdf:RDF)\b/i.test(pre)) return pre.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
  return null;
}

/** A short, safe description of what came back instead of the feed (for the status file). */
export function describePage(text: string): string {
  const title = text.match(/<title[^>]*>([\s\S]{0,120}?)<\/title>/i)?.[1]?.replace(/\s+/g, " ").trim();
  const body = text.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
  return (title ? `title "${title}"` : "no title") + (body ? `, text "${body}"` : "");
}

export class NeedsProxyError extends Error {
  constructor(message: string) { super(message); this.name = "NeedsProxyError"; }
}
export class BypassBudgetError extends Error {
  constructor(message: string) { super(message); this.name = "BypassBudgetError"; }
}

/** One rung above plain fetch. Throws AntiBotError when it is still walled. */
export interface RungFetcher {
  fetch(url: string, opts?: FetchOpts): Promise<FetchResult>;
  /** س-۱۱۸: the page as the browser builds it (for script-built official pages); browser rung only */
  render?(url: string): Promise<FetchResult>;
  close(): Promise<void>;
  readonly started: boolean;
}

/** Serializes calls: one browser page and one solver request at a time (always slow, SPEC §8). */
function mutex() {
  let chain: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const p = chain.then(fn, fn);
    chain = p.catch(() => undefined);
    return p;
  };
}

/** Rule 7 for a page's own subrequests: URL shape first, then the host's DNS answers, cached per host. */
export function createRouteGuard(check: (url: string) => Promise<void> = assertPublicTarget): (url: string) => Promise<boolean> {
  const cache = new Map<string, Promise<boolean>>();
  return async (url) => {
    if (!isPublicUrl(url)) return false;
    const host = new URL(url).hostname.toLowerCase();
    let ok = cache.get(host);
    if (!ok) { ok = check(url).then(() => true, () => false); cache.set(host, ok); }
    return ok;
  };
}

// ---------- rung 2: headless browser (system Chrome through playwright-core) ----------

export function createBrowserRung(opts: { executablePath?: string; navTimeoutMs?: number } = {}): RungFetcher {
  const lock = mutex();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let browser: any = null;
  let started = false;
  async function ensure() {
    if (browser) return browser;
    const { chromium } = await import("playwright-core");
    const executablePath = opts.executablePath ?? process.env.CHROME_PATH;
    if (!executablePath) throw new Error("no browser available (CHROME_PATH not set)");
    browser = await chromium.launch({ executablePath, headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
    started = true;
    return browser;
  }
  return {
    get started() { return started; },
    fetch: (url) => lock(async () => {
      await assertPublicTarget(url); // rule 7 before the browser sees it
      const b = await ensure();
      const ctx = await b.newContext({ locale: "en-US" });
      try {
        // Every request the page makes (redirects, scripts, frames) must be public too (rule 7).
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        // Shape check and DNS check (rule 7), one lookup per host per page.
        const guard = createRouteGuard();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await ctx.route("**/*", async (route: any) => ((await guard(route.request().url())) ? route.continue() : route.abort()));
        const page = await ctx.newPage();
        const t = opts.navTimeoutMs ?? 45000;
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: t });
        // Give an interstitial challenge time to clear by itself.
        await page.waitForFunction(() => !/just a moment|attention required|checking your browser|verify you are human/i.test(document.title), null, { timeout: 25000 }).catch(() => undefined);
        // Fetch the raw body with the cookies the page earned (keeps feeds as XML, not the viewer HTML).
        const res = await ctx.request.get(url, { timeout: t, maxRedirects: 5 });
        const finalUrl = res.url();
        if (!isPublicUrl(finalUrl)) throw new BlockedUrlError("blocked non-public redirect");
        const text = await res.text();
        const headers = new Headers(res.headers());
        if (looksLikeAntiBot(res.status(), text, headers)) throw new AntiBotError(`anti-bot wall in browser (HTTP ${res.status()})`, res.status());
        if (res.status() < 200 || res.status() >= 300) {
          // Some sites only answer the page itself; fall back to the rendered DOM.
          const html: string = await page.content();
          if (looksLikeAntiBot(403, html, new Headers())) throw new AntiBotError(`anti-bot wall in browser (HTTP ${res.status()})`, res.status());
          return { status: 200, url: page.url(), text: html };
        }
        return { status: res.status(), url: finalUrl, text };
      } finally {
        await ctx.close().catch(() => undefined);
      }
    }),
    // س-۱۱۸: the DOM after the page's own scripts ran (official pricing/FAQ/docs pages that build their text late).
    // The same rule 7 route guard covers every subrequest; the final address must be public too.
    render: (url) => lock(async () => {
      await assertPublicTarget(url);
      const b = await ensure();
      const ctx = await b.newContext({ locale: "en-US" });
      try {
        const guard = createRouteGuard();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await ctx.route("**/*", async (route: any) => ((await guard(route.request().url())) ? route.continue() : route.abort()));
        const page = await ctx.newPage();
        const t = opts.navTimeoutMs ?? 45000;
        const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: t });
        await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => undefined);
        await page.waitForFunction(() => !/just a moment|attention required|checking your browser|verify you are human/i.test(document.title), null, { timeout: 20000 }).catch(() => undefined);
        const finalUrl: string = page.url();
        if (!isPublicUrl(finalUrl)) throw new BlockedUrlError("blocked non-public redirect");
        const html: string = await page.content();
        if (looksLikeAntiBot(res?.status() ?? 200, html, new Headers())) throw new AntiBotError("anti-bot wall in browser render", res?.status() ?? 0);
        return { status: res?.status() ?? 200, url: finalUrl, text: html };
      } finally {
        await ctx.close().catch(() => undefined);
      }
    }),
    async close() { if (browser) await browser.close().catch(() => undefined); browser = null; },
  };
}

// ---------- rung 3: anti-bot solver on the runner's own loopback (D-062, D-066) ----------

export interface SolverDeps {
  /** HTTP to the solver endpoint only. Injected in tests. */
  post: (endpoint: string, body: unknown) => Promise<unknown>;
  /** Starts the container when first needed; stops it at the end. */
  start: () => Promise<void>;
  stop: () => Promise<void>;
  /** Plain re-fetch with the cookies the solver earned. */
  refetch: (url: string, headers: Record<string, string>) => Promise<FetchResult>;
}

interface SolverSolution { url?: string; status?: number; response?: string; userAgent?: string; cookies?: { name: string; value: string }[] }

export function createSolverRung(deps: SolverDeps, maxTimeoutMs = 60000): RungFetcher {
  const lock = mutex();
  let started = false;
  return {
    get started() { return started; },
    fetch: (url) => lock(async () => {
      // D-066: the target passes the rule 7 check first; only then is the solver contacted.
      await assertPublicTarget(url);
      if (!started) { await deps.start(); started = true; }
      const out = (await deps.post(SOLVER_ENDPOINT, { cmd: "request.get", url, maxTimeout: maxTimeoutMs })) as { status?: string; message?: string; solution?: SolverSolution };
      if (out?.status !== "ok" || !out.solution) throw new AntiBotError(`solver could not pass (${String(out?.message ?? "no solution").slice(0, 120)})`, 0);
      const sol = out.solution;
      if (sol.url && !isPublicUrl(sol.url)) throw new BlockedUrlError("blocked non-public redirect from solver");
      const status = sol.status ?? 200;
      const body = sol.response ?? "";
      if (looksLikeAntiBot(status, body, new Headers())) throw new AntiBotError(`anti-bot wall after solver (HTTP ${status})`, status);
      const headers: Record<string, string> = {};
      if (sol.userAgent) headers["user-agent"] = sol.userAgent;
      if (sol.cookies?.length) headers.cookie = sol.cookies.map((c) => `${c.name}=${c.value}`).join("; ");
      try {
        return await deps.refetch(url, headers); // raw body (feeds stay XML)
      } catch (err) {
        if (err instanceof BlockedUrlError) throw err;
        if (status >= 200 && status < 300 && body) return { status, url: sol.url ?? url, text: extractXmlFromViewer(body) ?? body };
        throw err;
      }
    }),
    async close() { if (started) await deps.stop().catch(() => undefined); started = false; },
  };
}

/** Real solver wiring: a Docker container bound to 127.0.0.1 only, inside GitHub Actions only. */
export function dockerSolverDeps(base: Net): SolverDeps {
  return {
    async post(endpoint, body) {
      if (endpoint !== SOLVER_ENDPOINT) throw new BlockedUrlError("only the fixed solver endpoint is allowed");
      const res = await fetch(SOLVER_ENDPOINT, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(90000) });
      return res.json();
    },
    async start() {
      if (process.env.GITHUB_ACTIONS !== "true") throw new Error("solver runs only inside a GitHub Actions run (D-066)");
      await run("docker", ["run", "-d", "--rm", "--name", SOLVER_CONTAINER, "-p", "127.0.0.1:8191:8191", "-e", "LOG_LEVEL=warning", SOLVER_IMAGE], { timeout: 240000 });
      const until = Date.now() + 120000;
      while (Date.now() < until) {
        try { const r = await fetch(SOLVER_HEALTH, { signal: AbortSignal.timeout(3000) }); if (r.ok) return; } catch { /* not up yet */ }
        await new Promise((r) => setTimeout(r, 2000));
      }
      throw new Error("solver did not start in time");
    },
    async stop() { await run("docker", ["rm", "-f", SOLVER_CONTAINER], { timeout: 60000 }).catch(() => undefined); },
    refetch: (url, headers) => base.fetchText(url, { headers }),
  };
}

// ---------- the ladder ----------

export interface SourceLadder { net: Net; usedRung(): Rung | null; walledAtPlain(): boolean }
export interface Ladder {
  forSource(start: Rung): SourceLadder;
  /** س-۱۱۸: browser-built page inside the ladder's time budget (rule 7 first); null when no browser rung renders */
  render(url: string): Promise<FetchResult | null>;
  readonly rendered: number;
  close(): Promise<void>;
  readonly solverStarted: boolean;
  readonly spentMs: number;
}

export function createLadder(base: Net, rungs: { browser: RungFetcher; solver: RungFetcher }, budgetMs: number): Ladder {
  let spent = 0;
  const lock = mutex(); // one heavy rung at a time; the budget counts working time, not queueing
  function timed<T>(fn: () => Promise<T>): Promise<T> {
    return lock(async () => {
      if (spent >= budgetMs) throw new BypassBudgetError("bypass time budget for this run is used up; next run");
      const t0 = Date.now();
      try { return await fn(); } finally { spent += Date.now() - t0; }
    });
  }
  let rendered = 0;
  return {
    get solverStarted() { return rungs.solver.started; },
    get spentMs() { return spent; },
    get rendered() { return rendered; },
    async render(url) {
      if (!isPublicUrl(url)) throw new BlockedUrlError("blocked non-public URL");
      if (!rungs.browser.render) return null;
      const r = await timed(() => rungs.browser.render!(url));
      rendered++;
      return r;
    },
    forSource(start) {
      let used: Rung | null = null;
      let walled = false;
      const net: Net = {
        async fetchText(url, opts) {
          if (!isPublicUrl(url)) throw new BlockedUrlError("blocked non-public URL"); // rule 7, before any rung
          const errors: string[] = [];
          let allWalls = true;
          // From the remembered rung up; if that fails, the lower rungs get one try too.
          const order = ([1, 2, 3] as Rung[]).filter((r) => r >= start).concat(([1, 2, 3] as Rung[]).filter((r) => r < start));
          for (const r of order) {
            try {
              const res = r === 1 ? await base.fetchText(url, opts) : await timed(() => (r === 2 ? rungs.browser : rungs.solver).fetch(url, opts));
              if (expectsFeed(opts) && !looksLikeFeed(res.text)) {
                const unwrapped = extractXmlFromViewer(res.text);
                if (unwrapped) { used = Math.max(used ?? 1, r) as Rung; return { ...res, text: unwrapped }; }
                throw new AntiBotError(`no feed in the answer, a page in its place: ${describePage(res.text)}`, res.status);
              }
              used = Math.max(used ?? 1, r) as Rung;
              return res;
            } catch (err) {
              if (!(err instanceof AntiBotError)) {
                if (r === 1) throw err; // not a wall: no reason to climb
                errors.push(`rung ${r}: ${err instanceof Error ? err.message : String(err)}`.slice(0, 160));
                if (err instanceof BlockedUrlError || err instanceof BypassBudgetError) throw err;
                allWalls = false;
                continue;
              }
              if (r === 1) walled = true;
              errors.push(`rung ${r}: ${err.message}`.slice(0, 160));
            }
          }
          if (allWalls) throw new NeedsProxyError(`closed at every rung (${errors.join("; ")})`);
          throw new Error(`bypass failed (${errors.join("; ")})`);
        },
        resolveFinal: (url) => base.resolveFinal(url),
      };
      return { net, usedRung: () => used, walledAtPlain: () => walled };
    },
    async close() { await rungs.browser.close(); await rungs.solver.close(); },
  };
}
