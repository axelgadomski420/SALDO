import type { Pool } from "pg";

import {
  classifyChatCommand,
  composeReadAnswer,
  pickFocusItem,
  type ChatReadFigures,
} from "@/domain/chat";
import { coreBrainConfig } from "@/server/coreBrain/client";
import {
  CoreBrainServiceError,
  refreshBrainTasks,
  sendChatCommandToBrain,
} from "@/server/coreBrain/service";
import { getCommandCenter } from "@/server/command/service";

/**
 * Czat sterujący + tryb Spokój (PROGRAM PRODUKCYJNY, migracja 0059).
 *
 * Kontrakt:
 *  - zapytania tylko-do-odczytu odpowiadają z danych SALDO
 *    (te same agregaty, które pokazuje Centrum dowodzenia) — liczby
 *    pochodzą z bazy, nigdy z tekstu użytkownika ani z modelu;
 *  - polecenie akcji przy połączonym mózgu CORE staje się zadaniem
 *    mózgu; jego wynik wraca jako propozycja w kolejce akceptacji.
 *    Czat niczego nie wykonuje i niczego nie zatwierdza;
 *  - bez skonfigurowanego/połączonego CORE okno działa w trybie
 *    zapytań lokalnych z jawnym statusem, a akcje są niedostępne
 *    z podanym powodem;
 *  - historia rozmowy jest zapisywana per użytkownik i organizacja;
 *    status zadania mózgu i powstała propozycja są widoczne przy
 *    wiadomości (payload), nie trzeba ich szukać po panelach.
 */

export class ChatError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ChatMode =
  | { readonly mode: "core" }
  | {
      readonly mode: "local";
      readonly reason: "core_not_configured" | "not_linked" | "disabled";
      readonly message: string;
    };

export async function chatMode(pool: Pool, organizationId: string): Promise<ChatMode> {
  const config = coreBrainConfig();
  if (!config.configured) {
    return {
      mode: "local",
      reason: "core_not_configured",
      message:
        "Tryb lokalny: mózg CORE nie jest skonfigurowany (SALDO_CORE_URL / SALDO_CORE_API_KEY). Zapytania odpowiadają z danych SALDO; polecenia akcji są niedostępne.",
    };
  }
  const { rows } = await pool.query(
    `select enabled from core_brain_links where organization_id = $1`,
    [organizationId],
  );
  const link = rows[0] as { enabled: boolean } | undefined;
  if (!link) {
    return {
      mode: "local",
      reason: "not_linked",
      message:
        "Tryb lokalny: organizacja nie jest połączona z mózgiem CORE. Połącz ją w panelu „Mózg CORE”, aby polecenia akcji mogły trafiać do mózgu.",
    };
  }
  if (!link.enabled) {
    return {
      mode: "local",
      reason: "disabled",
      message:
        "Tryb lokalny: integracja z mózgiem CORE jest wyłączona (kill switch). Zapytania działają; akcje są wstrzymane.",
    };
  }
  return { mode: "core" };
}

interface MessageRow {
  id: string;
  conversation_id: string;
  role: string;
  kind: string;
  body: string;
  payload: Record<string, unknown>;
  brain_task_id: string | null;
  created_at: Date | string;
}

const iso = (v: Date | string): string =>
  v instanceof Date ? v.toISOString() : String(v);

function messageDto(row: MessageRow) {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    role: row.role,
    kind: row.kind,
    body: row.body,
    payload: row.payload ?? {},
    brainTaskId: row.brain_task_id,
    createdAt: iso(row.created_at),
  };
}

async function figuresFor(pool: Pool, organizationId: string, userId: string) {
  const center = await getCommandCenter(pool, organizationId, userId);
  // Ten sam agregat zaległości, który liczy Centrum dowodzenia dla
  // briefu dnia (brutto z korektami, minus potwierdzone dopasowania
  // bankowe i alokacje kapitału windykacji) — czat nie liczy po
  // swojemu, więc liczby w oknie i w Centrum są zawsze zgodne.
  const { rows: overdueRows } = await pool.query(
    `select count(*)::int as n, coalesce(sum(open_minor), 0)::bigint as total
       from (
         select greatest(
                  coalesce(i.base_gross_minor, i.gross_minor)
                  + coalesce((select sum(coalesce(c.base_gross_minor, c.gross_minor))
                                from sales_invoices c
                               where c.organization_id = i.organization_id
                                 and c.correction_root_invoice_id = i.id
                                 and c.status in ('accepted','issued_offline','imported')), 0)
                  - coalesce((select sum(t.amount_minor) from transaction_matches m
                                join bank_transactions t on t.id = m.transaction_id
                               where m.sales_invoice_id = i.id
                                 and m.status = 'confirmed' and t.amount_minor > 0), 0)
                  - coalesce((select sum((p.allocation->>'principalMinor')::bigint)
                                from collection_payments p
                               where p.sales_invoice_id = i.id), 0),
                  0) as open_minor
           from sales_invoices i
          where i.organization_id = $1
            and i.document_type in ('invoice', 'settlement')
            and i.status in ('sent', 'accepted', 'imported', 'issued_offline')
            and coalesce(i.payment_due_date, i.issue_date + 14) < current_date
       ) overdue
      where open_minor > 0`,
    [organizationId],
  );
  const overdueRow = overdueRows[0] as { n: number; total: string } | undefined;
  const forecastRaw = center.forecast as Record<string, unknown> | null;
  const figures: ChatReadFigures = {
    approvals: center.approvals.items.map((item) => ({
      title: item.title,
      source: item.source,
      state: item.state,
    })),
    overdue: {
      count: overdueRow?.n ?? 0,
      totalOpenMinor: Number(overdueRow?.total ?? 0),
    },
    deadlines: center.deadlines.slice(0, 10).map((d) => ({
      title: String(d.title),
      dueDate: String(d.dueDate),
      kind: String(d.kind),
      caseNumber: String(d.caseNumber),
    })),
    forecast: forecastRaw
      ? {
          startingKnown: Boolean(forecastRaw.startingKnown),
          freeCashMinor: (forecastRaw.freeCashMinor as number | null) ?? null,
          baseEndingMinor: (forecastRaw.baseEndingMinor as number | null) ?? null,
          firstNegativeDate: (forecastRaw.firstNegativeDate as string | null) ?? null,
        }
      : null,
    cases: center.cases.map((c) => ({
      number: String(c.number),
      title: String(c.title),
      status: String(c.status),
    })),
    focus: pickFocusItem(center.dayBrief),
  };
  return { center, figures };
}

/** Ekran Spokój: jedna główna rzecz + status trybu czatu. */
export async function getCalmHome(pool: Pool, organizationId: string, userId: string) {
  const { center, figures } = await figuresFor(pool, organizationId, userId);
  const mode = await chatMode(pool, organizationId);
  const { rows: roleRows } = await pool.query(
    `select role from memberships where organization_id = $1 and user_id = $2`,
    [organizationId, userId],
  );
  return {
    organization: center.organization,
    role: (roleRows[0] as { role: string } | undefined)?.role ?? null,
    focus: figures.focus,
    approvalsTotal: center.approvals.summary.total,
    mode,
  };
}

export async function listChat(pool: Pool, organizationId: string, userId: string) {
  const { rows: conversations } = await pool.query(
    `select id, title, created_at, updated_at from chat_conversations
      where organization_id = $1 and user_id = $2
      order by updated_at desc limit 20`,
    [organizationId, userId],
  );
  const conversation = conversations[0] as
    | { id: string; title: string; created_at: Date | string; updated_at: Date | string }
    | undefined;
  let messages: ReturnType<typeof messageDto>[] = [];
  if (conversation) {
    messages = await loadMessages(pool, conversation.id);
  }
  return {
    conversations: conversations.map((c) => {
      const row = c as { id: string; title: string; created_at: Date | string; updated_at: Date | string };
      return {
        id: row.id,
        title: row.title,
        createdAt: iso(row.created_at),
        updatedAt: iso(row.updated_at),
      };
    }),
    activeConversationId: conversation?.id ?? null,
    messages,
  };
}

async function loadMessages(pool: Pool, conversationId: string) {
  const { rows } = await pool.query(
    `select m.*, t.status as brain_status, t.core_task_id,
            p.id as proposal_id, p.status as proposal_status
       from chat_messages m
       left join core_brain_tasks t on t.id = m.brain_task_id
       left join core_brain_proposals p on p.brain_task_id = m.brain_task_id
      where m.conversation_id = $1
      order by m.created_at asc limit 200`,
    [conversationId],
  );
  return (rows as (MessageRow & {
    brain_status: string | null;
    core_task_id: string | null;
    proposal_id: string | null;
    proposal_status: string | null;
  })[]).map((row) => ({
    ...messageDto(row),
    payload: {
      ...(row.payload ?? {}),
      ...(row.brain_task_id
        ? {
            brainStatus: row.brain_status,
            coreTaskId: row.core_task_id,
            proposalId: row.proposal_id,
            proposalStatus: row.proposal_status,
          }
        : {}),
    },
  }));
}

async function ensureConversation(
  pool: Pool,
  organizationId: string,
  userId: string,
  conversationId: string | null,
  firstText: string,
): Promise<string> {
  if (conversationId && UUID.test(conversationId)) {
    const { rows } = await pool.query(
      `select id from chat_conversations
        where id = $1 and organization_id = $2 and user_id = $3`,
      [conversationId, organizationId, userId],
    );
    if (rows[0]) return conversationId;
    throw new ChatError(404, "Rozmowa nie istnieje.");
  }
  const { rows } = await pool.query(
    `insert into chat_conversations (organization_id, user_id, title)
     values ($1, $2, $3) returning id`,
    [organizationId, userId, firstText.trim().slice(0, 80)],
  );
  return (rows[0] as { id: string }).id;
}

async function appendMessage(
  pool: Pool,
  input: {
    conversationId: string;
    organizationId: string;
    userId: string;
    role: "user" | "assistant";
    kind: string;
    body: string;
    payload?: Record<string, unknown>;
    brainTaskId?: string | null;
  },
) {
  const { rows } = await pool.query(
    `insert into chat_messages
       (conversation_id, organization_id, user_id, role, kind, body,
        payload, brain_task_id)
     values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
     returning *`,
    [
      input.conversationId,
      input.organizationId,
      input.userId,
      input.role,
      input.kind,
      input.body,
      JSON.stringify(input.payload ?? {}),
      input.brainTaskId ?? null,
    ],
  );
  await pool.query(
    `update chat_conversations set updated_at = now() where id = $1`,
    [input.conversationId],
  );
  return messageDto(rows[0] as MessageRow);
}

export async function sendChatMessage(
  pool: Pool,
  organizationId: string,
  userId: string,
  input: { conversationId?: unknown; text?: unknown },
) {
  const text = typeof input.text === "string" ? input.text.trim() : "";
  if (text.length < 2 || text.length > 2000) {
    throw new ChatError(400, "Wiadomość ma mieć od 2 do 2000 znaków.");
  }
  const conversationId = await ensureConversation(
    pool,
    organizationId,
    userId,
    typeof input.conversationId === "string" ? input.conversationId : null,
    text,
  );
  const userMessage = await appendMessage(pool, {
    conversationId,
    organizationId,
    userId,
    role: "user",
    kind: "text",
    body: text,
  });
  const intent = classifyChatCommand(text);
  const mode = await chatMode(pool, organizationId);

  if (intent.kind === "read") {
    const { figures } = await figuresFor(pool, organizationId, userId);
    const answer = composeReadAnswer(intent.query, figures);
    const assistantMessage = await appendMessage(pool, {
      conversationId,
      organizationId,
      userId,
      role: "assistant",
      kind: "answer",
      body: answer,
      payload: { query: intent.query, source: "saldo-data", mode: mode.mode },
    });
    return { conversationId, userMessage, assistantMessage, intent: intent.kind, mode };
  }

  if (intent.kind === "action") {
    if (mode.mode === "local") {
      const assistantMessage = await appendMessage(pool, {
        conversationId,
        organizationId,
        userId,
        role: "assistant",
        kind: "status",
        body: `Polecenie akcji nie może zostać przyjęte. ${mode.message}`,
        payload: { reason: mode.reason, mode: "local" },
      });
      return { conversationId, userMessage, assistantMessage, intent: intent.kind, mode };
    }
    const { figures, center } = await figuresFor(pool, organizationId, userId);
    const contextSummary = [
      `akceptacje oczekujące: ${center.approvals.summary.total}`,
      `przeterminowane należności: ${figures.overdue.count} na ${figures.overdue.totalOpenMinor} groszy`,
      `otwarte terminy: ${figures.deadlines.length}`,
      `aktywne sprawy: ${figures.cases.length}`,
      figures.focus
        ? `najważniejsze dziś: ${figures.focus.titlePl}`
        : "najważniejsze dziś: brak pilnych pozycji",
    ].join("; ");
    try {
      const task = await sendChatCommandToBrain(pool, organizationId, userId, {
        command: text,
        contextSummary,
      });
      const assistantMessage = await appendMessage(pool, {
        conversationId,
        organizationId,
        userId,
        role: "assistant",
        kind: "proposal",
        body: "Polecenie trafiło do mózgu CORE jako zadanie. Gdy mózg zakończy pracę, wynik pojawi się jako propozycja w kolejce akceptacji — czat niczego nie wykonuje sam. Status zadania zobaczysz przy tej wiadomości.",
        payload: { brainStatus: task.status, mode: "core" },
        brainTaskId: task.id,
      });
      return { conversationId, userMessage, assistantMessage, intent: intent.kind, mode };
    } catch (error) {
      const message =
        error instanceof CoreBrainServiceError
          ? error.message
          : "Mózg CORE nie przyjął zadania — spróbuj ponownie za chwilę.";
      const assistantMessage = await appendMessage(pool, {
        conversationId,
        organizationId,
        userId,
        role: "assistant",
        kind: "status",
        body: `Nie udało się wysłać polecenia do mózgu CORE: ${message}`,
        payload: { mode: "core", error: true },
      });
      return { conversationId, userMessage, assistantMessage, intent: intent.kind, mode };
    }
  }

  const assistantMessage = await appendMessage(pool, {
    conversationId,
    organizationId,
    userId,
    role: "assistant",
    kind: "clarification",
    body: "Nie rozpoznałem polecenia. Zapytaj o: co czeka na akceptację, zaległości, najbliższe terminy, płynność, aktywne sprawy albo co dziś najważniejsze. Polecenie akcji (np. „wystaw fakturę…”, „zamknij miesiąc”) wyślę do mózgu CORE jako zadanie — wynik wróci jako propozycja do akceptacji.",
    payload: { mode: mode.mode },
  });
  return { conversationId, userMessage, assistantMessage, intent: intent.kind, mode };
}

/**
 * Odświeżenie statusów zadań mózgu powiązanych z czatem tej
 * organizacji (przy otwarciu okna). Błąd CORE nie blokuje historii —
 * statusy zostają jak były, a błąd jest jawny w panelu Mózgu CORE.
 */
export async function refreshChatBrain(pool: Pool, organizationId: string) {
  const mode = await chatMode(pool, organizationId);
  if (mode.mode !== "core") return { refreshed: false, reason: mode.reason };
  const { rows } = await pool.query(
    `select count(*)::int as n from chat_messages
      where organization_id = $1 and brain_task_id is not null`,
    [organizationId],
  );
  if (((rows[0] as { n: number }).n ?? 0) === 0) return { refreshed: false, reason: "no_tasks" };
  try {
    const result = await refreshBrainTasks(pool, organizationId);
    return { refreshed: true, ...result };
  } catch {
    return { refreshed: false, reason: "core_error" };
  }
}
