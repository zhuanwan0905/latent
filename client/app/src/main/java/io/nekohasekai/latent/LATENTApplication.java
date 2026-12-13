package io.nekohasekai.latent;

import android.app.Application;

import go.Seq;
import libcore.Libcore;

/** Initializes the sing-box Go core once, at app startup. */
public class LATENTApplication extends Application {
    public static LATENTApplication app;

    @Override
    public void onCreate() {
        super.onCreate();
        app = this;
        Seq.setContext(this);
        // process, cacheDir, filesDir, assetsDir, logBuf, verbose, callbacks
        Libcore.initCore(
                getPackageName(),
                getCacheDir().getAbsolutePath() + "/",
                getFilesDir().getAbsolutePath() + "/",
                getExternalFilesDir(null).getAbsolutePath() + "/",
                1024 * 256,
                true,
                LATENTPlatform.INSTANCE,
                LATENTPlatform.INSTANCE,
                LATENTPlatform.INSTANCE
        );
        Libcore.touch();
    }

    @Override
    public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        Libcore.forceGc();
    }
}
