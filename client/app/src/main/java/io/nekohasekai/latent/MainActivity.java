package io.nekohasekai.latent;

import android.app.Activity;
import android.content.Intent;
import android.net.VpnService;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.TextView;

/** Minimal UI: paste a sing-box config (VMess over http/TLS), connect/disconnect. */
public class MainActivity extends Activity {

    private static final int REQ_VPN = 1;
    private EditText configBox;
    private TextView status;
    private Button toggle;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);
        configBox = findViewById(R.id.config);
        status = findViewById(R.id.status);
        toggle = findViewById(R.id.toggle);
        configBox.setText(defaultConfig());
        updateStatus();
        toggle.setOnClickListener(v -> {
            if (LATENTVpnService.running) {
                stopService(new Intent(this, LATENTVpnService.class));
                LATENTVpnService.running = false;
                updateStatus();
            } else {
                Intent prepare = VpnService.prepare(this);
                if (prepare != null) {
                    startActivityForResult(prepare, REQ_VPN);
                } else {
                    startVpn();
                }
            }
        });
    }

    private void startVpn() {
        Intent i = new Intent(this, LATENTVpnService.class);
        i.putExtra("config", configBox.getText().toString());
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(i);
        } else {
            startService(i);
        }
        LATENTVpnService.running = true;
        updateStatus();
    }

    @Override
    protected void onActivityResult(int req, int res, android.content.Intent data) {
        super.onActivityResult(req, res, data);
        if (req == REQ_VPN && res == RESULT_OK) startVpn();
    }

    private void updateStatus() {
        status.setText(LATENTVpnService.running ? "状态：已连接" : "状态：未连接");
        toggle.setText(LATENTVpnService.running ? "断开" : "连接");
    }

    /** Default configuration: LATENT node (VMess over http/TLS) on the v6 host. */
    public static String defaultConfig() {
        return "{\n" +
                "  \"log\": {\"level\": \"info\"},\n" +
                "  \"inbounds\": [\n" +
                "    {\"type\": \"tun\", \"tag\": \"tun-in\", \"stack\": \"gvisor\",\n" +
                "     \"inet4_address\": [\"10.0.0.2/30\"],\n" +
                "     \"inet6_address\": [\"fdfe:dcba:9876::2/126\"],\n" +
                "     \"mtu\": 9000, \"auto_detect_interface\": true}\n" +
                "  ],\n" +
                "  \"outbounds\": [\n" +
                "    {\"type\": \"vmess\", \"tag\": \"proxy\",\n" +
                "     \"server\": \"2a06:de00:401:9428::1\", \"server_port\": 9178,\n" +
                "     \"uuid\": \"a4d90e3b-7ffe-44f7-915f-f2da6034c1b4\", \"security\": \"auto\",\n" +
                "     \"transport\": {\"type\": \"http\", \"path\": \"/v1/embeddings\"},\n" +
                "     \"tls\": {\"enabled\": true, \"server_name\": \"latent.local\", \"insecure\": true,\n" +
                "              \"utls\": {\"enabled\": true, \"fingerprint\": \"chrome\"},\n" +
                "              \"alpn\": [\"h2\", \"http/1.1\"]}},\n" +
                "    {\"type\": \"direct\", \"tag\": \"direct\"},\n" +
                "    {\"type\": \"dns\", \"tag\": \"dns-out\"}\n" +
                "  ],\n" +
                "  \"dns\": {\"servers\": [{\"tag\": \"dns-direct\", \"address\": \"1.1.1.1\", \"detour\": \"direct\"}],\n" +
                "           \"rules\": [{\"outbound\": \"any\", \"server\": \"dns-direct\"}]},\n" +
                "  \"route\": {\"rules\": [\n" +
                "    {\"protocol\": \"dns\", \"action\": \"hijack-dns\"},\n" +
                "    {\"ip_is_private\": true, \"outbound\": \"direct\"}\n" +
                "  ]}\n" +
                "}\n";
    }
}
