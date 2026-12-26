// Listy filtrów dla innych krajów (3.45). Każda ma osobny pakiet we wtyczce: zestaw reguł sieciowych (z wydania uBOL, w manifeście wyłączony)
// i katalog regiony/<id>/ (ukrywanie elementów, scriptlety). background.js włącza tylko pakiety dla języków ustawionych w przeglądarce, więc
// na innych komputerach nic nie kosztują: nie są nawet czytane z dysku.
// LICENCJE: tylko listy, które pozwalają na użytek komercyjny (AdKick przyjmuje wpłaty). Sprawdzone 26.12.2026 w nagłówkach list i w repozytoriach.
// Celowo pominięte: bułgarska (stanev.org – brak licencji), rosyjska (RU AdList – licencja niepodana wprost), polska (MajkiIT – zakaz użytku
// komercyjnego; polskie strony = własne reguły w custom.txt). Nową listę dopisać też w NOTICE, extension/licencje.html i licenses.html.
const AG = (n) => `https://filters.adtidy.org/extension/ublock/filters/${n}.txt`, GH = "https://raw.githubusercontent.com/";
export const REGIONY = [
  { id: "deu-0", lang: ["de"], url: "https://easylist.to/easylistgermany/easylistgermany.txt" },                  // EasyList: GPL-3.0+ / CC BY-SA 3.0+
  { id: "fra-0", lang: ["fr"], url: AG(16) },                                                                     // AdGuard: GPL-3.0
  { id: "spa-0", lang: ["es", "ca", "gl", "eu"], url: "https://easylist-downloads.adblockplus.org/easylistspanish.txt" }, // EasyList
  { id: "spa-1", lang: ["es", "ca", "gl", "eu", "pt"], url: AG(9) },                                               // AdGuard
  { id: "ita-0", lang: ["it"], url: "https://easylist-downloads.adblockplus.org/easylistitaly.txt" },             // EasyList
  { id: "nld-0", lang: ["nl", "fy"], url: AG(8) },                                                                // AdGuard
  { id: "cze-0", lang: ["cs", "sk"], url: GH + "tomasko126/easylistczechandslovak/master/filters.txt" },          // CC BY-SA 4.0
  { id: "hun-0", lang: ["hu"], url: "https://cdn.jsdelivr.net/gh/hufilter/hufilter@gh-pages/hufilter-ublock.txt" }, // CC BY 4.0
  { id: "rou-1", lang: ["ro"], url: GH + "tcptomato/ROad-Block/master/road-block-filters-light.txt" },            // MIT
  { id: "swe-1", lang: ["sv"], url: GH + "lassekongo83/Frellwits-filter-lists/master/Frellwits-Swedish-Filter.txt" }, // GPL-3.0
  { id: "nor-0", lang: ["nb", "nn", "no", "da", "is"], url: GH + "DandelionSprout/adfilt/master/NorwegianList.txt" }, // Dandelicence (użytek komercyjny dozwolony)
  { id: "fin-0", lang: ["fi"], url: GH + "finnish-easylist-addition/finnish-easylist-addition/gh-pages/Finland_adb.txt" }, // Unlicense
  { id: "grc-0", lang: ["el"], url: "https://www.void.gr/kargig/void-gr-filters.txt" },                            // CC BY-SA 4.0
  { id: "ukr-0", lang: ["uk"], url: AG(23) },                                                                     // AdGuard
  { id: "tur-0", lang: ["tr"], url: AG(13) },                                                                     // AdGuard
  { id: "ltu-0", lang: ["lt"], url: GH + "EasyList-Lithuania/easylist_lithuania/master/easylistlithuania.txt" },  // GPL-3.0
  { id: "lva-0", lang: ["lv"], url: GH + "Latvian-List/adblock-latvian/master/lists/latvian-list.txt" },          // CC BY-SA 4.0
  { id: "est-0", lang: ["et"], url: "https://ubo-et.lepik.io/list.txt" },                                         // CC0
  { id: "svn-0", lang: ["sl"], url: GH + "betterwebleon/slovenian-list/master/filters.txt" },                     // Unlicense
];
export const plikListy = (id) => "reg-" + id + ".txt"; // w build/lists
export const KOSZE = 8; // pliki z regułami stron w pakiecie kraju (dzielnik 64, patrz koszyk w background.js)
// Autor listy zmienił licencję na niekomercyjną = lista wypada z budowy, dopóki nie sprawdzi tego człowiek
export const niekomercyjna = (t) => /\bNC\b|non-?commercial|NonCommercial|nicht-?kommerziell/i.test(t.split(/\r?\n/).slice(0, 60).filter((l) => l[0] === "!" && /licen[sc]|lisens|creativecommons|commercial|kommerziell/i.test(l)).join("\n"));
