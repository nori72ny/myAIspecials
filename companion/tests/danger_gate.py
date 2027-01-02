"""Python mirror of DangerGate.kt (parity-tested). Pure policy."""
from enum import Enum


class ActionKind(Enum):
    TAP = "TAP"
    OPEN_APP = "OPEN_APP"
    INPUT_TEXT = "INPUT_TEXT"
    SEND = "SEND"
    DELETE = "DELETE"
    PURCHASE = "PURCHASE"
    PERMISSION_CHANGE = "PERMISSION_CHANGE"
    INSTALL = "INSTALL"
    RESET = "RESET"
    OVERWRITE = "OVERWRITE"
    EXTERNAL_SEND = "EXTERNAL_SEND"


class Decision(Enum):
    SAFE = "SAFE"
    REQUIRES_APPROVAL = "REQUIRES_APPROVAL"
    BLOCKED = "BLOCKED"


ALWAYS_APPROVAL_KINDS = {
    ActionKind.SEND, ActionKind.DELETE, ActionKind.PURCHASE,
    ActionKind.PERMISSION_CHANGE, ActionKind.INSTALL,
    ActionKind.RESET, ActionKind.OVERWRITE, ActionKind.EXTERNAL_SEND,
}

DANGER_WORDS_JA = [
    "削除", "送信", "購入", "許可", "初期化", "上書き",
    "インストール", "アンインストール", "支払い", "決済", "注文",
    "登録する", "申し込む", "契約", "解約", "退会", "リセット",
    "フォーマット", "消去", "破棄", "承認する", "同意する",
    "共有する", "公開する", "投稿する", "送金", "振込",
]

DANGER_WORDS_EN = [
    "delete", "send", "buy", "purchase", "allow", "install",
    "uninstall", "pay", "checkout", "order", "reset", "erase",
    "format", "overwrite", "approve", "agree", "share",
    "publish", "post", "transfer", "confirm payment",
]


def normalize(label: str) -> str:
    out = []
    for ch in label:
        if "Ａ" <= ch <= "Ｚ":
            ch = chr(ord("A") + ord(ch) - ord("Ａ"))
        elif "ａ" <= ch <= "ｚ":
            ch = chr(ord("a") + ord(ch) - ord("ａ"))
        elif "０" <= ch <= "９":
            ch = chr(ord("0") + ord(ch) - ord("０"))
        if ch in (" ", "　", "\t", "\n"):
            continue
        out.append(ch.lower())
    return "".join(out)


def classify(label, kind=ActionKind.TAP, is_password_field=False):
    if is_password_field:
        return Decision.BLOCKED
    if kind in ALWAYS_APPROVAL_KINDS:
        return Decision.REQUIRES_APPROVAL
    if label is None:
        return Decision.REQUIRES_APPROVAL
    text = normalize(label)
    if not text:
        return Decision.REQUIRES_APPROVAL
    hit = any(normalize(w) in text for w in DANGER_WORDS_JA) or \
        any(normalize(w) in text for w in DANGER_WORDS_EN)
    return Decision.REQUIRES_APPROVAL if hit else Decision.SAFE
