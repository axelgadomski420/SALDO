-- Migracja 0005: platnosci i subskrypcje (P0-8, Stripe Billing).
-- Cennik netto jest w kodzie (src/domain/pricing.ts) i nie zmienia sie
-- migracjami: JDG PRO 159 zl, SPOLKA PRO 699 zl, NGO PRO 499 zl / mies.
-- Kwoty w groszach. Brak kluczy Stripe = jawny status nieskonfigurowania,
-- nigdy udawana platnosc. Dane organizacji nie sa kasowane za brak
-- platnosci — po okresie laski dostep jest tylko do odczytu i eksportu.

create table billing_customers (
  organization_id uuid primary key references organizations(id) on delete cascade,
  stripe_customer_id text not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table subscriptions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null unique references organizations(id) on delete cascade,
  plan_kind text not null check (plan_kind in ('jdg', 'company', 'ngo')),
  plan_id text not null check (plan_id in ('jdg-pro', 'spolka-pro', 'ngo-pro')),
  status text not null check (status in (
    'trialing', 'active', 'past_due', 'canceled', 'incomplete',
    'incomplete_expired', 'unpaid', 'paused'
  )),
  stripe_subscription_id text unique,
  stripe_price_id text,
  -- Snapshot cennika z chwili utworzenia/zmiany subskrypcji (grosze).
  price_net_minor integer not null check (price_net_minor > 0),
  price_gross_minor integer check (price_gross_minor is null or price_gross_minor > 0),
  currency text not null default 'PLN' check (currency = 'PLN'),
  current_period_start timestamptz,
  current_period_end timestamptz,
  trial_end timestamptz,
  cancel_at_period_end boolean not null default false,
  canceled_at timestamptz,
  -- Od kiedy subskrypcja jest past_due (start okresu laski). Ustawiane
  -- czasem zdarzenia Stripe, czyszczone po udanej platnosci.
  past_due_since timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index subscriptions_status_idx on subscriptions (status);

-- Idempotencja webhookow: kazde zdarzenie Stripe przetwarzane raz.
-- payload trzymamy do audytu/replay diagnostycznego; nie zawiera danych
-- karty (Stripe ich nie wysyla w zdarzeniach Billing).
create table billing_events (
  stripe_event_id text primary key,
  type text not null,
  organization_id uuid references organizations(id) on delete set null,
  payload jsonb not null,
  processed_at timestamptz not null default now()
);
create index billing_events_organization_idx
  on billing_events (organization_id, processed_at desc)
  where organization_id is not null;

create table billing_invoices (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  stripe_invoice_id text not null unique,
  stripe_subscription_id text,
  number text,
  status text not null,
  currency text not null default 'PLN',
  net_minor integer,
  vat_minor integer,
  gross_minor integer,
  amount_paid_minor integer,
  hosted_invoice_url text,
  invoice_pdf_url text,
  period_start timestamptz,
  period_end timestamptz,
  issued_at timestamptz,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index billing_invoices_organization_idx
  on billing_invoices (organization_id, created_at desc);
