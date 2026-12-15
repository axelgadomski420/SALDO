/**
 * SALDO unified scheduler (P0-12): one registry of system jobs, one
 * dispatcher poked every minute by an external scheduler or the worker
 * process. Schedules are Europe/Warsaw wall-clock based so DST never
 * drifts a daily job's local hour.
 *
 * Slot semantics: every job has discrete slots (an interval boundary or
 * a daily wall-clock time). A slot is executed at most once — the
 * job_runs unique key (job, slot) is the idempotency record. When the
 * dispatcher was down and slots were missed, the per-job policy decides:
 *   - "run-once-late": run the newest missed slot once, older missed
 *     slots are recorded as skipped (work like briefings/reports/backup
 *     must catch up, but running it N times is pointless);
 *   - "skip": only run a slot that is still fresh (within the grace
 *     window); stale slots are recorded as skipped (the OPERATOR queue
 *     persists its own work, so a late sweep adds nothing).
 */

export type MissedSlotPolicy = "run-once-late" | "skip";

export type JobSchedule =
  | { readonly kind: "interval"; readonly minutes: number }
  | { readonly kind: "daily"; readonly hour: number; readonly minute: number };

export interface SystemJob {
  readonly id: string;
  readonly label: string;
  readonly schedule: JobSchedule;
  readonly missedPolicy: MissedSlotPolicy;
  /** Hard cap; a handler exceeding it is recorded failed (timeout). */
  readonly timeoutSeconds: number;
  /** Optional jobs only run when their integration is configured. */
  readonly optional?: boolean;
}

export const SYSTEM_JOBS: readonly SystemJob[] = [
  {
    id: "operator-due",
    label: "Kolejka OPERATORA (zadania due + harmonogramy)",
    schedule: { kind: "interval", minutes: 5 },
    missedPolicy: "skip",
    timeoutSeconds: 240,
  },
  {
    id: "briefings",
    label: "Daily Briefingi organizacji",
    schedule: { kind: "interval", minutes: 15 },
    missedPolicy: "run-once-late",
    timeoutSeconds: 600,
  },
  {
    id: "monthly-reports",
    label: "Raporty miesięczne (poprzedni miesiąc)",
    schedule: { kind: "daily", hour: 6, minute: 20 },
    missedPolicy: "run-once-late",
    timeoutSeconds: 900,
  },
  {
    id: "backup",
    label: "Kopia zapasowa bazy danych",
    schedule: { kind: "daily", hour: 2, minute: 30 },
    missedPolicy: "run-once-late",
    timeoutSeconds: 1800,
  },
  {
    id: "privacy-purge",
    label: "Purge RODO po karencji usunięcia",
    schedule: { kind: "interval", minutes: 60 },
    missedPolicy: "run-once-late",
    timeoutSeconds: 900,
  },
  {
    id: "forecast-evaluation",
    label: "Ocena dojrzałych prognoz płynności",
    schedule: { kind: "daily", hour: 3, minute: 20 },
    missedPolicy: "run-once-late",
    timeoutSeconds: 600,
  },
  {
    id: "webhook-deliveries",
    label: "Dostawy webhooków wychodzących (retry z backoffem)",
    schedule: { kind: "interval", minutes: 5 },
    missedPolicy: "skip",
    timeoutSeconds: 240,
  },
  {
    id: "ai-catalog-refresh",
    label: "Odświeżenie katalogu modeli AI (OpenRouter)",
    schedule: { kind: "daily", hour: 4, minute: 10 },
    missedPolicy: "skip",
    timeoutSeconds: 300,
    optional: true,
  },
  {
    // Etap E: proactive detection must not depend on someone opening a
    // screen. Missed slots are skipped — the next pass re-reads the
    // current state and dedupe keys prevent duplicate notifications.
    id: "proactive-detection",
    label: "Detekcja proaktywna (terminy, umowy, kadencje, anomalie, płynność)",
    schedule: { kind: "interval", minutes: 15 },
    missedPolicy: "skip",
    timeoutSeconds: 300,
  },
  {
    // F-18: reaper reclaims operator tasks stuck in `running` past
    // their lease (requeue or dead-letter with audit).
    id: "task-reaper",
    label: "Reaper zawieszonych zadań operatora (F-18)",
    schedule: { kind: "interval", minutes: 5 },
    missedPolicy: "skip",
    timeoutSeconds: 120,
  },
  {
    // Retention in practice: daily cleanup of expired operational
    // categories; an active legal hold always wins (service checks).
    id: "retention-cleanup",
    label: "Czyszczenie retencyjne po okresach retencji",
    schedule: { kind: "daily", hour: 3, minute: 50 },
    missedPolicy: "run-once-late",
    timeoutSeconds: 600,
  },
  {
    // Weekly value report for organization owners (Mondays inside
    // the handler; the unique key makes other days a no-op record).
    id: "weekly-value-report",
    label: "Tygodniowy raport wartości SALDO dla właścicieli",
    schedule: { kind: "daily", hour: 7, minute: 10 },
    missedPolicy: "skip",
    timeoutSeconds: 600,
  },
  {
    // Mainstream automation: a change alert exists only when two real
    // KRS extracts differ; a failed fetch records an error, no alert.
    id: "counterparty-watch",
    label: "Monitoring zmian KRS kontrahentów (snapshot + diff)",
    schedule: { kind: "daily", hour: 5, minute: 40 },
    missedPolicy: "run-once-late",
    timeoutSeconds: 900,
  },
  {
    // Monthly registry re-verification (white list / CEIDG / VIES);
    // the handler skips organizations already verified this month.
    id: "registry-reverification",
    label: "Miesięczna re-weryfikacja rejestrów kontrahentów",
    schedule: { kind: "daily", hour: 5, minute: 50 },
    missedPolicy: "run-once-late",
    timeoutSeconds: 1800,
  },
  {
    // Month-close packages are PREPARED in the background; a human
    // approval closes the period. Preparation never closes anything.
    id: "month-close-prepare",
    label: "Przygotowanie paczek zamknięcia miesiąca",
    schedule: { kind: "daily", hour: 6, minute: 40 },
    missedPolicy: "run-once-late",
    timeoutSeconds: 900,
  },
  {
    // Office document chasing: refreshes missing-document status from
    // real counts and recomputes escalation levels. Reminders are
    // sent by a human action (or stay drafts without SMTP).
    id: "office-document-chase",
    label: "Braki dokumentów klientów biura (odświeżenie i eskalacja)",
    schedule: { kind: "daily", hour: 8, minute: 15 },
    missedPolicy: "run-once-late",
    timeoutSeconds: 900,
  },
  {
    // CORE BRAIN (0056): refresh of brain task statuses. A CORE error
    // is recorded per task and never blocks anything else; a completed
    // task becomes a proposal for a human, never an execution.
    id: "core-brain-sync",
    label: "Synchronizacja zadań mózgu CORE (statusy i propozycje)",
    schedule: { kind: "interval", minutes: 15 },
    missedPolicy: "skip",
    timeoutSeconds: 300,
  },
  {
    // Etap E: delegated autonomy re-drives approved PCAFE operations
    // inside auto-execute mandates (level 4-5, kill switch supreme).
    // Skipping a missed slot is safe: operations stay approved and the
    // next pass re-checks every limit before queueing anything.
    id: "delegated-autonomy",
    label: "Autonomia delegowana (operacje PCAFE w mandatach auto-execute)",
    schedule: { kind: "interval", minutes: 5 },
    missedPolicy: "skip",
    timeoutSeconds: 300,
  },
  {
    // LUMEN+ (0058): the daily digest is built per user at their own
    // digest hour — the hourly sweep builds only for users whose
    // Warsaw hour matches, and the per-day unique key makes a repeat
    // sweep a no-op. Digest content comes only from existing
    // notifications of that user and organization.
    id: "notification-digest",
    label: "Podsumowanie dzienne powiadomień (digest użytkowników)",
    schedule: { kind: "interval", minutes: 60 },
    missedPolicy: "run-once-late",
    timeoutSeconds: 300,
  },
  {
    // LUMEN+ (0058): critical-alert escalation watch. Evaluates the
    // statutory-deadline / PCAFE-wait / security triggers of every
    // organization. It NEVER places a voice call while the CORE
    // voice bridge is down — events record the true channel status
    // and the push/SMS fallback.
    id: "escalation-watch",
    label: "Eskalacja alertów krytycznych (nadzór wyzwalaczy)",
    schedule: { kind: "interval", minutes: 15 },
    missedPolicy: "skip",
    timeoutSeconds: 300,
  },
];

export function systemJob(id: string): SystemJob | null {
  return SYSTEM_JOBS.find((job) => job.id === id) ?? null;
}

/** A slot still counts as fresh for the "skip" policy within this age. */
export const SLOT_FRESHNESS_SECONDS = 180;

const WARSAW = "Europe/Warsaw";

interface WarsawParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

export function warsawParts(date: Date): WarsawParts {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: WARSAW,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const map: Record<string, number> = {};
  for (const part of fmt.formatToParts(date)) {
    if (part.type !== "literal") map[part.type] = Number(part.value);
  }
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour: map.hour % 24,
    minute: map.minute,
  };
}

/**
 * UTC instant of a Europe/Warsaw wall-clock time (iterative offset fix).
 * Nonexistent times (spring-forward gap) resolve to the first valid
 * instant after the gap; ambiguous times (fall-back) resolve to one of
 * the two occurrences deterministically — a daily job still runs once
 * that day because the slot key is the resolved instant's date label.
 */
export function warsawWallToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): Date {
  let utc = Date.UTC(year, month - 1, day, hour, minute, 0);
  for (let i = 0; i < 4; i += 1) {
    const parts = warsawParts(new Date(utc));
    const seen = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
    );
    const wanted = Date.UTC(year, month - 1, day, hour, minute);
    const diff = wanted - seen;
    if (diff === 0) break;
    utc += diff;
  }
  return new Date(utc);
}

function shiftDay(
  year: number,
  month: number,
  day: number,
  delta: number,
): { year: number; month: number; day: number } {
  const date = new Date(Date.UTC(year, month - 1, day + delta));
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

/** The newest slot at or before `now`, or null if none exists yet. */
export function latestSlotAtOrBefore(job: SystemJob, now: Date): Date | null {
  const schedule = job.schedule;
  if (schedule.kind === "interval") {
    const stepMs = schedule.minutes * 60_000;
    return new Date(Math.floor(now.getTime() / stepMs) * stepMs);
  }
  const parts = warsawParts(now);
  const today = warsawWallToUtc(
    parts.year,
    parts.month,
    parts.day,
    schedule.hour,
    schedule.minute,
  );
  if (today.getTime() <= now.getTime()) return today;
  const prev = shiftDay(parts.year, parts.month, parts.day, -1);
  return warsawWallToUtc(
    prev.year,
    prev.month,
    prev.day,
    schedule.hour,
    schedule.minute,
  );
}

/** The first slot strictly after `now`. */
export function nextSlotAfter(job: SystemJob, now: Date): Date {
  const schedule = job.schedule;
  if (schedule.kind === "interval") {
    const stepMs = schedule.minutes * 60_000;
    return new Date((Math.floor(now.getTime() / stepMs) + 1) * stepMs);
  }
  const parts = warsawParts(now);
  const today = warsawWallToUtc(
    parts.year,
    parts.month,
    parts.day,
    schedule.hour,
    schedule.minute,
  );
  if (today.getTime() > now.getTime()) return today;
  const next = shiftDay(parts.year, parts.month, parts.day, 1);
  return warsawWallToUtc(
    next.year,
    next.month,
    next.day,
    schedule.hour,
    schedule.minute,
  );
}

/**
 * Slots in (after, upTo] — i.e. due slots newer than the last handled
 * one. Capped so a long outage does not enumerate thousands of slots;
 * the caller only needs the newest plus a missed count.
 */
export function dueSlots(
  job: SystemJob,
  after: Date | null,
  now: Date,
  cap = 500,
): { slots: Date[]; truncated: boolean } {
  const latest = latestSlotAtOrBefore(job, now);
  if (!latest) return { slots: [], truncated: false };
  if (after && latest.getTime() <= after.getTime()) {
    return { slots: [], truncated: false };
  }
  if (!after) {
    // First ever dispatch: only the current slot is due. History before
    // the scheduler existed is not "missed work".
    return { slots: [latest], truncated: false };
  }
  const slots: Date[] = [];
  let cursor = nextSlotAfter(job, after);
  let truncated = false;
  while (cursor.getTime() <= latest.getTime()) {
    if (slots.length >= cap) {
      truncated = true;
      break;
    }
    slots.push(cursor);
    cursor = nextSlotAfter(job, cursor);
  }
  if (truncated) {
    // Keep the newest slot representable for run-once-late.
    if (slots[slots.length - 1]?.getTime() !== latest.getTime()) {
      slots.push(latest);
    }
  }
  return { slots, truncated };
}

export interface DispatchPlan {
  /** Slot to execute now, or null when nothing should run. */
  readonly runSlot: Date | null;
  /** Missed slots to record as skipped. */
  readonly skippedSlots: readonly Date[];
  readonly reason: string;
}

/**
 * Decide what a dispatch does for one job given its due slots.
 * Pure function — the server layer persists and executes the plan.
 */
export function planDispatch(
  job: SystemJob,
  due: readonly Date[],
  now: Date,
): DispatchPlan {
  if (due.length === 0) {
    return { runSlot: null, skippedSlots: [], reason: "brak due slotów" };
  }
  const newest = due[due.length - 1];
  const older = due.slice(0, -1);
  if (job.missedPolicy === "run-once-late") {
    return {
      runSlot: newest,
      skippedSlots: older,
      reason:
        older.length > 0
          ? `nadrabianie: najnowszy slot wykonany raz, ${older.length} starszych pominiętych`
          : "slot na czas",
    };
  }
  const ageSeconds = (now.getTime() - newest.getTime()) / 1000;
  if (ageSeconds <= SLOT_FRESHNESS_SECONDS) {
    return {
      runSlot: newest,
      skippedSlots: older,
      reason: "świeży slot w oknie tolerancji",
    };
  }
  return {
    runSlot: null,
    skippedSlots: due,
    reason: `polityka skip: slot spóźniony o ${Math.round(ageSeconds)} s, praca kolejki nie ginie`,
  };
}

export function scheduleLabel(job: SystemJob): string {
  const schedule = job.schedule;
  if (schedule.kind === "interval") {
    return schedule.minutes >= 60 && schedule.minutes % 60 === 0
      ? `co ${schedule.minutes / 60} h`
      : `co ${schedule.minutes} min`;
  }
  const hh = String(schedule.hour).padStart(2, "0");
  const mm = String(schedule.minute).padStart(2, "0");
  return `codziennie ${hh}:${mm} Europe/Warsaw`;
}

/** Platform admins are an explicit env allowlist of e-mails. */
export function parsePlatformAdmins(
  raw: string | undefined,
): ReadonlySet<string> {
  if (!raw) return new Set();
  return new Set(
    raw
      .split(",")
      .map((entry) => entry.trim().toLowerCase())
      .filter((entry) => entry.includes("@")),
  );
}

export function isPlatformAdmin(
  email: string | null | undefined,
  raw: string | undefined,
): boolean {
  if (!email) return false;
  return parsePlatformAdmins(raw).has(email.trim().toLowerCase());
}
