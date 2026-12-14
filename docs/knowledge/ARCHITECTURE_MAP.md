# ARCHITECTURE_MAP — SALDO

Wersja: 2026-12-14. Zweryfikowano w kodzie, nie w deklaracjach.

- Modularny monolit: Next.js 15 / React 19 / TypeScript,
  PostgreSQL jako źródło prawdy, migracje wersjonowane
  (`db/migrations`, runner z checksumami), REST + OpenAPI 3.1,
  webhooki HMAC, PWA z Web Push.
- Domeny w `src/domain` (deterministyczne silniki: podatki,
  księgowość, płace, PIT/ZUS obywatela, sprawy, pamięć),
  serwisy w `src/server`, UI w `src/app`, agenci regułowi
  (15 w kolektywie) + AI Router multi-provider z polityką danych.
- Nie są działającymi komponentami mimo wcześniejszych planów:
  Prisma, Python/LangGraph, Redis, Qdrant. Wprowadzać tylko z
  uzasadnieniem (kolejki/cache/embeddingi przy skali).
- Bezpieczeństwo: tenant isolation, RBAC, MFA TOTP, szyfrowanie
  sekretów AES-256-GCM, audit hash chain, rate limiting,
  mandaty PCAFE z kill switchem, backup/restore z manifestem.
- Pieniądze w groszach (integer minor units), obliczenia
  deterministyczne, LLM nigdy nie liczy finansów.
