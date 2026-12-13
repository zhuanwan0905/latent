# sing-box 版 LATENT

这是 LATENT 传输层的 sing-box 实现，与 `xray/` 版功能等价：本地 socks5 入口，对外把加密会话伪装成 `POST /v1/embeddings`。应用层网关、编码层、诱饵层完全共用（`relay/`、`src/`）。

## 与 Xray 版的差异（重要，如实说明）

| 维度 | Xray 版 | sing-box 版 |
|---|---|---|
| 协议 | VLESS + **xhttp** | VMess + **http transport** (`method: POST`) |
| API 外观 | xhttp 原生支持自定义 method/path/headers，最贴近 | http transport 用 POST + path + headers 模拟，能用但保真度略低 |
| uTLS 指纹 | 覆盖全，`serverName` 与指纹解耦 | `utls.fingerprint: chrome` 可用，但可选值更少 |
| 混合流量 | XTLS/mux 抹平更稳 | 无 XTLS，靠 mux/http 长连接 |
| 性能/体积 | 一般 | 更轻、更快、单二进制 |

**结论**：sing-box 版更轻、部署更简单，但"看起来像不像 AI API"这件事上，Xray 的 xhttp 更精确。追求极致隐蔽用 Xray 版，追求轻量和运维简洁用本版。两者后面的网关与编码链完全相同，可随时互换。

> 同样刻意避开 websocket/grpc transport——它们的 `GET … Upgrade` 握手会破坏 POST 外观。这里用的是 `type: http` + `method: POST`。

## 占位符

| 占位符 | 含义 |
|---|---|
| `RELAY_HOST` | sing-box server 的 IP |
| `RELAY_DOMAIN` | 证书/SNI 域名，须与网关对外域名一致 |
| `UUID` | VMess 用户 UUID（两端一致） |
| `sk-PROJECTKEY` / `org-PROJECTORG` | 仿真的 API key / 组织头 |

## 步骤

1. 生成证书（复用 Xray 版的脚本）:
   ```bash
   ../xray/gen-cert.sh RELAY_DOMAIN /etc/latent/tls
   ```
2. 替换 `client.json` / `server.json` 里的 `RELAY_HOST`、`RELAY_DOMAIN`、`UUID`。
3. 校验配置语法（启动前必做）:
   ```bash
   sing-box check -c server.json
   sing-box check -c client.json
   ```
4. 启动 server:
   ```bash
   sing-box run -c server.json
   ```
5. 启动 LATENT 边缘服务器（`relay/edge-server.js`，对外唯一入口）与网关，方法同 `xray/README.md`。
6. 启动 client，让支持 socks5 的工具走 `127.0.0.1:1080`。

## 验证

编解码与网关链路的验证与传输内核无关，直接跑:

```bash
cd .. && node test/e2e.js && node test/e2e-v2.js && node test/decoytest.js
```

这些都通过，说明 sing-box 后面的整条应用链正确；sing-box 本身的配置用 `sing-box check` 验证。

> sing-box 二进制未随仓库提供；环境里装好后按上面步骤跑。
