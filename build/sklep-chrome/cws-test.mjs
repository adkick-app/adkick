// Test wysyłki do sklepu Chrome bez sieci: udawany sklep sprawdza podpis, kolejność zapytań i decyzje. node build/sklep-chrome/cws-test.mjs
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { decyzja, sklep, wczytajKlucz, ID } from "./cws.mjs";

const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const klucz = wczytajKlucz(JSON.stringify({ type: "service_account", client_email: "test@test.invalid", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) }));
const wer = (v, state = "PUBLISHED") => ({ state, distributionChannels: [{ deployPercentage: 100, crxVersion: v }] });
const W = "3.55.26363.100", pub = wer("3.50.26360.1445");
const d = (st, v = W) => decyzja(st, v)[0];
assert.equal(d({ publishedItemRevisionStatus: pub }), "tak");
assert.equal(d({ publishedItemRevisionStatus: pub, submittedItemRevisionStatus: wer("3.54.1.1", "CANCELLED") }), "tak");
assert.equal(d({ publishedItemRevisionStatus: wer(W) }), "nie");
assert.equal(d({ publishedItemRevisionStatus: wer("3.55.26363.1000") }), "nie"); // liczby, nie napisy: 1000 > 100
assert.equal(d({ publishedItemRevisionStatus: pub, submittedItemRevisionStatus: wer("3.54.1.1", "PENDING_REVIEW") }), "nie");
assert.equal(decyzja({ publishedItemRevisionStatus: pub, submittedItemRevisionStatus: wer("3.54.1.1", "PENDING_REVIEW") }, W, true)[0], "tak"); // pilna poprawka
assert.equal(decyzja({ publishedItemRevisionStatus: pub, submittedItemRevisionStatus: wer("3.54.1.1", "REJECTED") }, W, true)[0], "");
for (const zly of [{ submittedItemRevisionStatus: wer("3.54.1.1", "REJECTED") }, { submittedItemRevisionStatus: wer("3.54.1.1", "STAGED") }, { takenDown: true }, { warned: true }]) assert.equal(d({ publishedItemRevisionStatus: pub, ...zly }), "");
assert.equal(d({}), "");

const udawany = (o = {}) => {
  const log = []; let pytan = 0;
  const f = async (url, { method, body, headers = {} }) => {
    const u = new URL(url), odp = (j, status = 200) => new Response(JSON.stringify(j), { status });
    log.push(method + " " + u.pathname);
    if (o.siec?.re.test(u.pathname) && o.siec.razy-- > 0) { if (o.siec.status) return odp({}, o.siec.status); throw new TypeError("fetch failed", { cause: o.siec.cause }); }
    if (u.host === "oauth2.googleapis.com") {
      const [a, b, c] = body.get("assertion").split("."), t = JSON.parse(Buffer.from(b, "base64url"));
      assert.ok(crypto.verify("sha256", Buffer.from(a + "." + b), publicKey, Buffer.from(c, "base64url")), "podpis");
      assert.equal(t.scope, "https://www.googleapis.com/auth/chromewebstore"); assert.ok(t.exp - t.iat <= 3600);
      return odp({ access_token: "tok" });
    }
    assert.equal(u.host, "chromewebstore.googleapis.com"); assert.equal(headers.Authorization, "Bearer tok");
    if (u.pathname.endsWith(":upload")) { assert.equal(body.toString(), "paczka"); return o.blad ? odp({ error: "x" }, 400) : odp({ crxVersion: o.wersja, uploadState: o.wolno ? "IN_PROGRESS" : "SUCCEEDED" }); }
    if (u.pathname.endsWith(":publish")) return odp({ state: o.stan || "PENDING_REVIEW" });
    return odp({ lastAsyncUploadState: ++pytan < 3 ? "IN_PROGRESS" : o.wolno });
  };
  return { log, s: sklep(klucz, "wydawca-1", f, async () => {}) };
};
const P = "/v2/publishers/wydawca-1/items/" + ID, zip = Buffer.from("paczka");
let t = udawany({ wersja: W });
assert.equal(await t.s.wyslij(zip, W), "PENDING_REVIEW");
assert.deepEqual(t.log, ["POST /token", "POST /upload" + P + ":upload", "POST " + P + ":publish"]);
t = udawany({ wolno: "SUCCEEDED" }); await t.s.wyslij(zip, W); assert.equal(t.log.filter((x) => x.endsWith(":fetchStatus")).length, 3);
for (const [o, re] of [[{ blad: 1 }, /wgrywanie: 400/], [{ wolno: "FAILED" }, /paczka nieprzyjęta/], [{ wersja: "1.0" }, /inną wersję/]]) { t = udawany(o); await assert.rejects(t.s.wyslij(zip, W), re); assert.ok(!t.log.some((x) => x.endsWith(":publish")), "zgłoszenie mimo błędu"); }
await assert.rejects(udawany({ stan: "REJECTED" }).s.wyslij(zip, W), /nieprzyjęte/);
t = udawany(); await t.s.wycofaj(); assert.deepEqual(t.log, ["POST /token", "POST " + P + ":cancelSubmission"]);
// kłopoty z siecią: bez połączenia ponawia wszystko, po zerwaniu tylko odczyt i logowanie (paczka ani zgłoszenie nie mogą pójść dwa razy)
const brak = { errors: [{ syscall: "connect", code: "ETIMEDOUT" }, { syscall: "connect", code: "ENETUNREACH" }] }, zerwane = { syscall: "read", code: "ECONNRESET" };
const ile = (re) => t.log.filter((x) => re.test(x)).length;
for (const re of [/token/, /:upload/, /:publish/]) { t = udawany({ wersja: W, siec: { re, razy: 2, cause: brak } }); assert.equal(await t.s.wyslij(zip, W), "PENDING_REVIEW"); assert.equal(ile(re), 3); }
for (const x of [{ cause: zerwane }, { status: 503 }]) {
  t = udawany({ siec: { re: /:fetchStatus/, razy: 2, ...x } }); await t.s.stan(); assert.equal(ile(/:fetchStatus/), 3);
  for (const re of [/:upload/, /:publish/]) { t = udawany({ wersja: W, siec: { re, razy: 1, ...x } }); await assert.rejects(t.s.wyslij(zip, W)); assert.equal(ile(re), 1); }
}
t = udawany({ siec: { re: /token/, razy: 99, cause: brak } }); await assert.rejects(t.s.stan(), /fetch failed/); assert.equal(ile(/token/), 6);
t = udawany({ siec: { re: /:fetchStatus/, razy: 99, status: 503 } }); await assert.rejects(t.s.stan(), /stan: 503/);
assert.throws(() => wczytajKlucz("tajne{"), (e) => !/tajne/.test(e.message)); assert.throws(() => wczytajKlucz("{}")); assert.throws(() => sklep(klucz, "../x"));
console.log("wysyłka do sklepu Chrome: OK");
