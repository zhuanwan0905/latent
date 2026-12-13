# 构建与实测记录

## 1. IPv6 协议实测（在这台 /128 鸡上完成）

**环境**：
- 主机：Debian 13 x86_64，31G RAM
- v6：`2a06:de00:401:9428::1/128`（eth0，独立 /128），另有 `::254/64`（brv6）
- v6 出口验证：`curl -6 https://www.google.com` → 200（经 `2001:4860:...`）

**结果**（`prod/test/v6.test.js 2a06:de00:401:9428::1`）：
```
LATENT IPv6 test (server binds 2a06:de00:401:9428::1)
  ok - IPv6 small payload round-trip got 31B
  ok - IPv6 multi-frame payload got 12000B
ALL PASSED
```
网关绑定在 eth0 的全局 v6 /128 地址，客户端经 v6 地址连接，小包 + 12000 字节多帧全双工往返通过。说明协议在纯 IPv6 sockaddr（`AF_INET6`）下工作正常。

> 局限：客户端与服务端在同一台机器上，走内核本地交付，非跨公网 v6 路径。跨公网需要第二台有 v6 的机器从外部连接；协议的 v6 socket 层已验证无误。

## 2. NekoBox + LATENT APK 编译

**产物**：`NekoBox-1.4.2-LATENT-arm64-v8a.apk`（22MB，debug build）
- 下载：https://github.com/zhuanwan0905/latent/releases/tag/neko-apk-v1
- 已验证 dex 内包含 `LatentBean`、`LatentSettingsActivity`、`action_new_latent`、`latent_preferences`

**编译链**（全部在远端完成）：
1. NekoBoxForAndroid 1.4.2 tag 源码
2. 应用 LATENT 协议补丁（6 个文件）+ 5 个新增文件
3. JDK 21 + Android SDK（platform 35 / build-tools 35.0.0 / NDK 25.0.8775105）
4. Go 1.25.1 + MatsuriDayo/gomobile（master2）+ 本地 sing-box / libneko 依赖（CI pin 的 commit）
5. `libcore/build.sh` 产出 `libcore.aar`（37MB）
6. `./gradlew assembleOssDebug` → BUILD SUCCESSFUL

**编译过程中修复的补丁问题**（已同步回仓库）：
- `ConfigurationFragment.kt` 缺 `LatentSettingsActivity` 的显式 import（NekoBox 全用显式 import，非通配）
- `LatentBean.java` 的 `protocolName()` 父类无此方法，去掉 `@Override`
- `LatentBean.java` 的 `CREATOR` 应为 NekoBox 自定义大写接口（newInstance/newArray），不是 Android Parcelable.Creator（需 createFromParcel）
- apply.js 生成的 `.bak` 备份在 res/ 目录会导致资源合并失败，编译前需 `find app/src -name '*.bak' -delete`
- **`AndroidManifest.xml` 必须注册 `LatentSettingsActivity`**——第一版 APK 漏了，点击 LATENT 菜单直接 ActivityNotFound 崩溃（用户报告"黑屏"）。已在 patches.json 加第 7 处修改并重编修复版 APK。
- `LatentSettingsActivity.serialize()` 的 `allowInsecure` 改为 `true`，使自签证书的服务端能连上（有真实 CA 证书时应改回 false）
- **Room 数据库迁移（启动即崩 / 连节点崩溃的根因）**：新增 `latentBean` 列改变了 schema 的 `identityHash`，但 version 还是 6——旧版用户升级后 Room 校验 identityHash 不匹配导致启动崩溃。参考 `whypuss/nekobox` 的成熟做法：`version = 7` + 显式 `MIGRATION_6_7`（`ALTER TABLE proxy_entities ADD COLUMN latentBean BLOB`，带 `hasColumn` 幂等检查），通过 `.addMigrations(MIGRATION_6_7)` 注册，旧节点无损保留。已用 python3 sqlite3 实测迁移：列加上、旧数据不丢。
- **`latent://` 分享链接**：`Formats.kt` 加导入分支（修复 `Expected BEGIN_OBJECT but was STRING` 报错——之前链接掉进兜底被当 JSON 解析），`ProxyEntity.toStdLink` 加 `is LatentBean -> toUri()`（排在 `is VMessBean` 之前，因继承关系）。注意 Kotlin 扩展 `toUri` 需 import `io.nekohasekai.sagernet.fmt.latent.toUri`。
- **本地无法跑 Android 模拟器**（VPS 无 KVM），所以采用：dex/Manifest 静态验证 + schema 生成检查 + sqlite migration 实测。若仍崩溃需用户提供 logcat。

四个 ABI 均编译成功（armeabi-v7a / arm64-v8a / x86 / x86_64），本地只取了 arm64-v8a。需要其他 ABI 可从远端 `/opt/build/NekoBoxForAndroid/app/build/outputs/apk/oss/debug/` 取。
