package io.nekohasekai.latent;

import android.os.Build;

import java.net.InetSocketAddress;

import libcore.BoxPlatformInterface;
import libcore.ExchangeContext;
import libcore.LocalDNSTransport;
import libcore.NB4AInterface;

/** Implements the three callbacks the Go core needs. */
public class LATENTPlatform implements BoxPlatformInterface, NB4AInterface, LocalDNSTransport {

    public static final LATENTPlatform INSTANCE = new LATENTPlatform();

    /** Set by LATENTVpnService while running. */
    public static volatile LATENTVpnService vpn;

    private LATENTPlatform() {}

    // ---------------- BoxPlatformInterface ----------------

    @Override
    public void autoDetectInterfaceControl(int fd) {
        if (vpn != null) vpn.protect(fd);
    }

    @Override
    public long openTun(String singTunOptionsJson, String tunPlatformOptionsJson) throws Exception {
        if (vpn == null) throw new IllegalStateException("no VpnService running");
        return vpn.startVpn();
    }

    @Override
    public boolean useProcFS() {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.Q;
    }

    @Override
    public int findConnectionOwner(int ipProto, String srcIp, int srcPort,
                                   String destIp, int destPort) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && vpn != null) {
            try {
                return vpn.getConnectivityManager().getConnectionOwnerUid(
                        ipProto,
                        new InetSocketAddress(srcIp, srcPort),
                        new InetSocketAddress(destIp, destPort));
            } catch (Exception ignored) { }
        }
        return -1;
    }

    @Override
    public String packageNameByUid(int uid) {
        if (uid <= 1000) return "android";
        if (vpn != null) {
            try {
                String p = vpn.getPackageManager().getNameForUid(uid);
                if (p != null) return p;
            } catch (Exception ignored) { }
        }
        return "unknown";
    }

    @Override
    public int uidByPackageName(String packageName) {
        return 0;
    }

    @Override
    public String wifiState() {
        return "wifi";
    }

    // ---------------- NB4AInterface ----------------

    @Override
    public boolean useOfficialAssets() {
        return true;
    }

    @Override
    public void selector_OnProxySelected(String selectorTag, String tag) {
        // no selector in this minimal client
    }

    // ---------------- LocalDNSTransport ----------------
    // Use the system resolver via InetAddress for A/AAAA; raw DNS not needed
    // because the generated config uses sing-box's own DNS (local/direct).

    @Override
    public void exchange(ExchangeContext ctx, byte[] message) {
        // Not used: config does not enable local DNS hijack through this path.
        ctx.errorCode(1);
    }

    @Override
    public void lookup(ExchangeContext ctx, String domain, String network) {
        try {
            java.net.InetAddress[] addrs = java.net.InetAddress.getAllByName(domain);
            StringBuilder sb = new StringBuilder();
            for (java.net.InetAddress a : addrs) {
                if (a instanceof java.net.Inet4Address && !"ipv6".equals(network)) {
                    sb.append(a.getHostAddress()).append(' ');
                } else if (a instanceof java.net.Inet6Address && !"ipv4".equals(network)) {
                    sb.append(a.getHostAddress()).append(' ');
                }
            }
            ctx.success(sb.toString().trim());
        } catch (Exception e) {
            ctx.errorCode(2);
        }
    }

    @Override
    public long networkHandle() {
        return 0;
    }

    @Override
    public boolean raw() {
        return false;
    }
}
