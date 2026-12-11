plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val releaseVersionCode = (System.getenv("ANDROID_VERSION_CODE")?.toIntOrNull()) ?: 1
val releaseVersionName = System.getenv("ANDROID_VERSION_NAME")?.takeIf { it.isNotBlank() } ?: "1.0.0"

android {
    namespace = "com.dukaanmitra.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.dukaanmitra.app"
        minSdk = 26
        targetSdk = 35
        versionCode = releaseVersionCode
        versionName = releaseVersionName

        buildConfigField("String", "TARGET_URL", "\"https://dukaanmitra.in/\"")
    }

    signingConfigs {
        create("release") {
            val requireReleaseSigning = System.getenv("REQUIRE_RELEASE_SIGNING")?.equals("true", ignoreCase = true) == true
            val ksPath = System.getenv("ANDROID_KEYSTORE_PATH")
            val ksPassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
            val ksAlias = System.getenv("ANDROID_KEY_ALIAS")
            val ksKeyPassword = System.getenv("ANDROID_KEY_PASSWORD")
            val hasReleaseKeystore = !ksPath.isNullOrBlank() &&
                file(ksPath).exists() &&
                !ksPassword.isNullOrBlank() &&
                !ksAlias.isNullOrBlank() &&
                !ksKeyPassword.isNullOrBlank()

            if (hasReleaseKeystore) {
                storeFile = file(ksPath!!)
                storePassword = ksPassword
                keyAlias = ksAlias
                keyPassword = ksKeyPassword
            } else if (requireReleaseSigning) {
                throw GradleException(
                    "REQUIRE_RELEASE_SIGNING=true but release signing configuration is incomplete. " +
                        "Provide ANDROID_KEYSTORE_PATH (existing file), ANDROID_KEYSTORE_PASSWORD, " +
                        "ANDROID_KEY_ALIAS, and ANDROID_KEY_PASSWORD."
                )
            } else {
                // Use Android debug certificate for local/CI verification builds when REQUIRE_RELEASE_SIGNING is unset.
                initWith(getByName("debug"))
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            signingConfig = signingConfigs.getByName("release")
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
        debug {
            applicationIdSuffix = ".debug"
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        buildConfig = true
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.swiperefreshlayout:swiperefreshlayout:1.1.0")
    implementation("androidx.webkit:webkit:1.12.1")
}
