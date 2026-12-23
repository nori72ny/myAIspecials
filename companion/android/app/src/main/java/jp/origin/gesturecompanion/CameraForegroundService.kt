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
import android.media.Image
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock

/**
 * Camera foreground service: camera -> hand landmarks -> MOVE ONLY
 * pointer -> emergency stop (camera wiring slice, 2026-12-23).
 *
 * Wiring: CameraPipeline (Camera2, front camera, latest frame only)
 * -> HandLandmarkEngine (MediaPipeHandLandmarkEngine, bundled model;
 * fail-closed Unavailable fallback inside) -> MoveOnlyController ->
 * GestureAccessibilityService.showPointer/hidePointer. There is no
 * call to tap/drag/pinch/dispatch anywhere in this path, and
 * dispatch itself is hard-gated by CompanionState.MOVE_ONLY.
 * Frames are closed by CameraPipeline after each callback; nothing
 * is stored, logged, or sent (no INTERNET permission).
 *
 * Emergency stop (any of these disarms, hides the pointer, closes
 * the camera and stops this service): notification action, in-app
 * button, deep-link "stop", bridge CMD_STOP, screen off, idle
 * timeout (no hand for IDLE_DISARM_MS), accessibility interrupt,
 * camera error, fist hold. Voice stop is designed
 * (EmergencyStopPolicy: anyone may stop, no speaker check) but NOT
 * wired: no RECORD_AUDIO permission in this slice.
 *
 * If the engine cannot initialise (asset hash mismatch, linkage
 * failure) it stays Unavailable: frames are dropped, the pointer
 * never appears, and the idle watchdog disarms after IDLE_DISARM_MS.
 * UNVERIFIED on Pixel 9a (build, detection, mirror/rotation,
 * latency, notification action, idle disarm).
 */
class CameraForegroundService : Service(), CameraPipeline.Listener {

    private val handler = Handler(Looper.getMainLooper())
    private var screenOffReceiver: BroadcastReceiver? = null
    private var pipeline: CameraPipeline? = null
    private var engine: HandLandmarkEngine? = null
    private var controller: MoveOnlyController? = null
    private val controllerLock = Any()
    @Volatile private var stopping: Boolean = false

    private val watchdog = object : Runnable {
        override fun run() {
            val power = getSystemService(PowerManager::class.java)
            val nowMs = SystemClock.uptimeMillis()
            val decision = ArmedSessionPolicy.decide(
                armed = CompanionState.armed,
                screenOn = power?.isInteractive ?: false,
                nowMs = nowMs,
                armedAtMs = CompanionState.armedAtMs,
                lastHandPresentMs = CompanionState.lastHandPresentMs,
            )
            when (decision) {
                ArmedSessionPolicy.Decision.DISARM_SCREEN_OFF ->
                    emergencyStop(EmergencyStopSource.SCREEN_OFF)
                ArmedSessionPolicy.Decision.DISARM_IDLE ->
                    emergencyStop(EmergencyStopSource.IDLE_TIMEOUT)
                ArmedSessionPolicy.Decision.KEEP -> {
                    // Frame-stall watchdog: hide pointer if frames stop.
                    val output = synchronized(controllerLock) {
                        controller?.poll(nowMs.toDouble())
                    }
                    if (output is MoveOnlyOutput.HidePointer) {
                        GestureAccessibilityService.instance?.hidePointer()
                    }
                    if (!stopping) {
                        handler.postDelayed(this, WATCHDOG_INTERVAL_MS)
                    }
                }
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_EMERGENCY_STOP) {
            emergencyStop(EmergencyStopSource.NOTIFICATION_ACTION)
            return START_NOT_STICKY
        }
        stopping = false
        val channelId = "gesture_companion"
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(channelId, "ジェスチャー相棒",
                NotificationManager.IMPORTANCE_LOW))
        val openApp = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE)
        val stopIntent = PendingIntent.getService(
            this, 1,
            Intent(this, CameraForegroundService::class.java)
                .setAction(ACTION_EMERGENCY_STOP),
            PendingIntent.FLAG_IMMUTABLE or
                PendingIntent.FLAG_UPDATE_CURRENT)
        val notification: Notification = Notification.Builder(this, channelId)
            .setContentTitle("ORIGIN ジェスチャー相棒 実行中（移動のみ）")
            .setContentText(
                "手でポインタを動かすだけです。クリック・送信・削除はしません。" +
                    "映像は端末外へ送りません。" +
                    if (ModelBundlingGate.MODEL_BUNDLED)
                        "手検出は端末内だけで行います（実機未検証）。"
                    else "手検出モデル未同梱のため、現在ポインタは動きません。")
            .setSmallIcon(android.R.drawable.ic_menu_camera)
            .setContentIntent(openApp)
            .addAction(
                android.R.drawable.ic_menu_close_clear_cancel,
                "緊急停止", stopIntent)
            .setOngoing(true)
            .build()
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(1, notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA)
        } else {
            startForeground(1, notification)
        }
        if (screenOffReceiver == null) {
            screenOffReceiver = object : BroadcastReceiver() {
                override fun onReceive(context: Context?, intent: Intent?) {
                    emergencyStop(EmergencyStopSource.SCREEN_OFF)
                }
            }
            registerReceiver(screenOffReceiver,
                IntentFilter(Intent.ACTION_SCREEN_OFF))
        }
        startCameraWiring()
        handler.removeCallbacks(watchdog)
        handler.postDelayed(watchdog, WATCHDOG_INTERVAL_MS)
        return START_NOT_STICKY
    }

    private fun startCameraWiring() {
        if (pipeline != null) return
        val metrics = resources.displayMetrics
        synchronized(controllerLock) {
            controller = MoveOnlyController(
                screenWidthPx = metrics.widthPixels.toDouble(),
                screenHeightPx = metrics.heightPixels.toDouble(),
                mirrorX = true, // front camera; UNVERIFIED on device
            )
        }
        // Bundled on-device engine; internally fail-closed to
        // Unavailable if the asset hash or runtime init fails.
        engine = MediaPipeHandLandmarkEngine(this)
        pipeline = CameraPipeline(this, this).also { it.start() }
    }

    // --- CameraPipeline.Listener (camera thread) ---

    override fun onFrame(image: Image, frame: FrameInfo) {
        if (stopping || !CompanionState.armed) return
        val result = try {
            engine?.detect(image, frame)
        } catch (e: Exception) {
            // A failing engine must stop the session, never crash-loop.
            handler.post { emergencyStop(EmergencyStopSource.CAMERA_ERROR) }
            return
        }
        // Engine unavailable: no hands, no movement.
        // Idle watchdog will disarm; this is the held state.
        val hands = if (result is LandmarkResult.Hands) {
            result.hands
        } else {
            emptyList()
        }
        // Aspect: swap dimensions when the frame needs 90/270 rotation.
        val rotated = frame.rotationDegrees == 90 ||
            frame.rotationDegrees == 270
        val imageW = if (rotated) frame.heightPx else frame.widthPx
        val imageH = if (rotated) frame.widthPx else frame.heightPx
        val moveResult = synchronized(controllerLock) {
            controller?.feed(
                tMs = frame.timestampMs.toDouble(),
                hands = hands,
                imageWidthPx = imageW.toDouble(),
                imageHeightPx = imageH.toDouble(),
                armed = CompanionState.armed,
                dispatchBlocked = CompanionState.dispatchBlocked,
            )
        } ?: return
        if (moveResult.handPresent) {
            CompanionState.lastHandPresentMs = frame.timestampMs
        }
        when (val output = moveResult.output) {
            is MoveOnlyOutput.MovePointer -> handler.post {
                if (!stopping) {
                    GestureAccessibilityService.instance
                        ?.showPointer(output.x.toFloat(), output.y.toFloat())
                }
            }
            is MoveOnlyOutput.HidePointer -> handler.post {
                GestureAccessibilityService.instance?.hidePointer()
            }
            is MoveOnlyOutput.EmergencyStop -> handler.post {
                emergencyStop(EmergencyStopSource.FIST_HOLD)
            }
            MoveOnlyOutput.None -> Unit
        }
    }

    override fun onError(reason: String) {
        handler.post { emergencyStop(EmergencyStopSource.CAMERA_ERROR) }
    }

    /** Single stop path for every source. Idempotent. */
    fun emergencyStop(source: EmergencyStopSource) {
        if (stopping) {
            CompanionState.disarm(source)
            return
        }
        stopping = true
        CompanionState.disarm(source)
        GestureAccessibilityService.instance?.hidePointer()
        handler.removeCallbacks(watchdog)
        pipeline?.close()
        pipeline = null
        try {
            engine?.close()
        } catch (e: Exception) {
            // Teardown must not crash the stop path.
        }
        engine = null
        synchronized(controllerLock) { controller = null }
        stopSelf()
    }

    override fun onDestroy() {
        stopping = true
        handler.removeCallbacks(watchdog)
        screenOffReceiver?.let {
            try {
                unregisterReceiver(it)
            } catch (e: IllegalArgumentException) {
                // Already unregistered; teardown must not crash.
            }
        }
        screenOffReceiver = null
        pipeline?.close()
        pipeline = null
        try {
            engine?.close()
        } catch (e: Exception) {
            // Teardown must not crash.
        }
        engine = null
        CompanionState.disarm() // fail safe
        GestureAccessibilityService.instance?.hidePointer()
        super.onDestroy()
    }

    companion object {
        const val ACTION_EMERGENCY_STOP =
            "jp.origin.gesturecompanion.action.EMERGENCY_STOP"
        private const val WATCHDOG_INTERVAL_MS = 500L
    }
}
