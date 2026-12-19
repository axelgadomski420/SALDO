/**
 * SALDO backup policy (P0-3): manifest shape, object naming, retention
 * (daily/weekly/monthly), freshness alerting and restore-target safety.
 * Pure functions — the I/O lives in src/server/backup/service.ts.
 */

export interface BackupManifest {
  readonly format: "saldo-backup-manifest";
  readonly version: 1;
  readonly createdAt: string;
  readonly databaseName: string;
  /** Highest applied schema migration at dump time, null when unknown. */
  readonly migrationVersion: number | null;
  readonly tableCount: number | null;
  /**
   * Format archiwum: `postgresql-custom` (pg_dump) albo `sqlite-sql`
   * (logiczny eksport SQL bazy D1 — patrz docs/BACKUP_RESTORE.md).
   */
  readonly dumpFormat: "postgresql-custom" | "sqlite-sql";
  readonly dumpKey: string;
  /** SHA-256 of the plaintext pg_dump archive. */
  readonly dumpSha256: string;
  readonly dumpSizeBytes: number;
  readonly encrypted: boolean;
  /** SHA-256 of the stored object (ciphertext when encrypted). */
  readonly storedSha256: string;
  readonly storedSizeBytes: number;
  readonly trigger: string;
}

export function buildBackupManifest(
  input: Omit<BackupManifest, "format" | "version" | "dumpFormat"> & {
    dumpFormat?: BackupManifest["dumpFormat"];
  },
): BackupManifest {
  const { dumpFormat, ...rest } = input;
  return {
    format: "saldo-backup-manifest",
    version: 1,
    dumpFormat: dumpFormat ?? "postgresql-custom",
    ...rest,
  };
}

export function parseBackupManifest(raw: string): BackupManifest {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error("Manifest backupu nie jest poprawnym JSON.");
  }
  const m = data as Partial<BackupManifest>;
  if (
    m.format !== "saldo-backup-manifest" ||
    m.version !== 1 ||
    typeof m.createdAt !== "string" ||
    typeof m.databaseName !== "string" ||
    typeof m.dumpKey !== "string" ||
    typeof m.dumpSha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(m.dumpSha256) ||
    typeof m.storedSha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(m.storedSha256) ||
    typeof m.encrypted !== "boolean" ||
    (m.dumpFormat !== undefined &&
      m.dumpFormat !== "postgresql-custom" &&
      m.dumpFormat !== "sqlite-sql")
  ) {
    throw new Error(
      "Manifest backupu ma nieznany format lub brakuje mu pól integralności — odtworzenie wstrzymane.",
    );
  }
  return m as BackupManifest;
}

/**
 * Object keys for one backup run. Date-partitioned so bucket lifecycle
 * rules can mirror retention; the run id makes concurrent/retried runs
 * collision-free.
 */
export function backupObjectKeys(
  createdAt: Date,
  runId: string,
  encrypted: boolean,
  prefix = "database",
): { dumpKey: string; manifestKey: string } {
  const iso = createdAt.toISOString();
  const [year, month, day] = iso.slice(0, 10).split("-");
  const stamp = iso.replace(/[:.]/g, "-").replace("T", "_").replace("Z", "");
  const base = `${prefix}/${year}/${month}/${day}/saldo-${stamp}-${runId.slice(0, 8)}`;
  return {
    dumpKey: `${base}.dump${encrypted ? ".enc" : ""}`,
    manifestKey: `${base}.manifest.json`,
  };
}

export interface RetentionPolicy {
  readonly daily: number;
  readonly weekly: number;
  readonly monthly: number;
}

export const DEFAULT_RETENTION: RetentionPolicy = {
  daily: 7,
  weekly: 4,
  monthly: 6,
};

export function retentionFromEnv(
  env: Record<string, string | undefined>,
): RetentionPolicy {
  const parse = (value: string | undefined, fallback: number): number => {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed >= 0 && parsed <= 365
      ? parsed
      : fallback;
  };
  return {
    daily: parse(env.BACKUP_RETENTION_DAILY, DEFAULT_RETENTION.daily),
    weekly: parse(env.BACKUP_RETENTION_WEEKLY, DEFAULT_RETENTION.weekly),
    monthly: parse(env.BACKUP_RETENTION_MONTHLY, DEFAULT_RETENTION.monthly),
  };
}

export interface BackupEntry {
  readonly manifestKey: string;
  readonly dumpKey: string;
  readonly createdAt: Date;
}

function isoWeekKey(date: Date): string {
  const d = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(
    ((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7,
  );
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/**
 * Grandfather-father-son retention: keep every backup from the last
 * `daily` days (several runs a day are all kept — pruning must not eat
 * a same-day copy), plus the newest backup of each of the last
 * `weekly` ISO weeks and each of the last `monthly` months (union).
 * The single newest backup is always kept, even with a zeroed policy —
 * retention must never delete the last copy.
 */
export function selectRetention(
  entries: readonly BackupEntry[],
  policy: RetentionPolicy,
): { keep: BackupEntry[]; delete: BackupEntry[] } {
  const sorted = [...entries].sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
  );
  const keep = new Set<string>();
  if (sorted[0]) keep.add(sorted[0].manifestKey);

  // Daily window: all backups whose calendar day is among the newest
  // `daily` distinct days present.
  const days: string[] = [];
  for (const entry of sorted) {
    const day = entry.createdAt.toISOString().slice(0, 10);
    if (!days.includes(day)) days.push(day);
  }
  const keptDays = new Set(days.slice(0, policy.daily));
  for (const entry of sorted) {
    if (keptDays.has(entry.createdAt.toISOString().slice(0, 10))) {
      keep.add(entry.manifestKey);
    }
  }

  const keepNewestPerBucket = (
    bucketOf: (date: Date) => string,
    limit: number,
  ) => {
    const seen = new Set<string>();
    for (const entry of sorted) {
      const bucket = bucketOf(entry.createdAt);
      if (seen.has(bucket)) continue;
      seen.add(bucket);
      if (seen.size <= limit) keep.add(entry.manifestKey);
    }
  };
  keepNewestPerBucket(isoWeekKey, policy.weekly);
  keepNewestPerBucket((d) => d.toISOString().slice(0, 7), policy.monthly);

  return {
    keep: sorted.filter((e) => keep.has(e.manifestKey)),
    delete: sorted.filter((e) => !keep.has(e.manifestKey)),
  };
}

export interface BackupAlert {
  readonly severity: "warning" | "critical";
  readonly text: string;
}

export const BACKUP_MAX_AGE_HOURS = 26;

/**
 * Freshness alert for the Daily Briefing: no successful backup ever, a
 * failed latest run, or the last success older than 26 hours (daily
 * schedule + slack) all surface instead of failing silently.
 */
export function evaluateBackupAlert(input: {
  lastSuccessAt: Date | null;
  lastRunStatus: string | null;
  lastRunError: string | null;
  now: Date;
}): BackupAlert | null {
  if (input.lastRunStatus === "failed") {
    return {
      severity: "critical",
      text: `[BACKUP] Ostatnia kopia zapasowa bazy nie powiodła się${input.lastRunError ? `: ${input.lastRunError}` : ""}. Sprawdź harmonogram OPERATORA i konfigurację magazynu backupów.`,
    };
  }
  if (!input.lastSuccessAt) {
    return {
      severity: "critical",
      text: "[BACKUP] Brak udanej kopii zapasowej bazy danych. Uruchom zadanie backup-database OPERATORA albo skrypt npm run backup i zweryfikuj odtworzenie.",
    };
  }
  const ageHours =
    (input.now.getTime() - input.lastSuccessAt.getTime()) / 3_600_000;
  if (ageHours > BACKUP_MAX_AGE_HOURS) {
    return {
      severity: "warning",
      text: `[BACKUP] Ostatnia udana kopia zapasowa bazy ma ${Math.floor(ageHours)} h (limit ${BACKUP_MAX_AGE_HOURS} h). Sprawdź, czy harmonogram backupu działa.`,
    };
  }
  return null;
}

/** Database name from a postgres URL, without leaking credentials. */
export function databaseNameFromUrl(url: string): string {
  const parsed = new URL(url);
  const name = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  if (!name) throw new Error("URL bazy danych nie zawiera nazwy bazy.");
  return name;
}

function sameDatabase(a: string, b: string): boolean {
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    return (
      ua.hostname === ub.hostname &&
      (ua.port || "5432") === (ub.port || "5432") &&
      databaseNameFromUrl(a) === databaseNameFromUrl(b)
    );
  } catch {
    return false;
  }
}

/**
 * Restore safety gate. Restoring overwrites data, so it always requires
 * typing the target database name; restoring over the production
 * DATABASE_URL additionally requires an explicit production flag.
 * Returns the confirmed database name or throws with the reason.
 */
export function assertRestoreTarget(input: {
  targetUrl: string;
  productionUrl?: string | null;
  confirmDatabase?: string | null;
  allowProduction?: boolean;
}): string {
  const targetName = databaseNameFromUrl(input.targetUrl);
  if (!input.confirmDatabase) {
    throw new Error(
      `Odtworzenie nadpisze bazę „${targetName}”. Potwierdź nazwę bazy flagą --confirm-database ${targetName}.`,
    );
  }
  if (input.confirmDatabase !== targetName) {
    throw new Error(
      `Potwierdzona nazwa „${input.confirmDatabase}” nie zgadza się z bazą docelową „${targetName}” — odtworzenie wstrzymane.`,
    );
  }
  if (
    input.productionUrl &&
    sameDatabase(input.targetUrl, input.productionUrl) &&
    !input.allowProduction
  ) {
    throw new Error(
      "Baza docelowa jest tą samą bazą co DATABASE_URL (produkcyjna). " +
        "Odtworzenie na produkcję wymaga dodatkowo flagi --allow-production i świadomej decyzji operatora (runbook docs/BACKUP_RESTORE.md).",
    );
  }
  return targetName;
}
