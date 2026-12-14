import { NextResponse } from "next/server";
import {
  SENSITIVITIES,
  effectiveSensitivity,
  TASK_CLASSES,
  type ChatMessage,
  type Sensitivity,
  type TaskClass,
} from "@/domain/ai";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { AiServiceError, complete } from "@/server/ai/service";
import { withApiErrors } from "@/server/apiErrors";

const MAX_MESSAGES = 20;
const MAX_TOTAL_CHARS = 100_000;

function validateMessages(raw: unknown): ChatMessage[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_MESSAGES) {
    return null;
  }
  let totalChars = 0;
  const messages: ChatMessage[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) return null;
    const { role, content } = entry as { role?: unknown; content?: unknown };
    if (role !== "system" && role !== "user" && role !== "assistant") {
      return null;
    }
    if (typeof content === "string") {
      if (!content.trim()) return null;
      totalChars += content.length;
      messages.push({ role, content });
    } else if (Array.isArray(content) && content.length > 0 && content.length <= 8) {
      const parts: { type: "text" | "image_url"; text?: string; image_url?: { url: string } }[] = [];
      for (const part of content) {
        if (typeof part !== "object" || part === null) return null;
        const typed = part as {
          type?: unknown;
          text?: unknown;
          image_url?: { url?: unknown };
        };
        if (typed.type === "text" && typeof typed.text === "string") {
          totalChars += typed.text.length;
          parts.push({ type: "text", text: typed.text });
        } else if (
          typed.type === "image_url" &&
          typeof typed.image_url?.url === "string" &&
          (typed.image_url.url.startsWith("data:image/") ||
            typed.image_url.url.startsWith("https://"))
        ) {
          totalChars += Math.min(typed.image_url.url.length, 20_000);
          parts.push({
            type: "image_url",
            image_url: { url: typed.image_url.url },
          });
        } else {
          return null;
        }
      }
      messages.push({ role, content: parts });
    } else {
      return null;
    }
  }
  if (totalChars > MAX_TOTAL_CHARS) return null;
  return messages;
}

/**
 * Run one AI task through the router. The answer is always marked
 * unverified: SALDO never books or pays based on a model response.
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "ai:use");
  if (!guard.ok) return guard.response;

  const taskClass = body.taskClass;
  if (
    typeof taskClass !== "string" ||
    !TASK_CLASSES.includes(taskClass as TaskClass)
  ) {
    return await jsonError(400, "Nieznana klasa zadania AI.", {
      taskClasses: TASK_CLASSES,
    });
  }
  // Free-form content cannot be verified server-side, so the floor is
  // confidential-financial: a client label may raise, never lower it
  // (audit F-01 — otherwise pasted payroll/PESEL data could be routed
  // to a free model by declaring it "internal").
  const declaredSensitivity = body.sensitivity ?? "confidential-financial";
  if (
    typeof declaredSensitivity !== "string" ||
    !SENSITIVITIES.includes(declaredSensitivity as Sensitivity)
  ) {
    return await jsonError(400, "Nieznana klasyfikacja wrażliwości danych.", {
      sensitivities: SENSITIVITIES,
    });
  }
  const messages = validateMessages(body.messages);
  if (!messages) {
    return await jsonError(
      400,
      `Wiadomości muszą być listą 1–${MAX_MESSAGES} pozycji (system/user/assistant) o łącznej długości do ${MAX_TOTAL_CHARS} znaków.`,
    );
  }
  let maxCompletionTokens: number | undefined;
  if (body.maxCompletionTokens !== undefined) {
    const value = body.maxCompletionTokens;
    if (
      typeof value !== "number" ||
      !Number.isSafeInteger(value) ||
      value < 1 ||
      value > 8_192
    ) {
      return await jsonError(400, "maxCompletionTokens musi być liczbą 1–8192.");
    }
    maxCompletionTokens = value;
  }

  try {
    const result = await complete(pool, {
      organizationId: body.organizationId as string,
      actorUserId: guard.user.id,
      taskClass: taskClass as TaskClass,
      sensitivity: effectiveSensitivity(
        declaredSensitivity as Sensitivity,
        "confidential-financial",
      ),
      messages,
      maxCompletionTokens,
    });
    return NextResponse.json(await localizePayload(result));
  } catch (error) {
    if (error instanceof AiServiceError) {
      return await jsonError(error.status, error.message);
    }
    return await jsonError(
      502,
      error instanceof Error ? error.message : "Zadanie AI nie powiodło się.",
    );
  }
});
