-- Migracja 0036: Future Engine ze zobowiazaniami (audyt F-13)
-- i RED TEAM w obliczeniach produkcyjnych (audyt F-04).
--
-- 1. Faktura zakupowa dostaje jawny termin platnosci. Ekstrakcja
--    odczytuje go z dokumentu (paymentDueDate), ale dotad nie byl
--    zapisywany, wiec prognoza nie widziala zobowiazan zakupowych.
--    Brak terminu = null; prognoza uzywa wtedy jawnego zalozenia
--    (data sprzedazy + 14 dni) i oznacza je jako szacunek.
alter table purchase_invoice_data
  add column payment_due_date date;
create index purchase_invoice_data_org_due_idx
  on purchase_invoice_data (organization_id, payment_due_date)
  where payment_due_date is not null;

-- 2. Rejestr weryfikacji RED TEAM: kazde krytyczne obliczenie
--    (prognoza, podatek, place, pakiet platnosci, sprawozdanie,
--    zeznanie roczne) jest niezaleznie przeliczane druga sciezka
--    (BigInt, odwrotna kolejnosc skladnikow). Wynik, roznica i
--    dowody obu sciezek zostaja w rejestrze; rozbieznosc blokuje
--    zatwierdzenie albo oznacza wynik do wyjasnienia.
create table red_team_verifications (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  subject_kind text not null check (subject_kind in
    ('forecast', 'tax', 'payroll', 'payment-package', 'statement',
     'annual-return')),
  subject_id text not null check (length(trim(subject_id)) > 0),
  label text not null,
  status text not null check (status in ('verified', 'discrepancy')),
  claimed_minor bigint,
  recalculated_minor bigint,
  difference_minor bigint,
  issues jsonb not null default '[]'::jsonb,
  evidence jsonb not null default '[]'::jsonb,
  checked_by uuid references users(id),
  checked_at timestamptz not null default now()
);
create index red_team_verifications_org_subject_idx
  on red_team_verifications (organization_id, subject_kind, subject_id, checked_at desc);
create index red_team_verifications_org_status_idx
  on red_team_verifications (organization_id, status, checked_at desc);
