"""Python mirror of MoveOnlyController.kt + the LandmarkPipeline
features() subset it uses, so the move-only logic is executable
without a JDK. Mirror != Kotlin execution: keep constants and
transitions in sync; structural tests pin the Kotlin side.
"""
import math

PINCH_ON = 0.32
PINCH_OFF = 0.42
MIN_CONFIDENCE = 0.5
MIN_HAND_SCALE = 0.03
MAX_FRAME_GAP_MS = 250.0
DEFAULT_ACTIVE_MARGIN = 0.08

NEUTRAL_FRAMES = 3
SMOOTHING_ALPHA = 0.35
DEADBAND_PX = 2.0
MAX_STEP_PX = 120.0
FIST_EMERGENCY_STOP_MS = 1000.0
EDGE_MARGIN_PX = 24.0

WRIST, THUMB_TIP, INDEX_TIP, MIDDLE_MCP = 0, 4, 8, 9
FINGER_TIP_PIP = [(8, 6), (12, 10), (16, 14), (20, 18)]


def features(hand, screen_w, screen_h, image_w, image_h,
             mirror_x=True, active_margin=DEFAULT_ACTIVE_MARGIN):
    """hand: dict(handedness, confidence, landmarks=[(x,y,z)]*21)"""
    if hand["handedness"] not in ("Left", "Right"):
        return None
    conf = hand["confidence"]
    if not math.isfinite(conf) or conf < MIN_CONFIDENCE or conf > 1.0:
        return None
    lm = hand["landmarks"]
    if len(lm) != 21:
        return None
    for x, y, z in lm:
        if not all(math.isfinite(v) for v in (x, y, z)):
            return None
        if x < -0.25 or x > 1.25 or y < -0.25 or y > 1.25:
            return None
        if z < -1.0 or z > 1.0:
            return None
    for v in (screen_w, screen_h, image_w, image_h):
        if not math.isfinite(v) or v <= 0:
            return None
    aspect = image_w / image_h

    def dist(i, j):
        a, b = lm[i], lm[j]
        dx = (a[0] - b[0]) * aspect
        dy = a[1] - b[1]
        dz = (a[2] - b[2]) * aspect
        return math.sqrt(dx * dx + dy * dy + dz * dz)

    scale = dist(WRIST, MIDDLE_MCP)
    if scale < MIN_HAND_SCALE:
        return None
    pinch_ratio = dist(THUMB_TIP, INDEX_TIP) / scale
    fist = all(dist(tip, WRIST) < dist(pip, WRIST) * 0.95
               for tip, pip in FINGER_TIP_PIP)
    nx = (lm[THUMB_TIP][0] + lm[INDEX_TIP][0]) / 2.0
    ny = (lm[THUMB_TIP][1] + lm[INDEX_TIP][1]) / 2.0
    if mirror_x:
        nx = 1.0 - nx
    span = 1.0 - 2.0 * active_margin
    fx = min(1.0, max(0.0, (nx - active_margin) / span))
    fy = min(1.0, max(0.0, (ny - active_margin) / span))
    return {
        "pointer_x": fx * (screen_w - 1.0),
        "pointer_y": fy * (screen_h - 1.0),
        "pinch_ratio": pinch_ratio,
        "fist": fist,
        "pinching": pinch_ratio <= PINCH_ON,
        "neutral": (not fist) and pinch_ratio > PINCH_OFF,
    }


class MoveOnlyController:
    """Output tuples: ("move", x, y) | ("hide", reason) |
    ("emergency-stop", reason) | ("none",). No click/drag variant."""

    def __init__(self, screen_w, screen_h, mirror_x=True):
        self.screen_w = screen_w
        self.screen_h = screen_h
        self.mirror_x = mirror_x
        self.last_t = None
        self._reset()

    def _reset(self):
        self.quarantine = True
        self.neutral_count = 0
        self.pointer = None
        self.fist_since = None

    def poll(self, now_ms):
        if not math.isfinite(now_ms) or now_ms < 0:
            self._reset()
            return ("hide", "invalid-time")
        if self.last_t is None:
            return ("none",)
        if now_ms < self.last_t or now_ms - self.last_t > MAX_FRAME_GAP_MS:
            self._reset()
            return ("hide", "frame-stall")
        return ("none",)

    def feed(self, t_ms, hands, image_w, image_h,
             armed=False, dispatch_blocked=False):
        """Returns (output, hand_present)."""
        if not math.isfinite(t_ms) or t_ms < 0:
            self._reset()
            return ("hide", "invalid-time"), False
        if self.last_t is not None and t_ms <= self.last_t:
            self._reset()
            return ("hide", "time-regression"), False
        gap = (self.last_t is not None
               and t_ms - self.last_t > MAX_FRAME_GAP_MS)
        self.last_t = t_ms
        if not armed or dispatch_blocked:
            self._reset()
            return ("hide", "disarmed" if not armed
                    else "dispatch-blocked"), False
        if gap:
            self._reset()
        if len(hands) != 1:
            self._reset()
            return ("hide", "hand-lost" if not hands
                    else "multi-hand"), False
        f = features(hands[0], self.screen_w, self.screen_h,
                     image_w, image_h, self.mirror_x)
        if f is None:
            self._reset()
            return ("hide", "invalid-hand"), False
        if f["fist"]:
            if self.fist_since is None:
                self.fist_since = t_ms
                self.quarantine = True
                self.neutral_count = 0
                self.pointer = None
                return ("hide", "fist"), True
            if t_ms - self.fist_since >= FIST_EMERGENCY_STOP_MS:
                self._reset()
                return ("emergency-stop", "fist-hold"), True
            return ("none",), True
        self.fist_since = None
        if f["pinching"]:
            self.quarantine = True
            self.neutral_count = 0
            return ("none",), True
        if not f["neutral"]:
            self.quarantine = True
            self.neutral_count = 0
            return ("hide", "not-neutral"), True
        if self.quarantine:
            self.neutral_count += 1
            if self.neutral_count < NEUTRAL_FRAMES:
                return ("none",), True
            self.quarantine = False
            self.neutral_count = 0
        tx = min(max(f["pointer_x"], EDGE_MARGIN_PX),
                 self.screen_w - EDGE_MARGIN_PX)
        ty = min(max(f["pointer_y"], EDGE_MARGIN_PX),
                 self.screen_h - EDGE_MARGIN_PX)
        if self.pointer is None:
            self.pointer = (tx, ty)
            return ("move", tx, ty), True
        dx = (tx - self.pointer[0]) * SMOOTHING_ALPHA
        dy = (ty - self.pointer[1]) * SMOOTHING_ALPHA
        step = math.hypot(dx, dy)
        if step < DEADBAND_PX:
            return ("none",), True
        if step > MAX_STEP_PX:
            dx *= MAX_STEP_PX / step
            dy *= MAX_STEP_PX / step
        self.pointer = (self.pointer[0] + dx, self.pointer[1] + dy)
        return ("move", self.pointer[0], self.pointer[1]), True
