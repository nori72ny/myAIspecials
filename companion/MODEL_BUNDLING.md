# 手ランドマークモデル＋ランタイム同梱 監査・実装メモ

2026-12-23 作業コピー実装。push・マージ・公開・実機インストールは未実施。
**合格ではない。** Kotlinコンパイル（CI）と Pixel 9a 実機は未検証。
費用$0。個人情報の外部送信・学習利用なし。会社PC不使用、iPad対象外。

## 結論

無料・ライセンス確認可能な候補が成立したため、同梱を作業コピーで実装した。
ただし MediaPipe Tasks は公式にメトリクスを Google へ送るため、
**送信トランスポートを除外＋無送信スタンドイン置換＋権限除去宣言＋
権限ゲート強化**を一体で行い、既定で外部送信しない形にした。
この判断（スタンドイン方式）の承認が、push前の要確認点である。

## モデル（実物確認済み）

- `hand_landmarker.task`（MediaPipe Hand Landmarker full、float16、版1）
- 公式入手元: `https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task`
- 実サイズ 7,819,105 bytes、SHA-256
  `fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1`
  （公式URLから取得して実測。第三者記録とも一致）
- 中身: `hand_detector.tflite`（2,339,878）＋
  `hand_landmarks_detector.tflite`（5,478,949）
- ライセンス: Apache License 2.0（公式モデルカード
  "Model Card Hand Tracking (Lite/Full) with Fairness" Oct 2021 に
  LICENSED UNDER Apache License, Version 2.0 と明記）。
  ライセンス全文と NOTICE を `assets/licenses/` に同梱。
- 起動時にアセットの SHA-256＋サイズを検証し、不一致なら
  エンジン無効（fail-closed、ポインタ不動→無手タイムアウトで停止）。

## ランタイム（実物監査済み）

- `com.google.mediapipe:tasks-vision:1.5.0`（2026-12-18公開の最新を
  正確に固定。`latest.release` は使わない）。POMライセンス Apache-2.0。
- 推移依存: tasks-core 1.5.0、LiteRT 2.4.2、LiteRT-GPU 2.4.2、
  Guava 27.0.1-android、Flogger 0.6、protobuf-javalite 4.26.1、
  AndroidX annotation 1.1.0（いずれも Apache-2.0）。
  litertlm は optional のため入らない。
- tasks-vision / tasks-core / LiteRT / LiteRT-GPU の各AAR
  マニフェストに権限宣言なし（実物確認。minSdk 28/24、現行29で可）。
- `android.useAndroidX=true` へ変更（annotation jar のため。権限影響なし）。

## telemetry（最重要の発見と対策）

- 公式 MediaPipe Tasks Privacy Notice: 入力（画像等）は端末内処理で
  Google へ送らないが、**APIの性能・利用メトリクスは Google へ送る**。
- 実物監査: tasks-core 1.5.0 で datatransport を参照するのは
  `RemoteLoggingClient` 1クラスのみ（定数プール解析で確定）。
  参照面は Encoding.of / Event.ofData / Transport.send /
  TransportFactory.getTransport / TransportRuntime.initialize・
  getInstance・newFactory / CCTDestination.INSTANCE /
  Transformer の SAM `apply` のみ。
- datatransport のAAR実物: transport-backend-cct が INTERNET＋
  ACCESS_NETWORK_STATE、transport-runtime が ACCESS_NETWORK_STATE
  ＋ジョブ系コンポーネントを宣言する。そのまま入れると権限ゲート
  （完全一致4権限）が落ちるし、メトリクス送信経路が入る。
- 対策（3重）:
  1. Gradle で datatransport 3モジュールを全て exclude。
  2. 同名の無送信スタンドイン（`com.google.android.datatransport.*`）
     を自前実装。イベントは数えて捨てるだけ。保存・ログ・送信なし、
     ペイロードも保持しない。将来版が参照面を広げたらリンク失敗で
     大きく落ちる（無言で送信経路が復活しない）。
  3. マニフェストに INTERNET / ACCESS_NETWORK_STATE の
     `tools:node="remove"` を宣言し、権限ゲート（Python＋Gradle両方）
     が「除去宣言の存在」を必須化。実宣言が入れば従来どおり落ちる。
- 残る注意: スタンドイン方式は公式サポート外の置換である。
  実機で初期化・検出が通ること（リンク成立）の実証が必須。
  通らなければ同梱を戻す（fail-closed のまま）。

## サイズ影響（推定、APK実測はCI後）

- モデル 7.82MB ＋ arm64 ネイティブ約22.1MB
  （libmediapipe_tasks_jni 12.75MB、libLiteRt 5.94MB、
  libLiteRtClGlAccelerator 3.42MB）＋ jar/dex 数MB。
  APK増分はおおむね +28MB 前後（圧縮次第、未実測）。
- ABIは arm64-v8a のみに固定（Pixel 9a 前提。全ABIだと
  ネイティブだけで約55MB増）。x86_64エミュレータでは動かない。
- LiteRT-GPU 除外は未実施（ネイティブ参照の実証が無いため安全側）。
  CPUデリゲート明示。実機で遅延・発熱を見てから再判断。

## 実装

- `MediaPipeHandLandmarkEngine`: VIDEOモード同期検出、最大2手、
  信頼度0.5（仮値）、回転は ImageProcessingOptions へ渡す。
  YUV_420_888→Bitmap変換は自前（stride対応、即recycle）。
  結果の不整合（21点以外・左右ラベル欠落・件数不一致）は
  0手扱い（fail-closed）。下流の MoveOnlyController /
  LandmarkPipeline 検証は不変。移動のみ・緊急停止も不変。
- 声停止は未配線のまま（RECORD_AUDIO禁止も不変）。
- 画面・通知文言を「同梱済み・端末内処理・実機未検証」へ更新。

## テスト

- `python3 -m unittest discover -s tests`: 既存40件（モデル関連を
  同梱前提へ更新）＋新規 `test_model_bundling.py` 12件。
  アセットのハッシュ/サイズ/中身、ライセンス同梱、依存固定と
  exclude、スタンドインの無送信性、権限除去宣言とゲートの
  陽性/陰性、fail-closed配線を固定。
- `python3 check_permissions.py`: 合格（注入4権限・INTERNETなし）。

## 未確認（UNVERIFIED）

- Kotlin/Gradle コンパイル（この環境に JDK/Android SDK なし）。
  CI（companion-android-2app 手動起動）での実証が必要。
  特に: スタンドインのリンク、useAndroidX変更、AARメタデータと
  compileSdk 35 / AGP 8.5.2 の相性、merged manifest の実権限。
- Pixel 9a 実機: 検出精度・左右/鏡像・回転、遅延、fps、発熱、
  電池、照明、誤検出時の挙動（最悪でもポインタ非表示）。
- オフライン実証: 機内モード動作＋通信ゼロの実測
  （権限が無いため構造的には送れないが、実測は別）。
- APK実サイズ増分。

## 次に承認が要る単位

1. スタンドイン方式（datatransport除外＋無送信置換）の是非確認。
2. 作業コピーの push＋PR作成（CIでコンパイル・merged manifest実証）。
3. Pixel 9a 実機確認（APKインストールと測定）。
4. 声での緊急停止の配線（別単位、未着手）。

## 追記（2026-12-23 独立検証による訂正・追加）

- litert-api 2.4.2（litert の推移依存）のAARマニフェストは
  FOREGROUND_SERVICE_DATA_SYNC（許可リスト外）を宣言する。
  「LiteRT系AARに権限宣言なし」は litert / litert-gpu のみで、
  litert-api を見落としていた。統合後マニフェストで権限ゲートが
  落ちる見込みのため、同権限の tools:node="remove" 追加と
  ゲート必須除去リストへの追加が push 前に必要。
- libmediapipe_tasks_jni.so 内にネイティブ Clearcut ロギングと
  送信先 https://play.googleapis.com/log が含まれる。Android経路で
  呼ばれるかは未検証。INTERNET 権限が無い限り送信は物理的に遮断される。
- 詳細と出典は同フォルダ上位の REPORT.md（統合版）が正。
