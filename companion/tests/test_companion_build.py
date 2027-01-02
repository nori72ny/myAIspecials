"""Synthetic tests for the 2-app build prep. Run:
python3 -m unittest discover -s tests -v   (from this directory)
No Gradle/Android SDK needed; Gradle-side tasks are UNVERIFIED until
they actually run in CI / Android Studio.
"""
import os
import re
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, ROOT)
import check_permissions as cp  # noqa: E402


def read(rel):
    with open(os.path.join(ROOT, rel)) as f:
        return f.read()


INJECTOR_MANIFEST = "android/app/src/main/AndroidManifest.xml"
BRIDGE_MANIFEST = "android/bridge/src/main/AndroidManifest.xml"


class PermissionGate(unittest.TestCase):
    def test_source_manifests_pass(self):
        self.assertEqual(cp.check("injector", read(INJECTOR_MANIFEST)), [])
        self.assertEqual(cp.check("bridge", read(BRIDGE_MANIFEST)), [])

    def test_a1_comment_mention_does_not_fail(self):
        # Regression for A1: the old Gradle substring search failed on
        # this very comment. Comment-stripping must keep it passing.
        text = read(INJECTOR_MANIFEST)
        self.assertIn("NO android.permission.INTERNET", text)
        self.assertEqual(cp.check("injector", text), [])

    def test_injector_internet_injection_fails(self):
        text = read(INJECTOR_MANIFEST).replace(
            "</manifest>",
            '<uses-permission android:name="android.permission.INTERNET"/>'
            "</manifest>")
        self.assertTrue(cp.check("injector", text))

    def test_injector_sdk23_internet_injection_fails(self):
        text = read(INJECTOR_MANIFEST).replace(
            "</manifest>",
            '<uses-permission-sdk-23 '
            'android:name="android.permission.INTERNET"/></manifest>')
        self.assertTrue(cp.check("injector", text))

    def test_bridge_camera_injection_fails(self):
        text = read(BRIDGE_MANIFEST).replace(
            "</manifest>",
            '<uses-permission android:name="android.permission.CAMERA"/>'
            "</manifest>")
        self.assertTrue(cp.check("bridge", text))

    def test_bridge_accessibility_injection_fails(self):
        text = read(BRIDGE_MANIFEST).replace(
            "</application>",
            '<service android:name=".Evil" '
            'android:permission="android.permission.'
            'BIND_ACCESSIBILITY_SERVICE"/></application>')
        self.assertTrue(cp.check("bridge", text))

    def test_merged_manifest_simulation(self):
        # L2 simulation: a dependency smuggling INTERNET into the merged
        # injector manifest must fail the same check.
        merged = read(INJECTOR_MANIFEST).replace(
            "</manifest>",
            '<uses-permission android:name="android.permission.INTERNET"/>'
            "</manifest>")
        self.assertTrue(cp.check("injector", merged))
        self.assertEqual(cp.check("bridge", read(BRIDGE_MANIFEST)), [])


class GradleParity(unittest.TestCase):
    def gradle_allowlist(self, rel):
        text = read(rel)
        m = re.search(r"val allowedPermissions = setOf\((.*?)\)", text, re.S)
        return set(re.findall(r'"([^"]+)"', m.group(1)))

    def test_gradle_allowlists_match_python(self):
        self.assertEqual(
            self.gradle_allowlist("android/app/build.gradle.kts"),
            cp.PROFILES["injector"]["allowed"])
        self.assertEqual(
            self.gradle_allowlist("android/bridge/build.gradle.kts"),
            cp.PROFILES["bridge"]["allowed"])

    def test_gradle_gate_strips_comments_and_checks_merged(self):
        for rel in ("android/app/build.gradle.kts",
                    "android/bridge/build.gradle.kts"):
            text = read(rel)
            self.assertIn("DOT_MATCHES_ALL", text, rel)       # A1 fix
            self.assertIn("verifyMergedPermissions", text, rel)  # A3
            self.assertIn("fail closed", text, rel)


class ProtocolParity(unittest.TestCase):
    def test_protocol_constants_equal(self):
        def norm(rel):
            out = {}
            for name, s, n in re.findall(
                    r'const val (\w+) = (?:"([^"]*)"|(\d+))', read(rel)):
                out[name] = s if s else n
            return out
        self.assertEqual(norm(
            "android/app/src/main/java/jp/origin/gesturecompanion/"
            "BridgeProtocol.kt"), norm(
            "android/bridge/src/main/java/jp/origin/jarvisbridge/"
            "BridgeProtocol.kt"))

    def test_only_three_commands(self):
        text = read("android/app/src/main/java/jp/origin/"
                    "gesturecompanion/BridgeProtocol.kt")
        cmds = re.findall(r'const val CMD_\w+ = "([^"]+)"', text)
        self.assertEqual(sorted(cmds), ["start", "status", "stop"])


class NoNetworkCode(unittest.TestCase):
    def kotlin_sources(self, rel_dir):
        out = []
        for dirpath, _, files in os.walk(os.path.join(ROOT, rel_dir)):
            for f in files:
                if f.endswith(".kt"):
                    out.append(os.path.join(dirpath, f))
        return out

    def test_injector_has_no_network_api(self):
        for path in self.kotlin_sources("android/app/src/main/java"):
            text = open(path).read()
            for needle in ("java.net", "Socket", "HttpURLConnection",
                           "OkHttp", "URLConnection"):
                self.assertNotIn(needle, text, f"{path}: {needle}")

    def test_bridge_link_is_fail_closed_no_socket_yet(self):
        for path in self.kotlin_sources("android/bridge/src/main/java"):
            text = open(path).read()
            for needle in ("java.net", "Socket(", "HttpURLConnection",
                           "OkHttp"):
                self.assertNotIn(needle, text, f"{path}: {needle}")
        self.assertIn("NOT_WIRED", read(
            "android/bridge/src/main/java/jp/origin/jarvisbridge/"
            "OriginLink.kt"))


class ManifestHardening(unittest.TestCase):
    def test_allow_backup_and_cleartext_off_both(self):
        for rel in (INJECTOR_MANIFEST, BRIDGE_MANIFEST):
            text = cp.strip_comments(read(rel))
            self.assertIn('android:allowBackup="false"', text, rel)
            self.assertIn('android:usesCleartextTraffic="false"', text, rel)
            self.assertIn('android:icon="@mipmap/ic_launcher"', text, rel)


if __name__ == "__main__":
    unittest.main()
