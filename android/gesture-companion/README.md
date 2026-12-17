# ORIGIN gesture companion (Android prototype)

同梱裁定（2026-12-17）: 本番リポジトリ内に Android プロジェクトが無かったため、
ジェスチャー相棒アプリのソースをこのディレクトリで版管理する。Web 本番
（Vercel）には含まれない。

状態: **UNVERIFIED** — Gradle 実ビルド・マージ済みマニフェスト照合・実機確認は
未了。Gradle wrapper / settings.gradle はまだ無いため、このままではビルド
できない。次段で wrapper と設定を追加し、実ビルドを通してから配布を検討する。

権限方針（lane3 裁定）:
- 宣言権限は `POST_NOTIFICATIONS` のみ。CAMERA /
  FOREGROUND_SERVICE / FOREGROUND_SERVICE_CAMERA は除去済み。
  カメラ配線時は3権限を同一変更で戻す。
- INTERNET / SYSTEM_ALERT_WINDOW は禁止（`verifyPermissions` タスクが
  ソースマニフェストを検査する）。映像・ランドマークは端末外へ出さない。
- 前景化は armed ＋通知許可＋FGS 許可の条件付きで、SecurityException を
  捕捉する。前面パッケージ不明時は fail closed。
