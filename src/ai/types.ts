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
  needs_vpn: Tri;
  phone: PhoneRequirement;
  phone_country: string | null;
  card_needed: Tri;
  steps_fa: string[];
  status: "unverified";
  warning_level: WarningLevel;
  warning_text_fa: string | null;
  screen_label: "free" | "trial";
  multi_account_converted: boolean;
  evidence: Record<string, string>;
  sources: string[];
  first_seen: string;
  last_verified: null;
  ai: { screen: string; extract: string };
}

export interface Reject { item_id: string; source_id: string; at: string; reason: string }
