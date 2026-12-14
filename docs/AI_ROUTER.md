# SALDO AI Router

Multi-LLM router Etapu I: jeden klient OpenAI-compatible, dynamiczny
katalog modeli OpenRouter, deterministyczny wybór najtańszego modelu
spełniającego wymagania zadania, twarda polityka danych, budżety
i księga użycia.

**Zasada nadrzędna:** router nie wykonuje obliczeń finansowych.
Księgowość i podatki liczy deterministyczny silnik SALDO; odpowiedź
modelu jest zawsze niezweryfikowaną propozycją (`verified: false`)
i wymaga weryfikacji deterministycznej, a dla decyzji wysokiego ryzyka
także Guardian.

## Research dostawców (zweryfikowano 2026-12-12)

| Dostawca | Base URL (OpenAI-compatible) | Auth | Usage | Uwagi |
| --- | --- | --- | --- | --- |
| OpenRouter | `https://openrouter.ai/api/v1` | Bearer | `usage.prompt_tokens/completion_tokens` | Publiczny katalog `GET /models` bez klucza; ceny jako stringi USD/token; modalności w `architecture.input_modalities/output_modalities`; modele darmowe z sufiksem `:free`; filtry ZDR/regionu w katalogu |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | Bearer (klucz Gemini) | `prompt_tokens/completion_tokens` | Warstwa OpenAI-compat (beta); free tier istnieje, ale treść free tier może być używana do ulepszania produktów Google — dlatego free nigdy nie dostaje danych poufnych |
| Groq | `https://api.groq.com/openai/v1` | Bearer | OpenAI-compat | Limity per model (RPM/RPD/TPM/TPD) na poziomie organizacji; dokładne limity konta w konsoli dostawcy |
| Mistral | `https://api.mistral.ai/v1` | Bearer | `prompt_tokens/completion_tokens/total_tokens` | Chat Completions z kompatybilnością OpenAI (preview); limity per workspace w konsoli |
| Cerebras | `https://api.cerebras.ai/v1` | Bearer | OpenAI-compat | Model ID z katalogu dostawcy; obraz wejściowy zależny od modelu |
| Cloudflare Workers AI | `https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1` | Bearer (API token) | OpenAI-compat | Wymaga account ID; modele `@cf/...` i third-party; ceny per model w dokumentacji Cloudflare, nie w jednym katalogu API |

Źródła: dokumentacje oficjalne dostawców — OpenRouter
(https://openrouter.ai/docs), Gemini API
(https://ai.google.dev/gemini-api/docs), Groq
(https://console.groq.com/docs), Mistral (https://docs.mistral.ai),
Cerebras (https://inference-docs.cerebras.ai), Cloudflare
(https://developers.cloudflare.com/workers-ai/). Kształt katalogu
OpenRouter zweryfikowano dodatkowo jednym publicznym pobraniem
`GET https://openrouter.ai/api/v1/models` (466 modeli, 2026-12-12).

Ceny bierzemy wyłącznie z katalogu API. Dla dostawców bez publicznego
katalogu cen w SALDO cena jest „nieznana” (`null`) — nie zgadujemy jej.
Limity darmowych tierów zmieniają się często; router ich nie zakłada,
tylko obsługuje 429 z `Retry-After`.

## Konfiguracja (env)

Klucze: `OPENROUTER_API_KEY`, `GEMINI_API_KEY`, `GROQ_API_KEY`,
`MISTRAL_API_KEY`, `CEREBRAS_API_KEY`,
`CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN`.
Brak klucza = dostawca niedostępny i jawnie oznaczony w statusie.

Modele dostawców innych niż OpenRouter deklaruje operator (nazwy modeli
znikają z katalogów, więc nie wpisujemy ich w kod):

```
AI_GEMINI_MODELS=model-id@1000000+vision,inny-model@32768
AI_GROQ_MODELS=model-id@131072
```

Format: `model-id[@kontekst][+vision]`. Bez deklaracji kontekst jest
konserwatywnie 8192 i tylko tekst.

Polityka danych **per model** (audyt F-02, migracja 0035):
`AI_DATA_POLICY_APPROVED_MODELS="openrouter:vendor/model=confidential-financial+internal;groq:model=internal"`
ustawia operator **po** weryfikacji DPA/ZDR dokładnego modelu
(podwykonawcy). Alternatywnie administrator platformy zapisuje
decyzję w rejestrze `ai_model_policy_approvals` przez
`POST /api/ai/policy` (wymagane odniesienie do DPA/ZDR; cofnięcie
przez DELETE zachowuje historię). Domyślnie allowlista jest pusta,
więc dane `confidential-financial` nie trafiają do żadnego modelu,
a modele darmowe nigdy nie są zatwierdzone. Stara zmienna
`AI_DATA_POLICY_APPROVED_PROVIDERS` (zatwierdzenie całego dostawcy,
np. OpenRoutera z setkami podwykonawców) **nie zatwierdza już nic**;
status AI pokazuje ją jako ignorowaną, żeby operator przeniósł
decyzje na dokładne modele. Zatwierdzenie klasy wyższej pokrywa
klasy niższe, nigdy odwrotnie.

Budżety: `AI_MONTHLY_BUDGET_MICRO_USD` (domyślnie 5 000 000 = $5),
`AI_PER_TASK_BUDGET_MICRO_USD` (domyślnie 500 000 = $0,50),
`unlimited` wyłącza limit; wiersz w `ai_budgets` nadpisuje env per
organizacja. `AI_ALLOW_UNKNOWN_PRICE=true` pozwala używać modeli
o nieznanej cenie mimo finite budżetu (domyślnie blokowane).

## Polityka wyboru i danych

Klasy zadań: `classification`, `extraction`, `reasoning`,
`document-vision` (wymaga modalności image), `legal-research`
i `high-risk-verification` (zawsze płatny model + zatwierdzona polityka).
Wrażliwość: `public`, `internal`, `confidential-financial`.

Twarde reguły w kodzie (`src/domain/ai.ts`):

- dane `confidential-financial` nigdy nie idą do modelu darmowego;
- dane `confidential-financial` idą tylko do dokładnego modelu
  `provider:model` zatwierdzonego dla tej klasy (allowlista per
  model, F-02); zatwierdzenie dostawcy jako całości nie istnieje;
- wybór jest deterministyczny: najniższy szacowany koszt, remisy
  rozstrzyga provider+modelId; fallback na kolejnych kandydatów (maks. 3);
- budżet sprawdzany przed wywołaniem; przekroczenie = 402 bez wywołania;
- treść promptów nie jest zapisywana — księga użycia (`ai_usage`) trzyma
  klasę zadania, wrażliwość, dostawcę/model, tokeny i koszt integer
  mikro-USD; cache odpowiedzi tylko dla niepoufnej klasyfikacji,
  per organizacja, klucz SHA-256.

Circuit breaker per dostawca (3 błędy → 60 s przerwy, potem próba
half-open) trzyma stan w pamięci procesu — ograniczenie fundamentu,
do przeniesienia do Redis w Etapie II.

## API

- `GET /api/ai/status?organizationId=` — dostawcy, katalog, budżet
  i zużycie miesiąca (bez organizationId: tylko konfiguracja serwera).
- `POST /api/ai/complete` — zadanie przez router; odpowiedź zawiera
  model, tokeny, koszt mikro-USD, `verified: false` i ostrzeżenie.
- `POST /api/ai/catalog/refresh` — odświeżenie snapshotu katalogu
  OpenRouter do `ai_models` (uprawnienie `ai:manage`).

Uprawnienia: `ai:use` (owner/admin/accountant/agent), `ai:manage`
(owner/admin). Granica tenanta jak wszędzie: obca organizacja = 404.

## Poza zakresem tego przyrostu

Streaming, embeddings, narzędzia/function calling, LiteLLM jako
opcjonalna brama wdrożeniowa (router SALDO realizuje tę rolę w aplikacji;
LiteLLM może stanąć przed dostawcami bez zmiany kontraktu), harmonogram
odświeżania katalogu, ewaluacja jakości modeli (Etap II).
