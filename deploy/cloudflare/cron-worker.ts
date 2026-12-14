/**
 * Cloudflare Cron Trigger -> SALDO scheduler dispatch.
 *
 * Wywoływany co minutę (wrangler.cron.jsonc). Endpoint dispatch jest
 * idempotentny per slot, więc podwójne wywołanie jest nieszkodliwe.
 * CRON_SECRET musi być identyczny z sekretem aplikacji SALDO.
 */
interface Env {
  APP_BASE_URL: string;
  CRON_SECRET: string;
}

export default {
  async scheduled(_event: unknown, env: Env): Promise<void> {
    const response = await fetch(`${env.APP_BASE_URL}/api/cron/dispatch`, {
      method: "POST",
      headers: { Authorization: `Bearer ${env.CRON_SECRET}` },
    });
    if (!response.ok) {
      throw new Error(
        `SALDO cron dispatch failed: HTTP ${response.status} ${await response.text()}`,
      );
    }
  },
};
