// Przyspieszenia dla wszystkich stron (poza YouTube, który ma własny skrypt).
// Strona wstrzymana w okienku wtyczki (cosmetic.js pyta o to service worker) = nic nie robimy.
(self.__ytxState || new Promise((r) => setTimeout(r)).then(() => self.__ytxState || {})).then((st) => { if (!st.paused) speedUp(); });
function speedUp() {
  if (/(^|\.)youtube\.com$/.test(location.hostname)) return;
  // 0) Słaby komputer (do 4 wątków albo do 4 GB pamięci): strona bez rozmywania tła pod elementami i płynnego
  //    przewijania sterowanego przez stronę (extra.css) – to najdroższe w rysowaniu, a nic nie znika ani się nie przesuwa.
  if ((navigator.hardwareConcurrency || 8) <= 4 || (navigator.deviceMemory || 8) <= 4) document.documentElement?.setAttribute("data-adk-lite", "1");

//#POZA-SKLEPEM
  // 1) Prefetch po najechaniu: strona, w którą zaraz klikniesz, jest już pobierana (podobnie jak instant.page)
  //    Wyłącznik w okienku: storage feat.prefetch === false (dotyczy też 1a).
  //    3.59: przeglądarka oszczędza dane = bez pobierania na zapas. (Wcześniej kończył się wtedy cały skrypt: zostawały też podpisane reklamy i puste ramki.)
  let PF = !navigator.connection?.saveData;
  try { (self.__adkMem || chrome.storage.local.get({ feat: {} })).then((o) => { if (o.feat.prefetch === false) { PF = false; } }, () => {}); } catch (_) {}
  const SKIP = /(log-?out|log-?off|sign-?out|wyloguj|delete|remove|usun|unsubscribe|checkout|cart|koszyk|add-?to|\/add\b|download|\.(zip|exe|msi|dmg|pdf|mp4|rar)(\?|$))/i;
  const site = (h) => h.split(".").slice(-2).join(".");
  const sameSite = (h) => site(h) === site(location.hostname);
  const preconnected = new Set();
  const preconnect = (origin) => {
    if (preconnected.has(origin) || preconnected.size >= 30) return;
    preconnected.add(origin);
    const l = document.createElement("link");
    l.rel = "preconnect";
    l.href = origin;
    (document.head || document.documentElement).appendChild(l);
  };
  // 1a) Chrome: strona tej samej domeny jest pobierana, gdy kursor zatrzyma się na linku na 50 ms (albo przy wciśnięciu / dotknięciu),
  //     więc w chwili kliknięcia zwykle już czeka. Tylko prefetch (sam HTML). NIE prerender: pełne renderowanie w tle ciężkich
  //     stron portali przy każdym najechaniu zabierało procesor widocznej karcie (zacięcia na kilka sekund).
  //     Do 3.34 jedna reguła na całą stronę ("moderate"): przeglądarka czekała 200 ms, a każdy link strony sprawdzała już przy
  //     wczytywaniu. Teraz reguła powstaje dla jednego adresu, dopiero gdy jest potrzebna (3.35).
  // Gdy strona sama definiuje reguły wstępnego ładowania – nie dokładamy własnych.
  const SPEC = !!(window.HTMLScriptElement && HTMLScriptElement.supports && HTMLScriptElement.supports("speculationrules"));
  const done = new Set();
  let timer, wheelAt = -1e9;
  const prefetch = (url, spec) => {
    if (done.size >= 30 || done.has(url)) return;
    if (spec && document.querySelector("script[type=speculationrules]:not([data-ytx-spec])")) return;
    done.add(url);
    let l;
    if (spec) {
      l = document.createElement("script");
      l.type = "speculationrules";
      l.dataset.ytxSpec = "1";
      l.textContent = JSON.stringify({ prefetch: [{ urls: [url], eagerness: "immediate" }] });
    } else {
      l = document.createElement("link");
      l.rel = "prefetch";
      l.href = url;
      l.as = "document";
    }
    (document.head || document.documentElement).appendChild(l);
  };
  // teraz = przycisk już wciśnięty: bez czekania
  const aim = (e, teraz) => {
    if (!PF) return;
    if (!teraz && document.readyState === "loading") return; // 3.37: treść jeszcze przychodzi – całe łącze dla niej
    const a = e.target && e.target.closest && e.target.closest("a[href]");
    if (!a || !/^https?:$/.test(a.protocol)) return;
    if (a.target === "_blank" || a.hasAttribute("download") || /\bnofollow\b/.test(a.rel) || a.hasAttribute("data-no-prerender") || SKIP.test(a.href)) return;
    if (a.origin === location.origin && a.pathname === location.pathname && a.search === location.search) return;
    clearTimeout(timer);
    const go = (f, ms) => { if (teraz) f(); else timer = setTimeout(() => { if (performance.now() - wheelAt > 150) f(); }, ms); }; // strona przewija się pod kursorem – to nie jest zamiar kliknięcia
    if (a.origin !== location.origin && !sameSite(a.hostname)) return go(() => preconnect(a.origin), 40); // obca domena: tylko wcześniejsze połączenie
    if (window.top !== window && a.target !== "_top" && a.target !== "_parent" && SPEC) return;
    const href = a.href.split("#")[0];
    // inna poddomena tej samej witryny (np. www.wp.pl -> wiadomosci.wp.pl): zwykły prefetch, reguły jej nie obsługują
    go(() => prefetch(href, SPEC && a.origin === location.origin), 50);
  };
  addEventListener("scroll", () => { wheelAt = performance.now(); }, { passive: true, capture: true });
  document.addEventListener("mouseover", (e) => aim(e, false), { passive: true, capture: true });
  document.addEventListener("pointerdown", (e) => { if (e.isTrusted && e.button === 0) aim(e, true); }, { passive: true, capture: true });
  document.addEventListener("mouseout", () => clearTimeout(timer), { passive: true, capture: true });

//#KONIEC
  // 2a) Osadzone filmy YouTube (artykuły, fora, blogi): zamiast pełnego odtwarzacza (osobny proces, kilka MB
  //     skryptów, dziesiątki MB pamięci na KAŻDY film – nawet nieoglądany) lekka zaślepka z miniaturą w tej samej
  //     ramce (srcdoc), więc układ strony się nie zmienia. Kliknięcie = prawdziwy odtwarzacz, od razu gra.
  //     Wyłączenie: localStorage.ytx_off = "embeds".
  // 3.35: pamięć strony (localStorage) czytana dopiero, gdy jest po co – pierwszy odczyt wstrzymuje stronę
  let offs = null;
  const diag = (k) => { if (offs === null) try { offs = localStorage.getItem("ytx_off") || ""; } catch (_) { offs = ""; } return offs.includes(k); };
  {
    const YT = /^https?:\/\/(?:www\.|m\.)?youtube(?:-nocookie)?\.com\/embed\/([\w-]{11})(?:[?#]|$)/;
    const esc = (u) => u.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
    const facade = (f) => {
      if (f.__adkF || f.hasAttribute("srcdoc")) return;
      const src = f.getAttribute("src") || "";
      const m = YT.exec(src);
      if (!m || diag("embeds")) return;
      // strona sama wstawia odtwarzacz po Twoim kliknięciu (własna zaślepka) – nie każemy klikać drugi raz
      if (navigator.userActivation && navigator.userActivation.isActive) return;
      f.__adkF = 1;
      const u = new URL(src, location.href);
      u.searchParams.set("autoplay", "1");
      const allow = f.getAttribute("allow") || "";
      if (!/autoplay/.test(allow)) f.setAttribute("allow", (allow ? allow + "; " : "") + "autoplay");
      const T = (k, z) => { try { return esc(chrome.i18n.getMessage(k) || z); } catch (_) { return z; } }, film = T("film", "Play video"); // stary skrypt po aktualizacji wtyczki nie ma już dostępu do tekstów
      f.setAttribute("srcdoc", '<!doctype html><meta charset="utf-8"><style>html,body{margin:0;height:100%;background:#000}' +
        'a{display:block;height:100%;position:relative;background:#000 center/cover no-repeat url(https://i.ytimg.com/vi/' + m[1] + '/hqdefault.jpg);' +
        'font:600 14px/1.3 system-ui,"Segoe UI",sans-serif;color:#fff;text-decoration:none}' +
        'b{position:absolute;left:50%;top:50%;width:68px;height:48px;margin:-24px 0 0 -34px;background:#e00;border-radius:12px;opacity:.92}' +
        'b::after{content:"";position:absolute;left:26px;top:14px;border-style:solid;border-width:10px 0 10px 18px;border-color:transparent transparent transparent #fff}' +
        'a:hover b{opacity:1;background:#f00}span{position:absolute;left:0;right:0;bottom:0;padding:8px 12px;background:linear-gradient(transparent,rgba(0,0,0,.75))}</style>' +
        '<a href="' + esc(u.href) + '" title="' + film + '"><b></b><span>' + film + " – " + T("filmOpis", "the player loads when you click") + '</span></a>');
    };
    // żywa lista ramek strony (prowadzi ją przeglądarka) zamiast przeglądania każdego dodanego fragmentu
    const frames = document.getElementsByTagName("iframe");
    const scanF = () => { for (let i = 0; i < frames.length; i++) facade(frames[i]); };
    self.__adkWatch((roots, muts) => { if (roots.length || muts.some((m) => m.type === "attributes" && m.attributeName === "src")) scanF(); });
    scanF();
  }

  // 4) Do 3.55 filmy uruchamiane przez stronę były tu wyciszane. Usunięte w 3.56 (zgłoszenie: „filmy na wp.pl startują bez dźwięku”):
  //    o tym, czy film może sam grać z dźwiękiem, decyduje przeglądarka.

  // 5) Reklama przed filmem w odtwarzaczach portali (wp.pl/money.pl): pomiń ją automatycznie
  //    i nie pozwól, by klik trafił w reklamę (otwiera stronę reklamodawcy).
  // Tylko portale WP (tam są te odtwarzacze) – wcześniej działało co 80 ms na każdej stronie i zmuszało
  // przeglądarkę do przeliczania układu strony (odczyt innerText).
  if (/(^|\.)(wp|money|o2|pudelek|abczdrowie|dobreprogramy|parenting|fotoblogia|kafeteria|polygamia|gadzetomania|autokult|sportowefakty|jastrzabpost|komorkomania|pysznosci|wawalove|totalmoney)\.pl$/.test(location.hostname)) (function adSkipper() {
    const PL = ".wp-player,wpp-sticky,[class*='player' i]";
    const SKIP = /^\s*(pomi[ńn]( reklam[ęe])?|skip( ad)?s?)(\s*[›>»]+)?\s*$/i;
    const PROMO = /reklama do \d+\s*sek|mo[żz]esz pomin|pomi[ńn]\s+reklam|skip ad/i;
    // przewijanie reklamy po cichu; po niej dźwięk wraca do poprzedniego stanu (do 3.55 film w tym samym odtwarzaczu zostawał wyciszony)
    const przewin = (v) => { if (!v.__ff) v.__adkM = v.muted; v.__ff = 1; v.muted = true; v.playbackRate = 16; };
    const inAd = (pl) => {
      if (pl.querySelector("video") === null) return false; // najpierw tani test, dopiero potem tekst
      const t = pl.innerText || "";
      return PROMO.test(t) && !/\d\d:\d\d\s*\/\s*\d\d:\d\d/.test(t);
    };
    document.addEventListener("click", (e) => {
      const pl = e.target.closest && e.target.closest(PL);
      if (!pl || !inAd(pl)) return;
      const txt = (e.target.textContent || "").trim();
      if (SKIP.test(txt) || /pomi[ńn]|skip/i.test(e.target.closest("button,[role=button],div,span,a") ? (e.target.closest("button,[role=button],div,span,a").textContent || "").slice(0, 40) : "") || e.target.closest("button,[role=button]")) return; // przyciski playera działają
      e.stopImmediatePropagation(); e.preventDefault(); // klik w obraz reklamy = nic
    }, true);
    // co 400 ms i tylko odtwarzacze, w których coś gra (odczyt innerText wymusza przeliczenie układu strony)
    setInterval(() => {
      if (document.hidden || !document.querySelector("video")) return;
      document.querySelectorAll(PL).forEach((pl) => {
        if (!pl.classList.contains("ytx-ad") && ![...pl.querySelectorAll("video")].some((v) => !v.paused || v.__ff)) return;
        if (!inAd(pl)) { pl.classList.remove("ytx-ad"); pl.querySelectorAll("video").forEach((v) => { if (v.__ff) { v.__ff = 0; v.playbackRate = 1; v.muted = v.__adkM; } v.__sk = 0; }); return; }
        pl.classList.add("ytx-ad");
        const btn = [...pl.querySelectorAll("button,[role=button],div,span,a")].find((b) => b.children.length < 3 && SKIP.test(b.textContent || "") && b.getClientRects().length);
        if (btn) { btn.click(); return; }
        pl.querySelectorAll("video").forEach((v) => {
          if (v.duration > 0 && v.duration < 150 && isFinite(v.duration)) {
            przewin(v);
            if (v.readyState >= 1 && !v.__sk) { v.__sk = 1; try { v.currentTime = Math.max(0, v.duration - 0.4); } catch (e) {} }
          }
        });
      });
    }, 400);
    // reklama krótkiego wideo: przewiń od razu po wczytaniu metadanych
    document.addEventListener("loadedmetadata", (e) => {
      const v = e.target;
      if (v.tagName !== "VIDEO" || !v.closest(PL) || !(v.duration > 0 && v.duration <= 45)) return;
      setTimeout(() => { const pl = v.closest(PL); if (pl && inAd(pl)) przewin(v); }, 30);
    }, true);
  })();

  // 7) Plansza reklamowa WP na cały ekran ("REKLAMA: Przekierowanie za N sekund" + "Przejdź teraz"):
  //    kliknij "Przejdź teraz" (pominięcie planszy); gdy plansza nie zniknie – ukryj ją.
  //    Diagnostyka: JSON.parse(localStorage.ytx_ws) – budowa ostatnio złapanych plansz.
  if (window.top === window && /(^|\.)(wp|money|o2|pudelek|abczdrowie|dobreprogramy|parenting|fotoblogia|kafeteria|polygamia|gadzetomania|autokult|jastrzabpost|komorkomania|pysznosci|wawalove|totalmoney)\.pl$/.test(location.hostname)) {
    const done = new WeakSet();
    // Cały napis przycisku, nie fragment: "zamknij" w nagłówku ("Przed świętami zamknij okna") otwierało artykuł (do 3.10)
    const SKIPTXT = /^\s*(przejd[źz]\s*(teraz|do\s+(serwisu|strony))|pomi[ńn](\s+reklam[ęe])?|zamknij(\s+reklam[ęe])?)\s*[×✕x›>»]*\s*$/i;
    const find = () => {
      const w = document.createTreeWalker(document.documentElement, 4);
      for (let t; (t = w.nextNode());) {
        if (t.length < 16 || t.length > 200 || !t.data.includes("rzekierowanie za")) continue;
        const n = t.parentElement;
        if (n && !/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(n.tagName) && !done.has(n) && n.getClientRects().length) return n;
      }
      return null;
    };
    const desc = (x) => { const r = x.getBoundingClientRect(); return x.tagName + "#" + x.id + "." + String(x.className).slice(0, 60) + " " + Math.round(r.width) + "x" + Math.round(r.height) + " " + getComputedStyle(x).position; };
    const log = (el, how) => {
      try {
        const ch = [];
        for (let x = el; x && ch.length < 12; x = x.parentElement) ch.push(desc(x));
        const l = JSON.parse(localStorage.getItem("ytx_ws") || "[]");
        l.push({ at: new Date().toISOString(), url: location.href.slice(0, 80), how, ch });
        localStorage.setItem("ytx_ws", JSON.stringify(l.slice(-5)));
      } catch (_) {}
    };
    const coverOf = (el) => { // najwyższy przodek zajmujący prawie cały ekran
      let best = null;
      for (let x = el; x && x !== document.body && x !== document.documentElement; x = x.parentElement) {
        const r = x.getBoundingClientRect();
        if (r.width >= innerWidth * 0.9 && r.height >= innerHeight * 0.7) best = x;
      }
      return best;
    };
    const check = () => {
      const t = find();
      if (!t) return;
      done.add(t);
      let box = t, btn = null;
      for (let i = 0; i < 6 && box && !btn; i++) {
        box = box.parentElement;
        if (box && (box === document.body || box.querySelector("main,article,#app-content,#site-header"))) { box = null; break; } // to już cała strona, nie plansza
        btn = box && [...box.querySelectorAll("a,button,[role=button]")].find((b) => SKIPTXT.test(b.textContent || ""));
      }
      const href = btn && btn.tagName === "A" ? btn.getAttribute("href") || "" : "";
      const safe = btn && (!href || href.startsWith("#") || href.startsWith("javascript")); // nigdy link prowadzący na inną stronę
      log(t, btn ? (safe ? "klik" : "obcy-link") : "brak-przycisku");
      if (safe) btn.click();
      setTimeout(() => {
        if (!t.isConnected || !t.getClientRects().length) return;
        const c = coverOf(t) || box;
        if (!c) return;
        c.style.setProperty("display", "none", "important");
        document.documentElement.style.removeProperty("overflow");
        document.body && document.body.style.removeProperty("overflow");
        log(t, "ukryto");
      }, safe ? 500 : 0);
    };
    let tw = 0;
    const soon = () => { if (!tw) tw = setTimeout(() => { tw = 0; try { check(); } catch (_) {} }, 200); };
    const stop = self.__adkWatch((roots, muts, texts) => { if (roots.length || texts.length) soon(); });
    setTimeout(stop, 30000); // plansza pojawia się tylko na starcie strony
  }

  // 6) Puste sloty reklamowe (zablokowana reklama zostawia białą dziurę): zwiń je.
  if (window.top === window && /(^|\.)(wp|money|o2|pudelek|abczdrowie|dobreprogramy|parenting|fotoblogia|kafeteria|polygamia|gadzetomania|autokult|jastrzabpost|komorkomania|pysznosci|wawalove|totalmoney)\.pl$/.test(location.hostname)) {
    const SLOT = '.rail-container,[class*="wp-screening-placeholder"],[class*="nav-header-height"][class*="sticky"]';
    const empty = (e) => {
      if ((e.innerText || "").trim().length) return false;
      return ![...e.querySelectorAll("img,video,iframe,canvas")].some((i) => {
        const r = i.getBoundingClientRect();
        return r.width > 100 && r.height > 60 && !/placeholder|\.svg/i.test(i.currentSrc || i.src || "");
      });
    };
    const collapseSlots = () => document.readyState === "complete" && document.querySelectorAll(SLOT).forEach((e) => {
      if (e.__ytxs) return;
      const r = e.getBoundingClientRect();
      if (r.height < 40 || r.width < 100) return;
      if (empty(e)) { e.style.setProperty("display", "none", "important"); e.__ytxs = 1; }
    });
    let ts = 0;
    const laterS = () => { if (ts) return; ts = setTimeout(() => { ts = 0; collapseSlots(); }, 300); };
    self.__adkWatch((roots) => { if (roots.length) laterS(); });
    addEventListener("load", () => { collapseSlots(); setTimeout(collapseSlots, 1000); setTimeout(collapseSlots, 3000); });
  }

  // 3) Reklamy bez stałych selektorów (własne reklamy portali z losowymi nazwami klas):
  //    znajdź etykietę "Reklama"/"Sponsorowane", ukryj kontener z obrazem/ramką i zwiń puste opakowania.
  //    WP: także etykiety ukryte przez stronę (display:none) i "AUTOPROMOCJA"; reklama obok etykiety (rodzeństwo).
  // Strażnik wydajności (samonaprawa): mierzymy własną pracę na stronie. Gdy sprawdzanie etykiet "Reklama"
  // trwa za długo (3 razy > 120 ms albo > 1,5 s łącznie), wyłączamy je na tej stronie na 7 dni
  // (localStorage.ytx_auto332 = {cecha: czas}) i zapisujemy to w liczniku "Stan" w okienku wtyczki.
  let AUTO = null;
  const autoOff = (k) => { AUTO ||= (() => { try { return JSON.parse(localStorage.getItem("ytx_auto332") || "{}"); } catch (_) { return {}; } })(); return !!AUTO[k] && Date.now() - AUTO[k] < 7 * 864e5; };
  const guard = (k) => {
    let slow = 0, total = 0, dead = false;
    return (fn) => (...a) => {
      if (dead) return;
      const t0 = performance.now();
      try { fn(...a); } finally {
        const dt = performance.now() - t0;
        total += dt;
        if (dt > 120) slow++;
        if (slow >= 3 || total > 1500) {
          dead = true;
          try {
            autoOff(k); AUTO[k] = Date.now(); localStorage.setItem("ytx_auto332", JSON.stringify(AUTO));
            const d = new Date().toISOString().slice(0, 10);
            let h = JSON.parse(localStorage.getItem("ytx_health") || "{}");
            if (h.d !== d) h = { d, strip: 0, ads: 0, skip: 0 };
            h.jank = (h.jank || 0) + 1;
            localStorage.setItem("ytx_health", JSON.stringify(h));
          } catch (_) {}
        }
      }
    };
  };
  if (window.top === window) {
    let labOff = null; // sprawdzane przy pierwszej znalezionej etykiecie albo w wolnej chwili, nie na starcie strony
    const off = () => (labOff ??= autoOff("labels") || diag("labels"));
    const timed = guard("labels");
    const WPH = /(^|\.)(wp|money|o2|pudelek|abczdrowie|dobreprogramy|parenting|fotoblogia|kafeteria|polygamia|gadzetomania|autokult|jastrzabpost|komorkomania|pysznosci|wawalove|totalmoney)\.pl$/.test(location.hostname);
    // „reklama” w innych językach (3.45). To też zwykłe słowa, więc z tymi etykietami znikają tylko puste ramki, nigdy obraz ani tekst.
    const OBCE = "anzeigen?|werbung|publicité|annonces?|pubblicità|publicidade?|publicitate|publicitat|advertenties?|reclame|annons(?:er)?|annonser?|reklame|mainos|hirdetés|reklám|reklam|inzerce|διαφήμιση|реклама";
    const LABEL = WPH ? /^\s*(reklama|sponsorowane|sponsored|advertisement|autopromocja)\s*$/i : new RegExp("^\\s*(reklama|sponsorowane|sponsored|advertisement|" + OBCE + ")\\s*$", "i");
    const TYLKO = new RegExp("^\\s*(" + OBCE + ")\\s*$", "i");
    const PLAYER = '.wp-player,wpp-sticky,.video-placeholder,[class*="player" i],[id*="player" i],[class*="video" i],[class*="wideo" i],[data-testid*="player" i]';
    const SKIPZONE = 'header,nav,footer,[id*="services" i],[class*="menu" i],[class*="footer" i],a[href]';
    const noMedia = (q) => ![...q.querySelectorAll("img,iframe,video,canvas,svg,ins")].some((x) => x.getClientRects().length > 0);
    const bigMedia = (q, minW = 200) => [...q.querySelectorAll("img,iframe,canvas,ins")].some((x) => {
      const r = x.getBoundingClientRect();
      return (r.width >= minW && r.height >= 90) || (r.width >= 120 && r.height >= 240);
    });
    // 3.58: ukrywanie paczkami. Najpierw pomiary wszystkich etykiet, potem wszystkie zmiany – na przemian (jak do 3.57) każda kolejna etykieta
    // zmuszała przeglądarkę do ułożenia całej strony od nowa.
    let paczka = null;
    const none = (c) => c.style.setProperty("display", "none", "important");
    const hide = (c) => { if (paczka) paczka.push(c); else { none(c); collapse([c]); } };
    const razem = (fn) => { if (paczka) return fn(); const p = (paczka = []); try { return fn(); } finally { paczka = null; if (p.length) { p.forEach(none); collapse(p); } } };
    const collapse = (l) => { // puste opakowania ukrytych elementów, poziom po poziomie
      for (let i = 0; i < 3 && l.length; i++) {
        l = [...new Set(l.map((c) => c.parentElement))].filter((q) => {
          if (!q || q === document.body || q === document.documentElement || q.matches(PLAYER) || q.querySelector("video") || q.getBoundingClientRect().height > 900) return false;
          return ![...q.children].some((n) => getComputedStyle(n).display !== "none" && (n.innerText || "").trim()) && noMedia(q);
        });
        l.forEach(none);
      }
    };
    const okBox = (p) => {
      const pr = p.getBoundingClientRect();
      if (pr.height > 800 || pr.width > innerWidth * 1.01) return false;
      return p.textContent.length <= 240 || (p.innerText || "").length <= 240; // innerText przelicza układ strony – tylko gdy trzeba
    };
    // etykieta ukryta przez stronę: pierwszy przodek z dużym obrazem/ramką reklamy
    const hiddenLabel = (el) => {
      if (el.closest(SKIPZONE)) return true;
      let c = el;
      for (let i = 0; i < 8; i++) {
        const p = c.parentElement;
        if (!p || p === document.body || p === document.documentElement) return false;
        c = p;
        if (c.getClientRects().length === 0) continue; // przodek też ukryty – idź wyżej
        if (!okBox(c) || c.matches(PLAYER) || c.querySelector("video," + PLAYER)) return false;
        if (bigMedia(c)) { hide(c); return true; }
      }
      return false;
    };
    // reklama tuż obok etykiety (np. "REKLAMA" jako zakładka nad banerem)
    const siblingAd = (el) => {
      let c = el;
      for (let i = 0; i < 3 && c; i++, c = c.parentElement) {
        for (const s of [c.nextElementSibling, c.previousElementSibling]) {
          if (!s || s.matches(PLAYER) || s.querySelector("video," + PLAYER) || (s.innerText || "").length > 240) continue;
          if (bigMedia(s, 300)) { hide(s); hide(c); return true; }
        }
      }
      return false;
    };
    // 3.34: po zablokowanej reklamie zostawała pusta ramka z samym napisem "Reklama" (i np. przyciskiem "Zgłoś").
    // Ramka, w której poza etykietą nie ma nic (tekstu, obrazu, linku, pola), znika. Gdy strona później wstawi do niej treść – wraca.
    const RESZTA = new RegExp("reklama|advertisement|" + OBCE + "|zgłoś( reklamę)?|report( ad)?|melden|signaler|zamknij|close|[×✕]|\\bx\\b", "gi");
    const CZYJES = "a[href],input,select,textarea,video,audio,[role=tab],[role=menuitem]";
    const puste = new Map();
    const samaEtykieta = (q) => {
      const pusty = (t) => !t.replace(RESZTA, "").trim(), t = q.textContent;
      return t.length < 4000 && (pusty(t) || (!!q.querySelector("script,style,noscript,template") && pusty(q.innerText || ""))); // w ramkach bywają skrypty – liczy się tekst widoczny
    };
    const widac = (x) => { const r = x.getBoundingClientRect(); return r.width > 40 && r.height > 40; }; // ikona przy "Zgłoś" to nie treść
    const pustaRamka = (el) => {
      if (/sponsor/i.test(el.textContent) || el.closest(SKIPZONE + ",button,[role=button],[role=tab],[onclick],li")) return false;
      let c = el, best = null;
      for (let i = 0; i < 7; i++) {
        c = c.parentElement;
        if (!c || c === document.body || /^(HTML|MAIN|ARTICLE|FORM|TABLE)$/.test(c.tagName) || c.matches(PLAYER) || !samaEtykieta(c)) break;
        if (c.querySelector(CZYJES) || [...c.querySelectorAll("img,iframe,canvas,svg,ins,object,embed")].some(widac)) break;
        const r = c.getBoundingClientRect();
        if (r.height > 1300) break;
        if (r.height >= 90 && r.width >= 100) best = c;
      }
      // strona jeszcze się wczytuje, a ramka jest ostatnia: treść może dopiero przyjść
      if (!best || (document.readyState === "loading" && !best.nextElementSibling)) return false;
      puste.set(best, 1); hide(best); return true;
    };
    const wroc = (c) => {
      for (const q of puste.keys()) {
        if (!q.isConnected) { puste.delete(q); continue; }
        if (q.querySelector("p,h1,h2,h3,a[href]") && q.textContent.length > 300) { for (let p = q, i = 0; p && i < 4; i++, p = p.parentElement) if (p.style.display === "none") p.style.removeProperty("display"); puste.delete(q); const e = []; gather(q, e); for (const el of e) { el.__ytx = 0; c.push(el); } }
      }
    };
    // Sprawdzenie jednej etykiety; zwraca true, gdy sprawa załatwiona (nie trzeba ponawiać)
    const checkLabel = (el) => {
      if (!el.isConnected || el.children.length > 0 || (el.__ytx || 0) >= 12 || !LABEL.test(el.textContent)) return true;
      if (el.closest(PLAYER)) { el.__ytx = 9; return true; } // "Reklama" w odtwarzaczu – nie ruszaj playera
      const r = el.checkVisibility && !el.checkVisibility() ? { width: 0, height: 0 } : el.getBoundingClientRect(); // ukryta: nie trzeba układać strony
      if (r.width === 0 || r.height === 0) {
        if (WPH && hiddenLabel(el)) { el.__ytx = 9; return true; }
        el.__ytx = (el.__ytx || 0) + 1; return false; // jeszcze nie wyrenderowany – spróbuj później
      }
      // 3.52: także napis rozciągnięty na całe miejsce po reklamie (corriere.it, yahoo.com: 300×600) – byle nie duży nagłówek
      if ((r.height <= 40 || parseFloat(getComputedStyle(el).fontSize) <= 20) && pustaRamka(el)) { el.__ytx = 9; return true; }
      if (r.width > 260 || r.height > 40) { if (document.readyState === "loading") return false; el.__ytx = 9; return true; }
      if (el.closest("footer,nav")) { el.__ytx = 9; return true; }
      let c = el;
      if (!TYLKO.test(el.textContent)) for (let i = 0; i < 6; i++) {
        const p = c.parentElement;
        if (!p || p === document.body || p === document.documentElement || !okBox(p)) break;
        c = p;
        if (c.matches(PLAYER) || c.querySelector("video," + PLAYER)) break; // kontener z filmem/playerem – nigdy nie ukrywaj
        if (c.querySelector("iframe,img,ins,canvas") && c.getBoundingClientRect().height >= 90) { hide(c); el.__ytx = 9; return true; }
      }
      if (WPH && siblingAd(el)) { el.__ytx = 9; return true; }
      el.__ytx = (el.__ytx || 0) + 1; // kontener mógł jeszcze nie dostać obrazu – ponów później
      return false;
    };
    const TAG_RE = /^(SPAN|DIV|P|SMALL|B|I|STRONG|LABEL|H6|EM)$/;
    const retry = new Set();
    // kandydaci: elementy bez dzieci, których cały tekst to etykieta. 3.32: przeglądamy same napisy i czytamy tylko te o długości
    // etykiety (0,8 ms na stronie z 19 tys. elementów) – wcześniej każdy element po kolei, na słabszym komputerze 0,2–0,8 s.
    const gather = (root, out) => {
      if (root.nodeType !== 1) return;
      const w = document.createTreeWalker(root, 4);
      for (let t; (t = w.nextNode());) {
        const n = t.length;
        if (n < 6 || n > 60 || !LABEL.test(t.data)) continue;
        const el = t.parentElement;
        if (el && TAG_RE.test(el.tagName) && el.children.length === 0 && LABEL.test(el.textContent)) out.push(el);
      }
    };
    let lastWall = 0, lastRetry = -1e9;
    const run = (cands) => {
      // czekające etykiety najwyżej co 0,4 s, a nie przy każdej zmianie strony (każde sprawdzenie mierzy położenie elementów)
      if (performance.now() - lastRetry > 400) { lastRetry = performance.now(); for (const el of retry) cands.push(el); retry.clear(); }
      razem(() => { for (const el of cands) if (!checkLabel(el)) retry.add(el); });
      if (WPH && performance.now() - lastWall > 2000) { lastWall = performance.now(); wallpaper(); }
    };
    const sweep = timed(() => { const c = []; if (document.body) gather(document.body, c); if ((c.length || document.readyState === "complete") && off()) return; run(c); }); // pełne – tylko kilka razy przy wczytaniu
    // Po zmianach na stronie sprawdzamy WYŁĄCZNIE dodane fragmenty, w wolnej chwili przeglądarki.
    // (Wcześniej każda zmiana = przegląd wszystkich elementów strony + pomiary układu – zacięcia przy przewijaniu
    //  długich stron i stron, które ciągle się zmieniają.)
    const added = [];
    let queued = false;
    const idle = window.requestIdleCallback ? (f, o) => window.requestIdleCallback(f, o) : ((f) => setTimeout(f, 50));
    const flushAdded = timed(() => {
      queued = false;
      if (document.hidden || off()) { added.length = 0; return; }
      const roots = added.splice(0, added.length), c = [];
      for (const n of roots) if (n.isConnected) gather(n, c);
      if (puste.size) wroc(c);
      if (c.length || retry.size) run(c);
    });
    // Nowe fragmenty: najpierw szybkie sprawdzenie (do 4 ms) w TEJ SAMEJ klatce, przed wyświetleniem – reklama z etykietą
    // nie zdąży mignąć. Reszta i ponowienia – w wolnej chwili, jak dotąd.
    let fast = false;
    const fastAdded = timed(() => {
      fast = false;
      const c = [], t0 = performance.now();
      let i = 0;
      while (i < added.length && performance.now() - t0 < 4) { const n = added[i++]; if (n.isConnected) gather(n, c); }
      added.splice(0, i);
      if (c.length && off()) return;
      if (c.length) razem(() => { for (const el of c) if (!checkLabel(el)) retry.add(el); });
      if (!queued && (added.length || retry.size || puste.size)) { queued = true; idle(flushAdded, { timeout: 400 }); }
    });
    self.__adkWatch((roots, muts, texts) => {
      for (const n of roots) added.push(n);
      // tekst etykiety wstawiony później. 3.58: tylko etykiety – odstępy w kodzie strony też są „tekstem”, a przez nie przeglądana była od nowa cała strona
      for (const t of texts) if (t.length > 5 && t.length < 60 && t.parentElement && !t.parentElement.children.length && LABEL.test(t.data)) added.push(t.parentElement);
      if (added.length > 5000) added.splice(0, added.length - 5000);
      if (!fast && added.length) { fast = true; requestAnimationFrame(fastAdded); }
    });
    // obraz/ramka właśnie się wczytały: etykieta "Reklama" czekająca w tym samym bloku jest sprawdzana przed wyświetleniem
    document.addEventListener("load", (e) => {
      const t = e.target;
      if (!retry.size || !t || !/^(IMG|IFRAME)$/.test(t.tagName)) return;
      const near = [];
      for (const el of retry) { let p = el; for (let i = 0; i < 7 && p; i++, p = p.parentElement) if (p.contains(t)) { near.push(el); break; } }
      if (near.length) requestAnimationFrame(timed(() => razem(() => { for (const el of near) if (checkLabel(el)) retry.delete(el); })));
    }, true);
    // WP: tapeta reklamowa w tle strony (duży obraz tła na całą szerokość w górnych warstwach strony)
    const wallpaper = () => {
      for (const e of document.querySelectorAll("html, body, body > *, body > * > *, body > * > * > *")) {
        if (e.__ytxBg) continue;
        const cs = getComputedStyle(e);
        if (!/url\(/.test(cs.backgroundImage)) continue;
        const r = e.getBoundingClientRect();
        if (e !== document.documentElement && e !== document.body && (r.width < innerWidth * 0.9 || r.height < 500)) continue;
        e.__ytxBg = 1;
        e.style.setProperty("background-image", "none", "important");
      }
    };
    // 3.58: to, co było na stronie przed startem tego skryptu, przeglądamy raz od razu, a dodane później – obserwator wyżej. Na końcu wczytywania
    // HTML wystarczy ponowić czekające etykiety (do 3.57 cała strona była wtedy przeglądana drugi raz).
    if (document.readyState === "loading") { sweep(); document.addEventListener("DOMContentLoaded", timed(() => { if ((retry.size || WPH) && !off()) { lastRetry = -1e9; run([]); } })); } else sweep();
    addEventListener("load", () => { sweep(); setTimeout(sweep, 800); setTimeout(sweep, 2500); setTimeout(sweep, 6000); });
  }
}
