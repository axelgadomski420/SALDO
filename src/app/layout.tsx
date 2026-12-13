import type { Metadata } from "next";
import type { ReactNode } from "react";
import { languageOf } from "@/domain/i18n";
import { getPool } from "@/server/db";
import { requestLocale } from "@/server/i18n";
import "./globals.css";

export const metadata: Metadata = {
  title: "SALDO — Autonomous Financial Intelligence",
  description:
    "Autonomiczna platforma finansowo-księgowa. Zanim problem się pojawi, SALDO już zna rozwiązanie.",
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const locale = await requestLocale(getPool() ?? undefined).catch(
    () => "pl-PL" as const,
  );
  return (
    <html lang={languageOf(locale)}>
      <body>{children}</body>
    </html>
  );
}
