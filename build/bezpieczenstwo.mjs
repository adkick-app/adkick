// Ochrona przed podmianą u źródeł (3.30). Listy filtrów i silnik uBlocka przychodzą z internetu automatycznie co 6 h, więc
// włamanie do któregoś z tych projektów trafiłoby do wszystkich użytkowników. Dlatego:
//  1) reguły sieciowe mogą tylko blokować, przepuszczać, usuwać parametry z adresu i przekierowywać na pliki WEWNĄTRZ wtyczki;
//  2) na stronach banków, płatności, urzędów, poczty i logowania nie działają żadne skrypty z list;
//  3) nowy kod (silnik scriptletów, pliki zastępcze, reguły wstawiające kod na stronę) czeka w kwarantannie: wchodzi dopiero,
//     gdy ta sama treść jest u źródła od kilku dni. Podmianę zwykle wykrywa się i cofa w ciągu godzin.
// Stan kwarantanny (skrót → kiedy pierwszy raz widziany) leży na naszej stronie: kwarantanna.json. Brak pliku = wszystko nowe czeka.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const STATE = () => process.env.KWARANTANNA || path.join(DIR, "kwarantanna.json");
const DAY = 864e5;
export const DNI = { regula: 3, silnik: 7, plik: 7 };
export const skrot = (x) => crypto.createHash("sha256").update(x).digest("hex");

const load = () => { try { const o = JSON.parse(fs.readFileSync(STATE(), "utf8")); return o && typeof o === "object" ? o : {}; } catch (_) { return {}; } };
// Jedna budowa jednego rodzaju wpisów. ok(skrót) = treść odstała swoje; zapisz() usuwa wpisy, których już nie ma u źródła
export function kwarantanna(rodzaj, now = Date.parse(process.env.DATA_BUDOWY || "") || Date.now()) {
  const old = load()[rodzaj] || {}, cur = {};
  return {
    ok(h) {
      const t = Date.parse(old[h]);
      const first = t && t <= now ? t : now; // data z przyszłości albo uszkodzona = liczymy od nowa
      cur[h] = new Date(first).toISOString();
      return now - first >= DNI[rodzaj] * DAY;
    },
    zapisz() { const s = load(); s[rodzaj] = cur; fs.writeFileSync(STATE(), JSON.stringify(s, null, 1)); return Object.keys(cur).length; },
  };
}

// ---------- 1) Reguły sieciowe ----------
const RESP = new Set(["append content-security-policy", "append permissions-policy", "remove location", "remove refresh", "remove set-cookie"]);
const TYPES = new Set(["block", "allow", "allowAllRequests", "redirect", "modifyHeaders", "upgradeScheme"]);
// zwraca powód odrzucenia albo ""
export function zlaRegula(r, pliki) {
  const a = r && r.action;
  if (!a || !TYPES.has(a.type)) return "nieznany rodzaj";
  if (a.type === "redirect") {
    const d = a.redirect || {}, k = Object.keys(d);
    if (k.length !== 1) return "złożone przekierowanie";
    if (k[0] === "extensionPath") {
      const p = String(d.extensionPath).split(/[?#]/)[0];
      if (!/^\/(web_accessible_resources|war)\/[\w.-]+$/.test(p) || p.includes("..")) return "przekierowanie poza pliki wtyczki";
      return pliki && !pliki.has(p) ? "brak pliku zastępczego" : "";
    }
    if (k[0] === "transform") return Object.keys(d.transform).every((x) => x === "query" || x === "queryTransform" || x === "fragment") ? "" : "zmiana adresu serwera";
    // tylko kawałki pierwotnego adresu (\1, \2…), bez dopisanego serwera
    if (k[0] === "regexSubstitution") return /^\\[01]/.test(d.regexSubstitution) && !/[:@]|\/\//.test(d.regexSubstitution) ? "" : "przekierowanie na obcy adres";
    return "przekierowanie na obcy adres";
  }
  if (a.type === "modifyHeaders") {
    if ((a.requestHeaders || []).length) return "zmiana nagłówków zapytania";
    if (!(a.responseHeaders || []).every((h) => RESP.has(h.operation + " " + String(h.header).toLowerCase()))) return "niedozwolona zmiana nagłówków odpowiedzi";
  }
  return "";
}

// Lista stron oszustów (CERT) nie może odciąć tych serwisów, nawet gdyby ktoś podmienił ją u źródła: ani samej domeny, ani jej części nadrzędnej (np. "pl")
const CHRONIONE = ("google.com google.pl youtube.com googleapis.com gstatic.com googlevideo.com facebook.com fbcdn.net instagram.com whatsapp.com messenger.com x.com twitter.com tiktok.com linkedin.com reddit.com " +
  "wikipedia.org github.com github.io githubusercontent.com microsoft.com live.com office.com windows.net azurewebsites.net apple.com icloud.com amazon.com amazon.pl amazonaws.com cloudfront.net cloudflare.com pages.dev workers.dev akamaized.net fastly.net jsdelivr.net " +
  "wp.pl onet.pl interia.pl o2.pl gazeta.pl wyborcza.pl tvn24.pl tvp.pl polsatnews.pl rmf24.pl allegro.pl olx.pl otomoto.pl otodom.pl vinted.pl ceneo.pl empik.com mediaexpert.pl inpost.pl dpd.com.pl poczta-polska.pl " +
  "gov.pl com.pl net.pl org.pl edu.pl info.pl waw.pl co.uk home.pl nazwa.pl ovh.net cert.pl nask.pl zus.pl pkobp.pl ipko.pl mbank.pl santander.pl ing.pl pekao.com.pl aliorbank.pl bnpparibas.pl millennium.pl bankmillennium.pl credit-agricole.pl " +
  "blik.com payu.pl payu.com przelewy24.pl tpay.com paypal.com visa.com mastercard.com stripe.com revolut.com buycoffee.to netflix.com spotify.com steampowered.com mozilla.org").split(" ");
export const chroniona = (d) => !/\./.test(d) || CHRONIONE.some((c) => c === d || c.endsWith("." + d) || "www." + c === d);

// ---------- 2) Strony wrażliwe: bez skryptów z list ----------
export const WRAZLIWE = new RegExp("(^|\\.)(" + [
  "gov", "gov\\.[a-z]{2}", "mil", "bank", "[a-z0-9-]*bank[a-z0-9-]*\\.[a-z.]{2,6}", "epuap\\.pl", "obywatel\\.[a-z.]+", "zus\\.pl", "profilzaufany\\.pl", "nfz\\.[a-z.]+",
  "pkobp\\.pl", "ipko\\.pl", "pekao(24)?\\.[a-z.]+", "santander\\.[a-z.]+", "ing\\.pl", "ing\\.[a-z]{2,3}", "bnpparibas\\.[a-z.]+", "bosbank\\.pl", "inteligo\\.pl", "revolut\\.com", "wise\\.com", "n26\\.com",
  "paypal\\.[a-z.]+", "payu\\.[a-z.]+", "przelewy24\\.pl", "tpay\\.com", "dotpay\\.[a-z.]+", "stripe\\.com", "blik\\.com", "buycoffee\\.to", "visa\\.[a-z.]+", "mastercard\\.[a-z.]+", "americanexpress\\.com",
  "coinbase\\.com", "binance\\.com", "kraken\\.com", "zondacrypto\\.com",
  "accounts\\.google\\.com", "myaccount\\.google\\.com", "mail\\.google\\.com", "pay\\.google\\.com", "login\\.[a-z0-9.-]+", "logowanie\\.[a-z0-9.-]+", "appleid\\.apple\\.com", "icloud\\.com",
  "outlook\\.[a-z.]+", "live\\.com", "microsoftonline\\.com", "proton\\.me", "protonmail\\.com", "poczta\\.[a-z0-9.-]+", "1password\\.[a-z]+", "bitwarden\\.com", "lastpass\\.com",
].join("|") + ")$", "i");
export const wrazliwa = (host) => WRAZLIWE.test(String(host || "").replace(/\.\*$/, ".com"));

// ---------- 3) Reguły, które potrafią wstawić na stronę własny kod ----------
export const wstawiaKod = (nazwa) => /^(trusted-)?(replace-node-text|create-html)$|^trusted-set-attr$/.test(String(nazwa).replace(/\.js$/, ""));
