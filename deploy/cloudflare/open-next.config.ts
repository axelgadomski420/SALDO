/**
 * Szablon konfiguracji OpenNext dla Cloudflare.
 *
 * Wariant Workers jest aktywny od 2026-12-15: @opennextjs/cloudflare
 * i wrangler są devDependencies, a żywa kopia tego pliku stoi w
 * katalogu głównym repo jako open-next.config.ts (budowa:
 * `opennextjs-cloudflare build`). Ten szablon zostaje jako punkt
 * odniesienia wariantu hybrydowego. Instrukcja: docs/CLOUDFLARE_DEPLOY.md.
 */
import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import r2IncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/r2-incremental-cache";

export default defineCloudflareConfig({
  incrementalCache: r2IncrementalCache,
});
