"""Permission gate for the 2-app companion (案A), runnable without
Gradle/Android SDK. Mirrors the Gradle verifyPermissions /
verifyMergedPermissions tasks (same comment-stripping, same exact
allowlist) so L1 (source) and L2 (merged) can be checked anywhere.

Profiles:
  injector  jp.origin.gesturecompanion  - NO INTERNET, ever.
  bridge    jp.origin.jarvisbridge      - INTERNET + signature command
                                          permission only; no camera /
                                          accessibility / overlay / mic.

Usage:
  python3 check_permissions.py                 # both source manifests
  python3 check_permissions.py --merged-injector PATH --merged-bridge PATH
Exit 1 on any mismatch (fail closed).
"""
import argparse
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))

PROFILES = {
    "injector": {
        "manifest": "android/app/src/main/AndroidManifest.xml",
        "allowed": {
            "android.permission.CAMERA",
            "android.permission.FOREGROUND_SERVICE",
            "android.permission.FOREGROUND_SERVICE_CAMERA",
            "android.permission.POST_NOTIFICATIONS",
        },
        "required_removals": {
            "android.permission.INTERNET",
            "android.permission.ACCESS_NETWORK_STATE",
            "android.permission.FOREGROUND_SERVICE_DATA_SYNC",
            # Transitive WorkManager/AndroidX permissions; unused here.
            "android.permission.RECEIVE_BOOT_COMPLETED",
            "android.permission.WAKE_LOCK",
            "jp.origin.gesturecompanion.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION",
        },
        "forbidden": {
            "android.permission.INTERNET",
            "android.permission.ACCESS_NETWORK_STATE",
            "android.permission.FOREGROUND_SERVICE_DATA_SYNC",
            "android.permission.SYSTEM_ALERT_WINDOW",
            # Voice emergency stop is designed but NOT wired; adding a
            # microphone is a separate approval (see CAMERA_WIRING.md).
            "android.permission.RECORD_AUDIO",
            "android.permission.RECEIVE_BOOT_COMPLETED",
            "android.permission.WAKE_LOCK",
            "jp.origin.gesturecompanion.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION",
        },
    },
    "bridge": {
        "manifest": "android/bridge/src/main/AndroidManifest.xml",
        "allowed": {
            "android.permission.INTERNET",
            "jp.origin.gesturecompanion.permission.COMMAND",
        },
        "forbidden": {
            "android.permission.CAMERA",
            "android.permission.SYSTEM_ALERT_WINDOW",
            "android.permission.BIND_ACCESSIBILITY_SERVICE",
            "android.permission.FOREGROUND_SERVICE",
            "android.permission.FOREGROUND_SERVICE_CAMERA",
            "android.permission.POST_NOTIFICATIONS",
            "android.permission.RECORD_AUDIO",
        },
    },
}


def strip_comments(text):
    return re.sub(r"<!--.*?-->", "", text, flags=re.S)


def _permission_entries(manifest_text):
    """(declared, removed) permission name sets.

    tools:node="remove" entries strip library permissions at manifest
    merge time; they are not declarations. The injector source
    manifest is REQUIRED to carry removals for the network
    permissions (defence against future dependency merges).
    """
    text = strip_comments(manifest_text)
    declared, removed = set(), set()
    for tag in re.findall(r'<uses-permission(?:-sdk-23)?\b[^>]*>', text):
        m = re.search(r'android:name="([^"]+)"', tag)
        if not m:
            continue
        if 'tools:node="remove"' in tag:
            removed.add(m.group(1))
        else:
            declared.add(m.group(1))
    return declared, removed


def declared_permissions(manifest_text):
    return _permission_entries(manifest_text)[0]


def removed_permissions(manifest_text):
    return _permission_entries(manifest_text)[1]


def check(profile, manifest_text, require_removals=True):
    spec = PROFILES[profile]
    declared = declared_permissions(manifest_text)
    problems = []
    for perm in sorted(declared & spec["forbidden"]):
        problems.append(f"{profile}: forbidden permission declared: {perm}")
    if declared != spec["allowed"]:
        problems.append(
            f"{profile}: declared {sorted(declared)} "
            f"!= allowed {sorted(spec['allowed'])}")
    # Source manifests only: merged output drops the remove entries,
    # and check() is also used for merged manifests, so the caller
    # passes require_removals=False there via check_merged().
    if require_removals and spec.get("required_removals"):
        missing = spec["required_removals"] - removed_permissions(
            manifest_text)
        if missing:
            problems.append(
                f"{profile}: missing tools:node=remove for "
                f"{sorted(missing)}")
    # Structural separation beyond permissions:
    body = strip_comments(manifest_text)
    if profile == "bridge":
        if ("AccessibilityService" in body
                or "BIND_ACCESSIBILITY_SERVICE" in body
                or "accessibilityservice" in body.lower()):
            problems.append("bridge: accessibility service declared")
        if "foregroundServiceType" in body:
            problems.append("bridge: foreground service declared")
    if profile == "injector":
        if 'android:protectionLevel="signature"' not in body:
            problems.append("injector: signature command permission missing")
        if "BridgeCommandActivity" not in body:
            problems.append("injector: BridgeCommandActivity missing")
    return problems


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--merged-injector")
    ap.add_argument("--merged-bridge")
    args = ap.parse_args(argv)
    problems = []
    for profile, spec in PROFILES.items():
        path = os.path.join(HERE, spec["manifest"])
        problems += check(profile, open(path).read())
        merged = getattr(args, f"merged_{profile}")
        if merged:
            problems += [f"merged {p}" for p in
                         check(profile, open(merged).read(),
                               require_removals=False)]
    if problems:
        for p in problems:
            print(f"FAIL: {p}")
        return 1
    print("OK: injector permissions exactly "
          f"{sorted(PROFILES['injector']['allowed'])} (no INTERNET)")
    print("OK: bridge permissions exactly "
          f"{sorted(PROFILES['bridge']['allowed'])} "
          "(no camera/accessibility/overlay/mic)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
