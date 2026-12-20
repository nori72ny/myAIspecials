package jp.origin.gesturecompanion

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.Manifest
import android.content.pm.PackageManager

/**
 * Camera foreground service shell + armed-session watchdog (fix2).
 *
 * Camera capture -> landmark extraction is still NOT wired: no frames
 * exist yet and nothing can leave the device (no INTERNET permission).
 *
 * Watchdog duties (ArmedSessionPolicy, pure logic):
 * - Screen off / lock (ACTION_SCREEN_OFF receiver + isInteractive
 *   check) disarms immediately and stops this service.
 * - Idle: no hand present for IDLE_DISARM_MS (provisional) disarms.
 * - The frame-stall watchdog for an in-progress gesture lives in
 *   LandmarkFrameGuard.poll(); the camera wiring must call it on a
 *   timer (not only on frames) and dispatch its cancel events.
 * Notification requires POST_NOTIFICATIONS on Android 13+ to be
 * visible in the shade; MainActivity refuses to arm without it.
 * UNVERIFIED on Pixel 9a.
 */
class CameraForegroundService : Service() {

    private val handler = Handler(Looper.getMainLooper())
    private var screenOffReceiver: BroadcastReceiver? = null

    private val watchdog = object : Runnable {
        override fun run() {
            val power = getSystemService(PowerManager::class.java)
            val decision = ArmedSessionPolicy.decide(
                armed = CompanionState.armed,
                screenOn = power?.isInteractive ?: false,
                nowMs = SystemClock.uptimeMillis(),
                armedAtMs = CompanionState.armedAtMs,
                lastHandPresentMs = CompanionState.lastHandPresentMs,
            )
            val notificationsRevoked = Build.VERSION.SDK_INT >= 33 &&
                checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
            if (notificationsRevoked || decision != ArmedSessionPolicy.Decision.KEEP) {
                CompanionState.disarm()
                GestureAccessibilityService.instance?.hidePointer()
                stopSelf()
                return
            }
            handler.postDelayed(this, WATCHDOG_INTERVAL_MS)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onTaskRemoved(rootIntent: Intent?) {
        CompanionState.disarm()
        GestureAccessibilityService.instance?.hidePointer()
        stopSelf()
        super.onTaskRemoved(rootIntent)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Fail closed (lane3): never foreground unconditionally. Camera
        // permissions are not declared until the camera is wired, so
        // this service must not run armed/invisible in the meantime.
        val notificationsOk = Build.VERSION.SDK_INT < 33 ||
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        val fgsOk = checkSelfPermission(Manifest.permission.FOREGROUND_SERVICE) == PackageManager.PERMISSION_GRANTED
        if (!CompanionState.armed || !notificationsOk || !fgsOk) {
            CompanionState.disarm()
            stopSelf()
            return START_NOT_STICKY
        }
        val channelId = "gesture_companion"
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(channelId, "ジェスチャー相棒",
                NotificationManager.IMPORTANCE_LOW))
        val openApp = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE)
        val notification: Notification = Notification.Builder(this, channelId)
            .setContentTitle("ORIGIN ジェスチャー相棒 実行中")
            .setContentText(
                "手のジェスチャーを読み取り中。映像は端末外へ送りません。" +
                    "タップで開いて終了できます。")
            .setSmallIcon(android.R.drawable.ic_menu_camera)
            .setContentIntent(openApp)
            .setOngoing(true)
            .build()
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(1, notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA)
            } else {
                startForeground(1, notification)
            }
        } catch (e: SecurityException) {
            CompanionState.disarm()
            stopSelf()
            return START_NOT_STICKY
        }
        if (screenOffReceiver == null) {
            screenOffReceiver = object : BroadcastReceiver() {
                override fun onReceive(context: Context?, intent: Intent?) {
                    CompanionState.disarm()
                    GestureAccessibilityService.instance?.hidePointer()
                    stopSelf()
                }
            }
            registerReceiver(screenOffReceiver,
                IntentFilter(Intent.ACTION_SCREEN_OFF))
        }
        handler.removeCallbacks(watchdog)
        handler.postDelayed(watchdog, WATCHDOG_INTERVAL_MS)
        // TODO(integration): open camera, run on-device hand landmarks,
        // feed LandmarkFrameGuard, call guard.poll() on this handler,
        // dispatch via GestureAccessibilityService, show pointer overlay.
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        handler.removeCallbacks(watchdog)
        screenOffReceiver?.let {
            try {
                unregisterReceiver(it)
            } catch (e: IllegalArgumentException) {
                // Already unregistered; teardown must not crash.
            }
        }
        screenOffReceiver = null
        CompanionState.disarm() // fail safe
        GestureAccessibilityService.instance?.hidePointer()
        super.onDestroy()
    }

    companion object {
        private const val WATCHDOG_INTERVAL_MS = 500L
    }
}
