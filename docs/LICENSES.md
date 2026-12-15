# Rejestr licencji zależności SALDO

Generowany z `package-lock.json` skryptem
`scripts/license-register.mjs` (audyt IP-01). Nie edytuj ręcznie —
po zmianie zależności uruchom skrypt; test `tests/licenses.test.ts`
wykrywa rozjazd rejestru z lockfile.

Pakietów w drzewie: **472** (runtime: 98, dev: 374).

## Podsumowanie licencji

| Licencja (SPDX) | Pakietów |
| --- | ---: |
| MIT | 270 |
| Apache-2.0 | 123 |
| ISC | 23 |
| LGPL-3.0-or-later | 20 |
| BSD-3-Clause | 9 |
| Apache-2.0 AND LGPL-3.0-or-later | 6 |
| BlueOak-1.0.0 | 6 |
| MIT OR Apache-2.0 | 5 |
| BSD-2-Clause | 4 |
| Apache-2.0 AND LGPL-3.0-or-later AND MIT | 2 |
| 0BSD | 1 |
| CC-BY-4.0 | 1 |
| CC0-1.0 | 1 |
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
| @ast-grep/napi | 0.45.3 | MIT | dev | nie |
| @ast-grep/napi-darwin-arm64 | 0.45.3 | MIT | dev | nie |
| @ast-grep/napi-darwin-x64 | 0.45.3 | MIT | dev | nie |
| @ast-grep/napi-linux-arm64-gnu | 0.45.3 | MIT | dev | nie |
| @ast-grep/napi-linux-arm64-musl | 0.45.3 | MIT | dev | nie |
| @ast-grep/napi-linux-x64-gnu | 0.45.3 | MIT | dev | nie |
| @ast-grep/napi-linux-x64-musl | 0.45.3 | MIT | dev | nie |
| @ast-grep/napi-win32-arm64-msvc | 0.45.3 | MIT | dev | nie |
| @ast-grep/napi-win32-ia32-msvc | 0.45.3 | MIT | dev | nie |
| @ast-grep/napi-win32-x64-msvc | 0.45.3 | MIT | dev | nie |
| @aws-crypto/sha1-browser | 5.2.0 | Apache-2.0 | dev | nie |
| @aws-crypto/sha256-browser | 5.2.0 | Apache-2.0 | dev | nie |
| @aws-crypto/sha256-js | 5.2.0 | Apache-2.0 | dev | nie |
| @aws-crypto/supports-web-crypto | 5.2.0 | Apache-2.0 | dev | nie |
| @aws-crypto/util | 5.2.0 | Apache-2.0 | dev | nie |
| @aws-sdk/checksums | 3.1002.10 | Apache-2.0 | dev | nie |
| @aws-sdk/client-cloudfront | 3.984.0 | Apache-2.0 | dev | nie |
| @aws-sdk/client-dynamodb | 3.984.0 | Apache-2.0 | dev | nie |
| @aws-sdk/client-lambda | 3.984.0 | Apache-2.0 | dev | nie |
| @aws-sdk/client-s3 | 3.984.0 | Apache-2.0 | dev | nie |
| @aws-sdk/client-sqs | 3.984.0 | Apache-2.0 | dev | nie |
| @aws-sdk/core | 3.982.0 | Apache-2.0 | dev | nie |
| @aws-sdk/credential-provider-env | 3.972.89 | Apache-2.0 | dev | nie |
| @aws-sdk/credential-provider-http | 3.973.0 | Apache-2.0 | dev | nie |
| @aws-sdk/credential-provider-ini | 3.974.0 | Apache-2.0 | dev | nie |
| @aws-sdk/credential-provider-login | 3.973.0 | Apache-2.0 | dev | nie |
| @aws-sdk/credential-provider-node | 3.973.0 | Apache-2.0 | dev | nie |
| @aws-sdk/credential-provider-process | 3.972.89 | Apache-2.0 | dev | nie |
| @aws-sdk/credential-provider-sso | 3.974.0 | Apache-2.0 | dev | nie |
| @aws-sdk/credential-provider-web-identity | 3.973.0 | Apache-2.0 | dev | nie |
| @aws-sdk/dynamodb-codec | 3.973.65 | Apache-2.0 | dev | nie |
| @aws-sdk/endpoint-cache | 3.972.11 | Apache-2.0 | dev | nie |
| @aws-sdk/middleware-bucket-endpoint | 3.972.69 | Apache-2.0 | dev | nie |
| @aws-sdk/middleware-endpoint-discovery | 3.972.41 | Apache-2.0 | dev | nie |
| @aws-sdk/middleware-expect-continue | 3.972.65 | Apache-2.0 | dev | nie |
| @aws-sdk/middleware-flexible-checksums | 3.974.73 | Apache-2.0 | dev | nie |
| @aws-sdk/middleware-host-header | 3.972.64 | Apache-2.0 | dev | nie |
| @aws-sdk/middleware-location-constraint | 3.972.62 | Apache-2.0 | dev | nie |
| @aws-sdk/middleware-logger | 3.972.63 | Apache-2.0 | dev | nie |
| @aws-sdk/middleware-recursion-detection | 3.972.65 | Apache-2.0 | dev | nie |
| @aws-sdk/middleware-sdk-s3 | 3.972.96 | Apache-2.0 | dev | nie |
| @aws-sdk/middleware-sdk-sqs | 3.972.52 | Apache-2.0 | dev | nie |
| @aws-sdk/middleware-ssec | 3.972.62 | Apache-2.0 | dev | nie |
| @aws-sdk/middleware-user-agent | 3.972.93 | Apache-2.0 | dev | nie |
| @aws-sdk/nested-clients | 3.998.8 | Apache-2.0 | dev | nie |
| @aws-sdk/region-config-resolver | 3.972.67 | Apache-2.0 | dev | nie |
| @aws-sdk/signature-v4-multi-region | 3.984.0 | Apache-2.0 | dev | nie |
| @aws-sdk/signature-v4-multi-region | 3.996.53 | Apache-2.0 | dev | nie |
| @aws-sdk/signature-v4-multi-region | 3.996.53 | Apache-2.0 | dev | nie |
| @aws-sdk/token-providers | 3.1190.0 | Apache-2.0 | dev | nie |
| @aws-sdk/types | 3.975.2 | Apache-2.0 | dev | nie |
| @aws-sdk/util-endpoints | 3.984.0 | Apache-2.0 | dev | nie |
| @aws-sdk/util-locate-window | 3.965.10 | Apache-2.0 | dev | nie |
| @aws-sdk/util-user-agent-browser | 3.972.64 | Apache-2.0 | dev | nie |
| @aws-sdk/util-user-agent-node | 3.973.79 | Apache-2.0 | dev | nie |
| @aws-sdk/xml-builder | 3.972.45 | Apache-2.0 | dev | nie |
| @aws/lambda-invoke-store | 0.3.0 | Apache-2.0 | dev | nie |
| @cloudflare/kv-asset-handler | 0.5.1 | MIT OR Apache-2.0 | dev | nie |
| @cloudflare/unenv-preset | 2.16.2 | MIT OR Apache-2.0 | dev | nie |
| @cloudflare/workerd-darwin-64 | 1.20261208.1 | Apache-2.0 | dev | nie |
| @cloudflare/workerd-darwin-arm64 | 1.20261208.1 | Apache-2.0 | dev | nie |
| @cloudflare/workerd-linux-64 | 1.20261208.1 | Apache-2.0 | dev | nie |
| @cloudflare/workerd-linux-arm64 | 1.20261208.1 | Apache-2.0 | dev | nie |
| @cloudflare/workerd-windows-64 | 1.20261208.1 | Apache-2.0 | dev | nie |
| @cloudflare/workers-types | 5.20261208.1 | MIT OR Apache-2.0 | dev | nie |
| @cloudflare/workers-utils | 0.64.0 | MIT OR Apache-2.0 | dev | nie |
| @cspotcode/source-map-support | 0.8.1 | MIT | dev | nie |
| @dotenvx/dotenvx | 2.38.2 | BSD-3-Clause | dev | nie |
| @dotenvx/primitives | 3.3.1 | BSD-3-Clause | dev | nie |
| @dotenvx/primitives | 4.4.0 | BSD-3-Clause | dev | nie |
| @dotenvx/providers | 0.3.13 | BSD-3-Clause | dev | nie |
| @dotenvx/tooling | 1.0.6 | BSD-3-Clause | dev | nie |
| @emnapi/runtime | 1.11.3 | MIT | runtime | nie |
| @esbuild/aix-ppc64 | 0.28.2 | MIT | dev | nie |
| @esbuild/android-arm | 0.28.2 | MIT | dev | nie |
| @esbuild/android-arm64 | 0.28.2 | MIT | dev | nie |
| @esbuild/android-x64 | 0.28.2 | MIT | dev | nie |
| @esbuild/darwin-arm64 | 0.28.2 | MIT | dev | nie |
| @esbuild/darwin-x64 | 0.28.2 | MIT | dev | nie |
| @esbuild/freebsd-arm64 | 0.28.2 | MIT | dev | nie |
| @esbuild/freebsd-x64 | 0.28.2 | MIT | dev | nie |
| @esbuild/linux-arm | 0.28.2 | MIT | dev | nie |
| @esbuild/linux-arm64 | 0.28.2 | MIT | dev | nie |
| @esbuild/linux-ia32 | 0.28.2 | MIT | dev | nie |
| @esbuild/linux-loong64 | 0.28.2 | MIT | dev | nie |
| @esbuild/linux-mips64el | 0.28.2 | MIT | dev | nie |
| @esbuild/linux-ppc64 | 0.28.2 | MIT | dev | nie |
| @esbuild/linux-riscv64 | 0.28.2 | MIT | dev | nie |
| @esbuild/linux-s390x | 0.28.2 | MIT | dev | nie |
| @esbuild/linux-x64 | 0.28.2 | MIT | dev | nie |
| @esbuild/netbsd-arm64 | 0.28.2 | MIT | dev | nie |
| @esbuild/netbsd-x64 | 0.28.2 | MIT | dev | nie |
| @esbuild/openbsd-arm64 | 0.28.2 | MIT | dev | nie |
| @esbuild/openbsd-x64 | 0.28.2 | MIT | dev | nie |
| @esbuild/openharmony-arm64 | 0.28.2 | MIT | dev | nie |
| @esbuild/sunos-x64 | 0.28.2 | MIT | dev | nie |
| @esbuild/win32-arm64 | 0.28.2 | MIT | dev | nie |
| @esbuild/win32-ia32 | 0.28.2 | MIT | dev | nie |
| @esbuild/win32-x64 | 0.28.2 | MIT | dev | nie |
| @img/colour | 1.1.0 | MIT | runtime | nie |
| @img/sharp-darwin-arm64 | 0.35.5 | Apache-2.0 | dev | nie |
| @img/sharp-darwin-arm64 | 0.35.6 | Apache-2.0 | runtime | nie |
| @img/sharp-darwin-x64 | 0.35.5 | Apache-2.0 | dev | nie |
| @img/sharp-darwin-x64 | 0.35.6 | Apache-2.0 | runtime | nie |
| @img/sharp-freebsd-wasm32 | 0.35.5 | Apache-2.0 | dev | nie |
| @img/sharp-freebsd-wasm32 | 0.35.6 | Apache-2.0 | runtime | nie |
| @img/sharp-libvips-darwin-arm64 | 1.3.4 | LGPL-3.0-or-later | dev | nie |
| @img/sharp-libvips-darwin-arm64 | 1.3.5 | LGPL-3.0-or-later | runtime | nie |
| @img/sharp-libvips-darwin-x64 | 1.3.4 | LGPL-3.0-or-later | dev | nie |
| @img/sharp-libvips-darwin-x64 | 1.3.5 | LGPL-3.0-or-later | runtime | nie |
| @img/sharp-libvips-linux-arm | 1.3.4 | LGPL-3.0-or-later | dev | nie |
| @img/sharp-libvips-linux-arm | 1.3.5 | LGPL-3.0-or-later | runtime | nie |
| @img/sharp-libvips-linux-arm64 | 1.3.4 | LGPL-3.0-or-later | dev | nie |
| @img/sharp-libvips-linux-arm64 | 1.3.5 | LGPL-3.0-or-later | runtime | nie |
| @img/sharp-libvips-linux-ppc64 | 1.3.4 | LGPL-3.0-or-later | dev | nie |
| @img/sharp-libvips-linux-ppc64 | 1.3.5 | LGPL-3.0-or-later | runtime | nie |
| @img/sharp-libvips-linux-riscv64 | 1.3.4 | LGPL-3.0-or-later | dev | nie |
| @img/sharp-libvips-linux-riscv64 | 1.3.5 | LGPL-3.0-or-later | runtime | nie |
| @img/sharp-libvips-linux-s390x | 1.3.4 | LGPL-3.0-or-later | dev | nie |
| @img/sharp-libvips-linux-s390x | 1.3.5 | LGPL-3.0-or-later | runtime | nie |
| @img/sharp-libvips-linux-x64 | 1.3.4 | LGPL-3.0-or-later | dev | nie |
| @img/sharp-libvips-linux-x64 | 1.3.5 | LGPL-3.0-or-later | runtime | nie |
| @img/sharp-libvips-linuxmusl-arm64 | 1.3.4 | LGPL-3.0-or-later | dev | nie |
| @img/sharp-libvips-linuxmusl-arm64 | 1.3.5 | LGPL-3.0-or-later | runtime | nie |
| @img/sharp-libvips-linuxmusl-x64 | 1.3.4 | LGPL-3.0-or-later | dev | nie |
| @img/sharp-libvips-linuxmusl-x64 | 1.3.5 | LGPL-3.0-or-later | runtime | nie |
| @img/sharp-linux-arm | 0.35.5 | Apache-2.0 | dev | nie |
| @img/sharp-linux-arm | 0.35.6 | Apache-2.0 | runtime | nie |
| @img/sharp-linux-arm64 | 0.35.5 | Apache-2.0 | dev | nie |
| @img/sharp-linux-arm64 | 0.35.6 | Apache-2.0 | runtime | nie |
| @img/sharp-linux-ppc64 | 0.35.5 | Apache-2.0 | dev | nie |
| @img/sharp-linux-ppc64 | 0.35.6 | Apache-2.0 | runtime | nie |
| @img/sharp-linux-riscv64 | 0.35.5 | Apache-2.0 | dev | nie |
| @img/sharp-linux-riscv64 | 0.35.6 | Apache-2.0 | runtime | nie |
| @img/sharp-linux-s390x | 0.35.5 | Apache-2.0 | dev | nie |
| @img/sharp-linux-s390x | 0.35.6 | Apache-2.0 | runtime | nie |
| @img/sharp-linux-x64 | 0.35.5 | Apache-2.0 | dev | nie |
| @img/sharp-linux-x64 | 0.35.6 | Apache-2.0 | runtime | nie |
| @img/sharp-linuxmusl-arm64 | 0.35.5 | Apache-2.0 | dev | nie |
| @img/sharp-linuxmusl-arm64 | 0.35.6 | Apache-2.0 | runtime | nie |
| @img/sharp-linuxmusl-x64 | 0.35.5 | Apache-2.0 | dev | nie |
| @img/sharp-linuxmusl-x64 | 0.35.6 | Apache-2.0 | runtime | nie |
| @img/sharp-wasm32 | 0.35.5 | Apache-2.0 AND LGPL-3.0-or-later AND MIT | dev | nie |
| @img/sharp-wasm32 | 0.35.6 | Apache-2.0 AND LGPL-3.0-or-later AND MIT | runtime | nie |
| @img/sharp-webcontainers-wasm32 | 0.35.5 | Apache-2.0 | dev | nie |
| @img/sharp-webcontainers-wasm32 | 0.35.6 | Apache-2.0 | runtime | nie |
| @img/sharp-win32-arm64 | 0.35.5 | Apache-2.0 AND LGPL-3.0-or-later | dev | nie |
| @img/sharp-win32-arm64 | 0.35.6 | Apache-2.0 AND LGPL-3.0-or-later | runtime | nie |
| @img/sharp-win32-ia32 | 0.35.5 | Apache-2.0 AND LGPL-3.0-or-later | dev | nie |
| @img/sharp-win32-ia32 | 0.35.6 | Apache-2.0 AND LGPL-3.0-or-later | runtime | nie |
| @img/sharp-win32-x64 | 0.35.5 | Apache-2.0 AND LGPL-3.0-or-later | dev | nie |
| @img/sharp-win32-x64 | 0.35.6 | Apache-2.0 AND LGPL-3.0-or-later | runtime | nie |
| @isaacs/nonrecursive-glob-match | 1.1.0 | BlueOak-1.0.0 | dev | nie |
| @jridgewell/gen-mapping | 0.3.13 | MIT | dev | nie |
| @jridgewell/resolve-uri | 3.1.3 | MIT | dev | nie |
| @jridgewell/source-map | 0.3.11 | MIT | dev | nie |
| @jridgewell/sourcemap-codec | 1.6.0 | MIT | dev | nie |
| @jridgewell/trace-mapping | 0.3.31 | MIT | dev | nie |
| @jridgewell/trace-mapping | 0.3.9 | MIT | dev | nie |
| @next/env | 15.5.29 | MIT | runtime | nie |
| @next/swc-darwin-arm64 | 15.5.29 | MIT | runtime | nie |
| @next/swc-darwin-x64 | 15.5.29 | MIT | runtime | nie |
| @next/swc-linux-arm64-gnu | 15.5.29 | MIT | runtime | nie |
| @next/swc-linux-arm64-musl | 15.5.29 | MIT | runtime | nie |
| @next/swc-linux-x64-gnu | 15.5.29 | MIT | runtime | nie |
| @next/swc-linux-x64-musl | 15.5.29 | MIT | runtime | nie |
| @next/swc-win32-arm64-msvc | 15.5.29 | MIT | runtime | nie |
| @next/swc-win32-x64-msvc | 15.5.29 | MIT | runtime | nie |
| @node-minify/core | 10.5.0 | MIT | dev | nie |
| @node-minify/terser | 10.5.0 | MIT | dev | nie |
| @node-minify/utils | 10.5.0 | MIT | dev | nie |
| @nodelib/fs.scandir | 2.1.5 | MIT | dev | nie |
| @nodelib/fs.stat | 2.0.5 | MIT | dev | nie |
| @nodelib/fs.walk | 1.2.8 | MIT | dev | nie |
| @opennextjs/aws | 4.3.0 | MIT | dev | nie |
| @opennextjs/cloudflare | 1.21.0 | MIT | dev | tak |
| @poppinss/colors | 4.1.6 | MIT | dev | nie |
| @poppinss/dumper | 0.6.5 | MIT | dev | nie |
| @poppinss/exception | 1.2.3 | MIT | dev | nie |
| @sindresorhus/is | 7.2.0 | MIT | dev | nie |
| @smithy/config-resolver | 4.7.2 | Apache-2.0 | dev | nie |
| @smithy/core | 3.43.0 | Apache-2.0 | dev | nie |
| @smithy/credential-provider-imds | 4.6.0 | Apache-2.0 | dev | nie |
| @smithy/eventstream-serde-browser | 4.5.2 | Apache-2.0 | dev | nie |
| @smithy/eventstream-serde-config-resolver | 4.6.2 | Apache-2.0 | dev | nie |
| @smithy/eventstream-serde-node | 4.5.2 | Apache-2.0 | dev | nie |
| @smithy/fetch-http-handler | 5.8.1 | Apache-2.0 | dev | nie |
| @smithy/hash-blob-browser | 4.5.2 | Apache-2.0 | dev | nie |
| @smithy/hash-node | 4.5.2 | Apache-2.0 | dev | nie |
| @smithy/hash-stream-node | 4.5.2 | Apache-2.0 | dev | nie |
| @smithy/invalid-dependency | 4.5.2 | Apache-2.0 | dev | nie |
| @smithy/is-array-buffer | 2.2.0 | Apache-2.0 | dev | nie |
| @smithy/md5-js | 4.5.2 | Apache-2.0 | dev | nie |
| @smithy/middleware-content-length | 4.5.2 | Apache-2.0 | dev | nie |
| @smithy/middleware-endpoint | 4.7.2 | Apache-2.0 | dev | nie |
| @smithy/middleware-retry | 4.8.2 | Apache-2.0 | dev | nie |
| @smithy/middleware-serde | 4.5.2 | Apache-2.0 | dev | nie |
| @smithy/middleware-stack | 4.5.2 | Apache-2.0 | dev | nie |
| @smithy/node-config-provider | 4.6.2 | Apache-2.0 | dev | nie |
| @smithy/node-http-handler | 4.14.2 | Apache-2.0 | dev | nie |
| @smithy/protocol-http | 5.6.2 | Apache-2.0 | dev | nie |
| @smithy/signature-v4 | 5.7.6 | Apache-2.0 | dev | nie |
| @smithy/smithy-client | 4.15.2 | Apache-2.0 | dev | nie |
| @smithy/types | 4.21.0 | Apache-2.0 | dev | nie |
| @smithy/url-parser | 4.5.2 | Apache-2.0 | dev | nie |
| @smithy/util-base64 | 4.6.2 | Apache-2.0 | dev | nie |
| @smithy/util-body-length-browser | 4.5.2 | Apache-2.0 | dev | nie |
| @smithy/util-body-length-node | 4.5.2 | Apache-2.0 | dev | nie |
| @smithy/util-buffer-from | 2.2.0 | Apache-2.0 | dev | nie |
| @smithy/util-defaults-mode-browser | 4.6.2 | Apache-2.0 | dev | nie |
| @smithy/util-defaults-mode-node | 4.5.2 | Apache-2.0 | dev | nie |
| @smithy/util-endpoints | 3.7.2 | Apache-2.0 | dev | nie |
| @smithy/util-middleware | 4.5.2 | Apache-2.0 | dev | nie |
| @smithy/util-retry | 4.6.2 | Apache-2.0 | dev | nie |
| @smithy/util-stream | 4.8.2 | Apache-2.0 | dev | nie |
| @smithy/util-utf8 | 2.3.0 | Apache-2.0 | dev | nie |
| @smithy/util-utf8 | 2.3.0 | Apache-2.0 | dev | nie |
| @smithy/util-utf8 | 2.3.0 | Apache-2.0 | dev | nie |
| @smithy/util-utf8 | 4.5.2 | Apache-2.0 | dev | nie |
| @smithy/util-waiter | 4.6.2 | Apache-2.0 | dev | nie |
| @speed-highlight/core | 1.2.24 | CC0-1.0 | dev | nie |
| @swc/helpers | 0.5.15 | Apache-2.0 | runtime | nie |
| @tsconfig/node18 | 18.2.8 | MIT | dev | nie |
| @types/node | 18.19.130 | MIT | dev | tak |
| @types/node | 22.20.8 | MIT | dev | tak |
| @types/node-fetch | 2.6.13 | MIT | dev | nie |
| @types/nodemailer | 8.0.2 | MIT | dev | tak |
| @types/pg | 8.23.1 | MIT | dev | tak |
| @types/qrcode | 1.5.6 | MIT | dev | tak |
| @types/react | 19.3.3 | MIT | dev | tak |
| @types/react-dom | 19.3.0 | MIT | dev | tak |
| @types/ws | 8.5.10 | MIT | dev | nie |
| @types/yargs | 17.0.24 | MIT | dev | nie |
| @types/yargs-parser | 21.0.3 | MIT | dev | nie |
| abort-controller | 3.0.0 | MIT | dev | nie |
| accepts | 2.0.0 | MIT | dev | nie |
| acorn | 8.19.2 | MIT | dev | nie |
| agentkeepalive | 4.6.0 | MIT | dev | nie |
| ansi-colors | 4.1.3 | MIT | dev | nie |
| ansi-regex | 5.0.1 | MIT | runtime | nie |
| ansi-regex | 6.6.0 | MIT | dev | nie |
| ansi-styles | 4.3.0 | MIT | runtime | nie |
| ansi-styles | 6.2.3 | MIT | dev | nie |
| array-timsort | 1.0.3 | MIT | dev | nie |
| asynckit | 0.4.0 | MIT | dev | nie |
| aws4fetch | 1.0.20 | MIT | dev | nie |
| balanced-match | 4.0.4 | MIT | dev | nie |
| body-parser | 2.4.0 | MIT | dev | nie |
| bowser | 2.15.1 | MIT | dev | nie |
| brace-expansion | 5.1.4 | MIT | dev | nie |
| braces | 3.0.3 | MIT | dev | nie |
| buffer-from | 1.1.2 | MIT | dev | nie |
| bytes | 3.1.2 | MIT | dev | nie |
| call-bind-apply-helpers | 1.0.2 | MIT | dev | nie |
| call-bound | 1.0.4 | MIT | dev | nie |
| camelcase | 5.3.1 | MIT | runtime | nie |
| caniuse-lite | 1.0.30001833 | CC-BY-4.0 | runtime | nie |
| chalk | 5.3.0 | MIT | dev | nie |
| chalk | 5.6.2 | MIT | dev | nie |
| ci-info | 4.5.0 | MIT | dev | nie |
| client-only | 0.0.1 | MIT | runtime | nie |
| cliui | 6.0.0 | ISC | runtime | nie |
| cliui | 9.0.1 | ISC | dev | nie |
| cloudflare | 5.2.0 | Apache-2.0 | dev | nie |
| color-convert | 2.0.1 | MIT | runtime | nie |
| color-name | 1.1.4 | MIT | runtime | nie |
| combined-stream | 1.0.8 | MIT | dev | nie |
| commander | 2.20.3 | MIT | dev | nie |
| comment-json | 4.6.2 | MIT | dev | nie |
| content-disposition | 2.0.1 | MIT | dev | nie |
| content-type | 2.1.0 | MIT | dev | nie |
| cookie | 0.7.2 | MIT | dev | nie |
| cookie | 1.1.1 | MIT | dev | nie |
| cookie-signature | 1.2.2 | MIT | dev | nie |
| csstype | 3.2.4 | MIT | dev | nie |
| debug | 4.4.3 | MIT | dev | nie |
| decamelize | 1.2.0 | MIT | runtime | nie |
| delayed-stream | 1.0.0 | MIT | dev | nie |
| depd | 2.0.0 | MIT | dev | nie |
| detect-libc | 2.1.2 | Apache-2.0 | runtime | nie |
| devtools-protocol | 0.0.1182435 | BSD-3-Clause | dev | nie |
| dijkstrajs | 1.0.3 | MIT | runtime | nie |
| dotenv | 16.3.1 | BSD-2-Clause | dev | nie |
| dunder-proto | 1.0.1 | MIT | dev | nie |
| duplexer | 0.1.2 | MIT | dev | nie |
| ee-first | 1.1.1 | MIT | dev | nie |
| emoji-regex | 10.6.0 | MIT | dev | nie |
| emoji-regex | 8.0.0 | MIT | runtime | nie |
| encodeurl | 2.0.3 | MIT | dev | nie |
| enquirer | 2.4.1 | MIT | dev | nie |
| error-stack-parser-es | 1.0.5 | MIT | dev | nie |
| es-define-property | 1.0.1 | MIT | dev | nie |
| es-errors | 1.3.0 | MIT | dev | nie |
| es-object-atoms | 1.1.2 | MIT | dev | nie |
| es-set-tostringtag | 2.1.0 | MIT | dev | nie |
| esbuild | 0.28.2 | MIT | dev | nie |
| escalade | 3.2.0 | MIT | dev | nie |
| escape-html | 1.0.3 | MIT | dev | nie |
| esprima | 4.0.1 | BSD-2-Clause | dev | nie |
| etag | 1.8.1 | MIT | dev | nie |
| event-target-shim | 5.0.1 | MIT | dev | nie |
| express | 5.3.0 | MIT | dev | nie |
| fast-glob | 3.3.3 | MIT | dev | nie |
| fastq | 1.20.5 | ISC | dev | nie |
| fill-range | 7.1.1 | MIT | dev | nie |
| finalhandler | 2.1.1 | MIT | dev | nie |
| find-up | 4.1.0 | MIT | runtime | nie |
| form-data | 4.0.7 | MIT | dev | nie |
| form-data-encoder | 1.7.2 | MIT | dev | nie |
| formdata-node | 4.4.1 | MIT | dev | nie |
| forwarded | 0.2.0 | MIT | dev | nie |
| fresh | 2.0.0 | MIT | dev | nie |
| fsevents | 2.3.3 | MIT | dev | nie |
| function-bind | 1.1.2 | MIT | dev | nie |
| get-caller-file | 2.0.5 | ISC | runtime | nie |
| get-east-asian-width | 1.7.0 | MIT | dev | nie |
| get-intrinsic | 1.3.0 | MIT | dev | nie |
| get-proto | 1.0.1 | MIT | dev | nie |
| glob | 14.0.9 | BlueOak-1.0.0 | dev | nie |
| glob-parent | 5.1.2 | ISC | dev | nie |
| gopd | 1.2.0 | MIT | dev | nie |
| gzip-size | 7.0.0 | MIT | dev | nie |
| has-symbols | 1.1.0 | MIT | dev | nie |
| has-tostringtag | 1.0.2 | MIT | dev | nie |
| hasown | 2.0.4 | MIT | dev | nie |
| http-errors | 2.0.1 | MIT | dev | nie |
| humanize-ms | 1.2.1 | MIT | dev | nie |
| iconv-lite | 0.7.3 | MIT | dev | nie |
| imurmurhash | 0.1.4 | MIT | dev | nie |
| inherits | 2.0.4 | ISC | dev | nie |
| ipaddr.js | 1.9.1 | MIT | dev | nie |
| is-extglob | 2.1.1 | MIT | dev | nie |
| is-fullwidth-code-point | 3.0.0 | MIT | runtime | nie |
| is-glob | 4.0.3 | MIT | dev | nie |
| is-number | 7.0.0 | MIT | dev | nie |
| is-promise | 4.0.0 | MIT | dev | nie |
| kleur | 4.1.5 | MIT | dev | nie |
| locate-path | 5.0.0 | MIT | runtime | nie |
| lru-cache | 11.6.0 | BlueOak-1.0.0 | dev | nie |
| math-intrinsics | 1.1.0 | MIT | dev | nie |
| media-typer | 1.1.1 | MIT | dev | nie |
| merge-descriptors | 2.0.0 | MIT | dev | nie |
| merge2 | 1.4.1 | MIT | dev | nie |
| micromatch | 4.0.8 | MIT | dev | nie |
| mime-db | 1.52.0 | MIT | dev | nie |
| mime-db | 1.54.0 | MIT | dev | nie |
| mime-types | 2.1.35 | MIT | dev | nie |
| mime-types | 3.0.2 | MIT | dev | nie |
| miniflare | 5.20261208.1 | MIT | dev | nie |
| minimatch | 11.0.13 | BlueOak-1.0.0 | dev | nie |
| minipass | 7.1.3 | BlueOak-1.0.0 | dev | nie |
| mnemonist | 0.38.3 | MIT | dev | nie |
| ms | 2.1.3 | MIT | dev | nie |
| nanoid | 3.3.20 | MIT | runtime | nie |
| negotiator | 1.1.0 | MIT | dev | nie |
| next | 15.5.29 | MIT | runtime | tak |
| node-domexception | 1.0.0 | MIT | dev | nie |
| node-fetch | 2.7.0 | MIT | dev | nie |
| nodemailer | 10.6.6 | MIT-0 | runtime | tak |
| object-inspect | 1.14.0 | MIT | dev | nie |
| obliterator | 1.6.1 | MIT | dev | nie |
| on-finished | 2.4.2 | MIT | dev | nie |
| once | 1.4.0 | ISC | dev | nie |
| p-limit | 2.3.0 | MIT | runtime | nie |
| p-locate | 4.1.0 | MIT | runtime | nie |
| p-try | 2.2.0 | MIT | runtime | nie |
| parseurl | 1.3.3 | MIT | dev | nie |
| path-exists | 4.0.0 | MIT | runtime | nie |
| path-scurry | 3.0.3 | BlueOak-1.0.0 | dev | nie |
| path-to-regexp | 6.3.0 | MIT | dev | nie |
| path-to-regexp | 8.4.2 | MIT | dev | nie |
| pathe | 2.0.3 | MIT | dev | nie |
| pg | 8.23.1 | MIT | runtime | tak |
| pg-cloudflare | 1.4.1 | MIT | runtime | nie |
| pg-connection-string | 2.14.1 | MIT | runtime | nie |
| pg-int8 | 1.0.1 | ISC | runtime | nie |
| pg-pool | 3.14.0 | MIT | runtime | nie |
| pg-protocol | 1.16.1 | MIT | runtime | nie |
| pg-types | 2.2.0 | MIT | runtime | nie |
| pgpass | 1.0.5 | MIT | runtime | nie |
| picocolors | 1.1.1 | ISC | runtime | nie |
| picomatch | 2.3.2 | MIT | dev | nie |
| pngjs | 5.0.0 | MIT | runtime | nie |
| postcss | 8.4.31 | MIT | runtime | nie |
| postgres-array | 2.0.0 | MIT | runtime | nie |
| postgres-bytea | 1.0.1 | MIT | runtime | nie |
| postgres-date | 1.0.7 | MIT | runtime | nie |
| postgres-interval | 1.2.0 | MIT | runtime | nie |
| proxy-addr | 2.0.8 | MIT | dev | nie |
| qrcode | 1.5.4 | MIT | runtime | tak |
| qs | 6.17.2 | BSD-3-Clause | dev | nie |
| queue-microtask | 1.2.3 | MIT | dev | nie |
| range-parser | 1.3.0 | MIT | dev | nie |
| raw-body | 3.0.2 | MIT | dev | nie |
| react | 19.3.1 | MIT | runtime | tak |
| react-dom | 19.3.1 | MIT | runtime | tak |
| require-directory | 2.1.1 | MIT | runtime | nie |
| require-main-filename | 2.0.0 | ISC | runtime | nie |
| resolve.exports | 2.0.4 | MIT | dev | nie |
| reusify | 1.1.0 | MIT | dev | nie |
| router | 2.3.0 | MIT | dev | nie |
| run-parallel | 1.2.0 | MIT | dev | nie |
| safer-buffer | 2.1.2 | MIT | dev | nie |
| scheduler | 0.28.0 | MIT | runtime | nie |
| semver | 7.8.6 | ISC | runtime | nie |
| send | 1.2.1 | MIT | dev | nie |
| serve-static | 2.2.1 | MIT | dev | nie |
| set-blocking | 2.0.0 | ISC | runtime | nie |
| setprototypeof | 1.2.0 | ISC | dev | nie |
| sharp | 0.35.5 | Apache-2.0 | dev | nie |
| sharp | 0.35.6 | Apache-2.0 | runtime | nie |
| side-channel | 1.1.1 | MIT | dev | nie |
| side-channel-list | 1.0.1 | MIT | dev | nie |
| side-channel-map | 1.0.1 | MIT | dev | nie |
| side-channel-weakmap | 1.0.2 | MIT | dev | nie |
| signal-exit | 4.1.0 | ISC | dev | nie |
| source-map | 0.6.1 | BSD-3-Clause | dev | nie |
| source-map-js | 1.3.0 | BSD-3-Clause | runtime | nie |
| source-map-support | 0.5.21 | MIT | dev | nie |
| split2 | 4.2.0 | ISC | runtime | nie |
| statuses | 2.0.2 | MIT | dev | nie |
| string-width | 4.2.3 | MIT | runtime | nie |
| string-width | 7.2.0 | MIT | dev | nie |
| string-width | 7.2.0 | MIT | dev | nie |
| string-width | 8.3.0 | MIT | dev | nie |
| strip-ansi | 6.0.1 | MIT | runtime | nie |
| strip-ansi | 7.2.0 | MIT | dev | nie |
| styled-jsx | 5.1.6 | MIT | runtime | nie |
| supports-color | 10.2.2 | MIT | dev | nie |
| terser | 5.46.0 | BSD-2-Clause | dev | nie |
| to-regex-range | 5.0.1 | MIT | dev | nie |
| toidentifier | 1.0.1 | MIT | dev | nie |
| tr46 | 0.0.3 | MIT | dev | nie |
| ts-tqdm | 0.8.6 | MIT | dev | nie |
| tslib | 2.9.1 | 0BSD | runtime | nie |
| type-is | 2.1.0 | MIT | dev | nie |
| typescript | 5.9.3 | Apache-2.0 | dev | tak |
| undici | 6.29.2 | MIT | dev | nie |
| undici | 8.13.1 | MIT | dev | nie |
| undici | 8.13.1 | MIT | dev | nie |
| undici | 8.13.1 | MIT | dev | nie |
| undici-types | 5.26.5 | MIT | dev | nie |
| undici-types | 6.21.0 | MIT | dev | nie |
| unenv | 2.0.0-rc.24 | MIT | dev | nie |
| unpdf | 3.1.0 | MIT | runtime | tak |
| unpipe | 1.0.0 | MIT | dev | nie |
| urlpattern-polyfill | 10.1.0 | MIT | dev | nie |
| vary | 1.1.2 | MIT | dev | nie |
| web-streams-polyfill | 4.0.0-beta.3 | MIT | dev | nie |
| webidl-conversions | 3.0.1 | BSD-2-Clause | dev | nie |
| whatwg-url | 5.0.0 | MIT | dev | nie |
| which-module | 2.0.1 | ISC | runtime | nie |
| workerd | 1.20261208.1 | Apache-2.0 | dev | nie |
| wrangler | 4.173.1 | MIT OR Apache-2.0 | dev | tak |
| wrap-ansi | 6.2.0 | MIT | runtime | nie |
| wrap-ansi | 9.0.2 | MIT | dev | nie |
| wrappy | 1.0.2 | ISC | dev | nie |
| write-file-atomic | 5.0.1 | ISC | dev | nie |
| ws | 8.23.1 | MIT | dev | nie |
| xtend | 4.0.2 | MIT | runtime | nie |
| y18n | 4.0.3 | ISC | runtime | nie |
| y18n | 5.0.8 | ISC | dev | nie |
| yaml | 2.9.1 | ISC | dev | nie |
| yargs | 15.4.1 | MIT | runtime | nie |
| yargs | 18.2.1 | MIT | dev | nie |
| yargs-parser | 18.1.3 | ISC | runtime | nie |
| yargs-parser | 22.0.0 | ISC | dev | nie |
| yocto-spinner | 1.2.2 | MIT | dev | nie |
| yoctocolors | 2.2.0 | MIT | dev | nie |
| youch | 4.1.0-beta.10 | MIT | dev | nie |
| youch-core | 0.3.3 | MIT | dev | nie |
| zod | 4.6.6 | MIT | dev | nie |
