package jp.origin.gesturecompanion

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.ImageFormat
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.media.Image
import android.media.ImageReader
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.util.Size

/**
 * Front-camera frame source (camera wiring slice, 2026-12-23).
 * Platform Camera2 only: no dependency, no network, $0.
 *
 * Privacy shape:
 * - Frames exist only as the [Image] handed to [Listener.onFrame];
 *   this class closes it immediately after the callback returns.
 *   Nothing is written to storage, logged, or sent anywhere (the
 *   injector has no INTERNET permission).
 * - Only the latest frame is kept (acquireLatestImage); processing
 *   is throttled and excess frames are dropped unprocessed.
 * - [close] is idempotent and releases camera, session, reader and
 *   thread. Any camera error reports through [Listener.onError] so
 *   the service can emergency-stop (fail closed).
 *
 * UNVERIFIED on Pixel 9a: front-camera selection, sensor orientation
 * / rotation, supported YUV size, frame rate, heat and battery all
 * need real-device measurement. Mirror handling (front camera) is
 * decided by the caller (MoveOnlyController mirrorX), also
 * UNVERIFIED until a real hand is seen.
 */
class CameraPipeline(
    private val context: Context,
    private val listener: Listener,
) {
    interface Listener {
        /**
         * Called on the camera thread. [image] is closed by the
         * pipeline right after this returns; do not retain it.
         */
        fun onFrame(image: Image, frame: FrameInfo)

        /** Camera could not open / disconnected / errored. */
        fun onError(reason: String)
    }

    private var thread: HandlerThread? = null
    private var handler: Handler? = null
    private var camera: CameraDevice? = null
    private var session: CameraCaptureSession? = null
    private var reader: ImageReader? = null
    private var rotationDegrees: Int = 0
    private var lastProcessedMs: Long = 0L
    @Volatile private var closed: Boolean = true

    /**
     * Opens the front camera. Caller must already hold the CAMERA
     * permission (checked in MainActivity before arming); a missing
     * permission surfaces as onError, never as a crash loop.
     */
    @SuppressLint("MissingPermission")
    fun start() {
        if (!closed) return
        closed = false
        val manager = context.getSystemService(CameraManager::class.java)
        if (manager == null) {
            listener.onError("no-camera-manager")
            return
        }
        val cameraId = try {
            manager.cameraIdList.firstOrNull { id ->
                manager.getCameraCharacteristics(id)
                    .get(CameraCharacteristics.LENS_FACING) ==
                    CameraCharacteristics.LENS_FACING_FRONT
            }
        } catch (e: Exception) {
            null
        }
        if (cameraId == null) {
            listener.onError("no-front-camera")
            return
        }
        val characteristics = try {
            manager.getCameraCharacteristics(cameraId)
        } catch (e: Exception) {
            listener.onError("camera-characteristics-failed")
            return
        }
        rotationDegrees = characteristics
            .get(CameraCharacteristics.SENSOR_ORIENTATION) ?: 0
        val size = chooseSize(characteristics)
        val bgThread = HandlerThread("origin-companion-camera")
        bgThread.start()
        thread = bgThread
        val bgHandler = Handler(bgThread.looper)
        handler = bgHandler
        val imageReader = ImageReader.newInstance(
            size.width, size.height, ImageFormat.YUV_420_888, 2)
        reader = imageReader
        imageReader.setOnImageAvailableListener({ r ->
            val image = try {
                r.acquireLatestImage()
            } catch (e: Exception) {
                null
            } ?: return@setOnImageAvailableListener
            try {
                if (closed) return@setOnImageAvailableListener
                val nowMs = SystemClock.uptimeMillis()
                if (nowMs - lastProcessedMs < MIN_FRAME_INTERVAL_MS) {
                    return@setOnImageAvailableListener // drop frame
                }
                lastProcessedMs = nowMs
                listener.onFrame(
                    image,
                    FrameInfo(
                        widthPx = image.width,
                        heightPx = image.height,
                        rotationDegrees = rotationDegrees,
                        timestampMs = nowMs,
                    ),
                )
            } finally {
                image.close() // frame never retained or stored
            }
        }, bgHandler)
        try {
            manager.openCamera(cameraId, object : CameraDevice.StateCallback() {
                override fun onOpened(device: CameraDevice) {
                    if (closed) {
                        device.close()
                        return
                    }
                    camera = device
                    startSession(device, imageReader, bgHandler)
                }

                override fun onDisconnected(device: CameraDevice) {
                    device.close()
                    if (!closed) listener.onError("camera-disconnected")
                }

                override fun onError(device: CameraDevice, error: Int) {
                    device.close()
                    if (!closed) listener.onError("camera-error-$error")
                }
            }, bgHandler)
        } catch (e: Exception) {
            listener.onError("camera-open-failed")
        }
    }

    private fun startSession(
        device: CameraDevice,
        imageReader: ImageReader,
        bgHandler: Handler,
    ) {
        try {
            // Deprecated overload kept for minSdk 29 simplicity;
            // warning only, behaviour identical for one surface.
            device.createCaptureSession(
                listOf(imageReader.surface),
                object : CameraCaptureSession.StateCallback() {
                    override fun onConfigured(
                        captureSession: CameraCaptureSession,
                    ) {
                        if (closed) {
                            captureSession.close()
                            return
                        }
                        session = captureSession
                        try {
                            val request = device.createCaptureRequest(
                                CameraDevice.TEMPLATE_PREVIEW,
                            ).apply {
                                addTarget(imageReader.surface)
                                set(
                                    CaptureRequest.CONTROL_AF_MODE,
                                    CaptureRequest
                                        .CONTROL_AF_MODE_CONTINUOUS_PICTURE,
                                )
                            }.build()
                            captureSession.setRepeatingRequest(
                                request, null, bgHandler)
                        } catch (e: Exception) {
                            if (!closed) {
                                listener.onError("capture-request-failed")
                            }
                        }
                    }

                    override fun onConfigureFailed(
                        captureSession: CameraCaptureSession,
                    ) {
                        captureSession.close()
                        if (!closed) {
                            listener.onError("capture-configure-failed")
                        }
                    }
                },
                bgHandler,
            )
        } catch (e: Exception) {
            if (!closed) listener.onError("capture-session-failed")
        }
    }

    /** Closest supported YUV size to 640x480 (PROVISIONAL target). */
    private fun chooseSize(
        characteristics: CameraCharacteristics,
    ): Size {
        val sizes = characteristics
            .get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)
            ?.getOutputSizes(ImageFormat.YUV_420_888)
            ?.toList()
            .orEmpty()
        if (sizes.isEmpty()) return Size(TARGET_WIDTH, TARGET_HEIGHT)
        return sizes.minByOrNull { size ->
            kotlin.math.abs(size.width - TARGET_WIDTH) +
                kotlin.math.abs(size.height - TARGET_HEIGHT)
        } ?: Size(TARGET_WIDTH, TARGET_HEIGHT)
    }

    /** Idempotent teardown; safe from any thread. */
    fun close() {
        closed = true
        try {
            session?.close()
        } catch (e: Exception) {
            // Teardown must not crash the stop path.
        }
        session = null
        try {
            camera?.close()
        } catch (e: Exception) {
            // Teardown must not crash the stop path.
        }
        camera = null
        try {
            reader?.close()
        } catch (e: Exception) {
            // Teardown must not crash the stop path.
        }
        reader = null
        thread?.quitSafely()
        thread = null
        handler = null
    }

    companion object {
        private const val TARGET_WIDTH = 640     // PROVISIONAL (仮値)
        private const val TARGET_HEIGHT = 480    // PROVISIONAL (仮値)
        private const val MIN_FRAME_INTERVAL_MS = 66L // ~15fps, 仮値
    }
}
