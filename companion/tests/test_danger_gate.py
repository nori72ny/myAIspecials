import re
import unittest
from pathlib import Path

from danger_gate import (
    ActionKind, Decision, DANGER_WORDS_EN, DANGER_WORDS_JA, classify,
)

KT = (Path(__file__).resolve().parent.parent
      / "android/app/src/main/java/jp/origin/gesturecompanion/DangerGate.kt")


class DangerGateTest(unittest.TestCase):
    def test_japanese_danger_labels_require_approval(self):
        for label in ["削除", "送信する", "購入手続きへ", "許可", "初期化",
                      "上書き保存", "インストール", "支払い", "解約する",
                      "この内容で投稿する", "送金", "全て消去"]:
            self.assertEqual(classify(label), Decision.REQUIRES_APPROVAL, label)

    def test_english_danger_labels_require_approval(self):
        for label in ["Delete", "Send", "Buy now", "Allow", "Install",
                      "Pay", "Reset all", "Confirm payment"]:
            self.assertEqual(classify(label), Decision.REQUIRES_APPROVAL, label)

    def test_normalization_variants(self):
        for label in ["削 除", "　送信　", "ＤＥＬＥＴＥ", "Ｓｅｎｄ"]:
            self.assertEqual(classify(label), Decision.REQUIRES_APPROVAL, label)

    def test_safe_labels(self):
        for label in ["戻る", "次へ", "設定", "検索", "電卓", "Back", "Next"]:
            self.assertEqual(classify(label), Decision.SAFE, label)

    def test_kind_forces_approval_regardless_of_label(self):
        for kind in [ActionKind.SEND, ActionKind.DELETE, ActionKind.PURCHASE,
                     ActionKind.PERMISSION_CHANGE, ActionKind.INSTALL,
                     ActionKind.RESET, ActionKind.OVERWRITE,
                     ActionKind.EXTERNAL_SEND]:
            self.assertEqual(classify("次へ", kind),
                             Decision.REQUIRES_APPROVAL, kind)

    def test_password_field_always_blocked(self):
        self.assertEqual(classify("次へ", is_password_field=True),
                         Decision.BLOCKED)
        self.assertEqual(classify("削除", is_password_field=True),
                         Decision.BLOCKED)

    def test_unknown_label_fails_closed(self):
        self.assertEqual(classify(None), Decision.REQUIRES_APPROVAL)
        self.assertEqual(classify(""), Decision.REQUIRES_APPROVAL)
        self.assertEqual(classify("　"), Decision.REQUIRES_APPROVAL)

    def test_kotlin_parity_word_lists(self):
        src = KT.read_text(encoding="utf-8")
        for name, words in [("DANGER_WORDS_JA", DANGER_WORDS_JA),
                            ("DANGER_WORDS_EN", DANGER_WORDS_EN)]:
            block = re.search(name + r" = listOf\((.*?)\)", src, re.S).group(1)
            kt_words = re.findall(r'"([^"]+)"', block)
            self.assertEqual(kt_words, words, name)


if __name__ == "__main__":
    unittest.main()
