// Logo i zrzuty ekranu na stronie wtyczki w sklepie Mozilli (sklep nie bierze ich z paczki). Uruchamia sklep-obrazy.yml.
//  node obrazy.mjs           próba: pokazuje podpisy i sprawdza klucz
//  node obrazy.mjs wyslij    wgrywa logo i 4 zrzuty, potem kasuje poprzednie zrzuty
import fs from "node:fs";
import crypto from "node:crypto";
import { JEZYKI, teksty, SKLEP, BEZ_SKLEPU } from "../jezyki.mjs";

const plik = (f) => new URL(f, import.meta.url), API = "https://addons.mozilla.org/api/v5/addons/addon/44d5a54b3ed6413dbc15/";
const { AMO_JWT_ISSUER: iss, AMO_JWT_SECRET: tajny } = process.env, wyslij = process.argv[2] === "wyslij";
const czysty = (x) => x.replace(/\*\*|`/g, "").replace(/\[(.+?)\]/g, "$1");
const PODPISY = [(t) => t.opis, (t) => t.sR5, (t) => t.zostala + " " + t.zostalaOpis + ".", (t) => t.sR6];
const podpisy = PODPISY.map((f) => Object.fromEntries(JEZYKI.filter((j) => !BEZ_SKLEPU.includes(j)).map((j) => [j === "en" ? "en-US" : SKLEP[j] || j, czysty(f(teksty(j)))])));
for (const p of podpisy) {
  if (Object.keys(p).length !== 20 || Object.values(p).some((x) => !x || x === "-" || /undefined/.test(x))) throw new Error("brak podpisu: " + JSON.stringify(p));
  console.log(p.pl, "|", p["en-US"], "|", p.de);
}

const b64 = (x) => Buffer.from(typeof x === "string" ? x : JSON.stringify(x)).toString("base64url");
function klucz() { // jednorazowy, ważny minutę
  const iat = Math.floor(Date.now() / 1000), t = b64({ alg: "HS256", typ: "JWT" }) + "." + b64({ iss, jti: crypto.randomUUID(), iat, exp: iat + 60 });
  return "JWT " + t + "." + crypto.createHmac("sha256", tajny).update(t).digest("base64url");
}
async function api(method, sciezka = "", body) {
  const json = body && !(body instanceof FormData);
  const r = await fetch(API + sciezka, { method, headers: { Authorization: klucz(), ...(json && { "Content-Type": "application/json" }) }, body: json ? JSON.stringify(body) : body });
  const t = await r.text();
  if (!r.ok) throw new Error(method + " " + sciezka + " " + r.status + " " + t.slice(0, 500));
  return t ? JSON.parse(t) : null;
}
const obraz = (pole, f) => { const d = new FormData(); d.append(pole, new Blob([fs.readFileSync(plik(f))], { type: "image/png" }), f.split("/").pop()); return d; };

const stan = await api("GET"), stare = stan.previews.map((p) => p.id);
console.log("sklep:", stan.slug, stan.status, "| ikona:", stan.icon_url, "| zrzuty:", stare.length);
if (wyslij) {
  await api("PATCH", "", obraz("icon", "../../extension/icons/128.png"));
  console.log("logo wgrane");
  for (const [i, caption] of podpisy.entries()) {
    const { id } = await api("POST", "previews/", obraz("image", `obrazy/${i + 1}.png`));
    await api("PATCH", `previews/${id}/`, { caption, position: i });
    console.log("zrzut", i + 1, "wgrany, nr", id);
  }
  for (const id of stare) await api("DELETE", `previews/${id}/`);
}
