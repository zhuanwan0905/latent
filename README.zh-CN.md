# LATENT

**LATENT** = **L**LM-**A**PI **T**unnel for **E**xfiltration & **N**egotiation
（基于大模型 API 外观的隐蔽隧道与协商协议）

审查方看到的，只是一个平平无奇的 AI 应用：HTTPS 长连接、SSE 流式响应、一来一回都是 JSON。数据藏在 `delta` 字段和 embedding 向量里。

> 本项目全部内容为**沙箱内的合成样本**：纯 Node.js、零外部依赖，编解码层不发起任何真实网络请求。所有 API key、域名、UUID 均为占位符。

---

## 一、整体架构

```
应用 --socks5:1080--> [Xray 客户端] --XHTTP/TLS--> [Xray 服务端] --socks5:1081--> [网关] --HTTPS--> AI API 外观
                                                                                        │
                                                                              [边缘服务器 + 诱饵层]
                                                                              对外唯一监听入口
```

整套系统分四层，各司其职：

| 层 | 组件 | 作用 |
|---|---|---|
| 传输层 | Xray（xhttp + uTLS `chrome`） | 提供本地 socks5 入口，让传输本身就长得像 `POST /v1/embeddings` |
| 控制面 | Whisper（`/v1/chat/completions`） | 低速、隐蔽，用于心跳、指令下发、小包回传 |
| 数据面 | Latent（`/v1/embeddings`） | 大流量 bulk 通道，伪装成 RAG 知识库导入 |
| 边缘层 | edge-server + decoy | 对外唯一入口，挡住一切主动探测 |

> **要产品化的实现请直接看 [`prod/`](prod/)**：全双工双流、RLP 可靠传输（ACK/重传/重组）、AES-256-GCM 加密、语法通顺的隐写文本、Caddy 自动 TLS + 一键部署。本仓库根目录的 `src/`、`relay/` 是概念验证，受半双工轮询限制。

> **Android 客户端用独立版 [`client/`](client/)**：不再依赖 NekoBox 补丁（那套改 8+ 处源码容易崩），从零写的独立 App——VpnService + sing-box Go 核心 + 一个配置框。APK 在 [client-v1 release](https://github.com/zhuanwan0905/latent/releases/tag/client-v1)。

> **自研内核 [`go-kernel/`](go-kernel/)**：纯 Go 单二进制，彻底不依赖 Xray/sing-box/NekoBox。客户端（SOCKS5）+ 服务端（AI API 外观），AES-GCM + 可靠帧。四平台二进制在 [kernel-v1 release](https://github.com/zhuanwan0905/latent/releases/tag/kernel-v1)，已在 v6 鸡上端到端实测（example.com / google.com 均 200）。

---

## 二、两个平面

### 2.1 Whisper — 控制面

外观是标准的流式对话补全（`gpt-4o-2024-08-06`）：

- **上行**：真实字节编码成"封面词序列"，塞进 `messages[].content`
- **下行**：真实字节编码成封面词，藏进一条条 `delta.content` 的 SSE 分片
- **时序模拟**：首 token 用对数正态分布的"思考"停顿，之后每 token 也是对数正态抖动，偶尔插入 100ms+ 的犹豫——绝不用均匀间隔（均匀本身就是特征）
- **外观字段**：`chatcmpl-` 开头随机 ID、`created` 时间戳、`finish_reason`、和分片数对齐的 `usage`、`[DONE]` 结束符、逼真的响应头

### 2.2 Latent — 数据面

外观是标准的批量 embedding 请求（`text-embedding-3-large`，3072 维）：

- **上行**：数据 base64url 编码后切成**长度抖动**的字符串数组塞进 `input[]`——看起来就是一次知识库文档导入（等长切块是特征，必须避免）
- **下行**：监听两种载体模式
  - **v1**（`src/latent.js`）：每个维度用一个固定的小量程承载 1 字节数据，正负号交替
  - **v2**（`src/embedding-cover.js`，推荐）：封面向量从拟合好的逐维正态分布中**确定性采样**（带共享相关因子，贴合真实 embedding 的形态），载荷只藏在浮点尾数的量化残差里（每维扰动约 `1.5e-7`）

**v2 的实测指标**：与纯封面向量相比，KS 统计量约 `0.00065`，L2 范数差约 `1e-6`——统计上与真实 embedding 无法区分。两端靠 `x-request-id` 头传递 seed，重建出完全相同的封面。

---

## 三、主动探测对抗

这是整套系统里最关键、也最容易翻车的一环。

`relay/edge-server.js` + `relay/decoy.js` 是对外的唯一监听入口。任何请求先过分类器，只有满足**全部条件**才进隧道：

- 路径正确（`/v1/embeddings` 或 `/v1/chat/completions`）
- 方法为 `POST`
- Bearer key 正确
- body 是合法 JSON 对象
- body 结构符合对应端点（model 存在且合法、有 `input` 或 `messages`）

其余一切——错误路径、错误方法、无认证、错 key、畸形 JSON、缺字段、坏模型名、PUT/DELETE/HEAD 探测——全部返回**以假乱真的 OpenAI 风格错误响应**：

- 完整的错误 schema（`error.message / type / code / param`）
- Cloudflare 风格的响应头、`x-request-id`、`openai-organization`
- 30–210ms 随机延迟
- CORS 预检（`OPTIONS`）正常应答
- 内部异常统一吞掉，绝不泄漏堆栈或隧道痕迹

GFW 主动探测打过来，看到的是一个"正常 AI API 在拒绝坏请求"的完整幻觉。

---

## 四、为什么选 Xray 而不是 sing-box

- **uTLS 指纹覆盖全**：`chrome` / `firefox` / `ios` 等一应俱全，且 `serverName` 与指纹解耦
- **xhttp transport**：支持自定义 method/path/headers，让内核层本身就发出 `POST /v1/embeddings`
- **混合流量处理**：大量 bulk 请求 + 偶尔 SSE 长流 + 不规则心跳混在一条连接上，抹平更稳

> 刻意避开 ws/grpc transport：它们的握手是 `GET … Upgrade`，与 AI API 的 POST 外观直接冲突。

---

## 五、目录结构

```
latent/
├── README.md               # 英文说明
├── README.zh-CN.md         # 本文档
├── LICENSE                 # MIT
├── .gitignore
├── src/
│   ├── constants.js        # 模型、HTTP 外观字段、时序与编码参数
│   ├── whisper.js          # 控制面编解码 + SSE 流模拟
│   ├── latent.js           # 数据面 v1 编解码 + 请求/响应构造
│   ├── embedding-cover.js  # 数据面 v2 分布保持型载体
│   └── selftest.js         # 编解码回环自测（无网络）
├── relay/
│   ├── gateway.js          # LatentClient / LatentServer + 泊松调度
│   ├── decoy.js            # 主动探测分类器 + 错误响应皮肤
│   ├── edge-server.js      # 对外监听入口：诱饵门控 → 真流式 SSE
│   ├── socks-bridge.js     # SOCKS5:1081 → 网关桥接（接通 Xray 断层）
│   └── mock-upstream.js    # 本地 mock AI API，用于回环验证
├── xray/
│   ├── client.json         # Xray 客户端（socks5 入，xhttp 出）
│   ├── server.json         # Xray 服务端（xhttp 入，socks5 出到网关）
│   ├── gen-cert.sh         # TLS 证书生成脚本
│   └── README.md           # 部署指南（英文）
├── singbox/
│   ├── client.json         # sing-box 客户端（VMess + http POST）
│   ├── server.json         # sing-box 服务端
│   └── README.md           # 部署指南（含与 Xray 版的差异）
├── windows/
│   ├── install.ps1         # 一键 Windows 客户端（PowerShell + Xray）
│   └── README.md           # Windows 部署指南
├── android/
│   ├── README.md           # NekoBox 协议插件说明
│   ├── fmt/latent/         # LatentBean + 分享链接/outbound 构建
│   ├── ui/profile/         # 配置界面
│   ├── res/                # 配置界面资源
│   └── patches/            # 6 处源码补丁 + apply.js
├── prod/                   # 产品化版本（全双工 / 可靠 / 加密）
│   ├── README.md           # 产品化说明与部署指南
│   ├── src/                # RLP / Session / Server / Client / SOCKS5
│   ├── test/               # 4 套产品化端到端测试
│   └── deploy/             # Caddy 反代 + 一键安装脚本
├── test/
│   ├── covertest.js        # 载体验证：往返 / 每向量封面独立性 / CRC / base64
│   ├── decoytest.js        # 主动探测对抗测试（13 种探测）
│   ├── e2e.js              # 端到端链路（v1 载体）
│   ├── e2e-v2.js           # 端到端链路（v2 载体）
│   └── bridge-test.js      # SOCKS5 → 网关桥接往返
└── REVIEW-FIXES.md         # 代码评审问题的修复记录
```

---

## 六、运行测试

```bash
node src/selftest.js     # 编解码回环，无网络
node test/covertest.js   # 载体验证：往返 / 封面独立性 / CRC / base64
node test/e2e.js         # 完整网关 + mock 上游（v1）
node test/e2e-v2.js      # 完整网关 + mock 上游（v2）
node test/decoytest.js   # 主动探测对抗（13 种探测）
node test/bridge-test.js # SOCKS5 → 网关桥接
```

六套测试全部通过，全部跑在合成样本上，不接触任何真实主机。

## 六·一、代码评审修复

社区锐评指出的问题（架构断层、假流式、多向量封面复用、配置错误等）已逐条核实并修复，详见 [`REVIEW-FIXES.md`](REVIEW-FIXES.md)。其中三条致命问题（1081 无监听、SSE 假流式、封面复用）已修复并有测试覆盖。

---

## 七、部署

传输内核有两套可选实现：

- **Xray 版**（[`xray/`](xray/)）：`VLESS + xhttp`，API 外观最精确，追求极致隐蔽首选
- **sing-box 版**（[`singbox/`](singbox/)）：`VMess + http transport (POST)`，更轻、部署更简单，保真度略低

两套配置后面的网关、编码层、诱饵层完全共用，可随时互换。详见 [`xray/README.md`](xray/README.md) 和 [`singbox/README.md`](singbox/README.md)（英文）。

**Windows 客户端**：[`windows/install.ps1`](windows/install.ps1) 一键安装（自动下载 Xray + 套配置 + 注册自启），详见 [`windows/README.md`](windows/README.md)。

**Android 客户端**：[`android/`](android/) 是一套 NekoBox 协议插件补丁——新增 LATENT 协议（继承 VMessBean，内核零改动），apply 后在 NekoBox 的"添加配置"菜单出现，外观为 `POST /v1/embeddings`。详见 [`android/README.md`](android/README.md)。

要点：

1. 用 `xray/gen-cert.sh RELAY_DOMAIN` 生成证书
   - **SNI 必须与证书域名一致**，用你自己合法的 `RELAY_DOMAIN`，不要硬套大厂域名
2. 把 `xray/client.json` / `server.json` 里的 `RELAY_HOST`、`RELAY_DOMAIN`、`UUID` 换成真值
3. 启动 Xray 服务端、LATENT 边缘服务器、Xray 客户端
4. 让任意支持 socks5 的工具走 `127.0.0.1:1080`

请求节奏在应用层用**泊松过程**采样间隔，绝不用固定定时器。bulk 流量留在数据面，且速率要符合人类正常使用 AI 的量级。

---

## 八、关于"会不会被发现"

分两层看：

**被动流量检测（DPI）**——很难抓：

- 载荷层：KS≈0.00065、L2 差 1e-6、每维扰动 1.5e-7，embedding 统计上和真的无法区分
- 协议层：`POST /v1/embeddings` + 合法 TLS + `chrome` JA4 指纹，和万千正常 RAG 应用一致
- 时序层：泊松间隔，无固定节拍

**主动探测 + 行为关联**——真正的风险：

- 证书合法性、SNI/证书一致性（最容易翻车的地方，本项目的 decoy 层已堵住探测侧）
- 端点能否扛住畸形请求（decoy 层负责）
- 行为链完整性：真 AI 应用会加载前端、字体、埋点，有长会话和后续查询
- 流量体量：账户日跑上亿 token 本身就是信号

**结论**：载荷、传输、调度、探测四层的工程已经做满，被动侧基本过；剩下的风险全在协议之外——证书是否合法、行为是否真的像个人在生活里用 AI、流量体量是否合理。

---

## 九、许可

MIT — 见 [`LICENSE`](LICENSE)。
