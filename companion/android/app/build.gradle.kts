plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "jp.origin.gesturecompanion"
    compileSdk = 35

    defaultConfig {
        applicationId = "jp.origin.gesturecompanion"
        minSdk = 29
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0-prototype"
        // Personal device is arm64 (Pixel 9a). Shipping every ABI's
        // MediaPipe/LiteRT native libs would add tens of MB for
        // devices that will never run this; arm64-only is deliberate.
        // Revisit only if an x86_64 emulator build is ever approved.
        ndk {
            abiFilters += listOf("arm64-v8a")
        }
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
    // Hand-landmark runtime (model-bundling slice 2026-12-23).
    // Pinned exactly; $0, Apache-2.0. See MODEL_BUNDLING.md.
    // The datatransport metrics transport is EXCLUDED: upstream it
    // sends performance/utilisation metrics to Google and its AARs
    // declare INTERNET + ACCESS_NETWORK_STATE, both forbidden here.
    // Same-name no-network stand-ins live under
    // src/main/java/com/google/android/datatransport/ and drop
    // metrics in-process. Do not remove the exclusions without a
    // fresh telemetry + merged-manifest audit.
    implementation("com.google.mediapipe:tasks-vision:1.5.0") {
        exclude(group = "com.google.android.datatransport", module = "transport-api")
        exclude(group = "com.google.android.datatransport", module = "transport-runtime")
        exclude(group = "com.google.android.datatransport", module = "transport-backend-cct")
    }
}

// Permission gate (A1 fix 2026-12-22): strip XML comments first, then
// extract <uses-permission> declarations and require EXACT allowlist
// match. The previous substring search failed on the manifest's own
// "NO android.permission.INTERNET" explanatory comment.
// A3: verifyMergedPermissions re-checks the merged manifest(s) after
// dependency manifest merging, fail-closed if none is found, and is a
// prerequisite of assembleDebug. UNVERIFIED until Gradle actually runs
// (no JDK/Android SDK in the prep environment).
val allowedPermissions = setOf("android.permission.CAMERA", "android.permission.FOREGROUND_SERVICE", "android.permission.FOREGROUND_SERVICE_CAMERA", "android.permission.POST_NOTIFICATIONS")
val forbiddenPermissions = setOf("android.permission.INTERNET", "android.permission.ACCESS_NETWORK_STATE", "android.permission.FOREGROUND_SERVICE_DATA_SYNC", "android.permission.SYSTEM_ALERT_WINDOW", "android.permission.RECORD_AUDIO", "android.permission.RECEIVE_BOOT_COMPLETED", "android.permission.WAKE_LOCK", "jp.origin.gesturecompanion.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION")

fun declaredPermissions(manifestText: String): Set<String> {
    val noComments = manifestText.replace(
        Regex("<!--.*?-->", RegexOption.DOT_MATCHES_ALL), "")
    // tools:node="remove" entries strip library permissions at merge
    // time; they are not declarations and must not count as such.
    return Regex("<uses-permission(?:-sdk-23)?\\b[^>]*>")
        .findAll(noComments)
        .map { it.value }
        .filterNot { it.contains("tools:node=\"remove\"") }
        .mapNotNull {
            Regex("android:name\\s*=\\s*\"([^\"]+)\"")
                .find(it)?.groupValues?.get(1)
        }
        .toSet()
}

fun removedPermissions(manifestText: String): Set<String> {
    val noComments = manifestText.replace(
        Regex("<!--.*?-->", RegexOption.DOT_MATCHES_ALL), "")
    return Regex("<uses-permission(?:-sdk-23)?\\b[^>]*>")
        .findAll(noComments)
        .map { it.value }
        .filter { it.contains("tools:node=\"remove\"") }
        .mapNotNull {
            Regex("android:name\\s*=\\s*\"([^\"]+)\"")
                .find(it)?.groupValues?.get(1)
        }
        .toSet()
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

// Source manifest must keep the network-permission removals so a
// future dependency cannot silently merge INTERNET back in. (Merged
// manifests no longer contain the remove entries, hence source-only.)
val requiredRemovals = setOf(
    "android.permission.INTERNET",
    "android.permission.ACCESS_NETWORK_STATE",
    "android.permission.FOREGROUND_SERVICE_DATA_SYNC",
    "android.permission.RECEIVE_BOOT_COMPLETED",
    "android.permission.WAKE_LOCK",
    "jp.origin.gesturecompanion.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION")

fun checkRequiredRemovals(manifestText: String) {
    val removed = removedPermissions(manifestText)
    check(removed.containsAll(requiredRemovals)) {
        "source manifest: missing tools:node=remove for " +
            (requiredRemovals - removed).sorted()
    }
}

tasks.register("verifyPermissions") {
    description = "Fail unless source manifest permissions exactly match the allowlist."
    doLast {
        val source = file("src/main/AndroidManifest.xml").readText()
        checkManifestPermissions("source manifest", source)
        checkRequiredRemovals(source)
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
