# AdKick - instalacja dla Chrome / Edge / Brave / Opera (Windows 10/11)
# Uruchom w PowerShell:  irm __PAGES__/zainstaluj.ps1 | iex
# Co robi: pobiera wtyczke do %LOCALAPPDATA%\AdKick\wtyczka, dodaje zadanie w Harmonogramie zadan,
# ktore co 5 minut sprawdza, czy jest nowa wersja, i ja instaluje. Ponowne uruchomienie naprawia aktualizacje.
# Odinstalowanie: irm __PAGES__/odinstaluj.ps1 | iex
param([string]$Folder = '')  # opcjonalnie: wlasny folder wtyczki, np. -Folder "$HOME\Desktop\AdKick"
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'  # bez paska postepu pobieranie w PowerShell 5.1 jest wielokrotnie szybsze
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
# Jezyk komunikatow: polski system = polski, kazdy inny = angielski
$PL = ((Get-UICulture).TwoLetterISOLanguageName -eq 'pl') -or ((Get-Culture).TwoLetterISOLanguageName -eq 'pl')
function L($p, $e) { if ($PL) { $p } else { $e } }
$Base = '__PAGES__'
$Dir = Join-Path $env:LOCALAPPDATA 'AdKick'
$Ext = Join-Path $Dir 'wtyczka'
$Task = 'AdKick - aktualizacja'
# Przejscie ze starej nazwy (Czysty Odtwarzacz): wtyczka zostaje w dotychczasowym folderze - przegladarka
# wczytuje ja z tej sciezki, wiec jej przeniesienie wymagaloby ponownego "Zaladuj rozpakowane".
$OldDir = Join-Path $env:LOCALAPPDATA 'CzystyOdtwarzacz'
$OldTask = 'Czysty Odtwarzacz - aktualizacja'
if (-not $Folder -and (Test-Path $OldDir)) {
  $of = Join-Path $OldDir 'folder.txt'
  if (Test-Path $of) { $Folder = (Get-Content $of -Raw).Trim() }
  elseif (Test-Path (Join-Path $OldDir 'wtyczka\manifest.json')) { $Folder = Join-Path $OldDir 'wtyczka' }
}
# Ponowne uruchomienie: wtyczka zostaje w swoim dotychczasowym folderze (np. na pulpicie), inaczej przegladarka
# dalej wczytywalaby stary folder, a aktualizacje trafialyby do nowego
$cfg = Join-Path $Dir 'folder.txt'
if (-not $Folder -and (Test-Path $cfg)) {
  $f = (Get-Content $cfg -Raw).Trim()
  if ($f -and (Test-Path (Join-Path $f 'manifest.json'))) { $Folder = $f }
}
Unregister-ScheduledTask -TaskName $OldTask -Confirm:$false -ErrorAction SilentlyContinue
if (Test-Path $OldDir) { Get-ChildItem $OldDir -Exclude 'wtyczka' | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue }
if ($Folder) { $Ext = $Folder }

Write-Host ''
Write-Host (L 'AdKick - instalacja' 'AdKick - installation') -ForegroundColor Yellow
New-Item -ItemType Directory -Force -Path $Dir | Out-Null
Set-Content -Path (Join-Path $Dir 'adres.txt') -Value $Base -Encoding ASCII
if ($Folder) { [IO.File]::WriteAllText((Join-Path $Dir 'folder.txt'), $Folder) } elseif (Test-Path (Join-Path $Dir 'folder.txt')) { Remove-Item (Join-Path $Dir 'folder.txt') }
# Pierwsza instalacja na tym komputerze bierze ten plik z GitHub Releases (GitHub zlicza tam sama liczbe pobran).
# Brak pliku albo inna suma kontrolna niz oczekiwana = kopia ze strony projektu.
$upd = Join-Path $Dir 'aktualizuj.ps1'
$mam = $false
if (-not (Test-Path $upd)) {
  try {
    Invoke-WebRequest '__REPO__/releases/latest/download/aktualizuj.ps1' -OutFile "$upd.nowy" -UseBasicParsing -TimeoutSec 60
    if ((Get-FileHash "$upd.nowy" -Algorithm SHA256).Hash -eq '__SHA_AKT__') { Move-Item "$upd.nowy" $upd -Force; $mam = $true }
  } catch {}
  Remove-Item "$upd.nowy" -Force -ErrorAction SilentlyContinue
}
if (-not $mam) { Invoke-WebRequest "$Base/aktualizuj.ps1" -OutFile $upd -UseBasicParsing }

$Again = Test-Path (Join-Path $Ext 'manifest.json')
Write-Host (L 'Pobieram najnowsza wersje...' 'Downloading the latest version...')
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Dir 'aktualizuj.ps1') -Teraz
if (-not (Test-Path (Join-Path $Ext 'manifest.json'))) { throw (L "Nie udalo sie pobrac wtyczki. Szczegoly: $Dir\aktualizacje.log" "Could not download the add-on. Details: $Dir\aktualizacje.log") }

# Automatyczne aktualizacje: co 5 minut i po zalogowaniu (bez okna)
$arg = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$Dir\aktualizuj.ps1`""
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\conhost.exe" -Argument "--headless $env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe $arg"  # samo -WindowStyle Hidden miga oknem terminala
$t1 = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(2) -RepetitionInterval (New-TimeSpan -Minutes 5)
$t2 = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$set = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 175) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $Task -Description 'Pobiera nowe wersje wtyczki AdKick' -Action $action -Trigger @($t1, $t2) -Settings $set -Force | Out-Null

Set-Clipboard -Value $Ext
Write-Host ''
if ($Again) {
  Write-Host (L 'Gotowe: wtyczka i automatyczne aktualizacje (co 5 minut) sa odswiezone.' 'Done: the add-on and its automatic updates (every 5 minutes) have been refreshed.') -ForegroundColor Green
  Write-Host (L 'Jesli AdKick jest juz w przegladarce: na stronie chrome://extensions kliknij przy nim strzalke odswiezania (tylko ten raz).' 'If AdKick is already in your browser: open chrome://extensions and click its refresh arrow (just this once).')
  Write-Host (L "Jesli go tam nie ma: 'Zaladuj rozpakowane' i wklej sciezke (jest w schowku): $Ext" "If it is not there: click 'Load unpacked' and paste this path (it is in your clipboard): $Ext")
  try { Start-Process 'chrome.exe' 'chrome://extensions' } catch { try { Start-Process 'msedge.exe' 'edge://extensions' } catch {} }
  return
}
Write-Host (L 'Gotowe. Zostal jeden krok w przegladarce (tylko raz):' 'Done. One step left in your browser (only once):') -ForegroundColor Green
Write-Host (L '  1. Otworz strone rozszerzen:  chrome://extensions  (Edge: edge://extensions)' '  1. Open the extensions page:  chrome://extensions  (Edge: edge://extensions)')
Write-Host (L '  2. Wlacz "Tryb dewelopera" (przelacznik w rogu strony)' '  2. Turn on "Developer mode" (a switch in the corner of the page)')
Write-Host (L '  3. Kliknij "Zaladuj rozpakowane" i wklej sciezke (jest juz w schowku, Ctrl+V):' '  3. Click "Load unpacked" and paste this path (already in your clipboard, Ctrl+V):')
Write-Host "     $Ext" -ForegroundColor Cyan
Write-Host (L '  4. Przypnij ikone wtyczki przy pasku adresu.' '  4. Pin the add-on icon next to the address bar.')
Write-Host (L 'Dalej wtyczka aktualizuje sie sama (co 5 minut sprawdza, czy jest nowa wersja).' 'From now on it updates by itself (it checks for a new version every 5 minutes).')
try { Start-Process 'chrome.exe' 'chrome://extensions' } catch { try { Start-Process 'msedge.exe' 'edge://extensions' } catch {} }
Start-Process explorer.exe $Dir
