import org.gradle.api.GradleException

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
            val kAlias = System.getenv("ANDROID_KEY_ALIAS")
            val kPassword = System.getenv("ANDROID_KEY_PASSWORD")
            val isCi = System.getenv("CI").equals("true", ignoreCase = true)
            val allowLocalDebugSigning = findProperty("dukaanmitra.allowDebugReleaseSigning")
                ?.toString()
                ?.equals("true", ignoreCase = true) == true

            val missingVars = listOf(
                "ANDROID_KEYSTORE_PATH" to ksPath,
                "ANDROID_KEYSTORE_PASSWORD" to ksPassword,
                "ANDROID_KEY_ALIAS" to kAlias,
                "ANDROID_KEY_PASSWORD" to kPassword
            ).filter { (_, value) -> value.isNullOrBlank() }.map { (name, _) -> name }

            val signingError = when {
                missingVars.isNotEmpty() ->
                    "Release signing requires environment variables: ${missingVars.joinToString(", ")}. " +
                        "For local non-CI builds only, pass -Pdukaanmitra.allowDebugReleaseSigning=true."
                !file(ksPath!!).isFile ->
                    "Release keystore file not found at ANDROID_KEYSTORE_PATH=$ksPath. " +
                        "For local non-CI builds only, pass -Pdukaanmitra.allowDebugReleaseSigning=true."
                else -> null
            }

            if (signingError == null) {
                storeFile = file(ksPath!!)
                storePassword = ksPassword
                keyAlias = kAlias
                keyPassword = kPassword
            } else if (!isCi && allowLocalDebugSigning) {
                // Local-only opt-in for non-CI developer sideload builds.
                initWith(getByName("debug"))
            } else {
                val isReleaseTaskRequested = gradle.startParameter.taskNames.any { taskName ->
                    taskName.contains("release", ignoreCase = true)
                }
                if (isReleaseTaskRequested) {
                    throw GradleException(signingError)
                }
                gradle.taskGraph.whenReady {
                    if (allTasks.any { task -> task.name.contains("release", ignoreCase = true) }) {
                        throw GradleException(signingError)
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
