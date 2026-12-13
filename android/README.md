# LATENT Android 客户端（NekoBox 协议插件）

基于 [NekoBoxForAndroid](https://github.com/MatsuriDayo/NekoBoxForAndroid) 新增一个 **LATENT** 协议，编译后出现在"添加配置 → 手动设置"菜单中。连接后的对外外观是 `POST /v1/embeddings`——和 LATENT 服务端网关的 AI API 伪装完全一致。

## 核心思路：继承 VMessBean，内核零改动

NekoBox 用 sing-box 内核，新协议通常要动内核。这里用一个巧妙做法：

- `LatentBean` **继承 VMessBean**
- 固化字段：`type=http`、`security=tls`、`path=/v1/embeddings`、`utlsFingerprint=chrome`、`alpn=h2,http/1.1`
- 直接复用 NekoBox 已有的 `buildSingBoxOutboundStandardV2RayBean()`

生成的内核配置天然就是：

```
vmess @ server:443
  transport = http (TLS 下 method 默认为 POST) path=/v1/embeddings
  tls = { enabled, server_name=SNI, utls={fingerprint:chrome}, alpn=[h2,http/1.1] }
```

**一个已验证的关键点**：NekoBox 的 http transport 在 `isTLS()==false` 时会强制 `method="GET"`（穿帮）。`isTLS()` 判定条件是 `security == "tls"`，所以 LATENT 必须把 `security` 设为字符串 `"tls"`（不是 `"auto"`）——本补丁已正确处理。

## 目录结构

```
android/
├── README.md                        # 本文档
├── fmt/latent/
│   ├── LatentBean.java              # 协议 Bean（继承 VMessBean）
│   └── LatentFmt.kt                 # 分享链接解析 + outbound 构建
├── ui/profile/
│   └── LatentSettingsActivity.kt    # 配置界面逻辑
├── res/xml/
│   └── latent_preferences.xml       # 配置界面 XML
├── res/values/
│   └── strings_latent.xml           # 字符串资源
└── patches/
    ├── README.md                    # 补丁说明
    ├── patches.json                 # 6 个现有文件的精确改动
    └── apply.js                     # 自动 apply 脚本（带 --check）
```

## 使用方法

```bash
# 1) 克隆 NekoBox 官方源码
git clone https://github.com/MatsuriDayo/NekoBoxForAndroid.git
cd NekoBoxForAndroid

# 2) 复制新增文件到对应目录
cp -r <本项目>/android/fmt/latent app/src/main/java/io/nekohasekai/sagernet/fmt/
cp <本项目>/android/ui/profile/LatentSettingsActivity.kt app/src/main/java/io/nekohasekai/sagernet/ui/profile/
cp <本项目>/android/res/xml/latent_preferences.xml app/src/main/res/xml/
cp <本项目>/android/res/values/strings_latent.xml app/src/main/res/values/

# 3) 校验补丁能匹配（联网拿原文件后 dry-run；见 patches/README.md）
# 4) apply 补丁到 6 个现有文件
node <本项目>/android/patches/apply.js . --check   # 先校验
node <本项目>/android/patches/apply.js .           # 再应用（自动备份 .bak）

# 5) 编译（需 Android SDK + JDK 17）
./gradlew assembleRelease
```

## 配置参数

| 字段 | 说明 |
|---|---|
| 服务器地址 / 端口 | LATENT 中继（通常 443） |
| UUID | 与服务端一致的 VLESS/VMess UUID |
| SNI | 必须与你服务端合法证书域名一致 |
| API path | 默认 `/v1/embeddings` |
| API key / Organization | 外观伪装头，按服务端 decoy 配置填 |
| uTLS fingerprint | 默认 `chrome` |

分享链接格式：

```
latent://UUID@host:443#name
```

## 验证状态

- 补丁已用 **NekoBox main 分支真实源码** 做过 `--check` 精确匹配：6/6 通过
- 实际 apply 后关键标识全部插入、大括号配对正确
- `security="tls"` → POST 外观、uTLS/TLS 字段生成路径已对照源码逐条核实
- 本机无 Android SDK/JDK，未编译 APK；在你自己的 NekoBox 源码树上 apply 后编译即可

## 与服务端的关系

App 只是"连上并伪装外观"的协议壳。真正的数据面（embeddings 编解码、分布保持载体、主动探测诱饵层）跑在服务端 `relay/` 与 `src/`。这套 Android 协议与 `xray/`、`singbox/`、`windows/` 三种客户端外观一致，可互换。
