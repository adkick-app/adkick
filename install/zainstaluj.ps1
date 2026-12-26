# AdKick - instalacja dla Chrome / Edge / Brave / Opera (Windows 10/11)
# Uruchom w PowerShell:  irm __PAGES__/zainstaluj.ps1 | iex
# Co robi: pobiera wtyczke do %LOCALAPPDATA%\AdKick\wtyczka, dodaje zadanie w Harmonogramie zadan,
# ktore co 5 minut sprawdza, czy jest nowa wersja, i ja instaluje. Ponowne uruchomienie naprawia aktualizacje.
# Odinstalowanie: irm __PAGES__/odinstaluj.ps1 | iex
param([string]$Folder = '')  # opcjonalnie: wlasny folder wtyczki, np. -Folder "$HOME\Desktop\AdKick"
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'  # bez paska postepu pobieranie w PowerShell 5.1 jest wielokrotnie szybsze
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Base = '__PAGES__'
# Jezyk komunikatow = jezyk Windows; teksty ze strony projektu (UTF-8), a gdy ich brak - angielskie z tego pliku
$Txt = @{}
try {
  $lg = (Get-UICulture).TwoLetterISOLanguageName; if ($lg -eq 'no' -or $lg -eq 'nn') { $lg = 'nb' }
  $wc = New-Object Net.WebClient; $wc.Encoding = [Text.Encoding]::UTF8
  foreach ($l in $wc.DownloadString("$Base/jezyki/$lg.txt") -split "`n") { $p = $l.Trim() -split ' = ', 2; if ($p.Count -eq 2) { $Txt[$p[0]] = $p[1] } }
} catch {}
function T($k, $e) { if ($Txt[$k]) { $Txt[$k] } else { $e } }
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
Write-Host (T 'iInst' 'AdKick - installation') -ForegroundColor Yellow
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
Write-Host (T 'iPob' 'Downloading the latest version...')
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Dir 'aktualizuj.ps1') -Teraz
if (-not (Test-Path (Join-Path $Ext 'manifest.json'))) { throw ((T 'iBlad' 'Could not download the add-on. Details:') + " $Dir\aktualizacje.log") }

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
  Write-Host (T 'iOdsw' 'Done: the add-on and its automatic updates (every 5 minutes) have been refreshed.') -ForegroundColor Green
  Write-Host (T 'iJuz' 'If AdKick is already in your browser: open chrome://extensions and click its refresh arrow (just this once).')
  Write-Host ((T 'iNieMa' 'If it is not there: click "Load unpacked" and paste this path (it is in your clipboard):') + " $Ext")
  try { Start-Process 'chrome.exe' 'chrome://extensions' } catch { try { Start-Process 'msedge.exe' 'edge://extensions' } catch {} }
  return
}
Write-Host (T 'iGot' 'Done. One step left in your browser (only once):') -ForegroundColor Green
Write-Host ('  1. ' + (T 'i1' 'Open the extensions page:') + "  chrome://extensions  (Edge: edge://extensions)")
Write-Host ('  2. ' + (T 'i2' 'Turn on "Developer mode" (a switch in the corner of the page).') + "")
Write-Host ('  3. ' + (T 'i3' 'Click "Load unpacked" and paste this path (already in your clipboard, Ctrl+V):') + "")
Write-Host "     $Ext" -ForegroundColor Cyan
Write-Host ('  4. ' + (T 'i4' 'Pin the add-on icon next to the address bar.') + "")
Write-Host (T 'iDalej' 'From now on it updates by itself (it checks for a new version every 5 minutes).')
try { Start-Process 'chrome.exe' 'chrome://extensions' } catch { try { Start-Process 'msedge.exe' 'edge://extensions' } catch {} }
Start-Process explorer.exe $Dir
