-- Migracja 0052: kalkulator finansowania (faktoring, pożyczka,
-- ubezpieczenia) z odesłaniem do dostawcy.
--
-- SALDO nie ma umowy partnerskiej ani API żadnego dostawcy
-- finansowania: kalkulator liczy deterministycznie z opublikowanych
-- taryf (rejestr w src/domain/financing.ts, każda taryfa ze źródłem
-- i datą weryfikacji), a kliknięcie „Przejdź do dostawcy” jest zwykłym
-- linkiem zewnętrznym. Tabela financing_redirect_clicks zapisuje
-- wyłącznie fakt kliknięcia (dostawca, rodzaj produktu, czas) —
-- bez kwot, bez danych faktur, bez danych wrażliwych.
--
-- Koszt faktycznie poniesionego finansowania użytkownik rejestruje
-- ręcznie; powstaje z niego wyłącznie PROPOZYCJA dekretacji
-- (source_type 'financing-cost', Wn 751 Koszty finansowe /
-- Ma 130 Rachunek bankowy), którą zatwierdza człowiek istniejącym
-- silnikiem dekretacji. SALDO nigdy nie księguje kosztu samo.

create table financing_redirect_clicks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  user_id uuid references users(id),
  provider_id text not null,
  product_kind text not null check (product_kind in ('factoring', 'loan', 'insurance')),
  created_at timestamptz not null default now()
);
create index financing_redirect_clicks_org_idx
  on financing_redirect_clicks (organization_id, created_at desc);

alter table posting_proposals
  drop constraint if exists posting_proposals_source_type_check;
alter table posting_proposals
  add constraint posting_proposals_source_type_check check (source_type in (
    'sales-invoice', 'purchase-invoice', 'bank-match', 'public-law',
    'bank-fee', 'fx-difference', 'sales-correction', 'purchase-correction',
    'fixed-asset-acquisition', 'fixed-asset-depreciation',
    'fixed-asset-disposal', 'payroll-run',
    'sales-advance', 'sales-settlement',
    'purchase-advance', 'purchase-settlement',
    'stock-receipt', 'stock-issue', 'stock-adjustment',
    'shop-commission', 'shop-payout', 'collection-charge',
    'financing-cost'
  ));
