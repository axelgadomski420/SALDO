# Architektura SALDO

## Kształt systemu

Modularny monolit (Next.js + TypeScript) z wyraźnymi granicami modułów.
Usługi wydzielamy dopiero, gdy uzasadnia to skala lub bezpieczeństwo —
nie budujemy mikroserwisów na zapas.

Warstwy:

- **Interfejs** — PWA, mobile-first, pełny desktop; motyw jasny/ciemny
  i wysoki kontrast; polski i angielski od początku.
- **Rdzeń domenowy** (`src/domain`) — czyste, deterministyczne reguły:
  pieniądze w jednostkach minimalnych, podwójny zapis, role i uprawnienia,
  audyt z łańcuchem hashy. Bez zależności od frameworka, w pełni testowalny.
- **Moduły** (`src/modules`) — rejestr modułów z jawnym statusem
  (`foundation` tylko, gdy istnieje prawdziwy kod; inaczej `planned`).
- **Adaptery integracji** — KSeF 2.0, Open Banking (PSD2/PSD3), GUS REGON,
  biała lista VAT, VIES, NBP. Każdy adapter ma ekran podłączenia, jawne
  uprawnienia i obsługę błędów. Brak atrap.
- **Warstwa AI** — router modeli (LiteLLM/OpenRouter + bezpośrednie API),
  katalog modeli pobierany dynamicznie, limity kosztów na klienta i agenta,
  niezależna weryfikacja decyzji wysokiego ryzyka. LLM nie wykonuje
  krytycznych obliczeń finansowych.
- **Dane** — PostgreSQL (izolacja tenantów), Redis (kolejki/cache),
  Qdrant (wyszukiwanie wektorowe), object storage S3-compatible (dokumenty).

## Agenci (SALDO COLLECTIVE)

CEO, CFO, ACCOUNTANT, TAX, BANKING, SCOUT, LEGAL, FUTURE, STRATEGIST,
API ARCHITECT, RED TEAM, GUARDIAN, OPERATOR, LEARNING. Każdy ma zakres
odpowiedzialności, ograniczone uprawnienia, własne narzędzia, mierniki
skuteczności i historię decyzji. Agenci wymieniają **zweryfikowane
doświadczenia**, nie surowe opinie modelu.

## Wykonanie operacji (PCAFE)

Propozycja → dowody → symulacja → weryfikacja Guardian → kontrola uprawnień
→ ograniczony token wykonawczy → wykonanie → sprawdzenie rezultatu →
aktualizacja Digital Twin → zapis audytowy. Niejednoznaczny status płatności
zatrzymuje ponawianie do czasu uzgodnienia ze źródłem.

## Autonomia

Rutynowe, bezpieczne operacje wykonują się bez każdorazowego zatwierdzania
w ramach ważnego mandatu i limitów. Właściciel ma natychmiastowy dostęp do
zatrzymania agentów i płatności, cofnięcia mandatu i eksportu audytu.
System nigdy samodzielnie nie zaciąga kredytów ani nie obchodzi zabezpieczeń.
