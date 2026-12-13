import type { Metadata } from "next";
import type { ReactNode } from "react";
import { languageOf, t } from "@/domain/i18n";
import { getPool } from "@/server/db";
import { requestLocale } from "@/server/i18n";
import { LocaleProvider } from "./i18n-client";
import "./globals.css";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await requestLocale(getPool() ?? undefined).catch(
    () => "pl-PL" as const,
  );
  return {
    title: "SALDO — Autonomous Financial Intelligence",
    description: t(locale, "home.metaDescription"),
  };
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const locale = await requestLocale(getPool() ?? undefined).catch(
    () => "pl-PL" as const,
  );
  return (
    <html lang={languageOf(locale)}>
      <body>
        <LocaleProvider initialLocale={locale}>{children}</LocaleProvider>
      </body>
    </html>
  );
}
