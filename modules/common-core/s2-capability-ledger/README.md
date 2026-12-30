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
- `data/capability-ledger.json` — マスク台帳（22レコード。ORIGIN
  11件・SOLA 8件・shared 3件。証拠段階：UNVERIFIED 8／CODE-PROVEN
  0／TEST-COVERED 2／EXECUTED 6／PRODUCTION-VERIFIED 6／
  INDEPENDENTLY-PASSED 0）。構造・件数・段階・分子／分母・測定値・
  passed は実データ台帳と同一で、接続方法・運用状態・証跡期限・
  経路構成・出典詳細のみ除去／一般化した。`expiresAt` は持たない
  （鮮度は30日判定のみ）。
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
  できる陳腐化は`fresh: false`のまま失敗する。実マスクデータ
  への標識付与は未実施のため、現データの表示は従来どおりで、
  付与（マスク生成側＋ピン再生成）まで鮮度表示を正としない。
  分母はasOf時点値である旨もCLIが常時表示する（Perplexity D5）。
- `test/capability-ledger.node-check.mjs` — Node標準テスト24件。
  コードは private 側と同一で、データ束縛の期待値はpinから読む。
  マスク形では台帳自体の攻撃面走査もこのテストに含む。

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
