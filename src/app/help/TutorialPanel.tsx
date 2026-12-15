"use client";

import { ph } from "@/app/i18n-client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

interface TutorialStepState {
  id: string;
  screenPath: string;
  titlePl: string;
  titleEn: string;
  outcomePl: string;
  outcomeEn: string;
  actionPl: string;
  actionEn: string;
  status: "done" | "skipped" | "todo";
}

interface TutorialState {
  progress: {
    steps: TutorialStepState[];
    doneCount: number;
    skippedCount: number;
    percent: number;
    nextStep: TutorialStepState | null;
    complete: boolean;
  };
  dismissed: boolean;
}

const STATUS_LABELS: Record<TutorialStepState["status"], string> = {
  get done() { return ph("Zrobione"); },
  get skipped() { return ph("Pominięte"); },
  get todo() { return ph("Do zrobienia"); },
};

/**
 * Samouk na /help (migracja 0061): droga krok po kroku od pierwszego
 * logowania do pierwszej wartości. Postęp liczy serwer z prawdziwych
 * danych organizacji — panel niczego nie odznacza ręcznie; użytkownik
 * może tylko pominąć krok albo odłożyć samouk na później. Bez
 * zalogowania panel się nie pokazuje (pomoc pozostaje publiczna).
 */
export default function TutorialPanel() {
  const [state, setState] = useState<TutorialState | null>(null);
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [lang, setLang] = useState<"pl" | "en">("pl");

  const load = useCallback(async () => {
    try {
      const orgResponse = await fetch("/api/organizations");
      if (!orgResponse.ok) return;
      const orgData = (await orgResponse.json()) as {
        organizations: { id: string }[];
      };
      const id = orgData.organizations?.[0]?.id;
      if (!id) return;
      setOrganizationId(id);
      const response = await fetch(
        `/api/tutorial?organizationId=${encodeURIComponent(id)}`,
      );
      if (!response.ok) return;
      const data = (await response.json()) as { tutorial: TutorialState };
      setState(data.tutorial);
    } catch {
      // Help stays usable without the tutorial panel.
    }
  }, []);

  useEffect(() => {
    setLang(document.documentElement.lang?.startsWith("en") ? "en" : "pl");
    void load();
  }, [load]);

  if (!state || !organizationId) return null;
  const { progress } = state;

  async function act(body: Record<string, unknown>) {
    setBusy(true);
    try {
      const response = await fetch("/api/tutorial", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId, ...body }),
      });
      if (response.ok) {
        const data = (await response.json()) as { tutorial: TutorialState };
        setState(data.tutorial);
      }
    } finally {
      setBusy(false);
    }
  }

  if (state.dismissed && !progress.complete) {
    return (
      <section className="panel" aria-labelledby="tutorial-heading">
        <h2 id="tutorial-heading">{ph("Samouk: Twoja droga krok po kroku")}</h2>
        <p>
          {ph("Odłożyłeś samouk na później. Postęp nie przepadł — kroki, które zrobisz w aplikacji, same się tu odznaczą.")}{" "}
          <button
            type="button"
            className="link-button"
            disabled={busy}
            onClick={() => void act({ dismissed: false })}
          >
            {ph("Wróć do samouka")}
          </button>
        </p>
      </section>
    );
  }

  return (
    <section className="panel" aria-labelledby="tutorial-heading">
      <h2 id="tutorial-heading">{ph("Samouk: Twoja droga krok po kroku")}</h2>
      <p>
        {ph("Siedem krótkich kroków od pierwszego logowania do pierwszej prawdziwej wartości. Każdy krok to jedno zdanie i jedna akcja — bez żargonu i bez zgadywania, co dalej.")}
      </p>
      <p className="money-hero" aria-hidden="true">
        {progress.percent}%
      </p>
      <div
        className="progress-track"
        role="progressbar"
        aria-valuenow={progress.percent}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={ph("Postęp samouka")}
      >
        <div
          className="progress-fill"
          style={{ width: `${progress.percent}%` }}
        />
      </div>
      <p className="status-empty" style={{ marginTop: 12 }}>
        {ph("Zrobione naprawdę: {0} z {1}. Postęp wykrywamy z Twoich danych — nie da się go odhaczyć ręcznie.", progress.doneCount, progress.steps.length)}{" "}
        {!progress.complete && (
          <button
            type="button"
            className="link-button"
            disabled={busy}
            onClick={() => void act({ dismissed: true })}
          >
            {ph("Odłóż samouk na później")}
          </button>
        )}
      </p>
      <ol className="help-steps">
        {progress.steps.map((step) => (
          <li key={step.id}>
            <strong>
              {step.status === "done" ? "✓ " : step.status === "skipped" ? "↷ " : "○ "}
              {lang === "en" ? step.titleEn : step.titlePl}{" "}
              <span className={`badge${step.status === "done" ? " badge-foundation" : ""}`}>
                {STATUS_LABELS[step.status]}
              </span>
            </strong>
            <br />
            {lang === "en" ? step.outcomeEn : step.outcomePl}{" "}
            {step.status === "todo" && (
              <>
                <Link href={step.screenPath}>
                  {lang === "en" ? step.actionEn : step.actionPl}
                </Link>{" "}
                <button
                  type="button"
                  className="link-button"
                  disabled={busy}
                  onClick={() => void act({ stepId: step.id, skipped: true })}
                >
                  {ph("Pomiń ten krok")}
                </button>
              </>
            )}
            {step.status === "skipped" && (
              <button
                type="button"
                className="link-button"
                disabled={busy}
                onClick={() => void act({ stepId: step.id, skipped: false })}
              >
                {ph("Cofnij pominięcie")}
              </button>
            )}
          </li>
        ))}
      </ol>
      {progress.complete && (
        <p role="status">
          {ph("To wszystko — przeszedłeś całą drogę samouka. Instrukcje do konkretnych zadań znajdziesz poniżej, gdybyś chciał coś powtórzyć.")}
        </p>
      )}
    </section>
  );
}
