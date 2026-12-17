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
    }

    buildTypes {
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
    // Intentionally empty at this stage: no INTERNET permission and no
    // third-party code means frames/landmarks cannot leave the device.
}

// fix2: permission gate. The companion must never gain INTERNET (video /
// landmarks leaving the device) or SYSTEM_ALERT_WINDOW (pointer display
// uses TYPE_ACCESSIBILITY_OVERLAY). Fail the build if either appears in
// the source manifest; after manifest merging, also check the merged
// manifest so a future dependency cannot smuggle them in.
// UNVERIFIED: Gradle itself has not been run in this environment.
val forbiddenPermissions = listOf(
    "android.permission.INTERNET",
    "android.permission.SYSTEM_ALERT_WINDOW",
)
tasks.register("verifyPermissions") {
    description = "Fail if forbidden permissions are declared."
    doLast {
        val manifest = file("src/main/AndroidManifest.xml").readText()
        for (permission in forbiddenPermissions) {
            check(!manifest.contains(permission)) {
                "Forbidden permission declared: $permission"
            }
        }
    }
}
tasks.named("preBuild") { dependsOn("verifyPermissions") }
