// Wersja do sklepu Chrome (dist/chrome-sklep) z gotowej wersji dla Chrome. Sklep wymaga jednego celu, najmniejszych uprawnień i zostawia
// aktualizacje przeglądarce, dlatego wypadają: usypianie kart, wybór jakości filmów, wczytywanie linków na zapas,
// samoaktualizacja i nieużywane uprawnienie „idle”. Fragmenty do wycięcia są w kodzie między //#POZA-SKLEPEM a //#KONIEC
// sound.js zostaje, bo cofa wyciszenie po przewiniętej reklamie, ale bez ustawiania 100% i tylko na www.youtube.com (3.56).
// (w HTML: <!--#POZA-SKLEPEM--> i <!--#KONIEC-->); wiersz „//#SKLEP: kod” działa tylko tutaj.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const DIR = path.dirname(fileURLToPath(import.meta.url));
export const ZBEDNE = ["quality.js", "naprawa.html", "naprawa.js", "update-check.json", "ff-badge.js"];
// okienko: filtry aktualizuje przeglądarka razem z wtyczką – bez ostrzeżeń o aktualizatorze (także w wersji dla sklepu Mozilli)
export const zeSklepu = (dir) => { const f = path.join(dir, "popup.js"), s = fs.readFileSync(f, "utf8"), W = "const ZE_SKLEPU = false;"; if (s.split(W).length !== 2) throw new Error("popup.js bez miejsca na znacznik sklepu"); fs.writeFileSync(f, s.replace(W, "const ZE_SKLEPU = true;")); };
export function buildSklep(SRC = path.resolve(DIR, "../dist/chrome"), OUT = path.resolve(DIR, "../dist/chrome-sklep")) {
  const TMP = OUT + ".tmp";
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.cpSync(SRC, TMP, { recursive: true, filter: (p) => !/[\\/]_metadata([\\/]|$)/.test(p) });
  for (const f of fs.readdirSync(TMP)) if (ZBEDNE.includes(f) || /^bg-[\d.]+\.js$/.test(f)) fs.rmSync(path.join(TMP, f));
  zeSklepu(TMP);
  for (const f of fs.readdirSync(TMP).filter((x) => /\.(js|html)$/.test(x))) {
    const p = path.join(TMP, f), s = fs.readFileSync(p, "utf8");
    if (!s.includes("#POZA-SKLEPEM")) continue;
    const w = s.replace(/^[ \t]*(?:\/\/|<!--)#POZA-SKLEPEM(?:-->)?\r?\n[\s\S]*?^[ \t]*(?:\/\/|<!--)#KONIEC(?:-->)?\r?\n/gm, "").replace(/^\/\/#SKLEP: /gm, "");
    if (/#(POZA-SKLEPEM|KONIEC|SKLEP)/.test(w)) throw new Error("znacznik bez pary w " + f);
    fs.writeFileSync(p, w);
  }
  const mf = path.join(TMP, "manifest.json"), m = JSON.parse(fs.readFileSync(mf, "utf8"));
  m.background.service_worker = "background.js";
  m.permissions = m.permissions.filter((p) => p !== "idle");
  for (const c of m.content_scripts) if (c.js) c.js = c.js.filter((f) => !ZBEDNE.includes(f));
  m.content_scripts = m.content_scripts.filter((c) => (c.js && c.js.length) || (c.css && c.css.length));
  for (const c of m.content_scripts) if ((c.js || []).includes("sound.js")) { c.matches = ["*://www.youtube.com/*"]; delete c.all_frames; } // tylko tam wtyczka wycisza reklamy
  for (const w of m.web_accessible_resources) w.resources = w.resources.filter((f) => !ZBEDNE.includes(f));
  fs.writeFileSync(mf, JSON.stringify(m, null, 2));
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.renameSync(TMP, OUT);
  return OUT;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(buildSklep(...process.argv.slice(2)));
