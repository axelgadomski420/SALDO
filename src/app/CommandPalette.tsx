"use client";

import { usePathname } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ph } from "./i18n-client";

/**
 * Command Palette (Premium Masterpiece): global search opened with
 * Ctrl/Cmd+K or the strip button. Searches the active organization
 * through GET /api/search (invoices, counterparties, cases, tasks,
 * documents — org-scoped and permission-guarded server-side) and
 * offers navigation actions. Keyboard: arrows move, Enter opens,
 * Esc closes; the input keeps focus and points at the active option
 * with aria-activedescendant, so screen readers follow along.
 */

interface SearchItem {
  category: "invoice" | "counterparty" | "case" | "task" | "document";
  id: string;
  title: string;
  detail: string | null;
  href: string;
}

interface Entry {
  href: string;
  title: string;
  detail: string | null;
}

interface Group {
  label: string;
  entries: Entry[];
}

const CATEGORY_ORDER: SearchItem["category"][] = [
  "invoice",
  "counterparty",
  "case",
  "task",
  "document",
];

function categoryLabel(category: SearchItem["category"]): string {
  switch (category) {
    case "invoice":
      return ph("Faktury");
    case "counterparty":
      return ph("Kontrahenci");
    case "case":
      return ph("Sprawy");
    case "task":
      return ph("Zadania");
    case "document":
      return ph("Dokumenty");
  }
}

function navActions(): Entry[] {
  return [
    { href: "/command", title: ph("Centrum dowodzenia"), detail: null },
    { href: "/invoices", title: ph("Faktury"), detail: null },
    { href: "/documents", title: ph("Dokumenty i dowody"), detail: null },
    { href: "/cases", title: ph("Moje sprawy"), detail: null },
    { href: "/crm", title: ph("Kontrahenci"), detail: null },
    { href: "/banking", title: ph("Bankowość"), detail: null },
    { href: "/accounting", title: ph("Księgowość"), detail: null },
    { href: "/collections", title: ph("Należności i windykacja"), detail: null },
    { href: "/financing", title: ph("Finansowanie i faktoring"), detail: null },
    { href: "/automation", title: ph("Automatyzacja"), detail: null },
    { href: "/help", title: ph("Pomoc i instrukcja"), detail: null },
  ];
}

const PUBLIC_PATHS = [
  "/login",
  "/register",
  "/reset-password",
  "/verify-email",
  "/accept-invite",
  "/offline",
  "/offer",
];

export default function CommandPalette() {
  const pathname = usePathname();
  const [available, setAvailable] = useState(false);
  const [organizationId, setOrganizationId] = useState("");
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const requestRef = useRef(0);

  const isPublic = PUBLIC_PATHS.some(
    (path) => pathname === path || pathname.startsWith(`${path}/`),
  );

  useEffect(() => {
    if (isPublic) {
      setAvailable(false);
      return;
    }
    let cancelled = false;
    fetch("/api/organizations")
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { organizations?: { id: string }[] } | null) => {
        if (cancelled) return;
        const first = data?.organizations?.[0];
        if (first) {
          setOrganizationId(first.id);
          setAvailable(true);
        } else {
          setAvailable(false);
        }
      })
      .catch(() => {
        if (!cancelled) setAvailable(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isPublic, pathname]);

  const close = useCallback(() => {
    setOpen(false);
    setQuery("");
    setResults([]);
    setActiveIndex(0);
    requestRef.current += 1;
    triggerRef.current?.focus();
  }, []);

  const openPalette = useCallback(() => {
    setOpen(true);
    setActiveIndex(0);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (!available) return;
        if (open) close();
        else openPalette();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [available, open, close, openPalette]);

  useEffect(() => {
    if (open) {
      inputRef.current?.focus();
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
    return () => {
      document.body.style.overflow = "";
    };
  }, [open ]);

  useEffect(() => {
    if (!open || !organizationId) return;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setResults([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    const requestId = (requestRef.current += 1);
    const timer = window.setTimeout(() => {
      fetch(
        `/api/search?organizationId=${encodeURIComponent(organizationId)}&q=${encodeURIComponent(trimmed)}`,
      )
        .then((response) => (response.ok ? response.json() : null))
        .then((data: { results?: SearchItem[] } | null) => {
          if (requestRef.current !== requestId) return;
          setResults(data?.results ?? []);
          setSearching(false);
          setActiveIndex(0);
        })
        .catch(() => {
          if (requestRef.current !== requestId) return;
          setResults([]);
          setSearching(false);
        });
    }, 200);
    return () => window.clearTimeout(timer);
  }, [open, organizationId, query]);

  const groups = useMemo<Group[]>(() => {
    const trimmed = query.trim().toLowerCase();
    const actions = navActions().filter(
      (action) =>
        trimmed.length < 2 ||
        action.title.toLowerCase().includes(trimmed),
    );
    const built: Group[] = [];
    if (actions.length > 0) {
      built.push({ label: ph("Akcje nawigacyjne"), entries: actions });
    }
    for (const category of CATEGORY_ORDER) {
      const entries = results
        .filter((item) => item.category === category)
        .map((item) => ({
          href: item.href,
          title: item.title,
          detail: item.detail,
        }));
      if (entries.length > 0) {
        built.push({ label: categoryLabel(category), entries });
      }
    }
    return built;
  }, [query, results]);

  const flat = useMemo(
    () => groups.flatMap((group) => group.entries),
    [groups],
  );

  useEffect(() => {
    if (activeIndex >= flat.length) setActiveIndex(0);
  }, [flat.length, activeIndex]);

  if (!available) return null;

  const onInputKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((index) => Math.min(index + 1, flat.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((index) => Math.max(index - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      const entry = flat[activeIndex];
      if (entry) window.location.href = entry.href;
    } else if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  };

  let flatIndex = -1;

  return (
    <>
      <div className="palette-strip">
        <button
          type="button"
          className="palette-trigger"
          ref={triggerRef}
          onClick={openPalette}
          aria-haspopup="dialog"
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 16 16"
            aria-hidden="true"
            focusable="false"
          >
            <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
            <line x1="10.5" y1="10.5" x2="14" y2="14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
          <span>{ph("Szukaj w SALDO")}</span>
          <kbd>{ph("Ctrl K")}</kbd>
        </button>
      </div>
      {open ? (
        <div
          className="palette-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) close();
          }}
        >
          <div
            className="palette-panel"
            role="dialog"
            aria-modal="true"
            aria-label={ph("Wyszukiwarka globalna")}
          >
            <label className="visually-hidden" htmlFor="palette-input">
              {ph("Wyszukiwarka globalna")}
            </label>
            <input
              id="palette-input"
              ref={inputRef}
              type="search"
              role="combobox"
              aria-expanded="true"
              aria-controls="palette-results"
              aria-activedescendant={
                flat.length > 0 ? `palette-opt-${activeIndex}` : undefined
              }
              autoComplete="off"
              placeholder={ph(
                "Szukaj faktur, kontrahentów, spraw, zadań, dokumentów…",
              )}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={onInputKeyDown}
            />
            <div
              id="palette-results"
              role="listbox"
              aria-label={ph("Wyniki wyszukiwania")}
              className="palette-results"
            >
              {searching ? (
                <p className="palette-note" role="status">
                  {ph("Szukanie…")}
                </p>
              ) : null}
              {!searching && query.trim().length < 2 ? (
                <p className="palette-note">
                  {ph("Wpisz co najmniej 2 znaki, aby szukać.")}
                </p>
              ) : null}
              {!searching &&
              query.trim().length >= 2 &&
              flat.length === 0 ? (
                <p className="palette-note">
                  {ph("Brak wyników dla zapytania „{0}”.", query.trim())}
                </p>
              ) : null}
              {groups.map((group) => (
                <div key={group.label} className="palette-group">
                  <p className="palette-group-label" aria-hidden="true">
                    {group.label}
                  </p>
                  {group.entries.map((entry) => {
                    flatIndex += 1;
                    const index = flatIndex;
                    return (
                      <button
                        type="button"
                        tabIndex={-1}
                        key={`${entry.href}-${entry.title}-${index}`}
                        id={`palette-opt-${index}`}
                        role="option"
                        aria-selected={index === activeIndex}
                        className={
                          index === activeIndex
                            ? "palette-option is-active"
                            : "palette-option"
                        }
                        onMouseEnter={() => setActiveIndex(index)}
                        onClick={() => {
                          window.location.href = entry.href;
                        }}
                      >
                        <span className="palette-option-title">
                          {entry.title}
                        </span>
                        {entry.detail ? (
                          <span className="palette-option-detail">
                            {entry.detail}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
