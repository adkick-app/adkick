// Języki (3.48): jeden plik tekstów na język (jezyki/<kod>.txt, wiersze „klucz = tekst”) i trzy miejsca, które z niego korzystają:
//   wtyczka   → _locales/<kod>/messages.json (przeglądarka sama wybiera język, w którym działa; brak języka = angielski)
//   strona    → site-src/strona.html wypełniona tekstami: / po polsku, /<kod>/ w pozostałych językach
//   instalator → /jezyki/<kod>.txt (język Windows; angielski jest wpisany w skrypt)
// Klucze: s… = strona, i… = instalator, reszta = wtyczka. „-” = w tym języku pomiń ten wiersz strony.
// Znaczniki na stronie: **pogrubienie**, `kod`, [link] (adres jest w szablonie). Wszystko inne jest zwykłym tekstem.
//  node jezyki.mjs strona <katalog>   (zmienne PAGES, REPO, VERSION)
//  node jezyki.mjs sklep              dopisuje opisy do podpis/sklep.json (tylko w kopii roboczej)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url)), TXT = path.join(DIR, "jezyki");
export const JEZYKI = fs.readdirSync(TXT).filter((f) => /^[a-z]{2}\.txt$/.test(f)).map((f) => f.slice(0, 2)).sort();
export const PLIKI = JEZYKI.map((j) => path.join(TXT, j + ".txt"));
export const teksty = (j) => Object.fromEntries(fs.readFileSync(path.join(TXT, j + ".txt"), "utf8").split(/\r?\n/).filter(Boolean).map((l) => { const i = l.indexOf(" = "); return [l.slice(0, i), l.slice(i + 3).trim()]; }));
export const strony = (k) => /^s[A-Z]/.test(k), instalatora = (k) => /^i[A-Z0-9]/.test(k);

// ten sam tekst pod kodami, których używa Chrome i jego sklep (portugalski ma tam dwie odmiany, norweski – kod „no”)
const ODMIANY = { pt: ["pt_BR", "pt_PT"], nb: ["no"] };
export function zapiszLocales(ext) {
  fs.rmSync(path.join(ext, "_locales"), { recursive: true, force: true });
  for (const j of JEZYKI) {
    const w = { jezyk: { message: j } };
    for (const [k, v] of Object.entries(teksty(j))) if (!strony(k) && !instalatora(k)) w[k] = { message: v };
    for (const k of [j, ...(ODMIANY[j] || [])]) {
      fs.mkdirSync(path.join(ext, "_locales", k), { recursive: true });
      fs.writeFileSync(path.join(ext, "_locales", k, "messages.json"), JSON.stringify(w, null, 1));
    }
  }
}

// Wpłaty: poza polską stroną zawsze po angielsku (decyzja użytkownika, 26.12.2026), bo tylko taki język ma obok polskiego serwis wpłat.
// Tłumaczenia tej części zostają w plikach języków – wystarczy tu wpisać false.
const WPLATY_PO_ANGIELSKU = true, WPLATY = /^s(Wsp|WspP|WspBtn|Jak|J[1-4]|Dobr|Dane)$/;
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export function strona(j, { PAGES = "", REPO = "", VERSION = "" } = {}) {
  const t = teksty(j), pl = j === "pl", B = pl ? "" : "../", ang = WPLATY_PO_ANGIELSKU && !pl;
  if (ang) for (const [k, v] of Object.entries(teksty("en"))) if (WPLATY.test(k)) t[k] = v;
  const html = (k, adres) => esc(t[k]).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`(.+?)`/g, "<code>$1</code>").replace(/\[(.+?)\]/g, (_, x) => `<a href="${adres}">${x}</a>`);
  const wybor = JEZYKI.map((x) => [x, teksty(x).nazwa]).sort((a, b) => a[1].localeCompare(b[1], "en"))
    .map(([x, n]) => `<option value="${x === "pl" ? (pl ? "?pl" : "../?pl") : B + x + "/"}" lang="${x}"${x === j ? " selected" : ""}>${n}</option>`).join("");
  return fs.readFileSync(path.join(DIR, "../site-src/strona.html"), "utf8")
    .replace(/<!--PL-->([\s\S]*?)<!--\/PL-->\r?\n?/g, (_, x) => (pl ? x : ""))
    .split(/\r?\n/).filter((l) => ![...l.matchAll(/\{\{(\w+)/g)].some((m) => t[m[1]] === "-")).join("\n")
    .replace(/\{\{(\w+)(?: ([^}]+))?\}\}/g, (_, k, adres) => { if (!(k in t)) throw new Error("strona: brak tekstu " + k + " (" + j + ")"); return html(k, adres); })
    .replaceAll("__JS__", JSON.stringify({ stan: t.sStan, kopiuj: t.sKopiuj, skop: t.sSkop, ff: t.sFfBrak }).replace(/</g, "\\u003c"))
    .replaceAll("__ALT__", JEZYKI.map((x) => `<link rel="alternate" hreflang="${x}" href="__PAGES__/${x === "pl" ? "" : x + "/"}">`).join("\n") + '\n<link rel="alternate" hreflang="x-default" href="__PAGES__/en/">')
    .replaceAll("__KODY__", JEZYKI.join(" ")).replaceAll("__WYBOR__", wybor).replaceAll("__INST__", pl ? "zainstaluj.ps1" : "install.ps1").replaceAll("__ODINST__", pl ? "odinstaluj.ps1" : "uninstall.ps1")
    .replaceAll("__PRYWK__", pl ? "#pl" : "").replaceAll("__PRYW__", pl ? "Polityka prywatności" : "Privacy policy").replaceAll("__JW__", ang ? "en" : j).replaceAll("__J__", j).replaceAll("__B__", B).replaceAll("__PAGES__", PAGES).replaceAll("__REPO__", REPO).replaceAll("__VERSION__", VERSION);
}
export const instalator = (j) => Object.entries(teksty(j)).filter(([k]) => instalatora(k)).map(([k, v]) => k + " = " + v).join("\n") + "\n";

// Opis w sklepie Mozilli: te same teksty co na stronie (kody języków takie, jakich używa sklep)
export const SKLEP = { es: "es-ES", nb: "nb-NO", pt: "pt-PT", sv: "sv-SE" };
export const BEZ_SKLEPU = ["da", "et", "lt", "lv"]; // Mozilla odrzuca całe zgłoszenie („language code is invalid”), te osoby widzą opis angielski
export function opisySklepu(s) {
  for (const j of JEZYKI.filter((x) => x !== "pl" && x !== "en" && !BEZ_SKLEPU.includes(x))) {
    const t = teksty(j), k = SKLEP[j] || j, czysty = (x) => x.replace(/\*\*|`/g, "").replace(/\[(.+?)\]/g, "$1");
    s.name[k] = "AdKick"; s.summary[k] = t.opis;
    s.description[k] = [czysty(t.sLead), t.sRobi + ":\n" + ["sR1", "sR2", "sR3", "sR4", "sR5", "sR6"].map((x) => "- " + czysty(t[x])).join("\n")].join("\n\n");
    s.homepage[k] = s.homepage["en-US"]; s.support_url[k] = s.support_url["en-US"];
  }
  return s;
}

// Długi opis do sklepu Chrome: tylko to, co jest w wersji sklepowej (bez jakości filmów, usypiania kart itd.)
export const opisChrome = (j) => {
  const t = teksty(j), c = (x) => x.replace(/\*\*|`/g, "").replace(/\[(.+?)\]/g, "$1");
  return [c(t.sLead), t.sRobi + ":\n" + [t.sR1, t.sR2, t.sR3, t.linki + ": " + t.linkiOpis + ".", t.zostala + " " + t.zostalaOpis + "."].map((x) => "• " + c(x)).join("\n"), t.sR6 + " GPL-3.0."].join("\n\n") + "\n";
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , co, dokad] = process.argv;
  if (co === "strona" && dokad) {
    for (const j of JEZYKI) {
      const kat = j === "pl" ? dokad : path.join(dokad, j);
      fs.mkdirSync(kat, { recursive: true }); fs.mkdirSync(path.join(dokad, "jezyki"), { recursive: true });
      fs.writeFileSync(path.join(kat, "index.html"), strona(j, process.env));
      fs.writeFileSync(path.join(dokad, "jezyki", j + ".txt"), instalator(j));
    }
    fs.writeFileSync(path.join(dokad, "privacy.html"), fs.readFileSync(path.join(DIR, "../site-src/privacy.html"), "utf8").replaceAll("__REPO__", process.env.REPO || ""));
    console.log("strona: " + JEZYKI.length + " języków");
  } else if (co === "sklep") {
    const p = path.join(DIR, "podpis", "sklep.json");
    fs.writeFileSync(p, JSON.stringify(opisySklepu(JSON.parse(fs.readFileSync(p, "utf8"))), null, 1));
  } else if (co === "chrome" && dokad) {
    fs.mkdirSync(dokad, { recursive: true });
    for (const j of JEZYKI) fs.writeFileSync(path.join(dokad, j + ".txt"), opisChrome(j));
  } else { console.log("node jezyki.mjs strona <katalog> | sklep"); process.exit(2); }
}
