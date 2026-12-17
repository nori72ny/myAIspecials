package jp.origin.gesturecompanion

/**
 * Single source of truth for arming. Set ONLY from MainActivity's own
 * in-app button (never from a deep link), cleared on stop/interrupt,
 * screen off, idle timeout, and service teardown.
 * The accessibility service refuses to dispatch unless armed is true
 * AND dispatchBlocked is false (self-approval prevention).
 */
object CompanionState {
    @Volatile var armed: Boolean = false
    /** True while a permission/installer/own-app window is foreground. */
    @Volatile var dispatchBlocked: Boolean = true
    @Volatile var armedAtMs: Long = 0L
    @Volatile var lastHandPresentMs: Long? = null

    fun arm(nowMs: Long) {
        armedAtMs = nowMs
        lastHandPresentMs = null
        // Strict until a window event proves a non-blocked foreground.
        dispatchBlocked = true
        armed = true
    }

    fun disarm() {
        armed = false
        lastHandPresentMs = null
    }
}
