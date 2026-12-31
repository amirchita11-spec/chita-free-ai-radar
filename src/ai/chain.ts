// AI service chain (SPEC §9, D-070..D-072, D-081). OpenAI-compatible chat calls with fallback:
// a missing key, a switched-off service, our own daily cap, a quota or rate error, a server error or a timeout
// moves to the next link. No tools, no function calling: the model only returns text.
import { mask } from "../lib/mask.js";

export interface LinkCfg {
  id: string;
  base_url: string;
  key_env: string;
  model?: string;
  models?: string[];
  daily_token_cap?: number | null;
  optional?: boolean;
  keepalive_after_days?: number;
  /** Reasoning models spend tokens before answering: the request never asks for fewer than this. */
  min_max_tokens?: number;
  /** Extra request fields the provider documents (e.g. Groq reasoning_effort). Never a key. */
  extra?: Record<string, unknown>;
  /** S-095: this service's own wait limit per request (the main service: 20 s, manager answer to question 60). */
  call_timeout_ms?: number;
  /** S-095: least time between two requests to this service (Gemini free tier: 10 a minute → 6000 ms). */
  min_interval_ms?: number;
  /** S-095: our own cap on requests per quota day for this service (Gemini: shared by the whole project). */
  daily_request_cap?: number | null;
  /** S-095: time zone of the provider's quota day (Gemini resets at midnight Pacific). Default UTC. */
  quota_tz?: string;
  /** س-۱۰۹: the provider's own free daily request limit as read from its official page on the day (null = the page publishes none). */
  official_daily_limit?: number | null;
}
export interface ChainCfg {
  /** س-۱۲۷: searches the hourly run may use per Tehran day (of the shared 25) */
  search_hourly_cap?: number;
  /** س-۱۲۷: completion queue: Gemini requests per day, the day count it must stay under, searches per day, cards per run */
  complete?: { gemini_per_day: number; gemini_under: number; searches_per_day: number; cards_per_run: number; runs_per_day: number; find?: { searches_per_day: number; cards_per_run: number } };
  /** س-۱۱۸: cards deepened per run (official pages + searches), pages per card, searches per card */
  depth_cards_per_run?: number;
  depth_pages?: number;
  search_per_card?: number;
  /** س-۱۲۰ (Q78): stored cards read deeply per run and per Tehran day */
  stored_depth_per_run?: number;
  stored_depth_per_day?: number;
  max_calls_per_run: number;
  /** س-۱۲۲: the 15-minute hot pass: at most this many Gemini requests (3), only while today's count is under hot_gemini_below (300) */
  hot_max_calls?: number;
  hot_gemini_below?: number;
  ai_budget_ms: number;
  call_timeout_ms: number;
  screen_batch_size: number;
  ai_enabled?: boolean;
  /** S-099: queue items older than this many days are archived without AI when the AI step runs (manager: 7). */
  backlog_archive_days?: number;
  /** S-100: during the first 24 hours after the AI step is switched on, a shorter archive limit (manager: 1 day). */
  backlog_archive_days_first_day?: number;
  /** S-100: posts per extraction request; 1 (or missing) = one post per request, as in run 5. Off until the 30-sample test passes. */
  extract_batch_size?: number;
  /** S-100: copies of one offer (same main link or almost the same text) go to the AI once. Off until the 30-sample test passes. */
  dedupe_before_ai?: boolean;
  /** س-۱۰۹ (manager, 2026-12-20): the whole AI step stops for the day when a free service reaches this share of the
   * lower of its two caps (official free limit read that day, our own daily_request_cap). 0.8 = 80 %. */
  daily_stop_ratio?: number;
  /** س-۱۵۱ (1-a): code pre-filter before the AI (src/ai/prefilter.ts) */
  prefilter_enabled?: boolean;
  /** س-۱۰۹: hours after switching on during which cards go only to the private (encrypted) review list. */
  review_only_hours?: number;
  /** س-۱۱۴: official terms/FAQ reads per run for new cards (each is one AI request in the daily cap) */
  terms_reads_per_run?: number;
  /** Q73: items kept for a retry (first service busy) that may enter one run */
  retry_per_run?: number;
  screen: LinkCfg[];
  extract: LinkCfg[];
}
export type Stage = "screen" | "extract";

export interface Usage { [service: string]: { [date: string]: { tokens: number; calls: number } } }
export interface AiStatusUsage { usage: Usage; last_used: Record<string, string>; exhausted: Record<string, string> }

export interface HttpResp { status: number; headers: Headers; text(): Promise<string> }
export type HttpPost = (url: string, init: { headers: Record<string, string>; body: string; timeoutMs: number }) => Promise<HttpResp>;

export const realPost: HttpPost = async (url, init) => {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), init.timeoutMs);
  try {
    const r = await fetch(url, { method: "POST", headers: init.headers, body: init.body, signal: ctl.signal, redirect: "error" });
    return { status: r.status, headers: r.headers, text: () => r.text() };
  } finally { clearTimeout(t); }
};

export class ChainExhausted extends Error { constructor(public tried: string[]) { super(`all AI services failed or skipped: ${tried.join("; ")}`); this.name = "ChainExhausted"; } }
export class CallCapReached extends Error { constructor() { super("AI call cap for this run reached"); this.name = "CallCapReached"; } }
/** س-۱۰۹: a free service reached daily_stop_ratio of its lower daily cap; the AI step stops for the day. */
export class DailyStop extends Error { constructor(public service: string, public used: number, public limit: number) { super(`daily stop: ${service} at ${used}/${limit} requests (80% rule)`); this.name = "DailyStop"; } }
/** س-۱۰۹: the request count at which the AI step stops: ratio × the lower of the official free limit and our own cap. */
/** س-۱۳۸ (answer 99, manager 2026-12-27): the hourly run stopped early because the rest of the day is kept for the
 * completion queue's own share; the total day stop (360) is unchanged. */
export class ReserveStop extends DailyStop { constructor(service: string, used: number, limit: number, public reserved: number) { super(service, used, limit); this.message = `reserve stop: ${service} at ${used}/${limit} requests (${reserved} kept for the completion queue)`; this.name = "ReserveStop"; } }
export function stopAt(l: LinkCfg, ratio: number | undefined): number | null {
  const caps = [l.daily_request_cap, l.official_daily_limit].filter((x): x is number => typeof x === "number" && x > 0);
  if (!caps.length || !ratio || ratio >= 1) return null;
  return Math.floor(Math.min(...caps) * ratio);
}
export class BudgetReached extends Error { constructor() { super("AI time budget for this run used up"); this.name = "BudgetReached"; } }

export interface ChainOptions {
  env: Record<string, string | undefined>;
  post?: HttpPost;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  disabled?: string[]; // workflow input disable_service (acceptance test 4)
  state: AiStatusUsage;
  /** س-۱۳۸: requests per service kept for the completion queue; this chain stops that many below the day stop */
  reserve?: Record<string, number>;
}

export interface ChatResult { text: string; service: string; model: string; tokens: number }
export interface Msg { role: "system" | "user"; content: string }

const dayOf = (d: Date) => d.toISOString().slice(0, 10);
/** S-095: the quota day of a service: its own time zone when set (Gemini: America/Los_Angeles), else UTC. */
export function quotaDay(d: Date, tz?: string): string {
  if (!tz) return dayOf(d);
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/** S-094: one line per real HTTP request, so a report can show that a model was actually called, how long it took,
 * and whether the answer was real, empty or an error. There is no answer cache anywhere in this code. */
export interface CallAudit { tag: string; stage: string; service: string; model: string; ms: number; status: number | string; outcome: "answer" | "empty" | "error"; chars: number; cached_tokens: number }

export class Chain {
  calls = 0;
  /** Which sample(s) the next requests are for (set by the pipeline); only used in the audit. */
  tag = "";
  readonly audit: CallAudit[] = [];
  readonly start: number;
  readonly log: string[] = [];
  private post: HttpPost;
  private now: () => Date;
  private sleep: (ms: number) => Promise<void>;
  private runSkip = new Set<string>(); // rate-limited for this run
  private lastSent = new Map<string, number>(); // S-095: time of the last request per service, for min_interval_ms

  constructor(public cfg: ChainCfg, private o: ChainOptions) {
    this.post = o.post ?? realPost;
    this.now = o.now ?? (() => new Date());
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.start = this.now().getTime();
  }

  get state(): AiStatusUsage { return this.o.state; }
  timeLeft(): number { return this.cfg.ai_budget_ms - (this.now().getTime() - this.start); }
  callsLeft(): number { return this.cfg.max_calls_per_run - this.calls; }

  private day(l: LinkCfg): string { return quotaDay(this.now(), l.quota_tz); }
  private entry(l: LinkCfg) {
    const u = (this.o.state.usage[l.id] ??= {});
    return (u[this.day(l)] ??= { tokens: 0, calls: 0 });
  }
  private usedToday(l: LinkCfg): number { return this.o.state.usage[l.id]?.[this.day(l)]?.tokens ?? 0; }
  private callsToday(l: LinkCfg): number { return this.o.state.usage[l.id]?.[this.day(l)]?.calls ?? 0; }
  /** S-095: every request sent counts against the request cap, whatever its answer. */
  private countCall(l: LinkCfg): void { this.entry(l).calls += 1; }
  private record(l: LinkCfg, tokens: number): void {
    this.entry(l).tokens += tokens;
    this.o.state.last_used[l.id] = this.now().toISOString();
  }

  /** س-۱۰۹: throws DailyStop when any free service with a stop ratio has reached it today. */
  checkDailyStop(): void {
    const seen = new Set<string>();
    for (const l of [...this.cfg.screen, ...this.cfg.extract]) {
      if (seen.has(l.id)) continue; seen.add(l.id);
      const at = stopAt(l, this.cfg.daily_stop_ratio);
      if (at !== null && this.callsToday(l) >= at) throw new DailyStop(l.id, this.callsToday(l), at);
      const keep = Math.max(0, this.o.reserve?.[l.id] ?? 0);
      if (at !== null && keep > 0 && this.callsToday(l) >= at - keep) throw new ReserveStop(l.id, this.callsToday(l), at - keep, keep);
    }
  }
  /** س-۱۰۹: requests sent today to a service (its own quota day). */
  requestsToday(id: string): number {
    const l = [...this.cfg.screen, ...this.cfg.extract].find((x) => x.id === id);
    return l ? this.callsToday(l) : 0;
  }

  /** Why a link is skipped before any request, or null. */
  skipReason(l: LinkCfg): string | null {
    if (this.o.disabled?.includes(l.id)) return "switched off for this run";
    if (!(this.o.env[l.key_env] ?? "").trim()) return "no key";
    if (this.runSkip.has(l.id)) return "rate limited earlier in this run";
    const ex = this.o.state.exhausted[l.id];
    if (ex && ex === this.day(l)) return "daily quota used up";
    if (l.daily_token_cap && this.usedToday(l) >= l.daily_token_cap) return "our daily token cap reached";
    if (l.daily_request_cap && this.callsToday(l) >= l.daily_request_cap) return "our daily request cap reached";
    return null;
  }

  async chat(stage: Stage, messages: Msg[], maxTokens: number): Promise<ChatResult> {
    const links = stage === "screen" ? this.cfg.screen : this.cfg.extract;
    this.checkDailyStop();
    const tried: string[] = [];
    for (const l of links) {
      const why = this.skipReason(l);
      if (why) { tried.push(`${l.id}: ${why}`); continue; }
      for (const model of l.models ?? (l.model ? [l.model] : [])) {
        let waited = false;
        for (;;) {
          if (this.calls >= this.cfg.max_calls_per_run) throw new CallCapReached();
          if (this.timeLeft() <= 0) throw new BudgetReached();
          if (l.daily_request_cap && this.callsToday(l) >= l.daily_request_cap) { tried.push(`${l.id}: our daily request cap reached`); break; }
          this.checkDailyStop();
          if (l.min_interval_ms) {
            // S-095: space the requests (Gemini free tier counted as 10 a minute); never wait past the time budget.
            const last = this.lastSent.get(l.id);
            const wait = last === undefined ? 0 : last + l.min_interval_ms - this.now().getTime();
            if (wait > 0) { if (wait >= this.timeLeft()) throw new BudgetReached(); await this.sleep(wait); }
          }
          this.lastSent.set(l.id, this.now().getTime());
          this.countCall(l);
          this.calls++;
          let r: HttpResp;
          const t0 = Date.now();
          const au = (status: number | string, outcome: CallAudit["outcome"], chars = 0, cached = 0) =>
            this.audit.push({ tag: this.tag, stage, service: l.id, model, ms: Date.now() - t0, status, outcome, chars, cached_tokens: cached });
          try {
            r = await this.post(`${l.base_url}/chat/completions`, {
              headers: { authorization: `Bearer ${(this.o.env[l.key_env] ?? "").trim()}`, "content-type": "application/json" },
              body: JSON.stringify({ model, messages, max_tokens: Math.max(maxTokens, l.min_max_tokens ?? 0), temperature: 0, ...(l.extra ?? {}) }),
              timeoutMs: Math.min(l.call_timeout_ms ?? this.cfg.call_timeout_ms, Math.max(1000, this.timeLeft())),
            });
          } catch (err) {
            const what = err instanceof Error && err.name === "AbortError" ? "timeout" : "network error";
            au(what, "error");
            tried.push(`${l.id}/${model}: ${what}`);
            break;
          }
          const body = await r.text();
          if (r.status === 200) {
            let text = "", tokens = 0, finish = "", cached = 0;
            try {
              const j = JSON.parse(body) as { choices?: { message?: { content?: string | null }; finish_reason?: string }[]; usage?: { total_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } } };
              text = j.choices?.[0]?.message?.content ?? "";
              finish = j.choices?.[0]?.finish_reason ?? "";
              tokens = j.usage?.total_tokens ?? Math.ceil((JSON.stringify(messages).length + text.length) / 3);
              cached = j.usage?.prompt_tokens_details?.cached_tokens ?? 0;
            } catch { /* handled below */ }
            this.record(l, tokens);
            au(200, text.trim() ? "answer" : "empty", text.length, cached);
            if (!text.trim()) { tried.push(`${l.id}/${model}: empty answer${finish ? ` (${finish})` : ""}`); break; }
            return { text, service: l.id, model, tokens };
          }
          const code = errorCode(body);
          au(r.status, "error");
          if (r.status === 429 && code === "model_concurrency" && !waited) {
            // D-081: the main service answers "model busy" with retry-after; wait once, then the next model.
            const ra = Math.min(15, Number(r.headers.get("retry-after") ?? "5") || 5) * 1000;
            if (ra < this.timeLeft()) { waited = true; await this.sleep(ra); continue; }
          }
          if (r.status >= 500 && r.status <= 599 && !waited && 5000 < this.timeLeft()) {
            // S-092: a server-side 5xx is usually momentary; wait five seconds once, then the next model.
            waited = true; tried.push(`${l.id}/${model}: HTTP ${r.status} (waited 5 s)`); await this.sleep(5000); continue;
          }
          if (r.status === 429) {
            if (/day|daily|per_day|PerDay|RPD|quota/i.test(body) && code !== "model_concurrency") this.o.state.exhausted[l.id] = this.day(l);
            else if (code !== "model_concurrency") this.runSkip.add(l.id);
          }
          tried.push(`${l.id}/${model}: HTTP ${r.status}${code ? ` ${code}` : ""}`);
          if (r.status === 401 || r.status === 403 || r.status === 402) break; // key or billing problem: next service
          break;
        }
        if (this.o.state.exhausted[l.id] === this.day(l) || this.runSkip.has(l.id)) break;
      }
    }
    this.log.push(mask(tried.join("; ")));
    throw new ChainExhausted(tried.map(mask));
  }

  /** D-036: if the main service has not been used for keepalive_after_days, one tiny request. */
  async keepalive(): Promise<string | null> {
    const main = this.cfg.extract.find((l) => l.keepalive_after_days);
    if (!main) return null;
    const last = this.o.state.last_used[main.id];
    const due = !last || this.now().getTime() - Date.parse(last) >= (main.keepalive_after_days ?? 6) * 86_400_000;
    if (!due || this.skipReason(main)) return null;
    const one: ChainCfg = { ...this.cfg, extract: [main] };
    const c = new Chain(one, { ...this.o, state: this.o.state });
    c.tag = "keepalive";
    try { await c.chat("extract", [{ role: "user", content: "Reply with: ok" }], 8); this.calls += c.calls; this.audit.push(...c.audit); return `keepalive sent to ${main.id}`; }
    catch (err) { this.calls += c.calls; this.audit.push(...c.audit); return `keepalive failed: ${err instanceof Error ? err.message : String(err)}`; }
  }
}

/** Short provider error code word only; never the message. */
export function errorCode(body: string): string | undefined {
  try {
    const e = JSON.parse(body) as { error?: Record<string, unknown> } | Array<{ error?: Record<string, unknown> }>;
    const err = Array.isArray(e) ? e[0]?.error : e.error;
    for (const k of ["code", "type", "status"]) {
      const v = err?.[k];
      if (typeof v === "string" && /^(?:[a-z][a-z_]{2,39}|[A-Z][A-Z_]{2,39})$/.test(v)) return v;
    }
  } catch { /* not JSON */ }
  return undefined;
}

/** S-093 (manager answer to question 58): reads only the FIRST complete, valid JSON object or array in a model answer
 * (models sometimes wrap it in a code fence or add text after it). Anything after it is ignored; callers then check the shape. */
export function parseJsonAnswer(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  for (let start = 0; start < t.length; start++) {
    const open = t[start];
    if (open !== "{" && open !== "[") continue;
    const end = balancedEnd(t, start);
    if (end < 0) continue;
    try { return JSON.parse(t.slice(start, end + 1)); } catch { /* try the next opening bracket */ }
  }
  throw new Error("no valid JSON in answer");
}

/** Index of the bracket that closes the one at `start`, skipping brackets inside JSON strings; -1 when it never closes. */
function balancedEnd(t: string, start: number): number {
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < t.length; i++) {
    const c = t[i];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") { depth--; if (depth === 0) return i; if (depth < 0) return -1; }
  }
  return -1;
}
