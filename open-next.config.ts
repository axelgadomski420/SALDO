/**
 * Konfiguracja OpenNext dla Cloudflare Workers (wariant Workers,
 * docs/CLOUDFLARE_DEPLOY.md). Plik używany WYŁĄCZNIE przez
 * `opennextjs-cloudflare build`; klasyczny build Node (`next build`)
 * go nie czyta, więc lokalny harness działa bez zmian.
 */
import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import r2IncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/r2-incremental-cache";

export default defineCloudflareConfig({
  incrementalCache: r2IncrementalCache,
});
