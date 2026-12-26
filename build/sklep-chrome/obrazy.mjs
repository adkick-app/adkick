// Obrazy do sklepu Chrome: node obrazy.mjs <wtyczka dist/chrome-sklep> <katalog> [języki po przecinku]
// zrzuty 1280×800 (po 4 na język), mały kafel 440×280, duży 1400×560, ikona 128×128 z marginesem. Okienko jest prawdziwe, strona obok to makieta.
import { spawn } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { JEZYKI, teksty } from "../jezyki.mjs";
const [, , EXT, OUT, lista] = process.argv, PORT = 9661, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LOGO = fs.readFileSync(new URL("../../site-src/logo.svg", import.meta.url), "utf8");
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "adkob-")), kop = fs.mkdtempSync(path.join(os.tmpdir(), "adkob-ext-")); fs.cpSync(EXT, kop, { recursive: true, filter: (p) => !/_metadata/.test(p) });
const p = spawn(process.env.CHROME_BIN || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", ["--headless=new", "--remote-debugging-port=" + PORT, "--user-data-dir=" + prof, "--no-first-run", "--enable-unsafe-extension-debugging", "about:blank"], { stdio: "ignore" });
let ws; for (let i = 0; i < 80; i++) try { ws = (await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()).webSocketDebuggerUrl; break; } catch (_) { await sleep(250); }
const k = new WebSocket(ws); await new Promise((r) => (k.onopen = r)); let n = 0; const P = new Map(); k.onmessage = (e) => { const m = JSON.parse(e.data); if (P.has(m.id)) { P.get(m.id)(m.result || m); P.delete(m.id); } };
const send = (method, params = {}, sessionId) => new Promise((r) => { const i = ++n; P.set(i, r); k.send(JSON.stringify({ id: i, method, params, sessionId })); });
const ev = async (s, e) => (await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true }, s)).result?.value;
const zrzut = async (s, w, h, przezr) => { if (przezr) await send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } }, s); return (await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: w, height: h, scale: 1 } }, s)).data; };
const karta = async (w, h, skala = 1) => { const { targetId } = await send("Target.createTarget", { url: "about:blank" }), { sessionId: s } = await send("Target.attachToTarget", { targetId, flatten: true }); await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: skala, mobile: false }, s); await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] }, s); await send("Page.enable", {}, s); return { s, targetId }; };
const strona = async (html, w, h, plik, przezr) => { const { s, targetId } = await karta(w, h); const { frameTree } = await send("Page.getFrameTree", {}, s); await send("Page.setDocumentContent", { frameId: frameTree.frame.id, html }, s); await sleep(250); fs.writeFileSync(plik, Buffer.from(await zrzut(s, w, h, przezr), "base64")); await send("Target.closeTarget", { targetId }); };
const { id } = await send("Extensions.loadUnpacked", { path: kop }); await sleep(3500);
const okienko = async (t, j, otw) => {
  const { s, targetId } = await karta(280, 600, 2);
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `(()=>{const t=${JSON.stringify({ ...t, jezyk: j })};chrome.i18n.getMessage=(k,a=[])=>(t[k]||"").replace(/\\$(\\d)/g,(_,n)=>a[n-1]??"");chrome.i18n.getUILanguage=()=>${JSON.stringify(j)}})()` }, s);
  await send("Page.navigate", { url: "chrome-extension://" + id + "/popup.html" }, s); await sleep(900);
  const h = await ev(s, `(()=>{const q=(i)=>document.getElementById(i);q('countRow').style.display='';q('n').textContent='37';q('site').textContent='example.com';q('siteHint').textContent=${JSON.stringify(t.tuOpis)};q('here').disabled=q('pick').disabled=false;q('here').setAttribute('aria-checked','true');q('wsp').hidden=true;q('extras').open=${otw};return document.body.scrollHeight})()`); await sleep(350);
  const d = await zrzut(s, 280, h); await send("Target.closeTarget", { targetId }); return { src: "data:image/png;base64," + d, h };
};
const e = (x) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const logo = (w) => LOGO.replace("<svg ", `<svg width="${w}" height="${w}" `);
const CSS = `*{box-sizing:border-box;margin:0}body{width:1280px;height:800px;overflow:hidden;font-family:"Segoe UI",system-ui,sans-serif;background:linear-gradient(135deg,#fbf6ec,#f3e6cf);color:#1c1c1c;padding:52px 64px}
.g{display:flex;align-items:center;gap:20px;margin-bottom:34px;min-height:96px}.g h1{font-size:34px;line-height:1.22;font-weight:700;letter-spacing:-.01em;max-width:1040px}.g svg{flex:none}
.okno{background:#fff;border-radius:12px;box-shadow:0 14px 44px rgba(70,40,10,.18);overflow:hidden;border:1px solid #e6dcc8}.pas{height:34px;background:#efeae0;display:flex;align-items:center;gap:7px;padding:0 14px}.pas i{width:10px;height:10px;border-radius:50%;background:#cfc6b6}
.l{height:11px;border-radius:5px;background:#dcd7cd;margin:9px 0}.t{height:20px;width:78%;border-radius:6px;background:#8b857a;margin-bottom:14px}.f{border-radius:8px;background:linear-gradient(135deg,#bcd3dd,#8fb1c0)}
.r{background:repeating-linear-gradient(45deg,#f8d7da,#f8d7da 12px,#f3c3c8 12px,#f3c3c8 24px);border-radius:8px;display:flex;align-items:center;justify-content:center;color:#a3202f;font-weight:700;font-size:20px;letter-spacing:.06em}`;
const tresc = (rekl) => `<div style="padding:20px">${rekl ? '<div class="r" style="height:74px;margin-bottom:16px">AD</div>' : ""}<div class="t"></div><div style="display:flex;gap:16px"><div style="flex:1"><div class="f" style="height:${rekl ? 118 : 168}px;margin-bottom:12px"></div>${'<div class="l"></div>'.repeat(rekl ? 3 : 6)}<div class="l" style="width:60%"></div>${rekl ? '<div class="r" style="height:66px;margin-top:12px">AD</div>' : ""}</div>${rekl ? '<div class="r" style="width:120px;height:300px">AD</div>' : ""}</div>${rekl ? "" : '<div class="t" style="margin-top:22px;width:55%"></div>' + '<div class="l"></div>'.repeat(3)}</div>`;
const okno = (rekl, w) => `<div class="okno" style="width:${w}px;height:500px"><div class="pas"><i></i><i></i><i></i></div>${tresc(rekl)}</div>`;
const dok = (j, tytul, srodek) => `<!doctype html><html lang="${j}"><meta charset="utf-8"><style>${CSS}</style><div class="g">${logo(72)}<h1>${e(tytul)}</h1></div>${srodek}`;
const cien = "border-radius:12px;box-shadow:0 18px 50px rgba(70,40,10,.28);border:1px solid #ddd0b8;display:block";
fs.mkdirSync(OUT, { recursive: true });
for (const j of lista ? lista.split(",") : JEZYKI) {
  const t = teksty(j), kat = path.join(OUT, j), a = await okienko(t, j, false), b = await okienko(t, j, true); fs.mkdirSync(kat, { recursive: true });
  await strona(dok(j, t.opis, `<div style="display:flex;align-items:center;justify-content:space-between">${okno(true, 520)}<div style="font-size:54px;color:#c9971f">→</div>${okno(false, 520)}</div>`), 1280, 800, path.join(kat, "1.png"));
  await strona(dok(j, t.sR5, `<div style="position:relative">${okno(false, 1152).replace("height:500px", "height:590px")}<img src="${a.src}" style="position:absolute;right:40px;top:22px;width:${Math.min(330, 330 * 540 / (a.h * 330 / 280))}px;${cien}"></div>`), 1280, 800, path.join(kat, "2.png"));
  const prz = (x, gl) => `<span style="font:600 17px 'Segoe UI';padding:9px 15px;border-radius:7px;background:${gl ? "#d4a843;color:#1d1d1d" : "#3a3a3a;color:#f2f2f2"}">${e(x)}</span>`;
  await strona(dok(j, t.zostala + " " + t.zostalaOpis + ".", `<div style="position:relative"><div class="okno" style="height:560px"><div class="pas"><i></i><i></i><i></i></div><div style="padding:26px 34px"><div class="t"></div>${'<div class="l"></div>'.repeat(4)}<div style="position:relative;margin:22px 0"><div class="r" style="height:130px">AD</div><div style="position:absolute;inset:-4px;border:4px solid #d4a843;background:rgba(212,168,67,.28);border-radius:10px"></div></div>${'<div class="l"></div>'.repeat(5)}</div></div>
    <div style="position:absolute;left:50%;bottom:34px;transform:translateX(-50%);background:#1f1f1f;color:#f2f2f2;padding:17px 20px;border-radius:12px;box-shadow:0 8px 36px rgba(0,0,0,.45);font-size:19px;white-space:nowrap"><div style="margin-bottom:14px">${e(t.pZazn)}</div><div style="display:flex;gap:10px">${prz(t.ukryj, 1)}${prz(t.pSzerzej)}${prz(t.pWezej)}${prz(t.pInny)}</div></div></div>`), 1280, 800, path.join(kat, "3.png"));
  await strona(dok(j, t.sR6, `<div style="display:flex;gap:56px;align-items:flex-start"><img src="${b.src}" style="height:${Math.min(590, b.h * 1.2)}px;${cien}"><ul style="font-size:25px;line-height:1.42;padding-left:28px;margin-top:14px">${["sR1", "sR2", "sR3"].map((x) => `<li style="margin-bottom:22px">${e(t[x])}</li>`).join("")}</ul></div>`), 1280, 800, path.join(kat, "4.png"));
}
const kafel = (w, h, l) => `<!doctype html><meta charset="utf-8"><style>*{margin:0}body{width:${w}px;height:${h}px;overflow:hidden;background:radial-gradient(circle at 50% 40%,#e01b33,#8d0a1c);display:flex;align-items:center;justify-content:center;gap:${l / 4}px;font-family:"Segoe UI",sans-serif}svg{filter:drop-shadow(0 6px 18px rgba(0,0,0,.35))}b{color:#fff;font-size:${l * .62}px;letter-spacing:-.02em}b span{color:#FFD978}</style>${logo(l)}<b>Ad<span>Kick</span></b>`;
await strona(kafel(440, 280, 104), 440, 280, path.join(OUT, "maly-kafel-440x280.png"));
await strona(kafel(1400, 560, 230), 1400, 560, path.join(OUT, "duzy-kafel-1400x560.png"));
await strona(`<!doctype html><style>*{margin:0}body{width:128px;height:128px;background:transparent}svg{position:absolute;left:16px;top:16px}</style>${logo(96)}`, 128, 128, path.join(OUT, "ikona-128.png"), true);
k.close(); p.kill(); process.exit(0);
