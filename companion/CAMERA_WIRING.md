# カメラ配線（手→移動のみ→緊急停止）設計メモ

2026-12-23 作業コピー実装。push・マージ・公開・実機インストールは未実施。
合格ではない。Kotlinコンパイル・実機は未検証。

## 経路

```
前面カメラ (CameraPipeline, Camera2, YUV最新フレームのみ, 約15fps間引き)
  -> HandLandmarkEngine.detect()   ※同梱済み（MODEL_BUNDLING.md参照）
  -> MoveOnlyController.feed()     ※純ロジック、出力は移動/非表示/緊急停止のみ
  -> GestureAccessibilityService.showPointer()/hidePointer()
```

- フレームはコールバック後に即 `image.close()`。保存・ログ・外部送信なし。
  注入アプリに INTERNET 権限はない（権限ゲートで完全一致を強制）。
- クリック・ドラッグ・ピンチ・送信・削除は構造的に出ない：
  1. `MoveOnlyController` の出力型にその変種が無く、dispatch への参照も無い。
  2. `GestureAccessibilityService.dispatch()` 先頭で `CompanionState.MOVE_ONLY`
     が true の間は無条件に拒否する（呼び出し元が増えても効く）。
  3. クリック等を出す `GestureStateMachine` / `AirTapDetector` /
     `TwoHandPinchPlanner` はこの経路で使わない。
- ピンチ中はポインタ凍結、拳は即非表示＋1秒保持（仮値）で緊急停止、
  両手・手消失・無効ランドマーク・時刻異常・フレーム停滞は非表示＋再隔離。
- 開始は従来どおり本人のアプリ内ボタンだけ。深いリンク `start` は自動開始しない。

## 緊急停止

配線済み（すべて disarm＋ポインタ非表示＋カメラ終了＋サービス停止に集約）：
通知の「緊急停止」アクション／アプリ内ボタン／深いリンク `stop`／
橋渡し `CMD_STOP`／画面OFF／無手60秒（仮値）／ユーザー補助 interrupt・unbind／
カメラエラー／拳1秒保持（仮値）。

声での停止は設計のみ（`EmergencyStopPolicy`）：
- 誰の声でも止まる。話者確認（Voice ID）は停止には掛けない。
  誤って止まる方向は安全側。開始・承認は本人＋画面ボタンという非対称を守る。
- 判定は日本語優先（止めて／ストップ／緊急停止／やめて等、否定形は除外）。
- 未配線の理由：マイク権限（RECORD_AUDIO）の追加が必要で、音声認識が
  ネットワーク型サービスへ音声を送る恐れを排除できていない。
  注入アプリは RECORD_AUDIO を禁止権限に明記した。
- 配線の前提条件（別承認単位）：端末内認識のみであることの実証、
  音声を保存・送信しないこと、部分結果での停止遅延、誤受付/誤拒否の測定、
  マイク使用中表示、前台サービスタイプ（microphone）追加の審査。

## モデル同梱（2026-12-23 実施、詳細は MODEL_BUNDLING.md）

MediaPipe Hand Landmarker（full、float16、v1、Apache-2.0、
7,819,105 bytes、SHA-256固定）＋ tasks-vision 1.5.0 を同梱。
公式メトリクス送信（datatransport）は除外し無送信スタンドインへ
置換、INTERNET / ACCESS_NETWORK_STATE はマニフェスト除去宣言＋
権限ゲート必須化。初期化失敗・ハッシュ不一致は fail-closed。
コンパイル（CI）・Pixel 9a 実機・オフライン実測は未検証。

## 未確認（UNVERIFIED）

- Kotlin/Gradle コンパイル（この環境に JDK/Android SDK なし）。
  Pythonミラー＋構造テストのみ実行済み。ミラー合格は Kotlin 合格ではない。
- Pixel 9a 実機：カメラ起動、前面カメラ選択、回転・鏡像、通知アクション、
  無手タイムアウト、画面OFF停止、ポインタ表示位置。
- 仮値すべて（平滑化・デッドバンド・最大ステップ・拳保持時間・fps・解像度）。
- iPad は他アプリ操作不可のため対象外。会社PCは使わない。
