// Jakość filmów YouTube (3.18): jedna jakość na cały film, wybrana przed pierwszą klatką – na stronie filmu, w Shorts,
// w filmach osadzonych na innych stronach i w YouTube Music.
//
// 3.17 (zawsze najwyższa, a przy kłopotach w dół i po 45 s znów w górę) na innych komputerach skakała HD ↔ 4K i długo
// kręciła kółkiem. Przyczyny (zmierzone 20.12.2026): decyzje opierały się na pomiarze łącza z YouTube, zaniżonym nawet
// 5 razy; powrót w górę w trakcie filmu szedł zakresem jakości, przy którym plakietka na zębatce pokazuje jakość
// pobieraną, a nie wyświetlaną; zmiana kodeka przeładowywała film. Teraz: prawdziwy pomiar łącza (sekcja 4), wspólny dla
// wszystkich okien, jedna decyzja na film z zapasem na start i przeskoki, żadnych powrotów w górę w trakcie filmu.
//
// Wyłączanie: localStorage.ytx_off = "quality" (całość), "codec", "lite". Pamięć: ytx_hw (co dekoduje karta graficzna),
// ytx_link [[czas, Mb/s]], ytx_act (okna grające teraz), ytx_lite {l: 0–3, t}, ytx_codec {jakość: kodek}, ytx_cpu {q, f, t}.
(() => {
  const MARK = Symbol.for("ytx.quality");
  if (window[MARK]) return;
  const embed = /^\/embed\//.test(location.pathname);
  if (window !== window.top && !embed) return; // czat na żywo, ramki pomocnicze
  try { if (localStorage.getItem("adk_stop")) { document.documentElement.setAttribute("data-adk-stop", ""); return; } } catch (_) {} // strona wstrzymana w okienku (3.57, cosmetic.js)
  const api = { filter: (x) => x };
  try { Object.defineProperty(window, MARK, { value: api }); } catch (_) {}
  let OFF = [];
  try { OFF = (localStorage.getItem("ytx_off") || "").split(","); } catch (_) { return; } // ramka bez dostępu do pamięci
  const off = (k) => OFF.includes(k);
  if (off("quality")) return;

  const PHONE = location.hostname === "m.youtube.com";
  const LV = { 4320: "highres", 2160: "hd2160", 1440: "hd1440", 1080: "hd1080", 720: "hd720", 480: "large", 360: "medium", 240: "small", 144: "tiny" };
  const STEPS = [4320, 2160, 1440, 1080, 720], ALL = [...STEPS, 480, 360, 240, 144];
  const DAY = 864e5, now = () => performance.now();
  const get = (k) => { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch (_) { return null; } };
  const put = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} };
  const mark = (t) => performance.mark("yt-q " + t);
  // Sufity i pomiary nauczone przez wcześniejsze wersje już nie obowiązują
  for (const k of ["ytx_cap", "ytx_low", "ytx_vp9", "ytx_vp9auto", "ytx_av1auto", "ytx_av1", "ytx_net", "ytx_netn", "ytx_hqseek", "ytx_bw"]) try { localStorage.removeItem(k); } catch (_) {}

  try { if (localStorage.getItem("ytx_qv") !== "318") { for (const k of ["ytx_cpu", "ytx_codec", "ytx_lite"]) localStorage.removeItem(k); localStorage.setItem("ytx_qv", "318"); } } catch (_) {}

  // ---------- 1) Komputer: co dekoduje karta graficzna ----------
  const TYPES = { av1: 'video/mp4; codecs="av01.0.17M.08"', vp9: 'video/webm; codecs="vp09.00.61.08"', h264: 'video/mp4; codecs="avc1.640034"' };
  const fam = (mime) => (/av01/i.test(mime) ? "av1" : /vp0?9/i.test(mime) ? "vp9" : /avc1/i.test(mime) ? "h264" : "");
  // HDR to osobne wersje: na zwykłym ekranie odtwarzacz ich nie użyje, więc nie mogą "zastąpić" wersji SDR (ucinało 4K)
  const group = (f) => f.quality + (/HDR/.test(f.qualityLabel || "") || /vp0?9\.0?2|av01\.[\w]+\.\w+\.10/.test(f.mimeType || "") ? " hdr" : "");
  let hw = get("ytx_hw");
  const cores = navigator.hardwareConcurrency || 8, mem = navigator.deviceMemory || 8; // Firefox nie podaje pamięci
  const hwOk = (f, q) => !hw || !!hw[f]?.includes(q);
  const weak = () => cores <= 4 || mem <= 4 || (cores <= 8 && !!hw && !hwOk("vp9", 2160) && !hwOk("av1", 2160));

  // 3.20: słabszy komputer bez dekodera 4K w karcie graficznej → Full HD; pozostałe → najwyższa, jaką uniesie łącze
  const tierTop = () => (weak() && !(hw && (hwOk("vp9", 2160) || hwOk("av1", 2160))) ? 1080 : 9999);

  // ---------- 2) Odchudzanie ----------
  let lite = get("ytx_lite");
  const level = () => (off("lite") ? 0 : Math.max(weak() ? 1 : 0, lite && lite.t > Date.now() ? lite.l : 0));
  const paint = () => {
    const h = document.documentElement, l = level();
    if (!h) return;
    if (l) { if (h.getAttribute("data-adk-lite") !== String(l)) h.setAttribute("data-adk-lite", l); } else h.removeAttribute("data-adk-lite");
  };
  const tier = () => { try { const t = weak() ? "weak" : "strong"; if (localStorage.getItem("ytx_tier") !== t) localStorage.setItem("ytx_tier", t); } catch (_) {} };
  if (document.documentElement) paint(); else document.addEventListener("readystatechange", paint, { once: true });
  tier();
  const probe = (async () => {
    const MC = navigator.mediaCapabilities, r = {};
    if (!MC?.decodingInfo) return;
    await Promise.all(Object.entries(TYPES).map(async ([f, contentType]) => {
      const ok = await Promise.all(STEPS.map((h) => MC.decodingInfo({ type: "media-source", video: { contentType, width: Math.round(h * 16 / 9), height: h, bitrate: h * 1e4, framerate: 60 } })
        .then((x) => x.supported && x.powerEfficient, () => false)));
      r[f] = STEPS.filter((_, i) => ok[i]);
    }));
    if (JSON.stringify(r) !== JSON.stringify(hw)) { hw = r; put("ytx_hw", r); store(); }
    paint(); tier();
  })();

  // ---------- 3) Kodek osobno dla każdej rozdzielczości ----------
  // Z listy wersji filmu zostawiamy w każdej rozdzielczości te, które dekoduje karta graficzna (jeśli są). Żadna
  // rozdzielczość nie znika. (Wcześniejsze wyłączenie VP9 dla całej przeglądarki ucinało wszystko powyżej 1080p.)
  // 3.20: rodzina zostawiona w wyższej rozdzielczości zostaje też we wszystkich niższych. Odtwarzacz bierze jedną rodzinę na cały
  // film: gdy 4K było tylko w VP9, a z 1080p VP9 wycięliśmy (karta dekoduje H.264), widział wyłącznie 4K i 1440p, grające
  // 1080p zgłaszał jako "medium", a w menu zostawało "Automatyczna".
  api.filter = (sd) => {
    try {
      const a = sd?.adaptiveFormats;
      if (off("codec") || !Array.isArray(a)) return sd;
      const pref = get("ytx_codec") || {}, groups = {};
      for (const f of a) { const k = f.quality && fam(f.mimeType || ""); if (k) (groups[group(f)] ||= new Set()).add(k); }
      const bad = {}, kept = {}, cap = tierTop() === 1080 && pref.hd1080?.c; // cap: Full HD w tym kodeku gubiło klatki
      const ord = (g) => (ALL.findIndex((x) => LV[x] === g.split(" ")[0]) + 99) % 99;
      for (const [g, set] of Object.entries(groups).sort((x, y) => ord(x[0]) - ord(y[0]))) {
        const up = (kept[g.split(" ")[1] || ""] ||= new Set()); // rodziny zostawione wyżej (HDR osobno)
        if (set.size < 2) { for (const x of set) up.add(x); continue; }
        const q = g.split(" ")[0];
        const want = pref[q]?.c, h = +STEPS.find((s) => LV[s] === q) || 720;
        let good = set.has(want) ? [want] : [...set].filter((x) => hwOk(x, h));
        if (good.length && !cap) good = [...set].filter((x) => good.includes(x) || up.has(x));
        for (const x of good.length ? good : set) up.add(x);
        if (good.length && good.length < set.size) bad[g] = good;
      }
      // gubione klatki w Full HD na słabszym komputerze: cały film w lżejszym kodeku, też kosztem 4K w menu
      if (cap && groups.hd1080?.has(cap)) for (const [g, set] of Object.entries(groups)) if (!g.includes(" ")) bad[g] = set.has(cap) ? [cap] : [];
      if (Object.keys(bad).length) sd.adaptiveFormats = a.filter((f) => { const k = f.quality && fam(f.mimeType || ""); const g = k && bad[group(f)]; return !g || g.includes(k); });
    } catch (_) {}
    return sd;
  };
  // Film osadzony nie przechodzi przez inject.js: AV1 bez dekodera w karcie graficznej wyłączamy u źródła (zostaje VP9, też 4K)
  if (embed && !off("codec") && hw && !hwOk("av1", 1080) && hwOk("vp9", 1080)) {
    for (const MS of [window.MediaSource, window.ManagedMediaSource]) {
      if (!MS?.isTypeSupported) continue;
      MS.isTypeSupported = new Proxy(MS.isTypeSupported, { apply: (t, th, a) => (/av01/i.test(String(a[0] || "")) ? false : Reflect.apply(t, th, a)) });
    }
  }

  // ---------- 4) Prawdziwa prędkość łącza ----------
  // Przeglądarka podaje rozmiar i czas każdej porcji filmu. Pomiar samego YouTube jest do niczego: na łączu 100 Mb/s
  // pokazywał od 20 do 90 (przez to 3.17 co chwilę obniżała i podnosiła jakość). Wspólny dla wszystkich okien i kart.
  const MB = 1e6;
  const link = () => { // Mb/s albo 0, gdy jeszcze nic nie wiadomo; górna ćwiartka, bo okna pobierające naraz dzielą się łączem
    const a = (get("ytx_link") || []).filter((x) => Date.now() - x[0] < 3 * DAY).slice(-12).map((x) => x[1]).sort((x, y) => x - y);
    return a.length ? a[Math.min(a.length - 1, Math.floor(a.length * 0.7))] : 0;
  };
  const learn = (mbit) => put("ytx_link", (get("ytx_link") || []).concat([[Date.now(), Math.round(mbit * 10) / 10]]).slice(-20));
  try {
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) {
        const ms = e.responseEnd - e.responseStart;
        if (e.transferSize > 4e5 && ms > 40 && /\/videoplayback/.test(e.name)) learn((e.transferSize * 8) / 1000 / ms);
      }
    }).observe({ type: "resource", buffered: true });
  } catch (_) {}
  // Podgląd na żywo trwającego pobierania (liczymy tylko bajty): po ok. pół sekundy wiadomo, czy łącze uniesie wybraną jakość
  let live = { t: 0, b: 0, n: 0 };
  const flow = () => { const ms = live.n - live.t; return ms > 600 && live.b > 1.5e5 ? (live.b * 8) / 1000 / ms : 0; };
  // Zapytania o film bez żadnej odpowiedzi (inject.js nie przeładowuje filmu, póki coś naprawdę idzie)
  const waits = new Map();
  let reqs = 0;
  api.pending = () => { const t = now(); for (const x of waits.values()) if (t - x < 6000) return true; return t - live.n < 1000 && live.b > 0; };
  const tap = (r) => {
    try {
      const body = r.body, get0 = body.getReader;
      let total = 0;
      body.getReader = function () {
        const rd = get0.apply(this, arguments), read = rd.read;
        rd.read = function () {
          const p = read.apply(this, arguments);
          p.then((x) => {
            const n = x.value?.byteLength, t = now();
            // pusta odpowiedź "wczytaj film od nowa" ma 104–123 bajty; ponowieniem zajmuje się inject.js
            if (x.done && total > 40 && total < 400) { performance.mark("yt-empty " + total); api.empty?.(); }
            if (!n) return;
            total += n;
            if (t - live.n > 400) live = { t, b: 0, n: t }; else { live.b += n; live.n = t; } // przerwa = nowa porcja
          }, () => {});
          return p;
        };
        return rd;
      };
    } catch (_) {}
    return r;
  };
  const fetch0 = window.fetch;
  window.fetch = function (a) {
    const p = fetch0.apply(this, arguments);
    const u = typeof a === "string" ? a : a?.url || String(a || "");
    if (!u.includes("/videoplayback")) return p;
    const id = ++reqs;
    waits.set(id, now());
    return p.then((r) => { waits.delete(id); return tap(r); }, (e) => { waits.delete(id); throw e; });
  };

  // ---------- 5) Ile okien gra teraz filmy i ile łącza potrzebują ----------
  const ME = Math.random().toString(36).slice(2);
  const beat = (mbit) => { const o = get("ytx_act") || {}, t = Date.now(); for (const k in o) if (t - o[k][0] > 12000) delete o[k]; if (mbit) o[ME] = [t, mbit]; else delete o[ME]; put("ytx_act", o); };
  const others = () => { const o = get("ytx_act") || {}; return Object.keys(o).filter((k) => k !== ME && Date.now() - o[k][0] < 12000).map((k) => o[k][1]); };

  // ---------- 6) Jedna jakość na cały film ----------
  // Wybrana przed pierwszą klatką i ustawiona na sztywno (dół = góra), więc plakietka na zębatce zawsze zgadza się z obrazem.
  // Najwyższa, jaką łącze uniesie z zapasem: 3× przepływność filmu, żeby start i przeskok nie pokazywały kółka.
  // W trakcie filmu jakość NIGDY nie rośnie; w dół najwyżej dwa razy i tylko po prawdziwym zatrzymaniu.
  const GUESS = { 4320: 60, 2160: 24, 1440: 12, 1080: 5, 720: 2.5, 480: 1.2, 360: 0.7, 240: 0.4, 144: 0.2 };
  const cpuCap = (fast) => { const c = get("ytx_cpu"); return c && c.t > Date.now() && (fast || !c.f) ? c.q : 9999; };
  // 8K tylko na ekranie 4K i z dekodowaniem na karcie: na mniejszym nie widać różnicy, a start i przeskok trwają 3–4 s
  const big = Math.min(screen.width, screen.height) * (window.devicePixelRatio || 1) >= 2100;
  const hwTop = () => (big && hw && (hwOk("av1", 4320) || hwOk("vp9", 4320)) ? 4320 : 2160);
  // Bez dekodera w karcie graficznej film liczy procesor: jedno okno w pełnej jakości, dwa do 1440p, trzy i więcej w Full HD –
  // trzy filmy 4K naraz zatykały słabszy komputer (start po kilkunastu sekundach)
  const cpuTop = () => { const n = others().length; return !hw || !n || hwOk("vp9", 2160) || hwOk("av1", 2160) ? 9999 : n === 1 ? 1440 : 1080; };
  // 3.28: jakość wyraźnie większa niż ekran (4K na Full HD) tylko przy dużym zapasie łącza (8×). Na 50 Mb/s przeskok w 4K
  // trwał 2,4 s, w 1440p 0,6–1,4 s, a na ekranie Full HD różnicy prawie nie widać. Na 300 Mb/s 4K zostaje (przeskok 0,4–1,1 s).
  // 3.32: na takim ekranie w ogóle nie włączamy 4K sami. Chwilowy skok pomiaru łącza (244 Mb/s zamiast ok. 60) wybierał 4K na ekranie
  // Full HD i film ruszał po 6,7 s zamiast 2,0 s. W menu odtwarzacza 4K nadal można wybrać ręcznie.
  const over = (x) => x > 1.4 * Math.min(screen.width, screen.height) * (window.devicePixelRatio || 1);
  // 3.42 (życzenie użytkownika): mocny komputer dostaje 4K także na mniejszym ekranie. Mocny = 8 wątków, 16 GB pamięci i dekoder 4K w karcie
  // graficznej. Łącze liczymy tu ostrożniej (co najmniej 3 pomiary; zwykły, nie najlepszy ≥ 2× film): chwilowy skok ani nieznane łącze
  // nie włączą 4K – pierwszy film na łączu 30 Mb/s przeskakiwał wtedy po 2–6 s. Pomiary są już po pierwszym filmie. Zmierzone 25.12 na ekranie Full HD (Wi-Fi, ok. 40–390 Mb/s): start 0,25–0,9 s, 0 zatrzymań, przeskoki średnio o ok. 0,2 s dłuższe niż w 1440p.
  // Pozostałe komputery: jak dotąd (słabsze Full HD). Wyłączenie: ytx_off=4k.
  const mocny = () => !off("4k") && !PHONE && cores >= 8 && (navigator.deviceMemory === undefined ? cores >= 12 : mem >= 16) && !!hw && (hwOk("vp9", 2160) || hwOk("av1", 2160));
  const zwykle = () => { const a = (get("ytx_link") || []).filter((x) => Date.now() - x[0] < 3 * DAY).slice(-12).map((x) => x[1]).sort((x, y) => x - y); return a.length >= 3 ? a[Math.floor(a.length * 0.4)] : 0; };
  const duzo = (r, x) => !over(x) || (mocny() && zwykle() >= 2 * r);
  api.mocny = mocny;
  const fits = (r, s, busyMb, x) => duzo(r, x) && (!s || s >= 3 * r) && (!s || s - busyMb >= 1.5 * r);
  // 3.28: Shorts – okno rolki ma ok. 460×820 punktów, więc Full HD (1080×1920) to już więcej, niż widać. 4K pobierało 6× więcej
  // danych i przy szybkim przewijaniu rolki czekały z kółkiem; na wolnym łączu wystarcza 720×1280.
  const isShorts = (path = location.pathname) => path.startsWith("/shorts");
  const shortsTop = (path) => (isShorts(path) ? 1080 : 9999);
  // 3.31: telefon (m.youtube.com) – ekran ma ok. 1080 punktów szerokości, więc Full HD to najwięcej, co widać. Sieć komórkowa
  // albo włączone oszczędzanie danych: 720p, żeby nie zjadać pakietu
  const phoneTop = () => { if (!PHONE) return 9999; const c = navigator.connection || {}; return c.saveData || c.type === "cellular" ? 720 : 1080; };
  const avail = (p) => { const a = p.getAvailableQualityLevels?.() || []; const hd = STEPS.filter((x) => a.includes(LV[x])); return hd.length ? hd : ALL.filter((x) => a.includes(LV[x])).slice(0, 1); }; // stary film bez HD: jego najwyższa
  const formats = (p, q) => { try { return (p.getPlayerResponse().streamingData.adaptiveFormats || []).filter((f) => f.quality === LV[q]); } catch (_) { return []; } };
  // przepływność wersji, którą odtwarzacz naprawdę weźmie: HDR liczymy tylko na ekranie HDR
  const hdrScreen = () => matchMedia("(dynamic-range: high)").matches;
  const usable = (p, q) => { const a = formats(p, q), sdr = a.filter((f) => !group(f).includes(" ")); return sdr.length && !hdrScreen() ? sdr : a; };
  const rate = (p, q) => Math.max(0, ...usable(p, q).map((f) => f.averageBitrate || f.bitrate || 0)) / MB || GUESS[q];
  const fast = (p) => [2160, 1440, 1080].some((q) => formats(p, q).some((f) => f.fps > 40));
  // 3.20: poniżej Full HD film zaczyna się tylko na łączu naprawdę za wolnym: co najmniej 4 pomiary i wszystkie razem poniżej przepływności
  const slow = (s, r) => !!s && s < r && (get("ytx_link") || []).filter((x) => Date.now() - x[0] < 3 * DAY).length >= 4;
  // s = prędkość łącza; below = tylko jakości niższe od podanej
  const choose = (p, s, below = 9999) => {
    const av = avail(p).filter((x) => x < below && x <= Math.min(hwTop(), phoneTop(), shortsTop(), tierTop(), cpuTop(), cpuCap(fast(p))));
    const o = others().reduce((a, b) => a + b, 0);
    return av.find((x) => (x > 1080 ? fits(rate(p, x), s, o, x) : x > 720 && isShorts() ? !s || s - o >= 6 * rate(p, x) : x > 720 ? !slow(s, rate(p, x)) : true)) || av[av.length - 1] || avail(p).pop() || 0;
  };

  // Zapisana jakość i prędkość – odtwarzacz czyta je przed pierwszym fragmentem; potem dokładny wybór robi pin()
  const KEY = "yt-player-quality", BW = "yt-player-bandwidth";
  function store(e) {
    try {
      let path = location.pathname; // przy przejściu liczy się strona docelowa: rolki wczytują następną z zapisaną jakością
      try { const u = e?.detail?.url || e?.detail?.endpoint?.commandMetadata?.webCommandMetadata?.url; if (u) path = new URL(u, location.href).pathname; } catch (_) {}
      const t = Date.now(), s = link();
      const want = s ? Math.max(1.5e6, s * 125000) : 15e6;
      let o = null, d = null;
      try { o = JSON.parse(localStorage.getItem(BW)); d = JSON.parse(o.data); } catch (_) {}
      const ok = d && +o.expiration > t;
      if (!(ok && +d.byterate >= want)) localStorage.setItem(BW, JSON.stringify({ data: JSON.stringify({ delay: 0.05, stall: 0, init: t, interruptions: [], ...(ok ? d : {}), byterate: want }), expiration: ok ? o.expiration : t + 30 * DAY, creation: ok ? o.creation : t }));
      const b = others().reduce((x, y) => x + y, 0);
      const q = STEPS.find((x) => x <= Math.min(hwTop(), phoneTop(), shortsTop(path), tierTop(), cpuTop(), cpuCap(false)) && (x > 1080 ? fits(GUESS[x], s, b, x) : x <= 720 || !isShorts(path) || !s || s - b >= 6 * GUESS[x]));
      let cur = 0;
      try { cur = +JSON.parse(JSON.parse(localStorage.getItem(KEY)).data).quality || 0; } catch (_) {}
      if (cur !== q) localStorage.setItem(KEY, JSON.stringify({ data: JSON.stringify({ quality: q, previousQuality: q }), expiration: t + 30 * DAY, creation: t }));
    } catch (_) {}
  }
  store();
  document.addEventListener("yt-navigate-start", store, true);
  if (PHONE) addEventListener("state-navigatestart", store, true); // tak przejścia ogłasza strona mobilna
  addEventListener("pagehide", () => { store(); beat(0); }, true); // ręczny wybór obowiązuje tylko do końca filmu

  let P = null, vid = "", target = 0, manual = false, gearAt = -1e9, setAt = -1e9, seekAt = -1e9, okAt = 0, stall = 0, downs = 0, repins = 0;
  let frames = null, bad = 0, seekT = 0, shown = false, beatAt = 0, offAt = 0;
  const mainOf = (v) => (v && v.tagName === "VIDEO" && v.closest ? v.closest("#movie_player, #shorts-player") : null);
  const watch = () => embed || /^\/(watch|shorts|live)/.test(location.pathname) || location.hostname.startsWith("music.");
  const busy = (p) => p.classList.contains("ad-showing");
  const playing = (p) => { const l = p.getPlaybackQuality?.(); return ALL.find((x) => LV[x] === l) || 0; };
  // film wczytany na tyle, że można ustawić jakość. Zgłaszana jakość może być dowolna – warunek "co najmniej 720p" zostawiał "Automatyczna"
  const ready = (p) => playing(p) > 0 && avail(p).length > 0;
  const pin = (p, q, why) => {
    target = q; setAt = now(); frames = null; bad = 0;
    mark(q + " " + why);
    try { p.setPlaybackQualityRange(LV[q], LV[q]); } catch (_) {}
  };
  const sync = (p) => {
    P = p;
    const id = p.getVideoData?.()?.video_id || "";
    if (!id || id === vid) return;
    vid = id; target = 0; manual = false; okAt = 0; stall = 0; downs = 0; repins = 0; frames = null; bad = 0; seekAt = -1e9; shown = false; offAt = 0;
  };
  const down = (p, why, s) => {
    if (manual || downs >= 2 || !target) return false;
    let q = choose(p, s, target);
    // z 4K/1440p najpierw do Full HD: niżej dopiero, gdy i ono staje (przy zajętym procesorze pomiar łącza bywa zaniżony)
    if (target > 1080 && q < 1080 && avail(p).includes(1080)) q = 1080;
    if (!q || q >= target) return false;
    downs++; stall = 0;
    pin(p, q, why);
    return true;
  };

  // Gubione klatki: od razu lżejsza strona i odtwarzacz, a od następnego filmu inny kodek (bez przeładowania bieżącego);
  // gdy dalej gubi ponad 15% – stopień niżej, zapamiętany na tydzień dla podobnych filmów (60 kl./s osobno)
  const ease = (p, ratio) => {
    const t = Date.now();
    if (!off("lite") && level() < 3) {
      lite = { l: 3, t: t + 14 * DAY }; put("ytx_lite", lite); paint(); mark("lite 3"); setAt = now();
      const q = LV[target], cur = fam(String(p.getStatsForNerds?.()?.codecs || "")), pref = get("ytx_codec") || {};
      if (off("codec") || !q || !cur || pref[q]) return;
      const other = ["h264", "vp9", "av1"].find((c) => c !== cur && formats(p, target).some((f) => group(f) === q && fam(f.mimeType || "") === c));
      if (other) { pref[q] = { c: other }; put("ytx_codec", pref); }
      return;
    }
    if (ratio < 0.15 || target <= 720) return;
    const alone = !others().length, f = fast(p);
    if (down(p, "cpu", link()) && alone) put("ytx_cpu", { q: target, f, t: t + 7 * DAY });
  };

  // Wybór jakości w menu odtwarzacza jest Twój – do końca filmu nic w nim nie zmieniamy
  document.addEventListener("click", (e) => {
    if (e.target.closest?.(".ytp-quality-menu")) manual = true;
    else if (e.target.closest?.(".ytp-settings-menu, .ytp-popup, .ytp-panel")) gearAt = now();
  }, true);

  let early = 0;
  const first = (p, t0) => {
    clearTimeout(early);
    if (shown || now() - t0 > 6000 || !p.isConnected) return;
    try {
      if (ready(p) && p.getVideoData?.()?.video_id && watch() && !busy(p)) {
        sync(p);
        const q = target || choose(p, link());
        if (!manual && q) pin(p, q, "start");
        return;
      }
    } catch (_) {}
    early = setTimeout(first, 40, p, t0);
  };
  document.addEventListener("loadstart", (e) => {
    const p = mainOf(e.target);
    if (!p) return;
    okAt = 0; stall = 0; shown = false; frames = null; live = { t: 0, b: 0, n: 0 };
    if (watch() && !document.hidden) beat(GUESS[1440]); // inne okna wiedzą o nas, zanim same wybiorą jakość
    first(p, now());
  }, true);
  document.addEventListener("seeking", (e) => {
    if (!mainOf(e.target)) return;
    seekAt = now(); okAt = 0; stall = 0; frames = null; live = { t: 0, b: 0, n: 0 };
    seekT = !e.target.paused && !document.hidden ? seekAt : 0;
  }, true);
  document.addEventListener("seeked", (e) => {
    if (!seekT || !mainOf(e.target)) return;
    const ms = Math.round(now() - seekT); seekT = 0;
    if (ms < 60) return; // było już pobrane
    performance.mark("yt-seek " + ms);
    put("ytx_seek", (get("ytx_seek") || []).concat(ms).slice(-40));
  }, true);
  document.addEventListener("playing", (e) => {
    const p = mainOf(e.target);
    if (!p || !watch() || typeof p.getPlayerState !== "function" || busy(p)) return;
    try { sync(p); shown = true; if (!target && !manual) { const q = ready(p) && choose(p, link()); if (q) pin(p, q, "start"); } } catch (_) {}
  }, true);

  setInterval(() => {
    if (document.hidden || !watch()) { stall = 0; okAt = 0; frames = null; return; }
    const p = P && P.isConnected && P.querySelector("video")?.readyState ? P : mainOf(document.querySelector("#movie_player video, #shorts-player video"));
    const v = p && p.querySelector("video");
    if (!v || typeof p.getPlayerState !== "function") return;
    sync(p);
    if (busy(p)) { okAt = 0; return; }
    const st = p.getPlayerState(), t = now();
    if (st === 1 && !v.paused && t - beatAt > 5000) { beatAt = t; beat(Math.round(rate(p, playing(p) || 1080) * 10) / 10); }
    if (manual || !target) return;
    if (st === 3) { // kółko: start, przeskok albo zatrzymanie w trakcie
      okAt = 0; frames = null;
      stall = stall || t;
      const since = t - Math.max(stall, setAt), f = flow(), need = rate(p, target);
      // pobieranie idzie za wolno na tę jakość: od razu niżej, zanim kółko zdąży się pokręcić
      // (film jeszcze nie pokazał obrazu i łącza nie znamy → po 0,7 s; inaczej pierwsza sekunda nic nie znaczy: serwer rozpędza
      //  się różnie, a zmiana jakości zaczyna pobieranie od nowa – przeskok trwał przez to 5 s zamiast 1–2)
      // 3.20: z Full HD do 720p dopiero po 4 s prawdziwego stania – zejście po 0,7 s wczytywało film drugi raz i dłużej kręciło kółkiem
      const known = target <= 1080 || link() > 2 * need;
      if (f && v.readyState < 3 && (shown || known ? since > 4000 && f < 0.6 * need : since > 700 && f < 2 * need)) { down(p, "net", f); return; }
      // nie wiadomo czemu, ale obrazu nie ma od 4 s (readyState 0 = pusta odpowiedź serwera – tym zajmuje się inject.js)
      if (since > (v.readyState ? 6000 : 12000) && !f) down(p, "net", Math.min(link() || 30, 2.9 * need));
      return;
    }
    stall = 0;
    if (st !== 1 || v.paused) { okAt = 0; frames = null; return; }
    okAt = okAt || t;
    // pierwsze sekundy filmu: pobieranie już wolniejsze niż sam film → zejście teraz, a nie po zatrzymaniu za kilkanaście sekund
    if (target > 1080 && t - okAt < 8000 && t - setAt < 12000 && link() < 2 * rate(p, target) && live.n - live.t > 1200 && t - live.n < 400) {
      const f = flow();
      if (f && f < 1.1 * rate(p, target)) { if (down(p, "net", f)) return; }
    }
    // YouTube (albo przeładowanie filmu) ustawił inną jakość niż nasza: przywracamy, najwyżej 2 razy na film.
    // Chwilę po kliknięciu w menu = Twój wybór.
    const q = playing(p);
    if (q && q !== target && avail(p).includes(target)) {
      offAt = offAt || t;
      if (offAt - gearAt < 5000) manual = true;
      else if (t - offAt > 1500 && t - setAt > 4000 && repins < 2) { repins++; offAt = 0; pin(p, target, "repin"); }
      return;
    }
    offAt = 0;
    // gubione klatki: okna po ok. 4 s, dwa złe z rzędu
    const g = v.getVideoPlaybackQuality?.();
    if (!g || t - setAt < 4000 || t - seekAt < 4000 || t - okAt < 4000) { frames = null; return; }
    if (!frames || g.totalVideoFrames < frames.n) { frames = { n: g.totalVideoFrames, d: g.droppedVideoFrames, t }; return; }
    const n = g.totalVideoFrames - frames.n, d = g.droppedVideoFrames - frames.d;
    if (t - frames.t < 4000 || n < 80) return;
    frames = { n: g.totalVideoFrames, d: g.droppedVideoFrames, t };
    bad = d / n > 0.08 ? bad + 1 : 0;
    if (bad >= 2) { bad = 0; ease(p, d / n); }
  }, 250);
})();
