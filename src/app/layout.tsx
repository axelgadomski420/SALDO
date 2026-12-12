import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "SALDO — Autonomous Financial Intelligence",
  description:
    "Autonomiczna platforma finansowo-księgowa. Zanim problem się pojawi, SALDO już zna rozwiązanie.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="pl">
      <body>{children}</body>
    </html>
  );
}
