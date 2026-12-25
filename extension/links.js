// Linki bez pośrednika (3.35): wyszukiwarki i serwisy społecznościowe podmieniają odnośniki na własny adres liczący kliknięcia
// (np. /url?q=…, /l.php?u=…), a dopiero on odsyła na właściwą stronę. Tuż przed otwarciem wstawiamy adres docelowy:
// strona otwiera się o jedno przekierowanie szybciej, a serwis nie dostaje informacji, w co klikasz.
// Tylko pośrednicy z tej listy i tylko pełny adres http(s) zapisany w linku. Linków partnerskich sklepów i stron
// ostrzegających przed niebezpiecznym adresem NIE ruszamy. Wyłącznik w okienku: storage feat.links === false.
(() => {
  if (self.__adkLinks) return;
  self.__adkLinks = 1;
  let on = true, off = false;
  // [serwer, początek ścieżki, parametry z adresem docelowym]
  const L = [
    [/^(www\.)?google\.[a-z.]{2,6}$/, /^\/url$/, ["q", "url"]],
    [/^lm?\.(facebook|instagram|messenger)\.com$/, /^\/(l\.php)?$/, ["u"]],
    [/^(www|m)\.facebook\.com$/, /^\/l\.php$/, ["u"]], // bez /flx/warn.php: to ostrzeżenie o niebezpiecznym adresie (3.36)
    [/^(www|m|music)\.youtube\.com$/, /^\/redirect$/, ["q"]],
    [/^out\.reddit\.com$/, /^\//, ["url"]],
    [/^t\.umblr\.com$/, /^\/redirect$/, ["z"]],
    [/^(html\.)?duckduckgo\.com$/, /^\/l\/$/, ["uddg"]],
    [/^slack-redir\.net$/, /^\/link$/, ["url"]],
    [/^disq\.us$/, /^\/url$/, ["url"]],
    [/^www\.linkedin\.com$/, /^\/redir\/redirect$/, ["url"]],
    [/^www\.bing\.com$/, /^\/ck\/a$/, ["u"]],
  ];
  const cel = (href) => {
    let u;
    try { u = new URL(href); } catch (_) { return ""; }
    for (const [h, p, k] of L) {
      if (!h.test(u.hostname) || !p.test(u.pathname)) continue;
      for (const n of k) {
        let v = u.searchParams.get(n) || "";
        if (h.source.includes("bing") && v.startsWith("a1")) try { v = new TextDecoder().decode(Uint8Array.from(atob(v.slice(2).replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))); } catch (_) { v = ""; }
        if (h.source.includes("disq")) v = v.replace(/:[\w-]{20,}$/, ""); // na końcu dopisany podpis serwisu
        if (!/^https?:\/\/[^\s/]+\.[^\s/]+/i.test(v)) continue;
        try { const c = new URL(v); if (!c.username && !c.password) return c.href; } catch (_) {}
      }
      return "";
    }
    return "";
  };
  const fix = (e) => {
    if (!on || off || !e.isTrusted) return;
    const a = e.composedPath ? e.composedPath().find((x) => x.tagName === "A" && x.href) : null;
    if (!a || typeof a.href !== "string") return;
    const c = cel(a.href);
    if (!c) return;
    a.href = c;
    a.removeAttribute("ping"); // osobny sygnał o kliknięciu
    a.rel = (a.rel ? a.rel + " " : "") + "noreferrer";
  };
  // "click"/"auxclick" jeszcze raz, bo serwisy podmieniają link dopiero w chwili wciśnięcia przycisku myszy
  for (const t of ["pointerdown", "click", "auxclick", "contextmenu"]) window.addEventListener(t, fix, { capture: true, passive: true });
  const set = (o) => { on = !(o.feat && o.feat.links === false); const h = location.hostname; off = !!o.off || (o.paused || []).some((p) => h === p || h.endsWith("." + p)); };
  (self.__adkMem || Promise.reject()).then(set, () => {});
  try { chrome.storage.onChanged.addListener((ch, area) => { if (area === "local" && ch.feat) on = !(ch.feat.newValue && ch.feat.newValue.links === false); }); } catch (_) {}
})();
