import {
  KontomatikProvider,
  kontomatikConfigFromEnv,
} from "./kontomatik.ts";
import {
  providerNotConfigured,
  type BankingProvider,
  type BankingProviderId,
} from "./provider.ts";
import { SaltEdgeProvider, saltEdgeConfigFromEnv } from "./saltedge.ts";

/**
 * Provider registry: the organization chooses the AIS provider per
 * connection (Salt Edge under its partner licence, or Kontomatik with
 * the strongest Polish bank coverage). A provider without server
 * credentials is explicitly unconfigured — never faked.
 */

const cache = new Map<BankingProviderId, BankingProvider | null>();

export function getProviderById(
  providerId: BankingProviderId,
): BankingProvider | null {
  if (!cache.has(providerId)) {
    if (providerId === "saltedge") {
      const config = saltEdgeConfigFromEnv();
      cache.set(providerId, config ? new SaltEdgeProvider(config) : null);
    } else {
      const config = kontomatikConfigFromEnv();
      cache.set(providerId, config ? new KontomatikProvider(config) : null);
    }
  }
  return cache.get(providerId) ?? null;
}

export function requireProviderById(
  providerId: BankingProviderId,
): BankingProvider {
  const provider = getProviderById(providerId);
  if (!provider) throw providerNotConfigured(providerId);
  return provider;
}

export interface ProviderStatus {
  readonly id: BankingProviderId;
  readonly configured: boolean;
  /** Minimum hours between automatic syncs (provider/PSD2 limits). */
  readonly minSyncIntervalHours: number;
}

export function providerStatuses(): ProviderStatus[] {
  return [
    {
      id: "saltedge",
      configured: getProviderById("saltedge") !== null,
      minSyncIntervalHours: 6,
    },
    {
      id: "kontomatik",
      configured: getProviderById("kontomatik") !== null,
      // Kontomatik Multiple Access: max 4 imports per 24 h (PSD2).
      minSyncIntervalHours: 6,
    },
  ];
}

/** Default provider for a new connection: first configured, Salt Edge first. */
export function defaultProviderId(): BankingProviderId | null {
  if (getProviderById("saltedge")) return "saltedge";
  if (getProviderById("kontomatik")) return "kontomatik";
  return null;
}

export function anyProviderConfigured(): boolean {
  return defaultProviderId() !== null;
}
