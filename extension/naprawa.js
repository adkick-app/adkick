// Ukryta ramka otwierana przez cosmetic.js, gdy proces w tle jest z innej wersji niż pliki wtyczki (Chrome zostawia starą kopię
// background.js po podmianie plików przy zamkniętej przeglądarce). Skrypt na stronie nie może przeładować wtyczki, jej własna
// strona – może. Raz na wersję; gdy proces odpowiada właściwym numerem, nic się nie dzieje (także gdy ramkę wstawi obca strona).
(async () => {
  const v = chrome.runtime.getManifest().version;
  const { swFixed } = await chrome.storage.local.get({ swFixed: "" });
  if (swFixed === v) return;
  const w = await Promise.race([
    new Promise((r) => chrome.runtime.sendMessage({ type: "ytx-wersja" }, (x) => { void chrome.runtime.lastError; r(x && x.w); })),
    new Promise((r) => setTimeout(r, 4000)),
  ]);
  if (w === v || w === "dev") return;
  await chrome.storage.local.set({ swFixed: v, przeladAt: Date.now() });
  chrome.runtime.reload();
})();
