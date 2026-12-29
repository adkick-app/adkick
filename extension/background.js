// Service worker: kosmetyka (ukrywanie reklam) wstrzykiwana tylko gdy pasuje do strony, pauza na stronie,
// globalny wyłącznik i licznik blokad na ikonie.
// wszystkie zestawy reguł z manifestu (listy są dzielone na części: easylist_1, easylist_2…)
const RULESETS = (chrome.runtime.getManifest().declarative_net_request?.rule_resources || []).filter((r) => r.enabled).map((r) => r.id);
const dnr = chrome.declarativeNetRequest;
// Wersja wpisywana przy budowie. Chrome trzyma własną kopię TEGO pliku: po podmianie wtyczki przy zamkniętej przeglądarce
// działał dalej stary proces w tle (na laptopie: z wersji 3.15 przy plikach 3.31), a z nim stare aktualizacje. Odświeża go dopiero
// chrome.runtime.reload() – robimy to raz na wersję (tu albo, gdy kopia jest starsza niż 3.33, w naprawa.js).
const WERSJA = "dev";
//#POZA-SKLEPEM
if (WERSJA !== "dev" && chrome.runtime.getManifest().version !== WERSJA) chrome.storage.local.get({ swFixed: "" }).then(async (o) => {
  const v = chrome.runtime.getManifest().version;
  if (o.swFixed === v) return;
  await chrome.storage.local.set({ swFixed: v, przeladAt: Date.now() });
  chrome.runtime.reload();
}).catch(() => {});

//#KONIEC
// ---------- Listy dla innych krajów (3.45) ----------
// Pakiet kraju = zestaw reguł sieciowych (w manifeście wyłączony) + regiony/<id>/ (reguły stron, ogólne, scriptlety). Działa tylko dla języków
// ustawionych w przeglądarce (chrome://settings/languages); wyłącznik w okienku: feat.region. Spis wpisuje update.mjs przy budowie:
// { id, lang: [języki], k: są reguły stron, r: są reguły regex, js: ["main", "isolated"] }.
const REGIONY = [];
const REGION_MAX = 6; // Firefox pozwala włączyć 20 zestawów, 12 zajmują główne
let regP = null;
const jezyki = () => chrome.i18n.getAcceptLanguages().catch(() => navigator.languages || []).then((l) => [...new Set(l.map((x) => x.toLowerCase().split("-")[0]))]);
const dlaJezykow = async () => { const l = await jezyki(); return l.flatMap((j) => REGIONY.filter((r) => r.lang.includes(j))).filter((r, i, a) => a.indexOf(r) === i).slice(0, REGION_MAX); };
// pakiety włączone teraz (raz na wybudzenie procesu w tle)
const regiony = () => (regP ||= (REGIONY.length ? Promise.all([dlaJezykow(), chrome.storage.local.get({ feat: {} })]).then(([l, o]) => (o.feat.region === false ? [] : l)) : Promise.resolve([])).catch(() => []));
const syncRegiony = async () => {
  if (!REGIONY.length) return;
  regP = null;
  const s = await loadState(), l = s.off ? [] : await regiony(), chce = l.map((r) => r.id);
  const { regOst = "" } = await chrome.storage.local.get("regOst");
  if (regOst !== chce.join()) { await forgetAll(); await chrome.storage.local.set({ regOst: chce.join() }); } // zmiana języka: pamięć stron od nowa
  const on = (await dnr.getEnabledRulesets()).filter((id) => REGIONY.some((r) => r.id === id));
  const plus = chce.filter((id) => !on.includes(id)), minus = on.filter((id) => !chce.includes(id));
  if (minus.length) await dnr.updateEnabledRulesets({ disableRulesetIds: minus }).catch(() => {});
  for (const id of plus) await dnr.updateEnabledRulesets({ enableRulesetIds: [id] }).catch(() => {}); // osobno: jeden odrzucony nie blokuje reszty
  // scriptlety: rejestracja trwa do aktualizacji wtyczki
  const js = l.flatMap((r) => r.js.map((w) => ({ id: "reg-" + r.id + "-" + w, js: ["regiony/" + r.id + "/" + w + ".js"], matches: ["<all_urls>"], runAt: "document_start", allFrames: true, world: w === "main" ? "MAIN" : "ISOLATED", persistAcrossSessions: true })));
  const jest = (await chrome.scripting.getRegisteredContentScripts()).map((x) => x.id).filter((id) => id.startsWith("reg-"));
  const zbedne = jest.filter((id) => !js.some((x) => x.id === id)), nowe = js.filter((x) => !jest.includes(x.id));
  if (zbedne.length) await chrome.scripting.unregisterContentScripts({ ids: zbedne });
  if (nowe.length) await chrome.scripting.registerContentScripts(nowe);
};
// wyłącznik w okienku działa od razu
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === "local" && ch.feat && (ch.feat.oldValue?.region === false) !== (ch.feat.newValue?.region === false)) { regP = null; konfQ = konfQ.then(syncRegiony).then(syncRegexRules).catch(() => {}); }
});

// ---------- Dane kosmetyki (ładowane leniwie po wybudzeniu) ----------
let dataP = null;
const getJSON = (f) => fetch(chrome.runtime.getURL(f)).then((r) => (f.endsWith(".css") ? r.text() : r.json())).catch(() => (f.endsWith(".css") ? "" : {}));
// (ogólny CSS "zawsze" + extra.css są statyczne w manifeście – przeglądarka dołącza je od pierwszej klatki)
const pusty = (x) => (x.c && x.i ? x : { i: {}, c: {} });
const loadIndex = () => (dataP ||= getJSON("generic-index.json").then(pusty));
const ogolneP = new Map(); // pakiet kraju → jego ogólne reguły
const loadIndeksy = async () => {
  const l = (await regiony()).filter((r) => r.k);
  for (const r of l) if (!ogolneP.has(r.id)) ogolneP.set(r.id, getJSON("regiony/" + r.id + "/ogolne.json").then(pusty));
  return Promise.all([loadIndex(), ...l.map((r) => ogolneP.get(r.id))]);
};
// 3.35: reguły stron w 64 małych plikach (cosmetic/00–63.json) – proces w tle po każdym wybudzeniu rozpakowywał 2,2 MB danych
// wszystkich stron świata, zanim odpowiedział jednej. Numer pliku liczy się z nazwy domeny (tak samo w build.mjs).
const koszyk = (d) => { let n = 0; for (let i = 0; i < d.length; i++) n = (n * 31 + d.charCodeAt(i)) >>> 0; return n % 64; };
const koszP = new Map();
const loadKosz = (dir, n) => {
  const f = dir + "/" + String(n).padStart(2, "0") + ".json";
  if (!koszP.has(f)) koszP.set(f, getJSON(f));
  return koszP.get(f);
};
const loadHost = async (host) => {
  const l = suffixes(host), d = { hosts: {}, exc: {}, proc: {} };
  // pakiety krajów mają po 8 plików zamiast 64 (build/regiony.mjs, KOSZE)
  const zr = [["cosmetic", 64], ...(await regiony()).filter((r) => r.k).map((r) => ["regiony/" + r.id, 8])];
  await Promise.all(zr.flatMap(([dir, ile]) => l.map(async (h) => {
    const x = await loadKosz(dir, koszyk(h) % ile);
    for (const [n, z, key] of [["hosts", x.h, h], ["exc", x.e, h], ["proc", x.p, h], ["proc", x.p, "~" + h]]) if (z && Object.prototype.hasOwnProperty.call(z, key)) d[n][key] = d[n][key] ? d[n][key].concat(z[key]) : z[key];
  })));
  return d;
};

const suffixes = (host) => {
  const p = String(host || "").toLowerCase().split(".");
  const out = [];
  for (let i = 0; i < p.length - 1; i++) out.push(p.slice(i).join("."));
  return out;
};
const exceptionsFor = (d, host) => {
  const ex = new Set();
  for (const h of suffixes(host)) for (const s of d.exc[h] || []) ex.add(s);
  return ex;
};
const rule = (sels) => sels.map((s) => s + "{display:none!important}").join("\n");
// składnia, której CSS przeglądarki nie zna (wymaga ExtendedCss)
const EXT_SYNTAX = /:(-abp-[a-z-]+|has-text|contains|matches-css(-before|-after)?|xpath|upward|nth-ancestor|remove|matches-attr|matches-property|matches-path|min-text-length|watch-attr|others|if|if-not|scope)\b|\{\s*remove\s*:/;

// ---------- Pauza (strony wyłączone przez użytkownika) i globalny wyłącznik ----------
let stateP = null;
const loadState = () => (stateP ||= chrome.storage.local.get({ paused: [], off: false }).then((s) => ({ paused: new Set(s.paused), off: !!s.off })));
const isPaused = async (host) => {
  const s = await loadState();
  return s.off || suffixes(host).some((h) => s.paused.has(h));
};
const PAUSE_BASE = 1000; // id reguł dynamicznych pauzy
const syncPauseRules = async () => {
  const s = await loadState();
  const old = (await dnr.getDynamicRules()).filter((r) => r.id >= PAUSE_BASE && r.id < REGEX_BASE).map((r) => r.id);
  // druga reguła (3.57): Firefox nie zalicza do strony zapytań wysyłanych w tle (sendBeacon) i na wstrzymanej stronie dalej je blokował
  const add = [...s.paused].flatMap((h, i) => [{
    id: PAUSE_BASE + 2 * i,
    priority: 100000,
    action: { type: "allowAllRequests" },
    condition: { requestDomains: [h], resourceTypes: ["main_frame", "sub_frame"] },
  }, {
    id: PAUSE_BASE + 2 * i + 1,
    priority: 100000,
    action: { type: "allow" },
    condition: { initiatorDomains: [h] },
  }]);
  if (!old.length && !add.length) return; // nic do zmiany – nie dotykamy reguł
  await dnr.updateDynamicRules({ removeRuleIds: old, addRules: add });
};
// Reguły z wyrażeniami regularnymi (z list uBOL): dodawane dynamicznie, każda sprawdzona przez Chrome –
// niepoprawna statyczna reguła regex uniemożliwiłaby wczytanie całej wtyczki.
const REGEX_BASE = 500000;
const syncRegexRules = async () => {
  const s = await loadState();
  const cur = (await dnr.getDynamicRules()).filter((r) => r.id >= REGEX_BASE).map((r) => r.id);
  const stamp = await fetch(chrome.runtime.getURL("build-stamp.json"), { cache: "no-store" }).then((r) => r.json()).catch(() => null);
  const ver = (stamp && stamp.version) || "?";
  const { regexVer } = await chrome.storage.local.get({ regexVer: "" });
  if (s.off) {
    if (cur.length) await dnr.updateDynamicRules({ removeRuleIds: cur });
    await chrome.storage.local.set({ regexVer: "" });
    return;
  }
  const kraje = (await regiony()).filter((r) => r.r).map((r) => "rulesets/regex/" + r.id + ".json"), wer = [ver, ...kraje].join();
  if (cur.length && regexVer === wer) return; // już dodane dla tej wersji i tych krajów
  const files = [...(await fetch(chrome.runtime.getURL("rulesets/regex/index.json")).then((r) => r.json()).catch(() => [])), ...kraje];
  const add = [];
  for (const f of files) {
    const rules = await fetch(chrome.runtime.getURL(f)).then((r) => r.json()).catch(() => []);
    for (const r of rules) {
      if (add.length >= 900) break; // limit Chrome: 1000 dynamicznych reguł regex
      try {
        const ok = !dnr.isRegexSupported || (await dnr.isRegexSupported({ regex: r.condition.regexFilter, isCaseSensitive: !!r.condition.isUrlFilterCaseSensitive })).isSupported;
        if (ok) add.push({ ...r, id: REGEX_BASE + add.length });
      } catch (_) {}
    }
  }
  try {
    await dnr.updateDynamicRules({ removeRuleIds: cur, addRules: add });
  } catch (_) { // awaryjnie połówkami: pomija tylko reguły, których przeglądarka nie przyjmie (pojedynczo trwało to zbyt długo)
    await dnr.updateDynamicRules({ removeRuleIds: cur }).catch(() => {});
    const half = async (l) => {
      if (!l.length) return;
      try { await dnr.updateDynamicRules({ addRules: l }); }
      catch (_) { if (l.length > 1) { const m = l.length >> 1; await half(l.slice(0, m)); await half(l.slice(m)); } }
    };
    await half(add);
  }
  await chrome.storage.local.set({ regexVer: wer });
};
const saveState = async () => {
  const s = await loadState();
  await chrome.storage.local.set({ paused: [...s.paused], off: s.off });
};
const siteOf = (host) => String(host || "").toLowerCase().replace(/^www\./, "");

// ---------- Wstrzykiwanie CSS (origin USER: strona nie nadpisze ani nie usunie) ----------
const inject = async (sender, css) => {
  if (!css) return "";
  const target = { tabId: sender.tab.id };
  if (sender.documentId) target.documentIds = [sender.documentId];
  else target.frameIds = [sender.frameId || 0];
  try {
    await chrome.scripting.insertCSS({ target, css, origin: "USER" });
    return "";
  } catch (_) {
    return css; // awaryjnie: skrypt treści doda <style>
  }
};

const injectProc = async (sender, rules) => {
  const target = { tabId: sender.tab.id };
  if (sender.documentId) target.documentIds = [sender.documentId];
  else target.frameIds = [sender.frameId || 0];
  try {
    await chrome.scripting.executeScript({ target, files: ["lib/extended-css.js"], injectImmediately: true });
    await chrome.scripting.executeScript({
      target, injectImmediately: true, args: [rules],
      func: (rules) => {
        if (self.__ytxExt || typeof ExtendedCss !== "function") return;
        const ok = rules.filter((r) => { try { return ExtendedCss.validate(r.slice(0, r.lastIndexOf("{")).trim()).ok; } catch (_) { return false; } });
        if (!ok.length) return;
        try { self.__ytxExt = new ExtendedCss({ styleSheet: ok.join("\n") }); self.__ytxExt.apply(); } catch (_) {}
      },
    });
  } catch (_) {}
};

// Pamięć CSS ostatnich ~300 stron (czytana przez cosmetic.js bez budzenia service workera)
// 3.36: zapisy po kolei. Strona i jej ramki zgłaszają się naraz, a każdy zapis czytał i nadpisywał ten sam spis stron – wpisy
// wypadały ze spisu i zostawały w pamięci na zawsze (limit 10 MB; po jego przekroczeniu nie zapisałaby się nawet pauza strony).
const CACHE_MAX = 300;
let memQ = Promise.resolve();
const poKolei = (f) => (memQ = memQ.then(f).catch(() => {}));
// wszystkie klucze pamięci stron, także te spoza spisu
const memKeys = async (re) => {
  const l = chrome.storage.local;
  return (l.getKeys ? await l.getKeys() : Object.keys(await l.get(null))).filter((k) => re.test(k));
};
const remember = (host, css, txt) => poKolei(async () => {
  try {
    const k = "c:" + host, kt = "t:" + host;
    const { cidx = [], [k]: old, [kt]: oldT = [] } = await chrome.storage.local.get(["cidx", k, kt]);
    if (JSON.stringify(oldT) !== JSON.stringify(txt)) { if (txt.length) await chrome.storage.local.set({ [kt]: txt }); else await chrome.storage.local.remove(kt); }
    if (old === css && cidx.includes(host)) return;
    const idx = cidx.filter((h) => h !== host);
    idx.push(host);
    const drop = idx.length > CACHE_MAX ? idx.splice(0, idx.length - CACHE_MAX) : [];
    if (drop.length) await chrome.storage.local.remove(drop.flatMap((h) => ["c:" + h, "g:" + h, "t:" + h]));
    await chrome.storage.local.set({ cidx: idx, [k]: css });
  } catch (_) { await zapomnij(); } // brak miejsca: pamięć stron odbuduje się sama, ustawienia muszą mieć gdzie się zapisać
});
// Ogólne reguły, które zadziałały na tej stronie – przy następnej wizycie stosowane od pierwszej klatki
const rememberGen = (host, sels) => poKolei(async () => {
  try {
    const k = "g:" + host;
    const { [k]: old = "" } = await chrome.storage.local.get(k);
    const have = new Set(old ? old.split("\n") : []);
    let added = false;
    for (const s of sels) { const line = s + "{display:none!important}"; if (!have.has(line)) { have.add(line); added = true; } }
    if (!added) return;
    const css = [...have].join("\n");
    if (css.length > 60000) return; // strony z ogromną liczbą reguł – bez pamięci
    await chrome.storage.local.set({ [k]: css });
  } catch (_) {}
});
// Po aktualizacji filtrów: pamięć CSS stron ("c:") ZOSTAJE – dzięki niej reklamy są ukryte od pierwszej klatki
// (wcześniej czyszczona przy każdej aktualizacji, a te są kilka razy dziennie → po każdej reklamy migały na
// każdej stronie). Service worker i tak przelicza CSS przy każdej wizycie i nadpisuje pamięć.
// Czyścimy tylko zapamiętane reguły ogólne ("g:"), bo mogły zniknąć z list.
const forgetGen = () => poKolei(async () => {
  const { cidx = [] } = await chrome.storage.local.get("cidx"), s = new Set(cidx);
  await chrome.storage.local.remove((await memKeys(/^[cgt]:/)).filter((k) => k[0] === "g" || !s.has(k.slice(2)))); // i osierocone wpisy sprzed 3.36
});
const zapomnij = async () => chrome.storage.local.remove(await memKeys(/^([cgt]:|cidx$)/));
const forgetAll = () => poKolei(zapomnij);

// 3.37: większość reguł proceduralnych obsługuje sam cosmetic.js (szybkie selektory przeglądarki + sprawdzenie kilku trafień). ExtendedCss
// liczył je w JavaScripcie dla każdego elementu, od nowa przy każdej zmianie strony (wp.pl: ok. 0,25 s za każdym razem).
// Obsługiwane: A:has(B:has-text(T)), A:has-text(T), A:matches-css(P: W)…, z działaniem „ukryj” albo „usuń”. Wynik:
// { a: A, b: B albo brak, k: B bezpośrednio w A, t: [wyrażenie, flagi], s: [[właściwość, wartość]], e: 1 = krótka etykieta (/^…$/) }.
// Czegokolwiek innego nie zgadujemy – zwracamy null i regułę dostaje ExtendedCss.
const nawias = (s, i) => { // koniec nawiasu otwartego na pozycji i; pomija napisy i wyrażenia /…/
  let d = 0, q = "";
  for (; i < s.length; i++) {
    const c = s[i];
    if (c === "\\") { i++; continue; }
    if (q) { if (c === q) q = ""; continue; }
    if (c === '"' || c === "'" || (c === "/" && s[i - 1] === "(")) q = c;
    else if (c === "(") d++;
    else if (c === ")" && !--d) return i;
  }
  return -1;
};
const STYLE_OK = /^(position|z-index|order|opacity|float|clear|color|cursor|pointer-events|background(-image|-color)?)$/; // te same także po ukryciu elementu
const zwykly = (x) => !EXT_SYNTAX.test(x) && !/:has\((?:[^()]|\([^()]*\))*:has\(/.test(x) && !/:(is|where|not)\([^)]*:has\(/.test(x);
const napis = (x) => { // argument has-text: /wyrażenie/flagi albo zwykły tekst
  const m = /^\/(.+)\/([a-z]*)$/.exec(x);
  if (m) { try { new RegExp(m[1], m[2]); } catch (_) { return null; } return /[gy]/.test(m[2]) ? null : [m[1], m[2]]; }
  return x && !/^["'\/]/.test(x) ? [x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), ""] : null;
};
const poNapisie = (r) => {
  const c = r.lastIndexOf("{"), dz = r.slice(c).replace(/\s+/g, "");
  if (c < 1 || !/^\{(display:none!important|remove:true);?\}$/.test(dz)) return null;
  const s = r.slice(0, c).trim(), w = {};
  let i = s.search(EXT_SYNTAX);
  if (i < 1) return null;
  // A:has(> B:has-text(T))
  if (s.startsWith(":has-text(", i)) {
    for (let p = s.indexOf(":has("); p >= 0 && p < i; p = s.indexOf(":has(", p + 1)) {
      const e = nawias(s, p + 4);
      if (e < i) continue; // zamknięte przed napisem – zwykły CSS
      const j = nawias(s, i + 9);
      if (e !== s.length - 1 || j !== e - 1 || p < 1) return null;
      const m = /^\s*(>?)\s*([^]*)$/.exec(s.slice(p + 5, i));
      w.a = s.slice(0, p); w.b = m[2].trim() || "*"; if (m[1]) w.k = 1; w.t = napis(s.slice(i + 10, j));
      if (/[>+~\s]$/.test(w.a) || /[>+~]$/.test(w.b) || /[+~,]/.test(w.b[0]) || w.b.includes(",") || w.b.includes(":has(") || !w.t || !zwykly(w.a) || !zwykly(w.b)) return null;
      if (!w.a.includes(",")) { if (/^\^\\s\*[^]{2,70}\\s\*\$$/.test(w.t[0]) && !/^(style|script)\b/.test(w.b)) w.e = 1; return w; }
      return null;
    }
  }
  // A:has-text(T) / A:matches-css(P: W)…
  w.a = s.slice(0, i);
  if (/[>+~\s]$/.test(w.a) || w.a.includes(",") || !zwykly(w.a)) return null;
  while (i < s.length) {
    const m = /^:(has-text|matches-css)\(/.exec(s.slice(i));
    if (!m) return null;
    const j = nawias(s, i + m[0].length - 1), x = s.slice(i + m[0].length, j);
    if (j < 0) return null;
    if (m[1] === "has-text") { if (w.t || !(w.t = napis(x))) return null; }
    else { const y = /^\s*([a-z-]+)\s*:\s*([\w#.%() ,-]+?)\s*$/.exec(x); if (!y || !STYLE_OK.test(y[1])) return null; (w.s ||= []).push([y[1], y[2]]); }
    i = j + 1;
  }
  if (w.t && !w.s && /^\^\\s\*[^]{2,70}\\s\*\$$/.test(w.t[0])) w.e = 1;
  return w;
};

const onInit = async (msg, sender) => {
  const host = String(msg.host || "");
  // 3.57: nowa strona w karcie = tekst wpisany na poprzedniej już nie istnieje (karta po jednym wyszukiwaniu nie zasypiała nigdy)
  if (msg.nowa && sender.tab && !sender.frameId) sessionStore.remove(dirtyKey(sender.tab.id)).catch(() => {});
  const [stop, d] = await Promise.all([isPaused(host), loadHost(host)]);
  if (stop) return { paused: true, w: WERSJA };
  const ex = exceptionsFor(d, host);
  const sel = [];
  for (const h of suffixes(host)) for (const s of d.hosts[h] || []) if (!ex.has(s)) sel.push(s);
  // Reguły z listy "proceduralnych", które przeglądarka rozumie sama (np. "body{overflow:auto}", ":has()"),
  // idą do zwykłego CSS: działają od pierwszej klatki i nic nie kosztują. ExtendedCss tylko dla prawdziwie
  // proceduralnych (:has-text, :matches-css, :xpath…) – inaczej przy każdej zmianie strony przepisywał style tysięcy elementów.
  const pr = [], native = [], no = new Set(suffixes(host).flatMap((h) => d.proc["~" + h] || [])); // „poza tą domeną”
  for (const h of suffixes(host)) for (const r of d.proc[h] || []) {
    if (no.has(r)) continue;
    const n = r.replace(/:-abp-has\(/g, ":has("); // :-abp-has z samym zwykłym CSS w środku = natywne :has()
    if (EXT_SYNTAX.test(n)) pr.push(r); else native.push(n);
  }
  const css = rule(sel) + (native.length ? "\n" + native.join("\n") : "");
  const txt = [], ext = [];
  for (const r of pr) { const n = poNapisie(r); if (n) txt.push(n); else if (r[0] !== "^") ext.push(r); } // „^” = reguły dla kodu strony, w przeglądarce nie działają
  const res = { paused: false, w: WERSJA, css: await inject(sender, css), txt };
  remember(host, css, txt);
  // Reguły proceduralne (np. "ukryj blok z napisem REKLAMA") – biblioteka AdGuard ExtendedCss, tylko gdy są dla tej domeny
  if (ext.length) injectProc(sender, ext);
  return res;
};

const onGeneric = async (msg, sender) => {
  const [d, indeksy] = await Promise.all([loadHost(msg.host), loadIndeksy()]);
  const ex = exceptionsFor(d, msg.host);
  const sel = [];
  for (const t of msg.toks || []) {
    const kind = t[0], name = t.slice(1);
    for (const idx of indeksy) {
      const zb = kind === "i" ? idx.i : idx.c;
      if (!Object.prototype.hasOwnProperty.call(zb, name)) continue;
      for (const v of zb[name]) {
        const s = v === 1 ? (kind === "i" ? "#" : ".") + name : v;
        if (!ex.has(s)) sel.push(s);
      }
    }
  }
  if (!sel.length) return { n: 0 };
  rememberGen(String(msg.host || ""), sel);
  return { n: sel.length, css: await inject(sender, rule(sel)) };
};

const status = async (host) => {
  const s = await loadState();
  const site = siteOf(host);
  return {
    site,
    off: s.off,
    paused: suffixes(host).some((h) => s.paused.has(h)),
    rulesets: await dnr.getEnabledRulesets(),
    regiony: { jezyki: (await jezyki()).filter((j) => REGIONY.some((r) => r.lang.includes(j))), on: (await regiony()).map((r) => r.id) },
    stamp: await readFile("build-stamp.json"),
    updateReady: (await chrome.storage.local.get({ updateReady: false })).updateReady,
    check: await readFile("update-check.json"),
  };
};

chrome.runtime.onMessage.addListener((msg, sender, send) => {
  if (!msg) return;
  // Wyłączyć blokowanie albo zmienić ustawienia może tylko okienko wtyczki – nigdy skrypt działający na stronie
  if (/^ytx-(off|pause|sleep-set)$/.test(msg.type) && !String(sender.url || "").startsWith(chrome.runtime.getURL(""))) return;
  const reply = (p) => { p.then(send, (e) => send({ ok: false, e: String(e) })); return true; };
  switch (msg.type) {
    case "ytx-init": return reply(onInit(msg, sender));
    case "ytx-wersja": return reply(Promise.resolve({ w: WERSJA }));
    case "ytx-gen": return reply(onGeneric(msg, sender));
    case "ytx-status": return reply(status(msg.host));
    case "ytx-dirty": // karta z wpisanym tekstem – nie usypiać
      if (sender.tab) return reply((msg.on ? sessionStore.set({ [dirtyKey(sender.tab.id)]: 1 }) : sessionStore.remove(dirtyKey(sender.tab.id))).then(() => ({ ok: true })));
      return;
//#POZA-SKLEPEM
    case "ytx-sleep-get": return reply(chrome.storage.local.get({ sleepMin: SLEEP_DEF, slept: {} }));
    case "ytx-sleep-set": return reply(chrome.storage.local.set({ sleepMin: +msg.min || 0 }).then(() => ({ ok: true })));
//#KONIEC
    case "ytx-pause":
      return reply((async () => {
        const s = await loadState();
        const site = siteOf(msg.host);
        if (!site) return status(msg.host);
        if (msg.on) s.paused.add(site);
        else for (const h of suffixes(msg.host)) s.paused.delete(h);
        await saveState();
        await syncPauseRules();
        await forgetAll();
        return status(msg.host);
      })());
    case "ytx-off":
      return reply((async () => {
        const s = await loadState();
        s.off = !!msg.on;
        await saveState();
        await dnr.updateEnabledRulesets(s.off ? { disableRulesetIds: RULESETS } : { enableRulesetIds: RULESETS });
        await syncRegiony().catch(() => {});
        await syncRegexRules().catch(() => {});
        await forgetAll();
        return status(msg.host);
      })());
  }
});

// ---------- Usypianie nieużywanych kart (mniej pamięci i procesora) ----------
// Karta nieoglądana dłużej niż ustawiony czas (domyślnie 30 min) jest zwalniana z pamięci (tabs.discard –
// to samo, co robi "Oszczędzanie pamięci" Chrome, tylko pewniej i wcześniej). Zostaje na pasku kart,
// a po kliknięciu wczytuje się od nowa. Nigdy nie usypiamy: karty aktywnej, przypiętej, grającej dźwięk,
// z wpisanym, niewysłanym tekstem (zgłasza to cosmetic.js) ani stron spoza http/https.
//#POZA-SKLEPEM
// słaby komputer (do 4 GB pamięci): nieużywane karty zasypiają po 15 min zamiast 30
// 3.41: przy dużej pamięci (16 GB i więcej) po 4 godz. – na laptopie z 32 GB (19 wolne) zasypiało 30 kart dziennie i każda po powrocie
// wczytywała się od nowa (wp.pl 2–5 s), a zwolniona pamięć nie była nikomu potrzebna. Starsze przeglądarki podają najwyżej 8.
const RAM = navigator.deviceMemory || 8;
const SLEEP_DEF = RAM <= 4 ? 15 : RAM >= 16 ? 240 : 60;
//#KONIEC
const dirtyKey = (id) => "dirty:" + id;
const sessionStore = chrome.storage.session || chrome.storage.local;
//#POZA-SKLEPEM
const sleepTabs = async () => {
  const { sleepMin = SLEEP_DEF } = await chrome.storage.local.get("sleepMin");
  if (!sleepMin || !chrome.tabs.discard) return;
  const now = Date.now();
  const tabs = await chrome.tabs.query({ active: false, discarded: false }).catch(() => []);
  const dirty = await sessionStore.get(tabs.map((t) => dirtyKey(t.id))).catch(() => ({}));
  let n = 0;
  for (const t of tabs) {
    if (t.pinned || t.audible || t.autoDiscardable === false || t.status !== "complete" || dirty[dirtyKey(t.id)]) continue;
    if (!/^https?:/.test(t.url || "") || !t.lastAccessed || now - t.lastAccessed < sleepMin * 60000) continue;
    try { await chrome.tabs.discard(t.id); n++; } catch (_) {}
  }
  if (n) {
    const d = new Date().toISOString().slice(0, 10);
    const { slept = {} } = await chrome.storage.local.get("slept");
    await chrome.storage.local.set({ slept: { d, n: (slept.d === d ? slept.n || 0 : 0) + n } });
  }
};
//#KONIEC
chrome.tabs.onRemoved.addListener((id) => { sessionStore.remove(dirtyKey(id)).catch(() => {}); });
//#POZA-SKLEPEM
chrome.alarms.onAlarm.addListener((a) => { if (a.name === "ytx-sleep") sleepTabs().catch(() => {}); });
const sleepAlarm = () => chrome.alarms.get("ytx-sleep").then((a) => { if (!a) chrome.alarms.create("ytx-sleep", { periodInMinutes: 5, delayInMinutes: 5 }); }).catch(() => {});
sleepAlarm();
// Nowe pliki na dysku zauważamy w ciągu 2 min (3.35, wcześniej 5). W Firefoksie paczki się nie podmienia – aktualizuje ją sam.
if (!chrome.runtime.getManifest().browser_specific_settings) {
  chrome.alarms.get("ytx-upd").then((a) => { if (!a) chrome.alarms.create("ytx-upd", { periodInMinutes: 2, delayInMinutes: 1 }); }).catch(() => {});
  chrome.alarms.onAlarm.addListener((a) => { if (a.name === "ytx-upd") { pilnuj(Date.now() - 180000, { active: true }).catch(() => {}); checkUpdate().catch(() => {}); } });
}

//#KONIEC
// ---------- Samonaprawa i samoaktualizacja ----------
// Aktualizator (Harmonogram zadań, co 5 min) podmienia pliki na dysku, build-stamp.json na samym końcu. Gdy wtyczka
// zobaczy nowy znacznik, przeładowuje się sama (3.29). Wcześniej czekaliśmy na zamknięcie przeglądarki – na wielu
// komputerach nie następowało nigdy: Edge ("Zwiększanie szybkości uruchamiania") i Chrome zostają w tle bez okien.
// (Awarie z wersji 2.6 miały inną przyczynę: tysiące wzorców adresów w manifeście, usunięte w 2.7.)
const readFile = (f) => fetch(chrome.runtime.getURL(f), { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
//#POZA-SKLEPEM
const checkUpdate = async () => {
  const stamp = await readFile("build-stamp.json");
  const { loadedStamp } = await chrome.storage.local.get({ loadedStamp: "" });
  const ready = !!(stamp && stamp.version && loadedStamp && stamp.version !== loadedStamp);
  const s = await chrome.storage.local.get({ updateSeen: null, reloadedFor: "", updateReady: false });
  if (!ready && !s.updateReady && !s.updateSeen) return; // nic nowego – bez zapisu
  const seen = ready ? (s.updateSeen?.v === stamp.version ? s.updateSeen : { v: stamp.version, t: Date.now() }) : null;
  await chrome.storage.local.set({ updateReady: ready, updateSeen: seen });
  if (!ready || s.reloadedFor === stamp.version) return; // jedna próba na wersję – bez pętli przeładowań
  // spokojna chwila: nic nie gra; najdłużej godzinę od pojawienia się nowej wersji
  const loud = await chrome.tabs.query({ audible: true }).catch(() => []);
  if (loud.length && Date.now() - seen.t < 3600e3) return;
  // strona wczytywana w chwili przeładowania zostałaby bez ochrony – czekamy, aż nic się nie wczytuje (najdłużej 10 min)
  const busy = await chrome.tabs.query({ status: "loading" }).catch(() => []);
  if (busy.length && Date.now() - seen.t < 600e3) return;
  const man = await readFile("manifest.json");
  if (!man || !man.version) return; // pliki jeszcze się kopiują
  // znaczniki "wpisany tekst" (nie usypiać karty) żyją tylko do przeładowania – przenosimy je
  const keep = Object.fromEntries(Object.entries(await sessionStore.get(null).catch(() => ({}))).filter(([k]) => k.startsWith("dirty:")));
  await chrome.storage.local.set({ reloadedFor: stamp.version, dirtyKeep: keep, przeladAt: Date.now() });
  chrome.runtime.reload();
};
//#KONIEC
// Strażnik: reguły blokady mają być włączone (chyba że wyłączyłeś je w okienku), pauzy zsynchronizowane
const selfHeal = async () => {
  const s = await loadState(), on = await dnr.getEnabledRulesets();
  // 3.57: po aktualizacji wtyczki przeglądarka włącza zestawy z manifestu od nowa – wyłączony AdKick znów blokował, choć okienko pokazywało „wyłączony”
  if (s.off) {
    const zbedne = RULESETS.filter((r) => on.includes(r));
    if (zbedne.length) await dnr.updateEnabledRulesets({ disableRulesetIds: zbedne }).catch(() => {});
  } else {
    const missing = RULESETS.filter((r) => !on.includes(r));
    if (missing.length) await dnr.updateEnabledRulesets({ enableRulesetIds: missing }).catch(() => {});
  }
  await syncPauseRules().catch(() => {});
  await syncRegiony().catch(() => {});
  await syncRegexRules().catch(() => {});
};
const setup = async (reason) => {
  if (reason === "startup") { // najpierw, przed regułami: inaczej checkUpdate uznałby wczytaną już wersję za nową i przeładował wtyczkę
    const stamp = await readFile("build-stamp.json"), man = await readFile("manifest.json"); // przeglądarka właśnie wczytała pliki z dysku
    // inna wersja na dysku = aktualizator podmienił pliki tuż po starcie; zajmie się tym checkUpdate
    if (man && man.version === chrome.runtime.getManifest().version) await chrome.storage.local.set({ loadedStamp: stamp ? stamp.version : "", updateReady: false });
  }
  // Licznik zablokowanych zapytań na ikonie (liczy Chrome, bez podglądania ruchu przez wtyczkę)
  try { dnr.setExtensionActionOptions({ displayActionCountAsBadgeText: true }).catch(() => {}); } catch (_) {} // Firefox: bywa niedostępne
  try { chrome.action.setBadgeBackgroundColor({ color: "#3a3a3a" }).catch(() => {}); } catch (_) {}
  chrome.alarms.create("ytx-maint", { periodInMinutes: 30, delayInMinutes: 10 });
  if (reason === "installed") {
    // Pierwszy dzień używania: okienko prosi o dobrowolną wpłatę dopiero po 3 dniach (popup.js)
    if (!(await chrome.storage.local.get("wspOd")).wspOd) await chrome.storage.local.set({ wspOd: Date.now() });
    await forgetGen(); // nowe filtry: pamięć CSS stron zostaje (bez migania reklam po aktualizacji)
    // Właśnie wczytano pliki z dysku (instalacja / przeładowanie) – to jest teraz aktualna wersja
    const stamp = await readFile("build-stamp.json");
    await chrome.storage.local.set({ loadedStamp: stamp ? stamp.version : "", updateReady: false });
  }
  await selfHeal();
};
// ---------- Strażnik ochrony kart (3.40) ----------
// Strona otwarta razem z przeglądarką (startowa, przywrócona, z linku w innym programie) albo w chwili przeładowania wtyczki bywa
// wczytana, ZANIM przeglądarka uruchomi wtyczkę: bez reguł, stylów i skryptów. Zmierzone 25.12: Chrome co piąty start, Edge prawie
// każdy – i taka karta zostawała z reklamami na cały ekran aż do ręcznego odświeżenia. Teraz sprawdzamy każdą kartę: guard.js
// zostawia znacznik __adkStart, gdy wszedł z manifestu. Brak znacznika = od razu style i skrypty, a świeżą stronę wczytujemy raz jeszcze.
// Nie odświeżamy strony z wpisanym tekstem ani wczytanej dawno; każdą kartę najwyżej raz na 2 minuty (bez pętli).
const wzor = (m) => { // wzorzec adresu z manifestu → wyrażenie
  if (m === "<all_urls>") return /^https?:/;
  const x = /^(\*|https?):\/\/(\*|(?:\*\.)?[^/*]+)(\/.*)$/.exec(m), q = (t) => t.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  if (!x) return /^$/;
  const h = x[2] === "*" ? "[^/]+" : x[2].startsWith("*.") ? "(?:[^/]+\\.)?" + q(x[2].slice(2)) : q(x[2]);
  return new RegExp("^" + (x[1] === "*" ? "https?" : x[1]) + "://" + h + "(?::\\d+)?" + q(x[3]).replace(/\*/g, ".*") + "$");
};
const glob = (g) => new RegExp("^" + g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$");
const dlaStrony = (url) => (chrome.runtime.getManifest().content_scripts || []).filter((c) => {
  const u = url.replace(/#.*$/, "");
  return c.matches.some((m) => wzor(m).test(u)) && !(c.exclude_matches || []).some((m) => wzor(m).test(u)) &&
    (!c.include_globs || c.include_globs.some((g) => glob(g).test(u))) && !(c.exclude_globs || []).some((g) => glob(g).test(u));
});
const stanKarty = () => ({ // wykonywane w karcie
  ok: !!self.__adkStart, od: performance.timeOrigin, html: document.contentType === "text/html", url: location.href,
  tekst: [...document.querySelectorAll("input,textarea,[contenteditable='true']")].some((e) => (e.isContentEditable ? e === document.activeElement : !/^(hidden|submit|button|checkbox|radio|range|color|image|reset)$/.test(e.type) && e.value !== e.defaultValue && e.value !== "")),
});
const wTrakcie = new Map(); // drugi pytający czeka na wynik pierwszego (inaczej dostałby kartę w połowie naprawy)
const ochronKarte = (tab, odKiedy) => {
  if (!wTrakcie.has(tab.id)) wTrakcie.set(tab.id, naprawKarte(tab, odKiedy).finally(() => wTrakcie.delete(tab.id)));
  return wTrakcie.get(tab.id);
};
const naprawKarte = async (tab, odKiedy) => {
  try {
    const target = { tabId: tab.id };
    const [r] = await chrome.scripting.executeScript({ target, injectImmediately: true, func: stanKarty });
    const k = r && r.result;
    if (!k || k.ok || !k.html || !/^https?:/.test(k.url) || (await isPaused(new URL(k.url).hostname))) return;
    const cs = dlaStrony(k.url);
    for (const c of cs) if (c.css) chrome.scripting.insertCSS({ target, files: c.css }).catch(() => {}); // reklamy znikają od razu
    const key = "nap:" + tab.id, { [key]: byl = 0 } = await sessionStore.get(key);
    if (k.od >= odKiedy && !k.tekst && Date.now() - byl > 120000) {
      await sessionStore.set({ [key]: Date.now() });
      await chrome.tabs.reload(tab.id);
      return;
    }
    const js = [...new Set(cs.filter((c) => c.js && c.world !== "MAIN").flatMap((c) => c.js))]; // bez odświeżania: chociaż ukrywanie
    if (js.length) await chrome.scripting.executeScript({ target, files: js });
  } catch (_) {} // strona, do której wtyczki nie mają wstępu, albo karta właśnie zamknięta
};
const pilnuj = async (odKiedy, q = {}) => {
  if ((await loadState()).off) return;
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"], discarded: false, ...q }).catch(() => []);
  await Promise.all(tabs.map((t) => ochronKarte(t, odKiedy)));
};
// Pierwsze uruchomienie procesu w tle po starcie przeglądarki albo przeładowaniu (pamięć sesji jest wtedy pusta). Nie polegamy na
// samym onStartup: proces zarejestrowany właśnie z nowego pliku tego zdarzenia nie dostaje.
// Po przeładowaniu odświeżamy tylko strony, które zaczęły się wczytywać w tej przerwie; po starcie przeglądarki – każdą bez ochrony.
const START = Date.now();
const odStartu = async () => {
  const { przeladAt = 0 } = await chrome.storage.local.get("przeladAt");
  return START - przeladAt < 60000 ? przeladAt - 500 : START - 60000;
};
const rozruch = async () => {
  const { rozruch: byl } = await sessionStore.get("rozruch");
  if (byl) return;
  await sessionStore.set({ rozruch: START });
  konfiguruj("startup");
  const od = await odStartu();
  for (const ms of [0, 300, 500, 700, 1500, 3000, 6000, 12000]) { // karty wczytują się kolejno przez kilka sekund
    if (ms) await new Promise((r) => setTimeout(r, ms));
    await pilnuj(od);
  }
};
chrome.tabs.onRemoved.addListener((id) => { sessionStore.remove("nap:" + id).catch(() => {}); });

// Konfiguracja zawsze po kolei: start i instalacja zgłaszają się naraz, a obie dodają te same reguły
let konfQ = Promise.resolve();
const konfiguruj = (powod) => (konfQ = konfQ.then(() => setup(powod)).catch(() => {}));

// Karty YouTube otwarte PRZED wczytaniem/aktualizacją wtyczki nie mają jej skryptów (Chrome dodaje je tylko
// nowo ładowanym stronom) – wstrzykujemy je od razu, żeby reklamy nie przechodziły do odświeżenia karty.
const YT_PLIKI = ["yt-rules.js", "inject.js", "sound.js"];
//#POZA-SKLEPEM
YT_PLIKI.unshift("quality.js");
//#KONIEC
const injectExisting = async () => {
  const { dirtyKeep } = await chrome.storage.local.get({ dirtyKeep: null });
  if (dirtyKeep) { await sessionStore.set(dirtyKeep).catch(() => {}); await chrome.storage.local.remove("dirtyKeep"); }
  // Po samoprzeładowaniu skrypty w otwartych kartach tracą łączność z wtyczką: ukrywanie reklam wstrzykujemy na nowo
  await pilnuj(await odStartu()); // najpierw sprawdzenie, które karty nie miały ochrony – niżej każda dostaje znacznik
  for (const t of await chrome.tabs.query({ url: ["http://*/*", "https://*/*"], discarded: false }).catch(() => [])) {
    chrome.scripting.executeScript({ target: { tabId: t.id }, files: ["guard.js", "cosmetic.js", "links.js"] }).catch(() => {});
  }
  const tabs = await chrome.tabs.query({ url: ["*://www.youtube.com/*", "*://m.youtube.com/*", "*://music.youtube.com/*"] }).catch(() => []);
  for (const t of tabs) {
    const target = { tabId: t.id };
    try {
      await chrome.scripting.executeScript({ target, files: YT_PLIKI, world: "MAIN" });
      await chrome.scripting.executeScript({ target, files: ["content.js"] });
      await chrome.scripting.insertCSS({ target, files: ["styles.css"] });
    } catch (_) {}
  }
};
chrome.runtime.onInstalled.addListener(() => { konfiguruj("installed"); injectExisting(); });
chrome.runtime.onStartup.addListener(() => {}); // samo budzi proces w tle; resztę robi rozruch()
//#POZA-SKLEPEM
chrome.alarms.onAlarm.addListener((a) => { if (a.name === "ytx-maint") selfHeal().then(checkUpdate).catch(() => {}); });
//#KONIEC
//#SKLEP: chrome.alarms.onAlarm.addListener((a) => { if (a.name === "ytx-maint") selfHeal().catch(() => {}); });
rozruch().catch(() => {});
