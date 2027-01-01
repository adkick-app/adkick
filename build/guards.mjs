// Strażnicy regresji: każdy naprawiony kiedyś problem ma tu kontrolę, która nie pozwoli opublikować
// wersji, w której wrócił. Uruchamiane w bramce CI (ci-test.mjs gate) na zbudowanej wtyczce.
//   node guards.mjs <katalog_wtyczki>
import fs from "node:fs";
import { ZBEDNE } from "./chrome-sklep.mjs";
import { JEZYKI, teksty, strona as stronaJ } from "./jezyki.mjs";
import path from "node:path";
import { zlaRegula, chroniona } from "./bezpieczenstwo.mjs";
import { REGIONY, KOSZE } from "./regiony.mjs";

export function runGuards(dir) {
  const rd0 = (f) => { try { return fs.readFileSync(path.join(dir, f), "utf8"); } catch (_) { return ""; } };
  const spis = (d) => { try { return fs.readdirSync(path.join(dir, d)).sort(); } catch (_) { return []; } };
  // 3.35: scriptlety i reguły stron są podzielone na części – strażnicy sprawdzają je złożone w całość, pod dawnymi nazwami
  const pam = new Map();
  const rd = (f) => {
    if (!pam.has(f)) {
      const s = /^scriptlets\/(main|isolated)\.js$/.exec(f), k = /^cosmetic-(hosts|except|proc)\.json$/.exec(f);
      pam.set(f, s ? spis("scriptlets").filter((x) => x.startsWith(s[1] + "-")).map((x) => rd0("scriptlets/" + x)).join("\n")
        : k ? JSON.stringify(Object.assign({}, ...spis("cosmetic").map((x) => JSON.parse(rd0("cosmetic/" + x))[{ hosts: "h", except: "e", proc: "p" }[k[1]]])))
          : rd0(f));
    }
    return pam.get(f);
  };
  const man = JSON.parse(rd("manifest.json") || "{}");
  const fails = [];
  const check = (ok, msg) => { if (!ok) fails.push(msg); };

  // 3.30: ochrona przed podmianą – kontrola gotowej paczki, niezależnie od tego, jak powstała
  const ff = !!man.browser_specific_settings, UPR = ["declarativeNetRequest", "scripting", "storage", "activeTab", "alarms", "idle", ...(ff ? ["webRequest"] : [])];
  check((man.permissions || []).every((p) => UPR.includes(p)) && !man.optional_permissions && !man.externally_connectable && !man.update_url, "manifest: nowe uprawnienie albo pole – zmienić świadomie tutaj i w install/aktualizuj.ps1 (Test-Package), inaczej aktualizator odrzuci paczkę (wersja 3.30)");
  const pliki = fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => !/^_metadata/.test(f) && fs.statSync(path.join(dir, f)).isFile()), obce = pliki.filter((f) => !/\.(js|json|css|html|png|svg|gif|txt|xml|mp3|mp4)$|(^|[\\/])[\w-]+$/.test(f));
  check(!obce.length, "paczka: niedozwolony rodzaj pliku " + obce.slice(0, 3).join(", ") + " (wersja 3.30)");
  const zasoby = new Set(pliki.map((f) => "/" + f.replace(/\\/g, "/")));
  for (const f of pliki.filter((f) => /^rulesets[\\/]/.test(f) && !/index\.json$/.test(f))) {
    // 3.41: jedyny wyjątek – nasza własna reguła „wstecz” w compat.json, dokładnie w tej postaci (reguły z list jej nie przemycą: build.mjs)
    const wstecz = (r) => /^rulesets[\\/]compat\.json$/.test(f) && r.id === 17 && JSON.stringify(r.action) === '{"type":"modifyHeaders","responseHeaders":[{"header":"cache-control","operation":"set","value":"no-cache"}]}' && r.condition.resourceTypes?.join() === "main_frame" && r.condition.requestDomains?.length <= 20;
    const zle = JSON.parse(rd(f)).filter((r) => !wstecz(r)).map((r) => zlaRegula(r, zasoby)).filter(Boolean);
    check(!zle.length, `${f}: niebezpieczna reguła (${zle.length}): ${zle[0]} (wersja 3.30)`);
  }
  check(!/url\(\s*["']?(https?:)?\/\//i.test(rd("cosmetic-proc.json") + rd("generic-static.css") + rd("yt-static.css")), "styl z listy pobiera coś z sieci (wersja 3.30)");
  check(!/ytx-dnr|ytx === "dnr"/.test(rd("content.js") + rd("background.js")) && /ytx-\(off\|pause\|sleep-set\)/.test(rd("background.js")), "skrypt na stronie może wyłączyć blokowanie (wersja 3.30)");
  check(spis("scriptlets").every((f) => !f.endsWith(".js") || /accounts\\\.google/.test(rd0("scriptlets/" + f))), "scriptlety działają na stronach banków i logowania (wersja 3.30)");
  // 2.7: tysiące wzorców domen w content_scripts.matches → proces Chrome rósł do kilku GB i padał przy wczytaniu wtyczki
  for (const cs of man.content_scripts || []) {
    check((cs.matches || []).length <= 30, `content_scripts.matches ma ${(cs.matches || []).length} wzorców (awaria Chrome OOM, wersja 2.7) – użyj <all_urls> + include_globs`);
    check((cs.include_globs || []).length <= 3000, "content_scripts.include_globs > 3000");
  }
  // 3.2: niepoprawna statyczna reguła regex = wtyczka w ogóle się nie wczytuje; regex tylko dynamicznie
  for (const r of man.declarative_net_request?.rule_resources || []) {
    const t = rd(r.path);
    check(!/"regexFilter"/.test(t), `statyczny zestaw ${r.id} zawiera regexFilter (wtyczka może się nie wczytać) – regex tylko dynamicznie`);
  }
  // 2.8: ExtendedCss v2 wymaga {styleSheet}, nie {cssText} – reguły proceduralne po cichu nie działały
  check(!/new ExtendedCss\(\{\s*cssText/.test(rd("background.js")), "ExtendedCss z {cssText} (reguły proceduralne nie działają, wersja 2.8)");
  // 3.7: wstępne renderowanie (prerender) przy najechaniu kursorem → zacięcia przewijania na kilka sekund
  const speed = rd("speed.js");
  check(!/prerender\s*:\s*\[/.test(speed), "speed.js włącza prerender w Speculation Rules (zacięcia przy przewijaniu, wersja 3.7)");
  // 3.7: przegląd całej strony po każdej zmianie DOM → zacięcia na długich/zmiennych stronach
  check(!/setTimeout\(\(\)\s*=>\s*\{\s*t\s*=\s*0;\s*sweep\(\)/.test(speed), "speed.js: pełny przegląd strony po każdej zmianie (zacięcia, wersja 3.7)");
  check(/guard\("labels"\)/.test(speed), "speed.js bez strażnika wydajności (samowyłączanie przy zacięciach)");
  check(!/saveData\)\s*return/.test(speed), "speed.js kończy pracę przy oszczędzaniu danych – zostają podpisane reklamy (wersja 3.58)");
  // 3.7: owinięty Node.prototype.appendChild → błędy strony YouTube przypisywane wtyczce (chrome://extensions → Błędy)
  const main = rd("scriptlets/main.js");
  if (/function trustedPreventDomBypass\(/.test(main)) {
    const fn = main.slice(main.indexOf("function trustedPreventDomBypass("), main.indexOf("function trustedPreventDomBypass(") + 4000);
    check(/adkick\.domBypass/.test(fn) && !/proxyApplyFn\(methodPath/.test(fn), "trusted-prevent-dom-bypass owija metodę DOM (błąd 'Blocked script execution' przypisany wtyczce, wersja 3.7)");
  }
  // 3.7.1: odczyt stylów strony co 300 ms (wpfast) / innerText odtwarzaczy co 150 ms (speed) = stałe przeliczanie strony
  check(!/setInterval\(unlock/.test(rd("wpfast.js")), "wpfast.js sprawdza blokadę przewijania w pętli co 300 ms (wersja 3.7.1)");
  check(!/\}, 150\);/.test(speed), "speed.js: pętla odtwarzaczy WP co 150 ms (wersja 3.7.1)");
  // 3.8.2: film sam się pauzował po kliknięciu – (a) własny mechanizm wariantów/przeładowań gryzł się z filtrem uBO,
  // (b) okienko anty-adblock "bka" woła ytd-player.pause()
  const inj2 = rd("inject.js");
  check(!/Array\.prototype\.push\s*=/.test(inj2), "inject.js podmienia Array.prototype.push (przeładowania na sygnał 104/105 – film staje, wersja 3.8.2)");
  check(/\(fresh\(\) \|\| bka\(\)\)/.test(inj2), "inject.js: pauza od okienka anty-adblock ignorowana tylko ze znacznikiem – po ponowieniu film sam się pauzuje (wersja 3.8.5)");
  // 3.8.4: pętla 105 bajtów przy starcie – parametr tylko dla ponowienia filmu bez danych (na stałe = filmy stoją)
  check(/yt-reload stall/.test(inj2) && /starved\(v\.videoId\)/.test(inj2) && /RETRY = "eAFgAQ"/.test(inj2) && /n >= 2/.test(inj2), "inject.js bez ponowienia zawieszonego startu filmu (wersja 3.8.4)");
  check(!/delete v\.streamingData/.test(inj2) && !/clientScreen\s*[:=]\s*["']?CHANNEL["']/.test(inj2), "inject.js usuwa streamingData albo używa wariantu CHANNEL (film stoi >15 s, wersja 3.8.4)");
  check(/bkaEnforcement|yt-bka-pause-ignored/.test(inj2), "inject.js bez ignorowania pauzy od okienka anty-adblock (wersja 3.8.2)");
  // 3.8.3: stały pomiar startu i samodostrajanie (kopnięcie zawieszonego startu, AV1 → VP9 przy gubieniu klatek)
  check(/ytx_q/.test(inj2), "inject.js bez pomiaru startu i klatek (wersja 3.8.3)");
  // 3.8.1: reklamy migały przez pierwsze sekundy – ukrywanie musi działać od pierwszej klatki
  const csAll = (man.content_scripts || []);
  check(csAll.some((c) => (c.css || []).includes("generic-static.css") && (c.matches || []).includes("<all_urls>")), "manifest: brak statycznego CSS ogólnego (generic-static.css) – reklamy migają na starcie (wersja 3.8.1)");
  check(csAll.some((c) => (c.css || []).includes("yt-static.css")), "manifest: brak statycznego CSS YouTube (yt-static.css) – reklamy migają na starcie (wersja 3.8.1)");
  check(!/reason === "installed"\) \{\s*await forgetAll\(\)/.test(rd("background.js")), "background.js czyści pamięć CSS stron przy każdej aktualizacji – reklamy migają po aktualizacji (wersja 3.8.1)");
  check(!/DOMContentLoaded", startScan/.test(rd("cosmetic.js")), "cosmetic.js zaczyna skanowanie dopiero po DOMContentLoaded – reklamy migają (wersja 3.8.1)");
  check(/ytd-popup-container/.test(rd("content.js")) && /enforcement-message-view-model/.test(rd("styles.css")), "YouTube: okienko anty-adblock bez natychmiastowego ukrycia (wersja 3.8.1)");
  // 3.8: odchudzanie – usypianie kart (bez nowych uprawnień!), zaślepki osadzonych filmów, AV1 bez sprzętu
  const bg = rd("background.js");
  check(/chrome\.tabs\.discard/.test(bg) && /dirty/.test(bg) && /t\.audible/.test(bg) && /t\.pinned/.test(bg), "background.js: usypianie kart bez zabezpieczeń (aktywna/przypięta/dźwięk/wpisany tekst) (wersja 3.8)");
  check(!(man.permissions || []).includes("tabs"), "manifest: uprawnienie 'tabs' – Chrome wyłączy wtyczkę do ponownej zgody (wersja 3.8)");
  check(/srcdoc/.test(speed) && /userActivation/.test(speed), "speed.js bez zaślepek osadzonych filmów YouTube (wersja 3.8)");
  // 3.7.1: listy okien zgód (uBO "Cookie notices" + polskie RODO) muszą być w budowie – ich reguła dla WP klika "Ustawienia zaawansowane"
  const iso = rd("scriptlets/isolated.js");
  if (iso) check(/holding\.wp\.pl/.test(iso), "brak reguł list okien zgód (uBO annoyances-cookies) w scriptletach (wersja 3.7.1)");
  // 3.7: zapamiętany zapasowy wariant zapytania YouTube musi wygasać (wariant 1 na stałe = przewijanie filmu 4–13 s)
  const inj = rd("inject.js");
  // (3.8.4: wariant w ogóle nie jest już zapamiętywany)
  check(!/ytx_variant/.test(inj), "inject.js zapamiętuje wariant zapytania YouTube (wersja 3.7/3.8.4)");
  // 3.17: 1440p i 4K grały w 1080p (start w 1080p, wyżej dopiero po pomiarze łącza, którego nowy komputer nie ma)
  const ql = rd("quality.js"), code = (ql + inj).replace(/\/\/.*$/gm, "");
  check(/yt-player-quality/.test(ql) && /"start"\)/.test(ql) && /PerformanceObserver/.test(ql), "quality.js: jakość nie jest wybierana przed pierwszą klatką wg prawdziwej prędkości łącza (wersja 3.17/3.18)");
  check(/setPlaybackQualityRange\(LV\[q\], LV\[q\]\)/.test(code) && !/bandwidth_kbps|loadVideoById/.test(ql.replace(/\/\/.*$/gm, "")), "quality.js: zakres jakości, pomiar łącza z YouTube albo przeładowanie filmu – skakało HD/4K i kręciło kółkiem (wersja 3.18)");
  check(/FF \? 900 : 90/.test(inj) && /!fast && pending\(\)/.test(inj), "inject.js: ponowienie zderza się z własnym ponowieniem odtwarzacza w Firefoksie albo przerywa trwające pobieranie (wersja 3.18)");
  check(/adk-spinner/.test(rd("styles.css")), "styles.css: kółko buforowania miga przy każdym doczytaniu (wersja 3.18)");
  check(!/Math\.min\(1080/.test(code) && !/ytx_tier[^;]*1080/.test(code), "jakość filmów ograniczona na stałe do 1080p (wersja 3.17)");
  check((code.match(/\.setPlaybackQuality(Range)?\(/g) || []).length === 1, "jakość zmieniana w więcej niż jednym miejscu – powoduje buforowanie (wersja 2.9/3.15)");
  check(/powerEfficient/.test(ql) && /hdr/.test(ql), "quality.js bez wyboru kodeka osobno dla każdej rozdzielczości i HDR (wersja 3.8/3.17)");
check(/tierTop\(\), cpuTop\(\), cpuCap\(fast/.test(ql) && /up\.has\(x\)/.test(ql) && /const ready = /.test(ql), "quality.js: w menu zostaje Automatyczna zamiast ustawionej jakości albo słabszy komputer bez Full HD (wersja 3.21)");
  const csAll331 = man.content_scripts || [];
  const qcs = (man.content_scripts || []).findIndex((c) => (c.js || []).includes("quality.js")), ics = (man.content_scripts || []).findIndex((c) => (c.js || []).includes("inject.js"));
  check(qcs >= 0 && qcs < ics && man.content_scripts[qcs].all_frames && man.content_scripts[qcs].world === "MAIN" && man.content_scripts[qcs].matches.some((m) => /nocookie/.test(m)), "manifest: quality.js musi być przed inject.js i działać w filmach osadzonych (wersja 3.17)");
  // 3.21: kolejny film (autoodtwarzanie) startował wyciszony
  const snd = rd("sound.js"), scs = (man.content_scripts || []).find((c) => (c.js || []).includes("sound.js"));
  check(scs && scs.all_frames && scs.world === "MAIN" && scs.matches.some((m) => /nocookie/.test(m)) && /unMute\(\)/.test(snd) && /setVolume\(100\)/.test(snd) && /ad-showing/.test(snd), "sound.js: filmy YouTube mają startować z dźwiękiem i głośnością 100% (poza reklamą) – też osadzone (wersja 3.21)");
  // 3.29: na wielu komputerach aktualizacje nie wchodziły nigdy (przeglądarka działa w tle bez okien)
  check(/chrome\.runtime\.reload\(\)/.test(rd("background.js")) && /reloadedFor === stamp\.version/.test(rd("background.js")) && /dirtyKeep/.test(rd("background.js")), "background.js: wtyczka nie wczytuje sama nowej wersji (albo może się zapętlić) – aktualizacje czekają na zamknięcie przeglądarki (wersja 3.29)");
  // 3.31: telefon – strona mobilna sama gra w 360p bez dźwięku
  check(csAll331.some((c) => (c.js || []).includes("quality.js") && c.matches.includes("*://m.youtube.com/*")) && csAll331.some((c) => (c.js || []).includes("mobile.js")) && /phoneTop\(\)/.test(ql) && /cellular/.test(ql), "telefon: strona mobilna bez wyboru jakości i dźwięku (wersja 3.31)");
  // 3.28: suwak głośności Shorts leży poza odtwarzaczem – wtyczka cofała zmianę do 100%
  check(/ytd-shorts-player-controls/.test(snd) && /held \|\| now\(\) - gestAt/.test(snd), "sound.js: suwak głośności w Shorts wraca na 100% podczas odtwarzania (wersja 3.28)");
  // 3.33: Chrome uruchamiał starą kopię procesu w tle (3.15) przy nowych plikach – aktualizacje nigdy się nie włączały
  { const w = /const WERSJA = "([^"]+)"/.exec(rd("background.js"))?.[1];
    check(w && (w === man.version || w === "dev") && /swFixed/.test(rd("background.js")) && /naprawa\.html/.test(rd("cosmetic.js")) && /swFixed/.test(rd("naprawa.js")) && /chrome\.runtime\.reload\(\)/.test(rd("naprawa.js")) && (man.web_accessible_resources || []).some((x) => x.resources.includes("naprawa.html")), "stary proces w tle nie odświeży się sam (wersja 3.33)"); }
  // 3.32: „strony mielą” – na słabszym komputerze wtyczka zjadała 1–3 s procesora na każde wczytanie strony
  const strony = ["cosmetic.js", "speed.js", "wpfast.js"].map(rd).join("\n").replace(/\/\/.*$/gm, "");
  check(/__adkWatch/.test(rd("guard.js")) && !/observe\(document(\.documentElement)?, \{ childList: true, subtree: true, attributes/.test(strony) && (strony.match(/new MutationObserver\([^;]*?\)\s*\.observe\(document(\.documentElement)?, \{ childList/g) || []).length === 0, "osobny obserwator całej strony – używać wspólnego __adkWatch z guard.js (wersja 3.32)");
  // Chrome nie gwarantuje kolejności skryptów z RÓŻNYCH wpisów manifestu: wpfast.js startował przed guard.js i cały padał (reklamy na pudelek.pl)
  for (const c of man.content_scripts || []) { const js = c.js || [], i = js.findIndex((f) => f !== "guard.js" && /__adkWatch/.test(rd(f))); check(i < 0 || js.slice(0, i).includes("guard.js"), `manifest: ${js[i]} używa __adkWatch bez guard.js w tym samym wpisie (wersja 3.32)`); }
  check(/createTreeWalker\(root, 4\)/.test(speed) && !/document\.evaluate|getElementsByTagName\("\*"\)/.test(speed.replace(/\/\/.*$/gm, "")), "speed.js: etykiety szukane w każdym elemencie strony (wersja 3.32)");
  check(!/EventTarget\.prototype\.addEventListener\s*=/.test(rd("bfcache.js")), "bfcache.js podmienia addEventListener wszystkim elementom strony (wersja 3.32)");
  check(/!over\(x\) \|\| \(mocny\(\) && zwykle\(\) >= 2 \* r\)/.test(ql) && /mem >= 16/.test(ql) && /hwOk\("vp9", 2160\) \|\| hwOk\("av1", 2160\)/.test(ql), "quality.js: 4K na ekranie Full HD tylko na mocnym komputerze i przy zwykłym (nie chwilowym) zapasie łącza (wersje 3.32 i 3.42)");
  check(/if \(!YQ\) \{\s*arm\(\)/.test(inj), "inject.js podmienia Array.push przy każdym wczytaniu YouTube (wersja 3.32)");
  check(/lastReq >= t/.test(inj) && !/lastTry < t\)/.test(inj), "inject.js: na wolnym komputerze pusta odpowiedź przed loadstart nie jest ponawiana – film stoi 2,5–3,8 s (wersja 3.32)");
  for (const w of spis("scriptlets").filter((f) => f.endsWith(".js"))) { const t = rd0("scriptlets/" + w); check(!/[^\x00-\x7f]/.test(t) && !/D = JSON\.parse/.test(t) && t.length < 2.5e5, `scriptlets/${w}: cały spis rozpakowywany na każdej stronie, znaki spoza ASCII (2× pamięci) albo za duży plik (wersja 3.32)`); }
  // 3.35: szybkość na KAŻDEJ stronie – nic, co wczytuje cały spis stron świata, i nic, co czyta pamięć strony na starcie
  {
    const sk = (man.content_scripts || []).filter((c) => (c.js || []).some((f) => f.startsWith("scriptlets/")));
    if (sk.length) {
      check(sk.every((c) => (c.include_globs || []).length && c.matches.length === 1), "scriptlety dołączane do każdej strony w całości (1,5 MB, +27 ms na stronę) (wersja 3.35)");
      const pasuje = (u) => sk.filter((c) => c.include_globs.some((g) => new RegExp("^" + g.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$").test(u))).reduce((s, c) => s + rd0(c.js[0]).length, 0);
      for (const u of ["https://www.onet.pl/", "https://www.wikipedia.org/", "https://github.com/a/b"]) check(pasuje(u) < 6e5, `scriptlety na ${u}: ${Math.round(pasuje(u) / 1024)} KB (limit 586, wersja 3.35)`);
      check(sk.reduce((s, c) => s + c.include_globs.length, 0) < 3000, "scriptlety: za dużo wzorców adresów w manifeście (wersja 3.35)");
    }
    check(spis("cosmetic").length === 64 && !/cosmetic-hosts\.json/.test(rd("background.js")), "proces w tle rozpakowuje reguły wszystkich stron po każdym wybudzeniu (wersja 3.35)");
    check(!/localStorage/.test(rd("cosmetic.js").split("const applyFeat")[0].replace(/\/\/.*$/gm, "")), "cosmetic.js czyta localStorage na starcie strony (wersja 3.35)");
    check(ff || /"ytx-upd", \{ periodInMinutes: 2/.test(rd("background.js")), "wtyczka za rzadko sprawdza, czy aktualizator podmienił pliki (wymóg użytkownika: od razu, wersja 3.35)");
    check(!/href_matches/.test(speed) && /wheelAt > 150/.test(speed) && /done\.size >= 30/.test(speed), "speed.js: reguła wstępnego wczytywania dla wszystkich linków strony albo bez ochrony przy przewijaniu (wersja 3.35)");
  }
  if (rd("lib/extended-css.js")) check(ff ? /THROTTLE_DELAY_MS",150/.test(rd("lib/extended-css.js")) && !/modified by AdKick/.test(rd("lib/extended-css.js")) : /THROTTLE_DELAY_MS",500/.test(rd("lib/extended-css.js")) && /^\/\* AdGuard ExtendedCss \(GPL-3\.0\), modified by AdKick/.test(rd("lib/extended-css.js")), ff ? "ExtendedCss dla Firefoksa zmieniona – Mozilla przyjmuje tylko oryginalne biblioteki (wersja 3.38)" : "ExtendedCss: reguły proceduralne przeliczane co 0,15 s (wersja 3.32) albo brak opisu zmiany (3.38)");
  if (rd("cosmetic-proc.json")) check(!/ytlr-/.test(rd("cosmetic-proc.json")) && /"~www\.wp\.pl"/.test(rd("cosmetic-proc.json")) && /d\.proc\["~" \+ h\]/.test(rd("background.js")), "reguły proceduralne działają na wykluczonych domenach albo reguła aplikacji TV na zwykłym YouTube (wersja 3.32)");
  // 3.28: podmiana całej odpowiedzi /get_watch wstrzymuje start filmu o ok. 0,5 s
  const mainJs = rd("scriptlets/main.js");
  if (mainJs) check(!/no_ads[^\]]{0,20}get_watch/.test(mainJs), "scriptlety: reguła podmieniająca odpowiedź /get_watch wróciła – filmy startują 0,5 s później (wersja 3.28)");
  check(/shortsTop\(\)/.test(ql) && /over\(x\)/.test(ql), "quality.js: Shorts w 4K albo 4K na ekranie Full HD bez zapasu łącza – długie buforowanie (wersja 3.28)");
  check(/check\(true\)/.test(inj) && /x\.length === 105/.test(inj), "inject.js nie rozpoznaje pustej odpowiedzi od razu – start filmu dłuższy o 2,5 s (wersja 3.15)");
  // 3.7: samonaprawa zatrzymania filmu po przewinięciu
  check(/seekfix/.test(inj) && /playVideo\(\)/.test(inj), "inject.js bez samonaprawy pauzy po przewinięciu filmu (wersja 3.7)");
  // 3.4/3.6: WP – reklamy w siatce i blokady
  const wp = rd("wp.css");
  check(/\.wp-native-regular-teaser/.test(wp), "wp.css bez ukrywania reklam natywnych WP (wersja 3.6.1)");
  check(/\.exit-popup/.test(wp), "wp.css bez ukrywania okna 'Zanim wyjdziesz' (wersja 3.6)");
  check(/Ustawienia zaawansowane/.test(rd("wpfast.js")) && !/Akceptuję/.test(rd("wpfast.js").replace(/\/\/.*$/gm, "")), "wpfast.js: brak obsługi okna zgód WP albo klika Akceptuję (wersja 3.7.1)");
  check(/scrollLockTimeout/.test(rd("wpadv.js")), "wpadv.js bez neutralizacji blokady przewijania WP (wersja 3.5)");
  // 3.4: YouTube bez miniodtwarzacza
  check(/miniplayer-is-active/.test(rd("content.js")), "content.js bez zamykania miniodtwarzacza YouTube (wersja 3.4)");
  check(/ytd-consent-bump-v2-lightbox/.test(rd("content.js")), "content.js bez obsługi okna zgody YouTube, które co 100 ms pauzuje film (wersja 3.7)");
  // 3.16: okno "odblokuj wyświetlanie reklam" na fakt.pl i serwisach Onetu
  check(/\.contentInfo:has/.test(rd("site-static/fakt.pl.css")), "fakt.pl: brak ukrywania okna 'odblokuj reklamy' od pierwszej klatki (wersja 3.16)");
  // 3.9: reguły dla portali – etykieta Agory oznacza też "subskrypcja", a .zpr_screening na se.pl to cała strona
  const hosts = JSON.parse(rd("cosmetic-hosts.json") || "{}");
  if (Object.keys(hosts).length) {
    check(!(hosts["se.pl"] || []).includes(".zpr_screening"), "se.pl: reguła .zpr_screening ukrywa całą stronę (wersja 3.9)");
    check(!(hosts["gazeta.pl"] || []).some((x) => /:has\(\.tile__signature--partner-name\)$/.test(x)), "gazeta.pl: ukrywane są też artykuły z subskrypcji (wersja 3.9)");
    check((hosts["onet.pl"] || []).some((x) => /SponsoringLabel/.test(x)), "onet.pl: brak ukrywania materiałów promocyjnych (wersja 3.9)");
  }
  // 3.10: reklamy WP pierwszej wizyty (plansza, baner nad nagłówkiem, tapeta) – domyślna odmowa w CSS, bez skryptów i procesu w tle
  check(/body > div\[class\][^{]*:not\(\[data-adk-ok\]\)/.test(wp) && /body > img\[class\]/.test(wp) && /\.wp-header-panel > div\[class\]/.test(wp), "wp.css bez domyślnej odmowy dla nieznanych bloków – plansza/baner WP widoczne na starcie (wersja 3.10)");
  check(csAll.some((c) => (c.css || []).includes("site-static/wp.pl.css")) && csAll.some((c) => (c.css || []).includes("site-static/onet.pl.css")), "manifest: brak reguł wbudowanych dla popularnych stron (site-static) – reklamy migają, gdy proces w tle śpi (wersja 3.10)");
  check(/get\(\{ paused: \[\], off: false, feat: \{\}[^}]*\}\)/.test(rd("cosmetic.js")), "cosmetic.js: strażnicy reklam czekają na proces w tle (wersja 3.10)");
  // 3.22: publiczne udostępnienie – licencje w paczce, wyłączniki funkcji dodatkowych, opis bez nazw serwisów
  check(rd("LICENSE.txt").includes("GNU GENERAL PUBLIC LICENSE") && /EasyList/.test(rd("licencje.html")), "paczka: brak LICENSE.txt lub pełnej listy licencji (licencje.html) – wymóg licencji list filtrów (wersja 3.22)");
  check(/id="lic"/.test(rd("popup.html")) && (rd("popup.html").match(/data-feat="/g) || []).length >= 4, "okienko: brak linku do licencji albo wyłączników funkcji dodatkowych (wersja 3.22)");
  check(/free\(\)/.test(rd("perms.js")) && /data-adk-asks/.test(rd("cosmetic.js")) && /feat\.prefetch === false/.test(rd("speed.js")), "wyłączniki funkcji dodatkowych nie działają w skryptach (perms/cosmetic/speed, wersja 3.22)");
  // 3.26: własne ogólne reguły z custom.txt (sloty div-gpt-ad) muszą trafić do statycznego CSS
  check(/div-gpt-ad/.test(rd("generic-static.css")), "generic-static.css bez własnych reguł ogólnych z custom.txt (wersja 3.26)");
  // 3.27: logo – każdy plik ikony z manifestu musi istnieć (brak ikony = wtyczka się nie wczyta)
  const ico = [...Object.values(man.icons || {}), ...Object.values(man.action?.default_icon || {})];
  check(ico.length >= 8 && [...ico, "icons/64.png"].every((f) => fs.existsSync(path.join(dir, f))), "brak plików logo wtyczki (wersja 3.27)");
  // 3.25: puste kolumny po reklamach WP – reguła musi liczyć tylko treść spoza ukrytych elementów (inaczej nic nie chowa),
  // a ":not(" ma stać tuż za listą (spacja = potomek, chowało złe elementy)
  check(/wp-glonews-low-grid > aside\):not\(:has\(:is\(/.test(rd("wp.css")) && /:not\(\[style\*="display: none"\] \*/.test(rd("wp.css")), "wp.css: reguła pustych miejsc po reklamach WP uszkodzona (wersja 3.25)");
  // 3.24: bez list MajkiIT (CC BY-NC-SA 4.0 – niekomercyjna); polskie strony = własne reguły
  check(!(man.declarative_net_request?.rule_resources || []).some((r) => /^pol-/i.test(r.id)) && !/MajkiIT|NC-SA/i.test(rd("licencje.html")), "lista niekomercyjna MajkiIT wróciła do wtyczki (wersja 3.24)");
  // 3.38: w repozytorium (kopia zestawów uBOL) też nie może być list z zakazem zarabiania; URLhaus zastąpiła lista CERT Polska
  const vend = new URL("./vendor/ubol/", import.meta.url), wRepo = fs.existsSync(vend) ? fs.readdirSync(vend, { recursive: true }).map(String).filter((f) => /(^|[\\/])(pgl|pol-\d+|urlhaus[\w-]*)\.json$/i.test(f)) : [];
  check(!wRepo.length, "repozytorium: lista, z której nie wolno korzystać: " + wRepo.join(", ") + " (wersja 3.38)");
  check(!pliki.some((f) => /urlhaus/i.test(f)) && !/urlhaus|abuse\.ch/i.test(rd("licencje.html")), "lista URLhaus wróciła do wtyczki – regulamin abuse.ch ogranicza użytek komercyjny (wersja 3.38)");
  if (rd("rulesets/index.json")) {
    const oszusci = JSON.parse(rd("rulesets/cert.json") || "[]").flatMap((r) => (r.action.type === "block" ? r.condition.requestDomains || [] : []));
    check(oszusci.length >= 3000 && !oszusci.some(chroniona), "brak ochrony przed stronami oszustów (lista CERT Polska) albo blokuje ona duży serwis (wersja 3.38)");
    check(/adkick\.json/.test(rd("rulesets/regex/index.json")) && JSON.parse(rd("rulesets/regex/adkick.json") || "[]").filter((r) => r.action.type === "allow").length === 4, "brak ochrony przed programami pobieranymi z gołego adresu IP (wersja 3.38)");
  }
  check(/Mozilla Public License|MPL/.test(rd("licencje.html")) && /creativecommons\.org\/licenses\/by-sa\/3\.0/.test(rd("licencje.html")) && /cert\.pl/.test(rd("licencje.html")), "licencje.html: brak wymaganych informacji o licencjach (wersja 3.38)");
  if (rd("scriptlets/registry.json") || spis("scriptlets").length) check(spis("scriptlets").filter((f) => /\.js$/.test(f)).every((f) => /Raymond Hill and contributors/.test(rd0("scriptlets/" + f).slice(0, 600))), "scriptlets: brak informacji o autorach (wersja 3.38)");
  if (rd("site-static/interia.pl.css") || rd("cosmetic-hosts.json")) check(/video-tile-anchor/.test(rd("site-static/interia.pl.css") + rd("cosmetic-hosts.json") + rd("cosmetic-proc.json")) && /isCooperationAds/.test(rd("site-static/kobieta.pl.css") + rd("cosmetic-hosts.json") + rd("cosmetic-proc.json")), "własne reguły dla polskich stron (interia.pl, kobieta.pl) nie trafiły do wtyczki (wersja 3.38)");
  // 3.23: lista Petera Lowe'a (McRae GPL – zakaz zarabiania) usunięta na życzenie użytkownika – nie może wrócić
  check(!(man.declarative_net_request?.rule_resources || []).some((r) => /pgl/i.test(r.id + r.path)) && !/McRae|pgl\.yoyo/i.test(rd("licencje.html")), "lista Petera Lowe'a (pgl) wróciła do wtyczki – jej licencja zabrania zarabiania (wersja 3.23)");
  const opisy = JEZYKI.map((j) => { try { return JSON.parse(rd("_locales/" + j + "/messages.json")).opis.message; } catch (_) { return ""; } });
  check(man.description === "__MSG_opis__" && man.default_locale === "en" && JEZYKI.length >= 24 && opisy.every((o) => o.length > 20 && o.length <= 132), "manifest: brak opisu w którymś języku albo za długi: " + JEZYKI.filter((_, i) => !(opisy[i].length > 20 && opisy[i].length <= 132)) + " (wersja 3.48)");
  check(!/youtube|wp\.pl|onet/i.test(opisy.join(" ")), "manifest: opis wtyczki ma być ogólny, bez nazw serwisów (wersja 3.22)");
  check(/requestAnimationFrame\(fastAdded\)/.test(speed), "speed.js: etykiety Reklama sprawdzane dopiero w wolnej chwili (wersja 3.10)");
  // 3.11: reguły "www.<strona>" nie mogą trafić na poddomeny (3.10: puste artykuły na kobieta.wp.pl, informacje.wp.pl…)
  const wide = rd("site-static/wp.pl.css");
  check(!/body > div\[class\*=" "\]:not\(\[id\]\)/.test(wide), "site-static/wp.pl.css: reguła tylko dla www.wp.pl działa na poddomenach i chowa artykuły (wersja 3.11)");
  // 3.11: wtyczka nie klika linków prowadzących na inne strony (wp.pl samo otwierało artykuł ze słowem "zamknij")
  check(/const SKIPTXT = \/\^/.test(speed) && !/safe = btn[^\n]*site\(new URL/.test(speed), "speed.js może kliknąć zwykły artykuł na wp.pl (wersja 3.11)");
  // 3.12: oderwane requestIdleCallback rzuca w Firefoksie błąd i zatrzymywało całe ukrywanie reklam
  check(!/self\.requestIdleCallback/.test(rd("cosmetic.js") + speed), "cosmetic.js/speed.js: self.requestIdleCallback nie działa w Firefoksie (wersja 3.12)");
  // 3.13: ręczne ukrywanie nie może zrobić białej strony; okno "Wyłącz adblocka" na WP nie może korzystać z wyjątku po kliknięciu
  check(/const main = /.test(rd("guard.js")) && csAll.some((c) => (c.js || []).join() .startsWith("guard.js,cosmetic.js")) && /G\.main\(cur\)/.test(rd("picker.js")), "ręczne ukrywanie bez ochrony głównej treści strony (wersja 3.13)");
  check(/data-adk-wall/.test(rd("wpfast.js")) && /data-adk-wall/.test(wp), "okno 'Wyłącz adblocka' na WP nie jest rozpoznawane (wersja 3.13)");
  // 3.34: puste ramki po reklamach znikają (reguły dla konkretnych stron + ogólne szukanie etykiety bez treści)
  check(/const pustaRamka = /.test(speed) && /wroc\(c\)/.test(speed) && /data-t="bannerAd"/.test(rd("site-static/pepper.pl.css")), "puste ramki 'Reklama' znowu zostają po zablokowanych reklamach (wersja 3.34)");
  // 3.36: kafle sponsorowane znikają od pierwszej klatki (zwykły CSS), a ostrzeżenia o niebezpiecznych linkach zostają
  check(/data-template-promo/.test(rd("site-static/komputerswiat.pl.css")) && /index--tag-business/.test(rd("site-static/wyborcza.pl.css")) && /money-ecommerce/.test(rd("site-static/money.pl.css")), "kafle sponsorowane znowu widoczne na starcie strony (wersja 3.36)");
  check(/ftSet\(r\.txt\)/.test(rd("cosmetic.js")) && /poNapisie/.test(rd("background.js")) && /poKolei/.test(rd("background.js")), "brak chowania kafli po napisie przed wyświetleniem albo pamięć stron gubi wpisy (wersja 3.36)");
  check(!/flx\\\/warn/.test(rd("links.js").replace(/\/\/.*$/gm, "")), "links.js omija ostrzeżenie Facebooka o niebezpiecznym adresie (wersja 3.36)");
  // 3.37: filmy nie wyciszają się same (ponowne wczytanie filmu to nie blokada dźwięku), a portale nie wczytują ExtendedCss dla prostych reguł
  check(/hasBeenActive/.test(snd) && /loadAt > at - 100/.test(snd) && /naGlosie\(e\.target\)/.test(snd), "sound.js: od drugiego filmu YouTube gra wyciszony (wersja 3.37)");
  // 3.56: AdKick wycisza tylko reklamę, którą przewija, i zawsze przywraca dźwięk
  check(!/userUnmuted|__ytxSelf/.test(rd("speed.js")) && (rd("speed.js").match(/\.muted = true/g) || []).length === 1 && /v\.muted = v\.__adkM/.test(rd("speed.js")), "speed.js: filmy na portalach bez dźwięku (wersja 3.56)");
  check(!/\.muted = true/.test(rd("content.js")) || (scs && scs.world === "MAIN" && scs.matches.includes("*://www.youtube.com/*") && /p\.unMute\(\)/.test(snd)), "content.js wycisza reklamę, a sound.js nie przywraca dźwięku – YouTube gra cicho (wersja 3.56)");
  check(/if \(ext\.length\) injectProc/.test(rd("background.js")) && /createTreeWalker\(el, 4\)/.test(rd("cosmetic.js")), "reguły po napisie znowu przeglądają każdy element strony – gazeta.pl wczytywała się 5 razy dłużej (wersja 3.37)");
  // 3.39: dobrowolne wpłaty – adres nie może się zmienić po cichu (ani w okienku, ani na stronie), nic nie jest pobierane z serwisu
  // wpłat, a prośba pokazuje się dopiero po 3 dniach i po zamknięciu milknie na co najmniej 7 dni
  const strona = stronaJ("pl", { REPO: "__REPO__" }), pop = rd("popup.js"), adresy = (s) => (s.match(/https?:\/\/[^\s"'`<>)]+/g) || []);
  check(adresy(pop + rd("popup.html")).join() === "https://addons.mozilla.org/firefox/addon/adkick/,https://chromewebstore.google.com/detail/gklchdagcngogaafopembnioiheleppg/reviews,https://adkick-app.github.io/adkick/" && !/buycoffee/i.test(rd("popup.js").replace(/requestDomains: \["buycoffee\.to"\], resourceTypes: \["main_frame"\]/, "")) && !/buycoffee/i.test(pliki.filter((f) => /\.(js|html)$/.test(f) && f !== "popup.js" && !/^(rulesets|scriptlets|cosmetic|regiony|web_accessible_resources|war|lib)[\\/]/.test(f)).map((f) => rd0(f)).join("")), "okienko: zmieniony albo dodatkowy adres (wpłaty tylko przez stronę AdKick, wersja 3.39)");
  check(adresy(strona).filter((u) => /buycoffee/i.test(u)).join() === "https://buycoffee.to/adkick" && /id="wsparcie"/.test(strona) && !/<(iframe|script|img)[^>]+src="(https?:)?\/\//i.test(strona), "strona AdKick: zmieniony adres wpłat albo element wczytywany z obcej strony (wersja 3.39)");
  // 3.43: prywatność – opis danych wpłacających zostaje, a na stronie i w paczce nie ma żadnego adresu e-mail autora
  check(/id="dane"/.test(strona) && /niczego nie odblokowuje/.test(strona) && !/[\w.+-]+@(gmail|outlook|hotmail|wp|o2|onet|interia)\.[a-z]+/i.test(strona + pop + rd("popup.html") + rd("licencje.html")), "strona AdKick: brak opisu danych wpłacających albo widoczny prywatny e-mail (wersja 3.43)");
  check(/wspOd < 3 \* 864e5/.test(pop) && /Date\.now\(\) < cisza/.test(pop) && /wspCisza\(7\)/.test(pop) && /wspCisza\(30\)/.test(pop) && /<header>[^\n]*id="wspLink"[^\n]*<\/header>\r?\n  <div id="wsp" hidden>/.test(rd("popup.html")) && /id="wspX"/.test(rd("popup.html")) && /id="wsp" hidden/.test(rd("popup.html")) && /wspOd: Date\.now\(\)/.test(rd("background.js")), "okienko: prośba o wpłatę za wcześnie albo nie do zamknięcia (wersja 3.39)");
  // 3.43: pierwsza instalacja z GitHub Releases (licznik pobrań) – tylko z sumą kontrolną i z zapasem ze strony; aktualizacje bez zmian
  const ins = fs.readFileSync(new URL("../install/zainstaluj.ps1", import.meta.url), "utf8"), akt = fs.readFileSync(new URL("../install/aktualizuj.ps1", import.meta.url), "utf8");
  check(/-eq '__SHA_AKT__'/.test(ins) && /if \(-not \$mam\) \{ Invoke-WebRequest "\$Base\/aktualizuj\.ps1"/.test(ins) && !/releases\//.test(akt) && /__REPO__\/releases\/latest\/download\/adkick-firefox\.xpi/.test(strona), "instalator: pobieranie z GitHub Releases bez sumy kontrolnej albo bez zapasu (wersja 3.43)");
  // przycisk do sklepu Mozilli (jedyna droga na telefonie z Androidem), a wersja ze strony zostaje obok
  check(/class="btn" href="https:\/\/addons\.mozilla\.org\/firefox\/addon\/adkick\/">Dodaj do Firefoksa</.test(strona) && /id="ff"/.test(strona) && /getElementById\("firefox"\)/.test(strona), "strona: brak przycisku do sklepu Mozilli albo wersji ze strony");
  // 28.12.2026: AdKick jest w sklepie Chrome – najprostsza instalacja, instalator zostaje obok
  check(/class="btn" href="https:\/\/chromewebstore\.google\.com\/detail\/adkick\/gklchdagcngogaafopembnioiheleppg">Dodaj do Chrome</.test(strona) && /id="cmd"/.test(strona), "strona: brak przycisku do sklepu Chrome albo instalatora");
  // 3.51: link do oceny tylko tam, gdzie da się ją wystawić, i nigdy razem z prośbą o wpłatę
  check(/<span id="ocenT" hidden><a href="#" id="ocen"/.test(rd("popup.html")) && /~ #about #ocenT \{ display:none; \}/.test(rd("popup.html")) && /\$\("ocenT"\)\.hidden = !OCENA;/.test(pop), "okienko: link do oceny widoczny bez sklepu albo razem z prośbą o wpłatę (wersja 3.51)");
  // 3.48: 24 języki – każdy ma komplet tekstów z tymi samymi znacznikami, a w okienku i skryptach nie ma napisów wpisanych na stałe
  const wzor = teksty("en"), znaki = (t) => ["$1", "$2", "**", "`", "["].map((z) => t.split(z).length).join();
  const braki = JEZYKI.flatMap((j) => { const t = teksty(j); return [...Object.keys(wzor).filter((k) => !t[k] || (t[k] !== "-" && k !== "sFfPryw" && znaki(t[k]) !== znaki(wzor[k]) && !(j === "pt" && /^s(Dev|Zal)$/.test(k)))).map((k) => j + ":" + k), ...Object.keys(t).filter((k) => !(k in wzor)).map((k) => j + ":+" + k), ...(j === "pl" ? [] : Object.keys(t).filter((k) => t[k] === "-").map((k) => j + ":-" + k))]; });
  check(!braki.length, "teksty: brak albo inne znaczniki niż po angielsku (3.48): " + braki.slice(0, 6).join(" "));
  const oknoH = rd("popup.html").replace(/^[\s\S]*<body>/, "").replace(/<script[\s\S]*/, ""), kodT = ["popup.js", "picker.js", "speed.js"].map(rd).join("\n");
  const klucze = [...oknoH.matchAll(/data-i(?:-title|-label)?="(\w+)"/g), ...kodT.matchAll(/\bT\("(\w+)"/g)].map((m) => m[1]);
  const bezPary = [...oknoH.matchAll(/<(\w+)([^>]*)>([^<]*\p{L}{4,}[^<]*)/gu)].filter((m) => !/data-i="\w+"/.test(m[2]) && m[3].trim() !== "AdKick").map((m) => m[3].trim());
  const bezEtykiety = [...oknoH.matchAll(/<[^>]*\s(?:aria-label|title)="[^>]*>/g)].filter((m) => !/data-i-(label|title)="/.test(m[0])).map((m) => m[0].slice(0, 60));
  const bezL = (kod) => { // kod bez wywołań L("polski", "angielski") i bez komentarzy
    let w = "", i = 0;
    const tekst = () => { const q = kod[i], p = i++; while (i < kod.length && kod[i] !== q) i += kod[i] === "\\" ? 2 : 1; return kod.slice(p, ++i); };
    while (i < kod.length) {
      if (kod.startsWith("//", i) && /[\s;{}]/.test(kod[i - 1] || " ")) { while (i < kod.length && kod[i] !== "\n") i++; continue; }
      if (/^L\(/.test(kod.slice(i, i + 2)) && !/[\w$.]/.test(kod[i - 1] || " ")) { let n = 1; i += 2; while (n && i < kod.length) { if (/["'`]/.test(kod[i])) { tekst(); continue; } n += kod[i] === "(" ? 1 : kod[i] === ")" ? -1 : 0; i++; } continue; }
      if (/["'`]/.test(kod[i])) { w += tekst(); continue; }
      w += kod[i++];
    }
    return w;
  };
  const kodBezPary = ["popup.js", "picker.js"].flatMap((f) => bezL(rd(f)).match(/[^\n]*[ąćęłńóśźż][^\n]*/gi) || []);
  check(klucze.length > 70 && klucze.every((k) => k === "jezyk" || k in wzor), "okienko: nieznany tekst " + klucze.filter((k) => k !== "jezyk" && !(k in wzor)).join(" ") + " (3.48)");
  check(!bezPary.length && !bezEtykiety.length && !kodBezPary.length, "okienko: napis poza plikami języków (3.48): " + [...bezPary, ...bezEtykiety, ...kodBezPary].slice(0, 3).join(" | ").slice(0, 300));
  const linki = (s) => [...s.matchAll(/href="([^"#]+)"/g)].map((m) => m[1].replace(/^\.\.\//, "").replace("install.ps1", "zainstaluj.ps1")).filter((u) => !/^(en\/|\?pl)$/.test(u)).sort().join();
  check(linki(rd("licencje.html")) === linki(rd("licenses.html")), "licencje: wersja angielska ma inne linki niż polska (wersja 3.44)");
  const zleStrony = JEZYKI.filter((j) => { const h = stronaJ(j, { PAGES: "https://p", REPO: "https://r", VERSION: "1" }), kroki = (h.match(/<ol class="krok">(<li>.*?<\/li>){4}<\/ol>/) || []).length;
    return /__[A-Z_]+__|\{\{|\*\*|`/.test(h) || !h.includes(`<html lang="${j}">`) || adresy(h).filter((u) => /buycoffee/i.test(u)).join() !== "https://buycoffee.to/adkick" || !/id="dane"/.test(h) || !/id="wsparcie"/.test(h) || !!kroki === (j === "pl") || !h.includes(teksty(j === "pl" ? "pl" : "en").sWspBtn) || /<(iframe|script|img)[^>]+src="(https?:)?\/\//i.test(h); });
  check(!zleStrony.length, "strona AdKick: niepełna w językach " + zleStrony.join() + " (wersja 3.48)");
  const pryw = fs.readFileSync(new URL("../site-src/privacy.html", import.meta.url), "utf8");
  check(/does not collect, send, sell or share any data/.test(pryw) && /Limited Use/.test(pryw) && /id="pl"/.test(pryw) && /privacy\.html/.test(strona) && !/@/.test(pryw.replace(/@media/g, "")), "polityka prywatności: brak wersji angielskiej lub polskiej albo widoczny e-mail (wersja 3.50)");
  check(/Get-UICulture/.test(ins) && /jezyki\/\$lg\.txt/.test(ins) && !/[^\x00-\x7f]/.test(ins), "instalator: nie bierze tekstów w języku Windows (wersja 3.48)");
  // 3.46: reklama wycieczki na Onecie bez napisu „Materiał promocyjny” i paski zakupowe na Fakcie, Interii i Gazecie
  if (rd("site-static/registry.json")) check(/article:has\(> a\[rel~="nofollow"\]\)/.test(rd("site-static/onet.pl.css")) && /shopping-offers/.test(rd("site-static/fakt.pl.css")) && /#oferty/.test(rd("site-static/interia.pl.css")) && /div\.newspapers/.test(rd("site-static/gazeta.pl.css")), "niepodpisane reklamy na Onecie albo bloki zakupowe znowu widoczne (wersja 3.46)");
  // 3.47: kafle „Anzeige”/„Werbung” na portalach niemieckich i austriackich
  if (rd("cosmetic-hosts.json")) { const kosm = rd("cosmetic-hosts.json") + rd("cosmetic-proc.json");
    check(["BlockItem-Article-FixedTeaserSlot", "StageCarousel-Item--FixedTeaserSlot", "gpt__placeholder", "imgteaser__branding--img", "c-ad-container", "anzeige-flag", "Teaser_ad__"].every((k) => kosm.includes(k)), "kafle reklamowe na focus.de, krone.at albo innych portalach niemieckojęzycznych znowu widoczne (wersja 3.47)"); }
  // 3.52: na zajętym komputerze okna cookies zostawały na ekranie 7–10 s; kafle sponsorowane na portalach z innych krajów
  check(/\(qi & 2047\) === 0/.test(rd("cosmetic.js")) && /collect\(roots\[i\]\)/.test(rd("cosmetic.js")), "nowe elementy czekają w kolejce, okna cookies znikają po kilku sekundach (wersja 3.52)");
  if (rd("cosmetic-hosts.json")) { const kosm = rd("cosmetic-hosts.json") + rd("cosmetic-proc.json");
    // 3.54: własna reguła ||12341234.pl^ zatrzymywała też odtwarzacz filmów na portalach Burdy; puste ramki na stronach spoza wcześniejszych przeglądów
    check((() => { try { return JSON.parse(rd("rulesets/custom_1.json")).some((r) => r.action.type === "allow" && r.condition.urlFilter === "||cdn.12341234.pl/player/"); } catch (_) { return false; } })(), "filmy na mamotoja.pl, wizaz.pl, elle.pl, party.pl nie wczytują się (wersja 3.54)");
    // 3.59: tak samo ||playerad-cdn.timesa.pl^ – pod tą nazwą jest odtwarzacz filmów grupy ZPR
    check(!/playerad-cdn\.timesa\.pl/.test(rd("rulesets/custom_1.json")), "filmy na se.pl, eska.pl, poradnikzdrowie.pl nie wczytują się (wersja 3.58)");
    // 3.60: reklama na cały ekran na Filmwebie (tablet, małe okno) – samo ukrycie nie wystarcza, bo strona pod nią zostaje unieruchomiona
    check(/faInterstitial/.test(JSON.stringify(hosts["filmweb.pl"] || [])) && /body:has\(> \[class\*=\\*"faInterstitial/.test(kosm + rd("generic.css") + JSON.stringify(hosts["filmweb.pl"] || [])), "pełnoekranowa reklama na filmweb.pl zasłania albo unieruchamia stronę (wersja 3.60)");
    check(["ptwp-ad-more-info", "bm-ad-placement", "lk-ad-banner", "sponsored--comp"].every((k) => kosm.includes(k)), "puste ramki na rynekzdrowia.pl, mamotoja.pl, lovekrakow.pl albo smaker.pl wracają (wersja 3.54)");
    check(["container.billboard", "ad-banner", "p9-home-ad", "pt-ad", "wrc-slot", "cukierek_container"].filter((k) => kosm.includes(k)).length >= 5 && /aside\[aria-label=/.test(rd("generic.css") + rd("generic-static.css") + rd("generic-index.json")), "puste pola i banery na walbrzych24.com, defence24.pl, bieganie.pl albo wrc.net.pl wracają (wersja 3.55)");
    check(["cookies-baner-wrapper", "page-billboard", "banner-parent-screening", "data-baner-glowna", "artyu-single"].every((k) => kosm.includes(k)) && !/fc-consent-root/.test(JSON.stringify(hosts["stooq.pl"] || [])), "puste pola na dorzeczy.pl i ppe.pl albo okno cookies na doradcasmaku.pl wracają, albo stooq.pl jest pusty (wersja 3.57)");
    check(["sponsor-strip", "footer-card-elements", "roll-ops", "listing__text--sponsorship-disclaimer", "slot-primary"].every((k) => kosm.includes(k)), "kafle reklamowe na corriere.it, tgcom24, lemonde.fr albo techradar.com wracają (wersja 3.52)"); }
  // 3.45: listy innych krajów – wyłączone w manifeście, włączane wg języka przeglądarki, każda z podaną licencją
  { const bg = rd("background.js"), REG = JSON.parse(/const REGIONY = (\[.*\]);/.exec(bg)?.[1] || "[]"), rr = man.declarative_net_request?.rule_resources || [], wyl = rr.filter((r) => r.enabled === false).map((r) => r.id);
    check(/filter\(\(r\) => r\.enabled\)/.test(bg) && /feat\.region === false/.test(bg) && /data-feat="region"/.test(rd("popup.html")), "listy krajów włączane wszystkim albo bez wyłącznika (wersja 3.45)");
    if (rd("rulesets/index.json")) {
      check(REG.length >= 15 && REG.map((r) => r.id).join() === wyl.join() && REG.every((r) => r.lang.length && !r.lang.includes("pl") && !r.lang.includes("en")), "listy krajów: spis w background.js nie zgadza się z manifestem albo włączają się każdemu (wersja 3.45)");
      check(["deu-0", "fra-0", "spa-1", "ita-0"].filter((id) => REG.some((r) => r.id === id && r.k)).length >= 3, "listy krajów: brak reguł stron dla głównych języków (wersja 3.45)");
      check(REG.every((r) => (!r.r || !!rd("rulesets/regex/" + r.id + ".json")) && r.js.every((w) => /accounts\\\.google/.test(rd("regiony/" + r.id + "/" + w + ".js")) && !/[^\x00-\x7f]/.test(rd("regiony/" + r.id + "/" + w + ".js"))) && (!r.k || spis("regiony/" + r.id).filter((f) => /^\d\d\.json$/.test(f)).length === KOSZE)), "listy krajów: brak pliku albo scriptlety działają na stronach banków (wersja 3.45)");
      check(rr.length - wyl.length <= 14 && !/rulesets\/regex\/[a-z]{3}-\d/.test(rd("rulesets/regex/index.json")), "za dużo włączonych zestawów reguł (Firefox: najwyżej 20) albo regex krajów u wszystkich (wersja 3.45)");
      check(!/url\(\s*["']?(https?:)?\/\//i.test(pliki.filter((f) => /^regiony[\\/].*\.json$/.test(f)).map((f) => rd0(f)).join("")), "styl z listy kraju pobiera coś z sieci (wersja 3.45)");
    }
    const not = fs.readFileSync(new URL("../NOTICE", import.meta.url), "utf8"), zrodla = REGIONY.map((r) => r.url.match(/easylist\.to|adblockplus|adtidy|void\.gr|lepik|(?:usercontent\.com|\/gh)\/([\w-]+)/)).map((m) => (m ? { "easylist.to": "EasyList Germany", adblockplus: "EasyList Germany", adtidy: "AdguardFilters", "void.gr": "kargig", lepik: "sander85" }[m[0]] || m[1] : "adres spoza spisu"));
    check(zrodla.every((z) => not.includes(z) && rd("licencje.html").includes(z) && rd("licenses.html").includes(z)), "lista kraju bez wpisu o licencji w NOTICE i licencje.html (wersja 3.45)"); }
  // 3.9: ręczne ukrywanie elementów
  check(/adkPicker/.test(rd("picker.js")) && /__adkUserCss/.test(rd("cosmetic.js")) && /picker\.js/.test(rd("popup.js")), "brak ręcznego ukrywania elementów (wersja 3.9)");
  // 3.40: strona otwarta razem z przeglądarką albo podczas przeładowania wtyczki zostawała bez ochrony („na wp.pl znowu reklamy na cały ekran”)
  { const bg = rd("background.js");
    check(/self\.__adkStart = 1/.test(rd("guard.js")) && /k\.ok/.test(bg) && /rozruch\(\)\.catch/.test(bg) && /chrome\.tabs\.reload\(tab\.id\)/.test(bg) && /!k\.tekst/.test(bg), "brak strażnika kart bez ochrony – strona otwarta razem z przeglądarką zostaje z reklamami (wersja 3.40)");
    check((bg.match(/chrome\.runtime\.reload\(\)/g) || []).length <= (bg.match(/przeladAt: Date\.now\(\)/g) || []).length + (bg.match(/\/\/.*chrome\.runtime\.reload\(\)/g) || []).length && /przeladAt/.test(rd("naprawa.js")), "przeładowanie wtyczki bez zapisu chwili (przeladAt) – strażnik kart nie wie, które strony naprawić (wersja 3.40)");
    const swp = man.background?.service_worker;
    if (swp && swp !== "background.js") check(swp === `bg-${man.version}.js` && /importScripts\("background\.js"\)/.test(rd(swp)) && !!bg, "plik procesu w tle musi mieć w nazwie numer wersji i wczytywać background.js (wersja 3.40)"); }
  // 3.57: wyłączniki z okienka działają też na skrypty w stronie i przetrwają aktualizację
  check(["inject.js", "content.js", "sound.js", "mobile.js", "wpadv.js", "wpfast.js", ...(rd("quality.js") ? ["quality.js"] : [])].every((f) => /getItem\("adk_stop"\)/.test(rd(f))) && spis("scriptlets").every((f) => !f.endsWith(".js") || /getItem\("adk_stop"\)/.test(rd0("scriptlets/" + f))) && /data-adk-stop/.test(rd("cosmetic.js")), "pauza strony nie zatrzymuje skryptów wtyczki (wersja 3.57)");
  check(/disableRulesetIds: zbedne/.test(rd("background.js")), "po aktualizacji wyłączony AdKick znowu blokuje (wersja 3.57)");
  // 3.41: szybkość – „wstecz” na portalach WP z pamięci, karty nie zasypiają przy dużej pamięci, film z adresu bez czekania na pustą odpowiedź
  { const r = JSON.parse(rd("rulesets/compat.json") || "[]").find((x) => x.action.type === "modifyHeaders"), h = r?.action.responseHeaders?.[0];
    check(r && h.header === "cache-control" && h.value === "no-cache" && r.condition.resourceTypes.join() === "main_frame" && r.condition.requestDomains.includes("wp.pl") && ["poczta.wp.pl", "poczta.o2.pl", "poczta.onet.pl", "konto.wp.pl"].every((d) => r.condition.excludedRequestDomains.includes(d)), "reguła „wstecz” z pamięci: brak albo obejmuje pocztę lub konto (wersja 3.41)");
    check(/e\.persisted/.test(rd("wpadv.js")) && /< 600000/.test(rd("wpadv.js")), "portale WP po „wstecz” wczytują się od nowa (wersja 3.41)");
    check(/RAM >= 16 \? 240/.test(rd("background.js")), "karty zasypiają mimo dużej pamięci i wczytują się od nowa po powrocie (wersja 3.41)");
    check(/yt-reload od razu/.test(rd("inject.js")) && /pusteOdRazu/.test(rd("inject.js")) && /\[\?&\]list=/.test(rd("inject.js")), "YouTube: film z reklamami otwarty z adresu czeka na pustą odpowiedź serwera (wersja 3.41)"); }
  return fails;
}

// Wersja do sklepu Chrome (3.50): bez funkcji spoza jednego celu, bez samoaktualizacji i zbędnych uprawnień. Zwykli strażnicy też działają –
// pomijamy tylko te, które pilnują wyciętych funkcji.
const WYCIETE = /quality\.js|sound\.js: filmy YouTube mają startować|usypianie kart|karty zasypiają|jakość zmieniana|telefon: strona mobilna bez wyboru jakości|nie wczytuje sama nowej wersji|stary proces w tle nie odświeży|za rzadko sprawdza, czy aktualizator|wstępnego wczytywania|wyłączników funkcji dodatkowych|wyłączniki funkcji dodatkowych|przeładowanie wtyczki bez zapisu chwili/;
export function runSklep(dir) {
  const w = runGuards(dir).filter((x) => !WYCIETE.test(x)), rd = (f) => { try { return fs.readFileSync(path.join(dir, f), "utf8"); } catch (_) { return ""; } }, check = (ok, co) => { if (!ok) w.push("sklep Chrome: " + co); };
  const pliki = fs.readdirSync(dir, { recursive: true }).map((f) => String(f).replace(/\\/g, "/")).filter((f) => !/^_metadata/.test(f) && fs.statSync(path.join(dir, f)).isFile()), m = JSON.parse(rd("manifest.json")), kod = pliki.filter((f) => /^[^/]+\.js$/.test(f)).map(rd).join("\n").replace(/(^|\s)\/\/ .*$/gm, "");
  check(!pliki.some((f) => ZBEDNE.includes(f) || /^bg-/.test(f)) && m.background.service_worker === "background.js", "zostały zbędne pliki");
  check(m.permissions.join() === "declarativeNetRequest,scripting,storage,activeTab,alarms" && !m.update_url, "zbędne uprawnienie: " + m.permissions);
  check(!/runtime\.reload\(|tabs\.discard|checkUpdate|sleepTabs|speculationrules"?;|quality\.js|#POZA-SKLEPEM|\bnew Function\(|[^\w.]eval\(/.test(kod), "zostały wycięte funkcje albo kod z tekstu");
  check(/const ZE_SKLEPU = true;/.test(rd("popup.js")) && !/data-feat="(ytq|ytsound|prefetch)"|id="sleep"/.test(rd("popup.html")), "okienko pokazuje wycięte funkcje");
  check(m.content_scripts.some((c) => c.js?.includes("sound.js") && c.world === "MAIN" && c.matches.join() === "*://www.youtube.com/*") && /const PELNA = false;/.test(rd("sound.js")) && !/const PELNA = true/.test(rd("sound.js")), "YouTube zostaje wyciszony po przewiniętej reklamie albo wtyczka ustawia głośność (wersja 3.56)");
  check(m.content_scripts.every((c) => [...(c.js || []), ...(c.css || [])].every((f) => pliki.includes(f))) && m.declarative_net_request.rule_resources.every((r) => pliki.includes(r.path.replace(/^\//, ""))), "manifest wskazuje brakujący plik");
  return w;
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, "$1"))) {
  const f = runGuards(process.argv[2] || "../extension");
  if (f.length) { console.log("Strażnicy regresji NIEUDANI:\n - " + f.join("\n - ")); process.exit(1); }
  console.log("Strażnicy regresji: OK");
}
