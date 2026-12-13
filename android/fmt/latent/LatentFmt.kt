package io.nekohasekai.sagernet.fmt.latent

import io.nekohasekai.sagernet.ktx.urlSafe
import moe.matsuri.nb4a.SingBoxOptions
import moe.matsuri.nb4a.SingBoxOptions.Outbound
import moe.matsuri.nb4a.utils.Util
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/**
 * Parse a LATENT share link:
 *   latent://UUID@host:port#name
 *   query: ?path=/v1/embeddings&sni=api.example.com&key=sk-xxx&org=org-xxx&fp=chrome
 */
fun parseLatent(link: String): LatentBean {
    val url = ("http://" + link.substringAfter("://")).toHttpUrlOrNull()
        ?: error("Not supported: $link")
    return LatentBean().apply {
        name = url.fragment
        serverAddress = url.host
        serverPort = url.port
        uuid = url.username
        path = url.queryParameter("path") ?: LatentBean.DEFAULT_PATH
        apiPath = path
        sni = url.queryParameter("sni") ?: ""
        host = url.queryParameter("host") ?: ""
        apiKey = url.queryParameter("key") ?: ""
        organization = url.queryParameter("org") ?: ""
        val fp = url.queryParameter("fp")
        if (!fp.isNullOrBlank()) utlsFingerprint = fp
    }
}

fun LatentBean.toUri(): String {
    val builder = okhttp3.HttpUrl.Builder()
        .scheme("http")
        .host(serverAddress)
        .port(serverPort)
        .username(uuid)
    if (!path.isNullOrBlank()) builder.addQueryParameter("path", path)
    if (!sni.isNullOrBlank()) builder.addQueryParameter("sni", sni)
    if (!host.isNullOrBlank()) builder.addQueryParameter("host", host)
    if (!apiKey.isNullOrBlank()) builder.addQueryParameter("key", apiKey)
    if (!organization.isNullOrBlank()) builder.addQueryParameter("org", organization)
    if (!utlsFingerprint.isNullOrBlank()) builder.addQueryParameter("fp", utlsFingerprint)
    if (!name.isNullOrBlank()) builder.encodedFragment(name.urlSafe())
    return builder.build().toString().replaceFirst("http://", "latent://")
}

/**
 * Build the sing-box outbound for LATENT.
 *
 * Because LatentBean extends VMessBean and pins security=tls + type=http,
 * the standard builder already emits:
 *   vmess @ host:443, transport http POST <path>, TLS SNI=<sni>, uTLS=<fp>
 * i.e. a `POST /v1/embeddings` shaped outbound. We delegate to it directly.
 */
fun buildSingBoxOutboundLatentBean(bean: LatentBean): Outbound {
    // Force appearance fields right before build, in case they were edited.
    bean.security = "tls"   // TLS makes sing-box http transport use POST
    bean.type = "http"
    if (bean.path.isNullOrBlank()) bean.path = LatentBean.DEFAULT_PATH
    if (bean.utlsFingerprint.isNullOrBlank()) bean.utlsFingerprint = "chrome"
    if (bean.alpn.isNullOrBlank()) bean.alpn = "h2,http/1.1"
    return io.nekohasekai.sagernet.fmt.v2ray.buildSingBoxOutboundStandardV2RayBean(bean)
}
