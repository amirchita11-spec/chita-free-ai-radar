// Data model — SPEC.md §5, with D-019 (English keys), D-021/D-039 (domains list).

export type Category = "always_free" | "temporary_or_conditional" | "monthly_credit";
export type Domain = "text" | "image" | "video" | "audio" | "coding";
export type PhoneRequirement = "not_needed" | "iran_ok" | "virtual_needed" | "unknown";
export type Tri = "yes" | "no" | "unknown";
export type OfferStatus = "verified" | "unverified" | "expired";
export type WarningLevel = "none" | "unofficial";

export interface Offer {
  id: string;
  title_fa: string;
  provider: string;
  official_url: string;
  category: Category;
  domains: Domain[];
  what_you_get_fa: string;
  expires_at: string | null; // ISO 8601, null = no known expiry
  needs_vpn: Tri;
  phone: PhoneRequirement;
  phone_country: string | null; // ISO 3166 alpha-2 when phone = virtual_needed
  card_needed: Tri;
  steps_fa: string[];
  status: OfferStatus;
  warning_level: WarningLevel;
  sources: string[];
  first_seen: string;
  last_verified: string | null;
}

export type SourceType =
  | "github_list"
  | "feed"
  | "web_page"
  | "telegram_channel"
  | "x_account"
  | "bsky_account"
  | "official_page";

export interface Source {
  id: string;
  type: SourceType;
  url: string;
  weight: number;
  enabled: boolean;
  needs_bypass: boolean;
  last_ok: string | null;
  fail_count: number;
  verified_ratio: number | null;
}

/** How a source is read in phase 2. */
export type CollectorKind = "github_list" | "web_list" | "telegram" | "feed" | "change_feed" | "openrouter_models" | "models_dev" | "official_page" | "relay_cards" | "data_diff" | "arctic_shift" | "bsky_feed" | "tg_inbox";

/** S-097 (SPEC §6 load rule): how often a source is read. official_page is always daily. */
export type Schedule = "hourly" | "daily" | "weekly";

/** One entry of config/sources.json → sources[]. Static config; runtime state lives in status.json. */
export interface SourceConfig {
  id: string;
  group: string; // SPEC §6 letter: alef, be, jim, dal, he, vav, he2 (ح)
  type: SourceType;
  collector: CollectorKind;
  url: string;
  weight: number;
  enabled: boolean;
  needs_bypass: boolean;
  disabled_reason?: string;
  waiting_label?: string; // why a disabled source is kept in the list (D-057)
  exclude_from_bypass_ratio?: boolean; // D-069: needs-proxy source kept out of the 70% denominator, still retried weekly
  watch_instability?: boolean; // D-058: >half failed runs in 24 h → needs_bypass
  relay_hub?: boolean; // group ج: items flagged so relay stations only reach the warning section (D-022)
  /** س-۱۴۶ (3-c): a mixed forum or deal site (relay posts beside ordinary offers): each post is judged on its own (flag relay_forum), never all marked relay */
  relay_scope?: "per_post";
  provider?: string; // group و: the company the official page belongs to
  max_items?: number;
  link_patterns?: string[]; // web_list: regexes on absolute URL, or "external"
  repo?: string; // github_list
  // S-097 (step 2, SPEC §6 "افزوده‌ی دور شخم" and load rule):
  schedule?: Schedule; // default hourly; daily/weekly run in the first run after official_page_hour_tehran
  trial?: boolean; // label «آزمایشی»: every added source starts as trial
  trial_since?: string; // YYYY-MM-DD; after 14 days with no verified lead → low weight (weekly report)
  data_format?: "json" | "text" | "html"; // data_diff: how the file is turned into lines
  line_filter?: string; // data_diff: regex; only matching lines are kept and compared
  keyword_filter?: string; // any collector: regex on title + text; other items are dropped
  max_chars?: number; // data_diff: stored snapshot limit (default official_page_max_chars)
  max_bytes?: number; // hard size limit of one response (hourly data files: 500 KB)
  gate_source?: string; // data_diff: read only after this feed shows a new newest entry (big files)
  lead_only?: boolean; // lead only: the source name is never published
  low_trust?: boolean; // low trust (grey relay talk)
  hunt?: boolean; // step 4: a ح lead source; GitHub repo references go only to the encrypted hunt inbox
  sensitive?: boolean; // S-098: from the repo secret only (groups lead / box); opaque id, never named anywhere
  replaced_url?: string; // S-113: the address this source used before; the first read at the new one starts fresh (baseline)
  pause_ms?: number; // arctic_shift: least time between two requests to the archive (default 5000)
  max_requests?: number; // arctic_shift: pages of 100 per read (default 2)
  max_daily_requests?: number; // arctic_shift: requests per Tehran day across every attempt and retry (default = max_requests) (Q84)
  hold_until?: string; // ISO time: the source is not read before it (Q84: off until the final try)
  final_try_on?: string; // Tehran date YYYY-MM-DD: a failure on or after it turns the source off for good (Q84)
  // س-۱۳۴ (step 3a, answers 92 and 95):
  official_feed?: boolean; // label «منبع رسمی»: the company's own blog / changelog / release feed or official Bluesky account
  paced?: boolean; // read one after another with an uneven 2-9 s pause, a daily request cap, the pass stops at the first 429 or challenge
  truncate_ok?: boolean; // a feed bigger than max_bytes is cut at max_bytes (newest entries first) instead of failing
  /** unofficial bridge (sealed list only, never in this public file): early warning only, never evidence */
  bridge?: { brand: string[]; official_hosts: string[] };
}

export interface EventPrefixes {
  new_free: string[];
  needs_recheck: string[];
}

export interface CollectSettings {
  min_domain_interval_ms: number;
  source_timeout_ms: number;
  default_max_items: number;
  raw_retention_days: number;
  seen_retention_days: number;
  auto_disable_after: number;
  retry_disabled_after_days: number;
  retry_transient_after_days?: number; // D-068: HTTP 500-599 retried daily, default 1
  bypass_available: boolean; // false until phase 3 ships the bypass ladder (D-047)
  instability_window_hours: number; // D-058
  instability_min_attempts: number; // D-058
  bypass_budget_ms: number; // total time for browser + solver rungs per run
  rung_recheck_days: number; // retry from rung 1 after this many days
  official_page_hour_tehran: number; // D-061
  official_page_max_chars: number;
  /** س-۱۳۴: paced official feeds, official Bluesky and bridges: uneven pause, daily cap, stop at the first 429 or challenge */
  paced?: { min_pause_ms: number; max_pause_ms: number; daily_cap: number };
  baseline_recent_hours?: number; // S-098: first read of a trial source: only items of the last N hours (48) go on
  max_short_link_expansions: number;
  strip_params: string[]; // regexes, whole-name match
  official_key_excluded_hosts: string[]; // D-050
  short_link_hosts: string[];
  event_prefixes: EventPrefixes; // D-049
  models_dev_exclude_provider_patterns: string[]; // D-048
  models_dev_exclude_providers: string[];
}

export interface SourcesFile {
  settings: CollectSettings;
  sources: SourceConfig[];
}

export type EventKind = "new_free" | "needs_recheck" | "unknown";

/** What a collector returns before normalization. */
export interface Draft {
  url: string;
  title: string;
  text: string;
  published_at: string | null;
  links: string[];
  event_id?: string;
  event_kind?: EventKind;
  provider?: string;
  official_url?: string;
  flags?: string[];
  hunt_refs?: string[]; // step 4: repo references of a ح data file (never stored readable)
}

/** A normalized raw item (D-017), stored in raw/YYYY-MM-DD.jsonl on branch data. */
export interface RawItem {
  id: string;
  key: string; // unique key: clean URL (+ event id)
  source_id: string;
  source_group: string;
  url: string;
  title: string;
  text: string;
  published_at: string | null;
  collected_at: string;
  links: string[];
  event_id: string | null;
  event_kind: EventKind | null;
  provider: string | null;
  official_key: string | null; // host + path (D-050)
  group_key: string | null; // provider | official_key
  flags: string[]; // relay_hub (group ج), page_changed (group و)
}

export interface SourceState {
  group: string;
  type: SourceType;
  enabled: boolean;
  state: "ok" | "failing" | "needs_bypass" | "needs_proxy" | "disabled_manual" | "disabled_auto" | "skipped";
  disabled_reason: string | null;
  waiting_label: string | null; // D-057
  needs_bypass: boolean;
  recent: { at: string; ok: boolean }[]; // attempts inside the instability window (D-058)
  rung: 1 | 2 | 3 | null; // ladder step that last worked (SPEC §8)
  rung_checked_at: string | null; // last time rung 1 was tried
  page_checked_on: string | null; // group و: Tehran date of the last daily check (D-061)
  skip_reason: string | null; // why this run did not attempt it
  last_attempt: string | null;
  last_ok: string | null;
  fail_count: number;
  retry_after: string | null;
  last_error: string | null;
  last_count: number;
  last_new: number;
  duration_ms: number;
  http_etag?: string | null; // S-097: conditional request ("not changed")
  http_last_modified?: string | null;
  gate_last?: string | null; // S-097: newest entry of the gate feed when the big file was last read
  last_bytes?: number; // S-097: size of the last response (load rule check)
  not_modified?: boolean; // S-097: last attempt answered 304
  url_hash?: string; // S-113: short hash of the address the stored state belongs to (never the address)
  last_requests?: number; // arctic_shift: requests of the last read
  last_429?: number; // arctic_shift: 429 answers of the last read (stops the read)
  day_requests?: { date: string; n: number }; // arctic_shift: requests sent on this Tehran day, every attempt counted (Q84)
  off_for_good?: boolean; // Q84: the final try failed; never read again until the config is changed by hand
  /** س-۱۳۴ (answer 95): an unofficial bridge switched off by itself (silent 14 days, unconfirmed claim, suspicious link) */
  bridge_off?: { code: BridgeOffCode; at: string } | null;
  newest_post?: string | null; // س-۱۳۴: newest post time seen from this source (the 14-day rule)
}

export type BridgeOffCode = "silent_14d" | "unconfirmed" | "suspicious_link";

export interface CollectSummary {
  at: string;
  dry_run: boolean;
  broken_source: string | null;
  sources_total: number;
  sources_ok: number;
  sources_failed: number;
  sources_skipped: number;
  /** Every source not read successfully this run, with why (reviewer item, phase 2 close). */
  not_read: { id: string; state: string; reason: string }[];
  raw_total: number;
  raw_new: number;
  avoid_dropped?: number; // S-098: leads pointing to the avoid list, dropped and counted
  hunt_refs?: number; // step 4: repo references moved from ح lead posts to the encrypted hunt inbox
  /** S-099: whether the repo secret was read and the avoid filter is on (yes/no only). */
  sensitive?: { loaded: boolean; avoid_filter: boolean };
  baseline_held?: number; // S-098: first-read items kept only as baseline (no lead, no AI queue)
  duplicates: number;
  by_group: Record<string, { raw: number; new: number }>;
  /** S-099: total and the kinds count only new events; seen_before and baseline say what was not counted. */
  change_events: { total: number; new_free: number; needs_recheck: number; unknown: number; unknown_pct: number; seen_before?: number; baseline?: number };
  groups_touched: number;
  short_links_expanded: number;
  bypass: { needed: number; read: number; by_rung: Record<string, number>; needs_proxy: string[]; solver_started: boolean; ms: number; excluded?: string[] };
  /** س-۱۳۴: the paced pass (requests today against the daily cap; where it stopped and why) */
  paced?: { day: string; requests_today: number; cap: number; read: number; skipped: number; stopped: { source_id: string; reason: "429" | "challenge" | "daily_cap"; at: string } | null };
  /** س-۱۳۴: unofficial bridges, opaque ids only */
  bridges?: { total: number; active: number; off: { id: string; code: BridgeOffCode; at: string }[]; new_off: { id: string; code: BridgeOffCode; at: string }[] };
}

export type Workflow = "radar" | "scout" | "keepalive" | "radar-hot";

export interface RunRecord {
  workflow: Workflow;
  started_at: string;
  finished_at: string;
  trigger: string; // schedule | workflow_dispatch | local
  run_id: string | null;
  result: "success" | "failure";
}

export interface Status {
  schema_version: 1;
  updated_at: string;
  last_run: Partial<Record<Workflow, RunRecord>>;
  consecutive_failures: number;
  history: RunRecord[]; // newest first, capped
  sources: Record<string, SourceState>;
  collect?: CollectSummary;
  /** Phase 4: last AI run, usage counters and recent rejections with reasons (D-074). */
  ai?: { last: import("../ai/index.js").AiRunSummary | null; state: import("../ai/index.js").AiState };
  /** Step 4: daily tool hunt (SPEC §6 ح), counts only. */
  hunt?: import("../hunt/index.js").HuntSummary;
}
