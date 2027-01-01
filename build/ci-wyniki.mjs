// Spis kontrolny testów: czy równoległe części wykonały razem KOMPLET testów (żaden nie wypadł po cichu).
// Testy pomijają stronę, która akurat nie odpowiada – tutaj wychodzi to na jaw.
//   node ci-wyniki.mjs <katalog z logami> <chrome|firefox>
// Logi: <przeglądarka>-<część>-<powtórka>.txt. Chrome ma dwie powtórki: każdy test musi się odbyć choć w jednej
// (nieudany test w którejkolwiek i tak zatrzymuje publikację). Kod 1 = brakuje testu.
import fs from "node:fs";
import path from "node:path";

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const each = (pre, list) => list.map((x) => [`${pre} ${x}`, new RegExp("^" + pre + " +" + esc(x))]);
const FIRST = ["https://www.wp.pl/", "https://www.o2.pl/", "https://www.money.pl/", "https://www.pudelek.pl/"];
const YT = ["1440p", "4K", "4K słaby komputer z dekoderem 4K", "4K słaby komputer bez dekodera 4K", "zgłasza 480p", "film bez HD", "4K na łączu 15 Mb/s",
  "4K lekko gubi klatki", "4K mocno gubi klatki", "zatrzymanie w trakcie", "YouTube zmienia sam", "wybór w menu",
  "4K na ekranie Full HD, łącze nieznane", "4K na ekranie Full HD, 300 Mb/s", "mocny komputer: 4K na ekranie Full HD", "mocny komputer: nieznane łącze na ekranie Full HD", "mocny komputer: 40 Mb/s na ekranie Full HD", "dużo pamięci bez dekodera 4K", "Shorts 4K", "Shorts na łączu 15 Mb/s"];
// [nazwa, wzór, ile razy najmniej (domyślnie 1)]
const COMMON = [
  ["zestawy reguł włączone", /^zestawy: (\d+)\/\1 regex: [1-9]/],
  ["ręczne ukrywanie", /^ukrywanie ręczne: po przywróceniu 1111/],
  ["puste ramki po reklamach", /^puste ramki: OK/],
  ["linki bez pośrednika", /^linki bez pośrednika: OK/],
  ["kafle po napisie i pamięć stron", /^kafle po napisie i pamięć stron: OK/],
  ["raport z okienka", /^raport z okienka/],
  ["listy krajów wg języka", /^listy krajów: OK/],
  ["bezpieczne ukrywanie", /^bezpieczne ukrywanie: .* OK$/, 7],
  ["okno o adblocku na wp.pl", /^okno o adblocku https:\/\/www\.wp\.pl\//, 2],
  ["okno o adblocku na tv.wp.pl", /^okno o adblocku https:\/\/tv\.wp\.pl\//, 2],
  ["YouTube: jakość wg łącza", /^YouTube jakość: OK \(9\/9\)/],
  ["YouTube: telefon", /^YouTube telefon: OK/],
  ["YouTube: nie wycisza sam", /^YouTube nie wycisza sam: OK/],
  ["YouTube: głośność Shorts", /^YouTube głośność Shorts: OK/],
  ...YT.map((n) => ["YouTube: " + n, new RegExp("^YouTube jakość " + esc(n) + ": OK")]),
  ...each("pierwsza wizyta", FIRST),
  ...each("pierwsza wizyta \\(proces w tle śpi\\)", FIRST),
  ["artykuły na 11 portalach (najmniej 9)", /^artykuł https:\S+.*\{"h1"/, 9],
];
const LIST = {
  chrome: [...COMMON,
    ["języki", /^języki: OK/],
    ["ochrona przed oszustami", /^ochrona przed oszustami: OK/],
    ["karty otwarte przed wtyczką", /^karty otwarte przed wtyczką: OK/],
    ["wyłączniki z okienka", /^wyłączniki: OK/],
    ["blokowanie na onet.pl", /^https:\/\/www\.onet\.pl\/ \{.*"blocked":[1-9]/],
    ["blokowanie na interia.pl", /^https:\/\/www\.interia\.pl\/ \{.*"blocked":[1-9]/],
    ...each("płynność", ["https://www.wp.pl/", "https://www.onet.pl/", "https://www.dobreprogramy.pl/", "https://www.interia.pl/"]),
    ["wczytywanie przed kliknięciem", /^wczytywanie przed kliknięciem: OK/],
    ["koszt wtyczki na dużej stronie", /^koszt wtyczki na dużej stronie: OK/],
    ["okno cookies na zajętej stronie", /^okno cookies na zajętej stronie: OK/],
    ["szukanie okna zgód", /^szukanie okna zgód: OK/],
    ["koszt przy regułach po napisie", /^koszt wtyczki na dużej stronie \(strona z regułami po napisie\): OK/],
    ["strażnicy dawnych błędów", /^Strażnicy regresji: OK/]],
  firefox: [...COMMON,
    ["strona z CSP", /^strona z CSP: 1,0/],
    ...["wtyczka działa", "pauza strony", "po pauzie", "główny wyłącznik", "po wyłączniku"].map((n) => ["onet.pl – " + n, new RegExp("^onet\\.pl – " + n)]),
    ["osadzony film", /^film osadzony: zaślepka true/],
    // jeden portal może akurat podać maszynie testowej stronę zastępczą (1.01.2027 wstrzymało to wysyłkę do sklepu); nieudany test i tak zatrzymuje
    ["przewijanie na 3 portalach (najmniej 2)", /^przewijanie https:\S+ \d+ okno:/, 2]],
};
const PARTS = ["podstawy", "plynnosc", "wizyta", "uspiony", "youtube"];
// prawdziwy film zależy od tego, czy Google wpuści maszynę testową – tylko ostrzeżenie
const SOFT = [["prawdziwy film YouTube", /^YouTube \S+ odtwarza: true/], ["przewijanie prawdziwego filmu", /^YouTube przewijanie \[/]];

const [dir, browser] = process.argv.slice(2);
if (!LIST[browser]) { console.log("użycie: node ci-wyniki.mjs <katalog> <chrome|firefox>"); process.exit(2); }
const files = fs.readdirSync(dir).filter((f) => f.startsWith(browser + "-") && f.endsWith(".txt"));
const logs = files.map((f) => fs.readFileSync(path.join(dir, f), "utf8").split(/\r?\n/));
// liczymy osobno dla każdej powtórki, ale przez wszystkie jej części (np. artykuły są podzielone na dwie)
const powtorki = [...new Set(files.map((f) => f.match(/-(\d+)\.txt$/)?.[1]))];
const most = (re) => Math.max(0, ...powtorki.map((n) => logs.reduce((s, l, i) => s + (files[i].endsWith(`-${n}.txt`) ? l.filter((x) => re.test(x)).length : 0), 0)));
const bad = [];
for (const p of PARTS) {
  const mine = logs.filter((_, i) => files[i].startsWith(`${browser}-${p}-`));
  if (!mine.length) bad.push("brak wyników części " + p);
  else if (mine.some((l) => !l.some((x) => /^Testy (wtyczki|Firefoksa): OK/.test(x)))) bad.push("część " + p + " nie zakończyła się wynikiem OK");
}
for (const [name, re, n = 1] of LIST[browser]) {
  const got = most(re);
  console.log(got >= n ? "✓" : "✗", name.replace(/\\/g, ""), n > 1 || got > 1 ? `(${got})` : "");
  if (got < n) bad.push(`test się nie odbył: ${name.replace(/\\/g, "")} (${got}/${n})`);
}
for (const [name, re] of SOFT) if (!most(re)) console.log(`::warning::${browser}: ${name} – nie udało się sprawdzić (YouTube nie wpuścił maszyny testowej)`);
if (bad.length) { console.log(`::error::Niepełny komplet testów (${browser}): ` + bad.join(" | ")); process.exit(1); }
console.log(`Komplet testów (${browser}): OK – ${LIST[browser].length} pozycji, plików z wynikami: ${files.length}`);
