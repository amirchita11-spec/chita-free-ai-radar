// Phase 4 data shapes.
import type { Category, Domain, PhoneRequirement, Tri, WarningLevel } from "../lib/types.js";

/** D-077: queue order and the seven-day rule depend on what kind of source an item came from. */
export type SourceKind = "official" | "machine" | "list" | "channel" | "web_search";

export interface AiItem {
  id: string;
  source_id: string;
  source_group: string;
  source_kind: SourceKind;
  url: string;
  title: string;
  text: string;
  links: string[];
  flags: string[];
  provider: string | null;
  published_at: string | null;
  collected_at: string;
  /** S-100: the main link (host + path) found by the collector; used only to find copies of one offer. */
  official_key?: string | null;
}

/** A candidate offer (SPEC §5 fields) — status is always "unverified" in phase 4 (D-076). */
export interface Candidate {
  id: string;
  item_id: string;
  title_fa: string;
  provider: string;
  official_url: string | null;
  category: Category | "unknown";
  domains: Domain[];
  what_you_get_fa: string;
  expires_at: string | null;
  /** SPEC §5 (v3.1): the company's own conditions, each with a verbatim quote; empty when the post states none. */
  conditions_fa: string[];
  /** SPEC §5 (v3.1): the exact inactivity rule when the post states one, else "نامعلوم" (S-091). */
  activity_rule_fa: string;
  needs_vpn: Tri;
  phone: PhoneRequirement;
  phone_country: string | null;
  card_needed: Tri;
  steps_fa: string[];
  status: "unverified";
  warning_level: WarningLevel;
  warning_text_fa: string | null;
  /** S-091: relay stations go only to the warning section, never the main tabs or Telegram. */
  section: "main" | "warning";
  screen_label: "free" | "trial";
  multi_account_converted: boolean;
  /** S-099: the AI layer's view for rules 7 and 11 (combined with the code layer when the card is made). */
  ai_rules?: { regional: boolean; shared_key: "leaked" | "donated" | "unsure" | "none" };
  evidence: Record<string, string>;
  /** س-۱۱۰: how many unbacked quantity numbers were replaced by «مقدار را در منبع ببینید». */
  numbers_removed?: number;
  sources: string[];
  first_seen: string;
  last_verified: null;
  ai: { screen: string; extract: string };
}

export interface Reject { item_id: string; source_id: string; at: string; reason: string }
