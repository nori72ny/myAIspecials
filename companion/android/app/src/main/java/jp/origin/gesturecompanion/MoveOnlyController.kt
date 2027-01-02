package jp.origin.gesturecompanion

import kotlin.math.hypot

/**
 * Move-only hand -> pointer controller (camera wiring slice,
 * 2026-12-23). Pure logic, no Android imports.
 *
 * STRUCTURAL SAFETY: this controller's output type has no click,
 * drag, pinch, send, or delete variant, and it holds no reference to
 * GestureAccessibilityService.dispatch / tap / drag / pinch. The only
 * effects a caller can perform from its output are: show/move the
 * pointer dot, hide the pointer dot, or emergency-stop the session.
 * GestureStateMachine / AirTapDetector / TwoHandPinchPlanner are
 * deliberately NOT used here because they emit click/drag/air-tap/
 * pinch intents; enabling those is a separate approved slice.
 *
 * Behaviour (all constants PROVISIONAL / 仮値, real-hand tuning on
 * Pixel 9a still required):
 * - Disarmed or dispatch-blocked (permission/installer/own-app window
 *   foreground): pointer hidden, quarantine reset.
 * - Exactly one valid hand, open (not fist, not pinching), after
 *   NEUTRAL_FRAMES consecutive neutral frames: pointer follows the
 *   thumb/index midpoint with EMA smoothing, a small deadband, and a
 *   per-frame step clamp, clamped inside the screen-edge exclusion.
 * - Pinching: pointer freezes (no move). A pinch must never turn
 *   into a click or drag in this slice.
 * - Fist: pointer hides immediately; a fist held for
 *   FIST_EMERGENCY_STOP_MS requests an emergency stop (hand-based
 *   stop path that needs no microphone).
 * - Two hands, invalid hand, hand lost, frame gap > MAX_FRAME_GAP_MS,
 *   or non-monotonic timestamps: pointer hides and quarantine
 *   restarts. Worst case is a hidden pointer, never an action.
 */
sealed class MoveOnlyOutput {
    data class MovePointer(val x: Double, val y: Double) : MoveOnlyOutput()
    data class HidePointer(val reason: String) : MoveOnlyOutput()
    data class EmergencyStop(val reason: String) : MoveOnlyOutput()
    object None : MoveOnlyOutput()
}

data class MoveOnlyResult(
    val output: MoveOnlyOutput,
    /** True when a valid hand was present in this frame (idle watchdog). */
    val handPresent: Boolean,
)

class MoveOnlyController(
    private val screenWidthPx: Double,
    private val screenHeightPx: Double,
    private val mirrorX: Boolean = true,
) {
    companion object {
        const val NEUTRAL_FRAMES = 3            // PROVISIONAL (仮値)
        const val SMOOTHING_ALPHA = 0.35        // PROVISIONAL (仮値)
        const val DEADBAND_PX = 2.0             // PROVISIONAL (仮値)
        const val MAX_STEP_PX = 120.0           // PROVISIONAL (仮値)
        const val FIST_EMERGENCY_STOP_MS = 1000.0 // PROVISIONAL (仮値)
        const val EDGE_MARGIN_PX = 24.0         // matches GesturePlans
    }

    private var lastT: Double? = null
    private var quarantine = true
    private var neutralCount = 0
    private var pointerX: Double? = null
    private var pointerY: Double? = null
    private var fistSinceMs: Double? = null

    private fun resetQuarantine() {
        quarantine = true
        neutralCount = 0
        pointerX = null
        pointerY = null
        fistSinceMs = null
    }

    /** Watchdog for stalled frames: hide + quarantine. Never moves. */
    fun poll(nowMs: Double): MoveOnlyOutput {
        if (!LandmarkPipeline.validTimestamp(nowMs)) {
            resetQuarantine()
            return MoveOnlyOutput.HidePointer("invalid-time")
        }
        val last = lastT ?: return MoveOnlyOutput.None
        if (nowMs < last ||
            nowMs - last > LandmarkPipeline.MAX_FRAME_GAP_MS
        ) {
            resetQuarantine()
            return MoveOnlyOutput.HidePointer("frame-stall")
        }
        return MoveOnlyOutput.None
    }

    fun feed(
        tMs: Double,
        hands: List<HandObservation>,
        imageWidthPx: Double,
        imageHeightPx: Double,
        armed: Boolean,
        dispatchBlocked: Boolean,
    ): MoveOnlyResult {
        if (!LandmarkPipeline.validTimestamp(tMs)) {
            resetQuarantine()
            return MoveOnlyResult(
                MoveOnlyOutput.HidePointer("invalid-time"), false)
        }
        val last = lastT
        if (last != null && tMs <= last) {
            resetQuarantine()
            return MoveOnlyResult(
                MoveOnlyOutput.HidePointer("time-regression"), false)
        }
        val gap = last != null &&
            tMs - last > LandmarkPipeline.MAX_FRAME_GAP_MS
        lastT = tMs

        if (!armed || dispatchBlocked) {
            resetQuarantine()
            return MoveOnlyResult(
                MoveOnlyOutput.HidePointer(
                    if (!armed) "disarmed" else "dispatch-blocked"),
                false)
        }
        if (gap) resetQuarantine()

        if (hands.size != 1) {
            // 0 hands: hand lost. 2+ hands: pinch mode is not part of
            // this slice, so it can only hide the pointer.
            resetQuarantine()
            return MoveOnlyResult(
                MoveOnlyOutput.HidePointer(
                    if (hands.isEmpty()) "hand-lost" else "multi-hand"),
                false)
        }

        val features = LandmarkPipeline.features(
            hands[0], screenWidthPx, screenHeightPx,
            imageWidthPx, imageHeightPx, mirrorX)
            ?: run {
                resetQuarantine()
                return MoveOnlyResult(
                    MoveOnlyOutput.HidePointer("invalid-hand"), false)
            }

        if (features.fist) {
            val since = fistSinceMs
            if (since == null) {
                fistSinceMs = tMs
                quarantine = true
                neutralCount = 0
                pointerX = null
                pointerY = null
                return MoveOnlyResult(
                    MoveOnlyOutput.HidePointer("fist"), true)
            }
            if (tMs - since >= FIST_EMERGENCY_STOP_MS) {
                resetQuarantine()
                return MoveOnlyResult(
                    MoveOnlyOutput.EmergencyStop("fist-hold"), true)
            }
            return MoveOnlyResult(MoveOnlyOutput.None, true)
        }
        fistSinceMs = null

        if (features.pinching) {
            // Freeze: a pinch is not a click/drag in this slice, and
            // releasing it must re-earn neutral frames before moving.
            quarantine = true
            neutralCount = 0
            return MoveOnlyResult(MoveOnlyOutput.None, true)
        }

        if (!features.neutral) {
            quarantine = true
            neutralCount = 0
            return MoveOnlyResult(
                MoveOnlyOutput.HidePointer("not-neutral"), true)
        }

        if (quarantine) {
            neutralCount += 1
            if (neutralCount < NEUTRAL_FRAMES) {
                return MoveOnlyResult(MoveOnlyOutput.None, true)
            }
            quarantine = false
            neutralCount = 0
        }

        val targetX = features.pointerX.coerceIn(
            EDGE_MARGIN_PX, screenWidthPx - EDGE_MARGIN_PX)
        val targetY = features.pointerY.coerceIn(
            EDGE_MARGIN_PX, screenHeightPx - EDGE_MARGIN_PX)
        val prevX = pointerX
        val prevY = pointerY
        val nextX: Double
        val nextY: Double
        if (prevX == null || prevY == null) {
            nextX = targetX
            nextY = targetY
        } else {
            var dx = (targetX - prevX) * SMOOTHING_ALPHA
            var dy = (targetY - prevY) * SMOOTHING_ALPHA
            val step = hypot(dx, dy)
            if (step < DEADBAND_PX) {
                return MoveOnlyResult(MoveOnlyOutput.None, true)
            }
            if (step > MAX_STEP_PX) {
                dx *= MAX_STEP_PX / step
                dy *= MAX_STEP_PX / step
            }
            nextX = prevX + dx
            nextY = prevY + dy
        }
        pointerX = nextX
        pointerY = nextY
        return MoveOnlyResult(
            MoveOnlyOutput.MovePointer(nextX, nextY), true)
    }
}
