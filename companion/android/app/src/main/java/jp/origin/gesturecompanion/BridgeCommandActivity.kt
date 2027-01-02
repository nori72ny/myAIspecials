package jp.origin.gesturecompanion

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle

/**
 * Entry point for the bridge app only (signature permission in manifest,
 * explicit component, no intent-filter). Fail-closed validation:
 * unknown command, wrong protocol version, or an over-long request id
 * does nothing. "start" NEVER arms: it only opens MainActivity's
 * confirmation screen, exactly like the deep link. "stop" disarms
 * immediately (fail-safe). No payload beyond the command is accepted.
 * UNVERIFIED on a real device until both APKs are built and installed.
 */
class BridgeCommandActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val command = intent?.getStringExtra(BridgeProtocol.EXTRA_COMMAND)
        val version = intent?.getIntExtra(BridgeProtocol.EXTRA_VERSION, -1) ?: -1
        val requestId = intent?.getStringExtra(BridgeProtocol.EXTRA_REQUEST_ID)
        val valid = version == BridgeProtocol.VERSION &&
            (requestId == null ||
                requestId.length <= BridgeProtocol.MAX_REQUEST_ID_LENGTH)
        if (valid) {
            when (command) {
                BridgeProtocol.CMD_STOP -> {
                    CompanionState.disarm(EmergencyStopSource.BRIDGE_COMMAND)
                    GestureAccessibilityService.instance?.hidePointer()
                    stopService(Intent(this, CameraForegroundService::class.java))
                }
                BridgeProtocol.CMD_START, BridgeProtocol.CMD_STATUS -> {
                    startActivity(
                        Intent(this, MainActivity::class.java).apply {
                            data = Uri.parse("origingesture://$command")
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        })
                }
                else -> Unit // unknown command: do nothing
            }
        }
        finish()
    }
}
