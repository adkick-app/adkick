import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { Filter, DeclarativeFilterConverter } = await import("@adguard/tsurlfilter/es/declarative-converter");
const { FilterListPreprocessor } = await import("@adguard/tsurlfilter");
const csstree = require("css-tree");
const acorn = await import("acorn");

// 3.37: „usuń element” z selektorem, który przeglądarka zna sama = zwykłe ukrycie w CSS (działa od pierwszej klatki i nie wymaga ExtendedCss);
// jeden selektor z list ma zagnieżdżone :has(), niedozwolone w CSS – zapisany równoważnie.
const NIE_CSS = /:(-abp-(?!has\()[a-z-]+|has-text|contains|matches-css(-before|-after)?|xpath|upward|nth-ancestor|remove|matches-attr|matches-property|matches-path|min-text-length|watch-attr|others|if|if-not|scope)\b/;
const naCss = (r) => {
  r = r.replace("div:has(> a:first-child:has(> div:empty:only-child) + div:empty:last-child)", "div:has(> a:first-child > div:empty:only-child):has(> a:first-child + div:empty:last-child)");
  const m = /^([^{]+?)\s*\{\s*remove:\s*true;?\s*\}$/.exec(r);
  return m && !NIE_CSS.test(m[1]) && !m[1].startsWith("^") && !/:has\((?:[^()]|\([^()]*\))*:has\(/.test(m[1]) ? m[1] + " { display: none !important; }" : r;
};
const { ZMIANA_EXT } = await import("./firefox.mjs");
const { REGIONY, KOSZE, plikListy } = await import("./regiony.mjs");
const regiony = REGIONY.filter((r) => fs.existsSync("lists/" + plikListy(r.id))); // lista chwilowo nieosiągalna = kraj bez pakietu stron (reguły sieciowe zostają)
const OUT = path.resolve(process.env.BUILD_OUT || "../yt-adblock-extension");
fs.mkdirSync(path.join(OUT, "rulesets"), { recursive: true });
const LISTS = [
  { id: 1, name: "easylist", file: "lists/easylist.txt" },
  { id: 2, name: "polish", file: "lists/polish.txt" },
  { id: 3, name: "ubo", file: "lists/ubo.txt" },
  { id: 4, name: "easyprivacy", file: "lists/easyprivacy.txt" },
];
const EXCLUDE_INIT = ["youtube.com", "youtube-nocookie.com", "googlevideo.com"];
const converter = new DeclarativeFilterConverter();
const manifestRulesets = [];
let total = 0;

const ONLY_COSMETIC = process.argv.includes("cosmetic");
// Reguły sieciowe: gotowe, przetestowane zestawy uBlock Origin Lite (GPL-3.0; pobierane przez update.mjs
// do vendor/ubol z najnowszego wydania uBOL). Gdy ich brak – własna konwersja list (tsurlfilter) jak dawniej.
const UBOL = path.resolve(process.env.UBOL_DIR || "vendor/ubol");
// "pgl" (Peter Lowe) celowo POMINIĘTY od 3.23: licencja McRae GPL zabrania jakiegokolwiek zarabiania (decyzja użytkownika).
// "pol-0" (Oficjalne Polskie Filtry, MajkiIT) celowo POMINIĘTY od 3.24 – licencja niekomercyjna.
// "urlhaus-full" (abuse.ch) celowo POMINIĘTY od 3.38 – regulamin źródła ogranicza użytek komercyjny.
const UBOL_IDS = ["ublock-filters", "easylist", "easyprivacy", "ublock-badware"];
const useUbol = !ONLY_COSMETIC && UBOL_IDS.every((id) => fs.existsSync(path.join(UBOL, "main", id + ".json")));
const regexIndex = [];
// dodatkowe zestawy uBOL (gdy są): widżety społecznościowe, czaty, okna zgód, powiadomienia, widżety AI
const UBOL_EXTRA = ["annoyances-cookies", "annoyances-social", "annoyances-widgets", "annoyances-notifications", "annoyances-ai"]
  .filter((id) => fs.existsSync(path.join(UBOL, "main", id + ".json")));
const { kwarantanna, skrot, zlaRegula, wrazliwa, wstawiaKod, WRAZLIWE, chroniona } = await import("./bezpieczenstwo.mjs");
if (useUbol) {
  // pliki, na które wolno przekierować: tylko te, które trafiają do paczki (war/ = własne, web_accessible_resources/ = uBOL)
  const pliki = new Set(fs.readdirSync(path.join(UBOL, "war")).map((f) => "/web_accessible_resources/" + f));
  const odrzucone = {};
  const dobra = (r) => { const w = zlaRegula(r, pliki); if (w) odrzucone[w] = (odrzucone[w] || 0) + 1; return !w; };
  // YouTube obsługuje inject.js (bez blokowania sieci – inaczej YouTube każe czekać lub wykrywa blokadę)
  const fixReg = (r, i) => {
    r.id = i + 1;
    r.condition = r.condition || {};
    if (r.action.type !== "allow" && r.action.type !== "allowAllRequests") r.condition.excludedInitiatorDomains = [...new Set([...(r.condition.excludedInitiatorDomains || []), ...EXCLUDE_INIT])];
  };
  for (const id of [...UBOL_IDS, ...UBOL_EXTRA]) {
    const rules = JSON.parse(fs.readFileSync(path.join(UBOL, "main", id + ".json"), "utf8")).filter(dobra);
    // reguły z wyrażeniami regularnymi osobno: Chrome odrzuca CAŁĄ wtyczkę, gdy jedna statyczna reguła ma regex,
    // którego nie obsługuje – background.js dodaje je dynamicznie po sprawdzeniu (isRegexSupported), jak uBOL
    const rxf = path.join(UBOL, "regex", id + ".json");
    const regex = fs.existsSync(rxf) ? JSON.parse(fs.readFileSync(rxf, "utf8")).filter(dobra) : [];
    rules.forEach(fixReg);
    regex.forEach(fixReg);
    const statics = rules.filter((r) => !r.condition.regexFilter);
    regex.push(...rules.filter((r) => r.condition.regexFilter));
    fs.writeFileSync(path.join(OUT, "rulesets", id + ".json"), JSON.stringify(statics));
    if (regex.length) {
      fs.mkdirSync(path.join(OUT, "rulesets", "regex"), { recursive: true });
      fs.writeFileSync(path.join(OUT, "rulesets", "regex", id + ".json"), JSON.stringify(regex));
      regexIndex.push("rulesets/regex/" + id + ".json");
    }
    manifestRulesets.push({ id, enabled: true, path: "rulesets/" + id + ".json" });
    total += rules.length;
    total -= rules.length - statics.length;
    console.log("uBOL", id, "reguły:", statics.length, "+ regex:", regex.length);
  }
  // listy krajów: zestaw wyłączony w manifeście (włącza go background.js), regex w osobnym pliku poza index.json
  for (const { id } of REGIONY) {
    const f = path.join(UBOL, "main", id + ".json"), rxf = path.join(UBOL, "regex", id + ".json");
    if (!fs.existsSync(f)) { console.log("uBOL reguły: brak zestawu", id); continue; }
    const wszystkie = [f, rxf].flatMap((x) => (fs.existsSync(x) ? JSON.parse(fs.readFileSync(x, "utf8")) : [])).filter(dobra);
    const statics = wszystkie.filter((r) => !r.condition?.regexFilter), regex = wszystkie.filter((r) => r.condition?.regexFilter);
    statics.forEach(fixReg); regex.forEach(fixReg);
    fs.writeFileSync(path.join(OUT, "rulesets", id + ".json"), JSON.stringify(statics));
    fs.mkdirSync(path.join(OUT, "rulesets", "regex"), { recursive: true });
    if (regex.length) fs.writeFileSync(path.join(OUT, "rulesets", "regex", id + ".json"), JSON.stringify(regex));
    manifestRulesets.push({ id, enabled: false, path: "rulesets/" + id + ".json" });
    total += statics.length;
  }
  console.log("bezpieczeństwo: odrzucone reguły sieciowe", JSON.stringify(odrzucone));
  const war = path.join(UBOL, "war");
  const warOut = path.join(OUT, "web_accessible_resources");
  fs.rmSync(warOut, { recursive: true, force: true });
  fs.mkdirSync(warOut, { recursive: true });
  for (const f of fs.readdirSync(war)) fs.copyFileSync(path.join(war, f), path.join(warOut, f));
  fs.mkdirSync(path.join(OUT, "rulesets", "regex"), { recursive: true });
  // 3.38: własna ochrona przed złośliwymi plikami: program albo skrypt pobierany wprost z gołego numeru IP, bez szyfrowania
  // (tak rozsyłane są wirusy; zwykłe strony mają nazwę). Sieć domowa i firmowa (adresy prywatne) działa bez zmian.
  const IP = "^http://", KON = "(:[0-9]+)?/";
  fs.writeFileSync(path.join(OUT, "rulesets", "regex", "adkick.json"), JSON.stringify([
    { id: 1, priority: 1, action: { type: "block" }, condition: { regexFilter: IP + "[0-9]{1,3}(\\.[0-9]{1,3}){3}" + KON + "([^?#]*/)?[^/?#]+\\.(exe|scr|pif|bat|cmd|ps1|vbs|vbe|wsf|hta|msi|jar|lnk|apk)([?#]|$)", isUrlFilterCaseSensitive: false, resourceTypes: ["main_frame", "sub_frame", "xmlhttprequest", "script", "object", "other"] } },
    // sieć domowa i firmowa – krótkie wyrażenia, bo zbyt złożone przeglądarka odrzuca (wtedy blokada łapała też router)
    ...["(10|127)\\.[0-9.]+", "(192\\.168|169\\.254)\\.[0-9.]+", "172\\.(1[6-9]|2[0-9]|3[01])\\.[0-9.]+", "100\\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\\.[0-9.]+"].map((x, i) => (
      { id: i + 2, priority: 2, action: { type: "allow" }, condition: { regexFilter: IP + x + KON, isUrlFilterCaseSensitive: false, resourceTypes: ["main_frame", "sub_frame", "xmlhttprequest", "script", "object", "other"] } })),
  ]));
  regexIndex.unshift("rulesets/regex/adkick.json"); // pierwsze: nie wypadnie przez limit reguł regex
  // 3.38: strony oszustów z Listy Ostrzeżeń CERT Polska (update.mjs), z poddomenami. Pomyłka albo włamanie u źródła nie odetnie dużych stron.
  {
    const d = fs.readFileSync("lists/cert.txt", "utf8").split(/\r?\n/).filter((x) => x && x[0] !== "!"), dobre = d.filter((x) => !chroniona(x));
    if (dobre.length < 3000) throw new Error("lista CERT podejrzanie krótka (" + dobre.length + ")");
    const typy = ["main_frame", "sub_frame", "stylesheet", "script", "image", "font", "object", "xmlhttprequest", "ping", "media", "websocket", "other"], reg = [];
    for (let i = 0; i < dobre.length; i += 10000) reg.push({ id: reg.length + 1, priority: 1, action: { type: "block" }, condition: { requestDomains: dobre.slice(i, i + 10000), resourceTypes: typy } });
    fs.writeFileSync(path.join(OUT, "rulesets", "cert.json"), JSON.stringify(reg));
    manifestRulesets.push({ id: "cert", enabled: true, path: "rulesets/cert.json" });
    total += reg.length;
    console.log("CERT Polska reguły: stron", dobre.length, "pominięte", d.length - dobre.length);
  }
  fs.writeFileSync(path.join(OUT, "rulesets", "regex", "index.json"), JSON.stringify(regexIndex));
  console.log("uBOL wersja", fs.existsSync(path.join(UBOL, "VERSION")) ? fs.readFileSync(path.join(UBOL, "VERSION"), "utf8").trim() : "?");
}
// Przy zestawach uBOL własne reguły sieciowe z lists/custom.txt (3.24: polskie sieci reklamowe) kompiluje tsurlfilter
// jako osobny zestaw "custom" – wcześniej reguły sieciowe z custom.txt nie trafiały do wtyczki.
const NET_LISTS = ONLY_COSMETIC ? [] : useUbol ? [{ id: 5, name: "custom", file: "lists/custom.txt" }] : LISTS;
for (const L of NET_LISTS) {
  const text = fs.readFileSync(L.file, "utf8");
  const filter = new Filter(L.id, { getContent: async () => FilterListPreprocessor.preprocess(text) }, true);
  const res = await converter.convertStaticRuleSet(filter, { resourcesPath: "/war", maxNumberOfRules: 150000, maxNumberOfRegexpRules: 1000 });
  let rules = await res.ruleSet.getDeclarativeRules();
  const before = rules.length;
  rules = rules.filter((r) => !(r.action.type === "redirect" && r.action.redirect && r.action.redirect.extensionPath));
  rules.forEach((r, i) => {
    r.id = i + 1;
    r.condition = r.condition || {};
    const ex = new Set(r.condition.excludedInitiatorDomains || []);
    EXCLUDE_INIT.forEach((d) => ex.add(d));
    r.condition.excludedInitiatorDomains = [...ex];
  });
  // części po max 18 tys. reguł (~3,5 MB) – Mozilla nie przyjmuje przy podpisie plików > 5 MB
  const CHUNK = 18000;
  for (let i = 0, part = 1; i < rules.length || part === 1; i += CHUNK, part++) {
    const chunk = rules.slice(i, i + CHUNK).map((r, j) => ({ ...r, id: j + 1 }));
    const id = L.name + "_" + part;
    fs.writeFileSync(path.join(OUT, "rulesets", id + ".json"), JSON.stringify(chunk));
    manifestRulesets.push({ id, enabled: true, path: "rulesets/" + id + ".json" });
    if (i + CHUNK >= rules.length) break;
  }
  total += rules.length;
  console.log(L.name, "reguły:", rules.length, "(przed filtrem:", before + ", błędy konwersji:", res.errors.length + ", limity:", res.limitations.length + ")");
}
if (!ONLY_COSMETIC) {
  // reguły zgodności (ręczne, z kodu źródłowego wtyczki) zawsze jako pierwsze
  const compatSrc = path.resolve(process.env.SRC_DIR || "../extension", "rulesets", "compat.json");
  if (fs.existsSync(compatSrc)) { fs.copyFileSync(compatSrc, path.join(OUT, "rulesets", "compat.json")); manifestRulesets.unshift({ id: "compat", enabled: true, path: "rulesets/compat.json" }); }
  fs.writeFileSync(path.join(OUT, "rulesets", "index.json"), JSON.stringify(manifestRulesets));
}
if (!ONLY_COSMETIC) console.log("RAZEM reguł sieciowych:", total);

// ---------- Kosmetyka (ukrywanie elementów) ----------
const OKPSEUDO = new Set(["not", "has", "is", "where", "first-child", "last-child", "nth-child", "nth-of-type", "first-of-type", "last-of-type", "only-child", "empty", "nth-last-child"]);
const BAD = /:(-abp|contains|has-text|matches-css|xpath|nth-ancestor|upward|min-text|watch-attr|remove|style|others|matches-attr|matches-prop|if|if-not|not-ancestor|-js)/i;
const valid = (sel) => {
  if (BAD.test(sel) || sel.length > 400 || /[{}\\]/.test(sel) && !/\\[0-9a-f]/i.test(sel)) return false;
  for (const m of sel.matchAll(/(?<!\\):{1,2}([a-z-]+)/gi)) if (!OKPSEUDO.has(m[1].toLowerCase())) return false;
  try { const ast = csstree.parse(sel, { context: "selector" }); let ok = true; csstree.walk(ast, (n) => { if (n.type === "Raw") ok = false; }); return ok; } catch { return false; }
};
const zbior = () => ({ generic: new Set(), hosts: {}, except: {}, proc: {}, procNo: {} });
const swiat = zbior();
// generic: ogólne selektory; hosts/except: domena → selektory i wyjątki; proc: reguły proceduralne (:has-text, :-abp-has, :xpath, :upward, :style…) → ExtendedCss
// procNo: domena → reguły proceduralne, które na niej NIE działają (zapis ~domena w liście)
const { generic, hosts, except, proc, procNo } = swiat;
const PROC = /:(-abp-has|-abp-contains|has-text|contains|matches-css|matches-css-before|matches-css-after|matches-attr|matches-prop|xpath|nth-ancestor|upward|remove|style|if|if-not)\(/;
const toExt = (sel) => {
  let m;
  if (/:(remove-attr|remove-class|watch-attr|others|min-text-length|matches-path|matches-media)\(/.test(sel)) return null;
  sel = sel.replace(/:xpath\(\s*(["'])(.*)\1\s*\)/g, ":xpath($2)"); // uBO: :xpath("…") → ExtendedCss: :xpath(…)
  // styl z cudzej listy nie może niczego pobierać z sieci (url, @import) ani wyjść poza swoją regułę
  if (/[{}]/.test(sel) || (/:style\(/.test(sel) && /url|image|src|@|\\/i.test(sel.slice(sel.lastIndexOf(":style("))))) return null;
  if ((m = /^(.*):style\((.*)\)$/.exec(sel))) return m[1] + " { " + m[2] + " }";
  if ((m = /^(.*):remove\(\)$/.exec(sel))) return m[1] + " { remove: true; }";
  return sel + " { display: none !important; }";
}; // domena#@#selektor – wyjątki (np. ogólny selektor psuje konkretną stronę)
const czytaj = (f, { generic, hosts, except, proc, procNo }) => {
  if (!fs.existsSync(f)) throw new Error("brak listy " + f);
  for (const line of fs.readFileSync(f, "utf8").split(/\r?\n/)) {
    // reguły proceduralne dla konkretnych domen: domena#?#selektor albo domena##selektor:has-text(…)
    {
      const pm = /^([a-z0-9.,~*-]+)#\??#(.+)$/i.exec(line);
      if (pm && !line.startsWith("!") && !pm[2].startsWith("+js") && (line.includes("#?#") || PROC.test(pm[2]))) {
        const rule = toExt(pm[2].trim());
        if (rule) for (const d of pm[1].split(",")) {
          if (/^[a-z0-9.-]+\.[a-z0-9-]+$/i.test(d)) (proc[d.toLowerCase()] ||= new Set()).add(naCss(rule));
          else if (/^~[a-z0-9.-]+\.[a-z0-9-]+$/i.test(d)) (procNo[d.slice(1).toLowerCase()] ||= new Set()).add(rule); // „wszędzie poza tą domeną” (do 3.31 pomijane)
        }
        continue;
      }
    }
    if (line.startsWith("!") || line.includes("#?#") || line.includes("#$#") || line.includes("##+js") || line.includes("#%#") || line.includes("#@?#") || line.includes("#@$#")) continue;
    const e = line.indexOf("#@#");
    if (e > 0) {
      const sel = line.slice(e + 3).trim();
      for (const d of line.slice(0, e).split(",")) if (/^[a-z0-9.-]+$/i.test(d)) (except[d.toLowerCase()] ||= new Set()).add(sel);
      continue;
    }
    const i = line.indexOf("##");
    if (i < 0) continue;
    const doms = line.slice(0, i), sel = line.slice(i + 2).trim();
    if (!sel || doms.includes("~") || !valid(sel)) continue;
    // ogólne selektory atrybutów/:has z cudzych list pomijamy (koszt na każdej stronie); własne z custom.txt – tak (3.26)
    if (!doms) { if (f === "lists/custom.txt" || !/\*=|\^=|\$=|~=|\|=|:has\(/.test(sel)) generic.add(sel); }
    else for (const d of doms.split(",")) { if (/^[a-z0-9.-]+$/i.test(d)) (hosts[d.toLowerCase()] ||= new Set()).add(sel); }
  }
};
for (const f of ["lists/easylist.txt", "lists/polish.txt", "lists/ubo.txt", "lists/custom.txt"]) czytaj(f, swiat);
// Ogólne selektory: te zaczynające się od #id / .klasa trafiają do indeksu i są wstrzykiwane tylko,
// gdy strona faktycznie ma taki id/klasę (zamiast ~500 KB CSS na każdej stronie). Reszta (mała) zawsze.
const indeksuj = (generic) => {
  const index = { i: {}, c: {} }, always = [];
  let n = 0;
  for (const sel of generic) {
    const m = /^([#.])((?:[\w-]|\\.)+)/.exec(sel);
    if (!m || m[2].includes("\\")) { always.push(sel); continue; }
    const bucket = index[m[1] === "#" ? "i" : "c"];
    const v = sel === m[0] ? 1 : sel; // 1 = selektor to sam token
    if (!Object.hasOwn(bucket, m[2])) bucket[m[2]] = [];
    bucket[m[2]].push(v);
    n++;
  }
  return { index, always, n };
};
const { index, always, n: nIdx } = indeksuj(generic);
fs.writeFileSync(path.join(OUT, "generic.css"), always.map((s) => s + "{display:none!important}").join("\n"));
fs.writeFileSync(path.join(OUT, "generic-index.json"), JSON.stringify(index));
const naTablice = ({ hosts, except, proc, procNo }) => {
  const T = (o) => Object.fromEntries(Object.entries(o).map(([h, s]) => [h, [...s]])), p = {};
  for (const [h, s] of Object.entries(proc)) {
    // aplikacja YouTube na telewizor (.ytlr-…): na zwykłym YouTube jedna taka reguła uruchamiała całą bibliotekę ExtendedCss (3.32)
    const r = [...s].filter((x) => !(/(^|\.)youtube\.com$/.test(h) && /ytlr-/.test(x)));
    if (r.length) p[h] = r;
  }
  for (const [h, s] of Object.entries(procNo)) p["~" + h] = [...s];
  return { h: T(hosts), e: T(except), p };
};
const { h: hostsOut, e: exOut, p: procOut } = naTablice(swiat);
console.log("proceduralne: domen", Object.keys(procOut).length, "reguł", Object.values(procOut).reduce((a, b) => a + b.length, 0));
fs.mkdirSync(path.join(OUT, "lib"), { recursive: true });
{
  // 3.32: reguły proceduralne po zmianach strony najwyżej co 0,5 s (w oryginale co 0,15 s – na WP zjadało to 1 s procesora na wejście)
  const src = fs.readFileSync("node_modules/@adguard/extended-css/dist/extended-css.min.js", "utf8"), T = '"THROTTLE_DELAY_MS",150)';
  if (src.split(T).length !== 2) throw new Error("ExtendedCss: zmieniona budowa biblioteki – sprawdzić THROTTLE_DELAY_MS");
  // GPL-3.0 pkt 5a: informacja o zmianie. Wersja dla Firefoksa dostaje bibliotekę w oryginale (firefox.mjs) – Mozilla nie pozwala zmieniać bibliotek.
  fs.writeFileSync(path.join(OUT, "lib", "extended-css.js"), ZMIANA_EXT + src.replace(T, '"THROTTLE_DELAY_MS",500)'));
}
// 3.35: reguły stron w 64 plikach wg nazwy domeny (background.js czyta tylko 1–3 z nich, ta sama funkcja koszyk)
{
  const koszyk = (d) => { let n = 0; for (let i = 0; i < d.length; i++) n = (n * 31 + d.charCodeAt(i)) >>> 0; return n % 64; };
  const zapisz = (dir, ile, dane) => {
    const K = Array.from({ length: ile }, () => ({ h: {}, e: {}, p: {} }));
    for (const k of ["h", "e", "p"]) for (const [d, v] of Object.entries(dane[k])) K[koszyk(d.replace(/^~/, "")) % ile][k][d] = v;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    K.forEach((x, i) => fs.writeFileSync(path.join(dir, String(i).padStart(2, "0") + ".json"), JSON.stringify(x)));
  };
  zapisz(path.join(OUT, "cosmetic"), 64, { h: hostsOut, e: exOut, p: procOut });
  // 3.45: pakiety krajów – tylko to, czego nie ma już w głównych listach
  fs.rmSync(path.join(OUT, "regiony"), { recursive: true, force: true });
  for (const r of regiony) {
    const z = zbior(), dir = path.join(OUT, "regiony", r.id);
    czytaj("lists/" + plikListy(r.id), z);
    for (const s of z.generic) if (generic.has(s)) z.generic.delete(s);
    for (const k of ["hosts", "except", "proc"]) for (const [d, s] of Object.entries(z[k])) { for (const x of s) if (swiat[k][d]?.has(x)) s.delete(x); if (!s.size) delete z[k][d]; }
    zapisz(dir, KOSZE, naTablice(z));
    const g = indeksuj(z.generic); // selektory bez id i klasy na początku pomijamy: działałyby na każdej stronie, a jest ich kilka
    fs.writeFileSync(path.join(dir, "ogolne.json"), JSON.stringify(g.index));
    console.log("kosmetyka", r.id + ": stron", Object.keys(z.hosts).length, "ogólnych", g.n, "(pominięte " + g.always.length + ")", "proceduralne", Object.keys(z.proc).length);
  }
}
// Statyczny CSS dołączany przez przeglądarkę od pierwszej klatki (manifest, bez czekania na service worker):
// ogólne reguły "zawsze" na wszystkich stronach oraz reguły z list dla YouTube. Wyłączany na stronach wstrzymanych
// przez użytkownika (cosmetic.js ustawia <html data-adk-off>).
{
  const pre = (sel) => (/^(html|:root)\b/i.test(sel) ? sel : ":root:not([data-adk-off]) " + sel);
  fs.writeFileSync(path.join(OUT, "generic-static.css"), always.map((s) => pre(s) + "{display:none!important}").join("\n"));
  const ytEx = new Set([...(except["youtube.com"] || []), ...(except["www.youtube.com"] || [])]);
  const ytSel = [...new Set([...(hosts["youtube.com"] || []), ...(hosts["www.youtube.com"] || [])])].filter((x) => !ytEx.has(x));
  const EXT = /:(-abp-[a-z-]+|has-text|contains|matches-css(-before|-after)?|xpath|upward|nth-ancestor|remove|matches-attr|matches-property|matches-path|min-text-length|watch-attr|others|if|if-not|scope)\b|\{\s*remove\s*:/;
  const ytProc = [...(proc["youtube.com"] || []), ...(proc["www.youtube.com"] || [])].map((r) => r.replace(/:-abp-has\(/g, ":has(")).filter((r) => !EXT.test(r));
  fs.writeFileSync(path.join(OUT, "yt-static.css"), [...ytSel.map((x) => pre(x) + "{display:none!important}"), ...ytProc].join("\n"));
  console.log("statyczny CSS: ogólny", always.length, "| YouTube", ytSel.length + ytProc.length);
}
// Najpopularniejsze strony: ich reguły wbudowane na stałe w manifest (site-static/<domena>.css) – działają od pierwszej
// klatki także przy PIERWSZEJ wizycie i tuż po starcie komputera, gdy proces wtyczki w tle jeszcze się budzi.
{
  const SITES = ("wp.pl money.pl o2.pl pudelek.pl dobreprogramy.pl abczdrowie.pl autokult.pl jastrzabpost.pl parenting.pl gadzetomania.pl fotoblogia.pl " +
    "polygamia.pl komorkomania.pl kafeteria.pl pysznosci.pl totalmoney.pl onet.pl businessinsider.com.pl fakt.pl komputerswiat.pl medonet.pl plejada.pl " +
    "przegladsportowy.pl auto-swiat.pl newsweek.pl noizz.pl ofeminin.pl forbes.pl interia.pl pomponik.pl smaker.pl gazeta.pl sport.pl wyborcza.pl edziecko.pl " +
    "plotek.pl moto.pl tokfm.pl tvn24.pl tvp.info polsatnews.pl rmf24.pl radiozet.pl se.pl eska.pl rp.pl poradnikzdrowie.pl murator.pl wysokieobcasy.pl gazetaprawna.pl wprost.pl dorzeczy.pl niezalezna.pl naszemiasto.pl " +
    "filmweb.pl cda.pl wykop.pl kwejk.pl demotywatory.pl joemonster.org spidersweb.pl antyweb.pl benchmark.pl chip.pl ithardware.pl purepc.pl ceneo.pl allegro.pl " +
    "olx.pl otomoto.pl otodom.pl pepper.pl mydealz.de hotukdeals.com dealabs.com meteo.pl gry-online.pl flashscore.pl trojmiasto.pl aniagotuje.pl bankier.pl kozaczek.pl weszlo.com telepolis.pl transfermarkt.pl gloswielkopolski.pl reddit.com facebook.com x.com google.com google.pl bing.com twitch.tv imdb.com fandom.com").split(" ");
  const pre = (sel) => (/^(html|:root)\b/i.test(sel) ? sel : ":root:not([data-adk-off]) " + sel);
  const EXT = /:(-abp-[a-z-]+|has-text|contains|matches-css(-before|-after)?|xpath|upward|nth-ancestor|remove|matches-attr|matches-property|matches-path|min-text-length|watch-attr|others|if|if-not|scope)\b|\{\s*remove\s*:/;
  const dir = path.join(OUT, "site-static");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const reg = [];
  let kb = 0;
  for (const d of SITES) {
    // Reguły dla "www.<strona>" NIE mogą działać na poddomenach: wersja 3.10 chowała tak całe artykuły na kobieta.wp.pl itd.
    // Wyjątki z dowolnej poddomeny wyłączają regułę ze stałego CSS (nakłada ją wtedy proces w tle, który zna adres).
    const ex = new Set(Object.keys(except).filter((k) => k === d || k.endsWith("." + d)).flatMap((k) => [...except[k]]));
    for (const [k, file, matches] of [[d, d, ["*://" + d + "/*", "*://*." + d + "/*"]], ["www." + d, "www." + d, ["*://www." + d + "/*"]]]) {
      const sel = [...(hosts[k] || [])].filter((x) => !ex.has(x));
      const no = new Set(Object.keys(procNo).filter((x) => x === d || x.endsWith("." + d)).flatMap((x) => [...procNo[x]]));
      const pr = [...(proc[k] || [])].filter((r) => !no.has(r)).map((r) => r.replace(/:-abp-has\(/g, ":has(")).filter((r) => !EXT.test(r));
      if (!sel.length && !pr.length) continue;
      const css = [...sel.map((x) => pre(x) + "{display:none!important}"), ...pr.map(pre)].join("\n");
      fs.writeFileSync(path.join(dir, file + ".css"), css);
      kb += css.length / 1024;
      reg.push({ matches, css: "site-static/" + file + ".css" });
    }
  }
  fs.writeFileSync(path.join(dir, "registry.json"), JSON.stringify(reg));
  console.log("kosmetyka wbudowana: stron", reg.length, "KB", Math.round(kb));
}
console.log("kosmetyka: w indeksie:", nIdx, "| zawsze:", always.length, "| domen:", Object.keys(hostsOut).length, "| wyjątków dla domen:", Object.keys(exOut).length);

// ---------- Reguły YouTube z list uBO (aktualizowane codziennie przez update.mjs) ----------
// Z reguł +js(set …), +js(json-prune …), +js(json-prune-fetch-response …) i replace=/"klucz"/ wyciągamy
// klucze/ścieżki reklam i adresy odpowiedzi. inject.js stosuje je razem ze swoimi stałymi regułami.
{
  const YT = /(^|,)(www\.)?youtube\.com(,|$)/;
  const keys = new Set(), paths = new Set(), urls = new Set();
  const addPath = (p) => {
    p = p.trim().replace(/^(ytInitialPlayerResponse|playerResponse)\./, "");
    if (!p || /^(legacy)?important$/i.test(p) || /[^\w.\[\]-]/.test(p) || p.startsWith("..")) return;
    if (/^\w+$/.test(p)) keys.add(p); else paths.add(p);
  };
  const args = (s) => s.split(/,\s*/);
  for (const line of fs.readFileSync("lists/ubo.txt", "utf8").split(/\r?\n/)) {
    if (line.startsWith("!")) continue;
    let m;
    if ((m = /^([^#]+)##\+js\((.*)\)\s*$/.exec(line)) && YT.test(m[1])) {
      const a = args(m[2]), fn = a[0];
      if (fn === "set" && /^(undefined|null|false|0)$/.test((a[2] || "").trim())) addPath(a[1]);
      else if (fn === "json-prune" || fn === "json-prune-fetch-response" || fn === "json-prune-xhr-response") {
        a[1].split(/\s+/).forEach(addPath);
        const u = a.slice(2).join(",").match(/url:\/?([^,)]*?)\/?(\s|,|$)/);
        if (u && u[1]) urls.add(u[1].replace(/\\\?/g, "?").replace(/\?$/, ""));
      } else if (/replace-(xhr|fetch)-response|^trusted-rpfr$/.test(fn)) {
        const k = /^'"(\w+)"'$/.exec((a[1] || "").trim());
        if (k) keys.add(k[1]);
      }
    } else if ((m = /^\|\|(?:www\.)?youtube\.com\/([^$]*)\$.*replace=\/"(\w+)"\//.exec(line))) {
      keys.add(m[2]);
      urls.add(m[1].replace(/[?*]+$/, ""));
    }
  }
  const rules = { keys: [...keys], paths: [...paths], urls: [...urls].filter((u) => u.length > 2) };
  fs.writeFileSync(path.join(OUT, "yt-rules.js"),
    "// Wygenerowane przez build.mjs z list uBlock Origin – nie edytować ręcznie.\n" +
    "Object.defineProperty(window, \"__ytxRules\", { value: " + JSON.stringify(rules) + ", configurable: true });\n");
  console.log("youtube: kluczy", rules.keys.length, "ścieżek", rules.paths.length, "adresów", rules.urls.length, JSON.stringify(rules));
}

// ---------- Scriptlety (+js) – oryginalna biblioteka uBlock Origin (vendor/ubo-resources, GPL-3.0) ----------
// Zapas: AdGuard Scriptlets dla nazw, których uBO nie zna. Dla każdego scriptletu jeden plik
// scriptlets/<nazwa>.js z tabelą domena → argumenty; manifest wstrzykuje go tylko na domenach, które go używają.
// Obsługa domen "nazwa.*" (ta sama strona pod różnymi końcówkami, np. example.pl / example.com).
{
  const { loadUboScriptlets } = await import("./ubo-scriptlets.mjs");
  const ubo = fs.existsSync("vendor/ubo-resources") ? loadUboScriptlets("vendor/ubo-resources") : new Map();
  const ag = JSON.parse(fs.readFileSync("node_modules/@adguard/scriptlets/dist/scriptlets.corelibs.json", "utf8")).scriptlets;
  const agByName = new Map();
  ag.forEach((s, i) => s.names.forEach((n) => agByName.set(n, i)));
  // rozwiązanie nazwy -> { key, name, world, trust, code(argsVar) }
  const resolve = (n) => {
    n = n.trim();
    const u = ubo.get(n) || ubo.get(n.replace(/\.js$/, "")) || ubo.get(n + ".js");
    if (u) return { key: "u:" + u.name, name: u.name.replace(/\.js$/, ""), world: u.world, trusted: u.requiresTrust,
      parts: u.parts, call: `function (a) { return ${u.fnName}.apply(null, a); }` };
    for (const c of [n, n + ".js", "ubo-" + n, "ubo-" + n + ".js", n.replace(/\.js$/, ""), "ubo-" + n.replace(/\.js$/, "")]) {
      if (!agByName.has(c)) continue;
      const i = agByName.get(c), nm = ag[i].names[0];
      const v = "__ag_" + nm.replace(/\W/g, "_");
      return { key: "a:" + nm, name: "ag-" + nm, world: "MAIN", trusted: /trusted/.test(nm), parts: [[v, "var " + v + " = " + ag[i].scriptlet + ";"]],
        call: `function (a) { return ${v}({ name: ${JSON.stringify(nm)}, args: a, engine: "extension", version: "1", verbose: false }, a); }` };
    }
    return null;
  };
  const splitArgs = (s) => {
    const out = [];
    let cur = "", q = null, started = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === "\\" && s[i + 1] === ",") { cur += ","; i++; continue; }
      if (q) { if (ch === q && (s[i + 1] === undefined || /[\s,]/.test(s[i + 1]))) q = null; else cur += ch; continue; }
      if (!started && (ch === '"' || ch === "'" || ch === "`")) { q = ch; started = true; continue; }
      if (ch === ",") { out.push(cur.trim()); cur = ""; started = false; continue; }
      if (ch !== " " || started) { started = true; cur += ch; }
    }
    out.push(cur.trim());
    return out;
  };
  // kod bez komentarzy i wcięć (ten sam zapis, tylko krótszy): przeglądarka czyta go przy każdym wczytaniu strony
  const zwiezle = (kod) => {
    try {
      let out = "", at = 0, w = false;
      for (const k of acorn.tokenizer(kod, { ecmaVersion: "latest" })) {
        const odstep = kod.slice(at, k.start);
        out += w || !odstep ? odstep : /\n/.test(odstep) ? "\n" : " ";
        out += kod.slice(k.start, k.end); at = k.end;
        w = false;
      }
      acorn.parse(out, { ecmaVersion: "latest" });
      return out;
    } catch (_) { return kod; }
  };
  const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
  const ENTITY = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.\*$/i;
  const okDom = (d) => HOST.test(d) || ENTITY.test(d);
  const files = new Map(); // key -> { R, args: [], keys: Map, map: host -> [...] }
  const exc = []; // [host, key|null, argsJSON|null]
  const SRC = [["lists/ubo.txt", true], ["lists/polish.txt", false], ["lists/custom.txt", true]].filter(([f]) => fs.existsSync(f));
  let n = 0, skipped = 0;
  const why = {};
  // 3.28: YouTube czyta odpowiedź /get_watch strumieniowo i zaczyna film po ok. 0,24 s, zanim dojdzie cała (ok. 0,7 s).
  // Reguły uBO podmieniające tekst odpowiedzi najpierw czekają na całość – każdy film startował ok. 0,5 s później.
  // Te same klucze usuwa inject.js przy JSON.parse (yt-rules.js powyżej), więc na www.youtube.com pomijamy tylko te reguły,
  // których klucze na pewno tam trafiły. Każda inna reguła dla /get_watch zostaje (skuteczność ważniejsza niż szybkość).
  const ytr = fs.readFileSync(path.join(OUT, "yt-rules.js"), "utf8");
  const streamed = (a) => a.slice(1).some((x) => /get_watch/.test(x)) && (
    /^(trusted-rpfr|trusted-replace-fetch-response)(\.js)?$/.test(a[0]) ? /^"\w+"$/.test(a[1] || "") && ytr.includes(a[1])
      : /^json-prune-fetch-response(\.js)?$/.test(a[0]) && a[1].split(/\s+/).every((k) => ytr.includes('"' + k.replace(/^playerResponse\./, "") + '"')));
  let ytStream = 0;
  // reguły wstawiające kod: przejrzane (lists/zatwierdzone.json) od razu, nowe po kwarantannie
  const znane = new Set(fs.existsSync("lists/zatwierdzone.json") ? JSON.parse(fs.readFileSync("lists/zatwierdzone.json", "utf8")) : []);
  const kw = kwarantanna("regula"), czeka = [];
  let wrazliwych = 0;
  const wszystkieKod = new Set();
  const wczytaj = (f, trusted, files, exc, kraj = false) => {
    for (const line of fs.readFileSync(f, "utf8").split(/\r?\n/)) {
      const m = /^([^#!]*)#(@?)#\+js\((.*)\)\s*$/.exec(line);
      if (!m) continue;
      const doms = m[1].split(",").map((d) => d.trim().toLowerCase()).filter(Boolean);
      if (m[2]) { // wyjątek
        const a = m[3].trim() ? splitArgs(m[3]) : null;
        const R = a ? resolve(a[0]) : null;
        for (const d of doms) if (okDom(d)) exc.push([d, R ? R.key : null, a ? JSON.stringify(a.slice(1)) : null]);
        continue;
      }
      // okno zgody YouTube obsługuje content.js (wybiera „Odrzuć”); ta reguła przy każdej zmianie strony przeszukiwała ją całą (3.32)
      if (/ytd-consent-bump-v2-lightbox/.test(m[3]) && doms.every((d) => /(^|\.)youtube\.com$/.test(d))) continue;
      if (/get_watch/.test(m[3]) && doms.some((d) => /^(www\.)?youtube\.com$/.test(d)) && streamed(splitArgs(m[3]))) { ytStream++; continue; }
      const a = splitArgs(m[3]);
      const R = resolve(a[0]);
      if (!R) { why[a[0]] = (why[a[0]] || 0) + 1; skipped++; continue; }
      if (R.trusted && !trusted) { skipped++; continue; }
      if (!doms.length) { skipped++; continue; } // ogólne (bez domeny) – pomijamy jak uBOL
      if (f !== "lists/custom.txt" && wstawiaKod(R.name)) {
        const h = skrot(R.name + JSON.stringify(a.slice(1)));
        wszystkieKod.add(h);
        if (!znane.has(h) && !kw.ok(h)) { czeka.push(doms[0] + " " + R.name); skipped++; continue; }
      }
      const inc = doms.filter((d) => !d.startsWith("~") && okDom(d)).filter((d) => f === "lists/custom.txt" || !wrazliwa(d) || (wrazliwych++, false))
        .filter((d) => !kraj || !/(^|\.)youtube(-nocookie)?\.(com|\*)$/.test(d)); // YouTube tylko z list uBO
      const excl = doms.filter((d) => d.startsWith("~")).map((d) => d.slice(1));
      if (!inc.length) { skipped++; continue; }
      const F = files.get(R.key) || { R, args: [], keys: new Map(), map: {} };
      files.set(R.key, F);
      const key = JSON.stringify(a.slice(1));
      if (!F.keys.has(key)) { F.keys.set(key, F.args.length); F.args.push(a.slice(1)); }
      const ai = F.keys.get(key);
      for (const d of inc) (F.map[d] ||= []).push(excl.length ? [ai, excl] : ai);
      n++;
    }
  };
  for (const [f, trusted] of SRC) wczytaj(f, trusted, files, exc);
  // wyjątki #@#+js(...) → wykluczenia przy pasujących wpisach (#@#+js() = żadnych scriptletów na domenie)
  const wyjatki = (files, exc) => {
    for (const [host, key, args] of exc) {
      if (!key) continue;
      const F = files.get(key);
      if (!F || !F.keys.has(args)) continue;
      const ai = F.keys.get(args);
      for (const h of Object.keys(F.map)) if (host === h || host.endsWith("." + h)) F.map[h] = F.map[h].map((x) => (x === ai ? [ai, [host]] : Array.isArray(x) && x[0] === ai ? [ai, [...x[1], host]] : x));
    }
    return exc.filter((e) => e[1] === null && e[2] === null).map((e) => e[0]);
  };
  const noAll = wyjatki(files, exc);
  // Jeden pakiet na świat wykonania (MAIN / ISOLATED), jak w uBOL: wstrzykiwany na każdej stronie, sam sprawdza
  // domenę (szybkie wyszukiwanie w tekście, dane parsowane tylko gdy domena pasuje). Bez tysięcy wzorców adresów
  // w manifeście – te potrafiły wywołać awarię Chrome (skok pamięci przy wczytywaniu wtyczki).
  const dir = path.join(OUT, "scriptlets");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const registry = [];
  let nDom = 0;
  // 3.35: pakiet podzielony na części wg nazwy strony. Wcześniej KAŻDA strona i każda jej ramka wczytywała cały spis (1,5 MB tekstu,
  // ok. 27 ms na stronę – połowa kosztu całej wtyczki). Teraz przeglądarka dołącza tylko część z nazwami na tę samą literę:
  // include_globs "*://al*" i "*.al*". To nie są tysiące wzorców w "matches" (awaria z 2.7) – matches zostaje <all_urls>.
  // Nazwa = człon przed końcówką ("sport.wp.pl" → "wp", "google.*" → "google"), więc wszystkie reguły jednej strony są w jednej części.
  const nazwa = (d) => {
    const p = d.split(".");
    let i = p.length - 2;
    if (i > 0 && p[p.length - 1].length === 2 && /^(co|com|net|org|gov|edu|ac|or|ne|go|info|biz)$/.test(p[i])) i--;
    return p[i];
  };
  // Litery, które trafiają się w prawie każdym adresie (www., .com, .pl, .html…) – tam wzorce po dwie litery, cała reszta po jednej
  const CZESTE = /^[wcpohnd]/;
  const CZESC = 45000; // docelowa wielkość danych jednej części (znaki)
  const naDomeny = (W) => { // domena -> [[scriptlet, argumenty, wyjątki]]
    const M = new Map();
    for (const F of W) for (const [d, list] of Object.entries(F.map)) {
      if (/^\d+\.\d+\.\d+\.\d+$/.test(d)) continue;
      if (!M.has(d)) M.set(d, []);
      for (const e of list) M.get(d).push(typeof e === "number" ? [F, e] : [F, e[0], e[1]]);
    }
    return M;
  };
  // gotowy plik ze scriptletami dla podanych domen
  const kodPliku = (M, domeny, noAll) => {
    const fnSrc = new Map(); // nazwa funkcji -> kod (bez powtórzeń wspólnych zależności)
    const calls = [], ci = new Map(), A = [], aKey = new Map();
    const groups = new Map();
    for (const d of domeny) {
      const uniq = [...new Set(M.get(d).map(([F, e, ex]) => {
        if (!ci.has(F)) { ci.set(F, calls.push(F.R.call) - 1); for (const [nm, c] of F.R.parts) if (!fnSrc.has(nm)) fnSrc.set(nm, zwiezle(c)); }
        const k = JSON.stringify(F.args[e]);
        if (!aKey.has(k)) { aKey.set(k, A.length); A.push(F.args[e]); }
        return ci.get(F) + ":" + aKey.get(k) + (ex ? "!" + ex.join("|") : "");
      }))].join(",");
      if (!groups.has(uniq)) groups.set(uniq, []);
      groups.get(uniq).push(d);
    }
    // dane jako zwykły tekst czytany punktowo (3.32): domeny o tych samych regułach w jednej grupie
    //   "\n#skrypt:argumenty!wyjątek|wyjątek,…\ndomena\ndomena…", a argumenty w osobnych wierszach "\nnumer\t[…]".
    const idx = [...groups].map(([g, l]) => "\n#" + g + "\n" + l.join("\n")).join("") + "\n";
    const argv = A.map((a, i) => "\n" + i + "\t" + JSON.stringify(a)).join("") + "\n";
    // same znaki ASCII: przeglądarka trzyma wtedy skrypt po 1 bajcie na znak zamiast po 2
    const ascii = (t) => t.replace(/[\u0080-\uffff]/g, (ch) => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0"));
    const lit = (t) => ascii(JSON.stringify(t));
    return `// Generated by build.mjs - do not edit. Scriptlets: uBlock Origin, (c) Raymond Hill and contributors (github.com/gorhill/uBlock);
// AdGuard Scriptlets, (c) AdGuard Software Ltd. (github.com/AdguardTeam/Scriptlets). GPL-3.0. Comments removed and code combined by AdKick.
(function () {
  var h = location.hostname;
  if (!h) { try { h = window.top.location.hostname; } catch (e) {} }
  if (!h) return;
  var IDX = ${lit(idx)};
  var lab = h.split("."), keys = [];
  for (var k = 0; k < lab.length; k++) {
    keys.push(lab.slice(k).join("."));
    // "name.*": name + 1-2 label suffix (example.pl, example.com.pl)
    for (var t = k + 1; t < lab.length && lab.length - t <= 2; t++) keys.push(lab.slice(k, t).join(".") + ".*");
  }
  var hits = [];
  for (var i = 0; i < keys.length; i++) {
    for (var at = -1; (at = IDX.indexOf("\\n" + keys[i] + "\\n", at + 1)) >= 0;) {
      var g = IDX.lastIndexOf("\\n#", at);
      hits.push(IDX.slice(g + 2, IDX.indexOf("\\n", g + 1)));
    }
  }
  if (!hits.length) return;
  // banks, payments, government, mail, sign-in pages: no scriptlets, even through a rule for the parent domain
  if (${ascii(String(WRAZLIWE))}.test(h)) return;
  var under = function (x) {
    if (x.slice(-2) === ".*") { var p = x.slice(0, -2), j = h.indexOf(p + "."); return j >= 0 && (j === 0 || h[j - 1] === ".") && h.slice(j + p.length + 1).split(".").length <= 2; }
    return h === x || h.slice(-x.length - 1) === "." + x;
  };
  var NO = ${lit(noAll)};
  for (var n = 0; n < NO.length; n++) if (under(NO[n])) return;
  var ARGS = ${lit(argv)};
  var todo = [], seen = {};
  for (var q = 0; q < hits.length; q++) {
    var l = hits[q].split(",");
    for (var j = 0; j < l.length; j++) {
      var x = l[j].split("!"), key = x[0];
      if (seen[key] || (x[1] && x[1].split("|").some(under))) continue;
      seen[key] = 1;
      var ca = key.split(":"), s = ARGS.indexOf("\\n" + ca[1] + "\\t") + ca[1].length + 2;
      todo.push([+ca[0], JSON.parse(ARGS.slice(s, ARGS.indexOf("\\n", s)))]);
    }
  }
  if (!todo.length) return;
  // site paused in the AdKick popup (flag set by cosmetic.js): page scripts stay off too
  try { if (localStorage.getItem("adk_stop")) { document.documentElement.setAttribute("data-adk-stop", ""); return; } } catch (e) {}
  var scriptletGlobals = {};
${ascii([...fnSrc.values()].join("\n"))}
  var C = [${ascii(calls.join(",\n"))}];
  for (var z = 0; z < todo.length; z++) { try { C[todo[z][0]](todo[z][1]); } catch (e) {} }
})();
`;
  };
  for (const world of ["MAIN", "ISOLATED"]) {
    const W = [...files.values()].filter((F) => F.R.world === world);
    if (!W.length) continue;
    const M = naDomeny(W);
    nDom += M.size;
    const grupy = new Map(); // wzorzec (1–2 znaki) -> domeny
    for (const d of M.keys()) {
      const n = nazwa(d) + ".", k = CZESTE.test(n) ? n.slice(0, 2) : n.slice(0, 1);
      if (!grupy.has(k)) grupy.set(k, []);
      grupy.get(k).push(d);
    }
    const waga = (l) => l.reduce((s, d) => s + d.length + 30 * M.get(d).length, 0);
    const czesci = [];
    // "co", "pl", "or", "ne", "ww", "ht"… (końcówki) osobno, bo pasują najczęściej; pozostałe dwuliterowe łączone do CZESC
    const KONC = /^(co|pl|or|ne|ww|ht|ph|de|cz|ch|cn|cl|cc|cs|pn|pt|no|nl|dk|hu|hr)$/;
    for (const [k, l] of [...grupy].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      const last = czesci[czesci.length - 1], w = waga(l);
      if (k.length === 2 && !KONC.test(k) && last && last.lacz && last.lit === k[0] && last.w + w < CZESC) { last.wz.push(k); last.d.push(...l); last.w += w; }
      else czesci.push({ wz: [k], d: [...l], w, lit: k[0], lacz: k.length === 2 && !KONC.test(k) });
    }
    let kb = 0, maxKb = 0, wzorcow = 0;
    czesci.forEach((cz, nr) => {
      const file = "scriptlets/" + world.toLowerCase() + "-" + String(nr + 1).padStart(2, "0") + ".js";
      const code = kodPliku(M, cz.d, noAll);
      fs.writeFileSync(path.join(OUT, file), code);
      const globs = cz.wz.flatMap((k) => ["*://" + k + "*", "*." + k + "*"]);
      registry.push({ file, world, globs });
      kb += code.length / 1024; maxKb = Math.max(maxKb, code.length / 1024); wzorcow += globs.length;
    });
    console.log("scriptlety", world, "skryptów", W.length, "domen", M.size, "części", czesci.length, "wzorców", wzorcow, "KB razem", Math.round(kb), "największa", Math.round(maxKb));
  }
  fs.writeFileSync(path.join(dir, "registry.json"), JSON.stringify(registry));
  // 3.45: scriptlety krajów – jeden plik na kraj i świat; background.js rejestruje je tylko przy włączonym pakiecie
  for (const r of regiony) {
    const fs2 = new Map(), ex2 = [], opis = [];
    wczytaj("lists/" + plikListy(r.id), false, fs2, ex2, true);
    // te same reguły są już w głównych listach
    for (const [k, F] of fs2) for (const [d, l] of Object.entries(F.map)) {
      const G = files.get(k), g = G?.map[d];
      if (g) F.map[d] = l.filter((e) => { const i = G.keys.get(JSON.stringify(F.args[typeof e === "number" ? e : e[0]])); return i === undefined || !g.some((x) => (typeof x === "number" ? x : x[0]) === i); });
      if (!F.map[d].length) delete F.map[d];
    }
    const no2 = wyjatki(fs2, [...exc, ...ex2]);
    for (const world of ["MAIN", "ISOLATED"]) {
      const M = naDomeny([...fs2.values()].filter((F) => F.R.world === world));
      if (!M.size) continue;
      const code = kodPliku(M, [...M.keys()], no2);
      fs.writeFileSync(path.join(OUT, "regiony", r.id, world.toLowerCase() + ".js"), code);
      opis.push(world + " domen " + M.size + " KB " + Math.round(code.length / 1024));
    }
    console.log("scriptlety", r.id + ":", opis.join(", ") || "brak");
  }
  // spis dla background.js (update.mjs wpisuje go do środka): co jest w paczce i dla jakich języków
  fs.writeFileSync(path.join(OUT, "regiony", "index.json"), JSON.stringify(REGIONY.filter((r) => fs.existsSync(path.join(OUT, "rulesets", r.id + ".json"))).map((r) => {
    const jest = (f) => fs.existsSync(path.join(OUT, f));
    return { id: r.id, lang: r.lang, ...(jest("regiony/" + r.id + "/ogolne.json") ? { k: 1 } : {}), ...(jest("rulesets/regex/" + r.id + ".json") ? { r: 1 } : {}),
      js: ["main", "isolated"].filter((w) => jest("regiony/" + r.id + "/" + w + ".js")) };
  })));
  kw.zapisz();
  if (process.env.ZATWIERDZ) fs.writeFileSync("lists/zatwierdzone.json", JSON.stringify([...wszystkieKod].sort(), null, 0) + "\n");
  console.log("bezpieczeństwo: reguły z kodem", wszystkieKod.size, "w kwarantannie", czeka.length, czeka.slice(0, 8).join("; "), "| pominięte na stronach wrażliwych", wrazliwych);
  console.log("scriptlety: pominięte reguły wstrzymujące start filmu (/get_watch):", ytStream);
  console.log("scriptlety: reguł", n, "pominiętych", skipped, "rodzajów", files.size, "(uBO:", [...files.keys()].filter((k) => k.startsWith("u:")).length + ")",
    "domen", nDom, "wyjątków", exc.length, "nieznane:", JSON.stringify(why));
  const { applyRegistry } = await import("./lib-manifest.mjs");
  if (fs.existsSync(path.join(OUT, "manifest.json"))) console.log("manifest: wpisano", applyRegistry(OUT), "skryptów");
}
