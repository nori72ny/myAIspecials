// Added 2026-12-16: build scaffolding was entirely missing (no Gradle files).
// Versions are a known-stable pair at writing time; verify against current
// Android Studio defaults at first build. UNVERIFIED (no SDK here).
pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
    }
}
rootProject.name = "OriginJarvisCompanion"
include(":app", ":bridge")
