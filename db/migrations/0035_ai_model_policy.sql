-- Migracja 0035: polityka AI per model (audyt F-02).
-- Rejestr decyzji operatora: zatwierdzenie DPA/ZDR dla dokladnego
-- provider:model i klasy poufnosci. Zatwierdzenie calego dostawcy
-- (np. OpenRouter = setki podwykonawcow) nie istnieje. Domyslnie
-- rejestr jest pusty, wiec confidential-financial jest zamkniete.
-- Cofniecie = revoked_at, historia decyzji zostaje.

create table ai_model_policy_approvals (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider in
    ('openrouter', 'gemini', 'groq', 'mistral', 'cerebras', 'cloudflare')),
  model_id text not null check (length(trim(model_id)) > 0),
  sensitivity text not null check (sensitivity in
    ('public', 'internal', 'confidential-financial')),
  -- Odniesienie do zweryfikowanej umowy DPA / warunkow ZDR dostawcy
  -- modelu (podwykonawcy), np. sygnatura dokumentu lub URL warunkow.
  dpa_reference text not null check (length(trim(dpa_reference)) > 0),
  zero_data_retention boolean not null default false,
  approved_by uuid references users(id),
  approved_by_label text not null,
  approved_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by_label text,
  check (revoked_at is null or revoked_at >= approved_at)
);
-- Jedna aktywna decyzja per provider:model:klasa.
create unique index ai_model_policy_active_idx
  on ai_model_policy_approvals (provider, lower(model_id), sensitivity)
  where revoked_at is null;
create index ai_model_policy_lookup_idx
  on ai_model_policy_approvals (provider, lower(model_id))
  where revoked_at is null;
