-- LUMEN X — Adaptive Context Color Identity (docs/LUMEN_STYLE.md).
--
-- The identity registry (src/domain/identity.ts) re-hued the profile
-- families: PRIVATE turquoise -> sapphire, JDG blue -> electric teal,
-- COMPANY graphite-gold -> deep violet, FOUNDATION green -> emerald.
-- Organization colour variants (0051) whose hue left their family got
-- new ids inside the new family; this migration remaps the stored
-- organizations.color_variant values so every organization keeps a
-- variant in its own family (ORG_VARIANT_REMAP in identity.ts is the
-- source of this table and tests/identity.test.ts pins the two
-- together). Ids not listed keep their id; only their hue changed.
-- Idempotent: a second run matches no rows.

update organizations set color_variant = 'private-szafir' where color_variant = 'private-szmaragd';
update organizations set color_variant = 'private-lodowy' where color_variant = 'private-petrol';
update organizations set color_variant = 'jdg-turkus' where color_variant = 'jdg-granat';
update organizations set color_variant = 'jdg-morski' where color_variant = 'jdg-stal';
update organizations set color_variant = 'jdg-petrol' where color_variant = 'jdg-indygo';
update organizations set color_variant = 'company-ametyst' where color_variant = 'company-miedz';
update organizations set color_variant = 'company-ultrafiolet' where color_variant = 'company-platyna';
update organizations set color_variant = 'company-sliwka' where color_variant = 'company-grafit';
update organizations set color_variant = 'foundation-nefryt' where color_variant = 'foundation-oliwka';
