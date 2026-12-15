-- LUMEN X — Adaptive Context Color Identity (docs/LUMEN_STYLE.md).
-- D1 counterpart of db/migrations/0062_lumen_x_identity.sql: remaps
-- organizations.color_variant ids renamed by the identity registry
-- (ORG_VARIANT_REMAP in src/domain/identity.ts). Idempotent.

update organizations set color_variant = 'private-szafir' where color_variant = 'private-szmaragd';
update organizations set color_variant = 'private-lodowy' where color_variant = 'private-petrol';
update organizations set color_variant = 'jdg-turkus' where color_variant = 'jdg-granat';
update organizations set color_variant = 'jdg-morski' where color_variant = 'jdg-stal';
update organizations set color_variant = 'jdg-petrol' where color_variant = 'jdg-indygo';
update organizations set color_variant = 'company-ametyst' where color_variant = 'company-miedz';
update organizations set color_variant = 'company-ultrafiolet' where color_variant = 'company-platyna';
update organizations set color_variant = 'company-sliwka' where color_variant = 'company-grafit';
update organizations set color_variant = 'foundation-nefryt' where color_variant = 'foundation-oliwka';
