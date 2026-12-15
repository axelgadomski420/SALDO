-- Migracja 0060: PRZEGLĄD UPRASZCZAJĄCY UI (docs/SIMPLICITY_REVIEW.md).
--
-- Zasada właściciela: „mało na widoku, dużo w aplikacji; bez wpisywania
-- i zaznaczania; proste, łatwe i potężne”. Sekcje zaawansowane głównych
-- powierzchni roboczych chowają się pod „Pokaż więcej”, a preferencja
-- rozwinięcia jest zapamiętywana per użytkownik i organizacja — na
-- serwerze, nie tylko w przeglądarce, żeby podążała za użytkownikiem
-- między urządzeniami.
--
-- Zasady twarde:
--  - preferencja dotyczy WYŁĄCZNIE ekspozycji widoku (co widać od razu),
--    nigdy dostępności funkcji: ukryta sekcja jest zawsze jednym
--    kliknięciem od użytkownika i niczego nie wyłącza;
--  - view_key jest kluczem z zamkniętego katalogu w kodzie
--    (src/domain/simplicity.ts), walidowanym po stronie serwera;
--  - wiersz należy do pary (organizacja, użytkownik): cudza preferencja
--    jest niewidoczna (izolacja tenanta jak wszędzie).

create table user_view_preferences (
  organization_id uuid not null references organizations(id),
  user_id uuid not null references users(id),
  view_key text not null,
  expanded boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (organization_id, user_id, view_key)
);
