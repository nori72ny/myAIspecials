"""Move-only camera wiring tests (2026-12-23 slice).

Executable part: Python mirrors (move_only.py / emergency_stop.py).
Structural part: pins the Kotlin wiring invariants (no dispatch in
the move path, MOVE_ONLY gate, model not bundled, no microphone,
frame closed, notification stop). Kotlin compilation itself is
UNVERIFIED here (no JDK/Android SDK); CI build is a separate unit.
"""
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, ROOT)
sys.path.insert(0, HERE)
import check_permissions as cp  # noqa: E402
import emergency_stop as es  # noqa: E402
import move_only as mo  # noqa: E402

PKG = "android/app/src/main/java/jp/origin/gesturecompanion/"


def read(rel):
    with open(os.path.join(ROOT, rel)) as f:
        return f.read()


def hand(kind="open", cx=0.5, cy=0.55):
    """Synthetic 21 landmarks. kind: open | pinch | fist."""
    lm = [(cx, cy, 0.0)] * 21
    lm[0] = (cx, cy + 0.25, 0.0)          # wrist
    lm[9] = (cx, cy, 0.0)                 # middle MCP (scale ref)
    if kind == "fist":
        for tip, pip in mo.FINGER_TIP_PIP:
            lm[pip] = (cx, cy - 0.05, 0.0)
            lm[tip] = (cx, cy + 0.10, 0.0)  # tip nearer wrist
        lm[4] = (cx - 0.05, cy, 0.0)
        lm[8] = (cx + 0.05, cy, 0.0)
    elif kind == "pinch":
        for tip, pip in mo.FINGER_TIP_PIP:
            lm[pip] = (cx, cy - 0.10, 0.0)
            lm[tip] = (cx, cy - 0.22, 0.0)
        lm[4] = (cx - 0.01, cy - 0.15, 0.0)  # thumb tip
        lm[8] = (cx + 0.01, cy - 0.15, 0.0)  # index tip (touching)
    else:  # open
        for tip, pip in mo.FINGER_TIP_PIP:
            lm[pip] = (cx, cy - 0.10, 0.0)
            lm[tip] = (cx, cy - 0.22, 0.0)
        lm[4] = (cx - 0.15, cy - 0.05, 0.0)
        lm[8] = (cx + 0.05, cy - 0.20, 0.0)
    return {"handedness": "Right", "confidence": 0.9, "landmarks": lm}


def feed_n(ctrl, hands, start_t, n, step=33.0, **kw):
    out = None
    for i in range(n):
        out, present = ctrl.feed(start_t + i * step, hands,
                                 640, 480, armed=True, **kw)
    return out, present


class MoveOnlyBehaviour(unittest.TestCase):
    def setUp(self):
        self.ctrl = mo.MoveOnlyController(1080, 2400)

    def test_quarantine_then_move(self):
        out, _ = feed_n(self.ctrl, [hand()], 0, 2)
        self.assertEqual(out, ("none",))       # neutral quarantine
        out, present = feed_n(self.ctrl, [hand()], 66, 1)
        self.assertEqual(out[0], "move")
        self.assertTrue(present)

    def test_pinch_freezes_never_clicks(self):
        feed_n(self.ctrl, [hand()], 0, 3)
        out, _ = feed_n(self.ctrl, [hand("pinch")], 200, 5)
        self.assertEqual(out, ("none",))       # frozen, no click
        # Release must re-earn neutral frames before moving again.
        out, _ = feed_n(self.ctrl, [hand()], 400, 2)
        self.assertEqual(out, ("none",))

    def test_fist_hides_then_hold_emergency_stops(self):
        feed_n(self.ctrl, [hand()], 0, 3)
        out, _ = self.ctrl.feed(200, [hand("fist")], 640, 480,
                                armed=True)
        self.assertEqual(out, ("hide", "fist"))
        # Continuous frames (gap > 250ms would reset the hold).
        for t_ms in (300, 500, 700, 900, 1100):
            out, _ = self.ctrl.feed(t_ms, [hand("fist")], 640, 480,
                                    armed=True)
            self.assertEqual(out, ("none",))
        out, _ = self.ctrl.feed(1250, [hand("fist")], 640, 480,
                                armed=True)
        self.assertEqual(out, ("emergency-stop", "fist-hold"))

    def test_two_hands_and_hand_lost_hide(self):
        feed_n(self.ctrl, [hand()], 0, 3)
        out, _ = self.ctrl.feed(200, [hand(), hand()], 640, 480,
                                armed=True)
        self.assertEqual(out, ("hide", "multi-hand"))
        out, present = self.ctrl.feed(300, [], 640, 480, armed=True)
        self.assertEqual(out, ("hide", "hand-lost"))
        self.assertFalse(present)

    def test_disarmed_and_blocked_hide(self):
        out, _ = self.ctrl.feed(0, [hand()], 640, 480, armed=False)
        self.assertEqual(out, ("hide", "disarmed"))
        out, _ = self.ctrl.feed(33, [hand()], 640, 480, armed=True,
                                dispatch_blocked=True)
        self.assertEqual(out, ("hide", "dispatch-blocked"))

    def test_invalid_hand_and_time_regression_hide(self):
        bad = hand()
        bad["confidence"] = 0.1
        out, _ = self.ctrl.feed(0, [bad], 640, 480, armed=True)
        self.assertEqual(out, ("hide", "invalid-hand"))
        feed_n(self.ctrl, [hand()], 100, 3)
        out, _ = self.ctrl.feed(150, [hand()], 640, 480, armed=True)
        self.assertEqual(out, ("hide", "time-regression"))

    def test_frame_gap_requarantines_and_poll_hides(self):
        feed_n(self.ctrl, [hand()], 0, 3)
        self.assertEqual(self.ctrl.poll(100), ("none",))
        self.assertEqual(self.ctrl.poll(1000), ("hide", "frame-stall"))
        out, _ = feed_n(self.ctrl, [hand()], 1100, 2)
        self.assertEqual(out, ("none",))       # quarantine again

    def test_step_clamp_and_edge_clamp(self):
        feed_n(self.ctrl, [hand(cx=0.5)], 0, 3)
        out, _ = self.ctrl.feed(200, [hand(cx=0.05)], 640, 480,
                                armed=True)
        self.assertEqual(out[0], "move")
        # One frame can move at most MAX_STEP_PX from previous point.
        self.assertLessEqual(out[1], 1080)     # sanity bound
        ctrl2 = mo.MoveOnlyController(1080, 2400)
        out, _ = feed_n(ctrl2, [hand(cx=0.99, cy=0.02)], 0, 3)
        self.assertEqual(out[0], "move")
        self.assertGreaterEqual(out[1], mo.EDGE_MARGIN_PX)
        self.assertLessEqual(out[1], 1080 - mo.EDGE_MARGIN_PX)
        self.assertGreaterEqual(out[2], mo.EDGE_MARGIN_PX)


class EmergencyStopPhrase(unittest.TestCase):
    def test_stop_phrases_any_speaker(self):
        for text in ("止めて", "ストップ", "緊急停止", "やめてください",
                     "停止して", "stop", "STOP!", "すとっぷ"):
            self.assertTrue(es.is_stop_request(text), text)
            # Unverified speaker still stops (fail-safe asymmetry).
            self.assertTrue(
                es.is_stop_request(text, speaker_verified=False), text)

    def test_negations_and_non_stop(self):
        for text in ("止めないで", "やめないで", "こんにちは", "",
                     None, "進めて", "don't stop"):
            self.assertFalse(es.is_stop_request(text), repr(text))


class KotlinWiringStructure(unittest.TestCase):
    def test_move_path_has_no_dispatch(self):
        for name in ("MoveOnlyController.kt", "CameraPipeline.kt",
                     "CameraForegroundService.kt",
                     "HandLandmarkEngine.kt"):
            text = read(PKG + name)
            for needle in ("dispatchGesture", ".tap(", ".airTap(",
                           ".drag(", ".pinch(", ".pinchScale(",
                           "performGlobalAction"):
                self.assertNotIn(needle, text, f"{name}: {needle}")

    def test_move_only_hard_gate_before_dispatch(self):
        text = read(PKG + "GestureAccessibilityService.kt")
        gate = text.index("if (CompanionState.MOVE_ONLY) return false")
        dispatch = text.index("dispatchGesture(")
        self.assertLess(gate, dispatch)
        state = read(PKG + "CompanionState.kt")
        self.assertIn("const val MOVE_ONLY: Boolean = true", state)

    def test_model_not_bundled_fail_closed(self):
        text = read(PKG + "HandLandmarkEngine.kt")
        self.assertIn("const val MODEL_BUNDLED = false", text)
        self.assertIn("UnavailableHandLandmarkEngine", text)
        self.assertIn("model-not-bundled", text)
        service = read(PKG + "CameraForegroundService.kt")
        self.assertIn("UnavailableHandLandmarkEngine()", service)
        # No model asset / runtime dependency snuck in.
        self.assertNotIn("mediapipe", read(
            "android/app/build.gradle.kts").lower())
        assets = os.path.join(ROOT, "android/app/src/main/assets")
        self.assertFalse(os.path.isdir(assets) and os.listdir(assets))

    def test_no_microphone_permission(self):
        for rel in ("android/app/src/main/AndroidManifest.xml",
                    "android/bridge/src/main/AndroidManifest.xml"):
            self.assertNotIn(
                "RECORD_AUDIO",
                cp.strip_comments(read(rel)), rel)
        # Injecting RECORD_AUDIO into the injector must fail the gate.
        text = read("android/app/src/main/AndroidManifest.xml").replace(
            "</manifest>",
            '<uses-permission android:name='
            '"android.permission.RECORD_AUDIO"/></manifest>')
        self.assertTrue(cp.check("injector", text))
        self.assertEqual(
            cp.check("injector",
                     read("android/app/src/main/AndroidManifest.xml")),
            [])

    def test_camera_frame_lifecycle(self):
        text = read(PKG + "CameraPipeline.kt")
        self.assertIn("acquireLatestImage", text)
        self.assertIn("image.close()", text)
        self.assertIn("LENS_FACING_FRONT", text)
        for needle in ("java.io.File", "FileOutputStream",
                       "MediaStore", "java.net", "Socket"):
            self.assertNotIn(needle, text, needle)

    def test_notification_emergency_stop_wired(self):
        text = read(PKG + "CameraForegroundService.kt")
        self.assertIn("ACTION_EMERGENCY_STOP", text)
        self.assertIn('"緊急停止"', text)
        self.assertIn("EmergencyStopSource.NOTIFICATION_ACTION", text)
        self.assertIn("EmergencyStopSource.FIST_HOLD", text)
        self.assertIn("EmergencyStopSource.CAMERA_ERROR", text)
        self.assertIn("showPointer", text)
        self.assertIn("hidePointer", text)

    def test_honest_user_wording(self):
        text = read(PKG + "MainActivity.kt")
        for phrase in ("移動のみ", "未同梱", "クリック・送信・削除はしません",
                       "声での停止はまだ使えません"):
            self.assertIn(phrase, text, phrase)

    def test_voice_policy_no_speaker_gate(self):
        text = read(PKG + "EmergencyStopPolicy.kt")
        self.assertIn("VOICE_ANY_SPEAKER", text)
        self.assertIn("deliberately ignored", text)
        # No recognizer attached in this slice.
        for name in os.listdir(os.path.join(ROOT, PKG)):
            if name.endswith(".kt"):
                body = read(PKG + name)
                self.assertNotIn("SpeechRecognizer", body, name)
                self.assertNotIn("AudioRecord", body, name)


if __name__ == "__main__":
    unittest.main()
