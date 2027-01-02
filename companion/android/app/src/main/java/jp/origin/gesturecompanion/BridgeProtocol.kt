package jp.origin.gesturecompanion

/**
 * Bridge protocol v1 (2-app separation). Duplicated in the bridge app
 * (jp.origin.jarvisbridge.BridgeProtocol) so neither APK depends on the
 * other; tests/test_companion_build.py asserts the values stay equal.
 * Only these three commands exist. No coordinates, text, screen content,
 * or free-form payload may cross this boundary in v1: gesture/JARVIS
 * execution commands need their own approval and protocol version.
 */
object BridgeProtocol {
    const val VERSION = 1
    const val PERMISSION = "jp.origin.gesturecompanion.permission.COMMAND"
    const val INJECTOR_PACKAGE = "jp.origin.gesturecompanion"
    const val BRIDGE_PACKAGE = "jp.origin.jarvisbridge"
    const val COMMAND_ACTIVITY =
        "jp.origin.gesturecompanion.BridgeCommandActivity"
    const val EXTRA_COMMAND = "jp.origin.extra.COMMAND"
    const val EXTRA_VERSION = "jp.origin.extra.VERSION"
    const val EXTRA_REQUEST_ID = "jp.origin.extra.REQUEST_ID"
    const val CMD_START = "start"
    const val CMD_STOP = "stop"
    const val CMD_STATUS = "status"
    const val MAX_REQUEST_ID_LENGTH = 64
}
