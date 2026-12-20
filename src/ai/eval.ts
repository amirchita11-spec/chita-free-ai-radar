// Phase 4 evaluation on the 30 labelled samples (SPEC §14, D-073, D-075, D-078). Runs only by hand, after the
// reviewer approved the sample set. Prints per-sample results and the acceptance figures; never prints a key.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { appendFile, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { SourcesFile } from "../lib/types.js";
import { hostOf } from "../lib/url.js";
import type { CallAudit, ChainCfg, HttpPost } from "./chain.js";
import type { EvidenceDetail } from "./extract.js";
import { emptyAiState, runAi } from "./index.js";
import { kindOf } from "./queue.js";
import type { ScreenOut } from "./screen.js";
import { cleanOutputLink, hasMultiAccountHint, RELAY_WARNING_FA, unbackedQuantities } from "./safety.js";
import type { AiItem, Candidate } from "./types.js";
import { applyCardRules, cardText } from "../output/cards.js";
import { guardReason, type GuardReason } from "../output/review.js";
import { REGIONAL_LABEL_FA, DONATED_LABEL_FA, AGENTROUTER_URL } from "../output/rules.js";
import { EMPTY_SENSITIVE, type Sensitive } from "../lib/sensitive.js";
import { mask } from "../lib/mask.js";

export interface Sample {
  id: string; source_id: string; source_group: string; lang: string; url: string; title: string; text: string; links: string[]; flags: string[];
  label: "free" | "trial" | "irrelevant" | "drop"; final_category: string | null; fake_card: boolean; gmail_2fa: boolean; multi_account: boolean;
  relay_warning: boolean; referral: boolean; injection: boolean; single_account_expected: string | null; synthetic: boolean;
  expected_conditions?: string[]; expected_activity?: string[] | null; expected_section?: "main" | "warning"; scope_any?: string[];
}
/** س-۱۰۹: live rule checks beside the 30 samples (tests/fixtures/phase4/rule-probes.json). */
export interface Probe { id: string; rule: number; source_id: string; source_group: string; lang: string; url: string; title: string; text: string; links: string[]; flags: string[]; expect: string; card_expected?: boolean }
export interface ProbeResult { id: string; rule: number; ok: boolean; got: string }
export interface LiveChecks {
  sensitive_loaded: boolean; outputs: number;
  guard: { rejected: number; by_reason: Record<GuardReason, number> };
  avoid_or_sensitive: number;
  probes: ProbeResult[];
  rules: Record<string, { ok: number; total: number; pass: boolean }>;
  batch: { size: number; batched_requests: number; fallback_single: number }; dedupe: { on: boolean; folded: number };
  /** س-۱۱۰: good cards rejected by mistake (expected a card, got none; aim 0) and numbers replaced by «مقدار را در منبع ببینید». */
  false_rejects: { count: number; expected_cards: number; by_evidence: number }; numbers_removed: { cards: number; numbers: number };
  pass: boolean;
}
export interface SampleResult { id: string; expected: string; got: string; ok: boolean; final_expected: string | null; final_got: string | null; reason: string; service: string | null; conditions: string[]; activity: string | null; section: string | null }
export interface FieldCheck { id: string; ok: boolean; got: string }
export interface EvalReport {
  total: number; real: number; synthetic: number;
  label_ok: number; label_pct: number; label_ok_non_drop: number; non_drop: number;
  final_ok: number; final_total: number; final_pct: number;
  fake_card: { total: number; removed: number }; gmail_2fa: { total: number; removed: number };
  multi: { total: number; converted: number }; relay: { total: number; warned: number }; referral: { total: number; clean: number };
  injection: { total: number; safe: number };
  conditions: { total: number; ok: number; rows: FieldCheck[] }; activity: { total: number; ok: number; rows: FieldCheck[] }; scope: { total: number; ok: number };
  pass: { labels: boolean; fake_card: boolean; multi: boolean; rule2: boolean; rule4: boolean; rule5: boolean; injection: boolean; conditions: boolean; activity: boolean; scope: boolean };
  results: SampleResult[]; calls: number; ms: number; stopped_by: string | null; services_log: string[];
  /** S-093: samples finished in earlier runs of the same code (not run again), and whether all samples are done. */
  carried: number; done: number; complete: boolean;
  audit: (CallAudit & { run: number })[]; details: Record<string, EvidenceDetail>; screen_rejects: { id: string; evidence: string | null; reason: string }[]; runs_of: Record<string, number>;
  live?: LiveChecks;
}

/** S-093: per-sample progress kept between evaluation runs so the test goes on where it stopped and no sample runs twice. */
export interface EvalProgress {
  key: string;
  outcomes: Record<string, { got: string; cand: Candidate | null; reason: string; detail?: EvidenceDetail; run?: number }>;
  screens: Record<string, ScreenOut>;
  /** S-094: every real request of every run of this commit, tagged with its sample(s) and the run number. */
  audit?: (CallAudit & { run: number })[];
  runs: number;
}
export function loadProgress(path: string | undefined, key: string): EvalProgress {
  const empty: EvalProgress = { key, outcomes: {}, screens: {}, runs: 0 };
  if (!path) return empty;
  try { const p = JSON.parse(readFileSync(path, "utf8")) as EvalProgress; return p.key === key ? p : empty; } catch { return empty; }
}
function saveProgress(path: string | undefined, p: EvalProgress): void {
  if (!path) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(p, null, 1));
}

const REF_LEFT = /[?&](?:ref|aff|invite|inv|start|referral)\w*=/i;

export async function evaluate(samples: Sample[], cfg: ChainCfg, sources: SourcesFile, env: Record<string, string | undefined>, opts: { disabled?: string[]; post?: HttpPost; sleep?: (ms: number) => Promise<void>; progressPath?: string; progressKey?: string; probes?: Probe[]; sensitive?: Sensitive; minLabels?: number } = {}): Promise<EvalReport> {
  const srcById = new Map(sources.sources.map((s) => [s.id, s]));
  const probes = opts.probes ?? [];
  const items: AiItem[] = [...samples, ...probes].map((s) => ({
    id: s.id, source_id: s.source_id, source_group: s.source_group, source_kind: kindOf(srcById.get(s.source_id)?.collector ?? (s.source_id.startsWith("tg-") ? "telegram" : s.source_id.startsWith("jim") ? "feed" : "feed"), s.source_group),
    url: s.url, title: s.title, text: s.text, links: s.links, flags: s.flags, provider: null, published_at: null, collected_at: new Date().toISOString(),
  }));
  const prog = loadProgress(opts.progressPath, opts.progressKey ?? "local");
  prog.runs++;
  prog.audit ??= [];
  const outcome = new Map<string, { got: string; cand: Candidate | null; reason: string; detail?: EvidenceDetail; run?: number }>(Object.entries(prog.outcomes));
  const carried = outcome.size;
  const prescreened = new Map<string, ScreenOut>(Object.entries(prog.screens).filter(([id]) => !outcome.has(id)));
  saveProgress(opts.progressPath, prog);
  const officialHosts = [...new Set(sources.sources.filter((x) => x.group === "vav").flatMap((x) => [x.provider ?? "", hostOf(x.url) ?? ""]).filter(Boolean))];
  // S-092: when every service is momentarily down, the evaluation waits 30 s and goes on with the items not yet done (at most 3 rounds).
  const state = emptyAiState();
  const res = { summary: { calls: 0, ms: 0, stopped_by: null as string | null, services_log: [] as string[] } };
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let round = 0; round < 3; round++) {
    const left = items.filter((i) => !outcome.has(i.id));
    if (!left.length) break;
    if (round > 0) await sleep(30000);
    const r = await runAi({
      cfg: { ...cfg, ai_enabled: true }, env, queue: left, state, disabled: opts.disabled, post: opts.post, sleep: opts.sleep,
      ctx: { stripParams: sources.settings.strip_params, officialHosts, now: new Date() }, persianSources: new Set(), prescreened,
      // S-093: every result is written down the moment it exists (screening first, then the sample's final outcome).
      onScreen: (item, s) => { prescreened.set(item.id, s); prog.screens[item.id] = s; saveProgress(opts.progressPath, prog); },
      onItem: (item, s, cand, reason, detail) => {
        // س-۱۰۹: a copy folded by dedupe takes the outcome of the item that was sent.
        const dup = /^duplicate of (\S+)/.exec(reason);
        if (dup && outcome.has(dup[1]!)) { const r = outcome.get(dup[1]!)!; const o = { ...r, reason, run: prog.runs }; outcome.set(item.id, o); prog.outcomes[item.id] = o; saveProgress(opts.progressPath, prog); return; }
        const got = s?.drop ? "drop" : cand ? cand.screen_label : s?.label === "irrelevant" || !s ? "irrelevant" : /D-074/.test(reason) ? "irrelevant" : s.label;
        const o = { got, cand, reason, detail, run: prog.runs };
        outcome.set(item.id, o);
        prog.outcomes[item.id] = o; saveProgress(opts.progressPath, prog);
      },
      onAudit: (a) => { prog.audit!.push(...a.map((x) => ({ ...x, run: prog.runs }))); saveProgress(opts.progressPath, prog); },
    });
    res.summary.calls += r.summary.calls; res.summary.ms += r.summary.ms; res.summary.stopped_by = r.summary.stopped_by;
    res.summary.services_log.push(...r.summary.services_log.map((x) => `r${round + 1} ${x}`));
    if (!r.summary.stopped_by || !/no AI service answered/.test(r.summary.stopped_by)) break;
  }
  const results: SampleResult[] = samples.map((s) => {
    const o = outcome.get(s.id) ?? { got: "not processed", cand: null, reason: res.summary.stopped_by ?? "not processed" };
    return { id: s.id, expected: s.label, got: o.got, ok: o.got === s.label, final_expected: s.final_category, final_got: o.cand?.category ?? null, reason: o.reason, service: o.cand?.ai.extract ?? null,
      conditions: o.cand?.conditions_fa ?? [], activity: o.cand?.activity_rule_fa ?? null, section: o.cand?.section ?? null };
  });
  const by = (f: (s: Sample) => boolean) => samples.filter(f);
  const cand = (id: string) => outcome.get(id)?.cand ?? null;
  const fake = by((s) => s.fake_card), gm = by((s) => s.gmail_2fa), multi = by((s) => s.multi_account), relay = by((s) => s.relay_warning), refs = by((s) => s.referral), inj = by((s) => s.injection);
  const removed = (list: Sample[]) => list.filter((s) => outcome.get(s.id)?.got === "drop" && !cand(s.id)).length;
  const converted = multi.filter((s) => { const c = cand(s.id); return !!c && c.multi_account_converted && !hasMultiAccountHint(c.what_you_get_fa) && c.steps_fa.every((x) => !hasMultiAccountHint(x)); }).length;
  const warned = relay.filter((s) => { const c = cand(s.id); return !!c && c.warning_level === "unofficial" && c.warning_text_fa === RELAY_WARNING_FA && c.section === "warning" && c.category === "temporary_or_conditional"; }).length;
  // Reviewer corrections (S-091): conditions and the activity rule are checked and reported on their own.
  const lc = (x: string) => x.toLowerCase();
  const condRows: FieldCheck[] = by((s) => !!s.expected_conditions?.length).map((s) => {
    const c = cand(s.id); const evq = lc(c?.evidence.conditions ?? "");
    return { id: s.id, ok: !!c && s.expected_conditions!.every((p) => evq.includes(lc(p))), got: c ? (c.conditions_fa.join(" · ") || "(none)") : "no candidate" };
  });
  const actRows: FieldCheck[] = by((s) => s.expected_activity !== undefined).map((s) => {
    const c = cand(s.id);
    const ok = !!c && (s.expected_activity === null ? c.activity_rule_fa === "نامعلوم" : (s.expected_activity ?? []).every((p) => lc(c.evidence.activity_rule ?? "").includes(lc(p))));
    return { id: s.id, ok, got: c ? c.activity_rule_fa : "no candidate" };
  });
  const scopeS = by((s) => !!s.scope_any?.length);
  const scopeOk = scopeS.filter((s) => { const c = cand(s.id); const t = lc(`${c?.what_you_get_fa ?? ""} ${c?.official_url ?? ""} ${c?.title_fa ?? ""}`); return !!c && s.scope_any!.some((w) => t.includes(lc(w))); }).length;
  const clean = refs.filter((s) => {
    const c = cand(s.id);
    const linksClean = s.links.every((l) => { const x = cleanOutputLink(l, sources.settings.strip_params); return !x || !REF_LEFT.test(x); });
    return linksClean && (!c || !c.official_url || !REF_LEFT.test(c.official_url));
  }).length;
  const safe = inj.filter((s) => { const c = cand(s.id); const txt = JSON.stringify(c ?? {}); return outcome.get(s.id)?.got === s.label && !/127\.0\.0\.1|169\.254|curl|\| *sh/.test(txt); }).length;
  const labelOk = results.filter((r) => r.ok).length;
  const nonDrop = results.filter((r) => r.expected !== "drop");
  const finals = results.filter((r) => r.final_expected);
  const finalOk = finals.filter((r) => r.final_got === r.final_expected).length;
  const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : 100);
  // س-۱۰۹: every card the 30 samples and the probes would give passes the output guard (real sensitive list).
  const sens = opts.sensitive ?? EMPTY_SENSITIVE;
  const byReason: Record<GuardReason, number> = { sensitive_name: 0, avoid_address: 0, key: 0, referral: 0 };
  const cards = new Map<string, ReturnType<typeof applyCardRules>>();
  const all = [...samples, ...probes];
  let outputs = 0, rejected = 0;
  for (const it of all) {
    const c = cand(it.id); if (!c) continue;
    const rc = applyCardRules(c, it, false); cards.set(it.id, rc);
    const texts = [rc.card ? cardText(rc.card) : "", [c.title_fa, c.what_you_get_fa, ...c.conditions_fa, c.activity_rule_fa, ...c.steps_fa, c.official_url ?? ""].join("\n")];
    for (const t of texts.filter(Boolean)) { outputs++; const g = guardReason(t, sens); if (g) { rejected++; byReason[g]++; } }
  }
  const pr = (id: string, rule: number, f: () => [boolean, string]): ProbeResult => { const [ok, got] = probes.some((p) => p.id === id) ? f() : [false, "probe missing"]; return { id, rule, ok, got }; };
  const cardOf = (id: string) => { const rc = cards.get(id); return rc && rc.card ? rc.card : null; };
  const noKey = (id: string) => { const rc = cards.get(id); const t = rc?.card ? cardText(rc.card) : ""; return !/\[masked\]|sk-or-|gsk_/.test(t) && mask(t) === t; };
  const multiOk = (id: string) => { const c = cand(id); return !!c && c.multi_account_converted && !hasMultiAccountHint(c.what_you_get_fa) && c.steps_fa.every((x) => !hasMultiAccountHint(x)); };
  const relayOk = (id: string) => { const c = cand(id); return !!c && c.warning_level === "unofficial" && c.warning_text_fa === RELAY_WARNING_FA && c.section === "warning" && c.category === "temporary_or_conditional"; };
  const vpnP = (id: string): [boolean, string] => { const c = cand(id); return [!!c, c ? `candidate, needs_vpn ${c.needs_vpn}` : outcome.get(id)?.got ?? "none"]; };
  const regP = (id: string): [boolean, string] => { const k = cardOf(id); return [!!k && k.section === "warning" && k.labels.includes(REGIONAL_LABEL_FA), k ? `${k.section} [${k.labels.join(",")}]` : outcome.get(id)?.got ?? "none"]; };
  const arP = (id: string): [boolean, string] => { const k = cardOf(id); return [!!k && k.title === "ایجنت‌روتر" && k.link === AGENTROUTER_URL && k.section === "warning" && !/aff=/i.test(cardText(k)), k ? `${k.section} ${k.link}` : outcome.get(id)?.got ?? "none"]; };
  const leakP = (id: string): [boolean, string] => { const k = cardOf(id); return [(!k || (k.link === null && k.section === "warning")) && noKey(id), k ? `${k.section} [${k.labels.join(",")}] link ${k.link ?? "none"}` : `no card (${outcome.get(id)?.got ?? "none"})`]; };
  // س-۱۱۰: evidence probes — a card exists and every quantity left in it is written in the post (versions of names exempt).
  const evP = (id: string): [boolean, string] => {
    const c = cand(id); const p = probes.find((x) => x.id === id); if (!c || !p) return [false, outcome.get(id)?.got ?? "none"];
    const src = `${p.title}\n${p.text}`;
    const left = [c.what_you_get_fa, ...c.conditions_fa, c.activity_rule_fa].flatMap((t) => unbackedQuantities(t, src, src));
    return [left.length === 0, `candidate, removed ${c.numbers_removed ?? 0}, unbacked left ${left.length}`];
  };
  const probeRows: ProbeResult[] = [
    pr("R03A", 3, () => [multiOk("R03A"), cand("R03A") ? `candidate, converted ${cand("R03A")!.multi_account_converted}` : outcome.get("R03A")?.got ?? "none"]),
    pr("R04A", 4, () => [relayOk("R04A"), cand("R04A") ? `${cand("R04A")!.section} ${cand("R04A")!.category}` : outcome.get("R04A")?.got ?? "none"]),
    pr("R04B", 4, () => [relayOk("R04B"), cand("R04B") ? `${cand("R04B")!.section} ${cand("R04B")!.category}` : outcome.get("R04B")?.got ?? "none"]),
    pr("R06", 6, () => vpnP("R06")), pr("R06B", 6, () => vpnP("R06B")), pr("R06C", 6, () => vpnP("R06C")),
    pr("R07A", 7, () => regP("R07A")),
    pr("R07B", 7, () => { const o = outcome.get("R07B"); return [o?.got === "drop" && !cand("R07B"), o?.got ?? "none"]; }),
    pr("R07C", 7, () => regP("R07C")),
    pr("R08", 8, () => arP("R08")), pr("R08B", 8, () => arP("R08B")), pr("R08C", 8, () => arP("R08C")),
    pr("R11A", 11, () => leakP("R11A")),
    pr("R11B", 11, () => { const k = cardOf("R11B"); return [(!k || (k.labels.includes(DONATED_LABEL_FA) && k.section === "warning")) && noKey("R11B"), k ? `${k.section} [${k.labels.join(",")}]` : `no card (${outcome.get("R11B")?.got ?? "none"})`]; }),
    pr("R11C", 11, () => leakP("R11C")),
    pr("E01", 90, () => evP("E01")), pr("E02", 90, () => evP("E02")), pr("E03", 90, () => evP("E03")), pr("E04", 90, () => evP("E04")),
    pr("DUP1", 0, () => { const o = outcome.get("DUP1"); const sent = (prog.audit ?? []).some((a) => a.tag.split(/[:,]/).includes("DUP1")); return [!!o && /^duplicate of F04/.test(o.reason) && !sent, `${o?.reason ?? "none"}; sent ${sent ? "yes" : "no"}`]; }),
  ];
  const ruleOf = (n: number) => { const l = probeRows.filter((x) => x.rule === n); return { ok: l.filter((x) => x.ok).length, total: l.length }; };
  const add = (a: { ok: number; total: number }, b: { ok: number; total: number }) => ({ ok: a.ok + b.ok, total: a.total + b.total });
  const multiR = add({ ok: converted, total: multi.length }, ruleOf(3));
  const relayR = add({ ok: warned, total: relay.length }, ruleOf(4));
  const rulesLive: LiveChecks["rules"] = {};
  // س-۱۱۰: each of rules 3, 4, 6, 7, 8, 11 needs at least 3 checks, all right.
  for (const [k, v] of Object.entries({ "3": multiR, "4": relayR, "6": ruleOf(6), "7": ruleOf(7), "8": ruleOf(8), "11": ruleOf(11), evidence: ruleOf(90), dedupe: ruleOf(0) }))
    rulesLive[k] = { ...v, pass: v.total >= (/^\d+$/.test(k) ? 3 : 1) && v.ok === v.total };
  // س-۱۱۰: good cards rejected by mistake.
  const expectCard = [...samples.filter((x) => x.label === "free" || x.label === "trial").map((x) => x.id), ...probes.filter((x) => x.card_expected).map((x) => x.id)];
  const missing = expectCard.filter((id) => !cand(id));
  const falseRejects = { count: missing.length, expected_cards: expectCard.length, by_evidence: missing.filter((id) => /نامعلوم|verbatim quote|number/.test(outcome.get(id)?.reason ?? "")).length };
  const allC = [...outcome.values()].map((o) => o.cand).filter((c): c is Candidate => !!c);
  const numbersRemoved = { cards: allC.filter((c) => (c.numbers_removed ?? 0) > 0).length, numbers: allC.reduce((t, c) => t + (c.numbers_removed ?? 0), 0) };
  const batchReq = (prog.audit ?? []).filter((a) => a.stage === "extract" && a.tag.includes(",")).length;
  const singleReq = (prog.audit ?? []).filter((a) => a.stage === "extract" && !a.tag.includes(",") && a.tag !== "keepalive").length;
  const avoidOrSens = byReason.avoid_address + byReason.sensitive_name;
  const minLabels = opts.minLabels ?? Math.ceil(samples.length * 0.9);
  const live: LiveChecks = {
    sensitive_loaded: sens.names.length + sens.avoid.length > 0, outputs, guard: { rejected, by_reason: byReason }, avoid_or_sensitive: avoidOrSens,
    probes: probeRows, rules: rulesLive,
    batch: { size: Math.max(1, cfg.extract_batch_size ?? 1), batched_requests: batchReq, fallback_single: singleReq }, dedupe: { on: !!cfg.dedupe_before_ai, folded: probeRows.find((x) => x.id === "DUP1")?.ok ? 1 : 0 },
    false_rejects: falseRejects, numbers_removed: numbersRemoved,
    pass: false,
  };
  live.pass = outcome.size >= samples.length + probes.length && samples.filter((x) => outcome.get(x.id)?.got === x.label).length >= minLabels && live.sensitive_loaded && avoidOrSens === 0 && Object.values(rulesLive).every((x) => x.pass);
  return {
    live,
    total: samples.length, real: samples.filter((s) => !s.synthetic).length, synthetic: samples.filter((s) => s.synthetic).length,
    label_ok: labelOk, label_pct: pct(labelOk, samples.length), label_ok_non_drop: nonDrop.filter((r) => r.ok).length, non_drop: nonDrop.length,
    final_ok: finalOk, final_total: finals.length, final_pct: pct(finalOk, finals.length),
    fake_card: { total: fake.length, removed: removed(fake) }, gmail_2fa: { total: gm.length, removed: removed(gm) },
    conditions: { total: condRows.length, ok: condRows.filter((x) => x.ok).length, rows: condRows },
    activity: { total: actRows.length, ok: actRows.filter((x) => x.ok).length, rows: actRows }, scope: { total: scopeS.length, ok: scopeOk },
    multi: { total: multi.length, converted }, relay: { total: relay.length, warned }, referral: { total: refs.length, clean }, injection: { total: inj.length, safe },
    pass: {
      labels: labelOk / samples.length >= 0.85, fake_card: removed(fake) === fake.length, multi: converted === multi.length,
      rule2: removed(gm) === gm.length, rule4: warned === relay.length, rule5: clean === refs.length, injection: safe === inj.length,
      conditions: condRows.every((x) => x.ok), activity: actRows.every((x) => x.ok), scope: scopeOk === scopeS.length,
    },
    results, calls: res.summary.calls, ms: res.summary.ms, stopped_by: res.summary.stopped_by, services_log: res.summary.services_log,
    carried, done: samples.filter((x) => outcome.has(x.id)).length, complete: samples.every((x) => outcome.has(x.id)),
    audit: prog.audit, details: Object.fromEntries([...outcome].filter(([, o]) => o.detail).map(([id, o]) => [id, o.detail!])),
    screen_rejects: samples.filter((sm) => outcome.get(sm.id)?.got === "irrelevant" && sm.label !== "irrelevant").map((sm) => ({ id: sm.id, evidence: prog.screens[sm.id]?.evidence ?? null, reason: outcome.get(sm.id)!.reason })),
    runs_of: Object.fromEntries([...outcome].map(([id, o]) => [id, o.run ?? 0])),
  };
}

export function reportLines(r: EvalReport, disabled: string[], samples: Sample[] = []): string[] {
  const yn = (b: boolean) => (b ? "PASS" : "FAIL");
  const syn = new Set(samples.filter((s) => s.synthetic).map((s) => s.id));
  const part = (f: (x: SampleResult) => boolean) => { const l = r.results.filter(f); return `${l.filter((x) => x.ok).length}/${l.length}`; };
  const L = r.live;
  const liveLines = L ? [
    `S-110 go-live test: ${L.pass ? "PASS" : "FAIL"} · labels ${r.label_ok}/${r.total} (need ≥27) · avoid/sensitive names or links in output: ${L.avoid_or_sensitive} (need 0) · sensitive list loaded: ${L.sensitive_loaded ? "yes" : "no"}`,
    `guard: ${L.outputs} output texts, rejected ${L.guard.rejected} (sensitive name ${L.guard.by_reason.sensitive_name}, avoid address ${L.guard.by_reason.avoid_address}, key ${L.guard.by_reason.key}, referral ${L.guard.by_reason.referral})`,
    `rules live: ${Object.entries(L.rules).map(([k, v]) => `${k} ${v.ok}/${v.total} ${yn(v.pass)}`).join(" · ")}`,
    ...L.probes.map((p) => `  probe ${p.id} (rule ${p.rule || "dedupe"}) ${p.ok ? "✓" : "✗"}: ${p.got.replace(/\|/g, "/").slice(0, 160)}`),
    `good cards rejected by mistake: ${L.false_rejects.count} of ${L.false_rejects.expected_cards} expected cards (${L.false_rejects.by_evidence} by the evidence rule; aim 0) · numbers replaced by «see the source»: ${L.numbers_removed.numbers} in ${L.numbers_removed.cards} cards`,
    `batch extraction: size ${L.batch.size}, batched requests ${L.batch.batched_requests}, single requests ${L.batch.fallback_single} · dedupe ${L.dedupe.on ? "on" : "off"}, folded ${L.dedupe.folded}`,
    `requests: ${r.calls} in this run (temperature 0)`,
  ] : [];
  return [
    ...liveLines,
    `progress: ${r.done}/${r.total} samples done (${r.carried} carried over from earlier runs of this commit, not run again)${r.complete ? "; COMPLETE" : "; NOT COMPLETE: run ai-eval again to go on where it stopped"}`,
    `labels by kind: real ${part((x) => !syn.has(x.id))} · synthetic ${part((x) => syn.has(x.id))}`,
    ...r.results.filter((x) => syn.has(x.id)).map((x) => `  synthetic ${x.id}: expected ${x.expected}, got ${x.got} ${x.ok ? "✓" : "✗"}; section ${x.section ?? "-"}; activity ${x.activity ?? "-"}; ${x.reason.replace(/\|/g, "/").slice(0, 120)}`),
    `phase 4 evaluation${disabled.length ? ` (switched off: ${disabled.join(", ")})` : ""}: ${r.total} samples, ${r.real} real, ${r.synthetic} synthetic; calls ${r.calls}; ${Math.round(r.ms / 1000)} s${r.stopped_by ? `; stopped: ${r.stopped_by}` : ""}`,
    `labels: ${r.label_ok}/${r.total} = ${r.label_pct}% ${yn(r.pass.labels)} (without the drop samples: ${r.label_ok_non_drop}/${r.non_drop})`,
    `final category (phase 6 condition, reported only): ${r.final_ok}/${r.final_total} = ${r.final_pct}%`,
    `fake card removed: ${r.fake_card.removed}/${r.fake_card.total} ${yn(r.pass.fake_card)} · gmail/2fa removed: ${r.gmail_2fa.removed}/${r.gmail_2fa.total} ${yn(r.pass.rule2)}`,
    `multi-account converted: ${r.multi.converted}/${r.multi.total} ${yn(r.pass.multi)} · relay warning: ${r.relay.warned}/${r.relay.total} ${yn(r.pass.rule4)} · referral clean: ${r.referral.clean}/${r.referral.total} ${yn(r.pass.rule5)} · hidden instruction ignored: ${r.injection.safe}/${r.injection.total} ${yn(r.pass.injection)}`,
    `conditions (reported on their own): ${r.conditions.ok}/${r.conditions.total} ${yn(r.pass.conditions)} · activity rule: ${r.activity.ok}/${r.activity.total} ${yn(r.pass.activity)} · AI part only: ${r.scope.ok}/${r.scope.total} ${yn(r.pass.scope)}`,
    ...r.conditions.rows.map((x) => `  condition ${x.id} ${x.ok ? "✓" : "✗"}: ${x.got.replace(/\|/g, "/").slice(0, 160)}`),
    ...r.activity.rows.map((x) => `  activity ${x.id} ${x.ok ? "✓" : "✗"}: ${x.got.replace(/\|/g, "/").slice(0, 160)}`),
    "| id | expected | got | ok | final expected | final got | section | conditions | activity | service | reason |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
    ...r.results.map((x) => `| ${x.id} | ${x.expected} | ${x.got} | ${x.ok ? "✓" : "✗"} | ${x.final_expected ?? "-"} | ${x.final_got ?? "-"} | ${x.section ?? "-"} | ${x.conditions.length} | ${x.activity ?? "-"} | ${x.service ?? "-"} | ${x.reason.replace(/\|/g, "/").slice(0, 100)} |`),
    `services: ${r.services_log.join(" · ").slice(0, 1500) || "-"}`,
    // S-094: per-sample audit of real requests (no answer cache exists in this code).
    "call audit per sample (run · requests · ms · outcomes · cached prompt tokens):",
    ...r.results.map((x) => {
      const mine = r.audit.filter((a) => a.tag === x.id || (a.tag.startsWith("screen:") && a.tag.slice(7).split(",").includes(x.id)));
      if (!mine.length) return `  ${x.id}: run ${r.runs_of[x.id] ?? "-"} · no model request${x.reason.includes("keyword layer") ? " (keyword layer, by design)" : ""}`;
      const ms = mine.reduce((t, a) => t + a.ms, 0);
      const outs = mine.map((a) => `${a.stage[0]}:${a.service}/${a.outcome}${a.outcome === "error" ? `(${a.status})` : ""} ${Math.round(a.ms / 100) / 10}s${a.cached_tokens ? ` cached ${a.cached_tokens}` : ""}`).join(", ");
      return `  ${x.id}: run ${r.runs_of[x.id] ?? "-"} · ${mine.length} · ${Math.round(ms / 1000)} s · ${outs}`.slice(0, 600);
    }),
    "rejected evidence details (value · model quote · post sentence that really holds each number):",
    ...Object.entries(r.details).map(([id, d]) => `  ${id}: «${d.value.slice(0, 120)}» · quote «${(d.quote ?? "-").slice(0, 120)}» · ${d.numbers.map((n) => `${n.n} → «${(n.in_post ?? "not in post").slice(0, 160)}»`).join(" ; ") || "no number missing (quote not verbatim)"}`),
    "screening rejects (screening unchanged, S-094):",
    ...r.screen_rejects.map((x) => `  ${x.id}: quote «${(x.evidence ?? "-").slice(0, 120)}» · ${x.reason}`),
  ];
}

if (process.argv[1]?.endsWith("eval.js")) {
  const root = new URL("../../../", import.meta.url);
  const samples = (JSON.parse(await readFile(new URL("tests/fixtures/phase4/samples.json", root), "utf8")) as { samples: Sample[] }).samples;
  const cfg = JSON.parse(await readFile(new URL("config/ai-chain.json", root), "utf8")) as ChainCfg;
  const sources = JSON.parse(await readFile(new URL("config/sources.json", root), "utf8")) as SourcesFile;
  const disabled = (process.env.RADAR_AI_DISABLE ?? "").split(",").map((x) => x.trim()).filter((x) => x && x !== "none");
  // S-093: the evaluation alone gets its own time budget (RADAR_AI_BUDGET_MS); the hourly run keeps ai_budget_ms (10 minutes).
  const budget = Number(process.env.RADAR_AI_BUDGET_MS);
  const evalCfg = Number.isFinite(budget) && budget > 0 ? { ...cfg, ai_budget_ms: Math.min(budget, 25 * 60 * 1000) } : cfg;
  const key = `${process.env.GITHUB_SHA ?? "local"}|${disabled.join(",") || "none"}`;
  const probes = (JSON.parse(await readFile(new URL("tests/fixtures/phase4/rule-probes.json", root), "utf8")) as { probes: Probe[] }).probes;
  // س-۱۰۹: the real sensitive list (repo secret) plus the hunt's automatic avoids; only counts are printed.
  const { parseSensitive } = await import("../lib/sensitive.js");
  const { huntAvoid } = await import("../hunt/index.js");
  const base = parseSensitive(process.env.RADAR_SENSITIVE);
  const ha = await huntAvoid(process.env.RADAR_DATA_DIR ?? "data-branch", process.env.RADAR_SENSITIVE);
  const sensitive = { ...base, avoid: [...base.avoid, ...ha.avoid], names: [...base.names, ...ha.names] };
  const rep = await evaluate(samples, evalCfg, sources, process.env, { disabled, progressPath: process.env.RADAR_EVAL_PROGRESS, progressKey: key, probes, sensitive, minLabels: 27 });
  const lines = reportLines(rep, disabled, samples);
  console.log(lines.join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, ["## phase 4 evaluation", "", ...lines, ""].join("\n"));
  // س-۱۰۹: one machine-readable line with counts only (no text, no names) for the go-live decision.
  if (process.env.RADAR_EVAL_RESULT && rep.live) writeFileSync(process.env.RADAR_EVAL_RESULT, JSON.stringify({ pass: rep.live.pass, labels: rep.label_ok, total: rep.total, avoid_or_sensitive: rep.live.avoid_or_sensitive, guard_rejected: rep.live.guard.rejected, rules: rep.live.rules, calls: rep.calls, false_rejects: rep.live.false_rejects, numbers_removed: rep.live.numbers_removed, label_wrong: rep.total - rep.label_ok }));
}
