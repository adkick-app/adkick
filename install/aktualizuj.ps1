# AdKick - aktualizator (Harmonogram zadan: co 5 minut i przy logowaniu).
# 1) Pobiera latest.json; gdy jest nowsza wersja: zip -> sprawdzenie sumy SHA-256 -> rozpakowanie do "nowa".
# 2) Podmienia pliki wtyczki od razu, takze przy otwartej przegladarce: wtyczka od wersji 3.29 sama sie przeladowuje,
#    gdy zobaczy nowy build-stamp.json (kopiowany na koncu). Starsza wtyczka tego nie umie - wtedy czekamy, az zadna
#    przegladarka nie ma otwartego okna. Procesy w tle bez okna sie nie licza: Edge i Chrome zostaja w tle na stale
#    i aktualizacja nie instalowala sie nigdy.
# Parametr -Teraz: podmien od razu (uzywa instalator, gdy wtyczka nie jest jeszcze wczytana).
# Parametr -Czekaj: poczekaj (do 15 min), az zamkniesz przegladarke, i od razu zainstaluj nowa wersje.
param([switch]$Teraz, [switch]$Czekaj)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'  # bez paska postepu pobieranie w PowerShell 5.1 jest wielokrotnie szybsze
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Base = (Get-Content (Join-Path $Dir 'adres.txt') -Raw).Trim()
$Ext = Join-Path $Dir 'wtyczka'
# inny folder wtyczki (np. na pulpicie) - zapisany przez instalator w folder.txt
$cfg = Join-Path $Dir 'folder.txt'
if (Test-Path $cfg) { $f = (Get-Content $cfg -Raw).Trim(); if ($f) { $Ext = $f } }
$New = Join-Path $Dir 'nowa'
$Log = Join-Path $Dir 'aktualizacje.log'
$Browsers = 'chrome', 'msedge', 'brave', 'opera', 'vivaldi'
function Write-Log($m) {
  $line = (Get-Date -Format 's') + ' ' + $m
  Add-Content -Path $Log -Value $line
  if ((Get-Item $Log).Length -gt 200KB) { (Get-Content $Log -Tail 300) | Set-Content $Log }
}
function Write-Check($ok, $msg) {
  if (-not (Test-Path $Ext)) { return }
  $o = @{ v = 2; checked = (Get-Date).ToUniversalTime().ToString('o'); ok = $ok; msg = $msg } | ConvertTo-Json -Compress
  [IO.File]::WriteAllText((Join-Path $Ext 'update-check.json'), $o)
}
# Ostatnia zapora na komputerze uzytkownika: w paczce moga byc tylko pliki wtyczki (zadnych programow i skryptow Windows),
# a wtyczka nie moze dostac nowych uprawnien. Nowe uprawnienie = swiadome ponowne uruchomienie instalatora.
function Test-Package($folder) {
  $ok = '.js', '.json', '.css', '.html', '.png', '.svg', '.gif', '.txt', '.xml', '.mp3', '.mp4', ''
  $x = @(Get-ChildItem $folder -Recurse -File -Force | Where-Object { $ok -notcontains $_.Extension.ToLower() })
  if ($x.Count) { return "niedozwolony plik $($x[0].Name)" }
  $m = Get-Content (Join-Path $folder 'manifest.json') -Raw | ConvertFrom-Json
  $allowed = 'declarativeNetRequest', 'scripting', 'storage', 'activeTab', 'alarms', 'idle'
  $p = @(@($m.permissions) + @($m.optional_permissions) | Where-Object { $_ -and $allowed -notcontains $_ })
  if ($p.Count) { return "nowe uprawnienie $($p[0])" }
  if ($m.manifest_version -ne 3 -or $m.externally_connectable -or $m.update_url) { return 'niedozwolone pole w manifescie' }
  return ''
}
function Get-Stamp($folder) {
  $f = Join-Path $folder 'build-stamp.json'
  if (Test-Path $f) { return (Get-Content $f -Raw | ConvertFrom-Json).version }
  return ''
}
# czy trzeba czekac: zainstalowana wtyczka nie umie sie sama przeladowac, a przegladarka ma otwarte okno
function Test-Running {
  $bg = Join-Path $Ext 'background.js'
  if ((Test-Path $bg) -and (Select-String -Path $bg -Pattern 'chrome.runtime.reload()' -SimpleMatch -Quiet)) { return $false }
  return @(Get-Process -Name $Browsers -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 }).Count -gt 0
}
# podmiana plikow wtyczki na pobrana wczesniej wersje z folderu "nowa"
function Install-New {
  if (-not (Test-Path (Join-Path $New 'manifest.json'))) { return }
  if ((Get-Stamp $New) -eq (Get-Stamp $Ext)) { Remove-Item $New -Recurse -Force; return }
  New-Item -ItemType Directory -Force -Path $Ext | Out-Null
  # tuz po zamknieciu przegladarki pliki bywaja jeszcze zajete (takze przez OneDrive) - ponawiaj do 2 minut,
  # zeby nie zostawic wtyczki podmienionej w polowie
  for ($n = 1; $n -le 12; $n++) {
    & robocopy $New $Ext /MIR /XF update-check.json build-stamp.json /XD _metadata /R:1 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -lt 8) { break }
    if ($n -eq 12) { throw "robocopy blad $LASTEXITCODE" }
    Start-Sleep 8
  }
  # znacznik na samym koncu: wtyczka przeladuje sie dopiero, gdy wszystkie pliki sa na miejscu
  Copy-Item (Join-Path $New 'build-stamp.json') (Join-Path $Ext 'build-stamp.json') -Force
  Remove-Item $New -Recurse -Force
  Write-Log ("zainstalowano wersje " + (Get-Content (Join-Path $Ext 'manifest.json') -Raw | ConvertFrom-Json).version)
}
# Wlasne zadanie w Harmonogramie: start od razu po zalogowaniu (bez 30 s zwloki i bez czekania na siec - inaczej
# przegladarka otwarta zaraz po wlaczeniu komputera wyprzedzala instalacje) i dosc czasu na czekanie w tle.
function Update-Task {
  if ($Dir -ne (Join-Path $env:LOCALAPPDATA 'AdKick')) { return 15 }
  try {
    $t = Get-ScheduledTask -TaskName 'AdKick - aktualizacja' -ErrorAction Stop
    $rep = @($t.Triggers | Where-Object { $_.Repetition -and $_.Repetition.Interval })
    if ($t.Settings.ExecutionTimeLimit -ne 'PT2H55M' -or $t.Settings.RunOnlyIfNetworkAvailable -or @($rep | Where-Object { $_.Repetition.Interval -ne 'PT5M' }).Count) {
      foreach ($g in $rep) { $g.Repetition.Interval = 'PT5M' }
      $t.Settings.ExecutionTimeLimit = 'PT2H55M'
      $t.Settings.RunOnlyIfNetworkAvailable = $false
      foreach ($g in $t.Triggers) { if ($g.CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger') { $g.Delay = $null } }
      Set-ScheduledTask -InputObject $t | Out-Null
      Write-Log 'poprawiono ustawienia zadania'
      return 15  # ten przebieg ma jeszcze stary limit 20 minut
    }
    return 165
  } catch { return 15 }
}
try {
  # 0) wersja pobrana wczesniej: zainstaluj NAJPIERW, zanim zaczniemy czekac na siec (start komputera)
  if ($Teraz -or -not (Test-Running)) { try { Install-New } catch { Write-Log ("BLAD instalacji " + $_.Exception.Message) } }
  $waitMin = Update-Task
  # po zalogowaniu siec bywa gotowa dopiero po chwili
  for ($i = 0; $i -lt 12; $i++) { try { [void][Net.Dns]::GetHostEntry(([Uri]$Base).Host); break } catch { Start-Sleep 5 } }
  $latest = Invoke-RestMethod -Uri ("$Base/latest.json?t=" + [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()) -UseBasicParsing -TimeoutSec 60
  $cur = Get-Stamp $Ext
  # 1) pobierz i przygotuj nowa wersje (jesli jeszcze jej nie ma)
  if ($latest.stamp -ne $cur -and $latest.stamp -ne (Get-Stamp $New)) {
    $zip = Join-Path $Dir 'pobrane.zip'
    Invoke-WebRequest -Uri ("$Base/" + $latest.chrome) -OutFile $zip -UseBasicParsing -TimeoutSec 600
    $sha = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
    if ($sha -ne $latest.sha256) { throw "zla suma kontrolna ($sha)" }
    if (Test-Path $New) { Remove-Item $New -Recurse -Force }
    Expand-Archive -Path $zip -DestinationPath $New -Force
    Remove-Item $zip -Force
    if (-not (Test-Path (Join-Path $New 'manifest.json'))) { Remove-Item $New -Recurse -Force; throw 'w paczce brak manifest.json' }
    $bad = Test-Package $New
    if ($bad) { Remove-Item $New -Recurse -Force; throw "paczka odrzucona: $bad" }
    Write-Log ("pobrano wersje " + $latest.version)
  }
  Write-Check $true 'ok'
  # Bezpieczenstwo: aktualizator NIE pobiera i NIE podmienia samego siebie (ani zadnego innego skryptu).
  # Z sieci przychodzi tylko paczka wtyczki (dziala w piaskownicy przegladarki), nigdy kod uruchamiany w Windows.
  # Nowa wersja aktualizatora = ponowne uruchomienie instalatora przez uzytkownika.
  Remove-Item (Join-Path $Dir 'aktualizuj.nowy.ps1') -Force -ErrorAction SilentlyContinue
  # 2) podmien pliki wtyczki: od razu, gdy przegladarki sa zamkniete; inaczej czekaj w tle na ich zamkniecie
  if (Test-Path (Join-Path $New 'manifest.json')) {
    if ($Czekaj) { $waitMin = 15; Write-Host 'Nowa wersja jest gotowa. Zamknij przegladarke (wszystkie okna) - zainstaluje ja od razu...' -ForegroundColor Yellow }
    $limit = (Get-Date).AddMinutes($waitMin)
    while (-not $Teraz -and (Test-Running) -and (Get-Date) -lt $limit) { Start-Sleep 5 }
    if ($Teraz -or -not (Test-Running)) {
      Install-New
      Write-Check $true 'ok'  # pierwsza instalacja: folder wtyczki powstal dopiero teraz
      if ($Czekaj) { Write-Host 'Zainstalowano. Mozesz otworzyc przegladarke.' -ForegroundColor Green }
    }
  }
} catch {
  Write-Log ("BLAD " + $_.Exception.Message)
  Write-Check $false $_.Exception.Message
  exit 1
}
