<#
.SYNOPSIS
  LATENT Windows client installer (ASCII-only for PowerShell 5.1 compat).
.DESCRIPTION
  Downloads official Xray-core, writes a client config disguised as
  POST /v1/embeddings, and registers a scheduled task (start at logon).
  Usage:
    .\install.ps1 -Action install -RelayHost IP -RelayDomain DOMAIN -Uuid UUID [-ApiKey KEY]
    .\install.ps1 -Action start|stop|status|uninstall
#>
param(
  [string]$Action = "install",
  [string]$RelayHost = "RELAY_HOST",
  [string]$RelayDomain = "RELAY_DOMAIN",
  [string]$Uuid = "UUID",
  [string]$ApiKey = "sk-PROJECTKEY",
  [string]$Org = "org-PROJECTORG"
)

$ErrorActionPreference = "Stop"
$InstallDir = Join-Path $env:LOCALAPPDATA "LATENT"
$XrayExe    = Join-Path $InstallDir "xray.exe"
$ConfigPath = Join-Path $InstallDir "client.json"
$TaskName   = "LATENT-Client"
$XrayVersion = "v1.8.6"
$XrayZip    = "Xray-windows-64.zip"
$XrayUrl    = "https://github.com/XTLS/Xray-core/releases/download/$XrayVersion/$XrayZip"

function Ensure-Dir {
  if (-not (Test-Path $InstallDir)) { New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null }
}

function Get-Xray {
  if (Test-Path $XrayExe) { Write-Host "[*] Xray already present: $XrayExe"; return }
  Write-Host "[*] Downloading Xray-core $XrayVersion ..."
  Ensure-Dir
  $tmp = Join-Path $env:TEMP $XrayZip
  try {
    Invoke-WebRequest -Uri $XrayUrl -OutFile $tmp -UseBasicParsing
    Expand-Archive -Path $tmp -DestinationPath $InstallDir -Force
    Remove-Item $tmp -Force -ErrorAction SilentlyContinue
  } catch {
    Write-Error "Download/extract failed: $_"; exit 1
  }
  if (-not (Test-Path $XrayExe)) { Write-Error "xray.exe not found; check archive layout"; exit 1 }
  Write-Host "[+] Xray ready: $XrayExe"
}

function Write-Config {
  Ensure-Dir
  $cfg = @"
{
  "log": { "loglevel": "warning" },
  "inbounds": [{
    "tag": "socks-in",
    "port": 1080,
    "listen": "127.0.0.1",
    "protocol": "socks",
    "settings": { "auth": "noauth", "udp": false, "ip": "127.0.0.1" }
  }],
  "outbounds": [
    {
      "tag": "ai-embeddings-out",
      "protocol": "vless",
      "settings": {
        "vnext": [{
          "address": "$RelayHost",
          "port": 443,
          "users": [{ "id": "$Uuid", "encryption": "none", "flow": "" }]
        }]
      },
      "streamSettings": {
        "network": "xhttp",
        "security": "tls",
        "tlsSettings": {
          "serverName": "$RelayDomain",
          "fingerprint": "chrome",
          "allowInsecure": false,
          "alpn": ["h2", "http/1.1"]
        },
        "xhttpSettings": {
          "path": "/v1/embeddings",
          "mode": "auto",
          "host": "$RelayDomain",
          "extra": {
            "headers": {
              "Content-Type": "application/json",
              "Authorization": "Bearer $ApiKey",
              "User-Agent": "OpenAI/JS 4.68.0",
              "OpenAI-Organization": "$Org"
            }
          }
        }
      }
    },
    { "tag": "direct", "protocol": "freedom", "settings": {} }
  ],
  "routing": {
    "domainStrategy": "AsIs",
    "rules": [{ "type": "field", "inboundTag": ["socks-in"], "outboundTag": "ai-embeddings-out" }]
  }
}
"@
  [System.IO.File]::WriteAllText($ConfigPath, $cfg, (New-Object System.Text.UTF8Encoding($false)))
  Write-Host "[+] Config written: $ConfigPath"
}

function Register-Task {
  Write-Host "[*] Registering scheduled task $TaskName ..."
  $action = New-ScheduledTaskAction -Execute $XrayExe -Argument "run -c `"$ConfigPath`""
  $trigger = New-ScheduledTaskTrigger -AtLogOn
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
  if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  }
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Description "LATENT client (Xray socks5 to disguised AI API)" | Out-Null
  Write-Host "[+] Task registered"
}

switch ($Action.ToLower()) {
  "install" {
    Get-Xray
    Write-Config
    Register-Task
    Start-ScheduledTask -TaskName $TaskName
    Write-Host ""
    Write-Host "=== Install complete ==="
    Write-Host "socks5      : 127.0.0.1:1080"
    Write-Host "relay       : ${RelayHost}:443 (SNI=$RelayDomain)"
    Write-Host "config      : $ConfigPath"
    Write-Host "manage      : .\install.ps1 -Action status|stop|start|uninstall"
    Write-Host ""
    Write-Host "[!] If RelayHost/RelayDomain/Uuid are still placeholders, reinstall with real values:"
    Write-Host "    .\install.ps1 -RelayHost 1.2.3.4 -RelayDomain api.example.com -Uuid YOUR-UUID-HERE"
  }
  "start"     { Start-ScheduledTask -TaskName $TaskName; Write-Host "[+] started" }
  "stop"      { Stop-ScheduledTask -TaskName $TaskName; Write-Host "[+] stopped" }
  "status"    {
    $t = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if (-not $t) { Write-Host "[-] not installed"; exit 1 }
    Write-Host "[*] state : $($t.State)"
    Write-Host "[*] config: $ConfigPath"
    $conn = Get-NetTCPConnection -LocalPort 1080 -State Listen -ErrorAction SilentlyContinue
    if ($conn) { Write-Host "[+] socks5 1080 is listening" } else { Write-Host "[-] socks5 1080 not listening" }
  }
  "uninstall" {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Host "[+] task removed (files kept in $InstallDir)"
  }
  default { Write-Error "Unknown action: $Action (use install/start/stop/status/uninstall)"; exit 1 }
}
