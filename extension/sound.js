// Dźwięk filmów YouTube (3.21): każdy film startuje z dźwiękiem i z suwakiem głośności na 100% – na stronie filmu,
// w Shorts, w filmach osadzonych na innych stronach i w YouTube Music.
//
// Problem (zmierzony 21.12.2026 w Chrome użytkownika): po automatycznym przejściu do kolejnego filmu odtwarzacz
// YouTube sam przechodzi w tryb wyciszony (isMuted() = true, przycisk z przekreślonym głośnikiem), choć przeglądarka
// pozwala grać z dźwiękiem – odciszenie bez kliknięcia nie zatrzymuje filmu.
//
// Zasady:
// - przy każdym starcie filmu: odcisz i ustaw 100%, chyba że to reklama (tym zajmuje się content.js);
// - Twoja zmiana (kliknięcie/przewinięcie kółkiem w odtwarzaczu, klawisz M/strzałki) obowiązuje do końca tego filmu,
//   a w Shorts – także w następnych rolkach, dopóki je przeglądasz (3.28: suwak Shorts i YouTube Music leży poza
//   elementem odtwarzacza, więc wtyczka nie widziała tej zmiany i od razu przywracała 100%);
// - gdy przeglądarka nie pozwala grać z dźwiękiem bez kliknięcia (nowy profil, Firefox), film gra dalej wyciszony,
//   a dźwięk wraca przy pierwszym kliknięciu lub klawiszu w dowolnym miejscu strony.
// 3.37: „po dwóch filmach wszystko gra wyciszone” (odtworzone: 7 z 8 filmów). inject.js wczytuje film ponownie po pustej odpowiedzi
// serwera – film stał wtedy ułamek sekundy, a tu braliśmy to za blokadę dźwięku przez przeglądarkę, wyciszaliśmy i czekaliśmy na
// kliknięcie. Teraz blokada = przeglądarka naprawdę wymaga kliknięcia (nie było żadnego) i film z danymi stanął bez wczytywania.
// Drugi powód: kliknięcie w odtwarzacz (następny film, przewinięcie) liczyło się jako Twoja decyzja o wyciszeniu – teraz tylko głośnik,
// suwak i klawisze głośności.
// Wyłączanie: localStorage.ytx_off = "sound".
// 3.56: wersja ze sklepu Chrome też to ma, ale tylko cofa wyciszenie (PELNA = false): nie rusza suwaka głośności, a film wyciszony przez
// Ciebie zostaje wyciszony także przy następnych. Do 3.55 pliku tam nie było, więc po przewiniętej reklamie YouTube grał cicho.
(() => {
//#POZA-SKLEPEM
  const PELNA = true;
//#KONIEC
//#SKLEP:   const PELNA = false;
  const MARK = Symbol.for("ytx.sound");
  if (window[MARK]) return;
  try { if (localStorage.getItem("adk_stop")) { document.documentElement.setAttribute("data-adk-stop", ""); return; } } catch (_) {} // strona wstrzymana w okienku (3.57, cosmetic.js)
  const embed = /^\/embed\//.test(location.pathname);
  if (window !== window.top && !embed) return; // czat na żywo, ramki pomocnicze
  try { Object.defineProperty(window, MARK, { value: 1 }); } catch (_) {}
  try { if ((localStorage.getItem("ytx_off") || "").split(",").includes("sound")) return; } catch (_) { return; }

  const now = () => performance.now();
  // Zapamiętana głośność odtwarzacza (YouTube czyta ją przy tworzeniu odtwarzacza): 100%, bez wyciszenia
  if (PELNA) try {
    const t = Date.now(), data = JSON.stringify({ volume: 100, muted: false });
    localStorage.setItem("yt-player-volume", JSON.stringify({ data, expiration: t + 30 * 864e5, creation: t }));
    sessionStorage.setItem("yt-player-volume", JSON.stringify({ data, creation: t }));
  } catch (_) {}

  // Twoje działania w odtwarzaczu
  let gestAt = -1e9, anyAt = -1e9;
  let held = false; // trzymasz suwak – przeciąganie może trwać dowolnie długo
  const shorts = () => location.pathname.startsWith("/shorts");
  const VOL = "volume-controls, .ytdVolumeControlsHost, ytd-shorts-player-controls, ytmusic-player-bar"
    + (location.hostname === "m.youtube.com" ? ", #player-container-id, shorts-video, player-component" : ""); // telefon: przyciski leżą nad odtwarzaczem
  const GLOS = 'volume-controls,.ytdVolumeControlsHost,[class*="volume" i],[class*="mute" i],[id*="volume" i],[aria-label*="mute" i],[aria-label*="volume" i],[aria-label*="wycisz" i],[aria-label*="głośno" i],[aria-label*="dźwięk" i]';
  // przycisk albo suwak głośności (a nie cały odtwarzacz, który też może mieć "volume" w nazwie)
  const naGlosie = (t) => { const g = t && t.closest && t.closest(VOL + ", .html5-video-player") && t.closest(GLOS); return !!g && !g.querySelector("video") && !g.matches(".html5-video-player"); };
  const inPlayer = (t) => !!(t && t.closest && t.closest(".html5-video-player, " + VOL));
  addEventListener("pointerdown", (e) => { anyAt = now(); if (naGlosie(e.target)) { gestAt = now(); held = true; } }, true);
  for (const t of ["pointerup", "pointercancel", "blur"]) addEventListener(t, (e) => { if (held && (t !== "blur" || e.target === window)) { held = false; gestAt = now(); } }, true);
  addEventListener("input", (e) => { if (e.target.closest?.(VOL)) gestAt = now(); }, true);
  addEventListener("wheel", (e) => { if (naGlosie(e.target)) gestAt = now(); }, { capture: true, passive: true });
  addEventListener("keydown", (e) => {
    const t = e.target;
    anyAt = now();
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    // w Shorts strzałki przełączają rolki; głośność zmieniają tylko na zaznaczonym suwaku
    if (/^[mM]$/.test(e.key) || (!shorts() && /^Arrow(Up|Down)$/.test(e.key) && (inPlayer(t) || t === document.body)) || naGlosie(t)) gestAt = now();
  }, true);
  const userNow = () => held || now() - gestAt < 1500;

  const playerOf = (v) => {
    if (!v || v.tagName !== "VIDEO") return null;
    const p = v.closest(".html5-video-player");
    if (!p || typeof p.isMuted !== "function" || typeof p.unMute !== "function" || typeof p.setVolume !== "function") return null;
    if (!embed && p.id !== "movie_player" && p.id !== "shorts-player") return null; // podgląd po najechaniu ma grać cicho
    if (p.closest("ytd-video-preview, #video-preview, ytd-moving-thumbnail-renderer")) return null;
    return p;
  };
  const ad = (p) => p.classList.contains("ad-showing") || p.classList.contains("ad-interrupting");
  const vid = (p) => { try { return (p.getVideoData && p.getVideoData().video_id) || ""; } catch (_) { return ""; } };

  const SHORTS = "/shorts"; // wartość kept wspólna dla wszystkich rolek
  let kept = null;     // film, w którym sam ustawiłeś głośność/wyciszenie
  const CISZA = "ytx_cisza"; // wersja ze sklepu: Twoje wyciszenie obowiązuje, dopóki sam nie włączysz dźwięku
  if (!PELNA) try { if (localStorage.getItem(CISZA)) kept = CISZA; } catch (_) {}
  let waiting = false; // przeglądarka zablokowała dźwięk bez kliknięcia – czekamy na Twój gest
  // Czy przeglądarka pozwala grać z dźwiękiem: było już jakiekolwiek kliknięcie/klawisz na stronie albo sama tak mówi (Firefox)
  const wolno = (v) => { try { if (navigator.userActivation && navigator.userActivation.hasBeenActive) return true; return !!navigator.getAutoplayPolicy && navigator.getAutoplayPolicy(v) === "allowed"; } catch (_) { return false; } };
  let loadAt = -1e9; // ostatnie wczytywanie filmu (zmiana filmu albo ponowienie z inject.js)
  for (const t of ["loadstart", "emptied"]) document.addEventListener(t, (e) => { if (e.target.tagName === "VIDEO") loadAt = now(); }, true);
  const loud = (p, v, why) => {
    if (waiting && wolno(v)) waiting = false;
    if (ad(p) || waiting) return;
    const id = shorts() ? SHORTS : vid(p) || location.href;
    if (kept !== null) { if (!PELNA || kept === id) return; kept = null; }
    let m, vol;
    try { m = p.isMuted(); vol = p.getVolume(); } catch (_) { return; }
    const cicho = PELNA && vol < 100;
    if (!m && !cicho && !v.muted) return;
    const was = !v.paused && !wolno(v), at = now();
    try { if (m || v.muted) p.unMute(); if (cicho) p.setVolume(100); } catch (_) { return; }
    if (v.muted) v.muted = false;
    performance.mark("yt-sound " + why);
    if (was) setTimeout(() => {
      if (!v.paused || v.ended || v.readyState < 2 || loadAt > at - 100 || wolno(v) || now() - anyAt < 1500 || ad(p)) return; // wczytywanie to nie blokada, a pauza po Twoim kliknięciu/klawiszu to Twoja pauza
      // przeglądarka zatrzymała film po odciszeniu – gramy dalej po cichu, dźwięk po pierwszym geście
      waiting = true;
      performance.mark("yt-sound blocked");
      try { p.mute(); p.playVideo(); } catch (_) {}
    }, 350);
  };
  const wake = () => {
    if (!waiting) return;
    waiting = false;
    for (const v of document.querySelectorAll("video")) { const p = playerOf(v); if (p) loud(p, v, "gesture"); }
  };
  addEventListener("pointerdown", wake, true);
  addEventListener("keydown", wake, true);

  const onStart = (e) => {
    const p = playerOf(e.target);
    if (!p) return;
    const v = e.target;
    loud(p, v, e.type);
    if (e.type === "playing") setTimeout(() => { if (!v.paused) loud(p, v, "late"); }, 1000);
  };
  document.addEventListener("play", onStart, true);
  document.addEventListener("playing", onStart, true);
  document.addEventListener("volumechange", (e) => {
    const p = playerOf(e.target);
    if (!p || ad(p)) return;
    if (userNow()) { // Twoja decyzja – do końca tego filmu
      let low = false;
      try { low = p.isMuted() || (PELNA && p.getVolume() < 100); } catch (_) {}
      kept = low ? (shorts() ? SHORTS : vid(p) || location.href) : null;
      if (!PELNA) try { if (low) localStorage.setItem(CISZA, "1"); else localStorage.removeItem(CISZA); } catch (_) {}
      return;
    }
    if (!e.target.paused) loud(p, e.target, "volumechange");
  }, true);
})();
