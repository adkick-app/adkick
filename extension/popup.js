const $ = (id) => document.getElementById(id);
const send = (msg) => new Promise((r) => chrome.runtime.sendMessage(msg, (x) => { void chrome.runtime.lastError; r(x || {}); }));
let tab, host = "";
// Język (3.48): ten, w którym działa przeglądarka (domyślnie język systemu); teksty: build/jezyki/<kod>.txt → _locales. Brak języka = angielski.
const T = (k, ...a) => chrome.i18n.getMessage(k, a.map(String)) || k;
const J = T("jezyk"), UI = chrome.i18n.getUILanguage(), LOK = UI.toLowerCase().startsWith(J) ? UI : J;
const L = (pl, en) => (J === "pl" ? pl : en); // tylko raport do zgłoszenia: czyta go autor, więc po polsku albo po angielsku
const num = (x, m = 1) => (+x).toLocaleString(LOK, { minimumFractionDigits: m, maximumFractionDigits: m });
document.documentElement.lang = J;
for (const e of document.querySelectorAll("[data-i]")) e.textContent = T(e.dataset.i);
for (const e of document.querySelectorAll("[data-i-title]")) e.title = T(e.dataset.iTitle);
for (const e of document.querySelectorAll("[data-i-label]")) e.setAttribute("aria-label", T(e.dataset.iLabel));
//#POZA-SKLEPEM
for (const o of document.querySelectorAll("#sleep option")) if (+o.value) o.textContent = new Intl.NumberFormat(LOK, { style: "unit", unit: +o.value < 60 ? "minute" : "hour" }).format(+o.value < 60 ? +o.value : +o.value / 60);

//#KONIEC
const show = (s) => {
  document.body.toggleAttribute("data-stop", !!(s.off || s.paused)); // przy wyłączonym blokowaniu nie prosimy o wpłatę
  $("all").setAttribute("aria-checked", String(!s.off));
  const web = /^https?:/.test(tab?.url || "");
  $("here").disabled = !web || s.off;
  $("here").setAttribute("aria-checked", String(web && !s.paused && !s.off));
  $("site").textContent = web ? s.site : T("tuNie");
  $("siteHint").textContent = T(s.paused ? "tuStop" : "tuOpis");
};
const ago = (iso) => {
  const h = (Date.now() - new Date(iso)) / 3600e3, f = new Intl.RelativeTimeFormat(LOK, { style: "short" });
  return h < 1 ? T("teraz") : h < 48 ? f.format(-Math.round(h), "hour") : f.format(-Math.round(h / 24), "day");
};
const ZE_SKLEPU = false; // wersje do sklepów wpisują tu true (build/chrome-sklep.mjs)
// Stan: kiedy filtry były aktualizowane i czy automatyczna aktualizacja działa
const health = (s) => {
  const el = $("hFilters");
  if (!s.stamp) { el.textContent = T("fWbud"); return; }
  // wersja ze sklepu: aktualizuje ją przeglądarka, więc liczy się tylko data filtrów
  if (ZE_SKLEPU) { el.textContent = T("fStan", new Date(s.stamp.version).toLocaleDateString(LOK), "").split(" · ")[0]; return; }
  const chk = s.check && s.check.checked;
  const stale = !chk || Date.now() - new Date(chk) > 3 * 86400e3;
  el.textContent = T("fStan", new Date(s.stamp.version).toLocaleDateString(LOK), chk ? ago(chk) : T("nigdy")) + (s.check && !s.check.ok ? " (" + T("fBlad") + ")" : "");
  if (s.updateReady) el.textContent += " · " + T("fNowa");
  // aktualizator sprzed 3.29 (bez pola v) czekał na zamknięcie przeglądarki i często nie instalował niczego
  if (s.check && s.check.checked && !(s.check.v >= 2)) { el.classList.add("warn"); el.textContent += " · " + T("fStary"); }
  if (stale || (s.check && !s.check.ok)) { el.classList.add("warn"); el.title = (J === "pl" && s.check && s.check.msg) || T("fNieDziala"); }
};
// YouTube: ile reklam usunięto u źródła, a ile mimo to dotarło do odtwarzacza (wtedy filtry mogą być nieaktualne)
const ytHealth = async () => {
  if (!/(^|\.)youtube\.com$/.test(host)) return siteHealth();
  try {
    const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => [localStorage.getItem("ytx_health"), localStorage.getItem("ytx_q"), localStorage.getItem("ytx_seek"), document.documentElement.getAttribute("data-adk-lite"), localStorage.getItem("ytx_link")] });
    const [hs, qs, sk, lite, net] = r.result || [];
    const h = JSON.parse(hs || "{}");
    const q = JSON.parse(qs || "{}");
    const today = new Date().toISOString().slice(0, 10);
    const v = h.d === today ? h : { strip: 0, ads: 0, skip: 0 };
    const el = $("hYt");
    el.hidden = false;
    el.textContent = [T("ytUsun", v.strip || 0, v.ads || 0), v.enf && T("ytAnty", v.enf), v.heal && T("ytNapr", v.heal), v.kick && T("ytStart", v.kick)].filter(Boolean).join(" · ");
    // Samodostrajanie (inject.js, sekcja 8): mediana czasu od kliknięcia do obrazu z ostatnich filmów
    const s = (q.s || []).slice().sort((a, b) => a - b);
    if (s.length >= 3) {
      const med = s[Math.floor(s.length / 2)] / 1000;
      el.textContent += " · " + T("ytFilm", num(med));
      if (med > 4) el.classList.add("warn");
    }
    const k = JSON.parse(sk || "[]").sort((a, b) => a - b);
    if (k.length >= 5) el.textContent += " · " + T("ytSkok", num(k[k.length >> 1] / 1000));
    if (lite) el.textContent += " · " + T("ytLekka", lite);
    const c = JSON.parse(net || "[]").slice(-12).map((x) => x[1]).sort((x, y) => x - y);
    if (c.length) el.textContent += " · " + T("ytLacze", Math.round(c[Math.floor(c.length * 0.7)] || c[c.length - 1]));
    if ((v.ads || 0) > 3 && (v.ads || 0) > (v.strip || 0)) el.classList.add("warn");
  } catch (_) {}
};
// Inne strony: czy wtyczka sama coś tu wyłączyła, bo spowalniało stronę (strażnik wydajności w speed.js)
const siteHealth = async () => {
  try {
    const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => localStorage.getItem("ytx_auto332") });
    const a = JSON.parse(r.result || "{}");
    if (!a.labels || Date.now() - a.labels > 7 * 864e5) return;
    const el = $("hYt");
    el.hidden = false;
    el.textContent = T("etykiety");
  } catch (_) {}
};
// Elementy ukryte ręcznie (picker.js → storage "u:<strona>", nakłada cosmetic.js – zmiany widać od razu)
const userKey = () => "u:" + host.toLowerCase().replace(/^www\./, "");
const getUser = async () => { const o = await chrome.storage.local.get(userKey()); return Array.isArray(o[userKey()]) ? o[userKey()] : []; };
const userRules = async () => {
  const l = host ? await getUser() : [];
  $("userRow").hidden = !l.length;
  $("userN").textContent = T("ukrN", l.length);
};
const setUser = async (l) => { if (l.length) await chrome.storage.local.set({ [userKey()]: l }); else await chrome.storage.local.remove(userKey()); await userRules(); };
$("undo").onclick = async () => setUser((await getUser()).slice(0, -1));
$("undoAll").onclick = () => setUser([]);
$("pick").onclick = async () => {
  try { await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["guard.js", "picker.js"] }); window.close(); }
  catch (_) { $("pickHint").textContent = T("nieWolno"); $("pick").disabled = true; }
};
// Czas wczytania tej strony, zmierzony przez przeglądarkę (nie szacunek)
const pageSpeed = async () => {
  try {
    const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => { const n = performance.getEntriesByType("navigation")[0], f = performance.getEntriesByName("first-contentful-paint")[0]; return n && n.loadEventEnd ? [f ? f.startTime : 0, n.loadEventEnd] : null; } });
    if (!r || !r.result) return;
    const s = (ms) => new Intl.NumberFormat(LOK, { style: "unit", unit: "second", unitDisplay: "narrow", minimumFractionDigits: ms < 1000 ? 2 : 1, maximumFractionDigits: ms < 1000 ? 2 : 1 }).format(ms / 1000), [obraz, calosc] = r.result;
    $("speed").textContent = obraz ? T("wczytano", s(obraz), s(calosc)) : T("wczytano1", s(calosc));
    $("speed").hidden = false;
  } catch (_) {}
};
// Listy dla innych krajów (3.45): wiersz widać tylko, gdy przeglądarka ma ustawiony język, dla którego jest lista
const regiony = (s) => {
  const j = (s.regiony && s.regiony.jezyki) || [];
  if (!j.length) return;
  const n = new Intl.DisplayNames([LOK], { type: "language" });
  $("regHint").textContent = T("filtryOpis", j.map((x) => n.of(x)).join(", "));
  $("regRow").hidden = false;
};
const changed = () => { $("note").style.display = "block"; $("note").scrollIntoView({ block: "nearest" }); };

(async () => {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  try { host = new URL(tab.url).hostname; } catch (_) {}
  // Liczba blokad na tej karcie (Chrome udostępnia ją po kliknięciu ikony – uprawnienie activeTab)
  try {
    const r = await chrome.declarativeNetRequest.getMatchedRules({ tabId: tab.id });
    $("n").textContent = String(r.rulesMatchedInfo.length);
  } catch (_) {
    // Firefox: liczbę blokad trzyma licznik na ikonie (ff-badge.js)
    const b = chrome.webRequest || !chrome.declarativeNetRequest.getMatchedRules ? await chrome.action.getBadgeText({ tabId: tab.id }).catch(() => null) : null;
    if (b === null) $("countRow").style.display = "none"; else $("n").textContent = b || "0";
  }
  const s = await send({ type: "ytx-status", host });
  show(s);
  $("pick").disabled = !/^https?:/.test(tab?.url || "") || s.off || s.paused;
  userRules();
  health(s);
  regiony(s);
  pageSpeed();
  ytHealth();
})();

$("here").onclick = async () => {
  const on = $("here").getAttribute("aria-checked") === "true"; // włączone -> wstrzymaj
  show(await send({ type: "ytx-pause", host, on }));
  changed();
};
$("all").onclick = async () => {
  const on = $("all").getAttribute("aria-checked") === "true";
  show(await send({ type: "ytx-off", host, on }));
  changed();
};
//#POZA-SKLEPEM
// Usypianie kart: ustawienie i licznik z dziś
(async () => {
  const r = await send({ type: "ytx-sleep-get" });
  if (!r) return;
  $("sleep").value = String(r.sleepMin);
  const today = new Date().toISOString().slice(0, 10);
  if (r.slept && r.slept.d === today && r.slept.n) $("sleepHint").textContent = T("usypDzis", r.slept.n);
})();
$("sleep").onchange = () => send({ type: "ytx-sleep-set", min: +$("sleep").value });
//#KONIEC
// Dodatkowe funkcje (storage "feat", brak wpisu = włączone). Odczytują je cosmetic.js, perms.js, speed.js, quality.js, sound.js.
(async () => {
  const { feat = {} } = await chrome.storage.local.get("feat");
  for (const b of document.querySelectorAll("[data-feat]")) {
    b.setAttribute("aria-checked", String(feat[b.dataset.feat] !== false));
    b.onclick = async () => {
      const { feat: f = {} } = await chrome.storage.local.get("feat");
      const on = b.getAttribute("aria-checked") !== "true";
      if (on) delete f[b.dataset.feat]; else f[b.dataset.feat] = false;
      await chrome.storage.local.set({ feat: f });
      b.setAttribute("aria-checked", String(on));
      changed();
    };
  }
})();
$("lic").onclick = (e) => { e.preventDefault(); chrome.tabs.create({ url: chrome.runtime.getURL(L("licencje.html", "licenses.html")) }); window.close(); };
// Ocena w sklepie (3.51): zwykły link, bez zachęt i bez pytania. Widać go tam, gdzie da się wystawić ocenę: w Firefoksie i w wersji ze sklepu Chrome.
const OCENA = location.protocol === "moz-extension:" ? "https://addons.mozilla.org/firefox/addon/adkick/"
  : chrome.runtime.id === "gklchdagcngogaafopembnioiheleppg" ? "https://chromewebstore.google.com/detail/gklchdagcngogaafopembnioiheleppg/reviews" : "";
$("ocenT").hidden = !OCENA;
$("ocen").onclick = (e) => { e.preventDefault(); chrome.tabs.create({ url: OCENA }); window.close(); };
// Dobrowolne wpłaty (3.39): zwykły link do strony AdKick, bez pobierania czegokolwiek z serwisu wpłat. Przycisk u góry jest zawsze,
// prośba z uzasadnieniem po 3 dniach używania. „Nie teraz” chowa ją na 7 dni, przejście do wpłaty na 30 dni.
const WSPARCIE = "https://adkick-app.github.io/adkick/" + (J === "pl" ? "?pl" : J + "/") + "#wsparcie"; // strona w tym samym języku co okienko
// 3.49: serwis wpłat zna tylko polski i angielski, a obcemu językowi pokazuje polski. Poza Polską przed przejściem do wpłaty prosimy
// tylko ten serwis o angielski: reguła zmienia nagłówek języka przy otwieraniu jego strony i znika z zamknięciem przeglądarki.
const wplatyPoAngielsku = () => J === "pl" ? null : chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [9001], addRules: [{ id: 9001, priority: 1,
  action: { type: "modifyHeaders", requestHeaders: [{ header: "accept-language", operation: "set", value: "en" }] }, condition: { requestDomains: ["buycoffee.to"], resourceTypes: ["main_frame"] } }] }).catch(() => {});
const wspCisza = (dni) => { $("wsp").hidden = true; return chrome.storage.local.set({ wspCisza: Date.now() + dni * 864e5 }); };
$("wspLink").onclick = $("wspGo").onclick = async (e) => { e.preventDefault(); await wspCisza(30); await wplatyPoAngielsku(); await chrome.tabs.create({ url: WSPARCIE }); window.close(); };
$("wspX").onclick = () => wspCisza(7);
(async () => {
  const { wspOd, wspCisza: cisza = 0 } = await chrome.storage.local.get(["wspOd", "wspCisza"]);
  $("wsp").hidden = !(wspOd > 0) || Date.now() - wspOd < 3 * 864e5 || Date.now() < cisza;
})();
$("reload").onclick = () => { chrome.tabs.reload(tab.id); window.close(); };
// Raport do zgłoszenia: wersja, sprzęt, adres strony (bez parametrów) i pomiary YouTube. Trafia tylko do schowka –
// wtyczka niczego nigdzie nie wysyła.
$("report").onclick = async () => {
  const med = (a) => (a.length ? a.slice().sort((x, y) => x - y)[a.length >> 1] : "-");
  const out = [];
  const add = (k, v) => out.push(k + ": " + v);
  add("AdKick", chrome.runtime.getManifest().version + " (" + new Date().toLocaleString(L("pl-PL", undefined)) + ")");
  add(L("Przeglądarka", "Browser"), navigator.userAgent);
  add(L("Komputer", "Computer"), (navigator.hardwareConcurrency || "?") + L(" wątków, pamięć ", " threads, memory ") + (navigator.deviceMemory ? navigator.deviceMemory + (navigator.deviceMemory >= 8 ? "+" : "") + " GB" : "?") + L(", ekran ", ", screen ") + screen.width + "x" + screen.height + " x" + devicePixelRatio);
  try { const u = new URL(tab.url); add(L("Strona", "Page"), u.origin + u.pathname + (/(^|\.)youtube\.com$/.test(u.hostname) && u.searchParams.get("v") ? "?v=" + u.searchParams.get("v") : "")); } catch (_) { add(L("Strona", "Page"), "-"); }
  add(L("Zablokowane na karcie", "Blocked in tab"), $("n").textContent);
  const st = await send({ type: "ytx-status", host });
  add(L("Stan", "Status"), (st.off ? L("WYŁĄCZONA", "OFF") : st.paused ? L("wstrzymana na tej stronie", "paused on this site") : L("włączona", "on")) + L(", zestawy reguł ", ", rulesets ") + (st.rulesets || []).length + (st.regiony && st.regiony.on.length ? L(", kraje ", ", regional ") + st.regiony.on.join(" ") : "") + L(", filtry ", ", filters ") + (st.stamp ? st.stamp.version : "?"));
  const { feat = {} } = await chrome.storage.local.get("feat");
  add(L("Wyłączone funkcje dodatkowe", "Extra features turned off"), Object.keys(feat).filter((k) => feat[k] === false).join(", ") || L("brak", "none"));
  add(L("Ręcznie ukryte", "Hidden by hand"), (await getUser()).map((x) => (typeof x === "string" ? x : x.s + (x.p ? L(" [tylko ", " [only ") + x.p + "]" : ""))).join(" ;; ") || L("brak", "none"));
  try {
    const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: "MAIN", func: () => {
      const g = (k) => { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch (_) { return localStorage.getItem(k); } };
      const nav = performance.getEntriesByType("navigation")[0] || {};
      const p = document.getElementById("movie_player"), v = document.querySelector("video");
      let s = {}; try { s = p.getStatsForNerds() || {}; } catch (_) {}
      const lk = (g("ytx_link") || []).slice(-12).map((x) => x[1]).sort((x, y) => x - y), bw = lk.length ? lk[Math.min(lk.length - 1, Math.floor(lk.length * 0.7))] : null;
      const q = v && v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : {};
      return { dcl: Math.round(nav.domContentLoadedEventEnd || 0), load: Math.round(nav.loadEventEnd || 0), el: document.getElementsByTagName("*").length,
        wideo: v ? v.videoWidth + "x" + v.videoHeight : "", kodek: s.codecs || "", zgubione: (q.droppedVideoFrames || 0) + "/" + (q.totalVideoFrames || 0), bufor: s.buffer_health_seconds || "",
        mbit: bw ? Math.round(bw) : null, okna: Object.values(g("ytx_act") || {}).filter((x) => Date.now() - x[0] < 12000).length, q: g("ytx_q"), seek: g("ytx_seek"), top: (p.getAvailableQualityLevels?.() || [])[0], jest: p.getPlaybackQuality?.(), lite: document.documentElement.getAttribute("data-adk-lite"), hw: g("ytx_hw"), codec: g("ytx_codec"), tier: g("ytx_tier"), cpu: g("ytx_cpu"), zmiany: performance.getEntriesByType("mark").filter((m) => m.name.startsWith("yt-q ")).slice(-8).map((m) => m.name.slice(5)).join(", "), h: g("ytx_health") };
    } });
    const d = r.result || {};
    add(L("Wczytanie strony", "Page load"), L("treść ", "content ") + d.dcl + L(" ms, całość ", " ms, full ") + d.load + L(" ms, elementów ", " ms, elements ") + d.el);
    if (d.wideo) add(L("Film", "Video"), d.wideo + L(", kodek ", ", codec ") + d.kodek + L(", zgubione klatki ", ", dropped frames ") + d.zgubione + L(", bufor ", ", buffer ") + d.bufor);
    if (/(^|\.)youtube\.com$/.test(host)) {
      const q = d.q || {}, k = d.seek || [];
      add("YouTube start (ms)", L("mediana ", "median ") + med(q.s || []) + " | " + (q.s || []).slice(-12).join(" "));
      add(L("YouTube przeskok (ms)", "YouTube seek (ms)"), L("mediana ", "median ") + med(k) + " | " + k.slice(-12).join(" "));
      add(L("YouTube inne", "YouTube other"), L("łącze ", "connection ") + (d.mbit || "?") + L(" Mb/s, gubione klatki % ", " Mb/s, dropped frames % ") + ((q.d || []).slice(-8).join(" ") || "-") + L(", jakość ", ", quality ") + (d.jest || "?") + L(" z ", " of ") + (d.top || "?") + L(", karta dekoduje ", ", GPU decodes ") + JSON.stringify(d.hw || "?") + L(", komputer ", ", computer ") + (d.tier || "?") + L(", odchudzanie ", ", lighter page ") + (d.lite || 0) + (d.codec ? L(", kodek ", ", codec ") + JSON.stringify(d.codec) : "") + L(", okna z filmem ", ", windows with video ") + d.okna + (d.cpu && d.cpu.t > Date.now() ? L(", pokaz slajdów: sufit ", ", stuttering: capped at ") + d.cpu.q + "p" : "") + L(", zmiany ", ", changes ") + (d.zmiany || "-") + L(", dziś ", ", today ") + JSON.stringify(d.h || {}));
    }
  } catch (_) {}
  const t = out.join("\n");
  try { await navigator.clipboard.writeText(t); $("repHint").textContent = T("skopiowano"); }
  catch (_) { $("repHint").textContent = T("nieSkop"); }
  window.__adkReport = t; // dla testów
};
