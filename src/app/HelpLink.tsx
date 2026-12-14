"use client";

import { ph } from "./i18n-client";

/**
 * Contextual help link: every main screen points at the exact help-centre
 * task that explains it ("Jak to zrobić?" → /help#<task>).
 */
export default function HelpLink({ taskId }: { taskId: string }) {
  return (
    <p className="help-link">
      <a href={`/help#${taskId}`}>{ph("Jak to zrobić? Instrukcja krok po kroku")}</a>
    </p>
  );
}
