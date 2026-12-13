# NekoBox 协议补丁：LATENT

这套补丁在 [NekoBoxForAndroid](https://github.com/MatsuriDayo/NekoBoxForAndroid) 中新增一个 **LATENT** 协议，编译后出现在"添加配置 → 手动设置"菜单里，外观为 `POST /v1/embeddings` 的伪装流量。

## 原理

LATENT Bean **继承 VMessBean**，复用 NekoBox 已有的 sing-box outbound 构建器（`buildSingBoxOutboundStandardV2RayBean`），因此**内核零改动**。通过固化这些字段实现 API 外观：

| 字段 | 值 | 效果 |
|---|---|---|
| `type` | `http` | http transport |
| `security` | `tls`（Bean 里由 `isTLS` 判定）| http transport 在 TLS 下默认发 **POST**（非 TLS 才是 GET） |
| `path` | `/v1/embeddings` | 请求路径 |
| `utlsFingerprint` | `chrome` | TLS 指纹伪装 |
| `alpn` | `h2,http/1.1` | 正常 HTTPS ALPN |
| `sni` | 你的域名 | 与证书一致 |

## 文件清单

**新增文件**（直接复制到 NekoBox 源码对应目录）：

| 文件 | 目标路径 |
|---|---|
| `fmt/latent/LatentBean.java` | `app/src/main/java/io/nekohasekai/sagernet/fmt/latent/LatentBean.java` |
| `fmt/latent/LatentFmt.kt` | `app/src/main/java/io/nekohasekai/sagernet/fmt/latent/LatentFmt.kt` |
| `ui/profile/LatentSettingsActivity.kt` | `app/src/main/java/io/nekohasekai/sagernet/ui/profile/LatentSettingsActivity.kt` |
| `res/xml/latent_preferences.xml` | `app/src/main/res/xml/latent_preferences.xml` |
| `res/values/strings_latent.xml` | `app/src/main/res/values/strings_latent.xml` |

**修改文件**（按 `patches/patches.json` 逐段 apply，共 8 个，`patches/SagerDatabase.kt` 是参考的完整版）：

1. `ProxyEntity.kt`
2. `TypeMap.kt`
3. `KryoConverters.java`
4. `ConfigBuilder.kt`
5. `ConfigurationFragment.kt`（import + onOptionsItemSelected）
6. `res/menu/add_profile_menu.xml`
7. `AndroidManifest.xml`（注册 LatentSettingsActivity——漏了会点击 LATENT 黑屏崩溃）
8. `SagerDatabase.kt`（Room 数据库 version 6→7 + MIGRATION_6_7 加列——漏了会启动即崩 / 连节点崩溃；参考完整版 `patches/SagerDatabase.kt`）

> 编译前务必 `find app/src -name '*.bak' -delete`，否则 res 目录的 .bak 会让资源合并失败。

## Apply 步骤

```bash
# 1) 克隆 NekoBox（在你自己的目录）
git clone https://github.com/MatsuriDayo/NekoBoxForAndroid.git
cd NekoBoxForAndroid

# 2) 复制新增文件
cp -r <latent>/android/fmt/latent app/src/main/java/io/nekohasekai/sagernet/fmt/
cp <latent>/android/ui/profile/LatentSettingsActivity.kt app/src/main/java/io/nekohasekai/sagernet/ui/profile/
cp <latent>/android/res/xml/latent_preferences.xml app/src/main/res/xml/
cp <latent>/android/res/values/strings_latent.xml app/src/main/res/values/

# 3) 按 patches/01..06 修改现有文件（每个 patch 文件里有精确的 old/new 片段）

# 4) 编译（需要 Android SDK + JDK 17）
./gradlew assembleRelease
```

每个 patch 文件用"搜索 old → 替换为 new"的方式描述，可用任意编辑器或 `apply-patches.py` 脚本自动完成。

## 验证

编译安装后：

- 主界面右上角 `+` → 手动设置 → 应出现 **LATENT** 项
- 填入服务器/UUID/SNI/API key 后保存
- 导出的 sing-box 配置里应含 `type: vmess`、`transport.type: http`、`path: /v1/embeddings`、`tls.utls.fingerprint: chrome`

## 注意

- 这是协议壳，真正的数据面（embeddings 编解码、诱饵层）跑在服务端 `relay/`；App 只负责连上并伪装外观。
- SNI 必须与你服务端的合法证书域名一致，否则 TLS 握手失败。
- API key / org 头是外观伪装，填占位符也能连（服务端 decoy 用的是它自己的 key 校验），按你的服务端配置填。
