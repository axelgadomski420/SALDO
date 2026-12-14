"use client";

import { ph } from "@/app/i18n-client";
import { useEffect, useState } from "react";

interface Announcement {
  id: string;
  title: string;
  body: string;
  level: "info" | "warning" | "critical";
}

/**
 * System announcement banner: shows active platform announcements
 * published from /admin to signed-in users. Anonymous visitors and
 * "no announcements" render nothing. Level is always paired with a
 * text label — colour is never the only signal.
 */
export default function AnnouncementBanner() {
  const [items, setItems] = useState<Announcement[]>([]);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch("/api/announcements");
        if (!response.ok) return;
        const data = (await response.json().catch(() => ({}))) as {
          announcements?: Announcement[];
        };
        if (!cancelled && Array.isArray(data.announcements)) {
          setItems(data.announcements);
        }
      } catch {
        /* banner is best-effort; the app works without it */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const visible = items.filter((item) => !dismissed.has(item.id));
  if (visible.length === 0) return null;

  const labels: Record<Announcement["level"], string> = {
    info: ph("Komunikat systemowy"),
    warning: ph("Ostrzeżenie systemowe"),
    critical: ph("Ważny komunikat systemowy"),
  };

  return (
    <div className="announcement-stack">
      {visible.map((item) => (
        <section
          key={item.id}
          className="announcement-banner"
          data-level={item.level}
          role={item.level === "critical" ? "alert" : "status"}
          aria-label={labels[item.level]}
        >
          <p>
            <strong>{labels[item.level]}: {item.title}</strong> — {item.body}
          </p>
          <button
            type="button"
            onClick={() => setDismissed(new Set(dismissed).add(item.id))}
            aria-label={ph("Zamknij komunikat")}
          >
            ×
          </button>
        </section>
      ))}
    </div>
  );
}
