package jp.origin.gesturecompanion

import kotlin.math.hypot
import kotlin.math.sqrt

/**
 * Camera-landmark -> gesture adapter (pure logic, no Android imports),
 * fix2 2026-12-17. Mirror of landmark_adapter.py with the SAME defences
 * (the previous Kotlin file had feature extraction only: no time
 * discipline, no arming gate, no identity lock, so the Python 30/30 was
 * not evidence for the shipped code). The parity harness drives both
 * implementations with identical vectors and diffs canonical output.
 *
 * Defences (fail-closed; worst case is a cancelled drag, never a click):
 * - armed defaults to false; arming / abnormal reset / identity change /
 *   1<->2 mode change starts a neutral quarantine (NEUTRAL_FRAMES
 *   consecutive neutral frames with a hand present) before any pinch.
 * - Identity lock by handedness + wrist position; handedness flip or a
 *   wrist jump > JUMP_THRESHOLD while pinching resets + quarantines
 *   instead of switching hands mid-pinch.
 * - Mode arbitration: two hands => single-hand machine and air-tap are
 *   reset; only the two-hand planner runs, only while both pinch and
 *   neither is a fist. Identity is by handedness, never arrival order.
 * - Time discipline: finite timestamps in [0, MAX_TIMESTAMP_MS];
 *   NaN/huge/regression/duplicate rejects + resets + quarantines
 *   without moving the reference clock. poll() watchdog cancels an
 *   active gesture when frames stall.
 * - Aspect correction with required image dimensions; world landmarks
 *   (meters) used for distances when supplied, else normalized z.
 *   Engine z/world semantics UNVERIFIED on device.
 *
 * PROVISIONAL (仮値, real-hand tuning needed): NEUTRAL_FRAMES=3,
 * JUMP_THRESHOLD=0.25.
 */
data class NormalizedLandmark(val x: Double, val y: Double, val z: Double = 0.0)

data class HandObservation(
    val handedness: String, // "Left" | "Right" (engine label)
    val confidence: Double,
    val landmarks: List<NormalizedLandmark>,
    val worldLandmarks: List<NormalizedLandmark>? = null,
)

data class HandFeatures(
    val handedness: String,
    val pointerX: Double,
    val pointerY: Double,
    val pinchRatio: Double,
    val handScale: Double,
    val fist: Boolean,
    val poseOpen: Boolean,
    val wristNx: Double,
    val wristNy: Double,
) {
    val pinching: Boolean get() = pinchRatio <= GestureCoreConstants.PINCH_ON
    val neutral: Boolean
        get() = !fist && pinchRatio > GestureCoreConstants.PINCH_OFF
}

sealed class AdapterOutput {
    data class Event(val event: GestureEvent) : AdapterOutput()
    data class PinchPlan(val plan: CorePinchPlan) : AdapterOutput()
}

object LandmarkPipeline {
    const val LANDMARK_COUNT = 21
    const val MIN_CONFIDENCE = 0.5
    const val COORD_MIN = -0.25
    const val COORD_MAX = 1.25
    const val Z_MIN = -1.0
    const val Z_MAX = 1.0
    const val WORLD_MAX_ABS_M = 10.0
    const val MIN_HAND_SCALE = 0.03
    const val MAX_FRAME_GAP_MS = 250.0
    const val DEFAULT_ACTIVE_MARGIN = 0.08
    const val MAX_TIMESTAMP_MS = 9_000_000_000_000_000.0
    const val NEUTRAL_FRAMES = 3        // PROVISIONAL (仮値)
    const val JUMP_THRESHOLD = 0.25     // PROVISIONAL (仮値)

    private const val WRIST = 0
    private const val THUMB_TIP = 4
    private const val INDEX_TIP = 8
    private const val MIDDLE_MCP = 9
    private val FINGER_TIP_PIP = listOf(8 to 6, 12 to 10, 16 to 14, 20 to 18)

    fun validTimestamp(tMs: Double): Boolean =
        tMs.isFinite() && tMs >= 0.0 && tMs <= MAX_TIMESTAMP_MS

    private fun validPointList(
        points: List<NormalizedLandmark>, lo: Double, hi: Double,
        zlo: Double, zhi: Double,
    ): Boolean {
        if (points.size != LANDMARK_COUNT) return false
        for (p in points) {
            if (!p.x.isFinite() || !p.y.isFinite() || !p.z.isFinite()) return false
            if (p.x < lo || p.x > hi || p.y < lo || p.y > hi) return false
            if (p.z < zlo || p.z > zhi) return false
        }
        return true
    }

    fun validate(hand: HandObservation): Boolean {
        if (hand.handedness != "Left" && hand.handedness != "Right") return false
        if (!hand.confidence.isFinite() ||
            hand.confidence < MIN_CONFIDENCE || hand.confidence > 1.0
        ) return false
        if (!validPointList(hand.landmarks, COORD_MIN, COORD_MAX, Z_MIN, Z_MAX)) {
            return false
        }
        val world = hand.worldLandmarks
        if (world != null &&
            !validPointList(world, -WORLD_MAX_ABS_M, WORLD_MAX_ABS_M,
                -WORLD_MAX_ABS_M, WORLD_MAX_ABS_M)
        ) return false
        return true
    }

    /** Image dimensions are required: guessing aspect would distort the
     *  pinch ratio, so invalid dimensions fail closed (null). */
    fun features(
        hand: HandObservation,
        screenWidthPx: Double,
        screenHeightPx: Double,
        imageWidthPx: Double,
        imageHeightPx: Double,
        mirrorX: Boolean = true,
        activeMargin: Double = DEFAULT_ACTIVE_MARGIN,
    ): HandFeatures? {
        if (!validate(hand)) return null
        for (v in listOf(screenWidthPx, screenHeightPx,
            imageWidthPx, imageHeightPx)) {
            if (!v.isFinite() || v <= 0.0) return null
        }
        if (!activeMargin.isFinite() || activeMargin < 0.0 ||
            activeMargin >= 0.5
        ) return null
        val aspect = imageWidthPx / imageHeightPx
        val lm = hand.landmarks
        val world = hand.worldLandmarks

        fun dist(i: Int, j: Int): Double {
            return if (world != null) {
                val a = world[i]; val b = world[j]
                sqrt((a.x - b.x) * (a.x - b.x) +
                    (a.y - b.y) * (a.y - b.y) +
                    (a.z - b.z) * (a.z - b.z))
            } else {
                val a = lm[i]; val b = lm[j]
                val dx = (a.x - b.x) * aspect
                val dy = a.y - b.y
                val dz = (a.z - b.z) * aspect
                sqrt(dx * dx + dy * dy + dz * dz)
            }
        }

        val scale = dist(WRIST, MIDDLE_MCP)
        val minScale = if (world != null) 0.01 else MIN_HAND_SCALE
        if (scale < minScale) return null
        val pinchRatio = dist(THUMB_TIP, INDEX_TIP) / scale
        val fist = FINGER_TIP_PIP.all { (tip, pip) ->
            dist(tip, WRIST) < dist(pip, WRIST) * 0.95
        }
        var nx = (lm[THUMB_TIP].x + lm[INDEX_TIP].x) / 2.0
        val ny = (lm[THUMB_TIP].y + lm[INDEX_TIP].y) / 2.0
        if (mirrorX) nx = 1.0 - nx
        val span = 1.0 - 2.0 * activeMargin
        val fx = ((nx - activeMargin) / span).coerceIn(0.0, 1.0)
        val fy = ((ny - activeMargin) / span).coerceIn(0.0, 1.0)
        return HandFeatures(
            handedness = hand.handedness,
            pointerX = fx * (screenWidthPx - 1.0),
            pointerY = fy * (screenHeightPx - 1.0),
            pinchRatio = pinchRatio,
            handScale = scale,
            fist = fist,
            poseOpen = !fist && pinchRatio > GestureCoreConstants.PINCH_OFF,
            wristNx = lm[WRIST].x * aspect,
            wristNy = lm[WRIST].y,
        )
    }
}

/** Stateful frame guard: same contract as Python LandmarkFrameAdapter. */
class LandmarkFrameGuard(
    private val screenWidthPx: Double,
    private val screenHeightPx: Double,
    private val imageWidthPx: Double,
    private val imageHeightPx: Double,
    private val mirrorX: Boolean = true,
    private val activeMargin: Double = LandmarkPipeline.DEFAULT_ACTIVE_MARGIN,
) {
    private val machine = GestureStateMachine()
    private val airTap = AirTapDetector()
    private val pinch = TwoHandPinchPlanner()
    private var lastT: Double? = null
    private var prevArmed = false
    private var quarantine = true
    private var neutralCount = 0
    private var prevCount = 0
    private var prevPrimary: Triple<String, Double, Double>? = null
    private var prevTwo: Map<String, Pair<Double, Double>> = emptyMap()
    private var prevWorld: Boolean? = null

    private fun resetDetectors(tMs: Double): List<AdapterOutput> {
        val out = machine.feed(CoreSample(tMs, tracked = false))
            .map { AdapterOutput.Event(it) }.toMutableList<AdapterOutput>()
        airTap.feed(tMs, false, false, null, 0.0, 0.0, armed = false)
        pinch.feed(null, null, armed = false,
            width = screenWidthPx, height = screenHeightPx)
        return out
    }

    private fun abnormalReset(tMs: Double): List<AdapterOutput> {
        quarantine = true
        neutralCount = 0
        prevPrimary = null
        prevTwo = emptyMap()
        return resetDetectors(tMs)
    }

    private fun gestureActive(): Boolean =
        (machine.state != "idle" && machine.state != "blocked") || pinch.active

    /** Watchdog: cancel an active gesture when frames stall. */
    fun poll(nowMs: Double): List<AdapterOutput> {
        if (!LandmarkPipeline.validTimestamp(nowMs)) {
            return abnormalReset(lastT ?: 0.0)
        }
        val last = lastT ?: return emptyList()
        if (nowMs < last) return abnormalReset(last)
        if (nowMs - last > LandmarkPipeline.MAX_FRAME_GAP_MS &&
            gestureActive()
        ) {
            return abnormalReset(nowMs)
        }
        return emptyList()
    }

    fun feed(
        tMs: Double,
        hands: List<HandObservation>,
        armed: Boolean = false,
    ): List<AdapterOutput> {
        if (!LandmarkPipeline.validTimestamp(tMs)) {
            return abnormalReset(lastT ?: 0.0)
        }
        val last = lastT
        if (last != null && tMs <= last) return abnormalReset(last)
        val gap = last != null &&
            tMs - last > LandmarkPipeline.MAX_FRAME_GAP_MS
        lastT = tMs

        if (!armed) {
            prevArmed = false
            prevCount = 0
            return abnormalReset(tMs)
        }
        val out = mutableListOf<AdapterOutput>()
        if (!prevArmed) {
            prevArmed = true
            quarantine = true
            neutralCount = 0
            prevPrimary = null
            prevTwo = emptyMap()
            resetDetectors(tMs)
        }
        if (gap) out.addAll(abnormalReset(tMs))

        if (hands.size > 2) {
            prevCount = 0
            out.addAll(abnormalReset(tMs))
            return out
        }
        val features = mutableListOf<HandFeatures>()
        val seen = mutableSetOf<String>()
        val worldFlags = mutableSetOf<Boolean>()
        for (hand in hands) {
            val feat = LandmarkPipeline.features(
                hand, screenWidthPx, screenHeightPx,
                imageWidthPx, imageHeightPx, mirrorX, activeMargin)
            if (feat == null || feat.handedness in seen) {
                prevCount = 0
                out.addAll(abnormalReset(tMs))
                return out
            }
            seen.add(feat.handedness)
            worldFlags.add(hand.worldLandmarks != null)
            features.add(feat)
        }
        if (worldFlags.size > 1 ||
            (worldFlags.isNotEmpty() && prevWorld != null &&
                worldFlags != setOf(prevWorld))
        ) {
            out.addAll(abnormalReset(tMs))
        }
        if (worldFlags.isNotEmpty()) prevWorld = worldFlags.first()
        features.sortBy { it.handedness }
        val count = features.size

        val modeChanged = count != prevCount && prevCount != 0
        val anyEngaged = features.any { it.pinching || it.fist }
        if (modeChanged && (anyEngaged || gestureActive())) {
            out.addAll(abnormalReset(tMs))
        }
        prevCount = count

        when (count) {
            1 -> {
                val f = features[0]
                val prev = prevPrimary
                if (prev != null) {
                    val jump = hypot(f.wristNx - prev.second,
                        f.wristNy - prev.third)
                    if (f.handedness != prev.first) {
                        out.addAll(abnormalReset(tMs))
                    } else if (jump > LandmarkPipeline.JUMP_THRESHOLD &&
                        (gestureActive() || f.pinching)
                    ) {
                        out.addAll(abnormalReset(tMs))
                    }
                }
                prevPrimary = Triple(f.handedness, f.wristNx, f.wristNy)
                prevTwo = emptyMap()
            }
            2 -> {
                for (f in features) {
                    val prev = prevTwo[f.handedness]
                    if (prev != null) {
                        val jump = hypot(f.wristNx - prev.first,
                            f.wristNy - prev.second)
                        if (jump > LandmarkPipeline.JUMP_THRESHOLD &&
                            (gestureActive() || f.pinching)
                        ) {
                            out.addAll(abnormalReset(tMs))
                            break
                        }
                    }
                }
                prevTwo = features.associate {
                    it.handedness to (it.wristNx to it.wristNy)
                }
                prevPrimary = null
            }
            else -> {
                if (gestureActive()) out.addAll(abnormalReset(tMs))
                prevPrimary = null
                prevTwo = emptyMap()
            }
        }

        if (quarantine) {
            if (count > 0 && features.all { it.neutral }) {
                neutralCount += 1
                if (neutralCount >= LandmarkPipeline.NEUTRAL_FRAMES) {
                    quarantine = false
                    neutralCount = 0
                } else {
                    return out
                }
            } else {
                neutralCount = 0
                out.addAll(resetDetectors(tMs))
                return out
            }
        }

        if (count == 0) {
            out.addAll(resetDetectors(tMs))
            return out
        }

        if (count == 2) {
            out.addAll(machine.feed(CoreSample(tMs, tracked = false))
                .map { AdapterOutput.Event(it) })
            airTap.feed(tMs, false, false, null, 0.0, 0.0, armed = false)
            val a = features[0]
            val b = features[1]
            if (a.fist || b.fist || !(a.pinching && b.pinching)) {
                val wasActive = pinch.active
                pinch.feed(null, null, armed = false,
                    width = screenWidthPx, height = screenHeightPx)
                if (wasActive) out.addAll(abnormalReset(tMs))
                return out
            }
            val plan = pinch.feed(
                Triple(a.pointerX, a.pointerY, true),
                Triple(b.pointerX, b.pointerY, true),
                armed = true, width = screenWidthPx, height = screenHeightPx)
            if (plan != null) out.add(AdapterOutput.PinchPlan(plan))
            return out
        }

        pinch.feed(null, null, armed = true,
            width = screenWidthPx, height = screenHeightPx)
        val primary = features[0]
        out.addAll(machine.feed(CoreSample(
            tMs = tMs, tracked = true, pinchRatio = primary.pinchRatio,
            x = primary.pointerX, y = primary.pointerY, fist = primary.fist,
        )).map { AdapterOutput.Event(it) })
        val tap = airTap.feed(
            tMs, true, primary.poseOpen, primary.handScale,
            primary.pointerX, primary.pointerY, armed = true)
        if (tap != null) out.add(AdapterOutput.Event(tap))
        return out
    }
}
