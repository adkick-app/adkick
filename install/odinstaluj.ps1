# AdKick - odinstalowanie (Windows): usuwa zadanie aktualizacji i pliki.
# Wtyczke usun tez w przegladarce: chrome://extensions -> Usun.
foreach ($n in 'AdKick', 'CzystyOdtwarzacz') { Remove-Item (Join-Path $env:LOCALAPPDATA $n) -Recurse -Force -ErrorAction SilentlyContinue }
foreach ($t in 'AdKick - aktualizacja', 'Czysty Odtwarzacz - aktualizacja') { Unregister-ScheduledTask -TaskName $t -Confirm:$false -ErrorAction SilentlyContinue }
# Jezyk komunikatu = jezyk Windows (tekst ze strony projektu, zapas po angielsku)
$m = 'The update task and files have been removed. Now remove the add-on in chrome://extensions.'
try {
  $lg = (Get-UICulture).TwoLetterISOLanguageName; if ($lg -eq 'no' -or $lg -eq 'nn') { $lg = 'nb' }
  $wc = New-Object Net.WebClient; $wc.Encoding = [Text.Encoding]::UTF8
  if ($wc.DownloadString("__PAGES__/jezyki/$lg.txt") -match '(?m)^iUsun = ([^\r\n]+)') { $m = $Matches[1] }
} catch {}
Write-Host $m -ForegroundColor Green
