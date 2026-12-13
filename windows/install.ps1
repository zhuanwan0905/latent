<#
.SYNOPSIS
  LATENT Windows 客户端一键安装 / 管理脚本
.DESCRIPTION
  自动下载官方 Xray-core, 套用伪装成 POST /v1/embeddings 的客户端配置,
  注册为 Windows 计划任务(开机自启)。支持 start/stop/status/uninstall。
.PARAMETER Action
  install(默认) | start | stop | status | uninstall
.PARAMETER RelayHost
  中继服务器 IP (占位 RELAY_HOST)
.PARAMETER RelayDomain
  证书/SNI 域名 (占位 RELAY_DOMAIN), 须与服务端证书一致
.PARAMETER Uuid
  VLESS 用户 UUID (占位 UUID)
.PARAMETER ApiKey
  伪装的 OpenAI API key (默认 sk-PROJECTKEY)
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
$XrayVersion = "v1.8.6"   # 固定版本, 可按需更新
$XrayZip    = "Xray-windows-64.zip"
$XrayUrl    = "https://github.com/XTLS/Xray-core/releases/download/$XrayVersion/$XrayZip"

function Ensure-Dir { if (-not (Test-Path $InstallDir)) { New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null } }

function Get-Xray {
  if (Test-Path $XrayExe) { Write-Host "[*] Xray 已存在: $XrayExe"; return }
  Write-Host "[*] 下载 Xray-core $XrayVersion ..."
  Ensure-Dir
  $tmp = Join-Path $env:TEMP $XrayZip
  try {
    Invoke-WebRequest -Uri $XrayUrl -OutFile $tmp -UseBasicParsing
    Expand-Archive -Path $tmp -DestinationPath $InstallDir -Force
    Remove-Item $tmp -Force -ErrorAction SilentlyContinue
  } catch {
    Write-Error "下载/解压 Xray 失败: $_"; exit 1
  }
  if (-not (Test-Path $XrayExe)) { Write-Error "xray.exe 未找到, 请检查压缩包结构"; exit 1 }
  Write-Host "[+] Xray 就绪: $XrayExe"
}

function Write-Config {
  Ensure-Dir
  # 外观与 xray/client.json 完全一致: xhttp + POST /v1/embeddings + uTLS chrome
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
  Write-Host "[+] 配置写入: $ConfigPath"
}

function Register-Task {
  Write-Host "[*] 注册计划任务 $TaskName (开机自启) ..."
  $action = New-ScheduledTaskAction -Execute $XrayExe -Argument "run -c `"$ConfigPath`""
  $trigger = New-ScheduledTaskTrigger -AtLogOn
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
  if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  }
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Description "LATENT client (Xray socks5 -> disguised AI API)" | Out-Null
  Write-Host "[+] 计划任务注册完成"
}

switch ($Action.ToLower()) {
  "install" {
    Get-Xray
    Write-Config
    Register-Task
    Start-ScheduledTask -TaskName $TaskName
    Write-Host ""
    Write-Host "=== 安装完成 ==="
    Write-Host "socks5 入口 : 127.0.0.1:1080"
    Write-Host "中继        : ${RelayHost}:443 (SNI=$RelayDomain)"
    Write-Host "配置文件    : $ConfigPath"
    Write-Host "管理命令    : .\install.ps1 -Action status|stop|start|uninstall"
    Write-Host ""
    Write-Host "[!] 若 RELAY_HOST/RELAY_DOMAIN/UUID 仍是占位符, 请用真实值重新安装:"
    Write-Host "    .\install.ps1 -RelayHost 1.2.3.4 -RelayDomain api.example.com -Uuid <your-uuid>"
  }
  "start"   { Start-ScheduledTask -TaskName $TaskName; Write-Host "[+] 已启动" }
  "stop"    { Stop-ScheduledTask -TaskName $TaskName; Write-Host "[+] 已停止" }
  "status"  {
    $t = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if (-not $t) { Write-Host "[-] 未安装"; exit 1 }
    Write-Host "[*] 状态: $($t.State)"
    Write-Host "[*] 配置: $ConfigPath"
    $conn = Get-NetTCPConnection -LocalPort 1080 -State Listen -ErrorAction SilentlyContinue
    if ($conn) { Write-Host "[+] socks5 1080 正在监听" } else { Write-Host "[-] socks5 1080 未监听" }
  }
  "uninstall" {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Host "[+] 已卸载计划任务 (文件保留在 $InstallDir)"
  }
  default   { Write-Error "未知 Action: $Action (可选 install/start/stop/status/uninstall)"; exit 1 }
}
