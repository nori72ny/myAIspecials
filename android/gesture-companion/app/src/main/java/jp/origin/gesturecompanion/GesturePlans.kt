package jp.origin.gesturecompanion

import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.sin

/**
 * Pure gesture planning (no Android imports) for air-tap (たたく) and
 * two-finger pinch expand/shrink (広げる・小さくする).
 *
 * Mirrored 1:1 by shared/gesture_core.py (plan_air_tap / plan_pinch_*)
 * where the logic is unit-tested; keep constants in sync.
 *
 * Safety shape: a plan is only a pair of pointer strokes; there is no
 * keyboard synthesis and no global action. IMPORTANT (fix2, external
 * inspection): because screen content is not read, a pointer tap
 * CANNOT distinguish a purchase/delete/approval button from any other
 * button. Never describe this as "cannot execute" dangerous actions.
 * Mitigations live in the caller: explicit arming, screen-edge
 * exclusion below, and the self-approval block (dispatch is refused
 * while a system permission/installer/own-app window is foreground).
 * On important screens the user must disarm and use a finger.
 */
data class GesturePoint(val x: Float, val y: Float)

data class StrokePlan(val from: GesturePoint, val to: GesturePoint, val durationMs: Long)

data class PinchPlan(val first: StrokePlan, val second: StrokePlan)

object GesturePlans {
    const val TAP_DURATION_MS = 60L
    const val AIR_TAP_COOLDOWN_MS = 400L

    const val PINCH_MIN_START_PX = 48f
    const val PINCH_MIN_END_PX = 24f
    const val PINCH_FACTOR_MIN = 0.25f
    const val PINCH_FACTOR_MAX = 4.0f
    const val PINCH_DURATION_MIN_MS = 120L
    const val PINCH_DURATION_MAX_MS = 600L
    const val PINCH_DURATION_DEFAULT_MS = 220L

    // PROVISIONAL (仮値): single-pointer taps/drags are refused within
    // this many px of a screen edge (system gesture bars, edge panels).
    // Two-finger pinch endpoints are exempt (expanding to the edge is a
    // normal photo/map gesture); tune with real-device measurement.
    const val EDGE_EXCLUSION_PX = 24f

    private fun validPoint(p: GesturePoint, widthPx: Int?, heightPx: Int?): Boolean {
        if (!p.x.isFinite() || !p.y.isFinite()) return false
        if (p.x < 0f || p.y < 0f) return false
        if (widthPx != null && p.x > widthPx) return false
        if (heightPx != null && p.y > heightPx) return false
        return true
    }

    /** Screen-edge exclusion for single-pointer actions. Without known
     *  screen size the point cannot be checked, so it is refused. */
    fun edgeExcluded(p: GesturePoint, widthPx: Int?, heightPx: Int?): Boolean {
        if (widthPx == null || heightPx == null) return true
        return p.x < EDGE_EXCLUSION_PX || p.y < EDGE_EXCLUSION_PX ||
            p.x > widthPx - EDGE_EXCLUSION_PX ||
            p.y > heightPx - EDGE_EXCLUSION_PX
    }

    /** Air-tap (たたく): one short tap stroke at the anchor point. */
    fun airTap(x: Float, y: Float, widthPx: Int? = null, heightPx: Int? = null): StrokePlan? {
        val p = GesturePoint(x, y)
        if (!validPoint(p, widthPx, heightPx)) return null
        if (edgeExcluded(p, widthPx, heightPx)) return null
        return StrokePlan(p, p, TAP_DURATION_MS)
    }

    /**
     * Pinch from explicit finger endpoints (preserves the axis the two
     * hands actually made). Both strokes start at the same time in the
     * service, which is what makes Android see one pinch, not two taps.
     * Degenerate geometry (fingers too close, absurd factor) is rejected
     * instead of dispatched.
     */
    fun pinchPoints(
        aFrom: GesturePoint, bFrom: GesturePoint,
        aTo: GesturePoint, bTo: GesturePoint,
        durationMs: Long = PINCH_DURATION_DEFAULT_MS,
        widthPx: Int? = null, heightPx: Int? = null,
    ): PinchPlan? {
        val points = listOf(aFrom, bFrom, aTo, bTo)
        if (points.any { !validPoint(it, widthPx, heightPx) }) return null
        val startDist = hypot(aFrom.x - bFrom.x, aFrom.y - bFrom.y)
        val endDist = hypot(aTo.x - bTo.x, aTo.y - bTo.y)
        if (startDist < PINCH_MIN_START_PX || endDist < PINCH_MIN_END_PX) return null
        val factor = endDist / startDist
        if (factor < PINCH_FACTOR_MIN || factor > PINCH_FACTOR_MAX) return null
        val duration = durationMs.coerceIn(PINCH_DURATION_MIN_MS, PINCH_DURATION_MAX_MS)
        return PinchPlan(
            StrokePlan(aFrom, aTo, duration),
            StrokePlan(bFrom, bTo, duration),
        )
    }

    /**
     * Pinch from center + start/end finger separation (expand when
     * endDistancePx > startDistancePx, shrink when smaller). Axis is
     * horizontal unless angleDeg is given.
     */
    fun pinchScale(
        centerX: Float, centerY: Float,
        startDistancePx: Float, endDistancePx: Float,
        durationMs: Long = PINCH_DURATION_DEFAULT_MS,
        angleDeg: Float = 0f,
        widthPx: Int? = null, heightPx: Int? = null,
    ): PinchPlan? {
        if (!centerX.isFinite() || !centerY.isFinite() ||
            !startDistancePx.isFinite() || !endDistancePx.isFinite() ||
            !angleDeg.isFinite()
        ) return null
        val rad = Math.toRadians(angleDeg.toDouble())
        val ux = cos(rad).toFloat()
        val uy = sin(rad).toFloat()
        fun at(distance: Float, sign: Float) = GesturePoint(
            centerX + sign * (distance / 2f) * ux,
            centerY + sign * (distance / 2f) * uy,
        )
        return pinchPoints(
            at(startDistancePx, -1f), at(startDistancePx, 1f),
            at(endDistancePx, -1f), at(endDistancePx, 1f),
            durationMs, widthPx, heightPx,
        )
    }
}
