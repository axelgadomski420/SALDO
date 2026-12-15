"use client";

import { useEffect, useState } from "react";

const STORAGE_KEY = "saldo.context-notice.v1";

/**
 * LUMEN X context-switch confirmation (docs/LUMEN_STYLE.md §6,
 * UI_SYSTEM §11): after a REAL change of the active entity, show one
 * short confirmation naming the new context. The previous context key
 * lives in sessionStorage, so the notice fires exactly once per
 * switch — never on first load, never on ordinary navigation, never
 * as decoration. With prefers-reduced-motion the notice still shows,
 * only without the entry animation (CSS). Storage failures degrade
 * to "no notice", never to an error.
 */
export default function ContextNotice({
  contextKey,
  message,
}: {
  contextKey: string;
  message: string;
}) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let timer: number | undefined;
    try {
      const previous = window.sessionStorage.getItem(STORAGE_KEY);
      window.sessionStorage.setItem(STORAGE_KEY, contextKey);
      if (previous !== null && previous !== contextKey) {
        setVisible(true);
        timer = window.setTimeout(() => setVisible(false), 5000);
      }
    } catch {
      // Storage unavailable (private mode, blocked): stay silent.
    }
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [contextKey]);

  if (!visible) return null;
  return (
    <div className="context-notice" role="status">
      {message}
    </div>
  );
}
