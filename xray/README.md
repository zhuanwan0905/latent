# Xray + LATENT gateway deployment

两层结构，职责分开：

```
app --socks5:1080--> [Xray client] --XHTTP/TLS (POST /v1/embeddings)--> [Xray server] --socks5:1081--> [LATENT gateway] --HTTPS--> AI API appearance
```

- **Xray 段**：提供本地 socks5 入口，并把加密会话伪装成 `POST /v1/embeddings`
  的 XHTTP 长连接（uTLS `chrome` 指纹，ALPN h2/http1.1）。
- **网关段**：`relay/gateway.js`，把真实字节装进 embeddings / chat 请求，
  泊松间隔调度，偶尔插入 chat 流。对外就是原生 LLM API 调用。

## Why Xray, not sing-box

- uTLS 指纹覆盖全（`chrome`/`firefox`/`ios`/…），且 `serverName` 与指纹解耦。
- `xhttp` transport 支持自定义 method/path/headers——让**内核层本身**就发出
  `POST /v1/embeddings`，而不是 WebSocket/gRPC 那种一握手就穿帮的形态。
- 大小流混合 + 长连接场景下 XTLS/mux 的流量抹平更稳。

> 不要改用 ws/grpc transport：它们的握手方法是 `GET … Upgrade`，与 AI API
> 的 POST 外观冲突。`network` 必须是 `xhttp`（或裸 `tcp` + 应用层 TLS）。

## Placeholders to fill

| 占位符 | 含义 |
|---|---|
| `RELAY_HOST` | Xray server 的 IP |
| `RELAY_DOMAIN` | 证书/SNI 域名，须与网关对外域名一致 |
| `UUID` | VLESS 用户 UUID（两端一致） |
| `sk-PROJECTKEY` / `org-PROJECTORG` | 仿真的 API key / 组织头 |

## Steps

1. 生成证书（域名换成 RELAY_DOMAIN）:
   ```bash
   ./xray/gen-cert.sh RELAY_DOMAIN /etc/latent/tls
   ```
   **注意**：`gen-cert.sh` 生成的是自签证书，仅供本地测试。此时需把
   `client.json` 的 `allowInsecure` 改为 `true` 才能握手。生产环境必须换成
   真实 CA 签发的证书，并保持 `allowInsecure: false`（默认）。
2. 把 `client.json` / `server.json` 里的 `RELAY_HOST`、`RELAY_DOMAIN`、`UUID`
   替换成真值；server 端证书路径指向上一步目录。
3. 启动 server:
   ```bash
   xray run -c xray/server.json
   ```
4. 启动 LATENT edge server（对外监听，替代 mock-upstream）:
   ```bash
   # relay/edge-server.js 是公网入口：decoy 层挡住所有探测，
   # 只有正确 key + 合法 body 才进隧道。TLS 由 Xray/nginx 在前面终止。
   node -e "
     const {EdgeServer}=require('./relay/edge-server');
     const e=new EdgeServer(async out=>out,{tunnelKey:'sk-REALKEY'});
     e.listen(8080,'0.0.0.0');
   "
   ```
   把 Xray server.json 的 `socks-to-gateway` outbound 指向 edge server，
   或让 edge server 直接承载隧道（去掉中间 socks hop）。
   本地回环验证用 `relay/mock-upstream.js`。
5. 启动 client，然后让任意支持 socks5 的工具走 `127.0.0.1:1080`。

## Verify

端到端（无需 Xray，纯网关 + mock 上游）:

```bash
node test/e2e.js     # 全过说明 codec + 网关 + HTTP 外观链路正确
```

Xray 二进制未随仓库提供；装好后再按上面步骤做带 TLS 的实跑。
