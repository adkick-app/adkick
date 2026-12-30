// Własne wersje wybranych scriptletów uBO (podmieniane przy budowie w ubo-scriptlets.mjs).
// Powód każdej podmiany jest opisany przy funkcji. Kod pozostaje na licencji GPL-3.0 (jak uBO).

// trusted-prevent-dom-bypass (YouTube: "Node.prototype.appendChild", "fetch"/"Request")
// Oryginał owija Node.prototype.appendChild. Gdy YouTube wstawia ramkę z zakazem skryptów (sandbox),
// Chrome zgłasza "Blocked script execution in 'about:blank'…" i – bo najgłębszą ramką JS jest nasza otoczka –
// przypisuje ten błąd wtyczce (chrome://extensions → Błędy). Ten sam cel osiągamy bez owijania metod DOM:
// pilnujemy odczytu contentWindow/contentDocument ramek. Nowa ramka (about:blank albo ten sam adres)
// dostaje nasze fetch/Request zanim strona zdąży ich użyć, więc obejście blokady nadal nie działa.
export const trustedPreventDomBypass = `function trustedPreventDomBypass(
    methodPath = '',
    targetProp = ''
) {
    if ( methodPath === '' ) { return; }
    const KEY = Symbol.for('adkick.domBypass');
    const reg = self[KEY] || (self[KEY] = { props: new Set(), whole: false, done: new WeakSet() });
    if ( targetProp === '' ) { reg.whole = true; } else { for ( const p of targetProp.split(/\\s+/) ) { if ( p ) { reg.props.add(p); } } }
    if ( reg.installed ) { return; }
    reg.installed = true;
    const sameDoc = (w) => {
        try {
            if ( \`\${w}\` !== '[object Window]' ) { return false; }
            const href = w.location.href;
            return href === 'about:blank' || href === self.location.href;
        } catch { return false; }
    };
    const patch = (w) => {
        if ( !w || w === self || reg.done.has(w) || !sameDoc(w) ) { return; }
        reg.done.add(w);
        for ( const chain of reg.props ) {
            try {
                let me = self, it = w;
                const parts = chain.split('.');
                const last = parts.pop();
                for ( const p of parts ) { me = me[p]; it = it[p]; }
                it[last] = me[last];
            } catch {
            }
        }
    };
    // tanie odsianie ramek, które na pewno nie są pustą ramką tej strony (bez dotykania obcych okien)
    const skip = (el) => {
        try {
            const sb = el.getAttribute('sandbox');
            if ( sb !== null && !/\ballow-same-origin\b/.test(sb) ) { return true; }
            const src = el.getAttribute(el.tagName === 'OBJECT' ? 'data' : 'src');
            if ( !src || src === 'about:blank' || src.startsWith('javascript:') ) { return false; }
            return new URL(src, self.location.href).href !== self.location.href;
        } catch { return false; }
    };
    const hook = (proto, prop, map) => {
        const d = proto && Object.getOwnPropertyDescriptor(proto, prop);
        if ( !d || typeof d.get !== 'function' ) { return; }
        Object.defineProperty(proto, prop, Object.assign({}, d, {
            get: new Proxy(d.get, {
                apply(target, thisArg, args) {
                    const r = Reflect.apply(target, thisArg, args);
                    if ( r === null || skip(thisArg) ) { return r; }
                    try { return map(r); } catch { return r; }
                },
            }),
        }));
    };
    for ( const C of [ self.HTMLIFrameElement, self.HTMLFrameElement, self.HTMLObjectElement ] ) {
        if ( !C ) { continue; }
        hook(C.prototype, 'contentWindow', (w) => {
            if ( reg.whole && sameDoc(w) ) { return self; }
            patch(w);
            return w;
        });
        hook(C.prototype, 'contentDocument', (doc) => {
            if ( doc && doc.defaultView ) { patch(doc.defaultView); }
            return doc;
        });
    }
}`;

// Drobne poprawki w tekście funkcji uBO: [funkcja, stary fragment, nowy fragment]. Reszta funkcji zostaje z uBO, więc kolejne wersje silnika
// wchodzą normalnie; gdy fragment się zmieni, budowa ostrzega i zostawia oryginał.
// 3.58, lookupElementsFn (trusted-click-element – klikanie okien zgód): oryginał czeka na element do 11 s i przez ten czas szuka go na całej
// stronie po KAŻDEJ jej zmianie oraz w każdej wolnej chwili procesora. Gdy okna nie ma (ukryte, zgoda już dana), cała ta praca idzie na marne:
// cnn.com 0,3–0,56 s procesora na każde wejście. Teraz pierwsze szukanie po zmianie jest natychmiastowe, a następne po przerwie
// 20 razy dłuższej niż samo szukanie (16–250 ms); bez zmian strony – co 150 ms.
export const LATKI = [
  ["lookupElementsFn", `            const elems = lookupElementsFn.lookup(details.directive);
            if ( elems.length || Date.now() >= details.until ) {
                if ( details.observer ) {
                    details.observer.disconnect();
                    details.observer = undefined;
                }
                if ( details.timer ) {
                    offIdleFn(details.timer);
                    details.timer = undefined;
                }
                return details.resolve(elems);
            }`, `            if ( details.gotowe ) { return; }
            const t0 = performance.now();
            const elems = lookupElementsFn.lookup(details.directive);
            details.at = performance.now();
            details.przerwa = Math.min(250, Math.max(16, (details.at - t0) * 20));
            if ( elems.length || Date.now() >= details.until ) {
                details.gotowe = true;
                if ( details.observer ) {
                    details.observer.disconnect();
                    details.observer = undefined;
                }
                clearTimeout(details.timer);
                clearTimeout(details.zaraz);
                return details.resolve(elems);
            }`],
  ["lookupElementsFn", `                details.observer = new MutationObserver(( ) => {
                    lookupElementsFn.lookupAsync(details);
                });`, `                details.observer = new MutationObserver(( ) => {
                    if ( details.zaraz !== undefined ) { return; }
                    const ile = details.at + details.przerwa - performance.now();
                    if ( ile <= 0 ) { return lookupElementsFn.lookupAsync(details); }
                    details.zaraz = setTimeout(( ) => {
                        details.zaraz = undefined;
                        lookupElementsFn.lookupAsync(details);
                    }, ile);
                });`],
  ["lookupElementsFn", `                details.timer = onIdleFn(( ) => {
                    details.timer = undefined;
                    lookupElementsFn.lookupAsync(details);
                }, { timeout: 151 });`, `                details.timer = setTimeout(( ) => {
                    details.timer = undefined;
                    lookupElementsFn.lookupAsync(details);
                }, 150);`],
];
