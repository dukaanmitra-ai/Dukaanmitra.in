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
            val ksPath = System.getenv("ANDROID_KEYSTORE_PATH")?.trim()
            val ksPassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
            val keyAliasEnv = System.getenv("ANDROID_KEY_ALIAS")
            val keyPasswordEnv = System.getenv("ANDROID_KEY_PASSWORD")
            val isCi = System.getenv("CI").equals("true", ignoreCase = true)
            val allowLocalDebugSigning = findProperty("dukaanmitra.allowDebugReleaseSigning")
                ?.toString()
                ?.equals("true", ignoreCase = true) == true
            val hasReleaseKeystore = !ksPath.isNullOrBlank() &&
                file(ksPath).exists() &&
                !ksPassword.isNullOrBlank() &&
                !keyAliasEnv.isNullOrBlank() &&
                !keyPasswordEnv.isNullOrBlank()

            if (hasReleaseKeystore) {
                storeFile = file(ksPath!!)
                storePassword = ksPassword
                keyAlias = keyAliasEnv
                keyPassword = keyPasswordEnv
            } else if (!isCi && allowLocalDebugSigning) {
                // Local-only opt-in for non-CI developer sideload builds.
                initWith(getByName("debug"))
            } else {
                val isReleaseRequested = gradle.startParameter.taskNames.any {
                    it.contains("Release", ignoreCase = true)
                }
                val signingError = "Android release signing is not configured. " +
                    "Set ANDROID_KEYSTORE_PATH (to an existing keystore file), ANDROID_KEYSTORE_PASSWORD, " +
                    "ANDROID_KEY_ALIAS, and ANDROID_KEY_PASSWORD. " +
                    "For local non-CI builds only, pass -Pdukaanmitra.allowDebugReleaseSigning=true."
                if (isReleaseRequested) {
                    throw org.gradle.api.GradleException(signingError)
                }
                gradle.taskGraph.whenReady {
                    if (allTasks.any { it.name.contains("Release", ignoreCase = true) }) {
                        throw org.gradle.api.GradleException(signingError)
                    }
                }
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
