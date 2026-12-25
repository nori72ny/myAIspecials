"""Model-bundling tests (2026-12-23 slice).

Pins the audit conclusions structurally: exact model asset
(hash/size), licence texts shipped, pinned runtime with the metrics
transport excluded, no-network stand-ins, manifest permission
removals, and fail-closed engine wiring. Kotlin compilation and
Pixel 9a behaviour remain UNVERIFIED here (no JDK/Android SDK);
CI build + device runs are separate approval units.
"""
import hashlib
import os
import sys
import unittest
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, ROOT)
import check_permissions as cp  # noqa: E402

PKG = "android/app/src/main/java/jp/origin/gesturecompanion/"
ASSETS = "android/app/src/main/assets"
MODEL_SHA256 = ("fbc2a30080c3c557093b5ddfc334698132eb341044ccee322"
                "ccf8bcf3607cde1")
MODEL_SIZE = 7819105


def read(rel):
    with open(os.path.join(ROOT, rel)) as f:
        return f.read()


class ModelAsset(unittest.TestCase):
    def test_asset_hash_and_size_pinned(self):
        path = os.path.join(ROOT, ASSETS, "hand_landmarker.task")
        data = open(path, "rb").read()
        self.assertEqual(len(data), MODEL_SIZE)
        self.assertEqual(hashlib.sha256(data).hexdigest(), MODEL_SHA256)
        gate = read(PKG + "HandLandmarkEngine.kt")
        self.assertIn(MODEL_SHA256, gate)
        self.assertIn(str(MODEL_SIZE), gate)

    def test_asset_is_expected_bundle(self):
        path = os.path.join(ROOT, ASSETS, "hand_landmarker.task")
        with zipfile.ZipFile(path) as z:
            self.assertEqual(
                sorted(z.namelist()),
                ["hand_detector.tflite",
                 "hand_landmarks_detector.tflite"])

    def test_licence_and_notice_shipped(self):
        licence = read(ASSETS + "/licenses/Apache-2.0.txt")
        self.assertIn("Apache License", licence)
        self.assertIn("Version 2.0", licence)
        notice = read(ASSETS + "/licenses/NOTICE.txt")
        for needle in ("hand_landmarker.task", "Google LLC",
                       "Apache License", MODEL_SHA256,
                       "datatransport", "no INTERNET"):
            self.assertIn(needle, notice, needle)


class RuntimeDependency(unittest.TestCase):
    def test_pinned_and_transport_excluded(self):
        gradle = read("android/app/build.gradle.kts")
        self.assertIn(
            'implementation("com.google.mediapipe:tasks-vision:1.5.0")',
            gradle)
        for module in ("transport-api", "transport-runtime",
                       "transport-backend-cct"):
            self.assertIn(f'module = "{module}"', gradle, module)
        self.assertIn('exclude(group = "com.google.android.datatransport"',
                      gradle)
        # No dynamic versions anywhere in the app module.
        self.assertNotIn("latest.release", gradle)
        self.assertNotIn(":+", gradle)

    def test_arm64_only_abi(self):
        gradle = read("android/app/build.gradle.kts")
        self.assertIn('abiFilters += listOf("arm64-v8a")', gradle)

    def test_standins_have_no_network_or_storage(self):
        base = os.path.join(
            ROOT, "android/app/src/main/java/com/google/android/"
                  "datatransport")
        seen = []
        for dirpath, _dirs, files in os.walk(base):
            for name in files:
                if name.endswith(".java"):
                    seen.append(name)
                    body = open(os.path.join(dirpath, name)).read()
                    for needle in ("java.net", "Socket", "HttpURLConnection",
                                   "java.io.File", "SharedPreferences",
                                   "openConnection", "URL("):
                        self.assertNotIn(needle, body,
                                         f"{name}: {needle}")
        for expected in ("Encoding.java", "Event.java", "Transport.java",
                         "TransportFactory.java", "Transformer.java",
                         "TransportRuntime.java", "Destination.java",
                         "CCTDestination.java"):
            self.assertIn(expected, seen, expected)
        runtime = read(
            "android/app/src/main/java/com/google/android/datatransport/"
            "runtime/TransportRuntime.java")
        self.assertIn("DROPPED_EVENTS.incrementAndGet()", runtime)
        transformer = read(
            "android/app/src/main/java/com/google/android/datatransport/"
            "Transformer.java")
        self.assertIn("U apply(T input)", transformer)


class PermissionImpact(unittest.TestCase):
    def test_source_manifest_exact_plus_removals(self):
        text = read("android/app/src/main/AndroidManifest.xml")
        self.assertEqual(cp.check("injector", text), [])
        self.assertEqual(
            cp.removed_permissions(text),
            {"android.permission.INTERNET",
             "android.permission.ACCESS_NETWORK_STATE",
             "android.permission.FOREGROUND_SERVICE_DATA_SYNC",
             "android.permission.RECEIVE_BOOT_COMPLETED",
             "android.permission.WAKE_LOCK",
             "jp.origin.gesturecompanion."
             "DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION"})
        self.assertNotIn("android.permission.INTERNET",
                         cp.declared_permissions(text))

    def test_real_internet_declaration_still_fails(self):
        text = read("android/app/src/main/AndroidManifest.xml").replace(
            "</manifest>",
            '<uses-permission android:name='
            '"android.permission.INTERNET"/></manifest>')
        self.assertTrue(cp.check("injector", text))

    def test_dropping_removal_entries_fails(self):
        text = read("android/app/src/main/AndroidManifest.xml")
        text = text.replace('tools:node="remove"', 'tools:node="merge"')
        self.assertTrue(cp.check("injector", text))

    def test_merged_manifest_without_removals_passes(self):
        # Merged output contains neither the remove entries nor the
        # removed permissions; the exact allowlist still applies.
        text = read("android/app/src/main/AndroidManifest.xml")
        import re
        merged = re.sub(
            r'<uses-permission[^>]*tools:node="remove"[^>]*/>', "",
            text, flags=re.S)
        self.assertEqual(
            cp.check("injector", merged, require_removals=False), [])


class EngineWiring(unittest.TestCase):
    def test_engine_fail_closed_and_cpu(self):
        body = read(PKG + "MediaPipeHandLandmarkEngine.kt")
        for needle in ("verifyModelAsset", "MODEL_SHA256",
                       "Delegate.CPU", "RunningMode.VIDEO",
                       "REASON_ENGINE_UNAVAILABLE",
                       "bitmap.recycle()", "mpImage.close()"):
            self.assertIn(needle, body, needle)
        for needle in ("java.net", "Socket", "FileOutputStream",
                       "MediaStore", "Delegate.GPU"):
            self.assertNotIn(needle, body, needle)

    def test_move_only_unchanged(self):
        state = read(PKG + "CompanionState.kt")
        self.assertIn("const val MOVE_ONLY: Boolean = true", state)
        service = read(PKG + "CameraForegroundService.kt")
        for needle in ("dispatchGesture", ".tap(", ".drag("):
            self.assertNotIn(needle, service, needle)


if __name__ == "__main__":
    unittest.main()
