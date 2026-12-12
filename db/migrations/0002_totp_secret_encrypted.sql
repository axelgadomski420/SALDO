-- Migracja 0002: sekret TOTP szyfrowany w spoczynku (AES-256-GCM,
-- AUTH_SECRET_KEY). Kolumna zmienia nazwe, zeby nikt nie zapisal do niej
-- jawnego sekretu; istniejace wiersze jawne aplikacja przeszyfruje
-- leniwie przy pierwszym odczycie (lazy re-encrypt), a bez klucza
-- weryfikacja MFA odmawia dzialania zamiast uzywac plaintextu.
alter table mfa_secrets rename column totp_secret_base32 to totp_secret_encrypted;
