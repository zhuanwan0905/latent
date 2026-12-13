# LATENT Kernel (self-written)

自研专用内核——不依赖 Xray / sing-box / NekoBox。纯 Go 单二进制，客户端和服务端是同一套代码，协议外观仍然是 AI API (`POST /v1/embeddings`)。

## 为什么重写

第三方内核/config 格式每个版本都在变（`auto_detect_interface`、`inet4_address`、dns outbound 全被废弃），加上 NekoBox 补丁要改 8+ 处源码容易崩。自研内核只有一种配置格式——我自己的，不会变。

## 实测（2026-12-13，在 v6 鸡上）

```
server : [2a06:de00:401:9428::1]:9178   (mode server)
client : 127.0.0.1:23456                 (mode client, -server http://[2a06:...::1]:9178)
curl -x socks5h://127.0.0.1:23456 https://example.com   -> 200
curl -x socks5h://127.0.0.1:23456 https://www.google.com -> 200
```

## 协议

- 每个 SOCKS5 连接 = 一个 session（`X-Session-Id` header）
- 上行：客户端把加密帧 base64 后放进 `POST /v1/embeddings` 的 `input[]`（看起来像文档导入）
- 下行：服务端把加密帧映射进 `data[].embedding`（每维一个字节，小量级），客户端还原
- 帧：AES-256-GCM（AAD=seq）+ 序列号 + 累积/选择 ACK + 800ms 重传 + 乱序重组
- MTU 2048 字节（JSON/base64 膨胀后仍能装进 3072 维向量）

## 用法

服务端（在服务器上）：
```bash
latent-linux-amd64 -mode server -listen "[::]:9178" -secret SHARED_SECRET
```

客户端（本地）：
```bash
latent-windows-amd64.exe -mode client -listen 127.0.0.1:1080 \
  -server "http://[2a06:de00:401:9428::1]:9178" -secret SHARED_SECRET
# 然后浏览器/系统设置 SOCKS5 代理 127.0.0.1:1080
```

Android（root/termux 可直接跑，或自行包一层 VpnService）：
```
latent-android-arm64 -mode client -listen 127.0.0.1:1080 -server ...
```

## 二进制

release: https://github.com/zhuanwan0905/latent/releases/tag/kernel-v1

- `latent-windows-amd64.exe` — Windows 客户端
- `latent-linux-amd64` — Linux 服务端/客户端
- `latent-linux-arm64` — Linux ARM 服务端/客户端
- `latent-android-arm64` — Android (termux/root)

全部 `CGO_ENABLED=0` 静态编译，零依赖，单文件。

## 当前限制

- 服务端用 `X-Target` header 明文传目标地址（在 TLS 内可见）；如果要极致隐蔽，把目标地址也用 session key 加密
- 下行载体是 1 字节/维（膨胀约 20 倍），但 base64/JSON 布局非常像正常 embeddings 响应
- 没有自动重连退避（连接断了 curl 要重试）
- 轮询间隔 80ms，高并发时服务端每 session 一个 goroutine + 目标连接，注意资源限制
