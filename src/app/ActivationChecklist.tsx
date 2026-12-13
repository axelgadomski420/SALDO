"use client";

import { ph } from "@/app/i18n-client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

interface ChecklistItem {
  id: string;
  title: string;
  description: string;
  href: string;
  status: "done" | "skipped" | "todo";
}

interface OnboardingState {
  organization: { id: string; legalName: string; role: string };
  checklist: {
    items: ChecklistItem[];
    doneCount: number;
    totalCount: number;
    percentComplete: number;
    nextRecommended: ChecklistItem | null;
    complete: boolean;
    hidden: boolean;
  };
}

const STATUS_LABELS: Record<ChecklistItem["status"], string> = {
  get done() { return ph("Zrobione"); },
  get skipped() { return ph("Pominięte"); },
  get todo() { return ph("Do zrobienia"); },
};

/**
 * Activation checklist on the dashboard. Items are detected from real
 * system state by the API — there is no manual ticking. The owner may
 * hide the checklist; it also disappears when complete.
 */
export default function ActivationChecklist() {
  const [state, setState] = useState<OnboardingState | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const orgResponse = await fetch("/api/organizations");
      if (!orgResponse.ok) return;
      const orgData = (await orgResponse.json()) as {
        organizations: { id: string }[];
      };
      const organizationId = orgData.organizations?.[0]?.id;
      if (!organizationId) return;
      const response = await fetch(
        `/api/onboarding/state?organizationId=${encodeURIComponent(organizationId)}`,
      );
      if (!response.ok) return;
      const data = (await response.json()) as { onboarding: OnboardingState };
      setState(data.onboarding);
    } catch {
      // Dashboard stays usable without the checklist.
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (!state || state.checklist.hidden || state.checklist.complete) {
    return null;
  }
  const { checklist, organization } = state;

  async function act(body: Record<string, unknown>) {
    setBusy(true);
    try {
      const response = await fetch("/api/onboarding/step", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId: organization.id, ...body }),
      });
      if (response.ok) {
        const data = (await response.json()) as {
          onboarding: OnboardingState;
        };
        setState(data.onboarding);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="activation-heading">
      <h2 id="activation-heading">
        {ph("AKTYWACJA SALDO —")}{" "}{checklist.doneCount}/{checklist.totalCount} (
        {checklist.percentComplete}%)
      </h2>
      <div
        className="progress-track"
        role="progressbar"
        aria-valuenow={checklist.percentComplete}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={ph("Postęp aktywacji")}
      >
        <div
          className="progress-fill"
          style={{ width: `${checklist.percentComplete}%` }}
        />
      </div>
      <p className="status-empty" style={{ marginTop: 12 }}>
        {ph("Pozycje wykrywamy z prawdziwego stanu systemu — nie da się ich odhaczyć ręcznie.")}{" "}
        {checklist.nextRecommended ? (
          <>
            {ph("Następny zalecany krok:")}{" "}
            <Link href={checklist.nextRecommended.href}>
              {checklist.nextRecommended.title}
            </Link>
            .{" "}
          </>
        ) : null}
        <Link href="/onboarding">{ph("Otwórz kreator onboardingu")}</Link>
        {organization.role === "owner" ? (
          <>
            {" · "}
            <button
              type="button"
              className="link-button"
              disabled={busy}
              onClick={() => void act({ action: "hide-checklist" })}
            >
              {ph("Ukryj checklistę")}</button>
          </>
        ) : null}
      </p>
      <ul className="modules" style={{ marginTop: 16 }}>
        {checklist.items.map((item) => (
          <li key={item.id}>
            <div>
              <strong>
                {item.status === "done" ? "✓ " : item.status === "skipped" ? "↷ " : "○ "}
                {item.title}
              </strong>
              <span>{item.description}</span>
            </div>
            <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <span
                className={`badge${item.status === "done" ? " badge-foundation" : ""}`}
              >
                {STATUS_LABELS[item.status]}
              </span>
              {item.status === "todo" ? (
                <>
                  <Link href={item.href}>{ph("Wykonaj")}</Link>
                  <button
                    type="button"
                    className="link-button"
                    disabled={busy}
                    onClick={() =>
                      void act({ action: "skip", target: item.id })
                    }
                  >
                    {ph("Pomiń")}</button>
                </>
              ) : item.status === "skipped" ? (
                <button
                  type="button"
                  className="link-button"
                  disabled={busy}
                  onClick={() =>
                    void act({ action: "unskip", target: item.id })
                  }
                >
                  {ph("Przywróć")}</button>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
