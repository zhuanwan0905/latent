# LATENT 节点信息（可直接导入 / 手动填写）

服务端已在这台 v6 鸡上部署并验证，链路 `curl → socks5 → VMess/http POST /v1/embeddings over TLS → v6:9178 → 出口` 实测 Google 返回 200。

## 服务器参数（手动导入 NekoBox LATENT 协议用）

打开装好的 NekoBox APK → 右上角 **+** → 手动设置 → 选 **LATENT**，填：

| 字段 | 值 |
|---|---|
| 名称 | `latent-v6` |
| 服务器地址 | `2a06:de00:401:9428::1` |
| 端口 | `9178` |
| UUID | `a4d90e3b-7ffe-44f7-915f-f2da6034c1b4` |
| SNI (server name) | `latent.local` |
| API path | `/v1/embeddings` |
| API key | 任意（外观用，服务端未强制校验） |
| Organization | 任意 |
| uTLS fingerprint | `chrome` |

**重要**：因为用的自签证书，客户端必须 `allowInsecure`。但 APK 的 `LatentSettingsActivity.serialize()` 里写死了 `allowInsecure = false`——这是当前 APK 的一个限制：

- 用自签证书时，这个 APK 的 LATENT 协议会因证书校验失败而连不上。
- 解决办法二选一：
  1. **换真实证书**：给 `latent.local` 换成你有合法 CA 证书的域名，服务端证书换掉，SNI 填真实域名（推荐，也符合隐蔽性）。
  2. **重编 APK**：把 `LatentSettingsActivity.serialize()` 的 `allowInsecure = false` 改成 `true`，重新编译。

## 服务端配置（已在鸡上运行）

- 进程：`sing-box run -c /opt/latent-srv/config.json`（pid 见现场）
- 监听：`[2a06:de00:401:9428::1]:9178`
- 协议：VMess inbound + http transport (`path=/v1/embeddings`) + TLS
- 证书：`/opt/latent-srv/tls/cert.pem` / `key.pem`（自签，CN=latent.local，10 年）
- 日志：`/tmp/latent-srv.log`

## 关于分享链接

v1.3+ 的 APK 已把 LATENT 接入 NekoBox 的导入/导出分发链：

- **导入**：剪贴板导入 / 扫码识别 `latent://` 链接（`Formats.kt` 里加了专属分支，不再掉进兜底 JSON 解析——之前报 `Expected BEGIN_OBJECT but was STRING` 就是这个原因）
- **导出**：LATENT 配置的"分享链接"现在生成 `latent://UUID@host:port?...`（`ProxyEntity.toStdLink` 里 `is LatentBean -> toUri()`，注意排在 `is VMessBean` 之前因为继承关系）

**本节点一键导入链接**（复制后 NekoBox → 从剪贴板导入）：

```
latent://a4d90e3b-7ffe-44f7-915f-f2da6034c1b4@[2a06:de00:401:9428::1]:9178?path=/v1/embeddings&sni=latent.local&fp=chrome#latent-v6
```

链接字段对照（与手动填写等价）：UUID@host:port + `path`（API path）+ `sni` + `fp`（uTLS）+ `#名称`。API key / org 未写入链接（外观字段，服务端不校验）。

**IPv6 注意**：链接里 v6 地址带方括号 `[...]`（标准 URL 语法）。`parseLatent` 用 OkHttp 解析后得到裸地址，与手动填裸地址等价；导出时 OkHttp 会自动补回方括号。

## 自签证书信任问题（关键）

这套 APK 的默认配置要求证书可验证。当前服务端是自签证书，所以：

- 要么给服务端配真实证书 + 域名（把 `latent.local` 换成你的域名，重新签 Let's Encrypt）
- 要么改 APK 允许 insecure（改 `LatentSettingsActivity` 的 `allowInsecure = true` 并重编 arm64 APK）

只改服务端证书不够——客户端 SNI 也要跟着改成新域名。
