package jp.origin.jarvisbridge

/**
 * ORIGIN connection: NOT wired yet, fail-closed by construction.
 * No socket / HTTP code exists in this app at this stage, so nothing can
 * leave the device through the bridge either. Wiring requires a separate
 * approval covering: endpoint, authentication (session token handling),
 * $0 / no-retention / no-learning evidence for the route, and what data
 * may cross (never screen content, video, or landmarks).
 */
object OriginLink {
    enum class State { NOT_WIRED }

    fun state(): State = State.NOT_WIRED

    /** Always refuses until the approved wiring lands. */
    fun sendToOrigin(@Suppress("UNUSED_PARAMETER") payload: String): Boolean =
        false
}
