# LATENT Windows 客户端

纯 PowerShell 实现，一键在 Windows 上跑起 LATENT 的本地 socks5 入口。

## 它做什么

- 自动从官方仓库下载 **Xray-core**，放到 `%LOCALAPPDATA%\LATENT\`
- 生成客户端配置：本地 socks5 `127.0.0.1:1080` → xhttp/TLS 伪装的 `POST /v1/embeddings`（uTLS `chrome` 指纹），与 `xray/client.json` 外观完全一致
- 注册为 **Windows 计划任务**（登录时自启，异常自动重启 3 次）
- 提供 `install / start / stop / status / uninstall` 管理命令

> 应用层网关、编码层、诱饵层跑在服务端，Windows 客户端只负责本地入口和伪装传输。编解码与后面整条链共用，无需改动。

## 用法

以**管理员身份**打开 PowerShell：

```powershell
# 1) 带真实参数安装（占位符必须替换）
.\install.ps1 -Action install `
  -RelayHost 1.2.3.4 `
  -RelayDomain api.example.com `
  -Uuid <你的UUID> `
  -ApiKey sk-真实key `
  -Org org-真实组织

# 2) 查看状态
.\install.ps1 -Action status

# 3) 停止 / 启动 / 卸载
.\install.ps1 -Action stop
.\install.ps1 -Action start
.\install.ps1 -Action uninstall
```

执行时若提示脚本被禁止运行，先放开执行策略（仅当前进程）：

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
```

## 参数

| 参数 | 默认值 | 含义 |
|---|---|---|
| `-RelayHost` | `RELAY_HOST` | 中继服务器 IP |
| `-RelayDomain` | `RELAY_DOMAIN` | 证书/SNI 域名，须与服务端证书一致 |
| `-Uuid` | `UUID` | VLESS 用户 UUID（与服务端一致） |
| `-ApiKey` | `sk-PROJECTKEY` | 伪装的 OpenAI API key |
| `-Org` | `org-PROJECTORG` | 伪装的组织头 |

**重要**：`RELAY_HOST` / `RELAY_DOMAIN` / `UUID` 都是占位符，不替换就连不上。安装脚本结尾会再次提醒。

## 文件位置

- Xray 可执行文件：`%LOCALAPPDATA%\LATENT\xray.exe`
- 客户端配置：`%LOCALAPPDATA%\LATENT\client.json`
- 计划任务名：`LATENT-Client`

## 验证

```powershell
.\install.ps1 -Action status
```

看到 `socks5 1080 正在监听` 且计划任务状态为 `Running` 即成功。随后把任意支持 socks5 的软件指向 `127.0.0.1:1080`。

## 说明

- 脚本固定下载 Xray `v1.8.6`，需要其他版本改脚本顶部 `$XrayVersion`。
- 脚本文件为 **UTF-8 with BOM**，兼容 Windows PowerShell 5.1 的中文显示。
- 本环境（Linux/Node）无 PowerShell，脚本经静态检查（括号配对、占位符、编码），未做实机运行；Windows 上按上面命令执行即可。
