// Kontekst strony, każda strona i ramka. Blokuje wyskakujące pytania stron o zgodę na
// powiadomienia i lokalizację: strona dostaje od razu odpowiedź "odmowa", okienko Chrome się nie pokazuje.
// Strony, którym wcześniej sam dałeś zgodę (stan "granted"), działają bez zmian.
// Wyłącznik w okienku wtyczki ("Ciche pytania stron"): cosmetic.js ustawia na <html> atrybut data-adk-asks;
// strona wstrzymana / wtyczka wyłączona = data-adk-off. Wtedy wszystko przechodzi do przeglądarki bez zmian.
(() => {
  const MARK = Symbol.for("ytx.perms");
  if (window[MARK]) return;
  try { Object.defineProperty(window, MARK, { value: 1 }); } catch (_) {}
  // 3.35: sygnał „nie sprzedawaj i nie udostępniaj moich danych” (Global Privacy Control); czytają go okna zgód.
  // Bez nagłówka Sec-GPC: reguła dopisująca go do każdej strony liczyłaby się na ikonie jako „zablokowane zapytanie”
  try { if (navigator.globalPrivacyControl !== true) Object.defineProperty(Navigator.prototype, "globalPrivacyControl", { configurable: true, enumerable: true, get: () => true }); } catch (_) {}
  const denied = () => Promise.resolve("denied");
  const freeIn = (d) => !!d && (d.hasAttribute("data-adk-asks") || d.hasAttribute("data-adk-off"));
  const free = () => {
    try { if (freeIn(document.documentElement)) return true; } catch (_) {}
    try { if (window.top !== window && freeIn(window.top.document.documentElement)) return true; } catch (_) {} // ramka obcej domeny: brak dostępu
    return false;
  };

  // Powiadomienia. Stan zgody sprawdzamy asynchronicznie (synchroniczny odczyt Notification.permission
  // kosztował kilka ms na każdej stronie); do tego czasu – i gdy zgody nie było – strona widzi "odmowa".
  let notifGranted = false;
  const P0 = window.Permissions && Permissions.prototype, q0 = P0 && P0.query;
  try { if (q0) q0.call(navigator.permissions, { name: "notifications" }).then((s) => { notifGranted = s.state === "granted"; }, () => {}); } catch (_) {}
  try {
    const N = window.Notification;
    if (N) {
      const desc = Object.getOwnPropertyDescriptor(N, "permission");
      const origPerm = desc && desc.get, origReq = N.requestPermission;
      Object.defineProperty(N, "permission", { configurable: true, get() { return (notifGranted || free()) && origPerm ? origPerm.call(N) : "denied"; } });
      N.requestPermission = function (cb) {
        if ((notifGranted || free()) && origReq) return origReq.apply(N, arguments);
        if (typeof cb === "function") setTimeout(() => cb("denied"), 0);
        return denied();
      };
    }
  } catch (_) {}
  // Powiadomienia push (np. OneSignal, wbudowane w portale)
  try {
    const PM = window.PushManager && PushManager.prototype;
    if (PM) {
      const origState = PM.permissionState, origSub = PM.subscribe;
      PM.subscribe = function () { return notifGranted || free() ? origSub.apply(this, arguments) : Promise.reject(new DOMException("Registration failed - permission denied", "NotAllowedError")); };
      PM.permissionState = function () { return origState ? origState.apply(this, arguments).then((s) => (s === "granted" || free() ? s : "denied")) : denied(); };
    }
  } catch (_) {}

  // Lokalizacja: pytanie tylko gdy zgoda była już dana wcześniej; inaczej od razu "odmowa"
  try {
    const G = window.Geolocation && Geolocation.prototype;
    const P = window.Permissions && Permissions.prototype;
    const origQuery = P && P.query;
    if (G) {
      const origGet = G.getCurrentPosition, origWatch = G.watchPosition;
      const fail = (cb) => { if (typeof cb === "function") setTimeout(() => cb({ code: 1, message: "User denied Geolocation", PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 }), 0); };
      const granted = () => (free() ? Promise.resolve(true) : origQuery ? origQuery.call(navigator.permissions, { name: "geolocation" }).then((s) => s.state === "granted", () => false) : Promise.resolve(false));
      G.getCurrentPosition = function (ok, err, opt) {
        const self = this;
        granted().then((g) => (g ? origGet.call(self, ok, err, opt) : fail(err)));
      };
      let wid = 0; const map = new Map();
      G.watchPosition = function (ok, err, opt) {
        const self = this, id = ++wid;
        granted().then((g) => { if (g) map.set(id, origWatch.call(self, ok, err, opt)); else fail(err); });
        return id;
      };
      const origClear = G.clearWatch;
      G.clearWatch = function (id) { if (map.has(id)) { origClear.call(this, map.get(id)); map.delete(id); } };
    }
    // Zapytania stron o stan zgód: "prompt" pokazujemy jako "denied" (strona nie próbuje pytać)
    if (P && origQuery) {
      P.query = function (desc) {
        const name = desc && desc.name;
        const r = origQuery.apply(this, arguments);
        if ((name !== "notifications" && name !== "geolocation" && name !== "push") || free()) return r;
        return r.then((st) => {
          if (st.state === "granted") return st;
          try { Object.defineProperty(st, "state", { configurable: true, get: () => "denied" }); } catch (_) {}
          return st;
        });
      };
    }
  } catch (_) {}
})();
