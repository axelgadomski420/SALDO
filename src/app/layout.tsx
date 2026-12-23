import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { languageOf, t } from "@/domain/i18n";
import { normalizeLook, LOOK_COOKIE } from "@/domain/looks";
import { normalizeTheme, THEME_COOKIE } from "@/domain/pwa";
import { translatePhrase } from "@/domain/phrase";
import { getPool } from "@/server/db";
import { requestLocale } from "@/server/i18n";
import AnnouncementBanner from "./AnnouncementBanner";
import CommandPalette from "./CommandPalette";
import CookieConsent from "./CookieConsent";
import { LocaleProvider } from "./i18n-client";
import AppNav from "./AppNav";
import { activeProfileContext } from "./ProfileBar";
import PwaClient from "./PwaClient";
import ViewTransitions from "./ViewTransitions";
import SiteFooter from "./SiteFooter";
import "./globals.css";
import "./aether.css";
import "./surface.css";
import "./look3.css";

/** Zoom is never disabled (WCAG 1.4.4); theme colour follows the OS. */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f7f9" },
    { media: "(prefers-color-scheme: dark)", color: "#0a0c10" },
  ],
};

export async function generateMetadata(): Promise<Metadata> {
  const locale = await requestLocale(getPool() ?? undefined).catch(
    () => "pl-PL" as const,
  );
  const description = t(locale, "home.metaDescription");
  const ogDescription =
    "SALDO to platforma finansowo-księgowa ekosystemu AXUI: faktury, podatki i terminy pilnowane na bieżąco, zanim problem się pojawi. Kontakt: axui@axui.pl.";
  return {
    metadataBase: new URL("https://saldo.axui.pl"),
    title: "SALDO — finanse i księgowość, które same pilnują terminów",
    description,
    applicationName: "SALDO",
    alternates: { canonical: "/" },
    openGraph: {
      type: "website",
      siteName: "AXUI",
      locale: "pl_PL",
      url: "https://saldo.axui.pl/",
      title: "SALDO — finanse i księgowość, które same pilnują terminów",
      description: ogDescription,
      images: [
        {
          url: "/og.png",
          width: 1200,
          height: 628,
          alt: "Znak AXUI w kolorze SALDO — finanse i księgowość",
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title: "SALDO — finanse i księgowość, które same pilnują terminów",
      description: ogDescription,
      images: ["/og.png"],
    },
    manifest: "/manifest.webmanifest",
    appleWebApp: {
      capable: true,
      title: "SALDO",
      statusBarStyle: "black-translucent",
    },
    icons: {
      icon: [
        { url: "/icons/icon.svg", type: "image/svg+xml" },
        { url: "/api/pwa/icon/192", sizes: "192x192", type: "image/png" },
        { url: "/api/pwa/icon/512", sizes: "512x512", type: "image/png" },
      ],
      apple: [{ url: "/api/pwa/icon/180", sizes: "180x180", type: "image/png" }],
    },
  };
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const locale = await requestLocale(getPool() ?? undefined).catch(
    () => "pl-PL" as const,
  );
  const theme = normalizeTheme((await cookies()).get(THEME_COOKIE)?.value);
  // Wygląd (AETHER §13.8): brak cookie = Wygląd 3 (domyślny rodziny);
  // zapisany look1/look2 przechodzi bez zmian — wybór użytkownika zostaje.
  const look = normalizeLook((await cookies()).get(LOOK_COOKIE)?.value);
  const activeProfile = await activeProfileContext().catch(() => null);
  return (
    <html
      lang={languageOf(locale)}
      data-theme={theme === "system" ? undefined : theme}
      data-look={look}
      data-profile={activeProfile?.profile}
      data-org-variant={activeProfile?.colorVariant ?? undefined}
    >
      <body>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              "@context": "https://schema.org",
              "@type": "SoftwareApplication",
              name: "SALDO",
              url: "https://saldo.axui.pl/",
              applicationCategory: "FinanceApplication",
              operatingSystem: "Web",
              inLanguage: "pl",
              description:
                "SALDO — platforma finansowo-księgowa ekosystemu AXUI: faktury, podatki i terminy pilnowane na bieżąco przez deterministyczny silnik i mózg CORE.",
              publisher: {
                "@type": "Organization",
                name: "AXUI",
                url: "https://axui.pl/",
                email: "axui@axui.pl",
              },
              offers: {
                "@type": "AggregateOffer",
                priceCurrency: "PLN",
                lowPrice: "99",
                highPrice: "499",
                description:
                  "Abonamenty miesięczne brutto wg profilu: PRIVATE 99 zł, JDG 149 zł, COMPANY 499 zł, FOUNDATION 499 zł.",
              },
            }),
          }}
        />
        <a className="skip-link" href="#main">
          {translatePhrase(languageOf(locale), "Przejdź do treści głównej")}
        </a>
        <AppNav />
        <AnnouncementBanner />
        <LocaleProvider initialLocale={locale}>
          {children}
          <CommandPalette />
          <ViewTransitions />
        </LocaleProvider>
        <SiteFooter />
        <CookieConsent />
        <PwaClient />
      </body>
    </html>
  );
}
