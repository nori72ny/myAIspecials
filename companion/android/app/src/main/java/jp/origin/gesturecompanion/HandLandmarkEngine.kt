package jp.origin.gesturecompanion

import android.media.Image

/**
 * Hand-landmark engine boundary (camera wiring slice, 2026-12-23).
 *
 * The camera pipeline delivers frames to an engine through this
 * interface only. Contract for any future real engine:
 * - On-device only. No network, no telemetry, no analytics init.
 *   (The injector has no INTERNET permission, but a bundled runtime
 *   must still be audited: merged-manifest diff, native libraries,
 *   and default data-collection switches.)
 * - Must not retain the [Image] or its plane buffers after [detect]
 *   returns; the caller closes the image immediately afterwards.
 *   Must not write frames or landmarks to storage or logs.
 * - Returns observations in the exact [HandObservation] shape the
 *   pure pipeline validates (21 landmarks, handedness label,
 *   confidence). Invalid output fails closed downstream.
 * - [close] releases the model/runtime; called on emergency stop.
 *
 * MODEL BUNDLED (2026-12-23 slice): MediaPipe Hand Landmarker
 * (full, float16, v1; Apache-2.0; SHA-256 pinned in
 * [ModelBundlingGate]) + tasks-vision 1.5.0. The upstream metrics
 * transport is excluded and replaced by no-network stand-ins; see
 * MODEL_BUNDLING.md for the licence / size / permission / telemetry
 * audit. [UnavailableHandLandmarkEngine] remains the fail-closed
 * fallback whenever the real engine cannot initialise (hash
 * mismatch, linkage failure): pointer never moves, idle watchdog
 * disarms. Device behaviour is UNVERIFIED until Pixel 9a runs.
 */
data class FrameInfo(
    val widthPx: Int,
    val heightPx: Int,
    /** Degrees the frame must be rotated to be upright (0/90/180/270). */
    val rotationDegrees: Int,
    /** Monotonic arrival time (SystemClock.uptimeMillis). */
    val timestampMs: Long,
)

sealed class LandmarkResult {
    data class Hands(val hands: List<HandObservation>) : LandmarkResult()
    data class Unavailable(val reason: String) : LandmarkResult()
}

interface HandLandmarkEngine {
    /** True only for a real, approved, bundled on-device engine. */
    val available: Boolean

    fun detect(image: Image, frame: FrameInfo): LandmarkResult

    fun close()
}

/** Fail-closed placeholder while the model bundling decision is held. */
class UnavailableHandLandmarkEngine : HandLandmarkEngine {
    override val available: Boolean = false

    override fun detect(image: Image, frame: FrameInfo): LandmarkResult =
        LandmarkResult.Unavailable(REASON_MODEL_NOT_BUNDLED)

    override fun close() = Unit

    companion object {
        const val REASON_MODEL_NOT_BUNDLED = "model-not-bundled"
    }
}

object ModelBundlingGate {
    /** True since the 2026-12-23 model-bundling slice. */
    const val MODEL_BUNDLED = true

    const val MODEL_ASSET_PATH = "hand_landmarker.task"

    /** Exact bundled size; verified at engine start (fail-closed). */
    const val MODEL_SIZE_BYTES = 7819105L

    /** SHA-256 of the official float16/1 asset; verified at start. */
    const val MODEL_SHA256 =
        "fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1"

    const val MODEL_LICENCE = "Apache-2.0"

    /** Pinned runtime; bump only with a fresh telemetry audit. */
    const val RUNTIME_VERSION = "1.5.0"
}
