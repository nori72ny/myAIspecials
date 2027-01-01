# S2 能力台帳（公開側マスク形・隔離・読み取りのみ・未配線）

作成：2026-12-30。オーナー決定（2026-12-30）により、ORIGIN（public）
側の台帳はマスク形とし、実データは SOLA（private）側のみに置く。
分離の正本は `../DATA_SEPARATION.md`。

## 状態（重要）
- 本フォルダは**隔離準備のみ**。push・マージ・公開・外部送信・設定
  変更は行っていない。費用$0、依存パッケージなし（Node標準のみ、
  通信なし）。
- ここでのテスト合格はTEST-COVERED（隔離）であり、本番進捗・外部
  合格ではない。**外部合格は0件、全軸9.0以上のレコードは0件、
  合格ではない。**

## 内容
- `data/capability-ledger.json` — マスク台帳（23レコード。ORIGIN
  11件・SOLA 8件・shared 4件。証拠段階：UNVERIFIED 8／CODE-PROVEN
  0／TEST-COVERED 2／EXECUTED 7／PRODUCTION-VERIFIED 6／
  INDEPENDENTLY-PASSED 0）。構造・件数・段階・分子／分母・測定値・
  passed は実データ台帳と同一で、接続方法・運用状態・証跡期限・
  経路構成・出典詳細のみ除去／一般化した。`expiresAt` は持たず、実データで期限を持つ2件には
  `expiresAtRedacted: true` 標識を付与済み（D-02、v8統合。鮮度は
  fresh 21/23・unknown 2で、unknownをfreshと表示しない）。
- `data/ledger-pin.json` — データ側pin（digest等。期限値は持たない。
  外部アンカーではない）。
- `src/ledger.mjs` — 読み込み・台帳検証・集計・鮮度判定・
  スナップショット変換・シャドウ判定10件。コードは private 側と同一。
- `src/validate-ledger.mjs` — CLI（検証結果・内訳・鮮度・シャドウ）。
  D5（Claude v7）：鮮度は台帳固定の`asOf`でなく実行時刻で判定し、
  30日窓を過ぎた台帳はCLIが失敗する。`freshnessReport`の既定も
  実時刻で、at-asOf表示は明示指定時のみ。D4（Perplexity v7、
  統合）：`expiresAtRedacted: true`のレコードは鮮度unknown
  （`fresh: null`＋`expiryStatus: 'redacted-private'`）でfreshに
  数えず、CLIはunknown件数を分けて表示する。ただし年齢で証明
  できる陳腐化は`fresh: false`のまま失敗する。分母はasOf時点値
  である旨もCLIが常時表示する（Perplexity D5）。v8統合：CLIは
  pin digestを必ず照合し（M3、ピン欠落はfail closed）、評価時刻は
  `--now=<ISO>` で再現可能、鮮度切れのみはexit 2・検証欠陥は
  exit 1（D-07）。位置引数（台帳・ピンのパス）と `--now` は
  順序を問わず併用できる。
- `test/capability-ledger.node-check.mjs` — Node標準テスト24件。
  コードは private 側と同一で、データ束縛の期待値はpinから読む。
  公開側テストの走査は構造検査のみ（C2、v8統合。除去語彙による
  走査はprivate側マスク生成手順で行い、語彙を公開側へ書かない）。

## 実行
```sh
node src/validate-ledger.mjs
node --test test/capability-ledger.node-check.mjs
```

## 更新手順
1. 実データの更新は private 側で行い、公開側はマスク変換で生成する。
   公開側を直接編集しない。数値・件数・段階はマスクで変えない。
2. 生成後は検証・テストと、公開側ツリー全体の攻撃面走査（0件）を
   確認してから push 判断に回す。
3. 既に公開された履歴分はマスクで回収できない（限界は
   `../DATA_SEPARATION.md`）。


## M-02 台帳鮮度・証拠整備（2027-01-02隔離修正）

外部再検査8.78/10・重大2件（M-02）への隔離対応。台帳は23レコード
（外部再検査レコード追加、S1分母68へ更新、期限切れ経路レコードは
原典照合で実形期限を更新）。`evidenceReadiness` とCLIのreadiness行、
`data/evidence-manifest.json`（digest/record集合固定、不一致は
fail closed）を追加した。マニフェストは外部アンカーではなく、
`readyForPassCounting` はINDEPENDENTLY-PASSED 0件のためfalseのまま。
合格ではない。詳細は `../WIRING_REQUIREMENTS.md` §30。

## M-02 外部アンカー機構（2027-01-02隔離修正、§31）

`verifyEvidenceAnchor` と CLI `--anchor=<file>` /
`--require-external-anchor` を追加した。アンカー無しでは
`evidenceReadiness` は常に not-ready。アンカーを外部の信頼できる
場所へ実際に固定する作業は未完で、合格ではない。
