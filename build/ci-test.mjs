// Automatyczne testy wtyczki w prawdziwej przeglądarce (Chrome bez okna), uruchamiane w chmurze przy każdej budowie.
//  node ci-test.mjs gate <katalog_wtyczki> [podstawy|plynnosc|wizyta|uspiony|youtube]
//      Bez trzeciego parametru: wszystkie testy po kolei. Z parametrem: jedna część (w chmurze części idą równolegle,
//      a ci-wyniki.mjs sprawdza potem, czy razem wykonały komplet testów).
//      Bramka publikacji: wtyczka musi się wczytać, wszystkie zestawy reguł muszą być włączone, reguły regex dodane,
//      a na stronie testowej muszą być blokowane zapytania. Błąd = budowa przerwana, użytkownicy zostają przy poprzedniej wersji.
//  node ci-test.mjs compare <katalog_wtyczki> <katalog_uBOL> <plik_ze_stronami> <wynik.json>
//      Porównanie z uBlock Origin Lite na wielu stronach (zablokowane zapytania, widoczne reklamy, tekst strony, YouTube).
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const CHROME = process.env.CHROME_BIN || "google-chrome";
// ADK_BROWSER=firefox: te same testy w Firefoksie (ff-driver.mjs)
const FF = process.env.ADK_BROWSER === "firefox" ? await import("./ff-driver.mjs") : null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch(port, jezyki = "", okno = "") { // jezyki: ustawienie „Preferowane języki” przeglądarki, np. "de-DE,de"; okno: język samej przeglądarki (jak w systemie)
  port += +process.env.ADK_PORT || 0; // kilka części testów naraz na jednym komputerze: każda z innym przesunięciem portów (i własną kopią wtyczki)
  if (FF) return FF.launch(port, jezyki);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "adk-"));
  if (jezyki) { fs.mkdirSync(path.join(dir, "Default")); fs.writeFileSync(path.join(dir, "Default", "Preferences"), JSON.stringify({ intl: { accept_languages: jezyki, selected_languages: jezyki } })); }
  const p = spawn(CHROME, ["--headless=new", "--remote-debugging-port=" + port, "--user-data-dir=" + dir, "--no-first-run", "--no-default-browser-check",
    "--enable-unsafe-extension-debugging", "--mute-audio", "--autoplay-policy=no-user-gesture-required", "--no-sandbox", ...(okno ? ["--lang=" + okno] : []), "about:blank"], { stdio: "ignore", env: okno ? { ...process.env, LANGUAGE: okno.replace("-", "_") } : process.env });
  for (let i = 0; i < 200; i++) { // do 40 s: obciążona maszyna testowa nie zdążała w 10 s (22.12)
    try { const v = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); return { proc: p, ws: v.webSocketDebuggerUrl }; } catch (_) { await sleep(200); }
  }
  throw new Error("Chrome się nie uruchomił");
}
async function connect(wsUrl) {
  if (FF) return FF.connect(wsUrl);
  const ws = new WebSocket(wsUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const pend = new Map(), listeners = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { const p = pend.get(m.id); pend.delete(m.id); m.error ? p.j(new Error(JSON.stringify(m.error))) : p.r(m.result); }
    else listeners.forEach((f) => f(m));
  };
  const send = (method, params = {}, sessionId) => new Promise((r, j) => { const i = ++id; pend.set(i, { r, j }); ws.send(JSON.stringify({ id: i, method, params, sessionId })); });
  const on = (f) => { listeners.push(f); return () => listeners.splice(listeners.indexOf(f), 1); };
  return { send, on, close: () => ws.close() };
}
const evalIn = async (c, s, expression) => {
  const r = await c.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, s);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};
async function swSession(c, extId) {
  if (FF) return c.extSession();
  for (let i = 0; i < 30; i++) {
    const { targetInfos } = await c.send("Target.getTargets");
    const t = targetInfos.find((t) => t.type === "service_worker" && t.url.startsWith("chrome-extension://" + extId + "/"));
    if (t) return (await c.send("Target.attachToTarget", { targetId: t.targetId, flatten: true })).sessionId;
    await sleep(500);
  }
  return null;
}
async function openPage(c, url, settle = 4000, okno = false) { // okno: osobne okno = strona widoczna, choć obok działają inne
  const { targetId } = await c.send("Target.createTarget", { url: "about:blank", ...(okno ? { newWindow: true } : {}) });
  const { sessionId } = await c.send("Target.attachToTarget", { targetId, flatten: true });
  const st = { req: 0, blocked: 0, bytes: 0 };
  const off = c.on((m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === "Network.requestWillBeSent") st.req++;
    if (m.method === "Network.loadingFailed" && (m.params.blockedReason || /BLOCKED_BY_CLIENT/.test(m.params.errorText))) st.blocked++;
    if (m.method === "Network.loadingFinished") st.bytes += m.params.encodedDataLength || 0;
  });
  await c.send("Network.enable", {}, sessionId);
  await c.send("Page.enable", {}, sessionId);
  await c.send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  const loaded = new Promise((r) => { const o = c.on((m) => { if (m.sessionId === sessionId && m.method === "Page.loadEventFired") { o(); r(); } }); });
  const t0 = Date.now();
  try { await c.send("Page.navigate", { url }, sessionId); } catch (_) {}
  await Promise.race([loaded, sleep(okno ? 9000 : 25000)]); // przy kilku oknach naraz nie czekamy na ostatni skrypt śledzący
  st.loadMs = Date.now() - t0;
  await sleep(settle);
  return { sessionId, st, done: () => { off(); return c.send("Target.closeTarget", { targetId }).catch(() => {}); } };
}

const AD_PROBE = `(async()=>{
  const H=document.documentElement.scrollHeight;for(let y=0;y<Math.min(H,9000);y+=800){scrollTo(0,y);await new Promise(r=>setTimeout(r,300));}
  await new Promise(r=>setTimeout(r,2500));scrollTo(0,0);
  const AD=/doubleclick|googlesyndication|adservice\\.google|adnxs|smartadserver|criteo|taboola|outbrain|adform|rubiconproject|pubmatic|amazon-adsystem|teads|adocean|yieldlab|openx|casalemedia|3lift|sharethrough|adsrvr|media\\.net|\\/ads?\\//i;
  const vis=(e)=>{const r=e.getBoundingClientRect();const cs=getComputedStyle(e);return r.width>=100&&r.height>=50&&cs.visibility!=='hidden'&&cs.opacity!=='0'&&e.getClientRects().length>0};
  let ads=0;const seen=new Set();
  for(const f of document.querySelectorAll('iframe')){const s=f.src||'';if((AD.test(s)||/^(google_ads|aswift)/.test(f.id||''))&&vis(f)){ads++;seen.add(f)}}
  for(const e of document.querySelectorAll('ins.adsbygoogle,[id^="div-gpt-ad"],[id^="google_ads"],[data-google-query-id],[data-ad-slot],[data-adunit]')){if(vis(e)&&![...seen].some(s=>e.contains(s)||s.contains(e))){ads++;seen.add(e)}}
  for(const l of document.querySelectorAll('span,div,p,small')){if(l.children.length||!/^\\s*(reklama|advertisement|sponsored|anzeige)\\s*$/i.test(l.textContent)||!vis(l.parentElement||l))continue;let x=l;for(let i=0;i<4&&x;i++){x=x.parentElement;if(x&&x.innerText.length<200&&[...x.querySelectorAll('img,iframe')].some(vis)){if(![...seen].some(s=>x.contains(s)||s.contains(x))){ads++;seen.add(x)}break}}}
  return {ads, text: document.body ? document.body.innerText.length : 0}})()`;

async function loadExt(c, dir) {
  const r = await c.send("Extensions.loadUnpacked", { path: path.resolve(dir) });
  return r.id;
}

// Części jednego testu w osobnych przeglądarkach naraz (3.34: czas kompletu testów o połowę krótszy). Każda dostaje własną kopię
// wtyczki, bo przeglądarka dopisuje do jej katalogu skompilowane reguły i druga by jej nie wczytała.
const kopia = (ext) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "adk-ext-")); fs.cpSync(ext, d, { recursive: true, filter: (p) => !/[\\/]_metadata([\\/]|$)/.test(p) }); return d; };
async function ytRazem(c, dir, port) {
  const kat = [1, 2].map(() => kopia(dir));
  const w = await Promise.allSettled([0, 1, 2].map(async (g) => {
    if (!g) return ytTest(c, 0);
    const b = await launch(port + g), d = await connect(b.ws);
    try { await loadExt(d, kat[g - 1]); await sleep(5000); return await ytTest(d, g); } finally { d.close(); b.proc.kill(); }
  }));
  const zle = w.find((x) => x.status === "rejected");
  if (zle) console.log("YouTube test pominięty:", String(zle.reason?.message || zle.reason).slice(0, 160)); // brak wyników wyłapie spis kontrolny (ci-wyniki.mjs)
  return w.flatMap((x) => x.value || []);
}

async function gate(dir, part = "") {
  const only = (p) => !part || part === p;
  const { proc, ws } = await launch(9301);
  const c = await connect(ws);
  const fails = [];
  try {
    let id;
    try { id = await loadExt(c, dir); } catch (e) { fails.push("wtyczka się nie wczytała: " + e.message); }
    if (id) {
      const s = await swSession(c, id);
      if (!s) fails.push("brak service workera");
      else {
        await sleep(4000);
        const want = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")).declarative_net_request.rule_resources.filter((r) => r.enabled).map((r) => r.id);
        let info = null;
        for (let i = 0; i < 20; i++) {
          info = await evalIn(c, s, `(async()=>{const d=chrome.declarativeNetRequest;const dyn=await d.getDynamicRules();return {on:await d.getEnabledRulesets(),regex:dyn.filter(x=>x.id>=500000).length}})()`);
          if (info.regex > 0) break;
          await sleep(1000);
        }
        const missing = want.filter((x) => !info.on.includes(x));
        if (missing.length) fails.push("wyłączone zestawy reguł: " + missing.join(","));
        const hasRegex = fs.existsSync(path.join(dir, "rulesets", "regex", "index.json")) && JSON.parse(fs.readFileSync(path.join(dir, "rulesets", "regex", "index.json"), "utf8")).length;
        if (hasRegex && !info.regex) fails.push("reguły regex nie zostały dodane");
        // 3.38: strony oszustów i programy z gołego adresu IP zablokowane, sieć domowa i zwykłe strony nie
        if (!FF && fs.existsSync(path.join(dir, "rulesets", "cert.json"))) {
          const oszust = JSON.parse(fs.readFileSync(path.join(dir, "rulesets", "cert.json"), "utf8"))[0].condition.requestDomains[7];
          const w = await evalIn(c, s, `(async()=>{const d=chrome.declarativeNetRequest,o=[];for(const [u,b] of ${JSON.stringify([["https://" + oszust + "/", 1], ["https://x." + oszust + "/", 1], ["http://185.234.10.20/a/setup.exe", 1], ["http://185.234.10.20/", 0], ["http://192.168.1.1/fw/setup.exe", 0], ["http://10.0.0.5:8080/x.msi", 0], ["http://172.20.1.1/x.exe", 0], ["http://100.100.1.1/x.exe", 0], ["https://przyklad.pl/setup.exe", 0], ["https://www.allegro.pl/", 0], ["https://www.gov.pl/", 0]])}){const {matchedRules:m}=await d.testMatchOutcome({url:u,type:"main_frame",method:"get"});let z=false;for(const x of m){if(x.rulesetId==="cert")z=true;if(x.rulesetId==="_dynamic"){const r=(await d.getDynamicRules()).find(y=>y.id===x.ruleId);if(r&&r.action.type==="block")z=true}}if(z!==!!b)o.push(u)}return o})()`).catch((e) => ["test przerwany: " + e.message.slice(0, 120)]);
          console.log("ochrona przed oszustami:", w.length ? "ŹLE " + w.join(", ") : "OK");
          if (w.length) fails.push("ochrona przed oszustami: " + w.join(", "));
        }
        const obce = info.on.filter((x) => !want.includes(x)); // przeglądarka testowa jest po polsku albo angielsku: listy krajów mają stać
        if (obce.length) fails.push("włączone listy krajów bez takiego języka w przeglądarce: " + obce.join(","));
        console.log("zestawy:", info.on.length + "/" + want.length, "regex:", info.regex);
      }
      if (only("podstawy")) {
      fails.push(...(await costTest(c)));
      fails.push(...(await emptyTest(c)));
      fails.push(...(await zajetaTest(c)));
      fails.push(...(await szukanieTest(c, dir)));
      fails.push(...(await linkTest(c, await swSession(c, id))));
      fails.push(...(await tileTest(dir, 9331)));
      fails.push(...(await kartyTest(dir, 9332)));
      fails.push(...(await krajeTest(dir, 9333)));
      fails.push(...(await wylacznikTest(dir, 9334)));
      fails.push(...(await prefetchTest(c, await swSession(c, id))));
      fails.push(...(await pickTest(c, id)));
      fails.push(...(await langTest(c, id, dir)));
      // strony testowe: przynajmniej jedna musi mieć zablokowane zapytania (gdy któraś jest osiągalna)
      let reachable = 0, blocked = 0;
      for (const u of ["https://www.onet.pl/", "https://www.interia.pl/", "https://www.cnn.com/"]) {
        const p = await openPage(c, u, 3000);
        console.log(u, JSON.stringify(p.st));
        if (p.st.req > 10) reachable++;
        blocked += p.st.blocked;
        await p.done();
      }
      if (reachable && !blocked) fails.push("na stronach testowych nic nie zostało zablokowane");
      }
      // YouTube: błędy przypisane wtyczce + przewijanie filmu (po przewinięciu film ma grać dalej)
      if (only("youtube")) fails.push(...(await ytRazem(c, dir, 9310)));
      // płynność przewijania stron: wtyczka nie może sama blokować strony
      if (only("plynnosc")) await wsteczTest(c);
      if (only("plynnosc")) for (const u of ["https://www.wp.pl/", "https://www.onet.pl/", "https://www.dobreprogramy.pl/ktos-chce-wylaczyc-polski-internet-ujawniamy-kulisy-atakow,7346633505184224a", "https://www.interia.pl/"]) {
        try {
          const r = await scrollTest(c, u);
          console.log("płynność", u, JSON.stringify(r));
          // po przewinięciu nic nie może zasłaniać strony (okna zgód WP pojawiały się dopiero po przewinięciu – wersja 3.7.1)
          if (r.overlay) fails.push(`${u}: po przewinięciu stronę zasłania okno: "${r.overlay}"`);
          if (r.extMax > 250) fails.push(`${u}: skrypt wtyczki blokował stronę ${r.extMax} ms`);
          if (r.extProfMs > 1500) fails.push(`${u}: skrypty wtyczki zajęły ${r.extProfMs} ms CPU w 12 s przewijania (${r.extTop.slice(0, 2).join(", ")})`);
        } catch (e) { console.log("płynność pominięta", u, e.message); }
      }
    }
    if (id) for (const slow of [false, true]) {
      if (!only(slow ? "uspiony" : "wizyta")) continue;
      try { fails.push(...(await firstVisit(dir, FIRST_SITES, slow, slow ? 9342 : 9341))); } catch (e) { if (/firstVisit/.test(e.message)) fails.push(e.message); else console.log("pierwsza wizyta pominięta:", e.message); }
    }
    // znane, raz naprawione problemy nie mogą wrócić
    const { runGuards } = await import("./guards.mjs");
    const g = runGuards(dir);
    console.log("Strażnicy regresji:", g.length ? "NIEUDANI" : "OK");
    fails.push(...g);
  } finally { c.close(); proc.kill(); }
  if (fails.length) { console.log("::error::Testy wtyczki NIEUDANE: " + fails.join(" | ")); process.exit(1); }
  console.log("Testy wtyczki: OK");
}

// node ci-test.mjs koszt <katalog>: sam test kosztu
async function koszt(dir) { // JEZYKI="de,fr": z listami krajów
  const { proc, ws } = await launch(+process.env.PORT || 9302, process.env.JEZYKI), c = await connect(ws);
  try { await loadExt(c, dir); await sleep(3000); const f = [...(await costTest(c)), ...(await emptyTest(c)), ...(await zajetaTest(c)), ...(await szukanieTest(c, dir))]; console.log(f.length ? f.join(" | ") : "OK"); } finally { c.close(); proc.kill(); }
}

// YouTube w bramce: (1) żaden błąd w konsoli nie może pochodzić z plików wtyczki (wersja 3.7: "Blocked script
// execution" przypisany wtyczce przez owinięty appendChild), (2) film przewinięty w 3 miejsca ma grać dalej,
// a nie stać na pauzie. Gdy w danym środowisku YouTube w ogóle nie odtwarza filmów – część (2) jest pomijana.
// głośność i wyciszanie na podstawionym odtwarzaczu (bez prawdziwego filmu)
async function ytGlos(c, zeSklepu = false) { // wersja ze sklepu Chrome tylko cofa wyciszenie: głośności nie rusza, a Twoje wyciszenie zostaje na następne filmy
  const fails = [];
  // 3.56: portale WP – film uruchomiony przez stronę zostaje z dźwiękiem, reklama w odtwarzaczu jest przewijana po cichu, a po niej dźwięk wraca
  try {
    const p = await openPage(c, "https://www.wp.pl/robots.txt", 1500);
    const r = await evalIn(c, p.sessionId, `(async()=>{const w=(ms)=>new Promise(r=>setTimeout(r,ms));
      const n=8000*20,b=new DataView(new ArrayBuffer(44+n)),t=(o,s)=>[...s].forEach((x,i)=>b.setUint8(o+i,x.charCodeAt(0)));t(0,'RIFF');b.setUint32(4,36+n,true);t(8,'WAVEfmt ');b.setUint32(16,16,true);b.setUint16(20,1,true);b.setUint16(22,1,true);b.setUint32(24,8000,true);b.setUint32(28,8000,true);b.setUint16(32,1,true);b.setUint16(34,8,true);t(36,'data');b.setUint32(40,n,true);for(let i=44;i<44+n;i++)b.setUint8(i,128);
      const d=document.createElement('div');d.className='wp-player';d.innerHTML='<video loop style="width:300px;height:200px"></video><span></span>';document.body.append(d);const v=d.firstChild,s=d.lastChild;
      v.src=URL.createObjectURL(new Blob([b.buffer],{type:'audio/wav'}));await v.play();await w(300);const o=[+v.muted];
      s.textContent='Reklama do 15 sek.';await w(1000);o.push(+v.muted);s.textContent='00:03 / 01:20';await w(1000);o.push(+v.muted,v.playbackRate);return o.join()})()`);
    console.log("portale WP, dźwięk filmów:", r === "0,1,0,1" ? "OK" : "ŹLE", r);
    if (r !== "0,1,0,1") fails.push("portale WP: film bez dźwięku: " + r + " zamiast 0,1,0,1");
    await p.done();
  } catch (e) { fails.push("portale WP, dźwięk filmów: " + e.message.slice(0, 160)); }
  // (0c) 3.28: suwak głośności Shorts leży poza odtwarzaczem – zmiana w trakcie grania zostaje (także przy długim przeciąganiu
  // i w następnej rolce), a zwykły film znów startuje na 100%
  if (!zeSklepu) try {
    const { targetId } = await c.send("Target.createTarget", { url: "about:blank" });
    const { sessionId: s } = await c.send("Target.attachToTarget", { targetId, flatten: true });
    await c.send("Page.enable", {}, s);
    await c.send("Page.navigate", { url: "https://www.youtube.com/robots.txt" }, s);
    await sleep(2000);
    const r = await evalIn(c, s, `(async()=>{const w=(ms)=>new Promise(r=>setTimeout(r,ms));history.replaceState(null,'','/shorts/adkick00001');
      const b=document.createElement('div');b.innerHTML='<div id="shorts-player" class="html5-video-player"><video></video></div><ytd-shorts-player-controls><volume-controls><input type="range"></volume-controls></ytd-shorts-player-controls>';document.body.append(b);
      const p=b.firstChild,v=p.firstChild,i=b.querySelector('input');let vol=40,m=false,id='adkick00001';Object.defineProperty(v,'paused',{get:()=>false});
      const ev=(n)=>v.dispatchEvent(new Event(n)),set=(x)=>{vol=x;ev('volumechange')},pt=(n)=>i.dispatchEvent(new PointerEvent(n,{bubbles:true,composed:true}));
      Object.assign(p,{isMuted:()=>m,mute:()=>{m=true;ev('volumechange')},unMute:()=>{m=false;ev('volumechange')},getVolume:()=>vol,setVolume:set,getVideoData:()=>({video_id:id})});
      const out=[];ev('play');out.push(vol);await w(1700);pt('pointerdown');set(30);await w(1800);set(45);out.push(vol);pt('pointerup');await w(1700);set(45);ev('playing');out.push(vol);
      id='adkick00002';ev('play');out.push(vol);history.replaceState(null,'','/watch?v=adkick00003');id='adkick00003';p.id='movie_player';ev('play');out.push(vol);return out.join()})()`);
    console.log("YouTube głośność Shorts:", r === "100,45,45,45,100" ? "OK" : "ŹLE", r);
    if (r !== "100,45,45,45,100") fails.push("YouTube: głośność ustawiona suwakiem Shorts nie zostaje: " + r);
    await c.send("Target.closeTarget", { targetId });
  } catch (e) { fails.push("YouTube głośność Shorts: " + e.message.slice(0, 160)); }
  // (0d) 3.37: film sam się nie wycisza. 1: ponowne wczytanie filmu tuż po starcie to nie blokada dźwięku; 2: prawdziwa blokada przeglądarki
  // (tylko Chrome) – gra po cichu do pierwszego kliknięcia; 3: po kliknięciu wraca dźwięk; 4: kliknięcie w odtwarzacz to nie decyzja o
  // wyciszeniu; 5: przycisk głośnika – tak; 6: następny film znów z dźwiękiem
  try {
    const p = await openPage(c, "https://www.youtube.com/robots.txt", 500);
    const r = await evalIn(c, p.sessionId, `(async()=>{const w=(ms)=>new Promise(r=>setTimeout(r,ms));history.replaceState(null,'','/watch?v=adkick00001');
      const b=document.createElement('div');b.innerHTML='<div id="movie_player" class="html5-video-player"><video></video><button class="ytp-next-button">n</button><button class="ytp-mute-button">m</button></div>';document.body.append(b);
      const p=b.firstChild,f=p.firstChild;let vol=${zeSklepu ? 40 : 100},m=true,id='adkick00001',stoi=false,rs=4;Object.defineProperty(f,'paused',{get:()=>stoi});Object.defineProperty(f,'readyState',{get:()=>rs});Object.defineProperty(f,'muted',{get:()=>m,set:(x)=>{m=x}});
      const ev=(n)=>f.dispatchEvent(new Event(n)),klik=(e)=>{for(const n of ['pointerdown','pointerup'])e.dispatchEvent(new PointerEvent(n,{bubbles:true,composed:true}))};
      Object.assign(p,{isMuted:()=>m,mute:()=>{m=true;ev('volumechange')},unMute:()=>{m=false;ev('volumechange')},getVolume:()=>vol,setVolume:(x)=>{vol=x;ev('volumechange')},playVideo:()=>{stoi=false},getVideoData:()=>({video_id:id})});
      const out=[];ev('play');await w(100);stoi=true;rs=0;ev('loadstart');await w(600);out.push(+m);stoi=false;rs=4;ev('playing');await w(1200);
      id='adkick00002';m=true;ev('play');await w(50);stoi=true;await w(500);out.push(+m);stoi=false;klik(document.body);await w(50);out.push(+m);await w(1600);
      id='adkick00003';klik(p.querySelector('.ytp-next-button'));await w(100);m=true;ev('volumechange');await w(50);out.push(+m);await w(1600);
      klik(p.querySelector('.ytp-mute-button'));m=true;ev('volumechange');await w(100);ev('playing');out.push(+m);await w(1600);id='adkick00004';ev('play');out.push(+m);${zeSklepu ? "out.push(' '+vol);" : ""}return out.join('')})()`);
    const dobrze = zeSklepu ? r === "010011 40" : FF ? /^0.0010$/.test(r) : r === "010010";
    console.log("YouTube nie wycisza sam:", dobrze ? "OK" : "ŹLE", r);
    if (!dobrze) fails.push("YouTube: film sam się wycisza albo ignoruje Twoje wyciszenie: " + r + " zamiast " + (zeSklepu ? "010011 40" : "010010"));
    await p.done();
  } catch (e) { fails.push("YouTube nie wycisza sam: " + e.message.slice(0, 160)); }
  return fails;
}
async function ytTest(c, grupa = -1) { // grupa 0–2: jedna trzecia testów (ytRazem), -1: wszystkie
  const fails = [];
  const moja = (g) => grupa < 0 || grupa === g;
  await c.send("Network.setCookie", { name: "SOCS", value: "CAI", domain: ".youtube.com", path: "/", secure: true }).catch(() => {});
  // (0) 3.18: zapisana jakość wg prawdziwej prędkości łącza i innych grających okien
  if (moja(0)) try {
    const p = await openPage(c, "https://www.youtube.com/", 1500);
    const bad = [];
    await evalIn(c, p.sessionId, "(async()=>{for(let i=0;i<30&&!localStorage.ytx_hw;i++)await new Promise(r=>setTimeout(r,100))})()");
    // 3.32: ekran Full HD – najwyżej 1440p; 3.42: 4 = 4K na mocnym komputerze ze zmierzonym łączem, na innych 1440p; Shorts najwyżej Full HD
    for (const [name, mbit, other, want, scr = 1080, url = "/watch?v=x"] of [["ekran 4K, nieznane łącze", 0, 0, 2160, 2000], ["ekran 4K, 100 Mb/s", 100, 0, 2160, 2000], ["nieznane łącze", 0, 0, 1440], ["300 Mb/s", 300, 0, 4], ["100 Mb/s", 100, 0, 4], ["15 Mb/s", 15, 0, 1080], ["100 Mb/s i dwa inne okna 4K", 100, 35, 1440], ["Shorts 300 Mb/s", 300, 0, 1080, 1080, "/shorts/x"], ["Shorts 15 Mb/s", 15, 0, 720, 1080, "/shorts/x"]]) {
      const got = await evalIn(c, p.sessionId, `(()=>{const L=localStorage;for(const k of ['yt-player-quality','yt-player-bandwidth','ytx_cpu','ytx_link','ytx_act'])L.removeItem(k);
        ${mbit ? `L.setItem('ytx_link',JSON.stringify(Array(6).fill([Date.now(),${mbit}])));` : ""}${other ? `L.setItem('ytx_act',JSON.stringify({a:[Date.now(),${other}],b:[Date.now(),${other}]}));` : ""}
        for(const k of ['width','height'])Object.defineProperty(screen,k,{get:()=>k==='width'?${Math.round(scr * 16 / 9)}:${scr},configurable:true});
        document.dispatchEvent(new CustomEvent('yt-navigate-start',{detail:{url:'${url}'}}));const q=JSON.parse(JSON.parse(L.getItem('yt-player-quality')).data).quality,h=JSON.parse(L.ytx_hw||'{}');L.removeItem('ytx_link');L.removeItem('ytx_act');return {q,weak:L.ytx_tier==='weak',mocny:!!window[Symbol.for('ytx.quality')]?.mocny?.(),hw:[...(h.vp9||[]),...(h.av1||[])].includes(2160)}})()`);
      // bez dekodera 4K w karcie: przy dwóch innych oknach Full HD
      // 3.20: słabszy komputer bez dekodera 4K zawsze Full HD
      const chce = want === 4 ? (got.mocny ? 2160 : 1440) : want;
      if (got.q !== (!got.hw && (other || got.weak) ? Math.min(1080, chce) : chce)) bad.push(`${name}: ${got.q} zamiast ${chce}`);
    }
    await p.done();
    console.log("YouTube jakość:", bad.length ? bad.join(", ") : "OK (9/9)");
    if (bad.length) fails.push("YouTube: zła jakość – " + bad.join(", "));
  } catch (e) { console.log("YouTube jakość: pominięte", e.message.slice(0, 100)); }
  // (0b) udawany odtwarzacz na stronie YouTube (nie zależy od tego, czy Google wpuści maszynę testową). 3.18: jedna jakość na cały
  // film, ustawiona na sztywno; po zatrzymaniu najwyżej w dół, NIGDY z powrotem w górę (skakało HD ↔ 4K); Twój wybór zostaje.
  const L4 = ["hd2160", "hd1440", "hd1080", "hd720"];
  const UDAWANE = [["1440p", L4.slice(1), {}, "hd1440"], ["4K", L4, {}, "hd2160"], ["4K słaby komputer z dekoderem 4K", L4, { cores: 4 }, "hd2160"], ["4K słaby komputer bez dekodera 4K", L4, { cores: 4, nohw: 1 }, "hd1080"], ["zgłasza 480p", L4, { q: "medium" }, "hd2160"], ["film bez HD", ["large", "medium"], { q: "medium" }, "large"], ["4K na łączu 15 Mb/s", L4, { mbit: 15 }, "hd1080"],
    ["4K lekko gubi klatki", L4, { drop: 0.1, ms: 42000 }, "hd2160"], ["4K mocno gubi klatki", L4, { drop: 0.3, ms: 42000 }, "hd2160 hd1440 hd1080"], ["zatrzymanie w trakcie", L4, { stall: 1, ms: 30000 }, "hd2160 hd1080"], ["YouTube zmienia sam", L4, { drift: 1, ms: 25000 }, "hd2160 hd2160 hd2160"], ["wybór w menu", L4, { drift: 1, menu: 1, ms: 12000 }, "hd2160"],
    ["4K na ekranie Full HD, łącze nieznane", L4, { fhd: 1 }, "hd1440"], ["4K na ekranie Full HD, 300 Mb/s", L4, { fhd: 1, mbit: 300 }, "hd1440"],
    ["mocny komputer: 4K na ekranie Full HD", L4, { fhd: 1, ram: 32, mbit: 300 }, "hd2160"], ["mocny komputer: nieznane łącze na ekranie Full HD", L4, { fhd: 1, ram: 32 }, "hd1440"], ["mocny komputer: 40 Mb/s na ekranie Full HD", L4, { fhd: 1, ram: 32, mbit: 40 }, "hd1440"], ["dużo pamięci bez dekodera 4K", L4, { fhd: 1, ram: 32, cores: 8, nohw: 1 }, "hd1080"], ["Shorts 4K", L4, { shorts: 1 }, "hd1080"], ["Shorts na łączu 15 Mb/s", L4, { shorts: 1, mbit: 15 }, "hd720"]].slice(process.env.YT_SZYBKO ? -1 : 0); // YT_SZYBKO: tylko lokalne próby
  // podział na trzy przeglądarki tak, by skończyły mniej więcej razem (najdłuższe najpierw; pierwsza ma jeszcze ~45 s innych testów)
  const ile = (x) => (x[2].ms || 1500) + (x[2].stall ? 7000 : 0) + 4000, czas = [45000, 0, 0], grupy = new Map();
  for (const x of UDAWANE.slice().sort((a, b) => ile(b) - ile(a))) { const g = czas.indexOf(Math.min(...czas)); grupy.set(x[0], g); czas[g] += ile(x); }
  for (const [name, levels, o, want] of UDAWANE.filter((x) => moja(grupy.get(x[0])))) {
    try {
      const { targetId } = await c.send("Target.createTarget", { url: "about:blank" });
      const { sessionId: s } = await c.send("Target.attachToTarget", { targetId, flatten: true });
      await c.send("Page.enable", {}, s);
      await c.send("Page.addScriptToEvaluateOnNewDocument", { source: `try{for(const k of ['ytx_hw','ytx_lite','ytx_codec','ytx_link','ytx_act','ytx_cpu','ytx_tier'])localStorage.removeItem(k);${o.mbit ? `localStorage.setItem('ytx_link',JSON.stringify(Array(3).fill([Date.now(),${o.mbit}])))` : ""}}catch(_){}
        Object.defineProperty(Navigator.prototype,'hardwareConcurrency',{get:()=>${o.cores || 16},configurable:true});Object.defineProperty(Navigator.prototype,'deviceMemory',{get:()=>${o.ram || 8},configurable:true});
        Object.defineProperty(Screen.prototype,'width',{get:()=>${o.fhd ? 1920 : 3560},configurable:true});Object.defineProperty(Screen.prototype,'height',{get:()=>${o.fhd ? 1080 : 2000},configurable:true});
        if(navigator.mediaCapabilities)MediaCapabilities.prototype.decodingInfo=async(x)=>({supported:true,smooth:true,powerEfficient:${o.nohw ? "/avc1/" : "!/av01/"}.test(x.video.contentType)});` }, s);
      await c.send("Page.navigate", { url: "https://www.youtube.com/robots.txt" }, s);
      await sleep(2500);
      const r = await evalIn(c, s, `(async()=>{const w=(ms)=>new Promise(r=>setTimeout(r,ms));history.replaceState(null,'','${o.shorts ? "/shorts/adkick00000" : "/watch?v=adkick00000"}');
        const b=document.body,p=document.createElement('div');p.id='${o.shorts ? "shorts-player" : "movie_player"}';p.innerHTML='<video></video><div class="ytp-quality-menu"><i>720p</i></div>';b.append(p);const v=p.querySelector('video');
        let q='${o.q || "hd1080"}',n=0,st=1;const log=[],lv=${JSON.stringify(levels)};for(const[k,x]of Object.entries({paused:false,readyState:4,currentTime:30,played:{length:1},buffered:{length:0}}))Object.defineProperty(v,k,{get:()=>x});
        v.getVideoPlaybackQuality=()=>{n=Math.round(performance.now()*.06);return {totalVideoFrames:n,droppedVideoFrames:Math.round(n*${o.drop || 0})}};
        Object.assign(p,{getPlayerState:()=>st,getPlaybackQuality:()=>q,getVideoData:()=>({video_id:'adkick00000'}),getAvailableQualityLevels:()=>[...lv,'auto'],getStatsForNerds:()=>({codecs:'vp09'}),getPlayerResponse:()=>({streamingData:{adaptiveFormats:[]}}),loadVideoById(){log.push('PRZELADOWANIE')},setPlaybackQualityRange:(a,b)=>{log.push(a===b?a:a+'-'+b);q=a}});
        const ev=(n)=>v.dispatchEvent(new Event(n));ev('loadstart');await w(150);ev('playing');await w(1000);
        ${o.stall ? "st=3;await w(7000);st=1;ev('playing');" : ""}${o.menu ? "p.querySelector('.ytp-quality-menu i').click();" : ""}
        const iv=${o.drift ? "setInterval(()=>{q='hd720'},7000)" : "0"};await w(${o.ms || 1500});clearInterval(iv);
        const F=(quality,mimeType,qualityLabel)=>({quality,mimeType,qualityLabel}),sd=window[Symbol.for('ytx.quality')].filter({adaptiveFormats:[F('hd2160','vp09.00','2160p'),F('hd2160','av01.0.12M.08','2160p'),F('hd1440','av01.0.12M.08','1440p'),F('hd2160','av01.0.13M.10','2160p HDR')]}),
          // 4K tylko w VP9, karta dekoduje H.264: 1080p w VP9 musi zostać (inaczej w menu "Automatyczna")
          sd2=window[Symbol.for('ytx.quality')].filter({adaptiveFormats:[F('hd2160','vp09.00','2160p'),F('hd1080','avc1.64','1080p'),F('hd1080','vp09.00','1080p')]});
        return {log:log.join(' '),lite:+(document.documentElement.getAttribute('data-adk-lite')||0),fmt:sd.adaptiveFormats.map(f=>f.qualityLabel+' '+f.mimeType.slice(0,4)).join(),drabina:sd2.adaptiveFormats.some(f=>f.quality==='hd1080'&&/vp09/.test(f.mimeType))}})()`);
      const ok = r.log === want && r.lite === (o.drop ? 3 : o.cores ? 1 : 0) && r.drabina && r.fmt === (o.nohw ? "2160p vp09,2160p av01,1440p av01,2160p HDR av01" : "2160p vp09,1440p av01,2160p HDR av01");
      console.log("YouTube jakość", name + ":", ok ? "OK" : "ŹLE", JSON.stringify(r));
      if (!ok) fails.push("YouTube: zła jakość: " + name + " " + JSON.stringify(r));
      await c.send("Target.closeTarget", { targetId });
    } catch (e) { fails.push("YouTube jakość " + name + ": " + e.message.slice(0, 160)); }
  }
  if (!moja(0)) return fails; // dalej: głośność, telefon i prawdziwy film – tylko w pierwszej przeglądarce
  fails.push(...(await ytGlos(c)));
  // (0d) 3.31: telefon (m.youtube.com) – Full HD zamiast 360p, dźwięk, zamykanie okna "Obejrzyj w aplikacji" i niczego więcej
  try {
    const { targetId } = await c.send("Target.createTarget", { url: "about:blank" });
    const { sessionId: s } = await c.send("Target.attachToTarget", { targetId, flatten: true });
    await c.send("Page.enable", {}, s);
    await c.send("Page.navigate", { url: "https://m.youtube.com/robots.txt" }, s);
    await sleep(2000);
    const r = await evalIn(c, s, `(async()=>{const w=(ms)=>new Promise(r=>setTimeout(r,ms));for(const k of ['ytx_link','ytx_act','ytx_cpu'])localStorage.removeItem(k);history.replaceState(null,'','/watch?v=adkick00009');
      const p=document.createElement('div');p.id='movie_player';p.className='html5-video-player';p.innerHTML='<video></video>';document.body.append(p);const v=p.firstChild;let q='medium',m=true,vol=100;const log=[];
      const cv=document.createElement('canvas');cv.width=cv.height=32;const cx=cv.getContext('2d');setInterval(()=>{cx.fillStyle='#'+Math.random().toString(16).slice(2,8);cx.fillRect(0,0,32,32)},50); // prawdziwy obraz: mobile.js działa w osobnym świecie i nie widzi podmienionych właściwości
      const ev=(n)=>v.dispatchEvent(new Event(n));
      Object.assign(p,{getPlayerState:()=>v.paused?2:1,getPlaybackQuality:()=>q,getVideoData:()=>({video_id:'adkick00009'}),getAvailableQualityLevels:()=>['hd2160','hd1440','hd1080','hd720','medium','auto'],getPlayerResponse:()=>({streamingData:{adaptiveFormats:[]}}),setPlaybackQualityRange:(a)=>{log.push(a);q=a},isMuted:()=>m,unMute:()=>{m=false},mute:()=>{m=true},getVolume:()=>vol,setVolume:(x)=>{vol=x},playVideo:()=>v.play()});
      v.muted=true;v.srcObject=cv.captureStream(20);await v.play();await w(1700); // zdarzenia wysyła prawdziwy film
      const okno=(id,h)=>{const d=document.createElement('div');d.id=id;d.setAttribute('role','dialog');d.style.cssText='position:fixed;left:20px;top:80px;width:320px;height:400px';d.innerHTML=h;d.addEventListener('click',(e)=>{if(e.target.closest('.x'))d.remove();if(e.target.closest('.app'))window.__app=1});document.body.append(d)};
      v.pause(); // YouTube zatrzymuje film pod oknem
      okno('a','<button class="x" aria-label="Zamknij">x</button><p>Doświadcz pełni wrażeń</p><button class="app">Obejrzyj w aplikacji YouTube</button>');await w(1300);const wznowiony=!v.paused;
      okno('b','<button class="x"><svg width="20" height="20"></svg></button><p>Get more</p><a class="app" href="intent://x">Open</a>');
      okno('c','<button class="x" aria-label="Zamknij">x</button><p>Zaloguj się, aby dodać komentarz</p><button>Zaloguj</button>');okno('d','<button class="x" aria-label="Close">x</button><p>Obejrzyj w aplikacji YouTube</p><textarea></textarea>');await w(1300);
      const jest=(x)=>+!!document.getElementById(x);return [log.join('+'),m?'cicho':'dzwiek',wznowiony?'wznowiony':'stoi','okna:'+['a','b','c','d'].map(jest).join(''),window.__app?'OTWARTO APLIKACJE':'ok'].join(' ')})()`);
    const want = "hd1080 dzwiek wznowiony okna:0011 ok";
    console.log("YouTube telefon:", r === want ? "OK" : "ŹLE", r);
    if (r !== want) fails.push("YouTube na telefonie: " + r + " zamiast " + want);
    await c.send("Target.closeTarget", { targetId });
  } catch (e) { fails.push("YouTube telefon: " + e.message.slice(0, 160)); }
  // okna z udawanym filmem już zamknięte – nie liczą się jako grające
  try { const p = await openPage(c, "https://www.youtube.com/robots.txt", 500); await evalIn(c, p.sessionId, "['ytx_act','ytx_cpu','ytx_lite','ytx_codec','ytx_link'].forEach(k=>localStorage.removeItem(k))"); await p.done(); } catch (_) {}
  // ten sam film dwa razy: pierwsze wejście może przeładować stronę (zapis odmowy w oknie zgody YouTube)
  for (const vid of ["dQw4w9WgXcQ", "dQw4w9WgXcQ", "jNQXAC9IVRw"]) {
    const { targetId } = await c.send("Target.createTarget", { url: "about:blank" });
    const { sessionId: s } = await c.send("Target.attachToTarget", { targetId, flatten: true });
    const errs = [];
    const fromExt = (st) => (st?.callFrames || []).some((f) => /^(chrome|moz)-extension:/.test(f.url));
    const off = c.on((m) => {
      if (m.sessionId !== s) return;
      if (m.method === "Log.entryAdded" && m.params.entry.level === "error" && (fromExt(m.params.entry.stackTrace) || /^(chrome|moz)-extension:/.test(m.params.entry.url || ""))) errs.push(m.params.entry.text.slice(0, 120));
      if (m.method === "Runtime.exceptionThrown" && (fromExt(m.params.exceptionDetails.stackTrace) || /^chrome-extension:/.test(m.params.exceptionDetails.url || ""))) errs.push((m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text).slice(0, 120));
    });
    try {
      await c.send("Log.enable", {}, s); await c.send("Runtime.enable", {}, s); await c.send("Page.enable", {}, s);
      await c.send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false }, s);
      await c.send("Page.navigate", { url: "https://www.youtube.com/watch?v=" + vid }, s).catch(() => {});
      let played = false;
      for (let i = 0; i < 80 && !played; i++) {
        await sleep(250);
        played = await evalIn(c, s, `(()=>{const v=document.querySelector('#movie_player video');return !!(v&&v.currentTime>0.5&&!/ad-showing/.test(document.getElementById('movie_player').className))})()`).catch(() => false);
      }
      if (played) { // najwyższa jakość naprawdę w odtwarzaczu
        await sleep(4000);
        const q = await evalIn(c, s, "(()=>{const p=document.getElementById('movie_player'),v=p.querySelector('video');return {h:v.videoHeight,q:p.getPlaybackQuality(),max:(p.getAvailableQualityLevels()||[])[0],kodek:(p.getStatsForNerds?.()||{}).codecs,net:localStorage.ytx_net,cpu:localStorage.ytx_cpu}})()");
        console.log("YouTube obraz:", JSON.stringify(q));
        // na wolnej maszynie testowej wolno niżej, ale nie poniżej Full HD
        if (/^(hd1080|hd1440|hd2160|highres)$/.test(q.max) && !/^(hd1080|hd1440|hd2160|highres)$/.test(q.q)) fails.push("YouTube: film gra w " + q.q + " zamiast " + q.max);
      }
      console.log("YouTube", vid, "odtwarza:", played, played ? "" : await evalIn(c, s, "(()=>{const p=document.getElementById('movie_player'),v=p&&p.querySelector('video');return location.href.slice(0,90)+' | '+document.title.slice(0,50)+' | '+(v?'rs'+v.readyState+' t'+v.currentTime+' paused '+v.paused+' err '+(v.error?v.error.code:0)+' st'+(p.getPlayerState?p.getPlayerState():'?'):'brak odtwarzacza')+' | '+(document.querySelector('.ytp-error-content,#reason')?.innerText||document.body.innerText).replace(/\\s+/g,' ').slice(0,160)})()").catch((e) => e.message.slice(0, 80)));
      if (played) {
        const res = await evalIn(c, s, `(async()=>{const w=(ms)=>new Promise(r=>setTimeout(r,ms));const p=document.getElementById('movie_player'),v=p.querySelector('video');const d=p.getDuration();const out=[];
          const L=window.__adkSeekLog=[];const T0=performance.now();const op=HTMLMediaElement.prototype.pause;HTMLMediaElement.prototype.pause=function(){L.push(Math.round(performance.now()-T0)+' pause() '+(new Error().stack||'').split('\\n').slice(2,16).map(x=>x.trim().replace(/https:[^ ]*\\/(\\w+\\.js)/,'$1')).join(' < '));return op.apply(this,arguments)};
          const yp=document.querySelector('ytd-player');if(yp&&yp.pause){const o=yp.pause;yp.pause=function(){L.push('YTD.pause() '+(new Error().stack||'').split('\\n').slice(2,10).map(x=>x.trim().replace(/https:[^ ]*\\/(m=[\\w,]+|\\w+\\.js)/,'$1')).join(' < '));return o.apply(this,arguments)}}
          for(const ev of ['pause','play','seeking','seeked','playing','waiting'])v.addEventListener(ev,()=>L.push(Math.round(performance.now()-T0)+' '+ev+' rs'+v.readyState+' st'+p.getPlayerState()+' hid'+document.hidden));
          for(const f of [0.25,0.6,0.4]){p.seekTo(Math.floor(d*f),true);const t0=performance.now();let ok=false;
            for(let i=0;i<75;i++){await w(200);if(!v.paused&&v.readyState>=3&&p.getPlayerState()===1){ok=true;break}}
            out.push({f,ok,ms:Math.round(performance.now()-t0),st:p.getPlayerState(),paused:v.paused});await w(1200)}
          return {out,log:[...new Set(L.map(x=>x.replace(/^\\d+ /,'')))].slice(0,12),marks:performance.getEntriesByType('mark').filter(m=>/heal|reload|variant/.test(m.name)).map(m=>m.name)}})()`);
        if (process.env.YT_DEBUG) console.log(JSON.stringify(res, null, 1));
        res.marks.length && console.log("YouTube samonaprawa:", res.marks.join(", "));
        console.log("YouTube przewijanie", JSON.stringify(res.out));
        const stuck = res.out.filter((r) => !r.ok && r.paused && r.st === 2);
        if (stuck.length) fails.push(`YouTube: film zatrzymany po przewinięciu (${stuck.length}/3)`);
      }
      await sleep(1000);
      if (errs.length) fails.push("YouTube: błędy w konsoli pochodzące z wtyczki: " + [...new Set(errs)].slice(0, 3).join(" | "));
      if (played) break;
    } catch (e) {
      if (!/navigated|closed|Execution context/.test(e.message)) throw e;
      console.log("YouTube: strona przeładowana w trakcie testu – ponawiam");
    } finally { off(); await c.send("Target.closeTarget", { targetId }).catch(() => {}); }
  }
  return fails;
}

// Ręczne ukrywanie elementu (picker.js): strona z lokalnego serwera, prawdziwe ruchy myszą i klawisze.
// Sprawdza: wybór → ukrycie, sąsiednie elementy zostają, działa po odświeżeniu (także przy innych losowych klasach), cofnięcie.
// 3.32: ile procesora zabiera sama wtyczka na dużej stronie (18 tys. elementów, przychodzi w kawałkach, potem się zmienia).
// Wersja 3.31 zużywała tu kilka razy więcej niż trzeba, a testy na portalach tego nie wychwyciły. Wynik podajemy jako krotność
// prostego przejścia po wszystkich elementach na tej samej maszynie, więc nie zależy od jej szybkości.
// Przy okazji: etykieta "Reklama" z banerem w HTML, dodanym później i z napisem wstawionym później ma zniknąć, artykuł zostać.
async function costTest(c, opis = "") {
  const fails = [];
  const ad = (id, t) => `<div id="${id}" style="width:320px"><div><span>${t}</span></div><canvas width="320" height="250" style="display:block"></canvas></div>`;
  const srv = http.createServer(async (q, r) => {
    r.setHeader("content-type", "text/html; charset=utf-8");
    if (q.url !== "/koszt") { r.end("<!doctype html>"); return; }
    r.write(`<!doctype html><title>koszt</title><h1>Artykuł</h1><div style="width:900px">${ad("a1", "Reklama")}`);
    for (let k = 0; k < 30; k++) { let t = ""; for (let i = 0; i < 100; i++) t += `<div class="w${i % 40} k${k}"><p class="t"><a href="#${i}">Odnośnik ${i}</a> tekst <b>${k}</b></p><span class="s${i % 9}"><i>x</i></span></div>\n`; r.write(t); await sleep(25); }
    r.end("</div>");
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const { targetId } = await c.send("Target.createTarget", { url: "about:blank" });
    const { sessionId: s } = await c.send("Target.attachToTarget", { targetId, flatten: true });
    await c.send("Page.enable", {}, s); await c.send("Profiler.enable", {}, s); await c.send("Profiler.setSamplingInterval", { interval: 200 }, s);
    const url = "http://127.0.0.1:" + srv.address().port + "/koszt", wyn = [];
    let el = null;
    for (let k = 0; k < 3; k++) {
      await c.send("Profiler.start", {}, s);
      await c.send("Page.navigate", { url }, s);
      await sleep(4500);
      el = await evalIn(c, s, `(async()=>{const w=ms=>new Promise(r=>setTimeout(r,ms)),b=document.querySelector('h1').nextElementSibling;
        for(let i=0;i<60;i++){const d=document.createElement('div');d.className='n'+i%7;d.innerHTML='<p class="t"><a href="#">nowy</a> <b>'+i+'</b></p>';b.append(d);b.children[i+1].classList.toggle('on');await w(25)}
        b.insertAdjacentHTML('afterbegin',${JSON.stringify(ad("a2", "REKLAMA"))});b.insertAdjacentHTML('afterbegin',${JSON.stringify(ad("a3", ""))});await w(200);document.querySelector('#a3 span').append('Reklama');await w(1500);
        const v=(i)=>{const e=document.querySelector(i);return !!e&&e.getClientRects().length>0};return{n:document.getElementsByTagName('*').length,a1:v('#a1 canvas'),a2:v('#a2 canvas'),a3:v('#a3 canvas'),h1:v('h1'),tekst:v('.k29 a')}})()`);
      const { profile: p } = await c.send("Profiler.stop", {}, s);
      const by = new Map(p.nodes.map((n) => [n.id, n])), par = new Map(); for (const n of p.nodes) for (const x of n.children || []) par.set(x, n.id);
      let ms = 0; p.samples.forEach((id, i) => { if (/^\((idle|program)\)$/.test(by.get(id).callFrame.functionName)) return; for (let x = id; x; x = par.get(x)) if (/^(chrome-)?extension:/.test(by.get(x).callFrame.url)) { ms += p.timeDeltas[i] / 1000; return; } });
      const miara = await evalIn(c, s, `(()=>{const f=()=>{const t=performance.now();let n=0;for(const e of document.body.getElementsByTagName('*'))if(e.children.length===0&&/^\\s*(reklama|sponsorowane)\\s*$/i.test(e.textContent))n++;return performance.now()-t};const a=[f(),f(),f(),f(),f()].sort((x,y)=>x-y);return a[2]})()`);
      wyn.push({ ms: Math.round(ms), x: +(ms / Math.max(0.5, miara)).toFixed(1) });
    }
    const x = Math.max(...wyn.map((w) => w.x)); // najgorszy: po pierwszym przeciążeniu 3.31 sama wyłączała ukrywanie etykiet i dalej była „szybka”
    const zle = ["a1", "a2", "a3"].filter((k) => el[k]);
    if (zle.length) fails.push("reklama z etykietą została widoczna: " + zle.join(", "));
    if (!el.h1 || !el.tekst) fails.push("test kosztu: zniknęła treść strony");
    if (x > LIMIT_KOSZTU) fails.push(`wtyczka za mocno obciąża dużą stronę: ${x}× prostego przejścia (limit ${LIMIT_KOSZTU}, wersja 3.32)`);
    console.log("koszt wtyczki na dużej stronie" + opis + ":", fails.length ? "ŹLE" : "OK", x + "×", JSON.stringify(wyn), JSON.stringify(el));
    await c.send("Target.closeTarget", { targetId }).catch(() => {});
  } finally { srv.close(); }
  return fails;
}
// 3.34: po zablokowanej reklamie nie może zostać pusta ramka z napisem "Reklama" (pepper.pl i dziesiątki innych serwisów),
// ale nie mogą znikać: część strony, której treść dopiero się wczytuje, treść wstawiona później, menu ani informacje o reklamie.
async function emptyTest(c) {
  const box = (id, h) => `<div id="${id}" style="width:300px;height:400px;background:#eee">${h}</div>`;
  const srv = http.createServer(async (q, r) => {
    r.setHeader("content-type", "text/html; charset=utf-8");
    if (q.url !== "/ramki") { r.end("<!doctype html>"); return; }
    r.write(`<!doctype html><title>ramki</title><h1>Artykuł</h1>
      <div style="padding:9px">${box("z1", '<div style="display:flex"><span>Reklama</span><button><span>Zgłoś</span><svg width="16" height="16"></svg></button></div><script>var pusto=1</script>')}</div>
      <div>${box("z2", "<p>ADVERTISEMENT</p>")}</div><div>${box("z3", "<div><div>Anzeige</div></div>")}</div>
      <div>${box("z5", "<div>Pubblicità</div>")}</div><div>${box("z6", "<span>Annons</span>")}</div>
      <div>${box("z7", '<p style="margin:0;height:400px;text-align:center">Pubblicità</p>')}</div><div>${box("t8", '<p style="margin:0;height:400px;font-size:40px">Werbung</p>')}</div>
      <div>${box("t6", '<span>Werbung</span><p>Agentur Muster</p>')}</div><div>${box("t7", '<span>Publicidad</span><canvas width="300" height="250"></canvas>')}</div>
      <div><nav>${box("t1", "<span>Reklama</span>")}</nav></div><div>${box("t2", '<b>Reklama</b><a href="/cennik">Zamów</a>')}</div>
      <div>${box("t3", "<span>Reklama</span><p>Ten artykuł opisuje rynek reklamy w Polsce.</p>")}</div>
      <div id="t4" style="min-height:500px;width:600px"><span>Reklama</span>`);
    await sleep(1500);
    r.end("<p>Treść, która przyszła później</p></div><p>koniec</p>");
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  let p;
  try {
    p = await openPage(c, "http://127.0.0.1:" + srv.address().port + "/ramki", 1500);
    const w = await evalIn(c, p.sessionId, `(async()=>{const w=ms=>new Promise(r=>setTimeout(r,ms)),v=(i)=>+(document.getElementById(i).getClientRects().length>0);
      const d=document.createElement('div');d.innerHTML=${JSON.stringify(`<div>${box("z4", "<span>Reklama</span>")}</div><div>${box("t5", "<span>Reklama</span>")}</div>`)};document.body.append(d);await w(1200);const ukryta=1-v('t5');
      const a=document.createElement('div');a.innerHTML='<h2>Artykuł</h2><p>'+'Prawdziwa treść strony. '.repeat(20)+'</p>';document.getElementById('t5').append(a);await w(1200);
      return ['z1','z2','z3','z4','z5','z6','z7'].map(v).join('')+' '+['t1','t2','t3','t4','t5','t6','t7','t8'].map(v).join('')+' '+ukryta})()`);
    const DOBRZE = "0000000 11111111 1";
    console.log("puste ramki:", w === DOBRZE ? "OK" : "ŹLE", w);
    return w === DOBRZE ? [] : ["puste ramki po reklamach: " + w + " zamiast " + DOBRZE];
  } finally { if (p) await p.done(); srv.close(); }
}

// 3.52: strona, która sama zajmuje cały procesor (15 tys. elementów, praca po 200 ms bez przerwy), a potem pokazuje okno cookies.
// Do 3.51 wtyczka przeglądała taką stronę po 256 elementów co 200 ms i okno było widać ponad 9 s (cnn.com, usatoday.com na zajętym komputerze).
async function zajetaTest(c) {
  const srv = http.createServer((q, r) => { r.setHeader("content-type", "text/html; charset=utf-8"); r.end(`<!doctype html><title>zajeta</title><h1>Artykuł</h1><div id="x"></div><script>
    let h="";for(let i=0;i<15000;i++)h+='<div class="a'+i+' b'+i%700+'"><span>t</span></div>';x.innerHTML=h;
    setInterval(()=>{const e=performance.now()+200;while(performance.now()<e);},210);self.w={jest:0,ms:0,koniec:0};
    setTimeout(()=>{const d=document.createElement("div");d.id="onetrust-consent-sdk";d.innerHTML='<div id="onetrust-banner-sdk" style="position:fixed;bottom:0;height:300px;width:100%">Cookies</div>';document.body.append(d);w.jest=performance.now();
    const b=document.getElementById("onetrust-banner-sdk"),t=()=>{const n=performance.now();if(b.getClientRects().length)w.ms=n-w.jest;else w.koniec||=n;requestAnimationFrame(t)};t()},1500)</script>`); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  let p;
  try {
    p = await openPage(c, "about:blank", 0, true);
    await c.send("Emulation.setCPUThrottlingRate", { rate: 4 }, p.sessionId); // bez tego szybka maszyna przepuszczała też starą wersję
    await c.send("Page.navigate", { url: "http://127.0.0.1:" + srv.address().port + "/" }, p.sessionId); await sleep(9000);
    const w = await evalIn(c, p.sessionId, "self.w"), ok = w.jest > 0 && w.koniec > 0 && w.ms < 3000;
    console.log("okno cookies na zajętej stronie:", ok ? "OK" : "ŹLE", Math.round(w.ms) + " ms", JSON.stringify(w));
    return ok ? [] : [`okno cookies na zajętej stronie widać ${Math.round(w.ms)} ms (limit 3000)`];
  } finally { if (p) await p.done(); srv.closeAllConnections(); srv.close(); }
}

// 3.58: skrypt klikający okna zgód (uBO, lookupElementsFn) szuka przycisku do 11 s. Oryginał przeglądał całą stronę po każdej jej zmianie
// (cnn.com: 0,5 s procesora i 1 s przeliczania stylów). Przycisk, który się pojawi, ma być znaleziony od razu, ale bez ciągłego szukania.
async function szukanieTest(c, dir) {
  const d = path.join(dir, "scriptlets"), f = fs.readdirSync(d).map((x) => fs.readFileSync(path.join(d, x), "utf8")).find((x) => x.includes("\nfunction lookupElementsFn("));
  const od = f ? f.indexOf("\nfunction lookupElementsFn(") : -1;
  if (od < 0) { console.log("szukanie okna zgód: OK (brak takiego skryptu w tej wersji uBO)"); return []; }
  const p = await openPage(c, "about:blank", 200);
  try {
    const w = await evalIn(c, p.sessionId, `(async()=>{${f.slice(od, f.indexOf("\nfunction ", od + 5))}
      function onIdleFn(fn,o){return requestIdleCallback(fn,o)} function offIdleFn(i){cancelIdleCallback(i)}
      const w=ms=>new Promise(r=>setTimeout(r,ms));let n=0;const q=document.querySelectorAll;document.querySelectorAll=function(s){n++;return q.call(document,s)};
      const e=document.createElement('p');document.body.append(e);const mc=new MessageChannel();let k=0,stop=0;mc.port1.onmessage=()=>{e.setAttribute('data-x',++k);if(!stop)mc.port2.postMessage(0)};mc.port2.postMessage(0);
      let t=0;const wynik=lookupElementsFn('#przycisk',Date.now()+9000).then(l=>{t=performance.now();return l.length});
      await w(2000);const szukan=n,b=document.createElement('button');b.id='przycisk';const t0=performance.now();document.body.append(b);const ile=await Promise.race([wynik,w(3000)]);stop=1;const po=n;await w(400);
      return{szukan,zmian:k,znaleziony:ile,ms:Math.round(t-t0),potem:n-po}})()`);
    const ok = w.znaleziony === 1 && w.ms < 400 && w.szukan <= 160 && !w.potem;
    console.log("szukanie okna zgód:", ok ? "OK" : "ŹLE", JSON.stringify(w));
    return ok ? [] : ["skrypt klikający okna zgód: " + JSON.stringify(w) + " (limit 160 szukań w 2 s, znalezienie do 400 ms)"];
  } finally { await p.done(); }
}

// 3.36: kafel z etykietą „Materiał promocyjny” (reguła po napisie) nie może się pokazać ani w jednej klatce, także wstawiony później;
// kafel, którego strona użyje do innej treści, wraca; przy pauzie nic nie jest chowane. Do tego: pamięć stron przy wielu ramkach naraz.
// Osobna przeglądarka i kopia wtyczki z regułą testową (w Firefoksie test nie widzi wnętrza procesu w tle).
async function tileTest(dir, port) {
  const ext = kopia(dir), R = ".kafel:has(.et:has-text(/^\\s*Materiał promocyjny\\s*$/i)) { display: none !important; }";
  let n = 0; for (const z of "127.0.0.1") n = (n * 31 + z.charCodeAt(0)) >>> 0; // ta sama numeracja plików co koszyk() w background.js
  const plik = path.join(ext, "cosmetic", String(n % 64).padStart(2, "0") + ".json"), dane = JSON.parse(fs.readFileSync(plik, "utf8"));
  const U = " { display: none !important; }"; // pozostałe: rodzaje reguł przejęte od ExtendedCss (3.37), szerokie jak na portalach – zmierzy je też test kosztu
  (dane.p ||= {})["127.0.0.1"] = [R, ".fil:has(b:has-text(Oferta dnia))" + U, ".sty:matches-css(z-index: 7) { remove: true; }", "p:has(b:has-text(/^\\s*AUTOPROMOCJA\\s*$/))" + U,
    "div:has(> span:has-text(/^\\s*(AUTOPROMOCJA|OGŁOSZENIE)\\s*$/))" + U, "div:has(> p:has-text(/^\\s*OGŁOSZENIE\\s*$/i))" + U, 'div[class*=" "]:has(> div:empty):matches-css(z-index: 9):matches-css(position: relative)' + U]; fs.writeFileSync(plik, JSON.stringify(dane));
  const { proc, ws } = await launch(port), c = await connect(ws);
  try { const id = await loadExt(c, ext); await sleep(4000); const f = await tileRun(c, await swSession(c, id)); if (!FF) f.push(...(await costTest(c, " (strona z regułami po napisie)"))); return f; } finally { c.close(); proc.kill(); }
}
async function tileRun(c, sw) {
  let pauza = false;
  const srv = http.createServer((q, r) => { r.setHeader("content-type", "text/html; charset=utf-8");
    const k = (id, t) => `<div class="kafel" id="${id}" style="width:300px;height:200px"><p><span class="et">${t}</span></p><h3>Tytuł</h3></div>`;
    r.end(`<!doctype html><title>kafle</title><h1>Artykuły</h1>${k("a", "Materiał promocyjny")}${k("b", "Sport")}<div class="fil" id="e"><b>Super Oferta dnia!</b></div><div class="sty" id="f" style="position:relative;z-index:7">x</div><div class="fil" id="g"><b>Artykuł</b></div><script>
      window.v={};const el=(i,t)=>{const d=document.createElement('div');d.innerHTML=${JSON.stringify(k("ID", "TX"))}.replace('ID',i).replace('TX',t);document.body.append(d.firstChild)};
      const kl=()=>{if(window.od)for(const x of document.querySelectorAll('.kafel'))if(/promocyjny/.test(x.textContent)&&x.getClientRects().length)v[x.id]=(v[x.id]||0)+1;requestAnimationFrame(kl)};requestAnimationFrame(kl);
      const w=ms=>new Promise(r=>setTimeout(r,ms)),I=i=>document.getElementById(i);
      (async()=>{for(let i=0;i<60&&I('a').getClientRects().length;i++)await w(${pauza ? 20 : 100}); // reguły dotarły (pierwsza wizyta: proces w tle dopiero wstaje)
        od=1;el('c',' materiał promocyjny ');el('d','');await w(300);I('d').querySelector('.et').textContent='Materiał promocyjny';await w(700);I('c').querySelector('.et').textContent='Nauka';await w(1200);koniec=1})()</script>`); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const url = "http://127.0.0.1:" + srv.address().port + "/", fails = [];
  const pauzuj = (on) => evalIn(c, sw, FF ? `chrome.runtime.sendMessage({type:"ytx-pause",host:"127.0.0.1",on:${on}})` : `(async()=>{(await loadState()).paused[${on}?"add":"delete"]("127.0.0.1");await saveState();return 1})()`);
  const stan = "['a','b','c','d','e','f','g'].map(i=>+(document.getElementById(i).getClientRects().length>0)).join('')+' '+JSON.stringify(window.v)";
  try {
    for (const [nazwa, chce] of [["pierwsza wizyta", "0110001 {}"], ["następna wizyta", "0110001 {}"], ["pauza", "1111111"]]) {
      pauza = nazwa === "pauza";
      if (pauza) await pauzuj(true);
      const p = await openPage(c, url, 0), w = await evalIn(c, p.sessionId, `(async()=>{for(let i=0;i<100&&!window.koniec;i++)await new Promise(r=>setTimeout(r,100));return ${stan}})()`);
      await p.done();
      if (!w.startsWith(chce)) fails.push(`kafle po napisie (${nazwa}): ${w} zamiast ${chce}`);
    }
    await pauzuj(false);
    const m = FF ? "" : await evalIn(c, sw, `(async()=>{const l=chrome.storage.local,H=Array.from({length:60},(_,i)=>"ramka"+i+".test");
      await Promise.all(H.flatMap(h=>[remember(h,"x{}",[]),rememberGen(h,[".a"]),rememberGen(h,[".b"])]));
      const {cidx=[]}=await l.get("cidx"),g=(await l.get("g:ramka7.test"))["g:ramka7.test"]||"",spis=H.filter(h=>cidx.includes(h)).length,obie=+(/\.a/.test(g)&&/\.b/.test(g));
      await l.set({"c:sierota.test":"x","g:sierota.test":"x","u:sierota.test":["#zostaje"]});await forgetGen();const po=Object.keys(await l.get(["c:sierota.test","g:sierota.test","g:ramka7.test","c:ramka7.test","u:sierota.test"])).sort().join();
      await forgetAll();const zost=Object.keys(await l.get(null)).filter(k=>/^[cgt]:|^cidx$/.test(k)).length;await l.remove("u:sierota.test");return spis+" "+obie+" "+po+" "+zost})()`);
    if (!FF && m !== "60 1 c:ramka7.test,u:sierota.test 0") fails.push("pamięć stron: " + m);
  } finally { srv.close(); }
  console.log("kafle po napisie i pamięć stron:", fails.length ? "ŹLE " + fails.join(" ; ") : "OK");
  return fails;
}

// 3.35: link przez pośrednika liczącego kliknięcia otwiera od razu stronę docelową; zwykłe linki, linki partnerskie i podejrzane
// adresy zostają bez zmian; wyłącznik w okienku działa od razu; strona widzi sygnał „nie sprzedawaj moich danych”.
async function linkTest(c, sw) {
  const C = "https://example.org/a?b=1", E = encodeURIComponent(C);
  const L = [["https://www.google.com/url?sa=t&q=" + E + "&usg=x", C], ["https://l.facebook.com/l.php?u=" + E + "&h=x", C], ["https://www.youtube.com/redirect?event=v&q=" + E, C],
    ["https://duckduckgo.com/l/?uddg=" + E, C], ["https://www.bing.com/ck/a?p=1&u=a1" + Buffer.from(C).toString("base64").replace(/=+$/, "") + "&ntb=1", C], ["https://out.reddit.com/t3_x?url=" + E + "&token=x", C],
    ["https://example.org/podmieniany", C, "https://www.google.com/url?q=" + E], // serwis podmienia link w chwili wciśnięcia
    ["https://www.google.com/url?q=" + encodeURIComponent("javascript:alert(1)"), 0], ["https://www.google.com/search?q=" + E, 0], ["https://sklep.example/url?q=" + E, 0], ["https://click.example/deep?url=" + E, 0], ["https://steamcommunity.com/linkfilter/?u=" + E, 0],
    ["https://www.facebook.com/flx/warn.php?u=" + E, 0]]; // ostrzeżenie o niebezpiecznym adresie musi się pokazać
  const srv = http.createServer((q, r) => { r.setHeader("content-type", "text/html; charset=utf-8");
    r.end("<!doctype html><title>linki</title>" + L.map(([h, , m], i) => `<p style="margin:4px"><a id="l${i}" href="${h.replace(/&/g, "&amp;")}"${m ? ` onmousedown="this.href='${m}'"` : ""}>odnośnik ${i}</a></p>`).join("") +
      "<script>window.w={};document.addEventListener('click',e=>{const a=e.target.closest('a');if(a){e.preventDefault();w[a.id]=a.href}})</script>"); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const url = "http://127.0.0.1:" + srv.address().port + "/", zle = [];
  try {
    for (const wl of [true, false]) {
      if (sw) await evalIn(c, sw, `chrome.storage.local.set({feat:${wl ? "{}" : "{links:false}"}})`);
      const p = await openPage(c, url, 800);
      for (let i = 0; i < L.length; i++) {
        const b = await evalIn(c, p.sessionId, `(()=>{const r=document.getElementById('l${i}').getBoundingClientRect();return {x:r.x+10,y:r.y+r.height/2}})()`);
        for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await c.send("Input.dispatchMouseEvent", { type, x: Math.round(b.x), y: Math.round(b.y), button: type === "mouseMoved" ? "none" : "left", clickCount: type === "mouseMoved" ? 0 : 1 }, p.sessionId);
      }
      await sleep(200);
      const w = await evalIn(c, p.sessionId, "({w,gpc:navigator.globalPrivacyControl===true})");
      L.forEach(([h, cel, m], i) => { const chce = wl && cel ? cel : m || h; if (w.w["l" + i] !== chce) zle.push((wl ? "" : "wyłączone: ") + h.slice(0, 50) + " → " + String(w.w["l" + i]).slice(0, 60)); });
      if (!w.gpc) zle.push("brak sygnału prywatności");
      await p.done();
    }
  } finally { if (sw) await evalIn(c, sw, "chrome.storage.local.remove('feat')").catch(() => {}); srv.close(); }
  console.log("linki bez pośrednika:", zle.length ? "ŹLE " + zle.join(" ; ") : "OK (" + L.length + ")");
  return zle.length ? ["linki bez pośrednika: " + zle.slice(0, 3).join(" ; ")] : [];
}

// 3.35: strona, na której linku zatrzymał się kursor, jest pobierana przed kliknięciem (serwer odpowiadający po 400 ms: obraz po ok. 180 ms
// zamiast 490 ms), ale przejechanie kursorem po liście linków, przewijanie strony pod kursorem i wylogowanie nie pobierają niczego.
async function prefetchTest(c, sw) {
  let poszlo = [];
  const srv = http.createServer((q, r) => { r.setHeader("content-type", "text/html; charset=utf-8"); if (/^\/(artykul|wyloguj)/.test(q.url)) poszlo.push(q.url);
    setTimeout(() => r.end("<!doctype html><title>x</title>" + (q.url === "/" ? '<p style="margin:0"><a href="/wyloguj-mnie">Wyloguj</a></p>' + Array.from({ length: 120 }, (_, i) => `<p style="margin:0;height:24px"><a href="/artykul-${i}" style="display:block">Odnośnik ${i}</a></p>`).join("") : "<h1>artykuł</h1>")), q.url === "/" ? 0 : 400); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const w = {}, ruch = (s, y, o = {}) => c.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 60, y, ...o }, s);
  try {
    for (const wl of [true, false]) {
      if (sw) await evalIn(c, sw, `chrome.storage.local.set({feat:${wl ? "{}" : "{prefetch:false}"}})`);
      const p = await openPage(c, "http://127.0.0.1:" + srv.address().port + "/", 800), s = p.sessionId, ile = async (f) => { poszlo = []; await f(); await sleep(400); return poszlo.length; };
      if (wl) {
        w.przejazd = await ile(async () => { for (let y = 40; y < 700; y += 24) { await ruch(s, y); await sleep(12); } await ruch(s, 890, { x: 1500 }); });
        w.przewijanie = await ile(async () => { await ruch(s, 300, { x: 1500 }); for (let k = 0; k < 12; k++) { await c.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 60, y: 300, deltaX: 0, deltaY: 60 }, s); await sleep(60); } await ruch(s, 890, { x: 1500 }); });
        await evalIn(c, s, "scrollTo(0,0)"); await sleep(400);
        w.wylogowanie = await ile(async () => { await ruch(s, 8); await sleep(300); });
      }
      w[wl ? "zatrzymanie" : "wylaczone"] = await ile(async () => { await ruch(s, 420); await sleep(300); });
      await p.done();
    }
  } finally { if (sw) await evalIn(c, sw, "chrome.storage.local.remove('feat')").catch(() => {}); srv.close(); }
  const ok = w.zatrzymanie === 1 && !w.wylaczone && !w.wylogowanie && w.przejazd <= 1 && w.przewijanie <= 2;
  console.log("wczytywanie przed kliknięciem:", ok ? "OK" : "ŹLE", JSON.stringify(w));
  return ok ? [] : ["wczytywanie przed kliknięciem: " + JSON.stringify(w)];
}

const LIMIT_KOSZTU = 150; // 22.12: wersja 3.32 = 25–30×, 3.31 = 816×

async function pickTest(c, extId) {
  const fails = [];
  const rnd = () => "aB" + Math.random().toString(36).slice(2, 5) + "Xy9";
  const srv = http.createServer((q, r) => { r.setHeader("content-type", "text/html; charset=utf-8");
    r.end(`<!doctype html><title>pick</title><style>body{margin:0}div{height:90px;margin:5px}</style><main><div class="tekst ${rnd()}" id="a">Artykuł 1</div><div class="promo-box ${rnd()}" id="${"x" + Date.now()}"><b>Kup teraz</b></div><div class="tekst" id="b">Artykuł 2</div><div class="promo-box ${rnd()}">Kup drugi</div></main>`); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${srv.address().port}/`;
  const VIS = "[...document.querySelectorAll('main>div')].map(e=>e.getClientRects().length?1:0).join('')";
  try {
    const p = await openPage(c, url, 1200), s = p.sessionId;
    const key = (k, code) => Promise.all(["keyDown", "keyUp"].map((type) => c.send("Input.dispatchKeyEvent", { type, key: k, code: k, windowsVirtualKeyCode: code }, s)));
    const pick = async (x, y, keys) => {
      const sw = await swSession(c, extId);
      await evalIn(c, sw, `(async()=>{const [t]=(await chrome.tabs.query({})).filter(t=>(t.url||'').startsWith(${JSON.stringify(url)}));await chrome.scripting.executeScript({target:{tabId:t.id},files:['guard.js','picker.js']})})()`);
      await sleep(300);
      await c.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }, s);
      await c.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 }, s);
      await c.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 }, s);
      await sleep(200);
      for (const [k, code] of keys) { await key(k, code); await sleep(250); }
    };
    const want = async (exp, what) => { const v = await evalIn(c, s, VIS); console.log("ukrywanie ręczne:", what, v); if (v !== exp) fails.push(`ukrywanie ręczne: ${what} – widoczność ${v}, oczekiwana ${exp}`); };
    await want("1111", "na początku");
    await pick(30, 110, [["ArrowUp", 38], ["Enter", 13], ["Escape", 27]]); // <b> → szerzej → cały blok
    await want("1011", "po ukryciu");
    if (await evalIn(c, s, "document.documentElement.lastElementChild.matches('div')")) fails.push("ukrywanie ręczne: warstwa wyboru nie zniknęła po Esc");
    await c.send("Page.reload", {}, s); await sleep(1500);
    await want("1011", "po odświeżeniu (nowe losowe klasy)");
    const sw = await swSession(c, extId);
    console.log("zapis:", JSON.stringify(await evalIn(c, sw, "chrome.storage.local.get('u:127.0.0.1')")));
    await evalIn(c, sw, "chrome.storage.local.remove('u:127.0.0.1')"); await sleep(500);
    await want("1111", "po przywróceniu");
    await p.done();
  } finally { srv.close(); }
  fails.push(...(await reportTest(c, extId)), ...(await pickSafety(c, extId)), ...(await wallTest(c)));
  return fails;
}

// Listy krajów (3.45): przeglądarka z niemieckim i francuskim włącza tylko te dwa pakiety (reguły sieciowe, ogólne, scriptlety); wyłącznik
// z okienka i główny wyłącznik zdejmują je od razu, a po włączeniu wracają.
async function krajeTest(ext, port) {
  const zle = [], dir = kopia(ext), { proc, ws } = await launch(port, "de-DE,de,fr,en"), c = await connect(ws);
  const klasa = Object.entries(JSON.parse(fs.readFileSync(path.join(dir, "regiony", "deu-0", "ogolne.json"), "utf8")).c).find(([k, v]) => v.includes(1) && /^[a-z][\w-]{5,}$/i.test(k))[0];
  const srv = http.createServer((q, r) => { r.setHeader("content-type", "text/html; charset=utf-8"); r.end(`<!doctype html><title>kraje</title><main><p id="t">Artikel</p><div class="${klasa}" id="r" style="height:90px">Anzeige</div></main>`); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const id = await loadExt(c, dir), sw = await swSession(c, id);
    // na wolnej maszynie proces w tle jest już widoczny, a przeglądarka nie dodała mu jeszcze obiektu chrome (26.12: „chrome is not defined”)
    for (let i = 0; i < 40 && !(await evalIn(c, sw, "typeof chrome!=='undefined'&&!!chrome.declarativeNetRequest&&!!chrome.scripting")); i++) await sleep(250);
    const stan = async (co, chce) => {
      let x = {};
      for (let i = 0; i < 40; i++) {
        x = await evalIn(c, sw, `(async()=>({on:(await chrome.declarativeNetRequest.getEnabledRulesets()).filter(x=>/^[a-z]{3}-\\d$/.test(x)).sort().join(),js:(await chrome.scripting.getRegisteredContentScripts()).map(x=>x.id).sort().join()}))()`);
        if (x.on === (chce ? "deu-0,fra-0" : "") && !!x.js === chce) break;
        await sleep(500);
      }
      if (x.on !== (chce ? "deu-0,fra-0" : "") || x.js !== (chce ? "reg-fra-0-isolated,reg-fra-0-main" : "")) zle.push(co + ": " + JSON.stringify(x));
      await sleep(700);
      const p = await openPage(c, "http://127.0.0.1:" + srv.address().port + "/", 1500);
      const v = await evalIn(c, p.sessionId, "['t','r'].map(i=>document.getElementById(i).getClientRects().length).join('')");
      if (v !== (chce ? "10" : "11")) zle.push(co + ": widoczność artykuł/reklama " + v);
      await p.done();
    };
    const feat = (f) => evalIn(c, sw, `chrome.storage.local.set({feat:${JSON.stringify(f)}})`);
    await stan("niemiecki i francuski", true);
    if (!FF) {
      const r = JSON.parse(fs.readFileSync(path.join(dir, "rulesets", "deu-0.json"), "utf8")).filter((x) => x.action.type === "block" && x.condition.requestDomains && !x.condition.initiatorDomains && !x.condition.urlFilter).flatMap((x) => x.condition.requestDomains).slice(0, 20);
      const n = await evalIn(c, sw, `(async()=>{let n=0;for(const d of ${JSON.stringify(r)}){const {matchedRules:m}=await chrome.declarativeNetRequest.testMatchOutcome({url:'https://'+d+'/a.js',type:'script',initiator:'https://beispiel.de',method:'get'});if(m.some(x=>x.rulesetId==='deu-0'))n++}return n})()`);
      if (!n) zle.push("reguły sieciowe niemieckiej listy nie działają");
    }
    await feat({ region: false }); await stan("wyłącznik w okienku", false);
    await feat({}); await stan("po włączeniu", true);
    if (!FF) { // główny wyłącznik przyjmuje polecenia tylko z okienka wtyczki
      const p = await openPage(c, "chrome-extension://" + id + "/popup.html", 800), w = (on) => evalIn(c, p.sessionId, `new Promise(r=>chrome.runtime.sendMessage({type:'ytx-off',host:'',on:${on}},()=>r(1)))`);
      const wiersz = await evalIn(c, p.sessionId, "document.getElementById('regRow').hidden+' '+document.getElementById('regHint').textContent");
      if (!/^false .*(German|niemiecki).*(French|francuski)/.test(wiersz)) zle.push("okienko nie pokazuje języków: " + wiersz);
      await w(true); await stan("główny wyłącznik", false);
      await w(false); await stan("po głównym wyłączniku", true);
      await p.done();
    }
  } catch (e) { zle.push("test przerwany: " + e.message.slice(0, 200)); }
  finally { srv.close(); srv.closeAllConnections(); c.close(); proc.kill(); }
  console.log("listy krajów: " + (zle.length ? "ŹLE " + zle.join(" | ") : "OK"));
  return zle.map((x) => "listy krajów: " + x);
}

// Języki (3.48): okienko we wszystkich językach (czy są teksty i czy się mieszczą), ręczne ukrywanie i strona projektu.
// ZRZUTY=<katalog> zapisuje obrazy okienka.
const wzorzec = (t) => new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
async function langTest(c, extId, dir) {
  const http = await import("node:http"), { JEZYKI, teksty, strona, instalator } = await import("./jezyki.mjs"), zle = [];
  const srv = http.createServer((q, r) => {
    const p = q.url.split("?")[0], j = p === "/" ? "pl" : /^\/([a-z]{2})\/$/.exec(p)?.[1]; r.setHeader("Content-Type", "text/html; charset=utf-8");
    r.statusCode = JEZYKI.includes(j) || p === "/artykul" ? 200 : 404;
    r.end(JEZYKI.includes(j) ? strona(j, { VERSION: "1" }) : p === "/artykul" ? "<!doctype html><title>x</title><main><p>" + "Lorem ipsum dolor sit amet. ".repeat(60) + "</p></main><div id=r style='width:300px;height:120px'>baner</div>" : "");
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const baza = "http://127.0.0.1:" + srv.address().port, ua = (await c.send("Browser.getVersion")).userAgent.replace("Headless", "");
  const karta = async (url, jezyki, w = 1200, h = 900, wstep = "", czekaj = 1200) => {
    const { targetId } = await c.send("Target.createTarget", { url: "about:blank" });
    const { sessionId: s } = await c.send("Target.attachToTarget", { targetId, flatten: true });
    await c.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 2, mobile: false }, s);
    if (jezyki) await c.send("Emulation.setUserAgentOverride", { userAgent: ua, acceptLanguage: jezyki }, s);
    if (wstep) { await c.send("Page.enable", {}, s); await c.send("Page.addScriptToEvaluateOnNewDocument", { source: wstep }, s); }
    await c.send("Page.navigate", { url }, s); await sleep(czekaj);
    return { s, targetId, koniec: () => c.send("Target.closeTarget", { targetId }).catch(() => {}) };
  };
  const popup = "chrome-extension://" + extId + "/popup.html", sw = await swSession(c, extId);
  const przed = await evalIn(c, sw, "chrome.storage.local.get(['wspOd','wspCisza'])");
  const UI = await evalIn(c, sw, "chrome.i18n.getUILanguage()"), swoj = JEZYKI.includes(UI.slice(0, 2)) ? UI.slice(0, 2) : "en";
  // okienko w języku j: teksty tego języka podstawione zamiast tekstów przeglądarki testowej; swoj = bez podstawiania
  const okienko = async (j) => {
    const t = teksty(j), ma = (w, co) => { if (!w) zle.push(j + ": " + co); };
    const wstep = j === swoj ? "" : `(()=>{const t=${JSON.stringify({ ...t, jezyk: j })};chrome.i18n.getMessage=(k,a=[])=>(t[k]||"").replace(/\\$(\\d)/g,(_,n)=>a[n-1]??"");chrome.i18n.getUILanguage=()=>${JSON.stringify(j)}})()`;
    const k = await karta(popup, "", 280, 600, wstep, 800);
    const o = await evalIn(c, k.s, `(async()=>{for(let i=0;i<30&&document.getElementById('hFilters').textContent.length<4;i++)await new Promise(r=>setTimeout(r,100));const q=document.getElementById('countRow');q.style.display='';document.getElementById('extras').open=false;const h=document.body.getBoundingClientRect().height;document.getElementById('extras').open=true;
      const sz=[...document.querySelectorAll('button,.row,.row>div>span')].filter(e=>e.scrollWidth>e.clientWidth+1&&e.clientWidth).map(e=>e.textContent.trim().slice(0,30));
      return {lang:document.documentElement.lang,h,sz,szer:document.documentElement.scrollWidth,wsp:!document.getElementById('wsp').hidden,t:document.body.innerText.replace(/\\s+/g,' '),ety:document.getElementById('here').getAttribute('aria-label')}})()`);
    ma(o.lang === j, "okienko w złym języku (" + o.lang + ", przeglądarka " + UI + ")");
    ma(["tu", "wszedzie", ...(fs.existsSync(path.join(dir, "quality.js")) ? ["usyp"] : []), "licencje", "wspH"].every((x) => o.t.includes(t[x])) && o.ety === t.tu, "w okienku brakuje tekstów");
    ma(o.wsp && o.h <= (process.platform === "win32" ? 600 : 680), "okienko z prośbą ma " + Math.round(o.h) + " px (najwyżej 600)");
    ma(process.platform !== "win32" || (!o.sz.length && o.szer <= 280), "napis się nie mieści: " + o.sz.join(" | ") + " " + o.szer);
    if (process.env.ZRZUTY) for (const [n, otw] of [["", false], ["-wiecej", true]]) {
      await evalIn(c, k.s, "document.getElementById('extras').open=" + otw);
      fs.writeFileSync(path.join(process.env.ZRZUTY, "okienko-" + j + n + ".png"), Buffer.from((await c.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: 280, height: await evalIn(c, k.s, "document.documentElement.scrollHeight"), scale: 1 } }, k.s)).data, "base64"));
    }
    await k.koniec();
  };
  try {
    await evalIn(c, sw, "chrome.storage.local.set({wspOd:Date.now()-4*864e5,wspCisza:0})");
    for (let i = 0; i < JEZYKI.length; i += 4) await Promise.all(JEZYKI.slice(i, i + 4).map(okienko));
    let k = await karta(baza + "/artykul", "");
    await evalIn(c, sw, `(async()=>{const [t]=(await chrome.tabs.query({})).filter(t=>(t.url||'').startsWith(${JSON.stringify(baza + "/artykul")}));await chrome.scripting.executeScript({target:{tabId:t.id},files:['guard.js','picker.js']})})()`);
    await sleep(300);
    const d = JSON.stringify((await c.send("DOM.getDocument", { depth: -1, pierce: true }, k.s)).root);
    if (!["pNajedz", "zamknij", "pTytul"].every((x) => wzorzec(teksty(swoj)[x]).test(d))) zle.push("ręczne ukrywanie w złym języku (przeglądarka " + UI + ")");
    await k.koniec();
    // strona: pierwszy znany język z listy przeglądarki; ręczny wybór i bezpośredni adres zostają
    await Promise.all([["pl-PL,pl,en-US", "/", "/", "pl"], ["de-DE,de", "/#wsparcie", "/de/#wsparcie", "de"], ["en-GB,en,pl", "/", "/en/", "en"], ["ja,ko", "/", "/en/", "en"], ["nn-NO,en", "/", "/nb/", "nb"], ["pt-BR,pt", "/", "/pt/", "pt"], ["ja,uk,en", "/", "/uk/", "uk"], ["de-DE,de", "/?pl#wsparcie", "/?pl#wsparcie", "pl"], ["de-DE,de", "/fr/", "/fr/", "fr"]].map(async ([jezyki, adres, chce, j]) => {
      const k = await karta(baza + adres, jezyki, 1200, 900, "", 1800);
      const o = await evalIn(c, k.s, "({u:location.pathname+location.search+location.hash,l:document.documentElement.lang,t:document.body.innerText,szer:document.documentElement.scrollWidth,kroki:document.querySelectorAll('ol.krok li').length,w:document.getElementById('jezyk').selectedOptions[0].lang})");
      if (o.u !== chce || o.l !== j || o.w !== j || o.szer > 1200 || o.kroki !== (j === "pl" ? 0 : 4) || !o.t.includes(teksty(j).sLead) || !o.t.includes(teksty(j === "pl" ? "pl" : "en").sWspP)) zle.push("strona " + jezyki + " " + adres + " → " + o.u + " " + o.l + ", kroki " + o.kroki);
      await k.koniec();
    }));
    if (!/iUsun = \S/.test(instalator("de"))) zle.push("instalator: brak tekstów");
  } catch (e) { zle.push("test przerwany: " + e.message.slice(0, 200)); }
  finally { srv.close(); srv.closeAllConnections(); await evalIn(c, sw, `(async()=>{await chrome.storage.local.remove(['wspOd','wspCisza']);await chrome.storage.local.set(${JSON.stringify(przed)})})()`).catch(() => {}); }
  // prawdziwa przeglądarka po niemiecku, brazylijsku i japońsku (tego języka nie mamy → angielski): teksty wybiera sama przeglądarka
  await Promise.all([["de", "de"], ["pt-BR", "pt"], ["ja", "en"]].map(async ([okno, j], i) => {
    const { proc, ws } = await launch(9371 + i, "", okno), d = await connect(ws);
    try {
      const kopia = fs.mkdtempSync(path.join(os.tmpdir(), "adk-ext-")); // osobna kopia: przeglądarka zapisuje w folderze wtyczki swój indeks reguł
      fs.cpSync(dir, kopia, { recursive: true, filter: (p) => !/[\\/]_metadata([\\/]|$)/.test(p) });
      const id = await loadExt(d, kopia); await sleep(3000);
      const o = await evalIn(d, (await openPage(d, "chrome-extension://" + id + "/popup.html", 1500)).sessionId, "(async()=>({l:document.documentElement.lang,t:document.body.innerText,o:chrome.runtime.getManifest().description,ui:chrome.i18n.getUILanguage(),r:await wplatyPoAngielsku().then(()=>chrome.declarativeNetRequest.getSessionRules()).then((l)=>l.filter((x)=>x.action.requestHeaders?.[0].value==='en').length)}))()");
      if (o.l !== j || !o.t.includes(teksty(j).tu) || o.o !== teksty(j).opis || o.r !== 1) zle.push("przeglądarka " + okno + " (" + o.ui + "): okienko " + o.l + ", opis „" + o.o.slice(0, 40) + "”");
    } catch (e) { zle.push("przeglądarka " + okno + ": " + e.message.slice(0, 150)); }
    finally { d.close(); proc.kill(); }
  }));
  console.log("języki: " + (zle.length ? "ŹLE " + zle.join(" | ") : "OK"));
  return zle.map((x) => "języki: " + x);
}

// Okienko wtyczki: „Kopiuj raport” (3.14) zbiera wersję, sprzęt i stan.
async function reportTest(c, extId) {
  const s = FF ? await c.extSession() : (await openPage(c, "chrome-extension://" + extId + "/popup.html", 1000)).sessionId;
  const t = await evalIn(c, s, "(async()=>{document.getElementById('report').click();for(let i=0;i<40&&!window.__adkReport;i++)await new Promise(r=>setTimeout(r,100));return (window.__adkReport||'')+'\\n['+document.getElementById('repHint').textContent+']'})()");
  console.log("raport z okienka:\n   " + t.split("\n").join("\n   "));
  // link „Oceń AdKick” (3.51): w Firefoksie widoczny, w Chrome tylko w wersji ze sklepu (testowa ma inny identyfikator)
  const o = await evalIn(c, s, "(()=>{const x=document.getElementById('ocen');return JSON.stringify({jest:x.offsetWidth>0,t:x.textContent})})()");
  console.log("link do oceny:", o);
  if (JSON.parse(o).jest !== !!FF || !/AdKick/.test(o)) return ["okienko: link do oceny " + o];
  return /AdKick: 3\.\d+/.test(t) && /(Komputer|Computer): \d/.test(t) && /(Stan: włączona, zestawy reguł|Status: on, rulesets) 1\d/.test(t) ? [] : ["okienko: raport niepełny"];
}

// Ręczne ukrywanie nie może zepsuć strony (3.13): strona z typowymi nazwami wyglądu (Tailwind), oknem z blokadą
// przewijania i starymi, błędnymi regułami z poprzednich wersji.
async function pickSafety(c, extId) {
  const fails = [];
  const arts = (n) => Array.from({ length: n }, (_, i) => `<article class="flex w-full p-4"><h3 class="text-lg">Tytuł ${i}</h3><p>Treść artykułu numer ${i}, kilka zwykłych zdań, żeby było co czytać na tej stronie.</p></article>`).join("");
  const srv = http.createServer((q, r) => { r.setHeader("content-type", "text/html; charset=utf-8");
    const okno = q.url.startsWith("/okno");
    r.end(`<!doctype html><title>safe</title><style>body{margin:0}article{height:60px;overflow:hidden}.kupdzis{height:100px;background:#fcc}.tlo{position:fixed;inset:0;background:rgba(0,0,0,.6)}.okno{position:fixed;inset:0;display:flex}.okno>div{margin:auto;width:600px;height:400px;background:#fff}</style>
      <body${okno ? ' style="overflow:hidden"' : ""}><div class="flex w-full" id="h1x"><button onclick="window.klik=(window.klik||0)+1" style="width:300px;height:40px">menu</button></div>
      ${q.url === "/inna" ? "" : '<div class="flex w-full"><div class="kupdzis">Kup teraz</div></div>'}<div class="flex w-full"><div class="relative w-full">${arts(30)}</div></div><div class="flex w-full"><i>stopka</i></div>
      ${okno ? '<div class="tlo"></div><div class="okno"><div><b>Wyłącz coś tam</b><p>Zaakceptuj albo wyjdź z tej strony, inaczej nie poczytasz.</p></div></div>' : ""}`); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const sw = await swSession(c, extId), KEY = "u:127.0.0.1";
  const ok = (cond, what) => { console.log("bezpieczne ukrywanie:", what, cond ? "OK" : "ŹLE"); if (!cond) fails.push("ręczne ukrywanie: " + what); };
  const click = async (s, x, y) => { for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await c.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: type === "mouseMoved" ? 0 : 1 }, s); await sleep(250); };
  const key = async (s, k, code) => { for (const type of ["keyDown", "keyUp"]) await c.send("Input.dispatchKeyEvent", { type, key: k, code: k, windowsVirtualKeyCode: code }, s); await sleep(500); };
  const pick = async (url) => { await evalIn(c, sw, `(async()=>{const [t]=(await chrome.tabs.query({})).filter(t=>(t.url||'').startsWith(${JSON.stringify(url)}));await chrome.scripting.executeScript({target:{tabId:t.id},files:['guard.js','picker.js']})})()`); await sleep(300); };
  const ART = "[...document.querySelectorAll('article')].filter(e=>e.getClientRects().length).length", AD = "(()=>{const e=document.querySelector('.kupdzis');return e?e.getClientRects().length:-1})()";
  try {
    // stare reguły: "trzeci blok na stronie" i cała treść – strona ma zostać cała
    await evalIn(c, sw, `chrome.storage.local.set({'${KEY}':['body > div:nth-of-type(3)','body > div.flex.w-full:nth-of-type(3)',{s:'div.relative'},{s:'body > div'}]})`);
    let p = await openPage(c, base + "/stara", 2000);
    ok((await evalIn(c, p.sessionId, ART)) === 30, "stare, błędne reguły nie robią białej strony");
    await p.done(); await evalIn(c, sw, `chrome.storage.local.remove('${KEY}')`);
    // próba ukrycia głównej treści
    p = await openPage(c, base + "/a", 1200); let s = p.sessionId;
    await pick(base + "/a"); await click(s, 600, 400);
    for (let i = 0; i < 4; i++) await key(s, "ArrowUp", 38);
    await key(s, "Enter", 13);
    ok((await evalIn(c, s, ART)) === 30, "głównej treści nie da się ukryć");
    await key(s, "Escape", 27);
    // ukrycie reklamy: znika, a strona działa od razu, bez zamykania okienka
    await pick(base + "/a"); await click(s, 20, 90); await key(s, "ArrowUp", 38); await key(s, "Enter", 13);
    ok((await evalIn(c, s, AD)) === 0, "reklama ukryta");
    await click(s, 20, 20);
    ok((await evalIn(c, s, "window.klik||0")) === 1, "po ukryciu strona reaguje na kliknięcia");
    console.log("   zapis:", JSON.stringify(await evalIn(c, sw, `chrome.storage.local.get('${KEY}')`)));
    await p.done();
    p = await openPage(c, base + "/inna", 1500);
    ok((await evalIn(c, p.sessionId, ART)) === 30, "reguła nie psuje innej podstrony");
    await p.done(); await evalIn(c, sw, `chrome.storage.local.remove('${KEY}')`);
    // okno nad stroną: znika razem z przyciemnieniem i blokadą przewijania, także po odświeżeniu
    p = await openPage(c, base + "/okno", 1200); s = p.sessionId;
    const st = "JSON.stringify({okno:document.querySelector('.okno').getClientRects().length,tlo:document.querySelector('.tlo').getClientRects().length,y:(scrollTo(0,300),Math.round(scrollY)),art:" + ART + "})";
    await pick(base + "/okno"); await click(s, 800, 450); await key(s, "Enter", 13); await sleep(500);
    let r = await evalIn(c, s, st); ok(r === '{"okno":0,"tlo":0,"y":300,"art":30}', "okno ukryte, strona odblokowana " + r);
    await c.send("Page.reload", {}, s); await sleep(2500);
    r = await evalIn(c, s, st); ok(r === '{"okno":0,"tlo":0,"y":300,"art":30}', "okno ukryte po odświeżeniu " + r);
    await p.done();
  } finally { srv.close(); await evalIn(c, sw, `chrome.storage.local.remove('${KEY}')`).catch(() => {}); }
  return fails;
}

// Okno "Wyłącz adblocka i zezwól na reklamy" (wp.pl, Program TV): wywołujemy je kodem strony, także tuż po kliknięciu
// użytkownika (tak przechodziło do 3.12), oraz w postaci ogólnej, gdyby WP zmieniło swój kod.
async function wallTest(c) {
  const fails = [];
  const SEEN = "[...document.querySelectorAll('body *')].filter(e=>{const s=getComputedStyle(e);if(s.position!=='fixed'||!e.getClientRects().length||e.getBoundingClientRect().height<innerHeight*.5||!/adblock/i.test(e.textContent))return false;for(let x=e;x;x=x.parentElement)if(/inset\\(50%/.test(getComputedStyle(x).clipPath)||getComputedStyle(x).visibility==='hidden')return false;return true}).length";
  const REAL = "(async()=>{const q=self.webpackChunkwpjslib_gofer||self.webpackChunkwpjslib_sgap;if(!q)return 'brak kodu WP';let r;q.push([['adk'+Math.random()],{},x=>{r=x}]);return Promise.race([r.e(478).then(()=>{r(7035).default(false,false,false,()=>{},()=>{});return 'okno WP'}),new Promise(y=>setTimeout(()=>y('brak odpowiedzi'),4000))])})()";
  const FAKE = "(()=>{const st=document.createElement('style');st.textContent='.qz7kd3a{position:fixed;top:0;left:-200px;right:-200px;bottom:0;z-index:2147483000;background:rgba(100,100,100,.7);display:block!important}';document.head.appendChild(st);const d=document.createElement('div');document.body.appendChild(d);d.className='qz7kd3a';setTimeout(()=>{d.innerHTML='<div style=\"width:600px;margin:100px auto;background:#fff\"><h1>Wyłącz adblocka i zezwól na reklamy</h1><p>Odśwież stronę. Gotowe!</p></div>'},200);return 'okno testowe'})()";
  for (const u of ["https://www.wp.pl/", "https://tv.wp.pl/"]) {
    let p;
    try {
      p = await openPage(c, u, 4000);
      for (const code of [REAL, FAKE]) {
        for (const type of ["mousePressed", "mouseReleased"]) await c.send("Input.dispatchMouseEvent", { type, x: 3, y: 500, button: "left", clickCount: 1 }, p.sessionId);
        const how = await evalIn(c, p.sessionId, code).catch((e) => e.message.slice(0, 60));
        await sleep(1500);
        const n = await evalIn(c, p.sessionId, SEEN), y = await evalIn(c, p.sessionId, "(()=>{scrollTo(0,500);return Math.round(scrollY)})()");
        console.log("okno o adblocku", u, how, "widoczne:", n, "przewijanie:", y);
        if (n) fails.push(u + ": widoczne okno 'Wyłącz adblocka' (" + how + ")");
        if (y < 100) fails.push(u + ": strona zablokowana po oknie o adblocku");
      }
    } catch (e) { console.log("okno o adblocku pominięte", u, e.message.slice(0, 100)); }
    if (p) await p.done();
  }
  return fails;
}

// PIERWSZA WIZYTA klatka po klatce (3.10): plansza na cały ekran, baner nad nagłówkiem i tapeta WP pokazują się tylko
// raz na sesję, więc testy odwiedzające stronę ponownie ich nie widziały. Świeży profil, próbka co klatkę przez 9 s.
// Wyjątek (3.36): rysunek ZA treścią, w który nie da się kliknąć – świąteczny śnieg na wp.pl zatrzymał publikację 23.12.2026.
// slow = proces wtyczki w tle odpowiada dopiero po 6 s (tak bywa tuż po włączeniu komputera) – reklam i tak ma nie być.
const SAMPLER = `(()=>{if(top!==window)return;const L=window.__v=new Map();const T=()=>Math.round(performance.now());
 const d=(x)=>x.tagName+(x.id?'#'+x.id:'')+'.'+String(x.className.baseVal??x.className).trim().split(/\\s+/).slice(0,5).join('.');
 const vis=(x)=>{const r=x.getBoundingClientRect();if(r.width<250||r.height<60||r.bottom<=0||r.top>innerHeight)return null;if(!x.checkVisibility||!x.checkVisibility({opacityProperty:true,visibilityProperty:true}))return null;for(let y=x;y&&y!==document.body;y=y.parentElement)if(/inset\\(50%/.test(getComputedStyle(y).clipPath))return null;return r};
 const add=(k,x,r)=>{const key=k+' '+[x,x.parentElement,x.parentElement?.parentElement,x.parentElement?.parentElement?.parentElement].filter(e=>e&&e!==document.documentElement).map(d).join(' < ');const o=L.get(key);if(o){o[1]=T();o[3]=Math.max(o[3],Math.round(r.height))}else if(L.size<80)L.set(key,[T(),T(),Math.round(r.width),Math.round(r.height),Math.round(r.top+scrollY)])};
 const f=()=>{try{
  if(document.body){for(const x of document.body.children){if(/SCRIPT|STYLE/.test(x.tagName))continue;const r=vis(x),k=getComputedStyle(x);if(x.tagName==='CANVAS'&&k.pointerEvents==='none'&&+k.zIndex<0)continue;if(r&&k.position==='fixed'&&r.height>innerHeight*.3)add('NAKŁADKA',x,r)}
   for(const x of document.querySelectorAll('.wp-header-panel > div:not([class*="-"]):not([id]),body > img[class]')){const r=vis(x);if(r)add('GÓRA/TAPETA',x,r)}
   for(const m of document.querySelectorAll('div.h-0')){const p=m.parentElement;if(!p||!/^(?=[A-Za-z]{10}$)(?=.*[A-Z])(?=.*[a-z])/.test(p.classList[0]||''))continue;const r=p&&p!==document.body&&vis(p);if(r&&r.height<1200)add('SLOT-WP',p,r)}
   for(const i of document.querySelectorAll('iframe,ins')){const r=vis(i);if(r)add('RAMKA '+(i.src||'').slice(0,40),i,r)}
   const w=document.createTreeWalker(document.body,4);let n;while(n=w.nextNode())if(n.data.length<30&&/^\\s*(reklama|advertisement|sponsorowane)\\s*:?\\s*$/i.test(n.data)){let p=n.parentElement;if(!p||!p.checkVisibility()||p.closest('footer,nav'))continue;for(let i=0;i<5&&p;i++,p=p.parentElement){const r=vis(p);if(r&&r.height<900){add('ETYKIETA',p,r);break}}}}
 }catch(e){}if(T()<9000)setTimeout(()=>requestAnimationFrame(f),30)};f()})()`;
const FIRST_SITES = ["https://www.wp.pl/", "https://www.o2.pl/", "https://www.money.pl/", "https://www.pudelek.pl/"];
// 3.40: karta wczytana PRZED wtyczką (strona startowa, przywrócone karty, chwila przeładowania po aktualizacji) zostawała z reklamami
// na cały ekran. Pozostałe testy otwierają strony dopiero po wczytaniu wtyczki, więc nigdy tego nie widziały. Tu kolejność jest odwrotna:
// najpierw strony, potem wtyczka. Świeża karta ma się wczytać dokładnie raz jeszcze, karta z wpisanym tekstem – wcale.
async function kartyTest(ext, port) {
  if (FF) return [];
  const hits = {}, fails = [], dir = kopia(ext);
  const srv = http.createServer((q, r) => { if (/^\/k/.test(q.url)) hits[q.url] = (hits[q.url] || 0) + 1; r.setHeader("content-type", "text/html; charset=utf-8"); r.end(`<!doctype html><title>k</title><h1>${q.url}</h1><input id=i><div id="div-gpt-ad-1" style="height:90px">x</div>`); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const L = `http://127.0.0.1:${srv.address().port}`;
  const { proc, ws } = await launch(port), c = await connect(ws);
  try {
    const wp = await openPage(c, "https://www.wp.pl/", 1500), a = await openPage(c, L + "/k1", 200), b = await openPage(c, L + "/k2", 200);
    await evalIn(c, b.sessionId, "document.getElementById('i').value='wpisane'");
    const przed = await evalIn(c, wp.sessionId, "document.readyState!=='loading'&&!!document.querySelector('#site-header,.wp-header')").catch(() => false);
    await loadExt(c, dir);
    await sleep(9000);
    const w = async (p) => evalIn(c, p.sessionId, "({t:document.getElementById('i').value,ad:document.getElementById('div-gpt-ad-1').getClientRects().length})");
    const ra = await w(a), rb = await w(b);
    if (hits["/k1"] !== 2) fails.push(`karta otwarta przed wtyczką wczytana ${hits["/k1"]}× (ma być 2×: raz bez ochrony, raz z ochroną)`);
    if (hits["/k2"] !== 1 || rb.t !== "wpisane") fails.push(`karta z wpisanym tekstem została odświeżona (${hits["/k2"]}×, tekst "${rb.t}")`);
    if (ra.ad || rb.ad) fails.push(`reklama widoczna w karcie otwartej przed wtyczką (świeża ${ra.ad}, z tekstem ${rb.ad})`);
    let wpOk = "pominięte (strona nie odpowiedziała)";
    if (przed) {
      const r = await evalIn(c, wp.sessionId, `(()=>{const v=(e)=>e.checkVisibility({visibilityProperty:true,opacityProperty:true})&&!/inset\\(50%/.test(getComputedStyle(e).clipPath);
        const o=[...document.querySelectorAll("body>div")].filter((e)=>{const b=e.getBoundingClientRect();return getComputedStyle(e).position==="fixed"&&b.width>innerWidth*.6&&b.height>innerHeight*.5&&v(e)});
        const l=[...document.querySelectorAll("span")].filter((e)=>/^reklama$/i.test(e.textContent.trim())&&e.getClientRects().length&&v(e));return {okna:o.length,etykiety:l.length}})()`);
      wpOk = r.okna || r.etykiety ? "ŹLE " + JSON.stringify(r) : "czysto";
      if (r.okna || r.etykiety) fails.push("wp.pl otwarte przed wtyczką zostaje z reklamami: " + JSON.stringify(r));
    }
    console.log("karty otwarte przed wtyczką:", fails.length ? "ŹLE " + fails.join("; ") : "OK", "wp.pl:", wpOk);
  } finally { c.close(); proc.kill(); srv.close(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} }
  return fails;
}

// 3.57: wyłączniki z okienka. Pauza strony i główny wyłącznik zatrzymują także skrypty w samej stronie (do 3.56 YouTube dalej był bez reklam,
// a strony zepsutej przez skrypt pauza nie naprawiała); po włączeniu wszystko wraca samo, a aktualizacja wtyczki nie włącza blokowania.
async function wylacznikTest(ext, port) {
  if (FF) return [];
  const zle = [], dir = kopia(ext), { proc, ws } = await launch(port), c = await connect(ws);
  const srv = http.createServer((q, r) => { r.setHeader("content-type", "text/html; charset=utf-8"); r.end("<!doctype html><title>w</title><h1>w</h1><input id=i autofocus>"); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const id = await loadExt(c, dir), ile = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")).declarative_net_request.rule_resources.filter((r) => r.enabled).length;
    await sleep(6000);
    const okienko = () => openPage(c, "chrome-extension://" + id + "/popup.html", 800);
    const YT = "https://www.youtube.com/robots.txt", dziala = (p) => evalIn(c, p.sessionId, "!!window[Symbol.for('ytx.inject')]+' '+!!window[Symbol.for('ytx.sound')]");
    const ok = (co, jest, ma) => { if (jest !== ma) zle.push(co + ": " + jest + " zamiast " + ma); };
    let o = await okienko();
    const msg = (type, host, on) => evalIn(c, o.sessionId, `new Promise(r=>chrome.runtime.sendMessage({type:'${type}',host:'${host}',on:${on}},()=>r(1)))`);
    const zestawy = async () => String((await evalIn(c, o.sessionId, "chrome.declarativeNetRequest.getEnabledRulesets()")).length);
    let y = await openPage(c, YT, 1500); ok("YouTube przed pauzą", await dziala(y), "true true");
    await msg("ytx-pause", "www.youtube.com", true); await sleep(500);
    await c.send("Page.reload", {}, y.sessionId); await sleep(2000); ok("YouTube wstrzymany", await dziala(y), "false false");
    await y.done();
    await msg("ytx-pause", "www.youtube.com", false); await sleep(300); // strona nie jest teraz otwarta: znak ma zniknąć przy następnej wizycie
    y = await openPage(c, YT, 2500); ok("YouTube włączony z powrotem", await dziala(y), "true true"); await y.done();
    // wpisany tekst pilnuje karty przed uśpieniem tylko do otwarcia następnej strony
    const L = "http://127.0.0.1:" + srv.address().port, f = await openPage(c, L + "/1", 800), dirty = () => evalIn(c, o.sessionId, "chrome.storage.session.get(null).then(x=>Object.keys(x).filter(k=>k.startsWith('dirty:')).length+'')");
    await evalIn(c, f.sessionId, "document.getElementById('i').focus()"); await c.send("Input.insertText", { text: "abc" }, f.sessionId); await sleep(500);
    if (fs.readFileSync(path.join(dir, "background.js"), "utf8").includes("chrome.tabs.discard")) { ok("karta z wpisanym tekstem", await dirty(), "1"); await c.send("Page.navigate", { url: L + "/2" }, f.sessionId); let d = "1"; for (let i = 0; i < 30 && d !== "0"; i++) { await sleep(300); d = await dirty(); } ok("ta sama karta na następnej stronie", d, "0"); }
    await f.done();
    await msg("ytx-off", "", true); await sleep(1000); ok("zestawy po wyłączeniu", await zestawy(), "0");
    for (const n of ["manifest.json", "background.js"]) { const p = path.join(dir, n), s = fs.readFileSync(p, "utf8"); fs.writeFileSync(p, n === "manifest.json" ? s.replace(/"version": "[^"]+"/, '"version": "99.1.1.1"') : s.replace(/const WERSJA = "[^"]+"/, 'const WERSJA = "99.1.1.1"')); }
    await loadExt(c, dir); await sleep(8000); // nie runtime.reload(): Chrome blokuje potem wtyczkę wczytaną przez narzędzia testowe
    o = await okienko(); ok("wersja po aktualizacji", await evalIn(c, o.sessionId, "chrome.runtime.getManifest().version"), "99.1.1.1");
    ok("zestawy po aktualizacji wyłączonej wtyczki", await zestawy(), "0");
    await msg("ytx-off", "", false); await sleep(1500); ok("zestawy po włączeniu", await zestawy(), String(ile));
  } catch (e) { zle.push("test przerwany: " + e.message.slice(0, 200)); }
  finally { srv.close(); srv.closeAllConnections(); c.close(); proc.kill(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} }
  console.log("wyłączniki: " + (zle.length ? "ŹLE " + zle.join(" | ") : "OK"));
  return zle.map((x) => "wyłączniki: " + x);
}

// 3.41: „wstecz” na portalach WP ma oddać stronę z pamięci (bez wczytywania od nowa i z tym samym miejscem przewinięcia).
// Tylko ostrzeżenie: to szybkość, a nie reklamy – zmiana po stronie WP nie może wstrzymać codziennych filtrów.
async function wsteczTest(c) {
  if (FF) return;
  for (const u of ["https://www.wp.pl/", "https://www.money.pl/"]) {
    try {
      const p = await openPage(c, u, 3000), s = p.sessionId;
      const a = await evalIn(c, s, "(()=>{scrollTo(0,1200);window.__zn=1;return [...document.querySelectorAll('a[href]')].find(a=>/^https/.test(a.href)&&a.pathname.length>40&&/(wp|money)\\.pl$/.test(a.hostname))?.href})()");
      if (!a) { console.log("wstecz pominięte (brak linku)", u); await p.done(); continue; }
      await c.send("Runtime.evaluate", { expression: `location.href=${JSON.stringify(a)}`, userGesture: true }, s).catch(() => {});
      await sleep(5000);
      const h = await c.send("Page.getNavigationHistory", {}, s);
      await c.send("Page.navigateToHistoryEntry", { entryId: h.entries[h.currentIndex - 1].id }, s).catch(() => {});
      await sleep(2500);
      const r = await evalIn(c, s, "({zn:!!window.__zn,y:Math.round(scrollY)})");
      console.log("wstecz", u, r.zn ? "z pamięci" : "od nowa", "przewinięcie", r.y);
      if (!r.zn) console.log(`::warning::${u}: „wstecz” wczytuje stronę od nowa (wersja 3.41)`);
      await p.done();
    } catch (e) { console.log("wstecz pominięte", u, e.message); }
  }
}

async function firstVisit(ext, sites, slow, port) {
  let dir = path.resolve(ext);
  if (slow) {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "adk-slow-"));
    fs.cpSync(ext, dir, { recursive: true, filter: (p) => !/[\\/]_metadata([\\/]|$)/.test(p) });
    const bg = path.join(dir, "background.js"), t = fs.readFileSync(bg, "utf8"), a = 'return reply(onInit(msg, sender));';
    if (!t.includes(a)) throw new Error("firstVisit: zmieniona obsługa ytx-init w background.js – popraw test");
    fs.writeFileSync(bg, t.replace(a, "return reply(new Promise((r) => setTimeout(r, 6000)).then(() => onInit(msg, sender)));"));
  }
  const { proc, ws } = await launch(port); const c = await connect(ws);
  const fails = [];
  try {
    await acceptConsents(c, sites.slice(0, 1));
    await loadExt(c, dir); await sleep(4000);
    for (const u of sites) {
      const { targetId } = await c.send("Target.createTarget", { url: "about:blank" });
      const { sessionId: s } = await c.send("Target.attachToTarget", { targetId, flatten: true });
      await c.send("Page.enable", {}, s);
      await c.send("Emulation.setDeviceMetricsOverride", { width: 1536, height: 730, deviceScaleFactor: 1, mobile: false }, s);
      await c.send("Page.addScriptToEvaluateOnNewDocument", { source: SAMPLER }, s);
      await c.send("Page.navigate", { url: u }, s).catch(() => {});
      await sleep(4000);
      for (let i = 0; i < 4; i++) { await c.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 700, y: 400, deltaX: 0, deltaY: 300 }, s).catch(() => {}); await sleep(400); }
      const y = await evalIn(c, s, "Math.round(scrollY)").catch(() => -1), text = await evalIn(c, s, "document.body.innerText.length").catch(() => 0);
      await sleep(4500);
      const v = await evalIn(c, s, "[...(window.__v||[])]").catch(() => []);
      console.log("pierwsza wizyta", slow ? "(proces w tle śpi)" : "", u, "przewinięto:", y, "tekst:", text, "reklamy:", v.length);
      for (const [k, a] of v) { console.log(`   ${a[0]}–${a[1]} ms ${a[2]}x${a[3]}@${a[4]} ${k.slice(0, 200)}`); if (/^(NAKŁADKA|GÓRA|SLOT)|promoted-offers|money-ecommerce/.test(k)) fails.push(`${u}: reklama widoczna przy pierwszej wizycie ${a[0]}–${a[1]} ms (${k.slice(0, 60)})`); }
      const at = await evalIn(c, s, "location.href").catch(() => u);
      if (new URL(at).pathname !== new URL(u).pathname || new URL(at).hostname !== new URL(u).hostname) fails.push(`${u}: strona sama przeszła na ${at.slice(0, 90)} (wtyczka coś kliknęła?)`);
      else if (text > 1500 && y === 0) fails.push(`${u}: strona nie przewija się przy pierwszej wizycie (ukryta plansza zostawiła blokadę)`);
      await c.send("Target.closeTarget", { targetId }).catch(() => {});
    }
    if (sites === FIRST_SITES) fails.push(...(await articleTest(c, slow ? 1 : 0)));
  } finally { c.close(); proc.kill(); }
  return fails;
}

// Artykuły (3.11): na każdej poddomenie portali artykuł musi mieć widoczny nagłówek i treść – 3.10 pokazywała puste strony.
const ARTICLE_SITES = ["https://kobieta.wp.pl/", "https://wiadomosci.wp.pl/", "https://tech.wp.pl/", "https://film.wp.pl/", "https://sportowefakty.wp.pl/", "https://www.money.pl/", "https://www.o2.pl/", "https://www.pudelek.pl/", "https://wiadomosci.onet.pl/", "https://wydarzenia.interia.pl/", "https://wiadomosci.gazeta.pl/"];
async function articleTest(c, pol) { // połowa portali po zwykłej pierwszej wizycie, połowa po tej ze śpiącym procesem w tle; po 3 okna naraz
  const fails = [], kolejka = ARTICLE_SITES.filter((_, i) => i % 2 === pol);
  await Promise.all([1, 2, 3].map(async () => { for (let u; (u = kolejka.shift());) {
    try {
      const p = await openPage(c, u, 1500, true);
      const a = await evalIn(c, p.sessionId, `(()=>{const H=location.hostname.split('.').slice(-2).join('.');const l=[...document.querySelectorAll('a[href]')].filter(a=>a.hostname.endsWith(H)&&a.textContent.trim().length>30&&/\\d{6,}|\\/[a-z0-9]{6,8}$|nId/.test(a.pathname)&&!/\\/(wideo|video|quiz|galeria)/.test(a.pathname));return l.length?l[0].href:''})()`);
      await p.done();
      if (!a) { console.log("artykuł", u, "brak linku – pominięte"); continue; }
      const q = await openPage(c, a, 4000, true);
      const r = await evalIn(c, q.sessionId, "(()=>{const h=[...document.querySelectorAll('h1')],m=(e)=>{for(let x=e;x;x=x.parentElement)if(getComputedStyle(x).display==='none')return x.tagName+'.'+String(x.className).slice(0,50);return ''};return {h1:h.length,vis:h.filter(x=>x.getClientRects().length).length,hid:h[0]?m(h[0]):'',text:document.body.innerText.length}})()");
      await q.done();
      console.log("artykuł", a.slice(0, 90), JSON.stringify(r));
      if (r.h1 && !r.vis) fails.push(`${a.slice(0, 90)}: artykuł ukryty (${r.hid})`);
    } catch (e) { console.log("artykuł pominięty", u, e.message.slice(0, 80)); }
  } }));
  return fails;
}

async function runSites(port, ext, sites, tag) {
  const { proc, ws } = await launch(port);
  const c = await connect(ws);
  const out = {};
  try {
    if (ext) { await loadExt(c, ext); await sleep(5000); }
    for (const u of sites) {
      let res;
      try {
        const p = await openPage(c, u, 1500);
        let probe = {};
        try { probe = await evalIn(c, p.sessionId, AD_PROBE); } catch (e) { probe = { err: String(e.message).slice(0, 60) }; }
        res = { ...probe, blocked: p.st.blocked, req: p.st.req, kb: Math.round(p.st.bytes / 1024), loadMs: p.st.loadMs };
        await p.done();
      } catch (e) { res = { err: String(e.message).slice(0, 80) }; }
      out[u] = res;
      console.log(tag, u, JSON.stringify(res));
    }
    // YouTube: czas startu filmu i reklama
    out.youtube = [];
    for (const v of ["dQw4w9WgXcQ", "kJQP7kiw5Fk", "9bZkp7q19f0"]) {
      const p = await openPage(c, "https://www.youtube.com/watch?v=" + v, 0);
      let start = null, ad = false;
      const t0 = Date.now();
      while (Date.now() - t0 < 20000) {
        await sleep(250);
        try {
          const [t, a] = await evalIn(c, p.sessionId, `(()=>{const v=document.querySelector('video');const p=document.getElementById('movie_player');return [v?v.currentTime:-1,p?/ad-showing/.test(p.className):false]})()`);
          if (a) ad = true;
          if (t > 0.3 && !a) { start = Date.now() - t0 + p.st.loadMs; break; }
        } catch (_) {}
      }
      out.youtube.push({ v, start, ad });
      await p.done();
    }
    console.log(tag, "youtube", JSON.stringify(out.youtube));
  } finally { c.close(); proc.kill(); }
  return out;
}

async function compare(ext, ubol, sitesFile, outFile) {
  const sites = fs.readFileSync(sitesFile, "utf8").split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith("#"));
  const [a, u] = await Promise.all([runSites(9311, ext, sites, "AdKick"), runSites(9312, ubol, sites, "uBOL")]);
  const rows = sites.map((s) => ({ site: s, adkick: a[s], ubol: u[s] }));
  const sum = (o, k) => sites.reduce((x, s) => x + ((o[s] && o[s][k]) || 0), 0);
  const report = {
    date: new Date().toISOString(),
    summary: {
      adkick: { ads: sum(a, "ads"), blocked: sum(a, "blocked"), kb: sum(a, "kb") },
      ubol: { ads: sum(u, "ads"), blocked: sum(u, "blocked"), kb: sum(u, "kb") },
      worse: rows.filter((r) => r.adkick && r.ubol && (r.adkick.ads || 0) > (r.ubol.ads || 0)).map((r) => r.site),
      broken: rows.filter((r) => r.adkick && r.ubol && r.ubol.text > 500 && (r.adkick.text || 0) < r.ubol.text * 0.5).map((r) => r.site),
    },
    youtube: { adkick: a.youtube, ubol: u.youtube },
    rows,
  };
  fs.writeFileSync(outFile, JSON.stringify(report, null, 1));
  console.log("PODSUMOWANIE", JSON.stringify(report.summary), "YT", JSON.stringify(report.youtube));
}

// Płynność przewijania: ta sama strona z wtyczką i bez, procesor spowolniony 4x (jak słabszy laptop),
// ~12 s przewijania kółkiem. Mierzy długie klatki (Long Animation Frames) i czas skryptów/stylów wtyczki.
const LOAF_START = `(()=>{window.__adkLoaf=[];new PerformanceObserver(l=>{for(const e of l.getEntries())window.__adkLoaf.push(e)}).observe({type:'long-animation-frame'});return 1})()`;
const LOAF_READ = `(()=>{const E=window.__adkLoaf||[];const ext=(s)=>/^chrome-extension:/.test(s.sourceURL||'');
  let extMs=0,extMax=0;const by={};
  for(const e of E)for(const s of e.scripts){if(!ext(s))continue;extMs+=s.duration;extMax=Math.max(extMax,s.duration);const k=(s.sourceURL||'').replace(/^chrome-extension:\\/\\/\\w+\\//,'')+' '+s.invokerType;by[k]=(by[k]||0)+s.duration}
  for(const k in by)by[k]=Math.round(by[k]);
  return {frames200:E.filter(e=>e.duration>200).length,frames500:E.filter(e=>e.duration>500).length,maxFrame:Math.round(Math.max(0,...E.map(e=>e.duration))),
    block:Math.round(E.reduce((a,e)=>a+e.blockingDuration,0)),extMs:Math.round(extMs),extMax:Math.round(extMax),by,styles:document.querySelectorAll('style').length}})()`;
// Okno zasłaniające stronę (zgody na cookies/RODO, "wyłącz AdBlocka", newsletter…): widoczny element
// position:fixed na dużą część ekranu z tekstem o zgodach/prywatności/blokowaniu. Zwraca początek tekstu albo null.
const OVERLAY_PROBE = `(()=>{const W=innerWidth,H=innerHeight;const RE=/prywatno|cookie|ciasteczk|zgod[ayęe]|RODO|privacy|consent|adblock|blokowanie reklam|wyłącz.{0,20}(blok|adblock)/i;
  for(const e of document.querySelectorAll('body *')){const cs=getComputedStyle(e);if(cs.position!=='fixed'||cs.display==='none'||cs.visibility==='hidden'||+cs.opacity<0.1)continue;
    const r=e.getBoundingClientRect();if(r.width<W*0.4||r.height<H*0.25||r.bottom<=0||r.top>=H)continue;
    const t=(e.innerText||'').replace(/\s+/g,' ').trim();if(t.length>40&&RE.test(t))return t.slice(0,90)}
  return null})()`;
async function scrollTest(c, u) {
  const p = await openPage(c, u, 2500);
  const s = p.sessionId;
  await c.send("Performance.enable", {}, s);
  await c.send("Emulation.setCPUThrottlingRate", { rate: 4 }, s);
  await evalIn(c, s, LOAF_START);
  await c.send("Profiler.enable", {}, s);
  await c.send("Profiler.setSamplingInterval", { interval: 1000 }, s);
  await c.send("Profiler.start", {}, s);
  const m0 = Object.fromEntries((await c.send("Performance.getMetrics", {}, s)).metrics.map((m) => [m.name, m.value]));
  for (let i = 0; i < 48; i++) {
    await c.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 800, y: 450, deltaX: 0, deltaY: 300 }, s).catch(() => {});
    // kursor stoi nad stroną jak u człowieka (najechanie na linki: prefetch/prerender po najechaniu)
    await c.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 790 + (i % 3) * 10, y: 450 }, s).catch(() => {});
    await sleep(250);
  }
  await sleep(1500);
  const m1 = Object.fromEntries((await c.send("Performance.getMetrics", {}, s)).metrics.map((m) => [m.name, m.value]));
  const { profile } = await c.send("Profiler.stop", {}, s);
  const r = await evalIn(c, s, LOAF_READ);
  r.scrollY = await evalIn(c, s, "Math.round(scrollY)");
  r.overlay = await evalIn(c, s, OVERLAY_PROBE).catch(() => null);
  // czas CPU (self time) funkcji z plików wtyczki, wg pliku i funkcji
  const dt = new Map();
  profile.samples.forEach((id, i) => dt.set(id, (dt.get(id) || 0) + (profile.timeDeltas[i] || 0)));
  const prof = {};
  let extProf = 0;
  for (const n of profile.nodes) {
    const u = n.callFrame.url || "";
    if (!u.startsWith("chrome-extension://")) continue;
    const ms = (dt.get(n.id) || 0) / 1000;
    if (!ms) continue;
    extProf += ms;
    const k = u.replace(/^chrome-extension:\/\/\w+\//, "") + ":" + (n.callFrame.functionName || "(anon)") + ":" + n.callFrame.lineNumber;
    prof[k] = (prof[k] || 0) + ms;
  }
  r.extProfMs = Math.round(extProf);
  r.extTop = Object.entries(prof).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => k + " " + Math.round(v));
  const d = (k) => Math.round(((m1[k] || 0) - (m0[k] || 0)) * 1000);
  Object.assign(r, { taskMs: d("TaskDuration"), styleMs: d("RecalcStyleDuration"), layoutMs: d("LayoutDuration"), scriptMs: d("ScriptDuration") });
  await c.send("Emulation.setCPUThrottlingRate", { rate: 1 }, s).catch(() => {});
  await p.done();
  return r;
}
async function perf(ext, sitesArg, outFile) {
  const sites = sitesArg ? (fs.existsSync(sitesArg) ? fs.readFileSync(sitesArg, "utf8").split(/\r?\n/).map((x) => x.trim()).filter((x) => x && !x.startsWith("#")) : sitesArg.split(",")) : PERF_SITES;
  const run = async (port, withExt) => {
    const { proc, ws } = await launch(port);
    const c = await connect(ws);
    const out = {};
    try {
      if (withExt) { await loadExt(c, ext); await sleep(5000); }
      for (const u of sites) {
        try { out[u] = await scrollTest(c, u); } catch (e) { out[u] = { err: String(e.message).slice(0, 80) }; }
        console.log(withExt ? "AdKick" : "bez   ", u, JSON.stringify(out[u]));
      }
    } finally { c.close(); proc.kill(); }
    return out;
  };
  const a = await run(9321, true), b = await run(9322, false);
  const fails = [];
  for (const u of sites) {
    const x = a[u], y = b[u];
    if (!x || !y || x.err || y.err) continue;
    // wtyczka nie może sama robić zacięć: pojedynczy skrypt wtyczki > 250 ms (przy 4x wolniejszym CPU)
    // albo łącznie > 1,5 s skryptów wtyczki w czasie 12 s przewijania
    if (x.extMax > 250) fails.push(`${u}: skrypt wtyczki blokował stronę ${x.extMax} ms (${Object.entries(x.by).sort((p, q) => q[1] - p[1])[0]?.[0]})`);
    if (Math.max(x.extMs, x.extProfMs || 0) > 1500) fails.push(`${u}: skrypty wtyczki łącznie ${x.extMs} ms podczas przewijania`);
    // przeliczanie stylów nie może być wielokrotnie dłuższe niż bez wtyczki (np. ciężkie selektory :has)
    if (x.styleMs > Math.max(1500, y.styleMs * 2.5)) fails.push(`${u}: przeliczanie stylów ${x.styleMs} ms (bez wtyczki ${y.styleMs} ms)`);
  }
  if (outFile) fs.writeFileSync(outFile, JSON.stringify({ date: new Date().toISOString(), adkick: a, bez: b, fails }, null, 1));
  if (fails.length) { console.log("::error::Płynność NIEUDANA: " + fails.join(" | ")); return false; }
  console.log("Płynność: OK");
  return true;
}
// Ile reklam widać w kolejnych chwilach wczytywania (0,3 / 0,6 / 1 / 1,5 / 2 / 3 / 5 / 8 s od nawigacji).
// Liczone w stronie od samego początku (skrypt dodany przed wczytaniem): ramki reklam, sloty GPT/AdSense,
// elementy z etykietą "Reklama" i kafle reklam YouTube. Reklama widoczna wcześnie, a ukryta później = mignięcie.
const FLASH_PROBE = `(()=>{const T=[300,600,1000,1500,2000,3000,5000,8000];const out=window.__adkFlash=[];const t0=performance.timeOrigin;
  const AD=/doubleclick|googlesyndication|adservice|adnxs|smartadserver|criteo|taboola|outbrain|adform|rubiconproject|pubmatic|amazon-adsystem|teads|adocean|openx|3lift|adsrvr|\\/ads?\\//i;
  const vis=(e)=>{const r=e.getBoundingClientRect();if(r.width<60||r.height<40)return false;const cs=getComputedStyle(e);return cs.display!=='none'&&cs.visibility!=='hidden'&&+cs.opacity>0.05&&e.getClientRects().length>0};
  const count=()=>{let n=0;
    for(const f of document.querySelectorAll('iframe'))if((AD.test(f.src||'')||/^(google_ads|aswift)/.test(f.id))&&vis(f))n++;
    for(const e of document.querySelectorAll('ins.adsbygoogle,[id^="div-gpt-ad"],[data-google-query-id],ytd-ad-slot-renderer,ytd-in-feed-ad-layout-renderer,ytd-display-ad-renderer,ytd-promoted-sparkles-web-renderer,#masthead-ad,ytd-banner-promo-renderer,ytd-statement-banner-renderer,.ytd-player-legacy-desktop-watch-ads-renderer,#player-ads'))if(vis(e))n++;
    for(const l of document.querySelectorAll('span,div,p,small')){if(l.children.length||!/^\\s*(reklama|advertisement|sponsored|sponsorowane)\\s*$/i.test(l.textContent))continue;const p=l.parentElement;if(p&&vis(p)&&[...p.querySelectorAll('img,iframe')].some(vis))n++}
    return n};
  for(const t of T)setTimeout(()=>{try{out.push(count())}catch(e){out.push(-1)}},t);})()`;
// Jednorazowy profil testowy: zgody na cookies jak u typowego użytkownika (bez tego portale nie ładują reklam
// ani części treści i nie ma czego mierzyć). Wołane PRZED wczytaniem wtyczki.
async function acceptConsents(c, sites) {
  for (const u of sites) {
    const p = await openPage(c, u, 2500);
    const clicked = await evalIn(c, p.sessionId, `(()=>{const re=/^(akceptuj|akceptuję|akceptuję i przechodzę do serwisu|przejdź do serwisu|zgadzam się|accept all|zaakceptuj wszystko|akceptuj wszystko|włączam wszystko, przechodzę do serwisu|nie chcę płacić, jednak akceptuję zgody|ok, zgadzam się)$/i;
      const all=[...document.querySelectorAll('button,a,[role=button]')];for(const f of document.querySelectorAll('iframe')){try{all.push(...f.contentDocument.querySelectorAll('button,a,[role=button]'))}catch(e){}}
      const b=all.find(b=>re.test((b.textContent||'').replace(/\\s+/g,' ').trim()));if(b){b.click();return b.textContent.trim().slice(0,40)}return null})()`).catch(() => null);
    await sleep(2500);
    console.log("zgoda", u.slice(0, 40), clicked);
    await p.done();
  }
}
// Czy strona działa z wtyczką tak samo jak bez niej: tekst strony, obrazy, szare zaślepki ładowania.
const HEALTH_PROBE = `(async()=>{for(let y=0;y<6000;y+=900){scrollTo(0,y);await new Promise(r=>setTimeout(r,250))}scrollTo(0,0);await new Promise(r=>setTimeout(r,1500));
  const vis=(e)=>{const r=e.getBoundingClientRect();return r.width>40&&r.height>30&&e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden'};
  return {text:document.body?document.body.innerText.length:0,imgs:[...document.images].filter(i=>i.complete&&i.naturalWidth>80&&vis(i)).length,
    skel:[...document.querySelectorAll('[class*=skeleton i],[class*=placeholder i],[class*=shimmer i],[class*=loading i]')].filter((e)=>!/vjs-|icon/i.test(e.getAttribute('class'))&&vis(e)).length}})()`;
async function healthCheck(c, u) {
  const p = await openPage(c, u, 3000);
  let r;
  for (let i = 0; i < 3; i++) { // strona może się sama przeładować (np. po zapisaniu zgody) – mierzymy po ustaleniu
    r = await evalIn(c, p.sessionId, HEALTH_PROBE).catch((e) => ({ err: e.message.slice(0, 60) }));
    if (!r.err) break;
    await sleep(4000);
  }
  r.url = await evalIn(c, p.sessionId, "location.href").catch(() => "?");
  if (r.url === u) delete r.url;
  await p.done();
  return r;
}
async function flashTest(c, u) {
  const { targetId } = await c.send("Target.createTarget", { url: "about:blank" });
  const { sessionId: s } = await c.send("Target.attachToTarget", { targetId, flatten: true });
  await c.send("Page.enable", {}, s);
  await c.send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false }, s);
  await c.send("Page.addScriptToEvaluateOnNewDocument", { source: FLASH_PROBE }, s);
  await c.send("Page.navigate", { url: u }, s).catch(() => {});
  await sleep(9000);
  const seq = await evalIn(c, s, "window.__adkFlash||[]").catch(() => []);
  await c.send("Target.closeTarget", { targetId }).catch(() => {});
  const last = seq[seq.length - 1] ?? 0;
  return { seq, flash: Math.max(0, ...seq.slice(0, -1).map((x) => x - last)) }; // ile reklam widać wcześniej niż na końcu
}
const BROKEN_SITES = ["https://www.fakt.pl/", "https://www.onet.pl/", "https://www.interia.pl/", "https://www.wp.pl/", "https://www.gazeta.pl/", "https://www.o2.pl/",
  "https://www.money.pl/", "https://www.pudelek.pl/", "https://www.businessinsider.com.pl/", "https://www.rmf24.pl/", "https://www.tvn24.pl/", "https://sport.pl/", "https://www.filmweb.pl/", "https://www.antyweb.pl/", "https://www.benchmark.pl/", "https://www.plejada.pl/", "https://www.medonet.pl/"];
const FLASH_SITES = ["https://www.onet.pl/", "https://www.interia.pl/", "https://www.wp.pl/", "https://www.o2.pl/", "https://www.gazeta.pl/", "https://www.fakt.pl/", "https://www.youtube.com/", "https://www.youtube.com/results?search_query=laptop"];
const MEM_SITES = ["https://www.wp.pl/", "https://www.onet.pl/", "https://www.interia.pl/", "https://www.dobreprogramy.pl/ktos-chce-wylaczyc-polski-internet-ujawniamy-kulisy-atakow,7346633505184224a",
  "https://www.w3schools.com/html/html_youtube.asp", "https://www.youtube.com/", "https://www.youtube.com/watch?v=dQw4w9WgXcQ"];
const PERF_SITES = ["https://www.wp.pl/", "https://www.onet.pl/", "https://www.interia.pl/", "https://www.youtube.com/"];

// Portal bywa, że podaje maszynie testowej stronę zastępczą (1.01.2027 Onet: 3 zapytania zamiast 160, tak samo z wyłączoną wtyczką) – to nie jest
// strona, na której cokolwiek da się sprawdzić. Prawdziwa strona ma dziesiątki zapytań, więc zablokowane przewijanie dalej wychodzi jako błąd.
const ZASTEPCZA = 10, PRZERWA = 8000;
async function przewinTest(c, u) {
  let r;
  for (let proba = 1; proba <= 3; proba++) {
    if (proba > 1) await sleep(PRZERWA);
    const q = await openPage(c, u, 2500), poczatek = await evalIn(c, q.sessionId, "performance.timeOrigin");
    for (let k = 0; k < 24; k++) { await c.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 800, y: 450, deltaX: 0, deltaY: 300 }, q.sessionId); await sleep(200); }
    await sleep(1200);
    const ov = await evalIn(c, q.sessionId, OVERLAY_PROBE);
    const s = await evalIn(c, q.sessionId, "({y:Math.round(scrollY),t:(document.body?document.body.innerText:'').length,h:document.documentElement.scrollHeight,n:document.title.slice(0,60),o:performance.timeOrigin,b:document.body?getComputedStyle(document.body).overflowY:''})");
    await q.done();
    r = { y: s.y, ov, zastepcza: s.y < 1000 && !ov && q.st.req < ZASTEPCZA && s.t < 1500, opis: `zapytań ${q.st.req}, tekst ${s.t}, wysokość ${s.h}, overflow ${s.b}, tytuł „${s.n}”` };
    const przeladowana = s.o !== poczatek;
    if (ov || s.y >= 1000 || !(r.zastepcza || przeladowana)) break;
    console.log("próba", proba, u, przeladowana ? "strona sama się przeładowała:" : "strona zastępcza:", r.opis);
  }
  return r;
}

// Bramka Firefoksa: to samo, czego wymagamy od wersji Chrome, plus rzeczy, które w Firefoksie działają inaczej.
async function ffGate(dir, part = "") {
  const only = (p) => !part || part === p;
  const fails = [];
  const { proc, ws } = await launch(9351); const c = await connect(ws);
  try {
    console.log("Firefox", c.version);
    const errs = new Set();
    c.on((m) => { if (m.method === "Log.entryAdded" && m.params.entry.level === "error" && /moz-extension:/.test(m.params.entry.url)) errs.add(m.params.entry.text.slice(0, 140) + " @" + m.params.entry.url.split("/").pop()); });
    const id = await loadExt(c, dir), sw = await swSession(c);
    const want = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")).declarative_net_request.rule_resources.filter((r) => r.enabled).map((r) => r.id);
    let i = {};
    for (let k = 0; k < 20; k++) {
      await sleep(1500);
      i = await evalIn(c, sw, "(async()=>{const d=chrome.declarativeNetRequest;return {on:await d.getEnabledRulesets(),regex:(await d.getDynamicRules()).length,ver:(await chrome.storage.local.get('regexVer')).regexVer||'',free:await d.getAvailableStaticRuleCount()}})()");
      if (i.ver) break;
    }
    console.log("zestawy:", i.on.length + "/" + want.length, "regex:", i.regex, i.ver ? "(komplet)" : "(NIEDOKOŃCZONE)", "wolne miejsca na reguły:", i.free);
    if (want.some((x) => !i.on.includes(x))) fails.push("wyłączone zestawy reguł: " + want.filter((x) => !i.on.includes(x)).join(","));
    if (!i.ver || i.regex < 150) fails.push("reguły regex: " + i.regex + (i.ver ? "" : ", dodawanie nie skończyło się"));
    if (only("podstawy")) {
    fails.push(...(await emptyTest(c)));
    fails.push(...(await linkTest(c, sw)));
    fails.push(...(await tileTest(dir, 9381)));
    fails.push(...(await krajeTest(dir, 9383)));
    fails.push(...(await pickTest(c, id)));
    // ukrywanie na stronie, która zabrania obcych stylów (CSP)
    const srv = http.createServer((q, r) => { r.setHeader("content-type", "text/html; charset=utf-8"); r.setHeader("content-security-policy", "default-src 'self'; style-src 'self'"); r.end("<!doctype html><title>csp</title><main><div class='x1'>A</div><div class='x2'>B</div></main>"); });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    await evalIn(c, sw, "chrome.storage.local.set({'u:127.0.0.1':['main > div.x2']})");
    let p = await openPage(c, "http://127.0.0.1:" + srv.address().port + "/", 1500);
    const csp = await evalIn(c, p.sessionId, "[...document.querySelectorAll('main>div')].map(e=>e.getClientRects().length).join()");
    console.log("strona z CSP:", csp); if (csp !== "1,0") fails.push("ukrywanie nie działa na stronie z CSP (" + csp + ")");
    await p.done(); srv.close(); await evalIn(c, sw, "chrome.storage.local.remove('u:127.0.0.1')");
    // blokowanie, licznik na ikonie, pauza strony, główny wyłącznik
    const st = async (what, blockedWanted) => {
      let q = await openPage(c, "https://www.onet.pl/", 3000);
      for (let n = 0; n < 2 && q.st.req < ZASTEPCZA; n++) { await q.done(); await sleep(PRZERWA); q = await openPage(c, "https://www.onet.pl/", 3000); } // strona zastępcza: niczego nie sprawdza
      const r = { blocked: q.st.blocked, req: q.st.req, off: await evalIn(c, q.sessionId, "document.documentElement.hasAttribute('data-adk-off')"), licznik: await evalIn(c, sw, "(async()=>{const t=(await chrome.tabs.query({})).find(x=>/onet\\.pl/.test(x.url||''));return t?chrome.action.getBadgeText({tabId:t.id}):'?'})()") };
      await q.done(); console.log("onet.pl –", what, JSON.stringify(r));
      if (r.req < ZASTEPCZA) { console.log("::warning::onet.pl – " + what + ": portal podał stronę zastępczą, nie sprawdzono"); return; }
      if (blockedWanted ? !r.blocked || r.off || !(+r.licznik > 0) : r.blocked || !r.off) fails.push("onet.pl – " + what + ": " + JSON.stringify(r));
    };
    const msg = (type, on) => evalIn(c, sw, "chrome.runtime.sendMessage({type:'" + type + "',host:'www.onet.pl',on:" + on + "})");
    await st("wtyczka działa", true);
    await msg("ytx-pause", true); await st("pauza strony", false);
    await msg("ytx-pause", false); await st("po pauzie", true);
    await msg("ytx-off", true); await st("główny wyłącznik", false);
    await msg("ytx-off", false); await st("po wyłączniku", true);
    // film YouTube osadzony na obcej stronie: zaślepka → kliknięcie → gra
    try {
      const sv = http.createServer((q, r) => { r.setHeader("content-type", "text/html; charset=utf-8"); r.end("<!doctype html><title>film</title><h1>Artykuł</h1><iframe width=640 height=360 src='https://www.youtube.com/embed/aqz-KE-bpKQ' allowfullscreen></iframe>"); });
      await new Promise((r) => sv.listen(0, "127.0.0.1", r)); sv.unref();
      p = await openPage(c, "http://127.0.0.1:" + sv.address().port + "/", 2500);
      const pos = await evalIn(c, p.sessionId, "(()=>{const f=[...document.querySelectorAll('iframe')].find(f=>/youtube/.test(f.getAttribute('src')||''));if(!f)return null;f.scrollIntoView({block:'center'});const r=f.getBoundingClientRect();return {fac:f.hasAttribute('srcdoc'),x:r.x+r.width/2,y:r.y+r.height/2}})()");
      if (pos) {
        await sleep(800);
        for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await c.send("Input.dispatchMouseEvent", { type, x: pos.x, y: pos.y }, p.sessionId);
        await sleep(6000);
        const tree = (await c.bidi("browsingContext.getTree", { root: p.sessionId })).contexts[0].children.filter((x) => /youtube/.test(x.url));
        const v = tree[0] && (await evalIn(c, tree[0].context, "(()=>{const v=document.querySelector('video');return {t:v?v.currentTime:-1,muted:v&&v.muted,txt:document.body.innerText.slice(0,80)}})()"));
        console.log("film osadzony: zaślepka", pos.fac, "po kliknięciu", JSON.stringify(v || null));
        if (!pos.fac) fails.push("osadzony film YouTube bez zaślepki"); else if (!v) fails.push("osadzony film YouTube nie otwiera się po kliknięciu"); // czy gra – bez wymogu: YouTube żąda logowania od serwerów GitHuba
      }
      else fails.push("test osadzonego filmu: brak ramki");
      await p.done(); sv.close();
    } catch (e) { console.log("film osadzony: pominięte", e.message.slice(0, 120)); }
    }
    if (only("youtube")) fails.push(...(await ytRazem(c, dir, 9370)));
    if (only("plynnosc")) for (const u of ["https://www.wp.pl/", "https://www.onet.pl/", "https://www.interia.pl/"]) try { // okna zgód po przewinięciu
      const r = await przewinTest(c, u);
      if (r.zastepcza) { console.log("::warning::przewijanie " + u + ": portal podał stronę zastępczą – " + r.opis); continue; } // ile portali musi się udać: ci-wyniki.mjs
      console.log("przewijanie", u, r.y, "okno:", r.ov);
      if (r.ov) fails.push(u + ": po przewinięciu stronę zasłania okno: " + r.ov);
      if (r.y < 1000) fails.push(u + ": strona się nie przewija (" + r.y + "; " + r.opis + ")");
    } catch (e) { console.log("przewijanie pominięte", u, e.message.slice(0, 100)); }
    if (process.env.FF_SHOT) { const s = await c.send("Page.captureScreenshot", {}, sw); fs.writeFileSync(process.env.FF_SHOT, Buffer.from(s.data, "base64")); }
    if (errs.size) { console.log("błędy skryptów wtyczki:\n   " + [...errs].join("\n   ")); fails.push("błędy skryptów wtyczki: " + [...errs].slice(0, 3).join(" | ")); }
  } finally { c.close(); proc.kill(); }
  for (const slow of [false, true]) if (only(slow ? "uspiony" : "wizyta")) fails.push(...(await firstVisit(dir, FIRST_SITES, slow, slow ? 9362 : 9361)));
  return fails;
}

// Wersja do sklepu Chrome tuż przed wysłaniem: czy się wczytuje, blokuje i ma działające okienko (pełne testy przeszła zwykła wersja, z której powstała)
async function sklepTest(dir) {
  const { proc, ws } = await launch(9371), c = await connect(ws), zle = [];
  try {
    const id = await loadExt(c, dir);
    await sleep(5000); // podłączenie do procesu w tle w chwili jego startu na zajętym komputerze zawieszało go na dobre (test stał bez końca)
    const s = await swSession(c, id);
    if (!s) return ["brak procesu w tle"];
    const want = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")).declarative_net_request.rule_resources.filter((r) => r.enabled).map((r) => r.id);
    let i = null;
    for (let n = 0; n < 25; n++) {
      i = await evalIn(c, s, `(async()=>{const d=chrome.declarativeNetRequest;const b=async(url,type)=>(await d.testMatchOutcome({url,type,initiator:"https://example.com"})).matchedRules.length;return {on:await d.getEnabledRulesets(),regex:(await d.getDynamicRules()).length,rek:await b("https://securepubads.g.doubleclick.net/tag/js/gpt.js","script"),zwykla:await b("https://example.org/app.js","script")}})()`).catch(() => null);
      if (i && i.regex) break;
      await sleep(1000);
    }
    console.log("sklep:", JSON.stringify(i && { zestawy: i.on.length + "/" + want.length, regex: i.regex, reklama: i.rek, zwykla: i.zwykla }));
    if (!i || !want.every((x) => i.on.includes(x)) || !i.regex) zle.push("reguły nie są włączone");
    else if (!i.rek || i.zwykla) zle.push("nie blokuje reklam albo blokuje zwykłe skrypty");
    const p = await openPage(c, "chrome-extension://" + id + "/popup.html", 2000);
    const o = await evalIn(c, p.sessionId, `({n:document.getElementById("n")?.textContent,t:document.body.innerText.length,f:document.getElementById("hFilters")?.textContent})`);
    console.log("okienko:", JSON.stringify(o));
    if (!(o.t > 100) || !o.f || o.f === "–") zle.push("okienko nie działa");
    await p.done();
    zle.push(...(await ytGlos(c, true))); // 3.56: do 3.55 wersja ze sklepu zostawiała YouTube wyciszony
  } finally { c.close(); proc.kill(); }
  return zle;
}

const [mode, ...args] = process.argv.slice(2);
if (/^(ff)?gate$/.test(mode) && args[1] && !["podstawy", "plynnosc", "wizyta", "uspiony", "youtube"].includes(args[1])) { console.log("nieznana część testów: " + args[1]); process.exit(2); }
if (mode === "gate") await gate(args[0], args[1]);
else if (mode === "sklep") { const f = await sklepTest(args[0]); if (f.length) { console.log("::error::Wersja do sklepu Chrome NIEUDANA: " + f.join(" | ")); process.exit(1); } console.log("Wersja do sklepu Chrome: OK"); process.exit(0); }
else if (mode === "wylacznik") { const f = await wylacznikTest(args[0], 9334); process.exit(f.length ? 1 : 0); }
else if (mode === "ffgate") { // bramka Firefoksa: ADK_BROWSER=firefox node ci-test.mjs ffgate <ext>
  const f = await ffGate(args[0], args[1]);
  if (f.length) { console.log("::error::Testy Firefoksa NIEUDANE: " + f.join(" | ")); process.exit(1); }
  console.log("Testy Firefoksa: OK");
  process.exit(0);
}
else if (mode === "ffdiag") { // Firefox: co działa, jakie błędy zgłasza – ADK_BROWSER=firefox node ci-test.mjs ffdiag <ext>
  const { proc, ws, log } = await launch(9350); const c = await connect(ws);
  const step = async (n, f) => { try { console.log("##", n, JSON.stringify(await f())); } catch (e) { console.log("##", n, "BŁĄD", e.message.slice(0, 300)); } };
  try {
    console.log("Firefox", c.version);
    const ext = []; c.on((m) => { if (m.method === "Log.entryAdded" && m.params.entry.level === "error" && /moz-extension/.test(JSON.stringify(m.params.entry))) ext.push(m.params.entry.text.slice(0, 160) + " @ " + m.params.entry.url.slice(-60)); });
    const errs = {}; c.on((m) => { if (m.method === "Network.loadingFailed") (errs[m.params.errorText] ||= []).push(m.params.url?.slice(0, 70)); });
    await step("zgody", () => acceptConsents(c, ["https://www.wp.pl/"]));
    await step("instalacja", () => loadExt(c, args[0])); await sleep(6000);
    await step("strona wtyczki", () => swSession(c));
    const sw = await swSession(c).catch(() => null);
    if (sw) {
      await step("uprawnienia", () => evalIn(c, sw, "chrome.permissions.getAll()"));
      await step("dnr", () => evalIn(c, sw, "(async()=>{const d=chrome.declarativeNetRequest;const y=await d.getDynamicRules();return {on:await d.getEnabledRulesets(),free:await d.getAvailableStaticRuleCount(),dyn:y.length,matched:!!d.getMatchedRules,regexVer:await chrome.storage.local.get('regexVer')}})()"));
      await step("webRequest", () => evalIn(c, sw, "(()=>{window.__e={};if(!chrome.webRequest)return 'brak';chrome.webRequest.onErrorOccurred.addListener(d=>{const k=d.error+' '+d.type;__e[k]=(__e[k]||0)+1},{urls:['<all_urls>']});return 'ok'})()"));
      await step("popup", () => evalIn(c, sw, "document.body.innerText.slice(0,600)"));
    }
    for (const u of (args[1] || "https://www.wp.pl/,https://www.onet.pl/,https://github.com/,https://www.youtube.com/watch?v=dQw4w9WgXcQ").split(",")) await step(u, async () => {
      const p = await openPage(c, u, 5000);
      const r = await evalIn(c, p.sessionId, "({t:document.body.innerText.length,g:!!window[Symbol.for('ytx.inject')],css:document.querySelectorAll('style').length,v:(()=>{const v=document.querySelector('video');return v?[v.currentTime,v.readyState,v.videoHeight]:null})(),h:localStorage.ytx_health||''})");
      const badge = sw ? await evalIn(c, sw, "(async()=>{const t=(await chrome.tabs.query({})).filter(x=>/^http/.test(x.url||''));return Promise.all(t.map(async x=>[x.url.slice(0,40),await chrome.action.getBadgeText({tabId:x.id})]))})()").catch((e) => e.message) : null;
      await p.done(); return { ...p.st, ...r, badge };
    });
    if (sw) await step("webRequest błędy", () => evalIn(c, sw, "window.__e"));
    for (const [k, v] of Object.entries(errs)) console.log("sieć", k, v.length, v.slice(0, 4).join(" | "));
    console.log("błędy z wtyczki:", ext.length, [...new Set(ext)].slice(0, 25).join("\n   "));
    console.log("--- konsola Firefoksa"); console.log(fs.readFileSync(log, "utf8").split("\n").filter((l) => /czysty|moz-extension|declarativeNet|Extension|rule/i.test(l)).map((l) => l.slice(0, 260)).slice(0, 60).join("\n"));
  } finally { c.close(); proc.kill(); }
}
else if (mode === "first") { // pierwsza wizyta klatka po klatce: node ci-test.mjs first <ext> [url,…]
  const sites = args[1] ? args[1].split(",") : FIRST_SITES, f = [];
  for (const slow of [false, true]) f.push(...(await firstVisit(args[0], sites, slow, slow ? 9342 : 9341)));
  console.log(f.length ? "NIEUDANE: " + f.join(" | ") : "Pierwsza wizyta: OK");
  if (f.length) process.exit(1);
}
else if (mode === "jezyk") { // 24 języki: node ci-test.mjs jezyk <ext>
  const { proc, ws } = await launch(9338); const c = await connect(ws);
  let f; try { const id = await loadExt(c, args[0]); await sleep(4000); f = await langTest(c, id, args[0]); } finally { c.close(); proc.kill(); }
  process.exit(f.length ? 1 : 0);
}
else if (mode === "kraje") { // listy krajów: node ci-test.mjs kraje <ext>
  process.exit((await krajeTest(args[0], +process.env.PORT || 9333)).length ? 1 : 0);
}
else if (mode === "pick") { // ręczne ukrywanie elementu: node ci-test.mjs pick <ext>
  const { proc, ws } = await launch(9339); const c = await connect(ws);
  try { const id = await loadExt(c, args[0]); await sleep(4000); const f = await pickTest(c, id); console.log(f.length ? "NIEUDANE: " + f.join(" | ") : "Ukrywanie ręczne: OK"); if (f.length) process.exitCode = 1; } finally { c.close(); proc.kill(); }
}
else if (mode === "yt") { // szybki test samego YouTube: node ci-test.mjs yt <ext>
  const { proc, ws } = await launch(9331); const c = await connect(ws);
  try { if (args[0]) { await loadExt(c, args[0]); await sleep(4000); } const f = await ytTest(c); console.log(f.length ? "NIEUDANE: " + f.join(" | ") : "YouTube: OK"); } finally { c.close(); proc.kill(); }
}
else if (mode === "ov") { // podgląd okien zasłaniających stronę: node ci-test.mjs ov <ext> <url>
  const { proc, ws } = await launch(9332); const c = await connect(ws);
  try {
    if (args[0] && args[0] !== "-") { await loadExt(c, args[0]); await sleep(4000); }
    const p = await openPage(c, args[1], 1500);
    for (let i = 0; i < 10; i++) {
      await c.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 800, y: 450, deltaX: 0, deltaY: 600 }, p.sessionId).catch(() => {});
      await sleep(1500);
      const o = await evalIn(c, p.sessionId, OVERLAY_PROBE + "").catch((e) => "err " + e.message);
      const b = await evalIn(c, p.sessionId, `[...document.querySelectorAll('button')].filter(b=>b.getClientRects().length&&/zgod|akcept|odrzu|ustawienia|zapisz|płac|przejdź/i.test(b.textContent)).map(b=>b.textContent.trim().slice(0,40)).join(' | ')`).catch(() => "");
      console.log(i, Math.round(await evalIn(c, p.sessionId, "scrollY")), JSON.stringify(o), "|| przyciski:", b);
      if (o && process.env.OV_PATH) console.log(await evalIn(c, p.sessionId, `(()=>{const W=innerWidth,H=innerHeight;for(const e of document.querySelectorAll('body *')){const cs=getComputedStyle(e);if(cs.position!=='fixed'||cs.display==='none'||cs.visibility==='hidden')continue;const r=e.getBoundingClientRect();if(r.width<W*0.4||r.height<H*0.25)continue;let ch=[],x=e;for(let k=0;k<6&&x;k++){ch.push(x.tagName+(x.id?'#'+x.id:'')+'.'+String(x.className).slice(0,40));x=x.parentElement}return ch.join(' < ')+' | iframes:'+[...e.querySelectorAll('iframe')].map(f=>f.src.slice(0,60)).join(',')}})()`));
    }
    console.log("health", await evalIn(c, p.sessionId, "localStorage.ytx_health||''").catch(() => ""));
  } finally { c.close(); proc.kill(); }
}
else if (mode === "sleep") { // usypianie kart: node ci-test.mjs sleep <ext>
  const { proc, ws } = await launch(9334); const c = await connect(ws);
  try {
    const id = await loadExt(c, args[0]); await sleep(3000);
    const sw = await swSession(c, id);
    await evalIn(c, sw, "chrome.storage.local.set({sleepMin: 1})");
    const a = await openPage(c, "https://example.com/", 500);
    const b = await openPage(c, "https://www.wikipedia.org/", 500);
    // karta z wpisanym tekstem – ma NIE zasnąć
    const d = await openPage(c, "https://www.google.com/search?q=test", 1500);
    await evalIn(c, d.sessionId, "(()=>{const t=document.querySelector('textarea,input[type=text],input:not([type])');if(!t)return 'brak pola';t.focus();return 'ok'})()");
    await c.send("Input.insertText", { text: "abc" }, d.sessionId).catch(() => {});
    await sleep(1000);
    await openPage(c, "https://example.org/", 500); // ostatnia otwarta = aktywna
    console.log("czekam 70 s…"); await sleep(70000);
    console.log(JSON.stringify(await evalIn(c, sw, "(async()=>{await sleepTabs();const t=await chrome.tabs.query({});return t.map(x=>({u:(x.url||'?').slice(0,40),la:Math.round((Date.now()-x.lastAccessed)/1000),active:x.active,discarded:x.discarded}))})()")));
    console.log(JSON.stringify(await evalIn(c, sw, "chrome.storage.local.get('slept')")));
  } finally { c.close(); proc.kill(); }
}
else if (mode === "bisect") { // który zestaw reguł psuje stronę: node ci-test.mjs bisect <ext> <url>
  const u = args[1];
  const { proc, ws } = await launch(9337); const c = await connect(ws);
  try {
    await acceptConsents(c, [u]);
    console.log("bez wtyczki", JSON.stringify(await healthCheck(c, u)));
    const id = await loadExt(c, args[0]); await sleep(5000);
    const sw = await swSession(c, id);
    const all = await evalIn(c, sw, "chrome.declarativeNetRequest.getEnabledRulesets()");
    console.log("wtyczka", JSON.stringify(await healthCheck(c, u)));
    await evalIn(c, sw, `chrome.declarativeNetRequest.updateEnabledRulesets({disableRulesetIds:${JSON.stringify(all)}})`);
    const dyn = await evalIn(c, sw, "chrome.declarativeNetRequest.getDynamicRules().then(r=>r.map(x=>x.id))");
    await evalIn(c, sw, `chrome.declarativeNetRequest.updateDynamicRules({removeRuleIds:${JSON.stringify(dyn)}})`);
    console.log("bez reguł sieci (kosmetyka+scriptlety)", JSON.stringify(await healthCheck(c, u)));
    for (const r of all) {
      await evalIn(c, sw, `chrome.declarativeNetRequest.updateEnabledRulesets({enableRulesetIds:["${r}"]})`);
      console.log("tylko", r, JSON.stringify(await healthCheck(c, u)));
      await evalIn(c, sw, `chrome.declarativeNetRequest.updateEnabledRulesets({disableRulesetIds:["${r}"]})`);
    }
  } finally { c.close(); proc.kill(); }
}
else if (mode === "broken") { // strony zepsute przez wtyczkę: node ci-test.mjs broken <ext> [url,… albo część np. 1/3]
  const [, nr, of] = /^(\d+)\/(\d+)$/.exec(args[1] || "") || [];
  const sites = nr ? BROKEN_SITES.filter((_, i) => i % of === nr - 1) : args[1] ? args[1].split(",") : BROKEN_SITES;
  const fails = [];
  // dwie przeglądarki naraz: bez wtyczki i z wtyczką (zgody w obu klikane jeszcze bez wtyczki)
  const przejdz = async (port, ext) => {
    const { proc, ws } = await launch(port); const c = await connect(ws), w = {};
    try {
      await acceptConsents(c, sites);
      if (ext) { await loadExt(c, ext); await sleep(5000); }
      for (const u of sites) w[u] = await healthCheck(c, u);
    } finally { c.close(); proc.kill(); }
    return w;
  };
  {
    const [base, zW] = await Promise.all([przejdz(9336, ""), przejdz(9346, args[0])]);
    for (const u of sites) {
      const r = zW[u], b = base[u];
      // zepsuta: wyraźnie mniej tekstu niż bez wtyczki i do tego więcej szarych zaślepek / mniej obrazów (fakt.pl 12.2026:
      // tekst 72%, obrazy 66%, zaślepki +50%) albo strona prawie pusta
      const bad = !r.err && b.text > 1500 && (r.text < b.text * 0.5 || (r.text < b.text * 0.85 && (r.skel > b.skel * 1.25 + 5 || r.imgs < b.imgs * 0.75)));
      console.log(bad ? "ZEPSUTA" : "ok     ", u.slice(0, 55), "bez:", JSON.stringify(b), "z wtyczką:", JSON.stringify(r));
      if (bad) fails.push(u);
    }
  }
  if (args[2]) fs.writeFileSync(args[2], JSON.stringify(fails));
  if (fails.length) { console.log("Strony zepsute przez wtyczkę: " + fails.join(" ")); if (!args[2]) process.exit(1); }
}
else if (mode === "timing") { // kiedy ukrywanie zaczyna działać: node ci-test.mjs timing <ext> [url,…]
  const sites = args[1] ? args[1].split(",") : FLASH_SITES.filter((u) => !u.includes("youtube"));
  const { proc, ws } = await launch(9338); const c = await connect(ws);
  try {
    await acceptConsents(c, sites);
    const id = await loadExt(c, args[0]); await sleep(5000);
    for (const pass of ["1. wizyta, uśpiony SW", "2. wizyta, uśpiony SW", "3. wizyta, aktywny SW"]) for (const u of sites) {
      if (!pass.includes("aktywny")) {
        const { targetInfos } = await c.send("Target.getTargets");
        for (const t of targetInfos) if (t.type === "service_worker" && t.url.includes(id)) await c.send("Target.closeTarget", { targetId: t.targetId }).catch(() => {});
        await sleep(400);
      }
      const { targetId } = await c.send("Target.createTarget", { url: "about:blank" });
      const { sessionId: s } = await c.send("Target.attachToTarget", { targetId, flatten: true });
      const ctx = [];
      const off = c.on((m) => { if (m.sessionId === s && m.method === "Runtime.executionContextCreated" && m.params.context.auxData?.type === "isolated" && m.params.context.origin?.includes(id)) ctx.push(m.params.context.id); });
      await c.send("Runtime.enable", {}, s); await c.send("Page.enable", {}, s);
      await c.send("Page.navigate", { url: u }, s).catch(() => {});
      await sleep(7000);
      const main = await evalIn(c, s, "(()=>{const n=performance.getEntriesByType('navigation')[0];const f=performance.getEntriesByName('first-contentful-paint')[0];return {fcp:f?Math.round(f.startTime):null,dcl:n?Math.round(n.domContentLoadedEventStart):null}})()").catch(() => ({}));
      let iso = {};
      for (const cid of ctx) {
        const r = await c.send("Runtime.evaluate", { expression: "({init:self.__ytxInitAt,cache:self.__ytxCacheMs,gen:self.__ytxGenAt})", returnByValue: true, contextId: cid }, s).catch(() => null);
        if (r && r.result && r.result.value && r.result.value.init !== undefined) { iso = r.result.value; break; }
      }
      off();
      console.log(pass, u.slice(0, 30).padEnd(30), "pierwszy obraz", main.fcp, "| DCL", main.dcl, "| CSS z pamięci", iso.cache ?? "-", "| CSS domeny", iso.init ?? "-", "| CSS ogólny", iso.gen ?? "-");
      await c.send("Target.closeTarget", { targetId }).catch(() => {});
    }
  } finally { c.close(); proc.kill(); }
}
else if (mode === "flash") { // miganie reklam na starcie: node ci-test.mjs flash <ext> [url,…]
  const sites = args[1] ? args[1].split(",") : FLASH_SITES;
  const { proc, ws } = await launch(9335); const c = await connect(ws);
  try {
    await acceptConsents(c, sites);
    const id = args[0] === "-" ? "" : await loadExt(c, args[0]); if (id) await sleep(5000);
    for (const cold of id ? [true, false] : [false]) for (const u of sites) {
      if (cold) { // uśpiony service worker (jak po 30 s bezczynności przeglądarki)
        const { targetInfos } = await c.send("Target.getTargets");
        for (const t of targetInfos) if (t.type === "service_worker" && t.url.includes(id)) await c.send("Target.closeTarget", { targetId: t.targetId }).catch(() => {});
        await sleep(500);
      }
      const r = await flashTest(c, u);
      console.log(cold ? "zimny" : "ciepły", u.slice(0, 50), JSON.stringify(r));
    }
  } finally { c.close(); proc.kill(); }
}
else if (mode === "mem") { // pamięć i dane stron: node ci-test.mjs mem <ext|-> [url,url…] [out.json]
  const sites = args[1] ? args[1].split(",") : MEM_SITES;
  const { proc, ws } = await launch(9333); const c = await connect(ws);
  const out = {};
  try {
    if (args[0] && args[0] !== "-") { await loadExt(c, args[0]); await sleep(5000); }
    await c.send("Network.setCookie", { name: "SOCS", value: "CAI", domain: ".youtube.com", path: "/", secure: true }).catch(() => {});
    for (const u of sites) {
      try {
        const p = await openPage(c, u, 4000);
        const s = p.sessionId;
        await c.send("Performance.enable", {}, s);
        for (let i = 0; i < 12; i++) { await c.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 800, y: 450, deltaX: 0, deltaY: 500 }, s).catch(() => {}); await sleep(400); }
        await sleep(4000);
        await c.send("HeapProfiler.collectGarbage", {}, s).catch(() => {});
        const m = Object.fromEntries((await c.send("Performance.getMetrics", {}, s)).metrics.map((x) => [x.name, x.value]));
        const fr = await evalIn(c, s, "document.querySelectorAll('iframe').length").catch(() => -1);
        if (process.env.MEM_TEXT) console.log("tekst:", await evalIn(c, s, "document.body.innerText.length"), "szare zaślepki:", await evalIn(c, s, "document.querySelectorAll('[class*=skeleton],[class*=placeholder]').length"));
        if (process.env.MEM_FRAMES) {
          const { frameTree } = await c.send("Page.getFrameTree", {}, s);
          const walk = (t, d = 0) => { const r = [" ".repeat(d) + (t.frame.url || "").slice(0, 110)]; for (const ch of t.childFrames || []) r.push(...walk(ch, d + 1)); return r; };
          console.log(walk(frameTree).join("\n"));
          const reqs = {};
          console.log("iframes DOM:", await evalIn(c, s, "[...document.querySelectorAll('iframe')].map(f=>(f.id||'')+' '+(f.src||'(bez src)').slice(0,80)+' '+f.offsetWidth+'x'+f.offsetHeight).join('\\n')"));
        }
        out[u] = { heapMB: +(m.JSHeapUsedSize / 1048576).toFixed(1), nodes: m.Nodes, docs: m.Documents, frames: m.Frames, iframes: fr, req: p.st.req, blocked: p.st.blocked, MB: +(p.st.bytes / 1048576).toFixed(1) };
        console.log(u.slice(0, 60), JSON.stringify(out[u]));
        await p.done();
      } catch (e) { console.log(u, "błąd", e.message); }
    }
    if (args[2]) fs.writeFileSync(args[2], JSON.stringify(out, null, 1));
  } finally { c.close(); proc.kill(); }
}
else if (mode === "koszt") await koszt(...args);
else if (mode === "artykuly") { // same artykuły: node ci-test.mjs artykuly <ext> <0|1>
  const { proc, ws } = await launch(9344); const c = await connect(ws);
  try { await loadExt(c, args[0]); await sleep(4000); const f = await articleTest(c, +args[1] || 0); console.log(f.length ? f.join(" | ") : "OK"); } finally { c.close(); proc.kill(); }
}
else if (mode === "ramki") { // sam test pustych ramek: node ci-test.mjs ramki <ext>
  const { proc, ws } = await launch(9343); const c = await connect(ws);
  try { await loadExt(c, args[0]); await sleep(4000); const f = await emptyTest(c); if (f.length) process.exitCode = 1; } finally { c.close(); proc.kill(); }
  process.exit();
}
else if (mode === "linki") { // sam test linków bez pośrednika: node ci-test.mjs linki <ext>
  const { proc, ws } = await launch(9344); const c = await connect(ws);
  try { const id = await loadExt(c, args[0]); await sleep(4000); const sw = await swSession(c, id), f = [...(await linkTest(c, sw)), ...(await prefetchTest(c, sw))]; if (f.length) process.exitCode = 1; } finally { c.close(); proc.kill(); }
  process.exit();
}
else if (mode === "glos") { // sama głośność YouTube: node ci-test.mjs glos <ext>
  const { proc, ws } = await launch(+process.env.PORT || 9346); const c = await connect(ws);
  try { await loadExt(c, args[0]); await sleep(4000); process.exitCode = (await ytGlos(c, args[1] === "sklep")).length ? 1 : 0; } finally { c.close(); proc.kill(); }
  process.exit();
}
else if (mode === "kafle") { // kafle rozpoznawane po napisie i pamięć stron: node ci-test.mjs kafle <ext>
  process.exit((await tileTest(args[0], 9345)).length ? 1 : 0);
}
else if (mode === "karty") { // karty otwarte, zanim ruszyła wtyczka: node ci-test.mjs karty <ext>
  process.exit((await kartyTest(args[0], 9346)).length ? 1 : 0);
}
else if (mode === "wstecz") { // powrót do poprzedniej strony z pamięci: node ci-test.mjs wstecz <ext>
  const { proc, ws } = await launch(9347), c = await connect(ws);
  await loadExt(c, args[0]); await sleep(5000); await wsteczTest(c);
  c.close(); proc.kill(); process.exit(0);
}
else if (mode === "perf") { if (!(await perf(...args))) process.exit(1); }
else if (mode === "compare") await compare(...args);
else { console.log("użycie: node ci-test.mjs gate <ext> | compare <ext> <ubol> <sites> <out.json>"); process.exit(2); }
process.exit(0);
