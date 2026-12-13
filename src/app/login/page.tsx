import { getPool } from "@/server/db";
import { requestLocale } from "@/server/i18n";
import LoginClient from "./LoginClient";

export default async function LoginPage() {
  const locale = await requestLocale(getPool() ?? undefined).catch(
    () => "pl-PL" as const,
  );
  return <LoginClient initialLocale={locale} />;
}
