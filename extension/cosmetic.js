// Ukrywanie reklam: zbiera id/klasy obecne na stronie i prosi service worker o pasujące selektory
// (zamiast wstrzykiwać na każdą stronę kilkanaście tysięcy reguł CSS).
(() => {
  if (self.__ytxState) return;
  const host = location.hostname;
  const HOSTONLY = /(^|\.)youtube\.com$/.test(host); // YouTube: tylko reguły z list dla tej domeny, bez skanowania
  let resolve;
  self.__ytxState = new Promise((r) => (resolve = r));
  const send = (msg) =>
    new Promise((r) => {
      try { chrome.runtime.sendMessage(msg, (x) => { void chrome.runtime.lastError; r(x || {}); }); } catch (_) { r({}); }
    });
  // Wpisany, niewysłany tekst (formularz, komentarz, wiadomość): karta nie zostanie uśpiona przez wtyczkę
  if (window.top === window) {
    let dirty = false;
    const FIELD = "textarea,[contenteditable=''],[contenteditable=true],[contenteditable=plaintext-only],input:not([type]),input[type=text],input[type=email],input[type=tel],input[type=url],input[type=number],input[type=password]";
    addEventListener("input", (e) => {
      if (dirty || !e.isTrusted || !e.target || !e.target.closest || !e.target.closest(FIELD)) return;
      dirty = true; send({ type: "ytx-dirty", on: true });
    }, true);
    addEventListener("pageshow", (e) => { if (e.persisted) send({ type: "ytx-dirty", on: dirty }); }); // powrót „wstecz” do strony z pamięci
    addEventListener("submit", () => { if (dirty) { dirty = false; send({ type: "ytx-dirty", on: false }); } }, true);
  }
  const addStyle = (css) => {
    if (!css) return;
    const st = document.createElement("style");
    st.textContent = css;
    (document.head || document.documentElement).appendChild(st);
  };

  const seenI = new Set(), seenC = new Set(), seenS = new Set();
  let pend = [], timer = 0, ready = false, stopped = false;
  const collect = (el) => {
    const id = el.id;
    if (id && typeof id === "string" && !seenI.has(id)) { seenI.add(id); pend.push("i" + id); }
    // cały napis z klasami sprawdzamy raz – na stronach powtarzają się te same zestawy (rozbijanie classList było najdroższe)
    const cs = el.getAttribute("class");
    if (!cs || seenS.has(cs)) return;
    if (seenS.size > 20000) seenS.clear();
    seenS.add(cs);
    const cl = el.classList;
    for (let i = 0; i < cl.length; i++) { const c = cl[i]; if (!seenC.has(c)) { seenC.add(c); pend.push("c" + c); } }
  };
  // Skanowanie porcjami w wolnych chwilach przeglądarki (bez długich zadań blokujących stronę)
  const queue = [];
  let qi = 0, busy = false;
  // wywołanie przez window: w Firefoksie oderwana funkcja rzuca błąd i zatrzymywała cały ten skrypt (do 3.11)
  const idle = window.requestIdleCallback ? (f, o) => window.requestIdleCallback(f, o) : ((f) => setTimeout(() => f({ timeRemaining: () => 8 }), 1));
  const work = (dl) => {
    const until = performance.now() + Math.max(4, Math.min(12, dl.timeRemaining()));
    while (qi < queue.length) {
      collect(queue[qi++]);
      // 3.52: co najmniej 2048 elementów naraz (ok. 1 ms pracy). Na zajętym komputerze zegar uciekał już po 256, a następna porcja czekała
      // 200 ms – przegląd dużej strony trwał 7–10 s i tyle było widać okno cookies na cnn.com i usatoday.com.
      if ((qi & 2047) === 0 && performance.now() > until) break;
    }
    if (pend.length) schedule();
    if (qi < queue.length) idle(work, { timeout: 200 });
    else { queue.length = 0; qi = 0; busy = false; }
  };
  const scan = (root) => {
    queue.push(root);
    const l = root.querySelectorAll("[id],[class]");
    for (let i = 0; i < l.length; i++) queue.push(l[i]);
    if (!busy) { busy = true; idle(work, { timeout: 200 }); }
  };
  let flushAt = -1e9;
  const flush = () => {
    timer = 0; flushAt = performance.now();
    if (!ready || stopped || !pend.length) return;
    const toks = pend;
    pend = [];
    send({ type: "ytx-gen", host, toks }).then((r) => { addStyle(r.css); if (r.n && !self.__ytxGenAt) self.__ytxGenAt = Math.round(performance.now()); });
  };
  const schedule = () => { if (!timer && ready) timer = setTimeout(flush, seenC.size + seenI.size < 3000 ? 15 : 120); };

  let unwatch = () => {};
  const onChange = (roots, muts) => {
    for (const m of muts) if (m.type === "attributes" && m.attributeName !== "src") collect(m.target); // klasa/id nadane po wstawieniu
    // 3.52: sam wstawiony element (i jego dzieci) od razu, poza kolejką: okna i bannery to zwykle jeden nowy element z własną nazwą
    for (let i = 0, k = 0; i < roots.length && k < 300; i++, k++) { collect(roots[i]); for (let c = roots[i].firstElementChild, j = 0; c && j < 4; c = c.nextElementSibling, j++, k++) collect(c); }
    if (pend.length && ready && !timer && performance.now() - flushAt > 150) flush();
    for (const n of roots) scan(n);
    if (pend.length) schedule();
  };
  // Skanowanie zaczyna się po wczytaniu treści (DOMContentLoaded): obserwowanie każdego wstawianego elementu
  // w trakcie parsowania dużych stron kosztowało ~70 ms. Do tego czasu działają reguły dla domeny,
  // zapamiętane reguły z poprzednich wizyt i stałe reguły ogólne.
  const startScan = () => {
    if (stopped) return;
    if (document.documentElement) scan(document.documentElement);
    unwatch = self.__adkWatch(onChange);
    if (pend.length) schedule();
  };
  // Skanowanie od samego początku (wcześniej dopiero po wczytaniu całego HTML – na ciężkich portalach 1–3 s,
  // przez które reklamy z ogólnych list były widoczne). Elementy dodawane w trakcie wczytywania strony są
  // sprawdzane porcjami w wolnych chwilach, a pierwsze tokeny idą do service workera od razu.
  if (HOSTONLY) stopped = true;
  else startScan();

  // Reguły proceduralne bez ExtendedCss (3.37); postać opisana przy poNapisie w background.js. Z pamięci (poprzednia wizyta) albo z
  // odpowiedzi procesu w tle. Ukrycie = znacznik data-adk-t (extra.css), nie styl elementu – ExtendedCss uznałby go za własny styl strony.
  // 1) Krótkie etykiety („Materiał promocyjny”, e: 1): chowane w chwili wstawienia, przed wyświetleniem. Zaczynamy od napisów strony, nie od
  //    elementów: czytane są tylko napisy o długości etykiety, a selektory sprawdzane dopiero dla pasujących – zwykle kilku na stronie.
  //    (3.36 pytała o każdy akapit i każdy wstawiony element: strona gazeta.pl 0,2 → 1 s.)
  // 2) Pozostałe: szybki selektor przeglądarki wybiera kandydatów, a napis albo styl sprawdzamy tylko u nich; najwyżej 2 razy na sekundę.
  let ftR = [], ftF = [], ftAny = null, ftWatch = null, ftT = 0, ftKey = "", ftGap = 500;
  const ftHid = new Map(), ftFil = new Set(), ftCand = new Set(); // 1) ukryty kafel → [etykieta, wyrażenie]; 2) ukryte przez filtr; napisy-kandydaci
  const mark = (b) => b.setAttribute("data-adk-t", ""), unmark = (b) => { if (!ftHid.has(b) && !ftFil.has(b)) b.removeAttribute("data-adk-t"); };
  const root = (b) => b === document.body || b === document.documentElement || b === document.head;
  const ftFind = (b, e, r) => { // element z etykietą, przez który kafel b pasuje do reguły
    if (!r.b) return r.re.test(b.textContent) ? b : null;
    let kids = null;
    for (let y = e; y && y !== b; y = y.parentElement) {
      if (r.k) { kids ||= [...b.querySelectorAll(":scope > " + r.b)]; if (!kids.includes(y)) continue; } else if (!y.matches(r.b)) continue;
      if (r.re.test(y.textContent)) return y;
    }
    return null;
  };
  const ftHit = (t) => {
    const e = t.parentElement;
    if (!e || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(e.tagName)) return;
    for (const r of ftR) {
      if (!r.re.test(t.data)) continue;
      for (let b = e; b && !root(b); b = b.parentElement) {
        if (ftHid.has(b) || !b.matches(r.a)) continue;
        const x = ftFind(b, e, r);
        if (x) { ftHid.set(b, [x, r.re]); mark(b); }
      }
    }
  };
  const ftText = (t) => { const n = t.length; if (n > 4 && n < 90 && ftAny.test(t.data)) { ftCand.add(t); ftHit(t); } };
  const ftScan = (el) => { const w = document.createTreeWalker(el, 4); for (let t; (t = w.nextNode());) ftText(t); };
  const ftShow = (b) => { ftHid.delete(b); unmark(b); };
  const ftFilter = () => {
    const now = new Set();
    for (const r of ftF) for (const b of document.querySelectorAll(r.q)) {
      if (root(b) || now.has(b)) continue;
      if (r.s) { const c = getComputedStyle(b); if (!r.s.every(([p, v]) => c.getPropertyValue(p) === v)) continue; }
      if (r.re && !(r.b ? [...b.querySelectorAll((r.k ? ":scope > " : "") + r.b)].some((y) => r.re.test(y.textContent)) : r.re.test(b.textContent))) continue;
      now.add(b);
    }
    for (const b of now) if (!ftFil.has(b)) { ftFil.add(b); mark(b); }
    for (const b of ftFil) if (!now.has(b)) { ftFil.delete(b); unmark(b); }
  };
  // zmiany strony zbieramy: etykiety, którym później nadano klasę, i filtry sprawdzamy razem; gdy na dużej stronie trwa to dłużej – rzadziej
  const ftAgain = () => {
    const t0 = performance.now();
    for (const t of ftCand) if (!t.isConnected) ftCand.delete(t); else ftHit(t);
    if (ftF.length) ftFilter();
    ftGap = Math.min(5000, Math.max(500, (performance.now() - t0) * 40));
    ftT = 0;
  };
  const ftSoon = () => { if (!ftT && (ftF.length || (ftCand.size && ftCand.size < 300))) ftT = setTimeout(ftAgain, ftGap); };
  const ftSet = (list) => {
    if (!Array.isArray(list) || HOSTONLY) return;
    const key = JSON.stringify(list);
    if (key === ftKey) return; // te same reguły co z pamięci – strona już przejrzana
    ftKey = key;
    const R = [], F = [], pr = document.createDocumentFragment();
    for (const x of list) try {
      const r = { ...x, re: x.t && new RegExp(x.t[0], x.t[1]) };
      pr.querySelector(r.a); if (r.b) pr.querySelector(r.b);
      if (r.e) R.push(r);
      else { r.q = r.b && !r.a.includes(":has(") ? r.a + ":has(" + (r.k ? "> " : "") + r.b + ")" : r.a; pr.querySelector(r.q); F.push(r); }
    } catch (_) {}
    for (const b of [...ftHid.keys()]) ftShow(b); // reguły mogły się zmienić od ostatniej wizyty
    ftR = R; ftF = F; ftCand.clear();
    if (!R.length && !F.length) return;
    if (R.length) { ftAny = new RegExp([...new Set(R.map((r) => r.t[0]))].join("|"), "i"); if (document.documentElement) ftScan(document.documentElement); }
    if (F.length) ftFilter();
    ftWatch ||= self.__adkWatch((roots, muts, texts) => {
      if (ftR.length) { for (const n of roots) ftScan(n); for (const t of texts) ftText(t); }
      for (const [b, [e, re]] of ftHid) if (!b.isConnected) ftHid.delete(b); else if (!b.contains(e) || !re.test(e.textContent)) ftShow(b); // strona użyła kafla do innej treści
      ftSoon();
    });
  };
  const ftStop = () => { if (ftWatch) { ftWatch(); ftWatch = null; } ftR = []; ftF = []; ftKey = ""; ftCand.clear(); ftFil.clear(); clearTimeout(ftT); for (const b of [...ftHid.keys()]) ftHid.delete(b); for (const b of document.querySelectorAll("[data-adk-t]")) b.removeAttribute("data-adk-t"); };

  // Pamięć podręczna CSS tej strony (zapisuje ją service worker): ukrycie reklam od pierwszej klatki,
  // bez czekania na wybudzenie service workera (~0,1–0,3 s)
  // 3.35: jedno pytanie do pamięci o wszystko naraz (wcześniej cztery osobne na każdej stronie i w każdej ramce)
  let cached = null;
  const userKey = "u:" + host.toLowerCase().replace(/^www\./, "");
  let memP;
  try { memP = chrome.storage.local.get({ paused: [], off: false, feat: {}, ["c:" + host]: "", ["g:" + host]: "", ["t:" + host]: [], [userKey]: [] }); } catch (_) { memP = Promise.reject(); }
  self.__adkMem = memP; // speed.js: wyłącznik wstępnego wczytywania linków
  memP.then((o) => {
    const v = [o["c:" + host], HOSTONLY ? "" : o["g:" + host]].filter(Boolean).join("\n");
    if (v && !stopped && !cached) { self.__ytxCacheMs = Math.round(performance.now()); cached = document.createElement("style"); cached.textContent = v; (document.head || document.documentElement).appendChild(cached); }
  }, () => {});
  // Elementy ukryte ręcznie przez użytkownika (picker.js): "u:<strona>" = lista reguł {s: selektor, p: tylko ta podstrona,
  // o: okno nad stroną}; starsze wpisy to same selektory. Nakładane od razu z pamięci i na żywo po każdej zmianie.
  // 3.13: reguła, która na tej stronie trafia w główną treść, jest tu pomijana (wcześniej: biała strona), a reguły
  // z www.strona.pl nie działają na innych poddomenach.
  const G = self.__adkSel;
  let userStyle = null, userOff = false, userRules = [], watching = false;
  const bad = new Set();
  const here = (r) => !r.p || r.p === location.pathname;
  const paint = () => {
    const sels = userOff ? [] : userRules.filter((r) => here(r) && !bad.has(r.s)).map((r) => r.s);
    if (!sels.length) { if (userStyle) { userStyle.remove(); userStyle = null; } return; }
    if (!userStyle) userStyle = document.createElement("style");
    const css = sels.map((s) => s + "{display:none!important}").join("\n");
    if (userStyle.textContent !== css) userStyle.textContent = css;
    if (!userStyle.isConnected) (document.documentElement || document).appendChild(userStyle);
  };
  // okno ukryte, a strona pod nim dalej zablokowana (brak przewijania) – odblokuj
  const unlock = () => {
    const h = document.documentElement, b = document.body;
    if (!b) return;
    const hs = getComputedStyle(h), bs = getComputedStyle(b), L = /hidden|clip/;
    if (!L.test(hs.overflowY) && !L.test(bs.overflowY) && bs.position !== "fixed") return;
    h.style.setProperty("overflow", "auto", "important"); b.style.setProperty("overflow", "visible", "important");
    if (bs.position === "fixed") { b.style.setProperty("position", "static", "important"); b.style.setProperty("width", "auto", "important"); }
  };
  const verify = () => {
    if (!userRules.length || userOff || !document.body || !G) return;
    let changed = false;
    const all = document.body.getElementsByTagName("*").length + 1;
    for (const r of userRules) {
      if (!here(r)) continue;
      let els;
      try { els = [...document.querySelectorAll(r.s)]; } catch (_) { continue; }
      const top = els.filter((e) => !els.some((x) => x !== e && x.contains(e)));
      const no = els.some(G.main) || (all >= 25 && !r.o && top.reduce((n, e) => n + e.getElementsByTagName("*").length + 1, 0) / all > 0.6);
      if (no !== bad.has(r.s)) { changed = true; if (no) bad.add(r.s); else bad.delete(r.s); }
      if (!no && r.o && els.length) unlock();
    }
    if (changed) paint();
  };
  // sprawdzanie tylko na stronach z regułami użytkownika: po wczytaniu, przy zmianach strony i przy przejściu na inną podstronę
  const watchUser = () => {
    if (watching || !userRules.length) return;
    watching = true;
    let t = 0, path = location.pathname;
    const soon = () => { if (!t) t = setTimeout(() => { t = 0; verify(); }, 400); };
    const um = new MutationObserver(soon);
    um.observe(document, { childList: true, subtree: true });
    setTimeout(() => um.disconnect(), 30000);
    document.addEventListener("DOMContentLoaded", verify, { once: true });
    addEventListener("load", () => { verify(); setTimeout(verify, 2500); }, { once: true });
    for (const ev of ["wheel", "touchmove"]) addEventListener(ev, soon, { passive: true });
    setInterval(() => { if (!document.hidden && location.pathname !== path) { path = location.pathname; bad.clear(); paint(); verify(); setTimeout(verify, 1500); } }, 700);
    verify();
  };
  const userCss = (mem) => {
    try {
      return (mem || chrome.storage.local.get(userKey)).then((o) => {
        userRules = (Array.isArray(o[userKey]) ? o[userKey] : []).map((x) => (typeof x === "string" ? { s: x } : x))
          .filter((r) => r && r.s && (r.p || r.o || !G || !G.weak(r.s))); // stare reguły typu "trzeci blok na stronie" psuły inne podstrony
        bad.clear(); paint(); verify(); watchUser();
      }, () => {});
    } catch (_) {}
  };
  self.__adkUserCss = () => userCss();
  userCss(memP);
  try { chrome.storage.onChanged.addListener((ch, area) => { if (area === "local" && userKey in ch) userCss(); }); } catch (_) {}
  const t0 = performance.now();
  // Czy strona jest wstrzymana przez użytkownika – prosto z pamięci, BEZ czekania na proces w tle (po włączeniu
  // komputera budzi się on nawet kilka sekund, a w tym czasie strażnicy reklam w speed.js stali bezczynnie).
  // Wyłączniki dodatkowych funkcji z okienka wtyczki (storage "feat"; brak wpisu = włączone):
  //   asks – ciche pytania stron o powiadomienia/lokalizację (perms.js czyta atrybut data-adk-asks na <html>),
  //   ytq/ytsound – YouTube: najwyższa jakość / dźwięk 100% (quality.js, sound.js czytają localStorage ytx_off).
  const applyFeat = (f) => {
    f = f || {};
    try { const d = document.documentElement; if (d) { if (f.asks === false) d.setAttribute("data-adk-asks", ""); else d.removeAttribute("data-adk-asks"); } } catch (_) {}
    if (/(^|\.)youtube(-nocookie)?\.com$/.test(host)) try {
      const cur = localStorage.getItem("ytx_off") || "";
      const t = cur.split(",").filter((x) => x && x !== "quality" && x !== "sound");
      if (f.ytq === false) t.push("quality");
      if (f.ytsound === false) t.push("sound");
      const v = t.join(",");
      if (v !== cur) { if (v) localStorage.setItem("ytx_off", v); else localStorage.removeItem("ytx_off"); }
    } catch (_) {}
  };
  try { chrome.storage.onChanged.addListener((ch, area) => { if (area === "local" && ch.feat) applyFeat(ch.feat.newValue); }); } catch (_) {}
  // 3.57: pauza strony i główny wyłącznik zatrzymują też skrypty działające w samej stronie (YouTube, scriptlety, WP). Przeglądarka uruchamia je
  // przed wszystkim innym i nie mają dostępu do ustawień wtyczki, więc czytają znak zostawiony w pamięci strony: localStorage.adk_stop.
  // Skrypt, który się przez niego zatrzymał, zostawia na <html> atrybut data-adk-stop – tylko wtedy sprawdzamy, czy znak nie jest nieaktualny.
  const stoi = (s) => { const h = host.toLowerCase(); return !!s.off || (s.paused || []).some((p) => h === p || h.endsWith("." + p)); };
  const znak = (st) => { try { if (st) localStorage.setItem("adk_stop", "1"); else localStorage.removeItem("adk_stop"); } catch (_) {} };
  try { chrome.storage.onChanged.addListener((ch, area) => { if (area === "local" && (ch.paused || ch.off)) chrome.storage.local.get({ paused: [], off: false }).then((s) => znak(stoi(s)), () => {}); }); } catch (_) {}
  memP.then((s) => {
    applyFeat(s.feat);
    if (stoi(s)) znak(true);
    else if (document.documentElement?.hasAttribute("data-adk-stop")) { // włączone z powrotem, gdy ta strona nie była otwarta: jedno odświeżenie
      znak(false);
      if (window.top === window && performance.getEntriesByType("navigation")[0]?.type !== "reload") location.reload();
    }
    if (!stoi(s)) { if (!ready && !(cached === 1)) ftSet(s["t:" + host]); resolve({ paused: false }); }
  }, () => {});
  send({ type: "ytx-init", host, hostOnly: HOSTONLY, nowa: document.readyState === "loading" }).then((r) => {
    self.__ytxInitMs = Math.round(performance.now() - t0); self.__ytxInitAt = Math.round(performance.now()); self.__ytxT0 = Math.round(t0); // diagnostyka: czas do wstrzyknięcia CSS
//#POZA-SKLEPEM
    // proces w tle z innej wersji niż skrypty (Chrome trzyma jego starą kopię) – jednorazowe odświeżenie, patrz naprawa.js
    try {
      if (window.top === window && r.w !== "dev" && r.w !== chrome.runtime.getManifest().version) {
        const f = document.createElement("iframe");
        f.src = chrome.runtime.getURL("naprawa.html"); f.style.cssText = "display:none!important";
        document.documentElement.appendChild(f); setTimeout(() => f.remove(), 8000);
      }
    } catch (_) {}
//#KONIEC
    if (r.paused) { ftStop(); userOff = true; paint(); document.documentElement.setAttribute("data-adk-off", ""); if (cached) cached.remove(); cached = 1; stopped = true; unwatch(); seenI.clear(); seenC.clear(); seenS.clear(); queue.length = 0; pend = []; resolve({ paused: true }); return; }
    addStyle(r.css);
    ftSet(r.txt);
    ready = true;
    resolve({ paused: false });
    flush();
  });
})();
