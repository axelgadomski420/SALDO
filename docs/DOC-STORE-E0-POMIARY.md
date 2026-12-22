# MAGAZYN TREŚCI — E0: pomiary-bramka (2026-12-22)

Pomiar wykonany skryptem `scripts/doc-store-e0.mjs` (jedna implementacja
chunkingu z `src/domain/docStore.ts` — te same funkcje, które używa E1).
Bramka z planu (MAGAZYN-w-SALDO-plan.md, etap E0): **kompresja ≥ 2,5×
i deduplikacja ≥ 20% na próbce**. Werdykt bramki wydaje CORE jako sędzia
(werdykty dosłownie w PROGRESS.md przyrostu).

## Korpus (uczciwie: co jest prawdziwe, a co symulowane)

SALDO nie ma jeszcze dokumentów płacących klientów, więc próbka to:

| Korpus | Zawartość | Charakter |
|---|---|---|
| M | 6 prawdziwych treści kanonicznych z analizy konwertera (KC 556 KB, DzU 209 KB, raport audytu 64 KB, audyt-fixture 62 KB, instrukcja SALDO 25 KB, wyciąg CSV 2,6 KB) | prawdziwy, ale same dokumenty unikalne |
| F | 30 faktur XML sprzedażowych jednego wystawcy do 5 nabywców | syntetyczne (generator deterministyczny w skrypcie) |
| F2 | 30 faktur kosztowych cyklicznych: ten sam dostawca → ta sama organizacja, te same pozycje, zmienne tylko numer/okres/kwoty ±10% | syntetyczne |
| U | 6 „umów": instrukcja SALDO jako szablon + 5 klonów z edycjami danych klienta | symulowane na prawdziwym dokumencie |
| RAZEM | M+F+F2+U = 72 dokumenty, 1 130 668 B — symulacja jednej organizacji | mieszany |

## Wyniki

### Kompresja unikalnych kawałków (korpus RAZEM), zstd poziom domyślny

| Metoda | Surowe | zstd bez słownika | zstd + słownik korpusowy (112 640 B) |
|---|---:|---:|---:|
| FastCDC (512/2048/8192) | 989 644 B | 2,19× | **3,81×** |
| Sekcje konwertera | 989 327 B | 1,38× | **2,78×** |

Bramka kompresji ≥ 2,5×: **przechodzą obie metody**, FastCDC z zapasem.
Słownik jest konieczny w obu wariantach (bez niego sekcje nie przechodzą).

### Deduplikacja wewnątrz organizacji (udział bajtów zaoszczędzonych)

| Korpus | FastCDC | Sekcje |
|---|---:|---:|
| M (prawdziwy, dokumenty unikalne) | 0,0% | 0,0% |
| F (faktury sprzedażowe, syntetyczne) | 9,0% | 0,0% |
| F2 (faktury cykliczne, syntetyczne) | 5,5% | 0,0% |
| U (umowy z szablonu, symulowane) | **74,8%** | **77,9%** |
| RAZEM | **12,5%** | **12,5%** |

Bramka dedup ≥ 20%: **na próbce RAZEM nie przechodzi** (12,5%). Przechodzi
z wielkim zapasem wyłącznie w rodzinie dokumentów szablonowych (U).
Przyczyny zmierzone, nie zgadywane:

1. Korpus M to w 68% bajtów dwa wielkie akty prawne (KC + DzU) — dokumenty
   z definicji unikalne; w prawdziwej organizacji to strefa wspólna
   operatora, nie dokumenty klienta.
2. Faktury XML mają ~1,2 KB, czyli mniej niż 2,5× minimalny kawałek CDC —
   zmienne pola (numer, daty, kwoty) są w każdym kawałku, więc prawie
   każdy kawałek jest „nowy". Dla małych dokumentów dedup kawałkowy jest
   strukturalnie słaby; tam pracuje dedup całych plików, który SALDO
   już ma (`UNIQUE(organization_id, sha256)`).
3. Dedup kawałkowy zarabia tam, gdzie plan go lokował: dokumenty większe
   od kilku KB z rodzin szablonowych i wersje (delty niżej).

### Koszt wersji-delta (nowe kawałki jako % całej wersji v2)

| Dokument | FastCDC lokalna | FastCDC rozproszona | Sekcje lokalna | Sekcje rozproszona |
|---|---:|---:|---:|---:|
| KC (556 KB) | 12,2% | 84,2% | 10,4% | 16,6% |
| Raport audytu (64 KB) | 17,8% | 78,7% | 14,0% | 63,2% |
| Instrukcja (25 KB) | 11,5% | 58,9% | 11,2% | 26,2% |

Edycja „lokalna" = jeden spójny region ~10% dokumentu (aneks, korekta
rozdziału — typowa edycja umowy). Edycja „rozproszona" = stres: korekta
co 10. akapitu w całym dokumencie. Wnioski:

- przy edycjach lokalnych obie metody trzymają deltę w 10–18% wersji
  (plan zakładał ~10% — liczby bronią się);
- przy edycjach rozproszonych FastCDC traci synchronizację granic
  na długo (delta 59–84%), sekcje lokalizują uszkodzenie w sekcji
  (17–63%) — sekcje są odporniejsze, bo granica sekcji nie zależy
  od treści sąsiadów;
- kontrolnie: pojedyncza mała edycja w środku KC daje FastCDC deltę
  0,5% — mechanizm CDC działa, stres powyżej to kwestia gęstości edycji.

### Indeks i drobne kawałki

| Metoda | Kawałków (RAZEM) | Średni kawałek | Kawałków < 512 B |
|---|---:|---:|---:|
| FastCDC | 531 | 2 129 B | 12,6% |
| Sekcje | 3 106 | 364 B | 83,0% |

Przy narzucie indeksu ~72 B/kawałek (projekt, rozdz. 3.4) sekcje płacą
~224 KB indeksu wobec ~38 KB przy FastCDC na tej samej treści — przed
kompresją to 23% objętości unikalnej treści. Cięcie czysto sekcyjne
(KC: 1905 sekcji po ~290 B) jest za drobne jako samodzielna metoda.

## Podsumowanie bramki E0 (stan faktyczny do werdyktu CORE)

- Kompresja: **3,81× (FastCDC) / 2,78× (sekcje)** — bramka ≥ 2,5× spełniona.
- Dedup: **12,5% na próbce mieszanej — bramka ≥ 20% niespełniona**;
  74,8–77,9% w rodzinie szablonowej; ~0–9% na małych dokumentach XML
  i dokumentach unikalnych.
- Delty lokalne: 10–18% wersji — zgodne z modelem planu.
- Próbka nie zawiera prawdziwych dokumentów organizacji SALDO (nie
  istnieją jeszcze w systemie); liczby F/F2/U są syntetyczne/symulowane
  i tak oznaczone. E1 w trybie cienia na organizacji pilotażowej jest
  etapem, który zastępuje tę próbkę prawdziwymi dokumentami.
