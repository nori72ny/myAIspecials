package jp.origin.gesturecompanion

import kotlin.math.hypot

/**
 * Pure gesture state machines (no Android imports), fix2 2026-12-17.
 *
 * Kotlin port of the shared Python core
 * (gesture-systemwide-2026-12-15/shared/gesture_core.py) so the shipped
 * code carries the same behaviour the Python tests exercise. The parity
 * harness (parity/) drives both implementations with identical input
 * vectors and diffs the canonical event output; keep constants and
 * transitions in sync with the Python core.
 *
 * Safety shape: events are pointer intents only. There is no keyboard
 * synthesis and no global action here. NOTE: a pointer tap cannot
 * distinguish a purchase/delete/approval button from any other button
 * (screen content is not read), so this layer must never be described
 * as "cannot execute" dangerous actions; see MainActivity wording and
 * the self-approval block in GestureAccessibilityService.
 */
object GestureCoreConstants {
    const val PINCH_ON = 0.32
    const val PINCH_OFF = 0.42
    const val HOLD_MS = 300.0
    const val RELEASE_CONFIRM_MS = 45.0
    const val FIST_CANCEL_MS = 400.0
    const val DRAG_START_PX = 32.0
    const val DOUBLE_CLICK_MS = 350.0

    const val AIR_TAP_SURGE_RATIO = 1.18
    const val AIR_TAP_RETURN_RATIO = 1.05
    const val AIR_TAP_WINDOW_MS = 350.0
    const val AIR_TAP_COOLDOWN_MS = 400.0

    const val PINCH_SCALE_START_RATIO = 1.12
    const val PINCH_INCREMENT_RATIO = 0.04
    const val PINCH_MIN_START_PX = 48.0
    const val PINCH_MIN_END_PX = 24.0
    const val PINCH_FACTOR_MIN = 0.25
    const val PINCH_FACTOR_MAX = 4.0
    const val PINCH_DURATION_MS = 220.0
}

data class GestureEvent(
    val type: String, // click|dblclick|grab|drag|drop|cancel|pause|resume|air-tap
    val x: Double = 0.0,
    val y: Double = 0.0,
    val reason: String = "",
)

data class CoreStrokePlan(
    val fromX: Double, val fromY: Double,
    val toX: Double, val toY: Double,
    val durationMs: Double,
)

data class CorePinchPlan(val first: CoreStrokePlan, val second: CoreStrokePlan)

data class CoreSample(
    val tMs: Double,
    val tracked: Boolean,
    val pinchRatio: Double = 1.0,
    val x: Double = 0.0,
    val y: Double = 0.0,
    val fist: Boolean = false,
)

/** idle -> pinch_down -> (click | grabbed -> dragging -> drop/cancel).
 *  Click position is frozen at pinch start (anchor lock). */
class GestureStateMachine {
    var state: String = "idle"
        private set
    private var anchorX = 0.0
    private var anchorY = 0.0
    private var downT = 0.0
    private var fast = 0
    private var releaseSince: Double? = null
    private var releaseX = 0.0
    private var releaseY = 0.0
    private var fistSince: Double? = null
    private var lastClickT = -1e18
    private var lastClickX = 0.0
    private var lastClickY = 0.0
    var paused: Boolean = false
        private set

    private fun reset() {
        state = "idle"
        fast = 0
        releaseSince = null
        fistSince = null
    }

    fun feed(s: CoreSample): List<GestureEvent> {
        val out = mutableListOf<GestureEvent>()
        if (paused) {
            if (s.tracked && !s.fist &&
                s.pinchRatio > GestureCoreConstants.PINCH_OFF
            ) {
                paused = false
                out.add(GestureEvent("resume", s.x, s.y))
            }
            return out
        }
        if (!s.tracked) {
            if (state == "grabbed" || state == "dragging") {
                out.add(GestureEvent("cancel", anchorX, anchorY, "hand-lost"))
            }
            reset()
            return out
        }
        if (s.fist && state == "idle") {
            paused = true
            out.add(GestureEvent("pause", s.x, s.y))
            return out
        }
        if (state == "idle") {
            if (s.pinchRatio <= GestureCoreConstants.PINCH_ON) {
                state = "pinch_down"
                anchorX = s.x; anchorY = s.y
                downT = s.tMs
                fast = 0
            }
            return out
        }
        if (s.fist && (state == "grabbed" || state == "dragging")) {
            val since = fistSince
            if (since == null) {
                fistSince = s.tMs
            } else if (s.tMs - since >= GestureCoreConstants.FIST_CANCEL_MS) {
                out.add(GestureEvent("cancel", anchorX, anchorY, "fist"))
                reset()
            }
            return out
        }
        fistSince = null

        if (s.pinchRatio > GestureCoreConstants.PINCH_OFF) {
            val since = releaseSince
            if (since == null) {
                releaseSince = s.tMs
                releaseX = s.x; releaseY = s.y
            } else if (s.tMs - since >= GestureCoreConstants.RELEASE_CONFIRM_MS) {
                out.addAll(onRelease(s))
            }
            return out
        }
        releaseSince = null

        when (state) {
            "pinch_down" -> {
                val moved = hypot(s.x - anchorX, s.y - anchorY)
                if (moved >= GestureCoreConstants.DRAG_START_PX) {
                    fast += 1
                    if (fast >= 2) {
                        state = "dragging"
                        out.add(GestureEvent("grab", anchorX, anchorY))
                        out.add(GestureEvent("drag", s.x, s.y))
                    }
                } else {
                    fast = 0
                    if (s.tMs - downT >= GestureCoreConstants.HOLD_MS) {
                        state = "grabbed"
                        out.add(GestureEvent("grab", anchorX, anchorY))
                    }
                }
            }
            "grabbed" -> {
                if (hypot(s.x - anchorX, s.y - anchorY) >=
                    GestureCoreConstants.DRAG_START_PX
                ) {
                    state = "dragging"
                }
                out.add(GestureEvent("drag", s.x, s.y))
            }
            "dragging" -> out.add(GestureEvent("drag", s.x, s.y))
        }
        return out
    }

    private fun onRelease(s: CoreSample): List<GestureEvent> {
        return when (state) {
            "pinch_down" -> {
                val isDouble = s.tMs - lastClickT <=
                    GestureCoreConstants.DOUBLE_CLICK_MS &&
                    hypot(anchorX - lastClickX, anchorY - lastClickY) <=
                    GestureCoreConstants.DRAG_START_PX
                lastClickT = s.tMs
                lastClickX = anchorX; lastClickY = anchorY
                val ev = GestureEvent(
                    if (isDouble) "dblclick" else "click", anchorX, anchorY)
                reset()
                listOf(ev)
            }
            "grabbed", "dragging" -> {
                val ev = GestureEvent("drop", releaseX, releaseY)
                reset()
                listOf(ev)
            }
            else -> {
                reset()
                emptyList()
            }
        }
    }
}

/** Open hand pushed toward the camera and back = たたく. */
class AirTapDetector {
    private var baseScale: Double? = null
    private var baseT = 0.0
    private var surged = false
    private var lastFireT = -1e18

    fun feed(
        tMs: Double, tracked: Boolean, poseOpen: Boolean,
        scale: Double?, x: Double, y: Double, armed: Boolean,
    ): GestureEvent? {
        if (!armed || !tracked || !poseOpen || scale == null ||
            !scale.isFinite() || scale <= 0.0
        ) {
            baseScale = null
            return null
        }
        val base = baseScale
        if (base == null || tMs - baseT > GestureCoreConstants.AIR_TAP_WINDOW_MS) {
            baseScale = scale; baseT = tMs; surged = false
            return null
        }
        val ratio = scale / base
        if (ratio >= GestureCoreConstants.AIR_TAP_SURGE_RATIO) {
            surged = true
            return null
        }
        if (surged && ratio <= GestureCoreConstants.AIR_TAP_RETURN_RATIO) {
            baseScale = null
            if (tMs - lastFireT < GestureCoreConstants.AIR_TAP_COOLDOWN_MS) {
                return null
            }
            if (!x.isFinite() || !y.isFinite() || x < 0.0 || y < 0.0) return null
            lastFireT = tMs
            return GestureEvent("air-tap", x, y)
        }
        return null
    }
}

/** Both hands pinching, moving apart/together = expand/shrink segments.
 *  Segment start positions are frozen when the segment begins. */
class TwoHandPinchPlanner {
    var active: Boolean = false
        private set
    private var started = false
    private var prevAX = 0.0
    private var prevAY = 0.0
    private var prevBX = 0.0
    private var prevBY = 0.0
    private var prevDist = 0.0

    fun reset() {
        active = false
        started = false
        prevDist = 0.0
    }

    /** a/b: Triple(x, y, pinching) or null when not tracked. */
    fun feed(
        a: Triple<Double, Double, Boolean>?,
        b: Triple<Double, Double, Boolean>?,
        armed: Boolean, width: Double, height: Double,
    ): CorePinchPlan? {
        if (!armed || a == null || b == null || !a.third || !b.third) {
            reset()
            return null
        }
        val dist = hypot(a.first - b.first, a.second - b.second)
        if (!active) {
            active = true
            started = false
            prevAX = a.first; prevAY = a.second
            prevBX = b.first; prevBY = b.second
            prevDist = dist
            return null
        }
        if (prevDist <= 0.0) {
            prevAX = a.first; prevAY = a.second
            prevBX = b.first; prevBY = b.second
            prevDist = dist
            return null
        }
        val ratio = dist / prevDist
        val crossed = ratio >= GestureCoreConstants.PINCH_SCALE_START_RATIO ||
            ratio <= 1.0 / GestureCoreConstants.PINCH_SCALE_START_RATIO
        val incremental = started &&
            kotlin.math.abs(ratio - 1.0) >=
            GestureCoreConstants.PINCH_INCREMENT_RATIO
        if (!crossed && !incremental) return null
        val plan = planPinchPoints(
            prevAX, prevAY, prevBX, prevBY,
            a.first, a.second, b.first, b.second, width, height)
        prevAX = a.first; prevAY = a.second
        prevBX = b.first; prevBY = b.second
        prevDist = dist
        if (plan != null) started = true
        return plan
    }

    private fun planPinchPoints(
        aFromX: Double, aFromY: Double, bFromX: Double, bFromY: Double,
        aToX: Double, aToY: Double, bToX: Double, bToY: Double,
        width: Double, height: Double,
    ): CorePinchPlan? {
        val pts = listOf(
            aFromX to aFromY, bFromX to bFromY, aToX to aToY, bToX to bToY)
        for ((px, py) in pts) {
            if (!px.isFinite() || !py.isFinite()) return null
            if (px < 0.0 || py < 0.0 || px > width || py > height) return null
        }
        val start = hypot(aFromX - bFromX, aFromY - bFromY)
        val end = hypot(aToX - bToX, aToY - bToY)
        if (start < GestureCoreConstants.PINCH_MIN_START_PX ||
            end < GestureCoreConstants.PINCH_MIN_END_PX
        ) return null
        val factor = end / start
        if (factor < GestureCoreConstants.PINCH_FACTOR_MIN ||
            factor > GestureCoreConstants.PINCH_FACTOR_MAX
        ) return null
        val d = GestureCoreConstants.PINCH_DURATION_MS
        return CorePinchPlan(
            CoreStrokePlan(aFromX, aFromY, aToX, aToY, d),
            CoreStrokePlan(bFromX, bFromY, bToX, bToY, d),
        )
    }
}
