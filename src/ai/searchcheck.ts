// س-۱۲۰ (manager, 2026-12-23): one test search with each search key, separately (no fallback between them).
// Prints only «answered» or «not answered» with the HTTP status class and the number of results; never a key, a header
// or a response body. Free mode only: a 402/429/432/433 is reported, never paid. Not counted in the daily cap of 25
// (the hourly state is not written by this check); the report says so.
export type Get = (url: string, init: { method: "GET" | "POST"; headers: Record<string, string>; body?: string }) => Promise<{ status: number; json: unknown }>;
const realGet: Get = async (url, init) => {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(20000) });
  let json: unknown = null; try { json = await r.json(); } catch { /* no body */ }
  return { status: r.status, json };
};
export interface CheckLine { engine: "tinyfish" | "tavily"; key: "present" | "missing"; answered: boolean; status: number | null; results: number }

export async function checkSearchKeys(env: Record<string, string | undefined>, get: Get = realGet): Promise<CheckLine[]> {
  const out: CheckLine[] = [];
  const tf = env.TINYFISH_API_KEY?.trim();
  if (!tf) out.push({ engine: "tinyfish", key: "missing", answered: false, status: null, results: 0 });
  else {
    let st: number | null = null, n = 0;
    try { const r = await get(`https://api.search.tinyfish.ai/?${new URLSearchParams({ query: "API pricing free tier", include_domains: "openai.com" })}`, { method: "GET", headers: { "X-API-Key": tf, accept: "application/json" } }); st = r.status; n = ((r.json as { results?: unknown[] })?.results ?? []).length; } catch { /* network */ }
    out.push({ engine: "tinyfish", key: "present", answered: st !== null && st >= 200 && st < 300, status: st, results: n });
  }
  const tv = env.TAVILY_API_KEY?.trim();
  if (!tv) out.push({ engine: "tavily", key: "missing", answered: false, status: null, results: 0 });
  else {
    let st: number | null = null, n = 0;
    try { const r = await get("https://api.tavily.com/search", { method: "POST", headers: { authorization: `Bearer ${tv}`, "content-type": "application/json" }, body: JSON.stringify({ query: "API pricing free tier", include_domains: ["openai.com"], max_results: 3, search_depth: "basic", topic: "general" }) }); st = r.status; n = ((r.json as { results?: unknown[] })?.results ?? []).length; } catch { /* network */ }
    out.push({ engine: "tavily", key: "present", answered: st !== null && st >= 200 && st < 300, status: st, results: n });
  }
  return out;
}

if (process.argv[1]?.endsWith("searchcheck.js")) {
  for (const l of await checkSearchKeys(process.env)) console.log(`${l.engine}: key ${l.key}, ${l.answered ? "answered" : "not answered"}, status ${l.status ?? "none"}, results ${l.results}`);
}
