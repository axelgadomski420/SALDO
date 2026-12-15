-- Migracja 0061: UDOSKONALONY SAMOUK (docs/TUTORIAL.md).
--
-- Dyrektywa właściciela 2026-12-15: instrukcja w aplikacji ma prowadzić
-- użytkownika krok po kroku ludzkim językiem — od pierwszego logowania
-- do pierwszej wartości — a nie być dokumentacją funkcji.
--
-- Zasady twarde:
--  - POSTĘP samouka NIE jest tu przechowywany: każdy krok jest wykrywany
--    z prawdziwych danych organizacji (organizacja z NIP, konto bankowe
--    lub transakcje z wyciągu, faktura, decyzja człowieka w kolejce
--    PCAFE, terminy/alerty, eksport paczki miesiąca w dzienniku audytu).
--    Tabela trzyma wyłącznie to, czego z danych wywnioskować się nie da:
--    które kroki użytkownik świadomie POMINĄŁ i czy odłożył samouk
--    na później (dismissed_at);
--  - wiersz należy do pary (organizacja, użytkownik): cudzy stan jest
--    niewidoczny (izolacja tenanta jak wszędzie);
--  - krok pominięty można cofnąć; pominięcie niczego nie wyłącza ani
--    nie blokuje — samouk jest przewodnikiem, nie bramką.

create table tutorial_progress (
  organization_id uuid not null references organizations(id),
  user_id uuid not null references users(id),
  skipped_steps jsonb not null default '[]'::jsonb,
  dismissed_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (organization_id, user_id)
);
