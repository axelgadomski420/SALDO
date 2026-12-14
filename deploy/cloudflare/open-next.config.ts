/**
 * Szablon konfiguracji OpenNext dla Cloudflare.
 *
 * Przy wyborze wariantu Workers: zainstaluj @opennextjs/cloudflare
 * i wrangler, przenieś ten plik do katalogu głównego repo jako
 * open-next.config.ts, dodaj initOpenNextCloudflareForDev() w
 * next.config.ts i buduj przez `opennextjs-cloudflare build`.
 * W wariancie hybrydowym (rekomendowanym na start) ten plik nie jest
 * używany. Instrukcja: docs/CLOUDFLARE_DEPLOY.md.
 */
// @ts-expect-error — pakiet instalowany dopiero przy wariancie Workers
import { defineCloudflareConfig } from "@opennextjs/cloudflare";
// @ts-expect-error — pakiet instalowany dopiero przy wariancie Workers
import r2IncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/r2-incremental-cache";

export default defineCloudflareConfig({
  incrementalCache: r2IncrementalCache,
});
