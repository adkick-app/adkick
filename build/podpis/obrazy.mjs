// Logo i zrzuty ekranu na stronie wtyczki w sklepie Mozilli (sklep nie bierze ich z paczki). Uruchamia sklep-obrazy.yml.
//  node obrazy.mjs           próba: pokazuje podpisy i sprawdza klucz
//  node obrazy.mjs wyslij    wgrywa logo i 4 zrzuty, potem kasuje poprzednie zrzuty
//  node obrazy.mjs podpisy   poprawia tylko podpisy i kolejność zrzutów, które już są w sklepie
import fs from "node:fs";
import { JEZYKI, teksty, SKLEP, BEZ_SKLEPU } from "../jezyki.mjs";
import { api } from "./amo.mjs";

const plik = (f) => new URL(f, import.meta.url), wyslij = process.argv[2] === "wyslij";
const czysty = (x) => x.replace(/\*\*|`/g, "").replace(/\[(.+?)\]/g, "$1");
const PODPISY = [(t) => t.opis, (t) => t.sR5, (t) => t.zostala + " " + t.zostalaOpis + ".", (t) => t.sR6];
const podpisy = PODPISY.map((f) => Object.fromEntries(JEZYKI.filter((j) => !BEZ_SKLEPU.includes(j)).map((j) => [j === "en" ? "en-US" : SKLEP[j] || j, czysty(f(teksty(j)))])));
for (const p of podpisy) {
  if (Object.keys(p).length !== 20 || Object.values(p).some((x) => !x || x === "-" || /undefined/.test(x))) throw new Error("brak podpisu: " + JSON.stringify(p));
  console.log(p.pl, "|", p["en-US"], "|", p.de);
}

const obraz = (pole, f) => { const d = new FormData(); d.append(pole, new Blob([fs.readFileSync(plik(f))], { type: "image/png" }), f.split("/").pop()); return d; };

async function podpis(id, i, caption) {
  const p = await api("PATCH", `previews/${id}/`, { caption, position: i });
  console.log("zrzut", i + 1, "nr", id, "| kolejność", p.position, "| podpisy:", Object.keys(p.caption || {}).length);
}

const stan = await api("GET"), stare = stan.previews.map((p) => p.id);
console.log("sklep:", stan.slug, stan.status, "| ikona:", stan.icon_url, "| zrzuty:", stare.length);
if (wyslij) {
  await api("PATCH", "", obraz("icon", "../../extension/icons/128.png"));
  console.log("logo wgrane");
  for (const [i, caption] of podpisy.entries()) {
    const { id } = await api("POST", "previews/", obraz("image", `obrazy/${i + 1}.png`));
    await podpis(id, i, caption);
  }
  for (const id of stare) await api("DELETE", `previews/${id}/`);
}
if (process.argv[2] === "podpisy") {
  for (const [i, id] of [...stare].sort((a, b) => a - b).entries()) if (podpisy[i]) await podpis(id, i, podpisy[i]);
  console.log(JSON.stringify((await api("GET")).previews.map((p) => [p.id, p.position, Object.keys(p.caption || {}).length])));
}
