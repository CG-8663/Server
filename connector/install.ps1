# The connector for a Windows computer (PowerShell 5.1+ or 7+). Written by kdegeek (#868).
# Runs as the person signed in, from a scheduled task: started at sign-in, and checked every few
# minutes so it's back on its own after a crash, sleep or lost network. It stays on until you turn it
# off on this PC (Start menu: "My Own Data Center connector - Turn off"). No Administrator prompt.
# What it can do on Windows: the terminal, files (read, move, delete), power, and remote desktop
# (through TightVNC, which this offers to install, set to accept connections from this PC only).
# Disks, backups and services need Linux.
param(
    [string]$Server = "",
    [string]$Ca = "",
    [string]$Token = "",
    [string]$Allow = "",
    [string]$Source = "https://raw.githubusercontent.com/MyOwnDataCenter/server",
    [switch]$Uninstall
)

$ErrorActionPreference = "Stop"
# Windows PowerShell 5.1 offers only TLS 1.0/1.1 unless told otherwise; the server and GitHub need 1.2+.
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
$TaskName = "OmarchyConnector"
$InstallDir = Join-Path $env:LOCALAPPDATA "omarchy-connector"
$AgentPath = Join-Path $InstallDir "agent.py"
$CaPath = Join-Path $InstallDir "server-ca.crt"
$MenuDir = Join-Path ([Environment]::GetFolderPath("Programs")) "My Own Data Center"

Write-Host ""
Write-Host "My Own Data Center connector for Windows" -ForegroundColor Cyan

if ($Uninstall) {
    Write-Host "Removing My Own Data Center connector..."
    try { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue } catch {}
    try { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue } catch {}
    Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine -like "*omarchy-connector*agent.py*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    if (Test-Path $MenuDir) { Remove-Item -Recurse -Force $MenuDir -ErrorAction SilentlyContinue }
    if (Test-Path $InstallDir) {
        Remove-Item -Recurse -Force $InstallDir -ErrorAction SilentlyContinue
    }
    Write-Host "My Own Data Center connector removed."
    exit 0
}

if (-not $Server -or -not $Ca -or -not $Token) {
    Write-Error "Usage: install.ps1 -Server https://<host>:7780 -Ca <sha256> -Token <code...> [-Allow terminal,desktop,manage,files]"
    exit 1
}

$Server = $Server.TrimEnd("/")
$Source = $Source.TrimEnd("/")
$ExpectedCa = ($Ca -replace "[^0-9a-fA-F]", "").ToLowerInvariant()
if ($ExpectedCa.Length -ne 64) {
    Write-Error "Invalid -Ca SHA-256 fingerprint"
    exit 1
}

# Locate Python 3.8+. "python" in WindowsApps is only Windows' shortcut to the Microsoft Store (it
# opens the Store and prints nothing), so it doesn't count.
function Find-Python {
    foreach ($cand in @("python", "python3", "py")) {
        foreach ($cmd in @(Get-Command $cand -All -ErrorAction SilentlyContinue)) {
            if (-not $cmd.Source -or $cmd.Source -like "*\WindowsApps\*") { continue }
            $ver = & $cmd.Source -c "import sys; print(sys.version_info >= (3, 8))" 2>$null
            if ($ver -eq "True") { return $cmd.Source }
        }
    }
    return $null
}
Write-Host "Looking for Python 3.8 or newer ..."
$Python = Find-Python
if (-not $Python -and (Get-Command winget -ErrorAction SilentlyContinue)) {
    $answer = Read-Host "The connector needs Python, which isn't on this PC. Install Python 3.12 now? [Y/n]"
    if ($answer -notmatch "^(n|no)$") {
        winget install --id Python.Python.3.12 -e --scope user --silent --accept-package-agreements --accept-source-agreements
        $env:Path = [Environment]::GetEnvironmentVariable("Path", "User") + ";" + [Environment]::GetEnvironmentVariable("Path", "Machine")
        $Python = Find-Python
    }
}
if (-not $Python) {
    Write-Error "Python 3.8+ is required. Install it from https://www.python.org or with: winget install Python.Python.3.12, then run this command again."
    exit 1
}
Write-Host "Using $Python"

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

# Download and pin the server CA certificate (verify DER SHA-256 fingerprint against -Ca).
$CaUrl = "$Server/api/tls/ca.crt"
Write-Host "Fetching server certificate from $CaUrl ..."
# Through Python, not .NET: Windows' own TLS can fail against this server outright ("The underlying
# connection was closed"). The certificate isn't trusted yet here; its fingerprint is checked below.
$CaFile = Join-Path $InstallDir "server-ca.download"
$CaFetch = "import ssl,sys,urllib.request as u; open(sys.argv[2],'wb').write(u.build_opener(u.ProxyHandler({}),u.HTTPSHandler(context=ssl._create_unverified_context())).open(sys.argv[1],timeout=30).read())"
& $Python -c $CaFetch $CaUrl $CaFile
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $CaFile)) {
    Write-Error "Couldn't get the server certificate from $CaUrl"
    exit 1
}
$CaBytes = [System.IO.File]::ReadAllBytes($CaFile)
Remove-Item -Force $CaFile -ErrorAction SilentlyContinue

$CaPem = [System.Text.Encoding]::UTF8.GetString($CaBytes)
$PemMatch = [regex]::Match($CaPem, "-----BEGIN CERTIFICATE-----(.*?)-----END CERTIFICATE-----", [System.Text.RegularExpressions.RegexOptions]::Singleline)
if (-not $PemMatch.Success) {
    Write-Error "Downloaded server CA is not a valid PEM certificate"
    exit 1
}
$DerBytes = [System.Convert]::FromBase64String(($PemMatch.Groups[1].Value -replace "\s+", ""))
$sha = [System.Security.Cryptography.SHA256]::Create()
$ActualCa = ([System.BitConverter]::ToString($sha.ComputeHash($DerBytes)) -replace "-", "").ToLowerInvariant()
if ($ActualCa -ne $ExpectedCa) {
    Write-Error "Server certificate fingerprint mismatch! Expected $ExpectedCa, got $ActualCa"
    exit 1
}
[System.IO.File]::WriteAllBytes($CaPath, $CaBytes)

# Download agent.py and verify it is valid Python before running. From GitHub (the usual source),
# or, when this server was installed from a folder, from the server itself: then only over a
# connection whose certificate comes from the server certificate pinned above.
if ($Source -match "/api/connector$") {
    # Through Python, with the same check the connector itself uses: only a server whose certificate
    # comes from the authority pinned above. (Not .NET: its certificate checks differ between Windows
    # PowerShell 5.1 and PowerShell 7, and PowerShell 7.5 no longer compiles the old code.)
    $AgentUrl = "$Source/agent.py"
    $FetchPath = Join-Path $InstallDir "fetch.py"
    $Fetch = @'
import ssl, sys, urllib.request
ctx = ssl.create_default_context(cafile=sys.argv[2])
ctx.check_hostname = False
strict = getattr(ssl, 'VERIFY_X509_STRICT', 0)
if strict:
    ctx.verify_flags &= ~strict
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), urllib.request.HTTPSHandler(context=ctx))
try:
    with opener.open(sys.argv[1], timeout=60) as r:
        data = r.read()
except Exception as e:
    sys.exit("Couldn't download the connector from %s: %s" % (sys.argv[1], getattr(e, 'reason', e)))
with open(sys.argv[3], 'wb') as f:
    f.write(data)
'@
    Set-Content -Path $FetchPath -Value $Fetch -Encoding ASCII
    Write-Host "Downloading connector from $AgentUrl ..."
    & $Python $FetchPath $AgentUrl $CaPath $AgentPath
    $FetchExit = $LASTEXITCODE
    Remove-Item -Force $FetchPath -ErrorAction SilentlyContinue
    if ($FetchExit -ne 0) {
        Write-Error "Downloading the connector failed (exit $FetchExit)"
        exit 1
    }
} else {
    $AgentUrl = "$Source/main/connector/agent.py"
    Write-Host "Downloading connector from $AgentUrl ..."
    Invoke-WebRequest -Uri $AgentUrl -OutFile $AgentPath -UseBasicParsing
}
& $Python -c "import ast, sys; ast.parse(open(sys.argv[1], 'rb').read())" $AgentPath
if ($LASTEXITCODE -ne 0) {
    Remove-Item -Force $AgentPath -ErrorAction SilentlyContinue
    Write-Error "Downloaded connector script failed syntax verification"
    exit 1
}

# Remote desktop: Windows has nothing built in that the connector can share, so it uses TightVNC (free,
# GPL). Installed once with the owner's OK (one Windows permission prompt), set to accept connections
# from this PC only, with a random password the connector reads from TightVNC's settings and never sends
# anywhere. A TightVNC that is already installed is left exactly as it is.
$WantsDesktop = (-not $Allow) -or (($Allow -split ",") -contains "desktop")
if ($WantsDesktop -and -not (Test-Path "HKLM:\SOFTWARE\TightVNC\Server")) {
    Write-Host ""
    Write-Host "Remote desktop on Windows uses TightVNC, a free screen sharing program."
    Write-Host "It will accept connections from this PC only; the connector signs in to it and shows your screen in My Own Data Center."
    $answer = Read-Host "Install TightVNC for remote desktop? Windows asks for permission once [Y/n]"
    if ($answer -notmatch "^(n|no)$") {
        if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
            Write-Warning "winget isn't on this PC, so TightVNC wasn't installed. Install TightVNC from https://www.tightvnc.com, then run this command again."
        } else {
            $Setup = @'
$ErrorActionPreference = "Stop"
winget install --id GlavSoft.TightVNC -e --silent --accept-package-agreements --accept-source-agreements --override "/quiet /norestart ADDLOCAL=Server"
$Key = "HKLM:\SOFTWARE\TightVNC\Server"
for ($i = 0; $i -lt 60 -and -not (Test-Path $Key); $i++) { Start-Sleep -Milliseconds 500 }
if (-not (Test-Path $Key)) { throw "TightVNC didn't install." }
# VNC passwords are 8 characters, stored obscured with the fixed key every VNC server uses.
function New-Password {
    $chars = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    $bytes = New-Object byte[] 8
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    -join ($bytes | ForEach-Object { $chars[$_ % $chars.Length] })
}
function Get-Obscured([string]$text) {
    $des = [Security.Cryptography.DES]::Create()
    $des.Mode = [Security.Cryptography.CipherMode]::ECB
    $des.Padding = [Security.Cryptography.PaddingMode]::None
    $des.Key = [byte[]](0xe8, 0x4a, 0xd6, 0x60, 0xc4, 0x72, 0x1a, 0xe0)
    $plain = New-Object byte[] 8
    $t = [Text.Encoding]::ASCII.GetBytes($text)
    [Array]::Copy($t, $plain, [Math]::Min(8, $t.Length))
    $des.CreateEncryptor().TransformFinalBlock($plain, 0, 8)
}
Set-ItemProperty -Path $Key -Name Password -Type Binary -Value (Get-Obscured (New-Password))
Set-ItemProperty -Path $Key -Name ControlPassword -Type Binary -Value (Get-Obscured (New-Password))
foreach ($n in "UseVncAuthentication", "UseControlAuthentication", "LoopbackOnly", "AllowLoopback", "AcceptRfbConnections") { Set-ItemProperty -Path $Key -Name $n -Type DWord -Value 1 }
Set-ItemProperty -Path $Key -Name AcceptHttpConnections -Type DWord -Value 0
Restart-Service -Name tvnserver -ErrorAction SilentlyContinue
Start-Service -Name tvnserver
'@
            $Encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($Setup))
            try {
                $p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -ArgumentList "-NoProfile", "-ExecutionPolicy", "Bypass", "-EncodedCommand", $Encoded
                if ($p.ExitCode -eq 0 -and (Test-Path "HKLM:\SOFTWARE\TightVNC\Server")) {
                    Write-Host "TightVNC is installed and accepts connections from this PC only."
                } else {
                    Write-Warning "TightVNC wasn't set up (exit $($p.ExitCode)). Everything else still works; run this command again to try remote desktop later."
                }
            } catch {
                Write-Warning "TightVNC wasn't installed (permission wasn't given). Everything else still works; run this command again to try remote desktop later."
            }
        }
    }
}

# A connector already on this PC (an older one, or one joined to another server) is stopped first,
# so only the new one runs. Its settings are replaced by joining below.
try { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue } catch {}
try { Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine -like "*omarchy-connector*agent.py*" -and $_.CommandLine -notlike "*enroll*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } } catch {}

# Enroll with the My Own Data Center using positional arguments: enroll SERVER TOKEN [ABILITIES]
Write-Host "Joining $Server ..."
$EnrollArgs = @($AgentPath, "enroll", $Server, $Token)
if ($Allow) { $EnrollArgs += $Allow }
& $Python @EnrollArgs
$EnrollExit = $LASTEXITCODE
if ($EnrollExit -ne 0) {
    # Say whether the server's port answers from this PC at all: that tells a network problem
    # (firewall, wrong address, another network) from one with the server.
    $u = [Uri]$Server
    $open = $false
    try {
        $tcp = New-Object System.Net.Sockets.TcpClient
        $open = $tcp.ConnectAsync($u.Host, $u.Port).Wait(5000) -and $tcp.Connected
        $tcp.Close()
    } catch {}
    if ($open) {
        Write-Host "This PC reaches $($u.Host) on port $($u.Port), so the network is fine; the message above says what the server answered." -ForegroundColor Yellow
    } else {
        Write-Host "This PC can't open $($u.Host) port $($u.Port). Check this PC is on the same network as the server (or on your tailnet), and pick another address in Add a computer if it has more than one." -ForegroundColor Yellow
    }
    Write-Error "Joining failed (exit $EnrollExit)"
    exit $EnrollExit
}

# The scheduled task: at sign-in, and every 5 minutes after (a run while it's already running does
# nothing), so it comes back by itself after a crash or a lost connection. Turning it off disables the
# task, which keeps it off across restarts until it's turned on again.
try { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue } catch {}
try { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue } catch {}

$PythonW = $Python -replace "(?i)python(\d+(?:\.\d+)?)?\.exe$", "pythonw.exe"
if ($PythonW -eq $Python) { $PythonW = $Python -replace "(?i)py\.exe$", "pyw.exe" }
$Exe = if (Test-Path $PythonW) { $PythonW } else { $Python }
$Action = New-ScheduledTaskAction -Execute $Exe -Argument "`"$AgentPath`"" -WorkingDirectory $InstallDir
$AtLogOn = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$Every = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -DontStopOnIdleEnd -MultipleInstances IgnoreNew -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit (New-TimeSpan -Days 0)
Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger @($AtLogOn, $Every) -Settings $Settings -Description "My Own Data Center connector. Turn it off or on from the Start menu (My Own Data Center)." | Out-Null
Start-ScheduledTask -TaskName $TaskName

# Turn off / Turn on, in the Start menu. Off stops it and keeps it off (also after a restart) until On.
$OffScript = @'
$t = "OmarchyConnector"
Disable-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue | Out-Null
Stop-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine -like "*omarchy-connector*agent.py*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Add-Type -AssemblyName PresentationFramework
[System.Windows.MessageBox]::Show("The My Own Data Center connector is off. It stays off until you turn it on again from the Start menu.", "My Own Data Center") | Out-Null
'@
$OnScript = @'
$t = "OmarchyConnector"
Enable-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue | Out-Null
Start-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue
Add-Type -AssemblyName PresentationFramework
[System.Windows.MessageBox]::Show("The My Own Data Center connector is on. It starts with Windows and reconnects by itself until you turn it off.", "My Own Data Center") | Out-Null
'@
$OffPath = Join-Path $InstallDir "turn-off.ps1"
$OnPath = Join-Path $InstallDir "turn-on.ps1"
Set-Content -Path $OffPath -Value $OffScript -Encoding UTF8
Set-Content -Path $OnPath -Value $OnScript -Encoding UTF8
try {
    New-Item -ItemType Directory -Force -Path $MenuDir | Out-Null
    $Shell = New-Object -ComObject WScript.Shell
    foreach ($item in @(@("My Own Data Center connector - Turn off", $OffPath), @("My Own Data Center connector - Turn on", $OnPath))) {
        $lnk = $Shell.CreateShortcut((Join-Path $MenuDir "$($item[0]).lnk"))
        $lnk.TargetPath = "powershell.exe"
        $lnk.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$($item[1])`""
        $lnk.WorkingDirectory = $InstallDir
        $lnk.Save()
    }
} catch {
    Write-Warning "The Start menu items weren't made ($($_.Exception.Message)). To turn it off: Disable-ScheduledTask $TaskName; Stop-ScheduledTask $TaskName"
}

Write-Host ""
Write-Host "Joined. The connector is on, and stays on: it starts when you sign in and reconnects by itself." -ForegroundColor Green
Write-Host "To turn it off (or on again), open the Start menu: My Own Data Center connector - Turn off / Turn on."
