"""Python mirror of EmergencyStopPolicy.kt (voice stop decision).
No speaker verification: anyone may stop. Microphone NOT wired.
"""

STOP_PHRASES = [
    "きんきゅうていし", "とめて", "とまれ", "やめて",
    "ていしして", "しゅうりょうして", "すとっぷ",
    "stop", "emergencystop",
]
NEGATIONS = [
    "とめない", "やめない", "ていししない", "しゅうりょうしない",
    "すとっぷしない", "dontstop", "donotstop",
]


def normalize(text):
    s = (text.replace("緊急停止", "きんきゅうていし")
             .replace("止めて", "とめて")
             .replace("止まれ", "とまれ")
             .replace("停止して", "ていしして")
             .replace("終了して", "しゅうりょうして"))
    out = []
    for ch in s:
        if "ァ" <= ch <= "ヶ":
            c = chr(ord(ch) - 0x60)
        elif "Ａ" <= ch <= "Ｚ":
            c = chr(ord("a") + ord(ch) - ord("Ａ"))
        elif "ａ" <= ch <= "ｚ":
            c = chr(ord("a") + ord(ch) - ord("ａ"))
        else:
            c = ch.lower()
        if c in " 　\t\n、。!！?？'’":
            continue
        out.append(c)
    return "".join(out)


def is_stop_request(transcript, speaker_verified=False):
    # speaker_verified deliberately ignored: anyone may stop.
    if not transcript or not transcript.strip():
        return False
    text = normalize(transcript)
    if not text:
        return False
    if any(n in text for n in NEGATIONS):
        return False
    return any(p in text for p in STOP_PHRASES)
