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
    "^(assemble|bundle|package|validatesigning|sign).*release(apk|bundle)?$",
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
            val ksPath = System.getenv("ANDROID_KEYSTORE_PATH")
            val ksPassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
            val kAlias = System.getenv("ANDROID_KEY_ALIAS")
            val kPassword = System.getenv("ANDROID_KEY_PASSWORD")

            val missingVars = listOf(
                "ANDROID_KEYSTORE_PATH" to ksPath,
                "ANDROID_KEYSTORE_PASSWORD" to ksPassword,
                "ANDROID_KEY_ALIAS" to kAlias,
                "ANDROID_KEY_PASSWORD" to kPassword
            ).filter { (_, value) -> value.isNullOrBlank() }.map { (name, _) -> name }

            val signingError = when {
                missingVars.isNotEmpty() ->
                    "Release signing requires environment variables: ${missingVars.joinToString(", ")}"
                !file(ksPath!!).isFile ->
                    "Release keystore file not found at ANDROID_KEYSTORE_PATH=$ksPath"
                else -> null
            }

            if (signingError == null) {
                storeFile = file(ksPath!!)
                storePassword = ksPassword
                keyAlias = kAlias
                keyPassword = kPassword
            } else {
                val isReleasePackagingRequested = gradle.startParameter.taskNames.any { taskName ->
                    isReleasePackagingTask(taskName)
                }
                if (isReleasePackagingRequested) {
                    throw GradleException(signingError)
                }
                gradle.taskGraph.whenReady {
                    if (allTasks.any { task -> isReleasePackagingTask(task.name) }) {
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
