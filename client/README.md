# LATENT Client（独立 Android 客户端）

不再依赖 NekoBox——这是一个**从零写的独立 App**，直接用我们编译好的 sing-box Go 核心（`libcore.aar` + `libgojni.so`）。没有数据库、没有协议 Bean、没有 Room 迁移、没有那些乱七八糟的补丁冲突。

## 为什么重写

NekoBox 加协议要改 8+ 处源码（Room schema、Manifest、分享分发、数据库迁移……），每处都可能崩。独立客户端只需要四件事：

1. `LATENTApplication` — 初始化 Go 核心（`Libcore.initCore`）
2. `LATENTPlatform` — 实现 Go 核心要的三个回调（VpnService protect/openTun、DNS）
3. `LATENTVpnService` — 建 TUN 把 fd 交给核心，启动 sing-box
4. `MainActivity` — 一个配置输入框 + 连接按钮

## 用法

1. 安装 `LATENT-Client-v1.apk`（release: https://github.com/zhuanwan0905/latent/releases/tag/client-v1）
2. 打开 App，首屏已预填好节点配置（指向那台 v6 鸡的 9178 端口）
3. 点"连接" → 系统弹 VPN 授权 → 允许
4. 状态变"已连接"即通；配置框里可粘贴任意 sing-box JSON 配置换节点

配置框里就是标准的 sing-box 配置，改 `server`/`server_port`/`uuid`/`tls.server_name` 即可换节点。默认配置用的是 VMess over http transport (`/v1/embeddings`) + TLS + uTLS chrome——外观就是一次正常的 AI API 调用。

## 技术细节

- **VPN 模式**：`VpnService.Builder` 建 TUN（`10.0.0.2/30` + `fdfe:dcba:9876::2/126`，MTU 9000），`BoxPlatformInterface.openTun()` 返回 `pfd.detachFd()` 给 Go 核心
- **流量保护**：`autoDetectInterfaceControl(fd)` → `VpnService.protect(fd)` 防止回环
- **DNS**：sing-box 内置 DNS（`1.1.1.1` via direct detour），DNS 流量 hijack
- **核心版本**：来自 NekoBox 1.4.2 的 `libcore.aar`（sing-box 1.12.19-neko-1，四个 ABI 都在）

## 编译

项目在 `client/`，需要 JDK 21 + Android SDK 35（libcore.aar 已放在 `client/app/libs/`）：

```bash
cd client
echo "sdk.dir=/path/to/android-sdk" > local.properties
./gradlew assembleDebug
# → app/build/outputs/apk/debug/app-debug.apk
```

## 已知限制

- 98MB（四个 ABI 的 Go .so 全打进去了）；要瘦身可只对目标 ABI 编译
- 配置框里的 JSON 是明文存在内存里，没做持久化（重开恢复默认）
- 自签证书用 `insecure: true`；有真实域名证书时改掉并设 `server_name`
- 本机 VPS 无 KVM 跑不了模拟器，做的是静态验证（dex/so/资源）+ 编译验证，未做真机点击测试

## 源码结构

```
client/
├── settings.gradle.kts / build.gradle.kts / gradle.properties
└── app/src/main/
    ├── AndroidManifest.xml
    ├── java/io/nekohasekai/latent/
    │   ├── LATENTApplication.java   # initCore
    │   ├── LATENTPlatform.java      # 3 个 Go 回调接口
    │   ├── LATENTVpnService.java    # TUN + 核心启动
    │   └── MainActivity.java        # UI + 默认配置
    └── res/layout/activity_main.xml
```
