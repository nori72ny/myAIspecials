package jp.origin.gesturecompanion

import android.content.Context
import android.graphics.Bitmap
import android.media.Image
import com.google.mediapipe.framework.image.BitmapImageBuilder
import com.google.mediapipe.tasks.core.BaseOptions
import com.google.mediapipe.tasks.core.Delegate
import com.google.mediapipe.tasks.vision.core.ImageProcessingOptions
import com.google.mediapipe.tasks.vision.core.RunningMode
import com.google.mediapipe.tasks.vision.handlandmarker.HandLandmarker
import java.security.MessageDigest

/**
 * Real on-device hand-landmark engine (model-bundling slice,
 * 2026-12-23). MediaPipe Hand Landmarker (full, float16, v1) bundled
 * as an asset + tasks-vision 1.5.0 pinned exactly; see
 * MODEL_BUNDLING.md for licence / size / permission / telemetry audit.
 *
 * Privacy shape (fail-closed at every step):
 * - The model asset is SHA-256 verified against the pinned hash
 *   before the runtime is created; mismatch or unreadable asset
 *   leaves [available] false and every detect() Unavailable.
 * - No INTERNET permission exists in this app, the upstream metrics
 *   transport (datatransport) is excluded and replaced by local
 *   no-network stand-ins that drop metrics in-process, and merged
 *   manifest removals + the permission gate keep it that way.
 * - Frames are converted to a Bitmap in memory, handed to the
 *   runtime, and recycled immediately. Nothing is stored or logged.
 * - CPU delegate explicitly (GPU delegate behaviour/heat UNVERIFIED;
 *   CPU latency on Pixel 9a is also UNVERIFIED until device runs).
 * - Any malformed result (size mismatch, != 21 landmarks, missing
 *   handedness) yields zero hands, never a partial/guessed hand.
 *   Downstream validation (LandmarkPipeline) still applies.
 *
 * UNVERIFIED: Kotlin compile in CI, Pixel 9a accuracy / mirror /
 * rotation / latency / heat / battery, stand-in linkage at runtime.
 */
class MediaPipeHandLandmarkEngine(context: Context) : HandLandmarkEngine {

    private val appContext: Context = context.applicationContext
    private var landmarker: HandLandmarker? = null
    private var lastTimestampMs: Long = -1L

    override val available: Boolean
        get() = landmarker != null

    init {
        landmarker = try {
            if (verifyModelAsset()) createLandmarker() else null
        } catch (e: Exception) {
            // Fail closed: unavailable engine, pointer never moves,
            // idle watchdog disarms. Never crash-loop the service.
            null
        } catch (e: LinkageError) {
            // Missing native lib / stand-in mismatch: same fail-closed.
            null
        }
    }

    private fun verifyModelAsset(): Boolean {
        val digest = MessageDigest.getInstance("SHA-256")
        var total = 0L
        appContext.assets.open(ModelBundlingGate.MODEL_ASSET_PATH).use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                digest.update(buffer, 0, read)
                total += read
            }
        }
        if (total != ModelBundlingGate.MODEL_SIZE_BYTES) return false
        val hex = digest.digest().joinToString("") { "%02x".format(it) }
        return hex == ModelBundlingGate.MODEL_SHA256
    }

    private fun createLandmarker(): HandLandmarker {
        val baseOptions = BaseOptions.builder()
            .setModelAssetPath(ModelBundlingGate.MODEL_ASSET_PATH)
            .setDelegate(Delegate.CPU)
            .build()
        val options = HandLandmarker.HandLandmarkerOptions.builder()
            .setBaseOptions(baseOptions)
            .setRunningMode(RunningMode.VIDEO)
            .setNumHands(MAX_HANDS)
            .setMinHandDetectionConfidence(MIN_CONFIDENCE)
            .setMinHandPresenceConfidence(MIN_CONFIDENCE)
            .setMinTrackingConfidence(MIN_CONFIDENCE)
            .build()
        return HandLandmarker.createFromOptions(appContext, options)
    }

    override fun detect(image: Image, frame: FrameInfo): LandmarkResult {
        val active = landmarker
            ?: return LandmarkResult.Unavailable(REASON_ENGINE_UNAVAILABLE)
        // VIDEO mode requires strictly increasing timestamps.
        if (frame.timestampMs <= lastTimestampMs) {
            return LandmarkResult.Hands(emptyList())
        }
        lastTimestampMs = frame.timestampMs
        val bitmap = yuv420ToBitmap(image)
            ?: return LandmarkResult.Hands(emptyList())
        try {
            val mpImage = BitmapImageBuilder(bitmap).build()
            try {
                val processing = ImageProcessingOptions.builder()
                    .setRotationDegrees(frame.rotationDegrees)
                    .build()
                val result = active.detectForVideo(
                    mpImage, processing, frame.timestampMs)
                return LandmarkResult.Hands(mapResult(result))
            } finally {
                mpImage.close()
            }
        } finally {
            bitmap.recycle()
        }
    }

    /**
     * Strict mapping: any inconsistency -> zero hands (fail closed).
     * Handedness label/score come from the top category per hand.
     */
    private fun mapResult(
        result: com.google.mediapipe.tasks.vision.handlandmarker
            .HandLandmarkerResult,
    ): List<HandObservation> {
        val landmarks = result.landmarks()
        val handednesses = result.handednesses()
        val world = result.worldLandmarks()
        if (landmarks.size != handednesses.size) return emptyList()
        if (landmarks.size > MAX_HANDS) return emptyList()
        val hasWorld = world.size == landmarks.size && landmarks.isNotEmpty()
        if (world.isNotEmpty() && !hasWorld) return emptyList()
        val hands = ArrayList<HandObservation>(landmarks.size)
        for (i in landmarks.indices) {
            val points = landmarks[i]
            if (points.size != LandmarkPipeline.LANDMARK_COUNT) {
                return emptyList()
            }
            val category = handednesses[i].firstOrNull()
                ?: return emptyList()
            val label = category.categoryName()
            if (label != "Left" && label != "Right") return emptyList()
            val worldPoints = if (hasWorld) {
                val wp = world[i]
                if (wp.size != LandmarkPipeline.LANDMARK_COUNT) {
                    return emptyList()
                }
                wp.map {
                    NormalizedLandmark(
                        it.x().toDouble(), it.y().toDouble(),
                        it.z().toDouble())
                }
            } else {
                null
            }
            hands.add(
                HandObservation(
                    handedness = label,
                    confidence = category.score().toDouble(),
                    landmarks = points.map {
                        NormalizedLandmark(
                            it.x().toDouble(), it.y().toDouble(),
                            it.z().toDouble())
                    },
                    worldLandmarks = worldPoints,
                ))
        }
        return hands
    }

    /**
     * YUV_420_888 -> ARGB Bitmap (BT.601 limited range, integer math).
     * Handles row/pixel strides; returns null on unexpected layout.
     * The caller recycles the bitmap; plane buffers are never kept.
     */
    private fun yuv420ToBitmap(image: Image): Bitmap? {
        val planes = image.planes
        if (planes.size != 3) return null
        val width = image.width
        val height = image.height
        if (width <= 0 || height <= 0) return null
        val yPlane = planes[0]
        val uPlane = planes[1]
        val vPlane = planes[2]
        val yBuffer = yPlane.buffer
        val uBuffer = uPlane.buffer
        val vBuffer = vPlane.buffer
        val pixels = IntArray(width * height)
        for (row in 0 until height) {
            val yRow = row * yPlane.rowStride
            val uvRow = (row / 2) * uPlane.rowStride
            val uvRowV = (row / 2) * vPlane.rowStride
            for (col in 0 until width) {
                val yIndex = yRow + col * yPlane.pixelStride
                val uIndex = uvRow + (col / 2) * uPlane.pixelStride
                val vIndex = uvRowV + (col / 2) * vPlane.pixelStride
                if (yIndex >= yBuffer.capacity() ||
                    uIndex >= uBuffer.capacity() ||
                    vIndex >= vBuffer.capacity()
                ) {
                    return null
                }
                val y = (yBuffer.get(yIndex).toInt() and 0xFF) - 16
                val u = (uBuffer.get(uIndex).toInt() and 0xFF) - 128
                val v = (vBuffer.get(vIndex).toInt() and 0xFF) - 128
                val yScaled = 1192 * y
                var r = (yScaled + 1634 * v) shr 10
                var g = (yScaled - 833 * v - 400 * u) shr 10
                var b = (yScaled + 2066 * u) shr 10
                r = r.coerceIn(0, 255)
                g = g.coerceIn(0, 255)
                b = b.coerceIn(0, 255)
                pixels[row * width + col] =
                    (0xFF shl 24) or (r shl 16) or (g shl 8) or b
            }
        }
        return Bitmap.createBitmap(pixels, width, height,
            Bitmap.Config.ARGB_8888)
    }

    override fun close() {
        try {
            landmarker?.close()
        } catch (e: Exception) {
            // Teardown must not crash the stop path.
        }
        landmarker = null
    }

    companion object {
        const val REASON_ENGINE_UNAVAILABLE = "engine-unavailable"
        private const val MAX_HANDS = 2
        private const val MIN_CONFIDENCE = 0.5f // PROVISIONAL (仮値)
    }
}
