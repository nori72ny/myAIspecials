package jp.origin.gesturecompanion

/**
 * Single source of truth for arming. Set ONLY from MainActivity's own
 * in-app button (never from a deep link), cleared on stop/interrupt,
 * screen off, idle timeout, camera error, fist hold, and service
 * teardown.
 * The accessibility service refuses to dispatch unless armed is true
 * AND dispatchBlocked is false (self-approval prevention).
 *
 * MOVE_ONLY (camera wiring slice, 2026-12-23): while true, gesture
 * dispatch (tap/drag/pinch) is hard-refused inside
 * GestureAccessibilityService.dispatch, so the hand can only move
 * the pointer dot. Turning this off is a separate approved slice
 * with its own inspection; do not flip it as part of camera work.
 */
object CompanionState {
    const val MOVE_ONLY: Boolean = true

    @Volatile var armed: Boolean = false
    /** True while a permission/installer/own-app window is foreground. */
    @Volatile var dispatchBlocked: Boolean = true
    @Volatile var armedAtMs: Long = 0L
    @Volatile var lastHandPresentMs: Long? = null
    /** Last emergency-stop source name, for status display only. */
    @Volatile var lastStopSource: String? = null

    fun arm(nowMs: Long) {
        armedAtMs = nowMs
        lastHandPresentMs = null
        lastStopSource = null
        // Strict until a window event proves a non-blocked foreground.
        dispatchBlocked = true
        armed = true
    }

    fun disarm(source: EmergencyStopSource? = null) {
        armed = false
        lastHandPresentMs = null
        if (source != null) lastStopSource = source.name
    }
}
