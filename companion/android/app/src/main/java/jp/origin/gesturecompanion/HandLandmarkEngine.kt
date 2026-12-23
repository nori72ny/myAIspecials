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
 * MODEL NOT BUNDLED (hold): the candidate hand-landmarker model
 * (reported 7.8 MB, Apache-2.0; not independently verified in this
 * slice) and its runtime dependency are NOT included. Telemetry /
 * data-collection behaviour of the runtime is an open concern.
 * Bundling requires its own approval after the checks listed in
 * CAMERA_WIRING.md (exact file + hash + licence text, dependency and
 * merged-manifest audit, offline proof, Pixel 9a accuracy/latency/
 * battery measurement). Until then [UnavailableHandLandmarkEngine]
 * is the only engine and no hand can be detected: the camera opens,
 * frames are dropped, the pointer never moves, and the idle watchdog
 * disarms the session. That is the intended fail-closed state, not
 * a working gesture feature.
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
    /** Flip only in the separately approved model-bundling slice. */
    const val MODEL_BUNDLED = false

    /** Reported candidate size; UNVERIFIED until the file is hashed. */
    const val CANDIDATE_SIZE_MB_REPORTED = 7.8

    /** Reported candidate licence; UNVERIFIED until licence text read. */
    const val CANDIDATE_LICENCE_REPORTED = "Apache-2.0"
}
