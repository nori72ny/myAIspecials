package jp.origin.gesturecompanion

/**
 * Emergency-stop policy (camera wiring slice, 2026-12-23).
 * Pure logic, no Android imports.
 *
 * Asymmetry by design (shared companion platform design 2026-12-21):
 * starting / approving requires the owner plus an on-screen tap, but
 * STOPPING must work for anyone. A voice stop therefore performs NO
 * speaker verification (no Voice ID check): a false accept only stops
 * the session, which is the safe direction. The phrase decision below
 * is ready to consume transcripts, but NO microphone is wired in this
 * slice: the injector declares no RECORD_AUDIO permission, and a
 * speech recognizer that might send audio to a network service must
 * never be attached. Wiring a microphone is a separate approval unit
 * (permission addition + on-device-only proof + false accept/reject
 * measurement); see CAMERA_WIRING.md.
 *
 * Wired stop sources in this slice: notification action, in-app
 * button, deep-link "stop", bridge CMD_STOP, screen off, idle
 * timeout, accessibility interrupt/unbind, camera error, fist hold.
 */
enum class EmergencyStopSource {
    NOTIFICATION_ACTION,
    IN_APP_BUTTON,
    DEEP_LINK,
    BRIDGE_COMMAND,
    SCREEN_OFF,
    IDLE_TIMEOUT,
    ACCESSIBILITY_INTERRUPT,
    CAMERA_ERROR,
    FIST_HOLD,
    VOICE_ANY_SPEAKER, // designed, NOT wired (no microphone permission)
}

object EmergencyStopPolicy {

    /** Japanese first; English supplement. Normalized form. */
    val STOP_PHRASES = listOf(
        "きんきゅうていし", // 緊急停止
        "とめて",           // 止めて
        "とまれ",           // 止まれ
        "やめて",           // やめて
        "ていしして",       // 停止して
        "しゅうりょうして", // 終了して
        "すとっぷ",         // ストップ
        "stop",
        "emergencystop",
    )

    /** Negations that cancel a stop phrase ("止めないで" etc.). */
    val NEGATIONS = listOf(
        "とめない", "やめない", "ていししない", "しゅうりょうしない",
        "すとっぷしない", "dontstop", "donotstop",
    )

    /**
     * Normalize a transcript for matching: lowercase, strip spaces and
     * punctuation, katakana -> hiragana, and map the common kanji
     * stop words to their readings so recognizer output in either
     * script matches.
     */
    fun normalize(text: String): String {
        var s = text
            .replace("緊急停止", "きんきゅうていし")
            .replace("止めて", "とめて")
            .replace("止まれ", "とまれ")
            .replace("停止して", "ていしして")
            .replace("終了して", "しゅうりょうして")
        val sb = StringBuilder()
        for (ch in s) {
            val c = when {
                ch in 'ァ'..'ヶ' -> ch - 0x60 // katakana -> hiragana
                ch in 'Ａ'..'Ｚ' -> 'a' + (ch - 'Ａ')
                ch in 'ａ'..'ｚ' -> 'a' + (ch - 'ａ')
                else -> ch.lowercaseChar()
            }
            if (c == ' ' || c == '　' || c == '\t' || c == '\n' ||
                c == '、' || c == '。' || c == '!' || c == '！' ||
                c == '?' || c == '？' || c == '\'' || c == '’'
            ) {
                continue
            }
            sb.append(c)
        }
        s = sb.toString()
        return s
    }

    /**
     * True when [transcript] asks to stop. [speakerVerified] is
     * accepted only so callers cannot accidentally gate stopping on
     * identity: it is deliberately ignored.
     */
    fun isStopRequest(
        transcript: String?,
        @Suppress("UNUSED_PARAMETER") speakerVerified: Boolean = false,
    ): Boolean {
        if (transcript.isNullOrBlank()) return false
        val text = normalize(transcript)
        if (text.isEmpty()) return false
        if (NEGATIONS.any { text.contains(it) }) return false
        return STOP_PHRASES.any { text.contains(it) }
    }
}
