const $ = (id) => document.getElementById(id);
const send = (msg) => new Promise((r) => chrome.runtime.sendMessage(msg, (x) => { void chrome.runtime.lastError; r(x || {}); }));
let tab, host = "";

const show = (s) => {
  document.body.toggleAttribute("data-stop", !!(s.off || s.paused)); // przy wyłączonym blokowaniu nie prosimy o wpłatę
  $("all").setAttribute("aria-checked", String(!s.off));
  const web = /^https?:/.test(tab?.url || "");
  $("here").disabled = !web || s.off;
  $("here").setAttribute("aria-checked", String(web && !s.paused && !s.off));
  $("site").textContent = web ? s.site : "Ta strona nie jest blokowana";
  $("siteHint").textContent = s.paused ? "Wstrzymane: reklamy i przyspieszenia wyłączone" : "Wyłącz, jeśli strona źle działa";
};
const ago = (iso) => {
  const h = (Date.now() - new Date(iso)) / 3600e3;
  return h < 1 ? "przed chwilą" : h < 48 ? Math.round(h) + " godz. temu" : Math.round(h / 24) + " dni temu";
};
// Stan: kiedy filtry były aktualizowane i czy automatyczna aktualizacja działa
const health = (s) => {
  const el = $("hFilters");
  if (!s.stamp) { el.textContent = "Filtry: wersja wbudowana (brak automatycznej aktualizacji na tym komputerze)"; return; }
  const chk = s.check && s.check.checked;
  const stale = !chk || Date.now() - new Date(chk) > 3 * 86400e3;
  el.textContent = "Filtry z " + new Date(s.stamp.version).toLocaleDateString("pl-PL") + " · sprawdzone " + (chk ? ago(chk) : "nigdy") + (s.check && !s.check.ok ? " (błąd)" : "");
  if (s.updateReady) el.textContent += " · nowa wersja włączy się sama za chwilę";
  // aktualizator sprzed 3.29 (bez pola v) czekał na zamknięcie przeglądarki i często nie instalował niczego
  if (s.check && s.check.checked && !(s.check.v >= 2)) { el.classList.add("warn"); el.textContent += " · stary aktualizator: uruchom ponownie instalator ze strony projektu"; }
  if (stale || (s.check && !s.check.ok)) { el.classList.add("warn"); el.title = (s.check && s.check.msg) || "Automatyczna aktualizacja nie działa"; }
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
    el.textContent = "YouTube dziś: usunięte reklamy " + (v.strip || 0) + " · przewinięte " + (v.ads || 0) + (v.enf ? " · okienka anty-adblock " + v.enf : "") + (v.heal ? " · naprawione zatrzymania filmu " + v.heal : "") + (v.kick ? " · odblokowane starty " + v.kick : "");
    // Samodostrajanie (inject.js, sekcja 8): mediana czasu od kliknięcia do obrazu z ostatnich filmów
    const s = (q.s || []).slice().sort((a, b) => a - b);
    if (s.length >= 3) {
      const med = s[Math.floor(s.length / 2)] / 1000;
      el.textContent += " · start filmu: " + med.toFixed(1).replace(".", ",") + " s (" + s.length + " ost.)";
      if (med > 4) el.classList.add("warn");
    }
    const k = JSON.parse(sk || "[]").sort((a, b) => a - b);
    if (k.length >= 5) el.textContent += " · przeskok na pasku: " + (k[k.length >> 1] / 1000).toFixed(1).replace(".", ",") + " s";
    if (lite) el.textContent += " · odchudzona strona (stopień " + lite + " z 3)";
    const c = JSON.parse(net || "[]").slice(-12).map((x) => x[1]).sort((x, y) => x - y);
    if (c.length) el.textContent += " · łącze: " + Math.round(c[Math.floor(c.length * 0.7)] || c[c.length - 1]) + " Mb/s";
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
    el.textContent = "Ta strona: wyłączone dodatkowe szukanie reklam po etykiecie (spowalniało przewijanie) – na 7 dni";
  } catch (_) {}
};
// Elementy ukryte ręcznie (picker.js → storage "u:<strona>", nakłada cosmetic.js – zmiany widać od razu)
const userKey = () => "u:" + host.toLowerCase().replace(/^www\./, "");
const getUser = async () => { const o = await chrome.storage.local.get(userKey()); return Array.isArray(o[userKey()]) ? o[userKey()] : []; };
const userRules = async () => {
  const l = host ? await getUser() : [];
  $("userRow").hidden = !l.length;
  $("userN").textContent = "Ukryte elementy: " + l.length;
};
const setUser = async (l) => { if (l.length) await chrome.storage.local.set({ [userKey()]: l }); else await chrome.storage.local.remove(userKey()); await userRules(); };
$("undo").onclick = async () => setUser((await getUser()).slice(0, -1));
$("undoAll").onclick = () => setUser([]);
$("pick").onclick = async () => {
  try { await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["guard.js", "picker.js"] }); window.close(); }
  catch (_) { $("pickHint").textContent = "Na tej stronie przeglądarka nie pozwala działać wtyczkom"; $("pick").disabled = true; }
};
// Czas wczytania tej strony, zmierzony przez przeglądarkę (nie szacunek)
const pageSpeed = async () => {
  try {
    const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => { const n = performance.getEntriesByType("navigation")[0], f = performance.getEntriesByName("first-contentful-paint")[0]; return n && n.loadEventEnd ? [f ? f.startTime : 0, n.loadEventEnd] : null; } });
    if (!r || !r.result) return;
    const s = (ms) => (ms / 1000).toFixed(ms < 1000 ? 2 : 1).replace(".", ",") + "\u00a0s", [obraz, calosc] = r.result;
    $("speed").textContent = (obraz ? "obraz po " + s(obraz) + ", " : "") + "całość po " + s(calosc);
    $("speed").hidden = false;
  } catch (_) {}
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
// Usypianie kart: ustawienie i licznik z dziś
(async () => {
  const r = await send({ type: "ytx-sleep-get" });
  if (!r) return;
  $("sleep").value = String(r.sleepMin);
  const today = new Date().toISOString().slice(0, 10);
  if (r.slept && r.slept.d === today && r.slept.n) $("sleepHint").textContent = "Dziś uśpione karty: " + r.slept.n + " (wczytają się po kliknięciu)";
})();
$("sleep").onchange = () => send({ type: "ytx-sleep-set", min: +$("sleep").value });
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
$("lic").onclick = (e) => { e.preventDefault(); chrome.tabs.create({ url: chrome.runtime.getURL("licencje.html") }); window.close(); };
// Dobrowolne wpłaty (3.39): zwykły link do strony AdKick, bez pobierania czegokolwiek z serwisu wpłat. Przycisk u góry jest zawsze,
// prośba z uzasadnieniem po 3 dniach używania. „Nie teraz” chowa ją na 7 dni, przejście do wpłaty na 30 dni.
const WSPARCIE = "https://adkick-app.github.io/adkick/#wsparcie";
const wspCisza = (dni) => { $("wsp").hidden = true; return chrome.storage.local.set({ wspCisza: Date.now() + dni * 864e5 }); };
$("wspLink").onclick = $("wspGo").onclick = async (e) => { e.preventDefault(); await wspCisza(30); await chrome.tabs.create({ url: WSPARCIE }); window.close(); };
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
  add("AdKick", chrome.runtime.getManifest().version + " (" + new Date().toLocaleString("pl-PL") + ")");
  add("Przeglądarka", navigator.userAgent);
  add("Komputer", (navigator.hardwareConcurrency || "?") + " wątków, pamięć " + (navigator.deviceMemory ? navigator.deviceMemory + (navigator.deviceMemory >= 8 ? "+" : "") + " GB" : "?") + ", ekran " + screen.width + "x" + screen.height + " x" + devicePixelRatio);
  try { const u = new URL(tab.url); add("Strona", u.origin + u.pathname + (/(^|\.)youtube\.com$/.test(u.hostname) && u.searchParams.get("v") ? "?v=" + u.searchParams.get("v") : "")); } catch (_) { add("Strona", "-"); }
  add("Zablokowane na karcie", $("n").textContent);
  const st = await send({ type: "ytx-status", host });
  add("Stan", (st.off ? "WYŁĄCZONA" : st.paused ? "wstrzymana na tej stronie" : "włączona") + ", zestawy reguł " + (st.rulesets || []).length + ", filtry " + (st.stamp ? st.stamp.version : "?"));
  const { feat = {} } = await chrome.storage.local.get("feat");
  add("Wyłączone funkcje dodatkowe", Object.keys(feat).filter((k) => feat[k] === false).join(", ") || "brak");
  add("Ręcznie ukryte", (await getUser()).map((x) => (typeof x === "string" ? x : x.s + (x.p ? " [tylko " + x.p + "]" : ""))).join(" ;; ") || "brak");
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
    add("Wczytanie strony", "treść " + d.dcl + " ms, całość " + d.load + " ms, elementów " + d.el);
    if (d.wideo) add("Film", d.wideo + ", kodek " + d.kodek + ", zgubione klatki " + d.zgubione + ", bufor " + d.bufor);
    if (/(^|\.)youtube\.com$/.test(host)) {
      const q = d.q || {}, k = d.seek || [];
      add("YouTube start (ms)", "mediana " + med(q.s || []) + " | " + (q.s || []).slice(-12).join(" "));
      add("YouTube przeskok (ms)", "mediana " + med(k) + " | " + k.slice(-12).join(" "));
      add("YouTube inne", "łącze " + (d.mbit || "?") + " Mb/s, gubione klatki % " + ((q.d || []).slice(-8).join(" ") || "-") + ", jakość " + (d.jest || "?") + " z " + (d.top || "?") + ", karta dekoduje " + JSON.stringify(d.hw || "?") + ", komputer " + (d.tier || "?") + ", odchudzanie " + (d.lite || 0) + (d.codec ? ", kodek " + JSON.stringify(d.codec) : "") + ", okna z filmem " + d.okna + (d.cpu && d.cpu.t > Date.now() ? ", pokaz slajdów: sufit " + d.cpu.q + "p" : "") + ", zmiany " + (d.zmiany || "-") + ", dziś " + JSON.stringify(d.h || {}));
    }
  } catch (_) {}
  const t = out.join("\n");
  try { await navigator.clipboard.writeText(t); $("repHint").textContent = "Skopiowano – wklej (Ctrl+V) w wiadomości"; }
  catch (_) { $("repHint").textContent = "Nie udało się skopiować"; }
  window.__adkReport = t; // dla testów
};
