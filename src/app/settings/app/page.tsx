"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ph } from "@/app/i18n-client";
import {
  LOOK_COOKIE,
  LOOK_DEFINITIONS,
  LOOKS,
  normalizeLook,
  type Look,
} from "@/domain/looks";
import { THEME_COOKIE } from "@/domain/pwa";
import {
  enqueue,
  listQueue,
  QUEUE_CHANGED_EVENT,
  removeFromQueue,
  syncQueue,
  type QueuedItem,
} from "@/app/offline-queue";

type Theme = "system" | "light" | "dark" | "contrast";

interface PushState {
  configured: boolean;
  publicKey: string | null;
  subscriptions: number;
}

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

function currentTheme(): Theme {
  const match = document.cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${THEME_COOKIE}=`))
    ?.slice(THEME_COOKIE.length + 1);
  return match === "light" || match === "dark" || match === "contrast"
    ? match
    : "system";
}

function currentLook(): Look {
  const match = document.cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${LOOK_COOKIE}=`))
    ?.slice(LOOK_COOKIE.length + 1);
  // Brak cookie = Wygląd 3, domyślny rodziny (AETHER §13.8 pkt 3).
  return normalizeLook(match);
}

/**
 * App & accessibility settings: theme (system/light/dark/high
 * contrast), PWA installation, Web Push consent per device and the
 * offline queue. Everything here is per-device except the push
 * subscription, which is stored server-side only with consent.
 */
export default function AppSettingsPage() {
  const [theme, setTheme] = useState<Theme>("system");
  const [look, setLook] = useState<Look>("look3");
  const [push, setPush] = useState<PushState | null>(null);
  const [pushSupported, setPushSupported] = useState(true);
  const [subscribedHere, setSubscribedHere] = useState(false);
  const [installed, setInstalled] = useState(false);
  const [queue, setQueue] = useState<QueuedItem[]>([]);
  const [kind, setKind] = useState<QueuedItem["kind"]>("note");
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refreshQueue = useCallback(async () => {
    setQueue(await listQueue().catch(() => []));
  }, []);

  useEffect(() => {
    setTheme(currentTheme());
    setLook(currentLook());
    setInstalled(
      window.matchMedia("(display-mode: standalone)").matches ||
        (navigator as { standalone?: boolean }).standalone === true,
    );
    const supported =
      "serviceWorker" in navigator &&
      "PushManager" in window &&
      "Notification" in window;
    setPushSupported(supported);
    fetch("/api/push")
      .then((response) => response.json())
      .then((data: PushState) => setPush(data))
      .catch(() => setPush({ configured: false, publicKey: null, subscriptions: 0 }));
    if (supported) {
      navigator.serviceWorker.ready
        .then((registration) => registration.pushManager.getSubscription())
        .then((subscription) => setSubscribedHere(Boolean(subscription)))
        .catch(() => undefined);
    }
    refreshQueue();
    window.addEventListener(QUEUE_CHANGED_EVENT, refreshQueue);
    return () => window.removeEventListener(QUEUE_CHANGED_EVENT, refreshQueue);
  }, [refreshQueue]);

  const chooseTheme = (next: Theme) => {
    setTheme(next);
    document.cookie = `${THEME_COOKIE}=${next}; path=/; max-age=${365 * 24 * 3600}; samesite=lax`;
    if (next === "system") {
      document.documentElement.removeAttribute("data-theme");
    } else {
      document.documentElement.setAttribute("data-theme", next);
    }
    setNotice(ph("Motyw zapisany na tym urządzeniu."));
  };

  // Wygląd (look3/look1/look2) zmienia się tą samą drogą co wariant
  // motywu: cookie na urządzeniu + atrybut data-look na żywo, bez
  // przeładowania. Docelowo zmiana wyglądu idzie rozmową z CORE
  // (protokół AETHER §3.3); ten przełącznik to istniejący mechanizm
  // SALDO, do którego Wygląd 3 się dopasowuje (§13.8 pkt 4).
  const chooseLook = (next: Look) => {
    setLook(next);
    document.cookie = `${LOOK_COOKIE}=${next}; path=/; max-age=${365 * 24 * 3600}; samesite=lax`;
    document.documentElement.setAttribute("data-look", next);
    setNotice(ph("Wygląd zapisany na tym urządzeniu."));
  };

  const enablePush = async () => {
    setError(null);
    try {
      if (!push?.configured || !push.publicKey) {
        setError(ph("Powiadomienia push nie są skonfigurowane na serwerze (brak kluczy VAPID)."));
        return;
      }
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setError(ph("Zgoda na powiadomienia została odrzucona w przeglądarce."));
        return;
      }
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(push.publicKey) as BufferSource,
      });
      const json = subscription.toJSON();
      const response = await fetch("/api/push", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          endpoint: json.endpoint,
          p256dh: json.keys?.p256dh,
          auth: json.keys?.auth,
        }),
      });
      if (!response.ok) throw new Error(String(response.status));
      setSubscribedHere(true);
      setNotice(ph("Powiadomienia włączone na tym urządzeniu."));
    } catch {
      setError(ph("Nie udało się wysłać powiadomienia testowego."));
    }
  };

  const disablePush = async () => {
    setError(null);
    try {
      const registration = await navigator.serviceWorker.ready;
      const subscription =
        await registration.pushManager.getSubscription();
      if (subscription) {
        await fetch("/api/push", {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ endpoint: subscription.endpoint }),
        });
        await subscription.unsubscribe();
      }
      setSubscribedHere(false);
      setNotice(ph("Powiadomienia wyłączone na tym urządzeniu."));
    } catch {
      setError(ph("Nie udało się wysłać powiadomienia testowego."));
    }
  };

  const testPush = async () => {
    setError(null);
    const response = await fetch("/api/push/test", { method: "POST" });
    if (response.ok) setNotice(ph("Powiadomienie testowe wysłane."));
    else setError(ph("Nie udało się wysłać powiadomienia testowego."));
  };

  const addToQueue = async (event: FormEvent) => {
    event.preventDefault();
    if (!text.trim()) return;
    await enqueue(kind, text);
    setText("");
    if (navigator.onLine) {
      syncQueue().catch(() => undefined);
    }
  };

  const syncNow = async () => {
    setError(null);
    try {
      const report = await syncQueue();
      setNotice(ph("Zsynchronizowano: {0}", report.synced));
    } catch {
      setError(
        ph("Nie udało się zsynchronizować kolejki. Pozycje zostały w kolejce."),
      );
    }
  };

  const themes: { value: Theme; label: string }[] = [
    { value: "system", label: ph("Systemowy") },
    { value: "light", label: ph("Jasny") },
    { value: "dark", label: ph("Ciemny") },
    { value: "contrast", label: ph("Wysoki kontrast") },
  ];

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={ph("Aplikacja i dostępność")}>
          <Link href="/">{ph("Pulpit")}</Link>
          <Link href="/settings/security">{ph("Bezpieczeństwo")}</Link>
          <Link href="/briefing">Briefing</Link>
        </nav>
      </header>
      <h1>{ph("Aplikacja i dostępność")}</h1>
      {error && (
        <div className="form-error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="form-ok" role="status">
          {notice}
        </div>
      )}

      <div className="settings-grid">
        <section className="settings-card" aria-labelledby="theme-heading">
          <h2 id="theme-heading">{ph("Motyw")}</h2>
          <fieldset>
            <legend className="visually-hidden">{ph("Motyw")}</legend>
            {themes.map((option) => (
              <label key={option.value} className="checkbox-field">
                <input
                  type="radio"
                  name="saldo-theme"
                  value={option.value}
                  checked={theme === option.value}
                  onChange={() => chooseTheme(option.value)}
                />
                <span>{option.label}</span>
              </label>
            ))}
          </fieldset>
          <h3 id="look-heading">{ph("Wygląd")}</h3>
          <fieldset>
            <legend className="visually-hidden">{ph("Wygląd")}</legend>
            {LOOKS.map((value) => {
              const definition = LOOK_DEFINITIONS[value];
              return (
                <label key={value} className="checkbox-field">
                  <input
                    type="radio"
                    name="saldo-look"
                    value={value}
                    checked={look === value}
                    onChange={() => chooseLook(value)}
                  />
                  <span>
                    {ph(definition.labelPl)}
                    <small className="row-meta">{ph(definition.hintPl)}</small>
                  </span>
                </label>
              );
            })}
          </fieldset>
        </section>

        <section className="settings-card" aria-labelledby="install-heading">
          <h2 id="install-heading">{ph("Instalacja aplikacji")}</h2>
          <p>
            {ph(
              "SALDO działa jako aplikacja PWA: instalacja na ekranie głównym, skróty do briefingu, dokumentów i faktur oraz ekran offline bez danych finansowych.",
            )}
          </p>
          <p>
            {installed
              ? ph("Aplikacja jest już zainstalowana na tym urządzeniu.")
              : ph(
                  "Jeśli przycisk instalacji się nie pojawia, użyj menu przeglądarki: Dodaj do ekranu głównego.",
                )}
          </p>
        </section>

        <section className="settings-card" aria-labelledby="push-heading">
          <h2 id="push-heading">{ph("Powiadomienia push")}</h2>
          <p>
            {ph(
              "Briefing i krytyczne alerty na tym urządzeniu. Wymaga zgody przeglądarki; możesz ją wycofać w każdej chwili.",
            )}
          </p>
          {!pushSupported && (
            <p role="status">
              {ph("Ta przeglądarka nie obsługuje powiadomień push.")}
            </p>
          )}
          {pushSupported && push && !push.configured && (
            <p role="status">
              {ph(
                "Powiadomienia push nie są skonfigurowane na serwerze (brak kluczy VAPID).",
              )}
            </p>
          )}
          {pushSupported && push?.configured && (
            <div className="settings-row">
              {subscribedHere ? (
                <>
                  <button
                    type="button"
                    className="button-secondary"
                    onClick={disablePush}
                  >
                    {ph("Wyłącz powiadomienia na tym urządzeniu")}
                  </button>
                  <button
                    type="button"
                    className="button"
                    onClick={testPush}
                  >
                    {ph("Wyślij powiadomienie testowe")}
                  </button>
                </>
              ) : (
                <button type="button" className="button" onClick={enablePush}>
                  {ph("Włącz powiadomienia")}
                </button>
              )}
            </div>
          )}
        </section>

        <section className="settings-card" aria-labelledby="queue-heading">
          <h2 id="queue-heading">{ph("Kolejka offline")}</h2>
          <p>
            {ph(
              "Notatka lub szkic dokumentu zapisany offline. Synchronizacja po powrocie połączenia; konflikt tej samej pozycji jest zgłaszany, nigdy nadpisywany po cichu.",
            )}
          </p>
          <p>
            {ph(
              "Operacje finansowe (płatności, dekretacje, wysyłka do KSeF) nie działają offline i nie są kolejkowane.",
            )}
          </p>
          <form onSubmit={addToQueue} className="settings-grid">
            <label className="field">
              <span>{ph("Rodzaj pozycji")}</span>
              <select
                value={kind}
                onChange={(event) =>
                  setKind(event.target.value as QueuedItem["kind"])
                }
              >
                <option value="note">{ph("Notatka")}</option>
                <option value="document-draft">
                  {ph("Szkic dokumentu")}
                </option>
                <option value="task">{ph("Zadanie")}</option>
              </select>
            </label>
            <label className="field">
              <span>{ph("Treść notatki")}</span>
              <textarea
                value={text}
                onChange={(event) => setText(event.target.value)}
                maxLength={2000}
                rows={3}
                required
              />
            </label>
            <div className="settings-row">
              <button type="submit" className="button">
                {ph("Dodaj do kolejki")}
              </button>
              <button
                type="button"
                className="button-secondary"
                onClick={syncNow}
              >
                {ph("Synchronizuj teraz")}
              </button>
            </div>
          </form>
          <p aria-live="polite">
            {queue.length === 0
              ? ph("Kolejka jest pusta.")
              : ph("Oczekuje: {0}", queue.length)}
          </p>
          {queue.length > 0 && (
            <ul className="member-list">
              {queue.map((item) => (
                <li key={item.id}>
                  <div>
                    <strong>
                      {item.kind === "note"
                        ? ph("Notatka")
                        : item.kind === "task"
                          ? ph("Zadanie")
                          : ph("Szkic dokumentu")}
                    </strong>
                    <span>{item.text}</span>
                    <span className="chip">{ph("Oczekuje na synchronizację")}</span>
                    {item.conflict && (
                      <span role="alert">
                        {ph("Konflikt — pozycja wymaga decyzji")}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    className="button-danger"
                    onClick={() => removeFromQueue(item.id)}
                  >
                    {ph("Usuń")}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="settings-card" aria-labelledby="a11y-heading">
          <h2 id="a11y-heading">{ph("Dostępność")}</h2>
          <p>
            {ph(
              "SALDO celuje w WCAG 2.2 AA: kontrast, widoczny fokus, obsługa klawiatury, cele dotykowe, tryb wysokiego kontrastu i ograniczenie ruchu. Znane ograniczenia opisuje dokumentacja PWA i dostępności.",
            )}
          </p>
        </section>
      </div>
    </main>
  );
}
