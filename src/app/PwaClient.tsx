"use client";

import { useEffect, useRef, useState } from "react";
import { ph } from "./i18n-client";
import { syncQueue } from "./offline-queue";

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const INSTALL_DISMISSED_KEY = "saldo-install-dismissed";

/**
 * PWA shell behaviour: service-worker registration with an explicit
 * update prompt (never a silent reload mid-work), install prompt,
 * online/offline status announced to assistive technology, and
 * offline-queue synchronisation when connectivity returns.
 * The worker caches only the shell and static assets — financial API
 * responses are network-only (public/sw.js, docs/PWA_ACCESSIBILITY.md).
 */
export default function PwaClient() {
  const [installPrompt, setInstallPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [updateReady, setUpdateReady] = useState(false);
  const [offline, setOffline] = useState(false);
  const [backOnline, setBackOnline] = useState(false);
  const registrationRef = useRef<ServiceWorkerRegistration | null>(null);
  const reloadingRef = useRef(false);

  useEffect(() => {
    setOffline(!navigator.onLine);
    const onOffline = () => {
      setOffline(true);
      setBackOnline(false);
    };
    const onOnline = () => {
      setOffline(false);
      setBackOnline(true);
      syncQueue().catch(() => undefined);
      window.setTimeout(() => setBackOnline(false), 6000);
    };
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);

    const onBeforeInstall = (event: Event) => {
      event.preventDefault();
      if (!localStorage.getItem(INSTALL_DISMISSED_KEY)) {
        setInstallPrompt(event as BeforeInstallPromptEvent);
      }
    };
    window.addEventListener("beforeinstallprompt", onBeforeInstall);

    let onMessage: ((event: MessageEvent) => void) | null = null;
    if (
      "serviceWorker" in navigator &&
      process.env.NODE_ENV === "production"
    ) {
      onMessage = (event: MessageEvent) => {
        if (
          (event.data as { type?: string } | null)?.type ===
          "saldo-sync-queue"
        ) {
          syncQueue().catch(() => undefined);
        }
      };
      navigator.serviceWorker.addEventListener("message", onMessage);
      navigator.serviceWorker
        .register("/sw.js", { scope: "/" })
        .then((registration) => {
          registrationRef.current = registration;
          if (registration.waiting && navigator.serviceWorker.controller) {
            setUpdateReady(true);
          }
          registration.addEventListener("updatefound", () => {
            const worker = registration.installing;
            worker?.addEventListener("statechange", () => {
              if (
                worker.state === "installed" &&
                navigator.serviceWorker.controller
              ) {
                setUpdateReady(true);
              }
            });
          });
        })
        .catch(() => undefined);
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (reloadingRef.current) return;
        reloadingRef.current = true;
        window.location.reload();
      });
    }
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      if (onMessage && "serviceWorker" in navigator) {
        navigator.serviceWorker.removeEventListener("message", onMessage);
      }
    };
  }, []);

  const install = async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    const choice = await installPrompt.userChoice;
    if (choice.outcome === "dismissed") {
      localStorage.setItem(INSTALL_DISMISSED_KEY, "1");
    }
    setInstallPrompt(null);
  };

  const applyUpdate = () => {
    registrationRef.current?.waiting?.postMessage({
      type: "SKIP_WAITING",
    });
    setUpdateReady(false);
  };

  return (
    <>
      <div aria-live="polite" className="visually-hidden">
        {offline
          ? ph(
              "Jesteś offline. Dane finansowe nie są zapisywane w pamięci podręcznej; bezpieczne notatki poczekają w kolejce.",
            )
          : backOnline
            ? ph("Połączenie przywrócone.")
            : ""}
      </div>
      {offline && (
        <div className="pwa-banner" role="status">
          <span>
            {ph(
              "Jesteś offline. Dane finansowe nie są zapisywane w pamięci podręcznej; bezpieczne notatki poczekają w kolejce.",
            )}
          </span>
        </div>
      )}
      {!offline && updateReady && (
        <div className="pwa-banner" role="status">
          <span>{ph("Dostępna jest nowa wersja SALDO.")}</span>
          <span className="pwa-banner-actions">
            <button type="button" className="button" onClick={applyUpdate}>
              {ph("Odśwież teraz")}
            </button>
            <button
              type="button"
              className="button-secondary"
              onClick={() => setUpdateReady(false)}
            >
              {ph("Zamknij")}
            </button>
          </span>
        </div>
      )}
      {!offline && !updateReady && installPrompt && (
        <div className="pwa-banner" role="status">
          <span>{ph("Zainstaluj SALDO na tym urządzeniu")}</span>
          <span className="pwa-banner-actions">
            <button type="button" className="button" onClick={install}>
              {ph("Zainstaluj aplikację")}
            </button>
            <button
              type="button"
              className="button-secondary"
              onClick={() => {
                localStorage.setItem(INSTALL_DISMISSED_KEY, "1");
                setInstallPrompt(null);
              }}
            >
              {ph("Zamknij")}
            </button>
          </span>
        </div>
      )}
    </>
  );
}
