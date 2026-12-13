package io.nekohasekai.latent;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.VpnService;
import android.os.Build;
import android.os.IBinder;

import java.io.File;

import libcore.BoxInstance;
import libcore.Libcore;

/** VPN service: builds the TUN device and hands it to the sing-box Go core. */
public class LATENTVpnService extends VpnService {

    private static final String CHANNEL = "latent-vpn";
    public static volatile boolean running = false;
    private BoxInstance box;
    private Thread worker;

    public ConnectivityManager getConnectivityManager() {
        return (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
    }

    /** Called from the Go core via BoxPlatformInterface.openTun(). Runs on core thread. */
    public int startVpn() {
        Builder b = new Builder()
                .setSession("LATENT")
                .setMtu(9000);
        b.addAddress("10.0.0.2", 30);
        b.addAddress("fdfe:dcba:9876::2", 126);
        b.addDnsServer("10.0.0.1");
        b.addRoute("0.0.0.0", 0);
        b.addRoute("::", 0);
        // Do not route the tun's own traffic into itself.
        try { b.addDisallowedApplication(getPackageName()); } catch (Exception ignored) { }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) b.setMetered(false);
        Intent cfg = new Intent(this, MainActivity.class);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT |
                (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        b.setConfigureIntent(PendingIntent.getActivity(this, 0, cfg, flags));
        android.os.ParcelFileDescriptor pfd = b.establish();
        if (pfd == null) throw new IllegalStateException("VPN establish failed");
        // Detach the Java ParcelFileDescriptor; the Go core owns the fd now.
        // (Calling close() here would invalidate the fd.)
        return pfd.detachFd();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        LATENTPlatform.vpn = this;
        running = true;
        startForegroundNotification();
        final String config = intent != null && intent.getStringExtra("config") != null
                ? intent.getStringExtra("config")
                : MainActivity.defaultConfig();
        worker = new Thread(() -> {
            try {
                File ext = getExternalFilesDir(null);
                if (ext != null) {
                    File t = new File(ext, "core");
                    t.mkdirs();
                }
                box = Libcore.newSingBoxInstance(config, LATENTPlatform.INSTANCE);
                box.start();
                // start() blocks until the core stops.
            } catch (Throwable e) {
                Libcore.nekoLogPrintln("LATENT core error: " + e);
            } finally {
                stopSelf();
            }
        }, "latent-core");
        worker.start();
        return START_STICKY;
    }

    private void startForegroundNotification() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "LATENT VPN",
                    NotificationManager.IMPORTANCE_LOW);
            ((NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE))
                    .createNotificationChannel(ch);
        }
        Intent open = new Intent(this, MainActivity.class);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT |
                (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        Notification n = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(android.R.drawable.ic_menu_manage)
                .setContentTitle("LATENT")
                .setContentText("LATENT tunnel running")
                .setContentIntent(PendingIntent.getActivity(this, 0, open, flags))
                .setOngoing(true)
                .build();
        startForeground(1, n);
    }

    @Override
    public void onDestroy() {
        running = false;
        LATENTPlatform.vpn = null;
        try { if (box != null) box.close(); } catch (Exception ignored) { }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
