import org.gradle.api.GradleException
import java.net.URI

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val releaseVersionCode = (System.getenv("ANDROID_VERSION_CODE")?.toIntOrNull()) ?: 1
val releaseVersionName = System.getenv("ANDROID_VERSION_NAME")?.takeIf { it.isNotBlank() } ?: "1.0.0"

val envTargetUrl = System.getenv("ANDROID_TARGET_URL")?.trim()?.takeIf { it.isNotEmpty() }
val stagingTargetUrl = envTargetUrl ?: "https://staging.dukaanmitra.in/"
val productionTargetUrl = envTargetUrl ?: "https://dukaanmitra.in/"

fun validateTargetUrl(url: String, requireHttps: Boolean): String? {
    val parsed = try {
        URI(url)
    } catch (e: Exception) {
        return "Invalid ANDROID_TARGET_URL '$url': ${e.message}"
    }
    val scheme = parsed.scheme?.lowercase()
    val host = parsed.host
    if (host.isNullOrBlank()) {
        return "ANDROID_TARGET_URL '$url' must include a valid host."
    }
    if (requireHttps && scheme != "https") {
        return "Production builds require an HTTPS ANDROID_TARGET_URL (got '$url')."
    }
    if (!requireHttps && scheme != "https" && scheme != "http") {
        return "Staging builds require an HTTP or HTTPS ANDROID_TARGET_URL (got '$url')."
    }
    return null
}

fun quoteBuildConfigString(value: String): String {
    val escaped = value.replace("\\", "\\\\").replace("\"", "\\\"")
    return "\"$escaped\""
}

val releasePackagingTaskRegex = Regex(
    "^(assemble|bundle|package|validatesigning|sign|install).*release(apk|bundle)?$",
    RegexOption.IGNORE_CASE
)

fun isReleasePackagingTask(taskName: String): Boolean {
    val simpleName = taskName.substringAfterLast(':')
    return releasePackagingTaskRegex.matches(simpleName)
}

val stagingTargetUrlError = validateTargetUrl(stagingTargetUrl, requireHttps = false)
if (stagingTargetUrlError != null) {
    gradle.taskGraph.whenReady {
        if (allTasks.any { task -> task.name.contains("Staging", ignoreCase = true) }) {
            throw GradleException(stagingTargetUrlError)
        }
    }
}

val productionTargetUrlError = validateTargetUrl(productionTargetUrl, requireHttps = true)
if (productionTargetUrlError != null) {
    gradle.taskGraph.whenReady {
        if (allTasks.any { task -> task.name.contains("Production", ignoreCase = true) }) {
            throw GradleException(productionTargetUrlError)
        }
    }
}

android {
    namespace = "com.dukaanmitra.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.dukaanmitra.app"
        minSdk = 26
        targetSdk = 35
        versionCode = releaseVersionCode
        versionName = releaseVersionName
        buildConfigField(
            "String",
            "CORE_ENGINE_API_URL",
            quoteBuildConfigString(System.getenv("CORE_ENGINE_API_URL") ?: "https://api.dukaanmitra.in")
        )
    }

    flavorDimensions += "env"
    productFlavors {
        create("staging") {
            dimension = "env"
            applicationIdSuffix = ".staging"
            buildConfigField("String", "TARGET_URL", quoteBuildConfigString(stagingTargetUrl))
        }
        create("production") {
            dimension = "env"
            buildConfigField("String", "TARGET_URL", quoteBuildConfigString(productionTargetUrl))
        }
    }

    signingConfigs {
        create("release") {
            val ksPath = System.getenv("ANDROID_KEYSTORE_PATH")?.trim()
            val ksPassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
            val keyAliasVal = System.getenv("ANDROID_KEY_ALIAS")?.trim()
            val keyPasswordVal = System.getenv("ANDROID_KEY_PASSWORD")
            val isCi = System.getenv("CI").equals("true", ignoreCase = true)
            val requireReleaseSigningEnv =
                System.getenv("REQUIRE_RELEASE_SIGNING")?.equals("true", ignoreCase = true) == true
            val allowLocalDebugSigning = findProperty("dukaanmitra.allowDebugReleaseSigning")
                ?.toString()
                ?.equals("true", ignoreCase = true) == true

            if (
                !ksPath.isNullOrEmpty() &&
                file(ksPath).isFile &&
                !ksPassword.isNullOrEmpty() &&
                !keyAliasVal.isNullOrEmpty() &&
                !keyPasswordVal.isNullOrEmpty()
            ) {
                storeFile = file(ksPath)
                storePassword = ksPassword
                keyAlias = keyAliasVal
                keyPassword = keyPasswordVal
            } else if (!isCi && !requireReleaseSigningEnv && allowLocalDebugSigning) {
                // Local-only opt-in for non-CI developer sideload builds.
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

gradle.taskGraph.whenReady {
    val releaseSigningTasks = setOf(
        "assembleRelease",
        "bundleRelease",
        "packageRelease",
        "validateSigningRelease",
        "signReleaseBundle",
        "installRelease"
    )
    val isCi = System.getenv("CI").equals("true", ignoreCase = true)
    val requireReleaseSigningEnv =
        System.getenv("REQUIRE_RELEASE_SIGNING")?.equals("true", ignoreCase = true) == true
    val allowLocalDebugSigning = findProperty("dukaanmitra.allowDebugReleaseSigning")
        ?.toString()
        ?.equals("true", ignoreCase = true) == true
    val requiresReleaseSigning = requireReleaseSigningEnv || allTasks.any { task ->
        task.project == project && (task.name in releaseSigningTasks || isReleasePackagingTask(task.name))
    }

    if (requiresReleaseSigning && !(!isCi && !requireReleaseSigningEnv && allowLocalDebugSigning)) {
        val ksPath = System.getenv("ANDROID_KEYSTORE_PATH")?.trim()
        val ksPassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
        val keyAliasVal = System.getenv("ANDROID_KEY_ALIAS")?.trim()
        val keyPasswordVal = System.getenv("ANDROID_KEY_PASSWORD")

        val missing = mutableListOf<String>()
        if (ksPath.isNullOrEmpty()) {
            missing.add("ANDROID_KEYSTORE_PATH")
        } else if (!file(ksPath).isFile) {
            missing.add("ANDROID_KEYSTORE_PATH (file not found at $ksPath)")
        }
        if (ksPassword.isNullOrEmpty()) missing.add("ANDROID_KEYSTORE_PASSWORD")
        if (keyAliasVal.isNullOrEmpty()) missing.add("ANDROID_KEY_ALIAS")
        if (keyPasswordVal.isNullOrEmpty()) missing.add("ANDROID_KEY_PASSWORD")

        if (missing.isNotEmpty()) {
            throw GradleException(
                "Release builds require persistent release signing credentials. " +
                    "Missing or invalid environment variables: ${missing.joinToString(", ")}"
            )
        }
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.swiperefreshlayout:swiperefreshlayout:1.1.0")
    implementation("androidx.webkit:webkit:1.12.1")
    testImplementation("junit:junit:4.13.2")
}

tasks.register("testDebugUnitTest") {
    group = "verification"
    description = "Runs debug unit tests for all env flavors."
    dependsOn("testStagingDebugUnitTest", "testProductionDebugUnitTest")
}

tasks.register("lintRelease") {
    group = "verification"
    description = "Runs release lint for all env flavors."
    dependsOn("lintStagingRelease", "lintProductionRelease")
}
