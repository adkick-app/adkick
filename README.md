<img src="site-src/logo.svg" width="96" alt="Logo AdKick">

# AdKick

**English:** free, open source add-on for Chrome, Edge and Firefox that blocks ads and trackers and makes pages load faster. It does not collect or send any data.
The interface, website and installer come in 24 languages and follow the language of your browser and system. **Install: [Chrome Web Store](https://chromewebstore.google.com/detail/adkick/gklchdagcngogaafopembnioiheleppg) · [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/adkick/) · https://adkick-app.github.io/adkick/en/** · Bug reports in English are welcome in Issues.

Darmowa, otwarta wtyczka do Chrome, Edge i Firefoksa: blokuje reklamy i elementy śledzące na stronach internetowych
oraz przyspiesza ich wczytywanie. Nie zbiera i nie wysyła żadnych danych. **Instalacja: [sklep Chrome](https://chromewebstore.google.com/detail/adkick/gklchdagcngogaafopembnioiheleppg), [sklep Mozilli](https://addons.mozilla.org/firefox/addon/adkick/) albo [strona projektu](https://adkick-app.github.io/adkick/).**

## Jak to działa
- `extension/` – kod wtyczki (Manifest V3).
- `build/` – budowa: pobiera listy filtrów, zamienia je na reguły przeglądarki (declarativeNetRequest),
  generuje scriptlety (uBlock Origin, AdGuard Scriptlets) i reguły proceduralne (AdGuard ExtendedCss), sprawdza wynik.
- `build/lists/custom.txt` – własne poprawki (składnia uBlock Origin).
- `.github/workflows/build.yml` (testy: `testy.yml`) – GitHub Actions co 6 godzin buduje wtyczkę z najnowszych list
  i publikuje ją na GitHub Pages (`latest.json`, zip dla Chrome, podpisany .xpi dla Firefoksa).
- `install/` – instalator i aktualizator dla Windows (Chrome/Edge): co 5 minut sprawdza, czy jest nowa wersja, i instaluje ją; wtyczka sama się przeładowuje.

## Języki
24 języki: okienko w języku przeglądarki, instalator w języku Windows, strona według języków przeglądarki; brak języka = angielski. Wszystkie teksty są w `build/jezyki/<kod>.txt`
(nowy język = nowy plik), szablon strony: `site-src/strona.html`. Brak tekstu zatrzymuje budowę (`build/guards.mjs`), a działanie sprawdza `node ci-test.mjs jezyk <wtyczka>`.

## Lokalnie
```
cd build
npm ci
node update.mjs --force      # wynik: ../dist/chrome i ../dist/firefox
```

## Firefox – podpis
Dodaj w repozytorium (Settings → Secrets and variables → Actions) sekrety `AMO_JWT_ISSUER` i `AMO_JWT_SECRET` (klucze API z addons.mozilla.org →
Developer Hub → Manage API Keys). Bez nich publikowana jest tylko wersja niepodpisana (do testów).

## Sklep Mozilli (Firefox na komputerze i Androidzie)
Każde udane wydanie idzie do sklepu samo, po osobnym komplecie testów Firefoksa (`.github/workflows/sklep.yml`); ręcznie: Actions → „Sklep Mozilli” → Run workflow. Logo, zrzuty i adres: `sklep-obrazy.yml`. Opis w sklepie: `build/podpis/sklep.json`.
Paczka źródeł dla recenzenta zawiera użyte listy; wynik da się odtworzyć bajt w bajt bez sieci – patrz `build/podpis/REVIEWERS.md`.

## Licencja
Całość: GPL-3.0 (wymagana przez użyte biblioteki uBlock Origin i AdGuard), własny kod AdKick: GPL-3.0-or-later. Bez jakiejkolwiek gwarancji.
Źródła każdego wydania: `adkick-zrodla.zip` na stronie projektu. Listy filtrów – patrz `NOTICE`
(tylko listy pozwalające na każde użycie; polskie strony obsługują własne reguły). Projekt niezależny, niepowiązany z właścicielami stron,
na których działa; nazwy i znaki towarowe należą do ich właścicieli.
