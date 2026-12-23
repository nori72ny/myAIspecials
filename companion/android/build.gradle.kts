// Top-level build file. No app dependencies: platform APIs only ($0,
// nothing to phone home). MediaPipe Tasks Vision (on-device) is added at
// camera-integration time, pinned exactly, after its own evidence check.
plugins {
    id("com.android.application") version "8.5.2" apply false
    id("org.jetbrains.kotlin.android") version "2.0.20" apply false
}
