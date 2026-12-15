-- Migracja 0054: kolejka offline przyjmuje także zadania
-- (Premium Masterpiece, docs/PREMIUM_EXPERIENCE.md).
--
-- Zasada bez zmian: kolejka offline trzyma wyłącznie operacje
-- bezpieczne (notatka, szkic dokumentu, zadanie). Operacje finansowe
-- są offline ZABRONIONE — walidator domenowy (src/domain/pwa.ts)
-- odrzuca je z jawnym komunikatem, nigdy nie są kolejkowane ani
-- udawane. Ta migracja jedynie dopisuje rodzaj 'task' do listy
-- dozwolonych rodzajów pozycji kolejki.

alter table offline_queue_items
  drop constraint if exists offline_queue_items_kind_check;

alter table offline_queue_items
  add constraint offline_queue_items_kind_check
  check (kind in ('note', 'document-draft', 'task'));
