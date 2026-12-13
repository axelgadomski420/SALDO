import { getPool } from "@/server/db";
import { requestLocale } from "@/server/i18n";
import RegisterClient from "./RegisterClient";

export default async function RegisterPage() {
  const locale = await requestLocale(getPool() ?? undefined).catch(
    () => "pl-PL" as const,
  );
  return <RegisterClient initialLocale={locale} />;
}
