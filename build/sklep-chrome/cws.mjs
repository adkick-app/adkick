// Sklep Chrome: wysyłka wersji przez oficjalne API v2 (https://developer.chrome.com/docs/webstore/using-api).
// Klucz konta usługi (CWS_KLUCZ, plik JSON z Google Cloud) jest tylko w sekretach repozytorium, numer wydawcy w zmiennej CWS_WYDAWCA.
//  node cws.mjs czas <wersja>            czy wysłać teraz: tak | nie
//  node cws.mjs wyslij <paczka.zip> <wersja>   wgrywa paczkę i zgłasza ją do sprawdzenia
// PILNE=1 (tylko ręcznie, przy poważnym błędzie): wycofuje wersję czekającą na sprawdzenie i zgłasza nowszą – kolejka liczy się od nowa.
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import { pathToFileURL } from "node:url";

export const ID = "gklchdagcngogaafopembnioiheleppg";
const HOST = "https://chromewebstore.googleapis.com", TOKEN = "https://oauth2.googleapis.com/token", ZAKRES = "https://www.googleapis.com/auth/chromewebstore";
const b64 = (x) => Buffer.from(JSON.stringify(x)).toString("base64url");
const spij = (ms) => new Promise((r) => setTimeout(r, ms));
net.setDefaultAutoSelectFamilyAttemptTimeout(5000); // Node daje na połączenie tylko 250 ms na adres: chwilowe opóźnienie sieci = nieudana wysyłka i mail (28.12)
// Ponawiamy, gdy połączenie w ogóle nie powstało (nic nie dotarło do sklepu); odczyt stanu i logowanie także po zerwaniu i błędzie serwera.
const PRZERWY = [5, 15, 30, 60, 60].map((s) => s * 1000);
const bezPolaczenia = (e) => { const l = e?.cause?.errors || [e?.cause]; return l.length > 0 && l.every((x) => /^(connect|getaddrinfo)$/.test(x?.syscall) || x?.code === "UND_ERR_CONNECT_TIMEOUT"); };

export function wczytajKlucz(tekst) {
  let k; try { k = JSON.parse(tekst); } catch (_) { throw new Error("CWS_KLUCZ nie jest plikiem JSON"); } // bez treści klucza w komunikacie
  if (k.type !== "service_account" || !k.client_email || !k.private_key) throw new Error("CWS_KLUCZ nie jest kluczem konta usługi");
  return k;
}
export function podpis(k, teraz = Date.now()) {
  const iat = Math.floor(teraz / 1000), t = b64({ alg: "RS256", typ: "JWT" }) + "." + b64({ iss: k.client_email, scope: ZAKRES, aud: TOKEN, iat, exp: iat + 600 });
  return t + "." + crypto.sign("sha256", Buffer.from(t), k.private_key).toString("base64url");
}

// Każde wydanie idzie od razu. Wyjątki: Google jeszcze sprawdza poprzednie (następne wydanie za kilka godzin weźmie świeższe filtry)
// albo w sklepie jest już ta wersja. Po odrzuceniu niczego nie dosyłamy, dopóki człowiek nie sprawdzi powodu.
const nowsza = (a, b) => { const x = a.split(".").map(Number), y = (b || "0").split(".").map(Number); for (let i = 0; i < 4; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
const wersjaZ = (s) => s?.distributionChannels?.map((d) => d.crxVersion).filter(Boolean).reduce((a, b) => (nowsza(b, a) ? b : a), "0");
export function decyzja(st, wersja, pilne = false) {
  if (st.takenDown) return ["", "Google zdjął AdKick ze sklepu"];
  if (st.warned) return ["", "Google ostrzega o naruszeniu zasad sklepu"];
  const z = st.submittedItemRevisionStatus?.state;
  if (z === "PENDING_REVIEW" && !pilne) return ["nie", "Google jeszcze sprawdza poprzednią wersję"];
  if (z === "REJECTED") return ["", "Google odrzucił ostatnią wersję"];
  if (z === "STAGED") return ["", "zatwierdzona wersja czeka na ręczną publikację w panelu"];
  if (!st.publishedItemRevisionStatus && !z) return ["", "AdKick nie jest opublikowany w sklepie"];
  return nowsza(wersja, wersjaZ(st.publishedItemRevisionStatus)) ? ["tak", "wysyłamy"] : ["nie", "ta wersja już jest w sklepie"];
}

export function sklep(klucz, wydawca, pobierz = fetch, czekaj = spij) {
  if (!/^[\w-]{3,80}$/.test(wydawca || "")) throw new Error("zły numer wydawcy (CWS_WYDAWCA)");
  const nazwa = "publishers/" + wydawca + "/items/" + ID;
  let token;
  const zapytaj = async (co, url, opcje) => {
    const bezpieczne = opcje.method === "GET" || url === TOKEN;
    let r, t;
    for (let i = 0; ; i++) {
      let czemu;
      try {
        r = await pobierz(url, { ...opcje, signal: AbortSignal.timeout(180000) }); t = await r.text();
        if (!bezpieczne || (r.status < 500 && r.status !== 429)) break;
        czemu = r.status;
      } catch (e) {
        if (i >= PRZERWY.length || !(bezPolaczenia(e) || (bezpieczne && e instanceof TypeError))) throw e;
        czemu = e.cause?.code || e.message;
      }
      if (i >= PRZERWY.length) break;
      console.error(co + ": " + czemu + ", ponawiam za " + PRZERWY[i] / 1000 + " s");
      await czekaj(PRZERWY[i]);
    }
    if (!r.ok) throw new Error(co + ": " + r.status + " " + t.slice(0, 600));
    return t ? JSON.parse(t) : {};
  };
  const api = async (co, method, url, body, typ) => {
    token ||= (await zapytaj("logowanie", TOKEN, { method: "POST", body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: podpis(klucz) }) })).access_token;
    return zapytaj(co, url, { method, body, headers: { Authorization: "Bearer " + token, ...(typ && { "Content-Type": typ }) } });
  };
  const stan = () => api("stan", "GET", HOST + "/v2/" + nazwa + ":fetchStatus");
  return {
    stan,
    wycofaj: () => api("wycofanie", "POST", HOST + "/v2/" + nazwa + ":cancelSubmission", "{}", "application/json"),
    async wyslij(zip, wersja) {
      const w = await api("wgrywanie", "POST", HOST + "/upload/v2/" + nazwa + ":upload", zip, "application/zip");
      let s = w.uploadState;
      for (let i = 0; /IN_PROGRESS/.test(s) && i < 40; i++) { await czekaj(5000); s = (await stan()).lastAsyncUploadState; }
      if (s !== "SUCCEEDED") throw new Error("paczka nieprzyjęta: " + s);
      if (w.crxVersion && w.crxVersion !== wersja) throw new Error("sklep widzi inną wersję: " + w.crxVersion);
      const p = await api("zgłoszenie", "POST", HOST + "/v2/" + nazwa + ":publish", JSON.stringify({ publishType: "DEFAULT_PUBLISH" }), "application/json");
      for (const o of p.warningInfo?.warnings || []) console.log("uwaga ze sklepu:", o.reason, o.description);
      if (!/^(PENDING_REVIEW|PUBLISHED)$/.test(p.state)) throw new Error("zgłoszenie nieprzyjęte: " + p.state);
      return p.state;
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , co, a, b] = process.argv, wersja = co === "czas" ? a : b;
  if (!/^(czas|wyslij)$/.test(co || "") || !/^\d+(\.\d+){3}$/.test(wersja || "")) { console.log("node cws.mjs czas <wersja> | wyslij <paczka.zip> <wersja>"); process.exit(2); }
  const s = sklep(wczytajKlucz(process.env.CWS_KLUCZ), process.env.CWS_WYDAWCA);
  const st = await s.stan();
  console.error("w sklepie:", wersjaZ(st.publishedItemRevisionStatus), st.publishedItemRevisionStatus?.state || "-", "| zgłoszona:", st.submittedItemRevisionStatus?.state || "brak");
  const [odp, czemu] = decyzja(st, wersja, process.env.PILNE === "1");
  if (!odp) throw new Error(czemu); // czerwony przebieg = mail do właściciela
  console.error(czemu);
  if (co === "czas") console.log(odp);
  else if (odp === "tak") {
    if (st.submittedItemRevisionStatus?.state === "PENDING_REVIEW") { await s.wycofaj(); console.error("wycofano wersję czekającą na sprawdzenie"); }
    console.log("wysłano", wersja, "stan:", await s.wyslij(fs.readFileSync(a), wersja));
  }
}
