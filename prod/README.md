# LATENT Production

产品化版本：把 POC 的半双工轮询重做成**真正全双工、可靠、加密**的会话协议。

## 相比 POC 的质变

| 维度 | POC | Production |
|---|---|---|
| 双工 | 半双工轮询（SSH/网页卡死） | 全双工双流（embeddings 上行 + chat SSE 下行） |
| 可靠性 | 无 ACK/重传 | RLP：序列号、累积+选择 ACK、重传、乱序重组 |
| 加密 | XOR（弱） | AES-256-GCM，逐帧 nonce，AAD 绑定 seq+session |
| 载体外观 | 随机词串（一眼假） | 可选语法通顺的隐写文本（同义词选择编码） |
| 架构断层 | 1081 无人监听 | SOCKS5 → 可靠会话 → 真实 TCP 全链路打通 |
| TLS/反代 | 自签 + 硬写 cf 头 | Caddy 自动 TLS（真实 CA），无矛盾头 |
| 部署 | 手工 | install.sh 一键（systemd + Caddy） |

## 架构

```
应用 --socks5--> [ProdSocksBridge] --两条伪装流--> [Caddy TLS] --> [ProdServer] --> 真实 TCP 目标
                        │                                              │
                  上行 POST /v1/embeddings (doc_ 帧)              解 RLP → 连目标
                  下行 GET  /v1/chat/completions SSE              目标数据 → SSE 帧
                        └────────── RLP 双向可靠会话 ──────────────┘
```

- **RLP**（`src/rlp.js`）：AES-GCM 加密帧 + 序号 + ACK + 重传 + 重组
- **Session**（`src/session.js`）：把 RLP 帧映射到两条 HTTP 流，ACK piggyback
- **隐写文本**（`src/stego-text.js`）：语法正确的英文句子，同义词选择编码（低带宽控制面可选）
- **Server/Client**（`src/server.js` / `client.js`）：两条伪装 HTTP 流的实现
- **SOCKS5 Bridge**（`src/socks-bridge.js`）：全双工本地代理入口

## 快速验证（本机，零外部依赖）

```bash
cd prod
node test/rlp.test.js          # 加密 + 可靠传输
node test/stego.test.js        # 隐写文本语法通顺 + 往返
node test/full.test.js         # 全双工网关 + TCP echo
node test/socks-e2e.test.js    # SOCKS5 → LATENT → 真实 TCP 全链路
```

四套全过，跑在合成样本上，不接触真实主机。

## 生产部署

```bash
# 在服务器上（root），域名换成你自己的
bash prod/deploy/install.sh api.yourdomain.com

# 脚本会：
#   1. 装 Node 22 + Caddy（自动 Let's Encrypt 证书）
#   2. 装 gateway 为 systemd 服务（监听 127.0.0.1:8080）
#   3. 写 Caddyfile：443  termination + SSE 免缓冲反代
#   4. 启动两个服务

# 验证
systemctl status latent-gateway caddy
journalctl -u latent-gateway -f
```

客户端用 `ProdSocksBridge` 连 `https://api.yourdomain.com`，本地默认 1080：

```js
const { ProdSocksBridge } = require('./prod/src/socks-bridge');
new ProdSocksBridge({ upstream: 'https://api.yourdomain.com', secret: '<同一密钥>' }).listen(1080);
```

## 关键设计说明

1. **目标地址传递**：客户端在 `x-forwarded-for` 头带 `host:port`，服务端建会话时连接真实目标。这个头看起来像正常代理链，不突兀。
2. **SSE 免缓冲**：Caddy 配 `flush_interval -1`，保证逐帧实时推送——POC 的假流式问题根治。
3. **ACK piggyback**：RLP 的 ACK 走反方向流，不额外发请求。
4. **sessionId**：两端共享（客户端生成，通过 `x-session-id` 头传）；AAD 绑定它防跨会话重放。
5. **隐写文本**：目前 `doc_` base64 帧用于生效数据（看起来像 base64 文档片段，AI 响应里合理）；`stego-text.js` 提供语法通顺句子编码，可作为低带宽控制面的可选载体——它被保留为研究实现，未默认接入主数据路（因为每帧 JSON 太大，语法模板容量不够）。

## 诚实的边界

- 这是**协议栈产品化**，不是"能过一切审查"的魔法。TLS/反代/密钥管理做对了，但行为链（真实 AI 应用的资产加载、会话习惯）仍需运营层配合。
- `x-forwarded-for` 传目标地址是明文可见的（在 TLS 内）；高强度审查可解密自己的流量做深度匹配。若要隐藏，把目标地址也用 session 密钥加密放进 header。
- SOCKS5 桥接现在对每个连接建独立会话；大量连接会开很多 SSE 长连接，需按规模调 mux/连接池。
- `install.sh` 里的 secret 直接写进 launch.js；生产应改用环境变量或 secret 文件 + 权限控制。
