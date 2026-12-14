import type { MetadataRoute } from "next";
import { cookies } from "next/headers";
import { buildManifest } from "@/domain/pwa";

/** Web app manifest; language follows the locale cookie. */
export default async function manifest(): Promise<MetadataRoute.Manifest> {
  const cookie = (await cookies()).get("saldo_locale")?.value ?? "";
  return buildManifest(cookie.startsWith("en") ? "en" : "pl") as MetadataRoute.Manifest;
}
