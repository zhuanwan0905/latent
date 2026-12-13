package io.nekohasekai.sagernet.fmt.latent;

import androidx.annotation.NonNull;

import com.esotericsoftware.kryo.io.ByteBufferInput;
import com.esotericsoftware.kryo.io.ByteBufferOutput;

import org.jetbrains.annotations.NotNull;

import io.nekohasekai.sagernet.fmt.KryoConverters;
import io.nekohasekai.sagernet.fmt.v2ray.VMessBean;
import moe.matsuri.nb4a.utils.JavaUtil;

/**
 * LATENT protocol bean for NekoBox (sing-box core).
 *
 * Extends VMessBean so the existing
 * {@code buildSingBoxOutboundStandardV2RayBean()} builds the outbound with
 * zero core changes. LATENT simply pins the appearance fields to mimic an
 * OpenAI API call: VMess over HTTP POST to /v1/embeddings, TLS + uTLS chrome.
 */
public class LatentBean extends VMessBean {

    /** The fake OpenAI-ish endpoint path. sing-box http transport uses POST by default. */
    public String apiPath;
    /** Fake API key sent as Authorization header. */
    public String apiKey;
    /** Fake organization header. */
    public String organization;

    public static final String DEFAULT_PATH = "/v1/embeddings";
    public static final String DEFAULT_UA = "OpenAI/JS 4.68.0";

    public String protocolName() {
        return "LATENT";
    }

    @Override
    public void initializeDefaultValues() {
        super.initializeDefaultValues();

        // Pin the outbound to VMess + http transport + TLS uTLS, so the
        // generated sing-box config looks like a normal LLM API call.
        security = "tls";   // must be "tls" so buildSingBoxOutboundTLS emits TLS
                            // (and http transport therefore uses POST, not GET)
        if (JavaUtil.isNullOrBlank(type)) type = "http";
        if (JavaUtil.isNullOrBlank(path)) path = DEFAULT_PATH;
        if (JavaUtil.isNullOrBlank(host)) host = "";
        if (JavaUtil.isNullOrBlank(sni)) sni = "";
        if (JavaUtil.isNullOrBlank(alpn)) alpn = "h2,http/1.1";
        if (JavaUtil.isNullOrBlank(utlsFingerprint)) utlsFingerprint = "chrome";
        if (allowInsecure == null) allowInsecure = false;

        if (JavaUtil.isNullOrBlank(apiPath)) apiPath = DEFAULT_PATH;
        if (JavaUtil.isNullOrBlank(apiKey)) apiKey = "";
        if (JavaUtil.isNullOrBlank(organization)) organization = "";
    }

    @Override
    public void serialize(ByteBufferOutput output) {
        output.writeInt(1);           // LATENT schema version
        super.serialize(output);       // VMessBean fields (uuid, net, tls, ...)
        output.writeString(apiPath);
        output.writeString(apiKey);
        output.writeString(organization);
    }

    @Override
    public void deserialize(ByteBufferInput input) {
        int version = input.readInt();
        super.deserialize(input);
        if (version >= 1) {
            apiPath = input.readString();
            apiKey = input.readString();
            organization = input.readString();
        }
    }

    @NotNull
    @Override
    public LatentBean clone() {
        return KryoConverters.deserialize(new LatentBean(), KryoConverters.serialize(this));
    }

    // NekoBox uses its own uppercase CREATOR interface (newInstance/newArray),
    // NOT Android's Parcelable.Creator (which needs createFromParcel).
    public static final CREATOR<LatentBean> CREATOR = new CREATOR<LatentBean>() {
        @NonNull
        @Override
        public LatentBean newInstance() {
            return new LatentBean();
        }

        @Override
        public LatentBean[] newArray(int size) {
            return new LatentBean[size];
        }
    };
}
