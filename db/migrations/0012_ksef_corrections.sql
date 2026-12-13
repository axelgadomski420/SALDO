-- KSeF corrective invoices (faktury korygujące, FA(3) RodzajFaktury=KOR).
--
-- A sales correction is a sales_invoices row with document_type =
-- 'correction'. Its net/vat/gross are SIGNED DIFFERENCES (after -
-- before), exactly like FA(3) P_13/P_14/P_15; its lines are the
-- after-state and correction_before snapshots the before-state lines
-- and party data. correction_of_invoice_id is the immediate document
-- being corrected (an invoice or a previous correction — chains),
-- correction_root_invoice_id is the root original that
-- DaneFaKorygowanej always references. vat_settlement_date is the
-- art. 29a settlement date; null means "not yet settleable" (offline
-- in-minus correction without buyer confirmation) and such a
-- correction must not enter VAT registers/JPK yet.
-- See docs/KSEF_CORRECTIONS.md for official sources.

alter table sales_invoices
  add column document_type text not null default 'invoice'
    check (document_type in ('invoice', 'correction')),
  add column correction_of_invoice_id uuid references sales_invoices(id),
  add column correction_root_invoice_id uuid references sales_invoices(id),
  add column correction_reason text,
  add column correction_type int
    check (correction_type is null or correction_type in (1, 2, 3)),
  add column correction_direction text
    check (correction_direction is null or correction_direction in
           ('in_minus', 'in_plus', 'mixed', 'formal')),
  add column correction_path text
    check (correction_path is null or correction_path in ('ksef', 'offline')),
  add column correction_before jsonb,
  add column corrected_number text,
  add column corrected_issue_date date,
  add column corrected_ksef_number text,
  add column vat_settlement_date date,
  add column buyer_confirmation_date date;

-- Ordinary invoices keep positive totals; corrections carry signed
-- differences (negative in minus, zero for a formal correction).
alter table sales_invoices drop constraint if exists sales_invoices_net_minor_check;
alter table sales_invoices drop constraint if exists sales_invoices_vat_minor_check;
alter table sales_invoices drop constraint if exists sales_invoices_gross_minor_check;
alter table sales_invoices add constraint sales_invoices_amounts_check
  check (
    (document_type = 'invoice' and net_minor > 0 and vat_minor >= 0
       and gross_minor > 0)
    or document_type = 'correction'
  );
alter table sales_invoices add constraint sales_invoices_correction_link_check
  check (
    (document_type = 'invoice' and correction_of_invoice_id is null)
    or (document_type = 'correction'
        and correction_of_invoice_id is not null
        and correction_root_invoice_id is not null
        and correction_path is not null)
  );

-- 'issued_offline': a correction issued outside KSeF (explicit path for
-- originals without a KSeF number); never resent to KSeF afterwards.
alter table sales_invoices drop constraint if exists sales_invoices_status_check;
alter table sales_invoices add constraint sales_invoices_status_check
  check (status in ('draft', 'sending', 'sent', 'accepted', 'rejected',
                    'error', 'needs_reconciliation', 'imported',
                    'issued_offline'));

-- Separate numbering series: FV/<year>/<n> and KOR/<year>/<n>.
alter table sales_invoices
  drop constraint if exists sales_invoices_organization_id_issue_year_sequence_key;
create unique index sales_invoices_numbering_unique
  on sales_invoices (organization_id, issue_year, document_type, sequence)
  where sequence is not null;
create index sales_invoices_correction_root_idx
  on sales_invoices (organization_id, correction_root_invoice_id, created_at);
create index sales_invoices_correction_of_idx
  on sales_invoices (organization_id, correction_of_invoice_id);
create index sales_invoices_vat_settlement_idx
  on sales_invoices (organization_id, vat_settlement_date);

-- After-state correction lines may be zero (removed position /
-- correction to zero); the sign lives in the difference totals.
alter table sales_invoice_lines
  drop constraint if exists sales_invoice_lines_quantity_milli_check;
alter table sales_invoice_lines
  drop constraint if exists sales_invoice_lines_unit_net_minor_check;
alter table sales_invoice_lines
  add constraint sales_invoice_lines_quantity_milli_check
    check (quantity_milli >= 0),
  add constraint sales_invoice_lines_unit_net_minor_check
    check (unit_net_minor >= 0);

-- Purchase corrections: recognized from FA(3) XML (KSeF sync or
-- upload). Amounts are signed differences. A correction waits in the
-- confirmation queue (review_status = 'pending') and only confirmed
-- corrections affect input VAT / accounting. vat_settlement_date is
-- the art. 86 ust. 19a / general-rules settlement date (receipt of
-- the correction for in minus; never before receipt for in plus).
alter table purchase_invoice_data
  add column document_type text not null default 'invoice'
    check (document_type in ('invoice', 'correction')),
  add column correction_reason text,
  add column correction_type int
    check (correction_type is null or correction_type in (1, 2, 3)),
  add column corrected_invoice_number text,
  add column corrected_issue_date date,
  add column corrected_ksef_number text,
  add column original_document_id uuid references documents(id),
  add column review_status text not null default 'confirmed'
    check (review_status in ('pending', 'confirmed', 'rejected')),
  add column received_date date,
  add column vat_settlement_date date,
  add column reviewed_by uuid references users(id),
  add column reviewed_at timestamptz;
create index purchase_invoice_data_review_idx
  on purchase_invoice_data (organization_id, review_status, document_type);
create index purchase_invoice_data_corrected_idx
  on purchase_invoice_data (organization_id, seller_nip, corrected_invoice_number);

-- Posting proposals for corrections (signed/reversed lines). Also adds
-- 'fx-difference', which the domain already emitted (Stage V) but the
-- baseline check constraint never allowed.
alter table posting_proposals
  drop constraint if exists posting_proposals_source_type_check;
alter table posting_proposals add constraint posting_proposals_source_type_check
  check (source_type in ('sales-invoice', 'purchase-invoice', 'bank-match',
                         'public-law', 'bank-fee', 'fx-difference',
                         'sales-correction', 'purchase-correction'));

-- PCAFE mandate action: sending a corrective invoice to KSeF, with the
-- same limit machinery as sending an invoice (absolute difference).
alter table mandates drop constraint if exists mandates_actions_check;
alter table mandates add constraint mandates_actions_check
  check (actions <@ array['post-proposal', 'send-invoice-ksef',
                           'send-correction-ksef',
                           'send-receivable-reminder',
                           'prepare-payment-package']::text[]
         and cardinality(actions) >= 1);
alter table pcafe_operations drop constraint if exists pcafe_operations_action_check;
alter table pcafe_operations add constraint pcafe_operations_action_check
  check (action in ('post-proposal', 'send-invoice-ksef',
                    'send-correction-ksef',
                    'send-receivable-reminder',
                    'prepare-payment-package'));
