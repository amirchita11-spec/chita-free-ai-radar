// Key check (manager instruction 2026-12-17, D-071): for each AI service, is the secret non-empty, and does one tiny
// request get an answer? Prints only yes/no, HTTP status codes, an error category, model presence and public
// rate-limit header numbers. Never prints a key, a header carrying a key, or a response body.
import { appendFile, readFile } from "node:fs/promises";

export interface ServiceDef { id: string; base_url: string; key_env: string; model?: string; models?: string[] }
export interface CheckResult {
  id: string;
  key_present: boolean;
  models_status: number | null;
  models_found: Record<string, boolean>;
  chat_status: number | null;
  responded: boolean;
  category: "ok" | "no_key" | "auth" | "billing_required" | "quota" | "model_not_found" | "server_error" | "network" | "other";
  limits: Record<string, string>;
}
export type Fetcher = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ status: number; headers: Headers; text: () => Promise<string> }>;

const LIMIT_HEADERS = ["x-ratelimit-limit-requests", "x-ratelimit-limit-tokens", "x-ratelimit-remaining-requests", "x-ratelimit-remaining-tokens"];

/** Error category from status + body; the body is read here and never returned or printed. */
export function categorize(status: number, body: string): CheckResult["category"] {
  if (status >= 200 && status < 300) return "ok";
  if (/billing|prepay|payment method|enable.*paid|upgrade your plan|free tier.*not available|limit:\s*0\b/i.test(body)) return "billing_required";
  if (status === 401 || status === 403) return "auth";
  if (status === 404 || /model.*(not found|does not exist|not supported)/i.test(body)) return "model_not_found";
  if (status === 429) return "quota";
  if (status === 402) return "billing_required";
  if (status >= 500) return "server_error";
  return "other";
}

export async function checkService(svc: ServiceDef, env: Record<string, string | undefined>, fetcher: Fetcher, timeoutMs = 30000): Promise<CheckResult> {
  const key = (env[svc.key_env] ?? "").trim();
  const models = svc.models ?? (svc.model ? [svc.model] : []);
  const res: CheckResult = { id: svc.id, key_present: key.length > 0, models_status: null, models_found: {}, chat_status: null, responded: false, category: "no_key", limits: {} };
  if (!key) return res;
  const headers = { authorization: `Bearer ${key}`, "content-type": "application/json" };
  const withTimeout = <T>(p: Promise<T>) => Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), timeoutMs))]);
  try {
    const m = await withTimeout(fetcher(`${svc.base_url}/models`, { method: "GET", headers }));
    res.models_status = m.status;
    const body = await m.text();
    if (m.status === 200) {
      let ids: string[] = [];
      try { ids = ((JSON.parse(body) as { data?: { id: string }[] }).data ?? []).map((d) => d.id.replace(/^models\//, "")); } catch { /* ignore */ }
      for (const id of models) res.models_found[id] = ids.includes(id);
    }
  } catch { res.models_status = null; }
  try {
    const r = await withTimeout(fetcher(`${svc.base_url}/chat/completions`, {
      method: "POST", headers,
      body: JSON.stringify({ model: models[0], messages: [{ role: "user", content: "Reply with the single word: ok" }], max_tokens: 16 }),
    }));
    res.chat_status = r.status;
    for (const h of LIMIT_HEADERS) { const v = r.headers.get(h); if (v !== null && /^[0-9.]+[a-z]*$/i.test(v)) res.limits[h] = v; }
    const body = await r.text();
    res.category = categorize(r.status, body);
    if (r.status === 200) {
      try { res.responded = Array.isArray((JSON.parse(body) as { choices?: unknown[] }).choices); } catch { res.responded = false; }
      if (!res.responded) res.category = "other";
    }
  } catch { res.category = "network"; }
  return res;
}

export function chainServices(chain: { screen: ServiceDef[]; extract: ServiceDef[] }): ServiceDef[] {
  const byId = new Map<string, ServiceDef>();
  for (const s of [...chain.extract, ...chain.screen]) {
    const prev = byId.get(s.id);
    const models = [...new Set([...(prev?.models ?? (prev?.model ? [prev.model] : [])), ...(s.models ?? (s.model ? [s.model] : []))])];
    byId.set(s.id, { ...s, models });
  }
  return [...byId.values()];
}

const yn = (b: boolean) => (b ? "yes" : "no");
export function formatLines(results: CheckResult[], telegram: Record<string, boolean>): string[] {
  const out: string[] = [];
  for (const r of results) {
    const found = Object.entries(r.models_found).map(([m, f]) => `${m}=${f ? "listed" : "not listed"}`).join(", ") || "-";
    const lim = Object.entries(r.limits).map(([k, v]) => `${k}=${v}`).join(", ") || "-";
    out.push(`${r.id}: key ${r.key_present ? "present" : "missing"} | responded ${yn(r.responded)} | chat HTTP ${r.chat_status ?? "-"} | models HTTP ${r.models_status ?? "-"} | category ${r.category} | models ${found} | limits ${lim}`);
  }
  out.push(`telegram (no request, phase 8): ${Object.entries(telegram).map(([k, v]) => `${k} ${v ? "present" : "missing"}`).join(", ")}`);
  if (results.some((r) => r.category === "billing_required")) out.push("STOP: a service asked for billing or payment; ask the manager before going on (D-030).");
  return out;
}

if (process.argv[1]?.endsWith("keycheck.js")) {
  const chain = JSON.parse(await readFile(new URL("../../../config/ai-chain.json", import.meta.url), "utf8"));
  const results: CheckResult[] = [];
  for (const svc of chainServices(chain)) results.push(await checkService(svc, process.env, fetch as unknown as Fetcher));
  const tg = Object.fromEntries(["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHANNEL_ID", "TELEGRAM_ADMIN_CHAT_ID"].map((k) => [k, !!(process.env[k] ?? "").trim()]));
  const lines = formatLines(results, tg);
  console.log(lines.join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, ["## key check", "", ...lines.map((l) => `- ${l}`), ""].join("\n"));
}
