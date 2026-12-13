plugins {
    id("com.android.application")
}

android {
    namespace = "io.nekohasekai.latent"
    compileSdk = 35

    defaultConfig {
        applicationId = "io.nekohasekai.latent"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "1.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
        debug {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    // Built sing-box Go core: libgojni.so (all ABIs) + go.Seq + libcore.* classes.
    implementation(files("libs/libcore.aar"))
}
