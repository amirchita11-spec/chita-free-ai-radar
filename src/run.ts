// Hourly pipeline entry. Phase 1: skeleton only — records the run in state/status.json.
// Later phases plug in: collect → normalize → dedupe → blocklist → ai → verify → store → site → telegram.
import { recordRun } from "./lib/cli.js";

await recordRun("radar", async () => {});
