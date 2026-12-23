package jp.origin.gesturecompanion

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.provider.Settings
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

/**
 * Setup + launch-confirmation screen.
 * Launch paths: ORIGIN web button -> origingesture://start|stop|status
 * (custom scheme / Chrome intent) or verified App Link
 * https://origin-personal.vercel.app/gesture-companion/<command>.
 *
 * SECURITY: any website/app can invoke the custom scheme, so "start"
 * NEVER auto-arms. It only shows this screen; arming requires the user's
 * own tap on the arm button below, after camera + accessibility checks.
 * "stop" disarms immediately (fail-safe). No parameters are accepted.
 * No INTERNET permission: frames/landmarks cannot leave the device.
 * UNVERIFIED on Pixel 9a until built and run there.
 */
class MainActivity : Activity() {

    private lateinit var status: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val layout = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        status = TextView(this)
        layout.addView(TextView(this).apply {
            // fix2 wording: a pointer that does not read the screen
            // cannot distinguish purchase/delete/approval buttons from
            // other buttons. Never claim they "cannot be executed".
            text = "ORIGIN ジェスチャー相棒（移動のみ）\n映像は端末外へ送りません。" +
                "\n現在の段階では手でポインタを動かす表示だけです。クリック・送信・削除はしません。" +
                "\n手検出モデルは未同梱のため、現在はポインタが動きません（カメラ確認と緊急停止の確認用）。" +
                "\n緊急停止: 下の終了ボタン／通知の「緊急停止」／画面OFF。声での停止はまだ使えません。" +
                "\n重要な画面ではジェスチャーを終了し、指で操作してください。"
        })
        layout.addView(status)
        layout.addView(Button(this).apply {
            text = "ジェスチャーを開始する（この端末で確認）"
            setOnClickListener { armIfPermitted() }
        })
        layout.addView(Button(this).apply {
            text = "緊急停止（ジェスチャーを終了する）"
            setOnClickListener { disarm("緊急停止しました", EmergencyStopSource.IN_APP_BUTTON) }
        })
        layout.addView(Button(this).apply {
            text = "ユーザー補助設定を開く"
            setOnClickListener { startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) }
        })
        layout.addView(Button(this).apply {
            text = "カメラ許可を確認する"
            setOnClickListener { requestPermissions(arrayOf(Manifest.permission.CAMERA), 1) }
        })
        layout.addView(Button(this).apply {
            text = "通知許可を確認する"
            setOnClickListener { requestNotificationPermission() }
        })
        setContentView(layout)
        handleLaunchIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleLaunchIntent(intent)
    }

    /** Allowlist only; query/fragment/extra path segments are rejected. */
    private fun parseCommand(uri: Uri?): String? {
        if (uri == null || uri.query != null || uri.fragment != null) return null
        val command = when {
            uri.scheme == "origingesture" -> uri.host
            uri.scheme == "https" && uri.host == "origin-personal.vercel.app" ->
                uri.pathSegments.takeIf { it.size == 2 && it[0] == "gesture-companion" }?.get(1)
            else -> null
        }
        return command?.takeIf { it in setOf("start", "stop", "status") }
    }

    private fun handleLaunchIntent(intent: Intent?) {
        when (parseCommand(intent?.data)) {
            "start" -> status.text =
                "ORIGINから開始が求められました。自動では開始しません。" +
                "よければ「ジェスチャーを開始する」を押してください。"
            "stop" -> disarm("ORIGINから終了が求められ、停止しました",
                EmergencyStopSource.DEEP_LINK)
            "status" -> status.text = permissionSummary()
            else -> status.text = permissionSummary()
        }
    }

    private fun cameraGranted() =
        checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED

    private fun accessibilityEnabled(): Boolean {
        val enabled = Settings.Secure.getString(
            contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES) ?: return false
        return enabled.split(':').any { it.startsWith(packageName) }
    }

    private fun notificationGranted(): Boolean =
        Build.VERSION.SDK_INT < 33 ||
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) ==
                PackageManager.PERMISSION_GRANTED

    private fun requestNotificationPermission() {
        if (Build.VERSION.SDK_INT >= 33) {
            requestPermissions(
                arrayOf(Manifest.permission.POST_NOTIFICATIONS), 2)
        } else {
            status.text = "この端末では通知許可は不要です"
        }
    }

    private fun permissionSummary(): String =
        "カメラ許可: ${if (cameraGranted()) "あり" else "なし"} / " +
        "通知許可: ${if (notificationGranted()) "あり" else "なし（実行中表示が出ない場合があります）"} / " +
        "ユーザー補助: ${if (accessibilityEnabled()) "有効" else "無効（設定で有効化が必要）"}"

    private fun armIfPermitted() {
        if (!cameraGranted()) { status.text = "カメラ許可がありません。許可してから開始してください。"; return }
        if (!accessibilityEnabled()) { status.text = "ユーザー補助が無効です。設定で有効化してから開始してください。"; return }
        // Foreground service must be started from this foreground UI (Android
        // restricts background FGS starts); that is why arming lives here.
        if (!notificationGranted()) {
            status.text = "通知許可がありません。実行中であることが画面で分かるよう、" +
                "先に「通知許可を確認する」で許可してください。"
            return
        }
        CompanionState.arm(SystemClock.uptimeMillis())
        startForegroundService(Intent(this, CameraForegroundService::class.java))
        status.text = "開始しました（移動のみ・手検出モデル未同梱のためポインタはまだ動きません。実機未検証）"
    }

    private fun disarm(
        message: String,
        source: EmergencyStopSource = EmergencyStopSource.IN_APP_BUTTON,
    ) {
        CompanionState.disarm(source)
        GestureAccessibilityService.instance?.hidePointer()
        stopService(Intent(this, CameraForegroundService::class.java))
        status.text = message
    }
}
