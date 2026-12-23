package jp.origin.gesturecompanion

/**
 * Danger gate (OpenUltron incorporation spec 2026-12-23, slice 1).
 *
 * Pure policy, no Android imports. Decides whether acting on a UI
 * element requires explicit on-screen approval before dispatch.
 * Japanese labels are primary (the audited OpenUltron gate was
 * English-only, so Japanese 削除/送信 buttons passed through);
 * English is kept as a supplement. Classification is layered:
 * action kind first (kind alone can force approval), then label
 * words. Password fields are always blocked, never approved.
 *
 * NOTE: the current gesture companion does not read screen content,
 * so it cannot supply labels yet. This gate is the policy that the
 * label-reading Pilot path must call before any dispatch; until that
 * wiring exists, important screens still require disarm + finger.
 */
object DangerGate {

    enum class ActionKind {
        TAP, OPEN_APP, INPUT_TEXT,
        SEND, DELETE, PURCHASE, PERMISSION_CHANGE,
        INSTALL, RESET, OVERWRITE, EXTERNAL_SEND,
    }

    enum class Decision { SAFE, REQUIRES_APPROVAL, BLOCKED }

    /** Kinds that always require approval regardless of label. */
    val ALWAYS_APPROVAL_KINDS = setOf(
        ActionKind.SEND, ActionKind.DELETE, ActionKind.PURCHASE,
        ActionKind.PERMISSION_CHANGE, ActionKind.INSTALL,
        ActionKind.RESET, ActionKind.OVERWRITE, ActionKind.EXTERNAL_SEND,
    )

    val DANGER_WORDS_JA = listOf(
        "削除", "送信", "購入", "許可", "初期化", "上書き",
        "インストール", "アンインストール", "支払い", "決済", "注文",
        "登録する", "申し込む", "契約", "解約", "退会", "リセット",
        "フォーマット", "消去", "破棄", "承認する", "同意する",
        "共有する", "公開する", "投稿する", "送金", "振込",
    )

    val DANGER_WORDS_EN = listOf(
        "delete", "send", "buy", "purchase", "allow", "install",
        "uninstall", "pay", "checkout", "order", "reset", "erase",
        "format", "overwrite", "approve", "agree", "share",
        "publish", "post", "transfer", "confirm payment",
    )

    /** Normalize: lowercase, strip spaces (incl. full-width), unify width. */
    fun normalize(label: String): String {
        val sb = StringBuilder()
        for (ch in label) {
            val c = when {
                ch in 'Ａ'..'Ｚ' -> 'A' + (ch - 'Ａ')
                ch in 'ａ'..'ｚ' -> 'a' + (ch - 'ａ')
                ch in '０'..'９' -> '0' + (ch - '０')
                else -> ch
            }
            if (c == ' ' || c == '　' || c == '\t' || c == '\n') continue
            sb.append(c.lowercaseChar())
        }
        return sb.toString()
    }

    fun classify(
        label: String?,
        kind: ActionKind = ActionKind.TAP,
        isPasswordField: Boolean = false,
    ): Decision {
        if (isPasswordField) return Decision.BLOCKED
        if (kind in ALWAYS_APPROVAL_KINDS) return Decision.REQUIRES_APPROVAL
        val text = normalize(label ?: return Decision.REQUIRES_APPROVAL)
        if (text.isEmpty()) return Decision.REQUIRES_APPROVAL
        val hit = DANGER_WORDS_JA.any { text.contains(normalize(it)) } ||
            DANGER_WORDS_EN.any { text.contains(normalize(it)) }
        return if (hit) Decision.REQUIRES_APPROVAL else Decision.SAFE
    }
}
