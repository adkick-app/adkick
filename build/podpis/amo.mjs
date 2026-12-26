// Sklep Mozilli: podpisane zapytania do API. Klucze AMO_JWT_ISSUER / AMO_JWT_SECRET są tylko w sekretach repozytorium.
//  node amo.mjs wiek             ile dni temu wysłano ostatnią wersję do sklepu (sama liczba)
//  node amo.mjs adres <nazwa>    zmienia adres strony wtyczki w sklepie
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";

const API = "https://addons.mozilla.org/api/v5/addons/addon/3174712/"; // numer wtyczki nie zmienia się razem z adresem
const { AMO_JWT_ISSUER: iss, AMO_JWT_SECRET: tajny } = process.env;
const b64 = (x) => Buffer.from(JSON.stringify(x)).toString("base64url");
function klucz() { // jednorazowy, ważny minutę
  const iat = Math.floor(Date.now() / 1000), t = b64({ alg: "HS256", typ: "JWT" }) + "." + b64({ iss, jti: crypto.randomUUID(), iat, exp: iat + 60 });
  return "JWT " + t + "." + crypto.createHmac("sha256", tajny).update(t).digest("base64url");
}
export async function api(method, sciezka = "", body) {
  if (!iss || !tajny) throw new Error("brak kluczy do sklepu Mozilli");
  const json = body && !(body instanceof FormData);
  const r = await fetch(API + sciezka, { method, headers: { Authorization: klucz(), ...(json && { "Content-Type": "application/json" }) }, body: json ? JSON.stringify(body) : body, signal: AbortSignal.timeout(60000) });
  const t = await r.text();
  if (!r.ok) throw new Error(method + " " + sciezka + " " + r.status + " " + t.slice(0, 500));
  return t ? JSON.parse(t) : null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , co, nazwa] = process.argv;
  if (co === "wiek") {
    // bez wersji „unlisted” – to podpisy zwykłych wydań, kilka dziennie
    const w = (await api("GET", "versions/?filter=all_without_unlisted&page_size=5")).results[0];
    if (!w || w.channel !== "listed") throw new Error("brak wersji w sklepie");
    console.error("ostatnia wersja w sklepie:", w.version, w.file.status, w.file.created);
    console.log(Math.floor((Date.now() - new Date(w.file.created)) / 864e5 * 10) / 10);
  } else if (co === "adres" && /^[a-z][a-z0-9-]{2,29}$/.test(nazwa || "")) {
    console.log("adres:", (await api("PATCH", "", { slug: nazwa })).slug);
  } else { console.log("node amo.mjs wiek | adres <nazwa>"); process.exit(2); }
}
