// Phase 4 pipeline: queue → screen (batched) → extract → safety → candidates (all "unverified", D-076).
import { hostOf } from "../lib/url.js";
import { BudgetReached, CallCapReached, Chain, ChainExhausted, type AiStatusUsage, type CallAudit, type ChainCfg, type HttpPost } from "./chain.js";
import { type EvidenceDetail, extractOne, type ExtractCtx } from "./extract.js";
import { preDrop } from "./safety.js";
import { screenBatch, type ScreenOut } from "./screen.js";
import type { AiItem, Candidate, Reject } from "./types.js";

export interface AiRunSummary {
  at: string;
  enabled: boolean;
  queue_before: number;
  queue_after: number;
  dropped_old: number;
  archived_old?: number; // S-099: archived without AI (older than backlog_archive_days)
  screened: number;
  labels: { free: number; trial: number; irrelevant: number };
  dropped: { fake_card: number; gmail_2fa: number; forged_docs?: number };
  extracted: number;
  rejected: number;
  multi_converted: number;
  relay_warned: number;
  calls: number;
  ms: number;
  stopped_by: string | null;
  services_log: string[];
  keepalive: string | null;
}

export interface AiState extends AiStatusUsage { rejects: Reject[] }
export const emptyAiState = (): AiState => ({ usage: {}, last_used: {}, exhausted: {}, rejects: [] });

export interface RunAiOptions {
  cfg: ChainCfg;
  env: Record<string, string | undefined>;
  queue: AiItem[];
  state: AiState;
  ctx: Omit<ExtractCtx, "persianSource">;
  persianSources: Set<string>;
  disabled?: string[];
  post?: HttpPost;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  /** S-093: screening results kept from an earlier run; these items are not screened again. */
  prescreened?: Map<string, ScreenOut>;
  /** Called as soon as an item is screened (before extraction); the evaluation records it at once. */
  onScreen?: (item: AiItem, s: ScreenOut) => void;
  /** Called per item outcome; the evaluation uses it. */
  onItem?: (item: AiItem, s: ScreenOut | null, out: Candidate | null, reason: string, detail?: EvidenceDetail) => void;
  /** S-094: receives the chain's per-request audit at the end of the run. */
  onAudit?: (audit: CallAudit[]) => void;
}

export interface RunAiResult { candidates: Candidate[]; queue: AiItem[]; summary: AiRunSummary }

const REJECT_KEEP = 300;

export async function runAi(o: RunAiOptions): Promise<RunAiResult> {
  const now = o.now ?? (() => new Date());
  const t0 = now().getTime();
  const chain = new Chain(o.cfg, { env: o.env, post: o.post, now, sleep: o.sleep, disabled: o.disabled, state: o.state });
  const sum: AiRunSummary = {
    at: now().toISOString(), enabled: o.cfg.ai_enabled !== false, queue_before: o.queue.length, queue_after: o.queue.length, dropped_old: 0, screened: 0,
    labels: { free: 0, trial: 0, irrelevant: 0 }, dropped: { fake_card: 0, gmail_2fa: 0, forged_docs: 0 }, extracted: 0, rejected: 0, multi_converted: 0, relay_warned: 0,
    calls: 0, ms: 0, stopped_by: null, services_log: [], keepalive: null,
  };
  const candidates: Candidate[] = [];
  const done = new Set<string>();
  const reject = (i: AiItem, reason: string) => {
    o.state.rejects = [{ item_id: i.id, source_id: i.source_id, at: sum.at, reason }, ...o.state.rejects].slice(0, REJECT_KEEP);
    sum.rejected++;
  };
  try {
    chain.tag = "keepalive";
    sum.keepalive = await chain.keepalive();
    const n = Math.max(1, o.cfg.screen_batch_size);
    for (let k = 0; k < o.queue.length; k += n) {
      const batch = o.queue.slice(k, k + n);
      const pre = o.prescreened ?? new Map<string, ScreenOut>();
      const need = batch.filter((i) => !pre.has(i.id));
      let fresh: ScreenOut[] = [];
      // S-095: the audit tag names only items really sent to a model; keyword-layer drops never reach one.
      chain.tag = `screen:${need.filter((i) => !preDrop(`${i.title}\n${i.text}`)).map((i) => i.id).join(",")}`;
      try { if (need.length) fresh = await screenBatch(chain, need); }
      catch (err) { if (err instanceof ChainExhausted) { sum.stopped_by = "no AI service answered for screening"; break; } throw err; }
      need.forEach((i, x) => o.onScreen?.(i, fresh[x]!));
      const byId = new Map(need.map((i, x) => [i.id, fresh[x]!]));
      const screened = batch.map((i) => pre.get(i.id) ?? byId.get(i.id)!);
      for (let j = 0; j < batch.length; j++) {
        const item = batch[j]!, s = screened[j]!;
        sum.screened++;
        if (s.drop) {
          sum.dropped[s.drop] = (sum.dropped[s.drop] ?? 0) + 1; done.add(item.id); o.onItem?.(item, s, null, s.reason);
          continue; // rule 1 / rule 2: removed completely, nothing published, no warning
        }
        sum.labels[s.label]++;
        if (s.label === "irrelevant") { reject(item, s.reason); done.add(item.id); o.onItem?.(item, s, null, s.reason); continue; }
        let out;
        chain.tag = item.id;
        try {
          out = await extractOne(chain, item, s, { ...o.ctx, persianSource: o.persianSources.has(item.source_id) || /[پچژگ]/.test(item.text) });
        } catch (err) {
          if (err instanceof ChainExhausted) { sum.stopped_by = "no AI service answered for extraction"; throw new Stop(); }
          throw err;
        }
        done.add(item.id);
        if (!out.ok) { reject(item, out.reason); o.onItem?.(item, s, null, out.reason, out.detail); continue; }
        out.candidate.ai.screen = "screen";
        candidates.push(out.candidate);
        sum.extracted++;
        if (out.candidate.multi_account_converted) sum.multi_converted++;
        if (out.candidate.warning_level === "unofficial") sum.relay_warned++;
        o.onItem?.(item, s, out.candidate, "candidate");
      }
    }
  } catch (err) {
    if (err instanceof CallCapReached) sum.stopped_by = "call cap reached (left in queue)";
    else if (err instanceof BudgetReached) sum.stopped_by = "time budget used up (left in queue)";
    else if (!(err instanceof Stop)) throw err;
  }
  const rest = o.queue.filter((i) => !done.has(i.id));
  sum.queue_after = rest.length;
  sum.calls = chain.calls;
  sum.ms = now().getTime() - t0;
  sum.services_log = chain.log.slice(-20);
  o.onAudit?.(chain.audit);
  return { candidates, queue: rest, summary: sum };
}

class Stop extends Error {}

/** Merges new candidates into the candidates file by id (newest wins), and by provider + official URL. */
export function mergeCandidates(prev: Candidate[], add: Candidate[]): Candidate[] {
  const key = (c: Candidate) => `${c.provider.toLowerCase()}|${c.official_url ? hostOf(c.official_url) : c.item_id}`;
  const m = new Map(prev.map((c) => [key(c), c]));
  for (const c of add) {
    const old = m.get(key(c));
    m.set(key(c), old ? { ...c, sources: [...new Set([...old.sources, ...c.sources])], first_seen: old.first_seen } : c);
  }
  return [...m.values()];
}
