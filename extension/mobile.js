// YouTube na telefonie (m.youtube.com, 3.31). Jakość i dźwięk robią quality.js i sound.js, reklamy – reguły uBO. Tutaj:
// 1) okno "Obejrzyj w aplikacji YouTube" zasłaniało film/rolkę i go zatrzymywało – zamykamy je przyciskiem X i wznawiamy film;
// 2) zapas: reklama, która mimo blokady dotarła do odtwarzacza, jest pomijana.
// Wyłączanie: localStorage.ytx_off = "mobile".
(() => {
  if (self.__adkMobile) return;
  self.__adkMobile = 1;
  try { if (localStorage.getItem("adk_stop")) { document.documentElement.setAttribute("data-adk-stop", ""); return; } } catch (_) {} // strona wstrzymana w okienku (3.57, cosmetic.js)
  try { if ((localStorage.getItem("ytx_off") || "").split(",").includes("mobile")) return; } catch (_) { return; }
  const off = () => document.documentElement.hasAttribute("data-adk-off");
  // "w aplikacji YouTube" w kilku językach; pewniejszy znak: odnośnik otwierający aplikację
  const APP = 'a[href^="intent:"],a[href^="vnd.youtube"],a[href*="open_app"]';
  const TXT = /w aplikacji( YouTube)?\b|(open|watch|continue|get|try)( it)? (in|on|with|the) (the )?(YouTube )?app\b|in der (YouTube-)?App|dans l.appli|en la (app|aplicación)|nell.app/i;
  const CLOSE = /^(zamknij|close|nie teraz|not now|schließen|fermer|cerrar|chiudi|odrzuć|dismiss|anuluj|cancel)/i;
  const shown = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
  const label = (b) => (b.getAttribute("aria-label") || b.innerText || b.title || "").trim();
  const tried = new WeakMap();
  const promo = () => {
    for (const d of document.querySelectorAll('[role="dialog"],[aria-modal="true"],dialog,[class*="Dialog"],[class*="dialog"],[class*="Upsell"],[class*="upsell"],bottom-sheet-container,ytm-app-promo')) {
      const n = tried.get(d) || 0;
      if (n > 3 || !shown(d)) continue;
      const r = d.getBoundingClientRect();
      if (r.width < 200 || r.height < 150 || d.querySelector("input,textarea,video,.html5-video-player")) continue; // logowanie, komentarze, sam odtwarzacz
      if (!d.querySelector(APP) && !TXT.test((d.innerText || "").slice(0, 400))) continue;
      const btns = [...d.querySelectorAll("button,[role=button]")].filter((b) => shown(b) && !b.closest(APP));
      const x = btns.find((b) => CLOSE.test(label(b))) || btns.find((b) => !(b.innerText || "").trim()); // X bez opisu
      if (!x) continue;
      tried.set(d, n + 1);
      x.click();
      performance.mark("yt-promo");
      return true;
    }
    return false;
  };
  let playedAt = -1e9, touchAt = -1e9;
  document.addEventListener("timeupdate", (e) => { if (e.target.tagName === "VIDEO" && !e.target.paused) playedAt = performance.now(); }, true);
  addEventListener("pointerdown", () => { touchAt = performance.now(); }, true);
  const main = () => document.querySelector("#movie_player video");
  let saved = null;
  setInterval(() => {
    if (document.hidden || off()) return;
    const now = performance.now();
    if (promo()) {
      // film grał przed oknem i to nie Ty go zatrzymałeś
      const mine = touchAt > playedAt;
      setTimeout(() => { const v = main(); if (v && v.paused && !v.ended && !mine && now - playedAt < 15000) v.play().catch(() => {}); }, 400);
    }
    const p = document.getElementById("movie_player"), v = p && p.querySelector("video");
    if (!v) return;
    if (p.classList.contains("ad-showing") || p.classList.contains("ad-interrupting")) {
      if (!saved) saved = { rate: v.playbackRate };
      v.playbackRate = 16;
      if (isFinite(v.duration) && v.duration > 0) v.currentTime = v.duration;
      p.querySelector(".ytp-skip-ad-button,.ytp-ad-skip-button,.ytp-ad-skip-button-modern,button[class*='skip-ad' i]")?.click();
    } else if (saved) { v.playbackRate = saved.rate; saved = null; }
  }, 400);
})();
