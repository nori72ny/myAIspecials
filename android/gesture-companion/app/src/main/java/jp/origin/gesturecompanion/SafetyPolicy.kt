package jp.origin.gesturecompanion

/**
 * Pure safety policy (no Android imports), fix2 2026-12-17.
 *
 * Self-approval prevention: an injected tap must never be able to press
 * this app's own confirmation, a system permission dialog, or an
 * installer prompt. Screen content is not read; the only signal used is
 * the foreground window's package name from accessibility window-state
 * events (metadata, not content). While a blocked package is
 * foreground, dispatch is refused. Package list is provisional and
 * device-dependent (UNVERIFIED on Pixel 9a): OEM permission controllers
 * may differ, so this is a mitigation, not a guarantee. The user-facing
 * wording must say important screens require disarming + finger input.
 */
object SelfApprovalGuard {
    val BLOCKED_PACKAGES = setOf(
        "jp.origin.gesturecompanion",          // own confirmation screen
        "com.android.permissioncontroller",    // runtime permission dialogs
        "com.google.android.permissioncontroller",
        "com.android.packageinstaller",        // install prompts
        "com.google.android.packageinstaller",
        "com.android.settings",                // accessibility/permission settings
    )

    /** Returns true when dispatch must be blocked for this foreground
     *  package. Unknown/null package fails closed only when [strict]
     *  (used right after arming, before any window event arrives). */
    fun blocked(foregroundPackage: String?, strict: Boolean = true): Boolean {
        // Unknown foreground package fails closed (lane3): a null
        // package must never lift the injection block.
        if (foregroundPackage == null) return true
        return foregroundPackage in BLOCKED_PACKAGES
    }
}

/**
 * Armed-session lifetime policy: auto-disarm on screen off / lock and
 * after an idle period with no hand present. Pure decision function;
 * the Android services supply events and timestamps.
 * PROVISIONAL (仮値): IDLE_DISARM_MS, tune with real use.
 */
object ArmedSessionPolicy {
    const val IDLE_DISARM_MS = 60_000L   // PROVISIONAL (仮値)

    enum class Decision { KEEP, DISARM_SCREEN_OFF, DISARM_IDLE }

    fun decide(
        armed: Boolean,
        screenOn: Boolean,
        nowMs: Long,
        armedAtMs: Long,
        lastHandPresentMs: Long?,
    ): Decision {
        if (!armed) return Decision.KEEP
        if (!screenOn) return Decision.DISARM_SCREEN_OFF
        val reference = lastHandPresentMs ?: armedAtMs
        if (nowMs - reference > IDLE_DISARM_MS) return Decision.DISARM_IDLE
        return Decision.KEEP
    }
}
