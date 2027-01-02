package jp.origin.gesturecompanion

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Path
import android.os.SystemClock
import android.graphics.PixelFormat
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.widget.TextView

/**
 * Pointer-only gesture dispatch. Safety invariants:
 * - Nothing dispatches unless CompanionState.armed (user's own in-app
 *   start tap; a custom-URL "start" only opens the confirmation screen).
 * - No window content is read (canRetrieveWindowContent=false).
 * - No keyboard events, no Enter, no global actions (back/home/recents
 *   are NOT exposed). IMPORTANT: a pointer tap cannot distinguish a
 *   purchase/delete/approval button from any other button, because
 *   screen content is not read. Mitigations: explicit arming, screen
 *   edge exclusion (GesturePlans), and the self-approval block below
 *   (dispatch refused while permission/installer/own-app windows are
 *   foreground). On important screens the user must disarm and use a
 *   finger. This is a mitigation, not a guarantee.
 * - Air-tap (たたく) has a service-level cooldown so one hand motion
 *   cannot double-fire. Pinch expand/shrink (広げる・小さくする) is two
 *   strokes dispatched simultaneously (same start time) after the pure
 *   geometry checks in GesturePlans.
 * - Stop is immediate for new dispatch (disarm / onInterrupt). Android
 *   has no API to cancel an already-dispatched gesture, so durations
 *   are capped (tap 60ms, pinch <=600ms, drag <=3000ms) to bound it.
 * UNVERIFIED on a real device until built and run on Pixel 9a.
 */
class GestureAccessibilityService : AccessibilityService() {

    companion object {
        /** Live instance for the camera pipeline; null when not connected. */
        @Volatile var instance: GestureAccessibilityService? = null
            private set
    }

    private var lastAirTapAtMs: Long = -GesturePlans.AIR_TAP_COOLDOWN_MS

    override fun onServiceConnected() {
        instance = this
    }

    override fun onUnbind(intent: android.content.Intent?): Boolean {
        if (instance === this) instance = null
        CompanionState.disarm(EmergencyStopSource.ACCESSIBILITY_INTERRUPT)
        hidePointer()
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        if (instance === this) instance = null
        CompanionState.disarm(EmergencyStopSource.ACCESSIBILITY_INTERRUPT)
        hidePointer()
        super.onDestroy()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        // Self-approval prevention: use ONLY the foreground package name
        // (window-state metadata, never window content). While a
        // permission/installer/settings/own-app window is foreground,
        // injected taps are refused so a gesture cannot press the very
        // dialogs that grant this app power. Package list is provisional
        // and device-dependent (UNVERIFIED on Pixel 9a).
        if (event?.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            CompanionState.dispatchBlocked =
                SelfApprovalGuard.blocked(event.packageName?.toString())
            if (CompanionState.dispatchBlocked) hidePointer()
        }
    }

    override fun onInterrupt() {
        CompanionState.disarm(EmergencyStopSource.ACCESSIBILITY_INTERRUPT)
        hidePointer()
    }

    // --- Pointer display (TYPE_ACCESSIBILITY_OVERLAY: no
    // SYSTEM_ALERT_WINDOW permission needed from an accessibility
    // service). Non-touchable dot so the user can see where a tap
    // would land before pinching. UNVERIFIED on device. ---
    private var pointerView: View? = null
    private var pointerParams: WindowManager.LayoutParams? = null

    fun showPointer(x: Float, y: Float) {
        if (!CompanionState.armed || CompanionState.dispatchBlocked) return
        val wm = getSystemService(WindowManager::class.java) ?: return
        val size = 36
        if (pointerView == null) {
            val view = TextView(this).apply {
                text = "●"
                textSize = 24f
                setTextColor(0xFF1565C0.toInt())
                gravity = Gravity.CENTER
            }
            val params = WindowManager.LayoutParams(
                size, size,
                WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
                PixelFormat.TRANSLUCENT,
            ).apply { gravity = Gravity.TOP or Gravity.START }
            pointerView = view
            pointerParams = params
            wm.addView(view, params)
        }
        pointerParams?.let { params ->
            params.x = (x - size / 2).toInt()
            params.y = (y - size / 2).toInt()
            pointerView?.let { wm.updateViewLayout(it, params) }
        }
    }

    fun hidePointer() {
        val view = pointerView ?: return
        pointerView = null
        pointerParams = null
        try {
            getSystemService(WindowManager::class.java)?.removeView(view)
        } catch (e: IllegalArgumentException) {
            // Already removed; hiding must never crash the service.
        }
    }

    private fun screenWidthPx(): Int = resources.displayMetrics.widthPixels
    private fun screenHeightPx(): Int = resources.displayMetrics.heightPixels

    private fun dispatch(strokes: List<StrokePlan>): Boolean {
        // MOVE-ONLY hard gate (2026-12-23 camera wiring slice): tap /
        // drag / pinch dispatch is refused while MOVE_ONLY is true,
        // even if a future caller appears. The hand may only move the
        // pointer dot (showPointer). Lifting this gate is a separate
        // approved slice; see CompanionState.MOVE_ONLY.
        if (CompanionState.MOVE_ONLY) return false
        if (!CompanionState.armed || CompanionState.dispatchBlocked) return false
        val builder = GestureDescription.Builder()
        for (stroke in strokes) {
            val path = Path().apply {
                moveTo(stroke.from.x, stroke.from.y)
                if (stroke.to != stroke.from) lineTo(stroke.to.x, stroke.to.y)
            }
            // startTime 0 for every stroke: simultaneous fingers = pinch.
            builder.addStroke(GestureDescription.StrokeDescription(path, 0, stroke.durationMs))
        }
        return dispatchGesture(builder.build(), null, null)
    }

    fun tap(x: Float, y: Float): Boolean {
        val plan = GesturePlans.airTap(x, y, screenWidthPx(), screenHeightPx()) ?: return false
        return dispatch(listOf(plan))
    }

    /** たたく (air-tap): same tap stroke, plus anti-double-fire cooldown. */
    fun airTap(x: Float, y: Float): Boolean {
        if (!CompanionState.armed || CompanionState.dispatchBlocked) return false
        val now = SystemClock.uptimeMillis()
        if (now - lastAirTapAtMs < GesturePlans.AIR_TAP_COOLDOWN_MS) return false
        val plan = GesturePlans.airTap(x, y, screenWidthPx(), screenHeightPx()) ?: return false
        val dispatched = dispatch(listOf(plan))
        if (dispatched) lastAirTapAtMs = now
        return dispatched
    }

    fun drag(fromX: Float, fromY: Float, toX: Float, toY: Float, durationMs: Long): Boolean {
        val from = GesturePoint(fromX, fromY)
        val to = GesturePoint(toX, toY)
        val plan = StrokePlan(from, to, durationMs.coerceIn(100L, 3000L))
        // Reuse airTap validation: bounds + screen-edge exclusion.
        if (GesturePlans.airTap(fromX, fromY, screenWidthPx(), screenHeightPx()) == null) return false
        if (GesturePlans.airTap(toX, toY, screenWidthPx(), screenHeightPx()) == null) return false
        return dispatch(listOf(plan))
    }

    /**
     * 広げる・小さくする from explicit finger endpoints (the two hands'
     * actual positions), dispatched as two simultaneous strokes.
     */
    fun pinch(
        aFromX: Float, aFromY: Float, bFromX: Float, bFromY: Float,
        aToX: Float, aToY: Float, bToX: Float, bToY: Float,
        durationMs: Long = GesturePlans.PINCH_DURATION_DEFAULT_MS,
    ): Boolean {
        val plan = GesturePlans.pinchPoints(
            GesturePoint(aFromX, aFromY), GesturePoint(bFromX, bFromY),
            GesturePoint(aToX, aToY), GesturePoint(bToX, bToY),
            durationMs, screenWidthPx(), screenHeightPx(),
        ) ?: return false
        return dispatch(listOf(plan.first, plan.second))
    }

    /** 広げる・小さくする from center + finger separation change. */
    fun pinchScale(
        centerX: Float, centerY: Float,
        startDistancePx: Float, endDistancePx: Float,
        durationMs: Long = GesturePlans.PINCH_DURATION_DEFAULT_MS,
        angleDeg: Float = 0f,
    ): Boolean {
        val plan = GesturePlans.pinchScale(
            centerX, centerY, startDistancePx, endDistancePx,
            durationMs, angleDeg, screenWidthPx(), screenHeightPx(),
        ) ?: return false
        return dispatch(listOf(plan.first, plan.second))
    }
}
