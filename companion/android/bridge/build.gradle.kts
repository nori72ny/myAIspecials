plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "jp.origin.jarvisbridge"
    compileSdk = 35

    defaultConfig {
        applicationId = "jp.origin.jarvisbridge"
        minSdk = 29
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0-prototype"
    }

    buildTypes {
        // A4: debug APK only at this stage (verification use, not for
        // distribution). Release signing / key custody is a separate
        // approval; no key material belongs in this tree or in CI.
        release {
            isMinifyEnabled = false
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    // Intentionally empty: platform APIs only, $0, nothing to phone home.
}

// Permission gate (A1 fix 2026-12-22): strip XML comments first, then
// extract <uses-permission> declarations and require EXACT allowlist
// match. The previous substring search failed on the manifest's own
// "NO android.permission.INTERNET" explanatory comment.
// A3: verifyMergedPermissions re-checks the merged manifest(s) after
// dependency manifest merging, fail-closed if none is found, and is a
// prerequisite of assembleDebug. UNVERIFIED until Gradle actually runs
// (no JDK/Android SDK in the prep environment).
val allowedPermissions = setOf("android.permission.INTERNET", "jp.origin.gesturecompanion.permission.COMMAND")
val forbiddenPermissions = setOf("android.permission.CAMERA", "android.permission.SYSTEM_ALERT_WINDOW", "android.permission.BIND_ACCESSIBILITY_SERVICE", "android.permission.FOREGROUND_SERVICE", "android.permission.FOREGROUND_SERVICE_CAMERA", "android.permission.POST_NOTIFICATIONS", "android.permission.RECORD_AUDIO")

fun declaredPermissions(manifestText: String): Set<String> {
    val noComments = manifestText.replace(
        Regex("<!--.*?-->", RegexOption.DOT_MATCHES_ALL), "")
    return Regex("<uses-permission(?:-sdk-23)?\\b[^>]*android:name\\s*=\\s*\"([^\"]+)\"")
        .findAll(noComments).map { it.groupValues[1] }.toSet()
}

fun checkManifestPermissions(label: String, manifestText: String) {
    val declared = declaredPermissions(manifestText)
    check(declared.intersect(forbiddenPermissions).isEmpty()) {
        "$label: forbidden permission declared: " +
            declared.intersect(forbiddenPermissions).sorted()
    }
    check(declared == allowedPermissions) {
        "$label: declared ${declared.sorted()} != allowed " +
            allowedPermissions.sorted()
    }
}

tasks.register("verifyPermissions") {
    description = "Fail unless source manifest permissions exactly match the allowlist."
    doLast {
        checkManifestPermissions(
            "source manifest",
            file("src/main/AndroidManifest.xml").readText())
    }
}
tasks.named("preBuild") { dependsOn("verifyPermissions") }

tasks.register("verifyMergedPermissions") {
    description = "Fail unless merged debug manifest permissions exactly match the allowlist."
    dependsOn(tasks.matching {
        it.name == "processDebugMainManifest" || it.name == "processDebugManifest"
    })
    doLast {
        val intermediates = layout.buildDirectory.dir("intermediates").get().asFile
        val merged = if (intermediates.isDirectory) {
            intermediates.walkTopDown()
                .filter { it.isFile && it.name == "AndroidManifest.xml" }
                .filter { it.path.contains("merged") && it.path.contains("debug") }
                .toList()
        } else {
            emptyList()
        }
        check(merged.isNotEmpty()) {
            "merged debug manifest not found under $intermediates (fail closed)"
        }
        merged.forEach { checkManifestPermissions(it.path, it.readText()) }
    }
}
tasks.matching { it.name == "assembleDebug" }
    .configureEach { dependsOn("verifyMergedPermissions") }
