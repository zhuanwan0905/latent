# 代码评审修复记录（REVIEW-FIXES）

针对社区技术锐评逐条核实后的修复。分三类：**已修复**、**已缓解/需外部配置**、**设计约束保留**。

## 一、已修复（代码层面）

### 1. embedding 多向量封面复用（致命）
- **问题**：`encodeCovert` 里 `base = buildCover(seed)` 在分块循环外，一批多个向量几乎相同。
- **修复**：新增 `vectorSeed(seed, index)`，每个向量用 `seed ^ (index+1)` 派生独立封面。
- **验证**：批次内 `cosine(v0,v1)` 从 ~0.35 降到 ~-0.003（`test/covertest.js`）。

### 2. 无校验和 / 跨平台浮点漂移静默损坏
- **修复**：payload 附加 4 字节 CRC32；解码时校验，漂移或篡改直接抛错。
- **验证**：篡改测试 `test/covertest.js` 通过。

### 3. 载荷明文 / seed 明文
- **修复**：payload 用 seed 派生的 keystream 做 XOR 加密；seed 不再明文放 header——改为传随机 24-hex nonce，两端用 HMAC(nonce) 派生 seed。
- **注**：这是轻量 XOR，不是完整 AEAD（强度有限，但不再是裸字节）。

### 4. 上行裸 base64
- **修复**：payload 在嵌入前已加密（见 3），不再裸奔。

### 5. SSE 假流式（时序模拟全废）
- **问题**：`handleChat` 攒完所有分片才 `res.end(sse)`，线上看到的是卡几秒后一次吐完。
- **修复**：`LatentServer.handleChat(body, write)` 支持逐片回调；`edge-server.js` 用 `res.writeHead` + `res.flushHeaders` + 逐片 `res.write`，真正流式。
- **注**：`test/e2e.js` 里的攒包模式保留，仅供回环测试。

### 6. 429 无重试
- **修复**：`LatentClient.sendBulk` 遇 429 做 4 次指数退避重试（+ 随机抖动）。

### 7. 无 body 大小限制 / 超时
- **修复**：`edge-server.js` 加 128MB body 上限 + 30s 读取超时，超限返回 413。

### 8. 假冒 server:cloudflare 矛盾特征
- **修复**：移除所有硬写 `server: cloudflare`；由真实前置反代（Caddy/nginx）提供自己的头。`x-request-id` 改为真实 24-hex。

### 9. input[] 与 data[] 数量不符
- **问题**：input 切块数 N 与响应向量数 M 无关联，真实 API 要求 N==M。
- **修复**：上行改为固定 3072 字符切块使 N≥M；`buildEmbeddingResponse` 强制 `data.length = input.length`，不足补零向量（解码端按长度头忽略尾部）。

### 10. Xray xhttp 配置错误
- `mode: "stream"` → `mode: "auto"`（合法值）。
- headers 移到 `extra.headers`，Host 移到顶层 `host` 字段。
- 三处配置（xray client/server、windows install.ps1）同步修正。

### 11. 架构断层：1081 无 SOCKS5 监听
- **修复**：新增 `relay/socks-bridge.js`——监听 1081 的 SOCKS5 服务，把每条 TCP 流经 `LatentClient` 隧道化。Xray server 的 `socks-to-gateway` 现在有真实落点。
- **验证**：`test/bridge-test.js` 通过 SOCKS5 握手 + 数据往返。

### 12. float32 base64 建议（部分采纳）
- 新增 `encodeCovertBase64/decodeCovertBase64`（OpenAI 原生 `encoding_format=base64`，体积 4 倍缩小）。
- **权衡**：float32 精度要求更大的量化阶（`QUANT_SCALE_B64=5e-5`），分布保真度略低于 float JSON 模式。默认仍是 float JSON。

## 二、已缓解 / 需要外部配置（非代码能兜）

### A. 自签证书 vs allowInsecure:false
- `gen-cert.sh` 生成自签证书仅供本地测试；生产必须换成真实 CA 证书。
- 配置保持 `allowInsecure: false`（生产正确）；本地用自签时手动改 `true`。

### B. SOCKS5 outbound 直连 HTTP server 不成立
- 已通过 `socks-bridge.js` 提供 1081 的 SOCKS5 落点解决。部署时 Xray server → socks:1081 → bridge → edge upstream。

### C. 词表 6-bit 只用到前 64 词 / 词沙拉
- COVER_WORDS 实际 80 词，6-bit 用前 64；随机词串困惑度高，易被 NLP 识别。
- 这是概念验证的载体；生产级需要隐写文本生成器（在 README 里已标注为待办）。

### D. usage.prompt_tokens 造假
- 仍为估算值；与真实 tiktoken 计数无关。不影响协议正确性，但严格 DPI 可比对。

## 三、设计约束保留（半双工本质）

- 协议是请求/响应轮询模型，非全双工；交互式流量（SSH/网页）延迟高。定位是低带宽、bulk、C2 心跳，不是通用代理。
- 每请求 1 字节/维的载体导致 float JSON 模式约 20 倍膨胀；base64 模式缓解到 ~5 倍。这是载体设计的固有代价。
- 主动探测的"像不像"最终取决于前置反代、证书合法性和行为链，非仓库代码能完全解决。

## 结论

锐评指出的**致命架构断层**（1081 无人监听、假流式、多向量封面复用）已修复并有测试覆盖；配置硬错误（xhttp mode、headers 位置）已改。剩余风险是设计约束（半双工、载体膨胀）和外部依赖（合法证书、前置反代），已如实记录。
