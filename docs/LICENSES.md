# Rejestr licencji zależności SALDO

Generowany z `package-lock.json` skryptem
`scripts/license-register.mjs` (audyt IP-01). Nie edytuj ręcznie —
po zmianie zależności uruchom skrypt; test `tests/licenses.test.ts`
wykrywa rozjazd rejestru z lockfile.

Pakietów w drzewie: **107** (runtime: 98, dev: 9).

## Podsumowanie licencji

| Licencja (SPDX) | Pakietów |
| --- | ---: |
| MIT | 62 |
| Apache-2.0 | 16 |
| ISC | 11 |
| LGPL-3.0-or-later | 10 |
| Apache-2.0 AND LGPL-3.0-or-later | 3 |
| 0BSD | 1 |
| Apache-2.0 AND LGPL-3.0-or-later AND MIT | 1 |
| BSD-3-Clause | 1 |
| CC-BY-4.0 | 1 |
| MIT-0 | 1 |

## Uwagi prawne (do weryfikacji prawnika przed dystrybucją)

- Pakiety `@img/sharp-libvips-*` i część `@img/sharp-*` (transytywne
  zależności `next`/`sharp`) są na **LGPL-3.0-or-later**. SALDO jest
  usługą SaaS (brak dystrybucji binarnej do klientów), ale przy
  ewentualnej dystrybucji/on-premise trzeba spełnić warunki LGPL
  (m.in. możliwość wymiany biblioteki, tekst licencji, źródła).
- Pozostałe licencje (MIT, Apache-2.0, ISC, BSD, 0BSD, CC-BY-4.0)
  wymagają zachowania informacji o prawach autorskich i licencji
  przy dystrybucji; CC-BY-4.0 wymaga atrybucji.
- Rejestr opisuje licencje zadeklarowane w metadanych npm; nie jest
  opinią prawną ani audytem kodu zależności.

## Pakiety

| Pakiet | Wersja | Licencja | Zakres | Bezpośrednia |
| --- | --- | --- | --- | --- |
| @emnapi/runtime | 1.11.3 | MIT | runtime | nie |
| @img/colour | 1.1.0 | MIT | runtime | nie |
| @img/sharp-darwin-arm64 | 0.35.6 | Apache-2.0 | runtime | nie |
| @img/sharp-darwin-x64 | 0.35.6 | Apache-2.0 | runtime | nie |
| @img/sharp-freebsd-wasm32 | 0.35.6 | Apache-2.0 | runtime | nie |
| @img/sharp-libvips-darwin-arm64 | 1.3.5 | LGPL-3.0-or-later | runtime | nie |
| @img/sharp-libvips-darwin-x64 | 1.3.5 | LGPL-3.0-or-later | runtime | nie |
| @img/sharp-libvips-linux-arm | 1.3.5 | LGPL-3.0-or-later | runtime | nie |
| @img/sharp-libvips-linux-arm64 | 1.3.5 | LGPL-3.0-or-later | runtime | nie |
| @img/sharp-libvips-linux-ppc64 | 1.3.5 | LGPL-3.0-or-later | runtime | nie |
| @img/sharp-libvips-linux-riscv64 | 1.3.5 | LGPL-3.0-or-later | runtime | nie |
| @img/sharp-libvips-linux-s390x | 1.3.5 | LGPL-3.0-or-later | runtime | nie |
| @img/sharp-libvips-linux-x64 | 1.3.5 | LGPL-3.0-or-later | runtime | nie |
| @img/sharp-libvips-linuxmusl-arm64 | 1.3.5 | LGPL-3.0-or-later | runtime | nie |
| @img/sharp-libvips-linuxmusl-x64 | 1.3.5 | LGPL-3.0-or-later | runtime | nie |
| @img/sharp-linux-arm | 0.35.6 | Apache-2.0 | runtime | nie |
| @img/sharp-linux-arm64 | 0.35.6 | Apache-2.0 | runtime | nie |
| @img/sharp-linux-ppc64 | 0.35.6 | Apache-2.0 | runtime | nie |
| @img/sharp-linux-riscv64 | 0.35.6 | Apache-2.0 | runtime | nie |
| @img/sharp-linux-s390x | 0.35.6 | Apache-2.0 | runtime | nie |
| @img/sharp-linux-x64 | 0.35.6 | Apache-2.0 | runtime | nie |
| @img/sharp-linuxmusl-arm64 | 0.35.6 | Apache-2.0 | runtime | nie |
| @img/sharp-linuxmusl-x64 | 0.35.6 | Apache-2.0 | runtime | nie |
| @img/sharp-wasm32 | 0.35.6 | Apache-2.0 AND LGPL-3.0-or-later AND MIT | runtime | nie |
| @img/sharp-webcontainers-wasm32 | 0.35.6 | Apache-2.0 | runtime | nie |
| @img/sharp-win32-arm64 | 0.35.6 | Apache-2.0 AND LGPL-3.0-or-later | runtime | nie |
| @img/sharp-win32-ia32 | 0.35.6 | Apache-2.0 AND LGPL-3.0-or-later | runtime | nie |
| @img/sharp-win32-x64 | 0.35.6 | Apache-2.0 AND LGPL-3.0-or-later | runtime | nie |
| @next/env | 15.5.29 | MIT | runtime | nie |
| @next/swc-darwin-arm64 | 15.5.29 | MIT | runtime | nie |
| @next/swc-darwin-x64 | 15.5.29 | MIT | runtime | nie |
| @next/swc-linux-arm64-gnu | 15.5.29 | MIT | runtime | nie |
| @next/swc-linux-arm64-musl | 15.5.29 | MIT | runtime | nie |
| @next/swc-linux-x64-gnu | 15.5.29 | MIT | runtime | nie |
| @next/swc-linux-x64-musl | 15.5.29 | MIT | runtime | nie |
| @next/swc-win32-arm64-msvc | 15.5.29 | MIT | runtime | nie |
| @next/swc-win32-x64-msvc | 15.5.29 | MIT | runtime | nie |
| @swc/helpers | 0.5.15 | Apache-2.0 | runtime | nie |
| @types/node | 22.20.8 | MIT | dev | tak |
| @types/nodemailer | 8.0.2 | MIT | dev | tak |
| @types/pg | 8.23.1 | MIT | dev | tak |
| @types/qrcode | 1.5.6 | MIT | dev | tak |
| @types/react | 19.3.3 | MIT | dev | tak |
| @types/react-dom | 19.3.0 | MIT | dev | tak |
| ansi-regex | 5.0.1 | MIT | runtime | nie |
| ansi-styles | 4.3.0 | MIT | runtime | nie |
| camelcase | 5.3.1 | MIT | runtime | nie |
| caniuse-lite | 1.0.30001833 | CC-BY-4.0 | runtime | nie |
| client-only | 0.0.1 | MIT | runtime | nie |
| cliui | 6.0.0 | ISC | runtime | nie |
| color-convert | 2.0.1 | MIT | runtime | nie |
| color-name | 1.1.4 | MIT | runtime | nie |
| csstype | 3.2.4 | MIT | dev | nie |
| decamelize | 1.2.0 | MIT | runtime | nie |
| detect-libc | 2.1.2 | Apache-2.0 | runtime | nie |
| dijkstrajs | 1.0.3 | MIT | runtime | nie |
| emoji-regex | 8.0.0 | MIT | runtime | nie |
| find-up | 4.1.0 | MIT | runtime | nie |
| get-caller-file | 2.0.5 | ISC | runtime | nie |
| is-fullwidth-code-point | 3.0.0 | MIT | runtime | nie |
| locate-path | 5.0.0 | MIT | runtime | nie |
| nanoid | 3.3.20 | MIT | runtime | nie |
| next | 15.5.29 | MIT | runtime | tak |
| nodemailer | 10.6.6 | MIT-0 | runtime | tak |
| p-limit | 2.3.0 | MIT | runtime | nie |
| p-locate | 4.1.0 | MIT | runtime | nie |
| p-try | 2.2.0 | MIT | runtime | nie |
| path-exists | 4.0.0 | MIT | runtime | nie |
| pg | 8.23.1 | MIT | runtime | tak |
| pg-cloudflare | 1.4.1 | MIT | runtime | nie |
| pg-connection-string | 2.14.1 | MIT | runtime | nie |
| pg-int8 | 1.0.1 | ISC | runtime | nie |
| pg-pool | 3.14.0 | MIT | runtime | nie |
| pg-protocol | 1.16.1 | MIT | runtime | nie |
| pg-types | 2.2.0 | MIT | runtime | nie |
| pgpass | 1.0.5 | MIT | runtime | nie |
| picocolors | 1.1.1 | ISC | runtime | nie |
| pngjs | 5.0.0 | MIT | runtime | nie |
| postcss | 8.4.31 | MIT | runtime | nie |
| postgres-array | 2.0.0 | MIT | runtime | nie |
| postgres-bytea | 1.0.1 | MIT | runtime | nie |
| postgres-date | 1.0.7 | MIT | runtime | nie |
| postgres-interval | 1.2.0 | MIT | runtime | nie |
| qrcode | 1.5.4 | MIT | runtime | tak |
| react | 19.3.1 | MIT | runtime | tak |
| react-dom | 19.3.1 | MIT | runtime | tak |
| require-directory | 2.1.1 | MIT | runtime | nie |
| require-main-filename | 2.0.0 | ISC | runtime | nie |
| scheduler | 0.28.0 | MIT | runtime | nie |
| semver | 7.8.6 | ISC | runtime | nie |
| set-blocking | 2.0.0 | ISC | runtime | nie |
| sharp | 0.35.6 | Apache-2.0 | runtime | nie |
| source-map-js | 1.3.0 | BSD-3-Clause | runtime | nie |
| split2 | 4.2.0 | ISC | runtime | nie |
| string-width | 4.2.3 | MIT | runtime | nie |
| strip-ansi | 6.0.1 | MIT | runtime | nie |
| styled-jsx | 5.1.6 | MIT | runtime | nie |
| tslib | 2.9.1 | 0BSD | runtime | nie |
| typescript | 5.9.3 | Apache-2.0 | dev | tak |
| undici-types | 6.21.0 | MIT | dev | nie |
| unpdf | 3.1.0 | MIT | runtime | tak |
| which-module | 2.0.1 | ISC | runtime | nie |
| wrap-ansi | 6.2.0 | MIT | runtime | nie |
| xtend | 4.0.2 | MIT | runtime | nie |
| y18n | 4.0.3 | ISC | runtime | nie |
| yargs | 15.4.1 | MIT | runtime | nie |
| yargs-parser | 18.1.3 | ISC | runtime | nie |
