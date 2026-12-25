// Natychmiastowe "wstecz/dalej": strona z obsługą zdarzenia "unload" nie trafia do pamięci wstecz/dalej (bfcache)
// i przy powrocie ładuje się od nowa. Zamieniamy "unload" na "pagehide" (zachodzi w tych samych sytuacjach),
// więc powrót do poprzedniej strony jest natychmiastowy.
(() => {
  // 3.32: tylko na obiekcie window ("unload" zgłasza się właśnie tam). Podmiana dla wszystkich elementów strony spowalniała
  // każde podpięcie zdarzenia na każdej stronie.
  const add = EventTarget.prototype.addEventListener, rem = EventTarget.prototype.removeEventListener;
  const wrap = (f0) => function (t, f, o) { const me = this == null ? window : this; return f0.call(me, t === "unload" && me === window ? "pagehide" : t, f, o); };
  for (const [k, f0] of [["addEventListener", add], ["removeEventListener", rem]]) try { Object.defineProperty(window, k, { configurable: true, writable: true, enumerable: true, value: wrap(f0) }); } catch (_) {}
  let h = null;
  try {
    Object.defineProperty(window, "onunload", {
      configurable: true,
      get: () => h,
      set: (f) => { if (h) rem.call(window, "pagehide", h); h = typeof f === "function" ? f : null; if (h) add.call(window, "pagehide", h); },
    });
  } catch (_) {}
})();
